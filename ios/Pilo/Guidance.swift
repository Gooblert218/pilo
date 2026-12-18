import CoreLocation
import Foundation

/// Cumulative meters align instructions, stop arrivals and noisy GPS fixes.
final class Guidance {
    let route: Route
    private let lengths: [Double]
    private var progress = 0.0
    private var segment = 0

    init(_ route: Route) {
        self.route = route
        var distances = [0.0]
        for (a, b) in zip(route.line, route.line.dropFirst()) {
            let east = (b[0] - a[0]) * cos((a[1] + b[1]) * .pi / 360)
            distances.append(distances.last! + hypot(east, b[1] - a[1]) * 111_195)
        }
        lengths = distances
    }

    var remainingStops: [Int] {
        zip(route.order, route.arrivals).compactMap { index, vertex in
            lengths[vertex] > progress + 12 ? index : nil
        }
    }

    var remainingMeters: Double { max(0, (lengths.last ?? 0) - progress) }

    private var upcoming: Route.Step? {
        route.steps.first { lengths[$0.index] > progress + 5 }
    }
    private var stopAt: Double {
        route.arrivals.first { lengths[$0] > progress + 12 }.map { lengths[$0] } ?? lengths.last ?? 0
    }
    var nextMeters: Double {
        max(0, min(stopAt, upcoming.map { lengths[$0.index] } ?? stopAt) - progress)
    }
    var cueTarget: Int { Int((progress + nextMeters).rounded()) }
    var lanes: [Route.Lane] {
        guard let step = upcoming, lengths[step.index] < stopAt else { return [] }
        return step.lanes ?? []
    }

    var remainingSeconds: TimeInterval {
        Double(route.seconds) * remainingMeters / max(1, lengths.last ?? 0)
    }

    func match(_ fix: CLLocation) -> Bool {
        guard route.line.count > 1 else { return false }
        let lat = fix.coordinate.latitude
        let lon = fix.coordinate.longitude
        let scale = 111_195 * cos(lat * .pi / 180)
        var offset = Double.infinity
        var best = Double.infinity
        var match = segment
        var at = progress
        let end = route.arrivals.first { lengths[$0] > progress + 20 } ?? (route.line.count - 1)
        var start = min(segment, end)
        while start > 0 && lengths[start] > progress - 70 { start -= 1 }
        for i in start..<end {
            if lengths[i] > progress + 600 && offset < 40 { break }
            let a = route.line[i], b = route.line[i + 1]
            let x = (lon - a[0]) * scale, y = (lat - a[1]) * 111_195
            let dx = (b[0] - a[0]) * scale, dy = (b[1] - a[1]) * 111_195
            let t = max(0, min(1, (x * dx + y * dy) / max(0.001, dx * dx + dy * dy)))
            let gap = hypot(x - t * dx, y - t * dy)
            let meters = lengths[i] + t * (lengths[i + 1] - lengths[i])
            let score = gap + min(25, abs(meters - progress) * 0.02)
            if score < best {
                best = score
                offset = gap
                match = i
                at = meters
            }
        }
        guard offset < max(32, fix.horizontalAccuracy * 1.35) else { return false }
        segment = match
        progress = at
        return true
    }

    var nextTurn: (text: String, distance: String) {
        if remainingMeters <= 12 { return ("Arrived", "") }
        let step = upcoming
        let turnDistance = step.map { lengths[$0.index] - progress } ?? remainingMeters
        let stop = route.arrivals.firstIndex { lengths[$0] > progress + 12 }
        let stopDistance = stop.map { lengths[route.arrivals[$0]] - progress } ?? remainingMeters
        let meters = min(turnDistance, stopDistance)
        let units = meters < 160 ? String(format: "%.0f ft", meters * 3.28084)
                                 : String(format: "%.1f mi", meters / 1609.344)
        if let stop, stopDistance <= turnDistance, stop < route.arrivals.count - 1 {
            return ("Reach stop \(stop)", units)
        }
        guard let step, turnDistance < stopDistance else { return ("Reach destination", units) }
        let onto = step.street.isEmpty ? "" : " onto " + step.street
        if step.maneuver == "roundabout" || step.maneuver == "rotary" {
            let text = step.exit.map { "Take exit \($0) at the roundabout" } ?? "Enter the roundabout"
            return (text + onto, units)
        }
        if step.maneuver == "off ramp" { return ("Take the exit" + onto, units) }
        if step.maneuver == "merge" { return ("Merge" + onto, units) }
        if step.modifier == "uturn" { return ("Make a U-turn" + onto, units) }
        if let direction = step.modifier, direction.contains("left") || direction.contains("right") {
            return ("Turn " + direction + onto, units)
        }
        let i = step.index
        guard i > 0, i + 1 < route.line.count else { return ("Continue" + onto, units) }
        let a = route.line[i - 1], b = route.line[i], c = route.line[i + 1]
        let scale = cos(b[1] * .pi / 180)
        let dx = (b[0] - a[0]) * scale, dy = b[1] - a[1]
        let ex = (c[0] - b[0]) * scale, ey = c[1] - b[1]
        let angle = atan2(dx * ey - dy * ex, dx * ex + dy * ey) * 180 / .pi
        if abs(angle) > 150 { return ("Turn around" + onto, units) }
        if abs(angle) < 25 { return ("Continue" + onto, units) }
        return ((angle > 0 ? "Turn left" : "Turn right") + onto, units)
    }
}
