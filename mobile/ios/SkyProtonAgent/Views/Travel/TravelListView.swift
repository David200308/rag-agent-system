import SwiftUI
import MapKit

struct TravelListView: View {
    private enum Tab: String, CaseIterable { case upcoming = "Upcoming", past = "Past", shared = "Shared" }

    @State private var trips: [TravelRecord] = []
    @State private var sharedTrips: [TravelRecord] = []
    /// Looked-up flights by trip id, for my trips that haven't ended.
    @State private var flights: [String: [TripFlight]] = [:]
    @State private var pendingLeave: TravelRecord?
    @State private var isLoading = false
    @State private var loadError: String?
    @State private var showAnalysis = false
    @State private var tab: Tab = .upcoming
    @State private var isFull = false
    @State private var camera: MapCameraPosition = .automatic
    @State private var showsAllTrips = false
    @AppStorage(travelSatelliteKey) private var satellite = true

    private let service = AgentService.shared
    private let peekHeight: CGFloat = 372
    private static let listTop = "listTop"

    private var allTrips: [TravelRecord] { trips + sharedTrips }
    private var upcoming: [TravelRecord] { trips.filter { !$0.hasEnded }.sorted { $0.startDate < $1.startDate } }
    private var past: [TravelRecord] { trips.filter(\.hasEnded).sorted { $0.startDate > $1.startDate } }
    private var countryCount: Int { Set(trips.flatMap { $0.stops.map(\.country) }).count }

    /// Colors follow the server's trip order, so a trip matches its color on the web map.
    private func color(for trip: TravelRecord) -> Color {
        tripColors[(allTrips.firstIndex { $0.id == trip.id } ?? 0) % tripColors.count]
    }

