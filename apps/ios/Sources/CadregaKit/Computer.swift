import Foundation
import Observation

/// One Mac and its Cadrega core, as this iPhone sees it: how it is reached, and everything its core
/// published (chats, approvals, the arrangement, projects, the model catalog and defaults, Bots,
/// Spazio pages and canvases), kept live by its `/events` socket.
@MainActor
@Observable
public final class Computer: Identifiable {
    public enum Kind: String, Sendable, Codable {
        /// Paired through Cadrega Connect (relay, LAN or direct road), reached by the bridge's loopback door.
        case paired
        /// A core reached at its own loopback address (the Simulator on the Mac that runs it).
        case direct
        /// Sample data, for previews and the demo.
        case preview
    }

    public enum Link: Equatable, Sendable {
        case connecting
        case online
        case offline(String)

        public var isOnline: Bool { self == .online }
    }

    public let id: String
    public var name: String
    public let kind: Kind
    public internal(set) var link: Link = .connecting {
        didSet {
            if oldValue.isOnline != link.isOnline { onVoiceLink?(id) }
        }
    }
    /// "relay", "lan", "direct": how a paired Computer is reached now.
    public internal(set) var road: String?
    public internal(set) var latencyMS: Int?
    /// "laptop", "desktop" or "server", as its core told.
    public internal(set) var machine: String?
    @ObservationIgnored public private(set) var client: CoreClient?
    @ObservationIgnored var isWakeTarget: () -> Bool = { false }
    @ObservationIgnored var onNotice: ((MobileNotice) -> Void)?
    @ObservationIgnored var onVoicePush: ((VoicePushSource, Push) -> Void)?
    @ObservationIgnored var onVoiceLink: ((String) -> Void)?
    public private(set) var voiceGeneration: UInt64 = 0
    public var voiceSource: VoicePushSource? {
        guard isOnline, let client else { return nil }
        return VoicePushSource(computerID: id, clientID: client.clientID, generation: voiceGeneration)
    }

    public internal(set) var conversations: [Conversation] = []
    public internal(set) var approvals: [Approval] = []
    public internal(set) var providers: [ProviderInfo] = []
    public internal(set) var defaultCwd = ""
    public internal(set) var projects: Projects?
    public internal(set) var outbox: [QueuedMessage] = []
    @ObservationIgnored private var outboxVersions: [String: (revision: UInt64, serial: Int)] = [:]
    @ObservationIgnored private var outboxSerial = 0
    public internal(set) var pulses: [String: BotPulse] = [:]
    /// Each chat's pull requests, as the core last read them from GitHub.
    public internal(set) var pullRequests: PullRequestMap = [:]
    /// Live remote browser tabs reported by this Computer (`browser.state` & `browserState` pushes).
    public private(set) var browserPages: [String: BrowserPageState] = [:]
    /// Whether this Computer allows remote browser viewing («Browser da altri Computer»).
    public private(set) var browserAccess: BrowserAccess?
    /// Monotonically incremented whenever `browserPages` or `browserAccess` changes.
    public private(set) var browserRevision: UInt64 = 0
    public internal(set) var sidebar = SidebarState() {
        didSet { hasSidebar = true }
    }
    private var hasSidebar = false
    public internal(set) var catalog: ModelCatalog?
    public internal(set) var catalogError: String?
    public internal(set) var loadout: Loadout?
    /// Settings › Provider on the Mac: the providers' order, each account's colour, the hidden ones.
    public internal(set) var providerPrefs: ProviderPrefs?
    public internal(set) var spazioPages: [SpazioPageSummary] = []
    public internal(set) var canvases: [CanvasSummary] = []
    /// The pages its chats showed (`show_widget`, `canvas_show`), newest first.
    public internal(set) var widgets: [WidgetEntry] = []
    /// Its pictures and videos: its chats' and those made in Immagini, newest first.
    public internal(set) var media: [MediaItem] = []
    public internal(set) var artifactsLoading = false
    public internal(set) var artifactsLoadedAt: Date?
    public internal(set) var artifactsError: String?
    /// The revision each page was last said to be at by a `spazio` push: an open page rereads on a newer one.
    public internal(set) var pageRevisions: [String: Int] = [:]
    /// Counts the `canvas` pushes of each artifact: an open canvas rereads when its own moves.
    public internal(set) var canvasChanges: [String: Int] = [:]
    /// How many of its most recent chats were asked for their images, and whether more are there.
    public internal(set) var mediaChatLimit = 12
    public internal(set) var mediaHasMoreChats = false
    /// The Connect bridge's own word for a paired Computer: "connecting", "connected",
    /// "reconnecting", "offline", "pin_mismatch", "revoked".
    public internal(set) var bridgeState: String?
    /// Its core's build as a person reads it, and the wire it speaks, as its hello said.
    public internal(set) var coreRelease: String?
    public internal(set) var coreBuild: String?
    public internal(set) var wire: Int?
    public internal(set) var lastError: String?
    /// The core cannot serve its storage: its own diagnosis.
    public internal(set) var storageFailure: String?
    public internal(set) var syncedAt: Date?
    public internal(set) var loading = false

