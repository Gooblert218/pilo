//! Opt-in US planning. Keep upstream addresses server-configured and serialize
//! requests to the development services across all sessions on this server.
use axum::{Json, http::StatusCode};
use pilo::Point;
use reqwest::{Client, RequestBuilder};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{sync::LazyLock, time::Duration};
use tokio::{
    sync::Mutex,
    time::{Instant, sleep_until, timeout},
};

type Failure = (StatusCode, &'static str);
const INVALID: Failure = (
    StatusCode::BAD_REQUEST,
    "Choose 2–12 distinct US locations.",
);
const OFFLINE: Failure = (
    StatusCode::BAD_GATEWAY,
    "Online planning unavailable. Check your connection or open a downloaded map.",
);
const NO_ROUTE: Failure = (
    StatusCode::UNPROCESSABLE_ENTITY,
    "No connected route for those stops and travel mode.",
);
static NEXT: Mutex<Option<Instant>> = Mutex::const_new(None);
static CLIENT: LazyLock<Client> = LazyLock::new(|| {
    Client::builder()
        .user_agent("PiloNavigation/0.2 (private development; https://github.com/Gooblert218/pilo)")
        .timeout(Duration::from_secs(22))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("HTTP client")
});

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase")]
pub enum Query {
    Search { query: String },
    Route { mode: String, stops: Vec<Point> },
}

async fn get(request: RequestBuilder) -> Result<Value, Failure> {
    let mut next = timeout(Duration::from_secs(4), NEXT.lock())
        .await
        .map_err(|_| {
            (
                StatusCode::TOO_MANY_REQUESTS,
                "Planner busy. Please retry in a moment.",
            )
        })?;
    if let Some(at) = *next {
        sleep_until(at).await;
    }
    *next = Some(Instant::now() + Duration::from_millis(1100));
    drop(next);
    let mut response = request.send().await.map_err(|_| OFFLINE)?;
    if response.status() == StatusCode::BAD_REQUEST {
        return Err(NO_ROUTE);
    }
    if !response.status().is_success() {
        return Err(OFFLINE);
    }
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| OFFLINE)? {
        if data.len() + chunk.len() > 48 * 1024 * 1024 {
            return Err((
                StatusCode::PAYLOAD_TOO_LARGE,
                "Trip too large. Split it into shorter legs.",
            ));
        }
        data.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&data).map_err(|_| OFFLINE)
}

pub fn us_extent([x, y]: Point) -> bool {
    ((-125.5..=-66.).contains(&x) && (24.0..=49.6).contains(&y))
        || ((x <= -129. || x >= 170.) && x.abs() <= 180. && (50.0..=72.).contains(&y))
        || ((-161.0..=-154.0).contains(&x) && (18.0..=23.0).contains(&y))
}

fn endpoint(key: &str, default: &str) -> String {
    std::env::var(key)
        .unwrap_or_else(|_| default.to_string())
        .trim_end_matches('/')
        .to_string()
}

async fn search(query: &str) -> Result<Value, Failure> {
    if !(3..=190).contains(&query.len()) {
        return Err((
            StatusCode::BAD_REQUEST,
            "Enter a place and city or a street address.",
        ));
    }
    let base = endpoint("PILO_PHOTON", "https://photon.komoot.io");
    let photon = get(CLIENT.get(format!("{base}/api/")).query(&[
        ("q", query),
        ("lang", "en"),
        ("limit", "10"),
        ("countrycode", "US"),
    ]));
    let numbered = query.starts_with(|c: char| c.is_ascii_digit()) && query.contains(' ');
    let (result, mut places) = if numbered {
        tokio::join!(photon, crate::addresses::resolve(query))
    } else {
        (photon.await, Vec::new())
    };
    if result.is_err() && !places.is_empty() {
        return Ok(json!(places));
    }
    let result = result?;
    let mut alternatives = Vec::new();
    for f in result["features"].as_array().ok_or(OFFLINE)? {
        let p = &f["properties"];
        if p["countrycode"] != "US" {
            continue;
        }
        let field = |key: &str| p[key].as_str().unwrap_or_default();
        let address = format!("{} {}", field("housenumber"), field("street"));
        let label = if field("name").is_empty() {
            address.trim()
        } else {
            field("name")
        };
        let detail = [
            address.trim(),
            field("city"),
            field("state"),
            field("postcode"),
        ]
        .into_iter()
        .filter(|s| !s.is_empty() && *s != label)
        .collect::<Vec<_>>()
        .join(", ");
        let coords = serde_json::from_value::<Point>(f["geometry"]["coordinates"].clone())
            .map_err(|_| OFFLINE)?;
        if !label.is_empty() && us_extent(coords) {
            let hit = json!([label, detail, coords]);
            if numbered && query.split_whitespace().next() != Some(field("housenumber")) {
                alternatives.push(hit)
            } else {
                places.push(hit)
            }
        }
    }
    places.sort_by_key(|hit| hit[1].as_str().is_some_and(|s| s.starts_with("Estimated")));
    places.extend(alternatives);
    Ok(json!(places))
}

