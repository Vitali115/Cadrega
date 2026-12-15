import SwiftUI
import UIKit

/// Floating draggable Picture-in-Picture deck of live browser screens driven by the agent
/// (and its Orchestra child chats), matching Desktop's `PipDeck.tsx`, `deck.ts`, `pip.css`
/// and `PipCursor.tsx`:
/// - Entrance: scale 0.72 → 1.0 (spring stiffness 185, damping 18), fade 200ms ease-out, blur 18 → 0 280ms ease-out.
/// - Exit: scale 1.0 → 0.72 (240ms ease-in), fade 220ms ease-in, blur 0 → 18 (240ms ease-in).
/// - Drag anywhere with trailing spring cards behind; release throws and snaps to the nearest corner.
/// - Tap a fanned back card (or the screen-counter pill) to bring another screen forward;
///   tap the front card to open the enlarged live viewer sheet.
struct BrowserPipDeckOverlay: View {
    @Bindable var deck: BrowserDeckModel
    @State private var dragTranslation: CGSize = .zero
    @State private var isDragging = false
    @State private var leaving = false
    @State private var cornerHaptics = 0
    @State private var switchHaptics = 0
    @State private var decodedFrames: [String: UIImage] = [:]

    var body: some View {
        GeometryReader { geo in
            let area = CGRect(origin: .zero, size: geo.size)
            ZStack(alignment: .topLeading) {
                if !deck.cards.isEmpty && !deck.hidden {
                    deckStack(in: area)
                } else if !deck.cards.isEmpty && deck.hidden {
                    restorePill(in: area)
                }
            }
            .coordinateSpace(name: "pipArea")
        }
        .sensoryFeedback(.selection, trigger: cornerHaptics)
        .sensoryFeedback(.impact(weight: .light), trigger: switchHaptics)
        .onChange(of: deck.frames) { _, next in
            var updated = decodedFrames.filter { next[$0.key] != nil }
            for (pageID, data) in next {
                if let image = UIImage(data: data) {
                    updated[pageID] = image
                }
            }
            decodedFrames = updated
        }
        .onAppear {
            var initial: [String: UIImage] = [:]
            for (pageID, data) in deck.frames {
                if let image = UIImage(data: data) {
                    initial[pageID] = image
                }
            }
            decodedFrames = initial
        }
        .sheet(isPresented: $deck.expanded) {
            BrowserLiveSheet(deck: deck, decodedFrames: decodedFrames)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
    }

    @ViewBuilder
    private func deckStack(in area: CGRect) -> some View {
        let cards = deck.cards
        let longest = min(PipDeckLayout.mobileLongestSide, max(136, area.width * 0.44))
        let sizes = cards.map { PipDeckLayout.cardSize(width: $0.width, height: $0.height, longestSide: longest) }
        let resting = PipDeckLayout.restingTargets(area: area, corner: deck.corner, sizes: sizes)

        // Draw back-to-front so index 0 sits on top.
        ForEach(Array(cards.indices.reversed()), id: \.self) { index in
            let card = cards[index]
            let size = sizes[index]
            let origin = cardOrigin(index: index, resting: resting, sizes: sizes)
            let isFront = index == 0
            let isBackmost = index == cards.count - 1
            let spring = isDragging ? PipDeckLayout.dragSpring(depth: index) : PipDeckLayout.releaseSpring(depth: index)

            PipCardFace(
                card: card,
                size: size,
                image: decodedFrames[card.id],
                cursor: deck.cursors[card.id],
                frameCSS: deck.frameCSS[card.id],
                isFront: isFront,
                totalCount: deck.allCards.count,
                currentIndex: (deck.allCards.firstIndex(where: { $0.id == card.id }) ?? index) + 1,
                overflowCount: isBackmost ? deck.more : 0,
                corner: deck.corner,
                leaving: leaving,
                onTapCard: {
                    if isFront {
                        deck.expanded = true
                    } else {
                        switchHaptics += 1
                        withAnimation(.interpolatingSpring(stiffness: 320, damping: 32)) {
                            deck.promote(card.id)
                        }
                    }
                },
                onCycleNext: {
                    switchHaptics += 1
                    withAnimation(.interpolatingSpring(stiffness: 320, damping: 32)) {
                        deck.cycleNext()
                    }
                },
                onHide: { triggerHide() }
            )
            .position(x: origin.x + size.width / 2, y: origin.y + size.height / 2)
            .zIndex(Double(cards.count - index))
            .animation(
                isDragging && isFront
                    ? .interactiveSpring(response: 0.14, dampingFraction: 0.86)
                    : .interpolatingSpring(stiffness: spring.stiffness, damping: spring.damping),
                value: origin
            )
            .animation(
                .interpolatingSpring(stiffness: spring.stiffness, damping: spring.damping),
                value: deck.corner
            )
            .gesture(isFront ? dragGesture(area: area, resting: resting, sizes: sizes) : nil)
        }
    }

    private func cardOrigin(index: Int, resting: [CGPoint], sizes: [CGSize]) -> CGPoint {
        guard index < resting.count else { return .zero }
        if isDragging, let frontRest = resting.first {
            let frontDragged = CGPoint(x: frontRest.x + dragTranslation.width, y: frontRest.y + dragTranslation.height)
            if index == 0 { return frontDragged }
            let size = sizes[index]
            let frontSize = sizes[0]
            let anchorPoint = CGPoint(
                x: deck.corner.isLeft ? frontDragged.x : frontDragged.x + frontSize.width,
                y: deck.corner.isTop ? frontDragged.y : frontDragged.y + frontSize.height
            )
            return PipDeckLayout.restOrigin(corner: deck.corner, point: anchorPoint, size: size, index: index)
        }
        return resting[index]
    }

    private func dragGesture(area: CGRect, resting: [CGPoint], sizes: [CGSize]) -> some Gesture {
        DragGesture(minimumDistance: 6, coordinateSpace: .named("pipArea"))
            .onChanged { value in
                if !isDragging { isDragging = true }
                dragTranslation = value.translation
            }
            .onEnded { value in
                let frontRest = resting.first ?? .zero
                let frontSize = sizes.first ?? CGSize(width: 170, height: 110)
                let currentFront = CGRect(
                    x: frontRest.x + value.translation.width,
                    y: frontRest.y + value.translation.height,
                    width: frontSize.width,
                    height: frontSize.height
                )
                let velocity = CGVector(
                    dx: (value.predictedEndTranslation.width - value.translation.width) * 3.2,
                    dy: (value.predictedEndTranslation.height - value.translation.height) * 3.2
                )
                let deckSize = PipDeckLayout.deckBox(sizes: sizes)
                let target = PipDeckLayout.landing(
                    area: area,
                    front: currentFront,
                    velocity: velocity,
                    fallback: deck.corner,
                    deck: deckSize
                )
                if target != deck.corner { cornerHaptics += 1 }
                withAnimation(.interpolatingSpring(stiffness: 320, damping: 42)) {
                    deck.corner = target
                    dragTranslation = .zero
                    isDragging = false
                }
            }
    }

    private func triggerHide() {
        leaving = true
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(250))
            deck.hideForChat()
            leaving = false
        }
    }

    /// Quiet restore pill in the deck's corner when the person tucked the PiP away.
    private func restorePill(in area: CGRect) -> some View {
        let count = deck.allCards.count
        let x: CGFloat = deck.corner.isLeft ? PipDeckLayout.mobileMargin + 36 : area.maxX - PipDeckLayout.mobileMargin - 36
        let y: CGFloat = deck.corner.isTop ? PipDeckLayout.mobileMargin + 20 : area.maxY - PipDeckLayout.mobileMargin - 20
        return Button {
            switchHaptics += 1
            deck.restore()
        } label: {
            HStack(spacing: 5) {
                Image(systemName: "pip.enter")
                    .font(.system(size: 13, weight: .semibold))
                if count > 1 {
                    Text("\(count)")
                        .font(.system(size: 12, weight: .semibold).monospacedDigit())
                }
            }
            .foregroundStyle(Color.ink)
            .padding(.horizontal, 12)
            .frame(height: 36)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.interactive(), in: .capsule)
        .position(x: x, y: y)
        .accessibilityLabel("Mostra anteprima browser")
        .transition(.scale(scale: 0.78).combined(with: .opacity))
    }
}

