import CoreGraphics
import Foundation
import Testing
@testable import Cadrega

/// Accounts in their own colours, as the desktop colours them (providers.ts `providerEntries`).
@Suite("Provider colours")
struct ProviderPresetTests {
    let catalog = ModelCatalog(
        models: [
            ModelDescriptor(provider: .claude, model: "opus", label: "Opus 5.5", isDefault: true),
            ModelDescriptor(provider: .claude, providerInstanceID: "claude:work", model: "opus", label: "Opus 5.5", accountName: "Lavoro"),
            ModelDescriptor(provider: .codex, model: "gpt", label: "GPT-6.2", isDefault: true),
            ModelDescriptor(provider: .codex, providerInstanceID: "codex:work", model: "gpt", label: "GPT-6.2", accountName: "Codex 2"),
            ModelDescriptor(provider: .grok, model: "grok-5", label: "Grok 5"),
            ModelDescriptor(provider: .antigravity, model: "gemini-3-pro", label: "Gemini 3 Pro"),
        ],
        accounts: [
            ProviderAccount(provider: .codex, id: "codex:default", name: "Personale"),
            ProviderAccount(provider: .codex, id: "codex:work", name: "Codex 2"),
            ProviderAccount(provider: .claude, id: "claude:default", name: "Claude"),
            ProviderAccount(provider: .claude, id: "claude:work", name: "Lavoro"),
        ])

    @Test func thePresetsAreTheDesktopsEleven() {
        #expect(ProviderPreset.all.map(\.id) == ["violet", "blue", "aqua", "green", "sage", "amber", "mistral", "terracotta", "coral", "pink", "graphite"])
        let violet = ProviderPreset.byID("violet")!
        #expect(violet.mark == 0x838AFF && violet.accent == 0xBCA7F0 && violet.spark == 0xEEDCFF)
        #expect(violet.scene == [0x514A92, 0x8274CF, 0xB493E0, 0x6474BF])
        #expect(violet.light == .init(mark: 0x5D56D8, accent: 0x5532AE, spark: 0x7349DF))
        #expect(ProviderPreset.all.allSatisfy { $0.scene.count == 4 })
        // Where nobody chose: each provider's own.
        #expect(ProviderPreset.native(for: .codex).id == "violet")
        #expect(ProviderPreset.native(for: .claude).id == "terracotta")
        #expect(ProviderPreset.native(for: .antigravity).id == "amber")
        #expect(ProviderPreset.native(for: .grok).id == "graphite")
        #expect(ProviderPreset.native(for: .meta).id == "blue")
        #expect(ProviderPreset.native(for: .demo).id == "sage")
        #expect(ProviderPreset.byID("nope") == nil && ProviderPreset.byID(nil) == nil)
        // Mistral Vibe's own colour: its logo's orange, its stripes red to yellow for the scene.
        #expect(ProviderPreset.native(for: .mistral).id == "mistral")
        let mistral = ProviderPreset.byID("mistral")!
        #expect(mistral.name == "Mistral" && mistral.mark == 0xFF8205 && mistral.accent == 0xFFB84D && mistral.spark == 0xFFE27A)
        #expect(mistral.scene == [0xE10500, 0xFA500F, 0xFF8205, 0xFFD800])
        #expect(mistral.light == .init(mark: 0xC94F00, accent: 0xB54700, spark: 0xE06B00))
        // New accounts never take it by themselves.
        #expect(!ProviderPreset.auto.contains("mistral") && ProviderPreset.auto.count == 10)
    }

    @Test func aMistralAccountWearsItsOwnColourUntilOneIsChosen() {
        let catalog = ModelCatalog(models: [ModelDescriptor(provider: .mistral, model: "devstral-2", label: "Devstral 2", isDefault: true)])
        let plain = ProviderEntry.entries(catalog: catalog, prefs: ProviderPrefs()).first { $0.id == "mistral:default" }!
        #expect(plain.preset == nil && plain.cardPreset.id == "mistral")
        let chosen = ProviderEntry.entries(catalog: catalog, prefs: ProviderPrefs(colors: ["mistral:default": "aqua"])).first { $0.id == "mistral:default" }!
        #expect(chosen.preset?.id == "aqua" && chosen.cardPreset.id == "aqua")
        #expect(UsagePalette.style("mistral:default", entries: [plain]).dark == 0xFF8205)
        #expect(UsagePalette.style("mistral:default", entries: []).light == 0xC94F00)
    }

