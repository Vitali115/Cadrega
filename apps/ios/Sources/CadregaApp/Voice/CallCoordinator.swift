import Foundation
import Observation

extension Conversation {
    var canCall: Bool { !isGroup && botDeletedAt == nil }
    var voiceTitle: String {
        if let name = bot?.name, !name.isEmpty { return name }
        return displayTitle
    }
}

struct IncomingCall: Identifiable {
    let source: VoicePushSource
    let invite: MobileActiveInvite
    let name: String
    let engine: String
    let clock: VoiceClock

    var id: String { "\(source.computerID)/\(invite.callId)" }
    var ref: ChatRef { ChatRef(computerID: source.computerID, conversationID: invite.conversationId) }
    func remaining(at uptime: Double) -> Double {
        max(0, Double(invite.expiresAt) - clock.epoch(uptime) - clock.margin(at: uptime))
    }
}

/// One local attempt from the initial gesture to release. Only a successful start/answer
/// acquires a callId. Neither a broadcast nor a read of a live record grants ownership.
@MainActor @Observable
final class PhoneCall {
    let source: VoicePushSource
    let client: CoreClient
    var name: String
    var chatID: String?
    var callID: String?
    var connectedAt: Date?
    var ending = false
    var muted = false
    var route = ""
    var speaking = false
    var playing = false
    var working = false
    var closing = false
    var adjusting = false
    var offer: VoiceOffer?
    var engine: VoiceEngineStatus?
    var preferences = BotVoiceSettings()
    var mediaGeneration = 0

    @ObservationIgnored var reservation = UUID()
    @ObservationIgnored var transport: GrokCallTransport?
    @ObservationIgnored var clock = VoiceClock(uncalibrated: .now)
    @ObservationIgnored var notes: [(String, VoiceCallNote)] = []
    @ObservationIgnored var delivering = false
    @ObservationIgnored var finishedIDs = Set<String>()
    @ObservationIgnored var events: Task<Void, Never>?
    @ObservationIgnored var monitor: Task<Void, Never>?
    @ObservationIgnored var deadline: Task<Void, Never>?

    init(source: VoicePushSource, client: CoreClient, name: String, chatID: String?) {
        self.source = source
        self.client = client
        self.name = name
        self.chatID = chatID
    }

    var live: Bool { connectedAt != nil && !ending }
    var status: String {
        if ending { return "Chiusura…" }
        if closing { return "Saluto in corso…" }
        if !live { return "Connessione…" }
        if adjusting { return "Cambio voce…" }
        if playing { return "Grok parla" }
        if muted { return "Microfono spento" }
        if speaking { return "Stai parlando" }
        if working { return "Al lavoro" }
        return "In ascolto"
    }
}

@MainActor @Observable
final class CallCoordinator {
    typealias MakeTransport = @VoiceMedia @Sendable (
        VoiceConnection, CoreClient, UUID, VoiceClock, @escaping @VoiceMedia @Sendable (GrokCallEvent) -> Void
    ) -> GrokCallTransport

    static let legacyMessage = "Aggiorna Cadrega sul Mac per le chiamate. Puoi ancora dettare e leggere le chiamate dei Bot."
    static let grokMessage = "Su iPhone le chiamate dirette usano Grok. Configura Grok sul Mac o usa Dettatura."
    private let hub: ComputerHub
    private let owner: AudioSessionOwner
    private let permission: @MainActor () async throws -> Void
    private let makeTransport: MakeTransport
    private let now: @Sendable () -> VoiceInstant

    private(set) var current: PhoneCall?
    private(set) var incoming: IncomingCall?
    private(set) var foreground = false
    private(set) var declining = false
    var message: String?
    var busy: Bool { current != nil || incoming != nil || declining }
    private var restrictions: [VoicePushSource: String] = [:]

    @ObservationIgnored private var validations: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private var finishedDuringRead: [String: Set<String>] = [:]
    @ObservationIgnored private var deferredInvites = Set<String>()
    @ObservationIgnored private var expiry: Task<Void, Never>?
    @ObservationIgnored private var notificationInvites: [String: MobilePushRoute] = [:]
    @ObservationIgnored private var interrupted: [String: (source: VoicePushSource, chat: String, call: String)] = [:]

