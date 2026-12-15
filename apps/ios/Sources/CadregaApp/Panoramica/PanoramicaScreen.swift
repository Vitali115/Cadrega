import SwiftUI
import UIKit

private struct PanoramicaCardKey: Hashable {
    let slotID: String
    let cardID: String

    var isConversation: Bool {
        !slotID.hasPrefix("new:") && (cardID == PanoramicaCard.chat.id || cardID.hasPrefix("orchestra:"))
    }

    var slotRef: ChatRef? {
        guard let slash = slotID.firstIndex(of: "/") else { return nil }
        return ChatRef(computerID: String(slotID[..<slash]), conversationID: String(slotID[slotID.index(after: slash)...]))
    }

    var conversationRef: ChatRef? {
        guard isConversation, let ref = slotRef else { return nil }
        if cardID.hasPrefix("orchestra:") {
            return ChatRef(computerID: ref.computerID, conversationID: String(cardID.dropFirst("orchestra:".count)))
        }
        return ref
    }
}

@MainActor
@Observable
private final class CardLiveState {
    var isLive = false
    var ready = false
    var safeArea = EdgeInsets()
}

struct PanoramicaScreen: View {
    @Environment(ComputerHub.self) private var hub
    @Environment(AppRouter.self) private var router
    @Environment(CallCoordinator.self) private var calls
    @Environment(\.colorScheme) private var scheme
    @Environment(\.bottomDockHeight) private var dockHeight
    @State private var pinnedChatIDs: Set<String> = []
    @State private var isExpanding = false
    @State private var mediaSelection: MediaSelection?
    @State private var widgetSelection: (computerID: String, widget: WidgetEntry)?

    private let transition: PanoramicaTransitionController?
    private let onAtomicEnterComplete: (() -> Void)?

    init(transition: PanoramicaTransitionController? = nil, onAtomicEnterComplete: (() -> Void)? = nil) {
        self.transition = transition
        self.onAtomicEnterComplete = onAtomicEnterComplete
    }

    private func buildSlots() -> [PanoramicaSlot] {
        var keeping = pinnedChatIDs
        if let requested = router.panoramicaInitialChat {
            keeping.insert("\(requested.computerID)/\(requested.conversationID)")
        }
        let chats = PanoramicaFeed
            .ordered(hub.chats(topLevelOnly: true), keeping: keeping)
            .map(PanoramicaSlot.chat)
        return chats + hub.panoramicaDrafts.map(\.slot)
    }

