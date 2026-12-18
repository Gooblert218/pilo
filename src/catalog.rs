use pilo::Engine;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    sync::{Arc, OnceLock},
};

#[derive(Serialize, Deserialize)]
pub struct Region {
    pub name: String,
    pub state: String,
    pub bounds: [f64; 4],
    #[serde(default)]
    pub examples: Vec<String>,
    #[serde(skip)]
    pub planner: OnceLock<Result<Engine, String>>,
}

pub type Catalog = Arc<BTreeMap<String, Region>>;

pub fn load() -> Result<Catalog, Box<dyn std::error::Error>> {
    let regions: BTreeMap<String, Region> =
        serde_json::from_slice(&std::fs::read("data/regions.json")?)?;
    for (id, region) in &regions {
        let [west, south, east, north] = region.bounds;
        if id.is_empty()
            || id == "usa"
            || !id
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
            || west >= east
            || south >= north
            || region.name.is_empty()
        {
            return Err(format!("Invalid region {id}").into());
        }
    }
    Ok(Arc::new(regions))
}
