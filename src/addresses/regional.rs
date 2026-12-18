//! Fill gaps in sparse Overture tiles from public point layers. Only the
//! server's compiled catalog can supply a URL, field names or SQL filter.
use super::{Address, Tile};
use reqwest::Client;
use serde::Deserialize;
use serde_json::Value;
use std::{collections::HashMap, sync::LazyLock, time::Duration};
use tokio::time::timeout;

#[derive(Deserialize)]
struct Layer {
    state: String,
    bounds: [f64; 4],
    url: String,
    number: Vec<String>,
    street: Vec<String>,
    city: Vec<String>,
    zip: Vec<String>,
    filter: String,
    credit: String,
    #[serde(default)]
    parcel: bool,
    #[serde(default)]
    centroid: bool,
}

static CATALOG: LazyLock<Vec<Layer>> = LazyLock::new(|| {
    let mut sources: Vec<Layer> =
        serde_json::from_str(include_str!("sources.json")).expect("invalid address source catalog");
    // Prefer the most local datasets when state and county rectangles overlap.
    sources.sort_by(|a, b| {
        a.parcel
            .cmp(&b.parcel)
            .then_with(|| a.area().total_cmp(&b.area()))
    });
    sources
});

static CLIENT: LazyLock<Client> = LazyLock::new(|| {
    Client::builder()
        .user_agent("PiloNavigation/0.4 (https://github.com/Gooblert218/pilo)")
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(4))
        .build()
        .expect("GIS client")
});

#[derive(Deserialize)]
struct Page {
    #[serde(rename = "exceededTransferLimit", default)]
    more: bool,
    features: Vec<Feature>,
}

#[derive(Deserialize)]
struct Feature {
    attributes: HashMap<String, Value>,
    geometry: Option<Geometry>,
    centroid: Option<Geometry>,
}

#[derive(Deserialize)]
struct Geometry {
    x: f64,
    y: f64,
}

impl Layer {
    fn area(&self) -> f64 {
        let [w, s, e, n] = self.bounds;
        (e - w) * (n - s)
    }

    fn address(&self, tile: Tile, feature: Feature) -> Option<Address> {
        let geometry = feature.geometry.or(feature.centroid)?;
        let point = [geometry.x, geometry.y];
        if Tile::at(point).id() != tile.id() {
            return None;
        }
        let fields: HashMap<_, _> = feature
            .attributes
            .into_iter()
            .map(|(k, v)| (k.to_ascii_lowercase(), v))
            .collect();
        let join = |keys: &[String], sep: &str| {
            keys.iter()
                .filter_map(|key| match fields.get(&key.to_ascii_lowercase())? {
                    Value::Number(n) => Some(n.to_string()),
                    Value::String(s) if !s.trim().is_empty() => Some(s.trim().to_owned()),
                    _ => None,
                })
                .collect::<Vec<_>>()
                .join(sep)
        };
        let mut zip = join(&self.zip, "");
        if zip.len() == 4 && zip.bytes().all(|b| b.is_ascii_digit()) {
            zip.insert(0, '0')
        }
        let mut number = join(&self.number, "");
        let mut street = join(&self.street, " ");
        let city = join(&self.city, " ");
        if self.parcel && self.number.is_empty() {
            let (house, rest) = street.split_once(char::is_whitespace)?;
            if !house.starts_with(|c: char| c.is_ascii_digit()) {
                return None;
            }
            number = house.to_string();
            let mut parts = rest
                .split_whitespace()
                .take_while(|s| {
                    !matches!(s.to_ascii_uppercase().as_str(), "UNIT" | "APT")
                        && !s.starts_with('#')
                })
                .collect::<Vec<_>>()
                .join(" ");
            if !city.is_empty()
                && parts
                    .to_ascii_lowercase()
                    .ends_with(&format!(" {}", city.to_ascii_lowercase()))
            {
                parts.truncate(parts.len() - city.len() - 1);
            }
            street = parts;
        }
        let row = Address {
            number,
            street,
            city,
            state: self.state.clone(),
            zip,
            point,
            source: self.credit.clone(),
            parcel: self.parcel,
        };
        row.valid().then_some(row)
    }

