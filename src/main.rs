mod community;
use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    routing::{get, post},
};
use pilo::Engine;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::sync::{Arc, OnceLock};
use tower_http::services::{ServeDir, ServeFile};

async fn request(
    State(engine): State<Arc<OnceLock<Result<Engine, String>>>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let result = tokio::task::spawn_blocking(move || {
        let engine = engine
            .get_or_init(|| {
                let data = std::fs::read("data/atlanta.json").map_err(|e| e.to_string())?;
                Engine::load(&data)
            })
            .as_ref()
            .map_err(Clone::clone)?;
        engine.request(&body.to_string())
    })
    .await
    .map_err(|_| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error":"Planner unavailable"})),
        )
    })?;
    result
        .map(Json)
        .map_err(|e| (StatusCode::BAD_REQUEST, Json(json!({"error": e}))))
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let region = "data/atlanta.json";
    // The browser uses its own planner. Keep the legacy endpoint lazy.
    let engine = OnceLock::new();
    if let Err(error) = community::init() {
        eprintln!("Optional report database unavailable: {error}");
    }
    let mut versions = json!({});
    for id in ["atlanta", "decatur", "savannah"] {
        let bytes = std::fs::read(format!("data/{id}.json"))?;
        versions[id] = json!({"hash":format!("{:x}",Sha256::digest(&bytes)),"size":bytes.len()});
    }
    let app = Router::new()
        .route("/community", post(community::community))
        .route("/versions", get(move || async move { Json(versions) }))
        .route_service("/packs/atlanta", ServeFile::new(region))
        .route_service("/packs/decatur", ServeFile::new("data/decatur.json"))
        .route_service("/packs/savannah", ServeFile::new("data/savannah.json"))
        .route("/api", post(request))
        .route_service("/map", ServeFile::new(region))
        .route_service("/icon.png", ServeFile::new("icon.png"))
        .fallback_service(ServeDir::new("web"))
        .with_state(Arc::new(engine));
    let port = std::env::var("PILO_PORT").map_or(Ok(4317), |s| s.parse::<u16>())?;
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await?;
    println!("Pilo is ready at http://{}", listener.local_addr()?);
    axum::serve(listener, app).await?;
    Ok(())
}
