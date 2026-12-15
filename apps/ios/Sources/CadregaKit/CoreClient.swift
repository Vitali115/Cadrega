import Foundation

/// Where a Computer's core is reached from this iPhone: the loopback door of the Connect bridge
/// (`local_base_url` + `local_token` of a paired Computer), or a core's own address for a direct
/// connection (the Simulator shares the Mac's loopback: `Cadrega 3: http://127.0.0.1:<port>/#<token>`).
public struct CoreEndpoint: Hashable, Sendable {
    public var baseURL: URL
    public var token: String
    /// A core reached directly reads the event socket's credential from `?token=`; the bridge reads
    /// the bearer header and strips any token from the query.
    public var direct: Bool

    public init(baseURL: URL, token: String, direct: Bool) {
        self.baseURL = baseURL
        self.token = token
        self.direct = direct
    }

    /// `http://127.0.0.1:<port>/#<token>`, or the whole line the core prints when it runs on its own
    /// (core-client client.rs `Endpoint::parse`). Only loopback: the core listens there alone.
    public static func parse(_ address: String) -> CoreEndpoint? {
        var text = address.trimmingCharacters(in: .whitespacesAndNewlines)
        if let range = text.range(of: "Cadrega 3:") { text = String(text[range.upperBound...]).trimmingCharacters(in: .whitespaces) }
        guard let hash = text.firstIndex(of: "#") else { return nil }
        let url = String(text[..<hash])
        let token = String(text[text.index(after: hash)...]).trimmingCharacters(in: .whitespacesAndNewlines)
        guard url.hasPrefix("http://127.0.0.1:"), !token.isEmpty, !token.contains(where: \.isWhitespace) else { return nil }
        let portText = url.dropFirst("http://127.0.0.1:".count).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let port = UInt16(portText), port > 0, let base = URL(string: "http://127.0.0.1:\(port)") else { return nil }
        return CoreEndpoint(baseURL: base, token: token, direct: true)
    }
}

public enum CoreError: LocalizedError, Sendable, Equatable {
    case unauthorized
    case forbidden(String)
    case rejected(String)
    case conflict(String)
    case tooLarge(String)
    case http(Int, String)
    case transport(String)
    case decode(String)
    case offline

    public var errorDescription: String? {
        switch self {
        case .unauthorized: "Il Computer ha un'altra chiave: ricollegalo."
        case .forbidden(let m): m
        case .rejected(let m): m
        case .conflict(let m): m
        case .tooLarge(let m): m
        case .http(let status, let m): m.isEmpty ? "HTTP \(status)" : m
        case .transport(let m): m
        case .decode(let m): "Risposta illeggibile: \(m)"
        case .offline: "Il Computer non è collegato."
        }
    }

    /// The error a status says (core-client error.rs `from_status`).
    static func from(status: Int, body: Data) -> CoreError {
        let object = (try? JSONDecoder().decode(JSONValue.self, from: mendSurrogates(body)))
        let message = object?["error"]?.string ?? String(decoding: body.prefix(512), as: UTF8.self)
        switch status {
        case 401: return .unauthorized
        case 403: return .forbidden(message)
        case 409: return .conflict(message)
        case 413: return .tooLarge(message)
        case 400: return .rejected(message)
        default: return .http(status, message)
        }
    }
}

/// The core's commands: `POST /rpc` with `{ method, ...params }`, answered `{ result }` or `{ error }`
/// (packages/core/src/server.ts). One per Computer; cheap to share.
public final class CoreClient: Sendable {
    public let endpoint: CoreEndpoint
    /// Identifies this app's live connection: what the core holds for a window is held under it.
    public let clientID: String
    let session: URLSession

    public init(endpoint: CoreEndpoint, clientID: String = UUID().uuidString.lowercased()) {
        self.endpoint = endpoint
        self.clientID = clientID
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 60
        configuration.timeoutIntervalForResource = 30 * 60
        configuration.httpMaximumConnectionsPerHost = 6
        configuration.waitsForConnectivity = false
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        session = URLSession(configuration: configuration)
    }

    /// What /rpc reads at most, in JavaScript's characters (UTF-16 units).
    static let rpcLimit = 256_000