    var body: some View {
        @Bindable var router = router
        let slots = buildSlots()
        ZStack {
            if slots.isEmpty {
                emptyState
                    .onAppear { router.panoramicaComposerRef = nil }
            } else {
                PanoramicaDeckRepresentable(
                    slots: slots, activeSlotID: $router.panoramicaSlotID,
                    hub: hub, router: router, calls: calls, transition: transition, dockHeight: dockHeight,
                    onEnterChat: { ref in
                        isExpanding = true
                        enterChat(ref)
                    },
                    onCompleteAtomicDismiss: {
                        if let onAtomicEnterComplete { onAtomicEnterComplete() }
                        else { router.closePanoramica() }
                    },
                    onFinishDraft: finishDraft,
                    onOpenMedia: { mediaSelection = $0 },
                    onOpenWidget: { cid, widget in widgetSelection = (cid, widget) }
                )
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .ignoresSafeArea(.container)
        .modifier(DeckPresentation(
            transition: transition, backdrop: deckBackdrop, empty: slots.isEmpty,
            expanding: isExpanding, controls: topBar
        ))
        .onAppear {
            seedInitialSlot(slots: slots)
            hub.sessions.warmActive(from: hub)
        }
        .onDisappear {
            DeckMotionGate.endInteraction()
        }
        .fullScreenCover(item: $mediaSelection) { selection in
            MediaLightbox(selection: selection)
        }
        .sheet(isPresented: Binding(
            get: { widgetSelection != nil },
            set: { if !$0 { widgetSelection = nil } }
        )) {
            if let sel = widgetSelection {
                NavigationStack {
                    WidgetViewerScreen(computerID: sel.computerID, widget: sel.widget)
                        .toolbar {
                            ToolbarItem(placement: .topBarTrailing) {
                                Button("Fine") { widgetSelection = nil }
                            }
                        }
                }
            }
        }
    }

    private var deckBackdrop: Color {
        scheme == .dark ? Color(white: 0.09) : Color(white: 0.92)
    }

    // MARK: - Initial Slot & Actions

    private func seedInitialSlot(slots: [PanoramicaSlot]) {
        for slot in slots {
            if case .chat(let item) = slot {
                pinnedChatIDs.insert(item.id)
            }
        }
        if let requested = router.panoramicaInitialChat {
            let requestedID = "\(requested.computerID)/\(requested.conversationID)"
            pinnedChatIDs.insert(requestedID)
            router.panoramicaSlotID = requestedID
            router.panoramicaInitialChat = nil
        } else if !slots.contains(where: { $0.id == router.panoramicaSlotID }) {
            router.panoramicaSlotID = slots.first?.id
        }
    }

    private func addDraft() {
        KeyboardObserver.dismiss()
        router.panoramicaSlotID = hub.createPanoramicaDraft().slot.id
    }

    private func finishDraft(_ token: UUID, created ref: ChatRef?) {
        let nextSlot: String?
        if let ref {
            let id = "\(ref.computerID)/\(ref.conversationID)"
            pinnedChatIDs.insert(id)
            nextSlot = id
        } else {
            let slots = buildSlots().map(\.id)
            let id = PanoramicaSlot.newChat(token).id
            let index = slots.firstIndex(of: id) ?? 0
            nextSlot = slots.dropFirst(index + 1).first ?? slots.prefix(index).last
        }
        hub.removePanoramicaDraft(token)
        if router.panoramicaSlotID == PanoramicaSlot.newChat(token).id {
            router.panoramicaSlotID = nextSlot
        }
    }

    private func enterChat(_ ref: ChatRef) {
        let isBot = hub.computer(ref.computerID)?.conversation(ref.conversationID)?.isBotLike == true
        router.prepareChatUnderPanoramica(ref, bot: isBot)
    }

    // MARK: - Minimal Native Top Bar

    private var topBar: some View {
        HStack(spacing: 10) {
            Button {
                if let transition { transition.closeAnimated() }
                else { router.closePanoramica() }
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(Color.ink)
                    .frame(width: 38, height: 38)
                    .contentShape(.circle)
            }
            .buttonStyle(.plain)
            .glassEffect(.regular.interactive(), in: .circle)
            .accessibilityLabel("Chiudi Panoramica")

            Spacer(minLength: 4)

            Button {
                addDraft()
            } label: {
                Image(systemName: "plus")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(Color.ink)
                    .frame(width: 38, height: 38)
                    .contentShape(.circle)
            }
            .buttonStyle(.plain)
            .glassEffect(.regular.interactive(), in: .circle)
            .accessibilityLabel("Nuova chat")
        }
        .padding(.horizontal, 16)
        .padding(.top, 4)
        .padding(.bottom, 6)
    }

    private var emptyState: some View {
        VStack(spacing: 14) {
            Image(systemName: "square.stack")
                .font(.system(size: 34))
                .foregroundStyle(Color.inkTertiary)
            Text("Nessuna chat attiva")
                .font(.system(size: 19, weight: .semibold))
                .foregroundStyle(Color.ink)
            Text("Qui compaiono solo le chat in corso, in attesa di input o appena concluse.")
                .font(.system(size: 14.5))
                .foregroundStyle(Color.inkSecondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 36)
            Button {
                addDraft()
            } label: {
                Label("Nuova chat", systemImage: "plus")
                    .font(.system(size: 15.5, weight: .semibold))
                    .foregroundStyle(Color.ink)
                    .padding(.horizontal, 20)
                    .frame(height: 44)
                    .contentShape(.capsule)
            }
            .buttonStyle(.plain)
            .glassEffect(.regular.interactive(), in: .capsule)
            .padding(.top, 6)
        }
    }

}

/// Observe the display-link values here so lifting doesn't rebuild the feed on every frame.
private struct DeckPresentation<Controls: View>: ViewModifier {
    let transition: PanoramicaTransitionController?
    let backdrop: Color
    let empty: Bool
    let expanding: Bool
    let controls: Controls

    func body(content: Content) -> some View {
        let reveal = transition?.neighborsReveal ?? 1
        content
            .opacity(empty ? reveal : 1)
            .background(backdrop.opacity(Double(transition?.backdropOpacity ?? 1)).ignoresSafeArea())
            .overlay(alignment: .top) {
                controls
                    .background {
                        LinearGradient(
                            colors: [backdrop.opacity(0.66), backdrop.opacity(0.16), .clear],
                            startPoint: .top, endPoint: .bottom
                        )
                        .ignoresSafeArea(edges: .top)
                        .allowsHitTesting(false)
                    }
                    .opacity(expanding ? 0 : reveal)
                    .animation(.easeOut(duration: 0.12), value: expanding)
            }
            .allowsHitTesting(!expanding && (transition == nil || transition?.phase == .open))
    }
}

// MARK: - Stable Hosted Card View (Never Reassigns `rootView`)

private struct PanoramicaHostedCardView: View {
    let key: PanoramicaCardKey
    let liveState: CardLiveState
    let draft: PanoramicaDraft?
    var onReady: () -> Void
    var onSelectHorizontalCard: (String) -> Void
    var onEnterChat: (ChatRef) -> Void
    var onFinishDraft: (UUID, ChatRef?) -> Void
    var onOpenMedia: (MediaSelection) -> Void
    var onOpenWidget: (String, WidgetEntry) -> Void

    @Environment(ComputerHub.self) private var hub

    var body: some View {
        content
            .environment(\.isLiveSurface, liveState.isLive)
            .safeAreaPadding(liveState.safeArea)
            .onChange(of: contentReady, initial: true) { _, loaded in
                liveState.ready = loaded
                if loaded { onReady() }
            }
            .background(Color.canvas)
    }

    @ViewBuilder
    private var content: some View {
        if let draft {
            NewChatContent(model: draft.composer, onDiscard: { onFinishDraft(draft.id, nil) }) { ref in
                onFinishDraft(draft.id, ref)
            }
        } else if let ref = key.slotRef {
            let session = hub.sessions.session(for: ref)
            let computer = hub.computer(ref.computerID)
            let liveChat = computer?.conversation(ref.conversationID) ?? session.timeline.conversation

            switch key.cardID {
            case PanoramicaCard.chat.id:
                ConversationScreen(ref: ref) {
                    onEnterChat(ref)
                }

            case PanoramicaCard.summary.id:
                if let computer, let liveChat {
                    ActivitySummaryView(
                        chat: liveChat,
                        timeline: session.timeline,
                        computer: computer,
                        summary: session.summary,
                        browserDeck: session.browserDeck,
                        onOpenChat: { id in
                            let liveCardID = "orchestra:\(id)"
                            let cards = PanoramicaCards.build(
                                executions: session.timeline.executions,
                                orchestra: session.summary.orchestra,
                                browserCards: session.browserDeck.allCards
                            )
                            if cards.contains(where: { $0.id == liveCardID }) {
                                onSelectHorizontalCard(liveCardID)
                            } else {
                                onEnterChat(ChatRef(computerID: ref.computerID, conversationID: id))
                            }
                        },
                        onOpenExecution: { exec in
                            let liveCardID = "subagent:\(exec.id)"
                            let cards = PanoramicaCards.build(
                                executions: session.timeline.executions,
                                orchestra: session.summary.orchestra,
                                browserCards: session.browserDeck.allCards
                            )
                            if cards.contains(where: { $0.id == liveCardID }) {
                                onSelectHorizontalCard(liveCardID)
                            } else if cards.contains(where: { $0.id == PanoramicaCard.agents.id }) {
                                onSelectHorizontalCard(PanoramicaCard.agents.id)
                            }
                        },
                        onOpenBrowser: { card in
                            onSelectHorizontalCard("browser:\(card.pageId)")
                        },
                        onOpenMedia: onOpenMedia,
                        onOpenWidget: { widget in onOpenWidget(ref.computerID, widget) }
                    )
                    .task(id: computer.isOnline) {
                        session.summary.warmIfNeeded(computer: computer, chat: liveChat)
                    }
                }

            case PanoramicaCard.agents.id:
                if let computer, let liveChat {
                    AgentsOverviewView(
                        chat: liveChat,
                        timeline: session.timeline,
                        computer: computer,
                        summary: session.summary
                    ) { id in
                        onEnterChat(ChatRef(computerID: ref.computerID, conversationID: id))
                    }
                }

            default:
                if key.cardID.hasPrefix("orchestra:") {
                    let childID = String(key.cardID.dropFirst("orchestra:".count))
                    let childRef = ChatRef(computerID: ref.computerID, conversationID: childID)
                    ConversationScreen(ref: childRef) {
                        onEnterChat(childRef)
                    }
                } else if key.cardID.hasPrefix("subagent:") {
                    let execID = String(key.cardID.dropFirst("subagent:".count))
                    if let computer, let liveChat,
                       let exec = session.timeline.executions.first(where: { $0.id == execID }) {
                        ExecutionDetailView(execution: exec, chat: liveChat, computer: computer)
                    }
                } else if key.cardID.hasPrefix("browser:") {
                    let pageID = String(key.cardID.dropFirst("browser:".count))
                    if let page = session.browserDeck.allCards.first(where: { $0.pageId == pageID }) {
                        PanoramicaBrowserCard(card: page, deck: session.browserDeck)
                    }
                }
            }
        }
    }

    private var contentReady: Bool {
        if let ref = key.conversationRef {
            return hub.sessions.session(for: ref).timeline.loaded
        }
        if draft != nil { return true }
        guard let ref = key.slotRef, let computer = hub.computer(ref.computerID) else { return false }
        let session = hub.sessions.session(for: ref)
        if key.cardID.hasPrefix("browser:") {
            return session.browserDeck.allCards.contains { "browser:\($0.pageId)" == key.cardID }
        }
        guard computer.conversation(ref.conversationID) != nil || session.timeline.conversation != nil else { return false }
        if key.cardID.hasPrefix("subagent:") {
            return session.timeline.executions.contains { "subagent:\($0.id)" == key.cardID }
        }
        return true
    }
}

// MARK: - Live Browser Card (Off-MainActor Decode + Stream Priority)

private struct PanoramicaBrowserCard: View {
    let card: PipCardEntry
    var deck: BrowserDeckModel
    @State private var decodedImage: UIImage?

    var body: some View {
        VStack(spacing: 14) {
            if !card.url.isEmpty {
                HStack(spacing: 7) {
                    Circle()
                        .fill(card.agentWaiting ? Color.amber : Color.running)
                        .frame(width: 7, height: 7)
                    Text(card.url)
                        .font(.system(size: 12.5, design: .monospaced))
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

            let aspect = max(0.55, min(2.0, card.width / max(1, card.height)))
            GeometryReader { geo in
                ZStack {
                    RoundedRectangle(cornerRadius: 16, style: .continuous)
                        .fill(Color.white)
                    if let decodedImage {
                        Image(uiImage: decodedImage)
                            .resizable()
                            .scaledToFit()
                            .frame(width: geo.size.width, height: geo.size.height)
                    } else {
                        VStack(spacing: 8) {
                            ProgressView()
                            Text("Connessione schermo…")
                                .font(.system(size: 13))
                                .foregroundStyle(Color.inkSecondary)
                        }
                    }
                    if let cursor = deck.cursors[card.id] {
                        PipCursorView(
                            point: cursor,
                            frameCSS: deck.frameCSS[card.id] ?? BrowserDimensions(width: card.width, height: card.height),
                            cardSize: geo.size,
                            large: true
                        )
                    }
                }
                .clipShape(.rect(cornerRadius: 16, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: 16, style: .continuous)
                        .strokeBorder(Color.hairline, lineWidth: 1)
                }
            }
            .aspectRatio(aspect, contentMode: .fit)
            .padding(.horizontal, 16)

            Spacer(minLength: 0)
        }
        .padding(.top, 10)
        .background(Color.canvas)
        .task(id: deck.frames[card.id]) {
            guard let data = deck.frames[card.id] else { return }
            let image = await Task.detached(priority: .userInitiated) {
                UIImage(data: data)?.preparingForDisplay() ?? UIImage(data: data)
            }.value
            guard !Task.isCancelled else { return }
            decodedImage = image
        }
    }
}

// MARK: - LRU Snapshot Cache (Pixel-Perfect Neighbors, Zero Drag Allocations)

@MainActor
private final class DeckSnapshotCache {
    private struct Entry {
        let image: UIImage
        let bytes: Int
        var stamp: UInt64
    }

    private var entries: [PanoramicaCardKey: Entry] = [:]
    private var totalBytes: Int = 0
    private var clock: UInt64 = 0
    private let maxBytes: Int = 72 * 1024 * 1024
    private var lastStyle: UIUserInterfaceStyle = .unspecified
    nonisolated(unsafe) private var memoryObserver: NSObjectProtocol?

    init() {
        memoryObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.clear()
            }
        }
    }

    deinit {
        if let memoryObserver {
            NotificationCenter.default.removeObserver(memoryObserver)
        }
    }

    func syncColorScheme(_ style: UIUserInterfaceStyle) {
        guard lastStyle != .unspecified, lastStyle != style else {
            lastStyle = style
            return
        }
        lastStyle = style
        clear()
    }

    func image(for key: PanoramicaCardKey) -> UIImage? {
        guard var entry = entries[key] else { return nil }
        clock &+= 1
        entry.stamp = clock
        entries[key] = entry
        return entry.image
    }

    func store(_ image: UIImage, for key: PanoramicaCardKey) {
        let scale = image.scale
        let bytes = Int(image.size.width * scale) * Int(image.size.height * scale) * 4
        if let existing = entries.removeValue(forKey: key) {
            totalBytes = max(0, totalBytes - existing.bytes)
        }
        clock &+= 1
        entries[key] = Entry(image: image, bytes: bytes, stamp: clock)
        totalBytes += bytes
        evictIfNeeded(protecting: key)
    }

    func clear() {
        entries.removeAll()
        totalBytes = 0
    }

    private func evictIfNeeded(protecting key: PanoramicaCardKey) {
        while totalBytes > maxBytes, entries.count > 1 {
            guard let victim = entries
                .filter({ $0.key != key })
                .min(by: { $0.value.stamp < $1.value.stamp })?.key else { break }
            if let removed = entries.removeValue(forKey: victim) {
                totalBytes = max(0, totalBytes - removed.bytes)
            }
        }
    }

    /// Captures an already-laid-out card view at idle (never called during touch-down or tracking).
    func capture(view: UIView) -> UIImage? {
        guard view.bounds.width > 16, view.bounds.height > 16, view.window != nil else { return nil }
        let format = UIGraphicsImageRendererFormat()
        format.scale = min(view.traitCollection.displayScale, 2.0)
        format.opaque = true
        let renderer = UIGraphicsImageRenderer(bounds: view.bounds, format: format)
        var painted = false
        let image = renderer.image { _ in
            painted = view.drawHierarchy(in: view.bounds, afterScreenUpdates: false)
        }
        return painted ? image : nil
    }
}

// MARK: - Lightweight Native UIKit Neighbor Preview (0 ms Cold Fallback)

private struct NeighborPreviewModel {
    let title: String
    let subtitle: String
    let badgeText: String
    let badgeColor: UIColor
    let symbolName: String
    let excerpt: String
}

/// A lightweight cover with the same canvas, conversation excerpt and composer silhouette
/// as the hosted chat. It stays above the live view until that surface has painted.
private final class DeckNeighborPreviewView: UIView {
    private let title = UILabel()
    private let subtitle = UILabel()
    private let message = UILabel()
    private let status = UILabel()
    private let icon = UIImageView()
    private let composer = UIView()
    private let lines = UIStackView()

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = UIColor(Color.canvas)
        title.font = .systemFont(ofSize: 18, weight: .semibold)
        title.textColor = UIColor(Color.ink)
        subtitle.font = .systemFont(ofSize: 14)
        subtitle.textColor = UIColor(Color.inkSecondary)
        message.font = .systemFont(ofSize: 17)
        message.textColor = UIColor(Color.ink)
        message.numberOfLines = 6
        status.font = .systemFont(ofSize: 13, weight: .medium)
        icon.contentMode = .scaleAspectFit
        icon.tintColor = UIColor(Color.inkSecondary)
        let labels = UIStackView(arrangedSubviews: [title, subtitle])
        labels.axis = .vertical
        labels.spacing = 3
        let heading = UIStackView(arrangedSubviews: [icon, labels])
        heading.spacing = 12
        heading.alignment = .center
        let body = UIStackView(arrangedSubviews: [heading, status, message, lines])
        body.axis = .vertical
        body.spacing = 20
        lines.axis = .vertical
        lines.spacing = 10
        lines.alignment = .leading
        for width in [0.92, 0.81, 0.59] {
            let line = UIView()
            line.backgroundColor = UIColor(Color.tile)
            line.layer.cornerRadius = 5
            lines.addArrangedSubview(line)
            line.widthAnchor.constraint(equalTo: lines.widthAnchor, multiplier: width).isActive = true
            line.heightAnchor.constraint(equalToConstant: 10).isActive = true
        }
        composer.backgroundColor = UIColor(Color.tile)
        composer.layer.cornerCurve = .continuous
        composer.layer.cornerRadius = 26
        for element in [body, composer] {
            element.translatesAutoresizingMaskIntoConstraints = false
            addSubview(element)
        }
        NSLayoutConstraint.activate([
            body.topAnchor.constraint(equalTo: topAnchor, constant: 64),
            body.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 22),
            body.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -22),
            icon.widthAnchor.constraint(equalToConstant: 24),
            composer.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 16),
            composer.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -16),
            composer.heightAnchor.constraint(equalToConstant: 54),
            composer.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -82),
        ])
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    func configure(_ model: NeighborPreviewModel, chat: Bool) {
        icon.image = UIImage(systemName: model.symbolName)
        title.text = model.title
        subtitle.text = model.subtitle
        status.text = model.badgeText
        status.textColor = model.badgeColor
        message.text = model.excerpt
        composer.isHidden = !chat
        lines.isHidden = !chat
    }
}

