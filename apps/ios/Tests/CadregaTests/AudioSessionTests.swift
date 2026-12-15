import AVFoundation
import Testing
@testable import Cadrega

private actor TestAudioHardware: AudioSessionOwner.Hardware {
    private(set) var activated: [AudioSessionOwner.Use] = []
    private(set) var releases = 0
    var pending: CheckedContinuation<Void, Never>?
    private let suspend: Bool
    init(suspend: Bool = false) { self.suspend = suspend }

    func activate(_ use: AudioSessionOwner.Use) async throws {
        activated.append(use)
        if suspend { await withCheckedContinuation { pending = $0 } }
    }

    func finishActivation() { pending?.resume(); pending = nil }
    func deactivate() async { releases += 1 }
}

@Suite("Shared audio and PCM", .timeLimit(.minutes(1)))
struct AudioSessionTests {
    @Test func exclusiveThroughReservationAndLateReleaseCannotDeactivateNewOwner() async throws {
        let hardware = TestAudioHardware()
        let owner = AudioSessionOwner(hardware: hardware)
        let first = UUID()
        let second = UUID()
        try await owner.reserve(first)
        await #expect(throws: VoiceRecorder.Failure.self) { try await owner.reserve(second) }
        try await owner.activate(for: first, use: .dictation)
        await #expect(throws: CancellationError.self) { try await owner.activate(for: first, use: .dictation) }
        await owner.release(first)
        try await owner.reserve(second)
        try await owner.activate(for: second, use: .call(speaker: false))
        await owner.release(first)
        #expect(await hardware.releases == 1)
        await owner.release(second)
        await owner.release(second)
        #expect(await hardware.releases == 2)
        #expect(await hardware.activated == [.dictation, .call(speaker: false)])
    }

    @Test func cancelledDuringHardwareNegotiationReleasesAfterCompletion() async throws {
        let hardware = TestAudioHardware(suspend: true)
        let owner = AudioSessionOwner(hardware: hardware)
        let id = UUID()
        try await owner.reserve(id)
        let work = Task { try await owner.activate(for: id, use: .call(speaker: true)) }
        while await hardware.activated.isEmpty { try Task.checkCancellation(); await Task.yield() }
        await owner.release(id)
        await #expect(throws: VoiceRecorder.Failure.self) { try await owner.reserve(UUID()) }
        #expect(await hardware.releases == 0)
        await hardware.finishActivation()
        await #expect(throws: CancellationError.self) { try await work.value }
        #expect(await hardware.releases == 1)
        let next = UUID()
        try await owner.reserve(next)
        await owner.release(next)
        #expect(await hardware.releases == 1)
    }

    @Test func taskCancelledDuringActivationAlsoReleases() async throws {
        let hardware = TestAudioHardware(suspend: true)
        let owner = AudioSessionOwner(hardware: hardware)
        let id = UUID()
        try await owner.reserve(id)
        let work = Task { try await owner.activate(for: id, use: .dictation) }
        while await hardware.activated.isEmpty { try Task.checkCancellation(); await Task.yield() }
        work.cancel()
        await hardware.finishActivation()
        await #expect(throws: CancellationError.self) { try await work.value }
        #expect(await hardware.releases == 1)
    }

    @Test(arguments: [44_100, 48_000])
    func monoRoundTripTwentyMillisecondPackets(rate: Int) throws {
        let pcm = try VoicePCM(inputRate: Double(rate), outputRate: Double(rate), sampleRate: 24_000)
        let frames = AVAudioFrameCount(rate / 50)
        let source = try #require(AVAudioPCMBuffer(pcmFormat: pcm.captureFormat, frameCapacity: frames))
        let samples = try #require(source.floatChannelData?[0])
        source.frameLength = frames
        samples.update(repeating: 0.25, count: Int(frames))
        var bytes = Data()
        var returnedFrames = 0
        for _ in 0..<50 {
            let buffer = try pcm.encode(source)
            bytes.append(buffer)
            let decoded = try pcm.decode(buffer)
            returnedFrames += Int(decoded.frameLength)
            #expect(decoded.format.channelCount == 1)
            #expect(decoded.format.sampleRate == Double(rate))
            let channel = try #require(decoded.floatChannelData?[0])
            #expect(abs(channel[Int(decoded.frameLength) / 2] - 0.25) < 0.002)
        }
        let sample = Int(bytes[2_000]) + 256 * Int(bytes[2_001])
        #expect(abs(sample - 8_192) < 8)
        #expect(abs(bytes.count - 48_000) <= 2)
        #expect(abs(returnedFrames - rate) <= 2)
        #expect(throws: VoiceAudioFailure.self) { try pcm.decode(Data([0])) }
    }

