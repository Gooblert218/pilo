import SwiftUI
import CoreLocation
import MapLibre

struct LimitRoad: Decodable {
    let mph: Int?
    let line: [[Double]]

    init(from decoder: Decoder) throws {
        var values = try decoder.unkeyedContainer()
        mph = try values.decodeIfPresent(Int.self)
        line = try values.decode([[Double]].self)
    }

    static func limit(_ roads: [LimitRoad], at fix: CLLocation) -> Int? {
        guard fix.course >= 0, fix.horizontalAccuracy <= 16 else { return nil }
        let c = fix.coordinate
        let east = 111195 * cos(c.latitude * .pi / 180)
        let heading = fix.course * .pi / 180
        var matches: [(distance: Double, mph: Int?)] = []
        for road in roads {
            var gap = Double.infinity
            for (a, b) in zip(road.line, road.line.dropFirst()) where a.count == 2 && b.count == 2 {
                let dx = (b[0] - a[0]) * east, dy = (b[1] - a[1]) * 111195
                let length = hypot(dx, dy)
                guard length > 0, abs(dx * sin(heading) + dy * cos(heading)) >= 0.92 * length else { continue }
                let x = (c.longitude - a[0]) * east, y = (c.latitude - a[1]) * 111195
                let t = min(1, max(0, (x * dx + y * dy) / (length * length)))
                gap = min(gap, hypot(x - t * dx, y - t * dy))
            }
            if gap < 13 { matches.append((gap, road.mph)) }
        }
        guard let best = matches.min(by: { $0.distance < $1.distance }), best.distance <= 8,
              !matches.contains(where: { $0.mph != best.mph && $0.distance - best.distance < 4 })
        else { return nil }
        return best.mph
    }
}

struct SpeedPanel: View {
    let fix: CLLocation
    let server: String
    let save: Bool
    @AppStorage("speedAlert") private var alert = false
    @State private var roads = [LimitRoad]()
    @State private var loaded = ""
    private var key: String {
        let x = Int((fix.coordinate.longitude + 180) / 360 * 16384)
        let y = Int((1 - asinh(tan(fix.coordinate.latitude * .pi / 180)) / .pi) * 8192)
        return "tiles/limits/\(x)/\(y)"
    }

    var body: some View {
        let speed = Int((fix.speed * 2.23694).rounded())
        let limit = loaded == key ? LimitRoad.limit(roads, at: fix) : nil
        HStack {
            VStack(spacing: 0) {
                Text("\(speed)").font(.title.bold()).monospacedDigit()
                Text("mph").font(.caption)
            }
            .foregroundStyle(alert && speed > (limit ?? Int.max) ? Color.red : Color.primary)
            .padding(10).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14))
            if let limit {
                VStack(spacing: 0) {
                    Text("LIMIT").font(.caption2.bold())
                    Text("\(limit)").font(.title2.bold())
                }.padding(6).foregroundStyle(.black).background(.white, in: RoundedRectangle(cornerRadius: 6))
            }
        }
        .task(id: key) {
            let path = key
            let result = await TripLibrary.shared.speedRoads(path, server: server, save: save)
            if !Task.isCancelled {
                roads = result
                loaded = path
            }
        }
    }
}

struct LaneStrip: View {
    let lanes: [Route.Lane]
    private let arrows = ["straight":"↑", "left":"←", "right":"→", "slight left":"↖",
                          "slight right":"↗", "sharp left":"↙", "sharp right":"↘", "uturn":"↶"]
    var body: some View {
        HStack(spacing: 3) {
            ForEach(lanes.indices, id: \.self) { i in
                let lane = lanes[i]
                Text(lane.indications.map { arrows[$0] ?? "·" }.joined())
                    .font(.title3.bold()).minimumScaleFactor(0.5).lineLimit(1)
                    .frame(maxWidth: 52, minHeight: 32)
                    .foregroundStyle(lane.valid ? Color.white : Color.secondary)
                    .background(lane.valid ? Color.blue : Color.clear, in: RoundedRectangle(cornerRadius: 6))
                    .accessibilityLabel("Lane \(i + 1) from left" + (lane.valid ? ", recommended" : ""))
            }
        }
    }
}

struct ArrivalPicker: View {
    let place: Place
    let region: Region
    let server: String
    let night: Bool
    let apply: (Place) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var center: CLLocationCoordinate2D
    @State private var kind: String

    init(place: Place, region: Region, server: String, night: Bool, mode: Travel,
         apply: @escaping (Place) -> Void) {
        self.place = place
        self.region = region
        self.server = server
        self.night = night
        self.apply = apply
        _center = State(initialValue: .init(latitude: place.point[1], longitude: place.point[0]))
        _kind = State(initialValue: place.arrival?.kind ?? (mode == .car ? "Driveway" : "Entrance"))
    }

    var body: some View {
        let origin = place.arrival?.original ?? place.point
        let point = CLLocation(latitude: center.latitude, longitude: center.longitude)
        let gap = point.distance(from: CLLocation(latitude: origin[1], longitude: origin[0]))
        NavigationStack {
            ArrivalMap(center: $center, style: region.style(server: server, night: night))
                .overlay {
                    Image(systemName: "mappin.circle.fill").font(.system(size: 40))
                        .foregroundStyle(.white, .red).offset(y: -20).allowsHitTesting(false)
                }
                .overlay(alignment: .bottomLeading) {
                    Text("© OpenStreetMap contributors · OpenFreeMap · Overture Maps")
                        .font(.caption2).padding(4).background(.regularMaterial)
                }
                .navigationTitle(place.name).navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                    if place.arrival != nil {
                        ToolbarItem(placement: .confirmationAction) {
                            Button("Reset") { apply(Place(place, at: origin, kind: nil)); dismiss() }
                        }
                    }
                }
            VStack(spacing: 12) {
                Text(gap > 1000 ? "Choose a spot within 0.6 mi." : "Drag the map to position the pin.")
                Picker("Arrival point", selection: $kind) {
                    ForEach(["Driveway", "Entrance", "Parking"], id: \.self) { Text($0) }
                }.pickerStyle(.segmented)
                Button("Use this spot") {
                    apply(Place(place, at: [center.longitude, center.latitude], kind: kind))
                    dismiss()
                }.buttonStyle(.borderedProminent).disabled(gap > 1000)
            }.padding()
        }
    }
}

private struct ArrivalMap: UIViewRepresentable {
    @Binding var center: CLLocationCoordinate2D
    let style: URL?

    final class Coordinator: NSObject, MLNMapViewDelegate {
        let center: Binding<CLLocationCoordinate2D>
        init(_ center: Binding<CLLocationCoordinate2D>) { self.center = center }
        func mapView(_ mapView: MLNMapView, regionDidChangeAnimated animated: Bool) {
            center.wrappedValue = mapView.centerCoordinate
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator($center) }
    func makeUIView(context: Context) -> MLNMapView {
        let map = MLNMapView(frame: .zero, styleURL: style)
        map.setCenter(center, zoomLevel: 18.4, animated: false)
        map.delegate = context.coordinator
        return map
    }
    func updateUIView(_ map: MLNMapView, context: Context) {}
}
