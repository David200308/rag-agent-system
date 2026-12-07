import SwiftUI
import MapKit

struct TravelDetailView: View {
    let trip: TravelRecord
    @StateObject private var expenses: TripExpensesStore
    @StateObject private var files: TripFilesStore
    @StateObject private var memories: TripMemoriesStore
    @State private var editorTarget: ExpenseEditorTarget?
    @State private var showShare = false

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
                        Rectangle().fill(Theme.hairline).frame(width: 1, height: 14).padding(.leading, 4)
                    }
                }
            }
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

