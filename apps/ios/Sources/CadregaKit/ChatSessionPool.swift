import Foundation
import Observation

/// One shared live session for a single conversation (`ChatRef`), reused across both normal
/// `ConversationScreen` navigation and Panoramica — matching Desktop's `Client.warm` / `keptTabs`
/// rule ("no duplicate states, no blank frames, no second WebSocket when entering a chat").
@MainActor
@Observable
public final class ChatSession: Identifiable {
    public let ref: ChatRef
    public let timeline: ChatTimeline
    public let composer: ComposerModel
    public let browserDeck: BrowserDeckModel
    public let summary: ChatSummaryModel

    public nonisolated var id: String { "\(ref.computerID)/\(ref.conversationID)" }
    public private(set) var activeHolders: Int = 0
    @ObservationIgnored public private(set) var lastTouched: Date = .now

    /// Idempotent visible-screen leases keyed by holder token; value is whether that holder marks read.
    @ObservationIgnored private var holderLeases: [String: Bool] = [:]
    @ObservationIgnored private var adoptedConversationID: String?
    @ObservationIgnored private var browserStarted = false

    public init(ref: ChatRef) {
        self.ref = ref
        self.timeline = ChatTimeline(ref: ref)
        self.composer = ComposerModel(computerID: ref.computerID, conversationID: ref.conversationID)
        self.browserDeck = BrowserDeckModel(conversationID: ref.conversationID)
        self.summary = ChatSummaryModel(conversationID: ref.conversationID)
        self.timeline.isObserved = false
    }

    /// Acquires this shared session for a visible screen (`ConversationScreen` or Panoramica)
    /// using an idempotent `holderID` so re-triggered `.task(id:)` never leaks or double-counts leases.
    public func acquire(
        holderID: String,
        on computer: Computer,
        chat: Conversation?,
        markAsRead: Bool = true
    ) {
        holderLeases[holderID] = markAsRead
        syncLeaseState()
        lastTouched = .now
        if let chat, adoptedConversationID != chat.id {
            composer.adopt(chat)
            adoptedConversationID = chat.id
        }
        timeline.start(on: computer)
        if !browserStarted {
            browserStarted = true
            browserDeck.start(on: computer, executions: timeline.executions)
        } else {
            browserDeck.sync(computer: computer, executions: timeline.executions)
        }
        if markAsRead {
            computer.markRead(ref.conversationID)
        }
    }

    /// Convenience overload using a default holder lease (compatible with single-caller tests).
    public func acquire(on computer: Computer, chat: Conversation?, markAsRead: Bool = true) {
        acquire(holderID: "__default__", on: computer, chat: chat, markAsRead: markAsRead)
    }

    /// Pre-warms the timeline and executions in the background (without marking the chat read)
    /// so opening Panoramica or flicking to the next active chat is instantaneous (0 ms).
    public func warm(on computer: Computer, chat: Conversation?) {
        lastTouched = .now
        if let chat, adoptedConversationID != chat.id {
            composer.adopt(chat)
            adoptedConversationID = chat.id
        }
        syncLeaseState()
        timeline.start(on: computer)
        if !browserStarted, computer.kind == .preview {
            browserStarted = true
            browserDeck.start(on: computer, executions: timeline.executions)
        }
    }

    /// Releases a specific holder lease. Does NOT tear down the warm timeline or clear rows,
    /// so switching seamlessly between Panoramica and `ConversationScreen` never flashes or reloads.
    public func release(holderID: String) {
        holderLeases.removeValue(forKey: holderID)
        syncLeaseState()
        lastTouched = .now
    }

    /// Convenience overload releasing the default holder lease.
    public func release() {
        release(holderID: "__default__")
    }

    /// Fully stops sockets and timers when evicted from the warm pool or when its Mac disconnects.
    public func suspend() {
        holderLeases.removeAll()
        syncLeaseState()
        timeline.stop()
        browserDeck.stop()
        browserStarted = false
        summary.stop()
    }