fn coordinates(stops: &[Point], order: &[usize]) -> String {
    order
        .iter()
        .map(|&i| format!("{:.6},{:.6}", stops[i][0], stops[i][1]))
        .collect::<Vec<_>>()
        .join(";")
}

// The first intersection belongs to this maneuver. Later intersections
// along the step may have entirely different lane restrictions.
fn lanes(step: &Value) -> Option<Vec<Value>> {
    let input = step["intersections"][0]["lanes"].as_array()?;
    if !(2..=10).contains(&input.len()) {
        return None;
    }
    let mut result = Vec::new();
    for lane in input {
        let valid = match &lane["valid"] {
            Value::Bool(b) => *b,
            Value::String(s) => s.parse::<bool>().ok()?,
            _ => return None,
        };
        let indications = lane["indications"].as_array()?;
        if indications.is_empty()
            || indications.len() > 5
            || !indications.iter().all(Value::is_string)
        {
            return None;
        }
        result.push(json!({"valid":valid,"indications":indications}));
    }
    result.iter().any(|l| l["valid"] == true).then_some(result)
}

// Use individual step geometry to keep maneuver indices aligned even on loops.
fn convert(route: &Value, order: &[usize]) -> Option<Value> {
    let mut line: Vec<Point> = Vec::new();
    let mut arrivals = vec![0];
    let mut steps = Vec::new();
    let legs = route["legs"].as_array()?;
    if legs.len() + 1 != order.len() {
        return None;
    }
    for leg in legs {
        for step in leg["steps"].as_array()? {
            let index = line.len().saturating_sub(1);
            let geometry = step["geometry"]["coordinates"].as_array()?;
            for pair in geometry {
                let point = [pair.get(0)?.as_f64()?, pair.get(1)?.as_f64()?];
                if line.last() != Some(&point) {
                    line.push(point)
                }
            }
            if line.len() > index + 1 {
                steps.push(
                    json!({"index":index,"street":step["name"].as_str().unwrap_or_default(),
                    "maneuver":step["maneuver"]["type"],"modifier":step["maneuver"]["modifier"],
                    "lanes":lanes(step), "exit":step["maneuver"]["exit"]}),
                );
            }
        }
        arrivals.push(line.len().checked_sub(1)?);
    }
    if line.len() < 2 {
        return None;
    }
    Some(
        json!({"line":line,"steps":steps,"arrivals":arrivals,"order":order,
        "meters":route["distance"].as_f64()?.round(),"seconds":route["duration"].as_f64()?.round()}),
    )
}

async fn routes(mode: &str, stops: &[Point]) -> Result<Value, Failure> {
    if !(2..=12).contains(&stops.len())
        || !stops.iter().copied().all(us_extent)
        || stops.windows(2).any(|pair| pair[0] == pair[1])
    {
        return Err(INVALID);
    }
    let profile = match mode {
        "car" => "car",
        "bike" => "bike",
        "walk" => "foot",
        _ => return Err(INVALID),
    };
    let base = endpoint(
        &format!("PILO_OSRM_{}", profile.to_ascii_uppercase()),
        &format!("https://routing.openstreetmap.de/routed-{profile}"),
    );
    let mut order: Vec<_> = (0..stops.len()).collect();
    if stops.len() > 3 {
        let coords = coordinates(stops, &order);
        let table = get(CLIENT.get(format!("{base}/table/v1/driving/{coords}"))).await?;
        let matrix: Vec<Vec<Option<f64>>> =
            serde_json::from_value(table["durations"].clone()).map_err(|_| NO_ROUTE)?;
        if matrix.len() != stops.len() || matrix.iter().any(|row| row.len() != stops.len()) {
            return Err(OFFLINE);
        }
        let costs: Vec<_> = matrix
            .iter()
            .map(|row| {
                row.iter()
                    .map(|v| v.map_or(u64::MAX, |n| (n * 1000.) as u64))
                    .collect()
            })
            .collect();
        order = pilo::stop_order(&costs).ok_or(NO_ROUTE)?;
    }
    let coords = coordinates(stops, &order);
    let alternatives = if stops.len() == 2 { "2" } else { "false" };
    let result = get(CLIENT
        .get(format!("{base}/route/v1/driving/{coords}"))
        .query(&[
            ("steps", "true"),
            ("overview", "false"),
            ("geometries", "geojson"),
            ("alternatives", alternatives),
        ]))
    .await?;
    let plans: Vec<_> = result["routes"]
        .as_array()
        .ok_or(NO_ROUTE)?
        .iter()
        .take(3)
        .filter_map(|r| convert(r, &order))
        .collect();
    if plans.is_empty() {
        return Err(NO_ROUTE);
    }
    Ok(json!(plans))
}

pub async fn national(Json(payload): Json<Query>) -> Result<Json<Value>, Failure> {
    match payload {
        Query::Search { query } => search(query.trim()).await.map(Json),
        Query::Route { mode, stops } => routes(&mode, &stops).await.map(Json),
    }
}
