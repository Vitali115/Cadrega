import SwiftUI

/// The editable values are separate from the sparse overrides saved on the Bot.
/// A blank timbre follows the selected engine's Mac preference.
struct VoiceChoice: Equatable {
    var engine: String
    var voice: String
    var language: String
    var speed: Double
    var incoming: Bool

    init(_ profile: BotVoiceSettings? = nil, defaults: VoiceSettings? = nil) {
        engine = profile?.engine ?? defaults?.realtime?.engine ?? "codex"
        voice = profile?.voice ?? ""
        let language = defaults?.realtime?.language ?? "auto"
        self.language = profile?.language ?? (language == "auto" ? defaults?.language ?? "auto" : language)
        speed = min(2, max(0.5, profile?.speed ?? defaults?.realtime?.speed ?? 1))
        incoming = profile?.allowIncomingCalls == true
    }

    mutating func selectEngine(_ next: VoiceEngineStatus) {
        guard engine != next.engine else { return }
        engine = next.engine
        if next.voices?.contains(where: { $0.id == voice }) != true { voice = "" }
    }

    func changes(from original: Self) -> MobileBotVoicePatch {
        let changedEngine = engine != original.engine
        return MobileBotVoicePatch(
            engine: changedEngine ? .init(rawValue: engine) : nil,
            voice: changedEngine || voice != original.voice ? voice : nil,
            language: language != original.language ? .init(rawValue: language) : nil,
            speed: speed != original.speed ? speed : nil,
            allowIncomingCalls: incoming != original.incoming ? incoming : nil
        )
    }

    var livePreferences: VoiceCallPreferences {
        .init(engine: .grok, voice: voice.isEmpty ? nil : voice, speed: speed, language: .init(rawValue: language))
    }
}

@MainActor @Observable
final class BotVoiceEditor {
    let ref: ChatRef
    private let computer: Computer
    private var revision: UInt64?
    private var source: VoicePushSource?
    private var saved = VoiceChoice()
    private var defaults: VoiceSettings?
    private(set) var engines: [VoiceEngineStatus] = []
    private(set) var busy = false
    private(set) var editable = false
    private(set) var error: String?
    var review = false
    var choice = VoiceChoice()

    init(ref: ChatRef, computer: Computer) {
        self.ref = ref
        self.computer = computer
        if let chat { read(chat) }
    }

    var chat: Conversation? {
        guard computer.id == ref.computerID, let chat = computer.conversation(ref.conversationID),
              chat.showsCallCards else { return nil }
        return chat
    }
    var name: String { chat?.voiceTitle ?? "Bot" }
    var canEdit: Bool { editable && chat != nil && revision != nil && source != nil && source == computer.voiceSource }
    var patch: MobileBotVoicePatch { choice.changes(from: saved) }
    var canSave: Bool { canEdit && !busy && patch != .init() && !review }
    var defaultVoice: String? { choice.engine == "codex" ? defaults?.voice : defaults?.realtime?.voices?[choice.engine] }

    private func read(_ chat: Conversation) {
        revision = chat.botRevision
        saved = VoiceChoice(chat.bot?.voice, defaults: defaults)
        choice = saved
    }

