import CoreGraphics
import Foundation
import Observation

/// Live Picture-in-Picture browser deck for an open conversation and its Orchestra child chats.
/// Mirrors Desktop's `PipDeck` (`apps/renderer/src/pip/deck.ts` & `apps/shell/src/deck.rs`).
@MainActor
@Observable
public final class BrowserDeckModel {
    public let conversationID: String

    /// All open browser pages in this chat's tree, ordered with the front card at index 0.
    public private(set) var allCards: [PipCardEntry] = []
    /// Up to five visible cards fanned in the deck (`PipDeckLayout.maxVisible`).
    public private(set) var cards: [PipCardEntry] = []
    /// Count of pages left out of the five visible fanned cards (`+N` badge on back card).
    public private(set) var more: Int = 0
    /// Latest encoded image bytes (JPEG/PNG) per `pageId`.
    public private(set) var frames: [String: Data] = [:]
    /// Latest live agent pointer coordinates in CSS pixels per `pageId`.
    public private(set) var cursors: [String: BrowserPoint] = [:]
    /// Latest frame CSS viewport dimensions per `pageId` (used to map cursor onto the card).
    public private(set) var frameCSS: [String: BrowserDimensions] = [:]
    /// Which corner the floating deck currently rests in.
    public var corner: PipCorner = .topRight
    /// Temporarily hidden by the person for this chat (restorable with one tap).
    public var hidden: Bool = false
    /// Whether the front screen is open in the full live viewer sheet.
    public var expanded: Bool = false {
        didSet {
            if expanded != oldValue { updateFrontStreamSize() }
        }
    }
    /// Non-empty when the Mac's «Browser da altri Computer» switch is off.
    public private(set) var accessOffNote: String?

    @ObservationIgnored private var order: [String] = []
    @ObservationIgnored private var activeTimestamps: [String: Double] = [:]
    @ObservationIgnored private var streams: [String: ActiveStream] = [:]
    @ObservationIgnored private weak var computer: Computer?
    @ObservationIgnored private var pollTask: Task<Void, Never>?
    @ObservationIgnored private var demoCursorTask: Task<Void, Never>?
    @ObservationIgnored private var prioritizedPageIDs: [String] = []

    private struct ActiveStream {
        var pageLife: Int
        var stream: BrowserPageStream
        var task: Task<Void, Never>
        var highRes: Bool
    }

    /// Maximum simultaneous live picture streams (Mac host allows up to 4 per paired device).
    private static let maxLiveStreams = 3

    public init(conversationID: String) {
        self.conversationID = conversationID
    }

    public var frontCard: PipCardEntry? { cards.first }
    public var isVisible: Bool { !hidden && !cards.isEmpty }

    public func start(on computer: Computer, executions: [ExecutionSummary]) {
        self.computer = computer
        if computer.kind == .preview {
            loadDemo(executions: executions)
            return
        }
        sync(computer: computer, executions: executions)
        guard pollTask == nil else { return }
        let chatID = conversationID
        pollTask = Task { [weak self, weak computer] in
            guard let self, let computer else { return }
            let tree = PipDeckLayout.chatTree(front: chatID, conversations: computer.conversations, executions: executions)
            await computer.refreshBrowser(conversationIDs: Array(tree.ids))
            self.sync(computer: computer, executions: executions)
        }
    }

    public func stop() {
        pollTask?.cancel()
        pollTask = nil
        demoCursorTask?.cancel()
        demoCursorTask = nil
        for (_, active) in streams {
            active.task.cancel()
            active.stream.close()
        }
        streams.removeAll()
    }

