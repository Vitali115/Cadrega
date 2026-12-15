import Foundation
import Synchronization
import Testing
@testable import Cadrega

private final class VirtualTime: Sendable {
    private let value = Mutex(10_000.0)
    func read() -> VoiceInstant {
        value.withLock { VoiceInstant(uptime: $0, epoch: 100_000 + $0) }
    }
    func advance(_ ms: Double) { value.withLock { $0 += ms } }
}

@VoiceMedia private final class VoiceHarness: GrokSocket, VoiceAudioIO, VoiceRealtimeCore {
    let time = VirtualTime()
    var frames: [JSONValue] = []
    var events: [JSONValue] = []
    var notices: [GrokCallEvent] = []
    var connectURL: URL?
    var protocols: [String] = []
    var accepts = true
    var handshake = true
    var autoEnd = false
    var patchAck = false
    var activeItem: String?
    var playing: Bool { activeItem != nil }
    var muted = false
    var started = 0
    var stopped = 0
    var closed = 0
    var played: [String] = []
    var finished: [String] = []
    var playedMs = 81
    var onOpen: (() -> Void)?
    var gate: CheckedContinuation<Void, Never>?
    var hold: String?
    private var frame: (@VoiceMedia (JSONValue) -> Void)?
    private var disconnect: (@VoiceMedia () -> Void)?
    private var emit: (@VoiceMedia (VoiceAudioEvent) -> Void)?
    var sent: [String] { frames.compactMap { $0["type"]?.string } }
    var reported: [String] { events.compactMap { $0["type"]?.string } }

    func make(configure: (inout VoiceConnection) -> Void = { _ in }) throws -> GrokCallTransport {
        var connection = try VoiceFixture.decode(VoiceConnection.self, VoiceFixture.connection)
        connection.expiresAt = 170_000
        connection.notes = nil
        configure(&connection)
        let clock = VoiceClock(sent: time.read(), coreEpoch: 110_000, received: time.read())
        return GrokCallTransport(connection: connection, core: self, audio: self, clock: clock, socket: self,
                                 now: { [time] in time.read() }, notify: { [weak self] in self?.notices.append($0) })
    }

    func open(url: URL, protocols: [String], receive: @escaping @VoiceMedia (JSONValue) -> Void,
              closed: @escaping @VoiceMedia () -> Void) {
        connectURL = url
        self.protocols = protocols
        frame = receive
        disconnect = closed
        if handshake {
            receive(["type": "session.updated"]) // stale ack before configuration
            #expect(frames.isEmpty)
            receive(["type": "conversation.created"])
            receive(["type": "session.created"])
            receive(["type": "session.updated"])
            receive(["type": "session.updated"])
        }
    }

    func send(_ event: JSONValue) throws {
        frames.append(event)
        if patchAck && event["type"] == "session.update" { inject(["type": "session.updated"]) }
    }
    func close() { closed += 1 }
    func inject(_ event: JSONValue) { frame?(event) }
    func loseSocket() { disconnect?() }

    func voiceRealtime(conversationID: String, callID: String, event: VoiceRealtimeEvent) async throws -> VoiceRealtimeResult {
        #expect(conversationID == "c" && callID == "v")
        let wire = try event.json()
        events.append(wire)
        if wire["type"] == "open" {
            onOpen?()
            guard accepts else { throw CoreError.offline }
        }
        if let hold, wire["type"]?.string == hold {
            await withCheckedContinuation { gate = $0 }
        }
        return .init(output: "Core output", autoEndAfterReply: autoEnd && wire["type"] == "call")
    }

