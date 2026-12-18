import AVFoundation
import CoreLocation
import SwiftUI

enum TrackingPolicy {
    // Keep compass heading while walking. Separate thresholds avoid toggling
    // between GPS course and heading for each fix in stop-and-go traffic.
    static func useCourse(mode: Travel, fix: CLLocation, previous: Bool) -> Bool {
        mode != .walk && fix.course >= 0 && fix.horizontalAccuracy <= 30 &&
            fix.speed >= (previous ? 2.0 : 3.5)
    }
}

/// Foreground GPS. Online planning sends the starting fix with the trip.
final class TripProgress: NSObject, ObservableObject, CLLocationManagerDelegate {
    @Published private(set) var nearby: CLLocation?
    @Published private(set) var location: CLLocation?
    @Published private(set) var error: String?
    @Published private(set) var tracking = false
    @Published var spoken = false {
        didSet { if !spoken { speaker.stopSpeaking(at: .immediate) } }
    }
    @Published private(set) var zoom = 17.2
    @Published private(set) var lanes = [Route.Lane]()
    @Published private(set) var instruction = ""
    @Published private(set) var distance = ""
    @Published private(set) var remainingMeters = 0.0
    @Published private(set) var eta: Date?
    private var guidance: Guidance?
    private var misses = 0
    private var retryAfter = Date.distantPast

