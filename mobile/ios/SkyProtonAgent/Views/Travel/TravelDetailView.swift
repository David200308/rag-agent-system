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

    init(trip: TravelRecord) {
        self.trip = trip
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

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {

                    VStack(alignment: .leading, spacing: 2) {
                        Text(trip.title).font(Theme.serif(24, weight: .semibold)).foregroundStyle(Theme.ink)
                        Text(trip.dateRangeLabel).font(.subheadline).foregroundStyle(Theme.inkFaint)
                    }

                    if let shared = trip.shared { sharedBanner(shared) }

                    if !trip.stops.isEmpty {
                        RouteMapView(stops: trip.stops, trip: trip)
                            .frame(height: 190)
                            .background(Theme.chipFill)
                            .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
                    }

                    if !trip.stops.isEmpty {
                        SectionLabel(text: "Itinerary")
                        itineraryCard
                    }

                    if showsMemories { TripMemoriesSection(store: memories, trip: trip) }
                    if showsFiles { TripFilesSection(store: files) }

                    if showsExpenses {
                        TripExpensesSection(
                            store: expenses,
                            scrollTo: { id in withAnimation(.easeInOut) { proxy.scrollTo(id, anchor: .top) } },
                            editorTarget: $editorTarget
                        )
                    }
                }
                .padding(20)
                // Room for the floating add button above the tab bar.
                .padding(.bottom, showsAddExpense ? 56 : 0)
            }
        }
        .background(Theme.background)
        .tabBarSafeArea()
        .overlay(alignment: .bottomTrailing) {
            if showsAddExpense {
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
        .toolbar {
            if trip.shared == nil {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { showShare = true } label: { Image(systemName: "person.crop.circle.badge.plus") }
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
        .onDisappear { flightPoll?.cancel() }
        .task { if showsMemories { await memories.load() } }
        .task { if showsFiles { await files.load() } }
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

    private var itineraryCard: some View {
        ThemeCard {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(trip.stops.enumerated()), id: \.offset) { index, stop in
                    HStack(alignment: .top, spacing: 10) {
                        Circle().fill(Theme.travel).frame(width: 9, height: 9).padding(.top, 5)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("\(stop.city), \(stop.country)").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
                            if let notes = stop.notes, !notes.isEmpty {
                                Text(notes).font(.caption).foregroundStyle(Theme.inkFaint)
                            }
                        }
                    }
                    .padding(.vertical, 8)

                    if index < trip.stops.count - 1 {
                        let next = trip.stops[index + 1]
                        Rectangle().fill(Theme.hairline).frame(width: 1, height: 14).padding(.leading, 4)
                        HStack(spacing: 6) {
                            if let t = next.transport {
                                Image(systemName: t.sfSymbol).font(.caption)
                            }
                            Text(connectorLabel(for: next)).font(.caption)
                        }
                        .foregroundStyle(Theme.inkSoft)
                        .padding(.leading, 20)
                        ForEach(Array(legFlights(for: next).enumerated()), id: \.offset) { _, item in
                            FlightDetailCard(flight: item.flight, remindHours: item.remind, note: flightNotes[item.flight.id],
                                             onRefresh: canRefresh(item.flight) ? { refresh(item.flight) } : nil)
                                .padding(.leading, 20).padding(.top, 8)
                        }
                        Rectangle().fill(Theme.hairline).frame(width: 1, height: 14).padding(.leading, 4)
                    }
                }
            }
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

    /// Looked-up flights for one leg, in travel order.
    private func legFlights(for stop: TravelStop) -> [(flight: TripFlight, remind: Int?)] {
        guard stop.transport == .plane else { return [] }
        let segments = [(stop.flightNumber, stop.flightDate, stop.flightRemindHours)]
            + (stop.transfers ?? []).map { ($0.flightNumber, $0.flightDate, $0.flightRemindHours) }
        return segments.compactMap { (number, date, remind) -> (flight: TripFlight, remind: Int?)? in
            guard let number, !number.isEmpty else { return nil }
            let key = TripFlight.normalize(number)
            let match = flights.first { f in
                guard f.flightNumber == key, f.details != nil || canRefresh(f) else { return false }
                if let date, !date.isEmpty { return f.flightDate == date }
                return f.dateAssumed
            }
            return match.map { (flight: $0, remind: remind) }
        }
    }

    private func connectorLabel(for stop: TravelStop) -> String {
        var parts: [String] = [stop.transport?.label ?? "Travel"]
        let transfers = stop.transfers ?? []
        if transfers.isEmpty {
            if let flight = stop.flightNumber, !flight.isEmpty { parts.append(flight) }
            if let seat = stop.seatNumber, !seat.isEmpty { parts.append("Seat \(seat)") }
        } else {
            // e.g. "Plane · via Doha · QR819 / QR115"
            parts.append("via " + transfers.map(\.city).joined(separator: ", "))
            let flights = ([stop.flightNumber] + transfers.map(\.flightNumber))
                .compactMap { $0 }.filter { !$0.isEmpty }
            if !flights.isEmpty { parts.append(flights.joined(separator: " / ")) }
        }
        return parts.joined(separator: " · ")
    }
}

private struct FlightDetailCard: View {
    let flight: TripFlight
    let remindHours: Int?
    let note: String?
    /// nil when this flight can't be refreshed.
    let onRefresh: (() -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("\(flight.flightNumber) · \(flight.flightDate)").font(.caption.weight(.semibold)).foregroundStyle(Theme.ink)
                Spacer()
                if let s = statusLabel(flight.details?.status) {
                    Text(s.text).font(.caption.weight(.medium)).foregroundStyle(s.bad ? Color.red : Theme.inkSoft)
                }
            }
            if let d = flight.details {
                HStack(alignment: .top, spacing: 12) {
                    endpoint("Departs", d.departure)
                    endpoint("Arrives", d.arrival)
                }
                if !summary(d).isEmpty { Text(summary(d)).font(.caption).foregroundStyle(Theme.inkSoft) }
            } else {
                Text("No current flight details").font(.caption).foregroundStyle(Theme.inkSoft)
            }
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
        .padding(12)
        .background(Theme.chipFill)
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private func endpoint(_ label: String, _ m: TripFlight.Movement) -> some View {
        let facts = [m.terminal.map { "Terminal \($0)" }, m.gate.map { "Gate \($0)" },
                     m.checkInDesk.map { "Check-in \($0)" }, m.baggageBelt.map { "Belt \($0)" }].compactMap { $0 }
        return VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.caption2).foregroundStyle(Theme.inkSoft)
            Text([m.iata ?? m.city, m.time].compactMap { $0 }.joined(separator: " · "))
                .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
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
        if let t = d.durationMinutes { parts.append("\(t / 60)h \(t % 60)m") }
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

private extension TransportType {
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

/// A real MapKit route: a marker per stop, a polyline connecting them in order, dashed to
/// match each leg's transport (mirrors the web app's Leaflet map's `dashArray` convention —
/// plane legs dashed, ferry legs finely dashed, everything else solid).
private struct RouteMapView: View {
    let stops: [TravelStop]
    let trip: TravelRecord

    var body: some View {
        Map(initialPosition: fitRegion(for: [trip])) {
            ForEach(Array(legs(for: stops).enumerated()), id: \.offset) { _, leg in
                MapPolyline(coordinates: [
                    CLLocationCoordinate2D(latitude: leg.from.lat, longitude: leg.from.lon),
                    CLLocationCoordinate2D(latitude: leg.to.lat, longitude: leg.to.lon),
                ])
                .stroke(Theme.travel, style: StrokeStyle(lineWidth: 2.5, lineCap: .round, dash: mapDashPattern(for: leg.to.transport)))
            }
            ForEach(Array(stops.enumerated()), id: \.offset) { _, stop in
                Annotation(stop.city, coordinate: CLLocationCoordinate2D(latitude: stop.lat, longitude: stop.lon)) {
                    VStack(spacing: 3) {
                        Circle()
                            .fill(Theme.surface)
                            .overlay(Circle().stroke(Theme.travel, lineWidth: 2))
                            .frame(width: 10, height: 10)
                        Text(stop.city)
                            .font(.caption2.weight(.medium))
                            .foregroundStyle(Theme.inkSoft)
                            .padding(.horizontal, 5).padding(.vertical, 2)
                            .background(Theme.surface.opacity(0.9))
                            .clipShape(Capsule())
                    }
                }
                .annotationTitles(.hidden)
            }
        }
        .mapStyle(.standard(pointsOfInterest: .excludingAll))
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