/// The label lives outside the clipping surface, in the shell's own coordinate system.
private final class DeckCardHeader: UIView {
    private let symbol = UIImageView()
    private let title = UILabel()
    private let status = UIView()
    private let counter = UILabel()
    private let pages = UIStackView()
    private let dots = (0..<9).map { _ in UIView() }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        isAccessibilityElement = true
        accessibilityTraits = .header
        backgroundColor = UIColor(Color.tile).withAlphaComponent(0.96)
        layer.cornerCurve = .continuous
        layer.cornerRadius = 25
        symbol.contentMode = .scaleAspectFit
        symbol.tintColor = UIColor(Color.ink)
        title.font = .systemFont(ofSize: 18, weight: .semibold)
        title.textColor = UIColor(Color.ink)
        status.layer.cornerRadius = 4
        counter.font = .monospacedDigitSystemFont(ofSize: 13, weight: .medium)
        counter.textColor = UIColor(Color.inkSecondary)
        let heading = UIStackView(arrangedSubviews: [symbol, title, status])
        heading.spacing = 8
        heading.alignment = .center
        pages.spacing = 5
        pages.alignment = .center
        pages.addArrangedSubview(counter)
        pages.setCustomSpacing(10, after: counter)
        for dot in dots {
            dot.layer.cornerRadius = 3
            pages.addArrangedSubview(dot)
            let width = dot.widthAnchor.constraint(equalToConstant: 6)
            width.priority = .defaultHigh
            width.isActive = true
            dot.heightAnchor.constraint(equalToConstant: 6).isActive = true
        }
        let stack = UIStackView(arrangedSubviews: [heading, pages])
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 1
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo: centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: centerYAnchor),
            stack.widthAnchor.constraint(lessThanOrEqualTo: widthAnchor, constant: -26),
            status.widthAnchor.constraint(equalToConstant: 8),
            status.heightAnchor.constraint(equalToConstant: 8),
            symbol.widthAnchor.constraint(equalToConstant: 21),
        ])
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    func configure(_ model: NeighborPreviewModel, slot: Int, slots: Int, card: Int, cards: [PanoramicaCard]) {
        title.text = model.title
        symbol.image = UIImage(systemName: model.symbolName)
        status.backgroundColor = model.badgeColor
        counter.text = "\(slot + 1)/\(slots)"
        let start = max(0, min(card - dots.count / 2, cards.count - dots.count))
        for (i, dot) in dots.enumerated() {
            let index = i + start
            dot.isHidden = cards.count <= 1 || index >= cards.count
            guard !dot.isHidden else { continue }
            let item = cards[index]
            dot.backgroundColor = UIColor(index == card ? Color.ink :
                item.needsAttention ? Color.amber : item.isLive ? Color.green : Color.inkTertiary)
        }
        accessibilityLabel = "\(model.title), \(model.badgeText), \(slot + 1) di \(slots), scheda \(card + 1) di \(cards.count)"
    }
}