    static func body(_ method: String, _ params: [String: JSONValue]) throws -> Data {
        var object = params
        object["method"] = .string(method)
        let data = try JSONEncoder().encode(JSONValue.object(object))
        if data.count > rpcLimit, String(decoding: data, as: UTF8.self).utf16.count > rpcLimit {
            throw CoreError.tooLarge("\(method): un comando è limitato a \(rpcLimit) caratteri")
        }
        return data
    }

    func request(path: String, method: String = "POST", timeout: TimeInterval = 60) -> URLRequest {
        var request = URLRequest(url: endpoint.baseURL.appending(path: path))
        request.httpMethod = method
        request.timeoutInterval = timeout
        request.setValue("Bearer \(endpoint.token)", forHTTPHeaderField: "Authorization")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        return request
    }

    /// Runs a command; the answer's `result` as raw data (`null` when absent).
    @concurrent
    public func callData(_ method: String, _ params: [String: JSONValue] = [:], timeout: TimeInterval = 60) async throws -> Data {
        var request = request(path: "/rpc", timeout: timeout)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try Self.body(method, params)
        let (data, response) = try await transport { try await self.session.data(for: request) }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if method == "mobile.botVoice.update" {
            // Preserve the typed refusal here. Other commands keep their own 409 semantics.
            if status == 403 { throw BotVoiceRefusal.forbidden }
            if status == 409, let body = try? JSONDecoder().decode(JSONValue.self, from: mendSurrogates(data)),
               let code = body["conflict"]?["code"]?.string, let refusal = BotVoiceRefusal(rawValue: code) {
                throw refusal
            }
        }
        guard status == 200 else { throw CoreError.from(status: status, body: data) }
        return data
    }

    /// Runs a command and reads its `result` as `T`.
    @concurrent
    public func call<T: Decodable & Sendable>(_ method: String, _ params: [String: JSONValue] = [:], as type: T.Type = T.self, timeout: TimeInterval = 60) async throws -> T {
        let data = try await callData(method, params, timeout: timeout)
        do {
            let envelope = try JSONDecoder().decode(Envelope<T>.self, from: mendSurrogates(data))
            if let error = envelope.error { throw CoreError.rejected(error) }
            guard let result = envelope.result else { throw CoreError.decode("\(method): nessun risultato") }
            return result
        } catch let error as CoreError {
            throw error
        } catch {
            throw CoreError.decode("\(method): \(error)")
        }
    }

    /// Runs a command whose `result` may be null (a document never saved yet).
    @concurrent
    public func callOptional<T: Decodable & Sendable>(_ method: String, _ params: [String: JSONValue] = [:], as type: T.Type = T.self) async throws -> T? {
        let data = try await callData(method, params)
        do {
            let envelope = try JSONDecoder().decode(Envelope<T>.self, from: mendSurrogates(data))
            if let error = envelope.error { throw CoreError.rejected(error) }
            return envelope.result
        } catch let error as CoreError {
            throw error
        } catch {
            throw CoreError.decode("\(method): \(error)")
        }
    }

    /// Runs a command whose answer does not matter beyond its success.
    @concurrent
    public func perform(_ method: String, _ params: [String: JSONValue] = [:], timeout: TimeInterval = 60) async throws {
        let data = try await callData(method, params, timeout: timeout)
        if let error = (try? JSONDecoder().decode(JSONValue.self, from: mendSurrogates(data)))?["error"]?.string {
            throw CoreError.rejected(error)
        }
    }

    struct Envelope<T: Decodable>: Decodable {
        var result: T?
        var error: String?
    }

    private func transport<R>(_ work: () async throws -> R) async throws -> R {
        do {
            return try await work()
        } catch let error as CoreError {
            throw error
        } catch is CancellationError {
            throw CancellationError()
        } catch let error as URLError where error.code == .cancelled {
            throw CancellationError()
        } catch {
            throw CoreError.transport(error.localizedDescription)
        }
    }

    // MARK: Uploads and files

