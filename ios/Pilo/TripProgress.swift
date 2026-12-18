import AVFoundation
import CoreLocation
import SwiftUI

/// Foreground GPS. Online planning sends the starting fix with the trip.
final class TripProgress: NSObject, ObservableObject, CLLocationManagerDelegate {
    @Published private(set) var location: CLLocation?
    @Published private(set) var error: String?
    @Published private(set) var tracking = false
    @Published var spoken = false
    @Published private(set) var instruction = ""
    @Published private(set) var distance = ""
    @Published private(set) var remainingMeters = 0.0
    @Published private(set) var eta: Date?
    private var guidance: Guidance?
    private var misses = 0
    private var retryAfter = Date.distantPast

    private let manager = CLLocationManager()
    private let speaker = AVSpeechSynthesizer()
    private var lastStreet: String?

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
        lastStreet = nil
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
        guard tracking, let fix = locations.last, (0...65).contains(fix.horizontalAccuracy),
              abs(fix.timestamp.timeIntervalSinceNow) < 15 else { return }
        error = nil
        location = fix
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        self.error = error.localizedDescription
    }

    // Return the remaining stop indices only after sustained deviation.
    func update(_ route: Route, fix: CLLocation) -> [Int]? {
        if guidance?.route.id != route.id {
            guidance = Guidance(route)
            lastStreet = nil
            misses = 0
        }
        guard let guidance else { return nil }
        if !guidance.match(fix) {
            eta = nil
            instruction = "Off route"
            distance = "Checking your position"
            misses += 1
            guard misses >= 3, Date() >= retryAfter else { return nil }
            misses = 0
            retryAfter = Date().addingTimeInterval(20)
            return guidance.remainingStops
        }
        misses = 0
        let turn = guidance.nextTurn
        instruction = turn.text
        distance = turn.distance
        announce(instruction, distance: distance)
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
        guard spoken, !street.isEmpty, street != lastStreet else { return }
        lastStreet = street
        speaker.stopSpeaking(at: .word)
        speaker.speak(AVSpeechUtterance(string: distance.isEmpty ? street : "In \(distance), \(street)"))
    }
}
