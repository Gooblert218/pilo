import Foundation

struct Place: Codable, Identifiable {
    struct Arrival: Codable {
        let kind: String
        let original: [Double]
    }
    var arrival: Arrival?
    let name: String
    let detail: String
    let point: [Double]
    var id: String { "\(name)@\(point)" }
    var isSet: Bool { point.count == 2 }

    init(_ place: Place, at point: [Double], kind: String?) {
        name = place.name
        detail = place.detail
        self.point = point
        if let kind {
            arrival = Arrival(kind: kind, original: place.arrival?.original ?? place.point)
        }
    }

    init(name: String, detail: String, point: [Double]) {
        self.name = name
        self.detail = detail
        self.point = point
    }

    init(placeholder: String) {
        name = placeholder
        detail = ""
        point = []
    }

    init(location: [Double]) {
        name = "My location"
        detail = "GPS"
        point = location
    }

    func encode(to encoder: Encoder) throws {
        var fields = encoder.unkeyedContainer()
        try fields.encode(name)
        try fields.encode(detail)
        try fields.encode(point)
        if let arrival { try fields.encode(arrival) }
    }

    init(from decoder: Decoder) throws {
        var fields = try decoder.unkeyedContainer()
        name = try fields.decode(String.self)
        detail = try fields.decode(String.self)
        point = try fields.decode([Double].self)
        if !fields.isAtEnd { arrival = try fields.decodeIfPresent(Arrival.self) }
    }
}

struct Route: Codable, Identifiable {
    struct Lane: Codable {
        let valid: Bool
        let indications: [String]
    }
    struct Step: Codable {
        let index: Int
        let street: String
        let modifier: String?
        let maneuver: String?
        let exit: Int?
        let lanes: [Lane]?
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

enum Travel: String, CaseIterable, Codable { case car, bike, walk }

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
    private var loaded: String?
    private let api = URLSession(configuration: .ephemeral, delegate: NoRedirects(), delegateQueue: nil)

    private func call<T: Decodable>(_ body: [String: Any], in region: Region) throws -> T {
        if loaded != region.id {
            guard let file = Bundle.main.path(forResource: region.id, ofType: "json", inDirectory: "Maps"),
                  file.withCString({ pilo_load($0) }) else {
                throw Failure(error: "Map unavailable")
            }
            loaded = region.id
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

    private func remote<T: Decodable>(_ body: [String: Any], server: String, path: String = "national") async throws -> T {
        guard let base = Region.serverURL(server) else {
            throw Failure(error: "Enter the HTTPS URL of your Pilo server.")
        }
        var request = URLRequest(url: base.appendingPathComponent(path))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, response) = try await api.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else {
            throw Failure(error: "Could not plan online. Check the server and selected locations.")
        }
        return try JSONDecoder().decode(T.self, from: data)
    }

    func suggestions(_ query: String, server: String, near: [Double]?) async throws -> [Place] {
        var body: [String: Any] = ["query": query]
        body["near"] = near
        return try await remote(body, server: server, path: "addresses/search")
    }

    func search(_ query: String, in region: Region, server: String, near: [Double]? = nil) async throws -> [Place] {
        var body: [String: Any] = ["action": "search", "query": query]
        body["near"] = near
        if query.isEmpty { return [] }
        if region.online && server.isEmpty { return try await Photon.shared.search(query, near: near) }
        if region.online { return try await remote(body, server: server) }
        return try call(body, in: region)
    }

    func routes(_ stops: [Place], mode: Travel, avoid: Set<Priority>, reports: [RoadReport],
                region: Region, server: String) async throws -> [Route] {
        if region.online {
            let result: [Route] = try await remote(["action": "route", "mode": mode.rawValue,
                                                    "stops": stops.map(\.point)], server: server)
            guard !result.isEmpty, result.count <= 3, result.allSatisfy({ route in
                route.order.sorted() == Array(stops.indices) && route.line.count >= 2 &&
                route.line.allSatisfy { $0.count == 2 } &&
                route.arrivals.count == stops.count && route.arrivals.allSatisfy { route.line.indices.contains($0) } &&
                route.steps.allSatisfy { route.line.indices.contains($0.index) }
            }) else { throw Failure(error: "Invalid route response") }
            return result
        }
        return try Priority.allCases.map { priority in
            try Task.checkCancellation()
            return try call(["action": "route", "mode": mode.rawValue,
                             "traffic": reports.filter { $0.kind == "Traffic" }.map(\.point),
                             "obstacles": avoid.contains(priority) ? reports.map(\.point) : [],
                             "priority": priority.rawValue, "stops": stops.map(\.point)], in: region)
        }
    }
}
