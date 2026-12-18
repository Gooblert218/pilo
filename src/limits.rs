//! Posted limits only. Keep roads without a limit in the response so a
//! parallel service road cannot inherit a freeway's speed.
use crate::addresses::Tile;
use axum::{Json, extract::Path, http::StatusCode};
use geo_types::Geometry;
use mvt_reader::{Reader, feature::Value};
use pilo::Point;
use tokio::sync::Semaphore;

static SLOTS: Semaphore = Semaphore::const_new(2);
type Roads = Vec<(Option<u8>, Vec<Point>)>;
const DOWN: StatusCode = StatusCode::BAD_GATEWAY;

fn mph(raw: &str) -> Option<u8> {
    let rules: serde_json::Value = serde_json::from_str(raw).ok()?;
    let [rule] = rules.as_array()?.as_slice() else {
        return None;
    };
    if !rule["when"].is_null()
        || !rule["between"].is_null()
        || rule["is_max_speed_variable"] == true
    {
        return None;
    }
    let max = &rule["max_speed"];
    let value = max["value"].as_f64()?;
    let limit = match max["unit"].as_str()? {
        "mph" => value,
        "km/h" => value / 1.609344,
        _ => return None,
    };
    (1.0..=90.0).contains(&limit).then_some(limit.round() as u8)
}

fn decode(tile: Tile, data: Vec<u8>) -> Result<Roads, StatusCode> {
    if data.is_empty() {
        return Ok(vec![]);
    }
    let reader = Reader::new(data).map_err(|_| DOWN)?;
    let Some(layer) = reader
        .get_layer_metadata()
        .map_err(|_| DOWN)?
        .into_iter()
        .find(|layer| layer.name == "segment" && layer.extent > 0)
    else {
        return Ok(vec![]);
    };
    let extent = f64::from(layer.extent);
    let mut roads = Vec::new();
    for feature in reader.get_features(layer.layer_index).map_err(|_| DOWN)? {
        let Some(props) = feature.properties else {
            continue;
        };
        let get = |key: &str| match props.get(key) {
            Some(Value::String(s)) => s.as_str(),
            _ => "",
        };
        if get("subtype") != "road"
            || matches!(
                get("class"),
                "footway" | "pedestrian" | "cycleway" | "bridleway" | "steps" | "path"
            )
        {
            continue;
        }
        let limit = mph(get("speed_limits"));
        let lines = match feature.geometry {
            Geometry::LineString(line) => vec![line],
            Geometry::MultiLineString(lines) => lines.0,
            _ => continue,
        };
        for line in lines {
            let points = line
                .0
                .into_iter()
                .map(|c| {
                    tile.point(f64::from(c.x) / extent, f64::from(c.y) / extent)
                        .map(|v| (v * 1e6).round() / 1e6)
                })
                .collect();
            roads.push((limit, points));
        }
    }
    Ok(roads)
}

pub async fn tile(Path((x, y)): Path<(u32, u32)>) -> Result<Json<Roads>, StatusCode> {
    if x >= 16384 || y >= 16384 {
        return Err(StatusCode::BAD_REQUEST);
    }
    let tile = Tile(x, y);
    if !crate::national::us_extent(tile.point(0.5, 0.5))
        || std::env::var("PILO_TRANSPORT").as_deref() == Ok("off")
    {
        return Ok(Json(vec![]));
    }
    let _permit = SLOTS.acquire().await.map_err(|_| DOWN)?;
    let data = crate::archives::transport(tile).await.map_err(|_| DOWN)?;
    tokio::task::spawn_blocking(move || decode(tile, data))
        .await
        .map_err(|_| DOWN)?
        .map(Json)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ignore_conditional_and_partial_limits() {
        let posted = r#""max_speed":{"unit":"mph","value":35}"#;
        assert_eq!(mph(&format!("[{{{posted}}}]")), Some(35));
        for other in [
            r#""when":{"heading":"forward"}"#,
            r#""between":[0,0.4]"#,
            r#""is_max_speed_variable":true"#,
        ] {
            assert_eq!(mph(&format!("[{{{posted},{other}}}]")), None);
        }
    }
}
