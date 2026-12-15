import Foundation
import Testing
@testable import Cadrega

@Suite("Sidebar run indicators")
struct RunPatternsTests {
    @Test func desktopPatterns() {
        #expect(RunPattern.all.map(\.id) == Array(1...21) + Array(23...30) + [32])
        // Weighted samples of all nine dots, evaluated by renderer/src/runPatterns.ts.
        // Several cycles cover both periodic and elapsed-time patterns.
        let reference: [Double] = [
            501.674590758, 543.659126661, 417.842447973, 410.314903419, 316.505885870,
            340.891803035, 327.655612087, 473.366535925, 384.328160160, 450.201510587,
            661.760563253, 607.046989065, 607.589900000, 577.393200411, 420.198651074,
            398.229330235, 379.485358544, 584.910386432, 668.156878414, 344.239200000,
            447.748500000, 474.258527497, 278.263521194, 366.907369572, 292.132367837,
            568.650450000, 268.492133385, 351.712661540, 633.359283153, 429.834638713,
        ]
        for (index, pattern) in RunPattern.all.enumerated() {
            var sum = 0.0
            for t in [0.0, 0.131, 0.713, 1.911, 3.17, 7.333] {
                for i in 0..<9 {
                    let dot = pattern.dot(i, elapsed: t)
                    sum += (dot.opacity + 0.07 * dot.scale) * Double(i + 1) * (1 + t)
                }
            }
            #expect(abs(sum - reference[index]) < 0.00001)
        }
    }

    @Test func dotBoundsAndBreathingScale() {
        for pattern in RunPattern.all {
            for step in 0...40 {
                for i in 0..<9 {
                    let dot = pattern.dot(i, elapsed: Double(step) * pattern.duration / 23)
                    #expect((0...1).contains(dot.opacity))
                    #expect(pattern.id == 15 ? (0.72...1.08).contains(dot.scale) : dot.scale == 1)
                }
            }
        }
        let breath = RunPattern.all.first { $0.id == 15 }!
        #expect(breath.dot(4, elapsed: 0).scale == 0.72)
        #expect(breath.dot(4, elapsed: 1.3).scale == 1.08)
    }

    @Test func stillAndReducedMotionMasks() {
        #expect((0..<9).filter { RunDotsKind.failed.stillOpacity(at: $0) == 0.95 } == [0, 2, 4, 6, 8])
        #expect((0..<9).filter { RunDotsKind.done.stillOpacity(at: $0) == 0.42 } == [3, 4, 5])
        #expect((0..<9).allSatisfy { RunDotsKind.stopped.stillOpacity(at: $0) == 0.26 })
        #expect((0..<9).map { RunDot.reducedMotion($0).opacity } == [0.6, 0.6, 0.6, 0.6, 0, 0.6, 0.6, 0.6, 0.6])
    }

    @MainActor @Test func slotsSurviveScrollingAndReleaseAtRunEnd() throws {
        func key(_ i: Int, run: String?, mac: String = "pro") throws -> RunSlotKey {
            let raw: JSONValue = ["id": .string("chat-\(i)"), "provider": "codex", "updatedAt": 1000, "state": "running", "runId": run.map(JSONValue.string) ?? .null]
            return RunSlotKey(computerID: mac, chat: try raw.decode(Conversation.self))
        }
        let slots = RunSlots()
        let keys = try (0..<30).map { try key($0, run: "run-\($0)") }
        let picks = keys.map { slots.runSlot($0) }
        #expect(Set(picks.map(\.pattern.id)).count == 30)
        #expect(keys.map { slots.runSlot($0) } == picks)
        let overflow = try key(30, run: nil, mac: "mini")
        let sameIDOnPro = try key(30, run: nil)
        #expect(overflow != sameIDOnPro)
        #expect(overflow.fallbackID == "chat-30")
        let extra = slots.runSlot(overflow)
        #expect(picks.contains { $0.pattern == extra.pattern })
        slots.keepRunSlots(Set(keys.dropFirst()))
        #expect(slots.assigned.count == 29)
        #expect(slots.runSlot(sameIDOnPro).pattern == picks[0].pattern)
        #expect(slots.runSlot(keys[1]) == picks[1])
        slots.keepRunSlots([])
        #expect(slots.assigned.isEmpty)
    }
}
