mod bridge;
mod graph;
mod search;
mod tour;

use graph::Graph;
use search::Index;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

pub type Point = [f64; 2];

/// Minimum-time intermediate order for a bounded, directed duration matrix.
pub fn stop_order(cost: &[Vec<u64>]) -> Option<Vec<usize>> {
    if !(2..=12).contains(&cost.len()) || cost.iter().any(|row| row.len() != cost.len()) {
        return None;
    }
    tour::order(cost)
}

#[derive(Deserialize)]
struct Region {
    points: Vec<Point>,
    roads: Vec<Road>,
    places: Vec<Place>,
    #[serde(default)]
    turns: Vec<Turn>,
}

// Incoming road, via node, outgoing road, only-turn flag, U-turn flag.
#[derive(Deserialize)]
struct Turn(usize, usize, usize, bool, bool);

// [street, map rank, mph, forward permissions, reverse permissions, node indices]
#[derive(Deserialize)]
struct Road(String, u8, u8, u8, u8, Vec<usize>);

#[derive(Deserialize, Serialize)]
struct Place(String, String, Point);

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Car = 1,
    Bike = 2,
    Walk = 4,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Priority {
    Fastest,
    Shortest,
    Quiet,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase")]
enum Request {
    Search {
        query: String,
    },
    Route {
        stops: Vec<Point>,
        mode: Mode,
        priority: Priority,
        #[serde(default)]
        obstacles: Vec<Point>,
        #[serde(default)]
        traffic: Vec<Point>,
    },
}

pub struct Engine {
    graph: Graph,
    index: Index,
}

impl Engine {
    pub fn load(data: &[u8]) -> Result<Self, String> {
        let region: Region = serde_json::from_slice(data).map_err(|e| e.to_string())?;
        Ok(Self {
            graph: Graph::new(region.points, region.roads, region.turns)?,
            index: Index::new(region.places),
        })
    }

    pub fn request(&self, input: &str) -> Result<Value, String> {
        match serde_json::from_str(input).map_err(|e| e.to_string())? {
            Request::Search { query } => Ok(json!(self.index.find(&query))),
            Request::Route {
                stops,
                mode,
                priority,
                obstacles,
                traffic,
            } => {
                if !(2..=12).contains(&stops.len()) || obstacles.len() > 64 || traffic.len() > 64 {
                    return Err("Choose 2–12 locations and at most 64 reports.".into());
                }
                self.graph
                    .route(&stops, mode, priority, &obstacles, &traffic)
            }
        }
    }
}
