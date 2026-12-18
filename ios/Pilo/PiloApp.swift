import SwiftUI
import CoreLocation
import MapLibre
import GoogleSignIn

@main
struct PiloApp: App {
    var body: some Scene {
        WindowGroup {
            if !Region.packs.isEmpty {
                TripView()
                    .onOpenURL { url in _ = GIDSignIn.sharedInstance.handle(url) }
            } else {
                ContentUnavailableView("Offline maps unavailable", systemImage: "map",
                    description: Text("Reinstall Pilo with its bundled maps."))
            }
        }
    }
}

private struct Editing: Identifiable { let id: Int }

struct TripView: View {
    @State private var stops = [Place(placeholder: "Starting point"), Place(placeholder: "Destination")]
    private var region: Region { Region.covering(stops) }
    @State private var history: [SavedTrip] = []
    @State private var mapStatus = ""
    @State private var restored = false
    @State private var confirmClear = false
    @AppStorage("saveTrips") private var saveTrips = true
    @State private var server = AppConfig.initialServer
    @State private var showServer = false
    @State private var submittedServer = ""
    @State private var mode: Travel = .car
    @State private var routes: [Route] = []
    @State private var selected = 0
    @State private var editing: Editing?
    @State private var tappedAddress: Place?
    @State private var arrivalPicker = false
    @Environment(\.scenePhase) private var scenePhase
    @State private var mapCenter: CLLocationCoordinate2D?
    @State private var recenter = 0
    @AppStorage("onboarded") private var onboarded = false
    @AppStorage("appearance") private var appearance = "day"
    @AppStorage("onlineSuggestions") private var onlineSuggestions = true
    @AppStorage("speedAlert") private var speedAlert = false
    private var night: Bool { appearance == "night" }
    @State private var message = ""
    @StateObject private var progress = TripProgress()
    @StateObject private var community = Community()
    @State private var showAccount = false
    @State private var localReports: [RoadReport] = []
    @State private var reviewed: Set<String> = []
    private var reports: [RoadReport] { Array((localReports + community.shared).prefix(64)) }
    @State private var avoid: Set<Priority> = []
    @State private var showGPSNotice = false
    @State private var expanded = true
    @State private var startFromGPS = false
    @State private var plannedInputs: [String] = []
    @State private var rerouting: Task<Void, Never>?

    private var route: Route? {
        guard routes.indices.contains(selected), routes[selected].order.count == stops.count else { return nil }
        return routes[selected]
    }
    private var missingCoverage: Bool {
        guard server.isEmpty else { return false }
        guard !region.online, let fix = progress.nearby else { return region.online }
        let point = [fix.coordinate.longitude, fix.coordinate.latitude]
        return Region.covering([Place(location: point)]).online
    }

    private var inputs: [String] {
        var keys = stops.map { $0.id + ($0.arrival?.kind ?? "") } + [mode.rawValue, region.id, server]
        if !region.online {
            keys += avoid.map(\.rawValue).sorted()
            if !progress.tracking { keys += reports.map(\.id) }
        }
        return keys
    }

