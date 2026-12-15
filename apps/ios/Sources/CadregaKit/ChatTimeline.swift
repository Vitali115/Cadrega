import Foundation
import Observation

/// Coordinates gesture-time deferral of live streaming publishes across all open timelines.
/// While a high-frame-rate deck pan or scroll tracking is active, incoming WebSocket deltas are
/// queued in memory and drained in one coalesced batch the instant motion settles — guaranteeing
/// zero SwiftUI diffs or row projections mid-frame.
@MainActor
public enum DeckMotionGate {
    public private(set) static var isInteracting = false
    private static var waiters: [ObjectIdentifier: () -> Void] = [:]

    public static func beginInteraction() {
        isInteracting = true
    }

    public static func endInteraction() {
        guard isInteracting else { return }
        isInteracting = false
        let callbacks = Array(waiters.values)
        waiters.removeAll()
        for flush in callbacks {
            flush()
        }
    }

    static func onIdle(_ owner: AnyObject, perform: @escaping () -> Void) {
        waiters[ObjectIdentifier(owner)] = perform
    }

    static func clear(_ owner: AnyObject) {
        waiters.removeValue(forKey: ObjectIdentifier(owner))
    }
}

/// One open chat's timeline, live: its newest page read, older pages on demand, and its own
/// `/events` socket (the core sends a conversation's item and turn events only to a connection that
/// names it), reread whole after a break.
@MainActor
@Observable
public final class ChatTimeline {
    public let ref: ChatRef
    let callSummaries: CallSummaryStore
    public private(set) var state: TimelineState
    public private(set) var rows: [TimelineRow] = []
    public private(set) var loading = false
    public private(set) var loadingOlder = false
    public private(set) var error: String?
    public private(set) var loaded = false
    /// A Bot's chat shows only what is said (its projection); nil: every tool and thought.
    public var botDisplay: BotDisplay? { didSet { if oldValue != botDisplay { publishNow() } } }
    /// The person asked to see a Bot's work too: its tools and thoughts, as any chat shows them.
    public var showsActivity = false { didSet { if oldValue != showsActivity { publishNow() } } }
    /// How many times the newest page was read: each open of the socket reads it again.
    public private(set) var reloads = 0
    /// The chat's agents, processes and started chats, live with every summary the core pushes.
    public private(set) var executions: [ExecutionSummary] = []
    /// Context window usage across sessions and active turn (`timeline.page` + live events).
    public private(set) var contextView: ContextView = .empty
    /// Whether `reload()` marks the chat read on the core. Disabled during background pre-warming.
    public var autoMarkRead = true
    /// True while this timeline's `/events` socket task is open.
    public var isLiveSocket: Bool { live != nil }

    /// When `false` (warm background session with no active screen holder), live streaming deltas
    /// are buffered without triggering SwiftUI row diffs until the session is acquired.
    @ObservationIgnored public var isObserved: Bool = true {
        didSet {
            if isObserved && !oldValue {
                flushPending()
            } else if !isObserved && oldValue {
                callSummaries.cancelPending()
            }
        }
    }

    @ObservationIgnored private weak var computer: Computer?
    @ObservationIgnored private var live: Task<Void, Never>?
    @ObservationIgnored private weak var streamClient: CoreClient?
    @ObservationIgnored private var socketOpen = false
    @ObservationIgnored private var reloading: Task<Void, Never>?
    @ObservationIgnored private var demoLoaded = false
    @ObservationIgnored private var pendingEvents: [SavedEvent] = []
    @ObservationIgnored private var pendingExecutions: [ExecutionSummary]?
    @ObservationIgnored private var trackingFlushScheduled = false

    public init(ref: ChatRef) {
        self.ref = ref
        callSummaries = CallSummaryStore(ref: ref)
        state = TimelineState(conversationID: ref.conversationID)
    }

