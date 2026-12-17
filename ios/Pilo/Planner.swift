import Foundation

struct Place: Decodable, Identifiable {
    let name: String
    let detail: String
    let point: [Double]
    var id: String { "\(name)@\(point)" }

    init(location: [Double]) {
        name = "My location"
        detail = "GPS"
        point = location
    }

    init(from decoder: Decoder) throws {
        var fields = try decoder.unkeyedContainer()
        name = try fields.decode(String.self)
        detail = try fields.decode(String.self)
        point = try fields.decode([Double].self)
    }
}

struct Route: Decodable, Identifiable {
    struct Step: Decodable {
        let index: Int
        let street: String
    }
    let steps: [Step]
    let line: [[Double]]
    let seconds: Int
    let meters: Int
    let order: [Int]
    let arrivals: [Int]
    let id = UUID()
    enum CodingKeys: CodingKey { case line, seconds, meters, order, arrivals, steps }
}

enum Travel: String, CaseIterable { case car, bike, walk }

enum Priority: String, CaseIterable {
    case fastest, shortest, quiet
    var name: String { self == .quiet ? "Quieter roads" : rawValue.capitalized }
}

private struct Failure: Decodable, LocalizedError {
    let error: String
    var errorDescription: String? { error }
}

actor Planner {
    static let shared = Planner()
    private var loaded = false

    private func call<T: Decodable>(_ body: [String: Any]) throws -> T {
        if !loaded {
            guard let file = Bundle.main.path(forResource: "atlanta", ofType: "json"),
                  file.withCString({ pilo_load($0) }) else {
                throw Failure(error: "Atlanta map unavailable")
            }
            loaded = true
        }
        let bytes = try JSONSerialization.data(withJSONObject: body)
        let json = String(decoding: bytes, as: UTF8.self)
        guard let pointer = json.withCString({ pilo_request($0) }) else {
            throw Failure(error: "Planner unavailable")
        }
        defer { pilo_free(pointer) }
        let result = Data(String(cString: pointer).utf8)
        let decoder = JSONDecoder()
        if let failure = try? decoder.decode(Failure.self, from: result) { throw failure }
        return try decoder.decode(T.self, from: result)
    }

    func search(_ query: String) throws -> [Place] {
        try call(["action": "search", "query": query])
    }

    func routes(_ stops: [Place], mode: Travel, avoid: Set<Priority>, reports: [RoadReport]) throws -> [Route] {
        try Priority.allCases.map { priority in
            try Task.checkCancellation()
            return try call(["action": "route", "mode": mode.rawValue,
                             "traffic": reports.filter { $0.kind == "Traffic" }.map(\.point),
                             "obstacles": avoid.contains(priority) ? reports.map(\.point) : [],
                             "priority": priority.rawValue, "stops": stops.map(\.point)])
        }
    }
}
