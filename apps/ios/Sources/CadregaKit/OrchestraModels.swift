import Foundation

// Orchestra: an agent starts whole chats of its own and is told how they end
// (packages/contracts/src/orchestra.ts). A started chat is a conversation like any other; this is
// what ties it to the chat whose agent started it, what it is doing now for its starter's
// summaries, and the trees the lists and the chat's footer draw from them. The words and the rules
// are the desktop's (apps/renderer/src/orchestraTree.ts, orchestraWords.ts, sidebarView.ts).

/// How a started chat's turn ended, kept until its starter has read it.
public struct OrchestraReport: Hashable, Sendable {
    /// "completed", "failed", "interrupted".
    public var status: String
    public var at: Double?
    /// "person", "starter", "restart", "score", "time", "fork", "lost".
    public var reason: String?
    public var unstarted: Bool
    /// The starter's agent has it.
    public var read: Bool
    /// Why a failed turn failed: "usage_limit", "auth", "transport"…
    public var failureClass: String?

    init?(_ raw: JSONValue?) {
        guard let raw, let object = raw.object else { return nil }
        status = object["status"]?.string ?? "completed"
        at = object["at"]?.number
        reason = object["reason"]?.string
        unstarted = object["unstarted"]?.bool ?? false
        read = object["read"]?.bool ?? false
        failureClass = object["failure"]?["class"]?.string
    }
}

/// On a conversation an agent started: who started it, for what, and where it stands.
public struct OrchestraLink: Hashable, Sendable {
    /// The chat whose agent started this one.
    public var parent: String
    /// The first chat of the tree, the one a person started.
    public var root: String
    /// 1 for a chat started from a person's chat.
    public var depth: Int
    /// The starter's own name for this work.
    public var key: String
    /// What it is there for, in a word or two: "review", "tests".
    public var role: String?
    /// "prompt", "history", "fork".
    public var context: String
    /// A row of the lists too, not only under its starter.
    public var shown: Bool
    /// No place was free: since when its first words wait.
    public var pendingAt: Double?
    public var isPending: Bool
    /// The turn it is in.
    public var liveRunID: String?
    public var liveStartedAt: Double?
    public var isLive: Bool
    /// Its turn ended while chats it started still worked.
    public var held: OrchestraReport?
    public var report: OrchestraReport?
    public var turns: Int?
    /// The score that started it and its task there.
    public var scoreID: String?
    public var scoreTask: String?
    /// Dollars its starter set for its branch.
    public var budget: Double?
    public var overBudget: Bool
    /// What it told its starter while it worked, and how many of those its starter has not read.
    public var notes: Int
    public var unreadNotes: Int
    public var stalledAt: Double?
    public var copyOf: String?

    /// The link as a conversation carries it; nil when it names no starter.
    public init?(_ raw: JSONValue?) {
        guard let object = raw?.object, let parent = object["parent"]?.string, !parent.isEmpty else { return nil }
        let present = { (key: String) in object[key].map { !$0.isNull } ?? false }
        self.parent = parent
        root = object["root"]?.string ?? parent
        depth = Int(object["depth"]?.number ?? 1)
        key = object["key"]?.string ?? ""
        role = object["role"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        context = object["context"]?.string ?? "prompt"
        shown = object["shown"]?.bool ?? false
        isPending = present("pending")
        pendingAt = object["pending"]?["at"]?.number
        isLive = present("live")
        liveRunID = object["live"]?["runId"]?.string
        liveStartedAt = object["live"]?["startedAt"]?.number
        held = OrchestraReport(object["held"])
        report = OrchestraReport(object["report"])
        turns = object["turns"]?.number.map { Int($0) }
        scoreID = object["score"]?["id"]?.string
        scoreTask = object["score"]?["task"]?.string
        budget = object["budget"]?.number
        overBudget = present("overBudget")
        let all = object["notes"]?.array ?? []
        notes = all.count
        unreadNotes = all.filter { $0["read"]?.bool != true }.count
        stalledAt = object["stalled"]?["at"]?.number
        copyOf = object["copyOf"]?.string
    }

    /// Not done: waiting for a place, in a turn, or waiting for chats of its own.
    public var atWork: Bool { isPending || isLive || held != nil }
    /// How its last turn ended, once it is not at work.
    public var settledReport: OrchestraReport? { atWork ? nil : report }
}

/// A started chat's state, one word per state and the same wherever chats are listed.
public enum StartedState: String, Sendable, Hashable, CaseIterable {
    case running, queued, waiting, approval, completed, failed, interrupted, idle, detached

