import SwiftUI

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

    var body: some View {
        VStack(spacing: 0) {
            RouteMap(route: routes.indices.contains(selected) ? routes[selected] : nil)
                .overlay(alignment: .bottomLeading) {
                    Link("© OpenStreetMap contributors",
                         destination: URL(string: "https://www.openstreetmap.org/copyright")!)
                        .font(.caption2).padding(4).background(.regularMaterial)
                }
            ScrollView {
                VStack(spacing: 12) {
                    HStack {
                        Label("Pilo", systemImage: "location.fill").font(.title.bold())
                        Spacer()
                        Text("Atlanta, GA").foregroundStyle(.secondary)
                    }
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
                }.padding()
            }.frame(maxHeight: 410)
        }
        .sheet(item: $editing) { field in
            PlacePicker { place in
                if field.id == stops.count { stops.insert(place, at: stops.count - 1) }
                else { stops[field.id] = place }
                editing = nil
            }
        }
        .task(id: stops.map(\.id) + [mode.rawValue]) {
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
                let result = try await Planner.shared.routes(stops, mode: mode)
                try Task.checkCancellation()
                routes = result
                message = ""
            } catch {
                if !Task.isCancelled { message = error.localizedDescription }
            }
        }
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
