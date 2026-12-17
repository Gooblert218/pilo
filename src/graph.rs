use crate::{Mode, Point, Priority, Road, Turn, tour};
use serde_json::{Value, json};
use std::{
    cmp::Reverse,
    collections::{BTreeMap, BinaryHeap},
};

#[derive(Clone, Copy)]
struct Edge {
    to: usize,
    car_state: usize,
    road: usize,
    access: u8,
    mm: u32,
}

pub struct Graph {
    points: Vec<Point>,
    roads: Vec<Road>,
    edges: Vec<Vec<Edge>>,
    connected: Vec<u8>,
    cells: BTreeMap<(i32, i32), Vec<usize>>,
}

// 0.005° is about 450 m east-west across the Georgia packs.
fn cell([lon, lat]: Point) -> (i32, i32) {
    ((lon * 200.).floor() as i32, (lat * 200.).floor() as i32)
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

// At a restricted junction, the arrival road determines which exits are
// legal. Split just those approaches into extra search states. Keep the
// original point ID for geometry, stop matching, and non-car travel.
fn restrict_turns(edges: &mut Vec<Vec<Edge>>, turns: Vec<Turn>) {
    let mut rules: BTreeMap<(usize, usize), Vec<Turn>> = BTreeMap::new();
    for turn in turns {
        rules.entry((turn.1, turn.0)).or_default().push(turn);
    }
    let mut approaches = Vec::new();
    let count = edges.len();
    for (from, list) in edges.iter_mut().enumerate() {
        for edge in list {
            if let Some(restrictions) = rules.get(&(edge.to, edge.road)) {
                edge.car_state = count + approaches.len();
                approaches.push((from, edge.to, restrictions));
            }
        }
    }
    // Clone after assigning every arrival state, including adjacent junctions.
    for (from, via, restrictions) in approaches {
        let legal = edges[via]
            .iter()
            .copied()
            .filter(|exit| {
                restrictions
                    .iter()
                    .all(|&Turn(incoming, _, outgoing, only, uturn)| {
                        let matches = exit.road == outgoing
                            && (incoming != outgoing || !uturn || exit.to == from);
                        matches == only
                    })
            })
            .collect();
        edges.push(legal);
    }
}

impl Graph {
    pub fn new(points: Vec<Point>, mut roads: Vec<Road>, turns: Vec<Turn>) -> Result<Self, String> {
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
                            car_state: to,
                            road,
                            access,
                            mm,
                        });
                    }
                }
            }
        }
        let connected = components(&edges);
        restrict_turns(&mut edges, turns);
        for road in &mut roads {
            road.5 = Vec::new();
        }
        let mut cells: BTreeMap<_, Vec<_>> = BTreeMap::new();
        for (i, &point) in points.iter().enumerate() {
            cells.entry(cell(point)).or_default().push(i);
        }
        Ok(Self {
            cells,
            points,
            roads,
            edges,
            connected,
        })
    }

    fn nearby(&self, point: Point, radius: f64) -> impl Iterator<Item = (f64, usize)> + '_ {
        let (x, y) = cell(point);
        (x.saturating_sub(2)..=x.saturating_add(2))
            .flat_map(move |i| {
                (y.saturating_sub(2)..=y.saturating_add(2))
                    .filter_map(move |j| self.cells.get(&(i, j)))
            })
            .flatten()
            .map(move |&i| (meters(self.points[i], point), i))
            .filter(move |(d, _)| *d <= radius)
    }

    fn snap(&self, point: Point, mode: Mode) -> Result<usize, String> {
        self.nearby(point, 450.)
            .filter(|(_, i)| self.connected[*i] & mode as u8 != 0)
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
        conditions: &[u8],
    ) -> Vec<Leg> {
        let mut dist = vec![u64::MAX; self.edges.len()];
        let mut prev = vec![None; self.edges.len()];
        let mut heap = BinaryHeap::from([Reverse((0, start, start))]);
        let mut arrivals = vec![None; targets.len()];
        dist[start] = 0;
        let mut remaining = targets.len();
        while let Some(Reverse((cost, at, point))) = heap.pop() {
            if cost != dist[at] {
                continue;
            }
            for (index, &target) in targets.iter().enumerate() {
                if target == point && arrivals[index].is_none() {
                    arrivals[index] = Some(at);
                    remaining -= 1;
                }
            }
            if remaining == 0 {
                break;
            }
            for &edge in &self.edges[at] {
                if edge.access & mode as u8 == 0 {
                    continue;
                }
                let busy = conditions[edge.to] & 1 != 0;
                let base = match priority {
                    Priority::Shortest => edge.mm as u64,
                    Priority::Fastest => self.duration(edge, mode) * if busy { 4 } else { 1 },
                    Priority::Quiet => {
                        // Road hierarchy is a proxy for traffic exposure while offline.
                        let factor = match self.roads[edge.road].1 {
                            5 => 9,
                            4 => 5,
                            3 => 3,
                            1 => 2,
                            _ => 1,
                        };
                        self.duration(edge, mode) * factor * if busy { 16 } else { 1 }
                    }
                };
                let next = cost + base * if conditions[edge.to] & 2 != 0 { 20 } else { 1 };
                let state = if matches!(mode, Mode::Car) {
                    edge.car_state
                } else {
                    edge.to
                };
                if next < dist[state] {
                    dist[state] = next;
                    prev[state] = Some((at, edge));
                    heap.push(Reverse((next, state, edge.to)));
                }
            }
        }
        arrivals
            .into_iter()
            .map(|target| {
                let mut path = Vec::new();
                let Some(target) = target else {
                    return Leg {
                        cost: u64::MAX,
                        path,
                    };
                };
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
        traffic: &[Point],
    ) -> Result<Value, String> {
        let nodes = stops
            .iter()
            .map(|&p| self.snap(p, mode))
            .collect::<Result<Vec<_>, _>>()?;
        let mut conditions = vec![0; self.points.len()];
        if matches!(mode, Mode::Car) {
            for &point in traffic {
                for (_, i) in self.nearby(point, 120.) {
                    conditions[i] |= 1;
                }
            }
        }
        for &point in obstacles {
            for (_, i) in self.nearby(point, 75.) {
                conditions[i] |= 2;
            }
        }
        let legs: Vec<_> = nodes[..nodes.len() - 1]
            .iter()
            .map(|&start| self.legs(start, &nodes, mode, priority, &conditions))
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
                ms += self.duration(edge, mode) * if conditions[edge.to] & 1 != 0 { 4 } else { 1 };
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