    /// A file's bytes sent to the core (`POST /attachments?name=…`), answered with its id.
    @concurrent
    public func upload(_ data: Data, name: String, mimeType: String) async throws -> AttachmentInfo {
        var components = URLComponents(url: endpoint.baseURL.appending(path: "/attachments"), resolvingAgainstBaseURL: false)!
        components.queryItems = [URLQueryItem(name: "name", value: name)]
        var request = URLRequest(url: components.url!)
        request.httpMethod = "POST"
        request.timeoutInterval = 30 * 60
        request.setValue("Bearer \(endpoint.token)", forHTTPHeaderField: "Authorization")
        request.setValue(mimeType, forHTTPHeaderField: "Content-Type")
        let (body, response) = try await transport { try await self.session.upload(for: request, from: data) }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else { throw CoreError.from(status: status, body: body) }
        guard let result = try JSONDecoder().decode(Envelope<AttachmentInfo>.self, from: body).result else { throw CoreError.decode("attachments: nessun risultato") }
        return result
    }

    /// An attachment's bytes (`GET /attachments/<id>`), or its thumbnail.
    @concurrent
    public func attachment(_ id: String, thumbnail: Bool = false) async throws -> Data {
        let request = request(path: thumbnail ? "/attachments/\(id)/thumb" : "/attachments/\(id)", method: "GET")
        let (data, response) = try await transport { try await self.session.data(for: request) }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else { throw CoreError.from(status: status, body: data) }
        return data
    }

    /// The live events' socket address and request (`/events?conversationId=…&client=…`).
    public func eventsRequest(conversationID: String) -> URLRequest {
        var components = URLComponents(url: endpoint.baseURL.appending(path: "/events"), resolvingAgainstBaseURL: false)!
        components.scheme = endpoint.baseURL.scheme == "https" ? "wss" : "ws"
        var query = [URLQueryItem(name: "conversationId", value: conversationID), URLQueryItem(name: "client", value: clientID)]
        if endpoint.direct { query.append(URLQueryItem(name: "token", value: endpoint.token)) }
        components.queryItems = query
        var request = URLRequest(url: components.url!)
        if !endpoint.direct { request.setValue("Bearer \(endpoint.token)", forHTTPHeaderField: "Authorization") }
        request.timeoutInterval = 15
        return request
    }

    public func invalidate() { session.invalidateAndCancel() }
}

// MARK: The commands this app sends, in the forms the contracts and the Connect door read.

extension CoreClient {
    public func bootstrap() async throws -> Bootstrap { try await call("bootstrap") }

    public func sidebarGet() async throws -> SidebarSnapshot? { try await callOptional("sidebar.get", as: SidebarSnapshot.self) }

    /// The catalog as the Computer holds it: never asked anew from another Mac (the Connect door refuses `refresh`).
    public func modelsList() async throws -> ModelCatalog { try await call("models.list", timeout: 90) }

    public func loadoutGet() async throws -> Loadout? { try await callOptional("loadout.get", as: Loadout.self) }

    /// The Mac's appearance, of which the iPhone reads the providers' order, colours and hidden ones.
    public func appearanceGet() async throws -> AppearanceDocument? { try await callOptional("appearance.get", as: AppearanceDocument.self) }

    /// A chat's agents, background processes and started chats, each with what it is doing.
    public func executionsList(conversationID: String) async throws -> [ExecutionSummary] {
        try await call("executions.list", ["conversationId": .string(conversationID)], as: LossyArray<ExecutionSummary>.self).elements
    }

    /// The chats a chat's agent started, theirs under them, and where the tree stands.
    public func orchestraChats(conversationID: String) async throws -> OrchestraChats {
        try await call("orchestra.chats", ["conversationId": .string(conversationID)])
    }

    /// The latest records of one agent's lane (`scope`: its execution's id).
    public func lanePage(conversationID: String, scope: String, limit: Int = 60) async throws -> TimelinePage {
        try await call("timeline.page", ["conversationId": .string(conversationID), "limit": .number(Double(min(max(limit, 1), 100))), "scope": .string(scope)])
    }

    /// Reads a chat's pull requests again when they are stale; the lists arrive as a push.
    public func pullRequestsRefresh(conversationID: String) async throws {
        try await perform("pullRequests.refresh", ["conversationId": .string(conversationID)])
    }

    /// Asks the core to refresh the context usage snapshot for a chat (`context.refresh`).
    public func contextRefresh(conversationID: String) async throws {
        try await perform("context.refresh", ["conversationId": .string(conversationID)])
    }

    public func timelinePage(conversationID: String, before: Double? = nil, limit: Int = 60) async throws -> TimelinePage {
        var params: [String: JSONValue] = ["conversationId": .string(conversationID), "limit": .number(Double(min(max(limit, 1), 100))), "wholeRuns": true, "scope": .string("root")]
        if let before { params["before"] = .number(before) }
        return try await call("timeline.page", params)
    }

