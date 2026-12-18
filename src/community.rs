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
    if register {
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
    } else {
        let failure = (StatusCode::UNAUTHORIZED, "Incorrect username or password.");
        let hash: String = db
            .query_row("SELECT hash FROM accounts WHERE user=?1", [&user], |r| {
                r.get(0)
            })
            .map_err(|_| failure)?;
        argon
            .verify_password(
                password.as_bytes(),
                &PasswordHash::new(&hash).map_err(|_| DB)?,
            )
            .map_err(|_| failure)?;
    }
    let mut random = [0u8; 32];
    OsRng.fill_bytes(&mut random);
    let token = format!("{:x}", Sha256::digest(random));
    let secure = if std::env::var("PILO_SECURE_COOKIES").as_deref() == Ok("1") {
        "; Secure"
    } else {
        ""
    };
    db.execute(
        "INSERT INTO sessions VALUES(?1,?2,unixepoch()+2592000)",
        params![Sha256::digest(token.as_bytes()).as_slice(), user],
    )
    .map_err(|_| DB)?;
    Ok((
        [(
            header::SET_COOKIE,
            format!(
                "pilo={token}; HttpOnly; SameSite=Strict; Path=/community; Max-Age=2592000{secure}"
            ),
        )],
        Json(json!({"user":user})),
    )
        .into_response())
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
        Action::Logout => {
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
            return Ok(Json(json!({"user":user,"reports":reports})).into_response());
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

pub async fn community(
    axum::extract::State(regions): axum::extract::State<crate::catalog::Catalog>,
    headers: HeaderMap,
    Json(action): Json<Action>,
) -> Result<Response, Error> {
    static LIMIT: std::sync::LazyLock<Arc<Semaphore>> =
        std::sync::LazyLock::new(|| Arc::new(Semaphore::new(3)));
    let permit = LIMIT
        .clone()
        .try_acquire_owned()
        .map_err(|_| (StatusCode::TOO_MANY_REQUESTS, "Try again shortly."))?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        handle(regions, headers, action)
    })
    .await
    .map_err(|_| DB)?
}
