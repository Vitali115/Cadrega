import Foundation
import SwiftUI
import Synchronization
import Testing
@testable import Cadrega

/// Use the actual CoreClient, global WebSocket, Grok handshake and FIFO. Replace
/// only the provider WebSocket and the phone's recording/playback hardware.
@VoiceMedia
private final class SimulatedPhone: GrokSocket, VoiceAudioIO {
    private var frame: (@VoiceMedia (JSONValue) -> Void)?
    private var emit: (@VoiceMedia (VoiceAudioEvent) -> Void)?
    private var disconnects: [@VoiceMedia () -> Void] = []
    private(set) var writes: [JSONValue] = []
    private(set) var starts = 0
    private(set) var stops = 0
    private(set) var playing = false
    private(set) var muted = false
    let automaticHandshake: Bool
    init(automaticHandshake: Bool) { self.automaticHandshake = automaticHandshake }

    func open(url: URL, protocols: [String], receive: @escaping @VoiceMedia (JSONValue) -> Void,
              closed: @escaping @VoiceMedia () -> Void) {
        frame = receive
        disconnects.append(closed)
        if automaticHandshake { handshake() }
    }
    func handshake() { frame?(["type": "session.created"]) }
    func send(_ event: JSONValue) {
        writes.append(event)
        if event["type"] == "session.update" { frame?(["type": "session.updated"]) }
    }
    func close() {}
    func staleClose() { disconnects.first?() }
    func start(sampleRate: Int, emit: @escaping @VoiceMedia (VoiceAudioEvent) -> Void) async throws {
        self.emit = emit
        starts += 1
        emit(.route("Altoparlante"))
    }
    func stop() { stops += 1 }
    func play(itemID: String, pcm: Data) { playing = true }
    func finish(itemID: String) {}
    func cut() -> VoiceCut? { playing = false; return nil }
    func mute(_ muted: Bool) { self.muted = muted }
    func selectSpeaker(_ enabled: Bool) {}
    func heard() {
        frame?(["type": "conversation.item.input_audio_transcription.completed", "item_id": "input", "transcript": "Ciao"])
    }
    func endTool() {
        frame?(["type": "response.created"])
        frame?(["type": "response.function_call_arguments.done", "call_id": "tool", "name": "end_call", "arguments": "{}"])
        frame?(["type": "response.done", "response": ["status": "completed"]])
    }
    func goodbye() {
        frame?(["type": "response.created"])
        frame?(["type": "response.audio.delta", "item_id": "a", "delta": "AAABAA=="])
        frame?(["type": "response.audio_transcript.done", "item_id": "a", "transcript": "A presto"])
        frame?(["type": "response.audio.done", "item_id": "a"])
        frame?(["type": "response.done", "response": ["status": "completed"]])
    }
    func drain() {
        playing = false
        let now = VoiceInstant.now.uptime
        emit?(.drained(itemID: "a", start: now - 60, end: now, audible: true))
    }
}

private struct InertAudio: AudioSessionOwner.Hardware {
    func activate(_ use: AudioSessionOwner.Use) async throws {}
    func deactivate() async {}
}

@MainActor private final class PermissionGesture {
    var count = 0
    var denied = false
    var waiting = false
    var pending: CheckedContinuation<Void, Never>?
    func request() async throws {
        count += 1
        if waiting { await withCheckedContinuation { pending = $0 } }
        if denied { throw VoiceRecorder.Failure.denied }
    }
    func resume() { pending?.resume(); pending = nil }
}

@MainActor private final class VoiceRig {
    let core = FakeCore()
    let owner = AudioSessionOwner(hardware: InertAudio())
    let hub = ComputerHub(store: .memory)
    let gesture = PermissionGesture()
    let scene = UUID()
    let phone: SimulatedPhone
    let calls: CallCoordinator
    let computer: Computer
    private final class Replies: Sendable {
        let invite = Mutex<String?>(nil)
        let state = Mutex("live")
    }
    private let replies = Replies()
    let bot: Bool

