import AVFoundation

/// The engine, transport and their callbacks share one executor off the UI
/// thread. In particular a VAD cut is synchronous with the provider event.
@globalActor actor VoiceMedia {
    static let shared = VoiceMedia()
}

struct VoiceCut: Equatable, Sendable {
    let itemID: String
    let playedMs: Int
}

enum VoiceAudioFailure: LocalizedError {
    case route, processing, interruption, reset, overflow, format

    var errorDescription: String? {
        switch self {
        case .route: "È cambiato il dispositivo audio. Controlla il microfono e riprendi la chiamata."
        case .processing: "Elaborazione della voce non disponibile su questa uscita."
        case .interruption: "Audio interrotto. Riprendi la chiamata quando sei pronto."
        case .reset: "Il servizio audio si è riavviato. Riprendi la chiamata."
        case .overflow: "Audio in ritardo. Verifica la connessione e riprendi la chiamata."
        case .format: "Formato audio della chiamata non valido."
        }
    }
}

enum VoiceAudioEvent: Sendable {
    case mic(Data, capturedAt: Double?)
    case drained(itemID: String, start: Double, end: Double, audible: Bool)
    case route(String)
    case failed(VoiceAudioFailure)
}

@VoiceMedia protocol VoiceAudioIO: AnyObject, Sendable {
    var playing: Bool { get }
    func start(sampleRate: Int, emit: @escaping @VoiceMedia (VoiceAudioEvent) -> Void) async throws
    func play(itemID: String, pcm: Data) throws
    func finish(itemID: String)
    @discardableResult func cut() -> VoiceCut?
    func mute(_ muted: Bool)
    func selectSpeaker(_ enabled: Bool) async throws
    func stop() async
}

/// One use per reservation. A detached headset, an interrupted AVAudioSession
/// or a lost graph requires another explicit start, never an automatic unmute.
@VoiceMedia final class VoiceAudioEngine: VoiceAudioIO {
    private let reservation: UUID
    private let speaker: Bool
    private var engine: AVAudioEngine?
    private var player: AVAudioPlayerNode?
    private var pcm: VoicePCM?
    private var ring: VoiceCaptureRing?
    private var input: AVAudioPCMBuffer?
    private var packet = Data()
    private var sentSamples = 0
    private var muted = false
    private var playback = VoicePlayback(rate: 1)
    private var generation = 0
    private var pump: Task<Void, Never>?
    private var observers: [NSObjectProtocol] = []
    private var emit: (@VoiceMedia (VoiceAudioEvent) -> Void)?
    private var release: Task<Void, Never>?
    private var stopped = false
    private var failed = false

    init(reservation: UUID, speaker: Bool = true) {
        self.reservation = reservation
        self.speaker = speaker
    }

    var playing: Bool { !playback.items.isEmpty }

    func start(sampleRate: Int, emit: @escaping @VoiceMedia (VoiceAudioEvent) -> Void) async throws {
        guard !stopped, self.emit == nil else { throw CancellationError() }
        self.emit = emit
        do {
            try await AudioSessionOwner.shared.activate(for: reservation, use: .call(speaker: speaker))
            try Task.checkCancellation()
            guard !stopped else { throw CancellationError() }
            try buildGraph(sampleRate: sampleRate)
            observeSession()
            routeChanged()
            guard !failed else { throw VoiceAudioFailure.route }
            pump = Task { [weak self] in
                while !Task.isCancelled {
                    do { try await Task.sleep(for: .milliseconds(8)) } catch { break }
                    guard let self, !self.stopped, !self.failed else { break }
                    do { try self.process() }
                    catch { self.fail(error as? VoiceAudioFailure ?? .format) }
                }
            }
        } catch {
            await stop()
            throw error
        }
    }

