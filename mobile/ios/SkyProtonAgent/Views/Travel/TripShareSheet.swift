import SwiftUI

// Owner-only: share a trip with registered users. Each person gets a permission (view, or
// view & edit) and switches for Expense / Memories / Files. Basic info (itinerary +
// transport) is always shared. Mirrors the web app's TripShareModal.
//
// Layout follows the iOS collaboration pattern: a compact list of people (avatar, email,
// one-line summary) that pushes a per-person settings page, rather than cramming every
// control into one form row.

// MARK: - Store

@MainActor
final class TripShareStore: ObservableObject {
    let tripId: String
    @Published var shares: [TripShare] = []
    @Published var loading = true
    @Published var busyId: String?
    @Published var error: String?

    private let service = AgentService.shared

    init(tripId: String) { self.tripId = tripId }

    func share(id: String) -> TripShare? { shares.first { $0.id == id } }

    func load() async {
        do {
            shares = try await service.listTripShares(tripId: tripId)
        } catch {
            self.error = error.localizedDescription
        }
        loading = false
    }

    func add(email: String, permission: SharePermission, sections: ShareSections) async -> Bool {
        error = nil
        do {
            let saved = try await service.shareTrip(tripId: tripId, email: email, permission: permission,
                                                   expense: sections.expense, memories: sections.memories,
                                                   files: sections.files)
            if let i = shares.firstIndex(where: { $0.id == saved.id }) { shares[i] = saved } else { shares.append(saved) }
            return true
        } catch {
            self.error = error.localizedDescription
            return false
        }
    }

    /// Optimistic: show the change at once, reload if the server refuses.
    func patch(_ id: String, _ fields: [String: Any], apply: (inout TripShare) -> Void) async {
        guard let i = shares.firstIndex(where: { $0.id == id }) else { return }
        apply(&shares[i])
        busyId = id
        error = nil
        defer { busyId = nil }
        do {
            let saved = try await service.updateTripShare(tripId: tripId, shareId: id, fields)
            if let j = shares.firstIndex(where: { $0.id == saved.id }) { shares[j] = saved }
        } catch {
            self.error = error.localizedDescription
            await load()
        }
    }

    func remove(_ id: String) async {
        busyId = id
        defer { busyId = nil }
        do {
            try await service.deleteTripShare(tripId: tripId, shareId: id)
            shares.removeAll { $0.id == id }
        } catch {
            self.error = error.localizedDescription
        }
    }
}

struct ShareSections: Equatable {
    var expense = false
    var memories = false
    var files = false
}

/// The opt-in sections, with the SF Symbol and tint used everywhere in this sheet.
private enum ShareSectionKind: String, CaseIterable, Identifiable {
    case expense, memories, files
    var id: String { rawValue }

    var title: String {
        switch self {
        case .expense:  return "Expenses"
        case .memories: return "Memories"
        case .files:    return "Files"
        }
    }
    var symbol: String {
        switch self {
        case .expense:  return "creditcard.fill"
        case .memories: return "photo.on.rectangle.angled"
        case .files:    return "doc.fill"
        }
    }
    var tint: Color {
        switch self {
        case .expense:  return .green
        case .memories: return .pink
        case .files:    return .blue
        }
    }
    var keyPath: WritableKeyPath<TripShare, Bool> {
        switch self {
        case .expense:  return \.expense
        case .memories: return \.memories
        case .files:    return \.files
        }
    }
    var draftKeyPath: WritableKeyPath<ShareSections, Bool> {
        switch self {
        case .expense:  return \.expense
        case .memories: return \.memories
        case .files:    return \.files
        }
    }
}

// MARK: - Sheet

struct TripShareSheet: View {
    let trip: TravelRecord
    @StateObject private var store: TripShareStore
    @State private var showAdd = false
    @State private var pendingRemove: TripShare?
    @Environment(\.dismiss) private var dismiss

    init(trip: TravelRecord) {
        self.trip = trip
        _store = StateObject(wrappedValue: TripShareStore(tripId: trip.id))
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    HStack(spacing: 14) {
                        Image(systemName: "person.2.fill")
                            .font(.title2)
                            .foregroundStyle(Theme.travel)
                            .frame(width: 48, height: 48)
                            .background(Theme.travel.opacity(0.12), in: Circle())
                        VStack(alignment: .leading, spacing: 3) {
                            Text(trip.title).font(.headline).foregroundStyle(Theme.ink).lineLimit(1)
                            Text("Itinerary and transport are always included. Choose what else each person sees.")
                                .font(.footnote).foregroundStyle(Theme.inkSoft)
                        }
                    }
                    .padding(.vertical, 4)
                }

