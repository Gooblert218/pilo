//! Accept only Google-issued ID tokens for this deployment's OAuth audience.
use axum::http::StatusCode;
use jsonwebtoken::{Algorithm, DecodingKey, Validation, decode, decode_header, jwk::JwkSet};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};
use tokio::sync::Mutex;

type Error = (StatusCode, &'static str);
const INVALID: Error = (
    StatusCode::UNAUTHORIZED,
    "Google sign-in failed. Please try again.",
);
const DOWN: Error = (
    StatusCode::SERVICE_UNAVAILABLE,
    "Google verification unavailable.",
);
const KEYS: &str = "https://www.googleapis.com/oauth2/v3/certs";
static CACHE: Mutex<Option<(Instant, JwkSet)>> = Mutex::const_new(None);

#[derive(Deserialize)]
struct Claims {
    sub: String,
    nonce: String,
}

fn validate(token: &str, audience: &str, key: &DecodingKey) -> Result<(String, String), Error> {
    let mut rules = Validation::new(Algorithm::RS256);
    rules.set_audience(&[audience]);
    rules.set_issuer(&["https://accounts.google.com", "accounts.google.com"]);
    rules.set_required_spec_claims(&["exp", "aud", "iss", "sub"]);
    rules.leeway = 0;
    let Claims { sub, nonce } = decode::<Claims>(token, key, &rules)
        .map_err(|_| INVALID)?
        .claims;
    if sub.is_empty() || sub.len() > 255 || nonce.len() != 64 {
        return Err(INVALID);
    }
    // The colon cannot occur in password usernames. Never link by email.
    Ok((
        format!("google:{:x}", Sha256::digest(sub.as_bytes())),
        nonce,
    ))
}

pub async fn verify(token: &str) -> Result<(String, String), Error> {
    let audience = std::env::var("PILO_GOOGLE_CLIENT_ID")
        .ok()
        .filter(|s| s.ends_with(".apps.googleusercontent.com"))
        .ok_or((
            StatusCode::SERVICE_UNAVAILABLE,
            "Google sign-in is not configured.",
        ))?;
    if token.len() > 8192 {
        return Err(INVALID);
    }
    let header = decode_header(token).map_err(|_| INVALID)?;
    if header.alg != Algorithm::RS256 {
        return Err(INVALID);
    }
    let kid = header.kid.ok_or(INVALID)?;
    let mut cache = CACHE.lock().await;
    if cache
        .as_ref()
        .is_none_or(|(until, _)| *until <= Instant::now())
    {
        let response = reqwest::Client::builder()
            .timeout(Duration::from_secs(6))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| DOWN)?
            .get(KEYS)
            .send()
            .await
            .map_err(|_| DOWN)?
            .error_for_status()
            .map_err(|_| DOWN)?;
        let ttl = response
            .headers()
            .get("cache-control")
            .and_then(|s| s.to_str().ok())
            .and_then(|s| {
                s.split(',')
                    .find_map(|p| p.trim().strip_prefix("max-age=")?.parse::<u64>().ok())
            })
            .unwrap_or(300)
            .min(3600);
        let keys = response.json::<JwkSet>().await.map_err(|_| DOWN)?;
        *cache = Some((Instant::now() + Duration::from_secs(ttl), keys));
    }
    let jwk = cache
        .as_ref()
        .and_then(|(_, keys)| keys.find(&kid))
        .ok_or(INVALID)?;
    let key = DecodingKey::from_jwk(jwk).map_err(|_| INVALID)?;
    drop(cache);
    validate(token, &audience, &key)
}

#[cfg(test)]
mod tests {
    use super::*;
    use jsonwebtoken::{EncodingKey, Header, encode};
    use rsa::{
        RsaPrivateKey,
        pkcs1::{EncodeRsaPrivateKey, EncodeRsaPublicKey},
    };
    use serde_json::json;

    #[test]
    fn verify_signed_identity_and_reject_other_issuers_clients_and_expiry() {
        let rsa = RsaPrivateKey::new(&mut rand_core::OsRng, 2048).unwrap();
        let key = EncodingKey::from_rsa_der(rsa.to_pkcs1_der().unwrap().as_bytes());
        let public =
            DecodingKey::from_rsa_der(rsa.to_public_key().to_pkcs1_der().unwrap().as_bytes());
        let sign = |claims| encode(&Header::new(Algorithm::RS256), &claims, &key).unwrap();
        let nonce = "a".repeat(64);
        let claims = json!({"iss":"https://accounts.google.com","aud":"test","sub":"12345","exp":4102444800_u64,"nonce":nonce});
        let valid = sign(claims.clone());
        let (id, challenge) = validate(&valid, "test", &public).unwrap();
        assert!(id.starts_with("google:"));
        assert_eq!(challenge, nonce);
        assert!(validate(&valid, "different", &public).is_err());
        let mut bad = valid.into_bytes();
        let first = bad.iter().rposition(|b| *b == b'.').unwrap() + 1;
        bad[first] = if bad[first] == b'A' { b'B' } else { b'A' };
        assert!(validate(std::str::from_utf8(&bad).unwrap(), "test", &public).is_err());
        for (field, v) in [
            ("exp", json!(1)),
            ("iss", json!("invalid")),
            ("sub", json!("")),
            ("nonce", json!(null)),
        ] {
            let mut bad = claims.clone();
            bad[field] = v;
            assert!(validate(&sign(bad), "test", &public).is_err());
        }
    }
}