    /// Opens the chat's socket and reads its newest page.
    public func start(on computer: Computer) {
        guard computer.id == ref.computerID else { return }
        self.computer = computer
        refreshCallVisibility()
        if streamClient !== computer.client { stop() }
        guard live == nil else { return }
        if computer.kind == .preview {
            guard !demoLoaded else { return }
            demoLoaded = true
            let page = DemoData.page(ref.conversationID)
            state.merge(page, older: false)
            if let ctx = page.context, ctx.seq >= contextView.seq { contextView = ctx }
            let demoExecs = DemoData.executions(ref.conversationID)
            if executions != demoExecs { executions = demoExecs }
            publishNow()
            loaded = true
            return
        }
        guard let client = computer.client else {
            error = CoreError.offline.localizedDescription
            return
        }
        streamClient = client
        let stream = EventSocket.stream(client: client, conversationID: ref.conversationID)
        live = Task { [weak self] in
            var openedOnce = false
            var expectReset = false
            for await event in stream {
                guard let self, self.streamClient === client, self.computer?.client === client, !Task.isCancelled else { return }
                if expectReset {
                    expectReset = false
                    // EventSocket injects precisely one reset immediately after a reopen.
                    if case .push(.reset) = event { continue }
                }
                switch event {
                case .opened:
                    expectReset = openedOnce
                    openedOnce = true
                    self.socketOpen = true
                    // The page after the socket is open, every time it opens: at the start, after a
                    // break, when the chat comes back in front (a tab, the app from the background).
                    // What was said meanwhile (a Bot's last message) is caught up; events buffered
                    // while the page is read apply after it, and those it already holds are stale.
                    await self.reload()
                case .push(.events(let events)):
                    self.receive(events)
                case .push(.executions(let id, let list)):
                    if id == self.ref.conversationID {
                        self.receiveExecutions(list)
                    }
                case .push(.browserState(let page)):
                    self.computer?.applyBrowserState(page)
                case .push(.browserAccess(let access)):
                    self.computer?.apply(.browserAccess(access))
                case .push(.reset):
                    await self.reload()
                case .lost(let why):
                    self.socketOpen = false
                    self.error = why
                case .push:
                    break
                }
            }
        }
    }

    private var shouldDeferLiveUpdates: Bool {
        !isObserved || DeckMotionGate.isInteracting || RunLoop.main.currentMode == .tracking
    }

    private func receiveExecutions(_ list: [ExecutionSummary]) {
        if shouldDeferLiveUpdates {
            pendingExecutions = list
            scheduleFlushIfNeeded()
            return
        }
        if executions != list { executions = list }
    }

    /// Live events: a child lane's records stay out (they are read in their tool row), and what
    /// a record already holds is not applied again.
    public func receive(_ events: [SavedEvent]) {
        guard !events.isEmpty else { return }
        // Keep the Mac's outbox in lockstep immediately, even while scrolling defers timeline diffs.
        for saved in events {
            if case .outboxUpdated(_, let message) = saved.event {
                computer?.mergeQueued(message)
            }
        }
        if shouldDeferLiveUpdates {
            pendingEvents.append(contentsOf: events)
            scheduleFlushIfNeeded()
            return
        }
        applyLive(events)
    }

    private func applyLive(_ events: [SavedEvent]) {
        var changed = false
        for saved in events {
            changed = state.apply(saved) || changed
            if saved.event.conversationID == ref.conversationID {
                let reduced = contextView.applying(saved)
                if reduced != contextView { contextView = reduced }
            }
        }
        if changed { publishNow() }
    }

    private func scheduleFlushIfNeeded() {
        guard isObserved else { return }
        if DeckMotionGate.isInteracting {
            DeckMotionGate.onIdle(self) { [weak self] in
                self?.flushPending()
            }
        }
        if RunLoop.main.currentMode == .tracking, !trackingFlushScheduled {
            trackingFlushScheduled = true
            RunLoop.main.perform(inModes: [.default]) { [weak self] in
                MainActor.assumeIsolated {
                    guard let self else { return }
                    self.trackingFlushScheduled = false
                    self.flushPending()
                }
            }
        }
    }

    /// Drains any buffered live events / execution summaries immediately once interaction settles
    /// or a visible holder acquires this timeline.
    public func flushPending() {
        guard !DeckMotionGate.isInteracting else { return }
        if let list = pendingExecutions {
            pendingExecutions = nil
            if executions != list { executions = list }
        }
        if !pendingEvents.isEmpty {
            let batch = pendingEvents
            pendingEvents.removeAll(keepingCapacity: true)
            applyLive(batch)
        }
    }

    /// The person touched an emoji on a message: shown at once, then left with the chat's Mac
    /// (`item.react`), whose answer is what stays. On a sample Mac it stays as shown.
    public func react(_ emoji: String, to itemID: String) async {
        guard let item = state.items.first(where: { $0.id == itemID }) else { return }
        let before = item.reactions
        let next = MessageReactions.toggled(MessageReactions.parse(before), emoji: emoji)
        let now = Date().timeIntervalSince1970 * 1000
        setReactions(MessageReactions.json(next.reactions, at: now), on: itemID)
        guard let computer, computer.kind != .preview, let client = computer.client else { return }
        do {
            let answer = try await client.react(conversationID: ref.conversationID, itemID: itemID, emoji: emoji, on: next.on)
            if let list = answer["reactions"], list.array != nil { setReactions(list, on: itemID) }
        } catch {
            setReactions(before ?? .array([]), on: itemID)
            self.error = error.localizedDescription
        }
    }

