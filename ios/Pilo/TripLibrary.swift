import CoreLocation
import Foundation
import MapLibre

struct SavedTrip: Codable, Identifiable {
    var id = UUID()
    let stops: [Place]
    let mode: Travel
    let route: Route
    var used = Date()
    var count = 0

    var score: Double {
        Double(1 + min(count, 20)) * pow(2, used.timeIntervalSinceNow / (14 * 86400))
    }

    func matches(_ places: [Place], _ travel: Travel) -> Bool {
        guard travel == mode, stops.count == places.count else { return false }
        for i in places.indices {
            let a = places[i].point, b = stops[i].point
            guard a.count == 2, b.count == 2 else { return false }
            let first = CLLocation(latitude: a[1], longitude: a[0])
            let second = CLLocation(latitude: b[1], longitude: b[0])
            if first.distance(from: second) >= (i == 0 ? 40 : 5) { return false }
        }
        return true
    }
}

/// Keep geometry outside the evictable tile cache so GPS guidance survives
/// storage pressure. Downloads and JSON encoding stay off the main actor.
actor TripLibrary {
    static let shared = TripLibrary()
    private let folder = URL.applicationSupportDirectory.appendingPathComponent("PiloTrips")
    private let tiles = URLCache(memoryCapacity: 4_000_000, diskCapacity: 100_000_000,
                                 directory: URL.cachesDirectory.appendingPathComponent("PiloTiles"))
    private var revision = 0
    private let network = URLSession(configuration: .ephemeral)
    private var index: URL { folder.appendingPathComponent("trips.json") }
    private lazy var history = (try? JSONDecoder().decode([SavedTrip].self, from: Data(contentsOf: index))) ?? []

    func list() -> [SavedTrip] { history.sorted { $0.score > $1.score } }

    func clear() throws {
        revision += 1
        if FileManager.default.fileExists(atPath: index.path) {
            try FileManager.default.removeItem(at: index)
        }
        tiles.removeAllCachedResponses()
        history = []
    }

    func remember(_ stops: [Place], mode: Travel, route: Route, started: Bool) throws -> [SavedTrip] {
        try Task.checkCancellation()
        let previous = history.first { $0.matches(stops, mode) }
        var trip = SavedTrip(stops: stops, mode: mode, route: route)
        trip.count = (previous?.count ?? 0) + (started ? 1 : 0)
        history = [trip] + list().filter { $0.id != previous?.id }.prefix(11)
        var directory = folder
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var flags = URLResourceValues()
        flags.isExcludedFromBackup = true
        try directory.setResourceValues(flags)
        try JSONEncoder().encode(history).write(to: index, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        return list()
    }

    private func corridor(_ line: [[Double]]) -> [String] {
        var paths = ["glyphs/0-255?font=Noto%20Sans%20Regular",
                     "glyphs/8192-8447?font=Noto%20Sans%20Regular"]
        var seen = Set<String>()
        var previous: (Double, Double)?
        for point in line {
            let lat = point[1] * .pi / 180
            let x = (point[0] + 180) / 360 * 16384
            let y = (1 - asinh(tan(lat)) / .pi) * 8192
            let (a,b) = previous ?? (x,y)
            let count = max(1, Int(ceil(8 * max(abs(x-a), abs(y-b)))))
            let margin = 0.07 + 420 / (2446 * cos(lat))
            for step in 1...count {
                let t = Double(step) / Double(count)
                let u = a + t * (x-a), v = b + t * (y-b)
                for i in Int(floor(u-margin))...Int(floor(u+margin)) {
                    for j in Int(floor(v-margin))...Int(floor(v+margin)) {
                        let key = "tiles/14/\((i+16384)%16384)/\(j)"
                        if seen.insert(key).inserted { paths.append(key) }
                        if paths.count > 2900 { return paths }
                    }
                }
            }
            previous = (x,y)
        }
        let addresses = paths.filter { $0.hasPrefix("tiles/14/") }.map {
            $0.replacingOccurrences(of: "tiles/14/", with: "addresses/")
        }
        let buildings = addresses.map {
            $0.replacingOccurrences(of: "addresses/", with: "tiles/buildings/")
        }
        return paths + addresses + buildings
    }

    // Only read address buckets from routes on this phone. No network activity
    // or graph decoding is required for a saved street address.
    func suggestions(_ query: String, server: String) throws -> [Place] {
        guard let base = Region.serverURL(server),
              let number = query.split(separator: " ").first, number.first?.isNumber == true else { return [] }
        let marker = Data(("[\"" + String(number) + " ").utf8)
        let terms = query.lowercased().split { !$0.isLetter && !$0.isNumber }
        var matches = [Place]()
        var seen = Set<String>()
        for trip in list() {
            for path in corridor(trip.route.line) where path.hasPrefix("addresses/") && seen.insert(path).inserted {
                try Task.checkCancellation()
                let request = URLRequest(url: base.appendingPathComponent(path))
                guard let bytes = tiles.cachedResponse(for: request)?.data, bytes.range(of: marker) != nil,
                      let rows = try? JSONDecoder().decode([Place].self, from: bytes) else { continue }
                for row in rows where row.name.hasPrefix(String(number) + " ") {
                    let words = (row.name + " " + row.detail).lowercased().split { !$0.isLetter && !$0.isNumber }
                    if terms.allSatisfy({ term in words.contains(where: { $0.hasPrefix(term) }) }) {
                        matches.append(row)
                    }
                    if matches.count >= 10 { return matches }
                }
            }
        }
        return matches
    }

    private func cachedTile(_ request: URLRequest) -> CachedURLResponse? {
        guard let hit = tiles.cachedResponse(for: request) else { return nil }
        if request.url?.path.contains("/addresses/") == true && hit.data == Data("[]".utf8) {
            let saved = hit.userInfo?["saved"] as? Date ?? .distantPast
            if saved.timeIntervalSinceNow < -3600 { return nil }
        }
        return hit
    }

    func speedRoads(_ path: String, server: String, save: Bool) async -> [LimitRoad] {
        guard let base = Region.serverURL(server) else { return [] }
        let request = URLRequest(url: base.appendingPathComponent(path), timeoutInterval: 8)
        let token = revision
        let hit = cachedTile(request)
        let saved = hit?.userInfo?["saved"] as? Date ?? .distantPast
        var bytes = hit?.data
        if saved.timeIntervalSinceNow < -14 * 86400,
           let (body, response) = try? await network.data(for: request),
           (response as? HTTPURLResponse)?.statusCode == 200 {
            bytes = body
            if save && token == revision && !Task.isCancelled {
                saveTile(body, response: response, request: request)
            }
        }
        guard let bytes else { return [] }
        return (try? JSONDecoder().decode([LimitRoad].self, from: bytes)) ?? []
    }

    private func saveTile(_ data: Data, response: URLResponse, request: URLRequest) {
        let cached = CachedURLResponse(response: response, data: data,
                                       userInfo: ["saved": Date()], storagePolicy: .allowed)
        tiles.storeCachedResponse(cached, for: request)
    }

    func addresses(_ paths: [String], server: String, save: Bool) async throws -> [Place] {
        guard let base = Region.serverURL(server) else { return [] }
        var places = [Place]()
        let token = revision
        for path in paths {
            try Task.checkCancellation()
            let request = URLRequest(url: base.appendingPathComponent(path), timeoutInterval: 12)
            let body: Data
            if let hit = cachedTile(request) {
                body = hit.data
            } else {
                guard let (data, response) = try? await network.data(for: request),
                      (response as? HTTPURLResponse)?.statusCode == 200 else { continue }
                body = data
                if save && token == revision && !Task.isCancelled {
                    saveTile(body, response: response, request: request)
                }
            }
            places += try JSONDecoder().decode([Place].self, from: body).filter { $0.isSet }
        }
        return places
    }

    func cacheMap(_ route: Route, server: String, bundled: Bool) async throws -> String {
        guard let base = Region.serverURL(server) else {
            return bundled ? "Map on device" : "Route saved · Map unavailable"
        }
        let token = revision
        let paths = corridor(route.line)
        var bytes = 0
        for path in paths.prefix(2900) {
            try Task.checkCancellation()
            guard token == revision, bytes < 46_000_000,
                  let url = URL(string: base.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + "/" + path)
            else { return "Route saved · Partial map" }
            let request = URLRequest(url: url, timeoutInterval: 12)
            let data: Data
            if let hit = cachedTile(request) {
                data = hit.data
            } else {
                let (body, response) = try await network.data(for: request)
                try Task.checkCancellation()
                guard token == revision, (response as? HTTPURLResponse)?.statusCode == 200
                else { return "Route saved · Partial map" }
                bytes += body.count
                saveTile(body, response: response, request: request)
                data = body
            }
            if path.hasPrefix("addresses/") { continue }
            await MainActor.run {
                MLNOfflineStorage.shared.preload(data, for: url, modifiedOn: nil,
                    expiresOn: Date().addingTimeInterval(14 * 86400), eTag: nil, mustRevalidate: false)
            }
        }
        return paths.count > 2900 ? "Route saved · Partial map" : "Map cached"
    }
}