/// One card face in the PiP deck, carrying the exact Desktop entrance & exit animations
/// (`pip-in-scale`, `pip-in-fade`, `pip-in-blur`, `pip-out-*`).
private struct PipCardFace: View {
    var card: PipCardEntry
    var size: CGSize
    var image: UIImage?
    var cursor: BrowserPoint?
    var frameCSS: BrowserDimensions?
    var isFront: Bool
    var totalCount: Int
    var currentIndex: Int
    var overflowCount: Int
    var corner: PipCorner
    var leaving: Bool
    var onTapCard: () -> Void
    var onCycleNext: () -> Void
    var onHide: () -> Void

    @State private var scale: CGFloat = 0.72
    @State private var opacity: Double = 0
    @State private var blur: CGFloat = 18
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 11, style: .continuous)
                .fill(Color.white)

            if let image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFill()
                    .frame(width: size.width, height: size.height)
                    .clipped()
            } else {
                VStack(spacing: 6) {
                    ProgressView().controlSize(.small)
                    Text(card.title)
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(Color.black.opacity(0.6))
                        .lineLimit(1)
                        .padding(.horizontal, 8)
                }
            }

            if let cursor {
                PipCursorView(
                    point: cursor,
                    frameCSS: frameCSS ?? BrowserDimensions(width: card.width, height: card.height),
                    cardSize: size
                )
            }

            // Subtle depth dim on fanned cards behind the front card.
            if !isFront {
                Color.black.opacity(0.10)
            }

            // Top-left badge when the page belongs to an Orchestra child chat (`.pip-whose`).
            if let owner = card.ownerTitle, !owner.isEmpty {
                VStack {
                    HStack {
                        HStack(spacing: 4) {
                            if let provider = card.ownerProvider {
                                ProviderMark(provider: provider, size: 11)
                                    .foregroundStyle(.white)
                            }
                            Text(owner)
                                .font(.system(size: 10.5, weight: .medium))
                                .lineLimit(1)
                        }
                        .foregroundStyle(.white.opacity(0.95))
                        .padding(.horizontal, 7)
                        .frame(height: 18)
                        .background(Color(white: 0.10).opacity(0.72), in: .capsule)
                        Spacer(minLength: 24)
                    }
                    .padding(6)
                    Spacer()
                }
            }

            // Front card controls: close/hide (top-right) and multi-screen cycle badge (bottom-right).
            if isFront {
                VStack {
                    HStack {
                        Spacer()
                        Button(action: onHide) {
                            Image(systemName: "xmark")
                                .font(.system(size: 9.5, weight: .bold))
                                .foregroundStyle(.white.opacity(0.94))
                                .frame(width: 22, height: 22)
                                .background(Color(white: 0.10).opacity(0.72), in: .circle)
                                .contentShape(.circle)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Nascondi anteprima")
                    }
                    .padding(6)
                    Spacer()
                    if totalCount > 1 {
                        HStack {
                            Spacer()
                            Button(action: onCycleNext) {
                                HStack(spacing: 4) {
                                    Image(systemName: "square.2.layers.3d")
                                        .font(.system(size: 9.5, weight: .semibold))
                                    Text("\(currentIndex)/\(totalCount)")
                                        .font(.system(size: 10.5, weight: .semibold).monospacedDigit())
                                }
                                .foregroundStyle(.white.opacity(0.96))
                                .padding(.horizontal, 7)
                                .frame(height: 20)
                                .background(Color(white: 0.10).opacity(0.76), in: .capsule)
                                .contentShape(.capsule)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Passa allo schermo successivo (\(currentIndex) di \(totalCount))")
                        }
                        .padding(6)
                    }
                }
            } else if overflowCount > 0 {
                // `+N` quiet pill on the backmost card (`.pip-more`).
                VStack {
                    if !corner.isTop {
                        HStack {
                            Spacer()
                            moreBadge
                        }
                        .padding(.horizontal, 6)
                        .padding(.top, 4)
                        Spacer()
                    } else {
                        Spacer()
                        HStack {
                            Spacer()
                            moreBadge
                        }
                        .padding(.horizontal, 6)
                        .padding(.bottom, 4)
                    }
                }
            }
        }
        .frame(width: size.width, height: size.height)
        .clipShape(.rect(cornerRadius: 11, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 11, style: .continuous)
                .strokeBorder(Color.white.opacity(0.18), lineWidth: 0.5)
        )
        .shadow(color: Color.black.opacity(isFront ? 0.28 : 0.18), radius: isFront ? 16 : 10, x: 0, y: 6)
        .contentShape(.rect(cornerRadius: 11, style: .continuous))
        .onTapGesture(perform: onTapCard)
        .scaleEffect(scale)
        .opacity(opacity)
        .blur(radius: blur)
        .onAppear {
            if reduceMotion {
                scale = 1
                opacity = 1
                blur = 0
                return
            }
            // Exact Desktop `ENTER` curve (`PipDeck.tsx` + `pip.css`).
            withAnimation(.interpolatingSpring(stiffness: 185, damping: 18)) {
                scale = 1
            }
            withAnimation(.easeOut(duration: 0.20)) {
                opacity = 1
            }
            withAnimation(.easeOut(duration: 0.28)) {
                blur = 0
            }
        }
        .onChange(of: leaving) { _, isLeaving in
            guard isLeaving else { return }
            if reduceMotion {
                opacity = 0
                return
            }
            // Exact Desktop `LEAVE` curve (`PipDeck.tsx` + `pip.css`).
            withAnimation(.easeIn(duration: 0.24)) {
                scale = 0.72
                blur = 18
            }
            withAnimation(.easeIn(duration: 0.22)) {
                opacity = 0
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(isFront ? "Anteprima browser: \(card.title)" : "Porta in primo piano: \(card.title)")
    }

    private var moreBadge: some View {
        Text("+\(overflowCount)")
            .font(.system(size: 10, weight: .semibold).monospacedDigit())
            .foregroundStyle(.white.opacity(0.92))
            .padding(.horizontal, 6)
            .frame(height: 15)
            .background(Color(white: 0.10).opacity(0.62), in: .capsule)
    }
}

/// The agent's live pointer mapped from CSS viewport coordinates onto a PiP card or viewer
/// (`apps/renderer/src/pip/PipCursor.tsx`).
struct PipCursorView: View {
    var point: BrowserPoint
    var frameCSS: BrowserDimensions
    var cardSize: CGSize
    var large: Bool = false

    var body: some View {
        let fw = max(1, frameCSS.width)
        let fh = max(1, frameCSS.height)
        let nx = max(0, min(1, point.x / fw))
        let ny = max(0, min(1, point.y / fh))
        let x = CGFloat(nx) * cardSize.width
        let y = CGFloat(ny) * cardSize.height
        let glyphSize: CGFloat = large ? 22 : max(13, min(18, cardSize.width * 0.095))
        let tipOffset = glyphSize * (3.7 / 28.0)

        PipCursorShape()
            .fill(Color.black)
            .overlay(PipCursorShape().stroke(Color.white, style: StrokeStyle(lineWidth: large ? 1.5 : 1.15, lineJoin: .round)))
            .frame(width: glyphSize, height: glyphSize)
            .shadow(color: Color.black.opacity(0.35), radius: 1.5, x: 0, y: 1)
            .shadow(color: Color(red: 0.27, green: 0.61, blue: 1.0).opacity(0.85), radius: large ? 7 : 4)
            .position(x: x + glyphSize / 2 - tipOffset, y: y + glyphSize / 2 - tipOffset)
            .animation(.easeOut(duration: 0.24), value: point)
            .allowsHitTesting(false)
    }
}

/// Exact vector pointer glyph from Desktop `PipCursor.tsx` (`viewBox="0 0 28 28"`).
private struct PipCursorShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 28.0
        let sy = rect.height / 28.0
        func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: rect.minX + x * sx, y: rect.minY + y * sy) }
        var path = Path()
        path.move(to: p(4.5, 3.6))
        path.addLine(to: p(10.6, 20.8))
        path.addLine(to: p(13.8, 14.5))
        path.addLine(to: p(20.6, 12.1))
        path.closeSubpath()
        return path
    }
}

