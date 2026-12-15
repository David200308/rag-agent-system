import SwiftUI
import MapKit

struct TravelDetailView: View {
    let trip: TravelRecord
    @StateObject private var expenses: TripExpensesStore
    @StateObject private var files: TripFilesStore
    @StateObject private var memories: TripMemoriesStore
    @State private var editorTarget: ExpenseEditorTarget?
    @State private var showShare = false
    @State private var flights: [TripFlight] = []
    @State private var flightNotes: [String: String] = [:]
    @State private var flightPoll: Task<Void, Never>?
    @State private var isFull = false
    /// Section a chip asked for; cleared once the panel has scrolled there.
    @State private var jumpTarget: Section?
    @State private var camera: MapCameraPosition
    @AppStorage(travelSatelliteKey) private var satellite = true

    init(trip: TravelRecord) {
        self.trip = trip
        _camera = State(initialValue: fitRegion(for: [trip]))
        let readOnly = trip.shared.map { $0.permission != .write } ?? false
        _expenses = StateObject(wrappedValue: TripExpensesStore(trip: trip))
        _files = StateObject(wrappedValue: TripFilesStore(tripId: trip.id, readOnly: readOnly))
        _memories = StateObject(wrappedValue: TripMemoriesStore(tripId: trip.id, readOnly: readOnly))
    }

    // Owner sees everything; someone it's shared with sees basic info (itinerary/transport)
    // plus only the sections the owner switched on.
    private var showsExpenses: Bool { trip.shared?.expense ?? true }
    private var showsMemories: Bool { trip.shared?.memories ?? true }
    private var showsFiles: Bool { trip.shared?.files ?? true }
    private var showsAddExpense: Bool {
        showsExpenses && !expenses.readOnly && expenses.state == .ready && !expenses.data.isEmpty
    }

    private enum Section: String { case itinerary = "Itinerary", memories = "Memories", files = "Files", expenses = "Expenses" }

    private var sections: [Section] {
        (trip.stops.isEmpty ? [] : [.itinerary]) + (showsMemories ? [.memories] : [])
            + (showsFiles ? [.files] : []) + (showsExpenses ? [.expenses] : [])
    }

    private var hasMap: Bool { trip.stops.contains(where: \.hasCoords) }

