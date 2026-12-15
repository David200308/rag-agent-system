import SwiftUI

// MARK: - Derived card data

/// A card's expiry month. Cards stay valid through the end of the printed month.
struct CardExpiry {
    let year: Int
    let month: Int

    init(year: Int, month: Int) {
        self.year = year
        self.month = month
    }

    /// Parses the API's `yyyy-MM`.
    init?(_ raw: String?) {
        let parts = (raw ?? "").split(separator: "-")
        guard parts.count >= 2, let y = Int(parts[0]), let m = Int(parts[1]), (1...12).contains(m) else { return nil }
        self.init(year: y, month: m)
    }

    var apiValue: String { String(format: "%04d-%02d", year, month) }
    var faceLabel: String { String(format: "%02d/%02d", month, year % 100) }

    private var monthsLeft: Int {
        let now = Calendar(identifier: .gregorian).dateComponents([.year, .month], from: Date())
        return (year * 12 + month) - ((now.year ?? year) * 12 + (now.month ?? month))
    }
    var isExpired: Bool { monthsLeft < 0 }
    var needsAttention: Bool { monthsLeft <= 2 }
}

private extension FinancialCard {
    var expiry: CardExpiry? { CardExpiry(expireDate) }
    var needsAttention: Bool { expiry?.needsAttention ?? false }
}

// MARK: - Card artwork

private enum CardArt {
    private static let palette: [(Color, Color)] = [
        (Color(red: 0.23, green: 0.22, blue: 0.21), Color(red: 0.10, green: 0.10, blue: 0.09)),
        (Color(red: 0.20, green: 0.37, blue: 0.31), Color(red: 0.09, green: 0.21, blue: 0.17)),
        (Color(red: 0.66, green: 0.34, blue: 0.19), Color(red: 0.43, green: 0.19, blue: 0.10)),
        (Color(red: 0.21, green: 0.31, blue: 0.47), Color(red: 0.10, green: 0.16, blue: 0.28)),
        (Color(red: 0.44, green: 0.24, blue: 0.34), Color(red: 0.26, green: 0.12, blue: 0.19)),
        (Color(red: 0.45, green: 0.39, blue: 0.22), Color(red: 0.27, green: 0.23, blue: 0.11)),
    ]

    /// Same bank, same colour on every launch (`hashValue` is seeded per process).
    static func gradient(bank: String) -> LinearGradient {
        let key = bank.trimmingCharacters(in: .whitespaces).lowercased()
        let hash = key.utf8.reduce(UInt32(2_166_136_261)) { ($0 ^ UInt32($1)) &* 16_777_619 }  // FNV-1a
        let (top, bottom) = palette[Int(hash >> 16) % palette.count]
        return LinearGradient(colors: [top, bottom], startPoint: .topLeading, endPoint: .bottomTrailing)
    }
}

/// Full-size card used in the detail sheet and as the live preview in the form.
private struct CardFace: View {
    let name: String
    let bank: String
    let network: String
    let types: [String]
    let expiry: CardExpiry?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .top) {
                Text(bank.isEmpty ? "Bank" : bank)
                    .font(.system(size: 15, weight: .semibold))
                    .opacity(bank.isEmpty ? 0.5 : 1)
                Spacer(minLength: 12)
                Text(types.joined(separator: " · "))
                    .font(.system(size: 12, weight: .medium)).opacity(0.75)
            }
            Spacer(minLength: 16)
            Text(name.isEmpty ? "Card name" : name)
                .font(Theme.serif(26))
                .lineLimit(2)
                .minimumScaleFactor(0.7)
                .opacity(name.isEmpty ? 0.5 : 1)
            HStack(alignment: .firstTextBaseline) {
                if let expiry {
                    Text("Valid thru \(expiry.faceLabel)")
                        .font(.system(size: 12, weight: .medium).monospacedDigit()).opacity(0.75)
                }
                Spacer(minLength: 12)
                Text(network).font(.system(size: 16, weight: .bold).italic())
            }
            .padding(.top, 14)
        }
        .lineLimit(1)
        .foregroundStyle(.white)
        .padding(20)
        .frame(maxWidth: .infinity)
        .aspectRatio(1.586, contentMode: .fit)
        .background(CardArt.gradient(bank: bank))
        .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).stroke(.white.opacity(0.12), lineWidth: 1))
        .shadow(color: .black.opacity(0.18), radius: 16, y: 8)
        .accessibilityElement(children: .combine)
    }
}

