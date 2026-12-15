import AVFoundation
import SwiftUI

/// The iPhone's microphone for a dictation: 16 kHz, one channel, 16-bit linear PCM in a WAV
/// (some 32 KB a second, two minutes well under the Mac's 10 MB), with the level read twenty
/// times a second for the bar's waveform. The Mac transcribes; the iPhone only records.
@MainActor
@Observable
final class VoiceRecorder {
    enum Phase: Equatable { case idle, recording }

    private(set) var phase: Phase = .idle
    /// The last levels, 0…1, oldest first: the waveform.
    private(set) var levels: [CGFloat] = Array(repeating: 0, count: VoiceRecorder.bars)
    private(set) var elapsed: TimeInterval = 0
    /// The Mac takes two minutes a clip: the recording ends itself there.
    var onLimit: (() -> Void)?

    static let bars = 36
    nonisolated static var settings: [String: Any] {
        [
            AVFormatIDKey: kAudioFormatLinearPCM,
            AVSampleRateKey: 16_000,
            AVNumberOfChannelsKey: 1,
            AVLinearPCMBitDepthKey: 16,
            AVLinearPCMIsFloatKey: false,
            AVLinearPCMIsBigEndianKey: false,
            AVLinearPCMIsNonInterleaved: false,
        ]
    }

    @ObservationIgnored private var request: UUID?
    @ObservationIgnored private var recorder: AVAudioRecorder?
    @ObservationIgnored private var meter: Task<Void, Never>?
    @ObservationIgnored private let url = FileManager.default.temporaryDirectory.appending(path: "cadrega-dictation.wav")

    enum Failure: LocalizedError {
        case denied
        case unavailable(String)
        var errorDescription: String? {
            switch self {
            case .denied: "Cadrega non può usare il microfono: consentilo in Impostazioni › Cadrega › Microfono."
            case .unavailable(let why): "Il microfono non è disponibile: \(why)"
            }
        }
    }

    /// Asks for the microphone the first time, then records. Throws when it is refused or busy.
    func start() async throws {
        guard request == nil else { throw CancellationError() }
        let id = UUID()
        request = id
        do {
            try await AudioSessionOwner.requestPermissionForUserGesture()
            guard request == id else { throw CancellationError() }
            try await AudioSessionOwner.shared.reserve(id)
            guard request == id else { throw CancellationError() }
            try await AudioSessionOwner.shared.activate(for: id, use: .dictation)
            guard request == id else { throw CancellationError() }
            let recorder = try await Self.beginRecording(at: url)
            guard request == id, !Task.isCancelled else {
                recorder.stop()
                recorder.deleteRecording()
                throw CancellationError()
            }
            self.recorder = recorder
        } catch {
            if request == id { request = nil }
            await AudioSessionOwner.shared.release(id)
            if error is CancellationError { throw error }
            throw (error as? Failure) ?? Failure.unavailable(error.localizedDescription)
        }
        levels = Array(repeating: 0, count: Self.bars)
        elapsed = 0
        phase = .recording
        meter = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(50))
                self?.tick()
            }
        }
    }

    // AVAudioRecorder also negotiates with the audio route when it starts.
    @concurrent private static func beginRecording(at url: URL) async throws -> sending AVAudioRecorder {
        try? FileManager.default.removeItem(at: url)
        let recorder = try AVAudioRecorder(url: url, settings: settings)
        recorder.isMeteringEnabled = true
        guard recorder.record() else { throw Failure.unavailable("la registrazione non è partita.") }
        return recorder
    }

    /// Stops and hands back the WAV; nil when nothing was recorded.
    func stop() -> Data? {
        guard phase == .recording else { return nil }
        recorder?.stop()
        finish()
        defer { try? FileManager.default.removeItem(at: url) }
        return try? Data(contentsOf: url)
    }

    /// Stops and throws the recording away.
    func cancel() {
        guard phase == .recording else {
            // An activation or permission request in flight releases its own session on return.
            request = nil
            return
        }
        recorder?.stop()
        recorder?.deleteRecording()
        finish()
    }

    private func finish() {
        meter?.cancel()
        meter = nil
        recorder = nil
        phase = .idle
        if let id = request {
            request = nil
            Task { await AudioSessionOwner.shared.release(id) }
        }
    }

    private func tick() {
        guard let recorder, phase == .recording else { return }
        recorder.updateMeters()
        levels.removeFirst()
        levels.append(Self.level(decibels: recorder.averagePower(forChannel: 0)))
        elapsed = recorder.currentTime
        if elapsed >= WAVClip.maxSeconds - 0.5 { onLimit?() }
    }

    /// A meter's decibels as a bar's height: silence (−50 dB and below) flat, speech near the top.
    static func level(decibels: Float) -> CGFloat {
        guard decibels.isFinite else { return 0 }
        return CGFloat(min(1, max(0, (decibels + 50) / 44)))
    }
}

/// The composer while it listens or the Mac transcribes: one glass capsule with Cancel, the live
/// waveform and its time, and Stop-and-transcribe; then a quiet line while the Mac writes it out.
struct DictationBar: View {
    var recorder: VoiceRecorder
    var transcribing: Bool
    var computerName: String
    var tint: Color
    var onCancel: () -> Void
    var onStop: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            Button(action: onCancel) {
                Image(systemName: "xmark")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(Color.ink)
                    .frame(width: 40, height: 44)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(transcribing ? "Annulla la trascrizione" : "Annulla la registrazione")

            if transcribing {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text("Trascrivo su \(computerName)…")
                        .font(.system(size: 15))
                        .foregroundStyle(Color.inkSecondary)
                        .lineLimit(1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .transition(.blurReplace)
            } else {
                waveform
                    .frame(maxWidth: .infinity)
                    .frame(height: 30)
                    .accessibilityHidden(true)
                Text(Self.clock(recorder.elapsed))
                    .font(.system(size: 15).monospacedDigit())
                    .foregroundStyle(Color.inkSecondary)
                    .accessibilityLabel("Registrati \(Int(recorder.elapsed)) secondi")
            }

            Button(action: onStop) {
                Image(systemName: "arrow.up")
                    .font(.system(size: 15, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(width: 34, height: 34)
                    .background(transcribing ? Color.tileRaised : Color.sendFill, in: .circle)
                    .frame(width: 40, height: 44)
            }
            .buttonStyle(.plain)
            .disabled(transcribing)
            .accessibilityLabel("Ferma e trascrivi")
        }
        .padding(.horizontal, 6)
        .frame(minHeight: 52)
        .glassEffect(.regular.interactive(), in: .capsule)
        .animation(.snappy, value: transcribing)
    }

    /// The last levels as bars, newest at the right, in the account's colour.
    private var waveform: some View {
        Canvas { context, size in
            let count = recorder.levels.count
            let step = size.width / CGFloat(max(count, 1))
            let width = max(2, step * 0.5)
            for (index, level) in recorder.levels.enumerated() {
                let height = max(3, level * size.height)
                let rect = CGRect(x: CGFloat(index) * step + (step - width) / 2, y: (size.height - height) / 2, width: width, height: height)
                context.fill(Path(roundedRect: rect, cornerRadius: width / 2), with: .color(tint.opacity(0.35 + 0.65 * Double(level))))
            }
        }
        .animation(.linear(duration: 0.05), value: recorder.levels)
    }

    static func clock(_ seconds: TimeInterval) -> String {
        let whole = Int(seconds)
        return "\(whole / 60):" + String(format: "%02d", whole % 60)
    }
}