private final class DeckCardShellView: UIView {
    private let clipView = UIView()
    private let preview = DeckNeighborPreviewView()
    let liveContainer = UIView()
    private let snapshot = UIImageView()
    private let cover = UIView()
    let header = DeckCardHeader()
    let dim = UIView()
    private(set) var representedKey: PanoramicaCardKey?
    private(set) var isRevealed = false
    var revealTask: Task<Void, Never>?

    override init(frame: CGRect) {
        super.init(frame: frame)
        isHidden = true
        layer.shadowColor = UIColor.black.cgColor
        layer.shadowOpacity = 0.24
        layer.shadowRadius = 14
        layer.shadowOffset = CGSize(width: 0, height: 7)
        clipView.backgroundColor = UIColor(Color.canvas)
        clipView.layer.cornerCurve = .continuous
        clipView.clipsToBounds = true
        addSubview(clipView)
        clipView.addSubview(liveContainer)
        clipView.addSubview(cover)
        cover.addSubview(preview)
        cover.addSubview(snapshot)
        snapshot.contentMode = .scaleAspectFill
        dim.backgroundColor = .black
        dim.isUserInteractionEnabled = false
        clipView.addSubview(dim)
        addSubview(header)
        setCornerRadius(PanoramicaLiftCurve.cornerRadiusAtRest)
        updateBorderColor()
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (self: DeckCardShellView, _) in
            self.updateBorderColor()
        }
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func layoutSubviews() {
        super.layoutSubviews()
        for element in [clipView, liveContainer, cover, preview, snapshot, dim] {
            element.frame = bounds
        }
        let width = min(320, bounds.width * 0.77)
        header.frame = CGRect(x: bounds.midX - width / 2, y: -62, width: width, height: 54)
        layer.shadowPath = UIBezierPath(roundedRect: bounds, cornerRadius: clipView.layer.cornerRadius).cgPath
    }

    private func updateBorderColor() {
        let dark = traitCollection.userInterfaceStyle == .dark
        clipView.layer.borderColor = (dark ? UIColor.white.withAlphaComponent(0.14) : UIColor.black.withAlphaComponent(0.08)).cgColor
    }

    func setCornerRadius(_ radius: CGFloat) {
        clipView.layer.cornerRadius = radius
        clipView.layer.borderWidth = radius > 0 ? 0.75 : 0
        layer.shadowOpacity = radius > 0 ? 0.24 : 0
        layer.shadowPath = UIBezierPath(roundedRect: bounds, cornerRadius: radius).cgPath
    }

    func reset() {
        revealTask?.cancel()
        revealTask = nil
        representedKey = nil
        isHidden = true
        isRevealed = false
        cover.layer.removeAllAnimations()
        cover.alpha = 1
        snapshot.image = nil
        liveContainer.subviews.forEach { $0.removeFromSuperview() }
    }

    func configure(key: PanoramicaCardKey, model: NeighborPreviewModel, image: UIImage?,
                   slot: Int, slots: Int, card: Int, cards: [PanoramicaCard]) {
        if representedKey != key {
            reset()
            representedKey = key
            isHidden = false
            snapshot.image = image
        }
        header.configure(model, slot: slot, slots: slots, card: card, cards: cards)
        if !isRevealed {
            preview.configure(model, chat: key.isConversation)
        }
    }

    func attach(_ liveView: UIView) {
        guard liveView.superview !== liveContainer else { return }
        liveView.frame = liveContainer.bounds
        liveView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        liveContainer.addSubview(liveView)
    }

    func reveal() {
        guard !isRevealed else { return }
        isRevealed = true
        UIView.animate(withDuration: 0.16, delay: 0, options: [.curveEaseOut, .allowUserInteraction]) {
            self.cover.alpha = 0
        } completion: { [weak self] _ in
            guard let self, self.isRevealed else { return }
            self.snapshot.image = nil
        }
    }
}

// MARK: - SwiftUI bridge

private struct PanoramicaDeckRepresentable: UIViewControllerRepresentable {
    let slots: [PanoramicaSlot]
    @Binding var activeSlotID: String?
    let hub: ComputerHub
    let router: AppRouter
    let calls: CallCoordinator
    let transition: PanoramicaTransitionController?
    let dockHeight: CGFloat
    let onEnterChat: (ChatRef) -> Void
    let onCompleteAtomicDismiss: () -> Void
    let onFinishDraft: (UUID, ChatRef?) -> Void
    let onOpenMedia: (MediaSelection) -> Void
    let onOpenWidget: (String, WidgetEntry) -> Void

    func makeUIViewController(context: Context) -> PanoramicaDeckViewController {
        PanoramicaDeckViewController(input: self)
    }

    func updateUIViewController(_ controller: PanoramicaDeckViewController, context: Context) {
        controller.apply(self)
    }
}

/// Stop momentum at touch-down, before UIKit's pan threshold. Even a touch that fails
/// both recognizers (e.g. a long stationary press) must release the motion gate.
private final class DeckPanGesture: UIPanGestureRecognizer {
    var onGrab: (() -> Void)?
    var onReset: (() -> Void)?

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        onGrab?()
        super.touchesBegan(touches, with: event)
    }

    override func reset() {
        super.reset()
        onReset?()
    }
}

@MainActor
private final class PanoramicaDeckViewController: UIViewController, UIGestureRecognizerDelegate {
    private enum Axis { case vertical, horizontal }

    private struct HostedEntry {
        let controller: UIHostingController<AnyView>
        let liveState: CardLiveState
        var stamp: UInt64
    }

    private var input: PanoramicaDeckRepresentable
    private var hub: ComputerHub { input.hub }
    private var router: AppRouter { input.router }
    private var slotsByID: [String: PanoramicaSlot] = [:]
    private var deckIndex = PanoramicaDeckIndex()
    private var slotIndex = 0
    private var activeSlotID: String? { deckIndex.ids.indices.contains(slotIndex) ? deckIndex.ids[slotIndex] : nil }
    private var currentSlot: PanoramicaSlot? { activeSlotID.flatMap { slotsByID[$0] } }
    private var rememberedCardBySlot: [String: String] = [:]
    private var appliedLaunchCard = false
    private var lastRequestedSlotID: String?
    private var pendingRequestedSlotID: String?
    private var row: [PanoramicaCard] = []
    private var cardIndex = 0
    private var position: CGFloat = 0
    private var verticalOffset: CGFloat = 0
    private var windowStart: Int?
    private var horizontal = (0..<7).map { _ in DeckCardShellView() }
    private var upShell = DeckCardShellView()
    private var downShell = DeckCardShellView()
    private func shell(at index: Int) -> DeckCardShellView { horizontal[index % horizontal.count] }
    private var centerShell: DeckCardShellView { shell(at: cardIndex) }
    private var allShells: [DeckCardShellView] { horizontal + [upShell, downShell] }
    private var warmShells: [DeckCardShellView] {
        var result = [centerShell, downShell, upShell]
        for offset in [1, -1, -2] where row.indices.contains(cardIndex + offset) {
            result.append(shell(at: cardIndex + offset))
        }
        return result.filter { !$0.isHidden }
    }