/// Enlarged live viewer sheet opened when tapping the front PiP card, with instant multi-screen switching.
struct BrowserLiveSheet: View {
    @Bindable var deck: BrowserDeckModel
    var decodedFrames: [String: UIImage]
    @Environment(\.dismiss) private var dismiss

    private var active: PipCardEntry? { deck.frontCard }

    var body: some View {
        NavigationStack {
            VStack(spacing: 14) {
                if let active {
                    liveCanvas(for: active)
                        .padding(.horizontal, 16)

                    if !active.url.isEmpty {
                        HStack(spacing: 6) {
                            Circle()
                                .fill(Color.green)
                                .frame(width: 7, height: 7)
                            Text(active.url)
                                .font(.system(size: 12, design: .monospaced))
                                .foregroundStyle(Color.inkSecondary)
                                .lineLimit(1)
                                .truncationMode(.middle)
                            Spacer(minLength: 0)
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .background(Color.tile, in: .rect(cornerRadius: 12, style: .continuous))
                        .padding(.horizontal, 16)
                    }

                    if deck.allCards.count > 1 {
                        screenSwitcher
                    }
                } else {
                    ContentUnavailableView("Nessuno schermo attivo", systemImage: "macwindow")
                }
                Spacer(minLength: 0)
            }
            .padding(.top, 8)
            .background(Color.canvas)
            .navigationTitle(active?.title ?? "Browser")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    if let owner = active?.ownerTitle, !owner.isEmpty {
                        HStack(spacing: 4) {
                            if let provider = active?.ownerProvider {
                                ProviderMark(provider: provider, size: 12)
                            }
                            Text(owner)
                                .font(.caption.weight(.medium))
                                .lineLimit(1)
                        }
                        .foregroundStyle(Color.inkSecondary)
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button { dismiss() } label: {
                        Image(systemName: "xmark")
                            .font(.body.weight(.semibold))
                    }
                    .accessibilityLabel("Chiudi")
                }
            }
        }
    }

