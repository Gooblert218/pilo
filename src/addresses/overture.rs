//! Read one z14 address tile at a time. The archive index is shared by all requests.
use super::{Address, Tile, http};
use geo_types::Geometry;
use mvt_reader::{Reader, feature::Value};
use pmtiles::{AsyncPmTilesReader, HashMapCache, HttpBackend, TileCoord};
use serde::Deserialize;
use tokio::sync::OnceCell;

type Archive = AsyncPmTilesReader<HttpBackend, HashMapCache>;
static ARCHIVE: OnceCell<Archive> = OnceCell::const_new();
const BUCKET: &str = "https://overturemaps-extras-us-west-2.s3.amazonaws.com";

async fn archive() -> Result<Archive, String> {
    let url = if let Ok(url) = std::env::var("PILO_OVERTURE") {
        url
    } else {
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
        format!("{BUCKET}/tiles/{release}/addresses.pmtiles")
    };
    Archive::new_with_url_and_cache(http().clone(), url, HashMapCache::default())
        .await
        .map_err(|e| e.to_string())
}

pub(super) async fn fetch(tile: Tile) -> Result<Vec<Address>, String> {
    let reader = ARCHIVE.get_or_try_init(archive).await?;
    let coord = TileCoord::new(14, tile.0, tile.1).map_err(|e| e.to_string())?;
    let Some(data) = reader
        .get_tile_decompressed(coord)
        .await
        .map_err(|e| e.to_string())?
    else {
        return Ok(Vec::new());
    };
    tokio::task::spawn_blocking(move || decode(tile, data.to_vec()))
        .await
        .map_err(|e| e.to_string())?
}

#[derive(Deserialize)]
struct Level {
    value: String,
}
#[derive(Deserialize, Default)]
#[serde(default)]
struct Source {
    dataset: String,
    license: String,
    version: String,
}

fn decode(tile: Tile, data: Vec<u8>) -> Result<Vec<Address>, String> {
    let reader = Reader::new(data).map_err(|e| e.to_string())?;
    let layer = reader
        .get_layer_metadata()
        .map_err(|e| e.to_string())?
        .into_iter()
        .find(|l| l.name == "address" && l.extent > 0)
        .ok_or("Missing address layer")?;
    let features = reader
        .get_features(layer.layer_index)
        .map_err(|e| e.to_string())?;
    let mut rows = Vec::new();
    for feature in features {
        let Some(props) = feature.properties else {
            continue;
        };
        let get = |k: &str| match props.get(k) {
            Some(Value::String(s)) => s.trim(),
            _ => "",
        };
        if get("country") != "US" {
            continue;
        }
        let levels: Vec<Level> = serde_json::from_str(get("address_levels")).unwrap_or_default();
        let level = |i: usize| levels.get(i).map_or("", |v| v.value.as_str());
        let city = if !level(1).is_empty() {
            level(1)
        } else {
            get("postal_city")
        };
        let sources: Vec<Source> = serde_json::from_str(get("sources")).unwrap_or_default();
        let provenance = sources
            .iter()
            .map(|s| format!("{} {} ({})", s.dataset, s.version, s.license))
            .collect::<Vec<_>>()
            .join(", ");
        let points = match feature.geometry {
            Geometry::MultiPoint(points) => points.0,
            Geometry::Point(p) => vec![p],
            _ => continue,
        };
        for point in points {
            let u = f64::from(point.x()) / f64::from(layer.extent);
            let v = f64::from(point.y()) / f64::from(layer.extent);
            // Buffered copies belong to the neighboring tile.
            if !(0.0..1.0).contains(&u) || !(0.0..1.0).contains(&v) {
                continue;
            }
            let row = Address {
                parcel: false,
                number: get("number").into(),
                street: get("street").into(),
                city: city.into(),
                state: level(0).into(),
                zip: get("postcode").into(),
                point: tile.point(u, v),
                source: format!("Overture Maps · {provenance}"),
            };
            if row.valid() {
                rows.push(row)
            }
        }
    }
    Ok(rows)
}
