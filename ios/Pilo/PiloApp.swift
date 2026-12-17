import SwiftUI
import CoreLocation

@main
struct PiloApp: App {
    var body: some Scene {
        WindowGroup { TripView() }
    }
}

private struct Editing: Identifiable { let id: Int }

struct TripView: View {
    @State private var stops: [Place] = []
    @State private var mode: Travel = .car
    @State private var routes: [Route] = []
    @State private var selected = 0
    @State private var editing: Editing?
    @State private var message = ""
    @StateObject private var progress = TripProgress()
    @State private var reports: [RoadReport] = []
    @State private var avoid: Set<Priority> = []
    @State private var showGPSNotice = false
    @State private var expanded = true
    @State private var startFromGPS = false

    private var route: Route? {
        guard routes.indices.contains(selected), routes[selected].order.count == stops.count else { return nil }
        return routes[selected]
    }
    private var inputs: [String] {
        stops.map(\.id) + [mode.rawValue] + avoid.map(\.rawValue).sorted() + reports.map { $0.id.uuidString }
    }

    var body: some View {
        VStack(spacing: 0) {
            RouteMap(route: route, tracking: progress.tracking && progress.location != nil)
                .overlay(alignment: .bottomLeading) {
                    Link("© OpenStreetMap contributors",
                         destination: URL(string: "https://www.openstreetmap.org/copyright")!)
                        .font(.caption2).padding(4).background(.regularMaterial)
                }
            HStack {
                Label("Pilo", systemImage: "location.fill").font(.title.bold())
                Spacer()
                Text("Atlanta, GA").foregroundStyle(.secondary)
                Button(expanded ? "Hide planner" : "Show planner",
                       systemImage: expanded ? "chevron.down" : "chevron.up") {
                    expanded.toggle()
                }.labelStyle(.iconOnly).frame(width: 44, height: 44)
            }.padding(.horizontal)
            if progress.tracking { fieldControls }
            if expanded {
              ScrollView {
                VStack(spacing: 12) {
                    Picker("Mode", selection: $mode) {
                        ForEach(Travel.allCases, id: \.self) { value in
                            Text(value.rawValue.capitalized).tag(value)
                        }
                    }.pickerStyle(.segmented)
                    ForEach(stops.indices, id: \.self) { i in
                        HStack {
                            Button { editing = Editing(id: i) } label: {
                                Label(stops[i].name, systemImage: i == 0 ? "circle.circle" : "mappin")
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            }
                            if i > 0 && i < stops.count - 1 {
                                Button("Remove", systemImage: "minus.circle") { stops.remove(at: i) }
                                    .labelStyle(.iconOnly)
                            }
                        }
                    }
                    if stops.count >= 2 && stops.count < 12 {
                        Button("Add stop", systemImage: "plus.circle") { editing = Editing(id: stops.count) }
                    }
                    if let error = progress.error { Text(error).foregroundStyle(.secondary) }
                    if !message.isEmpty { Text(message).foregroundStyle(.secondary) }
                    ForEach(routes.indices, id: \.self) { i in
                        Button { selected = i } label: {
                            HStack {
                                Text(Priority.allCases[i].name).bold()
                                Spacer()
                                Text(String(format: "%.1f mi", Double(routes[i].meters) / 1609.344))
                                Text("\(max(1, (routes[i].seconds + 30) / 60)) min").bold()
                            }
                            .padding(12)
                            .background(selected == i ? Color.blue.opacity(0.12) : Color.clear,
                                        in: RoundedRectangle(cornerRadius: 12))
                        }
                    }
                    if let route {
                        let priority = Priority.allCases[selected]
                        Toggle("Account for obstacles", isOn: Binding(
                            get: { avoid.contains(priority) },
                            set: { enabled in
                                if enabled { avoid.insert(priority) }
                                else { avoid.remove(priority) }
                            }))
                        HStack {
                            if !progress.tracking {
                                Button("GPS field test") { showGPSNotice = true }
                                    .buttonStyle(.borderedProminent)
                            }
                            Spacer()
                            ShareLink(item: route.order.map { stops[$0].name }.joined(separator: " → ")) {
                                Label("Share stops", systemImage: "square.and.arrow.up")
                            }
                        }
                    }
                    ForEach(reports) { report in
                        HStack {
                            Text(report.kind)
                            Spacer()
                            Button("Gone") { reports.removeAll { $0.id == report.id } }
                        }
                    }
                }.padding()
              }.frame(maxHeight: 365)
            }
        }
        .alert("GPS field test", isPresented: $showGPSNotice) {
            Button("Use my location") { startFromGPS = true; progress.start() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("For passenger testing only. Turn restrictions and lane guidance are incomplete.")
        }
        .onChange(of: progress.location) { _, fix in
            guard let fix else { return }
            if startFromGPS && !stops.isEmpty {
                stops[0] = Place(location: [fix.coordinate.longitude, fix.coordinate.latitude])
                startFromGPS = false
            } else if let route { progress.announce(route.street(at: fix)) }
        }
        .task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(30))
                reports.removeAll { $0.expires <= Date() }
            }
        }
        .sheet(item: $editing) { field in
            PlacePicker { place in
                if field.id == stops.count { stops.insert(place, at: stops.count - 1) }
                else { stops[field.id] = place }
                editing = nil
            }
        }
        .task(id: inputs) {
            routes = []
            message = "Planning…"
            do {
                if stops.isEmpty {
                    let start = try await Planner.shared.search("Georgia Aquarium")
                    let end = try await Planner.shared.search("Piedmont Park")
                    guard let first = start.first, let last = end.first else {
                        message = "Sample locations unavailable"
                        return
                    }
                    stops = [first, last]
                    return
                }
                let result = try await Planner.shared.routes(stops, mode: mode, avoid: avoid, reports: reports)
                try Task.checkCancellation()
                routes = result
                message = ""
            } catch {
                if !Task.isCancelled { message = error.localizedDescription }
            }
        }
    }

    @ViewBuilder private var fieldControls: some View {
        VStack {
            if let fix = progress.location, let route {
                Text(route.street(at: fix)).font(.headline)
                HStack {
                    Toggle("Speak streets", isOn: $progress.spoken)
                    Menu("Report here") {
                        ForEach(["Traffic", "Crash", "Police", "Road work"], id: \.self) { kind in
                            Button(kind) {
                                reports.append(RoadReport(kind: kind, point: [fix.coordinate.longitude, fix.coordinate.latitude]))
                            }
                        }
                    }.disabled(reports.count >= 64)
                }
            } else {
                Text(progress.location == nil ? "Waiting for GPS…" : message)
            }
            Button("End GPS test") { progress.stop() }
        }.padding(.horizontal)
    }
}

private struct PlacePicker: View {
    let choose: (Place) -> Void
    @State private var query = ""
    @State private var results: [Place] = []
    @State private var errorMessage = ""

    var body: some View {
        NavigationStack {
            List(results) { place in
                Button { choose(place) } label: {
                    VStack(alignment: .leading) {
                        Text(place.name)
                        Text(place.detail).font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
            .overlay { if !errorMessage.isEmpty { Text(errorMessage) } }
            .navigationTitle("Search Atlanta")
            .searchable(text: $query)
            .task(id: query) {
                do {
                    let places = try await Planner.shared.search(query)
                    try Task.checkCancellation()
                    results = places
                    errorMessage = places.isEmpty && !query.isEmpty ? "No match in Atlanta" : ""
                } catch {
                    if !Task.isCancelled { errorMessage = error.localizedDescription }
                }
            }
        }
    }
}
