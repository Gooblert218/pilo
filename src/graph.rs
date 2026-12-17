use crate::{Mode, Point, Priority, Road, tour};
use serde_json::{Value, json};
use std::{cmp::Reverse, collections::BinaryHeap};

#[derive(Clone, Copy)]
struct Edge {
    to: usize,
    road: usize,
    access: u8,
    mm: u32,
}

pub struct Graph {
    points: Vec<Point>,
    roads: Vec<Road>,
    edges: Vec<Vec<Edge>>,
    connected: Vec<u8>,
}

fn meters(a: Point, b: Point) -> f64 {
    let scale = ((a[1] + b[1]) * 0.5).to_radians().cos();
    ((a[0] - b[0]) * scale).hypot(a[1] - b[1]) * 111_195.
}

// Snap only to the largest strongly connected component for each mode. This
// avoids routing a visitor to an isolated driveway or an unconnected footpath.
fn components(edges: &[Vec<Edge>]) -> Vec<u8> {
    let mut connected = vec![0; edges.len()];
    let mut reverse = vec![vec![]; edges.len()];
    for (i, list) in edges.iter().enumerate() {
        for edge in list {
            reverse[edge.to].push((i, edge.access));
        }
    }
    for mode in [1, 2, 4] {
        let mut visited = vec![false; edges.len()];
        let mut finish = Vec::new();
        let mut stack = Vec::new();
        for start in 0..edges.len() {
            stack.push((start, false));
            while let Some((i, done)) = stack.pop() {
                if done {
                    finish.push(i);
                } else if !std::mem::replace(&mut visited[i], true) {
                    stack.push((i, true));
                    for e in &edges[i] {
                        if e.access & mode != 0 {
                            stack.push((e.to, false));
                        }
                    }
                }
            }
        }
        let mut largest = Vec::new();
        let mut group = Vec::new();
        let mut pending = Vec::new();
        for i in finish.into_iter().rev() {
            group.clear();
            pending.push(i);
            while let Some(j) = pending.pop() {
                if std::mem::replace(&mut visited[j], false) {
                    group.push(j);
                    for &(from, access) in &reverse[j] {
                        if access & mode != 0 {
                            pending.push(from);
                        }
                    }
                }
            }
            if group.len() > largest.len() {
                std::mem::swap(&mut largest, &mut group);
            }
        }
        if largest.len() > 1 {
            for i in largest {
                connected[i] |= mode;
            }
        }
    }
    connected
}

struct Leg {
    cost: u64,
    path: Vec<Edge>,
}

impl Graph {
    pub fn new(points: Vec<Point>, roads: Vec<Road>) -> Result<Self, String> {
        let mut edges = vec![vec![]; points.len()];
        for (road, Road(_, _, _, forward, reverse, nodes)) in roads.iter().enumerate() {
            for pair in nodes.windows(2) {
                let (a, b) = (pair[0], pair[1]);
                if a.max(b) >= points.len() {
                    return Err("Invalid map node".into());
                }
                let mm = (meters(points[a], points[b]) * 1000.).round().max(1.) as u32;
                for (from, to, access) in [(a, b, *forward), (b, a, *reverse)] {
                    if access != 0 {
                        edges[from].push(Edge {
                            to,
                            road,
                            access,
                            mm,
                        });
                    }
                }
            }
        }
        let connected = components(&edges);
        Ok(Self {
            points,
            roads,
            edges,
            connected,
        })
    }

    fn snap(&self, point: Point, mode: Mode) -> Result<usize, String> {
        self.points
            .iter()
            .enumerate()
            .filter(|(i, _)| self.connected[*i] & mode as u8 != 0)
            .map(|(i, &p)| (meters(p, point), i))
            .filter(|(d, _)| *d <= 450.)
            .min_by(|a, b| a.0.total_cmp(&b.0))
            .map(|(_, i)| i)
            .ok_or_else(|| "No accessible road nearby in this offline region.".into())
    }

