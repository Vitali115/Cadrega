import Foundation

protocol VoiceRealtimeCore: Sendable {
    func voiceRealtime(conversationID: String, callID: String, event: VoiceRealtimeEvent) async throws -> VoiceRealtimeResult
}
extension CoreClient: VoiceRealtimeCore {}

enum GrokFailure: LocalizedError {
    case connection, expired, timeout, protocolError, disconnected, control, patch

    var errorDescription: String? {
        switch self {
        case .connection: "Connessione vocale non valida."
        case .expired: "È scaduto il tempo per avviare la voce. Riprova."
        case .timeout: "La voce non ha risposto in tempo."
        case .protocolError: "Risposta del servizio vocale non valida."
        case .disconnected: "Il servizio vocale si è disconnesso."
        case .control: "Il Mac non ha confermato la chiamata."
        case .patch: "La voce non ha confermato il cambio."
        }
    }
}

/// Hooks for the coordinator. Only the Mac writes journal entries. A normal
/// autoEnd asks the coordinator for voice.call.end. An unexpected close is
/// reported through voice.realtime(closed). Local teardown never ends a
/// replacement session on the Mac.
enum GrokCallEvent: Equatable, Sendable {
    case speaking(Bool), playback(Bool), working(Bool), closing(Bool), route(String)
    case autoEnd, controlLost, closed(String)
}

@VoiceMedia final class GrokCallTransport {
    private enum Phase { case ready, connecting, configuring, opening, live, stopped }

    private struct Sentence {
        var text = ""
        var final = false
        var playback: (start: Double, end: Double, audible: Bool)?
    }

    /// Keep a response's tool outputs together even when another VAD turn
    /// starts while the Core is still working.
    private final class Response {
        let id: String?
        let automatic: Bool
        let turn: Int
        var interrupted = false
        var acknowledged = false
        var tools: [(id: String, output: String?, started: Bool)] = []
        var done = false
        init(id: String?, automatic: Bool, turn: Int) {
            self.id = id
            self.automatic = automatic
            self.turn = turn
        }
    }

    let callID: String
    let conversationID: String
    private let core: any VoiceRealtimeCore
    private let audio: any VoiceAudioIO
    private let socket: any GrokSocket
    private let now: @Sendable () -> VoiceInstant
    private let notify: @VoiceMedia (GrokCallEvent) -> Void
    private var connection: VoiceConnection?
    private let sampleRate: Int
    private var session: [String: JSONValue] = [:]
    private var phase: Phase = .ready
    private var startWaiter: CheckedContinuation<Void, Error>?
    private var updateWaiter: CheckedContinuation<Void, Error>?
    private var setupDeadline: Double?
    private var patchDeadline: Double?
    private var cancelDeadline: Double?
    private var discardPending = false
    private var wakeAt: Double?
    private var timer: Task<Void, Never>?
    private var cleanup: Task<Void, Never>?

    private var clock: VoiceClock
    private var turns: VoiceTurnTaking
    private var farewell = VoiceFarewell()
    private var evidence = VoiceSpeechEvidence()
    private var micOrigin: Double?
    private var sentSamples = 0
    private var speech: [String: VoiceSpeechEvidence.Start] = [:]
    private var speakingItem: String?
    private var transcribed = Set<String>()
    private var sentences: [String: Sentence] = [:]
    private var gone = Set<String>()
    private var response: Response?
    private var finishedResponses = Set<String>()
    private var toolIDs = Set<String>()
    private var answering = 0
    private var turn = 0
    private var buffered = false
    private var automatic = false
    private var relayTail: Task<Void, Never>?
    private var pendingRelays = 0

    init(connection: VoiceConnection, core: any VoiceRealtimeCore, audio: any VoiceAudioIO,
         clock: VoiceClock, socket: any GrokSocket = GrokWebSocket(),
         now: @escaping @Sendable () -> VoiceInstant = { .now },
         notify: @escaping @VoiceMedia (GrokCallEvent) -> Void = { _ in }) {
        self.connection = connection
        callID = connection.callId
        conversationID = connection.conversationId
        sampleRate = connection.sampleRate
        self.core = core
        self.audio = audio
        self.socket = socket
        self.clock = clock
        self.now = now
        self.notify = notify
        turns = VoiceTurnTaking(callID: connection.callId)
        for note in connection.notes ?? [] { receive(note, conversationID: conversationID, callID: callID) }
    }

