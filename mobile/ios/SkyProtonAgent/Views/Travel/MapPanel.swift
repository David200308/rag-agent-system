import SwiftUI

/// A panel that floats over a full-screen map. It rests at `peekHeight`, or is pulled up to
/// cover nearly the whole screen. Its content only scrolls once it's pulled up, so a drag
/// anywhere on the resting panel raises it.
struct MapPanel<Header: View, Content: View>: View {
    @Binding var isFull: Bool
    let peekHeight: CGFloat
    @ViewBuilder var header: Header
    @ViewBuilder var content: Content

    @GestureState private var drag: CGFloat = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private let fullTop: CGFloat = 8

    var body: some View {
        GeometryReader { geo in
            let height = geo.size.height + geo.safeAreaInsets.bottom
            let peekTop = max(fullTop, height - peekHeight)
            let top = min(peekTop + 24, max(fullTop, (isFull ? fullTop : peekTop) + drag))
            let shape = UnevenRoundedRectangle(topLeadingRadius: 36, topTrailingRadius: 36, style: .continuous)

            VStack(spacing: 0) {
                VStack(spacing: 0) {
                    handle
                    header
                }
                .contentShape(Rectangle())
                .gesture(dragGesture(travel: peekTop - fullTop))

                content
                    .scrollDisabled(!isFull)
                    .contentShape(Rectangle())
                    .gesture(dragGesture(travel: peekTop - fullTop), including: isFull ? .subviews : .all)
            }
            .frame(width: geo.size.width, height: height - fullTop, alignment: .top)
            .background(Theme.background)
            .clipShape(shape)
            .shadow(color: .black.opacity(0.18), radius: 16, y: -4)
            .offset(y: top)
            .animation(reduceMotion ? nil : .spring(response: 0.36, dampingFraction: 0.88), value: isFull)
            .animation(reduceMotion ? nil : .interactiveSpring, value: drag)
        }
    }

    private var handle: some View {
        Button { isFull.toggle() } label: {
            Capsule().fill(Theme.inkFaint.opacity(0.5))
                .frame(width: 38, height: 5)
                .frame(maxWidth: .infinity)
                .frame(height: 24)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(isFull ? "Show map" : "Expand list")
    }

    private func dragGesture(travel: CGFloat) -> some Gesture {
        // Global space: the panel moves under the finger, which would make local values jitter.
        DragGesture(minimumDistance: 10, coordinateSpace: .global)
            .updating($drag) { value, state, _ in state = value.translation.height }
            .onEnded { value in
                let moved = value.predictedEndTranslation.height
                if isFull, moved > travel * 0.35 { isFull = false }
                if !isFull, moved < -travel * 0.2 { isFull = true }
            }
    }
}

extension View {
    /// Sizes a map to the part of the screen above a resting `MapPanel`. A flat map can't zoom out
    /// past its own height, so a full-screen one would crop long-haul trips.
    func mapAbovePanel(peekHeight: CGFloat) -> some View {
        let overlap: CGFloat = 60 // behind the panel's rounded corners and its downward give
        return GeometryReader { geo in
            self.safeAreaPadding(.bottom, overlap)
                .frame(height: max(0, geo.size.height - peekHeight + overlap))
        }
        .ignoresSafeArea()
    }
}

/// Round translucent button that sits on the map.
struct MapCircleButton: View {
    let systemImage: String
    let label: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.system(size: 17, weight: .medium))
                .foregroundStyle(Theme.ink)
                .frame(width: 46, height: 46)
                .background(.regularMaterial, in: Circle())
                .overlay(Circle().stroke(.white.opacity(0.35), lineWidth: 1))
                .shadow(color: .black.opacity(0.15), radius: 6, y: 2)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}

/// Fades the map behind the status bar so the clock stays readable over satellite imagery.
struct MapTopFade: View {
    var body: some View {
        LinearGradient(colors: [Theme.background.opacity(0.85), Theme.background.opacity(0)],
                       startPoint: .top, endPoint: .bottom)
            .frame(height: 110)
            .frame(maxHeight: .infinity, alignment: .top)
            .ignoresSafeArea()
            .allowsHitTesting(false)
    }
}