    private let maxWarmHosts = 6
    private let snapshotCache = DeckSnapshotCache()
    private var hostPool: [PanoramicaCardKey: HostedEntry] = [:]
    private var hostClock: UInt64 = 0
    private var neighborWarmTask: Task<Void, Never>?
    private var idleTask: Task<Void, Never>?
    private weak var prioritizedBrowserDeck: BrowserDeckModel?
    private var lastStageSize: CGSize = .zero
    private var insets = UIEdgeInsets.zero

    private let panGesture = DeckPanGesture()
    private let tapGesture = UITapGestureRecognizer()
    private let haptic = UISelectionFeedbackGenerator()
    private let spring = PanoramicaSpring()
    private var axis: Axis?
    private var dragStart: CGFloat = 0
    private var isExpanding = false
    private var lifting = false
    private var reveal: CGFloat = 1

    init(input: PanoramicaDeckRepresentable) {
        self.input = input
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear
        view.clipsToBounds = false
        for shell in allShells { view.addSubview(shell) }
        panGesture.addTarget(self, action: #selector(handlePan(_:)))
        panGesture.delegate = self
        panGesture.maximumNumberOfTouches = 1
        panGesture.onGrab = { [weak self] in self?.spring.stop() }
        panGesture.onReset = { [weak self] in
            Task { @MainActor [weak self] in
                guard let self, self.deckIndex.isFrozen, !self.spring.isRunning,
                      self.panGesture.state == .possible else { return }
                self.settleNearest()
            }
        }
        view.addGestureRecognizer(panGesture)
        tapGesture.addTarget(self, action: #selector(handleTap(_:)))
        tapGesture.delegate = self
        tapGesture.require(toFail: panGesture)
        view.addGestureRecognizer(tapGesture)
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        guard view.bounds.width > 16, view.bounds.height > 16 else { return }
        snapshotCache.syncColorScheme(traitCollection.userInterfaceStyle)
        if lastStageSize != view.bounds.size {
            lastStageSize = view.bounds.size
            snapshotCache.clear()
            for shell in allShells { shell.bounds = view.bounds }
            if !isExpanding { layoutStage() }
            else { centerShell.center = CGPoint(x: view.bounds.midX, y: view.bounds.midY) }
        }
        updateInsets()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if let id = activeSlotID { seat(slotID: id) }
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        spring.stop()
        idleTask?.cancel()
        neighborWarmTask?.cancel()
        neighborWarmTask = nil
        for shell in allShells {
            shell.revealTask?.cancel()
            shell.revealTask = nil
        }
        prioritizedBrowserDeck?.prioritize(pageIDs: [])
        prioritizedBrowserDeck = nil
        if deckIndex.isFrozen { deckIndex.unfreeze(keeping: activeSlotID) }
        DeckMotionGate.endInteraction()
    }

    // MARK: - Freeze both axes during interaction, reconcile by identity at rest

    func apply(_ next: PanoramicaDeckRepresentable) {
        let dockChanged = input.dockHeight != next.dockHeight
        input = next
        guard !isExpanding else { return }
        let wasLifting = lifting
        lifting = next.transition?.showsLiftedRoot ?? false
        reveal = next.transition?.neighborsReveal ?? 1
        if dockChanged { updateInsets() }
        if lifting && wasLifting && !row.isEmpty {
            layoutStage()
            return
        }

        let oldID = activeSlotID
        let requested = router.panoramicaInitialChat.map { "\($0.computerID)/\($0.conversationID)" } ?? next.activeSlotID
        let ids = next.slots.map(\.id)
        deckIndex.update(ids)
        if deckIndex.isFrozen {
            if requested != lastRequestedSlotID { pendingRequestedSlotID = requested }
            return
        }
        lastRequestedSlotID = requested
        slotsByID = Dictionary(uniqueKeysWithValues: next.slots.map { ($0.id, $0) })
        if let id = [requested, oldID, ids.first].compactMap({ $0 }).first(where: ids.contains) {
            seat(slotID: id)
        }
        if wasLifting && !lifting && next.transition?.phase == .open, !row.isEmpty,
           !UIAccessibility.isReduceMotionEnabled {
            let center = shell(at: cardIndex)
            let targetAlpha = center.header.alpha
            center.header.alpha = 0
            UIView.animate(withDuration: 0.16, delay: 0, options: [.curveEaseOut, .allowUserInteraction]) {
                center.header.alpha = targetAlpha
            }
        }
    }

    private func cards(for slot: PanoramicaSlot?) -> [PanoramicaCard] {
        guard case .chat(let item) = slot else { return [.chat] }
        let session = hub.sessions.session(for: item.entry.ref)
        return PanoramicaCards.build(
            executions: session.timeline.executions,
            orchestra: session.summary.orchestra,
            browserCards: session.browserDeck.allCards
        )
    }

    private func rememberedIndex(in list: [PanoramicaCard], slotID: String) -> Int {
        list.firstIndex(where: { $0.id == rememberedCardBySlot[slotID] }) ?? 0
    }

    private func seat(slotID: String) {
        guard let index = deckIndex.ids.firstIndex(of: slotID) else { return }
        slotIndex = index
        row = cards(for: currentSlot)
        #if DEBUG
        if !appliedLaunchCard, let wanted = UserDefaults.standard.string(forKey: "ui.panoramicaCard"),
           row.contains(where: { $0.id == wanted }) {
            rememberedCardBySlot[slotID] = wanted
            appliedLaunchCard = true
        }
        #endif
        cardIndex = rememberedIndex(in: row, slotID: slotID)
        rememberedCardBySlot[slotID] = row[cardIndex].id
        position = CGFloat(cardIndex)
        verticalOffset = 0
        axis = nil
        windowStart = nil
        upperDelta = -1
        lowerDelta = 1
        configureVertical(upShell, delta: -1)
        configureVertical(downShell, delta: 1)
        refreshWindow()
        layoutStage()

        guard let key = centerShell.representedKey else { return }
        for (hostKey, entry) in hostPool { entry.liveState.isLive = hostKey == key }
        for shell in allShells {
            let active = shell === centerShell
            shell.isUserInteractionEnabled = active
            shell.accessibilityElementsHidden = !active
        }
        centerShell.liveContainer.isUserInteractionEnabled = !key.isConversation
        attachHost(to: centerShell)
        updateBrowserPriority()
        scheduleWarmup()
        scheduleIdleMaintenance(key)
        let ref = currentSlot?.chatEntry.map { item in
            if case .liveOrchestra(let child) = row[cardIndex] {
                return ChatRef(computerID: item.entry.computerID, conversationID: child.id)
            }
            return item.entry.ref
        }
        if router.panoramicaComposerRef != ref {
            Task { @MainActor [weak self] in
                guard let self, self.centerShell.representedKey == key, self.view.window != nil else { return }
                self.router.panoramicaComposerRef = ref
            }
        }
    }

    private func configureVertical(_ shell: DeckCardShellView, delta: Int) {
        let index = slotIndex + delta
        guard deckIndex.ids.indices.contains(index) else { shell.reset(); return }
        let id = deckIndex.ids[index]
        let list = cards(for: slotsByID[id])
        configure(shell, slot: index, card: rememberedIndex(in: list, slotID: id), cards: list)
    }

    /// Ring-buffer indices preserve the same shell and host through a multi-card scrub.
    /// Only a new leading/trailing edge needs work when the integral index changes.
    private func refreshWindow() {
        guard !row.isEmpty else { return }
        let lower = max(0, Int(floor(position)) - 3)
        guard windowStart != lower else { return }
        let refresh = windowStart == nil
        windowStart = lower
        let upper = min(row.count, lower + horizontal.count)
        for i in lower..<upper {
            let shell = shell(at: i)
            if refresh || shell.representedKey?.cardID != row[i].id {
                configure(shell, slot: slotIndex, card: i, cards: row)
            }
        }
        if upper - lower < horizontal.count {
            for i in upper..<(lower + horizontal.count) { shell(at: i).reset() }
        }
    }

    private func configure(_ shell: DeckCardShellView, slot: Int, card: Int, cards list: [PanoramicaCard]) {
        let key = PanoramicaCardKey(slotID: deckIndex.ids[slot], cardID: list[card].id)
        let model = previewModel(for: key, card: list[card])
        shell.configure(key: key, model: model, image: snapshotCache.image(for: key),
                        slot: slot, slots: deckIndex.ids.count, card: card, cards: list)
        if let entry = hostPool[key], !deckIndex.isFrozen {
            shell.attach(entry.controller.view)
            scheduleReveal(shell, key: key)
        }
    }

    // MARK: - Bounded live hosts and painted snapshots

    /// A transformed hosting controller would otherwise recompute safe areas from its
    /// position on every frame. Feed it the real window insets in unscaled coordinates.
    private func updateInsets() {
        guard let window = viewIfLoaded?.window else { return }
        insets = window.safeAreaInsets
        for (key, entry) in hostPool {
            let area = safeArea(for: key)
            if entry.liveState.safeArea != area { entry.liveState.safeArea = area }
        }
    }

    private func safeArea(for key: PanoramicaCardKey) -> EdgeInsets {
        EdgeInsets(top: insets.top, leading: insets.left,
                   bottom: insets.bottom + (key.isConversation ? input.dockHeight : 0), trailing: insets.right)
    }

    private func attachHost(to shell: DeckCardShellView) {
        guard let key = shell.representedKey else { return }
        hostClock &+= 1
        if hostPool[key] == nil {
            let state = CardLiveState()
            state.isLive = shell === centerShell
            state.safeArea = safeArea(for: key)
            let root = PanoramicaHostedCardView(
                key: key,
                liveState: state,
                draft: hub.panoramicaDrafts.first { $0.slot.id == key.slotID },
                onReady: { [weak self] in
                    guard let self, let shell = self.allShells.first(where: { $0.representedKey == key }) else { return }
                    self.scheduleReveal(shell, key: key)
                },
                onSelectHorizontalCard: { [weak self] id in self?.jumpToHorizontalCard(id) },
                onEnterChat: { [weak self] ref in self?.animateExpandAndEnter(ref) },
                onFinishDraft: input.onFinishDraft,
                onOpenMedia: input.onOpenMedia,
                onOpenWidget: input.onOpenWidget
            )
            .environment(hub)
            .environment(router)
            .environment(input.calls)
            let controller = UIHostingController(rootView: AnyView(root))
            controller.safeAreaRegions = [.keyboard]
            controller.view.backgroundColor = UIColor(Color.canvas)
            addChild(controller)
            hostPool[key] = HostedEntry(controller: controller, liveState: state, stamp: hostClock)
            shell.attach(controller.view)
            controller.didMove(toParent: self)
            evictExcessHosts()
        } else if let entry = hostPool[key] {
            hostPool[key]?.stamp = hostClock
            shell.attach(entry.controller.view)
        }
        scheduleReveal(shell, key: key)
    }

    private func evictExcessHosts() {
        let protected = Set(warmShells.compactMap(\.representedKey))
        while hostPool.count > maxWarmHosts {
            guard let victim = hostPool.filter({ !protected.contains($0.key) })
                .min(by: { $0.value.stamp < $1.value.stamp }) else { return }
            hostPool.removeValue(forKey: victim.key)
            victim.value.controller.willMove(toParent: nil)
            victim.value.controller.view.removeFromSuperview()
            victim.value.controller.removeFromParent()
            if let shell = horizontal.first(where: { $0.representedKey == victim.key }),
               let index = row.firstIndex(where: { $0.id == victim.key.cardID }) {
                shell.reset()
                configure(shell, slot: slotIndex, card: index, cards: row)
            }
        }
    }

    private func scheduleWarmup() {
        guard neighborWarmTask == nil, viewIfLoaded?.window != nil,
              warmShells.contains(where: { shell in
                  shell.representedKey.map { hostPool[$0] == nil } ?? false
              }) else { return }
        neighborWarmTask = Task { @MainActor [weak self] in
            for index in 1..<(self?.maxWarmHosts ?? 1) {
                try? await Task.sleep(for: .milliseconds(38))
                guard let self, !Task.isCancelled, !self.deckIndex.isFrozen, !self.isExpanding else { return }
                let targets = self.warmShells
                guard targets.indices.contains(index) else { break }
                self.attachHost(to: targets[index])
            }
            self?.neighborWarmTask = nil
        }
    }

    private func scheduleReveal(_ shell: DeckCardShellView, key: PanoramicaCardKey) {
        guard !shell.isRevealed, shell.revealTask == nil, !deckIndex.isFrozen,
              hostPool[key]?.liveState.ready == true else { return }
        shell.revealTask = Task { @MainActor [weak self, weak shell] in
            // The SwiftUI load observation fires before its first draw. Leave the cover
            // in place across layout and the next display transaction, including re-use.
            try? await Task.sleep(for: .milliseconds(45))
            guard !Task.isCancelled, let self, let shell, shell.representedKey == key else { return }
            shell.revealTask = nil
            guard !self.deckIndex.isFrozen, let entry = self.hostPool[key], entry.liveState.ready,
                  entry.controller.view.superview === shell.liveContainer, shell.window != nil,
                  shell.bounds.width > 16 else { return }
            entry.controller.view.layoutIfNeeded()
            shell.reveal()
            try? await Task.sleep(for: .milliseconds(200))
            guard !Task.isCancelled, shell.representedKey == key else { return }
            self.capture(shell)
        }
    }

    private func capture(_ shell: DeckCardShellView) {
        guard !deckIndex.isFrozen, !isExpanding, !lifting, shell.isRevealed, shell.alpha > 0.01,
              let key = shell.representedKey, let host = hostPool[key], host.liveState.ready,
              host.controller.view.superview === shell.liveContainer,
              let image = snapshotCache.capture(view: host.controller.view) else { return }
        snapshotCache.store(image, for: key)
    }

    private func scheduleIdleMaintenance(_ key: PanoramicaCardKey) {
        idleTask?.cancel()
        idleTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(320))
            guard let self, !Task.isCancelled, !self.deckIndex.isFrozen, !self.isExpanding,
                  self.centerShell.representedKey == key else { return }
            if case .chat(let item) = self.currentSlot, let computer = self.hub.computer(item.entry.computerID) {
                let session = self.hub.sessions.session(for: item.entry.ref)
                if key.cardID == PanoramicaCard.summary.id {
                    let chat = computer.conversation(item.entry.conversation.id) ?? item.entry.conversation
                    session.summary.warmIfNeeded(computer: computer, chat: chat)
                }
                self.hub.sessions.warmLiveChildren(of: session, on: computer)
            }
            self.capture(self.centerShell)
        }
    }