    /// A message to a chat. `selection` only for the chat this message makes: an existing one runs on its own.
    /// `replyTo`: the message of this chat the new one answers.
    public func runStart(conversationID: String, text: String, attachments: [String], selection: ModelSelection?, replyTo: String? = nil) async throws {
        try await perform("run.start", Self.runStartParams(conversationID: conversationID, text: text, attachments: attachments, selection: selection, replyTo: replyTo))
    }

    static func runStartParams(conversationID: String, text: String, attachments: [String], selection: ModelSelection?, replyTo: String?) -> [String: JSONValue] {
        var params: [String: JSONValue] = ["conversationId": .string(conversationID), "text": .string(text), "attachments": .array(attachments.map { .string($0) })]
        if let selection { params["selection"] = selection.json }
        if let replyTo { params["replyTo"] = .string(replyTo) }
        return params
    }

    /// An emoji left on a message by the person (`on`), or taken away. Answers the message's reactions.
    @discardableResult
    public func react(conversationID: String, itemID: String, emoji: String, on: Bool) async throws -> JSONValue {
        try await call("item.react", Self.reactParams(conversationID: conversationID, itemID: itemID, emoji: emoji, on: on))
    }

    static func reactParams(conversationID: String, itemID: String, emoji: String, on: Bool) -> [String: JSONValue] {
        ["conversationId": .string(conversationID), "itemId": .string(itemID), "emoji": .string(emoji), "on": .bool(on)]
    }

    /// A message queued behind the running turn (wire 4's Outbox).
    @discardableResult
    public func queueAdd(conversationID: String, text: String, attachments: [String], replyTo: String? = nil) async throws -> QueuedMessage {
        var params: [String: JSONValue] = ["id": .string(UUID().uuidString.lowercased()), "conversationId": .string(conversationID), "text": .string(text), "attachments": .array(attachments.map { .string($0) })]
        if let replyTo { params["replyTo"] = .string(replyTo) }
        return try await call("queue.add", params)
    }

    /// A queued message sent now into the running turn («steer»), or held for the next turn.
    @discardableResult
    public func queueSend(conversationID: String, queueID: String, revision: UInt64, steer: Bool, retryUncertain: Bool = false) async throws -> QueuedMessage {
        var params: [String: JSONValue] = [
            "conversationId": .string(conversationID),
            "id": .string(queueID),
            "revision": .number(Double(revision)),
            "mode": .string(steer ? "steer" : "next_turn")
        ]
        if retryUncertain { params["retryUncertain"] = .bool(true) }
        return try await call("queue.send", params)
    }

    @discardableResult
    public func queueRemove(conversationID: String, queueID: String, revision: UInt64) async throws -> QueuedMessage {
        try await call("queue.remove", ["conversationId": .string(conversationID), "id": .string(queueID), "revision": .number(Double(revision))])
    }

    /// Wire 4: the Stop of the object shown, never of the chat as a whole.
    public func runCancel(conversationID: String, target: StopTarget) async throws -> StopAnswer {
        try await call("run.cancel", ["conversationId": .string(conversationID), "target": target.json])
    }

    /// A permission's choice (its `optionId`), or a questionnaire's answers.
    public func approvalResolve(_ approval: Approval, option: PermissionOption) async throws {
        try await perform("approval.resolve", ["conversationId": .string(approval.conversationID), "runId": .string(approval.runID), "id": .string(approval.id), "allow": .bool(option.allow), "optionId": .string(option.id)])
    }

    public func approvalAnswer(_ approval: Approval, answers: [String: [String]], skipped: [String], details: String = "") async throws {
        var values: [String: JSONValue] = [:]
        for question in approval.questions {
            guard let picked = answers[question.id], !picked.isEmpty else { continue }
            values[question.id] = question.multiSelect == true ? .array(picked.map { .string($0) }) : .string(picked[0])
        }
        try await perform("approval.resolve", [
            "conversationId": .string(approval.conversationID), "runId": .string(approval.runID), "id": .string(approval.id),
            "allow": true, "answers": .object(values), "skipped": .array(skipped.map { .string($0) }), "details": .string(details), "attachments": [],
        ])
    }

