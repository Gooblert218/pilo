//! Extra footprints are a separate tile so an outage cannot delay streets.
//! Overture has already reconciled its inputs against OSM. Send only the
//! other outlines and retain the basemap's OSM geometry above them.
use crate::addresses::Tile;
use axum::{
    body::Bytes,
    extract::Path,
    http::{StatusCode, header},
    response::IntoResponse,
};
use prost::Message;
use std::collections::VecDeque;
use tokio::sync::{Mutex, Semaphore};

const DOWN: StatusCode = StatusCode::BAD_GATEWAY;
static LIMIT: Semaphore = Semaphore::const_new(3);
static CACHE: Mutex<VecDeque<(u32, Bytes)>> = Mutex::const_new(VecDeque::new());
static LOCKS: [Mutex<()>; 32] = [const { Mutex::const_new(()) }; 32];

// The Mapbox Vector Tile fields required for filtering and drawing polygons.
// Keep the command stream packed. No coordinates need to be reprojected.
#[derive(Clone, Message)]
struct VectorTile {
    #[prost(message, repeated, tag = "3")]
    layers: Vec<Layer>,
}
#[derive(Clone, Message)]
struct Layer {
    #[prost(uint32, required, tag = "15")]
    version: u32,
    #[prost(string, required, tag = "1")]
    name: String,
    #[prost(message, repeated, tag = "2")]
    features: Vec<Feature>,
    #[prost(string, repeated, tag = "3")]
    keys: Vec<String>,
    #[prost(message, repeated, tag = "4")]
    values: Vec<Value>,
    #[prost(uint32, optional, tag = "5")]
    extent: Option<u32>,
}
#[derive(Clone, Message)]
struct Value {
    #[prost(string, optional, tag = "1")]
    text: Option<String>,
    #[prost(bool, optional, tag = "7")]
    flag: Option<bool>,
}
#[derive(Clone, Message)]
struct Feature {
    #[prost(uint32, repeated, packed = "true", tag = "2")]
    tags: Vec<u32>,
    #[prost(uint32, tag = "3")]
    kind: u32,
    #[prost(bytes = "bytes", tag = "4")]
    geometry: Bytes,
}

fn supplement(data: Bytes) -> Result<Bytes, StatusCode> {
    let mut tile = VectorTile::decode(data).map_err(|_| DOWN)?;
    tile.layers.retain_mut(|layer| {
        if layer.name != "building" {
            return false;
        }
        layer.features.retain_mut(|feature| {
            if feature.kind != 3 || feature.geometry.is_empty() {
                return false;
            }
            let mut extra = false;
            for pair in feature.tags.chunks_exact(2) {
                let Some(key) = layer.keys.get(pair[0] as usize) else {
                    return false;
                };
                let Some(value) = layer.values.get(pair[1] as usize) else {
                    return false;
                };
                match key.as_str() {
                    "@geometry_source" => {
                        extra = value
                            .text
                            .as_deref()
                            .is_some_and(|s| !s.is_empty() && s != "OpenStreetMap")
                    }
                    "is_underground" if value.flag == Some(true) => return false,
                    _ => (),
                }
            }
            feature.tags.clear();
            extra
        });
        layer.keys.clear();
        layer.values.clear();
        !layer.features.is_empty()
    });
    Ok(tile.encode_to_vec().into())
}

async fn cached(tile: Tile) -> Result<Bytes, StatusCode> {
    let key = tile.0 * 16384 + tile.1;
    let _guard = LOCKS[((tile.0 ^ tile.1) % 32) as usize].lock().await;
    if let Some((_, data)) = CACHE.lock().await.iter().find(|(id, _)| *id == key) {
        return Ok(data.clone());
    }
    let _slot = LIMIT.acquire().await.map_err(|_| DOWN)?;
    let original = crate::archives::buildings(tile).await.map_err(|_| DOWN)?;
    let data = tokio::task::spawn_blocking(move || supplement(original.into()))
        .await
        .map_err(|_| DOWN)??;
    let mut cache = CACHE.lock().await;
    cache.push_back((key, data.clone()));
    let mut size: usize = cache.iter().map(|(_, b)| b.len()).sum();
    while cache.len() > 512 || size > 16_000_000 {
        if let Some((_, removed)) = cache.pop_front() {
            size -= removed.len();
        }
    }
    Ok(data)
}

pub async fn tile(Path((x, y)): Path<(u32, u32)>) -> Result<impl IntoResponse, StatusCode> {
    if x >= 16384 || y >= 16384 {
        return Err(StatusCode::BAD_REQUEST);
    }
    let tile = Tile(x, y);
    let data = if std::env::var("PILO_BUILDINGS").as_deref() == Ok("off")
        || !crate::national::us_extent(tile.point(0.5, 0.5))
    {
        Bytes::new()
    } else {
        cached(tile).await?
    };
    Ok((
        [
            (header::CONTENT_TYPE, "application/x-protobuf"),
            (header::CACHE_CONTROL, "private, max-age=86400"),
        ],
        data,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preserves_only_supplemental_surface_polygons() {
        let feature = |tags| Feature {
            tags,
            kind: 3,
            geometry: Bytes::from_static(&[9, 2, 2, 18, 4, 0, 0, 4, 15]),
        };
        let layer = Layer {
            version: 2,
            name: "building".into(),
            extent: Some(4096),
            keys: vec!["@geometry_source".into(), "is_underground".into()],
            values: vec![
                Value {
                    text: Some("OpenStreetMap".into()),
                    flag: None,
                },
                Value {
                    text: Some("Microsoft ML Buildings".into()),
                    flag: None,
                },
                Value {
                    text: None,
                    flag: Some(true),
                },
            ],
            features: vec![
                feature(vec![0, 0]),
                feature(vec![0, 1]),
                feature(vec![0, 1, 1, 2]),
                feature(vec![]),
            ],
        };
        let data = VectorTile {
            layers: vec![layer],
        }
        .encode_to_vec();
        let output = supplement(data.into()).unwrap();
        let reader = mvt_reader::Reader::new(output.to_vec()).unwrap();
        let items = reader.get_features(0).unwrap();
        assert_eq!(items.len(), 1);
        assert!(matches!(
            items[0].geometry,
            geo_types::Geometry::Polygon(_) | geo_types::Geometry::MultiPolygon(_)
        ));
    }
}
