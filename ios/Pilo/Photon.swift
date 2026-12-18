import Foundation

/// Guest builds without a configured Pilo server use the same US search provider.
/// An unreachable configured server never causes a switch to a different origin.
actor Photon {
    static let shared = Photon()
    private let client = URLSession(configuration: .ephemeral, delegate: NoRedirects(), delegateQueue: nil)
    private var nextRequest = Date.distantPast

    private struct Response: Decodable {
        let features: [Feature]
        struct Feature: Decodable {
            struct Geometry: Decodable { let coordinates: [Double] }
            let geometry: Geometry
            let properties: Properties
        }
        struct Properties: Decodable {
            let countrycode, name, housenumber, street, city, state, postcode: String?
        }
    }

    func search(_ query: String, near: [Double]?) async throws -> [Place] {
        guard (3...190).contains(query.utf8.count) else { return [] }
        var url = URLComponents(string: "https://photon.komoot.io/api/")!
        var items = ["q": query, "lang": "en", "limit": "20", "countrycode": "US"]
        if let near, near.count == 2 {
            items["lon"] = String(near[0])
            items["lat"] = String(near[1])
            items["location_bias_scale"] = "0.1"
        }
        url.queryItems = items.map { URLQueryItem(name: $0.key, value: $0.value) }
        guard let endpoint = url.url else { throw URLError(.badURL) }
        var request = URLRequest(url: endpoint, timeoutInterval: 10)
        request.setValue("PiloNavigation/0.2 (iOS development)", forHTTPHeaderField: "User-Agent")
        while nextRequest > Date() {
            try await Task.sleep(for: .seconds(max(0, nextRequest.timeIntervalSinceNow)))
        }
        try Task.checkCancellation()
        nextRequest = Date().addingTimeInterval(1.1)
        let (bytes, response) = try await client.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
        let rows = try JSONDecoder().decode(Response.self, from: bytes)
        return rows.features.compactMap { feature in
            let p = feature.properties
            guard p.countrycode == "US", feature.geometry.coordinates.count == 2 else { return nil }
            let address = [p.housenumber, p.street].compactMap { $0 }.joined(separator: " ")
            let name = p.name ?? address
            let detail = [address, p.city, p.state, p.postcode].compactMap { $0 }
                .filter { !$0.isEmpty && $0 != name }.joined(separator: ", ")
            return Place(name: name, detail: detail, point: feature.geometry.coordinates)
        }
    }
}
