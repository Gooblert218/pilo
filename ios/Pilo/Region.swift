import Foundation
import CoreLocation

struct Region: Identifiable, Hashable {
    struct Info: Decodable {
        let name: String
        let state: String
        let bounds: [Double]
    }

    let id: String
    let title: String
    let longitude: Double
    let latitude: Double
    var bounds: [Double] = []
    var online: Bool { id == "usa" }
    var center: CLLocationCoordinate2D { .init(latitude: latitude, longitude: longitude) }
    static func covering(_ stops: [Place]) -> Region {
        let points = stops.filter(\.isSet).map(\.point)
        return packs.first { pack in
            let b = pack.bounds
            return points.allSatisfy { b[0] <= $0[0] && $0[0] <= b[2] && b[1] <= $0[1] && $0[1] <= b[3] }
        } ?? usa
    }

    func style(server: String, night: Bool = false) -> URL? {
        let suffix = night ? "-night" : ""
        if let origin = Region.serverURL(server),
           let path = Bundle.main.url(forResource: "streets" + suffix, withExtension: "json", subdirectory: "Maps"),
           let template = try? String(contentsOf: path, encoding: .utf8) {
            let base = origin.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            let style = template.replacingOccurrences(of: "pilo://", with: base + "/")
            let file = FileManager.default.temporaryDirectory.appendingPathComponent("streets" + suffix + ".json")
            do {
                try style.write(to: file, atomically: true, encoding: .utf8)
                return file
            } catch { return nil }
        }
        return Bundle.main.url(forResource: id + "-style" + suffix, withExtension: "json", subdirectory: "Maps")
    }

    static func serverURL(_ server: String) -> URL? {
        guard let url = URL(string: server), let host = url.host, !host.isEmpty, url.path.isEmpty || url.path == "/",
              url.query == nil, url.fragment == nil, url.user == nil, url.password == nil,
              url.scheme == "https" || (url.scheme == "http" && ["localhost", "127.0.0.1"].contains(host))
        else { return nil }
        return url
    }

    static let usa = Region(id: "usa", title: "United States", longitude: -98.5, latitude: 39)
    static let packs: [Region] = {
        guard let url = Bundle.main.url(forResource: "regions", withExtension: "json", subdirectory: "Maps"),
              let data = try? Data(contentsOf: url),
              let catalog = try? JSONDecoder().decode([String: Info].self, from: data) else { return [] }
        return catalog.compactMap { key, info -> Region? in
            let b = info.bounds
            guard b.count == 4 else { return nil }
            return Region(id: key, title: "\(info.name), \(info.state)",
                          longitude: (b[0] + b[2]) / 2, latitude: (b[1] + b[3]) / 2, bounds: b)
        }.sorted { $0.title < $1.title }
    }()
}
