use axum::{Json, Router, extract::State, http::StatusCode, routing::post};
use pilo::Engine;
use serde_json::{Value, json};
use std::sync::Arc;
use tower_http::services::{ServeDir, ServeFile};

async fn request(
    State(engine): State<Arc<Engine>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let result = tokio::task::spawn_blocking(move || engine.request(&body.to_string()))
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
    let engine = Engine::load(&std::fs::read(region)?)?;
    let app = Router::new()
        .route("/api", post(request))
        .route_service("/map", ServeFile::new(region))
        .route_service("/icon.png", ServeFile::new("icon.png"))
        .fallback_service(ServeDir::new("web"))
        .with_state(Arc::new(engine));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:4317").await?;
    println!("Pilo is ready at http://127.0.0.1:4317");
    axum::serve(listener, app).await?;
    Ok(())
}
