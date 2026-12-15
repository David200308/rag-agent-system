import SwiftUI

@MainActor
final class FinancialStore: ObservableObject {
    @Published var deposits: [CashDeposit] = []
    @Published var stocks: [StockInvestment] = []
    @Published var crypto: [CryptoInvestment] = []
    @Published var futures: [FutureInvestment] = []
    @Published var cards: [FinancialCard] = []
    @Published var salaryRecords: [SalaryUsageRecord] = []
    @Published var isLoading = false
    @Published var isLoadingCards = false
    @Published var isLoadingSalary = false
    @Published var loadError: String?

    private let service = AgentService.shared
    private var didLoadOnce = false
    private var refreshTask: Task<Void, Never>?
    // cards/salary don't feed the summary totals on the main Financial screen, so they're
    // fetched lazily the first time their own screen appears, not bundled into loadAll().
    private var didLoadCards = false
    private var didLoadSalary = false

    func loadIfNeeded() async {
        guard !didLoadOnce else { return }
        didLoadOnce = true
        await loadAll()
    }

    func loadAll() async {
        isLoading = true
        loadError = nil

        // Await each concurrent request in its own do/catch: one slow or failing
        // endpoint must not cancel the still-in-flight requests for the others
        // (an un-awaited `async let` is cancelled when its scope exits early).
        async let d = service.listCashDeposits()
        async let s = service.listStocks()
        async let c = service.listCrypto()
        async let f = service.listFutures()

        do { deposits = try await d } catch { setLoadError(error) }
        do { stocks = try await s } catch { setLoadError(error) }
        do { crypto = try await c } catch { setLoadError(error) }
        do { futures = try await f } catch { setLoadError(error) }

        isLoading = false
    }

    func loadCardsIfNeeded() async {
        guard !didLoadCards else { return }
        await loadCards()
    }

    func loadCards() async {
        didLoadCards = true
        isLoadingCards = true
        do { cards = try await service.listCards() } catch { didLoadCards = false; setLoadError(error) }
        isLoadingCards = false
    }

    func loadSalaryIfNeeded() async {
        guard !didLoadSalary else { return }
        await loadSalary()
    }

    func loadSalary() async {
        didLoadSalary = true
        isLoadingSalary = true
        do { salaryRecords = try await service.listSalaryRecords() } catch { didLoadSalary = false; setLoadError(error) }
        isLoadingSalary = false
    }

    /// Pull-to-refresh entry point. SwiftUI cancels the `.refreshable` task when the view
    /// re-renders, which our own @Published changes trigger mid-refresh; that aborted the
    /// requests and left stale data on screen. An unstructured task isn't cancelled with its
    /// caller, and awaiting it keeps the spinner up until the new data is in.
    func refresh() async {
        if let refreshTask {
            await refreshTask.value
            return
        }
        let task = Task {
            await performRefresh()
            refreshTask = nil
        }
        refreshTask = task
        await task.value
    }

    private func performRefresh() async {
        // Run the price refresh first so loadAll() picks up fresh prices, but don't let a
        // failure here silently disappear — surface it unless loadAll() already reports
        // something more specific (that's the more actionable error to show).
        var refreshError: Error?
        do { try await service.refreshPrices() } catch { refreshError = error }
        await loadAll()
        if didLoadCards { await loadCards() }
        if didLoadSalary { await loadSalary() }
        if loadError == nil, let refreshError, (refreshError as? APIError)?.isCancellation != true {
            loadError = "Price refresh failed: \(refreshError.localizedDescription)"
        }
    }

    private func setLoadError(_ error: Error) {
        guard (error as? APIError)?.isCancellation != true else { return }
        loadError = error.localizedDescription
    }

    // MARK: – Mutations
    //
    // The create/update endpoints return the raw JPA entity, not the converted DTO
    // the list endpoints return (with computed fields like convertedCurrentValue),
    // so instead of trying to model both shapes, every mutation just re-runs
    // `loadAll()` afterward and lets the canonical GET response be the source of truth.