    /// One word per state, capitalised as it starts a line (`STATE_WORD`).
    public var word: String {
        switch self {
        case .running: "Al lavoro"
        case .queued: "In coda"
        case .waiting: "Aspetta le sue chat"
        case .approval: "Chiede una risposta"
        case .completed: "Finita"
        case .failed: "Non riuscita"
        case .interrupted: "Fermata"
        case .idle: "Inattiva"
        case .detached: "Scollegata"
        }
    }

    /// Working, waiting for a place, for its own chats, or for a person's answer.
    public var atWork: Bool { self == .running || self == .queued || self == .waiting || self == .approval }
    public var endedBadly: Bool { self == .failed }

    /// A summary's own word, when a core sent no presence (`FROM_STATUS`).
    init(execution status: String) {
        switch status {
        case "running": self = .running
        case "waiting": self = .queued
        case "completed": self = .completed
        case "failed": self = .failed
        case "stopped": self = .interrupted
        default: self = .idle
        }
    }
}

/// What chats have used: tokens, and dollars where their models' prices are known.
public struct OrchestraSpent: Decodable, Hashable, Sendable {
    public var tokens: Double
    public var cost: Double
    enum CodingKeys: String, CodingKey { case tokens, cost }
    public init(tokens: Double, cost: Double) {
        self.tokens = tokens
        self.cost = cost
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        tokens = c.number(.tokens) ?? 0
        cost = c.number(.cost) ?? 0
    }

    /// The figure at a row's right: the money when a price is known, else the tokens.
    public var figure: String {
        guard tokens > 0 else { return "" }
        return cost > 0 ? Self.dollars(cost) : Self.count(tokens)
    }

    /// "$96.47"; from ten thousand, whole dollars (`dollarLabel`).
    public static func dollars(_ n: Double) -> String {
        let f = NumberFormatter()
        f.locale = Locale(identifier: "en_US")
        f.numberStyle = .decimal
        f.minimumFractionDigits = n >= 10_000 ? 0 : 2
        f.maximumFractionDigits = n >= 10_000 ? 0 : 2
        return "$" + (f.string(from: NSNumber(value: n)) ?? String(format: "%.2f", n))
    }

    /// "812", "4.2K", "1.3M" (`countLabel`).
    public static func count(_ n: Double) -> String {
        if n < 1000 { return String(Int(n.rounded())) }
        let (value, unit): (Double, String) = n >= 1e9 ? (n / 1e9, "B") : n >= 1e6 ? (n / 1e6, "M") : (n / 1e3, "K")
        if value >= 100 { return "\(Int(value.rounded()))\(unit)" }
        // Halves go up, as JavaScript's toFixed writes them (printf would round 1.25 to 1.2).
        let digits = unit == "B" && value < 10 ? 2.0 : 1.0
        var text = String(format: digits == 2 ? "%.2f" : "%.1f", (value * pow(10, digits)).rounded() / pow(10, digits))
        // «4.0K» reads «4K»: a fraction of zeros is dropped whole, as the desktop does.
        if let dot = text.firstIndex(of: "."), text[text.index(after: dot)...].allSatisfy({ $0 == "0" }) { text = String(text[..<dot]) }
        return "\(text)\(unit)"
    }
}

/// What a started chat is doing now, for its starter's summaries (`ChatPresence`). Never stored:
/// the core composes it when it tells the summaries.
public struct ChatPresence: Decodable, Hashable, Sendable, Identifiable {
    public struct Running: Decodable, Hashable, Sendable, Identifiable {
        public var id: String
        /// "agent", "background-command", "background-task".
        public var kind: String
        public var name: String?
    }

    public var id: String
    public var key: String
    public var title: String?
    public var provider: ProviderID?
    public var model: String?
    public var effort: String?
    public var role: String?
    public var depth: Int?
    public var detached: Bool
    /// "queued", "running", "waiting", "approval", "completed", "failed", "interrupted", "idle", "detached".
    public var state: String?
    /// The last thing its agent did, in a few words.
    public var doing: String?
    public var agents: Int
    public var agentsTotal: Int
    public var jobs: Int
    public var jobsTotal: Int
    /// Its agent has answered and only waits for what it left running.
    public var lingers: Bool
    public var chats: Int
    public var chatsAtWork: Int
    public var settled: Bool?
    public var running: [Running]
    public var asks: Bool
    public var question: String?
    public var shown: Bool
    /// Its starter's agent has not read how its last turn ended.
    public var unread: Bool
    public var account: String?
    public var notes: Int
    public var stalled: Double?
    public var spent: OrchestraSpent?
    public var branch: OrchestraSpent?
    public var budget: Double?
    public var overBudget: Bool
    public var failureClass: String?
    /// A fork's memory of a chat that stayed with the original: that chat's id.
    public var elsewhere: String?
    public var scoreID: String?
    public var scoreTask: String?
    /// In `orchestra.chats`' answer: its times, and the chats under it.
    public var startedAt: Double?
    public var endedAt: Double?
    public var under: [ChatPresence]