    init(hub: ComputerHub, owner: AudioSessionOwner = .shared,
         permission: @escaping @MainActor () async throws -> Void = AudioSessionOwner.requestPermissionForUserGesture,
         now: @escaping @Sendable () -> VoiceInstant = { .now },
         makeTransport: @escaping MakeTransport = { connection, client, id, clock, notify in
             GrokCallTransport(connection: connection, core: client, audio: VoiceAudioEngine(reservation: id),
                               clock: clock, notify: notify)
         }) {
        self.hub = hub
        self.owner = owner
        self.permission = permission
        self.now = now
        self.makeTransport = makeTransport
        hub.onVoicePush = { [weak self] source, push in self?.receive(source, push) }
        hub.onVoiceLink = { [weak self] id in self?.linkChanged(id) }
    }

    private var activeScenes: [UUID] = []
    var presentingScene: UUID? { activeScenes.last }

    func scene(_ id: UUID, active: Bool) {
        activeScenes.removeAll { $0 == id }
        if active { activeScenes.append(id) }
        if foreground != !activeScenes.isEmpty { setForeground(!activeScenes.isEmpty) }
    }

    private func setForeground(_ active: Bool) {
        foreground = active
        if !active { current?.offer = nil }
        else { recoverInvites() }
    }

    /// Only a call that was already live may keep recording in the background.
    /// Inactive alone can mean that the iOS permission dialog is on screen.
    func didEnterBackground() {
        if let call = current, !call.live { finish(call, discard: true) }
    }

    func restriction(on computer: Computer) -> String? {
        computer.voiceSource.flatMap { restrictions[$0] }
    }

    private func isCurrent(_ call: PhoneCall) -> Bool {
        current === call && !call.ending && hub.computer(call.source.computerID)?.voiceSource == call.source
    }

    private func check(_ call: PhoneCall) throws {
        guard isCurrent(call) else { throw CancellationError() }
    }

    private func probe(_ client: CoreClient, source: VoicePushSource) async throws -> (MobileCapabilities, VoiceClock) {
        let sent = now()
        let result = try await client.mobileCapabilities()
        let received = now()
        try Task.checkCancellation()
        guard hub.computer(source.computerID)?.voiceSource == source else { throw CancellationError() }
        guard let capabilities = result else {
            restrictions[source] = Self.legacyMessage
            throw CoreError.rejected(Self.legacyMessage)
        }
        restrictions[source] = capabilities.voice.transports.contains("grok") ? nil : Self.grokMessage
        let clock = VoiceClock(sent: sent, coreEpoch: Double(capabilities.nowMs), received: received)
        return (capabilities, clock)
    }

    // MARK: A single global event stream per Mac

    private func linkChanged(_ id: String) {
        validations.removeValue(forKey: id)?.cancel()
        finishedDuringRead[id] = nil
        restrictions = restrictions.filter { $0.key.computerID != id }
        deferredInvites.remove(id)
        let computer = hub.computer(id)
        let source = computer?.voiceSource
        if incoming?.source.computerID == id, incoming?.source != source {
            clearInvite()
            checkDeferredInvites()
        }
        if let call = current, call.source.computerID == id, call.source != source {
            interrupt(call)
        }
        guard let source, let client = computer?.client else { return }
        reconcile(source, client)
        if foreground { refreshInvite(on: id) }
    }

    private func interrupt(_ call: PhoneCall) {
        if let chat = call.chatID, let id = call.callID {
            interrupted[call.source.computerID] = (call.source, chat, id)
        }
        finish(call, discard: true, end: false, error: "Collegamento al Mac interrotto. Puoi riprendere con una nuova chiamata.")
        if let computer = hub.computer(call.source.computerID), let source = computer.voiceSource, let client = computer.client {
            reconcile(source, client)
        }
    }

    /// The record alone cannot prove ownership on a new socket. Never reopen audio.
    /// Only the original client may release the interrupted record, once, if still active.
    private func reconcile(_ source: VoicePushSource, _ client: CoreClient) {
        guard let lost = interrupted.removeValue(forKey: source.computerID) else { return }
        Task {
            guard let record = try? await client.voiceCallGet(callID: lost.call, timeout: 8),
                  record.id == lost.call, record.conversationId == lost.chat,
                  hub.computer(source.computerID)?.voiceSource == source, source.clientID == lost.source.clientID,
                  ["live", "connecting", "ending"].contains(record.status) else { return }
            _ = try? await client.voiceCallEnd(callID: lost.call)
        }
    }

