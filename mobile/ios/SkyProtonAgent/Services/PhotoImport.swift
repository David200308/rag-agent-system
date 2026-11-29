import Foundation
import Photos
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import ImageIO

/// A photo ready to upload: the untouched original, and (for a Live Photo) its paired video.
struct PickedPhoto: Identifiable {
    let id = UUID()
    let filename: String
    let original: Data
    let liveVideo: Data?
}

// MARK: – Photo library picker (no library permission needed)

/// PHPicker runs out of process and hands back only what the user selected, so the app
/// never needs Photos library access. `.current` keeps HEIC/RAW originals instead of
/// letting the picker transcode them to JPEG.
struct PhotoLibraryPicker: UIViewControllerRepresentable {
    var selectionLimit = 30
    let onPick: ([PHPickerResult]) -> Void

    func makeUIViewController(context: Context) -> PHPickerViewController {
        var config = PHPickerConfiguration()
        config.filter = .any(of: [.images, .livePhotos])
        config.selectionLimit = selectionLimit
        config.preferredAssetRepresentationMode = .current
        config.selection = .ordered
        let vc = PHPickerViewController(configuration: config)
        vc.delegate = context.coordinator
        return vc
    }

    func updateUIViewController(_ vc: PHPickerViewController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(onPick: onPick) }

    final class Coordinator: NSObject, PHPickerViewControllerDelegate {
        let onPick: ([PHPickerResult]) -> Void
        init(onPick: @escaping ([PHPickerResult]) -> Void) { self.onPick = onPick }
        func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
            picker.dismiss(animated: true)
            onPick(results)
        }
    }
}

enum PhotoImport {

    static let photoExtensions: Set<String> = ["jpg", "jpeg", "png", "heic", "heif",
                                               "dng", "cr2", "cr3", "nef", "arw", "raf", "orf", "rw2"]

    /// Types offered by the Files picker for photos (RAW straight from a camera card, etc.).
    static let fileImporterTypes: [UTType] = [.image, .rawImage, .quickTimeMovie]

    // MARK: Loading

    /// Resolves picker results into upload-ready photos. Problems (too big, unreadable)
    /// are returned as messages rather than failing the whole batch.
    static func load(_ results: [PHPickerResult]) async -> (photos: [PickedPhoto], problems: [String]) {
        var photos: [PickedPhoto] = []
        var problems: [String] = []
        for result in results {
            let provider = result.itemProvider
            do {
                if provider.canLoadObject(ofClass: PHLivePhoto.self),
                   let live = try? await loadLivePhoto(provider) {
                    photos.append(live)
                } else {
                    photos.append(try await loadStill(provider))
                }
            } catch {
                problems.append("\(provider.suggestedName ?? "Photo"): \(error.localizedDescription)")
            }
        }
        return (photos, problems)
    }

    /// Files-app import: pairs `IMG_1234.HEIC` with `IMG_1234.MOV` into a Live Photo.
    static func load(fileURLs: [URL]) -> (photos: [PickedPhoto], problems: [String]) {
        var problems: [String] = []
        var videos: [String: (URL, Data)] = [:]
        var stills: [(URL, Data)] = []

        for url in fileURLs {
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            let ext = url.pathExtension.lowercased()
            guard let data = try? Data(contentsOf: url) else { problems.append("\(url.lastPathComponent): could not read file"); continue }
            if data.count > TravelMediaLimits.maxFileBytes { problems.append("\(url.lastPathComponent): larger than 8 MB"); continue }
            if ext == "mov" {
                videos[url.deletingPathExtension().lastPathComponent.lowercased()] = (url, data)
            } else if photoExtensions.contains(ext) {
                stills.append((url, data))
            } else {
                problems.append("\(url.lastPathComponent): only JPEG, PNG, HEIC/HEIF, RAW/DNG photos")
            }
        }

        let photos = stills.map { (url, data) -> PickedPhoto in
            let key = url.deletingPathExtension().lastPathComponent.lowercased()
            let video = videos.removeValue(forKey: key)?.1
            return PickedPhoto(filename: url.lastPathComponent, original: data, liveVideo: video)
        }
        for (url, _) in videos.values {
            problems.append("\(url.lastPathComponent): a Live Photo video needs its photo (same name) in the same import")
        }
        return (photos, problems)
    }

