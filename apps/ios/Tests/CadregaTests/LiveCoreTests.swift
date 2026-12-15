import CryptoKit
import Foundation
import Network
import Testing
@testable import Cadrega

/// A core on the loopback, small: `/rpc` answered by method, `/attachments` taking bytes, and
/// `/events` upgraded to a WebSocket that answers pings and sends what the test pushes. Requests
/// are kept for the test to read.
final class FakeCore: @unchecked Sendable {
    struct Request {
        var method: String
        var path: String
        var headers: [String: String]
        var body: Data
    }

    let answersPings: Bool

    init(answersPings: Bool = true) { self.answersPings = answersPings }

    private let queue = DispatchQueue(label: "fake-core")
    private let lock = NSLock()
    private var listener: NWListener?
    private var sockets: [NWConnection] = []
    private var kept: [Request] = []
    var answers: [String: String] = [:]
    /// Optional scripted replies, including structured HTTP errors. Set before start().
    var rpc: (@Sendable (JSONValue) -> (status: String, body: String)?)?
    /// Files served to a GET with the bearer, by path (the query aside).
    var files: [String: (type: String, body: Data)] = [:]

    var requests: [Request] { lock.withLock { kept } }
    var socketCount: Int { lock.withLock { sockets.count } }

    func start() async throws -> UInt16 {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        let listener = try NWListener(using: parameters)
        self.listener = listener
        listener.newConnectionHandler = { [weak self] connection in
            guard let self else { return }
            connection.start(queue: self.queue)
            self.readRequest(connection, buffer: Data())
        }
        return try await withCheckedThrowingContinuation { (done: CheckedContinuation<UInt16, Error>) in
            let once = Once()
            listener.stateUpdateHandler = { state in
                switch state {
                case .ready:
                    if once.take() { done.resume(returning: listener.port?.rawValue ?? 0) }
                case .failed(let error):
                    if once.take() { done.resume(throwing: error) }
                default: break
                }
            }
            listener.start(queue: queue)
        }
    }

    func stop() {
        listener?.cancel()
        lock.withLock { sockets.forEach { $0.cancel() }; sockets = [] }
    }

    /// A text frame to every open socket.
    func push(_ text: String) {
        let frame = Self.frame(opcode: 0x1, payload: Data(text.utf8))
        for socket in lock.withLock({ sockets }) { socket.send(content: frame, completion: .contentProcessed { _ in }) }
    }

    /// Every socket cut, as a network break would.
    func dropSockets() {
        let cut = lock.withLock { () -> [NWConnection] in
            let all = sockets
            sockets = []
            return all
        }
        cut.forEach { $0.cancel() }
    }

    private func readRequest(_ connection: NWConnection, buffer: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 1 << 20) { [weak self] data, _, complete, error in
            guard let self else { return }
            var buffer = buffer
            if let data { buffer.append(data) }
            guard let end = buffer.range(of: Data("\r\n\r\n".utf8)) else {
                if error == nil && !complete { self.readRequest(connection, buffer: buffer) } else { connection.cancel() }
                return
            }
            let head = String(decoding: buffer[..<end.lowerBound], as: UTF8.self).components(separatedBy: "\r\n")
            let line = head.first?.split(separator: " ").map(String.init) ?? []
            var headers: [String: String] = [:]
            for header in head.dropFirst() {
                guard let colon = header.firstIndex(of: ":") else { continue }
                headers[header[..<colon].lowercased()] = header[header.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            }
            let length = Int(headers["content-length"] ?? "0") ?? 0
            let body = buffer[end.upperBound...]
            if body.count < length {
                self.readRequest(connection, buffer: buffer)
                return
            }
            let request = Request(method: line.first ?? "", path: line.count > 1 ? line[1] : "", headers: headers, body: Data(body.prefix(length)))
            self.lock.withLock { self.kept.append(request) }
            self.answer(request, on: connection)
        }
    }