    enum CodingKeys: String, CodingKey {
        case id, key, title, provider, model, effort, role, depth, detached, state, doing, agents, agentsTotal, jobs, jobsTotal
        case lingers, chats, chatsAtWork, settled, running, asks, question, shown, unread, account, notes, stalled, spent, branch
        case budget, overBudget, failure, elsewhere, score, startedAt, endedAt, under
    }

    public init(id: String, key: String = "", title: String? = nil, provider: ProviderID? = nil, model: String? = nil, role: String? = nil,
                state: String? = nil, doing: String? = nil, under: [ChatPresence] = []) {
        self.id = id
        self.key = key
        self.title = title
        self.provider = provider
        self.model = model
        self.role = role
        self.state = state
        self.doing = doing
        self.under = under
        detached = false
        agents = 0
        agentsTotal = 0
        jobs = 0
        jobsTotal = 0
        lingers = false
        chats = 0
        chatsAtWork = 0
        running = []
        asks = false
        shown = false
        unread = false
        notes = 0
        overBudget = false
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        key = c.lenient(String.self, .key) ?? ""
        title = c.lenient(String.self, .title)
        provider = c.lenient(ProviderID.self, .provider)
        model = c.lenient(String.self, .model)
        effort = c.lenient(String.self, .effort)
        role = c.lenient(String.self, .role).flatMap { $0.isEmpty ? nil : $0 }
        depth = c.number(.depth).map { Int($0) }
        detached = c.lenient(Bool.self, .detached) ?? false
        state = c.lenient(String.self, .state)
        doing = c.lenient(String.self, .doing)
        agents = Int(c.number(.agents) ?? 0)
        agentsTotal = Int(c.number(.agentsTotal) ?? 0)
        jobs = Int(c.number(.jobs) ?? 0)
        jobsTotal = Int(c.number(.jobsTotal) ?? 0)
        lingers = c.lenient(Bool.self, .lingers) ?? false
        chats = Int(c.number(.chats) ?? 0)
        chatsAtWork = Int(c.number(.chatsAtWork) ?? 0)
        settled = c.lenient(Bool.self, .settled)
        running = c.lossy(Running.self, .running)
        asks = c.lenient(Bool.self, .asks) ?? false
        question = c.lenient(String.self, .question)
        shown = c.lenient(Bool.self, .shown) ?? false
        unread = c.lenient(Bool.self, .unread) ?? false
        account = c.lenient(String.self, .account)
        notes = Int(c.number(.notes) ?? 0)
        stalled = c.number(.stalled)
        spent = c.lenient(OrchestraSpent.self, .spent)
        branch = c.lenient(OrchestraSpent.self, .branch)
        budget = c.number(.budget)
        overBudget = c.lenient(Bool.self, .overBudget) ?? false
        failureClass = c.lenient(JSONValue.self, .failure)?["class"]?.string
        elsewhere = c.lenient(String.self, .elsewhere)
        let score = c.lenient(JSONValue.self, .score)
        scoreID = score?["id"]?.string
        scoreTask = score?["task"]?.string
        startedAt = c.number(.startedAt)
        endedAt = c.number(.endedAt)
        under = c.lossy(ChatPresence.self, .under)
    }

    /// Its state as the pages say it: detached, asking, else what its presence says
    /// (`presenceState`); `status` is its execution's, for a core that sent no presence state.
    public func startedState(execution status: String? = nil) -> StartedState {
        if state == "detached" || detached { return .detached }
        if asks { return .approval }
        if let state, let known = StartedState(rawValue: state) { return known }
        return status.map { StartedState(execution: $0) } ?? .idle
    }

