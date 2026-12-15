import Foundation
import Observation

// MARK: Turn Plan (Conversation.plan)

public enum TurnPlanStatus: String, Decodable, Hashable, Sendable {
    case pending
    case inProgress = "in_progress"
    case completed

    public init(from decoder: Decoder) throws {
        let raw = (try? decoder.singleValueContainer().decode(String.self))?.lowercased() ?? ""
        switch raw {
        case "done", "completed", "complete": self = .completed
        case "in_progress", "inprogress", "in-progress", "running", "active": self = .inProgress
        default: self = .pending
        }
    }
}

public struct TurnPlanStep: Decodable, Hashable, Sendable, Identifiable {
    public var id: String { "\(status.rawValue):\(content)" }
    public var content: String
    public var status: TurnPlanStatus

    enum CodingKeys: String, CodingKey { case content, step, status }

    public init(content: String, status: TurnPlanStatus) {
        self.content = content
        self.status = status
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        content = c.lenient(String.self, .content) ?? c.lenient(String.self, .step) ?? ""
        status = c.lenient(TurnPlanStatus.self, .status) ?? .pending
    }
}

public struct TurnPlan: Decodable, Hashable, Sendable {
    public var runId: String
    public var turnId: String
    public var source: String
    public var steps: [TurnPlanStep]
    public var offset: Int?
    public var total: Int?
    public var ended: String?
    public var updatedAt: Double

    enum CodingKeys: String, CodingKey { case runId, turnId, source, steps, offset, total, ended, updatedAt }

    public init(runId: String, turnId: String, source: String = "cadrega", steps: [TurnPlanStep], offset: Int? = nil, total: Int? = nil, ended: String? = nil, updatedAt: Double = 0) {
        self.runId = runId
        self.turnId = turnId
        self.source = source
        self.steps = steps
        self.offset = offset
        self.total = total
        self.ended = ended
        self.updatedAt = updatedAt
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        runId = c.lenient(String.self, .runId) ?? ""
        turnId = c.lenient(String.self, .turnId) ?? ""
        source = c.lenient(String.self, .source) ?? "provider"
        steps = c.lossy(TurnPlanStep.self, .steps).filter { !$0.content.isEmpty }
        offset = c.number(.offset).map(Int.init)
        total = c.number(.total).map(Int.init)
        ended = c.lenient(String.self, .ended)
        updatedAt = c.number(.updatedAt) ?? 0
    }

    public var isOpen: Bool { ended == nil }
    public var completedCount: Int { steps.filter { $0.status == .completed }.count + (offset ?? 0) }
    public var totalCount: Int { max(total ?? steps.count, steps.count) }
    public var progressLabel: String {
        let activeIdx = steps.firstIndex(where: { $0.status == .inProgress }).map { $0 + 1 + (offset ?? 0) }
        let at = activeIdx ?? min(completedCount, totalCount)
        return "\(at) di \(totalCount)"
    }
}

// MARK: Git Summary (git.summary)

public struct GitSummary: Decodable, Hashable, Sendable {
    public var branch: String
    public var additions: Int
    public var deletions: Int
    public var files: Int
    public var partial: Bool

    enum CodingKeys: String, CodingKey { case branch, additions, deletions, files, partial }

    public init(branch: String, additions: Int, deletions: Int, files: Int, partial: Bool = false) {
        self.branch = branch
        self.additions = additions
        self.deletions = deletions
        self.files = files
        self.partial = partial
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        branch = c.lenient(String.self, .branch) ?? ""
        additions = c.number(.additions).map(Int.init) ?? 0
        deletions = c.number(.deletions).map(Int.init) ?? 0
        files = c.number(.files).map(Int.init) ?? 0
        partial = c.lenient(Bool.self, .partial) ?? false
    }

    public var hasChanges: Bool { additions > 0 || deletions > 0 || files > 0 }
}

// MARK: Environment Resources (environment.list)

public struct ListeningPort: Decodable, Hashable, Sendable, Identifiable {
    public var id: Int { port }
    public var port: Int
    public var since: Double

    enum CodingKeys: String, CodingKey { case port, since }

    public init(port: Int, since: Double = 0) {
        self.port = port
        self.since = since
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        port = c.number(.port).map(Int.init) ?? 0
        since = c.number(.since) ?? 0
    }
}

public struct EnvironmentUsage: Decodable, Hashable, Sendable {
    public var memoryMb: Double
    public var cpu: Double
    public var heavy: String?

    enum CodingKeys: String, CodingKey { case memoryMb, cpu, heavy }

