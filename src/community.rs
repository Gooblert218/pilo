//! Optional, same-origin report feed. Search and route requests never require a session.
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
use axum::{
    Json,
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use rand_core::{OsRng, RngCore};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use tokio::sync::Semaphore;

type Error = (StatusCode, &'static str);
const BAD: Error = (
    StatusCode::BAD_REQUEST,
    "Check the report or account details.",
);
const LOGIN: Error = (StatusCode::UNAUTHORIZED, "Sign in to share reports.");
const DB: Error = (StatusCode::INTERNAL_SERVER_ERROR, "Community unavailable.");

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase")]
pub enum Action {
    Register {
        user: String,
        password: String,
    },
    Login {
        user: String,
        password: String,
    },
    Challenge,
    Google {
        token: String,
    },
    #[serde(skip)]
    VerifiedGoogle((String, String)),
    Session,
    Delete,
    Logout,
    Correction {
        kind: String,
        point: [f64; 2],
        note: String,
    },
    Feed {
        region: String,
    },
    Add {
        region: String,
        kind: String,
        point: [f64; 2],
    },
    Confirm {
        id: i64,
    },
    Clear {
        id: i64,
    },
}

fn connection() -> Result<Connection, Error> {
    let db = Connection::open(".pilo/community.sqlite").map_err(|_| DB)?;
    db.busy_timeout(std::time::Duration::from_secs(3))
        .map_err(|_| DB)?;
    Ok(db)
}

pub fn init() -> Result<(), String> {
    std::fs::create_dir_all(".pilo").map_err(|e| e.to_string())?;
    connection()
        .map_err(|e| e.1)?
        .execute_batch(
            "
        CREATE TABLE IF NOT EXISTS accounts(user TEXT PRIMARY KEY, hash TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS sessions(digest BLOB PRIMARY KEY,user TEXT,expires INTEGER);
        CREATE TABLE IF NOT EXISTS challenges(nonce TEXT PRIMARY KEY,expires INTEGER NOT NULL);
        DELETE FROM challenges WHERE expires <= unixepoch();
        CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user);
        CREATE TABLE IF NOT EXISTS reports(id INTEGER PRIMARY KEY AUTOINCREMENT,region TEXT,
            kind TEXT,lon REAL,lat REAL,expires INTEGER);
        CREATE TABLE IF NOT EXISTS corrections(id INTEGER PRIMARY KEY, user TEXT NOT NULL,
            kind TEXT NOT NULL, lon REAL, lat REAL, note TEXT NOT NULL, created INTEGER NOT NULL);
        DELETE FROM corrections WHERE created < unixepoch()-7776000;
        DELETE FROM sessions WHERE expires <= unixepoch();
        DELETE FROM reports WHERE expires <= unixepoch();
    ",
        )
        .map_err(|e| e.to_string())
}

fn credentials(
    db: &Connection,
    user: String,
    password: String,
    register: bool,
) -> Result<Response, Error> {
    let user = user.trim().to_ascii_lowercase();
    if !(3..=32).contains(&user.len())
        || !user.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
        || !(12..=256).contains(&password.len())
    {
        return Err((
            StatusCode::BAD_REQUEST,
            "Use 3–32 letters, numbers or underscores and a password of 12–256 bytes.",
        ));
    }
    let argon = Argon2::default();
    let verified_hash = if register {
        let hash = argon
            .hash_password(password.as_bytes(), &SaltString::generate(&mut OsRng))
            .map_err(|_| DB)?
            .to_string();
        if db
            .execute(
                "INSERT OR IGNORE INTO accounts VALUES(?1,?2)",
                params![user, hash],
            )
            .map_err(|_| DB)?
            == 0
        {
            return Err((StatusCode::CONFLICT, "That username is taken."));
        }
        hash
    } else {
        let failure = (StatusCode::UNAUTHORIZED, "Incorrect username or password.");
        let hash: Option<String> = db
            .query_row("SELECT hash FROM accounts WHERE user=?1", [&user], |r| {
                r.get(0)
            })
            .optional()
            .map_err(|_| DB)?;
        let Some(hash) = hash else {
            // Keep missing-account and wrong-password checks comparably expensive.
            let _ = argon.hash_password(password.as_bytes(), &SaltString::generate(&mut OsRng));
            return Err(failure);
        };
        argon
            .verify_password(
                password.as_bytes(),
                &PasswordHash::new(&hash).map_err(|_| DB)?,
            )
            .map_err(|_| failure)?;
        hash
    };
    issue_session(db, &user, &verified_hash)
}

fn display_name(user: &str) -> &str {
    if user.starts_with("google:") {
        "Google account"
    } else {
        user
    }
}

fn random_token() -> String {
    let mut random = [0u8; 32];
    OsRng.fill_bytes(&mut random);
    format!("{:x}", Sha256::digest(random))
}

fn issue_session(db: &Connection, user: &str, hash: &str) -> Result<Response, Error> {
    let token = random_token();
    let local = std::env::var("PILO_BIND").unwrap_or_else(|_| "127.0.0.1".into());
    let secure = if !matches!(local.as_str(), "127.0.0.1" | "::1" | "localhost")
        || std::env::var("PILO_SECURE_COOKIES").as_deref() == Ok("1")
    {
        "; Secure"
    } else {
        ""
    };
    // A concurrent delete/re-register must invalidate the credential just verified.
    if db.execute(
        "INSERT INTO sessions SELECT ?1,user,unixepoch()+2592000 FROM accounts WHERE user=?2 AND hash=?3",
        params![Sha256::digest(token.as_bytes()).as_slice(), user, hash],
    ).map_err(|_|DB)? != 1 { return Err(LOGIN); }
    Ok((
        [(
            header::SET_COOKIE,
            format!(
                "pilo={token}; HttpOnly; SameSite=Strict; Path=/community; Max-Age=2592000{secure}"
            ),
        )],
        Json(json!({"user":display_name(user)})),
    )
        .into_response())
}

fn google_session(db: &Connection, id: &str, nonce: &str) -> Result<Response, Error> {
    let tx = db.unchecked_transaction().map_err(|_| DB)?;
    if tx
        .execute(
            "DELETE FROM challenges WHERE nonce=?1 AND expires>unixepoch()",
            [nonce],
        )
        .map_err(|_| DB)?
        != 1
    {
        return Err(LOGIN);
    }
    tx.execute(
        "INSERT OR IGNORE INTO accounts(user,hash) VALUES(?1,'')",
        [id],
    )
    .map_err(|_| DB)?;
    let response = issue_session(&tx, id, "")?;
    tx.commit().map_err(|_| DB)?;
    Ok(response)
}

fn handle(
    regions: crate::catalog::Catalog,
    headers: HeaderMap,
    action: Action,
) -> Result<Response, Error> {
    let db = connection()?;
    let token = headers
        .get(header::COOKIE)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| {
            s.split(';')
                .find_map(|item| item.trim().strip_prefix("pilo="))
        })
        .unwrap_or("");
    let digest = Sha256::digest(token.as_bytes());
    let user: Option<String> = db
        .query_row(
            "SELECT user FROM sessions WHERE digest=?1 AND expires>unixepoch()",
            [digest.as_slice()],
            |row| row.get(0),
        )
        .optional()
        .map_err(|_| DB)?;
    match action {
        Action::Register { user, password } => return credentials(&db, user, password, true),
        Action::Login { user, password } => return credentials(&db, user, password, false),
        Action::Google { .. } => return Err(LOGIN),
        Action::Challenge => {
            let nonce = random_token();
            db.execute("DELETE FROM challenges WHERE expires<=unixepoch()", [])
                .map_err(|_| DB)?;
            db.execute(
                "INSERT INTO challenges VALUES(?1,unixepoch()+300)",
                [&nonce],
            )
            .map_err(|_| DB)?;
            return Ok(Json(json!({"nonce":nonce})).into_response());
        }
        Action::VerifiedGoogle((id, nonce)) => {
            return google_session(&db, &id, &nonce);
        }
        Action::Session => {
            let name = user.as_deref().ok_or(LOGIN)?;
            return Ok(Json(json!({"user":display_name(name)})).into_response());
        }
        Action::Delete | Action::Logout => {
            if matches!(action, Action::Delete) {
                let username = user.as_deref().ok_or(LOGIN)?;
                let tx = db.unchecked_transaction().map_err(|_| DB)?;
                for statement in [
                    "DELETE FROM corrections WHERE user=?1",
                    "DELETE FROM sessions WHERE user=?1",
                    "DELETE FROM accounts WHERE user=?1",
                ] {
                    tx.execute(statement, [username]).map_err(|_| DB)?;
                }
                tx.commit().map_err(|_| DB)?;
            }
            db.execute("DELETE FROM sessions WHERE digest=?1", [digest.as_slice()])
                .map_err(|_| DB)?;
            return Ok((
                [(
                    header::SET_COOKIE,
                    "pilo=; HttpOnly; SameSite=Strict; Path=/community; Max-Age=0",
                )],
                Json(json!({})),
            )
                .into_response());
        }
        Action::Feed { region } => {
            db.execute("DELETE FROM reports WHERE expires<=unixepoch()", [])
                .map_err(|_| DB)?;
            let mut query=db.prepare("SELECT id,kind,lon,lat,expires FROM reports WHERE region=?1 AND expires>unixepoch() ORDER BY expires DESC LIMIT 64").map_err(|_|DB)?;
            let reports:Vec<Value>=query.query_map([region],|r|Ok(json!({
                "id":r.get::<_,i64>(0)?,"name":r.get::<_,String>(1)?,
                "point":[r.get::<_,f64>(2)?,r.get::<_,f64>(3)?],"expires":r.get::<_,i64>(4)?*1000
            }))).map_err(|_|DB)?.collect::<Result<_,_>>().map_err(|_|DB)?;
            return Ok(
                Json(json!({"user":user.as_deref().map(display_name),"reports":reports}))
                    .into_response(),
            );
        }
        _ if user.is_none() => return Err(LOGIN),
        Action::Correction { kind, point, note } => {
            let note = note.trim();
            if !["Address", "Missing building", "Road"].contains(&kind.as_str())
                || !crate::national::us_extent(point)
                || !(3..=400).contains(&note.chars().count())
                || note.chars().any(char::is_control)
            {
                return Err(BAD);
            }
            // Review privately. A correction must never become a public
            // incident, road restriction or replacement address by itself.
            let inserted=db.execute("INSERT INTO corrections(user,kind,lon,lat,note,created)
                SELECT ?1,?2,?3,?4,?5,unixepoch()
                WHERE (SELECT count(*) FROM corrections WHERE user=?1 AND created>unixepoch()-86400)<20",
                params![user,kind,point[0],point[1],note]).map_err(|_|DB)?;
            if inserted == 0 {
                return Err((
                    StatusCode::TOO_MANY_REQUESTS,
                    "Daily correction limit reached.",
                ));
            }
        }
        Action::Add {
            region,
            kind,
            point: [x, y],
        } => {
            let bounds = if region == "usa" && crate::national::us_extent([x, y]) {
                [-180., -90., 180., 90.]
            } else {
                regions.get(&region).ok_or(BAD)?.bounds
            };
            if !["Police", "Traffic", "Crash", "Road work"].contains(&kind.as_str())
                || x < bounds[0]
                || y < bounds[1]
                || x > bounds[2]
                || y > bounds[3]
            {
                return Err(BAD);
            }
            db.execute("INSERT INTO reports(region,kind,lon,lat,expires) VALUES(?1,?2,?3,?4,unixepoch()+1800)",params![region,kind,x,y]).map_err(|_|DB)?;
        }
        Action::Clear { id } => {
            db.execute("DELETE FROM reports WHERE id=?1", [id])
                .map_err(|_| DB)?;
        }
        Action::Confirm { id } => {
            db.execute(
                "UPDATE reports SET expires=unixepoch()+1800 WHERE id=?1 AND expires>unixepoch()",
                [id],
            )
            .map_err(|_| DB)?;
        }
    }
    Ok(Json(json!({"ok":true})).into_response())
}

// Bound work before Argon2 and outbound key requests. Only the TCP peer is
// trusted. A reverse proxy should enforce its own per-client limits as well.
fn throttle(ip: std::net::IpAddr, action: &Action) -> Result<(), Error> {
    use std::{
        collections::HashMap,
        sync::{LazyLock, Mutex},
        time::Instant,
    };
    type Buckets = HashMap<(std::net::IpAddr, bool), (Instant, u32)>;
    static ATTEMPTS: LazyLock<Mutex<Buckets>> = LazyLock::new(Mutex::default);
    let auth = match action {
        Action::Register { .. }
        | Action::Login { .. }
        | Action::Challenge
        | Action::Google { .. } => true,
        Action::Add { .. }
        | Action::Confirm { .. }
        | Action::Clear { .. }
        | Action::Correction { .. } => false,
        _ => return Ok(()),
    };
    let busy = (
        StatusCode::TOO_MANY_REQUESTS,
        "Too many attempts. Wait a minute and try again.",
    );
    let mut counters = ATTEMPTS.lock().map_err(|_| DB)?;
    if counters.len() >= 4096 {
        counters.retain(|_, (start, _)| start.elapsed().as_secs() < 60);
        if counters.len() >= 4096 && !counters.contains_key(&(ip, auth)) {
            return Err(busy);
        }
    }
    let bucket = counters.entry((ip, auth)).or_insert((Instant::now(), 0));
    if bucket.0.elapsed().as_secs() >= 60 {
        *bucket = (Instant::now(), 0);
    }
    if bucket.1 >= if auth { 20 } else { 60 } {
        return Err(busy);
    }
    bucket.1 += 1;
    Ok(())
}

pub async fn community(
    axum::extract::ConnectInfo(peer): axum::extract::ConnectInfo<std::net::SocketAddr>,
    axum::extract::State(regions): axum::extract::State<crate::catalog::Catalog>,
    headers: HeaderMap,
    Json(action): Json<Action>,
) -> Result<Response, Error> {
    throttle(peer.ip(), &action)?;
    static LIMIT: std::sync::LazyLock<Arc<Semaphore>> =
        std::sync::LazyLock::new(|| Arc::new(Semaphore::new(3)));
    let permit = LIMIT
        .clone()
        .try_acquire_owned()
        .map_err(|_| (StatusCode::TOO_MANY_REQUESTS, "Try again shortly."))?;
    let action = match action {
        Action::Google { token } => Action::VerifiedGoogle(crate::google::verify(&token).await?),
        other => other,
    };
    let mut response = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        handle(regions, headers, action)
    })
    .await
    .map_err(|_| DB)??;
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("no-store"),
    );
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn google_challenges_expire_and_are_consumed_once() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE challenges(nonce TEXT PRIMARY KEY,expires INTEGER);
            CREATE TABLE accounts(user TEXT PRIMARY KEY,hash TEXT);
            CREATE TABLE sessions(digest BLOB PRIMARY KEY,user TEXT,expires INTEGER);
            INSERT INTO challenges VALUES('unused',unixepoch()+60),('stale',unixepoch()-1);",
        )
        .unwrap();
        assert!(google_session(&db, "google:one", "stale").is_err());
        assert!(google_session(&db, "google:one", "unused").is_ok());
        assert!(google_session(&db, "google:two", "unused").is_err());
        assert_eq!(
            db.query_row("SELECT count(*) FROM accounts", [], |r| r.get::<_, i32>(0))
                .unwrap(),
            1
        );
        assert_eq!(
            db.query_row("SELECT length(digest) FROM sessions", [], |r| r
                .get::<_, i32>(0))
                .unwrap(),
            32
        );
    }

    #[test]
    fn limit_signin_without_blocking_signout_or_feed() {
        let peer = "192.0.2.8".parse().unwrap();
        for _ in 0..20 {
            throttle(peer, &Action::Challenge).unwrap();
        }
        assert_eq!(
            throttle(peer, &Action::Challenge).unwrap_err().0,
            StatusCode::TOO_MANY_REQUESTS
        );
        throttle(peer, &Action::Logout).unwrap();
        throttle(
            peer,
            &Action::Feed {
                region: "usa".into(),
            },
        )
        .unwrap();
    }
}
