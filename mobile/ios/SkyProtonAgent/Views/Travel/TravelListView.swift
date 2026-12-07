import SwiftUI
import MapKit

struct TravelListView: View {
    @State private var trips: [TravelRecord] = []
    @State private var sharedTrips: [TravelRecord] = []
    @State private var pendingLeave: TravelRecord?
    @State private var isLoading = false
    @State private var loadError: String?
    @State private var showAnalysis = false

    private let service = AgentService.shared

    private var countryCount: Int {
        Set(trips.flatMap { $0.stops.map(\.country) }).count
    }

    var body: some View {
        NavigationStack {
            Group {
                if isLoading && trips.isEmpty && sharedTrips.isEmpty {
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(Theme.background)
                } else {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 18) {
                            titleRow
                            if let err = loadError {
                                HStack(spacing: 8) {
                                    Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                                    Text(err).font(.caption).foregroundStyle(Theme.inkSoft)
                                }
                                .padding(12)
                                .background(Theme.surface)
                                .clipShape(RoundedRectangle(cornerRadius: 12))
                            }

                            if (trips + sharedTrips).contains(where: { !$0.stops.isEmpty }) {
                                TravelOverviewMap(trips: trips + sharedTrips)
                                    .frame(height: 180)
                                    .background(Theme.chipFill)
                                    .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
                            }

                            if !trips.isEmpty { statStrip }

                            if trips.isEmpty && sharedTrips.isEmpty {
                                Text(loadError == nil ? "No trips yet" : "No trips")
                                    .foregroundStyle(Theme.inkFaint)
                                    .frame(maxWidth: .infinity)
                                    .padding(.top, 60)
                            } else {
                                ForEach(trips) { trip in
                                    NavigationLink {
                                        TravelDetailView(trip: trip)
                                    } label: {
                                        TripCard(trip: trip)
                                    }
                                    .buttonStyle(.plain)
                                }
                                if !sharedTrips.isEmpty {
                                    Label("Shared with me", systemImage: "person.2")
                                        .font(.caption.weight(.semibold))
                                        .textCase(.uppercase)
                                        .foregroundStyle(Theme.inkSoft)
                                        .padding(.top, 6)
                                    ForEach(sharedTrips) { trip in
                                        NavigationLink {
                                            TravelDetailView(trip: trip)
                                        } label: {
                                            TripCard(trip: trip)
                                        }
                                        .buttonStyle(.plain)
                                        .contextMenu {
                                            Button(role: .destructive) { pendingLeave = trip } label: {
                                                Label("Remove from My Trips", systemImage: "rectangle.portrait.and.arrow.right")
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        .padding(.horizontal, 20)
                        .padding(.top, 16)
                    }
                    .background(Theme.background)
                    .tabBarSafeArea()
                    .refreshable { await load() }
                }
            }
            .navigationBarTitleDisplayMode(.inline)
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

    private var titleRow: some View {
        HStack(alignment: .firstTextBaseline) {
            Text("Travel")
                .font(Theme.serif(34, weight: .bold).italic())
                .foregroundStyle(Theme.ink)
            Spacer()
            if !trips.isEmpty {
                Button { showAnalysis = true } label: {
                    Image(systemName: "chart.bar.xaxis")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(Theme.ink)
                        .frame(width: 36, height: 36)
                        .background(Theme.chipFill)
                        .clipShape(Circle())
                }
            }
        }
    }

    private var statStrip: some View {
        ThemeCard(padding: 16) {
            HStack {
                statColumn(value: "\(trips.count)", label: "Trips")
                Divider().overlay(Theme.hairline).frame(height: 28)
                statColumn(value: "\(countryCount)", label: "Countries")
            }
        }
    }

    private func statColumn(value: String, label: String) -> some View {
        VStack(spacing: 2) {
            Text(value).font(Theme.serif(24, weight: .semibold)).foregroundStyle(Theme.ink)
            Text(label).font(.caption).foregroundStyle(Theme.inkFaint)
        }
        .frame(maxWidth: .infinity)
    }

    private func load() async {
        isLoading = trips.isEmpty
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

private struct TripCard: View {
    let trip: TravelRecord

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ZStack(alignment: .topTrailing) {
                LinearGradient(colors: [Theme.travel, Theme.travel.opacity(0.65)],
                                startPoint: .topLeading, endPoint: .bottomTrailing)
                    .frame(height: 84)
                RouteSketch(stopCount: max(trip.stops.count, 1))
                    .frame(height: 84)
                    .clipped()
                if let shared = trip.shared {
                    Label(shared.permission == .write ? "Shared · Can edit" : "Shared · View only", systemImage: "person.2.fill")
                        .font(.caption2.weight(.semibold))
                        .padding(.horizontal, 9).padding(.vertical, 4)
                        .background(Theme.surface.opacity(0.92))
                        .foregroundStyle(Theme.travel)
                        .clipShape(Capsule())
                        .padding(10)
                } else if trip.isUpcoming {
                    Text("Upcoming")
                        .font(.caption2.weight(.semibold))
                        .padding(.horizontal, 9).padding(.vertical, 4)
                        .background(Theme.surface.opacity(0.92))
                        .foregroundStyle(Theme.travel)
                        .clipShape(Capsule())
                        .padding(10)
                }
            }
            .clipShape(UnevenRoundedRectangle(topLeadingRadius: 22, topTrailingRadius: 22))

            VStack(alignment: .leading, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(trip.title).font(Theme.serif(19, weight: .semibold)).foregroundStyle(Theme.ink)
                    Text(trip.dateRangeLabel).font(.caption).foregroundStyle(Theme.inkFaint)
                    if let owner = trip.shared?.ownerEmail {
                        Text("by \(owner)").font(.caption).foregroundStyle(Theme.inkSoft).lineLimit(1)
                    }
                }
                if !trip.stops.isEmpty {
                    Text(trip.routeLabel)
                        .font(.caption)
                        .foregroundStyle(Theme.inkSoft)
                        .lineLimit(2)
                }
                Divider().overlay(Theme.hairline)
                Text("\(trip.dayCount) days · \(trip.stops.count) stops")
                    .font(.caption)
                    .foregroundStyle(Theme.inkSoft)
            }
            .padding(16)
        }
        .background(Theme.surface)
        .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
        .shadow(color: .black.opacity(0.06), radius: 14, y: 6)
    }
}

private struct RouteSketch: View {
    let stopCount: Int

    var body: some View {
        GeometryReader { geo in
            let n = max(stopCount, 2)
            let points: [CGPoint] = (0..<n).map { i in
                let x = geo.size.width * CGFloat(i) / CGFloat(n - 1)
                let y = geo.size.height * (i % 2 == 0 ? 0.7 : 0.35)
                return CGPoint(x: x, y: y)
            }
            Path { path in
                guard let first = points.first else { return }
                path.move(to: first)
                for p in points.dropFirst() { path.addLine(to: p) }
            }
            .stroke(Color.white.opacity(0.6), style: StrokeStyle(lineWidth: 1.4, dash: [1, 6]))

            ForEach(Array(points.enumerated()), id: \.offset) { _, p in
                Circle().fill(Color.white).frame(width: 6, height: 6).position(p)
            }
        }
    }
}

/// All trips overlaid on one MapKit map, each trip's route/stops in its own color from
/// `tripColors` — mirrors the web app's multi-trip Leaflet overview map. Unlike the
/// single-trip detail map, stops here are small dots without a permanent city label,
/// since a dozen trips' worth of labels would clutter a card this size.
private struct TravelOverviewMap: View {
    let trips: [TravelRecord]

    var body: some View {
        Map(initialPosition: fitRegion(for: trips)) {
            ForEach(Array(trips.enumerated()), id: \.element.id) { idx, trip in
                let color = tripColors[idx % tripColors.count]
                ForEach(Array(legs(for: trip.stops).enumerated()), id: \.offset) { _, leg in
                    MapPolyline(coordinates: [
                        CLLocationCoordinate2D(latitude: leg.from.lat, longitude: leg.from.lon),
                        CLLocationCoordinate2D(latitude: leg.to.lat, longitude: leg.to.lon),
                    ])
                    .stroke(color, style: StrokeStyle(lineWidth: 2, lineCap: .round, dash: mapDashPattern(for: leg.to.transport)))
                }
                ForEach(Array(trip.stops.enumerated()), id: \.offset) { _, stop in
                    Annotation(stop.city, coordinate: CLLocationCoordinate2D(latitude: stop.lat, longitude: stop.lon)) {
                        Circle()
                            .fill(color)
                            .frame(width: 8, height: 8)
                            .overlay(Circle().stroke(Theme.surface, lineWidth: 1.5))
                    }
                    .annotationTitles(.hidden)
                }
            }
        }
        .mapStyle(.standard(pointsOfInterest: .excludingAll))
    }
}