    public var displayTitle: String { title?.isEmpty == false ? title! : (key.isEmpty ? "Chat" : key) }
    /// What its branch used (itself and everything under it), else its own.
    public var used: OrchestraSpent? { branch ?? spent }
    /// Its word, with what it waits for when it answered and still runs something (`rowWord`).
    public func word(execution status: String? = nil) -> String {
        let state = startedState(execution: status)
        if state == .running, lingers {
            return agents > 0 ? "Aspetta i suoi subagenti" : jobs > 1 ? "Aspetta i suoi processi" : jobs > 0 ? "Aspetta un suo processo" : "Aspetta le sue chat"
        }
        return state.word
    }
}

/// One agent or background process of a chat, or a whole chat its agent started (`ExecutionSummary`).
public struct ExecutionSummary: Decodable, Hashable, Sendable, Identifiable {
    public var id: String
    public var conversationId: String
    public var runId: String
    /// "agent", "background-command", "background-task".
    public var kind: String
    public var name: String
    public var parentId: String?
    /// "running", "waiting", "completed", "failed", "stopped", "unobserved".
    public var status: String
    public var startSeq: Double
    public var startedAt: Double?
    public var endedAt: Double?
    public var items: Int
    public var tools: Int
    public var lastTitle: String?
    /// What it did last, in a few words: a command, files read or edited, a search.
    public var lastActivity: String?
    /// The provider's own progress line, when it sends one.
    public var lastProgress: String?
    public var tokens: Double?
    public var command: String?
    public var tool: String?
    public var provider: ProviderID?
    public var taskType: String?
    public var background: Bool
    /// The first instruction it was given, bounded.
    public var prompt: String?
    /// The execution is a whole chat this chat's agent started.
    public var chat: ChatPresence?

    enum CodingKeys: String, CodingKey {
        case id, conversationId, runId, kind, name, parentId, status, startSeq, startedAt, endedAt, items, tools, lastTitle, lastActivity
        case lastProgress, tokens, command, tool, provider, taskType, background, activations, chat
    }

    public init(id: String, kind: String = "agent", name: String = "", status: String = "running", startSeq: Double = 0, startedAt: Double? = nil, chat: ChatPresence? = nil) {
        self.id = id
        conversationId = ""
        runId = ""
        self.kind = kind
        self.name = name
        self.status = status
        self.startSeq = startSeq
        self.startedAt = startedAt
        self.chat = chat
        items = 0
        tools = 0
        background = false
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        conversationId = c.lenient(String.self, .conversationId) ?? ""
        runId = c.lenient(String.self, .runId) ?? ""
        kind = c.lenient(String.self, .kind) ?? "agent"
        name = c.lenient(String.self, .name) ?? ""
        parentId = c.lenient(String.self, .parentId)
        status = c.lenient(String.self, .status) ?? "unobserved"
        startSeq = c.number(.startSeq) ?? 0
        startedAt = c.number(.startedAt)
        endedAt = c.number(.endedAt)
        items = Int(c.number(.items) ?? 0)
        tools = Int(c.number(.tools) ?? 0)
        lastTitle = c.lenient(String.self, .lastTitle)
        lastActivity = c.lenient(String.self, .lastActivity)
        lastProgress = c.lenient(String.self, .lastProgress)
        tokens = c.number(.tokens)
        command = c.lenient(String.self, .command)
        tool = c.lenient(String.self, .tool)
        provider = c.lenient(ProviderID.self, .provider)
        taskType = c.lenient(String.self, .taskType)
        background = c.lenient(Bool.self, .background) ?? false
        prompt = (c.lenient(JSONValue.self, .activations)?.array ?? []).compactMap { $0["prompt"]?.string }.first { !$0.isEmpty }
        chat = c.lenient(ChatPresence.self, .chat)
    }

    /// Still going: running, or waiting.
    public var isLive: Bool { status == "running" || status == "waiting" }
    /// A shell, a monitor, a task: background work, not an agent with its own lane.
    public var isProcess: Bool { kind != "agent" }
    /// Its name; a shell once taken for an agent carries the agent's placeholder name.
    public var displayName: String {
        if name == "Agent", isProcess { return "Comando in background" }
        return name.isEmpty ? (isProcess ? "Processo in background" : "Subagente") : name
    }
    /// What it is doing, in a line: the provider's progress, else its last step.
    public var doing: String? { [lastProgress, lastActivity, lastTitle].compactMap { $0 }.first { !$0.isEmpty } }
    /// Its own word: «Al lavoro», «In attesa», «Finito», «Non riuscito», «Fermato».
    public var statusWord: String {
        switch status {
        case "running": "Al lavoro"
        case "waiting": "In attesa"
        case "completed": "Finito"
        case "failed": "Non riuscito"
        case "stopped": "Fermato"
        default: "Non osservato"
        }
    }
    public var chatState: StartedState? { chat.map { $0.startedState(execution: status) } }
}

/// What `orchestra.chats` answers: the chats a chat's agent started, theirs under them.
public struct OrchestraChats: Decodable, Sendable {
    public struct Tree: Decodable, Hashable, Sendable {
        public var chatsUsed: Int?
        public var chatsLimit: Int?
        public var working: Int?
        public var queued: Int?
        public var spent: OrchestraSpent?
        public var budgetLimit: Double?
        public var budgetReached: Bool
        enum CodingKeys: String, CodingKey { case chats, atOnce, spent, budget }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            let chats = c.lenient(JSONValue.self, .chats)
            chatsUsed = chats?["used"]?.number.map { Int($0) }
            chatsLimit = chats?["limit"]?.number.map { Int($0) }
            let atOnce = c.lenient(JSONValue.self, .atOnce)
            working = atOnce?["working"]?.number.map { Int($0) }
            queued = atOnce?["queued"]?.number.map { Int($0) }
            spent = c.lenient(OrchestraSpent.self, .spent)
            let budget = c.lenient(JSONValue.self, .budget)
            budgetLimit = budget?["limit"]?.number.flatMap { $0 > 0 ? $0 + (budget?["more"]?.number ?? 0) : nil }
            budgetReached = budget?["reached"].map { !$0.isNull } ?? false
        }
    }

