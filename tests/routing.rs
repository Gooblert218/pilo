use pilo::Engine;
use serde_json::{Value, json};

fn engine() -> Engine {
    // A short one-way road, a longer fast bypass and a walking shortcut.
    let region = json!({
        "points": [[-84.40,33.76], [-84.398,33.76], [-84.396,33.76],
                   [-84.398,33.762],[-84.398,33.7598]],
        "roads": [
            ["Main", 2, 15, 7, 6, [0,1,2]],
            ["Bypass", 4, 45, 3, 3, [0,3,2]],
            ["Trail", 0, 1, 4, 4, [0,4,2]]
        ],
        "places": []
    });
    Engine::load(region.to_string().as_bytes()).unwrap()
}

fn trip(mode: &str, priority: &str) -> Value {
    json!({"action":"route", "mode":mode, "priority":priority,
           "stops":[[-84.40,33.76], [-84.396,33.76]]})
}

fn street(req: Value) -> String {
    engine().request(&req.to_string()).unwrap()["steps"][0]["street"]
        .as_str()
        .unwrap()
        .to_string()
}

#[test]
fn fastest_and_shortest_are_different_objectives() {
    assert_eq!(street(trip("car", "fastest")), "Bypass");
    assert_eq!(street(trip("car", "shortest")), "Main");
    assert_eq!(street(trip("car", "quiet")), "Main");
}

#[test]
fn honors_direction_and_mode() {
    for (mode, expected) in [("car", "Bypass"), ("bike", "Main"), ("walk", "Main")] {
        let mut request = trip(mode, "shortest");
        request["stops"].as_array_mut().unwrap().reverse();
        assert_eq!(street(request), expected);
    }
}

#[test]
fn active_report_changes_the_path() {
    let mut request = trip("car", "shortest");
    request["obstacles"] = json!([[-84.398, 33.76]]);
    assert_eq!(street(request), "Bypass");
}

#[test]
fn rejects_missing_map_data_and_invalid_trips() {
    for stops in [
        json!([]),
        json!([[0, 0], [1, 1]]),
        json!([[-84.40, 33.76], [-84.40, 33.76]]),
    ] {
        let mut request = trip("car", "fastest");
        request["stops"] = stops;
        assert!(engine().request(&request.to_string()).is_err());
    }
}

#[test]
fn bundled_atlanta_trip_works_for_all_modes() {
    let engine = Engine::load(&std::fs::read("data/atlanta.json").unwrap()).unwrap();
    let lookup = |name| {
        let request = json!({"action":"search","query":name});
        engine.request(&request.to_string()).unwrap()[0][2].clone()
    };
    let stops = [
        lookup("225 Baker St"),
        lookup("Fox Theatre"),
        lookup("Piedmont Park"),
    ];
    for mode in ["car", "walk", "bike"] {
        let mut request = trip(mode, "fastest");
        request["stops"] = json!(stops);
        let result = engine.request(&request.to_string()).unwrap();
        assert!(result["meters"].as_u64().unwrap() > 3000);
        assert_eq!(result["order"], json!([0, 1, 2]));
        assert_eq!(result["arrivals"].as_array().unwrap().len(), 3);
    }
}