private struct CardThumbnail: View {
    let card: FinancialCard

    private var mark: String {
        switch card.network {
        case "Mastercard": return "MC"
        case "UnionPay": return "UP"
        default: return card.network.uppercased()
        }
    }

    var body: some View {
        RoundedRectangle(cornerRadius: 7, style: .continuous)
            .fill(CardArt.gradient(bank: card.bank))
            .frame(width: 54, height: 34)
            .overlay(alignment: .bottomTrailing) {
                Text(mark).font(.system(size: 9, weight: .heavy).italic()).foregroundStyle(.white).padding(5)
            }
            .accessibilityLabel(card.network)
    }
}

private struct ExpiryBadge: View {
    let expiry: CardExpiry
    /// For places that already show the date next to the badge.
    var showsDate = true

    var body: some View {
        Text(expiry.isExpired ? "Expired" : showsDate ? "Exp \(expiry.faceLabel)" : "Expiring soon")
            .font(.system(size: 11.5, weight: .semibold).monospacedDigit())
            .foregroundStyle(expiry.isExpired ? Theme.negative : Theme.travel)
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background(expiry.isExpired ? Theme.negativeSoft : Theme.travelSoft)
            .clipShape(Capsule())
    }
}

// MARK: - List

struct FinanceCardsView: View {
    private enum Filter: Hashable {
        case all, attention, network(String)
    }

    private struct BankGroup: Identifiable {
        let bank: String
        let cards: [FinancialCard]
        var id: String { bank }
    }

    @ObservedObject var store: FinancialStore
    @State private var selectedFilter: Filter = .all
    @State private var showAddSheet = false
    @State private var detailCard: FinancialCard?
    @State private var pendingDelete: FinancialCard?
    @State private var deleteError: String?
    @AppStorage(balanceHiddenKey) private var isBalanceHidden = false

    private var networks: [String] { Array(Set(store.cards.map(\.network))).sorted() }
    private var attentionCount: Int { store.cards.filter(\.needsAttention).count }

    private var filters: [Filter] {
        var result: [Filter] = [.all]
        if attentionCount > 0 { result.append(.attention) }
        if networks.count > 1 { result += networks.map { .network($0) } }
        return result
    }
    /// Falls back to All once the last card matching the chosen filter is edited or deleted.
    private var filter: Filter { filters.contains(selectedFilter) ? selectedFilter : .all }