    public var chats: [ChatPresence]
    public var tree: Tree?
    enum CodingKeys: String, CodingKey { case chats, tree }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        chats = c.lossy(ChatPresence.self, .chats)
        tree = c.lenient(Tree.self, .tree)
    }
}

// MARK: Trees

/// A started chat in a tree: what it is doing, its row in the chat in front, the chats under it.
public struct OrchestraNode: Identifiable, Hashable, Sendable {
    public var chat: ChatPresence
    public var execution: ExecutionSummary?
    public var startedAt: Double?
    public var endedAt: Double?
    /// 0 for the chats the chat in front started.
    public var depth: Int
    public var children: [OrchestraNode]
    public var id: String { chat.id }
    public var state: StartedState { chat.startedState(execution: execution?.status) }
    public var word: String { chat.word(execution: execution?.status) }
}

/// Orchestra's mark on a starter's row (`OrchestraIndicator`): how many chats its agent started,
/// whether one works, how many wait for the person, and the number the mark shows.
public struct OrchestraIndicator: Hashable, Sendable {
    public var count: Int
    public var working: Bool
    public var active: Int
    public var forYou: Int
    public var asks: Int
    public var full: Bool
    public var over: Bool
    /// Something here waits for the person: the mark in amber.
    public var wants: Bool
    /// What waits for the person while anything does, else the chats not ended, else how many there were.
    public var number: Int
}

/// A started chat as a row under its starter, from the conversations alone.
public struct StartedChat: Identifiable, Hashable, Sendable {
    public var conversation: Conversation
    /// 0 right under the starter the row is drawn under.
    public var depth: Int
    public var state: StartedState
    public var id: String { conversation.id }
    public var link: OrchestraLink { conversation.orchestra! }
    /// Its role when its starter gave it one, else its key.
    public var label: String { link.role ?? link.key }
}

public enum OrchestraTree {
    /// Every started chat by its starter's id, each list in the order the chats were made
    /// (`sidebarOrchestras`'s `children`). A Bot starts no tree here.
    public static func children(_ conversations: [Conversation]) -> [String: [Conversation]] {
        var out: [String: [Conversation]] = [:]
        for c in conversations where c.bot == nil {
            if let parent = c.orchestra?.parent { out[parent, default: []].append(c) }
        }
        let made = { (c: Conversation) in c.createdAt ?? c.updatedAt }
        return out.mapValues { $0.sorted { a, b in made(a) != made(b) ? made(a) < made(b) : a.id < b.id } }
    }

    /// A started chat's state from its own conversation: its link, its run, who asks.
    public static func state(_ c: Conversation, asking: Set<String> = []) -> StartedState {
        guard let link = c.orchestra else { return .idle }
        if asking.contains(c.id) || c.state == .approval { return .approval }
        if link.isLive || c.runID != nil { return .running }
        if link.isPending { return .queued }
        if link.held != nil { return .waiting }
        switch link.report?.status {
        case "completed": return .completed
        case "failed": return .failed
        case "interrupted": return .interrupted
        default: return .idle
        }
    }

    /// The chats asked about anywhere among these conversations.
    public static func asking(_ conversations: [Conversation]) -> Set<String> {
        Set(conversations.flatMap { $0.orchestraAsks.map(\.chat) })
    }