    private func updateBrowserPriority() {
        let deck = currentSlot?.chatEntry.map { hub.sessions.session(for: $0.entry.ref).browserDeck }
        if prioritizedBrowserDeck !== deck {
            prioritizedBrowserDeck?.prioritize(pageIDs: [])
            prioritizedBrowserDeck = deck
        }
        let pageIDs = [cardIndex, cardIndex - 1, cardIndex + 1].compactMap { index -> String? in
            guard row.indices.contains(index), case .liveBrowser(let card) = row[index] else { return nil }
            return card.pageId
        }
        deck?.prioritize(pageIDs: pageIDs)
    }

    private func previewModel(for key: PanoramicaCardKey, card: PanoramicaCard) -> NeighborPreviewModel {
        guard case .chat(let item) = slotsByID[key.slotID] else {
            let draft = hub.panoramicaDrafts.first { $0.slot.id == key.slotID }?.composer
            return NeighborPreviewModel(title: "Nuova chat", subtitle: draft?.cwd.map { URL(fileURLWithPath: $0).lastPathComponent } ?? "",
                                        badgeText: "Bozza", badgeColor: .systemBlue, symbolName: "plus.bubble",
                                        excerpt: String((draft?.text ?? "").prefix(180)))
        }
        let chat = item.entry.conversation
        let name = chat.bot.flatMap { $0.name.isEmpty ? nil : $0.name } ?? chat.displayTitle
        let symbol: String
        var title = card.title
        var subtitle = name
        var excerpt = ""
        var status = card.isLive ? "In corso" : card.title
        var color = card.isLive ? UIColor.systemGreen : UIColor.systemBlue
        switch card {
        case .chat:
            title = name
            subtitle = item.entry.computerName
            status = item.bucket.label
            symbol = chat.isBotLike ? "sparkles" : "bubble.left.and.text.bubble.right"
            if item.bucket == .running { color = .systemGreen }
            if item.bucket == .attention { color = UIColor(Color.amber) }
            excerpt = Self.lastMessageExcerpt(from: hub.sessions.session(for: item.entry.ref).timeline.rows) ?? ""
        case .summary:
            symbol = "list.bullet.rectangle"
            status = "Ambiente"
            excerpt = "Piano, file modificati, server attivi, agenti e schermate di questa chat."
        case .agents:
            symbol = "point.3.connected.trianglepath.dotted"
            status = "Orchestra"
            excerpt = "Chat avviate e subagenti collegati a questa conversazione."
        case .liveOrchestra(let child):
            symbol = "arrow.triangle.branch"
            let ref = ChatRef(computerID: item.entry.computerID, conversationID: child.id)
            excerpt = Self.lastMessageExcerpt(from: hub.sessions.session(for: ref).timeline.rows) ?? child.displayTitle
        case .liveSubagent:
            symbol = "cpu"
        case .liveBrowser(let page):
            symbol = "globe"
            excerpt = page.url
        }
        if card.needsAttention {
            color = UIColor(Color.amber)
            status = PanoramicaEntry.Bucket.attention.label
        }
        return NeighborPreviewModel(title: title, subtitle: subtitle, badgeText: status,
                                    badgeColor: color, symbolName: symbol, excerpt: excerpt)
    }