    func load() async {
        guard !busy, let chat else { return }
        busy = true
        defer { busy = false }
        editable = false
        error = nil
        read(chat)
        guard let source = computer.voiceSource, let client = computer.client else {
            error = CoreError.offline.localizedDescription
            return
        }
        do {
            guard let caps = try await client.mobileCapabilities() else {
                // Don't depend on voice.engines or settings existing on older Macs.
                error = CallCoordinator.legacyMessage
                return
            }
            let settings = try await client.voiceSettingsGet()
            let statuses = try await client.voiceEngines()
            guard computer.voiceSource == source, let current = self.chat else { throw CoreError.offline }
            self.source = source
            defaults = settings
            engines = statuses.filter { ["grok", "codex"].contains($0.engine) && caps.voice.transports.contains($0.engine) }
            read(current)
            editable = caps.voice.botVoiceUpdate
        } catch BotVoiceRefusal.homeOnly, CoreError.forbidden {
            self.error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    /// Enabling incoming calls always needs a fresh affirmative gesture, scoped to
    /// this exact Bot on this Mac. The profile revision is the one the person saw.
    func save(confirmedIncoming: Bool = false) async -> Bool {
        guard canSave, let revision, let client = computer.client, let source else { return false }
        let change = patch
        var consent: MobileBotVoiceConsent?
        if change.allowIncomingCalls == true {
            guard confirmedIncoming else { return false }
            consent = .init(computerPin: ref.computerID, conversationId: ref.conversationID)
        }
        error = nil
        busy = true
        defer { busy = false }
        do {
            let result = try await client.mobileBotVoiceUpdate(conversationID: ref.conversationID, expectedRevision: revision,
                                                              patch: change, consent: consent)
            guard computer.voiceSource == source, var latest = chat else { throw CoreError.offline }
            if let value = latest.botRevision, value <= result.botRevision {
                latest.bot?.voice = result.voice
                latest.botRevision = result.botRevision
                computer.upsert(latest)
            }
            read(latest)
            return true
        } catch BotVoiceRefusal.stale {
            // Do not rebase a previous consent or patch onto a new profile.
            editable = false
            do {
                let snapshot = try await client.bootstrap()
                guard computer.voiceSource == source, let current = chat,
                      let fresh = snapshot.conversations.first(where: { $0.id == ref.conversationID }),
                      fresh.showsCallCards, let next = fresh.botRevision, next > revision else { throw BotVoiceRefusal.stale }
                if let value = current.botRevision, value > next {
                    read(current)
                } else {
                    computer.upsert(fresh)
                    read(fresh)
                }
                review = true
                editable = true
            } catch { self.error = error.localizedDescription }
        } catch BotVoiceRefusal.homeOnly, BotVoiceRefusal.forbidden, CoreError.forbidden {
            editable = false
            if let chat { read(chat) }
        } catch {
            self.error = error.localizedDescription
        }
        return false
    }
}

/// A sheet target carries both ids, even when opened from a filtered, multi-Mac grid.
struct BotVoiceSection: View {
    struct Target: Identifiable {
        let id: ChatRef
    }
    @Environment(ComputerHub.self) private var hub
    @Environment(\.dismiss) private var dismiss
    let target: Target

    var body: some View {
        NavigationStack {
            Group {
                if let computer = hub.computer(target.id.computerID), hub.conversation(target.id)?.showsCallCards == true {
                    BotVoiceForm(ref: target.id, computer: computer)
                } else {
                    ContentUnavailableView("Bot non disponibile", systemImage: "waveform.slash")
                }
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Chiudi", systemImage: "xmark", role: .cancel) { dismiss() }
                }
            }
        }
    }
}

private struct BotVoiceForm: View {
    let computer: Computer
    @State private var editor: BotVoiceEditor
    @State private var confirming = false
    @Environment(\.dismiss) private var dismiss

    init(ref: ChatRef, computer: Computer) {
        self.computer = computer
        _editor = State(initialValue: BotVoiceEditor(ref: ref, computer: computer))
    }

