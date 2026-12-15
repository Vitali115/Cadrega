import Foundation
import Testing
@testable import Cadrega

@Suite("Voice turn taking")
struct VoiceTurnTakingTests {
    private func note(_ id: String, kind: String? = nil, text: String? = nil, speak: Bool = true,
                      run: String? = nil, question: String? = nil) -> VoiceCallNote {
        .init(id: id, text: text ?? id, speak: speak, kind: kind, runId: run, questionId: question)
    }

    @Test func vadBeforeNoteBlocksUntilGraceAndOnlyOneRequestCanOpen() {
        var t = VoiceTurnTaking(callID: "a")
        let first = note("one")
        let next = note("two")
        _ = t.step(.start, at: 0)
        _ = t.step(.speech(true), at: 20)
        #expect(t.step(.note(callID: "a", first), at: 30).isEmpty)
        _ = t.step(.speech(false), at: 100)
        #expect(t.step(.tick, at: 519).isEmpty)
        #expect(t.step(.tick, at: 520) == [.speak([first])])
        #expect(t.step(.note(callID: "a", next), at: 521).isEmpty)
        #expect(t.step(.settled(reply: true), at: 522).isEmpty)
        _ = t.step(.created, at: 523, busy: true)
        #expect(t.step(.settled(), at: 524, playing: true).isEmpty)
        #expect(t.step(.settled(), at: 700) == [.speak([next])])
    }

    @Test func noteBeforeVadRetriesImportantNewsOnlyAndResolvedIsRemovedDuringPlayback() {
        var t = VoiceTurnTaking(callID: "a")
        let question = note("q1", kind: "question", question: "q")
        let result = note("r", kind: "result")
        let typed = note("t", kind: "typed")
        let resume = note("restart", kind: "resume")
        for value in [question, result, typed, resume] { _ = t.step(.note(callID: "a", value), at: 0) }
        #expect(t.step(.start, at: 1) == [.speak([question, result, typed, resume])])
        _ = t.step(.created, at: 3, busy: true)
        _ = t.step(.note(callID: "a", note("resolved", kind: "resolved", question: "q")), at: 4, playing: true)
        _ = t.step(.speech(true), at: 10, playing: true)
        _ = t.step(.settled(cancelled: true), at: 11)
        _ = t.step(.speech(false), at: 20)
        #expect(t.step(.tick, at: 440) == [.speak([result, resume])])
        #expect(t.step(.note(callID: "a", question), at: 441).isEmpty)
    }

    @Test func interruptedQuestionIsRetriedUnlessResolved() {
        var t = VoiceTurnTaking(callID: "a")
        let question = note("q", kind: "question", question: "approval")
        _ = t.step(.start, at: 0)
        #expect(t.step(.note(callID: "b", question), at: 1).isEmpty)
        #expect(t.step(.note(callID: "a", question), at: 2) == [.speak([question])])
        _ = t.step(.speech(true), at: 3)
        _ = t.step(.speech(false), at: 4)
        #expect(t.step(.tick, at: 424) == [.speak([question])])
        _ = t.step(.created, at: 500, busy: true)
        _ = t.step(.settled(), at: 600)
        #expect(t.step(.tick, at: 200_000).isEmpty)
        #expect(t.nextDeadline == nil)
        _ = t.step(.note(callID: "a", note("ok", kind: "resolved", question: "approval")), at: 210_000)
        #expect(t.nextDeadline == 238_000)
    }

    @Test func sustainedNoiseHoldsOnceAndNeverTakesTheFloor() {
        var t = VoiceTurnTaking(callID: "a")
        let n = note("update")
        _ = t.step(.start, at: 0)
        _ = t.step(.mic(rms: 0.03), at: 1)
        #expect(t.nextDeadline == 28_000)
        _ = t.step(.mic(rms: 0.0301), at: 2)
        #expect(t.step(.note(callID: "a", n), at: 3).isEmpty)
        for ms in 4...421 { _ = t.step(.mic(rms: 0.1), at: Double(ms)) }
        #expect(!t.userSpeaking)
        #expect(t.step(.mic(rms: 0.1), at: 422) == [.speak([n])])
        _ = t.step(.created, at: 423, busy: true)
        #expect(t.step(.mic(rms: 1), at: 424, playing: true).isEmpty)
        #expect(!t.userSpeaking)
    }

    @Test func realWorkOnlyThreeDistinctCheckInsThenNothingUntilNextRun() {
        var t = VoiceTurnTaking(callID: "a")
        _ = t.step(.start, at: 0)
        #expect(t.step(.note(callID: "a", note("w", kind: "work", run: "x")), at: 1) == [.working(true)])
        #expect(t.step(.tick, at: 100_000).isEmpty)
        let first = note("p", kind: "progress", run: "x")
        #expect(t.step(.note(callID: "a", first), at: 100_001) == [.speak([first], .progress)])
        _ = t.step(.created, at: 100_002, busy: true)
        _ = t.step(.settled(), at: 100_010)
        _ = t.step(.note(callID: "a", note("p2", kind: "progress", text: "p", run: "x")), at: 100_015)
        #expect(t.nextDeadline == nil)
        var at = 100_010.0
        for delay in [25_000.0, 45_000] {
            let update = note("progress\(delay)", kind: "progress", run: "x")
            _ = t.step(.note(callID: "a", update), at: at + 100)
            #expect(t.step(.tick, at: at + delay - 1).isEmpty)
            #expect(t.step(.tick, at: at + delay) == [.speak([update], .progress)])
            at += delay + 30
            _ = t.step(.created, at: at - 20, busy: true)
            _ = t.step(.settled(), at: at)
        }
        _ = t.step(.note(callID: "a", note("p4", kind: "progress", run: "x")), at: at + 1)
        #expect(t.step(.tick, at: at + 99_000).isEmpty)
        let reset = note("new", kind: "progress", run: "y")
        _ = t.step(.note(callID: "a", reset), at: 300_000)
        #expect(t.step(.tick, at: 312_999).isEmpty)
        #expect(t.step(.tick, at: 313_000) == [.speak([reset], .progress)])
    }

