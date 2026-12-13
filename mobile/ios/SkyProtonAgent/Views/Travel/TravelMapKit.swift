import SwiftUI
import MapKit

/// Same palette as the web app's `TRIP_COLORS` (types/travel.ts), cycled by trip index, so a
/// trip reads as the same color on both platforms' multi-trip overview maps.
let tripColors: [Color] = [
    Color(hex: 0x3b82f6), Color(hex: 0x10b981), Color(hex: 0xf59e0b), Color(hex: 0xef4444),
    Color(hex: 0x8b5cf6), Color(hex: 0x06b6d4), Color(hex: 0xf97316), Color(hex: 0xec4899),
]

/// Mirrors the web app's Leaflet map's `dashArray` convention: plane legs dashed, ferry legs
/// finely dashed, everything else (train/bus/car/walk) solid.
func mapDashPattern(for transport: TransportType?) -> [CGFloat] {
    switch transport {
    case .plane: return [8, 6]
    case .ferry: return [3, 5]
    default:     return []
    }
}

extension TravelStop {
    /// Ungeocoded stops come back as 0/0 ("Null Island", off West Africa); the web maps skip
    /// them the same way (`if (!s.lat || !s.lon) continue`).
    var hasCoords: Bool { lat != 0 && lon != 0 }
    var coordinate: CLLocationCoordinate2D { CLLocationCoordinate2D(latitude: lat, longitude: lon) }
}

/// Only the stops that can actually be placed on a map.
func mappableStops(_ stops: [TravelStop]) -> [TravelStop] { stops.filter(\.hasCoords) }

/// A trip's placeable stops as consecutive (from, to) legs, e.g. one polyline per leg.
func legs(for stops: [TravelStop]) -> [(from: TravelStop, to: TravelStop)] {
    let stops = mappableStops(stops)
    guard stops.count > 1 else { return [] }
    return Array(zip(stops, stops.dropFirst()))
}

/// Shared look for travel maps: muted, flat, no POIs, so the colored routes carry the card.
let travelMapStyle: MapStyle = .standard(elevation: .flat, emphasis: .muted, pointsOfInterest: .excludingAll)

/// Smallest region containing every stop across the given trips, with a little padding —
/// used to auto-fit the camera on both the single-trip and multi-trip overview maps.
func fitRegion(for trips: [TravelRecord]) -> MapCameraPosition {
    fitRegion(coords: trips.flatMap { mappableStops($0.stops) }.map(\.coordinate))
}

/// Camera on the user's "home region" instead of every stop: the densest cluster of visited
/// cities, weighted by visit count, so one-off long-haul trips don't zoom the card out to the
/// whole world. Port of the web app's `corePoints` (components/travel/mapFocus.ts).
func focusRegion(for trips: [TravelRecord]) -> MapCameraPosition {
    let coreRadiusKm = 3000.0
    var visits: [String: (coord: CLLocationCoordinate2D, count: Int)] = [:]
    for stop in trips.flatMap({ mappableStops($0.stops) }) {
        let key = "\(stop.city)__\(stop.country)"
        visits[key, default: (stop.coordinate, 0)].count += 1
    }
    let cities = Array(visits.values)
    var center: CLLocationCoordinate2D?
    var best = -1
    for c in cities {
        let score = cities.reduce(0) { distanceKm(c.coord, $1.coord) <= coreRadiusKm ? $0 + $1.count : $0 }
        if score > best { best = score; center = c.coord }
    }
    guard let center else { return .automatic }
    return fitRegion(coords: cities.map(\.coord).filter { distanceKm(center, $0) <= coreRadiusKm })
}

private func distanceKm(_ a: CLLocationCoordinate2D, _ b: CLLocationCoordinate2D) -> Double {
    let rad = Double.pi / 180
    let dLat = (b.latitude - a.latitude) * rad
    let dLon = (b.longitude - a.longitude) * rad
    let h = pow(sin(dLat / 2), 2) + cos(a.latitude * rad) * cos(b.latitude * rad) * pow(sin(dLon / 2), 2)
    return 2 * 6371 * asin(min(1, sqrt(h)))
}

private func fitRegion(coords: [CLLocationCoordinate2D]) -> MapCameraPosition {
    guard let first = coords.first else { return .automatic }
    var minLat = first.latitude, maxLat = first.latitude
    var minLon = first.longitude, maxLon = first.longitude
    for c in coords {
        minLat = min(minLat, c.latitude); maxLat = max(maxLat, c.latitude)
        minLon = min(minLon, c.longitude); maxLon = max(maxLon, c.longitude)
    }
    let center = CLLocationCoordinate2D(latitude: (minLat + maxLat) / 2, longitude: (minLon + maxLon) / 2)
    let span = MKCoordinateSpan(
        latitudeDelta: max((maxLat - minLat) * 1.7, 6),
        longitudeDelta: max((maxLon - minLon) * 1.7, 6)
    )
    return .region(MKCoordinateRegion(center: center, span: span))
}

extension Color {
    init(hex: UInt32) {
        self.init(
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255
        )
    }
}