    var body: some View {
        VStack(spacing: 0) {
            RouteMap(region: region, server: server, route: route, fix: progress.location,
                     tracking: progress.tracking, locate: progress.nearby, recenter: recenter,
                     mode: mode, moved: { mapCenter = $0 },
                     destination: stops.last, save: saveTrips, night: night,
                     followZoom: progress.zoom) { tappedAddress = $0 }
                .id((server.isEmpty ? region.id : server) + (night ? "-night" : "-day"))
                .overlay(alignment: .bottomTrailing) {
                    Button {
                        if !progress.tracking { progress.locate(requestAccess: true) }
                        recenter += 1
                    } label: {
                        Image(systemName: "location.north.fill")
                            .frame(width: 46, height: 46).background(.regularMaterial, in: Circle())
                    }
                    .accessibilityLabel("Follow my location and heading")
                    .padding(.trailing, 12).padding(.bottom, 36)
                }
                .overlay(alignment: .topLeading) {
                    if mode == .car, let fix = progress.location, fix.speed >= 0, progress.eta != nil {
                        SpeedPanel(fix: fix, server: server, save: saveTrips).padding(12)
                    }
                }
                .overlay(alignment: .bottomLeading) {
                    HStack {
                        if !server.isEmpty {
                            Link("© Overture", destination: URL(string: "https://docs.overturemaps.org/attribution/")!)
                            Link("OpenFreeMap", destination: URL(string: "https://openfreemap.org/")!)
                            Link("OpenMapTiles", destination: URL(string: "https://openmaptiles.org/")!)
                            Link("Fix the map", destination: URL(string: "https://www.openstreetmap.org/fixthemap")!)
                        }
                        Link("© OpenStreetMap contributors",
                         destination: URL(string: "https://www.openstreetmap.org/copyright")!)
                    }
                        .font(.caption2).padding(4).background(.regularMaterial)
                }
            HStack {
                Label("Pilo", systemImage: "location.fill").font(.title.bold())
                Spacer()
                Menu("Saved trips") {
                    ForEach(history) { trip in
                        Button(trip.stops.map(\.name).joined(separator: " → ")) { restore(trip) }
                    }
                    Divider()
                    Picker("Appearance", selection: $appearance) {
                        Text("Light").tag("day")
                        Text("Night").tag("night")
                    }
                    Toggle("Highlight speeding", isOn: $speedAlert)
                    Toggle("Online search suggestions", isOn: $onlineSuggestions)
                    Toggle("Save trips automatically", isOn: $saveTrips)
                    Button("Clear saved trips", role: .destructive) { confirmClear = true }
                    if AppConfig.server.isEmpty && community.user == nil {
                        Button("Pilo server") { submittedServer = server; showServer = true }
                    }
                    Button(community.user ?? "Sign in or create account") {
                        showAccount = true
                    }
                }.disabled(progress.tracking)
                Button(expanded ? "Hide planner" : "Show planner",
                       systemImage: expanded ? "chevron.down" : "chevron.up") {
                    expanded.toggle()
                }.labelStyle(.iconOnly).frame(width: 44, height: 44)
            }.padding(.horizontal)
            if missingCoverage {
                Text("This area needs a Pilo server for maps and routing. Choose one in Saved trips.")
                    .font(.caption).foregroundStyle(.secondary).padding(.horizontal)
            }
            if !mapStatus.isEmpty { Text(mapStatus).font(.caption).foregroundStyle(.secondary) }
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
                                Label(stops[i].name + (stops[i].detail.hasPrefix("Estimated") ? " (estimated)" : ""),
                                      systemImage: i == 0 ? "circle.circle" : "mappin")
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            }
                            if i > 0 && i < stops.count - 1 {
                                Button("Remove", systemImage: "minus.circle") { stops.remove(at: i) }
                                    .labelStyle(.iconOnly)
                            }
                        }
                    }
                    if let destination = stops.last, destination.isSet, !progress.tracking,
                       !region.online || Region.serverURL(server) != nil {
                        Button(destination.arrival?.kind ?? "Choose arrival point", systemImage: "mappin.and.ellipse") {
                            arrivalPicker = true
                        }
                    }
                    if stops.count < 12 && stops.allSatisfy(\.isSet) {
                        Button("Add stop", systemImage: "plus.circle") { editing = Editing(id: stops.count) }
                    }
                    if let error = progress.error { Text(error).foregroundStyle(.secondary) }
                    if !message.isEmpty { Text(message).foregroundStyle(.secondary) }
                    ForEach(routes.indices, id: \.self) { i in
                        Button { selected = i } label: {
                            HStack {
                                Text(restored ? "Saved route" : region.online ? (i == 0 ? "Suggested" : "Alternate \(i)") : Priority.allCases[i].name).bold()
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
                            })).disabled(region.online || restored)
                        HStack {
                            if !progress.tracking {
                                Button("Start navigation") { showGPSNotice = true }
                                    .buttonStyle(.borderedProminent)
                            }
                            Spacer()
                            ShareLink(item: route.order.map { stops[$0].name }.joined(separator: " → ")) {
                                Label("Share stops", systemImage: "square.and.arrow.up")
                            }
                        }
                    }
                    if route == nil && !progress.tracking && stops.last?.isSet == true && !stops[0].isSet {
                        Button("Navigate from my location") { showGPSNotice = true }
                            .buttonStyle(.borderedProminent)
                    }
                    if !community.notice.isEmpty { Text(community.notice) }
                    ForEach(reports) { report in reportControls(report) }
                }.padding()
              }.frame(maxHeight: 365)
            }
        }
        .preferredColorScheme(night ? .dark : .light)
        .sheet(isPresented: $arrivalPicker) {
            if let stop = stops.last, stop.isSet {
                ArrivalPicker(place: stop, region: region, server: server, night: night, mode: mode) {
                    stops[stops.count - 1] = $0
                }
            }
        }
        .fullScreenCover(isPresented: Binding(get: { !onboarded }, set: { _ in })) {
            WelcomeView(community: community, server: $server) {
                onboarded = true
                progress.locate(requestAccess: $0)
            }
        }
        .task {
            if appearance == "auto" { appearance = "day" }
            if onboarded { progress.locate() }
            history = await TripLibrary.shared.list()
        }
        .task(id: server) {
            if AppConfig.server.isEmpty { UserDefaults.standard.set(server, forKey: "piloServer") }
            await community.restore(server: server)
        }
        .task(id: [route?.id.uuidString ?? "", server, String(saveTrips)]) {
            mapStatus = ""
            guard saveTrips, let route else { return }
            do {
                try await Task.sleep(for: .milliseconds(350))
                history = try await TripLibrary.shared.remember(stops, mode: mode, route: route,
                                                               started: progress.tracking)
                mapStatus = "Saving map…"
                let status = try await TripLibrary.shared.cacheMap(route, server: server, bundled: !region.online)
                if !Task.isCancelled { mapStatus = status }
            } catch {
                if !Task.isCancelled { mapStatus = "Offline map incomplete" }
            }
        }
        .alert(item: $tappedAddress) { address in
            Alert(title: Text(address.name), message: Text(address.detail),
                  primaryButton: .default(Text("Set destination")) { stops[stops.count - 1] = address },
                  secondaryButton: .cancel())
        }
        .confirmationDialog("Clear trips and cached maps?", isPresented: $confirmClear) {
            Button("Clear", role: .destructive) {
                Task {
                    do {
                        try await TripLibrary.shared.clear()
                        MLNOfflineStorage.shared.clearAmbientCache { _ in }
                        history = []
                        mapStatus = ""
                    } catch { message = error.localizedDescription }
                }
            }
        }
        .alert("Pilo server", isPresented: $showServer) {
            TextField("Pilo server URL", text: $submittedServer)
                .textInputAutocapitalization(.never).keyboardType(.URL)
            Button("Save") {
                if Region.serverURL(submittedServer) != nil {
                    server = submittedServer
                    message = ""
                } else { message = "Enter a valid HTTPS server address." }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Enter your HTTPS Pilo server. OpenFreeMap serves tiles. Photon receives searches. FOSSGIS receives stops and routing coordinates and may log them.")
        }
        .alert("Start navigation", isPresented: $showGPSNotice) {
            Button("Use my location") { startFromGPS = true; progress.start(mode: mode); expanded = false }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("For passenger testing only. Turn restrictions and lane guidance are incomplete.")
        }
        .onChange(of: scenePhase) { _, phase in
            guard phase == .active, onboarded else { return }
            progress.locate()
            if community.user == nil && !showAccount {
                Task { await community.restore(server: server) }
            }
        }
        .onChange(of: progress.location) { _, fix in
            guard let fix else { return }
            if startFromGPS && !stops.isEmpty {
                if let route, let origin = route.line.first,
                   CLLocation(latitude: origin[1], longitude: origin[0]).distance(from: fix) < 40 {
                    follow(route, at: fix)
                    if saveTrips {
                        Task {
                            if let entries = try? await TripLibrary.shared.remember(stops, mode: mode,
                                                                                   route: route, started: true) {
                                history = entries
                            }
                        }
                    }
                } else {
                    stops[0] = Place(location: [fix.coordinate.longitude, fix.coordinate.latitude])
                }
                startFromGPS = false
            } else if let route { follow(route, at: fix) }
        }
        .onChange(of: route?.id) { _, _ in
            if let route, let fix = progress.location { follow(route, at: fix) }
        }
        .onChange(of: progress.tracking) { _, tracking in
            UIApplication.shared.isIdleTimerDisabled = tracking
            if !tracking {
                rerouting?.cancel()
                rerouting = nil
                expanded = true
                startFromGPS = false
            }
        }
        .sheet(isPresented: $showAccount) {
            AccountView(community: community, server: $server)
        }
        .task(id: community.user) {
            while !Task.isCancelled {
                localReports.removeAll { $0.expires <= Date() }
                await community.refresh(region: "usa")
                try? await Task.sleep(for: .seconds(30))
            }
        }
        .sheet(item: $editing) { field in
            PlacePicker(region: region, server: server, history: history,
                        fallback: mapCenter ?? region.center, location: progress.nearby) { place in
                if field.id == stops.count { stops.insert(place, at: stops.count - 1) }
                else { stops[field.id] = place }
                editing = nil
            }.onAppear { progress.locate() }
        }
        .task(id: inputs) {
            if plannedInputs == inputs && !routes.isEmpty { return }
            if startFromGPS { return }
            restored = false
            routes = []
            guard stops.allSatisfy(\.isSet) else { message = ""; return }
            message = "Planning…"
            do {
                let result = try await Planner.shared.routes(stops, mode: mode, avoid: avoid,
                                                             reports: reports, region: region, server: server)
                try Task.checkCancellation()
                if selected >= result.count { selected = 0 }
                plannedInputs = inputs
                routes = result
                message = ""
            } catch {
                if Task.isCancelled { return }
                if let saved = history.first(where: { $0.matches(stops, mode) }) {
                    restore(saved)
                } else { message = error.localizedDescription }
            }
        }
    }

    private var arrivalGap: Double {
        guard let end = route?.line.last, let place = stops.last else { return 0 }
        return CLLocation(latitude: end[1], longitude: end[0]).distance(from:
            CLLocation(latitude: place.point[1], longitude: place.point[0]))
    }

    private func follow(_ current: Route, at fix: CLLocation) {
        guard rerouting == nil,
              let remaining = progress.update(current, fix: fix, arrivalGap: arrivalGap),
              !remaining.isEmpty else { return }
        let start = Place(location: [fix.coordinate.longitude, fix.coordinate.latitude])
        let revised = [start] + remaining.map { stops[$0] }
        // Retain the previous geometry until the new plan is available.
        rerouting = Task { @MainActor in
            defer { if !Task.isCancelled { rerouting = nil } }
            do {
                let result = try await Planner.shared.routes(revised, mode: mode, avoid: avoid,
                                                            reports: reports, region: Region.covering(revised), server: server)
                guard !Task.isCancelled, progress.tracking, route?.id == current.id else { return }
                restored = false
                if selected >= result.count { selected = 0 }
                stops = revised
                plannedInputs = inputs
                routes = result
                message = ""
            } catch {
                if !Task.isCancelled { message = "Unable to reroute. Retrying with GPS." }
            }
        }
    }

    private func restore(_ trip: SavedTrip) {
        stops = trip.stops
        mode = trip.mode
        selected = 0
        restored = true
        avoid.removeAll()
        plannedInputs = inputs
        routes = [trip.route]
        message = "Saved " + trip.used.formatted(date: .abbreviated, time: .omitted)
        expanded = true
    }

    private func reportControls(_ report: RoadReport) -> some View {
        HStack {
            Text(report.kind)
            Spacer()
            Button("Still here") { review(report, keep: true) }
            Button("Gone") { review(report, keep: false) }
        }
    }

    private func review(_ report: RoadReport, keep: Bool) {
        reviewed.insert(report.id)
        if let id = report.serverID {
            Task { await community.send(keep ? "confirm" : "clear", fields: ["id": id], region: "usa") }
        } else if let i = localReports.firstIndex(where: { $0.id == report.id }) {
            if keep { localReports[i].expires = Date().addingTimeInterval(1800) }
            else { localReports.remove(at: i) }
        }
    }

    private func reportHere(_ kind: String, fix: CLLocation) {
        let point = [fix.coordinate.longitude, fix.coordinate.latitude]
        if community.user != nil {
            let fields: [String: Any] = ["region": "usa", "kind": kind, "point": point]
            Task { await community.send("add", fields: fields, region: "usa") }
        } else {
            localReports.append(RoadReport(kind: kind, point: point))
        }
    }

    @ViewBuilder private var fieldControls: some View {
        VStack {
            if let fix = progress.location, route != nil {
                if rerouting != nil { Text("Finding a new route…") }
                else {
                    Text(progress.instruction).font(.headline)
                    if mode == .car && !progress.lanes.isEmpty { LaneStrip(lanes: progress.lanes) }
                    if progress.remainingMeters <= 220, let place = stops.last {
                        Text((place.detail.hasPrefix("Estimated") ? "Estimated · " : "") + place.name)
                            .font(.subheadline)
                        if let arrival = place.arrival { Text(arrival.kind).font(.caption.bold()) }
                        if arrivalGap >= 20 {
                            Text("Route ends \(Int((arrivalGap * 3.28084).rounded())) ft from pin").font(.caption)
                        }
                    }
                    Text(message.isEmpty ? progress.distance : message).font(.subheadline)
                }
                if let eta = progress.eta {
                    HStack {
                        Text(eta, style: .time).bold()
                        Text(String(format: "%.1f mi remaining", progress.remainingMeters / 1609.344))
                    }.font(.subheadline).monospacedDigit()
                }
                if let nearby = reports.first(where: { report in
                    !reviewed.contains(report.id) &&
                    CLLocation(latitude: report.point[1], longitude: report.point[0]).distance(from: fix) < 100
                }) { reportControls(nearby) }
                if !community.notice.isEmpty { Text(community.notice).font(.caption) }
                HStack {
                    Toggle("Speak turns", isOn: $progress.spoken)
                    Menu("Report here") {
                        ForEach(["Traffic", "Crash", "Police", "Road work"], id: \.self) { kind in
                            Button(kind) {
                                reportHere(kind, fix: fix)
                            }
                        }
                    }.disabled(reports.count >= 64)
                }
            } else {
                Text(progress.location == nil ? "Waiting for GPS…" : message)
            }
            Button("End trip") { progress.stop() }
        }.padding(.horizontal)
    }
}
