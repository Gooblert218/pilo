import AVFoundation
import CoreLocation
import SwiftUI

/// Foreground GPS. Online planning sends the starting fix with the trip.
final class TripProgress: NSObject, ObservableObject, CLLocationManagerDelegate {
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

    private let manager = CLLocationManager()
    private let speaker = AVSpeechSynthesizer()
    private var cues = Set<String>()
    private var offSince: Date?

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyBest
        manager.distanceFilter = 8
    }

    func start() {
        error = nil
        tracking = true
        if manager.authorizationStatus == .notDetermined {
            manager.requestWhenInUseAuthorization()
        } else {
            locationManagerDidChangeAuthorization(manager)
        }
    }

    func stop() {
        manager.stopUpdatingLocation()
        tracking = false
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
        guard tracking else { return }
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
        guard tracking, let fix = locations.last else { return }
        guard (0...65).contains(fix.horizontalAccuracy), abs(fix.timestamp.timeIntervalSinceNow) < 15 else {
            lostFix()
            return
        }
        error = nil
        location = fix
    }

    private func lostFix() {
        location = nil
        lanes = []
        eta = nil
        misses = 0
        offSince = nil
        speaker.stopSpeaking(at: .immediate)
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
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