    public init(memoryMb: Double, cpu: Double, heavy: String? = nil) {
        self.memoryMb = memoryMb
        self.cpu = cpu
        self.heavy = heavy
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        memoryMb = c.number(.memoryMb) ?? 0
        cpu = c.number(.cpu) ?? 0
        heavy = c.lenient(String.self, .heavy)
    }

    public var isHeavy: Bool { heavy != nil }

    public var label: String {
        var parts: [String] = []
        if memoryMb >= 1024 {
            parts.append(String(format: "%.1f GB", memoryMb / 1024))
        } else if memoryMb >= 1 {
            parts.append("\(Int(memoryMb.rounded())) MB")
        }
        if cpu >= 1 {
            parts.append("\(Int(cpu.rounded()))%")
        }
        return parts.joined(separator: " · ")
    }
}

public struct EnvironmentResource: Decodable, Hashable, Sendable, Identifiable {
    public var id: String
    public var conversationId: String
    public var terminalId: String?
    public var kind: String
    public var source: String
    public var title: String
    public var command: String?
    public var cwd: String?
    public var pid: Int
    public var status: String
    public var startedAt: Double
    public var exitCode: Int?
    public var ports: [Int]
    public var startedBy: String?
    public var listening: [ListeningPort]
    public var usage: EnvironmentUsage?

    enum CodingKeys: String, CodingKey {
        case id, conversationId, terminalId, kind, source, title, command, cwd, pid, status, startedAt, exitCode, ports, startedBy, listening, usage
    }

    public init(
        id: String,
        conversationId: String,
        terminalId: String? = nil,
        kind: String,
        source: String = "agent",
        title: String,
        command: String? = nil,
        cwd: String? = nil,
        pid: Int = 0,
        status: String = "running",
        startedAt: Double = 0,
        exitCode: Int? = nil,
        ports: [Int] = [],
        startedBy: String? = nil,
        listening: [ListeningPort] = [],
        usage: EnvironmentUsage? = nil
    ) {
        self.id = id
        self.conversationId = conversationId
        self.terminalId = terminalId
        self.kind = kind
        self.source = source
        self.title = title
        self.command = command
        self.cwd = cwd
        self.pid = pid
        self.status = status
        self.startedAt = startedAt
        self.exitCode = exitCode
        self.ports = ports
        self.startedBy = startedBy
        self.listening = listening
        self.usage = usage
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        conversationId = c.lenient(String.self, .conversationId) ?? ""
        terminalId = c.lenient(String.self, .terminalId)
        kind = c.lenient(String.self, .kind) ?? "terminal"
        source = c.lenient(String.self, .source) ?? "agent"
        title = c.lenient(String.self, .title) ?? ""
        command = c.lenient(String.self, .command)
        cwd = c.lenient(String.self, .cwd)
        pid = c.number(.pid).map(Int.init) ?? 0
        status = c.lenient(String.self, .status) ?? "running"
        startedAt = c.number(.startedAt) ?? 0
        exitCode = c.number(.exitCode).map(Int.init)
        ports = c.lossy(Int.self, .ports)
        startedBy = c.lenient(String.self, .startedBy)
        listening = c.lossy(ListeningPort.self, .listening)
        usage = c.lenient(EnvironmentUsage.self, .usage)
    }

    public var isLive: Bool { status != "exited" }
    public var allPorts: [Int] {
        var set = Set(ports)
        for item in listening where item.port > 0 { set.insert(item.port) }
        return set.sorted()
    }
    public var hasServerPorts: Bool { !allPorts.isEmpty || kind == "server" }
    public var displayTitle: String {
        if !title.isEmpty { return title }
        if let command, !command.isEmpty { return command }
        return kind == "server" ? "Server" : "Terminale"
    }
}

public struct EnvironmentSnapshot: Decodable, Hashable, Sendable {
    public var resources: [EnvironmentResource]
    public var discoveryError: String?

    enum CodingKeys: String, CodingKey { case resources, discoveryError }

    public init(resources: [EnvironmentResource] = [], discoveryError: String? = nil) {
        self.resources = resources
        self.discoveryError = discoveryError
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        resources = c.lossy(EnvironmentResource.self, .resources)
        discoveryError = c.lenient(String.self, .discoveryError)
    }

    /// Mirrors Desktop `ActivityPanel.tsx`: commands in managed terminals plus standalone servers.
    public var liveProcesses: [EnvironmentResource] {
        let live = resources.filter(\.isLive)
        let commands = live.filter { $0.kind == "terminal" && ($0.command?.isEmpty == false) }
        let standalone = live.filter { r in
            r.kind == "server" && !commands.contains(where: { $0.terminalId != nil && $0.terminalId == r.terminalId })
        }
        return (commands + standalone).sorted { $0.startedAt < $1.startedAt }
    }

