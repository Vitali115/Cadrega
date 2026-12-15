import AVFoundation
import Synchronization

/// One producer (the input tap), one consumer (VoiceMedia). The producer only
/// writes into free slots and publishes them after the copy. No backpressure
/// ever waits on the render thread. A broken timeline ends the call.
final class VoiceCaptureRing: @unchecked Sendable {
    private let samples: UnsafeMutablePointer<Float>
    private let capacity: Int
    private let read = Atomic<Int>(0)
    private let written = Atomic<Int>(0)
    private let firstHostTime = Atomic<UInt64>(0)
    private var nextSample: Int64? // producer only
    let overflow = Atomic<Bool>(false)
    let muted = Atomic<Bool>(false)

    init(capacity: Int) {
        self.capacity = capacity
        samples = .allocate(capacity: capacity)
        samples.initialize(repeating: 0, count: capacity)
    }

    deinit { samples.deallocate() }

    func push(_ source: UnsafePointer<Float>?, count: Int, hostTime: UInt64, sampleTime: Int64? = nil) {
        if let sampleTime {
            if let nextSample, nextSample != sampleTime {
                overflow.store(true, ordering: .releasing)
                return
            }
            nextSample = sampleTime + Int64(count)
        }
        let start = written.load(ordering: .relaxed)
        guard let source, count <= capacity - (start - read.load(ordering: .acquiring)) else {
            overflow.store(true, ordering: .releasing)
            return
        }
        if start == 0 { firstHostTime.store(hostTime, ordering: .relaxed) }
        let offset = start % capacity
        let first = min(capacity - offset, count)
        if muted.load(ordering: .acquiring) {
            samples.advanced(by: offset).update(repeating: 0, count: first)
            samples.update(repeating: 0, count: count - first)
        } else {
            samples.advanced(by: offset).update(from: source, count: first)
            samples.update(from: source.advanced(by: first), count: count - first)
        }
        written.store(start + count, ordering: .releasing)
    }

    /// The tap timestamp is the first sample, in the same uptime domain as DispatchTime.
    func pop(into output: UnsafeMutablePointer<Float>, count: Int) -> Double? {
        let start = read.load(ordering: .relaxed)
        guard written.load(ordering: .acquiring) - start >= count else { return nil }
        let offset = start % capacity
        let first = min(capacity - offset, count)
        output.update(from: samples.advanced(by: offset), count: first)
        output.advanced(by: first).update(from: samples, count: count - first)
        read.store(start + count, ordering: .releasing)
        return AVAudioTime.seconds(forHostTime: firstHostTime.load(ordering: .relaxed)) * 1_000
    }
}

/// AVAudioEngine supplies deinterleaved Float32. Use the first voice-processed
/// channel and let the mixer fan mono back out. iOS PCM Int16 is little endian.
final class VoicePCM {
    let captureFormat: AVAudioFormat
    let wireFormat: AVAudioFormat
    let playbackFormat: AVAudioFormat
    private let encoder: AVAudioConverter
    private let decoder: AVAudioConverter

