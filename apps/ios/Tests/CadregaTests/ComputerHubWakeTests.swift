import Foundation
import Security
import Synchronization
import Testing
@testable import Cadrega

/// Replace the Rust monitor only. Exercise the real loopback RPC and /events clients.
actor WakeBridge: ComputerLink {
    nonisolated let fingerprint = PushWire.encode(Data(repeating: 3, count: 32))
    nonisolated let macs = [UInt8(1), 2].map {
        PairedComputer(fingerprint: PushWire.encode(Data(repeating: $0, count: 32)),
                       name: "Mac \($0)", relayURL: "wss://relay.invalid", roomID: "room-\($0)", ticket: "ticket")
    }
    let port: UInt16
    private var locked: Bool
    private var state: String
    private(set) var restores = 0
    private(set) var additions: [String] = []
    private(set) var removals = 0
    private(set) var probes = 0

    init(port: UInt16, state: String, locked: Bool) {
        self.port = port
        self.state = state
        self.locked = locked
    }

    func setState(_ value: String) { state = value }
    func savedComputers() throws -> [PairedComputer] {
        restores += 1
        if locked {
            locked = false
            throw ConnectBridgeError(message: "locked", keychainStatus: errSecInteractionNotAllowed)
        }
        return macs
    }
    private func snapshot(_ mac: PairedComputer) -> ComputerStatus {
        ComputerStatus(id: mac.id, name: mac.name, state: state, road: "relay",
                       localBaseURL: URL(string: "http://127.0.0.1:\(port)")!, localToken: "secret",
                       hello: nil, lastError: nil, latencyMS: nil)
    }
    func statuses() -> [ComputerStatus] {
        probes += 1
        return macs.filter { additions.contains($0.id) }.map(snapshot)
    }
    func addComputer(_ computer: PairedComputer) -> ComputerStatus {
        additions.append(computer.id)
        return snapshot(computer)
    }
    func removeComputer(_ id: String) { removals += 1 }
    func forgetComputer(_ id: String) { removals += 1 }
}

