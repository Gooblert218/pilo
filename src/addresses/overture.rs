//! Read one z14 address tile at a time. The archive index is shared by all requests.
use super::{Address, Tile};
use geo_types::Geometry;
use mvt_reader::{Reader, feature::Value};
use serde::Deserialize;

pub(super) async fn fetch(tile: Tile) -> Result<Vec<Address>, String> {
    let data = crate::archives::addresses(tile).await?;
    if data.is_empty() {
        return Ok(vec![]);
    }
    tokio::task::spawn_blocking(move || decode(tile, data))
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