    var body: some View {
        NavigationStack {
            ZStack {
                TravelOverviewMap(trips: allTrips, color: color, satellite: satellite, camera: $camera)
                    .mapAbovePanel(peekHeight: peekHeight)
                MapTopFade()
                VStack(spacing: 10) {
                    MapCircleButton(systemImage: satellite ? "map" : "globe.asia.australia",
                                    label: satellite ? "Show plain map" : "Show satellite map") { satellite.toggle() }
                    MapCircleButton(systemImage: showsAllTrips ? "scope" : "arrow.up.left.and.arrow.down.right",
                                    label: showsAllTrips ? "Show home region" : "Show all trips") {
                        showsAllTrips.toggle()
                        withAnimation { resetCamera() }
                    }
                }
                .padding(.trailing, 16).padding(.top, 8)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)

                MapPanel(isFull: $isFull, peekHeight: peekHeight) {
                    panelHeader
                } content: {
                    panelContent
                }
            }
            .background(Theme.background)
            .toolbar(.hidden, for: .navigationBar)
            .navigationTitle("Travel")
            .sheet(isPresented: $showAnalysis) { TravelAnalysisView(trips: trips) }
            .confirmationDialog(
                "Remove “\(pendingLeave?.title ?? "")” from your trips?",
                isPresented: Binding(get: { pendingLeave != nil }, set: { if !$0 { pendingLeave = nil } }),
                titleVisibility: .visible, presenting: pendingLeave
            ) { trip in
                Button("Remove", role: .destructive) { Task { await leave(trip) } }
            } message: { _ in
                Text("You'll lose access until it's shared with you again.")
            }
            .task { await load() }
        }
        .tint(Theme.travel)
    }

    // MARK: – Panel

    private var panelHeader: some View {
        VStack(spacing: 8) {
            HStack {
                Text("Travel")
                    .font(Theme.serif(32, weight: .bold).italic())
                    .foregroundStyle(Theme.ink)
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                if !trips.isEmpty {
                    Button { showAnalysis = true } label: {
                        Image(systemName: "chart.bar.xaxis")
                            .font(.system(size: 17, weight: .semibold))
                            .foregroundStyle(Theme.ink)
                            .frame(width: 44, height: 44)
                            .background(Theme.surface, in: Circle())
                            .overlay(Circle().stroke(Theme.hairline, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Travel analysis")
                }
            }
            .frame(height: 44)
            .padding(.leading, 20).padding(.trailing, 16)

            Picker("Trips", selection: $tab) {
                ForEach(Tab.allCases, id: \.self) { Text($0.rawValue).tag($0) }
            }
            .pickerStyle(.segmented)
            .padding(.horizontal, 16)
        }
        .padding(.bottom, 8)
    }

    private var panelContent: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    Color.clear.frame(height: 0).id(Self.listTop)
                    if let err = loadError {
                        Label(err, systemImage: "exclamationmark.triangle.fill")
                            .font(.caption).foregroundStyle(Theme.inkSoft)
                            .padding(.horizontal, 20).padding(.vertical, 10)
                    }
                    if isLoading {
                        ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
                    } else {
                        switch tab {
                        case .upcoming: upcomingList
                        case .past:     pastList
                        case .shared:   sharedList
                        }
                    }
                }
                .padding(.bottom, 110) // clears the floating tab bar
            }
            .refreshable { await load() }
            // The resting panel doesn't scroll, so it always shows the top of the list.
            .onChange(of: isFull) { _, full in if !full { proxy.scrollTo(Self.listTop, anchor: .top) } }
            .onChange(of: tab) { proxy.scrollTo(Self.listTop, anchor: .top) }
        }
    }

    @ViewBuilder private var upcomingList: some View {
        if upcoming.isEmpty { emptyMessage("No upcoming trips") }
        ForEach(upcoming) { trip in
            let segments = trip.segments(flights: flights[trip.id] ?? [])
                // Mid-trip, rides already taken drop off the list.
                .filter { ($0.date ?? TripDay.today) >= TripDay.today }
            NavigationLink { TravelDetailView(trip: trip) } label: {
                VStack(alignment: .leading, spacing: 0) {
                    TripHeading(trip: trip, color: color(for: trip))
                    if segments.isEmpty {
                        TripRow(trip: trip, color: nil)
                    }
                    ForEach(Array(segments.enumerated()), id: \.element.id) { i, segment in
                        if i > 0, let wait = connectionTime(from: segments[i - 1], to: segment) {
                            ConnectionRow(time: wait, place: segment.details?.departure.iata ?? segment.from)
                        }
                        SegmentRow(segment: segment)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }

    @ViewBuilder private var pastList: some View {
        if !trips.isEmpty {
            HStack(spacing: 28) {
                stat(trips.count, trips.count == 1 ? "trip" : "trips")
                stat(countryCount, countryCount == 1 ? "country" : "countries")
            }
            .padding(.horizontal, 20).padding(.vertical, 8)
        }
        if past.isEmpty { emptyMessage("No past trips") }
        ForEach(past) { trip in
            NavigationLink { TravelDetailView(trip: trip) } label: { TripRow(trip: trip, color: color(for: trip)) }
                .buttonStyle(.plain)
        }
    }

    @ViewBuilder private var sharedList: some View {
        if sharedTrips.isEmpty { emptyMessage("No trips shared with you") }
        ForEach(sharedTrips) { trip in
            NavigationLink { TravelDetailView(trip: trip) } label: { TripRow(trip: trip, color: color(for: trip)) }
                .buttonStyle(.plain)
                .contextMenu {
                    Button(role: .destructive) { pendingLeave = trip } label: {
                        Label("Remove from My Trips", systemImage: "rectangle.portrait.and.arrow.right")
                    }
                }
        }
    }

    private func stat(_ value: Int, _ label: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 5) {
            Text("\(value)").font(Theme.serif(24, weight: .semibold)).foregroundStyle(Theme.ink)
            Text(label).font(.subheadline).foregroundStyle(Theme.inkSoft)
        }
    }

    private func emptyMessage(_ text: String) -> some View {
        Text(text).font(.subheadline).foregroundStyle(Theme.inkSoft)
            .frame(maxWidth: .infinity).padding(.top, 36)
    }

    // MARK: – Data

    private func resetCamera() {
        camera = showsAllTrips ? wideRegion(for: allTrips) : focusRegion(for: allTrips)
    }

    private func load() async {
        let isFirstLoad = trips.isEmpty && sharedTrips.isEmpty
        isLoading = isFirstLoad
        loadError = nil
        do {
            trips = try await service.listTravelRecords()
        } catch {
            if (error as? APIError)?.isCancellation != true {
                loadError = error.localizedDescription
            }
        }
        // Shared trips are a bonus — failing to load them shouldn't hide my own.
        if let shared = try? await service.listSharedTrips() { sharedTrips = shared }
        isLoading = false
        if isFirstLoad { resetCamera() }
        await loadFlights()
        await TransferPlaces.shared.resolve(allTrips.filter { !$0.hasEnded })
    }

    /// Reads already looked-up flights; this never triggers a new lookup.
    private func loadFlights() async {
        await withTaskGroup(of: (String, [TripFlight]?).self) { group in
            for trip in upcoming where trip.hasNumberedFlights {
                group.addTask { (trip.id, try? await AgentService.shared.getTripFlights(id: trip.id)) }
            }
            for await (id, found) in group {
                if let found { flights[id] = found }
            }
        }
    }

    private func leave(_ trip: TravelRecord) async {
        do {
            try await service.leaveSharedTrip(id: trip.id)
            sharedTrips.removeAll { $0.id == trip.id }
        } catch {
            loadError = error.localizedDescription
        }
    }
}

// MARK: – Rows

private let countdownWidth: CGFloat = 76

/// The big number on the left of a row.
private struct CountColumn: View {
    let value: String
    let label: String
    var muted = false

    var body: some View {
        VStack(spacing: 0) {
            Text(value)
                .font(Theme.serif(34, weight: .semibold))
                .foregroundStyle(muted ? Theme.inkSoft : Theme.ink)
                .lineLimit(1).minimumScaleFactor(0.5)
            if !label.isEmpty {
                Text(label).font(.system(size: 11)).kerning(0.5).foregroundStyle(Theme.inkSoft)
            }
        }
        .padding(.horizontal, 6)
        .frame(width: countdownWidth)
        .accessibilityElement(children: .combine)
    }

    static func countdown(_ days: Int) -> CountColumn {
        if days < 0 { return CountColumn(value: "Now", label: "") }
        if days == 0 { return CountColumn(value: "Today", label: "") }
        return CountColumn(value: "\(days)", label: days == 1 ? "DAY" : "DAYS")
    }
}

private struct TripHeading: View {
    let trip: TravelRecord
    let color: Color

    var body: some View {
        HStack(spacing: 9) {
            Circle().fill(color).frame(width: 10, height: 10)
            Text(trip.title).font(Theme.serif(17, weight: .semibold)).foregroundStyle(Theme.ink).lineLimit(1)
            Spacer(minLength: 8)
            Text(TripDay.shortRange(trip.startDate, trip.endDate))
                .font(.footnote).foregroundStyle(Theme.inkSoft).lineLimit(1).layoutPriority(1)
            Image(systemName: "chevron.right").font(.caption2.weight(.bold)).foregroundStyle(Theme.inkSoft)
        }
        .padding(.leading, 20).padding(.trailing, 16)
        .frame(minHeight: 44)
        .background(Theme.chipFill.opacity(0.6))
    }
}

private struct SegmentRow: View {
    let segment: TripSegment

    var body: some View {
        HStack(spacing: 0) {
            if let days = segment.date.flatMap(TripDay.daysFromToday) {
                CountColumn.countdown(days)
            } else {
                // No date saved for this ride, so there's nothing to count down to.
                Image(systemName: segment.transport?.sfSymbol ?? "arrow.right")
                    .font(.system(size: 20)).foregroundStyle(Theme.inkSoft)
                    .frame(width: countdownWidth)
                    .accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 5) {
                HStack {
                    Label(segment.flightNumber.map(TripFlight.display) ?? segment.transport?.label ?? "Travel",
                          systemImage: segment.transport?.sfSymbol ?? "arrow.right")
                        .labelStyle(CompactLabel())
                    Spacer(minLength: 8)
                    if let date = segment.date { Text(TripDay.label(date)) }
                }
                .font(.footnote).foregroundStyle(Theme.inkSoft).lineLimit(1)

                (Text(segment.from).fontWeight(.semibold) + Text(" to ") + Text(segment.to).fontWeight(.semibold))
                    .font(.system(size: 18)).foregroundStyle(Theme.ink)
                    .fixedSize(horizontal: false, vertical: true)

                if let d = segment.details {
                    HStack(spacing: 18) {
                        time("arrow.up.right", d.departure, spoken: "Departs")
                        time("arrow.down.right", d.arrival, spoken: "Arrives", dayOffset: segment.arrivalDayOffset)
                    }
                }
            }
            .padding(.vertical, 12).padding(.trailing, 20)
            .overlay(alignment: .bottom) { Theme.hairline.frame(height: 1) }
        }
    }

    private func time(_ icon: String, _ m: TripFlight.Movement, spoken: String, dayOffset: Int = 0) -> some View {
        HStack(spacing: 6) {
            Image(systemName: icon)
                .font(.system(size: 9, weight: .bold)).foregroundStyle(Theme.inkSoft)
                .frame(width: 18, height: 18)
                .background(Theme.chipFill, in: Circle())
            if let iata = m.iata { Text(iata).foregroundStyle(Theme.inkSoft) }
            HStack(alignment: .top, spacing: 2) {
                Text(m.time ?? "–").fontWeight(.semibold).monospacedDigit().foregroundStyle(Theme.ink)
                if dayOffset != 0 {
                    Text(dayOffset > 0 ? "+\(dayOffset)" : "\(dayOffset)")
                        .font(.system(size: 11, weight: .semibold)).foregroundStyle(Theme.ink)
                }
            }
        }
        .font(.system(size: 15)).lineLimit(1)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(spoken) \(m.iata ?? "") \(m.time ?? "time unknown")")
    }
}

private struct CompactLabel: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 5) {
            configuration.icon.font(.system(size: 11))
            configuration.title
        }
    }
}