    private func buildGraph(sampleRate: Int) throws {
        let session = AVAudioSession.sharedInstance()
        guard session.inputNumberOfChannels > 0, session.outputNumberOfChannels > 0 else { throw VoiceAudioFailure.route }
        let graph = AVAudioEngine()
        let node = graph.inputNode
        try node.setVoiceProcessingEnabled(true)
        guard node.isVoiceProcessingEnabled, !node.isVoiceProcessingBypassed else { throw VoiceAudioFailure.processing }
        let inputFormat = node.outputFormat(forBus: 0)
        let outputFormat = graph.outputNode.inputFormat(forBus: 0)
        guard inputFormat.channelCount > 0, outputFormat.channelCount > 0,
              inputFormat.commonFormat == .pcmFormatFloat32, !inputFormat.isInterleaved else { throw VoiceAudioFailure.route }
        let pcm = try VoicePCM(inputRate: inputFormat.sampleRate, outputRate: outputFormat.sampleRate, sampleRate: sampleRate)
        let frames = AVAudioFrameCount(inputFormat.sampleRate / 50)
        guard let input = AVAudioPCMBuffer(pcmFormat: pcm.captureFormat, frameCapacity: frames) else { throw VoiceAudioFailure.format }
        input.frameLength = frames
        let ring = VoiceCaptureRing(capacity: Int(inputFormat.sampleRate / 2))
        ring.muted.store(muted, ordering: .releasing)
        node.isVoiceProcessingInputMuted = muted
        let player = AVAudioPlayerNode()
        graph.attach(player)
        if #available(iOS 27, *) {
            try graph.connectNode(player, to: graph.mainMixerNode, format: pcm.playbackFormat)
        } else {
            graph.connect(player, to: graph.mainMixerNode, format: pcm.playbackFormat)
        }
        try Self.installTap(node, frames, inputFormat, ring)
        engine = graph
        self.player = player
        self.pcm = pcm
        self.input = input
        self.ring = ring
        playback = VoicePlayback(rate: outputFormat.sampleRate)
        graph.prepare()
        try graph.start()
        guard node.isVoiceProcessingEnabled else { throw VoiceAudioFailure.processing }
    }

    nonisolated private static func installTap(
        _ node: AVAudioInputNode, _ frames: AVAudioFrameCount, _ format: AVAudioFormat, _ ring: VoiceCaptureRing
    ) throws {
        if #available(iOS 27, *) {
            try node.installAudioTap(onBus: 0, bufferSize: frames, format: format) { buffer, time in
                buffer.withUnsafeAudioBufferList { list in
                    let channel = list.pointee.mBuffers
                    guard channel.mNumberChannels == 1, channel.mDataByteSize >= buffer.frameLength * MemoryLayout<Float>.size else {
                        ring.overflow.store(true, ordering: .releasing)
                        return
                    }
                    ring.push(channel.mData?.assumingMemoryBound(to: Float.self), count: buffer.frameLength,
                              hostTime: time.isHostTimeValid ? time.hostTime : 0,
                              sampleTime: time.isSampleTimeValid ? time.sampleTime : nil)
                }
            }
        } else {
            node.installTap(onBus: 0, bufferSize: frames, format: format) { @Sendable buffer, time in
                ring.push(buffer.floatChannelData?[0], count: Int(buffer.frameLength),
                          hostTime: time.isHostTimeValid ? time.hostTime : 0,
                          sampleTime: time.isSampleTimeValid ? time.sampleTime : nil)
            }
        }
    }

    private func process() throws {
        guard let ring, let input, let pcm, let samples = input.floatChannelData?[0], engine?.isRunning == true else {
            throw VoiceAudioFailure.route
        }
        guard !ring.overflow.load(ordering: .acquiring) else { throw VoiceAudioFailure.overflow }
        if playing {
            if AVAudioSession.sharedInstance().outputVolume <= 0 { playback.markInaudible() }
            _ = position()
        }
        let bytes = Int(pcm.wireFormat.sampleRate / 50) * 2
        while !failed, !stopped, let origin = ring.pop(into: samples, count: Int(input.frameLength)) {
            packet.append(try pcm.encode(input))
            while !failed, !stopped, packet.count >= bytes {
                let capturedAt = origin > 0 ? origin + Double(sentSamples) * 1_000 / pcm.wireFormat.sampleRate : nil
                let data = muted ? Data(count: bytes) : Data(packet.prefix(bytes))
                packet.removeFirst(bytes)
                sentSamples += bytes / 2
                emit?(.mic(data, capturedAt: capturedAt))
            }
        }
    }

    func play(itemID: String, pcm data: Data) throws {
        guard let player, let pcm, engine?.isRunning == true, !failed else { throw VoiceAudioFailure.route }
        let buffer = try pcm.decode(data)
        let end = try playback.append(itemID, frames: Int(buffer.frameLength))
        if AVAudioSession.sharedInstance().outputVolume <= 0 { playback.markInaudible() }
        let version = generation
        player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { @Sendable [weak self] _ in
            let now = VoiceInstant.now.uptime
            Task { @VoiceMedia in
                guard let self, self.generation == version, !self.failed else { return }
                guard self.engine?.isRunning == true else { self.fail(.route); return }
                self.playback.confirm(through: end, at: now)
                self.drain()
                if self.playback.pauseIfDrained() {
                    self.generation += 1
                    self.player?.stop()
                }
            }
        }
        if !player.isPlaying {
            if #available(iOS 27, *) { try player.playAudio() } else { player.play() }
        }
    }

    func finish(itemID: String) {
        playback.finish(itemID)
        drain()
    }

    private func position() -> VoiceCut? {
        var rendered = 0
        if let player, let time = player.lastRenderTime, let cursor = player.playerTime(forNodeTime: time) {
            rendered = Int(cursor.sampleTime)
        }
        let latency = engine?.outputNode.presentationLatency ?? 0
        return playback.observe(rendered: rendered, latency: latency, at: VoiceInstant.now.uptime)
    }

    private func drain() {
        _ = position()
        while let item = playback.takeDrained(), let end = item.endedAt {
            let start = item.startedAt ?? end - Double(item.endFrame - item.firstFrame) * 1_000 / playback.rate
            if !playing { resetPlayer() }
            emit?(.drained(itemID: item.id, start: min(start, end), end: end,
                           audible: item.audible && AVAudioSession.sharedInstance().outputVolume > 0))
        }
    }

    private func resetPlayer() {
        generation += 1
        player?.stop()
        playback = VoicePlayback(rate: playback.rate)
    }

    @discardableResult func cut() -> VoiceCut? {
        let cut = position()
        resetPlayer()
        pcm?.resetOutput()
        return cut
    }

    func mute(_ muted: Bool) {
        self.muted = muted
        ring?.muted.store(muted, ordering: .releasing)
        engine?.inputNode.isVoiceProcessingInputMuted = muted
        if muted { packet = Data(count: packet.count) }
    }

    func selectSpeaker(_ enabled: Bool) async throws {
        try await AudioSessionOwner.shared.selectSpeaker(enabled, for: reservation)
    }

    private func observeSession() {
        let center = NotificationCenter.default
        for name in [AVAudioSession.interruptionNotification, AVAudioSession.mediaServicesWereResetNotification,
                     AVAudioSession.mediaServicesWereLostNotification, AVAudioSession.routeChangeNotification] {
            observers.append(center.addObserver(forName: name, object: nil, queue: nil) { @Sendable [weak self] note in
                let interruption = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
                let route = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
                Task { @VoiceMedia in
                    switch name {
                    case AVAudioSession.interruptionNotification:
                        if interruption != AVAudioSession.InterruptionType.ended.rawValue { self?.fail(.interruption) }
                    case AVAudioSession.routeChangeNotification:
                        if route == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue { self?.fail(.route) }
                        else { self?.routeChanged() }
                    default: self?.fail(.reset)
                    }
                }
            })
        }
    }

    private func routeChanged() {
        guard !stopped, !failed else { return }
        let session = AVAudioSession.sharedInstance()
        guard let engine, engine.isRunning, session.inputNumberOfChannels > 0, session.outputNumberOfChannels > 0,
              engine.inputNode.outputFormat(forBus: 0).sampleRate == pcm?.captureFormat.sampleRate,
              engine.outputNode.inputFormat(forBus: 0).sampleRate == pcm?.playbackFormat.sampleRate,
              let port = session.currentRoute.outputs.first else { fail(.route); return }
        playback.markInaudible()
        emit?(.route(port.portName))
    }

    private func fail(_ failure: VoiceAudioFailure) {
        guard !stopped, !failed else { return }
        failed = true
        ring?.muted.store(true, ordering: .releasing)
        emit?(.failed(failure))
        Task { await stop() }
    }

    func stop() async {
        if let release { await release.value; return }
        stopped = true
        pump?.cancel()
        pump = nil
        emit = nil
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
        observers.removeAll()
        resetPlayer()
        engine?.inputNode.removeTap(onBus: 0)
        engine?.stop()
        engine = nil
        player = nil
        ring = nil
        pcm = nil
        input = nil
        packet.removeAll()
        let release = Task { [reservation] in await AudioSessionOwner.shared.release(reservation) }
        self.release = release
        await release.value
    }
}
