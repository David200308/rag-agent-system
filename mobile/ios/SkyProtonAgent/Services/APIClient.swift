import Foundation
import CryptoKit

private let appVersion = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0.0"

enum APIError: LocalizedError {
    case invalidURL
    case httpError(Int, String)
    case decodingError(Error)
    case unauthorized
    case unknown(Error)

    var errorDescription: String? {
        switch self {
        case .invalidURL:              return "Invalid URL"
        case .httpError(let c, let m): return "HTTP \(c): \(m)"
        case .decodingError(let e):    return "Decode error: \(e.localizedDescription)"
        case .unauthorized:            return "Unauthorized — please log in again"
        case .unknown(let e):          return e.localizedDescription
        }
    }

    /// True for a Task/URLSession cancellation, which is an artifact of view
    /// lifecycle (e.g. pull-to-refresh racing a teardown), not a real failure —
    /// callers should skip showing it as an error.
    var isCancellation: Bool {
        guard case .unknown(let e) = self else { return false }
        return (e as? URLError)?.code == .cancelled || e is CancellationError
    }
}

final class APIClient {
    static let shared = APIClient()

    var baseURL: String {
        if let override = UserDefaults.standard.string(forKey: "serverBaseURL"), !override.isEmpty {
            return override
        }
        if let plistURL = Bundle.main.object(forInfoDictionaryKey: "SERVER_BASE_URL") as? String,
           !plistURL.isEmpty, plistURL != "$(SERVER_BASE_URL)" {
            return plistURL
        }
        return "http://localhost:8080"
    }

    var webFrontendURL: String {
        if let override = UserDefaults.standard.string(forKey: "webFrontendURL"), !override.isEmpty {
            return override
        }
        return baseURL
    }

    private var iosSecret: String? {
        let s = Bundle.main.object(forInfoDictionaryKey: "CLIENT_IOS_SECRET") as? String
        guard let s, !s.isEmpty, s != "$(CLIENT_IOS_SECRET)" else { return nil }
        return s
    }

    private var token: String? {
        KeychainHelper.shared.read(key: "jwt_token")
    }

    private let decoder: JSONDecoder = {
        let d = JSONDecoder()
        d.keyDecodingStrategy = .convertFromSnakeCase
        return d
    }()

    private let encoder: JSONEncoder = {
        let e = JSONEncoder()
        e.keyEncodingStrategy = .convertToSnakeCase
        return e
    }()

    func get<T: Decodable>(_ path: String, auth: Bool = true) async throws -> T {
        let req = try buildRequest(method: "GET", path: path, body: nil as String?, auth: auth)
        return try await perform(req)
    }

    func post<B: Encodable, T: Decodable>(_ path: String, body: B, auth: Bool = true) async throws -> T {
        let req = try buildRequest(method: "POST", path: path, body: body, auth: auth)
        return try await perform(req)
    }

    func put<B: Encodable, T: Decodable>(_ path: String, body: B, auth: Bool = true) async throws -> T {
        let req = try buildRequest(method: "PUT", path: path, body: body, auth: auth)
        return try await perform(req)
    }

    func patch<B: Encodable, T: Decodable>(_ path: String, body: B, auth: Bool = true) async throws -> T {
        let req = try buildRequest(method: "PATCH", path: path, body: body, auth: auth)
        return try await perform(req)
    }

    func delete(_ path: String, auth: Bool = true) async throws {
        let req = try buildRequest(method: "DELETE", path: path, body: nil as String?, auth: auth)
        try await performNoContent(req)
    }

    /// POST/PUT with a raw `[String: Any]` body instead of an `Encodable` type.
    /// The financial create/update endpoints deserialize the request body into a
    /// server-side `Map<String, Object>` and look up fields by exact camelCase key
    /// (e.g. "stockAmount") — the shared `encoder` above converts keys to snake_case,
    /// which those endpoints would silently ignore. `JSONSerialization` sends keys
    /// verbatim, so it's used for these instead.
    func postRaw(_ path: String, body: [String: Any], auth: Bool = true) async throws {
        let req = try buildRawRequest(method: "POST", path: path, body: body, auth: auth)
        try await performNoContent(req)
    }

