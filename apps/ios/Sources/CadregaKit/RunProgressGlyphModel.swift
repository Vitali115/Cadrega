import Foundation

// Cadrega's run glyph, as the desktop computes it (apps/renderer/src/runProgressGlyphModel.ts):
// block glyphs from ❘ to ▟ drawn one frame at a time, each run with its own schedule of six scale
// variants (one run in twenty plays the classic 120 ms cycle instead). Pure: the same run key gives
// the same schedule here and on the Mac.

public enum RunProgressGlyph {
    public static let glyphs: [String] = ["❘", "❙", "❚", "▖", "▗", "▘", "▙", "▚", "▛", "▜", "▝", "▞", "▟"]
    /// What stands still: a run at rest, or Reduce Motion.
    public static let rest = "▚"
    public static let classicChance = 0.05
    public static let classicFrameMs = 120.0
    public static let minSegmentMs = 2.0 * 60 * 1_000
    public static let maxSegmentMs = 4.0 * 60 * 1_000
    static let weights: [Double] = [0.55, 0.62, 0.72, 0.6, 0.63, 0.63, 0.88, 0.8, 0.92, 0.9, 0.62, 0.84, 1]

    public enum Ease: Sendable { case linear, sine, cubic }

    public enum Scale: Sendable, Equatable {
        case progressive(from: Double, to: Double, ease: Ease?)
        case opticalWeight
    }

    public enum Mode: String, Sendable { case classic, mixed }

    /// A variant of the mixed mode, in the desktop's order.
    public enum Variant: String, CaseIterable, Sendable {
        case progressive
        case opticalWeight = "optical-weight"
        case inverted
        case progressiveYoyo = "progressive-yoyo"
        case opticalWeightYoyo = "optical-weight-yoyo"
        case cubic

        public var cycleMs: Double {
            switch self {
            case .progressiveYoyo, .opticalWeightYoyo: 4_200
            default: 2_600
            }
        }

        public var ease: Ease {
            switch self {
            case .opticalWeight, .progressiveYoyo: .sine
            case .opticalWeightYoyo: .cubic
            default: .linear
            }
        }

        public var yoyo: Bool { self == .progressiveYoyo || self == .opticalWeightYoyo }

        public var scale: Scale {
            switch self {
            case .progressive: .progressive(from: 0.62, to: 1.3, ease: nil)
            case .opticalWeight, .opticalWeightYoyo: .opticalWeight
            case .inverted: .progressive(from: 1.3, to: 0.62, ease: nil)
            case .progressiveYoyo: .progressive(from: 0.75, to: 1.25, ease: nil)
            case .cubic: .progressive(from: 0.62, to: 1.3, ease: .cubic)
            }
        }
    }

    /// A stretch of a run played in one variant: whole cycles, two to four minutes.
    public struct Segment: Equatable, Sendable {
        public var index: Int
        public var variant: Variant
        public var cycleCount: Int
        public var startMs: Double
        public var endMs: Double
        public var durationMs: Double { endMs - startMs }
    }

    public struct Frame: Equatable, Sendable {
        public var glyph: String
        public var glyphIndex: Int
        public var scale: Double
    }

    // MARK: Seeds

    /// FNV-1a over the key's UTF-16 units, as the desktop hashes it.
    static func hash(_ value: String) -> UInt32 {
        var hash: UInt32 = 0x811c_9dc5
        for unit in value.utf16 {
            hash ^= UInt32(unit)
            hash = hash &* 0x0100_0193
        }
        return hash
    }

    /// The desktop's seeded generator (mulberry32): numbers in 0..<1.
    struct Random {
        var state: UInt32
        mutating func next() -> Double {
            state = state &+ 0x6d2b_79f5
            var value = state
            value = (value ^ (value >> 15)) &* (value | 1)
            value ^= value &+ ((value ^ (value >> 7)) &* (value | 61))
            return Double(value ^ (value >> 14)) / 4_294_967_296
        }
    }

    static func easing(_ ease: Ease, _ progress: Double) -> Double {
        switch ease {
        case .linear: return progress
        case .sine: return -(cos(Double.pi * progress) - 1) / 2
        case .cubic: return progress < 0.5 ? 4 * progress * progress * progress : 1 - pow(-2 * progress + 2, 3) / 2
        }
    }

