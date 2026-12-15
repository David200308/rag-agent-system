import SwiftUI
import MapKit

/// Same palette as the web app's `TRIP_COLORS` (types/travel.ts), cycled by trip index, so a
/// trip reads as the same color on both platforms' multi-trip overview maps.
let tripColors: [Color] = [
    Color(hex: 0x3b82f6), Color(hex: 0x10b981), Color(hex: 0xf59e0b), Color(hex: 0xef4444),
    Color(hex: 0x8b5cf6), Color(hex: 0x06b6d4), Color(hex: 0xf97316), Color(hex: 0xec4899),
]

extension TravelStop {
    /// Ungeocoded stops come back as 0/0 ("Null Island", off West Africa); the web maps skip
    /// them the same way (`if (!s.lat || !s.lon) continue`).
    var hasCoords: Bool { lat != 0 && lon != 0 }
    var coordinate: CLLocationCoordinate2D { CLLocationCoordinate2D(latitude: lat, longitude: lon) }
}

/// Only the stops that can actually be placed on a map.
func mappableStops(_ stops: [TravelStop]) -> [TravelStop] { stops.filter(\.hasCoords) }

/// User's choice between satellite imagery and the muted flat map, shared by every travel map.
let travelSatelliteKey = "travelMapSatellite"

func travelMapStyle(satellite: Bool) -> MapStyle {
    // Flat, because a realistic globe shows its night side and empty space once a long trip is fitted.
    satellite
        ? .hybrid(elevation: .flat, pointsOfInterest: .excludingAll)
        : .standard(elevation: .flat, emphasis: .muted, pointsOfInterest: .excludingAll)
}

/// One polyline per leg, bending through its connection cities once those are located.
@MainActor
func routeLines(for stops: [TravelStop], places: TransferPlaces) -> [[CLLocationCoordinate2D]] {
    let stops = mappableStops(stops)
    return zip(stops, stops.dropFirst()).map { from, to in
        [from.coordinate] + (to.transfers ?? []).compactMap { places.coordinate(for: $0) } + [to.coordinate]
    }
}

/// A trip's route: a bright core on a wide soft line, or a thin dotted line for a past trip.
@MainActor @MapContentBuilder
func routeContent(_ lines: [[CLLocationCoordinate2D]], color: Color, past: Bool = false) -> some MapContent {
    ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
        if past {
            MapPolyline(coordinates: line, contourStyle: .geodesic)
                .stroke(color.opacity(0.9), style: StrokeStyle(lineWidth: 2, lineCap: .round, dash: [1, 6]))
        } else {
            MapPolyline(coordinates: line, contourStyle: .geodesic)
                .stroke(color.opacity(0.65), style: StrokeStyle(lineWidth: 7, lineCap: .round, lineJoin: .round))
            MapPolyline(coordinates: line, contourStyle: .geodesic)
                .stroke(color.mix(white: 0.55), style: StrokeStyle(lineWidth: 2.5, lineCap: .round, lineJoin: .round))
        }
    }
}

struct RouteDot: View {
    let color: Color
    var small = false

    var body: some View {
        Circle().fill(color)
            .overlay(Circle().stroke(.white, lineWidth: small ? 1.5 : 2.5))
            .frame(width: small ? 8 : 13, height: small ? 8 : 13)
    }
}

/// Smallest region containing every stop across the given trips, with a little padding —
/// used to auto-fit the camera on both the single-trip and multi-trip overview maps.
func fitRegion(for trips: [TravelRecord]) -> MapCameraPosition {
    fitRegion(coords: trips.flatMap { mappableStops($0.stops) }.map(\.coordinate))
}

/// Every stop, when they fit. Trips spread around the world can't all fit on a phone-width flat
/// map, so those get the widest view centered on the home region instead.
func wideRegion(for trips: [TravelRecord]) -> MapCameraPosition {
    let lons = trips.flatMap { mappableStops($0.stops) }.map(\.lon)
    guard let lo = lons.min(), let hi = lons.max(), hi - lo > 130, let home = homeCities(for: trips).first else {
        return fitRegion(for: trips)
    }
    return .region(MKCoordinateRegion(center: home, span: MKCoordinateSpan(latitudeDelta: 120, longitudeDelta: 170)))
}

/// Camera on the user's "home region" instead of every stop, so one-off long-haul trips don't
/// zoom the map out to the whole world. Port of the web app's `corePoints`
/// (components/travel/mapFocus.ts).
func focusRegion(for trips: [TravelRecord]) -> MapCameraPosition {
    fitRegion(coords: homeCities(for: trips))
}

/// The densest cluster of visited cities, weighted by visit count, its center city first.
private func homeCities(for trips: [TravelRecord]) -> [CLLocationCoordinate2D] {
    let coreRadiusKm = 3000.0
    var visits: [String: (coord: CLLocationCoordinate2D, count: Int)] = [:]
    for stop in trips.flatMap({ mappableStops($0.stops) }) {
        let key = "\(stop.city)__\(stop.country)"
        visits[key, default: (stop.coordinate, 0)].count += 1
    }
    // Sorted so equally good centers don't change from one launch to the next.
    let cities = visits.sorted { ($1.value.count, $0.key) < ($0.value.count, $1.key) }.map(\.value)
    var center: CLLocationCoordinate2D?
    var best = -1
    for c in cities {
        let score = cities.reduce(0) { distanceKm(c.coord, $1.coord) <= coreRadiusKm ? $0 + $1.count : $0 }
        if score > best { best = score; center = c.coord }
    }
    guard let center else { return [] }
    return cities.map(\.coord).filter { distanceKm(center, $0) <= coreRadiusKm }
        .sorted { distanceKm(center, $0) < distanceKm(center, $1) }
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
        latitudeDelta: min(max((maxLat - minLat) * 1.7, 6), 140),
        longitudeDelta: min(max((maxLon - minLon) * 1.7, 6), 340)
    )
    return .region(MKCoordinateRegion(center: center, span: span))
}

extension Color {
    /// This color blended toward white by `amount` (0...1).
    func mix(white amount: CGFloat) -> Color {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        UIColor(self).getRed(&r, green: &g, blue: &b, alpha: &a)
        return Color(red: r + (1 - r) * amount, green: g + (1 - g) * amount, blue: b + (1 - b) * amount)
    }

    init(hex: UInt32) {
        self.init(
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255
        )
    }
}