    public func approvalDecline(_ approval: Approval) async throws {
        try await perform("approval.resolve", ["conversationId": .string(approval.conversationID), "runId": .string(approval.runID), "id": .string(approval.id), "allow": false])
    }

    /// A new chat (wire 4's recoverable creation: always with its attempt's `launchId` and the model
    /// shown). From another Mac a chat is born at that Computer's own permission level: `permissions`
    /// goes only to a core reached directly.
    public func conversationCreate(cwd: String?, nameHint: String, selection: ModelSelection, permissions: [String: String]?, launchID: String) async throws -> Conversation {
        var params: [String: JSONValue] = ["provider": .string(selection.provider.rawValue), "launchId": .string(launchID), "selection": selection.json]
        if let instance = selection.providerInstanceID { params["providerInstanceId"] = .string(instance) }
        if let cwd, !cwd.isEmpty {
            params["cwd"] = .string(cwd)
        } else {
            params["projectless"] = true
            params["nameHint"] = .string(String(nameHint.prefix(4000)))
        }
        if endpoint.direct, let permissions, !permissions.isEmpty {
            params["permissions"] = .object(permissions.mapValues { .string($0) })
        }
        return try await call("conversation.create", params)
    }

    /// The model of a chat that is there.
    public func conversationConfigure(conversationID: String, selection: ModelSelection) async throws -> Conversation {
        var params: [String: JSONValue] = ["conversationId": .string(conversationID), "provider": .string(selection.provider.rawValue), "model": .string(selection.model), "effort": .string(selection.effort), "fast": .bool(selection.fast)]
        if let instance = selection.providerInstanceID { params["providerInstanceId"] = .string(instance) }
        return try await call("conversation.configure", params)
    }

    /// A chat's permission level for its provider, exactly `{conversationId, provider, mode}`.
    public func permissionsConfigure(conversationID: String, provider: ProviderID, mode: String) async throws {
        try await perform("permissions.configure", ["conversationId": .string(conversationID), "provider": .string(provider.rawValue), "mode": .string(mode)])
    }

    public func conversationRename(conversationID: String, title: String) async throws -> Conversation {
        try await call("conversation.rename", ["conversationId": .string(conversationID), "title": .string(title)])
    }

    /// Wire 4: the chat was shown up to its outcome `through`.
    public func conversationRead(conversationID: String, through: UInt64) async throws {
        try await perform("conversation.read", ["conversationId": .string(conversationID), "through": .number(Double(through))])
    }

    public func conversationMarkUnread(conversationID: String) async throws {
        try await perform("conversation.read", ["conversationId": .string(conversationID), "unread": true])
    }

    /// Changes to the arrangement. A pin or an archive goes alone and unnumbered (wire 4's flag form);
    /// «Per dopo»'s ops go as a batch without a client sequence, which the core applies at once.
    public func sidebarApply(_ ops: [SidebarOp]) async throws {
        try await perform("sidebar.apply", ["ops": .array(ops.map(\.json))])
    }

    // The row's menu, one command each (`sidebar.apply` with one op).

    public func chatPin(_ conversationID: String, pinned: Bool) async throws {
        try await sidebarApply([.pin(id: conversationID, pinned: pinned)])
    }

    public func chatArchive(_ conversationID: String, archived: Bool) async throws {
        try await sidebarApply([.archive(id: conversationID, archived: archived)])
    }

    /// «Per dopo»: saved at `at` (ms since the epoch), or taken out.
    public func chatLater(_ conversationID: String, later: Bool, at: Double) async throws {
        try await sidebarApply([.later(id: conversationID, later: later, at: at)])
    }

    /// «Ricordamelo»: the reminder at `until`; nil takes the time away and leaves the chat saved.
    public func chatRemind(_ conversationID: String, until: Double?, at: Double) async throws {
        try await sidebarApply([.remind(id: conversationID, until: until, at: at)])
    }

    /// A reminder taken: the chat leaves «Per dopo» if its reminder has come by `at`.
    public func chatLaterTake(_ conversationID: String, at: Double) async throws {
        try await sidebarApply([.laterTake(id: conversationID, at: at)])
    }

    public func projectPin(_ cwd: String, pinned: Bool) async throws {
        try await sidebarApply([.pinProject(cwd: cwd, pinned: pinned)])
    }
}