    func start(sampleRate: Int, emit: @escaping @VoiceMedia (VoiceAudioEvent) -> Void) async throws {
        #expect(sampleRate == 24_000)
        #expect(reported == ["open"])
        self.emit = emit
        started += 1
    }
    func play(itemID: String, pcm: Data) throws {
        #expect(pcm == Data([0, 0, 1, 0]))
        activeItem = itemID
        played.append(itemID)
    }
    func finish(itemID: String) { finished.append(itemID) }
    func cut() -> VoiceCut? {
        defer { activeItem = nil }
        return activeItem.map { VoiceCut(itemID: $0, playedMs: playedMs) }
    }
    func mute(_ muted: Bool) { self.muted = muted }
    func selectSpeaker(_ enabled: Bool) async throws { emit?(.route(enabled ? "Speaker" : "Receiver")) }
    func stop() async { stopped += 1 }
    func audio(_ event: VoiceAudioEvent) { emit?(event) }
    func drain() {
        guard let id = activeItem else { Issue.record("No audio to drain"); return }
        activeItem = nil
        let now = time.read().uptime
        audio(.drained(itemID: id, start: now - 80.4, end: now, audible: true))
    }
    func speak() {
        inject(["type": "response.created"])
        inject(["type": "response.output_audio.delta", "item_id": "a", "delta": "AAABAA=="])
        inject(["type": "response.output_audio_transcript.done", "item_id": "a", "transcript": "Buona giornata"])
        inject(["type": "response.audio.done", "item_id": "a"])
    }
    func done() { inject(["type": "response.done", "response": ["status": "completed"]]) }
    func tool(_ id: String = "tool") {
        inject(["type": "response.function_call_arguments.done", "call_id": .string(id), "name": "end_call", "arguments": "{}"])
    }
    func requestEnd() {
        autoEnd = true
        inject(["type": "response.created"])
        tool()
        done()
    }
    func release() {
        hold = nil
        gate?.resume()
        gate = nil
    }
}

@Suite("Grok transport", .timeLimit(.minutes(1)))
@VoiceMedia struct GrokCallTransportTests {
    @Test func handshakeOrdersMacBeforeMicAndDeduplicatesInitialAndLiveNotes() async throws {
        let h = VoiceHarness()
        let note = try VoiceFixture.decode(VoiceCallNote.self, VoiceFixture.v2)
        let t = try h.make { $0.notes = [note] }
        h.onOpen = { [weak t, weak h] in
            #expect(h?.started == 0)
            #expect(h?.sent == ["session.update"])
            t?.receive(note, conversationID: "c", callID: "v")
        }
        try await t.start()
        #expect(h.started == 1)
        #expect(h.connectURL?.absoluteString == "wss://api.x.ai/v1/realtime?model=grok-voice-latest")
        #expect(h.protocols == ["ephemeral-test"])
        #expect(h.sent == ["session.update", "conversation.item.create", "response.create"])
        #expect(h.frames[0]["session"]?["voice"] == "liora")
        h.audio(.mic(Data([0, 0]), capturedAt: 9_980))
        #expect(h.frames.last == ["type": "input_audio_buffer.append", "audio": "AAA="])
        t.mute(true)
        #expect(h.muted)
        try await t.selectSpeaker(false)
        #expect(h.notices.contains(.route("Receiver")))
        await t.stop()
        await t.stop()
        h.loseSocket()
        h.audio(.mic(Data([1, 0]), capturedAt: 10_000))
        h.inject(["type": "response.created"])
        h.tool()
        await t.settled()
        #expect(h.closed == 1 && h.stopped == 1)
        #expect(h.reported == ["open"])
        #expect(h.sent.count == 4)
    }

    @Test func invalidEndpointCredentialsExpiryAndOuterIDNeverReachSocketOrMic() async throws {
        let invalid: [(inout VoiceConnection) -> Void] = [
            { $0.url = "wss://api.x.ai@attacker.example/v1/realtime?model=grok-voice-latest" },
            { $0.url = "ws://api.x.ai/v1/realtime?model=grok-voice-latest" },
            { $0.protocols = ["a\r\nb"] }, { $0.expiresAt = 115_000 }, { $0.expiresAt = nil },
            { $0.callId = String(repeating: "🙂", count: 41) }, { $0.sampleRate = 0 },
        ]
        for change in invalid {
            let h = VoiceHarness()
            let t = try h.make(configure: change)
            do { try await t.start(); Issue.record("Invalid connection accepted") } catch { }
            #expect(h.started == 0 && h.stopped == 1)
            #expect(h.connectURL == nil && h.events.isEmpty)
        }
    }