    /// Live listening servers across terminals and standalone processes.
    public var liveServers: [EnvironmentResource] {
        resources.filter { $0.isLive && $0.hasServerPorts }.sorted { $0.startedAt < $1.startedAt }
    }
}

// MARK: CoreClient RPCs for Riepilogo / Ambiente

extension CoreClient {
    public func gitSummary(cwd: String) async throws -> GitSummary? {
        try await callOptional("git.summary", ["cwd": .string(cwd)], as: GitSummary.self)
    }

    public func environmentList(conversationID: String) async throws -> EnvironmentSnapshot {
        try await call("environment.list", ["conversationId": .string(conversationID)])
    }

    public func environmentStop(conversationID: String, resourceID: String) async throws {
        try await perform("environment.stop", ["conversationId": .string(conversationID), "id": .string(resourceID)])
    }
}

// MARK: Live Summary Loader

/// Loads and refreshes a chat's Riepilogo / Ambiente data (git branch & diff, live servers,
/// background processes, Orchestra tree, media and widgets).
@MainActor
@Observable
public final class ChatSummaryModel {
    public let conversationID: String

    public private(set) var git: GitSummary?
    public private(set) var environment = EnvironmentSnapshot()
    public private(set) var orchestra: OrchestraChats?
    public private(set) var media: [ChatMedia] = []
    public private(set) var widgets: [WidgetEntry] = []
    public private(set) var loading = false
    public private(set) var loaded = false
    public private(set) var stoppingIDs: Set<String> = []
    public var errorMessage: String?

    @ObservationIgnored private var loadTask: Task<Void, Never>?
    @ObservationIgnored private var lastRefreshedAt: Date?

    public init(conversationID: String) {
        self.conversationID = conversationID
    }

    /// Optimistically warms summary & orchestra data if stale or never loaded, without interrupting an active fetch.
    public func warmIfNeeded(computer: Computer, chat: Conversation?, ttl: TimeInterval = 12) {
        if loading { return }
        if loaded, let last = lastRefreshedAt, Date().timeIntervalSince(last) < ttl { return }
        refresh(computer: computer, chat: chat)
    }

    public func refresh(computer: Computer, chat: Conversation?) {
        loadTask?.cancel()
        if computer.kind == .preview {
            git = chat.flatMap { $0.projectless ? nil : DemoData.gitSummary(cwd: $0.cwd) }
            environment = DemoData.environment(conversationID)
            media = DemoData.chatMedia(conversationID)
            loaded = true
            loading = false
            lastRefreshedAt = Date()
            return
        }
        guard let client = computer.client else {
            loaded = true
            return
        }
        loading = true
        let cwd = (chat?.projectless == false) ? chat?.cwd : nil
        let chatID = conversationID
        loadTask = Task { [weak self] in
            async let gitRes: GitSummary? = {
                guard let cwd, !cwd.isEmpty else { return nil }
                return try? await client.gitSummary(cwd: cwd)
            }()
            async let envRes: EnvironmentSnapshot? = try? await client.environmentList(conversationID: chatID)
            async let orchRes: OrchestraChats? = try? await client.orchestraChats(conversationID: chatID)
            async let mediaRes: [ChatMedia]? = try? await client.mediaList(conversationID: chatID)
            async let widgetsRes: WidgetPage? = try? await client.widgetsList(limit: 40)

            let (g, e, o, m, w) = await (gitRes, envRes, orchRes, mediaRes, widgetsRes)
            guard !Task.isCancelled, let self else { return }
            if let g { self.git = g }
            if let e { self.environment = e }
            if let o { self.orchestra = o }
            if let m { self.media = m }
            if let w {
                self.widgets = w.widgets.filter { $0.conversationID == chatID }
            }
            self.loading = false
            self.loaded = true
            self.lastRefreshedAt = Date()
        }
    }

    public func stop() {
        loadTask?.cancel()
        loadTask = nil
        loading = false
    }

    public func stopResource(_ resource: EnvironmentResource, computer: Computer) async {
        stoppingIDs.insert(resource.id)
        defer { stoppingIDs.remove(resource.id) }
        if computer.kind == .preview {
            environment.resources.removeAll { $0.id == resource.id }
            return
        }
        guard let client = computer.client else { return }
        do {
            try await client.environmentStop(conversationID: conversationID, resourceID: resource.id)
            if let fresh = try? await client.environmentList(conversationID: conversationID) {
                environment = fresh
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