    init(bot: Bool = false, auto: Bool = true, legacy: Bool = false, available: Bool = true,
         codex: Bool = false, replacement: Bool = false, missingConnection: Bool = false, revoke: Bool = false) async throws {
        self.bot = bot
        let phone = await SimulatedPhone(automaticHandshake: auto)
        self.phone = phone
        calls = CallCoordinator(hub: hub, owner: owner, permission: gesture.request, makeTransport: { connection, client, _, clock, notify in
            GrokCallTransport(connection: connection, core: client, audio: phone, clock: clock, socket: phone, notify: notify)
        })
        let profile = bot ? #""bot":{"name":"Dot","voice":{"engine":"grok","voice":"ara","allowIncomingCalls":true}}"# : #""title":"Normale""#
        let chat = #"{"id":"c","provider":"codex","updatedAt":1,\#(profile)}"#
        let common = VoiceFixture.session.replacingOccurrences(of: #""kind":"bot""#, with: bot ? #""kind":"bot""# : #""kind":"chat""#)
            .replacingOccurrences(of: #""engine":"grok""#, with: codex ? #""engine":"codex""# : #""engine":"grok""#)
        let connection = VoiceFixture.connection.replacingOccurrences(of: "500.375", with: "170000")
            .replacingOccurrences(of: #""notes":[\#(VoiceFixture.v1),\#(VoiceFixture.v2)]"#, with: #""notes":[]"#)
        let starting = #"{\#(common),"status":"connecting","entries":[]}"#
        let media = codex ? #","useCodexWebRtc":true"# : missingConnection ? "" : #","connection":\#(connection)"#
        let result = #"{"call":\#(starting)\#(media)}"#
        let updated = starting.replacingOccurrences(of: "connecting", with: "live").replacingOccurrences(of: "1.25", with: "1.5")
        core.answers = [
            "bootstrap": #"{"conversations":[\#(chat)]}"#, "conversation.create": chat,
            "voice.settings.get": VoiceFixture.settings, "voice.engines": available ? MobileFixture.engines : VoiceFixture.engines,
            "voice.call.start": result,
            "voice.call.answer": result.replacingOccurrences(of: "outgoing", with: "incoming"),
            "voice.call.decline": VoiceFixture.record, "voice.call.end": VoiceFixture.record,
            "voice.call.update": replacement ? #"{"call":\#(updated),"connection":\#(connection)}"# : #"{"call":\#(updated),"sessionPatch":{"speed":1.5}}"#,
            "voice.text": #"{"sent":true}"#,
        ]
        if !legacy { core.answers["mobile.capabilities"] = MobileFixture.capabilities() }
        core.rpc = { [replies] command in
            switch command["method"] {
            case "mobile.invite.current":
                let value = replies.invite.withLock { $0 ?? "null" }
                return ("200 OK", #"{"result":{"invite":\#(value)}}"#)
            case "voice.call.get":
                let status = replies.state.withLock { $0 }
                let session = common.replacingOccurrences(of: "outgoing", with: "incoming")
                return ("200 OK", #"{"result":{\#(session),"status":"\#(status)","entries":[]}}"#)
            case "voice.call.list":
                let status = replies.state.withLock { $0 }
                return ("200 OK", #"{"result":[{\#(common),"status":"\#(status)","entryCount":1}]}"#)
            case "voice.realtime":
                if revoke, command["event"]?["type"] == "heard" {
                    return ("403 Forbidden", #"{"error":"La chiamata appartiene a un altro dispositivo."}"#)
                }
                let end = command["event"]?["type"] == "call"
                return ("200 OK", #"{"result":{"output":"ok","autoEndAfterReply":\#(end)}}"#)
            default: return nil
            }
        }
        let port = try await core.start()
        computer = try hub.addDirect(url: "http://127.0.0.1:\(port)", token: "secret", name: "Mac di prova")
        try #require(await eventually { self.computer.isOnline && self.computer.hasData })
        calls.scene(scene, active: true)
    }

    var source: VoicePushSource { computer.voiceSource! }
    func commands(_ method: String) -> [JSONValue] { MobileFixture.commands(core, method) }

    func ring(expiry: Int = 155000, status: String = "ringing", recover: Bool = false) {
        replies.state.withLock { $0 = status }
        let kind = bot ? "botRing" : "callback"
        replies.invite.withLock {
            $0 = #"{"kind":"\#(kind)","callId":"v","conversationId":"c","at":109000,"expiresAt":\#(expiry),"runId":"r"}"#
        }
        if recover { calls.refreshInvite(on: computer.id) }
        else { core.push(VoiceFixture.ring) }
    }

    func remote(_ status: String, broadcast: Bool = true) {
        replies.state.withLock { $0 = status }
        replies.invite.withLock { $0 = nil }
        guard broadcast else { return }
        let wire = VoiceFixture.state.replacingOccurrences(of: "live", with: status)
        core.push(#"{"type":"voice.call.state","call":\#(wire)}"#)
    }

    func start() { calls.startGrok(on: computer, chatID: "c") }
    func live() async throws -> PhoneCall {
        try #require(await eventually { self.calls.current?.live == true })
        return try #require(calls.current)
    }
    func close() {
        gesture.resume()
        calls.scene(scene, active: false)
        computer.detach()
        core.stop()
    }
}

@MainActor
@Suite("iOS call coordinator", .serialized, .timeLimit(.minutes(1)))
struct CallCoordinatorTests {
    @Test func legacyMacKeepsDictationAndDoesNotTreatTimeoutOrForbiddenAsLegacy() async throws {
        #expect(CoreClient.lacksMobileCapabilities(.rejected("Method not found")))
        #expect(CoreClient.lacksMobileCapabilities(.rejected(#"[{"path":["method"],"code":"invalid_union","discriminator":"method","errors":[]}]"#)))
        #expect(!CoreClient.lacksMobileCapabilities(.transport("Timeout")))
        #expect(!CoreClient.lacksMobileCapabilities(.http(504, "Method not found")))
        #expect(!CoreClient.lacksMobileCapabilities(.forbidden("Method not found")))
        #expect(!CoreClient.lacksMobileCapabilities(.rejected("Invalid params")))
        let rig = try await VoiceRig(legacy: true)
        defer { rig.close() }
        try #require(await eventually { rig.calls.restriction(on: rig.computer) == CallCoordinator.legacyMessage })
        rig.start()
        try #require(await eventually { rig.calls.message == CallCoordinator.legacyMessage && !rig.calls.busy })
        #expect(rig.gesture.count == 0)
        #expect(rig.commands("voice.call.start").isEmpty)
        #expect(rig.commands("mobile.invite.current").isEmpty)
        #expect(ComposerModel.joined(draft: "prima", dictated: "dopo") == "prima dopo")
        let token = UUID()
        try await rig.owner.reserve(token)
        await rig.owner.release(token)
    }

    @Test func callbackUsesAuthoritativeKindAndAnswerIsOnlyOnGesture() async throws {
        let rig = try await VoiceRig()
        defer { rig.close() }
        rig.ring()
        try #require(await eventually { rig.calls.incoming != nil })
        let ring = try #require(rig.calls.incoming)
        #expect(ring.invite.kind == .callback && ring.name == "Normale")
        #expect(rig.gesture.count == 0 && rig.commands("voice.call.answer").isEmpty)
        #expect(await rig.phone.starts == 0)
        rig.calls.answer(ring)
        rig.calls.answer(ring)
        let call = try await rig.live()
        #expect(rig.calls.incoming == nil && rig.gesture.count == 1)
        #expect(rig.commands("voice.call.answer").count == 1 && rig.commands("voice.call.get").count >= 2)
        #expect(rig.commands("voice.call.answer").first?["clientId"]?.string == rig.source.clientID)
        #expect(rig.commands("mobile.capabilities").allSatisfy { $0["clientId"]?.string == rig.source.clientID })
        #expect(rig.commands("voice.call.start").isEmpty && rig.core.socketCount == 1)
        rig.calls.hangUp(call)
        try #require(await eventually { rig.commands("voice.call.end").count == 1 })
    }

    @Test func botRingCanBeRecoveredAndDeclinedWithoutOpeningAudio() async throws {
        let rig = try await VoiceRig(bot: true)
        defer { rig.close() }
        rig.ring(recover: true)
        var old = try VoiceFixture.decode(VoiceCallState.self, VoiceFixture.state)
        old.id = "older"
        old.status = "ended"
        rig.computer.apply(.voiceCallState(old))
        try #require(await eventually { rig.calls.incoming != nil })
        let ring = try #require(rig.calls.incoming)
        #expect(ring.invite.kind == .botRing && ring.name == "Dot")
        rig.calls.decline(ring)
        rig.calls.decline(ring)
        try #require(await eventually { !rig.calls.busy && rig.commands("voice.call.decline").count == 1 })
        #expect(rig.gesture.count == 0 && rig.commands("voice.call.answer").isEmpty)
    }

    @Test(arguments: ["connecting", "live", "declined", "missed", "ended"])
    func remoteAnswerOrEndClosesPrompt(_ status: String) async throws {
        let rig = try await VoiceRig()
        defer { rig.close() }
        rig.ring()
        try #require(await eventually { rig.calls.incoming != nil })
        let ring = try #require(rig.calls.incoming)
        rig.remote(status)
        try #require(await eventually { rig.calls.incoming == nil })
        rig.calls.answer(ring)
        #expect(!rig.calls.busy && rig.gesture.count == 0)
    }

    @Test func remoteAnswerDuringPermissionCannotAcquireTheCall() async throws {
        let rig = try await VoiceRig()
        defer { rig.close() }
        rig.ring()
        try #require(await eventually { rig.calls.incoming != nil })
        rig.gesture.waiting = true
        rig.calls.answer(try #require(rig.calls.incoming))
        try #require(await eventually { rig.gesture.pending != nil })
        rig.remote("connecting")
        try #require(await eventually { rig.calls.incoming == nil })
        rig.gesture.resume()
        try #require(await eventually { !rig.calls.busy })
        #expect(rig.commands("voice.call.answer").isEmpty && rig.commands("voice.call.end").isEmpty)
        #expect(await rig.phone.starts == 0)
    }

    @Test func expiryUsesCoreTimeAndStaleOrLiveRecordsAreNotInvitations() async throws {
        let rig = try await VoiceRig()
        defer { rig.close() }
        rig.ring(expiry: 110550)
        try #require(await eventually { rig.calls.incoming != nil })
        let ring = try #require(rig.calls.incoming)
        try #require(await eventually(2) { rig.calls.incoming == nil })
        rig.calls.answer(ring)
        #expect(rig.gesture.count == 0)
        for (expiry, status) in [(109900, "ringing"), (155000, "live")] {
            let count = rig.commands("voice.call.get").count
            rig.ring(expiry: expiry, status: status)
            try #require(await eventually { rig.commands("voice.call.get").count > count })
            #expect(rig.calls.incoming == nil)
        }
    }

    @Test func codexInviteIsNotAnsweredAndUnavailableGrokNeverStarts() async throws {
        let codex = try await VoiceRig(codex: true)
        defer { codex.close() }
        codex.ring()
        try #require(await eventually { codex.calls.incoming != nil })
        codex.calls.answer(try #require(codex.calls.incoming))
        #expect(codex.gesture.count == 0 && codex.calls.message == CallCoordinator.grokMessage)
        #expect(codex.commands("voice.call.answer").isEmpty)
        let rig = try await VoiceRig(available: false)
        defer { rig.close() }
        rig.start()
        try #require(await eventually { !rig.calls.busy && rig.calls.message == CallCoordinator.grokMessage })
        #expect(rig.commands("voice.call.start").isEmpty)
    }

    @Test func microphoneDeniedBlocksStartBeforeSlotAndDoubleTapStartsOnlyOnce() async throws {
        let rig = try await VoiceRig(bot: true)
        defer { rig.close() }
        rig.gesture.denied = true
        rig.start()
        rig.start()
        try #require(await eventually { !rig.calls.busy })
        #expect(rig.gesture.count == 1 && rig.commands("voice.call.start").isEmpty)
        rig.gesture.denied = false
        rig.start()
        rig.start()
        let call = try await rig.live()
        #expect(rig.gesture.count == 2 && rig.commands("voice.call.start").count == 1)
        let start = try #require(rig.commands("voice.call.start").first)
        #expect(start["mode"] == "bot" && start["engine"] == "grok" && start["voice"] == "ara")
        #expect(start["clientId"]?.string == rig.source.clientID && start["remoteComputerPin"] == nil)
        #expect(call.clock.trusted && call.mediaGeneration == 1)
        rig.calls.hangUp(call)
        rig.calls.hangUp(call)
        try #require(await eventually { rig.commands("voice.call.end").count == 1 })
        #expect(await rig.phone.stops == 1)
    }

    @Test func noTransportOrUnexpectedWebRTCReleasesMacAndMicrophone() async throws {
        for codex in [false, true] {
            let rig = try await VoiceRig(codex: codex, missingConnection: true)
            defer { rig.close() }
            rig.start()
            try #require(await eventually { !rig.calls.busy && rig.commands("voice.call.end").count == 1 })
            #expect(await rig.phone.starts == 0)
            #expect(rig.commands("voice.start").isEmpty)
            let next = UUID()
            try await rig.owner.reserve(next)
            await rig.owner.release(next)
        }
    }

    @Test func notesDuringHandshakeAreFilteredAndOfferUsesOnlyVisibleCallAndCurrentID() async throws {
        let rig = try await VoiceRig(auto: false)
        defer { rig.close() }
        rig.start()
        try #require(await eventually { rig.calls.current?.transport != nil })
        let note = try VoiceFixture.decode(VoiceCallNote.self, VoiceFixture.v2)
        rig.computer.apply(.voiceNote(conversationID: "other", callID: "v", note: note))
        rig.computer.apply(.voiceNote(conversationID: "c", callID: "wrong", note: note))
        rig.computer.apply(.voiceNote(conversationID: "c", callID: "v", note: note))
        rig.computer.apply(.voiceNote(conversationID: "c", callID: "v", note: note))
        try #require(await eventually { rig.calls.current?.delivering == false })
        await rig.phone.handshake()
        let call = try await rig.live()
        let messages = await rig.phone.writes.filter { $0["type"] == "conversation.item.create" }
        #expect(messages.count == 1)
        let offer = VoiceOffer(id: "o", text: "Invia il rapporto")
        let push = Push.voiceOffer(conversationID: "c", callID: "v", offer: offer)
        let source = rig.source
        for wrong in [
            VoicePushSource(computerID: "other", clientID: source.clientID, generation: source.generation),
            .init(computerID: source.computerID, clientID: "other", generation: source.generation),
            .init(computerID: source.computerID, clientID: source.clientID, generation: 0),
        ] { rig.hub.onVoicePush?(wrong, push) }
        rig.computer.apply(.voiceOffer(conversationID: "c", callID: "other", offer: offer))
        #expect(call.offer == nil)
        rig.computer.apply(push)
        #expect(call.offer == offer)
        rig.calls.scene(rig.scene, active: false)
        #expect(call.offer == nil && call.live)
        rig.computer.apply(push)
        #expect(call.offer == nil)
        let second = UUID()
        rig.calls.scene(second, active: true)
        rig.calls.scene(rig.scene, active: true)
        #expect(rig.calls.presentingScene == rig.scene)
        rig.calls.scene(second, active: false)
        rig.computer.apply(push)
        rig.computer.apply(.decode(text: #"{"type":"voice.offer","callId":"v","conversationId":"c","offer":null}"#))
        #expect(call.offer == nil)
        rig.calls.respond(to: offer, in: call, send: true)
        rig.computer.apply(push)
        rig.calls.respond(to: offer, in: call, send: false)
        #expect(call.offer == nil && rig.commands("voice.text").isEmpty)
        rig.computer.apply(push)
        rig.calls.respond(to: offer, in: call, send: true)
        rig.calls.respond(to: offer, in: call, send: true)
        try #require(await eventually { rig.commands("voice.text").count == 1 })
        #expect(rig.commands("voice.text").first == ["method": "voice.text", "callId": "v", "conversationId": "c",
                                                      "text": "Invia il rapporto", "offerId": "o"])
        rig.calls.hangUp(call)
        try #require(await eventually { !rig.calls.busy })
    }

    @Test func autoEndAfterGoodbyeDrainsAndReportsSaidBeforeEndingWithoutCancellingTurn() async throws {
        let rig = try await VoiceRig()
        defer { rig.close() }
        rig.start()
        let call = try await rig.live()
        await rig.phone.endTool()
        try #require(await eventually { call.closing })
        await rig.phone.goodbye()
        try #require(await eventually { call.playing })
        #expect(rig.commands("voice.call.end").isEmpty)
        await rig.phone.drain()
        try #require(await eventually { rig.commands("voice.call.end").count == 1 && !rig.calls.busy })
        let commands = rig.core.requests.compactMap { try? JSONDecoder().decode(JSONValue.self, from: $0.body) }
        let said = try #require(commands.firstIndex { $0["event"]?["type"] == "said" })
        let end = try #require(commands.firstIndex { $0["method"] == "voice.call.end" })
        #expect(said < end && commands[said]["event"]?["text"] == "A presto")
        #expect(rig.commands("run.cancel").isEmpty)
    }

    @Test(arguments: [false, true])
    func liveMixerSerializesUpdatesAndRejectsLateSocketClose(replacement: Bool) async throws {
        let rig = try await VoiceRig(replacement: replacement)
        defer { rig.close() }
        rig.start()
        let call = try await rig.live()
        rig.calls.toggleMute(call)
        rig.calls.update(.init(speed: 1.5), for: call)
        rig.calls.update(.init(speed: 2), for: call)
        try #require(await eventually { !call.adjusting && call.mediaGeneration == 2 })
        #expect(rig.commands("voice.call.update").count == 1)
        #expect(call.preferences.speed == 1.5 && call.muted)
        #expect(await rig.phone.muted)
        #expect(rig.commands("mobile.botVoice.update").isEmpty)
        if replacement {
            await rig.phone.staleClose()
            #expect(await rig.phone.starts == 2)
        } else {
            #expect(await rig.phone.starts == 1)
        }
        #expect(rig.commands("voice.call.end").isEmpty && call.live)
        rig.calls.hangUp(call)
        try #require(await eventually { rig.commands("voice.call.end").count == 1 })
    }

    @Test func globalSocketGapDiscardsLocalMediaAndReconcilesWithoutAnotherStart() async throws {
        let rig = try await VoiceRig()
        defer { rig.close() }
        rig.start()
        let call = try await rig.live()
        let source = rig.source
        rig.core.dropSockets()
        try #require(await eventually { rig.calls.current == nil && rig.computer.voiceGeneration > source.generation })
        try #require(await eventually { !rig.commands("voice.call.get").isEmpty && rig.commands("voice.call.end").count == 1 })
        #expect(rig.source.clientID == source.clientID)
        #expect(rig.commands("voice.call.start").count == 1)
        #expect(await rig.phone.stops == 1)
        #expect(call.offer == nil && call.transport == nil)
        #expect(!rig.commands("voice.realtime").contains(where: { $0["event"]?["type"] == "closed" }))
    }

    @Test func macRefusesControlStopsRelaysAndChecksTheOriginalRecord() async throws {
        let rig = try await VoiceRig(revoke: true)
        defer { rig.close() }
        rig.start()
        let call = try await rig.live()
        rig.remote("ended", broadcast: false)
        await rig.phone.heard()
        try #require(await eventually { !rig.calls.busy && !rig.commands("voice.call.get").isEmpty })
        #expect(rig.commands("voice.realtime").compactMap { $0["event"]?["type"]?.string } == ["open", "heard"])
        #expect(rig.commands("voice.call.end").isEmpty && call.transport == nil)
        #expect(await rig.phone.stops == 1)
    }

    @Test func missingStatePushIsDetectedByCallIndexBeforeOwnershipDeadline() async throws {
        let rig = try await VoiceRig()
        defer { rig.close() }
        rig.start()
        _ = try await rig.live()
        rig.remote("ended", broadcast: false)
        try #require(await eventually(10) { !rig.calls.busy && rig.commands("voice.call.get").count == 1 })
        #expect(rig.commands("voice.call.list").first == ["method": "voice.call.list", "conversationId": "c", "limit": 1])
        #expect(rig.commands("voice.call.end").isEmpty)
        #expect(await rig.phone.stops == 1)
    }

    @Test func onlyAnAlreadyLiveCallMayContinueInBackground() async throws {
        let rig = try await VoiceRig()
        defer { rig.close() }
        rig.gesture.waiting = true
        rig.start()
        try #require(await eventually { rig.gesture.pending != nil })
        rig.calls.scene(rig.scene, active: false)
        rig.calls.didEnterBackground()
        rig.gesture.resume()
        try #require(await eventually { !rig.calls.busy })
        #expect(rig.commands("voice.call.start").isEmpty)
        #expect(await rig.phone.starts == 0)
        rig.calls.scene(rig.scene, active: true)
        rig.gesture.waiting = false
        rig.start()
        let call = try await rig.live()
        rig.calls.scene(rig.scene, active: false)
        rig.calls.didEnterBackground()
        #expect(call.live && rig.calls.presentingScene == nil)
        rig.calls.scene(rig.scene, active: true)
        #expect(rig.calls.current === call && rig.calls.presentingScene == rig.scene)
        rig.calls.hangUp(call)
        try #require(await eventually { !rig.calls.busy })
    }

    @Test func anotherMacWithTheSameCallIDWaitsAndIsRevalidatedWithoutOpeningAudio() async throws {
        let rig = try await VoiceRig()
        let other = try await VoiceRig(bot: true)
        defer { rig.close(); other.close() }
        rig.start()
        let call = try await rig.live()
        let endpoint = try #require(other.computer.client?.endpoint)
        let mac = try rig.hub.addDirect(url: endpoint.baseURL.absoluteString, token: endpoint.token, name: "Secondo Mac")
        defer { mac.detach() }
        try #require(await eventually { mac.isOnline && mac.hasData })
        other.ring()
        try #require(await eventually { other.calls.incoming != nil })
        #expect(rig.calls.incoming == nil && rig.calls.current === call && call.live)
        rig.calls.hangUp(call)
        try #require(await eventually { rig.calls.incoming?.source.computerID == mac.id })
        let ring = try #require(rig.calls.incoming)
        #expect(ring.name == "Dot" && ring.invite.kind == .botRing)
        #expect(other.commands("voice.call.answer").isEmpty && rig.gesture.count == 1)
        rig.calls.decline(ring)
        try #require(await eventually { !rig.calls.busy && other.commands("voice.call.decline").count == 1 })
    }

    @Test func callSurfacesFitNarrowPhoneWithOfferAndCountdown() async throws {
        let rig = try await VoiceRig()
        defer { rig.close() }
        rig.ring()
        try #require(await eventually { rig.calls.incoming != nil })
        let ring = try #require(rig.calls.incoming)
        let prompt = UIHostingController(rootView: IncomingCallView(ring: ring).environment(rig.calls).environment(rig.hub))
        let bounds = CGSize(width: 296, height: 600)
        let size = prompt.sizeThatFits(in: bounds)
        #expect(size.width <= bounds.width && size.height >= 44 && size.height < bounds.height)
        rig.calls.answer(ring)
        let call = try await rig.live()
        rig.computer.apply(.voiceOffer(conversationID: "c", callID: "v", offer: .init(id: "o", text: "Invia il rapporto")))
        let bar = UIHostingController(rootView: LiveCallBar(call: call).environment(rig.calls))
        let liveSize = bar.sizeThatFits(in: bounds)
        #expect(liveSize.width <= bounds.width && liveSize.height >= 88 && liveSize.height < bounds.height)
        rig.calls.hangUp(call)
        try #require(await eventually { !rig.calls.busy })
    }

    @Test func normalCallKeepsDraftAndAttachmentNeverCreatesAHistoricalPill() async throws {
        let rig = try await VoiceRig()
        defer { rig.close() }
        let ref = ChatRef(computerID: rig.computer.id, conversationID: "c")
        let draft = rig.hub.sessions.session(for: ref).composer
        draft.text = "Non inviare"
        draft.attachReady(.init(id: "file", name: "test", size: 2, type: "text/plain"), data: Data([1, 2]), on: rig.computer)
        let files = draft.attachments
        rig.start()
        let call = try await rig.live()
        #expect(rig.commands("voice.call.start").first?["mode"] == "inline")
        #expect(call.name == "Normale" && draft.text == "Non inviare" && draft.attachments == files)
        #expect(rig.commands("run.start").isEmpty && rig.commands("queue.add").isEmpty)
        let card = try VoiceFixture.decode(VoiceCallCard.self, VoiceFixture.card)
        let item = TimelineItem(id: "notice", conversationId: "c", kind: .notice, order: 1, call: card)
        #expect(CallSummaryRequest(ref: ref, computerID: ref.computerID, chat: rig.hub.conversation(ref), item: item) == nil)
        rig.remote("ended")
        try #require(await eventually { !rig.calls.busy })
        #expect(rig.commands("voice.call.end").isEmpty)
    }

    @Test func newChatUsesChosenModelAndCopiesDraftWithoutSendingIt() async throws {
        let rig = try await VoiceRig()
        defer { rig.close() }
        let draft = ComposerModel(computerID: rig.computer.id)
        draft.text = "Ancora in bozza"
        draft.cwd = "/tmp/project"
        draft.selection = .init(provider: .codex, model: "test")
        draft.attachReady(.init(id: "a", name: "prova", size: 1, type: "text/plain"), data: Data([3]), on: rig.computer)
        var created: ChatRef?
        rig.calls.startGrok(on: rig.computer, chatID: nil, draft: draft) { created = $0 }
        let call = try await rig.live()
        let ref = try #require(created)
        #expect(ref.conversationID == "c" && ref.computerID == rig.computer.id)
        #expect(rig.commands("conversation.create").first?["cwd"] == "/tmp/project")
        let copy = rig.hub.sessions.session(for: ref).composer
        #expect(copy.text == "Ancora in bozza" && copy.attachments == draft.attachments && !copy.attachments.isEmpty)
        #expect(rig.commands("run.start").isEmpty)
        rig.calls.hangUp(call)
        try #require(await eventually { !rig.calls.busy })
    }

    @Test func bothLayoutsShareTwoVoiceActionsExceptGroupsAndDeletedBots() throws {
        for chat in [nil, try VoiceFixture.chat(), try VoiceFixture.chat(#""title":"Normale""#)] {
            let actions = ComposerActions.voice(for: chat)
            #expect(actions.map(\.symbol) == ["mic", "waveform"])
            #expect(actions.map(\.label) == ["Detta", "Avvia chiamata vocale"])
        }
        #expect(ComposerActions.needsSecondRow(width: 290, running: false))
        #expect(ComposerActions.needsSecondRow(width: 330, running: true))
        #expect(!ComposerActions.needsSecondRow(width: 370, running: false))
        for fields in [#""bot":{},"group":{"members":["x"]}"#, #""bot":{},"botDeletedAt":0"#] {
            let chat = try VoiceFixture.chat(fields)
            #expect(ComposerActions.voice(for: chat) == [.dictate])
        }
    }
}