    @ObservationIgnored private var live: Task<Void, Never>?
    @ObservationIgnored private var bootstrapTask: Task<Bool, Never>?
    @ObservationIgnored private var bootstrapStarted: ContinuousClock.Instant?
    @ObservationIgnored private var bootstrapGeneration: UInt64?
    @ObservationIgnored private var refreshing: Task<Void, Never>?
    @ObservationIgnored var artifactsReload: Task<Void, Never>?
    /// Sample data's pages, canvases and pictures, for a Computer of kind `preview`.
    @ObservationIgnored var demo: DemoStore?

    public init(id: String, name: String, kind: Kind) {
        self.id = id
        self.name = name
        self.kind = kind
    }

    public var isOnline: Bool { link.isOnline }
    public var hasData: Bool { syncedAt != nil }

    /// The SF Symbol of this Mac's kind.
    public var symbol: String {
        switch machine {
        case "laptop": "laptopcomputer"
        case "server": "server.rack"
        case "desktop": "macmini"
        default:
            name.localizedCaseInsensitiveContains("mini") ? "macmini" : name.localizedCaseInsensitiveContains("book") ? "laptopcomputer" : "desktopcomputer"
        }
    }

    // MARK: Connection

    /// The core is reachable at `endpoint`: its socket opens and its state is read. The same endpoint
    /// again changes nothing.
    public func attach(_ endpoint: CoreEndpoint) {
        if let client, client.endpoint == endpoint, live != nil { return }
        detach()
        let client = CoreClient(endpoint: endpoint)
        self.client = client
        link = .connecting
        let stream = EventSocket.stream(client: client, conversationID: "")
        live = Task { [weak self] in
            var first = true
            for await event in stream {
                guard let self, self.client === client, !Task.isCancelled else { return }
                switch event {
                case .opened:
                    // A read begun before this handshake belongs to the old socket.
                    self.bootstrapTask?.cancel()
                    self.bootstrapTask = nil
                    self.voiceGeneration += 1
                    self.link = .online
                    self.lastError = nil
                    if first {
                        first = false
                        self.refresh()
                    }
                case .lost(let why):
                    self.link = .offline(why)
                case .push(let push):
                    self.apply(push)
                }
            }
        }
    }

    /// Closes its socket; what it showed stays until it comes back.
    public func detach() {
        live?.cancel()
        live = nil
        bootstrapTask?.cancel()
        bootstrapTask = nil
        bootstrapStarted = nil
        bootstrapGeneration = nil
        loading = false
        refreshing?.cancel()
        refreshing = nil
        artifactsReload?.cancel()
        artifactsReload = nil
        let wasAttached = client != nil
        client?.invalidate()
        client = nil
        if wasAttached { onVoiceLink?(id) }
    }

    public func setOffline(_ why: String) {
        link = .offline(why)
    }

