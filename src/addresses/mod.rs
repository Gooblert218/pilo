//! US address points are independent of both the road graph and basemap.
mod overture;
mod store;

use axum::{Json, extract::Path, http::StatusCode};
use pilo::Point;
use reqwest::Client;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{f64::consts::PI, sync::LazyLock, time::Duration};
use tokio::{
    sync::{Mutex, Semaphore},
    task::spawn_blocking,
};

pub use store::{import, init};
type Hit = (String, String, Point);
const SIDE: f64 = 16384.;
const DOWN: StatusCode = StatusCode::SERVICE_UNAVAILABLE;
static SLOTS: Semaphore = Semaphore::const_new(3);
static LOCKS: [Mutex<()>; 32] = [const { Mutex::const_new(()) }; 32];

fn http() -> &'static Client {
    static HTTP: LazyLock<Client> = LazyLock::new(|| {
        Client::builder()
            .user_agent("PiloNavigation/0.4 (https://github.com/Gooblert218/pilo)")
            .timeout(Duration::from_secs(8))
            .build()
            .expect("address HTTP client")
    });
    &HTTP
}

#[derive(Clone, Copy)]
struct Tile(u32, u32);
impl Tile {
    fn id(self) -> u32 {
        self.0 * 16384 + self.1
    }
    fn at([lon, lat]: Point) -> Self {
        Self(
            ((lon + 180.) / 360. * SIDE) as u32,
            ((1. - lat.to_radians().tan().asinh() / PI) * SIDE / 2.) as u32,
        )
    }
    fn point(self, u: f64, v: f64) -> Point {
        [
            (self.0 as f64 + u) / SIDE * 360. - 180.,
            (PI * (1. - 2. * (self.1 as f64 + v) / SIDE))
                .sinh()
                .atan()
                .to_degrees(),
        ]
    }
}

#[derive(Deserialize)]
struct Address {
    number: String,
    street: String,
    #[serde(default)]
    city: String,
    state: String,
    #[serde(default)]
    zip: String,
    point: Point,
    source: String,
    #[serde(default)]
    parcel: bool,
}
impl Address {
    fn valid(&self) -> bool {
        self.number.bytes().any(|b| b.is_ascii_digit())
            && self.number.trim() != "0"
            && !matches!(
                self.street.trim().to_lowercase().as_str(),
                "" | "unknown" | "not stated" | "unnamed" | "n/a"
            )
            && self.number.len() < 25
            && self.street.len() < 200
            && self.city.len() < 100
            && self.state.len() == 2
            && self.state.bytes().all(|b| b.is_ascii_alphabetic())
            && self.zip.len() <= 12
            && !self.source.trim().is_empty()
            && crate::national::us_extent(self.point)
    }
    fn hit(&self) -> Hit {
        let name = format!("{} {}", self.number.trim(), display(&self.street));
        let city = if self.state == "DC" {
            "Washington"
        } else if self.city.eq_ignore_ascii_case("not stated") {
            ""
        } else {
            &self.city
        };
        let location = [display(city), self.state.to_uppercase()]
            .into_iter()
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(", ");
        let precision = if self.parcel {
            "Estimated parcel · "
        } else {
            ""
        };
        (
            name,
            format!("{precision}{location} {}", self.zip)
                .trim()
                .to_string(),
            self.point.map(|x| (x * 1e6).round() / 1e6),
        )
    }
}

