//! Stable URLs let devices reuse map tiles across trips and tile-set versions.
//! The only upstreams are OpenFreeMap and the optional USGS aerial basemap.
use axum::{
    body::Bytes,
    extract::Path,
    http::{StatusCode, header},
    response::IntoResponse,
};
use reqwest::Client;
use std::{
    sync::LazyLock,
    time::{Duration, Instant},
};
use tokio::sync::{Mutex, Semaphore};

const HOST: &str = "https://tiles.openfreemap.org";
const DOWN: StatusCode = StatusCode::BAD_GATEWAY;
static CLIENT: LazyLock<Client> = LazyLock::new(|| {
    Client::builder()
        .user_agent("PiloNavigation/0.3 (https://github.com/Gooblert218/pilo)")
        // Forward compressed tiles to the device without expanding them.
        .no_gzip()
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("tile client")
});
static LIMIT: Semaphore = Semaphore::const_new(4);
static DATASET: Mutex<Option<(Instant, String)>> = Mutex::const_new(None);

async fn template() -> Result<String, StatusCode> {
    let mut value = DATASET.lock().await;
    if let Some((checked, url)) = value.as_ref()
        && checked.elapsed() < Duration::from_secs(86400)
    {
        return Ok(url.clone());
    }
    let metadata: serde_json::Value = CLIENT
        .get(format!("{HOST}/planet"))
        .send()
        .await
        .map_err(|_| DOWN)?
        .error_for_status()
        .map_err(|_| DOWN)?
        .json()
        .await
        .map_err(|_| DOWN)?;
    let url = metadata["tiles"][0].as_str().ok_or(DOWN)?;
    if !url.starts_with("https://tiles.openfreemap.org/planet/")
        || !url.ends_with("/{z}/{x}/{y}.pbf")
    {
        return Err(DOWN);
    }
    *value = Some((Instant::now(), url.to_owned()));
    Ok(url.to_owned())
}

async fn resource(url: String) -> Result<impl IntoResponse, StatusCode> {
    let response = CLIENT
        .get(url)
        .header(header::ACCEPT_ENCODING, "gzip")
        .send()
        .await
        .map_err(|_| DOWN)?;
    let encoding = response.headers().get(header::CONTENT_ENCODING).cloned();
    let body = match response.status() {
        StatusCode::OK => response.bytes().await.map_err(|_| DOWN)?,
        StatusCode::NO_CONTENT => Bytes::new(),
        _ => return Err(DOWN),
    };
    let mut result = (
        [
            (header::CONTENT_TYPE, "application/x-protobuf"),
            (header::CACHE_CONTROL, "private, max-age=86400"),
        ],
        body,
    )
        .into_response();
    if let Some(value) = encoding {
        result.headers_mut().insert(header::CONTENT_ENCODING, value);
    }
    Ok(result)
}

pub async fn tile(Path((z, x, y)): Path<(u8, u32, u32)>) -> Result<impl IntoResponse, StatusCode> {
    if z > 14 || x >= 1 << z || y >= 1 << z {
        return Err(StatusCode::BAD_REQUEST);
    }
    let _permit = LIMIT.acquire().await.map_err(|_| DOWN)?;
    let url = template()
        .await?
        .replace("{z}", &z.to_string())
        .replace("{x}", &x.to_string())
        .replace("{y}", &y.to_string());
    resource(url).await
}

pub async fn glyphs(Path(range): Path<String>) -> Result<impl IntoResponse, StatusCode> {
    let (start, end) = range.split_once('-').ok_or(StatusCode::BAD_REQUEST)?;
    let start = start.parse::<u32>().map_err(|_| StatusCode::BAD_REQUEST)?;
    if start > 65535 || start % 256 != 0 || end != (start + 255).to_string() {
        return Err(StatusCode::BAD_REQUEST);
    }
    let _permit = LIMIT.acquire().await.map_err(|_| DOWN)?;
    resource(format!("{HOST}/fonts/Noto%20Sans%20Regular/{range}.pbf")).await
}

pub async fn aerial(
    Path((z, x, y)): Path<(u8, u32, u32)>,
) -> Result<impl IntoResponse, StatusCode> {
    static IMAGES: Semaphore = Semaphore::const_new(2);
    if !(12..=16).contains(&z) || x >= 1 << z || y >= 1 << z {
        return Err(StatusCode::BAD_REQUEST);
    }
    let _permit = IMAGES.acquire().await.map_err(|_| DOWN)?;
    let url = format!(
        "https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}"
    );
    let response = CLIENT
        .get(url)
        .send()
        .await
        .map_err(|_| DOWN)?
        .error_for_status()
        .map_err(|_| DOWN)?;
    let body = response.bytes().await.map_err(|_| DOWN)?;
    if !body.starts_with(&[0xff, 0xd8]) {
        return Err(DOWN);
    }
    Ok((
        [
            (header::CONTENT_TYPE, "image/jpeg"),
            (header::CACHE_CONTROL, "private, max-age=86400"),
        ],
        body,
    ))
}
