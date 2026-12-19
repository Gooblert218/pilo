mod addresses;
mod archives;
mod buildings;
mod catalog;
mod community;
mod google;
mod limits;
mod national;
mod shell;
mod tiles;
use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    routing::{get, post},
};
use pilo::Engine;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tower_http::services::ServeFile;

async fn request(
    State(regions): State<catalog::Catalog>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let result = tokio::task::spawn_blocking(move || {
        let key = body["region"].as_str().unwrap_or("atlanta");
        let engine = regions
            .get(key)
            .ok_or("Unknown map region")?
            .planner
            .get_or_init(|| {
                let data = std::fs::read(format!("data/{key}.json")).map_err(|e| e.to_string())?;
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
    if std::path::Path::new(".env").is_file() {
        dotenvy::from_path(".env").map_err(|_| "Could not read the project's .env file")?;
    }
    if std::env::args().nth(1).as_deref() == Some("import-addresses") {
        return addresses::import();
    }
    if std::env::args().nth(1).as_deref() == Some("cache-addresses") {
        return addresses::cache_area().await;
    }
    if let Err(error) = addresses::init() {
        eprintln!("Optional address database unavailable: {error}");
    }
    let regions = catalog::load()?;
    if let Err(error) = community::init() {
        eprintln!("Optional report database unavailable: {error}");
    }
    let mut versions = json!({});
    let mut app = Router::new();
    for (id, info) in regions.iter() {
        let path = format!("data/{id}.json");
        let bytes = std::fs::read(&path)?;
        versions[id] =
            json!({"hash":format!("{:x}",Sha256::digest(&bytes)),"size":bytes.len(),"info":info});
        app = app.route_service(&format!("/packs/{id}"), ServeFile::new(path));
    }
    let app = app
        .route("/tiles/{z}/{x}/{y}", get(tiles::tile))
        .route("/tiles/aerial/{z}/{x}/{y}", get(tiles::aerial))
        .route(
            "/tiles/limits/{x}/{y}",
            get(limits::tile).layer(tower_http::compression::CompressionLayer::new()),
        )
        .route(
            "/tiles/buildings/{x}/{y}",
            get(buildings::tile).layer(tower_http::compression::CompressionLayer::new()),
        )
        .route(
            "/addresses/{x}/{y}",
            get(addresses::tile).layer(tower_http::compression::CompressionLayer::new()),
        )
        .route("/addresses/credits", get(addresses::credits))
        .route("/addresses/search", post(addresses::suggest))
        .route("/glyphs/{range}", get(tiles::glyphs))
        .route("/national", post(national::national))
        .route(
            "/community",
            post(community::community).layer(axum::extract::DefaultBodyLimit::max(16 * 1024)),
        )
        .route("/versions", get(move || async move { Json(versions) }))
        .route("/api", post(request))
        .route_service("/map", ServeFile::new("data/atlanta.json"))
        .with_state(regions)
        .merge(shell::routes()?);
    let port = std::env::var("PILO_PORT").map_or(Ok(4317), |s| s.parse::<u16>())?;
    let address = std::env::var("PILO_BIND")
        .unwrap_or_else(|_| "127.0.0.1".into())
        .parse::<std::net::IpAddr>()?;
    let listener = tokio::net::TcpListener::bind((address, port)).await?;
    println!("Pilo is ready at http://{}", listener.local_addr()?);
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .await?;
    Ok(())
}