    func putRaw(_ path: String, body: [String: Any], auth: Bool = true) async throws {
        let req = try buildRawRequest(method: "PUT", path: path, body: body, auth: auth)
        try await performNoContent(req)
    }

    func patchRaw(_ path: String, body: [String: Any], auth: Bool = true) async throws {
        let req = try buildRawRequest(method: "PATCH", path: path, body: body, auth: auth)
        try await performNoContent(req)
    }

    /// Like `patchRaw`/`putRaw` (camelCase keys sent verbatim), but decodes the response.
    func sendRaw<T: Decodable>(_ method: String, _ path: String, body: [String: Any], auth: Bool = true) async throws -> T {
        let req = try buildRawRequest(method: method, path: path, body: body, auth: auth)
        return try await perform(req)
    }

    /// One part of a multipart/form-data body: a text field or a file.
    struct MultipartPart {
        let name: String
        let filename: String?
        let contentType: String?
        let data: Data

        static func field(_ name: String, _ value: String) -> MultipartPart {
            MultipartPart(name: name, filename: nil, contentType: nil, data: Data(value.utf8))
        }
        static func file(_ name: String, filename: String, contentType: String, data: Data) -> MultipartPart {
            MultipartPart(name: name, filename: filename, contentType: contentType, data: data)
        }
    }

    /// multipart/form-data upload (POST/PUT) that decodes the JSON response.
    func upload<T: Decodable>(_ method: String, _ path: String, parts: [MultipartPart], auth: Bool = true) async throws -> T {
        guard let url = URL(string: baseURL + path) else { throw APIError.invalidURL }
        let boundary = "Boundary-\(UUID().uuidString)"
        var body = Data()
        for part in parts {
            // Quotes/CR/LF in a filename would break the header line — strip them.
            let safeName = (part.filename ?? "").filter { $0 != "\"" && $0 != "\r" && $0 != "\n" }
            body.append(Data("--\(boundary)\r\n".utf8))
            if part.filename != nil {
                body.append(Data("Content-Disposition: form-data; name=\"\(part.name)\"; filename=\"\(safeName)\"\r\n".utf8))
                body.append(Data("Content-Type: \(part.contentType ?? "application/octet-stream")\r\n\r\n".utf8))
            } else {
                body.append(Data("Content-Disposition: form-data; name=\"\(part.name)\"\r\n\r\n".utf8))
            }
            body.append(part.data)
            body.append(Data("\r\n".utf8))
        }
        body.append(Data("--\(boundary)--\r\n".utf8))

        var req = URLRequest(url: url)
        req.httpMethod = method
        req.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        if auth, let t = token { req.setValue("Bearer \(t)", forHTTPHeaderField: "Authorization") }
        req.httpBody = body
        req.timeoutInterval = 120
        addClientIdentityHeaders(to: &req, method: method, path: path)
        return try await perform(req)
    }

    /// Authenticated raw bytes (thumbnails, file content). Never cached by URLSession —
    /// these are private, owner-only files.
    func data(_ path: String, auth: Bool = true) async throws -> Data {
        guard let url = URL(string: baseURL + path) else { throw APIError.invalidURL }
        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.cachePolicy = .reloadIgnoringLocalCacheData
        if auth, let t = token { req.setValue("Bearer \(t)", forHTTPHeaderField: "Authorization") }
        addClientIdentityHeaders(to: &req, method: "GET", path: path)
        do {
            let (data, response) = try await Self.noCacheSession.data(for: req)
            guard let http = response as? HTTPURLResponse else { throw APIError.invalidURL }
            if http.statusCode == 401 { throw APIError.unauthorized }
            if !(200..<300).contains(http.statusCode) { throw APIError.httpError(http.statusCode, "Could not load file") }
            return data
        } catch let e as APIError {
            throw e
        } catch {
            throw APIError.unknown(error)
        }
    }