    private func answer(_ request: Request, on connection: NWConnection) {
        if request.path.hasPrefix("/events"), request.headers["upgrade"]?.lowercased() == "websocket", let key = request.headers["sec-websocket-key"] {
            let accept = Data(Insecure.SHA1.hash(data: Data((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").utf8))).base64EncodedString()
            let head = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: \(accept)\r\n\r\n"
            connection.send(content: Data(head.utf8), completion: .contentProcessed { _ in })
            lock.withLock { sockets.append(connection) }
            readFrames(connection, buffer: Data())
            return
        }
        if request.method == "GET", let file = files[String(request.path.split(separator: "?").first ?? "")] {
            let allowed = request.headers["authorization"] == "Bearer secret"
            let payload = allowed ? file.body : Data(#"{"error":"Unauthorized"}"#.utf8)
            let head = "HTTP/1.1 \(allowed ? "200 OK" : "401 Unauthorized")\r\nContent-Type: \(allowed ? file.type : "application/json")\r\nContent-Length: \(payload.count)\r\nConnection: close\r\n\r\n"
            connection.send(content: Data(head.utf8) + payload, completion: .contentProcessed { _ in connection.cancel() })
            return
        }
        let status: String
        let body: String
        if request.path == "/rpc" {
            let command = (try? JSONDecoder().decode(JSONValue.self, from: request.body)) ?? .null
            let method = command["method"]?.string ?? ""
            if request.headers["authorization"] != "Bearer secret" {
                status = "401 Unauthorized"
                body = #"{"error":"Unauthorized"}"#
            } else if let response = rpc?(command) {
                status = response.status
                body = response.body
            } else if let result = answers[method] {
                status = "200 OK"
                body = #"{"result":\#(result)}"#
            } else {
                status = "400 Bad Request"
                body = #"{"error":"unknown \#(method)"}"#
            }
        } else if request.method == "POST", request.path.hasPrefix("/voice/transcribe") {
            // The Mac's dictation: a WAV in, its words out (server.ts `voice.transcribe`).
            let wav = request.body.count >= 12 && String(decoding: request.body.prefix(4), as: UTF8.self) == "RIFF"
            status = wav ? "200 OK" : "400 Bad Request"
            body = wav ? #"{"result":{"text":"  ciao dal Mac ","engine":"codex"}}"# : #"{"error":"La registrazione non è un file WAV.","engine":"codex","failure":"failed"}"#
        } else if request.method == "POST", request.path == "/voice/clean" {
            let asked = try? JSONDecoder().decode(JSONValue.self, from: request.body)
            status = "200 OK"
            if asked?["prepare"] == .bool(true) {
                body = #"{"result":null}"#
            } else {
                let text = asked?["text"]?.string ?? ""
                body = #"{"result":{"text":"Ciao dal Mac.","raw":"\#(text)","cleaned":true}}"#
            }
        } else if request.method == "POST", request.path.hasPrefix("/attachments") {
            status = "200 OK"
            body = #"{"result":{"id":"00000000-0000-0000-0000-0000000000aa","name":"foto.jpg","size":\#(request.body.count),"type":"\#(request.headers["content-type"] ?? "")"}}"#
        } else {
            status = "404 Not Found"
            body = #"{"error":"Not Found"}"#
        }
        let response = "HTTP/1.1 \(status)\r\nContent-Type: application/json\r\nContent-Length: \(body.utf8.count)\r\nConnection: close\r\n\r\n\(body)"
        connection.send(content: Data(response.utf8), completion: .contentProcessed { _ in connection.cancel() })
    }

    /// The client's frames: a ping is answered with a pong, a close closes.
    private func readFrames(_ connection: NWConnection, buffer: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 1 << 16) { [weak self] data, _, complete, error in
            guard let self else { return }
            var buffer = buffer
            if let data { buffer.append(data) }
            while case let (opcode, payload, used)? = Self.parse(buffer) {
                buffer.removeFirst(used)
                if opcode == 0x9 && self.answersPings { connection.send(content: Self.frame(opcode: 0xA, payload: payload), completion: .contentProcessed { _ in }) }
                if opcode == 0x8 { connection.cancel(); return }
            }
            if error == nil && !complete { self.readFrames(connection, buffer: buffer) }
        }
    }

    static func parse(_ data: Data) -> (UInt8, Data, Int)? {
        let bytes = [UInt8](data)
        guard bytes.count >= 2 else { return nil }
        let opcode = bytes[0] & 0x0F
        let masked = bytes[1] & 0x80 != 0
        var length = Int(bytes[1] & 0x7F)
        var at = 2
        if length == 126 {
            guard bytes.count >= 4 else { return nil }
            length = Int(bytes[2]) << 8 | Int(bytes[3])
            at = 4
        } else if length == 127 {
            guard bytes.count >= 10 else { return nil }
            length = bytes[2..<10].reduce(0) { $0 << 8 | Int($1) }
            at = 10
        }
        let mask = masked ? Array(bytes[at..<min(at + 4, bytes.count)]) : []
        if masked { at += 4 }
        guard bytes.count >= at + length else { return nil }
        var payload = Array(bytes[at..<at + length])
        if masked { for i in payload.indices { payload[i] ^= mask[i % 4] } }
        return (opcode, Data(payload), at + length)
    }

    static func frame(opcode: UInt8, payload: Data) -> Data {
        var out = Data([0x80 | opcode])
        if payload.count < 126 {
            out.append(UInt8(payload.count))
        } else if payload.count < 65_536 {
            out.append(126)
            out.append(UInt8(payload.count >> 8))
            out.append(UInt8(payload.count & 0xFF))
        } else {
            out.append(127)
            for shift in stride(from: 56, through: 0, by: -8) { out.append(UInt8((payload.count >> shift) & 0xFF)) }
        }
        out.append(payload)
        return out
    }
}

/// True the first time only.
final class Once: @unchecked Sendable {
    private let lock = NSLock()
    private var done = false
    func take() -> Bool { lock.withLock { defer { done = true }; return !done } }
}

/// What a live stream said, counted on the main actor.
@MainActor
final class StreamLog {
    var opened = 0
    var resets = 0
    var lost = 0
    var titles: [String] = []
}

/// Waits until `condition` holds, or fails after `seconds`.
@MainActor
func eventually(_ seconds: Double = 8, _ condition: () -> Bool) async -> Bool {
    let deadline = Date().addingTimeInterval(seconds)
    while Date() < deadline {
        if condition() { return true }
        try? await Task.sleep(for: .milliseconds(40))
    }
    return condition()
}

@Suite("Live core", .serialized)
struct LiveCoreTests {
    static let bootstrap = """
    {"conversations":[{"id":"c1","title":"Prima","cwd":"/w/app","provider":"claude","model":"opus","state":"idle","updatedAt":10}],
     "approvals":[],"defaultCwd":"/w","providers":[{"id":"claude","label":"Claude","available":true}],"machine":"laptop",
     "projects":{"items":[{"cwd":"/w/app","pinned":true,"hidden":false,"chats":1,"origin":null,"upstream":null,"branch":"main"}],"total":1,"defaultCwd":null}}
    """

    func core(answersPings: Bool = true) async throws -> (FakeCore, CoreEndpoint) {
        let core = FakeCore(answersPings: answersPings)
        core.answers = [
            "bootstrap": Self.bootstrap,
            "sidebar.get": #"{"sidebar":{"pinned":["c1"],"later":[{"id":"c1","at":1}]},"revision":3}"#,
            "models.list": #"{"models":[{"provider":"claude","model":"opus","label":"Opus","efforts":["high"],"isDefault":true}],"errors":{}}"#,
            "loadout.get": "null",
            "conversation.create": #"{"id":"c2","title":"Nuova","cwd":"/tmp/x","provider":"claude","state":"idle","updatedAt":20,"projectless":true}"#,
            "run.start": "{}",
            "sidebar.apply": #"{"revision":4}"#,
            "approval.resolve": "{}",
        ]
        let port = try await core.start()
        return (core, CoreEndpoint(baseURL: URL(string: "http://127.0.0.1:\(port)")!, token: "secret", direct: true))
    }

    @Test func commandsGoAsTheCoreReadsThem() async throws {
        let (core, endpoint) = try await core()
        defer { core.stop() }
        let client = CoreClient(endpoint: endpoint)
        let boot = try await client.bootstrap()
        #expect(boot.conversations.map(\.id) == ["c1"])
        #expect(boot.projects?.items.first?.branch == "main")
        let snapshot = try await client.sidebarGet()
        #expect(snapshot?.revision == 3)
        #expect(try await client.loadoutGet() == nil)

        let selection = ModelSelection(provider: .claude, model: "opus", effort: "high")
        let chat = try await client.conversationCreate(cwd: nil, nameHint: "ciao", selection: selection, permissions: ["claude": "auto"], launchID: "launch-1")
        #expect(chat.id == "c2" && chat.projectless)
        try await client.runStart(conversationID: "c2", text: "ciao", attachments: ["a1"], selection: selection)
        let info = try await client.upload(Data([1, 2, 3, 4]), name: "foto.jpg", mimeType: "image/jpeg")
        #expect(info.size == 4 && info.type == "image/jpeg")

        let rpc = core.requests.filter { $0.path == "/rpc" }.compactMap { try? JSONDecoder().decode(JSONValue.self, from: $0.body) }
        #expect(rpc.map { $0["method"]?.string ?? "" } == ["bootstrap", "sidebar.get", "loadout.get", "conversation.create", "run.start"])
        let create = rpc[3]
        #expect(create["launchId"] == "launch-1")
        #expect(create["projectless"] == true)
        #expect(create["nameHint"] == "ciao")
        #expect(create["selection"] == ["provider": "claude", "model": "opus", "effort": "high", "fast": false])
        // A core reached directly takes the level with the chat.
        #expect(create["permissions"] == ["claude": "auto"])
        #expect(rpc[4] == ["method": "run.start", "conversationId": "c2", "text": "ciao", "attachments": ["a1"], "selection": ["provider": "claude", "model": "opus", "effort": "high", "fast": false]])
        #expect(core.requests.last?.path == "/attachments?name=foto.jpg")
        #expect(core.requests.allSatisfy { $0.headers["authorization"] == "Bearer secret" })

        // Another key: refused as such; an unknown command: its reason.
        let wrong = CoreClient(endpoint: CoreEndpoint(baseURL: endpoint.baseURL, token: "other", direct: true))
        await #expect(throws: CoreError.unauthorized) { try await wrong.bootstrap() }
        await #expect(throws: CoreError.rejected("unknown history")) { try await client.perform("history") }
    }

    @Test func aPairedComputerNeverSendsAPermissionLevelWithANewChat() async throws {
        let (core, endpoint) = try await core()
        defer { core.stop() }
        let client = CoreClient(endpoint: CoreEndpoint(baseURL: endpoint.baseURL, token: "secret", direct: false))
        _ = try await client.conversationCreate(cwd: "/w/app", nameHint: "x", selection: ModelSelection(provider: .claude), permissions: ["claude": "fullAccess"], launchID: "l")
        let create = try JSONDecoder().decode(JSONValue.self, from: core.requests[0].body)
        #expect(create["permissions"] == nil)
        #expect(create["cwd"] == "/w/app")
        #expect(create["projectless"] == nil)
    }

    @MainActor
    @Test func theLiveSocketOpensCarriesPushesAndSaysResetAfterABreak() async throws {
        // An idle subscription opens on the upgrade, even before its first pong.
        let (core, endpoint) = try await core(answersPings: false)
        defer { core.stop() }
        let client = CoreClient(endpoint: endpoint)
        let log = StreamLog()
        let stream = EventSocket.stream(client: client, conversationID: "c1")
        let reader = Task { @MainActor in
            for await event in stream {
                switch event {
                case .opened: log.opened += 1
                case .lost: log.lost += 1
                case .push(.reset): log.resets += 1
                case .push(.events(let events)):
                    for saved in events { if case .conversation(let chat) = saved.event { log.titles.append(chat.title) } }
                case .push: break
                }
            }
        }
        defer { reader.cancel() }
        #expect(await eventually { log.opened == 1 })
        let upgrade = try #require(core.requests.first { $0.path.hasPrefix("/events") })
        #expect(upgrade.path.contains("conversationId=c1"))
        #expect(upgrade.path.contains("client=\(client.clientID)"))
        #expect(upgrade.path.contains("token=secret"))

        core.push(#"{"type":"events","events":[{"type":"conversation","seq":2,"conversation":{"id":"c1","title":"Rinominata","cwd":"/w","provider":"claude","state":"idle","updatedAt":11}}]}"#)
        #expect(await eventually { log.titles == ["Rinominata"] })
        #expect(log.resets == 0)

        // A break: lost, open again by itself, and a reset, since what was pushed meanwhile is gone.
        core.dropSockets()
        #expect(await eventually { log.lost >= 1 && log.opened == 2 && log.resets == 1 })
    }

    @MainActor
    @Test func aComputerKeepsItsStateLiveAndAnswersItsRows() async throws {
        let (core, endpoint) = try await core()
        defer { core.stop() }
        let computer = Computer(id: "mac", name: "MacBook Pro", kind: .direct)
        computer.attach(endpoint)
        defer { computer.detach() }
        #expect(await eventually { computer.isOnline && computer.conversations.count == 1 && computer.catalog != nil })
        #expect(computer.machine == "laptop")
        #expect(computer.sidebar.pinned == ["c1"])
        #expect(computer.symbol == "laptopcomputer")
        #expect(computer.composerOptions.resolve(nil) == ModelSelection(provider: .claude, model: "opus", effort: "high"))
        #expect(computer.projectChoices.map(\.cwd) == ["/w/app", "/w"])

        // A chat made elsewhere arrives; an approval opens; the arrangement changes.
        core.push(#"{"type":"events","events":[{"type":"conversation","seq":5,"conversation":{"id":"c9","title":"Dal Mac","cwd":"/w/app","provider":"claude","state":"running","runId":"r","updatedAt":99}}]}"#)
        core.push(#"{"type":"approvals","approvals":[{"id":"ap","conversationId":"c9","runId":"r","title":"Bash","createdAt":5}]}"#)
        core.push(#"{"type":"sidebar","revision":9,"sidebar":{"pinned":[],"later":[]}}"#)
        #expect(await eventually { computer.conversations.first?.id == "c9" && computer.approvals.count == 1 && computer.sidebar.pinned.isEmpty })
        #expect(ChatLists.activity([computer.chats]).first?.status == .attention)

        // A row's op: applied here at once, and sent to the core as the reducer reads it.
        try await computer.apply(.later(id: "c9", later: true, at: 1_000))
        #expect(computer.sidebar.laterEntry("c9") != nil)
        let apply = try #require(core.requests.last { $0.path == "/rpc" && String(decoding: $0.body, as: UTF8.self).contains("sidebar.apply") })
        #expect(try JSONDecoder().decode(JSONValue.self, from: apply.body)["ops"] == [["type": "chat.later", "id": "c9", "later": true, "at": 1000]])

        // The approval answered with its option.
        try await computer.resolve(computer.approvals[0], option: PermissionOption(id: "once", label: "Una volta", allow: true, scope: "once"))
        #expect(computer.approvals.isEmpty)
        let resolve = try #require(core.requests.last { $0.path == "/rpc" })
        #expect(try JSONDecoder().decode(JSONValue.self, from: resolve.body) == ["method": "approval.resolve", "conversationId": "c9", "runId": "r", "id": "ap", "allow": true, "optionId": "once"])
    }
}