                if let error = store.error {
                    Section { Label(error, systemImage: "exclamationmark.triangle.fill").font(.footnote).foregroundStyle(Theme.negative) }
                }

                Section {
                    Button { showAdd = true } label: {
                        Label("Add Person", systemImage: "person.crop.circle.badge.plus")
                            .font(.body.weight(.medium))
                    }
                }

                Section {
                    if store.loading {
                        HStack { Spacer(); ProgressView(); Spacer() }
                    } else if store.shares.isEmpty {
                        Text("Only you can see this trip.").foregroundStyle(Theme.inkSoft)
                    } else {
                        ForEach(store.shares) { share in
                            NavigationLink {
                                ShareDetailView(store: store, shareId: share.id)
                            } label: {
                                PersonRow(share: share)
                            }
                            .swipeActions(edge: .trailing) {
                                Button(role: .destructive) { pendingRemove = share } label: {
                                    Label("Remove", systemImage: "person.crop.circle.badge.minus")
                                }
                            }
                        }
                    }
                } header: {
                    Text("People with access")
                } footer: {
                    if !store.shares.isEmpty {
                        Text("Tap a person to change what they can see. Swipe left to stop sharing.")
                    }
                }
            }
            .listStyle(.insetGrouped)
            .navigationTitle("Share Trip")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .sheet(isPresented: $showAdd) { AddPersonSheet(store: store) }
            .confirmationDialog(
                "Stop sharing with \(pendingRemove?.granteeEmail ?? "")?",
                isPresented: Binding(get: { pendingRemove != nil }, set: { if !$0 { pendingRemove = nil } }),
                titleVisibility: .visible, presenting: pendingRemove
            ) { share in
                Button("Stop Sharing", role: .destructive) { Task { await store.remove(share.id) } }
            } message: { _ in
                Text("They'll lose access to this trip right away.")
            }
            .task { await store.load() }
        }
        .tint(Theme.travel)
    }
}

// MARK: - Pieces

private struct Avatar: View {
    let email: String
    var size: CGFloat = 38
    var body: some View {
        Text(email.prefix(1).uppercased())
            .font(.system(size: size * 0.42, weight: .semibold, design: .rounded))
            .foregroundStyle(.white)
            .frame(width: size, height: size)
            .background(Theme.travel.gradient, in: Circle())
    }
}

private struct PersonRow: View {
    let share: TripShare

    var body: some View {
        HStack(spacing: 12) {
            Avatar(email: share.granteeEmail)
            VStack(alignment: .leading, spacing: 4) {
                Text(share.granteeEmail)
                    .font(.body).foregroundStyle(Theme.ink)
                    .lineLimit(1).truncationMode(.middle)
                HStack(spacing: 6) {
                    Text(share.permission.label)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(share.permission == .write ? Theme.travel : Theme.inkSoft)
                    let on = ShareSectionKind.allCases.filter { share[keyPath: $0.keyPath] }
                    if !on.isEmpty {
                        Text("·").font(.caption).foregroundStyle(Theme.inkFaint)
                        ForEach(on) { s in
                            Image(systemName: s.symbol).font(.caption2).foregroundStyle(s.tint)
                                .accessibilityLabel(s.title)
                        }
                    }
                }
            }
        }
        .padding(.vertical, 2)
    }
}

