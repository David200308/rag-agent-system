import Foundation

/// A file (ticket, booking, doc) attached to a trip — `GET /api/v1/travel/{id}/files`.
/// Private to the owner and never visible to the chat agent.
struct TravelFile: Codable, Identifiable, Hashable {
    let id: String
    let tripId: String
    let filename: String
    let category: String?
    /// "pdf" | "html" | "markdown" | "text"
    let fileType: String
    let sizeBytes: Int
    let createdAt: String

    var fileExtension: String { (filename as NSString).pathExtension.lowercased() }

    var badge: String {
        switch fileType {
        case "pdf": return "PDF"
        case "html": return "HTML"
        case "markdown": return "MD"
        default: return "TXT"
        }
    }
}

/// One photo in a trip's memory album — `GET /api/v1/travel/{id}/memories`.
/// `takenDate`/`takenTime` are only ever what the user typed; never defaulted.
struct TravelMemory: Codable, Identifiable, Hashable {
    let id: String
    let tripId: String
    let filename: String
    /// "jpeg" | "png" | "heic" | "raw"
    let format: String
    let sizeBytes: Int
    let hasThumb: Bool
    let hasPreview: Bool
    let live: Bool
    let videoSize: Int?
    let width: Int?
    let height: Int?
    let caption: String?
    let location: String?
    let takenDate: String?   // yyyy-MM-dd
    let takenTime: String?   // HH:mm
    let createdAt: String

    var formatLabel: String {
        switch format {
        case "jpeg": return "JPEG"
        case "png": return "PNG"
        case "heic": return "HEIC"
        default: return "RAW"
        }
    }

    /// Dated photos first in chronological order, then undated ones by upload time.
    static func albumOrder(_ a: TravelMemory, _ b: TravelMemory) -> Bool {
        switch (a.takenDate, b.takenDate) {
        case let (da?, db?):
            let ka = "\(da)T\(a.takenTime ?? "99:99")", kb = "\(db)T\(b.takenTime ?? "99:99")"
            if ka != kb { return ka < kb }
        case (.some, .none): return true
        case (.none, .some): return false
        default: break
        }
        return a.createdAt < b.createdAt
    }

    private static let dayParser: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "yyyy-MM-dd"
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "UTC")
        return f
    }()

    private static let dayDisplay: DateFormatter = {
        let f = DateFormatter()
        f.dateStyle = .medium
        f.timeZone = TimeZone(identifier: "UTC")
        return f
    }()

    var takenLabel: String? {
        guard let d = takenDate, let date = Self.dayParser.date(from: d) else { return nil }
        let day = Self.dayDisplay.string(from: date)
        return takenTime.map { "\(day) · \($0)" } ?? day
    }
}

/// A fixed 8 MB per-file cap, matching the backend.
enum TravelMediaLimits {
    static let maxFileBytes = 8 * 1024 * 1024
}
