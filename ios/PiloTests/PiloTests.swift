import XCTest
import CoreLocation
@testable import Pilo

final class PiloTests: XCTestCase {
    private let origin = CLLocation(latitude: 34.19, longitude: -84.1)

    func testRelevanceThenDistanceAndDistinctBranches() {
        let places = [
            Place(name: "RaceTrac Drive", detail: "", point: [-84.1, 34.19]),
            Place(name: "RaceTrac", detail: "200 Main St", point: [-84.1, 34.21]),
            Place(name: "RaceTrac", detail: "Main St", point: [-84.1, 34.191]),
            Place(name: "RaceTrac", detail: "100 Main St", point: [-84.1, 34.1911])
        ]
        let hits = PlaceSearch.ranked(places, query: "racetrack", origin: origin)
        XCTAssertEqual(hits.map { $0.place.detail }, ["100 Main St", "200 Main St", ""])
        XCTAssertEqual(PlaceSearch.canonical("burgerking"), "Burger King")
    }

    func testHouseNumberAndSearchPrivacy() {
        let places = [
            Place(name: "321 Main St", detail: "GA", point: [-84.1, 34.19]),
            Place(name: "123 Main St", detail: "GA", point: [-84.11, 34.2])
        ]
        let hits = PlaceSearch.ranked(places, query: "123 Main St", origin: origin)
        XCTAssertEqual(hits.first?.place.name, "123 Main St")
        XCTAssertEqual(PlaceSearch.hint(CLLocation(latitude: 34.1912, longitude: -84.1023)), [-84.10, 34.19])
    }

    func testWalkingHeadingAndCourseThresholds() {
        func fix(_ speed: Double) -> CLLocation {
            CLLocation(coordinate: origin.coordinate, altitude: 0, horizontalAccuracy: 5,
                       verticalAccuracy: 5, course: 100, speed: speed, timestamp: Date())
        }
        XCTAssertFalse(TrackingPolicy.useCourse(mode: .walk, fix: fix(4), previous: false))
        XCTAssertTrue(TrackingPolicy.useCourse(mode: .car, fix: fix(6), previous: false))
        XCTAssertTrue(TrackingPolicy.useCourse(mode: .car, fix: fix(2.5), previous: true))
        XCTAssertFalse(TrackingPolicy.useCourse(mode: .car, fix: fix(2.5), previous: false))
        XCTAssertFalse(TrackingPolicy.useCourse(mode: .car, fix: fix(0), previous: true))
    }

    func testServerOrigin() {
        XCTAssertNil(Region.serverURL("http://example.org"))
        XCTAssertNil(Region.serverURL("https://name@example.org"))
        XCTAssertNil(Region.serverURL("https://example.org/path"))
        XCTAssertNotNil(Region.serverURL("https://example.org"))
        XCTAssertNotNil(Region.serverURL("http://127.0.0.1:4317"))
    }
}