    /// Recomputes deck cards from `computer.browserPages` and reconciles live streams.
    public func sync(computer: Computer, executions: [ExecutionSummary]) {
        self.computer = computer
        if computer.kind == .preview {
            if allCards.isEmpty { loadDemo(executions: executions) }
            return
        }
        if let access = computer.browserAccess, !access.allowed {
            let note = access.setOn.isEmpty ? "Attiva «Browser da altri Computer» sul Mac" : access.setOn
            if accessOffNote != note { accessOffNote = note }
            apply(entries: [], live: false)
            return
        }
        if accessOffNote != nil { accessOffNote = nil }
        let tree = PipDeckLayout.chatTree(front: conversationID, conversations: computer.conversations, executions: executions)
        let now = Date().timeIntervalSince1970 * 1000
        let relevant = computer.browserPages.values.filter { !$0.isClosed && tree.ids.contains($0.conversationId) }
        var entries: [PipCardEntry] = []
        for page in relevant {
            if activeTimestamps[page.pageId] == nil { activeTimestamps[page.pageId] = now }
            let owner = page.conversationId == conversationID ? nil : tree.labels[page.conversationId]
            entries.append(
                PipCardEntry(
                    pageId: page.pageId,
                    pageLife: page.pageLife,
                    conversationId: page.conversationId,
                    title: page.displayTitle,
                    url: page.url,
                    ownerTitle: owner?.title,
                    ownerProvider: owner?.provider,
                    width: page.viewport.width,
                    height: page.viewport.height,
                    activeAt: activeTimestamps[page.pageId] ?? now,
                    agentWaiting: page.agentWaiting,
                    loading: page.loading
                )
            )
        }
        apply(entries: entries, live: true)
    }

    public func prioritize(pageID: String?) {
        prioritize(pageIDs: pageID.map { [$0] } ?? [])
    }

    /// The centered browser gets the first stream, followed by its visible neighbors.
    public func prioritize(pageIDs: [String]) {
        guard prioritizedPageIDs != pageIDs else { return }
        prioritizedPageIDs = pageIDs
        reconcileStreams()
    }

    /// Brings a tapped screen to the front of the deck (matching `PipCards.promote`).
    public func promote(_ pageID: String) {
        guard let idx = order.firstIndex(of: pageID) else { return }
        if idx != 0 {
            order.remove(at: idx)
            order.insert(pageID, at: 0)
            activeTimestamps[pageID] = Date().timeIntervalSince1970 * 1000
            rebuildLists()
            reconcileStreams()
        }
    }

    /// Cycles the front screen to the back so the next screen comes forward.
    public func cycleNext() {
        guard order.count > 1 else { return }
        let first = order.removeFirst()
        order.append(first)
        if let nextFront = order.first {
            activeTimestamps[nextFront] = Date().timeIntervalSince1970 * 1000
        }
        rebuildLists()
        reconcileStreams()
    }

    public func hideForChat() {
        hidden = true
        expanded = false
    }

    public func restore() {
        hidden = false
        reconcileStreams()
    }

    /// Triggers an immediate on-demand refresh of the Mac's open browser tabs.
    public func refresh(executions: [ExecutionSummary]) async {
        guard let computer, computer.kind != .preview else { return }
        let tree = PipDeckLayout.chatTree(front: conversationID, conversations: computer.conversations, executions: executions)
        await computer.refreshBrowser(conversationIDs: Array(tree.ids))
        sync(computer: computer, executions: executions)
    }

    // MARK: - Internal Ordering & Streaming