    @Test func eachAccountWearsItsSavedColourOrTheNextFreeOne() {
        let prefs = ProviderPrefs(colors: ["codex:work": "pink"])
        let entries = ProviderEntry.entries(catalog: catalog, prefs: prefs)
        let colours = Dictionary(uniqueKeysWithValues: entries.map { ($0.id, $0.cardPreset.id) })
        #expect(colours["codex:default"] == "violet")
        #expect(colours["codex:work"] == "pink")
        #expect(colours["claude:default"] == "terracotta")
        // Violet and pink are taken, terracotta too: the next free one in the automatic order.
        #expect(colours["claude:work"] == "aqua")
        #expect(colours["antigravity:default"] == "amber")
        #expect(colours["grok:default"] == "graphite")
        // Without Settings: the desktop picker's order of providers, accounts as the registry lists them.
        #expect(entries.map(\.id) == ["claude:default", "claude:work", "codex:default", "codex:work", "grok:default", "antigravity:default"])
    }

    @Test func settingsOrderHideAndColourThePicker() {
        let prefs = ProviderPrefs(order: ["codex:work", "claude:default"], colors: ["codex:work": "green", "antigravity:default": "coral"], hidden: ["claude:work"])
        let options = ComposerOptions(catalog: catalog, providers: [], loadout: nil, prefs: prefs)
        #expect(options.providers.map(\.provider) == [.codex, .claude, .grok, .antigravity])
        #expect(options.provider(.codex)?.accounts.map(\.id) == ["codex:work", "codex:default"])
        #expect(options.provider(.codex)?.accounts.map(\.preset.id) == ["green", "violet"])
        // A hidden account is out of the picker, its models too.
        #expect(options.provider(.claude)?.accounts.map(\.id) == ["claude:default"])
        #expect(!options.models.contains { $0.instance == "claude:work" })
        #expect(options.provider(.antigravity)?.accounts.first?.preset.id == "coral")
        // The effort bar's colour is the selection's account's.
        #expect(options.preset(for: ModelSelection(provider: .codex, providerInstanceID: "codex:work", model: "gpt")).id == "green")
        #expect(options.preset(for: ModelSelection(provider: .claude, model: "opus")).id == "terracotta")
        #expect(options.preset(for: ModelSelection(provider: .meta, model: "muse")).id == "blue")
    }

    @Test func aSwitchedOffAccountLeavesAndASignedOutOneStays() {
        var off = ProviderAccount(provider: .codex, id: "codex:off", name: "Spento")
        off.enabled = false
        let signedOut = ProviderAccount(provider: .codex, id: "codex:out", name: "Uscito", state: "signedOut")
        let catalog = ModelCatalog(models: [ModelDescriptor(provider: .codex, model: "gpt", label: "GPT-6.2")], accounts: [off, signedOut])
        let options = ComposerOptions(catalog: catalog, providers: [], loadout: nil)
        let accounts = options.provider(.codex)?.accounts ?? []
        // Accounts in the registry's order, before the instances only the models name.
        #expect(accounts.map(\.id) == ["codex:out", "codex:default"])
        #expect(accounts.map(\.signedOut) == [true, false])
    }