    func addDeposit(_ fields: [String: Any]) async throws { try await service.createDeposit(fields); await loadAll() }
    func editDeposit(id: String, _ fields: [String: Any]) async throws { try await service.updateDeposit(id: id, fields); await loadAll() }
    func removeDeposit(id: String) async throws { try await service.deleteDeposit(id: id); await loadAll() }

    func addStock(_ fields: [String: Any]) async throws { try await service.createStock(fields); await loadAll() }
    func editStock(id: String, _ fields: [String: Any]) async throws { try await service.updateStock(id: id, fields); await loadAll() }
    func removeStock(id: String) async throws { try await service.deleteStock(id: id); await loadAll() }

    func addCrypto(_ fields: [String: Any]) async throws { try await service.createCrypto(fields); await loadAll() }
    func editCrypto(id: String, _ fields: [String: Any]) async throws { try await service.updateCrypto(id: id, fields); await loadAll() }
    func removeCrypto(id: String) async throws { try await service.deleteCrypto(id: id); await loadAll() }

    func addFuture(_ fields: [String: Any]) async throws { try await service.createFuture(fields); await loadAll() }
    func editFuture(id: String, _ fields: [String: Any]) async throws { try await service.updateFuture(id: id, fields); await loadAll() }
    func removeFuture(id: String) async throws { try await service.deleteFuture(id: id); await loadAll() }

    func addCard(_ fields: [String: Any]) async throws { try await service.createCard(fields); await loadCards() }
    func editCard(id: String, _ fields: [String: Any]) async throws { try await service.updateCard(id: id, fields); await loadCards() }
    func removeCard(id: String) async throws { try await service.deleteCard(id: id); await loadCards() }

    func addSalary(_ fields: [String: Any]) async throws { try await service.createSalary(fields); await loadSalary() }
    func editSalary(id: String, _ fields: [String: Any]) async throws { try await service.updateSalary(id: id, fields); await loadSalary() }
    func removeSalary(id: String) async throws { try await service.deleteSalary(id: id); await loadSalary() }

    var depositsTotal: Double { deposits.reduce(0) { $0 + $1.convertedAmount } }
    var depositsCurrency: String { deposits.first?.convertedCurrency ?? "USD" }

    var stocksValue: Double { stocks.reduce(0) { $0 + ($1.convertedCurrentValue ?? $1.convertedInvestAmount) } }
    var stocksPnlPercent: Double {
        let invest = stocks.reduce(0) { $0 + $1.convertedInvestAmount }
        return invest > 0 ? ((stocksValue - invest) / invest) * 100 : 0
    }
    var stocksCurrency: String { stocks.first?.convertedCurrency ?? "USD" }

    var cryptoValue: Double { crypto.reduce(0) { $0 + ($1.convertedCurrentValue ?? $1.convertedInvestAmount) } }
    var cryptoPnlPercent: Double {
        let invest = crypto.reduce(0) { $0 + $1.convertedInvestAmount }
        return invest > 0 ? ((cryptoValue - invest) / invest) * 100 : 0
    }
    var cryptoCurrency: String { crypto.first?.convertedCurrency ?? "USD" }

    /// Equity currently deployed in futures (margin + unrealized PnL) — this is what
    /// counts toward net worth, matching how deposits/stocks/crypto contribute their value.
    var futuresValue: Double {
        futures.reduce(0) { $0 + ($1.convertedCurrentValue ?? $1.convertedInvestAmount ?? 0) }
    }

    /// Unrealized PnL only, for display on the Futures row/screen — not part of net worth.
    var futuresOpenPnl: Double {
        futures.compactMap { f -> Double? in
            guard let cv = f.convertedCurrentValue, let inv = f.convertedInvestAmount else { return nil }
            return cv - inv
        }.reduce(0, +)
    }
    var futuresCurrency: String { futures.first?.convertedCurrency ?? "USD" }

    var netWorth: Double {
        depositsTotal + stocksValue + cryptoValue + futuresValue
    }
}

struct FinancialView: View {
    var onProfileTap: () -> Void = {}
    @StateObject private var store = FinancialStore()
    @AppStorage(balanceHiddenKey) private var isBalanceHidden = false

