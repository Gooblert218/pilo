import CoreLocation
import SwiftUI

struct PlaceMatch: Identifiable {
    let place: Place
    let meters: Double
    let relevance: Int
    var id: String { place.id }
    var distance: String {
        if meters < 160 { return "\(Int((meters * 3.28084).rounded())) ft" }
        return String(format: "%.1f mi", meters / 1609.344)
    }
}

enum PlaceSearch {
    static func words(_ text: String) -> [String] {
        text.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: Locale(identifier: "en_US"))
            .split { !$0.isLetter && !$0.isNumber }.map(String.init)
    }

    static func canonical(_ input: String) -> String {
        let name = input.trimmingCharacters(in: .whitespacesAndNewlines)
        switch words(name).joined() {
        case "racetrac", "racetrack": return "RaceTrac"
        case "burgerking": return "Burger King"
        case "chickfila": return "Chick-fil-A"
        case "mcdonalds": return "McDonald's"
        case "7eleven", "seveneleven": return "7-Eleven"
        default: return name
        }
    }

    static func hint(_ location: CLLocation) -> [Double] {
        let point = location.coordinate
        return [point.longitude, point.latitude].map { ($0 * 100).rounded() / 100 }
    }

    static func ranked(_ places: [Place], query: String, origin: CLLocation) -> [PlaceMatch] {
        let terms = words(canonical(query))
        let target = terms.joined()
        let number = terms.first.flatMap { Int($0) }
        var candidates = [PlaceMatch]()
        for place in places where place.isSet && !place.name.isEmpty {
            let coordinate = CLLocationCoordinate2D(latitude: place.point[1], longitude: place.point[0])
            guard CLLocationCoordinate2DIsValid(coordinate) else { continue }
            let point = CLLocation(latitude: coordinate.latitude, longitude: coordinate.longitude)
            let name = words(place.name)
            let label = name.joined()
            let description = name + words(place.detail)
            let classRank: Int
            if target.isEmpty || label == target { classRank = 0 }
            else if label.hasPrefix(target) { classRank = 1 }
            else if terms.allSatisfy({ term in description.contains { $0.hasPrefix(term) } }) { classRank = 2 }
            else if label.contains(target) { classRank = 3 }
            else { classRank = 4 }
            let wrongNumber = number != nil && terms.count > 1 && name.first != terms.first
            let score = (wrongNumber ? 20 : 0) + classRank * 2 + (place.detail.hasPrefix("Estimated") ? 1 : 0)
            candidates.append(PlaceMatch(place: place, meters: point.distance(from: origin), relevance: score))
        }
        func precedes(_ lhs: PlaceMatch, _ rhs: PlaceMatch) -> Bool {
            if lhs.relevance != rhs.relevance { return lhs.relevance < rhs.relevance }
            if lhs.meters != rhs.meters { return lhs.meters < rhs.meters }
            return lhs.id < rhs.id
        }
        candidates.sort(by: precedes)
        var results = [PlaceMatch]()
        for hit in candidates {
            let point = hit.place.point
            let duplicate = results.firstIndex { other in
                let p = other.place.point
                guard abs(p[1] - point[1]) < 0.0005, words(other.place.name) == words(hit.place.name)
                else { return false }
                let gap = CLLocation(latitude: p[1], longitude: p[0]).distance(from:
                    CLLocation(latitude: point[1], longitude: point[0]))
                let a = other.place.detail, b = hit.place.detail
                return gap < 5 || (gap < 50 && !a.isEmpty && !b.isEmpty && (a.hasSuffix(b) || b.hasSuffix(a)))
            }
            if let duplicate {
                let original = results[duplicate]
                if original.relevance == hit.relevance && original.place.detail.count < hit.place.detail.count {
                    results[duplicate] = hit
                }
            } else { results.append(hit) }
            if results.count == 40 { break }
        }
        return results.sorted(by: precedes)
    }
}

struct PlacePicker: View {
    let region: Region
    let server: String
    let history: [SavedTrip]
    let fallback: CLLocationCoordinate2D
    let location: CLLocation?
    let choose: (Place) -> Void
    @State private var query = ""
    @State private var submitted = false
    @State private var results: [PlaceMatch] = []
    @State private var status = ""
    @State private var busy = false
    @AppStorage("onlineSuggestions") private var onlineSuggestions = true

    private var current: CLLocation? {
        guard let location, abs(location.timestamp.timeIntervalSinceNow) < 120 else { return nil }
        return location
    }
    private var origin: CLLocation {
        current ?? CLLocation(latitude: fallback.latitude, longitude: fallback.longitude)
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(results) { hit in
                        Button { choose(hit.place) } label: {
                            HStack(spacing: 12) {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(hit.place.name).font(.headline).foregroundStyle(.primary)
                                    if !hit.place.detail.isEmpty {
                                        Text(hit.place.detail).font(.subheadline).foregroundStyle(.secondary)
                                    }
                                }
                                Spacer()
                                Text(hit.distance).font(.subheadline.monospacedDigit())
                            }.padding(.vertical, 4)
                        }
                    }
                    if busy { ProgressView() }
                    if !status.isEmpty { Text(status).foregroundStyle(.secondary) }
                } header: {
                    Text(current == nil ? "Distance from map center" : "Distance from you")
                } footer: {
                    Text("Online suggestions use the search text and approximate area. Turn them off in Saved trips.")
                }
            }
            .navigationTitle("Find a place")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $query, prompt: "Business, address or city")
            .onSubmit(of: .search) { submitted = true }
            .onChange(of: query) { _, _ in submitted = false }
            .task(id: [query, String(submitted), String(current?.timestamp.timeIntervalSince1970 ?? 0)]) {
                await search()
            }
        }
    }

    @MainActor private func search() async {
        let term = PlaceSearch.canonical(query)
        let origin = self.origin
        let immediate = submitted
        let near = PlaceSearch.hint(origin)
        let numbered = term.first?.isNumber == true && term != "7-Eleven"
        var places = history.flatMap(\.stops).filter {
            $0.detail != "GPS" && (term.isEmpty || ($0.name + " " + $0.detail).localizedCaseInsensitiveContains(term))
        }
        results = PlaceSearch.ranked(places, query: term, origin: origin)
        status = ""
        busy = !term.isEmpty
        defer { if !Task.isCancelled { busy = false } }
        guard !term.isEmpty else {
            if results.isEmpty { status = "Try a name like Burger King or RaceTrac." }
            return
        }
        do {
            if !immediate { try await Task.sleep(for: .milliseconds(160)) }
            if !region.online {
                places += (try? await Planner.shared.search(term, in: region, server: server)) ?? []
            }
            if numbered && term.contains(" ") {
                places += (try? await TripLibrary.shared.suggestions(term, server: server)) ?? []
            }
            try Task.checkCancellation()
            results = PlaceSearch.ranked(places, query: term, origin: origin)
            if term.count >= 3 && (immediate || onlineSuggestions) {
                if !immediate { try await Task.sleep(for: .milliseconds(440)) }
                if numbered && !immediate {
                    if !server.isEmpty {
                        places += try await Planner.shared.suggestions(term, server: server, near: near)
                    }
                } else {
                    places += try await Planner.shared.search(term, in: .usa, server: server, near: near)
                }
                try Task.checkCancellation()
                results = PlaceSearch.ranked(places, query: term, origin: origin)
            }
            if results.isEmpty {
                status = submitted ? "No matches. Try adding a city or ZIP." : "Press Search for more places."
            }
        } catch {
            guard !Task.isCancelled else { return }
            status = results.isEmpty ? "Online search unavailable. Try again." : "Showing saved and local matches."
        }
    }
}