    init(inputRate: Double, outputRate: Double, sampleRate: Int) throws {
        guard (8_000...192_000).contains(inputRate), (8_000...192_000).contains(outputRate),
              (8_000...48_000).contains(sampleRate),
              let capture = AVAudioFormat(standardFormatWithSampleRate: inputRate, channels: 1),
              let wire = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: Double(sampleRate), channels: 1, interleaved: true),
              let playback = AVAudioFormat(standardFormatWithSampleRate: outputRate, channels: 1),
              let encoder = AVAudioConverter(from: capture, to: wire),
              let decoder = AVAudioConverter(from: wire, to: playback) else { throw VoiceAudioFailure.route }
        captureFormat = capture
        wireFormat = wire
        playbackFormat = playback
        self.encoder = encoder
        self.decoder = decoder
        encoder.primeMethod = .none
        decoder.primeMethod = .none
    }

    func encode(_ buffer: AVAudioPCMBuffer) throws -> Data {
        let output = try convert(buffer, with: encoder)
        guard let data = output.int16ChannelData else { throw VoiceAudioFailure.format }
        return Data(bytes: data[0], count: Int(output.frameLength) * 2)
    }

    func decode(_ data: Data) throws -> AVAudioPCMBuffer {
        guard !data.isEmpty, data.count.isMultiple(of: 2), data.count <= Int(wireFormat.sampleRate) * 8,
              let input = AVAudioPCMBuffer(pcmFormat: wireFormat, frameCapacity: AVAudioFrameCount(data.count / 2)),
              let samples = input.int16ChannelData else { throw VoiceAudioFailure.format }
        input.frameLength = input.frameCapacity
        _ = data.copyBytes(to: UnsafeMutableRawBufferPointer(start: samples[0], count: data.count))
        return try convert(input, with: decoder)
    }

    func resetOutput() { decoder.reset() }

    private func convert(_ input: AVAudioPCMBuffer, with converter: AVAudioConverter) throws -> AVAudioPCMBuffer {
        let ratio = converter.outputFormat.sampleRate / converter.inputFormat.sampleRate
        let capacity = AVAudioFrameCount(ceil(Double(input.frameLength) * ratio)) + 128
        guard let output = AVAudioPCMBuffer(pcmFormat: converter.outputFormat, frameCapacity: capacity) else {
            throw VoiceAudioFailure.format
        }
        var error: NSError?
        // The converter invokes this input block synchronously until it runs out.
        nonisolated(unsafe) var next: AVAudioPCMBuffer? = input
        let status = converter.convert(to: output, error: &error) { _, flag in
            guard let buffer = next else { flag.pointee = .noDataNow; return nil }
            next = nil
            flag.pointee = .haveData
            return buffer
        }
        guard status != .error, error == nil else { throw VoiceAudioFailure.format }
        return output
    }
}

/// Played-back completions are a lower bound. Between completions use the
/// player's sample clock less the downstream presentation latency, never the
/// duration queued. Frame zero resets whenever the player stops.
struct VoicePlayback {
    struct Item {
        let id: String
        let firstFrame: Int
        var endFrame: Int
        var finished = false
        var audible = true
        var startedAt: Double?
        var endedAt: Double?
    }

    private(set) var items: [Item] = []
    private(set) var scheduled = 0
    private(set) var confirmed = 0
    let rate: Double
    private(set) var playerOrigin = 0

    // A provider can pause between deltas of the same item. Stop the silent
    // player and start a fresh sample clock, retaining the played prefix.
    mutating func pauseIfDrained() -> Bool {
        guard scheduled > playerOrigin, confirmed == scheduled else { return false }
        playerOrigin = confirmed
        return true
    }

    mutating func append(_ id: String, frames: Int) throws -> Int {
        guard frames > 0, scheduled - confirmed + frames <= Int(rate * 30), items.count < 128 else {
            throw VoiceAudioFailure.overflow
        }
        if items.last?.id != id {
            guard items.last?.finished != false else { throw VoiceAudioFailure.format }
            items.append(Item(id: id, firstFrame: scheduled, endFrame: scheduled))
        }
        let index = items.count - 1
        guard !items[index].finished else { throw VoiceAudioFailure.format }
        scheduled += frames
        items[index].endFrame = scheduled
        items[index].endedAt = nil
        return scheduled
    }

    mutating func finish(_ id: String) {
        if let index = items.firstIndex(where: { $0.id == id }) { items[index].finished = true }
    }

    mutating func markInaudible() {
        for index in items.indices { items[index].audible = false }
    }

    mutating func confirm(through frame: Int, at now: Double) {
        confirmed = max(confirmed, min(frame, scheduled))
        for index in items.indices where items[index].endFrame <= confirmed && items[index].endedAt == nil {
            items[index].endedAt = now
        }
    }

    mutating func observe(rendered: Int, latency: Double, at now: Double) -> VoiceCut? {
        let played = min(scheduled, max(confirmed, playerOrigin + rendered - Int(ceil(latency * rate))))
        var cut: VoiceCut?
        for index in items.indices {
            let item = items[index]
            guard played >= item.firstFrame else { break }
            let frames = min(item.endFrame, played) - item.firstFrame
            if frames > 0 && item.startedAt == nil {
                items[index].startedAt = now - Double(played - item.firstFrame) * 1_000 / rate
            }
            if frames > 0 || cut == nil {
                cut = VoiceCut(itemID: item.id, playedMs: Int(Double(frames) * 1_000 / rate))
            }
        }
        return cut
    }

    mutating func takeDrained() -> Item? {
        guard let item = items.first, item.finished, item.endedAt != nil else { return nil }
        return items.removeFirst()
    }
}