    /// One authoritative read per endpoint/socket generation. The catalog can take
    /// 90 seconds and must never block a tap or cancel this read.
    @discardableResult
    private func bootstrap(on client: CoreClient, timeout: TimeInterval) -> Task<Bool, Never> {
        if let bootstrapTask { return bootstrapTask }
        let serial = outboxSerial
        let generation = voiceGeneration
        bootstrapStarted = .now
        bootstrapGeneration = nil
        loading = true
        let task = Task { [weak self] in
            defer {
                if let self, self.client === client, self.voiceGeneration == generation {
                    self.bootstrapTask = nil
                    self.loading = self.refreshing != nil
                }
            }
            do {
                let state: Bootstrap = try await client.call("bootstrap", timeout: timeout)
                guard let self, self.client === client, self.voiceGeneration == generation, !Task.isCancelled else { return false }
                self.apply(bootstrap: state, outboxSerialAtStart: serial)
                self.bootstrapGeneration = generation
                return true
            } catch {
                guard let self, self.client === client, self.voiceGeneration == generation, !Task.isCancelled else { return false }
                self.lastError = error.localizedDescription
                return false
            }
        }
        bootstrapTask = task
        return task
    }

    func bootstrapForWake(since start: ContinuousClock.Instant) async -> Bool {
        guard isOnline, let client else { return false }
        if bootstrapGeneration == voiceGeneration, let bootstrapStarted, bootstrapStarted >= start { return true }
        let ok = await bootstrap(on: client, timeout: 2).value
        return ok && self.client === client && isOnline && bootstrapGeneration == voiceGeneration
    }

    public func refresh() {
        guard let client else { return }
        bootstrap(on: client, timeout: isWakeTarget() ? 2 : 60)
        guard refreshing == nil else { return }
        refreshing = Task { [weak self] in
            async let side = client.sidebarGet()
            async let models = client.modelsList()
            async let slots = client.loadoutGet()
            async let appearance = client.appearanceGet()
            defer {
                if let self, self.client === client {
                    self.refreshing = nil
                    self.loading = self.bootstrapTask != nil
                }
            }
            if let snapshot = try? await side, self?.client === client { self?.sidebar = snapshot.sidebar }
            do {
                let catalog = try await models
                guard self?.client === client else { return }
                self?.catalog = catalog
                self?.catalogError = nil
            } catch {
                guard self?.client === client else { return }
                self?.catalogError = error.localizedDescription
            }
            if let loadout = try? await slots, self?.client === client { self?.loadout = loadout }
            if let appearance = try? await appearance, self?.client === client { self?.providerPrefs = appearance.providers }
        }
    }

    func apply(bootstrap: Bootstrap, outboxSerialAtStart: Int? = nil) {
        let serial = outboxSerialAtStart ?? outboxSerial
        conversations = bootstrap.conversations.sorted { $0.updatedAt > $1.updatedAt }
        approvals = bootstrap.approvals
        providers = bootstrap.providers
        defaultCwd = bootstrap.defaultCwd
        projects = bootstrap.projects ?? projects
        // Keep outbox rows updated by live pushes during the bootstrap round-trip (desktop `packages/client/src/index.ts`).
        let liveUpdated = Set(outboxVersions.filter { $0.value.serial > serial }.map(\.key))
        let freshFromBoot = bootstrap.outbox.filter { !liveUpdated.contains($0.id) && $0.isPending }
        let keptFromLive = outbox.filter { liveUpdated.contains($0.id) && $0.isPending }
        outbox = freshFromBoot + keptFromLive
        var nextVersions = outboxVersions.filter { liveUpdated.contains($0.key) }
        for message in freshFromBoot {
            nextVersions[message.id] = (revision: message.revision, serial: serial)
        }
        outboxVersions = nextVersions
        pulses = bootstrap.pulses
        pullRequests = bootstrap.pullRequests
        machine = bootstrap.machine ?? machine
        syncedAt = Date()
        storageFailure = nil
    }