    @Test func macRejectsOpenAndSetupTimeoutCannotLeakMic() async throws {
        let h = VoiceHarness()
        h.accepts = false
        let t = try h.make()
        do { try await t.start(); Issue.record("Denied open succeeded") } catch { }
        #expect(h.started == 0 && h.stopped == 1)
        let slow = VoiceHarness()
        slow.handshake = false
        let stalled = try slow.make()
        let start = Task { try await stalled.start() }
        while slow.connectURL == nil { try Task.checkCancellation(); await Task.yield() }
        slow.time.advance(10_000)
        stalled.tick()
        do { try await start.value; Issue.record("Missing timeout") } catch { }
        #expect(slow.closed == 1 && slow.stopped == 1 && slow.started == 0)
        slow.inject(["type": "session.updated"])
        #expect(slow.events.isEmpty)
    }

    @Test func vadImmediatelyCutsAndTruncatesOnlyPlayedAudioAndLatePacketsStayGone() async throws {
        let h = VoiceHarness()
        let t = try h.make()
        try await t.start()
        h.audio(.mic(Data(count: 960), capturedAt: 9_900))
        h.speak()
        h.inject(["type": "input_audio_buffer.speech_started", "item_id": "x", "audio_start_ms": 10])
        #expect(h.sent.suffix(2) == ["response.cancel", "conversation.item.truncate"])
        #expect(h.frames.last?["audio_end_ms"] == 81)
        h.inject(["type": "response.audio.delta", "item_id": "a", "delta": "AAABAA=="])
        h.inject(["type": "input_audio_buffer.committed", "item_id": "x"])
        for _ in 0..<2 {
            h.inject(["type": "conversation.item.input_audio_transcription.completed", "item_id": "x", "transcript": "sì"])
        }
        h.inject(["type": "response.done", "response": ["status": "cancelled"]])
        await t.settled()
        #expect(h.played == ["a"] && h.finished == ["a"])
        #expect(h.reported == ["open", "said", "heard"])
        #expect(h.events[1]["interrupted"] == true && h.events[1]["audible"] == false)
        #expect(h.events[1]["startedAt"] == 109_919 && h.events[1]["endedAt"] == 110_000)
        #expect(h.events[2]["overVoice"] == true)
        #expect(h.events[2]["startedAt"]?.number ?? 0 < 109_860)
        await t.stop()
    }

    @Test func toolIDsAreOnceOnlyAndOutputsPrecedeSingleFollowUp() async throws {
        let h = VoiceHarness()
        let t = try h.make()
        try await t.start()
        h.hold = "heard"
        h.inject(["type": "conversation.item.input_audio_transcription.completed", "item_id": "x", "transcript": "un testo"])
        h.inject(["type": "response.created"])
        h.tool("first")
        h.tool("second")
        h.tool("first")
        h.done()
        while h.gate == nil { try Task.checkCancellation(); await Task.yield() }
        #expect(h.reported == ["open", "heard"])
        #expect(h.events.last?["overVoice"] == true)
        #expect(h.sent == ["session.update"])
        h.release()
        await t.settled()
        #expect(h.reported == ["open", "heard", "call", "call"])
        #expect(h.sent == ["session.update", "conversation.item.create", "conversation.item.create", "response.create"])
        #expect(h.frames[1]["item"] == ["type": "function_call_output", "call_id": "first", "output": "Core output"])
        #expect(h.frames[2]["item"]?["call_id"] == "second")
        await t.stop()
    }

    @Test func automaticIdleCheckCannotSendToolOrConsumeHistoryAsConsent() async throws {
        let h = VoiceHarness()
        let t = try h.make()
        try await t.start()
        h.time.advance(28_000)
        t.tick()
        h.inject(["type": "response.created"])
        h.tool()
        h.done()
        await t.settled()
        #expect(h.reported == ["open"])
        #expect(h.frames.last?["item"]?["output"]?.string?.hasPrefix("Refused") == true)
        #expect(h.sent.filter { $0 == "response.create" }.count == 1)
        await t.stop()
    }