    private func apply(entries: [PipCardEntry], live: Bool) {
        let byID = Dictionary(uniqueKeysWithValues: entries.map { ($0.id, $0) })
        // Keep existing order for surviving pages; append newly discovered pages at the back.
        order = order.filter { byID[$0] != nil }
        let existing = Set(order)
        let incoming = entries
            .filter { !existing.contains($0.id) }
            .sorted { a, b in
                let aOwn = a.conversationId == conversationID ? 0 : 1
                let bOwn = b.conversationId == conversationID ? 0 : 1
                if aOwn != bOwn { return aOwn < bOwn }
                return a.pageId < b.pageId
            }
        order.append(contentsOf: incoming.map(\.id))

        // Drop cached frames/cursors only when a page actually closed (avoid spurious Observation writes).
        let alive = Set(order)
        if frames.keys.contains(where: { !alive.contains($0) }) {
            frames = frames.filter { alive.contains($0.key) }
        }
        if cursors.keys.contains(where: { !alive.contains($0) }) {
            cursors = cursors.filter { alive.contains($0.key) }
        }
        if frameCSS.keys.contains(where: { !alive.contains($0) }) {
            frameCSS = frameCSS.filter { alive.contains($0.key) }
        }
        if activeTimestamps.keys.contains(where: { !alive.contains($0) }) {
            activeTimestamps = activeTimestamps.filter { alive.contains($0.key) }
        }

        let nextAll = order.compactMap { byID[$0] }
        if allCards != nextAll { allCards = nextAll }
        let capped = PipDeckLayout.deckCards(nextAll, frontConversationID: conversationID)
        if cards != capped.shown { cards = capped.shown }
        if more != capped.more { more = capped.more }
        if capped.shown.isEmpty, expanded { expanded = false }

        if live { reconcileStreams() }
    }

    private func rebuildLists() {
        let byID = Dictionary(uniqueKeysWithValues: allCards.map { ($0.id, $0) })
        let nextAll = order.compactMap { byID[$0] }
        if allCards != nextAll { allCards = nextAll }
        let capped = PipDeckLayout.deckCards(nextAll, frontConversationID: conversationID)
        if cards != capped.shown { cards = capped.shown }
        if more != capped.more { more = capped.more }
    }

    private func streamDimensions(for card: PipCardEntry, highRes: Bool) -> (width: Int, height: Int) {
        let longest: Double = highRes ? (expanded ? 1280 : 720) : 420
        let ratio = longest / max(card.width, card.height, 1)
        let w = max(64, Int(round(card.width * ratio)))
        let h = max(64, Int(round(card.height * ratio)))
        return (w, h)
    }

    private func updateFrontStreamSize() {
        guard let front = frontCard, let active = streams[front.id] else { return }
        let size = streamDimensions(for: front, highRes: true)
        active.stream.sendSize(width: size.width, height: size.height)
    }

    private func reconcileStreams() {
        guard let computer, computer.kind != .preview, let client = computer.client else { return }
        let wantedCards: [PipCardEntry] = {
            if hidden && prioritizedPageIDs.isEmpty { return [] }
            var list: [PipCardEntry] = []
            for id in prioritizedPageIDs where !list.contains(where: { $0.id == id }) {
                guard list.count < Self.maxLiveStreams else { break }
                if let card = allCards.first(where: { $0.id == id }) { list.append(card) }
            }
            if !hidden {
                for card in cards where !list.contains(where: { $0.id == card.id }) {
                    guard list.count < Self.maxLiveStreams else { break }
                    list.append(card)
                }
            }
            return list
        }()

        // Stop streams no longer needed or whose pageLife changed.
        for (pageID, active) in streams {
            let matching = wantedCards.first { $0.id == pageID }
            if matching == nil || matching?.pageLife != active.pageLife {
                active.task.cancel()
                active.stream.close()
                streams.removeValue(forKey: pageID)
            }
        }

        // Open missing streams; upgrade/downgrade front resolution on existing streams.
        for (idx, card) in wantedCards.enumerated() {
            let highRes = idx == 0
            if var existing = streams[card.id] {
                if existing.highRes != highRes {
                    existing.highRes = highRes
                    let size = streamDimensions(for: card, highRes: highRes)
                    existing.stream.sendSize(width: size.width, height: size.height)
                    streams[card.id] = existing
                }
                continue
            }
            startStream(for: card, client: client, highRes: highRes)
        }
    }