    var body: some View {
        GeometryReader { geo in
            // With no mapped stops there's nothing to show behind the panel, so it stays tall.
            let peekHeight = (geo.size.height + geo.safeAreaInsets.bottom) * (hasMap ? 0.68 : 1)
            ZStack {
                if hasMap {
                    RouteMapView(stops: trip.stops, satellite: satellite, camera: $camera)
                        .mapAbovePanel(peekHeight: peekHeight)
                    MapTopFade()
                }
                MapPanel(isFull: $isFull, peekHeight: peekHeight) {
                    panelHeader
                } content: {
                    panelContent
                }
            }
        }
        .background(Theme.background)
        .overlay(alignment: .bottomTrailing) {
            if showsAddExpense && isFull {
                AddExpenseButton {
                    editorTarget = ExpenseEditorTarget(entry: nil, date: expenses.suggestedDate)
                }
                .padding(.trailing, 20)
                .padding(.bottom, 92)
                .transition(.scale.combined(with: .opacity))
            }
        }
        .sheet(item: $editorTarget) { target in
            ExpenseEditSheet(store: expenses, target: target)
        }
        .navigationTitle("Trip")
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(.hidden, for: .navigationBar)
        .toolbar {
            // The panel shows the trip's name, so the bar over the map stays clear.
            ToolbarItem(placement: .principal) { Color.clear.frame(width: 1, height: 1).accessibilityHidden(true) }
            if hasMap {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { satellite.toggle() } label: { Image(systemName: satellite ? "map" : "globe.asia.australia") }
                        .tint(Theme.ink)
                        .accessibilityLabel(satellite ? "Show plain map" : "Show satellite map")
                }
            }
            if trip.shared == nil {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { showShare = true } label: { Image(systemName: "person.crop.circle.badge.plus") }
                        .tint(Theme.ink)
                        .accessibilityLabel("Share trip")
                }
            }
        }
        .sheet(isPresented: $showShare) { TripShareSheet(trip: trip) }
        .task {
            // The trip list omits expenses (see `TravelRecord`), so fetch them on first appearance.
            if showsExpenses && expenses.state == .loading { await expenses.load() }
        }
        .task {
            flights = (try? await AgentService.shared.getTripFlights(id: trip.id)) ?? []
            if flights.contains(where: \.refreshing) { pollFlights() }
        }
        .task { await TransferPlaces.shared.resolve([trip]) }
        .onDisappear { flightPoll?.cancel() }
        .task { if showsMemories { await memories.load() } }
        .task { if showsFiles { await files.load() } }
    }

    // MARK: – Panel

    private var panelHeader: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(trip.title).font(Theme.serif(26, weight: .semibold)).foregroundStyle(Theme.ink)
                        .lineLimit(2).minimumScaleFactor(0.8)
                        .accessibilityAddTraits(.isHeader)
                    Text("\(trip.dateRangeLabel) · \(trip.dayCount) \(trip.dayCount == 1 ? "day" : "days")")
                        .font(.subheadline).foregroundStyle(Theme.inkSoft)
                        .lineLimit(1).minimumScaleFactor(0.8)
                }
                Spacer(minLength: 0)
                if let days = TripDay.daysFromToday(trip.startDate), days > 0 {
                    VStack(spacing: 0) {
                        Text("\(days)").font(Theme.serif(34, weight: .semibold)).foregroundStyle(Theme.travel)
                        Text(days == 1 ? "DAY TO GO" : "DAYS TO GO")
                            .font(.system(size: 11)).kerning(0.5).foregroundStyle(Theme.inkSoft)
                    }
                    .fixedSize()
                    .accessibilityElement(children: .combine)
                }
            }
            if sections.count > 1 {
                ThemeChipRow {
                    ForEach(sections, id: \.self) { section in
                        ThemeChip(label: section.rawValue, isActive: false) {
                            isFull = true
                            jumpTarget = section
                        }
                    }
                }
            }
        }
        .padding(.horizontal, 20).padding(.bottom, 12)
    }

    private var panelContent: some View {
        // Has to sit inside the panel: from outside it, the reader can't find the scroll view.
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    if let shared = trip.shared { sharedBanner(shared) }

                    if !trip.stops.isEmpty { itinerary.id(Section.itinerary) }
                    if showsMemories { TripMemoriesSection(store: memories, trip: trip).id(Section.memories) }
                    if showsFiles { TripFilesSection(store: files).id(Section.files) }
                    if showsExpenses {
                        TripExpensesSection(
                            store: expenses,
                            scrollTo: { id in withAnimation(.easeInOut) { proxy.scrollTo(id, anchor: .top) } },
                            editorTarget: $editorTarget
                        )
                        .id(Section.expenses)
                    }
                }
                .padding(.horizontal, 20).padding(.top, 8)
                // Clears the tab bar, plus the floating add button above it.
                .padding(.bottom, showsAddExpense ? 170 : 110)
                .id("top")
            }
            // The resting panel doesn't scroll, so it always shows the start of the trip.
            .onChange(of: isFull) { _, full in if !full { proxy.scrollTo("top", anchor: .top) } }
            .onChange(of: jumpTarget) { _, target in
                guard let target else { return }
                withAnimation(.easeInOut) { proxy.scrollTo(target, anchor: .top) }
                jumpTarget = nil
            }
        }
    }

    private func sharedBanner(_ shared: SharedAccess) -> some View {
        HStack(spacing: 10) {
            Image(systemName: "person.2.fill").foregroundStyle(Theme.travel)
            VStack(alignment: .leading, spacing: 2) {
                Text(shared.ownerEmail.map { "Shared by \($0)" } ?? "Shared with you")
                    .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
                    .lineLimit(1).truncationMode(.middle)
                Text(shared.permission == .write ? "You can view and edit" : "View only")
                    .font(.caption).foregroundStyle(Theme.inkSoft)
            }
            Spacer(minLength: 0)
        }
        .padding(12)
        .background(Theme.surface)
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    // MARK: – Itinerary

    private var itinerary: some View {
        let segments = trip.segments(flights: flights)
        return VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(trip.stops.enumerated()), id: \.offset) { index, stop in
                let rides = segments.filter { $0.leg == index }
                TimelineNode(title: "\(stop.city), \(stop.country)", notes: stop.notes, trailing: nil,
                             isConnection: false, isLast: rides.isEmpty) {
                    if let ride = rides.first { rideView(ride) }
                }
                ForEach(Array(rides.dropFirst().enumerated()), id: \.element.id) { i, ride in
                    TimelineNode(title: ride.from, notes: nil,
                                 trailing: connectionTime(from: rides[i], to: ride).map { "\($0) connection" } ?? "Connection",
                                 isConnection: true, isLast: false) {
                        rideView(ride)
                    }
                }
            }
        }
    }

    @ViewBuilder private func rideView(_ ride: TripSegment) -> some View {
        if let flight = ride.flight, flight.details != nil || canRefresh(flight) {
            FlightDetailCard(flight: flight, seat: ride.seat, remindHours: ride.remindHours,
                             arrivalDayOffset: ride.arrivalDayOffset, note: flightNotes[flight.id],
                             onRefresh: canRefresh(flight) ? { refresh(flight) } : nil)
        } else {
            HStack(spacing: 6) {
                if let t = ride.transport { Image(systemName: t.sfSymbol).font(.caption) }
                Text([ride.transport?.label ?? "Travel", ride.flightNumber.map(TripFlight.display), ride.seat.map { "Seat \($0)" }]
                    .compactMap { $0 }.joined(separator: " · "))
                    .font(.footnote)
            }
            .foregroundStyle(Theme.inkSoft)
        }
    }

    private func canRefresh(_ f: TripFlight) -> Bool {
        let today = ISO8601DateFormatter.string(from: Date(), timeZone: .current, formatOptions: [.withFullDate])
        return f.lookupEnabled && f.flightDate >= today && (trip.shared.map { $0.permission == .write } ?? true)
    }

    private func refresh(_ flight: TripFlight) {
        flightNotes[flight.id] = nil
        if let i = flights.firstIndex(where: { $0.id == flight.id }) { flights[i].refreshing = true }
        Task {
            do {
                try await AgentService.shared.refreshTripFlight(tripId: trip.id, flightId: flight.id)
                pollFlights()
            } catch {
                if let i = flights.firstIndex(where: { $0.id == flight.id }) { flights[i].refreshing = false }
                flightNotes[flight.id] = "Couldn't update now. Try again in a few minutes."
            }
        }
    }

    /// The server looks flights up in the background, so check every 5s until it's done.
    private func pollFlights() {
        flightPoll?.cancel()
        flightPoll = Task {
            for _ in 0..<24 {
                try? await Task.sleep(for: .seconds(5))
                if Task.isCancelled { return }
                guard let next = try? await AgentService.shared.getTripFlights(id: trip.id) else { continue }
                if Task.isCancelled { return }
                for old in flights where old.refreshing {
                    guard let new = next.first(where: { $0.id == old.id }), !new.refreshing else { continue }
                    flightNotes[new.id] = new.fetchedAt == old.fetchedAt
                        ? "Couldn't get an update. Try again later." : "Updated."
                }
                flights = next
                if !next.contains(where: \.refreshing) { return }
            }
            for i in flights.indices { flights[i].refreshing = false }
        }
    }

}