@MainActor
final class WakeRig {
    let core = FakeCore()
    let hub = ComputerHub(store: .memory)
    let bridge: WakeBridge
    let calls: CallCoordinator
    final class Replies: Sendable {
        let remote = Mutex(#"{"ok":true,"state":"verified","revision":4}"#)
        let statusBeforeConfirm = Mutex(#"{"ok":true,"state":"pending","revision":5,"validUntilMs":4000000000000}"#)
        let invite = Mutex("null")
    }
    let replies = Replies()
    var target: PairedComputer { bridge.macs[1] }
    var pin: String { target.id }
    var ref: ChatRef { ChatRef(computerID: pin, conversationID: "c") }

    init(state: String = "connected", locked: Bool = false) async throws {
        calls = CallCoordinator(hub: hub)
        let caps = MobileFixture.capabilities().replacingOccurrences(of: #""enabled":false,"environments":[]"#,
                                                                    with: #""enabled":true,"environments":["development"]"#)
        let chat = #"{"id":"c","title":"Chat","provider":"codex","outcome":7,"seen":1,"updatedAt":1}"#
        let bot = #"{"id":"b","provider":"codex","bot":{"name":"Dot"},"updatedAt":2}"#
        let deleted = #"{"id":"d","provider":"codex","bot":{"name":"Gone"},"botDeletedAt":10,"updatedAt":2}"#
        let approval = #"{"id":"a","conversationId":"c","runId":"r","title":"OK?"}"#
        core.answers = [
            "bootstrap": #"{"conversations":[\#(chat),\#(bot),\#(deleted)],"approvals":[\#(approval)]}"#,
            "timeline.page": #"{"items":[],"turns":[],"outcome":7}"#, "executions.list": "[]",
            "mobile.capabilities": caps, "mobile.notice.seen": #"{"ok":true}"#,
            "mobile.push.confirm": #"{"ok":true,"state":"verified","revision":6}"#,
            "mobile.push.unregister": #"{"ok":true}"#,
            "voice.call.get": VoiceFixture.record.replacingOccurrences(of: "ended\"", with: "ringing\"")
                .replacingOccurrences(of: "outgoing", with: "incoming")
        ]
        core.rpc = { [replies] command in
            let result: String
            switch command["method"] {
            case "mobile.push.status": result = replies.remote.withLock { $0 }
            case "mobile.push.register": result = replies.statusBeforeConfirm.withLock { $0 }
            case "mobile.invite.current": result = #"{"invite":\#(replies.invite.withLock { $0 })}"#
            default: return nil
            }
            return ("200 OK", #"{"result":\#(result)}"#)
        }
        let port = try await core.start()
        bridge = WakeBridge(port: port, state: state, locked: locked)
        hub.openLink = { [bridge] in bridge }
    }

    func start() async throws {
        await hub.start()
        try #require(await eventually { self.hub.online.count == 2 && self.hub.online.allSatisfy(\.hasData) })
    }

    func commands(_ method: String) -> [JSONValue] { MobileFixture.commands(core, method) }

    func stop() {
        hub.didEnterBackground()
        for computer in hub.computers {
            hub.sessions.forget(computerID: computer.id)
            computer.detach()
        }
        core.stop()
    }
}

@Suite("ComputerHub notification wake")
@MainActor
struct ComputerHubWakeTests {
    @Test func coldTapSharesRestorePromotesTargetAndDoesNotReadChat() async throws {
        let rig = try await WakeRig()
        defer { rig.stop() }
        let tap = Task { try await rig.hub.prepareForNotification(macPin: rig.pin) }
        let second = Task { await rig.hub.start() }
        let computer = try await tap.value
        await second.value
        #expect(await rig.bridge.restores == 1)
        #expect(await rig.bridge.additions.first == rig.pin)
        #expect(rig.hub.computers.count == 2)
        #expect(computer === rig.hub.computer(rig.pin))
        #expect(computer.conversation("c")?.unseen == true)
        #expect(rig.commands("conversation.read").isEmpty)
        #expect(await eventually { rig.hub.online.count == 2 })
        #expect(await rig.bridge.additions.count == 2)
    }

    @Test func lockedIsNotEmptyAndUnlockRestoresOnce() async throws {
        let rig = try await WakeRig(locked: true)
        defer { rig.stop() }
        await rig.hub.start()
        #expect(!rig.hub.restored && rig.hub.waitingForUnlock)
        #expect(await rig.bridge.additions.isEmpty)
        try await rig.start()
        #expect(rig.hub.restored && !rig.hub.waitingForUnlock)
        #expect(await rig.bridge.restores == 2)
        #expect(await rig.bridge.additions.count == 2)
    }

    @Test func warmTapReusesGlobalClientAndCoalescesRefreshWithoutLosingDraft() async throws {
        let rig = try await WakeRig()
        defer { rig.stop() }
        try await rig.start()
        let mac = try #require(rig.hub.computer(rig.pin))
        let client = try #require(mac.client)
        let session = rig.hub.sessions.session(for: rig.ref)
        session.composer.text = "Bozza"
        session.warm(on: mac, chat: mac.conversation("c"))
        try #require(await eventually { session.timeline.loaded })
        let before = rig.commands("bootstrap").count
        mac.refresh()
        mac.refresh()
        let current = try await rig.hub.prepareForNotification(macPin: mac.id)
        #expect(current.client === client)
        #expect(current.client?.clientID == client.clientID)
        #expect(rig.commands("bootstrap").count == before + 1)
        #expect(await rig.bridge.removals == 0)
        #expect(session.composer.text == "Bozza")
        #expect(rig.commands("conversation.read").isEmpty)
        let reads = rig.commands("timeline.page").count
        rig.core.dropSockets()
        try #require(await eventually { session.timeline.reloads >= 2 })
        try await Task.sleep(for: .milliseconds(120))
        #expect(rig.commands("timeline.page").count == reads + 1)
        #expect(rig.commands("conversation.read").isEmpty)
    }

    @Test func terminalStatesStopWithoutRebuilding() async throws {
        for terminal in ["revoked", "pin_mismatch"] {
            let rig = try await WakeRig()
            defer { rig.stop() }
            try await rig.start()
            await rig.bridge.setState(terminal)
            do {
                _ = try await rig.hub.prepareForNotification(macPin: rig.pin)
                Issue.record("Accepted a terminal Mac")
            } catch ComputerHub.WakeFailure.unpaired {}
            #expect(rig.hub.computer(rig.pin)?.client == nil)
            #expect(await rig.bridge.removals == 0)
        }
    }

    @Test func sprintRebuildsOnlyOnceForOfflineAndNeverDuringCallOrDial() async throws {
        #expect(ComputerHub.sprint == [0, 100, 200, 400, 800])
        for (state, busy) in [("offline", false), ("offline", true), ("connecting", false)] {
            let rig = try await WakeRig(state: state)
            defer { rig.stop() }
            rig.hub.hasActiveCall = { busy }
            let task = Task { try await rig.hub.prepareForNotification(macPin: rig.pin) }
            try await Task.sleep(for: .milliseconds(busy || state == "connecting" ? 1800 : 3350))
            task.cancel()
            _ = try? await task.value
            #expect(await rig.bridge.probes >= 5)
            #expect(await rig.bridge.removals == (state == "offline" && !busy ? 1 : 0))
        }
    }
}