    private static func lastMessageExcerpt(from rows: [TimelineRow]) -> String? {
        for row in rows.reversed() {
            switch row {
            case .assistant(let item), .user(let item):
                let trimmed = item.text.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty { return String(trimmed.prefix(220)) }
            default:
                continue
            }
        }
        return nil
    }

    // MARK: - Fractional two-axis layout

    private var cardSize: CGSize {
        let scale = PanoramicaVerticalLayout.focusScale
        return CGSize(width: view.bounds.width * scale, height: view.bounds.height * scale)
    }

    private var spanX: CGFloat { PanoramicaShingleLayout.span(cardSize: cardSize) }
    private var spanY: CGFloat { PanoramicaVerticalLayout.span(stageSize: view.bounds.size) }
    private var upperDelta = -1
    private var lowerDelta = 1

    private func layoutStage() {
        guard !row.isEmpty, view.bounds.width > 16, view.bounds.height > 16 else { return }
        refreshWindow()
        let size = view.bounds.size
        let vertical = PanoramicaVerticalLayout.transform(deltaY: verticalOffset, stageSize: size)
        let lower = windowStart ?? 0
        let sideVisibility = max(0, 1 - abs(verticalOffset) * 2.8)
        for i in lower..<min(row.count, lower + horizontal.count) {
            let item = shell(at: i)
            let x = PanoramicaShingleLayout.transform(delta: CGFloat(i) - position, stageSize: size, cardSize: cardSize)
            let scale = x.scale * vertical.scale / PanoramicaVerticalLayout.focusScale
            item.center = CGPoint(x: view.bounds.midX + x.offsetX, y: vertical.centerY + x.offsetY)
            item.transform = CGAffineTransform(scaleX: scale, y: scale)
            item.layer.zPosition = 10 + x.zIndex
            item.dim.alpha = max(x.dimAlpha, vertical.dimAlpha)
            item.header.alpha = x.headerOpacity * sideVisibility
            item.alpha = x.opacity * vertical.opacity * (i == cardIndex ? (lifting ? 0 : 1) : reveal * sideVisibility)
        }
        // Once an adjacent slot is completely off screen, recycle it for the far edge
        // of the incoming slot, so the bottom peek doesn't pop in after settling.
        let upper = verticalOffset < -0.5 ? 2 : -1
        let lowerSlot = verticalOffset > 0.5 ? -2 : 1
        if upperDelta != upper {
            upperDelta = upper
            configureVertical(upShell, delta: upper)
        }
        if lowerDelta != lowerSlot {
            lowerDelta = lowerSlot
            configureVertical(downShell, delta: lowerSlot)
        }
        for (shell, delta) in [(upShell, upperDelta), (downShell, lowerDelta)] where !shell.isHidden {
            let distance = CGFloat(delta) + verticalOffset
            let y = PanoramicaVerticalLayout.transform(deltaY: distance, stageSize: size)
            shell.layer.zPosition = 0
            shell.center = CGPoint(x: view.bounds.midX, y: y.centerY)
            shell.transform = CGAffineTransform(scaleX: y.scale, y: y.scale)
            shell.alpha = y.opacity * reveal
            shell.dim.alpha = y.dimAlpha
            shell.header.alpha = max(0, 1 - abs(distance) * 2.8)
        }
    }

    // MARK: - Drag, interruptible momentum and selection

    private func freeze(_ direction: Axis) {
        spring.stop()
        axis = direction
        if !deckIndex.isFrozen {
            idleTask?.cancel()
            neighborWarmTask?.cancel()
            neighborWarmTask = nil
            DeckMotionGate.beginInteraction()
            deckIndex.freeze()
            if let key = centerShell.representedKey { hostPool[key]?.liveState.isLive = false }
            centerShell.liveContainer.isUserInteractionEnabled = false
            haptic.prepare()
        }
        dragStart = direction == .horizontal ? position : verticalOffset
    }

    private func resisted(_ value: CGFloat, lower: CGFloat, upper: CGFloat, span: CGFloat) -> CGFloat {
        let edge = min(upper, max(lower, value))
        return edge + PanoramicaPhysics.rubberBand((value - edge) * span, limit: 90) / span
    }

    @objc private func handlePan(_ pan: UIPanGestureRecognizer) {
        guard !isExpanding, !row.isEmpty else { return }
        let t = pan.translation(in: view)
        let velocity = pan.velocity(in: view)
        switch pan.state {
        case .began, .changed:
            if pan.state == .began {
                let direction: Axis = abs(velocity.x) > abs(velocity.y) ? .horizontal : .vertical
                freeze(axis ?? direction)
            }
            if axis == .horizontal {
                position = resisted(dragStart - t.x / spanX, lower: 0, upper: CGFloat(row.count - 1), span: spanX)
            } else {
                verticalOffset = resisted(dragStart + t.y / spanY,
                                          lower: slotIndex + 1 < deckIndex.ids.count ? -1 : 0,
                                          upper: slotIndex > 0 ? 1 : 0, span: spanY)
            }
            layoutStage()
        case .ended:
            if axis == .horizontal {
                let target = PanoramicaShingleLayout.targetIndex(
                    current: position, velocityX: velocity.x, cardSpan: spanX, count: row.count
                )
                settle(.horizontal, target: target, velocity: -velocity.x / spanX)
            } else {
                let step = PanoramicaPhysics.pageStep(offset: verticalOffset * spanY, velocity: velocity.y,
                                                     pageSpan: spanY, currentIndex: slotIndex, count: deckIndex.ids.count)
                settle(.vertical, target: slotIndex + step, velocity: velocity.y / spanY)
            }
        case .failed, .cancelled:
            settleNearest()
        default:
            break
        }
    }

