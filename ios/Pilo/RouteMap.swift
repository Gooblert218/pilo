import MapLibre
import SwiftUI

struct RouteMap: UIViewRepresentable {
    let route: Route?
    let tracking: Bool

    final class Coordinator: NSObject, MLNMapViewDelegate {
        var current: UUID?

        func mapView(_ mapView: MLNMapView, strokeColorForShapeAnnotation annotation: MLNShape) -> UIColor {
            .systemBlue
        }

        func mapView(_ mapView: MLNMapView, lineWidthForPolylineAnnotation annotation: MLNPolyline) -> CGFloat {
            6
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> MLNMapView {
        let url = Bundle.main.url(forResource: "style", withExtension: "json")!
        let map = MLNMapView(frame: .zero, styleURL: url)
        map.delegate = context.coordinator
        map.setCenter(CLLocationCoordinate2D(latitude: 33.77, longitude: -84.39),
                      zoomLevel: 12, animated: false)
        return map
    }

    func updateUIView(_ map: MLNMapView, context: Context) {
        if map.showsUserLocation != tracking { map.showsUserLocation = tracking }
        guard context.coordinator.current != route?.id else { return }
        context.coordinator.current = route?.id
        if let old = map.annotations { map.removeAnnotations(old) }
        guard let route, !route.line.isEmpty else { return }
        let points = route.line.map { CLLocationCoordinate2D(latitude: $0[1], longitude: $0[0]) }
        let line = MLNPolyline(coordinates: points, count: UInt(points.count))
        map.addAnnotation(line)
        for index in route.arrivals {
            let pin = MLNPointAnnotation()
            pin.coordinate = points[index]
            map.addAnnotation(pin)
        }
        map.setVisibleCoordinates(points, count: UInt(points.count),
                                  edgePadding: UIEdgeInsets(top: 65, left: 38, bottom: 38, right: 38),
                                  animated: false)
    }
}