    private static let noCacheSession: URLSession = {
        let c = URLSessionConfiguration.default
        c.urlCache = nil
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: c)
    }()

    private func buildRawRequest(method: String, path: String, body: [String: Any], auth: Bool) throws -> URLRequest {
        guard let url = URL(string: baseURL + path) else { throw APIError.invalidURL }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if auth, let t = token {
            req.setValue("Bearer \(t)", forHTTPHeaderField: "Authorization")
        }
        req.httpBody = try JSONSerialization.data(withJSONObject: body)
        addClientIdentityHeaders(to: &req, method: method, path: path)
        return req
    }

    private func performNoContent(_ req: URLRequest) async throws {
        do {
            let (data, response) = try await URLSession.shared.data(for: req)
            guard let http = response as? HTTPURLResponse else { throw APIError.invalidURL }
            if http.statusCode == 401 { throw APIError.unauthorized }
            if http.statusCode == 403 { throw APIError.httpError(403, "You don't have permission to do that.") }
            if !(200..<300).contains(http.statusCode) {
                let msg = String(data: data, encoding: .utf8) ?? "Unknown error"
                throw APIError.httpError(http.statusCode, msg)
            }
        } catch let e as APIError {
            throw e
        } catch {
            throw APIError.unknown(error)
        }
    }

    private func buildRequest<B: Encodable>(method: String, path: String, body: B?, auth: Bool) throws -> URLRequest {
        guard let url = URL(string: baseURL + path) else { throw APIError.invalidURL }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if auth, let t = token {
            req.setValue("Bearer \(t)", forHTTPHeaderField: "Authorization")
        }
        if let b = body {
            req.httpBody = try encoder.encode(b)
        }
        addClientIdentityHeaders(to: &req, method: method, path: path)
        return req
    }

    // MARK: – Client identity (X-Mobile-Ios-*)

    private func addClientIdentityHeaders(to req: inout URLRequest, method: String, path: String) {
        guard let secret = iosSecret else { return }
        let timestamp = Int(Date().timeIntervalSince1970)
        // Server verifies against getRequestURI() which excludes the query string
        let uriPath   = path.components(separatedBy: "?").first ?? path
        let message   = "ios:\(appVersion):\(method.uppercased()):\(uriPath):\(timestamp)"
        guard let keyData = secret.data(using: .utf8) else { return }
        let key  = SymmetricKey(data: keyData)
        let hmac = HMAC<SHA256>.authenticationCode(for: Data(message.utf8), using: key)
        let sig  = Data(hmac).base64EncodedString()
        req.setValue(sig,            forHTTPHeaderField: "X-Mobile-Ios-Signature")
        req.setValue("\(timestamp)", forHTTPHeaderField: "X-Mobile-Ios-Timestamp")
        req.setValue(appVersion,     forHTTPHeaderField: "X-Mobile-Ios-Version")
    }

    private func perform<T: Decodable>(_ req: URLRequest) async throws -> T {
        do {
            let (data, response) = try await URLSession.shared.data(for: req)
            guard let http = response as? HTTPURLResponse else { throw APIError.invalidURL }
            if http.statusCode == 401 { throw APIError.unauthorized }
            if http.statusCode == 404 { throw APIError.httpError(404, "Not found") }
            if !(200..<300).contains(http.statusCode) {
                let msg = Self.serverMessage(data) ?? String(data: data, encoding: .utf8) ?? "Unknown error"
                throw APIError.httpError(http.statusCode, msg)
            }
            if T.self == EmptyResponse.self {
                return EmptyResponse() as! T
            }
            return try decoder.decode(T.self, from: data)
        } catch let e as APIError {
            throw e
        } catch let e as DecodingError {
            throw APIError.decodingError(e)
        } catch {
            throw APIError.unknown(error)
        }
    }
}

struct EmptyResponse: Decodable {}

extension APIClient {
    /// The backend's `{"error": "..."}` message, if the body is one.
    static func serverMessage(_ data: Data) -> String? {
        (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
    }
}

extension APIError {
    /// Short message for UI: the server's own text for HTTP errors.
    var userMessage: String {
        if case .httpError(let code, let msg) = self {
            if code == 413 { return "File exceeds 8 MB limit" }
            return msg.isEmpty ? "Request failed (\(code))" : msg
        }
        return errorDescription ?? "Something went wrong"
    }
}
