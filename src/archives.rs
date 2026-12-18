//! Open a single range reader per theme and share its directory across requests.
use crate::addresses::{Tile, http};
use pmtiles::{AsyncPmTilesReader, HashMapCache, HttpBackend, TileCoord};
use tokio::sync::OnceCell;

type Archive = AsyncPmTilesReader<HttpBackend, HashMapCache>;
static ADDRESSES: OnceCell<Archive> = OnceCell::const_new();
static BUILDINGS: OnceCell<Archive> = OnceCell::const_new();
static TRANSPORT: OnceCell<Archive> = OnceCell::const_new();
const BUCKET: &str = "https://overturemaps-extras-us-west-2.s3.amazonaws.com";

async fn release() -> Result<String, String> {
    // Only the most recent releases are retained in the public bucket.
    let listing = http()
        .get(format!("{BUCKET}/?list-type=2&prefix=tiles/&delimiter=/"))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?
        .text()
        .await
        .map_err(|e| e.to_string())?;
    let release = listing
        .split("<Prefix>tiles/")
        .filter_map(|s| s.split_once("/</Prefix>"))
        .map(|(release, _)| release)
        .filter(|s| {
            (12..=14).contains(&s.len())
                && s.bytes().all(|b| b.is_ascii_digit() || b"-.".contains(&b))
        })
        .max()
        .ok_or("No Overture release")?;
    Ok(format!("{BUCKET}/tiles/{release}"))
}

async fn archive(variable: &str, theme: &str) -> Result<Archive, String> {
    static ROOT: OnceCell<String> = OnceCell::const_new();
    let url = if let Ok(url) = std::env::var(variable) {
        url
    } else {
        format!("{}/{theme}.pmtiles", ROOT.get_or_try_init(release).await?)
    };
    Archive::new_with_url_and_cache(http().clone(), url, HashMapCache::default())
        .await
        .map_err(|e| e.to_string())
}

pub async fn addresses(tile: Tile) -> Result<Vec<u8>, String> {
    let reader = ADDRESSES
        .get_or_try_init(|| archive("PILO_OVERTURE", "addresses"))
        .await?;
    read(reader, tile).await
}
pub async fn buildings(tile: Tile) -> Result<Vec<u8>, String> {
    let reader = BUILDINGS
        .get_or_try_init(|| archive("PILO_BUILDINGS", "buildings"))
        .await?;
    read(reader, tile).await
}
pub async fn transport(tile: Tile) -> Result<Vec<u8>, String> {
    let reader = TRANSPORT
        .get_or_try_init(|| archive("PILO_TRANSPORT", "transportation"))
        .await?;
    read(reader, tile).await
}
async fn read(reader: &Archive, tile: Tile) -> Result<Vec<u8>, String> {
    let coord = TileCoord::new(14, tile.0, tile.1).map_err(|e| e.to_string())?;
    let Some(data) = reader
        .get_tile_decompressed(coord)
        .await
        .map_err(|e| e.to_string())?
    else {
        return Ok(Vec::new());
    };
    Ok(data.to_vec())
}
