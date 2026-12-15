import CoreLocation
import Foundation

/// One ride between two cities. A leg with transfers is several segments: Hong Kong → Rome via
/// Shanghai is Hong Kong → Shanghai and Shanghai → Rome.
struct TripSegment: Identifiable {
    var id: String { "\(leg)-\(part)" }
    /// Index of the stop this leg leaves from.
    let leg: Int
    let part: Int
    let from: String
    let to: String
    let transport: TransportType?
    let flightNumber: String?
    let seat: String?
    let remindHours: Int?
    /// yyyy-MM-dd, when known.
    let date: String?
    let flight: TripFlight?

    var details: TripFlight.Details? { flight?.details }

    /// Days the arrival falls after the departure, by each airport's local date.
    var arrivalDayOffset: Int {
        guard let d = details, let dep = d.departure.localDate, let arr = d.arrival.localDate else { return 0 }
        return TripDay.days(from: String(dep.prefix(10)), to: String(arr.prefix(10))) ?? 0
    }
}

extension TripFlight.Movement {
    /// "yyyy-MM-ddTHH:mm" as shown on the airport's own clock.
    var localDate: String? {
        guard let iso = estimated ?? scheduled, iso.count >= 16 else { return nil }
        return String(iso.prefix(16))
    }
}

/// Calendar-day maths on `yyyy-MM-dd` strings, independent of time zone.
enum TripDay {
    private static let parser: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "UTC")
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    /// Today where the phone is.
    static var today: String {
        ISO8601DateFormatter.string(from: Date(), timeZone: .current, formatOptions: [.withFullDate])
    }

    static func days(from: String, to: String) -> Int? {
        guard let a = parser.date(from: from), let b = parser.date(from: to) else { return nil }
        return Int((b.timeIntervalSince(a) / 86_400).rounded())
    }

    static func daysFromToday(_ day: String) -> Int? { days(from: today, to: day) }

    /// "23 Dec – 3 Jan", for places where the rows underneath carry the year.
    static func shortRange(_ start: String, _ end: String) -> String {
        guard let a = parser.date(from: start), let b = parser.date(from: end) else { return "\(start) – \(end)" }
        let f = DateFormatter()
        f.timeZone = TimeZone(identifier: "UTC")
        f.setLocalizedDateFormatFromTemplate("dMMM")
        return "\(f.string(from: a)) – \(f.string(from: b))"
    }

    /// "Wed, 23 Dec", with the year added when it isn't this year.
    static func label(_ day: String) -> String {
        guard let d = parser.date(from: day) else { return day }
        let f = DateFormatter()
        f.timeZone = TimeZone(identifier: "UTC")
        let template = "EEEdMMM" + (day.prefix(4) == today.prefix(4) ? "" : "y")
        f.setLocalizedDateFormatFromTemplate(template)
        return f.string(from: d)
    }
}

extension TravelRecord {
    var hasEnded: Bool { endDate < TripDay.today }

    var hasNumberedFlights: Bool {
        stops.contains { s in
            s.transport == .plane
                && ([s.flightNumber] + (s.transfers ?? []).map(\.flightNumber)).contains { !($0 ?? "").isEmpty }
        }
    }

    /// Every ride of the trip in travel order, matched with its looked-up flight when there is one.
    func segments(flights: [TripFlight]) -> [TripSegment] {
        guard stops.count > 1 else { return [] }
        return (1..<stops.count).flatMap { i -> [TripSegment] in
            let stop = stops[i]
            let transfers = stop.transfers ?? []
            let cities = [stops[i - 1].city] + transfers.map(\.city) + [stop.city]
            let rides = [(stop.flightNumber, stop.flightDate, stop.flightRemindHours, stop.seatNumber)]
                + transfers.map { ($0.flightNumber, $0.flightDate, $0.flightRemindHours, $0.seatNumber) }
            return rides.enumerated().map { part, ride in
                let number = ride.0.flatMap { $0.isEmpty ? nil : $0 }
                let savedDate = ride.1.flatMap { $0.isEmpty ? nil : $0 }
                let flight = stop.transport == .plane ? number.flatMap { n in
                    flights.first {
                        $0.flightNumber == TripFlight.normalize(n)
                            && (savedDate == nil ? $0.dateAssumed : $0.flightDate == savedDate)
                    }
                } : nil
                return TripSegment(
                    leg: i - 1, part: part, from: cities[part], to: cities[part + 1],
                    transport: stop.transport, flightNumber: number,
                    seat: ride.3.flatMap { $0.isEmpty ? nil : $0 }, remindHours: ride.2,
                    date: savedDate ?? flight?.flightDate ?? (i == 1 && part == 0 ? startDate : nil),
                    flight: flight)
            }
        }
    }
}

extension TripFlight {
    /// "MU 726", however it was typed: airline codes are two characters, or three letters.
    static func display(_ number: String) -> String {
        let n = normalize(number)
        let code = n.prefix(3).count == 3 && n.prefix(3).allSatisfy(\.isLetter) ? 3 : 2
        return n.count > code ? "\(n.prefix(code)) \(n.dropFirst(code))" : n
    }
}

/// "2h 15m" between landing and the next take-off of the same leg. Both times are on the
/// connecting airport's clock, so they can be subtracted directly.
func connectionTime(from a: TripSegment, to b: TripSegment) -> String? {
    guard a.leg == b.leg, b.part == a.part + 1,
          let arr = a.details?.arrival.localDate, let dep = b.details?.departure.localDate,
          let days = TripDay.days(from: String(arr.prefix(10)), to: String(dep.prefix(10))),
          let m1 = clockMinutes(arr), let m2 = clockMinutes(dep) else { return nil }
    let minutes = days * 1440 + m2 - m1
    return minutes > 0 ? durationLabel(minutes) : nil
}

func durationLabel(_ minutes: Int) -> String {
    minutes < 60 ? "\(minutes)m" : "\(minutes / 60)h \(minutes % 60)m"
}

private func clockMinutes(_ local: String) -> Int? {
    let parts = local.suffix(5).split(separator: ":").compactMap { Int($0) }
    return parts.count == 2 ? parts[0] * 60 + parts[1] : nil
}

/// Map positions for connection cities, which trips store by name only. Looked up once with
/// Apple's geocoder and remembered; until one is known its leg is drawn direct.
@MainActor
final class TransferPlaces: ObservableObject {
    static let shared = TransferPlaces()
    private static let cacheKey = "travelTransferPlaces"

    @Published private var places: [String: [Double]]
    private var attempted: Set<String> = []

    private init() {
        places = UserDefaults.standard.dictionary(forKey: Self.cacheKey) as? [String: [Double]] ?? [:]
    }

    private static func key(_ t: TransferPoint) -> String {
        [t.city, t.country].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", ")
    }

    func coordinate(for t: TransferPoint) -> CLLocationCoordinate2D? {
        guard let p = places[Self.key(t)], p.count == 2 else { return nil }
        return CLLocationCoordinate2D(latitude: p[0], longitude: p[1])
    }

    func resolve(_ trips: [TravelRecord]) async {
        for transfer in trips.flatMap({ $0.stops.flatMap { $0.transfers ?? [] } }) {
            let key = Self.key(transfer)
            // `attempted` keeps a name the geocoder can't place from being retried on every load.
            guard !key.isEmpty, places[key] == nil, attempted.insert(key).inserted else { continue }
            guard let found = try? await CLGeocoder().geocodeAddressString(key).first?.location?.coordinate else { continue }
            places[key] = [found.latitude, found.longitude]
            UserDefaults.standard.set(places, forKey: Self.cacheKey)
        }
    }
}