    @Test func autoEndWaitsForFinalDrainAndSaidAckBeforeSingleClose() async throws {
        let h = VoiceHarness()
        let t = try h.make()
        try await t.start()
        h.requestEnd()
        await t.settled()
        #expect(h.sent.suffix(2) == ["conversation.item.create", "response.create"])
        #expect(h.notices.contains(.closing(true)))
        t.receive(try VoiceFixture.decode(VoiceCallNote.self, VoiceFixture.v2), conversationID: "c", callID: "v")
        h.speak()
        h.done()
        await t.settled()
        #expect(h.reported == ["open", "call", "replied"])
        #expect(!h.notices.contains(.autoEnd))
        h.hold = "said"
        h.time.advance(100.6)
        h.drain()
        while h.gate == nil { try Task.checkCancellation(); await Task.yield() }
        #expect(!h.notices.contains(.autoEnd))
        #expect(h.events.last == ["type": "said", "text": "Buona giornata", "startedAt": 110_020,
                                  "endedAt": 110_101, "interrupted": false, "audible": true])
        h.release()
        await t.settled()
        await t.stop()
        #expect(h.notices.filter { $0 == .autoEnd }.count == 1)
        #expect(h.sent.filter { $0 == "response.create" }.count == 1)
        #expect(h.stopped == 1 && h.closed == 1)
    }

    @Test func realDrainBeforeFinalTextAlsoWaitsForTranscript() async throws {
        let h = VoiceHarness()
        let t = try h.make()
        try await t.start()
        h.requestEnd()
        await t.settled()
        h.inject(["type": "response.created", "response": ["id": "r"]])
        h.inject(["type": "response.audio.delta", "item_id": "a", "delta": "AAABAA=="])
        h.inject(["type": "response.output_audio.done", "item_id": "a"])
        h.drain()
        h.inject(["type": "response.done", "response": ["id": "r", "status": "completed"]])
        await t.settled()
        #expect(!h.notices.contains(.autoEnd))
        h.inject(["type": "response.audio_transcript.done", "response_id": "r", "item_id": "a", "transcript": "Ciao"])
        await t.settled()
        #expect(h.events.last?["text"] == "Ciao")
        #expect(h.notices.contains(.autoEnd))
        await t.stop()
    }

    @Test func userBargesIntoIdleFarewellAndCallStaysOpen() async throws {
        let h = VoiceHarness()
        let t = try h.make()
        try await t.start()
        h.time.advance(28_000)
        t.tick()
        h.inject(["type": "response.created"])
        h.done()
        h.time.advance(22_000)
        t.tick()
        h.speak()
        h.done()
        h.inject(["type": "input_audio_buffer.speech_started", "item_id": "x"])
        h.time.advance(5_001)
        t.tick()
        await t.settled()
        #expect(h.notices.contains(.closing(false)))
        #expect(!h.notices.contains(.autoEnd))
        #expect(h.closed == 0)
        #expect(h.events.last?["interrupted"] == true)
        await t.stop()
    }

    @Test func fiveSecondGuardEndsAStalledGoodbye() async throws {
        let h = VoiceHarness()
        let t = try h.make()
        try await t.start()
        h.requestEnd()
        await t.settled()
        h.time.advance(4_999)
        t.tick()
        #expect(h.closed == 0)
        h.time.advance(1)
        t.tick()
        #expect(h.closed == 1 && h.notices.contains(.autoEnd))
        await t.stop()
    }

    @Test func sessionPatchRequiresSameCallAndAckAndTimesOutOnce() async throws {
        let h = VoiceHarness()
        let t = try h.make()
        try await t.start()
        do { try await t.updateSession(["voice": "eve"], callID: "other"); Issue.record("Wrong owner") } catch { }
        #expect(h.frames.count == 1)
        h.patchAck = true
        try await t.updateSession(["voice": "eve"], callID: "v")
        #expect(h.frames.last == ["type": "session.update", "session": ["voice": "eve"]])
        h.patchAck = false
        let update = Task { try await t.updateSession(["speed": 2], callID: "v") }
        while h.frames.count < 3 { try Task.checkCancellation(); await Task.yield() }
        do { try await t.updateSession(["voice": "eve"], callID: "v"); Issue.record("Parallel update") } catch { }
        h.time.advance(5_000)
        t.tick()
        do { try await update.value; Issue.record("Patch never acknowledged") } catch { }
        h.inject(["type": "session.updated"])
        await t.settled()
        await t.stop()
        #expect(h.reported == ["open", "closed"])
        #expect(h.frames.count == 3 && h.stopped == 1)
    }

    @Test(arguments: [VoiceAudioFailure.interruption, .reset, .route, .overflow])
    func lostAudioStopsOnceAndInvalidatesLateEvents(failure: VoiceAudioFailure) async throws {
        let h = VoiceHarness()
        let t = try h.make()
        try await t.start()
        h.speak()
        h.audio(.failed(failure))
        h.loseSocket()
        h.audio(.failed(.interruption))
        h.tool()
        h.done()
        await t.settled()
        await t.stop()
        #expect(h.closed == 1 && h.stopped == 1)
        #expect(h.reported == ["open", "said", "closed"])
        #expect(h.events[1]["audible"] == false)
        #expect(h.events[2]["reason"]?.string == failure.localizedDescription)
    }

    @Test func excessivePayloadsAreRejectedWholeBeforeCore() async throws {
        for event: JSONValue in [
            ["type": "conversation.item.input_audio_transcription.completed", "item_id": "x",
             "transcript": .string(String(repeating: "🙂", count: 2_001))],
            ["type": "response.output_audio_transcript.done", "item_id": "a",
             "transcript": .string(String(repeating: "x", count: 8_001))],
            ["type": "response.function_call_arguments.done", "call_id": "tool", "name": "ask_agent",
             "arguments": .string(String(repeating: "x", count: 20_001))],
        ] {
            let h = VoiceHarness()
            let t = try h.make()
            try await t.start()
            h.inject(["type": "response.created"])
            h.inject(event)
            await t.settled()
            #expect(h.reported == ["open", "closed"])
            await t.stop()
        }
    }

    @Test func vadWinsWhileAutomaticCreateIsStillInFlight() async throws {
        let h = VoiceHarness()
        let t = try h.make()
        try await t.start()
        t.receive(try VoiceFixture.decode(VoiceCallNote.self, VoiceFixture.v2), conversationID: "c", callID: "v")
        #expect(h.sent.last == "response.create")
        h.inject(["type": "input_audio_buffer.speech_started", "item_id": "x"])
        #expect(h.sent.last == "response.cancel")
        h.inject(["type": "input_audio_buffer.speech_stopped", "item_id": "x"])
        h.speak()
        h.tool()
        h.inject(["type": "response.done", "response": ["status": "cancelled"]])
        await t.settled()
        #expect(h.played.isEmpty)
        #expect(h.reported == ["open"])
        #expect(h.sent.filter { $0 == "response.create" }.count == 1)
        h.time.advance(420)
        t.tick()
        #expect(h.sent.filter { $0 == "response.create" }.count == 2)
        await t.stop()
    }

    @Test func replacingGenerationDropsPendingToolAndFinalTranscript() async throws {
        let h = VoiceHarness()
        let t = try h.make()
        try await t.start()
        h.hold = "heard"
        h.inject(["type": "conversation.item.input_audio_transcription.completed", "item_id": "x", "transcript": "un testo"])
        while h.gate == nil { try Task.checkCancellation(); await Task.yield() }
        h.speak()
        h.tool()
        await t.stop(discardPending: true)
        h.release()
        h.loseSocket()
        await t.settled()
        #expect(h.reported == ["open", "heard"])
        #expect(h.sent == ["session.update"])
        #expect(h.closed == 1 && h.stopped == 1)
    }

    @Test func cuttingAnApprovedGoodbyeCommitsInterruptedSpeechAndEnds() async throws {
        let h = VoiceHarness()
        let t = try h.make()
        try await t.start()
        h.requestEnd()
        await t.settled()
        h.speak()
        h.inject(["type": "input_audio_buffer.speech_started", "item_id": "x"])
        h.inject(["type": "response.done", "response": ["status": "cancelled"]])
        await t.settled()
        #expect(h.events.last?["interrupted"] == true)
        #expect(h.events.last?["audible"] == false)
        #expect(h.notices.contains(.autoEnd))
        await t.stop()
    }
}
