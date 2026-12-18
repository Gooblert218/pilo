import MapLibre
import SwiftUI

struct RouteMap: UIViewRepresentable {
    let region: Region
    let server: String
    let route: Route?
    let fix: CLLocation?

    final class Coordinator: NSObject, MLNMapViewDelegate {
        var current: UUID?
        var lastFix: Date?

        func mapView(_ mapView: MLNMapView, strokeColorForShapeAnnotation annotation: MLNShape) -> UIColor {
            .systemBlue
        }

        func mapView(_ mapView: MLNMapView, lineWidthForPolylineAnnotation annotation: MLNPolyline) -> CGFloat {
            6
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> MLNMapView {
        let map = MLNMapView(frame: .zero, styleURL: region.style(server: server))
        map.delegate = context.coordinator
        map.setCenter(region.center, zoomLevel: region.online ? 2.0 : 12.5, animated: false)
        return map
    }

    func updateUIView(_ map: MLNMapView, context: Context) {
        let tracking = fix != nil
        let changed = map.showsUserLocation != tracking
        if changed { map.showsUserLocation = tracking }
        // Camera updates are independent of the route UUID. Never refit the
        // whole polyline when a new fix arrives or guidance recalculates.
        if let fix, context.coordinator.lastFix != fix.timestamp {
            map.setCenter(fix.coordinate, zoomLevel: 17.2, animated: !changed)
        }
        context.coordinator.lastFix = fix?.timestamp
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
            map.addAnnotation(pin)
        }
        if !tracking {
            map.setVisibleCoordinates(points, count: UInt(points.count),
                                      edgePadding: UIEdgeInsets(top: 65, left: 38, bottom: 38, right: 38),
                                      animated: false)
        }
    }
}
