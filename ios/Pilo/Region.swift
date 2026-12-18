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
    var online: Bool { id == "usa" }
    var center: CLLocationCoordinate2D { .init(latitude: latitude, longitude: longitude) }
    var style: URL? {
        online ? URL(string: "https://tiles.openfreemap.org/styles/liberty") :
            Bundle.main.url(forResource: id + "-style", withExtension: "json", subdirectory: "Maps")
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
                          longitude: (b[0] + b[2]) / 2, latitude: (b[1] + b[3]) / 2)
        }.sorted { $0.title < $1.title }
    }()
}
