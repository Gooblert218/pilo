//! Snapshot the app at startup. The page, module graph, workers and offline
//! cache all share a content-derived URL prefix, even during an upgrade.
use axum::{Router, body::Bytes, http::header, routing::get};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs, io, path::Path};

const FRESH: &str = "no-store";
const IMMUTABLE: &str = "public, max-age=31536000, immutable";

fn asset(path: &str, body: Bytes, policy: &'static str) -> axum::routing::MethodRouter {
    let kind = mime_guess::from_path(path)
        .first_or_octet_stream()
        .to_string();
    get(move || async move {
        (
            [
                (header::CONTENT_TYPE, kind),
                (header::CACHE_CONTROL, policy.to_owned()),
            ],
            body,
        )
    })
}

pub fn routes() -> io::Result<Router> {
    let mut app = Router::new();
    if !Path::new("web").exists() {
        return Ok(app); // API-only installations.
    }
    let mut files = BTreeMap::new();
    for dir in ["web", "web/vendor"] {
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            if entry.file_type()?.is_file() {
                let path = entry.path();
                let name = path
                    .strip_prefix("web")
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/");
                files.insert(name, fs::read(path)?);
            }
        }
    }
    files.insert("icon.png".into(), fs::read("icon.png")?);
    let mut hash = Sha256::new();
    for (name, bytes) in &files {
        hash.update(name);
        hash.update(Sha256::digest(bytes));
    }
    let revision = format!("{:x}", hash.finalize());
    let base = format!("/ui/{}/", &revision[..20]);
    let mut paths = Vec::new();
    let mut worker = None;
    for (name, bytes) in files {
        let body = match name.as_str() {
            "sw.js" => {
                worker = Some(String::from_utf8(bytes).map_err(io::Error::other)?);
                continue;
            }
            "index.html" => {
                let html = String::from_utf8(bytes).map_err(io::Error::other)?;
                let page = Bytes::from(
                    html.replace("<base href=\"./\"", &format!("<base href=\"{base}\"")),
                );
                app = app.route("/", asset("index.html", page.clone(), FRESH));
                page
            }
            _ => Bytes::from(bytes),
        };
        let path = format!("{base}{name}");
        // Old tabs can still request the original paths during migration.
        app = app
            .route(&format!("/{name}"), asset(&name, body.clone(), FRESH))
            .route(&path, asset(&name, body, IMMUTABLE));
        if !name.ends_with(".txt") {
            paths.push(path);
        }
    }
    let code = worker.ok_or_else(|| io::Error::other("Missing web/sw.js"))?;
    let manifest = serde_json::to_string(&paths)?;
    let script = format!("const base = '{base}'\nconst files = {manifest}\n{code}");
    Ok(app.route("/sw.js", asset("sw.js", script.into(), FRESH)))
}
