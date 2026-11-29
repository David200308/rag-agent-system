import SwiftUI
import QuickLook
import WebKit
import AVFoundation

// MARK: – PDF (Quick Look)

struct QuickLookView: UIViewControllerRepresentable {
    let url: URL

    func makeUIViewController(context: Context) -> QLPreviewController {
        let vc = QLPreviewController()
        vc.dataSource = context.coordinator
        return vc
    }

    func updateUIViewController(_ vc: QLPreviewController, context: Context) {
        context.coordinator.url = url
        vc.reloadData()
    }

    func makeCoordinator() -> Coordinator { Coordinator(url: url) }

    final class Coordinator: NSObject, QLPreviewControllerDataSource {
        var url: URL
        init(url: URL) { self.url = url }
        func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
        func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem {
            url as NSURL
        }
    }
}

// MARK: – HTML (locked down)

/// Uploaded HTML is untrusted: JavaScript is off, storage is ephemeral, a CSP blocks every
/// network load (no tracking pixels / IP leaks), and all navigation — link taps, redirects,
/// meta refresh — is cancelled. Only the initial in-memory document ever renders.
struct SafeHTMLView: UIViewRepresentable {
    let html: String

    private static let csp =
        "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:"

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.defaultWebpagePreferences.allowsContentJavaScript = false
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.dataDetectorTypes = []
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = context.coordinator
        view.allowsLinkPreview = false
        view.isOpaque = false
        view.backgroundColor = .white
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        guard context.coordinator.loaded != html else { return }
        context.coordinator.loaded = html
        context.coordinator.allowNext = true
        let doc = "<meta http-equiv=\"Content-Security-Policy\" content=\"\(Self.csp)\">" +
                  "<meta name=\"referrer\" content=\"no-referrer\">" +
                  "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">" + html
        view.loadHTMLString(doc, baseURL: nil)
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    final class Coordinator: NSObject, WKNavigationDelegate {
        var loaded: String?
        var allowNext = false

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            if allowNext, action.navigationType == .other {
                allowNext = false
                decisionHandler(.allow)
            } else {
                decisionHandler(.cancel)
            }
        }
    }
}

// MARK: – Markdown

/// Raw HTML inside markdown is shown as text, never rendered; remote images aren't fetched.
struct MarkdownDocView: View {
    let text: String

    var body: some View {
        ScrollView {
            Group {
                if let attributed = try? AttributedString(
                    markdown: text,
                    options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace,
                                   failurePolicy: .returnPartiallyParsedIfPossible)) {
                    Text(attributed)
                } else {
                    Text(text)
                }
            }
            .font(.body)
            .foregroundStyle(Theme.ink)
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(20)
        }
        .environment(\.openURL, OpenURLAction { _ in .discarded })   // no link-outs from uploaded docs
    }
}

struct PlainTextDocView: View {
    let text: String
    var body: some View {
        ScrollView {
            Text(text)
                .font(.system(.footnote, design: .monospaced))
                .foregroundStyle(Theme.ink)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(20)
        }
    }
}

// MARK: – Live Photo playback

/// Chrome-less player that plays the Live Photo clip once over the still, then hides.
struct LiveVideoLayer: UIViewRepresentable {
    let url: URL
    let onEnd: () -> Void

    func makeUIView(context: Context) -> PlayerView {
        let v = PlayerView()
        v.playerLayer.videoGravity = .resizeAspect
        let player = AVPlayer(url: url)
        v.playerLayer.player = player
        context.coordinator.observe(player)
        player.play()
        return v
    }

    func updateUIView(_ v: PlayerView, context: Context) {}

    static func dismantleUIView(_ v: PlayerView, coordinator: Coordinator) {
        v.playerLayer.player?.pause()
        coordinator.stop()
    }

    func makeCoordinator() -> Coordinator { Coordinator(onEnd: onEnd) }

    final class Coordinator {
        let onEnd: () -> Void
        private var token: NSObjectProtocol?
        init(onEnd: @escaping () -> Void) { self.onEnd = onEnd }
        func observe(_ player: AVPlayer) {
            token = NotificationCenter.default.addObserver(
                forName: .AVPlayerItemDidPlayToEndTime, object: player.currentItem, queue: .main
            ) { [weak self] _ in self?.onEnd() }
        }
        func stop() { if let token { NotificationCenter.default.removeObserver(token) } }
    }

    final class PlayerView: UIView {
        override static var layerClass: AnyClass { AVPlayerLayer.self }
        var playerLayer: AVPlayerLayer { layer as! AVPlayerLayer }
    }
}

// MARK: – Shared bits

struct FolderGlyph: View {
    var size: CGFloat = 56
    var body: some View {
        Image(systemName: "folder.fill")
            .resizable()
            .scaledToFit()
            .frame(width: size, height: size * 0.8)
            .foregroundStyle(Color(red: 0.36, green: 0.64, blue: 0.89))
            .accessibilityHidden(true)
    }
}

struct DocGlyph: View {
    let badge: String
    var width: CGFloat = 40
    var body: some View {
        RoundedRectangle(cornerRadius: 5, style: .continuous)
            .stroke(Theme.hairline, lineWidth: 1.5)
            .background(RoundedRectangle(cornerRadius: 5).fill(Theme.surface))
            .frame(width: width, height: width * 1.27)
            .overlay(alignment: .bottom) {
                Text(badge)
                    .font(.system(size: width * 0.2, weight: .bold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 3)
                    .background(badge == "PDF" ? Theme.negative : Theme.graphite,
                                in: RoundedRectangle(cornerRadius: 2))
                    .padding(.bottom, width * 0.15)
            }
            .accessibilityHidden(true)
    }
}

struct LiveBadge: View {
    var active = false
    var body: some View {
        HStack(spacing: 3) {
            Image(systemName: "livephoto")
            Text("LIVE")
        }
        .font(.system(size: 10, weight: .bold))
        .kerning(0.4)
        .foregroundStyle(active ? .black : .white)
        .padding(.horizontal, 6).padding(.vertical, 3)
        .background(active ? AnyShapeStyle(.white) : AnyShapeStyle(.black.opacity(0.45)), in: Capsule())
    }
}

/// Inline error banner used by the files/memories screens.
struct MediaErrorBanner: View {
    let message: String
    let dismiss: () -> Void
    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            Text(message).font(.footnote).foregroundStyle(Theme.negative)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button(action: dismiss) { Image(systemName: "xmark").font(.footnote.weight(.semibold)) }
                .foregroundStyle(Theme.negative)
                .accessibilityLabel("Dismiss")
        }
        .padding(12)
        .background(Theme.negativeSoft, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
}

func formatBytes(_ n: Int) -> String {
    ByteCountFormatter.string(fromByteCount: Int64(n), countStyle: .file)
}
