import AVFoundation
import CoreLocation
import SwiftUI

/// Foreground field testing only. A location fix is never sent to a server.
final class TripProgress: NSObject, ObservableObject, CLLocationManagerDelegate {
    @Published private(set) var location: CLLocation?
    @Published private(set) var error: String?
    @Published private(set) var tracking = false
    @Published var spoken = false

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

    func announce(_ street: String) {
        guard spoken, !street.isEmpty, street != lastStreet else { return }
        lastStreet = street
        speaker.stopSpeaking(at: .word)
        speaker.speak(AVSpeechUtterance(string: street))
    }
}

struct RoadReport: Identifiable {
    let id = UUID()
    let kind: String
    let point: [Double]
    let expires = Date().addingTimeInterval(1800)
}

extension Route {
    func street(at fix: CLLocation) -> String {
        var nearest = 0
        var best = Double.infinity
        for (index, point) in line.enumerated() {
            let dx = (point[0] - fix.coordinate.longitude) * 92_400
            let dy = (point[1] - fix.coordinate.latitude) * 111_195
            let squared = dx * dx + dy * dy
            if squared < best {
                nearest = index
                best = squared
            }
        }
        if best > 100 * 100 { return "Away from route" }
        if nearest == line.count - 1 && best < 20 * 20 { return "Arrived" }
        let name = steps.last(where: { $0.index <= nearest })?.street ?? ""
        return name.isEmpty ? "Follow route" : name
    }
}
