import Foundation

// Orchestra's mark, as the desktop draws it (apps/renderer/src/OrchestraMark.tsx): a ring that is a
// squircle at rest and, at each beat, breathes into a circle and back while it turns half a turn.
// One beat lasts 3 s: the turn in its first 1.5 s (a spring past its end and back), the breath in
// its first 1.6 s, then rest. Pure: the view only draws what `at` answers.

public enum OrchestraBeat {
    public static let squircle = "M12 3c7.2 0 9 1.8 9 9s-1.8 9-9 9-9-1.8-9-9 1.8-9 9-9"
    public static let circle = "M12 3c4.97 0 9 4.03 9 9s-4.03 9-9 9-9-4.03-9-9 4.03-9 9-9"
    public static let beatMs = 3000.0
    public static let turnMs = 1500.0
    public static let breathMs = 1600.0
    /// How long a beat moves: past it the mark is at rest until the next.
    public static let motionMs = max(turnMs, breathMs)

    /// A cubic Bézier easing as CSS has it: the curve's y where its x is `t`.
    public static func bezier(_ x1: Double, _ y1: Double, _ x2: Double, _ y2: Double) -> @Sendable (Double) -> Double {
        let at: @Sendable (Double, Double, Double) -> Double = { a, b, s in 3 * a * s * (1 - s) * (1 - s) + 3 * b * s * s * (1 - s) + s * s * s }
        return { t in
            if t <= 0 { return 0 }
            if t >= 1 { return 1 }
            var lo = 0.0, hi = 1.0
            for _ in 0..<24 {
                let mid = (lo + hi) / 2
                if at(x1, x2, mid) < t { lo = mid } else { hi = mid }
            }
            return at(y1, y2, (lo + hi) / 2)
        }
    }

    /// The turn's spring past its end and back, and the breath's ease.
    public static let overshoot = bezier(0.34, 1.56, 0.64, 1)
    public static let ease = bezier(0.42, 0, 0.58, 1)

    /// The mark `ms` into a beat that turns by `turn` degrees: how far it has breathed into the
    /// circle (0 to 1 and back) and how far it has turned.
    public static func at(_ ms: Double, turn: Double) -> (k: Double, angle: Double) {
        let q = ms / breathMs
        let k = q >= 1 || q <= 0 ? 0 : q < 0.5 ? ease(q * 2) : 1 - ease((q - 0.5) * 2)
        let angle = ms >= turnMs || ms <= 0 ? 0 : turn * overshoot(ms / turnMs)
        return (k, angle)
    }

    /// The two numbers the ring is drawn from, `k` of the way from the squircle (0) to the circle (1).
    public static func ringControls(_ k: Double) -> (a: Double, b: Double) {
        let round = { (v: Double) in (v * 1000).rounded() / 1000 }
        return (round(7.2 + (4.97 - 7.2) * k), round(1.8 + (4.03 - 1.8) * k))
    }

    /// The ring as an SVG path on the 24 grid.
    public static func ringPath(_ k: Double) -> String {
        let (a, b) = ringControls(k)
        let n = { (v: Double) -> String in v.rounded() == v ? String(Int(v)) : String(v) }
        return "M12 3c\(n(a)) 0 9 \(n(b)) 9 9s-\(n(b)) 9-9 9-9-\(n(b))-9-9 \(n(b))-9 9-9"
    }

    /// Which way a beat turns: the desktop tosses a coin; here the beat's number decides, so a mark
    /// redrawn mid-beat keeps its way.
    public static func turn(beat: Int, seed: Int = 0) -> Double {
        var x = UInt64(truncatingIfNeeded: beat &* 31 &+ seed) &* 0x9E37_79B9_7F4A_7C15
        x ^= x >> 29
        return x & 1 == 0 ? 180 : -180
    }

    /// The mark at a moment of a chain of beats that began at `start` (seconds): which beat, and
    /// whether it is moving (false in the rest that ends each beat).
    public static func phase(now: TimeInterval, start: TimeInterval, seed: Int = 0) -> (k: Double, angle: Double, moving: Bool) {
        let elapsed = max(0, (now - start) * 1000)
        let beat = Int((elapsed / beatMs).rounded(.down))
        let ms = elapsed - Double(beat) * beatMs
        guard ms < motionMs else { return (0, 0, false) }
        let (k, angle) = at(ms, turn: turn(beat: beat, seed: seed))
        return (k, angle, true)
    }
}