    private func receive(_ source: VoicePushSource, _ push: Push) {
        guard hub.computer(source.computerID)?.voiceSource == source else { return }
        let call = current.flatMap { $0.source == source && !$0.ending ? $0 : nil }
        switch push {
        case .voiceCallRing(let ring):
            refreshInvite(on: source.computerID, matching: ring)
        case .voiceCallState(let state):
            if state.status != "ringing" {
                // A late update to an older call's summary must not cancel a different ring.
                finishedDuringRead[source.computerID]?.insert(state.id)
                if let incoming, incoming.source == source, incoming.invite.callId == state.id,
                   incoming.invite.conversationId == state.conversationId {
                    clearInvite()
                    checkDeferredInvites()
                }
            }
            guard let call, call.chatID == state.conversationId else { return }
            if !["connecting", "live", "ending", "ringing"].contains(state.status) {
                if call.callID == nil { call.finishedIDs.insert(state.id) }
                if call.callID == state.id {
                    finish(call, discard: true, end: false, error: state.status == "failed" ? "La chiamata è stata interrotta." : nil)
                }
            } else if call.callID == state.id {
                if state.engine != "grok" || state.status == "ringing" { interrupt(call) }
                if state.status == "ending" { call.closing = true; call.offer = nil }
            }
        case let .voiceNote(chatID, callID, note):
            guard let call, call.chatID == chatID, call.callID == nil || call.callID == callID else { return }
            guard call.notes.count < 256 else { finish(call, discard: true, error: GrokFailure.control.localizedDescription); return }
            call.notes.append((callID, note))
            deliverNotes(call)
        case let .voiceOffer(chatID, callID, offer):
            guard let call, call.chatID == chatID, call.callID == callID else { return }
            call.offer = foreground && call.live && !call.closing ? offer : nil
        default: break
        }
    }

    private func deliverNotes(_ call: PhoneCall) {
        guard !call.delivering, let transport = call.transport, let chat = call.chatID, let id = call.callID else { return }
        call.delivering = true
        Task {
            while isCurrent(call), call.transport === transport, !call.notes.isEmpty {
                let (target, note) = call.notes.removeFirst()
                if target == id { await transport.receive(note, conversationID: chat, callID: id) }
            }
            call.delivering = false
            if isCurrent(call), !call.notes.isEmpty { deliverNotes(call) }
        }
    }

    // MARK: Recovering and answering invitations

    private func recoverInvites() {
        guard foreground else { return }
        for computer in hub.online { refreshInvite(on: computer.id) }
    }

    private func checkDeferredInvites() {
        guard foreground, !busy else { return }
        let ids = deferredInvites
        deferredInvites.removeAll()
        for id in ids { refreshInvite(on: id) }
    }

    /// Foreground recovery and the global socket can race the tap. Apply its
    /// tighter deadline even to a concurrent read of the same invitation.
    func limitInvite(on pin: String, to route: MobilePushRoute) {
        guard route.kind.isInvite, route.subjectId != nil else { return }
        notificationInvites[pin] = route
        if let incoming, incoming.source.computerID == pin, incoming.invite.callId == route.subjectId,
           incoming.invite.conversationId == route.conversationId {
            if route.canInvite(at: PushWire.now) { scheduleExpiry(incoming) }
            else { clearInvite() }
        }
    }

    private func notificationLimit(for ring: IncomingCall) -> Double {
        guard let route = notificationInvites[ring.source.computerID],
              route.conversationId == ring.invite.conversationId, route.subjectId == ring.invite.callId
        else { return .infinity }
        guard route.kind.rawValue == ring.invite.kind.rawValue, let until = route.actionUntilMs else { return 0 }
        return max(0, Double(until) - Double(PushWire.now))
    }