    private var groups: [BankGroup] {
        let visible = store.cards.filter { c in
            switch filter {
            case .all: return true
            case .attention: return c.needsAttention
            case .network(let n): return c.network == n
            }
        }
        return Dictionary(grouping: visible, by: \.bank)
            .map { bank, cards in
                BankGroup(bank: bank, cards: cards.sorted {
                    $0.cardName.localizedCaseInsensitiveCompare($1.cardName) == .orderedAscending
                })
            }
            .sorted { $0.bank.localizedCaseInsensitiveCompare($1.bank) == .orderedAscending }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                if store.cards.isEmpty {
                    if store.isLoadingCards {
                        ProgressView().frame(maxWidth: .infinity).padding(.top, 80)
                    } else {
                        emptyState
                    }
                } else {
                    summary
                    if filters.count > 1 {
                        ThemeChipRow {
                            ForEach(filters, id: \.self) { f in
                                ThemeChip(label: label(f), isActive: filter == f) { selectedFilter = f }
                            }
                        }
                    }
                    ForEach(groups) { bankSection($0) }
                }
            }
            .padding(.horizontal, 20)
            .padding(.top, 16)
        }
        .background(Theme.background)
        .tabBarSafeArea()
        .refreshable { await store.refresh() }
        .navigationTitle("Cards")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .navigationBarTrailing) {
                Button { showAddSheet = true } label: { Image(systemName: "plus") }
                    .tint(Theme.ink)
                    .accessibilityLabel("Add card")
            }
        }
        .task { await store.loadCardsIfNeeded() }
        .sheet(isPresented: $showAddSheet) { CardFormView(store: store, editing: nil) }
        .sheet(item: $detailCard) { CardDetailView(store: store, initial: $0) }
        .alert(
            "Delete this card?",
            isPresented: Binding(get: { pendingDelete != nil }, set: { if !$0 { pendingDelete = nil } }),
            presenting: pendingDelete
        ) { c in
            Button("Delete", role: .destructive) {
                Task {
                    do { try await store.removeCard(id: c.id) } catch { deleteError = error.localizedDescription }
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: { c in
            Text("\(c.bank) \(c.cardName)")
        }
        .alert(
            "Couldn't delete card",
            isPresented: Binding(get: { deleteError != nil }, set: { if !$0 { deleteError = nil } })
        ) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(deleteError ?? "")
        }
    }

    private func label(_ f: Filter) -> String {
        switch f {
        case .all: return "All"
        case .attention: return "Expiring · \(attentionCount)"
        case .network(let n): return n
        }
    }

    private var summary: some View {
        let bankCount = Set(store.cards.map(\.bank)).count
        return HStack(spacing: 12) {
            stat(store.cards.count, store.cards.count == 1 ? "Card" : "Cards")
            stat(bankCount, bankCount == 1 ? "Bank" : "Banks")
        }
    }

    private func stat(_ count: Int, _ label: String) -> some View {
        ThemeCard {
            VStack(alignment: .leading, spacing: 2) {
                Text("\(count)").font(Theme.serif(34)).foregroundStyle(Theme.ink)
                Text(label).font(.system(size: 13, weight: .medium)).foregroundStyle(Theme.inkSoft)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func bankSection(_ group: BankGroup) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(group.bank)
                .font(.system(size: 15, weight: .semibold)).foregroundStyle(Theme.ink)
                .padding(.horizontal, 4)
                .accessibilityAddTraits(.isHeader)
            ThemeCard(padding: 0) {
                VStack(spacing: 0) {
                    ForEach(group.cards) { c in
                        if c.id != group.cards.first?.id {
                            Divider().overlay(Theme.hairline).padding(.leading, 84)
                        }
                        SwipeToDeleteRow(onDelete: { pendingDelete = c }) {
                            row(c)
                                .contentShape(Rectangle())
                                .onTapGesture { detailCard = c }
                                .accessibilityElement(children: .combine)
                                .accessibilityAddTraits(.isButton)
                                .accessibilityAction { detailCard = c }
                        }
                    }
                }
            }
        }
    }

    private func row(_ c: FinancialCard) -> some View {
        HStack(spacing: 14) {
            CardThumbnail(card: c)
            VStack(alignment: .leading, spacing: 3) {
                Text(c.cardName)
                    .font(.system(size: 15, weight: .semibold)).foregroundStyle(Theme.ink).lineLimit(2)
                Text(c.types.joined(separator: " · "))
                    .font(.system(size: 12.5)).foregroundStyle(Theme.inkSoft).lineLimit(1)
            }
            Spacer(minLength: 8)
            VStack(alignment: .trailing, spacing: 4) {
                if let limit = c.creditLimit, let currency = c.creditLimitCurrency {
                    Text(maskedMoney(limit, currency: currency, hidden: isBalanceHidden))
                        .font(.system(size: 14, weight: .medium).monospacedDigit())
                        .foregroundStyle(Theme.ink)
                        .lineLimit(1)
                }
                if let expiry = c.expiry {
                    if expiry.needsAttention {
                        ExpiryBadge(expiry: expiry)
                    } else {
                        Text("Exp \(expiry.faceLabel)")
                            .font(.system(size: 12).monospacedDigit()).foregroundStyle(Theme.inkSoft)
                    }
                }
            }
            .layoutPriority(1)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var emptyState: some View {
        VStack(spacing: 14) {
            Image(systemName: "creditcard").font(.system(size: 34, weight: .light)).foregroundStyle(Theme.inkFaint)
            Text("No cards yet").font(Theme.serif(24)).foregroundStyle(Theme.ink)
            Text("Add your cards to track limits and expiry dates, and to tag trip expenses.")
                .font(.system(size: 14)).foregroundStyle(Theme.inkSoft).multilineTextAlignment(.center)
            Button { showAddSheet = true } label: {
                Text("Add card")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(FormColors.selectedText)
                    .padding(.horizontal, 22).padding(.vertical, 12)
                    .background(FormColors.selectedFill)
                    .clipShape(Capsule())
            }
            .buttonStyle(.plain)
            .padding(.top, 4)
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 24)
        .padding(.top, 72)
    }
}

// MARK: - Detail

private struct CardDetailView: View {
    @ObservedObject var store: FinancialStore
    let initial: FinancialCard
    @Environment(\.dismiss) private var dismiss
    @State private var showEdit = false
    @State private var confirmDelete = false
    @State private var isDeleting = false
    @State private var errorMessage: String?
    @AppStorage(balanceHiddenKey) private var isBalanceHidden = false

    /// The live copy, so the sheet reflects an edit made from it.
    private var card: FinancialCard { store.cards.first { $0.id == initial.id } ?? initial }

    var body: some View {
        FormSheet(
            card.cardName, subtitle: card.bank, primaryLabel: "Edit card",
            isSaving: isDeleting, errorMessage: errorMessage, onPrimary: { showEdit = true }
        ) {
            CardFace(name: card.cardName, bank: card.bank, network: card.network,
                     types: card.types, expiry: card.expiry)
            FormSection("Details") {
                if let limit = card.creditLimit, let currency = card.creditLimitCurrency {
                    fact("Credit limit", maskedMoney(limit, currency: currency, hidden: isBalanceHidden))
                    FormDivider()
                }
                if card.types.contains("Credit"), let shared = card.sharedCredit {
                    fact("Credit line", shared ? "Shared" : "Dedicated")
                    FormDivider()
                }
                if let region = card.countryRegion, !region.isEmpty {
                    fact("Country / region", region)
                    FormDivider()
                }
                FormRow("Expires") {
                    if let expiry = card.expiry {
                        if expiry.needsAttention { ExpiryBadge(expiry: expiry, showsDate: false) }
                        value("\(Calendar.current.shortMonthSymbols[expiry.month - 1]) \(String(expiry.year))")
                    } else {
                        value("Not set")
                    }
                }
            }
            FormDestructiveButton(label: "Delete card") { confirmDelete = true }
                .disabled(isDeleting)
        }
        .sheet(isPresented: $showEdit) { CardFormView(store: store, editing: card) }
        .alert("Delete this card?", isPresented: $confirmDelete) {
            Button("Delete", role: .destructive) { Task { await delete() } }
            Button("Cancel", role: .cancel) {}
        }
    }

    private func fact(_ label: String, _ text: String) -> some View {
        FormRow(label) { value(text) }
    }

    private func value(_ text: String) -> some View {
        Text(text)
            .font(.system(size: 15, weight: .medium).monospacedDigit())
            .foregroundStyle(Theme.ink)
            .multilineTextAlignment(.trailing)
    }

    private func delete() async {
        isDeleting = true; errorMessage = nil
        do {
            try await store.removeCard(id: initial.id)
            dismiss()
        } catch {
            errorMessage = error.localizedDescription
        }
        isDeleting = false
    }
}

// MARK: - Add / edit form

private struct CardFormView: View {
    @ObservedObject var store: FinancialStore
    var editing: FinancialCard?
    @Environment(\.dismiss) private var dismiss

    @State private var bank = ""
    @State private var countryRegion = ""
    @State private var cardName = ""
    @State private var network = "Visa"
    @State private var types: Set<String> = []
    @State private var hasExpiry = false
    @State private var expireYear = Calendar.current.component(.year, from: Date())
    @State private var expireMonth = Calendar.current.component(.month, from: Date())
    @State private var creditLimit = ""
    @State private var creditLimitCurrency = "HKD"
    @State private var sharedCredit: Bool?
    @State private var isSaving = false
    @State private var errorMessage: String?

    private var expiry: CardExpiry? {
        hasExpiry ? CardExpiry(year: expireYear, month: expireMonth) : nil
    }

    private var isValid: Bool {
        !bank.trimmingCharacters(in: .whitespaces).isEmpty &&
        !cardName.trimmingCharacters(in: .whitespaces).isEmpty &&
        !types.isEmpty
    }

    var body: some View {
        FormSheet(
            editing == nil ? "New card" : "Edit card",
            subtitle: "Credit, debit or ATM card",
            primaryLabel: editing == nil ? "Add card" : "Save changes",
            isPrimaryEnabled: isValid, isSaving: isSaving, errorMessage: errorMessage,
            onPrimary: { Task { await save() } }
        ) {
            CardFace(name: cardName, bank: bank, network: network,
                     types: cardTypes.filter(types.contains), expiry: expiry)
            FormSection("Card") {
                FormField(label: "Card name", text: $cardName, placeholder: "e.g. Sapphire Reserve")
                FormDivider()
                ComboField(label: "Bank", placeholder: "e.g. HSBC, DBS, Citi", text: $bank,
                           suggestions: Array(Set(store.cards.map(\.bank))).sorted())
                FormDivider()
                FormField(label: "Country / region", text: $countryRegion, placeholder: "Optional")
            }
            FormSection("Details") {
                FormChoiceRow("Network") {
                    FormChips(options: cardNetworks, selection: $network) { $0 }
                }
                FormDivider()
                FormChoiceRow("Type") {
                    FormChips(options: cardTypes, selection: $types) { $0 }
                }
                FormDivider()
                FormRow("Has expiry date") {
                    Toggle("Has expiry date", isOn: $hasExpiry).labelsHidden().tint(Theme.positive)
                }
                if hasExpiry {
                    FormDivider()
                    FormPeriodRow(label: "Expires", year: $expireYear, month: $expireMonth)
                }
            }
            if types.contains("Credit") {
                FormSection("Credit limit") {
                    FormAmountHero(label: "Limit", amount: $creditLimit, currency: $creditLimitCurrency,
                                   placeholder: "Unknown")
                    FormDivider()
                    FormChoiceRow("Credit line") {
                        FormSegmented(options: [true, false, nil] as [Bool?], selection: $sharedCredit) {
                            switch $0 {
                            case true?: return "Shared"
                            case false?: return "Dedicated"
                            case nil: return "Unknown"
                            }
                        }
                    }
                }
                .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
        .animation(.easeOut(duration: 0.2), value: types.contains("Credit"))
        .animation(.easeOut(duration: 0.2), value: hasExpiry)
        .onAppear(perform: populate)
    }

    private func populate() {
        guard let editing else { return }
        bank = editing.bank
        countryRegion = editing.countryRegion ?? ""
        cardName = editing.cardName
        network = editing.network
        types = Set(editing.types)
        if let e = editing.expiry { hasExpiry = true; expireYear = e.year; expireMonth = e.month }
        if let limit = editing.creditLimit { creditLimit = formatNum(limit) }
        if let cur = editing.creditLimitCurrency { creditLimitCurrency = cur }
        sharedCredit = editing.sharedCredit
    }

    private func save() async {
        isSaving = true; errorMessage = nil
        // The backend only clears a field when its key is present with null, so blanks are sent
        // as NSNull rather than left out.
        var fields: [String: Any] = [
            "bank": bank, "countryRegion": countryRegion, "cardName": cardName,
            "network": network, "types": cardTypes.filter(types.contains),
            "expireDate": expiry.map { $0.apiValue as Any } ?? NSNull(),
        ]
        if types.contains("Credit") {
            if creditLimit.trimmingCharacters(in: .whitespaces).isEmpty {
                fields["creditLimit"] = NSNull()
            } else if let limit = Double(creditLimit) {
                fields["creditLimit"] = limit
                fields["creditLimitCurrency"] = creditLimitCurrency
            } else {
                errorMessage = "Credit limit isn't a valid number."
                isSaving = false
                return
            }
            fields["sharedCredit"] = sharedCredit.map { $0 as Any } ?? NSNull()
        }
        do {
            if let editing {
                try await store.editCard(id: editing.id, fields)
            } else {
                try await store.addCard(fields)
            }
            dismiss()
        } catch {
            errorMessage = error.localizedDescription
        }
        isSaving = false
    }
}