    /// Merges one outbox row from a live `outbox.updated` event or a `queue.*` RPC answer,
    /// ignoring stale revisions and dropping terminal (`sent` / `removed`) rows immediately.
    public func mergeQueued(_ message: QueuedMessage) {
        if let known = outboxVersions[message.id], known.revision >= message.revision {
            return
        }
        outboxSerial += 1
        outboxVersions[message.id] = (revision: message.revision, serial: outboxSerial)
        if !message.isPending {
            outbox.removeAll { $0.id == message.id }
        } else if let idx = outbox.firstIndex(where: { $0.id == message.id }) {
            outbox[idx] = message
        } else {
            outbox.append(message)
        }
    }

    /// A push of the core's.
    public func apply(_ push: Push) {
        switch push {
        case .events(let events):
            for saved in events {
                switch saved.event {
                case .conversation(let chat): upsert(chat)
                case .outboxUpdated(_, let message): mergeQueued(message)
                default: break
                }
            }
        case .approvals(let list):
            approvals = list
        case .projects(let projects):
            self.projects = projects
        case .sidebar(let state, _, _):
            sidebar = state
        case .botPulse(let id, let pulse):
            pulses[id] = pulse
        case .mobileNotice(let notice):
            if kind == .paired, isOnline { onNotice?(notice) }
        case .voiceCallState, .voiceCallRing, .voiceCallTranscript, .voiceNote, .voiceOffer:
            guard let client else { return }
            onVoicePush?(VoicePushSource(computerID: id, clientID: client.clientID, generation: voiceGeneration), push)
        case .pullRequests(let changed):
            pullRequests = PullRequests.merge(pullRequests, changed)
        case .executions:
            // A chat's own: its open timeline reads them (`ChatTimeline`).
            break
        case .accounts:
            Task { [weak self] in
                guard let client = self?.client else { return }
                if let catalog = try? await client.modelsList() { self?.catalog = catalog }
                if let appearance = try? await client.appearanceGet() { self?.providerPrefs = appearance.providers }
            }
        case .spazio(let kind, let pageID, let revision):
            pageRevisions[pageID] = kind == "deleted" || kind == "trashed" ? -1 : (revision ?? (pageRevisions[pageID] ?? 0) + 1)
            artifactsChanged()
        case .canvas(_, let artifactID):
            if let artifactID { canvasChanges[artifactID, default: 0] += 1 }
            artifactsChanged()
        case .imagine:
            artifactsChanged()
        case .browserState(let page):
            applyBrowserState(page)
        case .browserAccess(let access):
            browserAccess = access
            if !access.allowed { browserPages.removeAll() }
            browserRevision += 1
        case .reset:
            refresh()
            artifactsChanged()
        case .storageFailure(let why):
            storageFailure = why
        case .other:
            break
        }
    }

    /// A chat as it now is, in its place by its last update.
    public func upsert(_ chat: Conversation) {
        if let at = conversations.firstIndex(where: { $0.id == chat.id }) {
            if conversations[at].updatedAt == chat.updatedAt {
                conversations[at] = chat
                return
            }
            conversations.remove(at: at)
        }
        let at = conversations.firstIndex { $0.updatedAt < chat.updatedAt } ?? conversations.endIndex
        conversations.insert(chat, at: at)
    }

    public func conversation(_ id: String) -> Conversation? { conversations.first { $0.id == id } }
    public func approvals(for conversationID: String) -> [Approval] { approvals.filter { $0.conversationID == conversationID } }
    public func queued(for conversationID: String) -> [QueuedMessage] { outbox.filter { $0.conversationID == conversationID && $0.isPending } }

    /// The model a chat runs on, in its catalog's words («Opus 5.5»), else its id.
    public func modelLabel(for chat: Conversation) -> String {
        if let model = catalog?.models.first(where: { $0.provider == chat.provider && $0.model == chat.model && $0.instance == (chat.providerInstanceID ?? chat.provider.defaultInstance) })
            ?? catalog?.models.first(where: { $0.provider == chat.provider && $0.model == chat.model }) {
            return model.label
        }
        return chat.model.isEmpty ? chat.provider.label : chat.model
    }