fn display(text: &str) -> String {
    text.split_whitespace()
        .map(|s| {
            if s.len() <= 2 || s.chars().any(char::is_lowercase) {
                return s.to_owned();
            }
            let mut c = s.chars();
            format!("{}{}", c.next().unwrap(), c.as_str().to_lowercase())
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn normalize(text: &str) -> String {
    text.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|s| !s.is_empty())
        .map(|s| match s {
            "street" => "st",
            "avenue" => "ave",
            "road" => "rd",
            "drive" => "dr",
            "boulevard" => "blvd",
            "lane" => "ln",
            "circle" => "cir",
            "court" => "ct",
            "place" => "pl",
            "terrace" => "ter",
            "parkway" => "pkwy",
            "highway" => "hwy",
            "trail" => "trl",
            "square" => "sq",
            "north" => "n",
            "south" => "s",
            "east" => "e",
            "west" => "w",
            "northwest" => "nw",
            "northeast" => "ne",
            "southwest" => "sw",
            "southeast" => "se",
            _ => s,
        })
        .collect::<Vec<_>>()
        .join(" ")
}

async fn load(tile: Tile) -> Result<Vec<Hit>, StatusCode> {
    let _guard = LOCKS[(tile.0 ^ tile.1) as usize % LOCKS.len()].lock().await;
    let (fresh, prior) = spawn_blocking(move || store::read(tile))
        .await
        .map_err(|_| DOWN)?
        .map_err(|_| DOWN)?;
    if fresh == Some(true) || std::env::var("PILO_OVERTURE").as_deref() == Ok("off") {
        return Ok(prior);
    }
    let _slot = SLOTS.acquire().await.map_err(|_| DOWN)?;
    match overture::fetch(tile).await {
        Ok(rows) => spawn_blocking(move || {
            store::replace(tile, &rows)?;
            store::read(tile).map(|(_, rows)| rows)
        })
        .await
        .map_err(|_| DOWN)?
        .map_err(|_| DOWN),
        Err(_) if fresh.is_some() || !prior.is_empty() => Ok(prior),
        Err(error) => {
            eprintln!("Address source unavailable: {error}");
            Err(DOWN)
        }
    }
}

pub async fn tile(Path((x, y)): Path<(u32, u32)>) -> Result<Json<Vec<Hit>>, StatusCode> {
    let tile = Tile(x, y);
    if x >= 16384 || y >= 16384 {
        return Err(StatusCode::BAD_REQUEST);
    }
    if !crate::national::us_extent(tile.point(0.5, 0.5)) {
        return Ok(Json(vec![]));
    }
    load(tile).await.map(Json)
}

#[derive(Deserialize)]
pub struct Suggest {
    query: String,
}
pub async fn credits() -> Result<String, StatusCode> {
    spawn_blocking(store::credits)
        .await
        .map_err(|_| DOWN)?
        .map(|lines| lines.join("\n"))
        .map_err(|_| DOWN)
}
pub async fn suggest(Json(input): Json<Suggest>) -> Result<Json<Vec<Hit>>, StatusCode> {
    if !(3..=190).contains(&input.query.len()) {
        return Err(StatusCode::BAD_REQUEST);
    }
    spawn_blocking(move || store::find(&input.query))
        .await
        .map_err(|_| DOWN)?
        .map(Json)
        .map_err(|_| DOWN)
}

// Census matches are interpolated street ranges. Only use them as a starting
// location to look for a real point, or explicitly label them as estimates.
async fn census(query: &str) -> Option<Hit> {
    let url = std::env::var("PILO_CENSUS").unwrap_or_else(|_| {
        "https://geocoding.geo.census.gov/geocoder/locations/onelineaddress".into()
    });
    if url == "off" {
        return None;
    }
    let response = http()
        .get(url)
        .query(&[
            ("address", query),
            ("benchmark", "Public_AR_Current"),
            ("format", "json"),
        ])
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?;
    let body: Value = response.json().await.ok()?;
    let results = body["result"]["addressMatches"].as_array()?;
    if results.len() != 1 {
        return None;
    }
    let r = &results[0];
    let point = [
        r["coordinates"]["x"].as_f64()?,
        r["coordinates"]["y"].as_f64()?,
    ];
    if !crate::national::us_extent(point) {
        return None;
    }
    let (street, city) = r["matchedAddress"].as_str()?.split_once(',')?;
    Some((
        display(street),
        format!("Estimated · {}", city.trim()),
        point,
    ))
}

fn same_street(a: &str, b: &str) -> bool {
    let a = normalize(a);
    let b = normalize(b);
    a == b
        || [(&a, &b), (&b, &a)].into_iter().any(|(short, long)| {
            long.strip_prefix(short).is_some_and(|s| {
                matches!(s, " sw" | " se" | " nw" | " ne" | " n" | " e" | " s" | " w")
            })
        })
}

pub(super) async fn resolve(query: &str) -> Vec<Value> {
    let key = query.to_owned();
    let local = spawn_blocking(move || store::find(&key))
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or_default();
    let mut hits: Vec<_> = local.into_iter().map(|hit| json!(hit)).collect();
    if let Some(estimate) = census(query).await {
        let mut nearby = load(Tile::at(estimate.2)).await.unwrap_or_default();
        nearby.retain(|a| {
            same_street(&a.0, &estimate.0)
                && (a.2[0] - estimate.2[0]).abs() < 0.005
                && (a.2[1] - estimate.2[1]).abs() < 0.005
        });
        nearby.sort_by(|a, b| {
            let d = |p: Point| (p[0] - estimate.2[0]).hypot(p[1] - estimate.2[1]);
            d(a.2).total_cmp(&d(b.2))
        });
        if let Some(found) = nearby.first() {
            let matched = json!(found);
            hits.retain(|item| *item != matched);
            hits.insert(0, matched)
        } else if hits.is_empty() {
            hits.push(json!(estimate))
        }
    }
    hits
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn web_mercator_round_trip() {
        for p in [
            [-84.42, 33.718],
            [-157.85, 21.3],
            [-149.9, 61.2],
            [-71.06, 42.36],
        ] {
            let t = Tile::at(p);
            let [w, n] = t.point(0., 0.);
            let [e, s] = t.point(1., 1.);
            assert!((w..e).contains(&p[0]) && (s..n).contains(&p[1]));
        }
    }
    #[test]
    fn house_matches_are_not_prefixes() {
        assert!(same_street("124 Dill Avenue Southwest", "124 Dill Ave"));
        assert!(!same_street("124 Dill Avenue", "12 Dill Ave"));
        assert!(!same_street("124 Dill Ave NW", "124 Dill Ave SW"));
    }
}