    // MARK: Lifetime and handshake

    func start() async throws {
        guard phase == .ready else { throw GrokFailure.connection }
        do {
            try Task.checkCancellation()
            try await withTaskCancellationHandler {
                try await withCheckedThrowingContinuation { waiter in
                    startWaiter = waiter
                    do { try connect() } catch { shutDown(error) }
                }
            } onCancel: {
                Task { @VoiceMedia in await self.stop() }
            }
        } catch {
            shutDown(error)
            await cleanup?.value
            throw error
        }
    }

    private func connect() throws {
        guard let connection, connection.engine == "grok", sampleRate == 24_000,
              (1...80).contains(callID.utf16.count), (1...200).contains(conversationID.utf16.count),
              connection.url == "wss://api.x.ai/v1/realtime?model=grok-voice-latest",
              let url = URL(string: connection.url), !connection.protocols.isEmpty,
              connection.protocols.allSatisfy({ token in
                  !token.isEmpty && token.utf8.count <= 8_192 &&
                      token.utf8.allSatisfy { (33...126).contains($0) && !"()<>@,;:\\\"/[]?={}".utf8.contains($0) }
              }) else { throw GrokFailure.connection }
        let instant = now()
        clock.observe(instant)
        let latest = clock.epoch(instant.uptime) + clock.margin(at: instant.uptime)
        guard let expiry = connection.expiresAt, expiry.isFinite, expiry > latest + 5_000 else { throw GrokFailure.expired }
        session = connection.session
        self.connection = nil
        phase = .connecting
        setupDeadline = instant.uptime + 10_000
        schedule()
        socket.open(url: url, protocols: connection.protocols, receive: { [weak self] in self?.receiveFrame($0) },
                    closed: { [weak self] in self?.shutDown(GrokFailure.disconnected) })
    }

    private func receiveFrame(_ frame: JSONValue) {
        guard phase != .stopped, let type = frame["type"]?.string else { return }
        clock.observe(now())
        if type == "error" {
            if phase == .live, frame["error"]?["message"]?.string?.localizedCaseInsensitiveContains("no active response") == true {
                if response?.interrupted == true { responseDone(status: "cancelled") }
                else if cancelDeadline != nil { cancelDeadline = nil; step(.tick) }
                return
            }
            shutDown(updateWaiter == nil ? GrokFailure.protocolError : GrokFailure.patch)
            return
        }
        switch phase {
        case .connecting:
            guard type == "session.created" || type == "conversation.created" else { return }
            phase = .configuring
            send(["type": "session.update", "session": .object(session)])
            session.removeAll()
        case .configuring:
            guard type == "session.updated" else { return }
            phase = .opening
            relay(.open) { [weak self] _ in await self?.openAudio() }
        case .live:
            handle(type, frame)
        default: break
        }
    }

    private func openAudio() async {
        guard phase == .opening else { return }
        do {
            try await audio.start(sampleRate: sampleRate) { [weak self] event in self?.audioEvent(event) }
            guard phase == .opening else { return }
            phase = .live
            setupDeadline = nil
            step(.start)
            startWaiter?.resume()
            startWaiter = nil
        } catch { shutDown(error) }
    }

    func receive(_ note: VoiceCallNote, conversationID: String, callID: String) {
        guard phase != .stopped, self.conversationID == conversationID, self.callID == callID,
              !turns.hasSeen(note) else { return }
        if note.kind == "question" || note.kind == "resolved" { evidence.markBoundary(at: now().uptime) }
        step(.note(callID: callID, note))
    }

    func verifyClock(against sample: VoiceClock) { clock.verify(against: sample) }

    func mute(_ muted: Bool) { if phase != .stopped { audio.mute(muted) } }

    func selectSpeaker(_ enabled: Bool) async throws {
        guard phase == .live else { throw GrokFailure.disconnected }
        try await audio.selectSpeaker(enabled)
    }