    var body: some View {
        NavigationStack {
            Group {
                if store.isLoading && store.deposits.isEmpty && store.stocks.isEmpty {
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(Theme.background)
                } else {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 22) {
                            screenTitle
                            if let err = store.loadError {
                                errorBanner(err)
                            }
                            netWorthHero
                            sectionChips
                            modulesList
                        }
                        .padding(.horizontal, 20)
                        .padding(.top, 16)
                    }
                    .background(Theme.background)
                    .tabBarSafeArea()
                    .refreshable { await store.refresh() }
                }
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .navigationBarLeading) {
                    Button(action: onProfileTap) {
                        Circle()
                            .fill(Theme.graphite)
                            .frame(width: 32, height: 32)
                            .overlay(
                                Image(systemName: "person.fill")
                                    .font(.system(size: 13))
                                    .foregroundStyle(.white)
                            )
                    }
                }
            }
            .task { await store.loadIfNeeded() }
        }
        .tint(Theme.graphite)
    }

    private var screenTitle: some View {
        Text("Finance")
            .font(Theme.serif(34, weight: .bold).italic())
            .foregroundStyle(Theme.ink)
    }

    private var netWorthHero: some View {
        ThemeCard(padding: 20) {
            VStack(alignment: .leading, spacing: 14) {
                HStack(spacing: 6) {
                    Text("Total net worth")
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(Theme.inkSoft)
                    Button {
                        withAnimation(.easeOut(duration: 0.15)) { isBalanceHidden.toggle() }
                    } label: {
                        Image(systemName: isBalanceHidden ? "eye.slash" : "eye")
                            .font(.system(size: 13))
                            .foregroundStyle(Theme.inkFaint)
                    }
                    .buttonStyle(.plain)
                }
                Text(isBalanceHidden ? "••••••" : formatMoney(store.netWorth, currency: store.stocksCurrency))
                    .font(Theme.serif(42, weight: .regular))
                    .foregroundStyle(Theme.ink)
            }
        }
    }

    private var sectionChips: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                NavigationLink { FinanceDepositsView(store: store) } label: { NavChipLabel(label: "Deposits") }
                NavigationLink { FinanceMarketsView(store: store, initialTab: 0) } label: { NavChipLabel(label: "Stocks") }
                NavigationLink { FinanceMarketsView(store: store, initialTab: 1) } label: { NavChipLabel(label: "Crypto") }
                NavigationLink { FinanceFuturesView(store: store) } label: { NavChipLabel(label: "Futures") }
                NavigationLink { FinanceCardsView(store: store) } label: { NavChipLabel(label: "Cards") }
                NavigationLink { FinanceSalaryView(store: store) } label: { NavChipLabel(label: "Salary & Expense") }
            }
        }
    }

    /// Deposits always shows; Stocks/Crypto/Futures only appear once they hold a position,
    /// so empty modules don't clutter the overview. The section chips above still link to
    /// every module, which is how the first position gets added.
    private var modulesList: some View {
        ThemeCard(padding: 6) {
            VStack(spacing: 0) {
                NavigationLink { FinanceDepositsView(store: store) } label: {
                    moduleRow(icon: "building.columns.fill",
                              title: "Deposits",
                              subtitle: "\(store.deposits.count) accounts",
                              trailing: maskedMoney(store.depositsTotal, currency: store.depositsCurrency, hidden: isBalanceHidden))
                }

                if !store.stocks.isEmpty {
                    moduleDivider
                    NavigationLink { FinanceMarketsView(store: store, initialTab: 0) } label: {
                        moduleRow(icon: "chart.bar.fill",
                                  title: "Stocks",
                                  subtitle: "\(store.stocks.count) positions",
                                  trailing: maskedMoney(store.stocksValue, currency: store.stocksCurrency, hidden: isBalanceHidden),
                                  pnl: store.stocksPnlPercent)
                    }
                }

                if !store.crypto.isEmpty {
                    moduleDivider
                    NavigationLink { FinanceMarketsView(store: store, initialTab: 1) } label: {
                        moduleRow(icon: "hexagon.fill",
                                  title: "Crypto",
                                  subtitle: "\(store.crypto.count) assets",
                                  trailing: maskedMoney(store.cryptoValue, currency: store.cryptoCurrency, hidden: isBalanceHidden),
                                  pnl: store.cryptoPnlPercent)
                    }
                }

                if !store.futures.isEmpty {
                    moduleDivider
                    NavigationLink { FinanceFuturesView(store: store) } label: {
                        moduleRow(icon: "bolt.fill",
                                  title: "Futures",
                                  subtitle: "\(store.futures.count) open",
                                  trailing: maskedMoney(store.futuresOpenPnl, currency: store.futuresCurrency, hidden: isBalanceHidden),
                                  trailingTint: store.futuresOpenPnl >= 0 ? Theme.positive : Theme.negative)
                    }
                }
            }
        }
    }

    private var moduleDivider: some View {
        Divider().overlay(Theme.hairline).padding(.leading, 68)
    }

    private func moduleRow(icon: String, title: String, subtitle: String, trailing: String,
                            pnl: Double? = nil, trailingTint: Color? = nil) -> some View {
        HStack(spacing: 14) {
            RoundedRectangle(cornerRadius: 13, style: .continuous)
                .fill(Theme.chipFill)
                .frame(width: 40, height: 40)
                .overlay(Image(systemName: icon).font(.system(size: 16)).foregroundStyle(Theme.ink))
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.system(size: 15, weight: .semibold)).foregroundStyle(Theme.ink)
                Text(subtitle).font(.system(size: 12.5)).foregroundStyle(Theme.inkFaint)
            }
            Spacer()
            VStack(alignment: .trailing, spacing: 3) {
                Text(trailing)
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(trailingTint ?? Theme.ink)
                if let pnl { PnLBadge(pnl: pnl) }
            }
            Image(systemName: "chevron.right")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Theme.inkFaint)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 14)
        .contentShape(Rectangle())
    }

    private func errorBanner(_ err: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
            Text(err).font(.caption).foregroundStyle(Theme.inkSoft)
        }
        .padding(12)
        .background(Theme.surface)
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }
}