    private func liveCanvas(for card: PipCardEntry) -> some View {
        let aspect = max(0.5, min(2.2, card.width / max(1, card.height)))
        return GeometryReader { geo in
            let size = geo.size
            ZStack {
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .fill(Color.white)
                if let image = decodedFrames[card.id] {
                    Image(uiImage: image)
                        .resizable()
                        .scaledToFit()
                        .frame(width: size.width, height: size.height)
                } else {
                    ProgressView()
                        .controlSize(.regular)
                }
                if let cursor = deck.cursors[card.id] {
                    PipCursorView(
                        point: cursor,
                        frameCSS: deck.frameCSS[card.id] ?? BrowserDimensions(width: card.width, height: card.height),
                        cardSize: size,
                        large: true
                    )
                }
            }
            .clipShape(.rect(cornerRadius: 16, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .strokeBorder(Color.hairline, lineWidth: 1)
            )
            .shadow(color: Color.black.opacity(0.18), radius: 14, x: 0, y: 6)
        }
        .aspectRatio(aspect, contentMode: .fit)
    }

    private var screenSwitcher: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Schermi attivi (\(deck.allCards.count))")
                .font(.caption.weight(.semibold))
                .foregroundStyle(Color.inkSecondary)
                .padding(.horizontal, 16)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 10) {
                    ForEach(deck.allCards) { card in
                        let selected = card.id == active?.id
                        Button {
                            withAnimation(.snappy) { deck.promote(card.id) }
                        } label: {
                            VStack(alignment: .leading, spacing: 5) {
                                ZStack {
                                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                                        .fill(Color.white)
                                    if let image = decodedFrames[card.id] {
                                        Image(uiImage: image)
                                            .resizable()
                                            .scaledToFill()
                                            .frame(width: 118, height: 74)
                                            .clipped()
                                    } else {
                                        Image(systemName: "globe")
                                            .foregroundStyle(Color.inkTertiary)
                                    }
                                }
                                .frame(width: 118, height: 74)
                                .clipShape(.rect(cornerRadius: 10, style: .continuous))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                                        .strokeBorder(selected ? Color.accentColor : Color.hairline, lineWidth: selected ? 2 : 0.75)
                                )
                                Text(card.ownerTitle ?? card.title)
                                    .font(.caption2.weight(selected ? .semibold : .regular))
                                    .foregroundStyle(selected ? Color.ink : Color.inkSecondary)
                                    .lineLimit(1)
                                    .frame(width: 118, alignment: .leading)
                            }
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 16)
            }
        }
    }
}
