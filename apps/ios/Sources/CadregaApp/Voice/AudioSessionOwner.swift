import AVFoundation
import UIKit

/// A reservation spans the Mac round trip too. Only the matching generation can
/// activate or release it. AVAudioSession can suspend on iOS 27, so the slot
/// remains occupied throughout both transitions, even after cancellation.
actor AudioSessionOwner {
    enum Use: Equatable, Sendable {
        case dictation
        case call(speaker: Bool)
    }

    protocol Hardware: Sendable {
        func activate(_ use: Use) async throws
        func deactivate() async
    }

    private struct SystemAudio: Hardware {
        func activate(_ use: Use) async throws {
            // Activation itself never presents a permission prompt.
            guard AVAudioApplication.shared.recordPermission == .granted else { throw VoiceRecorder.Failure.denied }
            let session = AVAudioSession.sharedInstance()
            var options: AVAudioSession.CategoryOptions = [.allowBluetoothHFP]
            if use != .call(speaker: false) { options.insert(.defaultToSpeaker) }
            try session.setCategory(.playAndRecord, mode: use == .dictation ? .spokenAudio : .voiceChat, options: options)
            if #available(iOS 27, *) {
                guard try await session.activate(options: []) else {
                    throw VoiceRecorder.Failure.unavailable("sessione audio inattiva")
                }
            } else {
                try session.setActive(true)
            }
        }

        func deactivate() async {
            let session = AVAudioSession.sharedInstance()
            if #available(iOS 27, *) {
                _ = try? await session.deactivate(options: [.notifyOthersOnDeactivation])
            } else {
                try? session.setActive(false, options: .notifyOthersOnDeactivation)
            }
        }
    }

    /// Call from Dictate, Start or Answer only, before reserving the Mac's call.
    @MainActor static func requestPermissionForUserGesture() async throws {
        guard UIApplication.shared.applicationState == .active else { throw CancellationError() }
        switch AVAudioApplication.shared.recordPermission {
        case .granted: break
        case .undetermined:
            guard await AVAudioApplication.requestRecordPermission() else { throw VoiceRecorder.Failure.denied }
        default: throw VoiceRecorder.Failure.denied
        }
        try Task.checkCancellation()
    }

    static let shared = AudioSessionOwner(hardware: SystemAudio())
    private enum Phase { case reserved, activating, cancelled, active, releasing }
    private var phase: Phase = .reserved
    private var owner: UUID?
    private let hardware: any Hardware

    init(hardware: any Hardware) { self.hardware = hardware }

    func reserve(_ id: UUID) throws {
        try Task.checkCancellation()
        guard owner == nil else { throw VoiceRecorder.Failure.unavailable("microfono occupato") }
        owner = id
        phase = .reserved
    }

    func activate(for id: UUID, use: Use) async throws {
        guard owner == id, phase == .reserved else { throw CancellationError() }
        phase = .activating
        do {
            try Task.checkCancellation()
            try await hardware.activate(use)
            try Task.checkCancellation()
            guard phase != .cancelled else { throw CancellationError() }
            phase = .active
        } catch {
            await deactivate()
            throw error
        }
    }

    enum Route: Sendable { case speaker, receiver, bluetooth }

    func selectSpeaker(_ enabled: Bool, for id: UUID) throws {
        try selectRoute(enabled ? .speaker : .receiver, for: id)
    }

    /// An HFP input selects its matching output too. A disconnected headset
    /// must never silently turn a Bluetooth selection into speakerphone.
    func selectRoute(_ route: Route, for id: UUID) throws {
        guard owner == id, phase == .active else { throw CancellationError() }
        let session = AVAudioSession.sharedInstance()
        let input: AVAudioSessionPortDescription?
        if route == .bluetooth {
            guard let headset = session.availableInputs?.first(where: { $0.portType == .bluetoothHFP }) else {
                throw VoiceRecorder.Failure.unavailable("collega un auricolare Bluetooth e riprova.")
            }
            input = headset
        } else {
            input = session.availableInputs?.first { $0.portType == .builtInMic }
        }
        var options: AVAudioSession.CategoryOptions = [.allowBluetoothHFP]
        if route == .speaker { options.insert(.defaultToSpeaker) }
        try session.setCategory(.playAndRecord, mode: .voiceChat, options: options)
        try session.overrideOutputAudioPort(.none)
        try session.setPreferredInput(input)
        if route == .speaker { try session.overrideOutputAudioPort(.speaker) }
    }

    func release(_ id: UUID) async {
        guard owner == id else { return }
        switch phase {
        case .reserved: owner = nil
        case .activating: phase = .cancelled
        case .active: await deactivate()
        case .cancelled, .releasing: break
        }
    }

    private func deactivate() async {
        phase = .releasing
        await hardware.deactivate()
        owner = nil
    }
}
