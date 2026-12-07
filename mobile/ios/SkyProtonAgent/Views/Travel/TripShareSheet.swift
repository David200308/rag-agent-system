import SwiftUI

/// Owner-only: share a trip with registered users. Each person gets a permission (view, or
/// view & edit) and switches for Expense / Memories / Files. Basic info (itinerary +
/// transport) is always shared. Mirrors the web app's TripShareModal.
struct TripShareSheet: View {
    let trip: TravelRecord

    @State private var shares: [TripShare] = []
    @State private var loading = true
    @State private var error: String?
    @State private var busyId: String?
    @State private var pendingRemove: TripShare?

    @State private var email = ""
    @State private var permission: SharePermission = .read
    @State private var expense = false
    @State private var memories = false
    @State private var files = false
    @State private var adding = false

    @Environment(\.dismiss) private var dismiss
    private let service = AgentService.shared

    var body: some View {
        NavigationStack {
            Form {
                if let error {
                    Section { Text(error).font(.footnote).foregroundStyle(Theme.negative) }
                }

                Section {
                    TextField("Email of a registered user", text: $email)
                        .keyboardType(.emailAddress)
                        .textContentType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    Picker("Permission", selection: $permission) {
                        ForEach(SharePermission.allCases, id: \.self) { Text($0.label).tag($0) }
                    }
                    sectionToggles(expense: $expense, memories: $memories, files: $files)
                    Button {
                        Task { await add() }
                    } label: {
                        HStack {
                            Spacer()
                            if adding { ProgressView() } else { Text("Share").fontWeight(.semibold) }
                            Spacer()
                        }
                    }
                    .disabled(adding || email.trimmingCharacters(in: .whitespaces).isEmpty)
                } header: {
                    Text("Add person")
                } footer: {
                    Text("“Can view & edit” lets them change the trip and any section you switch on. They can never delete the trip, re-share it or change Allow Chat.")
                }

                Section("People with access") {
                    if loading {
                        ProgressView().frame(maxWidth: .infinity)
                    } else if shares.isEmpty {
                        Text("Only you can see this trip.").foregroundStyle(Theme.inkSoft)
                    } else {
                        ForEach($shares) { $share in
                            shareRow($share)
                        }
                    }
                }
            }
            .navigationTitle("Share Trip")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .confirmationDialog(
                "Stop sharing with \(pendingRemove?.granteeEmail ?? "")?",
                isPresented: Binding(get: { pendingRemove != nil }, set: { if !$0 { pendingRemove = nil } }),
                titleVisibility: .visible, presenting: pendingRemove
            ) { share in
                Button("Stop sharing", role: .destructive) { Task { await remove(share) } }
            }
            .task { await load() }
        }
        .tint(Theme.travel)
    }

    // MARK: Pieces

    private func sectionToggles(expense: Binding<Bool>, memories: Binding<Bool>, files: Binding<Bool>,
                                disabled: Bool = false) -> some View {
        Group {
            Toggle(isOn: .constant(true)) {
                Label("Basic info (itinerary + transport)", systemImage: "lock")
            }
            .disabled(true)
            Toggle("💰 Expense", isOn: expense).disabled(disabled)
            Toggle("📸 Memories", isOn: memories).disabled(disabled)
            Toggle("📎 Files", isOn: files).disabled(disabled)
        }
    }

    private func shareRow(_ share: Binding<TripShare>) -> some View {
        let s = share.wrappedValue
        let busy = busyId == s.id
        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(s.granteeEmail).font(.subheadline.weight(.semibold)).lineLimit(1).truncationMode(.middle)
                Spacer()
                Button(role: .destructive) { pendingRemove = s } label: { Image(systemName: "trash") }
                    .buttonStyle(.borderless)
                    .disabled(busy)
                    .accessibilityLabel("Stop sharing with \(s.granteeEmail)")
            }
            Picker("Permission", selection: Binding(
                get: { share.wrappedValue.permission },
                set: { v in Task { await patch(s, ["permission": v.rawValue]) { $0.permission = v } } })
            ) {
                ForEach(SharePermission.allCases, id: \.self) { Text($0.label).tag($0) }
            }
            .disabled(busy)
            Toggle("💰 Expense", isOn: toggleBinding(s, key: "expense", \.expense)).disabled(busy)
            Toggle("📸 Memories", isOn: toggleBinding(s, key: "memories", \.memories)).disabled(busy)
            Toggle("📎 Files", isOn: toggleBinding(s, key: "files", \.files)).disabled(busy)
        }
        .padding(.vertical, 4)
    }

    private func toggleBinding(_ s: TripShare, key: String, _ path: WritableKeyPath<TripShare, Bool>) -> Binding<Bool> {
        Binding(
            get: { shares.first { $0.id == s.id }?[keyPath: path] ?? false },
            set: { v in Task { await patch(s, [key: v]) { $0[keyPath: path] = v } } }
        )
    }

    // MARK: Actions

    private func load() async {
        do {
            shares = try await service.listTripShares(tripId: trip.id)
        } catch {
            self.error = error.localizedDescription
        }
        loading = false
    }

    private func add() async {
        let target = email.trimmingCharacters(in: .whitespaces)
        guard !target.isEmpty else { return }
        adding = true
        error = nil
        defer { adding = false }
        do {
            let saved = try await service.shareTrip(tripId: trip.id, email: target, permission: permission,
                                                   expense: expense, memories: memories, files: files)
            if let i = shares.firstIndex(where: { $0.id == saved.id }) { shares[i] = saved } else { shares.append(saved) }
            email = ""
            permission = .read
            expense = false; memories = false; files = false
        } catch {
            self.error = error.localizedDescription
        }
    }

    /// Optimistic: show the change at once, roll back by reloading if the server refuses.
    private func patch(_ s: TripShare, _ fields: [String: Any], apply: (inout TripShare) -> Void) async {
        guard let i = shares.firstIndex(where: { $0.id == s.id }) else { return }
        apply(&shares[i])
        busyId = s.id
        error = nil
        defer { busyId = nil }
        do {
            let saved = try await service.updateTripShare(tripId: trip.id, shareId: s.id, fields)
            if let j = shares.firstIndex(where: { $0.id == saved.id }) { shares[j] = saved }
        } catch {
            self.error = error.localizedDescription
            await load()
        }
    }

    private func remove(_ s: TripShare) async {
        busyId = s.id
        defer { busyId = nil }
        do {
            try await service.deleteTripShare(tripId: trip.id, shareId: s.id)
            shares.removeAll { $0.id == s.id }
        } catch {
            self.error = error.localizedDescription
        }
    }
}