    async fn read(&self, tile: Tile, envelope: &str) -> Option<Vec<Address>> {
        let mut names = self
            .number
            .iter()
            .chain(&self.street)
            .chain(&self.city)
            .chain(&self.zip)
            .map(String::as_str)
            .collect::<Vec<_>>();
        names.sort_unstable();
        names.dedup();
        let fields = names.join(",");
        let mut rows = Vec::new();
        let mut offset = 0;
        // Bound both the number of pages and their decoded size. Discard
        // incomplete responses instead of marking truncated data as complete.
        for _ in 0..6 {
            let mut request = CLIENT.get(format!("{}/query", self.url));
            if self.centroid {
                request = request.query(&[("returnGeometry", "false"), ("returnCentroid", "true")]);
            }
            let mut response = request
                .query(&[
                    ("f", "json"),
                    ("where", &self.filter),
                    ("geometry", envelope),
                    ("geometryType", "esriGeometryEnvelope"),
                    ("spatialRel", "esriSpatialRelIntersects"),
                    ("inSR", "4326"),
                    ("outSR", "4326"),
                    ("outFields", &fields),
                    ("resultRecordCount", "2000"),
                    ("resultOffset", &offset.to_string()),
                ])
                .send()
                .await
                .ok()?
                .error_for_status()
                .ok()?;
            let mut data = Vec::new();
            while let Some(chunk) = response.chunk().await.ok()? {
                if data.len() + chunk.len() > 3_000_000 {
                    return None;
                }
                data.extend_from_slice(&chunk)
            }
            let page: Page = serde_json::from_slice(&data).ok()?;
            if page.features.is_empty() {
                break;
            }
            offset += page.features.len();
            rows.extend(
                page.features
                    .into_iter()
                    .filter_map(|f| self.address(tile, f)),
            );
            if !page.more {
                return Some(rows);
            }
        }
        None
    }
}

pub(super) async fn fetch(tile: Tile) -> Vec<Address> {
    if std::env::var("PILO_REGIONAL").as_deref() == Ok("off") {
        return vec![];
    }
    let [west, north] = tile.point(0., 0.);
    let [east, south] = tile.point(1., 1.);
    let bounds = format!("{west:.7},{south:.7},{east:.7},{north:.7}");
    let sources = CATALOG
        .iter()
        .filter(|layer| {
            let [w, s, e, n] = layer.bounds;
            w < east && e > west && s < north && n > south
        })
        .take(3);
    let mut rows = Vec::new();
    let _ = timeout(Duration::from_secs(7), async {
        for source in sources {
            if source.parcel && !rows.is_empty() {
                break;
            }
            if let Some(more) = source.read(tile, &bounds).await {
                rows.extend(more);
            }
        }
    })
    .await;
    rows
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reads_attributes_from_public_point_layers() {
        let layer = CATALOG
            .iter()
            .find(|s| s.url.contains("geo.forsythco.com"))
            .unwrap();
        let point = [-84.12, 34.17];
        let f: Feature = serde_json::from_value(serde_json::json!({
            "attributes": {
                "addrnum":123, "ADDRNUMSUF":"A", "FULLNAME":"Test Lane",
                "MUNICIPALITY":"Cumming", "ZIPCODE":30041
            },
            "geometry": {"x":point[0],"y":point[1]}
        }))
        .unwrap();
        let result = layer.address(Tile::at(point), f).unwrap();
        assert_eq!(result.hit().0, "123A Test Lane");
        assert_eq!(result.hit().1, "Cumming, GA 30041");
    }

    #[test]
    fn parcel_estimates_stay_distinct_from_site_addresses() {
        let layer = CATALOG
            .iter()
            .find(|s| s.state == "MI" && s.centroid)
            .unwrap();
        let point = [-84.55, 42.73];
        let f: Feature = serde_json::from_value(serde_json::json!({
            "attributes":{"PROP_ADDR":"12 Green St Apt 4", "CITY":"Lansing", "ZIP":"48912"},
            "centroid":{"x":point[0],"y":point[1]}
        }))
        .unwrap();
        let result = layer.address(Tile::at(point), f).unwrap().hit();
        assert_eq!(result.0, "12 Green St");
        assert_eq!(result.1, "Estimated parcel · Lansing, MI 48912");
    }
}