    static func elapsed(_ ms: Double) -> Double { ms.isFinite ? max(0, ms) : 0 }

    // MARK: Schedule

    /// The key a run's schedule is drawn from: its id, else when it began.
    public static func runKey(runID: String?, startedAt: Double?) -> String {
        if let id = runID?.trimmingCharacters(in: .whitespacesAndNewlines), !id.isEmpty { return id }
        guard let startedAt else { return "started:unknown" }
        // As JavaScript writes a number: whole milliseconds without a fraction.
        return startedAt.rounded() == startedAt && abs(startedAt) < 1e15 ? "started:\(Int64(startedAt))" : "started:\(startedAt)"
    }

    /// One run in twenty plays the classic cycle.
    public static func mode(_ runKey: String) -> Mode {
        Double(hash("mode:\(runKey)")) / 4_294_967_296 < classicChance ? .classic : .mixed
    }

    /// The segment a mixed run is in at a moment: never the same variant twice in a row.
    public static func segment(_ runKey: String, at elapsedMs: Double) -> Segment {
        let target = elapsed(elapsedMs)
        var random = Random(state: hash("schedule:\(runKey)"))
        let variants = Variant.allCases
        var start = 0.0
        var previous = -1
        var index = 0
        while true {
            let available = variants.count - (previous >= 0 ? 1 : 0)
            let pick = min(available - 1, Int((random.next() * Double(available)).rounded(.down)))
            let variantIndex = previous >= 0 && pick >= previous ? pick + 1 : pick
            let variant = variants.indices.contains(variantIndex) ? variants[variantIndex] : variants[0]
            let minimum = Int((minSegmentMs / variant.cycleMs).rounded(.up))
            let maximum = Int((maxSegmentMs / variant.cycleMs).rounded(.down))
            let count = minimum + min(maximum - minimum, Int((random.next() * Double(maximum - minimum + 1)).rounded(.down)))
            let end = start + Double(count) * variant.cycleMs
            if target < end { return Segment(index: index, variant: variant, cycleCount: count, startMs: start, endMs: end) }
            start = end
            previous = variantIndex
            index += 1
        }
    }

    // MARK: Frames

    /// The classic cycle: one glyph every 120 ms, at its own size.
    public static func classicFrame(at elapsedMs: Double) -> Frame {
        let index = Int((elapsed(elapsedMs) / classicFrameMs).rounded(.down)) % glyphs.count
        return Frame(glyph: glyphs[index], glyphIndex: index, scale: 1)
    }

    /// A mixed variant's frame, `elapsedMs` into its segment.
    public static func frame(_ variant: Variant, at elapsedMs: Double) -> Frame {
        let last = Double(glyphs.count - 1)
        let cycle = variant.cycleMs
        let raw = elapsed(elapsedMs).truncatingRemainder(dividingBy: cycle) / cycle
        let directional = variant.yoyo ? (raw < 0.5 ? raw * 2 : 2 - raw * 2) : raw
        let position = min(last, max(0, easing(variant.ease, directional) * last))
        // JavaScript's Math.round: halves go up.
        let index = Int((position + 0.5).rounded(.down))
        let progress = position / last
        let scale: Double
        switch variant.scale {
        case .opticalWeight:
            scale = 0.55 + 0.75 * weights[index]
        case .progressive(let from, let to, let ease):
            scale = from + (to - from) * (ease.map { easing($0, progress) } ?? progress)
        }
        return Frame(glyph: glyphs[index], glyphIndex: index, scale: scale)
    }

    /// What a run shows `elapsedMs` after it began: its mode, its segment, its frame.
    public static func frame(runKey: String, at elapsedMs: Double) -> Frame {
        let ms = elapsed(elapsedMs)
        guard mode(runKey) == .mixed else { return classicFrame(at: ms) }
        let segment = segment(runKey, at: ms)
        return frame(segment.variant, at: ms - segment.startMs)
    }

    /// A run at rest, or under Reduce Motion.
    public static let restFrame = Frame(glyph: rest, glyphIndex: 7, scale: 1)
}