/// Shared `@AppStorage` key so the hide-balance toggle set from anywhere in Finance
/// (currently the net worth hero) is read the same way by every Finance screen.
let balanceHiddenKey = "financeBalanceHidden"

func formatMoney(_ v: Double, currency: String) -> String {
    let f = NumberFormatter()
    f.numberStyle = .currency
    f.currencyCode = currency
    f.maximumFractionDigits = 2
    return f.string(from: NSNumber(value: v)) ?? "\(currency) \(String(format: "%.2f", v))"
}

func maskedMoney(_ v: Double, currency: String, hidden: Bool) -> String {
    hidden ? "••••••" : formatMoney(v, currency: currency)
}

func formatNum(_ v: Double) -> String {
    v.truncatingRemainder(dividingBy: 1) == 0
        ? String(format: "%.0f", v)
        : String(format: "%.4f", v)
}

/// Per-unit price formatting — mirrors the web app's `formatPrice` (types/financial.ts).
func formatPrice(_ v: Double) -> String {
    if v >= 1000 {
        let f = NumberFormatter()
        f.numberStyle = .decimal
        f.locale = Locale(identifier: "en_US")
        f.maximumFractionDigits = 2
        return f.string(from: NSNumber(value: v)) ?? String(format: "%.2f", v)
    }
    if v >= 1 { return String(format: "%.4f", v) }
    return String(format: "%.4g", v)
}

func maskedPrice(_ v: Double, currency: String?, hidden: Bool) -> String {
    let price = hidden ? "••••" : formatPrice(v)
    guard let currency, !currency.isEmpty else { return price }
    return "\(price) \(currency)"
}

func stockTypeBadgeLabel(_ stockType: String) -> String {
    switch stockType {
    case "US_STOCK": return "US"
    case "HK_STOCK": return "HK"
    case "CN_STOCK": return "CN"
    case "JP_STOCK": return "JP"
    case "FR_STOCK": return "FR"
    default:         return "—"
    }
}

extension StockInvestment {
    var stockTypeBadge: String { stockTypeBadgeLabel(stockType) }
}