    @Test func appearanceGetIsReadForItsProviders() throws {
        let json = #"{"result":{"theme":"dark","providers":{"order":["codex:default"],"colors":{"codex:default":"aqua"},"hidden":["grok:default"],"subagentTint":true}}}"#
        let envelope = try JSONDecoder().decode(CoreClient.Envelope<AppearanceDocument>.self, from: Data(json.utf8))
        #expect(envelope.result?.providers == ProviderPrefs(order: ["codex:default"], colors: ["codex:default": "aqua"], hidden: ["grok:default"]))
        // An appearance never saved, or one without providers: nothing chosen.
        let bare = try JSONDecoder().decode(CoreClient.Envelope<AppearanceDocument>.self, from: Data(#"{"result":{"theme":"light"}}"#.utf8))
        #expect(bare.result?.providers == ProviderPrefs())
    }
}

/// The picker lists an account's current models; the older ones wait behind «Altri modelli».
@Suite("Reduced model list")
struct ModelRowsTests {
    @Test func oneRowAModelTheOlderOnesApart() {
        let catalog = ModelCatalog(models: [
            ModelDescriptor(provider: .claude, model: "opus", label: "Opus 5.5", isDefault: true),
            ModelDescriptor(provider: .claude, model: "opus[1m]", label: "Opus 5.5 (1M context)"),
            ModelDescriptor(provider: .claude, model: "sonnet", label: "Sonnet 5.5 with 1M context"),
            ModelDescriptor(provider: .claude, model: "haiku", label: "Haiku 5.5"),
            ModelDescriptor(provider: .claude, model: "haiku-4-5", label: "Haiku 4.5", secondary: true),
            ModelDescriptor(provider: .claude, model: "opus-4-6", label: "Opus 4.6 200K", secondary: true),
            ModelDescriptor(provider: .codex, model: "gpt-low", label: "GPT-6.2 (low)"),
            ModelDescriptor(provider: .codex, model: "gpt-medium", label: "GPT-6.2 (medium)"),
            ModelDescriptor(provider: .codex, model: "gpt-high", label: "GPT-6.2 (high)"),
            ModelDescriptor(provider: .codex, model: "mini", label: "GPT-6.2 Mini"),
            ModelDescriptor(provider: .antigravity, model: "a", label: "Gemini 3 Pro"),
            ModelDescriptor(provider: .antigravity, model: "b", label: "Gemini 3 Pro"),
        ])
        let options = ComposerOptions(catalog: catalog, providers: [], loadout: nil)
        let claude = options.rows(provider: .claude, instance: "claude:default")
        #expect(claude.main.map(\.model) == ["opus", "sonnet", "haiku"])
        #expect(claude.others.map(\.model) == ["haiku-4-5", "opus-4-6"])
        // A model's levels and context windows read as one row.
        #expect(options.rows(provider: .codex, instance: "codex:default").main.map(\.model) == ["gpt-low", "mini"])
        #expect(options.rows(provider: .codex, instance: "codex:default").others.isEmpty)
        // Antigravity's native ids stay apart even under one name.
        #expect(options.rows(provider: .antigravity, instance: "antigravity:default").main.count == 2)
        #expect(ComposerOptions.baseLabel(catalog.models[1]) == "Opus 5.5")
        #expect(ComposerOptions.baseLabel(catalog.models[2]) == "Sonnet 5.5")
        #expect(ComposerOptions.baseLabel(catalog.models[7]) == "GPT-6.2")
    }
}

/// The iPhone records, the Mac transcribes: the clip, the request and the answers.
@Suite("Dictation")
struct DictationTests {
    func pcm(seconds: Double, rate: Int = 16_000) -> Data { Data(count: Int(seconds * Double(rate)) * 2) }

    @Test func aClipIsAWAVTheMacTakes() throws {
        let wav = WAVClip.wav(pcm: pcm(seconds: 1), rate: 16_000)
        #expect(wav.count == 44 + 32_000)
        #expect(String(decoding: wav.prefix(4), as: UTF8.self) == "RIFF")
        #expect(String(decoding: wav[8..<16], as: UTF8.self) == "WAVEfmt ")
        let clip = try #require(WAVClip.inspect(wav))
        #expect(clip.rate == 16_000 && clip.channels == 1 && clip.bits == 16 && clip.format == 1)
        #expect(clip.seconds == 1)
        #expect(clip.problem == nil)
        // About 32 KB a second: two minutes stay far under the Mac's 10 MB.
        #expect(Double(WAVClip.wav(pcm: pcm(seconds: 120), rate: 16_000).count) < Double(WAVClip.maxBytes) * 0.4)
    }

    @Test func aChunkBeforeTheDataIsSkippedAsTheMacSkipsIt() throws {
        // AVAudioRecorder writes a FLLR chunk between fmt and data.
        let plain = WAVClip.wav(pcm: pcm(seconds: 0.5), rate: 16_000)
        var padded = Data(plain.prefix(36))
        padded.append(contentsOf: Array("FLLR".utf8))
        padded.append(contentsOf: [6, 0, 0, 0, 0, 0, 0, 0, 0, 0])
        padded.append(plain.suffix(from: 36))
        let clip = try #require(WAVClip.inspect(padded))
        #expect(clip.seconds == 0.5 && clip.problem == nil)
    }

    @Test func whatTheMacWouldRefuseIsSaidBeforeSending() throws {
        #expect(WAVClip.inspect(Data("not a wav at all".utf8)) == nil)
        #expect(try #require(WAVClip.inspect(WAVClip.wav(pcm: Data(), rate: 16_000))).problem == "La registrazione è vuota.")
        #expect(try #require(WAVClip.inspect(WAVClip.wav(pcm: pcm(seconds: 121), rate: 16_000))).problem == "La dettatura è limitata a 120 secondi per volta.")
    }

    @MainActor
    @Test func theRecorderAsksForSixteenKilohertzMonoSixteenBitPCM() {
        let settings = VoiceRecorder.settings
        #expect(settings["AVSampleRateKey"] as? Int == 16_000)
        #expect(settings["AVNumberOfChannelsKey"] as? Int == 1)
        #expect(settings["AVLinearPCMBitDepthKey"] as? Int == 16)
        #expect(settings["AVLinearPCMIsFloatKey"] as? Bool == false)
        #expect(settings["AVLinearPCMIsBigEndianKey"] as? Bool == false)
        // The meter: silence flat, a voice near the top, never past it.
        #expect(VoiceRecorder.level(decibels: -160) == 0)
        #expect(VoiceRecorder.level(decibels: -.infinity) == 0)
        #expect(VoiceRecorder.level(decibels: 0) == 1)
        #expect(VoiceRecorder.level(decibels: -28) == 0.5)
        #expect(DictationBar.clock(0) == "0:00" && DictationBar.clock(75.6) == "1:15")
    }

    @Test func theTranscribeAddressIsTheDesktopClientsOwn() {
        let base = URL(string: "http://127.0.0.1:5123")!
        #expect(CoreClient.transcribeURL(base: base, cwd: "/Users/me/Progetti/a b+c&d", accountID: "codex:work").absoluteString
            == "http://127.0.0.1:5123/voice/transcribe?cwd=%2FUsers%2Fme%2FProgetti%2Fa%20b%2Bc%26d&accountId=codex%3Awork")
        // No project, no account: an empty folder, and no account at all.
        #expect(CoreClient.transcribeURL(base: base, cwd: "", accountID: nil).absoluteString == "http://127.0.0.1:5123/voice/transcribe?cwd=")
        #expect(CoreClient.transcribeURL(base: base, cwd: "/w", accountID: "").absoluteString == "http://127.0.0.1:5123/voice/transcribe?cwd=%2Fw")
    }

    @Test func theAnswersAreReadWithTheEngineThatFailed() throws {
        let heard = try CoreClient.transcript(status: 200, body: Data(#"{"result":{"text":"ciao","engine":"codex"}}"#.utf8))
        #expect(heard.text == "ciao" && heard.engine == "codex")
        do {
            _ = try CoreClient.transcript(status: 400, body: Data(#"{"error":"Codex non è collegato.","engine":"codex","failure":"signedOut"}"#.utf8))
            Issue.record("an error answer reads as an error")
        } catch let error as DictationError {
            #expect(error == DictationError(message: "Codex non è collegato.", engine: "codex", failure: "signedOut"))
            #expect(error.localizedDescription == "Codex non è collegato.")
        }
        #expect(throws: DictationError(message: "La dettatura è limitata a 10 MB di audio.")) {
            try CoreClient.transcript(status: 413, body: Data())
        }
        #expect(throws: CoreError.unauthorized) { try CoreClient.transcript(status: 401, body: Data()) }
        let cleaned = try JSONDecoder().decode(CoreClient.Envelope<DictationCleanup>.self, from: Data(#"{"result":{"text":"Ciao.","raw":"ciao","cleaned":true,"removed":false}}"#.utf8)).result
        #expect(cleaned?.text == "Ciao." && cleaned?.raw == "ciao" && cleaned?.cleaned == true && cleaned?.kept == nil)
        let off = try JSONDecoder().decode(CoreClient.Envelope<DictationCleanup>.self, from: Data(#"{"result":{"text":"ciao","raw":"ciao","cleaned":false,"kept":"off"}}"#.utf8)).result
        #expect(off?.kept == "off" && off?.cleaned == false)
    }

    @Test func theWordsJoinTheDraft() {
        #expect(ComposerModel.joined(draft: "", dictated: "  ciao  ") == "ciao")
        #expect(ComposerModel.joined(draft: "Scrivi", dictated: "una mail") == "Scrivi una mail")
        #expect(ComposerModel.joined(draft: "Scrivi  ", dictated: "una mail") == "Scrivi una mail")
        #expect(ComposerModel.joined(draft: "Prima riga\n", dictated: "seconda") == "Prima riga\nseconda")
        #expect(ComposerModel.joined(draft: "resta", dictated: "   ") == "resta")
    }

    @Test func theClipGoesRawToTheMacAndComesBackAsWords() async throws {
        let core = FakeCore()
        let port = try await core.start()
        defer { core.stop() }
        let client = CoreClient(endpoint: CoreEndpoint(baseURL: URL(string: "http://127.0.0.1:\(port)")!, token: "secret", direct: true))
        let wav = WAVClip.wav(pcm: Data((0..<16_000).map { UInt8($0 % 256) }), rate: 16_000)
        await client.prepareDictation()
        let heard = try await client.transcribe(audio: wav, cwd: "/w/app", accountID: "codex:work")
        #expect(heard.text == "  ciao dal Mac ")
        let cleaned = try await client.cleanDictation(text: "ciao dal Mac")
        #expect(cleaned.text == "Ciao dal Mac." && cleaned.raw == "ciao dal Mac")
        let requests = core.requests
        #expect(requests.map(\.path) == ["/voice/clean", "/voice/transcribe?cwd=%2Fw%2Fapp&accountId=codex%3Awork", "/voice/clean"])
        #expect(try JSONDecoder().decode(JSONValue.self, from: requests[0].body) == ["prepare": true])
        let upload = requests[1]
        #expect(upload.headers["content-type"] == "audio/wav")
        #expect(upload.headers["authorization"] == "Bearer secret")
        #expect(upload.body == wav)
        #expect(try JSONDecoder().decode(JSONValue.self, from: requests[2].body) == ["text": "ciao dal Mac"])
        // What is not a WAV: the Mac's words, with its engine.
        await #expect(throws: DictationError(message: "La registrazione non è un file WAV.", engine: "codex", failure: "failed")) {
            try await client.transcribe(audio: Data("nope".utf8), cwd: nil)
        }
    }
}

/// The Bot tab wears Segretario's own face.
@Suite("Segretario's face")
struct SegretarioLookTests {
    func bot(_ id: String, name: String, shape: String, color: String, deleted: Bool = false) -> Conversation {
        var object: [String: JSONValue] = [
            "id": .string(id), "title": .string(id), "cwd": "/w", "provider": "claude", "state": "completed", "updatedAt": 1,
            "bot": ["name": .string(name), "label": "", "description": "", "shape": .string(shape), "color": .string(color), "photo": ""],
        ]
        if deleted { object["botDeletedAt"] = 5 }
        return try! JSONValue.object(object).decode(Conversation.self)
    }

    @Test func theBotNamedSegretarioOnAMacGivesItsFace() {
        let pro = [bot("a", name: "Ricercatore", shape: "hex", color: "green"), bot("b", name: " segretario ", shape: "pumpkin", color: "orange")]
        let mini = [bot("c", name: "Segretario", shape: "blob", color: "violet")]
        // The first Mac given (the linked ones come first) wins, whatever the name's case.
        #expect(BotLook.segretario(among: [pro, mini]) == BotLook(shape: "pumpkin", color: "orange"))
        #expect(BotLook.segretario(among: [mini, pro]) == BotLook(shape: "blob", color: "violet"))
    }

    @Test func withoutItTheSquintInBlue() {
        #expect(BotLook.segretarioFallback == BotLook(shape: "squint", color: "blue"))
        #expect(BotLook.segretario(among: []) == .segretarioFallback)
        #expect(BotLook.segretario(among: [[bot("a", name: "Memorio", shape: "hex", color: "green")]]) == .segretarioFallback)
        // A deleted Segretario is no face; a blank shape or colour takes the fallback's.
        #expect(BotLook.segretario(among: [[bot("a", name: "Segretario", shape: "hex", color: "green", deleted: true)]]) == .segretarioFallback)
        #expect(BotLook.segretario(among: [[bot("a", name: "Segretario", shape: "", color: "pink")]]) == BotLook(shape: "squint", color: "pink"))
    }
}