    /// Every chat of a starter's tree, depth first, in the tree's order; a chat met twice (a loop
    /// a broken record could make) is drawn once.
    public static func started(under starter: String, children: [String: [Conversation]], asking: Set<String> = []) -> [StartedChat] {
        var out: [StartedChat] = []
        var seen: Set<String> = [starter]
        func walk(_ id: String, _ depth: Int) {
            for c in children[id] ?? [] where seen.insert(c.id).inserted {
                out.append(StartedChat(conversation: c, depth: depth, state: state(c, asking: asking)))
                walk(c.id, depth + 1)
            }
        }
        walk(starter, 0)
        return out
    }

    /// Orchestra's mark for every chat whose agent started chats (`sidebarOrchestras`), from the
    /// chats alone: their links, the asks, and the full and over flags on each tree's first chat.
    public static func indicators(_ conversations: [Conversation]) -> [String: OrchestraIndicator] {
        let children = children(conversations)
        let asks = asking(conversations)
        let byID = Dictionary(conversations.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let atWork = { (c: Conversation) in c.orchestra?.atWork ?? false }
        let report = { (c: Conversation) in c.orchestra?.settledReport }
        let endedNotWell = { (c: Conversation) in report(c)?.status == "failed" || report(c)?.status == "interrupted" }
        let unreadByStarter = { (c: Conversation) in report(c).map { !$0.read } ?? false }
        let forThePerson = { (c: Conversation) -> Bool in
            guard let r = report(c), r.status == "failed", r.failureClass == "auth" else { return false }
            let ended = r.at ?? c.turnEndedAt ?? 0
            return c.readAt.map { $0 < ended } ?? true
        }
        let runRests = { (c: Conversation) in c.runID != nil && (c.state == .approval || c.silent) }
        func settled(_ c: Conversation, _ seen: inout Set<String>) -> Bool {
            if atWork(c) || (endedNotWell(c) && unreadByStarter(c)) { return false }
            for k in children[c.id] ?? [] where seen.insert(k.id).inserted {
                if !settled(k, &seen) { return false }
            }
            return true
        }
        var out: [String: OrchestraIndicator] = [:]
        for id in children.keys {
            let nodes = started(under: id, children: children).map(\.conversation)
            let working = nodes.contains { n in
                let asking = (n.orchestra?.isLive ?? false) && asks.contains(n.id)
                let workingChild = (children[n.id] ?? []).contains(where: atWork)
                return !asking && atWork(n) && !runRests(n) && !(workingChild && n.runID == nil && n.orchestra?.held != nil)
            }
            let asking = nodes.filter { asks.contains($0.id) }.count
            let active = nodes.filter { n in
                var seen: Set<String> = [n.id]
                return !settled(n, &seen) && !endedNotWell(n)
            }.count
            let waits = nodes.filter { asks.contains($0.id) || forThePerson($0) }.count
            let full = byID[id]?.orchestraFull ?? false
            let over = byID[id]?.orchestraOver ?? false
            let forYou = waits + (over ? 1 : 0) + (full ? 1 : 0)
            out[id] = OrchestraIndicator(
                count: nodes.count, working: working, active: active, forYou: forYou, asks: asking, full: full, over: over,
                wants: forYou > 0 || asking > 0 || full || over, number: forYou > 0 ? forYou : active > 0 ? active : nodes.count)
        }
        return out
    }

    /// The tree the chat in front draws (`buildNodes`): the chats it started, from its own rows
    /// (live with every summary), with what is under each from `orchestra.chats` once read; in
    /// the order they were made. A fork's memories of the original's chats are not its own.
    public static func nodes(_ rows: [ExecutionSummary], read: [ChatPresence]? = nil) -> [OrchestraNode] {
        let own = rows.filter { $0.chat != nil && $0.chat?.elsewhere == nil }.sorted { $0.startSeq < $1.startSeq }
        let leaf = { (e: ExecutionSummary) in OrchestraNode(chat: e.chat!, execution: e, startedAt: e.startedAt, endedAt: e.endedAt, depth: 0, children: []) }
        guard let read else { return own.map(leaf) }
        let byChat = Dictionary(own.map { ($0.chat!.id, $0) }, uniquingKeysWith: { a, _ in a })
        func from(_ t: ChatPresence, _ depth: Int) -> OrchestraNode {
            let e = depth == 0 ? byChat[t.id] : nil
            var presence = e?.chat ?? t
            presence.under = []
            return OrchestraNode(
                chat: presence, execution: e, startedAt: e?.startedAt ?? t.startedAt, endedAt: e?.endedAt ?? t.endedAt, depth: depth,
                children: t.under.filter { $0.elsewhere == nil }.map { from($0, depth + 1) })
        }
        let top = read.filter { $0.elsewhere == nil }.map { from($0, 0) }
        let seen = Set(top.map(\.id))
        return top + own.filter { !seen.contains($0.chat!.id) }.map(leaf)
    }

    /// Every chat of the tree, depth first, in the tree's order.
    public static func flatten(_ nodes: [OrchestraNode]) -> [OrchestraNode] {
        nodes.flatMap { [$0] + flatten($0.children) }
    }
}

// MARK: The line above the composer

/// What still works in a chat, for the line at the end of its timeline (`lineOf`): its own
/// subagents and processes at work, and the chats its agent started that are at work, with those
/// that failed while that is news and only while the others still work.
public struct WorkLine: Hashable, Sendable {
    /// The chat's own agents first, then its processes, each kind by age.
    public var own: [ExecutionSummary]
    public var chats: [ExecutionSummary]
    public var isEmpty: Bool { own.isEmpty && chats.isEmpty }