/// A city on the itinerary's vertical line, with the ride that leaves it underneath.
private struct TimelineNode<Ride: View>: View {
    let title: String
    let notes: String?
    let trailing: String?
    let isConnection: Bool
    let isLast: Bool
    @ViewBuilder var ride: Ride

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline) {
                Text(title).font(.system(size: 17, weight: .semibold)).foregroundStyle(Theme.ink)
                Spacer(minLength: 8)
                if let trailing { Text(trailing).font(.footnote).foregroundStyle(Theme.inkSoft) }
            }
            if let notes, !notes.isEmpty {
                Text(notes).font(.footnote).foregroundStyle(Theme.inkSoft)
            }
            ride
        }
        .padding(.bottom, isLast ? 0 : 16)
        .padding(.leading, 26)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(alignment: .topLeading) {
            ZStack(alignment: .top) {
                if !isLast {
                    Theme.travel.opacity(0.35).frame(width: 2).padding(.top, 20).padding(.bottom, -3)
                }
                Circle().fill(isConnection ? Theme.background : Theme.travel)
                    .overlay(Circle().strokeBorder(Theme.travel, lineWidth: 2.5))
                    .frame(width: 12, height: 12)
                    .padding(.top, 5)
            }
        }
    }
}

private struct FlightDetailCard: View {
    let flight: TripFlight
    let seat: String?
    let remindHours: Int?
    let arrivalDayOffset: Int
    let note: String?
    /// nil when this flight can't be refreshed.
    let onRefresh: (() -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                (Text(TripFlight.display(flight.flightNumber)).fontWeight(.semibold).foregroundStyle(Theme.ink)
                    + Text("  \(TripDay.label(flight.flightDate))").foregroundStyle(Theme.inkSoft))
                    .font(.footnote)
                Spacer()
                if let s = statusLabel(flight.details?.status) {
                    Text(s.text).font(.caption.weight(.medium)).foregroundStyle(s.bad ? Color.red : Theme.inkSoft)
                }
            }
            if let d = flight.details {
                HStack(alignment: .top, spacing: 12) {
                    endpoint("Departs", d.departure)
                    endpoint("Arrives", d.arrival, dayOffset: arrivalDayOffset)
                }
                if !summary(d).isEmpty { Text(summary(d)).font(.caption).foregroundStyle(Theme.inkSoft) }
            } else {
                Text("No current flight details").font(.caption).foregroundStyle(Theme.inkSoft)
            }
            if let seat { Label("Seat \(seat)", systemImage: "carseat.right").font(.caption).foregroundStyle(Theme.inkSoft) }
            if let remindHours {
                Label("Reminder \(remindHours)h before departure", systemImage: "bell").font(.caption).foregroundStyle(Theme.inkSoft)
            }
            if flight.dateAssumed {
                Text("Date assumed from your trip dates").font(.caption).foregroundStyle(Theme.inkSoft)
            }
            if let onRefresh {
                Button(action: onRefresh) {
                    Label(flight.refreshing ? "Updating…" : "Refresh", systemImage: "arrow.clockwise").font(.caption.weight(.medium))
                }
                .disabled(flight.refreshing)
                .tint(Theme.travel)
            }
            if let note, !flight.refreshing { Text(note).font(.caption).foregroundStyle(Theme.inkSoft) }
            if flight.details != nil {
                Link("Data by AeroDataBox", destination: URL(string: "https://aerodatabox.com")!)
                    .font(.caption2).tint(Theme.inkFaint)
            }
        }
        .padding(14)
        .background(Theme.surface)
        .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
    }

    private func endpoint(_ label: String, _ m: TripFlight.Movement, dayOffset: Int = 0) -> some View {
        let facts = [m.terminal.map { "Terminal \($0)" }, m.gate.map { "Gate \($0)" },
                     m.checkInDesk.map { "Check-in \($0)" }, m.baggageBelt.map { "Belt \($0)" }].compactMap { $0 }
        return VStack(alignment: .leading, spacing: 2) {
            Text([label, m.iata ?? m.city].compactMap { $0 }.joined(separator: " ")).font(.caption).foregroundStyle(Theme.inkSoft)
            HStack(alignment: .top, spacing: 2) {
                Text(m.time ?? "–").font(Theme.serif(24, weight: .semibold)).foregroundStyle(Theme.ink)
                if dayOffset != 0 {
                    Text(dayOffset > 0 ? "+\(dayOffset)" : "\(dayOffset)").font(.caption2.weight(.semibold)).foregroundStyle(Theme.ink)
                }
            }
            if let was = m.changedFrom { Text("Scheduled \(was)").font(.caption2).foregroundStyle(.orange) }
            if let airport = m.airport { Text(airport).font(.caption2).foregroundStyle(Theme.inkSoft).lineLimit(2) }
            ForEach(facts, id: \.self) { Text($0).font(.caption).foregroundStyle(Theme.ink) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func summary(_ d: TripFlight.Details) -> String {
        var parts: [String] = []
        if let a = d.airline { parts.append(d.codeshare == "IsCodeshared" ? "\(a) (codeshare)" : a) }
        if let m = d.aircraftModel { parts.append(m) }
        if let t = d.durationMinutes { parts.append(durationLabel(t)) }
        if let km = d.distanceKm { parts.append("\(km.formatted()) km") }
        return parts.joined(separator: " · ")
    }

    private func statusLabel(_ s: String?) -> (text: String, bad: Bool)? {
        switch s {
        case "Expected": return ("On schedule", false)
        case "CheckIn": return ("Check-in open", false)
        case "Boarding": return ("Boarding", false)
        case "GateClosed": return ("Gate closed", true)
        case "Departed", "EnRoute", "Approaching": return ("In the air", false)
        case "Arrived": return ("Arrived", false)
        case "Delayed": return ("Delayed", true)
        case "Canceled": return ("Cancelled", true)
        case "CanceledUncertain": return ("May be cancelled", true)
        case "Diverted": return ("Diverted", true)
        default: return nil
        }
    }
}

extension TransportType {
    var sfSymbol: String {
        switch self {
        case .plane: return "airplane"
        case .train: return "tram.fill"
        case .bus:   return "bus.fill"
        case .ferry: return "ferry.fill"
        case .car:   return "car.fill"
        case .walk:  return "figure.walk"
        }
    }
}

/// The trip's route with a labelled dot per stop.
private struct RouteMapView: View {
    let stops: [TravelStop]
    let satellite: Bool
    @Binding var camera: MapCameraPosition
    @ObservedObject private var places = TransferPlaces.shared

    var body: some View {
        // Round trips visit their home city twice; one dot is enough.
        var seen: Set<String> = []
        let cities = mappableStops(stops).filter { seen.insert($0.id).inserted }
        return Map(position: $camera) {
            routeContent(routeLines(for: stops, places: places), color: Color(hex: 0xf59e0b))
            ForEach(cities) { stop in
                Annotation(stop.city, coordinate: stop.coordinate) { RouteDot(color: Color(hex: 0xf59e0b)) }
            }
        }
        .mapStyle(travelMapStyle(satellite: satellite))
        .mapControlVisibility(.hidden)
    }
}

// MARK: – Memories / Files sections (private; never visible to chat)

private struct TripMemoriesSection: View {
    @ObservedObject var store: TripMemoriesStore
    let trip: TravelRecord

    var body: some View {
        let photos = store.sorted
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline) {
                SectionLabel(text: "Memories")
                Spacer()
                NavigationLink {
                    TripMemoriesView(store: store, stops: trip.stops)
                } label: {
                    Text(photos.isEmpty ? (store.readOnly ? "Open" : "Add photos") : "See all \(photos.count)")
                        .font(.subheadline).foregroundStyle(Theme.travel)
                }
            }
            NavigationLink {
                TripMemoriesView(store: store, stops: trip.stops)
            } label: {
                if photos.isEmpty {
                    ThemeCard {
                        HStack(spacing: 10) {
                            Image(systemName: "photo.on.rectangle.angled").foregroundStyle(Theme.travel)
                            Text(store.loading ? "Loading…" : (store.readOnly ? "No photos yet" : "No photos yet — add the moments from this trip"))
                                .font(.subheadline).foregroundStyle(Theme.inkSoft)
                        }
                    }
                } else {
                    HStack(spacing: 6) {
                        ForEach(Array(photos.prefix(photos.count > 4 ? 3 : 4))) { m in
                            MemoryThumb(memory: m, cornerRadius: 12)
                        }
                        if photos.count > 4 {
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .fill(Theme.graphite)
                                .aspectRatio(1, contentMode: .fit)
                                .overlay(Text("+\(photos.count - 3)").font(.headline).foregroundStyle(.white))
                        }
                        ForEach(0..<max(0, 4 - photos.count), id: \.self) { _ in Color.clear.aspectRatio(1, contentMode: .fit) }
                    }
                }
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Open memories")
        }
    }
}

private struct TripFilesSection: View {
    @ObservedObject var store: TripFilesStore

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline) {
                SectionLabel(text: "Files")
                Spacer()
                NavigationLink { TripFilesView(store: store) } label: {
                    Text(store.files.isEmpty ? (store.readOnly ? "Open" : "Add files") : "See all \(store.files.count)")
                        .font(.subheadline).foregroundStyle(Theme.travel)
                }
            }
            ThemeCard(padding: 0) {
                VStack(spacing: 0) {
                    if store.folders.isEmpty {
                        NavigationLink { TripFilesView(store: store) } label: {
                            row(icon: AnyView(Image(systemName: "doc.on.doc").foregroundStyle(Theme.travel)),
                                title: store.loading ? "Loading…" : (store.files.isEmpty ? "Tickets, bookings, itineraries" : "\(store.files.count) files"),
                                count: nil)
                        }
                    } else {
                        ForEach(Array(store.folders.enumerated()), id: \.element.id) { i, folder in
                            if i > 0 { Divider().overlay(Theme.hairline).padding(.leading, 52) }
                            NavigationLink { TripFolderView(store: store, folder: folder.name) } label: {
                                row(icon: AnyView(FolderGlyph(size: 26)), title: folder.name, count: folder.files.count)
                            }
                        }
                        if !store.looseFiles.isEmpty {
                            Divider().overlay(Theme.hairline).padding(.leading, 52)
                            NavigationLink { TripFilesView(store: store) } label: {
                                row(icon: AnyView(Image(systemName: "doc").foregroundStyle(Theme.inkSoft)),
                                    title: "Not in a folder", count: store.looseFiles.count)
                            }
                        }
                    }
                }
            }
            .buttonStyle(.plain)
            Label("Only you and people you share this trip with can see these. Chat can never read them.", systemImage: "lock")
                .font(.caption).foregroundStyle(Theme.inkSoft)
        }
    }

    private func row(icon: AnyView, title: String, count: Int?) -> some View {
        HStack(spacing: 12) {
            icon.frame(width: 28)
            Text(title).font(.body).foregroundStyle(Theme.ink)
            Spacer()
            if let count { Text("\(count)").font(.subheadline).foregroundStyle(Theme.inkSoft) }
            Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(Theme.inkFaint)
        }
        .padding(.horizontal, 16).frame(minHeight: 48)
        .contentShape(Rectangle())
    }
}

