import Foundation

final class AgentService {
    static let shared = AgentService()
    private let client = APIClient.shared

    // MARK: – Financial

    func listCashDeposits() async throws -> [CashDeposit] {
        try await client.get("/api/v1/financial/deposits")
    }

    func listStocks() async throws -> [StockInvestment] {
        try await client.get("/api/v1/financial/stocks")
    }

    func listCrypto() async throws -> [CryptoInvestment] {
        try await client.get("/api/v1/financial/crypto")
    }

    func listFutures() async throws -> [FutureInvestment] {
        try await client.get("/api/v1/financial/futures")
    }

    func listCards() async throws -> [FinancialCard] {
        try await client.get("/api/v1/financial/cards")
    }

    func listSalaryRecords() async throws -> [SalaryUsageRecord] {
        try await client.get("/api/v1/financial/salary")
    }

    func refreshPrices() async throws {
        let _: EmptyResponse = try await client.post("/api/v1/financial/prices/refresh", body: _EmptyBody())
    }

    // MARK: – Financial mutations

    func createDeposit(_ fields: [String: Any]) async throws { try await client.postRaw("/api/v1/financial/deposits", body: fields) }
    func updateDeposit(id: String, _ fields: [String: Any]) async throws { try await client.putRaw("/api/v1/financial/deposits/\(id)", body: fields) }
    func deleteDeposit(id: String) async throws { try await client.delete("/api/v1/financial/deposits/\(id)") }

    func createStock(_ fields: [String: Any]) async throws { try await client.postRaw("/api/v1/financial/stocks", body: fields) }
    func updateStock(id: String, _ fields: [String: Any]) async throws { try await client.putRaw("/api/v1/financial/stocks/\(id)", body: fields) }
    func deleteStock(id: String) async throws { try await client.delete("/api/v1/financial/stocks/\(id)") }

    func createCrypto(_ fields: [String: Any]) async throws { try await client.postRaw("/api/v1/financial/crypto", body: fields) }
    func updateCrypto(id: String, _ fields: [String: Any]) async throws { try await client.putRaw("/api/v1/financial/crypto/\(id)", body: fields) }
    func deleteCrypto(id: String) async throws { try await client.delete("/api/v1/financial/crypto/\(id)") }

    func createFuture(_ fields: [String: Any]) async throws { try await client.postRaw("/api/v1/financial/futures", body: fields) }
    func updateFuture(id: String, _ fields: [String: Any]) async throws { try await client.putRaw("/api/v1/financial/futures/\(id)", body: fields) }
    func deleteFuture(id: String) async throws { try await client.delete("/api/v1/financial/futures/\(id)") }

    func createCard(_ fields: [String: Any]) async throws { try await client.postRaw("/api/v1/financial/cards", body: fields) }
    func updateCard(id: String, _ fields: [String: Any]) async throws { try await client.putRaw("/api/v1/financial/cards/\(id)", body: fields) }
    func deleteCard(id: String) async throws { try await client.delete("/api/v1/financial/cards/\(id)") }

    func createSalary(_ fields: [String: Any]) async throws { try await client.postRaw("/api/v1/financial/salary", body: fields) }
    func updateSalary(id: String, _ fields: [String: Any]) async throws { try await client.putRaw("/api/v1/financial/salary/\(id)", body: fields) }
    func deleteSalary(id: String) async throws { try await client.delete("/api/v1/financial/salary/\(id)") }

    // MARK: – Price alerts

    func listPriceAlerts() async throws -> [PriceAlert] {
        let response: AlertsResponse = try await client.get("/api/v1/alerts")
        return response.price
    }

    func createPriceAlert(_ fields: [String: Any]) async throws { try await client.postRaw("/api/v1/alerts/price", body: fields) }
    func updatePriceAlert(id: String, _ fields: [String: Any]) async throws { try await client.patchRaw("/api/v1/alerts/price/\(id)", body: fields) }
    func deletePriceAlert(id: String) async throws { try await client.delete("/api/v1/alerts/price/\(id)") }

    // MARK: – Travel

    func listTravelRecords() async throws -> [TravelRecord] {
        try await client.get("/api/v1/travel")
    }

    func getTripFlights(id: String) async throws -> [TripFlight] {
        try await client.get("/api/v1/travel/\(id)/flights")
    }

    /// Starts a background lookup; poll `getTripFlights` for the result.
    func refreshTripFlight(tripId: String, flightId: String) async throws {
        try await client.postRaw("/api/v1/travel/\(tripId)/flights/\(flightId)/refresh", body: [:])
    }

    /// Fetched separately from the list — see the note on `TravelRecord`.
    func getTravelExpenses(id: String) async throws -> [JSONValue] {
        try await client.get("/api/v1/travel/\(id)/expenses")
    }

    /// Partial update — the server only touches the fields present, so this replaces the
    /// trip's whole expense list without affecting its stops/notes (same call the web app makes).
    func updateTravelExpenses(id: String, _ data: TripExpenseData) async throws {
        try await client.putRaw("/api/v1/travel/\(id)", body: ["expenses": [data.jsonObject]])
    }

    // MARK: – Travel sharing

    /// Trips other people shared with me.
    func listSharedTrips() async throws -> [TravelRecord] {
        let dtos: [SharedTripDto] = try await client.get("/api/v1/travel/shared")
        return dtos.map(\.record)
    }

    /// Remove a trip someone shared with me from my list.
    func leaveSharedTrip(id: String) async throws {
        try await client.delete("/api/v1/travel/\(id)/membership")
    }

    func listTripShares(tripId: String) async throws -> [TripShare] {
        try await client.get("/api/v1/travel/\(tripId)/shares")
    }

    /// Share with a registered user (or replace their access). Basic info is always included.
    func shareTrip(tripId: String, email: String, permission: SharePermission,
                   expense: Bool, memories: Bool, files: Bool) async throws -> TripShare {
        try await client.sendRaw("POST", "/api/v1/travel/\(tripId)/shares", body: [
            "email": email, "permission": permission.rawValue,
            "expense": expense, "memories": memories, "files": files,
        ])
    }

    func updateTripShare(tripId: String, shareId: String, _ fields: [String: Any]) async throws -> TripShare {
        try await client.sendRaw("PATCH", "/api/v1/travel/\(tripId)/shares/\(shareId)", body: fields)
    }

    func deleteTripShare(tripId: String, shareId: String) async throws {
        try await client.delete("/api/v1/travel/\(tripId)/shares/\(shareId)")
    }
}

private struct _EmptyBody: Encodable {}
