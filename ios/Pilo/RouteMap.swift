import MapLibre
import SwiftUI

struct RouteMap: UIViewRepresentable {
    let region: Region
    let server: String
    let route: Route?
    let fix: CLLocation?
    let tracking: Bool
    let locate: CLLocation?
    let recenter: Int
    let mode: Travel
    let moved: (CLLocationCoordinate2D) -> Void
    let destination: Place?
    let save: Bool
    let night: Bool
    let followZoom: Double
    let choose: (Place) -> Void

    final class Coordinator: NSObject, MLNMapViewDelegate {
        var current: UUID?
        var lastZoom: Double?
        var following = false
        var preview = false
        var lastCenter: CLLocation?
        var recenter = 0
        var useCourse = false
        var parent: RouteMap
        var visible = [String]()
        var rows = [Place]()
        var loading: Task<Void, Never>?

        init(parent: RouteMap) { self.parent = parent }

        func mapView(_ mapView: MLNMapView, didFinishLoading style: MLNStyle) {
            visible = []
            updateAddresses(mapView)
        }

        func mapView(_ mapView: MLNMapView, regionDidChangeAnimated animated: Bool) {
            updateAddresses(mapView)
            guard !parent.tracking else { return }
            let point = mapView.centerCoordinate
            let center = CLLocation(latitude: point.latitude, longitude: point.longitude)
            if let lastCenter, center.distance(from: lastCenter) < 25 { return }
            lastCenter = center
            DispatchQueue.main.async { [weak self] in self?.parent.moved(point) }
        }

        private func updateAddresses(_ map: MLNMapView) {
            guard let source = map.style?.source(withIdentifier: "address-points") as? MLNShapeSource else { return }
            var paths = [String]()
            if map.zoomLevel >= 16 {
                let bounds = map.visibleCoordinateBounds
                func column(_ lon: Double) -> Int { Int((lon + 180) / 360 * 16384) }
                func row(_ lat: Double) -> Int { Int((1 - asinh(tan(lat * .pi / 180)) / .pi) * 8192) }
                let x = column(bounds.sw.longitude), y = row(bounds.ne.latitude)
                let right = column(bounds.ne.longitude), bottom = row(bounds.sw.latitude)
                guard x <= right, y <= bottom, right - x <= 3, bottom - y <= 3 else { return }
                for i in x...right {
                    for j in y...bottom { paths.append("addresses/\(i)/\(j)") }
                }
            }
            guard paths != visible else { return }
            visible = paths
            loading?.cancel()
            rows = []
            source.shape = nil
            guard !paths.isEmpty else { return }
            loading = Task { @MainActor [weak self, weak source] in
                guard let self, let source,
                      let places = try? await TripLibrary.shared.addresses(paths, server: parent.server, save: parent.save),
                      !Task.isCancelled else { return }
                rows = places
                if places.isEmpty { visible = []; return }
                let points = places.map { place in
                    let point = MLNPointFeature()
                    point.coordinate = CLLocationCoordinate2D(latitude: place.point[1], longitude: place.point[0])
                    let prefix = place.detail.hasPrefix("Estimated") ? "~" : ""
                    point.attributes = ["housenumber": prefix + String(place.name.prefix { !$0.isWhitespace })]
                    return point
                }
                source.shape = MLNShapeCollectionFeature(shapes: points)
            }
        }

        @objc func tap(_ gesture: UITapGestureRecognizer) {
            guard let map = gesture.view as? MLNMapView, !parent.tracking, map.zoomLevel >= 16 else { return }
            let p = map.convert(gesture.location(in: map), toCoordinateFrom: map)
            let location = CLLocation(latitude: p.latitude, longitude: p.longitude)
            var nearest: Place?
            var best = 12.0
            for row in rows where abs(row.point[1] - p.latitude) < 0.0002 {
                let distance = location.distance(from: CLLocation(latitude: row.point[1], longitude: row.point[0]))
                if distance < best { nearest = row; best = distance }
            }
            if let nearest { parent.choose(nearest) }
        }

        func mapView(_ mapView: MLNMapView, strokeColorForShapeAnnotation annotation: MLNShape) -> UIColor {
            .systemBlue
        }

        func mapView(_ mapView: MLNMapView, lineWidthForPolylineAnnotation annotation: MLNPolyline) -> CGFloat {
            6
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    func makeUIView(context: Context) -> MLNMapView {
        let map = MLNMapView(frame: .zero, styleURL: region.style(server: server, night: night))
        map.delegate = context.coordinator
        let tap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.tap(_:)))
        for case let other as UITapGestureRecognizer in map.gestureRecognizers ?? [] where other.numberOfTapsRequired > 1 {
            tap.require(toFail: other)
        }
        map.addGestureRecognizer(tap)
        map.setCenter(region.center, zoomLevel: region.online ? 2.0 : 12.5, animated: false)
        return map
    }

    func updateUIView(_ map: MLNMapView, context: Context) {
        context.coordinator.parent = self
        let state = context.coordinator
        let changed = state.following != tracking
        let requested = state.recenter != recenter
        state.following = tracking
        state.recenter = recenter
        let showLocation = tracking ? fix != nil : locate != nil
        if map.showsUserLocation != showLocation {
            map.showsUserLocation = showLocation
            map.showsUserHeadingIndicator = true
        }
        // MapLibre interpolates the camera and listens to the compass independently
        // of route matching. A pan cancels following until the user recenters.
        if tracking {
            if changed || requested || fix == nil {
                state.lastZoom = nil
                state.useCourse = false
            }
            if let fix, state.lastZoom == nil || map.userTrackingMode != .none {
                let course = TrackingPolicy.useCourse(mode: mode, fix: fix, previous: state.useCourse)
                state.useCourse = course
                let target: MLNUserTrackingMode = course ? .followWithCourse : .followWithHeading
                if state.lastZoom == nil {
                    map.setCenter(fix.coordinate, zoomLevel: followZoom, animated: false)
                    state.lastZoom = followZoom
                } else if abs((state.lastZoom ?? followZoom) - followZoom) > 0.15 {
                    map.setZoomLevel(followZoom, animated: true)
                    state.lastZoom = followZoom
                }
                if map.userTrackingMode != target { map.userTrackingMode = target }
            }
        } else if changed || state.current != route?.id {
            map.userTrackingMode = .none
            map.direction = 0
            state.lastZoom = nil
        } else if let locate, requested || (route == nil && !state.preview) {
            state.preview = true
            map.setCenter(locate.coordinate, zoomLevel: 16, animated: false)
            map.userTrackingMode = .followWithHeading
        }
        guard changed || context.coordinator.current != route?.id else { return }
        context.coordinator.current = route?.id
        if let old = map.annotations { map.removeAnnotations(old) }
        guard let route, route.line.count >= 2 else { return }
        let points = route.line.map { CLLocationCoordinate2D(latitude: $0[1], longitude: $0[0]) }
        let line = MLNPolyline(coordinates: points, count: UInt(points.count))
        map.addAnnotation(line)
        for index in route.arrivals where !tracking || index != 0 {
            let pin = MLNPointAnnotation()
            pin.coordinate = points[index]
            if index == route.arrivals.last, let destination, destination.isSet {
                pin.title = destination.name
                pin.coordinate = CLLocationCoordinate2D(latitude: destination.point[1], longitude: destination.point[0])
            }
            map.addAnnotation(pin)
        }
        if !tracking {
            map.setVisibleCoordinates(points, count: UInt(points.count),
                                      edgePadding: UIEdgeInsets(top: 65, left: 38, bottom: 38, right: 38),
                                      animated: false)
        }
    }
}