    public init(_ executions: [ExecutionSummary]) {
        let live = executions.filter { $0.chat == nil && $0.isLive }
        let started = executions.filter { $0.chat != nil && $0.chat?.elsewhere == nil && $0.chatState != .detached }
        let atWork = started.filter { $0.chatState?.atWork == true }
        let failed = !live.isEmpty || !atWork.isEmpty ? started.filter { $0.chatState == .failed && $0.chat?.unread == true } : []
        own = live.sorted { a, b in a.isProcess != b.isProcess ? !a.isProcess : a.startSeq < b.startSeq }
        chats = (atWork + failed).sorted { $0.startSeq < $1.startSeq }
    }

    static func counted(_ n: Int, _ one: String, _ many: String) -> String { "\(n) \(n == 1 ? one : many)" }

    /// The line's words, the kinds apart: «2 subagenti · 1 processo · 2 chat al lavoro · 1 chiede una risposta».
    public var words: String {
        parts.map(\.text).joined(separator: " · ")
    }
}

// MARK: Messages between chats

/// A message between a chat and the chats it started, or between Bots, as a record carries it
/// (`BotMessage`): the same record sits on both sides, "out" in the sender's journal and "in" in
/// the recipient's. Drawn as a card, never as a bubble.
public struct ChatMessage: Hashable, Sendable {
    public enum Kind: String, Sendable, Hashable {
        case answer, note, task, message
        /// What a card's head says after the peer (`MESSAGE_KIND_LABEL`).
        public var label: String {
            switch self {
            case .answer: "Risposta"
            case .note: "Nota"
            case .task: "Compito"
            case .message: "Messaggio"
            }
        }
    }

    /// true: this conversation received it.
    public var incoming: Bool
    /// The other side: the sender for a received one, every recipient for a sent one.
    public var peers: [String]
    public var text: String
    /// Between a chat and the chats it started; nil for Bots and older journals.
    public var kind: Kind?
    /// The text is not the whole message.
    public var cut: Bool
    public var rest: Bool
    /// A send that joined the started chat's running turn.
    public var joined: Bool
    /// The caller's own tool record this row tells: drawn once, as the card.
    public var call: String?

    public init?(_ item: TimelineItem) {
        guard let raw = item.botMessage?.object, let direction = raw["direction"]?.string, direction == "in" || direction == "out",
              item.agent == nil, item.parentItemId == nil else { return nil }
        incoming = direction == "in"
        peers = (raw["peers"]?.array ?? []).compactMap(\.string)
        let message = raw["text"]?.string ?? ""
        let said = raw["kind"]?.string.flatMap(Kind.init(rawValue:))
        // An old row from a chat: a text that begins «Nota: » is a note.
        kind = said ?? (raw["kind"] == nil && incoming && message.hasPrefix("Nota: ") ? .note : nil)
        cut = raw["cut"]?.bool ?? false
        rest = raw["rest"]?.bool ?? false
        joined = raw["joined"]?.bool ?? false
        call = raw["call"]?.string
        // A received card draws the row's own text when it is whole as loaded and longer than the
        // message (a started chat's whole task); else the message (`cardText`).
        let own = item.text.unicodeScalars.count
        let whole = (item.length ?? Double(own)) <= Double(own)
        text = incoming && whole && own > message.unicodeScalars.count ? item.text : message
    }

    /// The part worth a look on a closed card: its heading, its bold opening, or its first
    /// sentence; `rest` is what follows it (`messageEssence`).
    public var essence: (title: String, rest: String) { Self.essence(text) }