private struct ConnectionRow: View {
    let time: String
    let place: String

    var body: some View {
        (Text(time).fontWeight(.semibold).foregroundStyle(Theme.ink) + Text(" connection at \(place)").foregroundStyle(Theme.inkSoft))
            .font(.footnote)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 9)
            .overlay(alignment: .bottom) { Theme.hairline.frame(height: 1) }
            .padding(.leading, countdownWidth)
    }
}

/// A whole trip as one row: a countdown if it's ahead, otherwise how long it lasted.
private struct TripRow: View {
    let trip: TravelRecord
    /// nil when a `TripHeading` above already names the trip.
    let color: Color?

    var body: some View {
        HStack(spacing: 0) {
            if trip.hasEnded {
                CountColumn(value: "\(trip.dayCount)", label: trip.dayCount == 1 ? "DAY" : "DAYS", muted: true)
            } else {
                CountColumn.countdown(TripDay.daysFromToday(trip.startDate) ?? 0)
            }
            VStack(alignment: .leading, spacing: 4) {
                if let color {
                    Text(trip.dateRangeLabel).font(.footnote).foregroundStyle(Theme.inkSoft)
                    HStack(spacing: 8) {
                        Circle().fill(color).frame(width: 9, height: 9)
                        Text(trip.title).font(Theme.serif(18, weight: .semibold)).foregroundStyle(Theme.ink)
                    }
                }
                if !trip.stops.isEmpty {
                    Text(trip.routeLabel).font(.subheadline).foregroundStyle(Theme.inkSoft).lineLimit(2)
                }
                if let shared = trip.shared {
                    Text([shared.ownerEmail.map { "By \($0)" }, shared.permission.label].compactMap { $0 }.joined(separator: " · "))
                        .font(.footnote).foregroundStyle(Theme.inkSoft).lineLimit(1).truncationMode(.middle)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 14).padding(.trailing, 20)
            .overlay(alignment: .bottom) { Theme.hairline.frame(height: 1) }
        }
        .contentShape(Rectangle())
    }
}

/// All trips on one map, each in its own color; trips that have ended are thin dotted lines.
private struct TravelOverviewMap: View {
    let trips: [TravelRecord]
    let color: (TravelRecord) -> Color
    let satellite: Bool
    @Binding var camera: MapCameraPosition
    @ObservedObject private var places = TransferPlaces.shared

    private struct CityDot: Identifiable {
        let id: String
        let stop: TravelStop
        let color: Color
        let past: Bool
    }

    /// One dot per city, however many trips pass through it; a current trip's dot wins.
    private var dots: [CityDot] {
        var seen: Set<String> = []
        return (trips.filter { !$0.hasEnded } + trips.filter(\.hasEnded)).flatMap { trip in
            mappableStops(trip.stops).compactMap { stop in
                guard seen.insert(stop.id).inserted else { return nil }
                return CityDot(id: stop.id, stop: stop, color: color(trip), past: trip.hasEnded)
            }
        }
    }

    var body: some View {
        Map(position: $camera) {
            ForEach(trips) { trip in
                routeContent(routeLines(for: trip.stops, places: places), color: color(trip), past: trip.hasEnded)
            }
            ForEach(dots) { dot in
                Annotation(dot.stop.city, coordinate: dot.stop.coordinate) {
                    RouteDot(color: dot.color, small: dot.past)
                }
                .annotationTitles(dot.past ? .hidden : .automatic)
            }
        }
        .mapStyle(travelMapStyle(satellite: satellite))
        .mapControlVisibility(.hidden)
    }
}