    private func syncLeaseState() {
        let count = holderLeases.count
        if activeHolders != count {
            activeHolders = count
        }
        timeline.autoMarkRead = holderLeases.values.contains(true)
        timeline.isObserved = count > 0
    }
}

/// Keeps the active and recently visited `ChatSession` instances warm in memory (Desktop `Client.warm`
/// equivalent: up to 10 warm sessions, active chats prioritized).
@MainActor
public final class ChatSessionPool {
    private var storage: [ChatRef: ChatSession] = [:]
    private let maxWarm: Int

    public init(maxWarm: Int = 10) {
        self.maxWarm = maxWarm
    }

    /// Returns the single canonical `ChatSession` for `ref`, creating it on first use.
    public func session(for ref: ChatRef) -> ChatSession {
        if let existing = storage[ref] {
            return existing
        }
        let created = ChatSession(ref: ref)
        storage[ref] = created
        return created
    }

    public var count: Int { storage.count }

    /// Pre-warms active chats (attention -> running -> done) so Panoramica and instant switching
    /// never wait on a cold network fetch, then suspends cold unheld sessions past the warm cap.
    public func warmActive(from hub: ComputerHub, limit: Int = 8) {
        guard hub.wakingComputerID == nil else { return }
        let active = PanoramicaFeed.ordered(hub.chats(topLevelOnly: true))
        var protected = Set<ChatRef>()
        for item in active.prefix(limit) {
            let ref = item.entry.ref
            protected.insert(ref)
            guard let computer = hub.computer(ref.computerID),
                  computer.isOnline || computer.kind == .preview else { continue }
            session(for: ref).warm(on: computer, chat: item.entry.conversation)
        }
        prune(keeping: protected)
    }

    /// Pre-warms any currently working Orchestra child chats of `parent`, so swiping right past
    /// `Agenti` in Panoramica lands directly on live streaming child chats without tapping first.
    public func warmLiveChildren(of parent: ChatSession, on computer: Computer, limit: Int = 4) {
        guard computer.isOnline || computer.kind == .preview else { return }
        let nodes = OrchestraTree.flatten(
            OrchestraTree.nodes(parent.timeline.executions, read: parent.summary.orchestra?.chats)
        )
        var warmed = 0
        for node in nodes where node.state.atWork || node.chat.asks {
            guard warmed < limit else { break }
            let childRef = ChatRef(computerID: parent.ref.computerID, conversationID: node.chat.id)
            session(for: childRef).warm(on: computer, chat: computer.conversation(node.chat.id))
            warmed += 1
        }
    }

    func hasCriticalWork(on pin: String) -> Bool {
        storage.values.contains { session in
            guard session.ref.computerID == pin else { return false }
            let draft = session.composer
            return session.activeHolders > 0 || !session.browserDeck.allCards.isEmpty ||
                draft.uploading || draft.sending || draft.transcribing
        }
    }

    func rebind(to computer: Computer) {
        for session in storage.values where session.ref.computerID == computer.id && session.activeHolders > 0 {
            session.timeline.start(on: computer)
        }
    }

    /// Stops and removes every session belonging to a removed Mac.
    public func forget(computerID: String) {
        let doomed = storage.keys.filter { $0.computerID == computerID }
        for ref in doomed {
            storage.removeValue(forKey: ref)?.suspend()
        }
    }

    /// Suspends cold unheld sessions beyond `maxWarm`, oldest first, while keeping held and active ones live.
    private func prune(keeping protected: Set<ChatRef>) {
        guard storage.count > maxWarm else { return }
        let candidates = storage.values
            .filter {
                let draft = $0.composer
                return $0.activeHolders == 0 && !protected.contains($0.ref) && draft.text.isEmpty &&
                    draft.attachments.isEmpty && draft.replyTo == nil && !draft.sending && !draft.transcribing
            }
            .sorted { $0.lastTouched < $1.lastTouched }
        var overflow = storage.count - maxWarm
        for session in candidates where overflow > 0 {
            session.suspend()
            storage.removeValue(forKey: session.ref)
            overflow -= 1
        }
    }
}