    @Test func idleCheckAndGoodbyeAreMeasuredFromDrainAndCancelledBySpeech() {
        var t = VoiceTurnTaking(callID: "a")
        _ = t.step(.start, at: 0)
        #expect(t.step(.tick, at: 27_999).isEmpty)
        #expect(t.step(.tick, at: 28_000) == [.speak([], .check)])
        _ = t.step(.created, at: 28_100, busy: true)
        _ = t.step(.settled(), at: 28_300, playing: true)
        _ = t.step(.settled(), at: 30_000)
        #expect(t.step(.tick, at: 51_999).isEmpty)
        #expect(t.step(.tick, at: 52_000) == [.speak([], .goodbye)])
        #expect(t.step(.speech(true), at: 52_001) == [.cancelIdleEnd])
        _ = t.step(.speech(false), at: 52_002)
        _ = t.step(.transcript("Dammi un attimo, per favore"), at: 52_003)
        #expect(t.step(.tick, at: 142_002).isEmpty)
        #expect(t.step(.tick, at: 142_003) == [.speak([], .check)])
    }

    @Test func requestGuardReleasesQueuedNewsAfterFiveSeconds() {
        var t = VoiceTurnTaking(callID: "a")
        _ = t.step(.start, at: 0)
        _ = t.step(.note(callID: "a", note("1")), at: 1)
        let next = note("2")
        _ = t.step(.note(callID: "a", next), at: 2)
        #expect(t.step(.tick, at: 5_000).isEmpty)
        #expect(t.step(.tick, at: 5_001) == [.speak([next])])
        _ = t.step(.stop, at: 5_002)
        #expect(t.step(.tick, at: 500_000).isEmpty)
    }

    @Test func echoWindowSimilarityMissingSpeechAndClockUncertaintyOnlyBlock() {
        let start = VoiceInstant(uptime: 0, epoch: 1_000)
        var clock = VoiceClock(sent: start, coreEpoch: 10_000, received: .init(uptime: 20, epoch: 1_020))
        #expect(clock.epoch(10) == 10_000)
        #expect(clock.uncertainty == 11)
        var evidence = VoiceSpeechEvidence()
        evidence.ended(at: 1_000)
        evidence.remember("Apro il caffè centrale", at: 1_000)
        func over(_ time: Double?, _ text: String = "Va bene") -> Bool {
            let sample = evidence.start(micOrigin: 0, audioStart: time, now: 50_000, playing: false)
            guard case .heard(_, let over, _) = evidence.heard(text, start: sample, clock: clock) else { return false }
            return over
        }
        #expect(over(nil))
        #expect(over(1_499))
        #expect(over(1_505))
        #expect(!over(1_512))
        #expect(over(1_800, "CAFFE, centrale"))
        #expect(!over(40_000, "CAFFE, centrale"))
        evidence.markBoundary(at: 2_000)
        #expect(over(2_010))
        #expect(!over(2_020))
        clock.observe(.init(uptime: 2_100, epoch: 9_000))
        #expect(over(2_500))
        let missing = VoiceClock(uncalibrated: start)
        guard case .heard(_, true, nil) = evidence.heard("sì", start: nil, clock: missing) else {
            Issue.record("Missing timing evidence granted consent"); return
        }
    }

    @Test func onlyIdleFarewellCanBeCancelledAndCommitIsOnce() {
        var f = VoiceFarewell()
        f.begin(at: 0, idle: true)
        f.cancelIdle()
        #expect(f.shouldCommit(at: 5_001, drained: true) == false)
        f.arm()
        f.begin(at: 6_000, idle: false)
        f.cancelIdle()
        f.responseDone()
        #expect(f.shouldCommit(at: 10_999, drained: false) == false)
        #expect(f.shouldCommit(at: 11_000, drained: false) == true)
        #expect(f.committed() == true)
        #expect(f.committed() == false)
    }

    @Test func subsequentMacClockJumpDoesNotRedateOrReauthorizeCapturedSpeech() {
        let initial = VoiceInstant(uptime: 0, epoch: 5_000)
        let later = VoiceInstant(uptime: 10_000, epoch: 15_000)
        var clock = VoiceClock(sent: initial, coreEpoch: 5_300, received: initial)
        clock.verify(against: .init(sent: later, coreEpoch: 15_300, received: later))
        #expect(clock.trusted)
        clock.verify(against: .init(sent: later, coreEpoch: 16_000, received: later))
        #expect(!clock.trusted)
        #expect(clock.epoch(10_000) == 15_300)
        clock.verify(against: .init(sent: later, coreEpoch: 15_300, received: later))
        #expect(!clock.trusted)
    }
}