    private func setReactions(_ value: JSONValue, on itemID: String) {
        if state.apply(.itemUpdate(conversationID: ref.conversationID, itemID: itemID, patch: ["reactions": value])) { publishNow() }
    }

    public func stop() {
        callSummaries.clear()
        live?.cancel()
        live = nil
        socketOpen = false
        streamClient = nil
        reloading?.cancel()
        reloading = nil
        loading = false
        demoLoaded = false
        pendingEvents.removeAll()
        pendingExecutions = nil
        DeckMotionGate.clear(self)
    }

    /// A new subscription already reads at .opened. Only a warm, already open socket
    /// needs an explicit tap refresh. Share the page and executions read with any reset.
    func refreshForWake() {
        guard socketOpen, reloading == nil else { return }
        Task { [weak self] in await self?.reload() }
    }

    /// The newest page, read again (at the start, and after a break of the socket).
    public func reload() async {
        guard let client = computer?.client else { return }
        if let reloading { return await reloading.value }
        loading = true
        let read = Task { [weak self] in
            guard let self else { return }
            await self.readPage(client)
            if !Task.isCancelled {
                self.reloading = nil
                self.loading = false
            }
        }
        reloading = read
        await read.value
    }

    private func readPage(_ client: CoreClient) async {
        do {
            let page = try await client.timelinePage(conversationID: ref.conversationID, limit: 80)
            guard !Task.isCancelled, computer?.client === client else { return }
            state.merge(page, older: false)
            if let ctx = page.context, ctx.seq >= contextView.seq { contextView = ctx }
            reloads += 1
            error = nil
            loaded = true
            publishNow()
            if autoMarkRead, let outcome = page.outcome { try? await client.conversationRead(conversationID: ref.conversationID, through: outcome) }
            // What works in it: read with the page, then kept by the core's pushes.
            if let list = try? await client.executionsList(conversationID: ref.conversationID),
               !Task.isCancelled, computer?.client === client, executions != list {
                executions = list
            }
        } catch {
            if !Task.isCancelled, computer?.client === client { self.error = error.localizedDescription }
        }
    }

    /// The page before the oldest record shown.
    public func loadOlder() async {
        guard let client = computer?.client, let before = state.before, !loadingOlder else { return }
        loadingOlder = true
        defer { loadingOlder = false }
        do {
            let page = try await client.timelinePage(conversationID: ref.conversationID, before: before, limit: 60)
            state.merge(page, older: true)
            publishNow()
        } catch {
            self.error = error.localizedDescription
        }
    }

    /// What still works in the chat, for the line above its composer.
    public var workLine: WorkLine { WorkLine(executions) }
    /// The chats its agent started, as a tree in the order they were made.
    public var startedChats: [OrchestraNode] { OrchestraTree.nodes(executions) }
    /// The summaries as read elsewhere (tests, the demo).
    public func adopt(executions list: [ExecutionSummary]) {
        if executions != list { executions = list }
    }

    /// Merges a page read elsewhere (tests, the demo).
    public func merge(_ page: TimelinePage, older: Bool = false) {
        state.merge(page, older: older)
        loaded = true
        publishNow()
    }

    @ObservationIgnored private var showingCalls = false

    /// The global socket can change eligibility (e.g. Bot deletion) without a new journal item.
    func refreshCallVisibility() {
        if showingCalls != (conversation?.showsCallCards == true) { publishNow() }
    }

    private func publishNow() {
        let chat = conversation
        let eligible = chat?.showsCallCards == true
        if showingCalls && !eligible { callSummaries.clear() }
        showingCalls = eligible
        let next: [TimelineRow]
        if let botDisplay, !showsActivity {
            next = state.botRows(display: botDisplay, chat: chat)
        } else {
            next = state.rows(for: chat)
        }
        if rows != next { rows = next }
    }

    /// What the Bot is doing now, while its chat runs.
    public var botActivity: String { state.botActivity(runID: conversation?.runID) }

    /// The chat, as its Computer's list says it, or as its own events last said it.
    public var conversation: Conversation? { computer?.conversation(ref.conversationID) ?? state.conversation }
}