    private var locating = false
    private var expiry: Task<Void, Never>?
    private var lastFixTime = Date.distantPast
    private let manager = CLLocationManager()
    private let speaker = AVSpeechSynthesizer()
    private var cues = Set<String>()
    private var offSince: Date?

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyBest
        manager.distanceFilter = kCLDistanceFilterNone
    }

    // Fetch a fresh search origin without starting navigation or a background watch.
    func locate(requestAccess: Bool = false) {
        guard !tracking, !locating else { return }
        switch manager.authorizationStatus {
        case .authorizedWhenInUse, .authorizedAlways:
            locating = true
            manager.desiredAccuracy = kCLLocationAccuracyNearestTenMeters
            manager.requestLocation()
        case .notDetermined where requestAccess:
            locating = true
            manager.requestWhenInUseAuthorization()
        case .denied, .restricted:
            nearby = nil
            if requestAccess { error = "Enable location in Settings to find nearby places." }
        default: break
        }
    }

    func start(mode: Travel) {
        locating = false
        manager.activityType = mode == .car ? .automotiveNavigation : .fitness
        manager.desiredAccuracy = mode == .car ? kCLLocationAccuracyBestForNavigation : kCLLocationAccuracyBest
        error = nil
        tracking = true
        if manager.authorizationStatus == .notDetermined {
            manager.requestWhenInUseAuthorization()
        } else {
            locationManagerDidChangeAuthorization(manager)
        }
    }

    func stop() {
        expiry?.cancel()
        manager.stopUpdatingLocation()
        tracking = false
        lastFixTime = .distantPast
        location = nil
        cues.removeAll()
        lanes = []
        zoom = 17.2
        offSince = nil
        guidance = nil
        misses = 0
        retryAfter = .distantPast
        instruction = ""
        distance = ""
        eta = nil
        speaker.stopSpeaking(at: .immediate)
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        if !tracking {
            if locating && manager.authorizationStatus != .notDetermined {
                locating = false
                locate(requestAccess: true)
            }
            if [.denied, .restricted].contains(manager.authorizationStatus) { nearby = nil }
            return
        }
        switch manager.authorizationStatus {
        case .authorizedWhenInUse, .authorizedAlways:
            manager.startUpdatingLocation()
        case .denied, .restricted:
            error = "Enable location access in Settings to follow a trip."
            stop()
        default: break
        }
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let fix = locations.last else { return }
        locating = false
        if (0...3000).contains(fix.horizontalAccuracy), abs(fix.timestamp.timeIntervalSinceNow) < 60 {
            nearby = fix
            error = nil
        }
        guard tracking, fix.timestamp > lastFixTime else { return }
        guard (0...65).contains(fix.horizontalAccuracy), abs(fix.timestamp.timeIntervalSinceNow) < 15 else {
            if let location, abs(location.timestamp.timeIntervalSinceNow) < 3 { return }
            lostFix()
            return
        }
        error = nil
        lastFixTime = fix.timestamp
        location = fix
        expiry?.cancel()
        expiry = Task { @MainActor [weak self] in
            do { try await Task.sleep(for: .seconds(12)) } catch { return }
            guard let self, self.tracking, self.location?.timestamp == fix.timestamp else { return }
            self.lostFix()
        }
    }

    private func lostFix() {
        expiry?.cancel()
        location = nil
        lanes = []
        eta = nil
        misses = 0
        offSince = nil
        speaker.stopSpeaking(at: .immediate)
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        locating = false
        guard tracking else { return }
        lostFix()
        self.error = error.localizedDescription
    }

    // Return the remaining stop indices only after sustained deviation.
    func update(_ route: Route, fix: CLLocation, arrivalGap: Double) -> [Int]? {
        if guidance?.route.id != route.id {
            guidance = Guidance(route)
            cues.removeAll()
            offSince = nil
            misses = 0
        }
        guard let guidance else { return nil }
        if !guidance.match(fix) {
            eta = nil
            lanes = []
            instruction = "Off route"
            distance = "Checking your position"
            guard fix.horizontalAccuracy <= 40 else {
                misses = 0
                offSince = nil
                return nil
            }
            if offSince == nil { offSince = fix.timestamp }
            misses += 1
            guard misses >= 3, fix.timestamp.timeIntervalSince(offSince ?? fix.timestamp) >= 4,
                  Date() >= retryAfter else { return nil }
            misses = 0
            offSince = nil
            retryAfter = Date().addingTimeInterval(20)
            return guidance.remainingStops
        }
        misses = 0
        offSince = nil
        let turn = guidance.nextTurn
        let speed = max(0, fix.speed)
        let meters = guidance.nextMeters
        let cruise = max(0.67, 2 - max(0, speed - 8) * 0.065)
        let fraction = max(0, min(1, (meters - 45) / max(140, speed * 12)))
        let scale = 2.35 + (cruise - 2.35) * fraction
        let target = log2(scale * 40075016 * cos(fix.coordinate.latitude * .pi / 180) / 512)
        zoom = 0.55 * zoom + 0.45 * target
        lanes = meters < max(250, speed * 22) && guidance.remainingMeters > 12 ? guidance.lanes : []
        instruction = guidance.remainingMeters <= 12 && arrivalGap >= 20 ? "End of route" : turn.text
        distance = turn.distance
        let stage = meters > max(300, speed * 18) ? "ahead" : meters > max(30, speed * 4) ? "approach" : "near"
        let key = guidance.remainingMeters <= 12 ? "arrived" : "\(guidance.cueTarget)/\(stage)"
        if spoken && cues.insert(key).inserted {
            announce(instruction, distance: stage == "near" ? "" : distance)
        }
        remainingMeters = guidance.remainingMeters
        if remainingMeters <= 12 {
            eta = nil
            expiry?.cancel()
            manager.stopUpdatingLocation()
            UIApplication.shared.isIdleTimerDisabled = false
        } else {
            eta = Date().addingTimeInterval(guidance.remainingSeconds)
        }
        return nil
    }

    private func announce(_ street: String, distance: String) {
        guard !street.isEmpty else { return }
        speaker.stopSpeaking(at: .word)
        let units = distance.replacingOccurrences(of: " ft", with: " feet").replacingOccurrences(of: " mi", with: " miles")
        speaker.speak(AVSpeechUtterance(string: units.isEmpty ? street : "In \(units), \(street)"))
    }
}