    public static func essence(_ text: String) -> (title: String, rest: String) {
        var t = text.replacingOccurrences(of: "\r", with: "")
        if t.hasPrefix("Nota:") { t = String(t.dropFirst(5)).trimmingCharacters(in: .whitespaces) }
        let lines = t.components(separatedBy: "\n")
        guard let i = lines.firstIndex(where: { !$0.trimmingCharacters(in: .whitespaces).isEmpty }) else { return ("", "") }
        let first = lines[i]
        let after = lines[(i + 1)...].joined(separator: "\n")
        let trimmed = first.trimmingCharacters(in: .whitespaces)
        if trimmed.hasPrefix("#") {
            let title = trimmed.drop { $0 == "#" }.trimmingCharacters(in: .whitespaces)
            if !title.isEmpty { return (title, after) }
        }
        if trimmed.hasPrefix("**"), let close = trimmed.dropFirst(2).range(of: "**") {
            let title = String(trimmed.dropFirst(2)[..<close.lowerBound])
            let tail = trimmed.dropFirst(2)[close.upperBound...].trimmingCharacters(in: .whitespaces)
            if !title.isEmpty { return (title, ([tail] + [after]).filter { !$0.isEmpty }.joined(separator: "\n")) }
        }
        let points = Array(first)
        var depth = 0
        for k in 0..<min(points.count, 170) {
            let ch = points[k]
            if ch == "(" || ch == "[" { depth += 1 } else if ch == ")" || ch == "]" { depth = max(0, depth - 1) } else if ch == "`" { depth = depth > 0 ? depth - 1 : depth + 1 } else if depth == 0, k >= 12, ".!?:".contains(ch), k + 1 == points.count || points[k + 1] == " " {
                let tail = String(points[(k + 1)...]).trimmingCharacters(in: .whitespaces)
                return (String(points[...k]), ([tail] + [after]).filter { !$0.isEmpty }.joined(separator: "\n"))
            }
        }
        if points.count > 150 {
            return (String(points[..<150]) + "…", ([String(points[150...])] + [after]).filter { !$0.isEmpty }.joined(separator: "\n"))
        }
        return (first, after)
    }
}

/// A note of Cadrega's own inside a message the agent was sent: «[Orchestra: …]», «[Task from the
/// chat …]». The person never wrote it; the timeline draws it as a quiet line with Orchestra's
/// mark, and what follows it as the message.
public struct OrchestraNotice: Hashable, Sendable {
    /// What the bracket says, without its «Orchestra:» head.
    public var note: String
    /// What follows the bracket: the started chat's answer, the person's own message, the task.
    public var body: String
    /// The chat the note names («"Title" (key k)»), when it names one.
    public var title: String?
    public var key: String?
    /// A task handed down by a starter («[Task from the chat …]») rather than a note of Orchestra's.
    public var isTask: Bool

    /// The note a text opens with, or nil when it opens with none.
    public init?(_ text: String) {
        let trimmed = text.drop { $0.isWhitespace || $0.isNewline }
        let heads = ["[Orchestra:", "[Task from the chat", "[Lavoro affidato a"]
        guard let head = heads.first(where: { trimmed.hasPrefix($0) }) else { return nil }
        // The bracket closes where its depth returns to zero: a note may quote keys in brackets.
        var depth = 0
        var end: Substring.Index?
        for index in trimmed.indices {
            let ch = trimmed[index]
            if ch == "[" { depth += 1 } else if ch == "]" {
                depth -= 1
                if depth == 0 {
                    end = index
                    break
                }
            }
        }
        guard let end else { return nil }
        let inside = trimmed[trimmed.index(after: trimmed.startIndex)..<end]
        isTask = head != "[Orchestra:"
        note = (head == "[Orchestra:" ? String(inside.dropFirst("Orchestra:".count)) : String(inside)).trimmingCharacters(in: .whitespacesAndNewlines)
        body = String(trimmed[trimmed.index(after: end)...]).trimmingCharacters(in: .whitespacesAndNewlines)
        if let open = note.firstIndex(of: "\""), let close = note[note.index(after: open)...].firstIndex(of: "\"") {
            title = String(note[note.index(after: open)..<close])
        }
        if let range = note.range(of: "(key ") ?? note.range(of: "(id "), let close = note[range.upperBound...].firstIndex(of: ")") {
            key = String(note[range.upperBound..<close])
        }
    }

    /// The note in a line, for the row: its first sentence.
    public var line: String {
        let first = note.components(separatedBy: "\n").first ?? note
        guard let stop = first.range(of: ". ") else { return first }
        return String(first[..<stop.lowerBound]) + "."
    }
}