/// An SF-Symbol tile in the style of Settings rows.
private struct IconTile: View {
    let symbol: String
    let tint: Color
    var body: some View {
        Image(systemName: symbol)
            .font(.system(size: 14, weight: .semibold))
            .foregroundStyle(.white)
            .frame(width: 29, height: 29)
            .background(tint, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
    }
}

private struct BasicInfoRow: View {
    var body: some View {
        HStack(spacing: 12) {
            IconTile(symbol: "map.fill", tint: .gray)
            VStack(alignment: .leading, spacing: 1) {
                Text("Basic info")
                Text("Itinerary & transport").font(.caption).foregroundStyle(Theme.inkSoft)
            }
            Spacer()
            Text("Always").font(.subheadline).foregroundStyle(Theme.inkFaint)
            Image(systemName: "lock.fill").font(.caption).foregroundStyle(Theme.inkFaint)
        }
    }
}

private struct SectionToggleRow: View {
    let kind: ShareSectionKind
    @Binding var isOn: Bool
    var body: some View {
        Toggle(isOn: $isOn) {
            HStack(spacing: 12) {
                IconTile(symbol: kind.symbol, tint: kind.tint)
                Text(kind.title)
            }
        }
    }
}

private struct PermissionRows: View {
    @Binding var selection: SharePermission
    var body: some View {
        ForEach(SharePermission.allCases, id: \.self) { p in
            Button { selection = p } label: {
                HStack(spacing: 12) {
                    Image(systemName: p == .read ? "eye" : "pencil")
                        .frame(width: 22)
                        .foregroundStyle(Theme.travel)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(p.label).foregroundStyle(Theme.ink)
                        Text(p == .read ? "See the trip and the sections you turn on"
                                        : "Also edit the trip and those sections")
                            .font(.caption).foregroundStyle(Theme.inkSoft)
                    }
                    Spacer()
                    if selection == p {
                        Image(systemName: "checkmark").font(.body.weight(.semibold)).foregroundStyle(Theme.travel)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }
}

// MARK: - Per-person settings

private struct ShareDetailView: View {
    @ObservedObject var store: TripShareStore
    let shareId: String
    @State private var confirmRemove = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        Group {
            if let share = store.share(id: shareId) {
                form(share)
            } else {
                Color.clear.onAppear { dismiss() }   // removed elsewhere
            }
        }
        .navigationTitle("Access")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func form(_ share: TripShare) -> some View {
        let busy = store.busyId == shareId
        return List {
            Section {
                VStack(spacing: 8) {
                    Avatar(email: share.granteeEmail, size: 64)
                    Text(share.granteeEmail)
                        .font(.headline).foregroundStyle(Theme.ink)
                        .lineLimit(1).truncationMode(.middle)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 6)
                .listRowBackground(Color.clear)
            }

            Section("Permission") {
                PermissionRows(selection: Binding(
                    get: { share.permission },
                    set: { v in
                        guard v != share.permission else { return }
                        Task { await store.patch(shareId, ["permission": v.rawValue]) { $0.permission = v } }
                    }))
            }
            .disabled(busy)

            Section {
                BasicInfoRow()
                ForEach(ShareSectionKind.allCases) { kind in
                    SectionToggleRow(kind: kind, isOn: Binding(
                        get: { share[keyPath: kind.keyPath] },
                        set: { v in Task { await store.patch(shareId, [kind.rawValue: v]) { $0[keyPath: kind.keyPath] = v } } }))
                }
            } header: {
                Text("What they can see")
            } footer: {
                Text("They can never delete the trip, share it with others or change Allow Chat.")
            }
            .disabled(busy)

            if let error = store.error {
                Section { Text(error).font(.footnote).foregroundStyle(Theme.negative) }
            }

            Section {
                Button("Stop Sharing", role: .destructive) { confirmRemove = true }
                    .frame(maxWidth: .infinity)
            }
        }
        .listStyle(.insetGrouped)
        .confirmationDialog("Stop sharing with \(share.granteeEmail)?", isPresented: $confirmRemove,
                            titleVisibility: .visible) {
            Button("Stop Sharing", role: .destructive) {
                Task { await store.remove(shareId); dismiss() }
            }
        } message: { Text("They'll lose access to this trip right away.") }
    }
}

// MARK: - Add person

private struct AddPersonSheet: View {
    @ObservedObject var store: TripShareStore
    @State private var email = ""
    @State private var permission: SharePermission = .read
    @State private var sections = ShareSections()
    @State private var saving = false
    @FocusState private var emailFocused: Bool
    @Environment(\.dismiss) private var dismiss

    private var trimmed: String { email.trimmingCharacters(in: .whitespaces) }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    TextField("name@example.com", text: $email)
                        .keyboardType(.emailAddress)
                        .textContentType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .focused($emailFocused)
                        .submitLabel(.done)
                } header: {
                    Text("Email")
                } footer: {
                    Text("They need an account in the app.")
                }

                Section("Permission") { PermissionRows(selection: $permission) }

                Section("What they can see") {
                    BasicInfoRow()
                    ForEach(ShareSectionKind.allCases) { kind in
                        SectionToggleRow(kind: kind, isOn: draftBinding(kind))
                    }
                }

                if let error = store.error {
                    Section { Text(error).font(.footnote).foregroundStyle(Theme.negative) }
                }
            }
            .listStyle(.insetGrouped)
            .navigationTitle("Add Person")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if saving {
                        ProgressView()
                    } else {
                        Button("Share") { Task { await save() } }
                            .fontWeight(.semibold)
                            .disabled(trimmed.isEmpty)
                    }
                }
            }
            .onAppear {
                store.error = nil
                emailFocused = true
            }
        }
        .tint(Theme.travel)
        .presentationDetents([.large])
    }

    private func draftBinding(_ kind: ShareSectionKind) -> Binding<Bool> {
        let path = kind.draftKeyPath
        return Binding(get: { sections[keyPath: path] }, set: { sections[keyPath: path] = $0 })
    }

    private func save() async {
        saving = true
        defer { saving = false }
        if await store.add(email: trimmed, permission: permission, sections: sections) { dismiss() }
    }
}