    private func settleNearest() {
        if axis == .horizontal {
            let target = PanoramicaShingleLayout.targetIndex(current: position, velocityX: 0, cardSpan: spanX, count: row.count)
            settle(.horizontal, target: target)
        } else if axis == .vertical {
            let target = min(deckIndex.ids.count - 1, max(0, slotIndex - Int(verticalOffset.rounded())))
            settle(.vertical, target: target)
        }
    }

    private func jumpToHorizontalCard(_ id: String) {
        guard !deckIndex.isFrozen, !isExpanding, let index = row.firstIndex(where: { $0.id == id }),
              index != cardIndex else { return }
        settle(.horizontal, target: index)
    }

    private func settle(_ direction: Axis, target: Int, velocity: CGFloat = 0) {
        freeze(direction)
        let start = direction == .horizontal ? position : verticalOffset
        let end = direction == .horizontal ? CGFloat(target) : CGFloat(slotIndex - target)
        let frequency = max(10, 23 / sqrt(max(1, abs(end - start))))
        spring.start(from: start, to: end, velocity: velocity, frequency: frequency) { [weak self] value in
            guard let self else { return }
            if direction == .horizontal { self.position = value }
            else { self.verticalOffset = value }
            self.layoutStage()
        } completion: { [weak self] in
            self?.finishMotion(direction, target: target)
        }
    }

    private func finishMotion(_ direction: Axis, target: Int) {
        guard let oldID = activeSlotID else { return }
        var selected = oldID
        if direction == .horizontal {
            rememberedCardBySlot[oldID] = row[target].id
            if target != cardIndex { haptic.selectionChanged() }
        } else if target != slotIndex {
            selected = deckIndex.ids[target]
            // Keep the exact host and presented pixels of the arriving vertical slot.
            let newIndex = rememberedIndex(in: cards(for: slotsByID[selected]), slotID: selected)
            let index = newIndex % horizontal.count
            let leaving = centerShell
            let arriving = target > slotIndex ? downShell : upShell
            let farEdge = target > slotIndex ? upShell : downShell
            horizontal[cardIndex % horizontal.count] = horizontal[index]
            horizontal[index] = arriving
            upShell = target > slotIndex ? leaving : farEdge
            downShell = target > slotIndex ? farEdge : leaving
            haptic.selectionChanged()
        }

        let id = deckIndex.unfreeze(keeping: pendingRequestedSlotID ?? selected)
        pendingRequestedSlotID = nil
        DeckMotionGate.endInteraction()
        guard let id else { return }
        slotsByID = Dictionary(uniqueKeysWithValues: input.slots.map { ($0.id, $0) })
        lastRequestedSlotID = id
        if input.activeSlotID != id { input.activeSlotID = id }
        seat(slotID: id)
        if direction == .vertical, id != oldID, !UIAccessibility.isReduceMotionEnabled {
            let sides = horizontal.filter { $0 !== centerShell && $0.alpha > 0 }
            let alphas = sides.map(\.alpha)
            for shell in sides { shell.alpha = 0 }
            UIView.animate(withDuration: 0.13, delay: 0, options: [.allowUserInteraction, .curveEaseOut]) {
                for (shell, alpha) in zip(sides, alphas) { shell.alpha = alpha }
            }
        }
    }

    private func tappedShell(_ point: CGPoint) -> DeckCardShellView? {
        allShells.filter { shell in
            guard !shell.isHidden, shell.alpha > 0.02 else { return false }
            let local = shell.convert(point, from: view)
            return shell.bounds.contains(local) || (shell.header.alpha > 0.1 && shell.header.frame.contains(local))
        }.max { $0.layer.zPosition < $1.layer.zPosition }
    }

    @objc private func handleTap(_ tap: UITapGestureRecognizer) {
        guard !isExpanding, !spring.isRunning else { return }
        guard let shell = tappedShell(tap.location(in: view)), let key = shell.representedKey else {
            settleNearest()
            return
        }
        if shell === upShell || shell === downShell {
            if axis == .horizontal { settleNearest(); return }
            let delta = shell === upShell ? upperDelta : lowerDelta
            settle(.vertical, target: slotIndex + delta.signum())
        } else if let index = row.firstIndex(where: { $0.id == key.cardID }) {
            if axis == .vertical { settleNearest(); return }
            if index != cardIndex || deckIndex.isFrozen {
                settle(.horizontal, target: index)
            } else if let ref = key.conversationRef {
                animateExpandAndEnter(ref)
            }
        }
    }

    private func animateExpandAndEnter(_ ref: ChatRef) {
        guard !isExpanding, !deckIndex.isFrozen else { return }
        isExpanding = true
        let presentationID = router.panoramicaPresentationID
        idleTask?.cancel()
        neighborWarmTask?.cancel()
        input.transition?.beginExpansion(to: ref)
        input.onEnterChat(ref)
        DeckMotionGate.beginInteraction()
        let center = centerShell
        let others = allShells.filter { $0 !== center }
        center.layer.zPosition = 100
        let animator = UIViewPropertyAnimator(duration: 0, timingParameters: UISpringTimingParameters(
            mass: 1, stiffness: 520, damping: 45, initialVelocity: .zero
        ))
        animator.addAnimations { [weak self] in
            guard let self else { return }
            center.center = CGPoint(x: self.view.bounds.midX, y: self.view.bounds.midY)
            center.transform = .identity
            center.alpha = 1
            center.setCornerRadius(0)
            center.header.alpha = 0
            center.dim.alpha = 0
            for shell in others { shell.alpha = 0 }
        }
        animator.addCompletion { [weak self] position in
            guard let self else { return }
            DeckMotionGate.endInteraction()
            guard position == .end, self.router.showingPanoramica,
                  self.router.panoramicaPresentationID == presentationID else { return }
            var transaction = Transaction(animation: nil)
            transaction.disablesAnimations = true
            withTransaction(transaction) {
                self.input.transition?.finishAtomicDismiss()
                self.input.onCompleteAtomicDismiss()
            }
        }
        if UIAccessibility.isReduceMotionEnabled {
            animator.startAnimation()
            animator.stopAnimation(false)
            animator.finishAnimation(at: .end)
        } else {
            animator.startAnimation()
        }
    }

    // MARK: - Leave inner scrolling and composer controls available on non-chat cards

    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        guard !isExpanding, !lifting, !row.isEmpty else { return false }
        let pt = gestureRecognizer.location(in: view)
        guard tappedShell(pt) === centerShell, centerShell.liveContainer.isUserInteractionEnabled else { return true }
        if gestureRecognizer === tapGesture { return false }
        let velocity = panGesture.velocity(in: view)
        if abs(velocity.x) > abs(velocity.y) { return true }
        if let scroll = findScrollView(at: pt) {
            let top = -scroll.adjustedContentInset.top
            let bottom = max(top, scroll.contentSize.height - scroll.bounds.height + scroll.adjustedContentInset.bottom)
            return velocity.y > 0 ? scroll.contentOffset.y <= top + 1 : scroll.contentOffset.y >= bottom - 1
        }
        return true
    }

    private func findScrollView(at pointInSelf: CGPoint) -> UIScrollView? {
        guard let hit = view.hitTest(pointInSelf, with: nil) else { return nil }
        var cursor: UIView? = hit
        while let current = cursor, current !== view {
            if let sv = current as? UIScrollView, sv.isScrollEnabled {
                return sv
            }
            cursor = current.superview
        }
        return nil
    }
}