    /// Also used on foreground entry or after a notification tap. This read never claims a call.
    func refreshInvite(on computerID: String, matching ring: VoiceCallRing? = nil, notification: MobilePushRoute? = nil) {
        guard foreground, let computer = hub.computer(computerID),
              let source = computer.voiceSource, let client = computer.client else { return }
        if current != nil || declining || (incoming != nil && incoming?.source != source) {
            // Never interrupt another Mac. Re-read the authoritative slot once free.
            if ring != nil || current?.source != source { deferredInvites.insert(computerID) }
            return
        }
        deferredInvites.remove(computerID)
        validations[computerID]?.cancel()
        finishedDuringRead[computerID] = []
        validations[computerID] = Task {
            defer {
                if !Task.isCancelled {
                    validations[computerID] = nil
                    finishedDuringRead[computerID] = nil
                }
            }
            do {
                let (caps, clock) = try await probe(client, source: source)
                try Task.checkCancellation()
                let result = try await readInvite(on: computer, source: source, client: client, caps: caps, clock: clock)
                guard !Task.isCancelled, foreground, computer.voiceSource == source else { return }
                if let result, finishedDuringRead[computerID]?.contains(result.invite.callId) == true { return }
                if let notification {
                    guard let result, notification.canInvite(at: PushWire.now),
                          result.invite.kind.rawValue == notification.kind.rawValue,
                          result.invite.callId == notification.subjectId,
                          result.invite.conversationId == notification.conversationId else { return }
                }
                if let result, let ring, result.invite.callId != ring.callId || result.invite.conversationId != ring.conversationId { return }
                guard current == nil, !declining, incoming == nil || incoming?.source == source else {
                    if result != nil, current?.source != source { deferredInvites.insert(computerID) }
                    return
                }
                clearInvite()
                guard let result else { checkDeferredInvites(); return }
                incoming = result
                scheduleExpiry(result)
            } catch {
                if !Task.isCancelled, incoming?.source == source { clearInvite(); checkDeferredInvites() }
            }
        }
    }

    private func readInvite(on computer: Computer, source: VoicePushSource, client: CoreClient,
                            caps: MobileCapabilities, clock: VoiceClock) async throws -> IncomingCall? {
        guard caps.voice.invites, clock.trusted, let invite = try await client.mobileInviteCurrent(),
              invite.kind != .callback || caps.voice.callback else { return nil }
        let record = try await client.voiceCallGet(callID: invite.callId, timeout: 8)
        guard record.id == invite.callId, record.conversationId == invite.conversationId,
              record.direction == "incoming", record.status == "ringing", record.remoteComputerPin == nil,
              caps.voice.transports.contains(record.engine), !computer.sidebar.isArchived(invite.conversationId) else { return nil }
        var chat = computer.conversation(invite.conversationId)
        if chat == nil {
            chat = try await client.bootstrap().conversations.first { $0.id == invite.conversationId }
        }
        guard let chat, chat.canCall, invite.kind != .botRing || chat.bot != nil else { return nil }
        let name = invite.botName.flatMap { $0.isEmpty ? nil : $0 } ?? chat.voiceTitle
        let result = IncomingCall(source: source, invite: invite, name: name, engine: record.engine, clock: clock)
        return result.remaining(at: now().uptime) > 0 && notificationLimit(for: result) > 0 ? result : nil
    }

