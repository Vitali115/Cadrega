import Foundation
import Testing
@testable import Cadrega

/// Literal wire fixtures. A card names the same call with callId instead of id.
enum VoiceFixture {
    static let entry = #"{"id":"e","role":"user","text":"Ciao","at":101.125,"partial":true}"#
    static let common = #""kind":"bot","direction":"outgoing","engine":"grok","voice":"liora","videoEnabled":false,"startedAt":100.5,"summaryStatus":"pending""#
    static let session = #""id":"v","conversationId":"c","speed":1.25,"language":"it",\#(common)"#
    static let record = #"{\#(session),"status":"ended","endedAt":30101,"durationMs":30000.5,"entries":[\#(entry)]}"#
    static let state = #"{\#(session),"status":"live","entryCount":1}"#
    static let card = #"{\#(common),"status":"ended","callId":"v","entryCount":1,"durationMs":30000.5,"endedAt":30101}"#
    static let ring = #"{"type":"voice.call.ring","callId":"v","conversationId":"c","botName":"Titolo della chat","at":93.625}"#
    static let v1 = #"{"id":"n","text":"Attendi","speak":false}"#
    static let v2 = #"{"id":"n2","text":"Procedo?","speak":true,"kind":"question","runId":"r","questionId":"q"}"#
    static let connection = #"""
    {"callId":"v","conversationId":"c","engine":"grok","url":"wss://api.x.ai/v1/realtime?model=grok-voice-latest",
      "protocols":["ephemeral-test"],"expiresAt":500.375,"session":{"voice":"liora","tools":[{"name":"ask"}]},
      "sampleRate":24000,"notes":[\#(v1),\#(v2)]}
    """#
    static let settings = #"""
    {"voice":"cove","language":"auto","dictation":{"engine":"codex","language":"auto","cleanup":{"enabled":false,"level":"medium"}},
     "realtime":{"engine":"grok","speed":1.5,"language":"it","voices":{"grok":"liora"},"looks":{"grok":{"liora":{"type":"future"}}}}}
    """#
    static let engines = #"""
    [{"engine":"grok","available":false,"reason":"Accedi a Grok","accounts":[]},
     {"engine":"future","available":true,"voices":[{"id":"v","label":"Voce","gender":"x"}],
      "capabilities":{"frontAgent":true,"speed":false,"liveVoiceSwitch":false,"videoFrames":false}}]
    """#

    static func decode<T: Decodable>(_ type: T.Type, _ wire: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(wire.utf8))
    }

    static func chat(_ fields: String = #""bot":{"name":"Dot"}"#) throws -> Conversation {
        try decode(Conversation.self, #"{"id":"c","provider":"codex","updatedAt":1,\#(fields)}"#)
    }
}

@Suite("Voice contracts", .serialized)
struct VoiceContractTests {
    @Test func recordStateAndCardAreDistinctAndRoundTripFractionalTimes() throws {
        let record = try VoiceFixture.decode(VoiceCallRecord.self, VoiceFixture.record)
        let state = try VoiceFixture.decode(VoiceCallState.self, VoiceFixture.state)
        let card = try VoiceFixture.decode(VoiceCallCard.self, VoiceFixture.card)
        #expect(record.id == state.id && record.id == card.callId)
        #expect(record.entries.first?.at == 101.125)
        #expect(record.entries.first?.partial == true)
        #expect(state.startedAt == 100.5 && state.entryCount == 1 && state.endedAt == nil)
        #expect(card.durationMs == 30000.5 && card.outcome == "ended" && card.summaryStatus == "pending")
        #expect(try JSONValue.encoding(card)["outcome"] == nil)
        #expect(try JSONValue.encoding(record).decode(VoiceCallRecord.self) == record)
        #expect(throws: DecodingError.self) { try VoiceFixture.decode(VoiceCallState.self, VoiceFixture.record) }
        #expect(throws: DecodingError.self) { try VoiceFixture.decode(VoiceCallRecord.self, VoiceFixture.state) }
        #expect(throws: DecodingError.self) { try VoiceFixture.decode(VoiceCallCard.self, VoiceFixture.state) }
    }

    @Test func settingsAndProfileDoNotGrantVoiceAccessByDefault() throws {
        let old = try VoiceFixture.chat()
        #expect(old.botRevision == 0 && old.voice == nil && old.bot?.voice == nil)
        let chat = try VoiceFixture.chat(#""bot":{"voice":{"speed":0.5,"engine":"future","language":"ja"}},"botRevision":8,"voice":"holding","linkedVoiceChatId":"l","voiceLinkOf":"o""#)
        #expect(chat.botRevision == 8 && chat.voice == "holding")
        #expect(chat.linkedVoiceChatId == "l" && chat.voiceLinkOf == "o")
        #expect(chat.bot?.voice?.engine == "future" && chat.bot?.voice?.language == "ja")
        #expect(chat.bot?.voice?.allowIncomingCalls == nil)
        let invalid = try VoiceFixture.chat(#""bot":{"voice":{"allowIncomingCalls":true}},"botRevision":-1"#)
        #expect(invalid.botRevision == nil && invalid.bot?.voice?.allowIncomingCalls == true)
        let legacy = try VoiceFixture.decode(VoiceSettings.self, #"{"voice":"sol","language":"it"}"#)
        #expect(legacy.realtime == nil)
        let settings = try VoiceFixture.decode(VoiceSettings.self, VoiceFixture.settings)
        #expect(settings.realtime?.looks?["grok"]?["liora"]?.type == "future")
        #expect(settings.realtime?.voices?["grok"] == "liora")
        #expect(settings.dictation?.cleanup?.afterSend == nil)
        let engines = try VoiceFixture.decode([VoiceEngineStatus].self, VoiceFixture.engines)
        #expect(engines.first?.available == false && engines.first?.reason == "Accedi a Grok")
        #expect(engines.last?.engine == "future" && engines.last?.voices?.first?.gender == "x")
    }

    @Test func missingSocketCredentialsAndProfileConflictsStayExplicit() throws {
        let incomplete = VoiceFixture.connection.replacingOccurrences(of: #""protocols":["ephemeral-test"],"#, with: "")
        #expect(throws: DecodingError.self) { try VoiceFixture.decode(VoiceConnection.self, incomplete) }
        let withoutTransport = try VoiceFixture.decode(VoiceCallUpdate.self, #"{"call":\#(VoiceFixture.record)}"#)
        #expect(withoutTransport.connection == nil && withoutTransport.useCodexWebRtc == nil)
        let stale = #"{"error":"Profilo cambiato","conflict":{"code":"stale","current":{"botRevision":5}}}"#
        #expect(CoreError.from(status: 409, body: Data(stale.utf8)) == .conflict("Profilo cambiato"))
    }

    @Test func notesAtHandshakeAndLiveIncludeBothGenerations() throws {
        let connection = try VoiceFixture.decode(VoiceConnection.self, VoiceFixture.connection)
        let notes = try #require(connection.notes)
        #expect(notes.map(\.id) == ["n", "n2"])
        #expect(notes.first?.kind == nil && notes.first?.speak == false)
        #expect(notes.last?.runId == "r" && notes.last?.questionId == "q")
        #expect(connection.expiresAt == 500.375 && connection.sampleRate == 24_000)
        #expect(connection.session["tools"]?.array?.first?["name"] == "ask")
        for (note, wire) in zip(notes, [VoiceFixture.v1, VoiceFixture.v2]) {
            let text = #"{"type":"voice.note","conversationId":"c","callId":"v",\#(wire.dropFirst())"#
            guard case .voiceNote("c", "v", let pushed) = Push.decode(text: text) else { Issue.record("Missing note"); return }
            #expect(pushed == note)
        }
        for kind in ["work", "idle", "progress", "result", "question", "resolved", "typed", "resume", "future"] {
            let wire = VoiceFixture.v2.replacingOccurrences(of: #""question""#, with: #""\#(kind)""#)
            let note = try VoiceFixture.decode(VoiceCallNote.self, wire)
            #expect(try JSONValue.encoding(note)["kind"]?.string == kind)
        }
    }

    @Test func ringIsAnInvitationAndOnlyExplicitNullClearsAnOffer() {
        let ring = Push.decode(text: VoiceFixture.ring)
        guard case .voiceCallRing(let invitation) = ring else { Issue.record("Missing ring"); return }
        #expect(ring.kind == "voice.call.ring" && invitation.at == 93.625)
        #expect(invitation.video == nil && invitation.reason == nil)
        let prefix = #"{"type":"voice.offer","callId":"v","conversationId":"c""#
        let offer = Push.decode(text: prefix + #","offer":{"id":"o","text":"Forse un’eco"}}"#)
        guard case .voiceOffer("c", "v", let suggestion) = offer else { Issue.record("Missing offer"); return }
        #expect(offer.kind == "voice.offer" && suggestion?.id == "o")
        guard case .voiceOffer("c", "v", nil) = Push.decode(text: prefix + #","offer":null}"#) else {
            Issue.record("Explicit null should dismiss"); return
        }
        for suffix in ["}", #","offer":{}}"#, #","offer":false}"#] {
            guard case .other = Push.decode(text: prefix + suffix) else { Issue.record("Invalid offer changed state"); return }
        }
        guard case .other = Push.decode(text: #"{"type":"voice.call.ring","callId":"v"}"#) else {
            Issue.record("Accepted incomplete invitation"); return
        }
    }

    @Test func stateAndTranscriptHaveDifferentEnvelopes() {
        let state = VoiceFixture.state.replacingOccurrences(of: "live", with: "future")
        guard case .voiceCallState(let call) = Push.decode(text: #"{"type":"voice.call.state","call":\#(state)}"#),
              case .voiceCallTranscript("c", "v", let entry) = Push.decode(text: #"{"type":"voice.call.transcript","conversationId":"c","callId":"v","entry":\#(VoiceFixture.entry)}"#)
        else { Issue.record("Missing state or transcript"); return }
        #expect(call.status == "future" && call.id == "v" && call.entryCount == 1)
        #expect(entry.text == "Ciao" && entry.at == 101.125)
    }

    private func client(_ core: FakeCore) async throws -> CoreClient {
        let port = try await core.start()
        let url = try #require(URL(string: "http://127.0.0.1:\(port)"))
        return CoreClient(endpoint: CoreEndpoint(baseURL: url, token: "secret", direct: true), clientID: "owner")
    }

    @Test func rpcCommandsUseTheOwnerAndTheExactMacEnvelopes() async throws {
        let core = FakeCore()
        core.answers = [
            "voice.engines": VoiceFixture.engines, "voice.settings.get": VoiceFixture.settings,
            "voice.call.start": #"{"call":\#(VoiceFixture.record),"connection":\#(VoiceFixture.connection)}"#,
            "voice.call.answer": #"{"call":\#(VoiceFixture.record),"useCodexWebRtc":true}"#,
            "voice.call.update": #"{"call":\#(VoiceFixture.record),"sessionPatch":{"speed":2}}"#,
            "voice.call.decline": VoiceFixture.record, "voice.call.end": VoiceFixture.record,
            "voice.call.get": VoiceFixture.record, "voice.call.list": "[\(VoiceFixture.state)]",
            "voice.start": #"{"conversationId":"c","sdp":"answer"}"#,
            "voice.realtime": #"{"output":"ok","autoEndAfterReply":true}"#, "voice.text": #"{"sent":true}"#,
        ]
        let client = try await client(core)
        defer { client.invalidate(); core.stop() }
        let engines = try await client.voiceEngines()
        let settings = try await client.voiceSettingsGet()
        #expect(engines.count == 2 && settings.realtime?.speed == 1.5)
        let start = try await client.voiceCallStart(conversationID: "c", mode: .bot, preferences: .init(engine: .grok, voice: "liora", speed: 1.5, language: .it))
        let answer = try await client.voiceCallAnswer(callID: "v")
        let update = try await client.voiceCallUpdate(callID: "v", preferences: .init(speed: 2), videoEnabled: false)
        #expect(start.connection?.callId == start.call.id)
        #expect(answer.connection == nil && answer.useCodexWebRtc == true)
        #expect(update.sessionPatch?["speed"] == 2)
        try await client.voiceCallDecline(callID: "v")
        try await client.voiceCallEnd(callID: "v", reason: " Fine ")
        let record = try await client.voiceCallGet(callID: "v")
        let list = try await client.voiceCallList(conversationID: "c", limit: 200)
        #expect(list.first?.id == record.id)
        let sdp = try await client.voiceStart(conversationID: "c", callID: "v", sdp: "offer")
        #expect(sdp.sdp == "answer")
        let tool = try await client.voiceRealtime(conversationID: "c", callID: "v", event: .call(callID: "tool", name: "ask", arguments: "{}"))
        #expect(tool.autoEndAfterReply == true && tool.output == "ok")
        let text = try await client.voiceText(conversationID: "c", callID: "v", text: " Sì ", offerID: "o")
        #expect(text.sent)

        let requests = core.requests
        #expect(requests.allSatisfy { $0.method == "POST" && $0.path == "/rpc" })
        let wire = try requests.map { try JSONDecoder().decode(JSONValue.self, from: $0.body) }
        try #require(wire.count == 12)
        #expect(wire[0] == ["method": "voice.engines"])
        #expect(wire[1] == ["method": "voice.settings.get"])
        let expectedStart: JSONValue = ["method": "voice.call.start", "conversationId": "c", "clientId": "owner", "mode": "bot", "video": false,
                                        "engine": "grok", "voice": "liora", "speed": 1.5, "language": "it"]
        #expect(wire[2] == expectedStart)
        #expect(wire[3] == ["method": "voice.call.answer", "callId": "v", "clientId": "owner", "video": false])
        #expect(wire[4] == ["method": "voice.call.update", "callId": "v", "speed": 2, "videoEnabled": false])
        #expect(wire[5] == ["method": "voice.call.decline", "callId": "v"])
        #expect(wire[6] == ["method": "voice.call.end", "callId": "v", "reason": "Fine"])
        #expect(wire[7] == ["method": "voice.call.get", "callId": "v"])
        #expect(wire[8] == ["method": "voice.call.list", "conversationId": "c", "limit": 200])
        #expect(wire[9] == ["method": "voice.start", "callId": "v", "conversationId": "c", "clientId": "owner", "sdp": "offer"])
        #expect(wire[10] == ["method": "voice.realtime", "callId": "v", "conversationId": "c",
                             "event": ["type": "call", "callId": "tool", "name": "ask", "arguments": "{}"]])
        #expect(wire[11] == ["method": "voice.text", "callId": "v", "conversationId": "c", "text": "Sì", "offerId": "o"])
    }

    @Test func uncertainSideEffectsAreNotRetried() async throws {
        let core = FakeCore()
        core.answers = ["voice.call.start": "null", "voice.call.answer": "{}", "voice.realtime": "null"]
        let client = try await client(core)
        defer { client.invalidate(); core.stop() }
        await #expect(throws: CoreError.self) { try await client.voiceCallStart(conversationID: "c", mode: .inline) }
        await #expect(throws: CoreError.self) { try await client.voiceCallAnswer(callID: "v") }
        await #expect(throws: CoreError.self) {
            try await client.voiceRealtime(conversationID: "c", callID: "v", event: .call(callID: "tool", name: "ask", arguments: "{}"))
        }
        #expect(core.requests.count == 3)
    }

    @Test func realtimeControlRetainsTimingAndRejectsOversizeCommands() async throws {
        let heard = try VoiceRealtimeEvent.heard(text: " Sì ", overVoice: true, startedAt: 123.0625).json()
        #expect(heard == ["type": "heard", "text": "Sì", "overVoice": true, "startedAt": 123.0625])
        let said = try VoiceRealtimeEvent.said(text: "", startedAt: 124, endedAt: 125, interrupted: true, audible: false).json()
        #expect(said == ["type": "said", "text": "", "startedAt": 124, "endedAt": 125, "interrupted": true, "audible": false])
        #expect(try VoiceRealtimeEvent.open.json() == ["type": "open"])
        #expect(try VoiceRealtimeEvent.replied.json() == ["type": "replied"])
        #expect(try VoiceRealtimeEvent.closed().json() == ["type": "closed"])
        #expect(throws: CoreError.self) { try VoiceRealtimeEvent.heard(text: String(repeating: "🙂", count: 2_001), overVoice: false).json() }
        #expect(throws: CoreError.self) { try VoiceRealtimeEvent.said(text: String(repeating: "x", count: 8_001), startedAt: 1, endedAt: 2, interrupted: false, audible: true).json() }
        #expect(throws: CoreError.self) { try VoiceRealtimeEvent.call(callID: "t", name: "ask", arguments: String(repeating: "x", count: 20_001)).json() }
        let core = FakeCore()
        let client = try await client(core)
        defer { client.invalidate(); core.stop() }
        let long = String(repeating: "x", count: 81)
        await #expect(throws: CoreError.self) { try await client.voiceRealtime(conversationID: "c", callID: long, event: .open) }
        await #expect(throws: CoreError.self) { try await client.voiceStart(conversationID: "c", callID: long, sdp: "offer") }
        await #expect(throws: CoreError.self) { try await client.voiceText(conversationID: "c", callID: "v", text: " ", offerID: "o") }
        await #expect(throws: CoreError.self) { try await client.voiceCallUpdate(callID: "v", preferences: .init(speed: 2.01)) }
        #expect(core.requests.isEmpty)
    }

    @MainActor
    @Test func onlyTheMacSocketDeliversVoiceAcrossReconnects() async throws {
        let core = FakeCore()
        core.answers = ["bootstrap": LiveCoreTests.bootstrap, "timeline.page": #"{"items":[],"turns":[]}"#, "executions.list": "[]"]
        let port = try await core.start()
        let hub = ComputerHub(store: .memory)
        var received: [VoicePushSource] = []
        hub.onVoicePush = { source, push in
            if case .voiceCallRing = push { received.append(source) }
        }
        let mac = try hub.addDirect(url: "http://127.0.0.1:\(port)", token: "secret", name: "Test")
        let timeline = ChatTimeline(ref: ChatRef(computerID: mac.id, conversationID: "c1"))
        timeline.start(on: mac)
        defer { timeline.stop(); mac.detach(); core.stop() }
        try #require(await eventually { core.socketCount == 2 && timeline.loaded && mac.isOnline })
        core.push(VoiceFixture.ring)
        try #require(await eventually { !received.isEmpty })
        let first = try #require(received.first)
        #expect(first.computerID == mac.id && first.clientID == mac.client?.clientID)
        core.dropSockets()
        try #require(await eventually { mac.voiceGeneration > first.generation && core.socketCount == 2 })
        core.push(VoiceFixture.ring)
        try #require(await eventually { received.last?.generation == mac.voiceGeneration })
        #expect(received.count == 2 && received.last?.clientID == first.clientID)
        #expect(timeline.rows.isEmpty)
    }
}
