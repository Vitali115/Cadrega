import Foundation
import Synchronization
import Testing
@testable import Cadrega

enum MobileFixture {
    static let pin = String(repeating: "A", count: 43)
    static let engines = #"""
    [{"engine":"grok","available":true,"voices":[{"id":"ara","label":"Ara"},{"id":"eve","label":"Eve"}],
      "capabilities":{"frontAgent":true,"speed":true,"liveVoiceSwitch":true,"videoFrames":true}},
     {"engine":"codex","available":true,"voices":[{"id":"cove","label":"Cove"}]}]
    """#

    static func capabilities(edit: Bool = true) -> String {
        #"{"version":1,"nowMs":110000,"voice":{"transports":["grok","codex"],"notesV2":true,"invites":true,"callback":true,"botVoiceUpdate":\#(edit)},"push":{"enabled":false,"environments":[],"maxTokenHexBytes":512}}"#
    }

    static func commands(_ core: FakeCore, _ method: String) -> [JSONValue] {
        core.requests.compactMap { try? JSONDecoder().decode(JSONValue.self, from: $0.body) }.filter { $0["method"]?.string == method }
    }
}

@MainActor
private final class VoiceProfileMac {
    let core = FakeCore()
    let computer = Computer(id: MobileFixture.pin, name: "Mac di prova", kind: .paired)
    var ref: ChatRef { .init(computerID: computer.id, conversationID: "c") }
    var updates: [JSONValue] { MobileFixture.commands(core, "mobile.botVoice.update") }

    func open(edit: Bool = true, refusal: String? = nil) async throws -> BotVoiceEditor {
        let bootstrap = Mutex(0)
        core.answers = [
            "mobile.capabilities": MobileFixture.capabilities(edit: edit),
            "voice.settings.get": VoiceFixture.settings, "voice.engines": MobileFixture.engines,
            "mobile.botVoice.update": #"{"conversationId":"c","botRevision":1,"voice":{"allowIncomingCalls":true,"engine":"codex","language":"en"}}"#,
        ]
        core.rpc = { command in
            if command["method"] == "bootstrap" {
                let fresh = bootstrap.withLock { n in n += 1; return n > 1 }
                let profile = fresh
                    ? #""botRevision":7,"bot":{"name":"Dot","voice":{"engine":"grok","speed":1.8,"voice":"eve"}}"#
                    : #""bot":{"name":"Dot","voice":{"engine":"codex","language":"en","voice":"cove"}}"#
                return ("200 OK", #"{"result":{"conversations":[{"id":"c","provider":"codex","updatedAt":1,\#(profile)}]}}"#)
            }
            if command["method"] == "mobile.botVoice.update", let refusal {
                if refusal == "forbidden" { return ("403 Forbidden", #"{"error":"Accesso negato"}"#) }
                return ("409 Conflict", #"{"error":"Rifiuto","conflict":{"code":"\#(refusal)","current":{"botRevision":6}}}"#)
            }
            return nil
        }
        let port = try await core.start()
        let url = try #require(URL(string: "http://127.0.0.1:\(port)"))
        computer.attach(.init(baseURL: url, token: "secret", direct: false))
        try #require(await eventually { self.computer.isOnline && self.computer.hasData })
        let editor = BotVoiceEditor(ref: ref, computer: computer)
        await editor.load()
        return editor
    }

    func close() { computer.detach(); core.stop() }
}

@MainActor
@Suite("Mobile Bot voice", .serialized)
struct BotVoiceTests {
    @Test func readsMacDefaultsAndSendsOnlyEditedFieldsWithBoundConsent() async throws {
        let mac = VoiceProfileMac()
        defer { mac.close() }
        let editor = try await mac.open()
        #expect(editor.canEdit && !editor.canSave)
        #expect(editor.choice.language == "en" && editor.choice.engine == "codex")
        #expect(editor.choice.speed == 1.5 && editor.choice.voice == "cove" && !editor.choice.incoming)
        editor.choice.incoming = true
        #expect(await editor.save() == false)
        #expect(mac.updates.isEmpty)
        #expect(await editor.save(confirmedIncoming: true))
        let wire = try #require(mac.updates.first)
        #expect(wire == ["method": "mobile.botVoice.update", "expectedRevision": 0, "conversationId": "c",
                         "patch": ["allowIncomingCalls": true], "consent": ["computerPin": .string(MobileFixture.pin), "conversationId": "c"]])
        #expect(mac.computer.conversation("c")?.botRevision == 1)
        #expect(editor.choice.incoming && !editor.canSave)
    }

    @Test func incompatibleTimbreResetsAndSpeedLimitsAreEnforced() async throws {
        let mac = VoiceProfileMac()
        defer { mac.close() }
        let editor = try await mac.open()
        let grok = try #require(editor.engines.first(where: { $0.engine == "grok" }))
        editor.choice.selectEngine(grok)
        #expect(editor.choice.voice == "" && editor.defaultVoice == "liora")
        editor.choice.speed = 2
        editor.choice.language = "pt"
        #expect(editor.patch == .init(engine: .grok, voice: "", language: .pt, speed: 2))
        let client = try #require(mac.computer.client)
        for patch in [MobileBotVoicePatch(speed: 0.49), .init(speed: 2.01), .init(engine: .gemini), .init(voice: "../x"),
                      .init(), .init(allowIncomingCalls: true)] {
            await #expect(throws: CoreError.self) {
                try await client.mobileBotVoiceUpdate(conversationID: "c", expectedRevision: 0, patch: patch,
                    consent: .init(computerPin: MobileFixture.pin, conversationId: "other"))
            }
        }
        #expect(mac.updates.isEmpty)
        _ = try await client.mobileBotVoiceUpdate(conversationID: "c", expectedRevision: 0, patch: editor.patch)
        #expect(mac.updates.first?["patch"] == ["engine": "grok", "voice": "", "speed": 2, "language": "pt"])
        #expect(mac.updates.first?["consent"] == nil)
    }

    @Test func staleRereadsAndRequiresFreshReviewAndConsent() async throws {
        let mac = VoiceProfileMac()
        defer { mac.close() }
        let editor = try await mac.open(refusal: "stale")
        editor.choice.incoming = true
        editor.choice.speed = 0.5
        #expect(await editor.save(confirmedIncoming: true) == false)
        #expect(mac.updates.count == 1 && editor.review && !editor.canSave)
        #expect(MobileFixture.commands(mac.core, "bootstrap").count == 2)
        #expect(editor.chat?.botRevision == 7 && editor.choice.speed == 1.8 && editor.choice.voice == "eve")
        #expect(!editor.choice.incoming && editor.patch == .init())
        editor.choice.incoming = true
        #expect(await editor.save(confirmedIncoming: true) == false)
        editor.review = false
        #expect(await editor.save() == false)
        #expect(mac.updates.count == 1)
        #expect(await editor.save(confirmedIncoming: true) == false)
        #expect(mac.updates.last?["expectedRevision"] == 7 && mac.updates.count == 2)
        #expect(mac.updates.last?["patch"] == ["allowIncomingCalls": true])
    }

    @Test(arguments: ["home-only", "forbidden"])
    func refusalRestoresCurrentValueAndLocksControls(_ refusal: String) async throws {
        let mac = VoiceProfileMac()
        defer { mac.close() }
        let editor = try await mac.open(refusal: refusal)
        editor.choice.speed = 0.5
        #expect(await editor.save() == false)
        #expect(!editor.canEdit && editor.choice.speed == 1.5)
        #expect(mac.updates.count == 1)
    }

    @Test func noGrantKeepsTheProfileVisibleAndNeverWrites() async throws {
        let mac = VoiceProfileMac()
        defer { mac.close() }
        let editor = try await mac.open(edit: false)
        #expect(!editor.canEdit && editor.choice.voice == "cove")
        editor.choice.incoming = true
        #expect(await editor.save(confirmedIncoming: true) == false)
        #expect(mac.updates.isEmpty)
    }

    @Test func invalidRevisionDeletedGroupAndMismatchedMacCannotWrite() async throws {
        let mac = VoiceProfileMac()
        defer { mac.close() }
        let editor = try await mac.open()
        for fields in [#""bot":{},"botDeletedAt":1"#, #""bot":{},"group":{"members":[]}"#, #""bot":{},"botRevision":-1"#] {
            mac.computer.upsert(try VoiceFixture.chat(fields))
            await editor.load()
            editor.choice.incoming = true
            #expect(!editor.canEdit)
            #expect(await editor.save(confirmedIncoming: true) == false)
        }
        let wrong = BotVoiceEditor(ref: .init(computerID: "elsewhere", conversationID: "c"), computer: mac.computer)
        #expect(wrong.chat == nil && !wrong.canEdit && mac.updates.isEmpty)
    }

    @Test func inheritedValuesAndOptOutAreSparse() throws {
        let settings = try VoiceFixture.decode(VoiceSettings.self, VoiceFixture.settings)
        var profile = VoiceChoice(.init(allowIncomingCalls: true), defaults: settings)
        let before = profile
        #expect(profile.engine == "grok" && profile.language == "it" && profile.speed == 1.5)
        profile.incoming = false
        #expect(profile.changes(from: before) == .init(allowIncomingCalls: false))
    }
}