    /// Only one patch can await session.updated. A timeout invalidates the
    /// generation, as a delayed acknowledgement has no request id.
    func updateSession(_ patch: [String: JSONValue], callID: String) async throws {
        guard phase == .live, self.callID == callID, updateWaiter == nil, farewell.state == .normal else {
            throw GrokFailure.patch
        }
        try Task.checkCancellation()
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { waiter in
                updateWaiter = waiter
                patchDeadline = now().uptime + 5_000
                schedule()
                send(["type": "session.update", "session": .object(patch)])
            }
        } onCancel: {
            Task { @VoiceMedia in await self.stop() }
        }
    }

    /// On loss of ownership, control channel or engine replacement, discard
    /// even the unsent final transcript. Never replay it on a new connection.
    func stop(discardPending: Bool = false) async {
        if discardPending { self.discardPending = true }
        shutDown(nil)
        await cleanup?.value
    }

    private func shutDown(_ error: Error?, autoEnd: Bool = false) {
        guard phase != .stopped else { return }
        let live = phase == .live
        let controlLost = (error as? GrokFailure) == .control
        // A refusal from the Mac invalidates the entire relay queue before
        // interrupt() can enqueue one last transcript for a former owner.
        if controlLost { discardPending = true }
        phase = .stopped
        connection = nil
        session.removeAll()
        timer?.cancel()
        timer = nil
        _ = turns.step(.stop, at: now().uptime)
        socket.close()
        if live { interrupt(truncate: false) }
        let reason = (error as? VoiceAudioFailure)?.localizedDescription
            ?? (error as? GrokFailure)?.localizedDescription ?? GrokFailure.disconnected.localizedDescription
        startWaiter?.resume(throwing: error ?? CancellationError())
        startWaiter = nil
        updateWaiter?.resume(throwing: error ?? CancellationError())
        updateWaiter = nil
        cleanup = Task { [audio] in await audio.stop() }
        if live, controlLost {
            notify(.controlLost)
        } else if live, error != nil {
            relay(.closed(reason: reason))
            notify(.closed(reason))
        } else if autoEnd {
            notify(.autoEnd)
        }
    }

    private func send(_ frame: JSONValue) {
        guard phase == .configuring || phase == .live else { return }
        do { try socket.send(frame) } catch { shutDown(error) }
    }

    /// The socket reader never awaits RPC. Only this queue can cross the Mac
    /// boundary. No retries on uncertain results, no tool execution after stop.
    private func relay(_ event: VoiceRealtimeEvent, then: (@VoiceMedia (VoiceRealtimeResult) async -> Void)? = nil) {
        do { _ = try event.json() } catch { shutDown(GrokFailure.protocolError); return }
        let previous = relayTail
        pendingRelays += 1
        relayTail = Task { [self] in
            await previous?.value
            defer {
                pendingRelays -= 1
                if pendingRelays == 0 { relayTail = nil; checkFarewell() }
            }
            if phase == .stopped {
                if discardPending { return }
                switch event {
                case .closed, .said: break
                default: return
                }
            }
            do {
                let result = try await core.voiceRealtime(conversationID: conversationID, callID: callID, event: event)
                if phase != .stopped { await then?(result) }
            } catch { shutDown(GrokFailure.control) }
        }
    }

    func settled() async { while let tail = relayTail { await tail.value } }

    // MARK: Audio and VAD

    private var playing: Bool { buffered || audio.playing }

    private func audioEvent(_ event: VoiceAudioEvent) {
        guard phase == .live || phase == .opening else { return }
        let instant = now()
        clock.observe(instant)
        switch event {
        case .route(let name):
            notify(.route(name))
        case .failed(let failure):
            clock.invalidate()
            shutDown(failure)
        case let .mic(data, capturedAt):
            guard phase == .live, !data.isEmpty, data.count.isMultiple(of: 2) else { return }
            if sentSamples == 0, let capturedAt, capturedAt <= instant.uptime {
                micOrigin = capturedAt - 50
            }
            sentSamples += data.count / 2
            let energy = data.withUnsafeBytes { bytes in
                var sum = 0.0
                for index in stride(from: 0, to: bytes.count, by: 2) {
                    let sample = Double(bytes.loadUnaligned(fromByteOffset: index, as: Int16.self))
                    sum += sample * sample
                }
                return sum
            }
            step(.mic(rms: sqrt(energy / Double(data.count / 2)) / 32_768))
            send(["type": "input_audio_buffer.append", "audio": .string(data.base64EncodedString())])
        case let .drained(id, start, end, audible):
            if !audio.playing { notify(.playback(false)) }
            guard sentences[id] != nil else { return }
            evidence.ended(at: end)
            sentences[id]?.playback = (start, end, audible)
            settleSentence(id)
            step(.settled())
        }
    }

    private func handle(_ type: String, _ event: JSONValue) {
        let id = event["item_id"]?.string ?? ""
        let responseID = event["response_id"]?.string ?? event["response"]?["id"]?.string
        if let responseID, type.hasPrefix("response.") {
            if finishedResponses.contains(responseID) && sentences[id] == nil { return }
            if let current = response?.id, current != responseID && sentences[id] == nil { return }
        }
        switch type {
        case "session.updated":
            patchDeadline = nil
            updateWaiter?.resume()
            updateWaiter = nil
            schedule()
        case "input_audio_buffer.speech_started":
            turn += 1
            speakingItem = id
            if !id.isEmpty {
                let counted = event["audio_start_ms"]?.number
                let valid = counted.map { $0 <= Double(sentSamples) * 1_000 / Double(sampleRate) } ?? false
                speech[id] = evidence.start(micOrigin: micOrigin, audioStart: valid ? counted : nil,
                                            now: now().uptime, playing: playing)
            }
            // The user's speech can start and stop before response.created.
            // Keep the stale request fenced until cancellation is confirmed.
            let inFlight = response == nil && (turns.awaitingResponse || farewell.state == .goodbye)
            if inFlight { cancelDeadline = now().uptime + 5_000 }
            step(.speech(true))
            automatic = false
            notify(.speaking(true))
            interrupt(truncate: true)
            if inFlight { send(["type": "response.cancel"]) }
            checkFarewell()
        case "input_audio_buffer.speech_stopped", "input_audio_buffer.committed":
            guard turns.userSpeaking, id.isEmpty || speakingItem == "" || id == speakingItem else { return }
            step(.speech(false))
            notify(.speaking(false))
        case "conversation.item.input_audio_transcription.completed":
            guard !id.isEmpty, transcribed.insert(id).inserted else { return }
            let start = speech.removeValue(forKey: id)
            let text = event["transcript"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            guard !text.isEmpty else { return }
            relay(evidence.heard(text, start: start, clock: clock))
            step(.transcript(text))
        case "response.created":
            guard response == nil else { return }
            let cancelling = cancelDeadline != nil
            cancelDeadline = nil
            let current = Response(id: responseID, automatic: automatic, turn: turn)
            response = current
            step(cancelling ? .tick : .created)
            if cancelling || turns.userSpeaking || farewell.state == .draining || farewell.state == .committing {
                current.interrupted = true
                if !cancelling { send(["type": "response.cancel"]) }
            }
        case "output_audio_buffer.started":
            buffered = true
        case "output_audio_buffer.stopped", "output_audio_buffer.cleared":
            buffered = false
            step(.settled())
        case "response.output_audio.delta", "response.audio.delta":
            guard accept(id), response != nil else { return }
            guard let raw = event["delta"]?.string, let data = Data(base64Encoded: raw),
                  !data.isEmpty, data.count.isMultiple(of: 2) else { shutDown(GrokFailure.protocolError); return }
            response?.acknowledged = true
            if sentences[id] == nil { sentences[id] = Sentence() }
            let wasPlaying = audio.playing
            do {
                try audio.play(itemID: id, pcm: data)
                if !wasPlaying { notify(.playback(true)) }
            } catch { shutDown(error) }
        case "response.output_audio.done", "response.audio.done":
            if !gone.contains(id) { audio.finish(itemID: id) }
        case "response.output_audio_transcript.delta", "response.audio_transcript.delta",
             "response.output_audio_transcript.done", "response.audio_transcript.done":
            guard accept(id), sentences[id]?.final != true else { return }
            var sentence = sentences[id] ?? Sentence()
            if type.hasSuffix(".done") {
                sentence.text = event["transcript"]?.string ?? sentence.text
                sentence.final = true
            } else {
                sentence.text += event["delta"]?.string ?? ""
            }
            guard sentence.text.utf16.count <= 8_000 else { shutDown(GrokFailure.protocolError); return }
            sentences[id] = sentence
            if sentence.final {
                evidence.remember(sentence.text, at: now().uptime)
                settleSentence(id)
                checkFarewell()
            }
        case "response.function_call_arguments.done":
            tool(event)
        case "response.done":
            responseDone(status: event["response"]?["status"]?.string)
        default: break
        }
    }

    private func accept(_ id: String) -> Bool {
        guard !id.isEmpty, !gone.contains(id) else { return false }
        if sentences[id]?.playback != nil { return true }
        guard let response, !response.interrupted, !turns.userSpeaking else {
            gone.insert(id)
            return false
        }
        return true
    }

    private func interrupt(truncate: Bool) {
        let cut = audio.cut()
        notify(.playback(false))
        if response?.interrupted == false {
            response?.interrupted = true
            if truncate { send(["type": "response.cancel"]) }
        }
        if buffered && truncate { send(["type": "output_audio_buffer.clear"]) }
        buffered = false
        let now = now().uptime
        for (id, sentence) in sentences where sentence.playback == nil {
            gone.insert(id)
            sentences[id] = nil
            guard let cut, cut.itemID == id else { continue }
            evidence.ended(at: now)
            if truncate {
                send(["type": "conversation.item.truncate", "item_id": .string(id),
                      "content_index": 0, "audio_end_ms": .number(Double(cut.playedMs))])
            }
            if cut.playedMs > 0 {
                said(sentence.text, start: now - Double(cut.playedMs), end: now, interrupted: true, audible: false)
            }
        }
    }

    private func settleSentence(_ id: String) {
        guard let sentence = sentences[id], let playback = sentence.playback, sentence.final else { return }
        sentences[id] = nil
        gone.insert(id)
        said(sentence.text, start: playback.start, end: playback.end, interrupted: false, audible: playback.audible)
    }

    private func said(_ text: String, start: Double, end: Double, interrupted: Bool, audible: Bool) {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        let startMS = clock.epoch(min(start, end)).rounded()
        let endMS = clock.epoch(end).rounded()
        guard let first = Int64(exactly: startMS), let last = Int64(exactly: endMS) else {
            shutDown(GrokFailure.protocolError)
            return
        }
        relay(.said(text: text, startedAt: first, endedAt: last, interrupted: interrupted, audible: audible && clock.trusted))
    }

    // MARK: Tool outputs

    private func tool(_ event: JSONValue) {
        guard let response, let id = event["call_id"]?.string, toolIDs.insert(id).inserted else { return }
        guard let name = event["name"]?.string, let arguments = event["arguments"]?.string else {
            shutDown(GrokFailure.protocolError)
            return
        }
        let call = VoiceRealtimeEvent.call(callID: id, name: name, arguments: arguments)
        guard (try? call.json()) != nil else { shutDown(GrokFailure.protocolError); return }
        if response.automatic || response.interrupted || farewell.state != .normal || turns.userSpeaking {
            response.tools.append((id, "Refused: the person has not answered yet. No actions from internal notes.", false))
            return
        }
        let starting = name == "ask_agent" && !turns.workBusy
        if starting { notify(.working(true)) }
        let index = response.tools.count
        response.tools.append((id, nil, false))
        relay(call) { [weak self] result in
            guard let self else { return }
            if result.autoEndAfterReply == true && self.farewell.state == .normal {
                self.farewell.arm()
                self.notify(.closing(true))
            }
            response.tools[index] = (id, result.output ?? "Done.", starting && self.turns.workBusy)
            self.flushTools(response)
        }
    }

    private func responseDone(status: String?) {
        guard let current = response else { return }
        if let id = current.id { finishedResponses.insert(id) }
        response = nil
        current.done = true
        current.interrupted = current.interrupted || status == "cancelled"
        if !current.tools.isEmpty {
            answering += 1
            flushTools(current)
        } else {
            if status == "completed" { relay(.replied) }
            farewell.responseDone()
            step(.settled(cancelled: current.interrupted))
        }
    }

    private func flushTools(_ current: Response) {
        guard current.done, current.tools.allSatisfy({ $0.output != nil }) else { return }
        answering -= 1
        if answering == 0 && !turns.workBusy { notify(.working(false)) }
        for tool in current.tools {
            send(["type": "conversation.item.create", "item": [
                "type": "function_call_output", "call_id": .string(tool.id), "output": .string(tool.output ?? "Done."),
            ]])
        }
        let acknowledged = current.acknowledged && current.tools.count == 1 && current.tools[0].started
        let cancelled = current.interrupted || turn != current.turn
        let reply = !cancelled && !turns.userSpeaking && !current.automatic && !acknowledged
        if farewell.state == .armed {
            farewell.begin(at: now().uptime, idle: false)
            if reply { send(["type": "response.create"]) }
            else { farewell.responseDone() }
        } else if farewell.state == .goodbye {
            farewell.responseDone()
        }
        step(.settled(reply: reply && farewell.state == .normal, cancelled: cancelled))
    }

    // MARK: Turn arbitration and deadlines

    private func step(_ event: VoiceTurnTaking.Event) {
        guard phase != .stopped else { return }
        let busy = response != nil || answering > 0 || farewell.state != .normal || cancelDeadline != nil
        for action in turns.step(event, at: now().uptime, playing: playing, busy: busy) {
            switch action {
            case .working(let value): notify(.working(value))
            case .cancelIdleEnd:
                farewell.cancelIdle()
                notify(.closing(false))
            case let .speak(notes, cue):
                speak(notes, cue)
            }
        }
        checkFarewell()
        schedule()
    }

    private func speak(_ notes: [VoiceCallNote], _ cue: VoiceTurnTaking.Cue?) {
        var texts = notes.map(\.text)
        if cue == .check { texts.append("[Cadrega] Silence check. Briefly ask if they're still there and would like to continue.") }
        if cue == .goodbye { texts.append("[Cadrega] Idle goodbye. Say only a short warm goodbye.") }
        for text in texts {
            send(["type": "conversation.item.create", "item": [
                "type": "message", "role": "user", "content": [["type": "input_text", "text": .string(text)]],
            ]])
        }
        automatic = !texts.isEmpty && !notes.contains { $0.kind == "typed" }
        if cue == .goodbye {
            notify(.closing(true))
            farewell.begin(at: now().uptime, idle: true)
        }
        if !texts.isEmpty && cue == nil && !notes.contains(where: \.speak) { return }
        send(["type": "response.create"])
    }

    private func checkFarewell() {
        guard phase == .live else { return }
        if farewell.shouldCommit(at: now().uptime, drained: !playing && sentences.isEmpty) {
            if playing || !sentences.isEmpty { interrupt(truncate: false) }
        }
        if pendingRelays == 0 && farewell.committed() { shutDown(nil, autoEnd: true) }
    }

    private func schedule() {
        guard phase != .stopped else { return }
        let next = [turns.nextDeadline, farewell.deadline, setupDeadline, patchDeadline, cancelDeadline].compactMap { $0 }.min()
        guard next != wakeAt else { return }
        timer?.cancel()
        wakeAt = next
        guard let next else { return }
        let delay = max(0, next - now().uptime)
        timer = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(delay)) } catch { return }
            self?.tick()
        }
    }

    /// The same entry point is driven by a virtual clock in tests.
    func tick() {
        wakeAt = nil
        timer?.cancel()
        let instant = now()
        clock.observe(instant)
        if let cancelDeadline, instant.uptime >= cancelDeadline { self.cancelDeadline = nil }
        if let setupDeadline, instant.uptime >= setupDeadline { shutDown(GrokFailure.timeout); return }
        if let patchDeadline, instant.uptime >= patchDeadline { shutDown(GrokFailure.patch); return }
        step(.tick)
    }
}