    fn duration(&self, edge: Edge, mode: Mode) -> u64 {
        let mph = match mode {
            Mode::Walk => 3.,
            Mode::Bike => 11.,
            Mode::Car => self.roads[edge.road].2.max(1) as f64,
        };
        (edge.mm as f64 / (mph * 0.44704)).ceil() as u64
    }

    // One Dijkstra run per origin gives the directed costs to every other stop.
    fn legs(
        &self,
        start: usize,
        targets: &[usize],
        mode: Mode,
        priority: Priority,
        avoid: &[bool],
    ) -> Vec<Leg> {
        let mut dist = vec![u64::MAX; self.points.len()];
        let mut prev = vec![None; self.points.len()];
        let mut heap = BinaryHeap::from([Reverse((0, start))]);
        dist[start] = 0;
        let mut remaining = targets.len();
        while let Some(Reverse((cost, at))) = heap.pop() {
            if cost != dist[at] {
                continue;
            }
            remaining -= targets.iter().filter(|&&n| n == at).count();
            if remaining == 0 {
                break;
            }
            for &edge in &self.edges[at] {
                if edge.access & mode as u8 == 0 {
                    continue;
                }
                let base = match priority {
                    Priority::Shortest => edge.mm as u64,
                    Priority::Fastest => self.duration(edge, mode),
                    Priority::Quiet => {
                        // Road hierarchy is a proxy for traffic exposure while offline.
                        let factor = match self.roads[edge.road].1 {
                            5 => 9,
                            4 => 5,
                            3 => 3,
                            1 => 2,
                            _ => 1,
                        };
                        self.duration(edge, mode) * factor
                    }
                };
                let next = cost + base * if avoid[edge.to] { 20 } else { 1 };
                if next < dist[edge.to] {
                    dist[edge.to] = next;
                    prev[edge.to] = Some((at, edge));
                    heap.push(Reverse((next, edge.to)));
                }
            }
        }
        targets
            .iter()
            .map(|&target| {
                let mut path = Vec::new();
                let mut node = target;
                while let Some((from, edge)) = prev[node] {
                    path.push(edge);
                    node = from;
                }
                path.reverse();
                Leg {
                    cost: dist[target],
                    path,
                }
            })
            .collect()
    }

    pub fn route(
        &self,
        stops: &[Point],
        mode: Mode,
        priority: Priority,
        obstacles: &[Point],
    ) -> Result<Value, String> {
        let nodes = stops
            .iter()
            .map(|&p| self.snap(p, mode))
            .collect::<Result<Vec<_>, _>>()?;
        let avoid: Vec<_> = self
            .points
            .iter()
            .map(|&p| obstacles.iter().any(|&report| meters(p, report) <= 75.))
            .collect();
        let legs: Vec<_> = nodes[..nodes.len() - 1]
            .iter()
            .map(|&start| self.legs(start, &nodes, mode, priority, &avoid))
            .collect();
        let mut costs: Vec<Vec<_>> = legs
            .iter()
            .map(|row| row.iter().map(|leg| leg.cost).collect())
            .collect();
        costs.push(vec![]);
        let order = tour::order(&costs).ok_or("No connected route found.")?;
        let mut line = vec![self.points[nodes[0]]];
        let mut steps = Vec::new();
        let mut arrivals = vec![0];
        let (mut mm, mut ms) = (0_u64, 0_u64);
        let mut last = None;
        for pair in order.windows(2) {
            for &edge in &legs[pair[0]][pair[1]].path {
                let label = self.roads[edge.road].0.as_str();
                if last != Some(label) {
                    steps.push(json!({"index":line.len()-1, "street":label}));
                    last = Some(label);
                }
                line.push(self.points[edge.to]);
                mm += edge.mm as u64;
                ms += self.duration(edge, mode);
            }
            arrivals.push(line.len() - 1);
        }
        if mm == 0 {
            return Err("Choose different start and end locations.".into());
        }
        Ok(
            json!({"meters":mm/1000, "seconds":ms/1000, "line":line, "order":order,
                  "steps":steps, "arrivals":arrivals}),
        )
    }
}