    private func scheduleExpiry(_ ring: IncomingCall) {
        expiry?.cancel()
        let remaining = min(ring.remaining(at: now().uptime), notificationLimit(for: ring))
        expiry = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(remaining)) } catch { return }
            self?.clearInvite()
            self?.checkDeferredInvites()
        }
    }

    private func clearInvite() {
        expiry?.cancel()
        expiry = nil
        incoming = nil
    }

    func decline(_ ring: IncomingCall) {
        guard !declining, current == nil, incoming?.id == ring.id, let computer = hub.computer(ring.source.computerID),
              computer.voiceSource == ring.source, let client = computer.client else { return }
        clearInvite()
        guard ring.remaining(at: now().uptime) > 0 else { checkDeferredInvites(); return }
        declining = true
        Task {
            defer { declining = false; checkDeferredInvites() }
            do { try await client.voiceCallDecline(callID: ring.invite.callId) }
            catch { message = "Il Mac non ha confermato il rifiuto." }
        }
    }

    func answer(_ ring: IncomingCall) {
        guard current == nil, !declining, incoming?.id == ring.id, incoming?.source == ring.source,
              let computer = hub.computer(ring.source.computerID), computer.voiceSource == ring.source else { return }
        guard ring.remaining(at: now().uptime) > 0, notificationLimit(for: ring) > 0 else { clearInvite(); checkDeferredInvites(); return }
        guard ring.engine == "grok" else { message = Self.grokMessage; return }
        begin(computer, name: ring.name, chatID: ring.invite.conversationId, ring: ring)
    }

    /// The composer explicitly offers Grok for this call only. Never change the Bot profile here.
    func startGrok(on computer: Computer, chatID: String?, draft: ComposerModel? = nil,
                   created: @escaping (ChatRef) -> Void = { _ in }) {
        guard !busy else { return }
        if let chatID {
            guard let chat = computer.conversation(chatID), chat.canCall, !computer.sidebar.isArchived(chatID) else {
                message = "Questa chat non è disponibile per le chiamate."
                return
            }
            begin(computer, name: chat.voiceTitle, chatID: chatID)
        } else if let draft, draft.isNewChat, draft.computerID == computer.id {
            begin(computer, name: "Nuova chat", chatID: nil, draft: draft, created: created)
        }
    }

    private func begin(_ computer: Computer, name: String, chatID: String?, ring: IncomingCall? = nil,
                       draft: ComposerModel? = nil, created: @escaping (ChatRef) -> Void = { _ in }) {
        guard foreground, hub.computer(computer.id) === computer, let source = computer.voiceSource, let client = computer.client else {
            message = CoreError.offline.localizedDescription
            return
        }
        if let reason = restriction(on: computer) { message = reason; return }
        let call = PhoneCall(source: source, client: client, name: name, chatID: chatID)
        current = call
        message = nil
        Task {
            do {
                try check(call)
                try await permission()
                try check(call)
                try await reserve(call)
                let (caps, clock) = try await probe(client, source: source)
                try check(call)
                call.clock = clock
                guard caps.voice.transports.contains("grok") else { throw CoreError.rejected(Self.grokMessage) }
                let engines = try await client.voiceEngines()
                guard let grok = engines.first(where: { $0.engine == "grok" && $0.available }) else {
                    throw CoreError.rejected(Self.grokMessage)
                }
                call.engine = grok
                try check(call)
                let result: VoiceCallUpdate
                if let ring {
                    guard incoming?.id == ring.id, let confirmed = try await readInvite(
                        on: computer, source: source, client: client, caps: caps, clock: clock
                    ), confirmed.invite == ring.invite, confirmed.engine == "grok", incoming?.id == ring.id else {
                        clearInvite()
                        throw CoreError.rejected("La chiamata non è più in attesa di risposta.")
                    }
                    try check(call)
                    clearInvite()
                    result = try await client.voiceCallAnswer(callID: ring.invite.callId)
                } else {
                    let settings = try await client.voiceSettingsGet()
                    try check(call)
                    if let draft {
                        let ref = try await createChat(for: draft, on: computer, call: call)
                        call.chatID = ref.conversationID
                        created(ref)
                    }
                    guard let id = call.chatID, let chat = computer.conversation(id), chat.canCall,
                          !computer.sidebar.isArchived(id) else { throw CoreError.offline }
                    let profile = chat.bot?.voice
                    let selected = profile?.engine ?? settings.realtime?.engine ?? "codex"
                    // An explicit switch must not carry a Codex timbre into the Grok call.
                    let timbre = selected == "grok" ? profile?.voice : settings.realtime?.voices?["grok"] ?? grok.voices?.first?.id
                    let preferences = VoiceCallPreferences(engine: .grok, voice: timbre, speed: profile?.speed,
                                                           language: profile?.language.flatMap(VoiceCallPreferences.Language.init))
                    result = try await client.voiceCallStart(conversationID: id, mode: chat.bot == nil ? .inline : .bot,
                                                             preferences: preferences)
                }
                let record = result.call
                guard record.conversationId == call.chatID, !record.id.isEmpty,
                      ring == nil || ring?.invite.callId == record.id,
                      ["connecting", "live"].contains(record.status), !call.finishedIDs.contains(record.id) else {
                    throw GrokFailure.control
                }
                // A manual stop can precede the reply. Release exactly the acquired record,
                // without replaying an uncertain start or claiming a broadcast call.
                guard isCurrent(call) else {
                    if computer.client === client { _ = try? await client.voiceCallEnd(callID: record.id) }
                    return
                }
                call.callID = record.id
                try await connect(result, to: call)
                try check(call)
                call.connectedAt = .now
                monitor(call)
            } catch {
                guard current === call, !call.ending else { return }
                if call.callID != nil, (error as? GrokFailure) == .control { interrupt(call); return }
                let reason = error is CancellationError ? nil : error.localizedDescription
                if let draft, call.chatID == nil { draft.error = reason }
                finish(call, discard: true, error: reason)
            }
        }
    }

    private func reserve(_ call: PhoneCall) async throws {
        let id = call.reservation
        try await owner.reserve(id)
        guard isCurrent(call) else {
            await owner.release(id)
            throw CancellationError()
        }
    }

    private func createChat(for draft: ComposerModel, on computer: Computer, call: PhoneCall) async throws -> ChatRef {
        guard let selection = draft.selection ?? computer.composerOptions.resolve(nil), draft.computerID == computer.id,
              !draft.sending, !draft.uploading else { throw CoreError.rejected("Scegli un modello e attendi gli allegati.") }
        let mode = draft.permissionMode
        let chat = try await call.client.conversationCreate(cwd: draft.cwd, nameHint: "Chat vocale", selection: selection,
            permissions: mode.map { [selection.provider.rawValue: $0] }, launchID: UUID().uuidString.lowercased())
        try check(call)
        computer.upsert(chat)
        if let mode, !call.client.endpoint.direct {
            try await call.client.permissionsConfigure(conversationID: chat.id, provider: selection.provider, mode: mode)
            try check(call)
        }
        guard draft.computerID == computer.id, !draft.sending, !draft.uploading else { throw CancellationError() }
        let ref = ChatRef(computerID: computer.id, conversationID: chat.id)
        draft.copyDraft(to: hub.sessions.session(for: ref).composer)
        call.name = chat.voiceTitle
        return ref
    }

    // MARK: Media lifetime

    private func connect(_ update: VoiceCallUpdate, to call: PhoneCall) async throws {
        guard update.call.engine == "grok", update.useCodexWebRtc != true else { throw CoreError.rejected(Self.grokMessage) }
        guard let connection = update.connection, connection.callId == call.callID,
              connection.conversationId == call.chatID, connection.engine == "grok" else { throw GrokFailure.connection }
        let token = call.reservation
        let (events, continuation) = AsyncStream<GrokCallEvent>.makeStream()
        let media = await makeTransport(connection, call.client, token, call.clock) { event in continuation.yield(event) }
        guard isCurrent(call), call.reservation == token else {
            await media.stop(discardPending: true)
            throw CancellationError()
        }
        call.transport = media
        call.events = Task { [weak self, weak call] in
            for await event in events {
                guard let self, let call, self.isCurrent(call), call.reservation == token else { return }
                self.handle(event, for: call)
            }
        }
        if call.muted { await media.mute(true) }
        deliverNotes(call)
        try await media.start()
        try check(call)
        call.mediaGeneration += 1
        call.preferences = update.call.voicePreferences
    }

    private func handle(_ event: GrokCallEvent, for call: PhoneCall) {
        switch event {
        case .route(let name): call.route = name
        case .speaking(let speaking): call.speaking = speaking
        case .playback(let playing): call.playing = playing
        case .working(let working): call.working = working
        case .closing(let closing):
            call.closing = closing
            if closing { call.offer = nil }
        case .autoEnd:
            // Grok already drained playback and acknowledged the final said in its FIFO.
            finish(call)
        case .controlLost:
            interrupt(call)
        case .closed(let reason):
            // The transport reports closed on its own FIFO. Do not race it with end.
            finish(call, end: false, error: reason)
        }
    }

    /// The socket can take longer than the Mac's ownership grace period to notice a dead
    /// network. A read-only probe and an independent deadline bound unconfirmed capture.
    private func monitor(_ call: PhoneCall) {
        func arm() {
            call.deadline?.cancel()
            call.deadline = Task { [weak self, weak call] in
                do { try await Task.sleep(for: .seconds(15)) } catch { return }
                guard let self, let call, self.isCurrent(call) else { return }
                self.interrupt(call)
            }
        }
        arm()
        call.monitor = Task {
            guard let id = call.callID, let chat = call.chatID else { return }
            while isCurrent(call) {
                do {
                    try await Task.sleep(for: .seconds(5))
                    // The index is in memory. Don't transfer the whole transcript on each check.
                    let states = try await call.client.voiceCallList(conversationID: chat, limit: 1, timeout: 8)
                    try check(call)
                    guard let record = states.first, record.id == id, record.conversationId == chat, record.engine == "grok",
                          ["live", "ending"].contains(record.status) || (record.status == "connecting" && call.adjusting)
                    else { interrupt(call); return }
                    arm()
                    let (_, sample) = try await probe(call.client, source: call.source)
                    try check(call)
                    call.clock.verify(against: sample)
                    await call.transport?.verifyClock(against: sample)
                } catch {
                    if isCurrent(call) { interrupt(call) }
                    return
                }
            }
        }
    }

    func hangUp(_ call: PhoneCall) { finish(call) }

    private func finish(_ call: PhoneCall, discard: Bool = false, end: Bool = true, error: String? = nil) {
        guard current === call, !call.ending else { return }
        call.ending = true
        call.events?.cancel()
        call.monitor?.cancel()
        call.deadline?.cancel()
        call.offer = nil
        call.notes.removeAll()
        if let error { message = error }
        let media = call.transport
        call.transport = nil
        Task {
            await media?.stop(discardPending: discard)
            await owner.release(call.reservation)
            if current === call { current = nil; checkDeferredInvites() }
            if end, let id = call.callID, hub.computer(call.source.computerID)?.voiceSource == call.source {
                do { try await call.client.voiceCallEnd(callID: id) }
                catch {
                    if current == nil { message = "L’audio è fermo. Il Mac non ha confermato la chiusura." }
                }
            }
        }
    }

    // MARK: Explicit actions on the visible session

    func toggleMute(_ call: PhoneCall) {
        guard isCurrent(call), call.live, let media = call.transport else { return }
        call.muted.toggle()
        Task { await media.mute(call.muted) }
    }

    func route(_ route: AudioSessionOwner.Route, for call: PhoneCall) {
        guard isCurrent(call), call.live, !call.adjusting else { return }
        let id = call.reservation
        Task {
            do { try await owner.selectRoute(route, for: id) }
            catch { if isCurrent(call) { message = error.localizedDescription } }
        }
    }

    func respond(to offer: VoiceOffer, in call: PhoneCall, send: Bool) {
        guard isCurrent(call), foreground, call.live, !call.closing, call.offer == offer,
              let chat = call.chatID, let id = call.callID else { return }
        call.offer = nil
        guard send else { return }
        Task {
            do {
                guard isCurrent(call), foreground else { return }
                let result = try await call.client.voiceText(conversationID: chat, callID: id, text: offer.text, offerID: offer.id)
                if !result.sent, isCurrent(call) { message = "La richiesta non è più disponibile." }
            } catch {
                if isCurrent(call) { message = "Il Mac non ha confermato l’invio della richiesta." }
            }
        }
    }

    func update(_ preferences: VoiceCallPreferences, for call: PhoneCall) {
        guard isCurrent(call), call.live, !call.closing, !call.adjusting, let media = call.transport,
              let id = call.callID, preferences.engine == nil || preferences.engine == .grok else { return }
        call.adjusting = true
        Task {
            defer { call.adjusting = false }
            do {
                try check(call)
                let update = try await call.client.voiceCallUpdate(callID: id, preferences: preferences)
                try check(call)
                guard update.call.id == id, update.call.conversationId == call.chatID,
                      update.call.engine == "grok", update.useCodexWebRtc != true else { throw GrokFailure.patch }
                if update.connection != nil {
                    call.events?.cancel()
                    call.transport = nil
                    call.offer = nil
                    call.speaking = false
                    call.playing = false
                    await media.stop(discardPending: true)
                    await owner.release(call.reservation)
                    try check(call)
                    call.reservation = UUID()
                    try await reserve(call)
                    try await connect(update, to: call)
                } else if let patch = update.sessionPatch {
                    try await media.updateSession(patch, callID: id)
                    try check(call)
                    call.mediaGeneration += 1
                    call.preferences = update.call.voicePreferences
                } else { throw GrokFailure.patch }
            } catch {
                finish(call, discard: true, error: GrokFailure.patch.localizedDescription)
            }
        }
    }
}

private extension VoiceCallRecord {
    var voicePreferences: BotVoiceSettings {
        BotVoiceSettings(engine: engine, voice: voice, speed: speed, language: language)
    }
}