    private func startStream(for card: PipCardEntry, client: CoreClient, highRes: Bool) {
        let pageStream = BrowserPageStream()
        let pageID = card.pageId
        let pageLife = card.pageLife
        let dims = streamDimensions(for: card, highRes: highRes)
        let open = BrowserPageOpen(
            conversationId: card.conversationId,
            pageId: pageID,
            pageLife: pageLife,
            width: dims.width,
            height: dims.height
        )
        let task = Task { [weak self] in
            var retrySeconds: UInt64 = 1
            while !Task.isCancelled {
                let events = pageStream.open(client: client, open: open)
                var endedPermanently = false
                for await event in events {
                    guard let self, !Task.isCancelled else { return }
                    switch event {
                    case .frame(let header, let jpeg):
                        retrySeconds = 1
                        self.frames[pageID] = jpeg
                        self.frameCSS[pageID] = header.css
                        if let cursor = header.cursor {
                            self.cursors[pageID] = cursor
                        } else {
                            self.cursors.removeValue(forKey: pageID)
                        }
                        self.activeTimestamps[pageID] = Date().timeIntervalSince1970 * 1000
                    case .ended(let reason):
                        if reason == "closed" || reason == "gone" || reason == "off" {
                            endedPermanently = true
                        }
                    case .failed(let code):
                        if code == "off" || code == "gone" || code == "unavailable" {
                            endedPermanently = true
                        }
                    }
                }
                if endedPermanently || Task.isCancelled { break }
                try? await Task.sleep(for: .seconds(retrySeconds))
                retrySeconds = min(retrySeconds * 2, 8)
            }
        }
        streams[pageID] = ActiveStream(pageLife: pageLife, stream: pageStream, task: task, highRes: highRes)
    }

    // MARK: - Demo Mode

    private func loadDemo(executions: [ExecutionSummary]) {
        guard conversationID == "p1" else {
            apply(entries: [], live: false)
            return
        }
        let now = Date().timeIntervalSince1970 * 1000
        let first = PipCardEntry(
            pageId: "demo-pip-1",
            pageLife: 1,
            conversationId: "p1",
            title: "Anteprima Liquid Glass",
            url: "http://localhost:4173/tab-bar",
            width: 1280,
            height: 820,
            activeAt: now,
            agentWaiting: false,
            loading: false
        )
        let childTitle = executions.first(where: { $0.chat != nil })?.chat?.title ?? "Revisione contrasto"
        let second = PipCardEntry(
            pageId: "demo-pip-2",
            pageLife: 1,
            conversationId: "demo-child-rev",
            title: "Audit OLED Dark",
            url: "http://localhost:4173/contrast",
            ownerTitle: childTitle,
            ownerProvider: .claude,
            width: 1280,
            height: 820,
            activeAt: now - 4_000,
            agentWaiting: false,
            loading: false
        )
        if frames["demo-pip-1"] == nil {
            frames["demo-pip-1"] = DemoArt.png(seed: 1, width: 720, height: 460, mockup: true)
        }
        if frames["demo-pip-2"] == nil {
            frames["demo-pip-2"] = DemoArt.png(seed: 4, width: 720, height: 460, mockup: true)
        }
        frameCSS["demo-pip-1"] = BrowserDimensions(width: 1280, height: 820)
        frameCSS["demo-pip-2"] = BrowserDimensions(width: 1280, height: 820)
        cursors["demo-pip-1"] = BrowserPoint(x: 840, y: 310)
        cursors["demo-pip-2"] = BrowserPoint(x: 420, y: 490)
        apply(entries: [first, second], live: false)

        if demoCursorTask == nil {
            demoCursorTask = Task { [weak self] in
                let points = [
                    BrowserPoint(x: 840, y: 310),
                    BrowserPoint(x: 520, y: 420),
                    BrowserPoint(x: 960, y: 540),
                    BrowserPoint(x: 340, y: 260),
                ]
                var i = 0
                while !Task.isCancelled {
                    try? await Task.sleep(for: .milliseconds(1600))
                    guard let self, !Task.isCancelled else { return }
                    i = (i + 1) % points.count
                    self.cursors["demo-pip-1"] = points[i]
                }
            }
        }
    }
}