    /// The Bots of this Computer (not deleted), for the Bot tab.
    public var bots: [Conversation] { conversations.filter { $0.bot != nil && $0.botDeletedAt == nil } }

    /// Its part of the chat lists.
    public var chats: ComputerChats {
        ComputerChats(computerID: id, computerName: name, conversations: conversations, sidebar: sidebar, approvals: approvals, pullRequests: pullRequests, pulses: pulses)
    }

    /// What its composer offers: its own providers, accounts, models, efforts, permission levels.
    public var composerOptions: ComposerOptions { ComposerOptions(catalog: catalog, providers: providers, loadout: loadout, prefs: providerPrefs) }

    /// The project folders a new chat can start in: its published projects, else the folders its chats are in.
    public var projectChoices: [Project] {
        let published = projects?.items ?? []
        let hidden = Set(sidebar.hiddenProjects).union(published.filter(\.hidden).map(\.cwd))
        var out = published.filter { !hidden.contains($0.cwd) }
        var seen = Set(out.map(\.cwd))
        for chat in conversations where !chat.projectless && !chat.isBotLike && chat.forkRoot == nil && !chat.cwd.isEmpty && !hidden.contains(chat.cwd) && seen.insert(chat.cwd).inserted {
            out.append(Project(cwd: chat.cwd))
        }
        if defaultCwd.hasPrefix("/"), !hidden.contains(defaultCwd), seen.insert(defaultCwd).inserted {
            out.append(Project(cwd: defaultCwd))
        }
        if hasSidebar {
            let pinned = Set(sidebar.pinnedProjects)
            for index in out.indices { out[index].pinned = pinned.contains(out[index].cwd) }
        }
        let recent = Dictionary(conversations.map { ($0.cwd, $0.updatedAt) }, uniquingKeysWith: max)
        return out.sorted { a, b in
            if a.pinned != b.pinned { return a.pinned }
            return (recent[a.cwd] ?? 0, b.name) > (recent[b.cwd] ?? 0, a.name)
        }
    }

    // MARK: A chat's row: pin, archive, «Per dopo», rename, read

    /// The op applied at once here, then on the core; the core's `sidebar` push says what it holds.
    /// A refusal puts the arrangement back as it was. Sample data keeps the change here alone.
    public func apply(_ op: SidebarOp) async throws {
        let before = sidebar
        sidebar.apply(op)
        if kind == .preview { return }
        guard let client else {
            sidebar = before
            throw CoreError.offline
        }
        do {
            try await client.sidebarApply([op])
        } catch {
            sidebar = before
            throw error
        }
    }

    /// «Fissa» and «Rimuovi dai fissati».
    public func pinChat(_ conversationID: String, _ pinned: Bool) async throws {
        try await apply(.pin(id: conversationID, pinned: pinned))
    }

    /// «Per dopo» and «Togli da Per dopo», saved at `at`.
    public func setChatLater(_ conversationID: String, _ later: Bool, at: Double = Date().timeIntervalSince1970 * 1000) async throws {
        try await apply(.later(id: conversationID, later: later, at: at))
    }

    /// «Ricordamelo»: the reminder at `until` (the chat saved if it is not); nil takes the time
    /// away and leaves the chat saved. A moment already past is refused here, never sent.
    public func remindChat(_ conversationID: String, until: Double?, at: Double = Date().timeIntervalSince1970 * 1000) async throws {
        if let until, until <= at { throw CoreError.rejected(ChatLists.reminderPassed) }
        try await apply(.remind(id: conversationID, until: until, at: at))
    }

    /// «Archivia»: out of the lists, of the pins and of «Per dopo».
    public func archiveChat(_ conversationID: String, _ archived: Bool = true) async throws {
        try await apply(.archive(id: conversationID, archived: archived))
    }

    /// «Fissa progetto» and «Rimuovi dai fissati», of a project's folder.
    public func pinProject(_ cwd: String, _ pinned: Bool) async throws {
        try await apply(.pinProject(cwd: cwd, pinned: pinned))
    }

