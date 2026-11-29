import Foundation
import UIKit

/// Trip files + photo memories. Every call is owner-scoped on the server (404 for anything
/// not owned) and none of this data is ever exposed to the chat agent.
final class TravelMediaService {
    static let shared = TravelMediaService()
    private let client = APIClient.shared

    private func seg(_ s: String) -> String {
        s.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-_"))) ?? s
    }

    // MARK: – Files

    func listFiles(tripId: String) async throws -> [TravelFile] {
        try await client.get("/api/v1/travel/\(seg(tripId))/files")
    }

    func fileCategories() async throws -> [String] {
        try await client.get("/api/v1/travel/file-categories")
    }

    func uploadFile(tripId: String, filename: String, data: Data, category: String?) async throws -> TravelFile {
        var parts: [APIClient.MultipartPart] = [
            .file("file", filename: filename, contentType: "application/octet-stream", data: data)
        ]
        if let c = category?.trimmingCharacters(in: .whitespacesAndNewlines), !c.isEmpty {
            parts.append(.field("category", c))
        }
        return try await client.upload("POST", "/api/v1/travel/\(seg(tripId))/files", parts: parts)
    }

    func updateFile(tripId: String, fileId: String, category: String?? = nil, filename: String? = nil) async throws -> TravelFile {
        var body: [String: Any] = [:]
        if let category { body["category"] = category ?? NSNull() }
        if let filename { body["filename"] = filename }
        return try await client.sendRaw("PATCH", "/api/v1/travel/\(seg(tripId))/files/\(seg(fileId))", body: body)
    }

    func deleteFile(tripId: String, fileId: String) async throws {
        try await client.delete("/api/v1/travel/\(seg(tripId))/files/\(seg(fileId))")
    }

    func fileContent(tripId: String, fileId: String) async throws -> Data {
        try await client.data("/api/v1/travel/\(seg(tripId))/files/\(seg(fileId))/content")
    }

    // MARK: – Memories

    func listMemories(tripId: String) async throws -> [TravelMemory] {
        try await client.get("/api/v1/travel/\(seg(tripId))/memories")
    }

    struct NewPhoto {
        let filename: String
        let original: Data
        let thumb: Data?
        let preview: Data?
        let width: Int?
        let height: Int?
        let liveVideo: Data?
    }

    /// Creates the memory, then attaches the preview and Live video in separate requests
    /// (mirrors the web client; keeps each request under the proxy body limit).
    /// Returns the memory plus any non-fatal problems (e.g. the video was rejected).
    func uploadPhoto(tripId: String, _ p: NewPhoto, location: String?, takenDate: String?) async throws -> (TravelMemory, [String]) {
        var parts: [APIClient.MultipartPart] = [
            .file("original", filename: p.filename, contentType: "application/octet-stream", data: p.original)
        ]
        if let t = p.thumb { parts.append(.file("thumb", filename: "thumb.jpg", contentType: "image/jpeg", data: t)) }
        if let w = p.width { parts.append(.field("width", String(w))) }
        if let h = p.height { parts.append(.field("height", String(h))) }
        if let l = location?.trimmingCharacters(in: .whitespacesAndNewlines), !l.isEmpty { parts.append(.field("location", l)) }
        if let d = takenDate { parts.append(.field("takenDate", d)) }

        var memory: TravelMemory = try await client.upload("POST", "/api/v1/travel/\(seg(tripId))/memories", parts: parts)
        var problems: [String] = []
        if let preview = p.preview {
            do {
                memory = try await client.upload("PUT", memoryPath(tripId, memory.id) + "/preview",
                    parts: [.file("file", filename: "preview.jpg", contentType: "image/jpeg", data: preview)])
            } catch { problems.append("preview: \((error as? APIError)?.userMessage ?? error.localizedDescription)") }
        }
        if let video = p.liveVideo {
            do {
                memory = try await attachLiveVideo(tripId: tripId, memoryId: memory.id, data: video)
            } catch { problems.append("Live video: \((error as? APIError)?.userMessage ?? error.localizedDescription)") }
        }
        return (memory, problems)
    }

    func attachLiveVideo(tripId: String, memoryId: String, data: Data) async throws -> TravelMemory {
        try await client.upload("PUT", memoryPath(tripId, memoryId) + "/video",
            parts: [.file("file", filename: "live.mov", contentType: "video/quicktime", data: data)])
    }

    func removeLiveVideo(tripId: String, memoryId: String) async throws -> TravelMemory {
        try await client.sendRaw("DELETE", memoryPath(tripId, memoryId) + "/video", body: [:])
    }

    /// Blank strings clear a field on the server.
    func updateMemory(tripId: String, memoryId: String, caption: String, location: String,
                      takenDate: String?, takenTime: String?) async throws -> TravelMemory {
        try await client.sendRaw("PATCH", memoryPath(tripId, memoryId), body: [
            "caption": caption, "location": location,
            "takenDate": takenDate ?? "", "takenTime": takenTime ?? ""
        ])
    }

    func deleteMemory(tripId: String, memoryId: String) async throws {
        try await client.delete(memoryPath(tripId, memoryId))
    }

    enum Asset: String { case thumb, preview, video, original }

    func memoryAsset(tripId: String, memoryId: String, _ asset: Asset) async throws -> Data {
        let key = "\(memoryId)/\(asset.rawValue)" as NSString
        if asset != .original, asset != .video, let cached = Self.cache.object(forKey: key) { return cached as Data }
        let data = try await client.data(memoryPath(tripId, memoryId) + "/\(asset.rawValue)")
        if asset == .thumb || asset == .preview { Self.cache.setObject(data as NSData, forKey: key, cost: data.count) }
        return data
    }

    func forget(memoryId: String) {
        for a in ["thumb", "preview"] { Self.cache.removeObject(forKey: "\(memoryId)/\(a)" as NSString) }
    }

    private func memoryPath(_ tripId: String, _ memoryId: String) -> String {
        "/api/v1/travel/\(seg(tripId))/memories/\(seg(memoryId))"
    }

    /// In-memory only (never written to disk): these are private photos.
    private static let cache: NSCache<NSString, NSData> = {
        let c = NSCache<NSString, NSData>()
        c.totalCostLimit = 80 * 1024 * 1024
        return c
    }()
}

/// Writes bytes to a per-launch temp file for QuickLook / AVPlayer / share sheets.
/// Files live in the app's own tmp dir and are removed by `cleanup()`.
enum TempMedia {
    private static let dir: URL = {
        let d = FileManager.default.temporaryDirectory.appendingPathComponent("travel-media", isDirectory: true)
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }()

    static func write(_ data: Data, filename: String) throws -> URL {
        let folder = dir.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let safe = (filename as NSString).lastPathComponent
        let url = folder.appendingPathComponent(safe.isEmpty ? "file" : safe)
        try data.write(to: url, options: [.atomic, .completeFileProtection])
        return url
    }

    static func cleanup() {
        try? FileManager.default.removeItem(at: dir)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }
}