    var body: some View {
        @Bindable var editor = editor
        Form {
            Section {
                Picker("Motore", selection: Binding(get: { editor.choice.engine }, set: { engine in
                    if let status = editor.engines.first(where: { $0.engine == engine }) { editor.choice.selectEngine(status) }
                })) {
                    if !editor.engines.contains(where: { $0.engine == editor.choice.engine }) {
                        Text(editor.choice.engine.capitalized).tag(editor.choice.engine)
                    }
                    ForEach(editor.engines, id: \.engine) { engine in
                        Text(engine.engine.capitalized).tag(engine.engine).disabled(!engine.available)
                    }
                }
                let status = editor.engines.first { $0.engine == editor.choice.engine }
                VoiceControls(choice: $editor.choice, engine: status, defaultVoice: editor.defaultVoice)
                if status?.available == false { Text("Configura \(editor.choice.engine.capitalized) sul Mac.").font(.footnote) }
            } header: {
                Label(computer.name, systemImage: computer.symbol)
            } footer: {
                Text("Le scelte di questo Bot hanno la precedenza su quelle del Mac. Su iPhone le chiamate dirette usano Grok. Per Codex puoi rispondere sul Mac.")
            }
            .disabled(!editor.canEdit || editor.busy)
            Section {
                Toggle("Il Bot può chiamarti", isOn: $editor.choice.incoming)
                    .disabled(!editor.canEdit || editor.busy)
            } footer: {
                Text("Questa scelta riguarda il Bot su \(computer.name). Gli avvisi su iPhone si impostano separatamente.")
            }
            if editor.busy { ProgressView() }
            else {
                if !editor.canEdit { Label("Modifica sul Mac del Bot", systemImage: "lock") }
                if let error = editor.error {
                    Section {
                        Text(error).font(.footnote)
                        Button("Rileggi dal Mac") { Task { await editor.load() } }
                    }
                }
            }
        }
        .navigationTitle("Voce · \(editor.name)")
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Salva") {
                    if editor.patch.allowIncomingCalls == true { confirming = true }
                    else { save() }
                }
                .disabled(!editor.canSave)
            }
        }
        .interactiveDismissDisabled(editor.busy)
        .alert("Consentire a \(editor.name) di chiamarti?", isPresented: $confirming) {
            Button("Consenti chiamate") { save(confirmed: true) }
            Button("Annulla", role: .cancel) {}
        } message: { Text("Autorizzi questo Bot su \(computer.name) ad avviare chiamate in entrata.") }
        .alert("Il profilo è cambiato", isPresented: $editor.review) {
            Button("Controlla i valori") {}
        } message: {
            Text("Ho riletto il Bot dal Mac. Se vuoi ancora applicare le modifiche, selezionale di nuovo e conferma con Salva.")
        }
        .task(id: computer.voiceSource) { await editor.load() }
    }

    private func save(confirmed: Bool = false) {
        Task { if await editor.save(confirmedIncoming: confirmed) { dismiss() } }
    }
}

struct VoiceControls: View {
    @Binding var choice: VoiceChoice
    let engine: VoiceEngineStatus?
    var defaultVoice: String?
    var live = false

    var body: some View {
        let voices = engine?.voices ?? []
        Picker("Timbro", selection: $choice.voice) {
            if !live { Text(defaultVoice.map { "Mac · \($0.capitalized)" } ?? "Come sul Mac").tag("") }
            if !choice.voice.isEmpty && !voices.contains(where: { $0.id == choice.voice }) {
                Text(choice.voice.capitalized).tag(choice.voice)
            }
            ForEach(voices) { voice in Text(voice.label).tag(voice.id) }
        }
        .disabled(live && engine?.capabilities?.liveVoiceSwitch != true)
        Picker("Lingua", selection: $choice.language) {
            ForEach(VoiceCallPreferences.Language.allCases, id: \.rawValue) { language in
                Text(language == .auto ? "Automatica" :
                    Locale(identifier: "it").localizedString(forLanguageCode: language.rawValue)?.capitalized ?? language.rawValue)
                    .tag(language.rawValue)
            }
        }
        VStack(alignment: .leading) {
            LabeledContent("Velocità", value: "\(choice.speed.formatted(.number.precision(.fractionLength(1...2))))×")
            Slider(value: $choice.speed, in: 0.5...2, step: 0.05)
                .accessibilityLabel("Velocità della voce")
        }
        .disabled(engine?.capabilities?.speed == false)
    }
}