    /// «Rinomina»: the title shown at once, then the chat as the core holds it; a refusal puts the
    /// old title back.
    public func renameChat(_ conversationID: String, to title: String) async throws {
        let title = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty, let at = conversations.firstIndex(where: { $0.id == conversationID }) else { return }
        let before = conversations[at].title
        conversations[at].title = title
        if kind == .preview { return }
        do {
            guard let client else { throw CoreError.offline }
            upsert(try await client.conversationRename(conversationID: conversationID, title: title))
        } catch {
            if let at = conversations.firstIndex(where: { $0.id == conversationID }) { conversations[at].title = before }
            throw error
        }
    }

    public func rename(_ conversationID: String, to title: String) async throws {
        try await renameChat(conversationID, to: title)
    }

    /// «Segna come letta» (up to its latest outcome) and «Segna come da leggere»: the row changes
    /// at once, and goes back if the core refuses. A chat with no ending to read stays as it is.
    public func markChatRead(_ conversationID: String, unread: Bool = false) async throws {
        guard let at = conversations.firstIndex(where: { $0.id == conversationID }) else { return }
        let chat = conversations[at]
        guard chat.outcome > 0, chat.unseen != unread else { return }
        conversations[at].seen = unread ? chat.outcome - 1 : chat.outcome
        if kind == .preview { return }
        do {
            guard let client else { throw CoreError.offline }
            if unread {
                try await client.conversationMarkUnread(conversationID: conversationID)
            } else {
                try await client.conversationRead(conversationID: conversationID, through: chat.outcome)
            }
        } catch {
            if let at = conversations.firstIndex(where: { $0.id == conversationID }) { conversations[at].seen = chat.seen }
            throw error
        }
    }

    /// The chat was shown up to its latest outcome.
    public func markRead(_ conversationID: String) {
        guard conversation(conversationID)?.unseen == true else { return }
        Task { try? await markChatRead(conversationID) }
    }

    public func markUnread(_ conversationID: String) async throws {
        try await markChatRead(conversationID, unread: true)
    }

    public func resolve(_ approval: Approval, option: PermissionOption) async throws {
        guard let client else { throw CoreError.offline }
        try await client.approvalResolve(approval, option: option)
        approvals.removeAll { $0.id == approval.id }
    }

    public func answer(_ approval: Approval, answers: [String: [String]], skipped: [String], details: String) async throws {
        guard let client else { throw CoreError.offline }
        try await client.approvalAnswer(approval, answers: answers, skipped: skipped, details: details)
        approvals.removeAll { $0.id == approval.id }
    }

    public func decline(_ approval: Approval) async throws {
        guard let client else { throw CoreError.offline }
        try await client.approvalDecline(approval)
        approvals.removeAll { $0.id == approval.id }
    }


    /// Upserts or removes a remote browser tab state.
    public func applyBrowserState(_ page: BrowserPageState) {
        if page.isClosed {
            browserPages.removeValue(forKey: page.pageId)
        } else {
            browserPages[page.pageId] = page
        }
        browserRevision += 1
    }

    /// Queries the Mac for its browser access switch and all live browser tabs of `conversationIDs`.
    public func refreshBrowser(conversationIDs: [String]) async {
        guard kind != .preview, let client else { return }
        do {
            let access = try await client.browserAccess()
            browserAccess = access
            if !access.allowed {
                if !browserPages.isEmpty { browserPages.removeAll() }
                browserRevision += 1
                return
            }
        } catch {
            // Older Mac Core without Delivery 3 browser.access: fail silently.
            return
        }
        var found: [String: BrowserPageState] = [:]
        let wanted = Set(conversationIDs)
        for id in wanted {
            if let answer = try? await client.browserState(conversationID: id) {
                for state in answer.states where !state.isClosed {
                    found[state.pageId] = state
                }
            }
        }
        // Keep pages belonging to other chats, replace pages belonging to `wanted`.
        var next = browserPages.filter { !wanted.contains($0.value.conversationId) }
        for (pageID, state) in found { next[pageID] = state }
        browserPages = next
        browserRevision += 1
    }

}