    private static func loadLivePhoto(_ provider: NSItemProvider) async throws -> PickedPhoto {
        let live: PHLivePhoto = try await withCheckedThrowingContinuation { cont in
            provider.loadObject(ofClass: PHLivePhoto.self) { obj, err in
                if let live = obj as? PHLivePhoto { cont.resume(returning: live) }
                else { cont.resume(throwing: err ?? ImportError.unreadable) }
            }
        }
        let resources = PHAssetResource.assetResources(for: live)
        guard let photoRes = resources.first(where: { $0.type == .photo || $0.type == .fullSizePhoto }) else {
            throw ImportError.unreadable
        }
        let photoData = try await data(for: photoRes)
        guard photoData.count <= TravelMediaLimits.maxFileBytes else { throw ImportError.tooLarge }

        var videoData: Data?
        if let videoRes = resources.first(where: { $0.type == .pairedVideo || $0.type == .fullSizePairedVideo }) {
            let v = try? await data(for: videoRes)
            // An over-limit motion clip is dropped; the still is still uploaded.
            if let v, v.count <= TravelMediaLimits.maxFileBytes { videoData = v }
        }
        return PickedPhoto(filename: photoRes.originalFilename, original: photoData, liveVideo: videoData)
    }

    private static func data(for resource: PHAssetResource) async throws -> Data {
        try await withCheckedThrowingContinuation { cont in
            var buffer = Data()
            let opts = PHAssetResourceRequestOptions()
            opts.isNetworkAccessAllowed = true   // iCloud originals
            PHAssetResourceManager.default().requestData(for: resource, options: opts,
                dataReceivedHandler: { buffer.append($0) },
                completionHandler: { err in
                    if let err { cont.resume(throwing: err) } else { cont.resume(returning: buffer) }
                })
        }
    }

    private static func loadStill(_ provider: NSItemProvider) async throws -> PickedPhoto {
        // Registered types are ordered by fidelity: take the best image representation (HEIC/RAW original).
        guard let typeId = provider.registeredTypeIdentifiers.first(where: {
            UTType($0)?.conforms(to: .image) == true
        }) else { throw ImportError.unsupported }

        let data: Data = try await withCheckedThrowingContinuation { cont in
            provider.loadFileRepresentation(forTypeIdentifier: typeId) { url, err in
                // The URL is only valid inside this callback — read it now.
                if let url, let d = try? Data(contentsOf: url) { cont.resume(returning: d) }
                else { cont.resume(throwing: err ?? ImportError.unreadable) }
            }
        }
        guard data.count <= TravelMediaLimits.maxFileBytes else { throw ImportError.tooLarge }
        var ext = UTType(typeId)?.preferredFilenameExtension ?? "jpg"
        if ext == "jpeg" { ext = "jpg" }
        let base = provider.suggestedName.map { ($0 as NSString).deletingPathExtension } ?? "Photo"
        return PickedPhoto(filename: "\(base).\(ext)", original: data, liveVideo: nil)
    }

    enum ImportError: LocalizedError {
        case tooLarge, unreadable, unsupported
        var errorDescription: String? {
            switch self {
            case .tooLarge: return "larger than 8 MB"
            case .unreadable: return "could not read this photo"
            case .unsupported: return "unsupported format"
            }
        }
    }

    // MARK: Renditions

    struct Renditions {
        var thumb: Data?
        var preview: Data?
        var width: Int?
        var height: Int?
    }

    /// Thumb (≤ 480 px) and preview (≤ 2048 px) JPEGs, decoded natively by ImageIO (HEIC and
    /// most RAW formats included). Redrawn onto a fresh canvas, so no EXIF/GPS survives.
    static func renditions(for data: Data) -> Renditions {
        guard let src = CGImageSourceCreateWithData(data as CFData, nil) else { return Renditions() }
        var r = Renditions()
        if let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any],
           let w = props[kCGImagePropertyPixelWidth] as? Int, let h = props[kCGImagePropertyPixelHeight] as? Int {
            let orientation = props[kCGImagePropertyOrientation] as? Int ?? 1
            let rotated = (5...8).contains(orientation)
            r.width = rotated ? h : w
            r.height = rotated ? w : h
        }
        r.thumb = jpeg(src, maxPixel: 480, maxBytes: 500 * 1024)
        r.preview = jpeg(src, maxPixel: 2048, maxBytes: 3 * 1024 * 1024)
        return r
    }

    private static func jpeg(_ src: CGImageSource, maxPixel: Int, maxBytes: Int) -> Data? {
        let opts: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,   // apply EXIF orientation
            kCGImageSourceThumbnailMaxPixelSize: maxPixel,
            kCGImageSourceShouldCacheImmediately: true,
        ]
        guard let cg = CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary) else { return nil }
        let size = CGSize(width: cg.width, height: cg.height)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let image = UIGraphicsImageRenderer(size: size, format: format).image { ctx in
            UIColor.white.setFill()                       // PNG transparency → white, not black
            ctx.fill(CGRect(origin: .zero, size: size))
            UIImage(cgImage: cg).draw(in: CGRect(origin: .zero, size: size))
        }
        for q in [0.85, 0.72, 0.6] {
            if let d = image.jpegData(compressionQuality: q), d.count <= maxBytes { return d }
        }
        return nil
    }
}