    @Test func zeroRateRouteFailsBeforeConstructingAVFormat() {
        #expect(throws: VoiceAudioFailure.self) { try VoicePCM(inputRate: 0, outputRate: 48_000, sampleRate: 24_000) }
    }

    @Test func boundedRingWrapsMutesAndSignalsOverflowWithoutOverwriting() {
        let ring = VoiceCaptureRing(capacity: 6)
        func write(_ data: [Float]) {
            data.withUnsafeBufferPointer { ring.push($0.baseAddress, count: data.count, hostTime: 123) }
        }
        func read(_ count: Int) -> [Float] {
            var output = Array(repeating: Float(-1), count: count)
            _ = output.withUnsafeMutableBufferPointer { ring.pop(into: $0.baseAddress!, count: count) }
            return output
        }
        write([1, 2, 3, 4])
        #expect(read(3) == [1, 2, 3])
        write([5, 6, 7, 8])
        ring.muted.store(true, ordering: .releasing)
        write([9])
        write([10])
        #expect(ring.overflow.load(ordering: .acquiring) == true)
        #expect(read(6) == [4, 5, 6, 7, 8, 0])
        #expect(read(1) == [-1])
    }

    @Test func truncationCountsFramesLessLatencyAndNeverConsumesQueuedSamples() throws {
        var p = VoicePlayback(rate: 48_000)
        _ = try p.append("one", frames: 4_800)
        _ = try p.append("one", frames: 4_800)
        p.finish("one")
        _ = try p.append("two", frames: 48_000)
        #expect(p.observe(rendered: 4_800, latency: 0.02, at: 100) == VoiceCut(itemID: "one", playedMs: 80))
        p.confirm(through: 4_800, at: 110)
        #expect(p.observe(rendered: 0, latency: 0, at: 111)?.playedMs == 100)
        #expect(p.takeDrained() == nil)
        p.confirm(through: 9_600, at: 210)
        #expect(p.takeDrained()?.id == "one")
        #expect(p.observe(rendered: 10_560, latency: 0.01, at: 220) == VoiceCut(itemID: "two", playedMs: 10))
        p.markInaudible()
        p.confirm(through: 57_600, at: 1_210)
        #expect(p.takeDrained() == nil)
        p.finish("two")
        #expect(p.takeDrained()?.audible == false)
        #expect(p.takeDrained() == nil)
    }

    @Test func playbackQueueRejectsUnboundedAudio() throws {
        var p = VoicePlayback(rate: 44_100)
        _ = try p.append("a", frames: 30 * 44_100)
        #expect(throws: VoiceAudioFailure.self) { try p.append("a", frames: 1) }
    }

    @Test func silentPlayerGapIsNeverCountedAsSamplesOfTheNextDelta() throws {
        var p = VoicePlayback(rate: 44_100)
        _ = try p.append("same", frames: 4_410)
        p.confirm(through: 4_410, at: 100)
        #expect(p.pauseIfDrained() == true)
        _ = try p.append("same", frames: 4_410)
        #expect(p.observe(rendered: 882, latency: 0, at: 1_120)?.playedMs == 120)
        #expect(p.pauseIfDrained() == false)
        p.finish("same")
        p.confirm(through: 8_820, at: 1_200)
        #expect(p.takeDrained()?.endFrame == 8_820)
    }

    @Test func gapInTapSampleTimesInvalidatesRecording() {
        let ring = VoiceCaptureRing(capacity: 8)
        let samples: [Float] = [1, 2]
        samples.withUnsafeBufferPointer {
            ring.push($0.baseAddress, count: 2, hostTime: 123, sampleTime: 42)
            ring.push($0.baseAddress, count: 2, hostTime: 456, sampleTime: 45)
        }
        #expect(ring.overflow.load(ordering: .acquiring) == true)
    }
}
