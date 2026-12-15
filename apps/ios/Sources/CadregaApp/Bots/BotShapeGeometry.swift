import SwiftUI

// The Bot Cubo, ported one to one from the desktop's `crates/bot-cubo` (itself the twin of
// `apps/renderer/src/bots/cubo`): one soft cube for every Bot, seen three quarters on, its three
// visible faces shaded in OKLab, and one of three faces of eyes. Clock-free: a pose is a function
// of the clip, its clock and the Bot's life clock (seconds). Nothing here allocates per frame:
// poses, projections and decorations live in fixed-size storage.

// MARK: - Faces

/// The Bot Cubo's three faces (`volto`): every shape a Bot has stored, today's picker's or one of
/// the 33 silhouettes before it, has one (`Face::of`, `voltoOf`).
enum BotFaceStyle: String, CaseIterable, Sendable {
    /// Two upright pills: every shape not named below.
    case pillole
    /// Two rounded rectangles.
    case rettangoli
    /// A `>` prompt and a `_` cursor.
    case terminale

    init(shape: String) {
        switch shape.trimmingCharacters(in: .whitespaces) {
        case "codex", "capsule", "wedge": self = .terminale
        case "claude-code", "tablet", "square", "house", "hex", "cylinder": self = .rettangoli
        default: self = .pillole
        }
    }

    /// The eyes' gap from the middle, their width and their height on the front face (body units).
    var style: (gap: Double, w: Double, h: Double) {
        switch self {
        case .pillole: (0.3, 0.26 * 1.16, 0.6 * 1.16)
        case .terminale: (0.32, 0.26 * 1.16, 0.6 * 1.16)
        case .rettangoli: (0.3 * 1.12, 0.26 * 1.16 * 1.08, 0.6 * 1.16 * 0.86)
        }
    }

    /// The two eye strokes, upright, `tall` and `wide` times their size.
    func eyes(_ tall: Double, _ wide: Double) -> BotCubo.Pair<BotCubo.Stroke> {
        let (gap, w0, h) = style
        let w = w0 * wide
        let hh = max(h * tall - w, 0) / 2
        func eye(_ x: Double) -> BotCubo.Stroke {
            BotCubo.Stroke(BotCubo.V(x, 0.07 + hh), BotCubo.V(x, 0.07), BotCubo.V(x, 0.07 - hh), w: w)
        }
        return BotCubo.Pair(eye(-gap), eye(gap))
    }
}

// MARK: - Palette

/// A Bot's colours: the desktop palette (`faces.json`, `palette.ts`), and the Bot Cubo's paths at
/// rest for the places that draw it in Core Graphics.
enum AvatarGeometry {
    /// The 33 shapes a Bot may have stored, in the desktop's order: each now only picks a face.
    static let shapes: [String] = [
        "blob", "pebble", "bean", "egg", "squircle", "tablet", "capsule", "cylinder", "hex", "gem", "crystal",
        "wedge", "shield", "dome", "arch", "cloud", "teardrop", "leaf", "square", "sparkle", "clover", "flower",
        "heart", "house", "star", "pumpkin", "claude-code", "codex", "spark", "nova", "squint", "doze", "orbital-pebble",
    ]

    /// Each hue's ink on the light and on the dark theme.
    static let palette: [String: (light: UInt32, dark: UInt32)] = [
        "black": (0x233039, 0xdce6ea),
        "brown": (0x8f654b, 0xbb9475),
        "red": (0xbc4754, 0xe27179),
        "orange": (0xbd6132, 0xe9915e),
        "yellow": (0xa07c20, 0xe6bf60),
        "green": (0x398162, 0x72b18c),
        "cyan": (0x25868c, 0x67bcc5),
        "blue": (0x397ba9, 0x75acd2),
        "violet": (0x795da2, 0xae91d6),
        "magenta": (0xac537e, 0xd18cad),
        "gray": (0x727d83, 0xacb6bd),
    ]

    /// The body's ink as 0xRRGGBB.
    static func rgb(shape: String, color: String, dark: Bool) -> UInt32 {
        let pair = palette[UserBubbleTint.hue(shape: shape, color: color)] ?? (0x397ba9, 0x75acd2)
        return dark ? pair.dark : pair.light
    }

    static func ink(shape: String, color: String, dark: Bool) -> Color {
        BotCubo.color(rgb(shape: shape, color: color, dark: dark))
    }

    /// How a Bot is painted: its ink, the theme, and whether its eyes are pale (black's, on light).
    static func look(shape: String, color: String, dark: Bool) -> BotCubo.Look {
        BotCubo.Look(ink: rgb(shape: shape, color: color, dark: dark), dark: dark,
                     pale: UserBubbleTint.hue(shape: shape, color: color) == "black")
    }

    /// The Bot Cubo's silhouette at rest on the old 32-point grid (y down).
    static func body(_ shape: String = "") -> CGPath {
        BotCubo.restPath(in: CGRect(x: 0, y: 0, width: 32, height: 32)) { BotCubo.outline(BotCubo.restProjection) }
    }

    /// Its eyes at rest on the same grid, as filled shapes.
    static func eyes(_ shape: String = "") -> CGPath {
        let face = BotFaceStyle(shape: shape)
        return BotCubo.restPath(in: CGRect(x: 0, y: 0, width: 32, height: 32)) {
            BotCubo.eyeShapes(BotCubo.Pose.rest(face), face, px: 32 / (2 * BotCubo.stillHalf))
        }
    }
}

// MARK: - The engine

enum BotCubo {
    typealias V = SIMD2<Double>

    /// How much the cube looks at whoever watches: 0 three quarters on, 1 straight on (`FACING`).
    static let facing = 0.35
    /// A moving Bot is drawn on a stage half as large again around its box (`LIVE_SCALE`).
    static let liveScale: CGFloat = 1.5
    /// The time a Bot takes to go back to its still (`RETURN`).
    static let returnTime = 0.5

    /// Half the still's side in body units: the body at rest with 4% of air around it (`frame_svg`).
    static let stillHalf: Double = {
        let e = extent(facing)
        return max(e.x, e.y) * 1.04
    }()

    /// Points per body unit for a box of `size` points.
    static func pointsPerUnit(_ size: CGFloat) -> CGFloat { size / CGFloat(2 * stillHalf) }

    /// The projection at rest: one for every face (the eyes are drawn over it).
    static let restProjection = project(Pose.rest(.pillole), facing: facing)
    /// The small cubes some clips throw around, seen three quarters on (`BLOCK`).
    static let blockProjection = project(Pose.rest(.pillole), facing: 0)

    static func color(_ rgb: UInt32) -> Color {
        Color(.sRGB, red: Double(rgb >> 16 & 255) / 255, green: Double(rgb >> 8 & 255) / 255, blue: Double(rgb & 255) / 255)
    }

    /// Two of something, one per eye.
    struct Pair<T: Equatable & Sendable>: Equatable, Sendable {
        var a: T
        var b: T
        init(_ a: T, _ b: T) {
            self.a = a
            self.b = b
        }
        subscript(i: Int) -> T {
            get { i == 0 ? a : b }
            set { if i == 0 { a = newValue } else { b = newValue } }
        }
        func map(_ f: (T) -> T) -> Pair { Pair(f(a), f(b)) }
    }

    /// An eye as a bent stroke of three points with its width (front-face units, y up).
    struct Stroke: Equatable, Sendable {
        var p0: V
        var p1: V
        var p2: V
        var w: Double

        init(_ p0: V, _ p1: V, _ p2: V, w: Double) {
            self.p0 = p0
            self.p1 = p1
            self.p2 = p2
            self.w = w
        }

        func map(_ f: (V) -> V) -> Stroke { Stroke(f(p0), f(p1), f(p2), w: w) }

        func blend(_ b: Stroke, _ k: Double) -> Stroke {
            func mix(_ x: V, _ y: V) -> V { V(lerp(x.x, y.x, k), lerp(x.y, y.y, k)) }
            return Stroke(mix(p0, b.p0), mix(p1, b.p1), mix(p2, b.p2), w: lerp(w, b.w, k))
        }

        func scaled(_ k: Double, _ tall: Double, _ wide: Double) -> Stroke {
            let cx = (p0.x + p2.x) / 2
            let cy = (p0.y + p2.y) / 2
            var s = map { V(cx + (($0.x - cx) * k) * wide, cy + (($0.y - cy) * k) * tall) }
            s.w = w * k * wide
            return s
        }

        func moved(_ dx: Double, _ dy: Double) -> Stroke { map { V($0.x + dx, $0.y + dy) } }
    }

    /// What an eye shows besides its stroke: nothing (the pill), a line, nothing at all, a block.
    enum Sign: Equatable, Sendable {
        case capsule
        /// A drawn line, or an empty sign (the cursor off) when nil.
        case lines(Stroke?)
        case rect(x: Double, y: Double, hw: Double, hh: Double, rx: Double)

        static let empty = Sign.lines(nil)
        static func line(_ s: Stroke) -> Sign { .lines(s) }
        static func block(_ y: Double, _ hw: Double, _ hh: Double, _ rx: Double) -> Sign {
            .rect(x: 0, y: y, hw: hw, hh: hh, rx: rx)
        }
    }

    /// A thing a clip throws around the body: a small cube or a flat chip.
    struct Decor: Equatable, Sendable {
        var block: Bool
        var x: Double
        var y: Double
        var size: Double
        var sx: Double
        var sy: Double
        var rot: Double
        var alpha: Double
        var light: Bool

        static let none = Decor(block: false, x: 0, y: 0, size: 0, sx: 1, sy: 1, rot: 0, alpha: 0, light: false)
    }

    /// Up to sixteen decorations, without allocating.
    struct DecorList: Equatable, Sendable {
        static let capacity = 16
        private var items = InlineArray<16, Decor>(repeating: .none)
        private(set) var count = 0

        mutating func append(_ d: Decor) {
            guard count < Self.capacity else { return }
            items[count] = d
            count += 1
        }

        mutating func append(contentsOf other: DecorList) {
            for i in 0..<other.count { append(other[i]) }
        }

        subscript(i: Int) -> Decor {
            get { items[i] }
            set { items[i] = newValue }
        }

        static func == (l: DecorList, r: DecorList) -> Bool {
            guard l.count == r.count else { return false }
            for i in 0..<l.count where l[i] != r[i] { return false }
            return true
        }
    }

    /// A frame of a Bot. Rotations in degrees; translation and gaze in body units (x right, y up).
    /// The undeformed cube has half extents of one on each axis.
    struct Pose: Equatable, Sendable {
        var yaw = 0.0
        var pitch = 0.0
        var roll = 0.0
        var turnX = 0.0
        var turnY = 0.0
        var x = 0.0
        var y = 0.0
        var sx = 1.0
        var sy = 1.0
        var scale = 1.0
        var half = SIMD3<Double>(1, 1, 1)
        var rk = 1.0
        var gu = 0.0
        var gv = 0.0
        var lids = V(0, 0)
        var eyeAlpha = 1.0
        var eyes: Pair<Stroke>
        var signs: Pair<Sign>
        var decor = DecorList()

        static func rest(_ face: BotFaceStyle) -> Pose {
            let signs: Pair<Sign> = switch face {
            case .pillole: Pair(.capsule, .capsule)
            case .rettangoli: Pair(.block(0, 0.56, 0.44, 0.32), .block(0, 0.56, 0.44, 0.32))
            case .terminale: Pair(.line(BotCubo.prompt), .line(BotCubo.cursor))
            }
            return Pose(eyes: face.eyes(1, 1), signs: signs)
        }

        mutating func both(_ lid: Double) { lids = V(max(lids.x, lid), max(lids.y, lid)) }

        mutating func squash(_ k: Double) {
            sy -= k
            sx += k * 0.55
        }

        mutating func scaleEyes(_ k: Double, _ tall: Double, _ wide: Double) {
            eyes = eyes.map { $0.scaled(k, tall, wide) }
        }

        mutating func follow(_ k: Double) {
            yaw += gu * 42 * k
            pitch += gv * 48 * k
        }

        /// From `a` to `b` at `k`: numbers mix, signs change half way, decorations fade across.
        static func blend(_ a: Pose, _ b0: Pose, _ k: Double) -> Pose {
            var b = b0
            b.yaw = lerp(a.yaw, b.yaw, k)
            b.pitch = lerp(a.pitch, b.pitch, k)
            b.roll = lerp(a.roll, b.roll, k)
            b.x = lerp(a.x, b.x, k)
            b.y = lerp(a.y, b.y, k)
            b.sx = lerp(a.sx, b.sx, k)
            b.sy = lerp(a.sy, b.sy, k)
            b.scale = lerp(a.scale, b.scale, k)
            b.rk = lerp(a.rk, b.rk, k)
            b.gu = lerp(a.gu, b.gu, k)
            b.gv = lerp(a.gv, b.gv, k)
            b.eyeAlpha = lerp(a.eyeAlpha, b.eyeAlpha, k)
            func nearest(_ x: Double) -> Double { x - 90 * (x / 90 + 0.5).rounded(.down) }
            b.turnX = lerp(nearest(a.turnX), b.turnX, k)
            b.turnY = lerp(nearest(a.turnY), b.turnY, k)
            for i in 0..<3 { b.half[i] = lerp(a.half[i], b.half[i], k) }
            for i in 0..<2 {
                b.lids[i] = lerp(a.lids[i], b.lids[i], k)
                b.eyes[i] = a.eyes[i].blend(b.eyes[i], k)
            }
            if k < 0.5 { b.signs = a.signs }
            var decor = a.decor
            for i in 0..<decor.count {
                if decor[i].block {
                    decor[i].x *= 1 - k
                    decor[i].y *= 1 - k
                    decor[i].size *= 1 - k
                } else {
                    decor[i].alpha *= 1 - k
                }
            }
            var mine = b.decor
            for i in 0..<mine.count { mine[i].alpha *= k }
            decor.append(contentsOf: mine)
            b.decor = decor
            return b
        }
    }

    /// The terminal's prompt and cursor (front-face units relative to the eye, times its height).
    static let prompt = Stroke(V(-0.15, 0.31), V(0.15, 0.05), V(-0.15, -0.21), w: 0.78)
    static let cursor = Stroke(V(-0.19, -0.3), V(0, -0.3), V(0.19, -0.3), w: 0.78)

    /// The states a Bot's engine plays (`StatoBot`), in the desktop's order.
    enum State: Int, CaseIterable, Sendable {
        case idle, waiting, streaming, thinking, orbit, running, reading, coding, searching, progress, working, sending, receiving, done, failed

        /// The state an avatar's word names; asleep and unread are at rest, any other word is work.
        init(_ name: String) {
            switch name {
            case "", "idle", "sleeping", "unread": self = .idle
            case "waiting": self = .waiting
            case "streaming": self = .streaming
            case "thinking": self = .thinking
            case "orbit": self = .orbit
            case "running": self = .running
            case "reading": self = .reading
            case "coding": self = .coding
            case "searching": self = .searching
            case "progress": self = .progress
            case "sending": self = .sending
            case "receiving": self = .receiving
            case "done": self = .done
            case "failed": self = .failed
            default: self = .working
            }
        }

        /// Clips cycled on successive entries to this state.
        var variants: UInt32 {
            switch self {
            case .idle, .progress: 2
            case .done: 4
            case .failed: 3
            default: 1
            }
        }

        /// How long a clip lasts before the Bot goes back to idle on its own.
        func duration(_ v: UInt32) -> Double? {
            switch (self, v) {
            case (.done, 3): 2.2
            case (.done, _): 2.1
            case (.sending, _): 1.6
            case (.receiving, _): 1.2
            case (.failed, 1): 4.4
            case (.failed, 2): 5
            default: nil
            }
        }

        /// The time taken to blend into this state from the frame before.
        var blend: Double {
            switch self {
            case .waiting: 0.45
            case .thinking: 0.5
            case .failed: 0.12
            case .progress: 0.4
            default: 0.32
            }
        }

        /// Whether entering this state blinks.
        var blinkIn: Bool {
            switch self {
            case .working, .done, .failed, .sending, .receiving: false
            default: true
            }
        }
    }

    /// A stable seed from an id (the Bot's chat): blink times and variants differ from one Bot to another.
    static func seed(of id: String) -> UInt32 {
        if id.isEmpty { return 11 }
        var h: UInt32 = 2166136261
        for unit in id.utf16 { h = (h ^ UInt32(unit)) &* 16777619 }
        return h % 9973 + 1
    }

    /// Times of a seeded recurring event (blinks, thoughts, gestures), repeating every `period`.
    struct Schedule: Equatable, Sendable {
        let times: [Double]
        let period: Double

        init(_ seed: UInt32, _ minimum: Double, _ maximum: Double, _ period: Double) {
            var s = seed
            func next() -> Double {
                s = s &+ 0x6d2b79f5
                var t = (s ^ (s >> 15)) &* (s | 1)
                t ^= t &+ ((t ^ (t >> 7)) &* (t | 61))
                return Double(t ^ (t >> 14)) / 4294967296
            }
            var times: [Double] = []
            var t = minimum * next()
            while t < period {
                times.append(t)
                t += lerp(minimum, maximum, next())
            }
            self.times = times
            self.period = period
        }

        /// The last event at or before `t`, its time and the next one's.
        func last(_ t: Double) -> (i: Int32, at: Double, next: Double)? {
            guard let first = times.first, t >= first else { return nil }
            let lap = int32((t / period).rounded(.down))
            let n = Int32(times.count)
            let local = t - Double(lap) * period
            var lo = 0, hi = times.count
            while lo < hi {
                let mid = (lo + hi) / 2
                if times[mid] <= local { lo = mid + 1 } else { hi = mid }
            }
            let i = lap &* n &+ Int32(lo) &- 1
            func at(_ i: Int32) -> Double {
                let q = i >= 0 ? i / n : (i - n + 1) / n
                return Double(q) * period + times[Int(i - q * n)]
            }
            return (i, at(i), at(i &+ 1))
        }
    }

    /// A Bot's character: its face and the seeded schedules every clip shares.
    struct Persona: Sendable {
        let face: BotFaceStyle
        let seed: UInt32
        let blinks: Schedule
        let thoughts: Schedule
        let calls: Schedule
        let gestures: Pair<Schedule>

        init(face: BotFaceStyle, seed: UInt32) {
            self.face = face
            self.seed = seed
            blinks = Schedule(seed, 2.3, 5.4, 600)
            thoughts = Schedule(seed &+ 701, 4.2, 7.5, 900)
            calls = Schedule(seed &+ 701, 10, 16, 600)
            gestures = Pair(Schedule(seed &+ 101, 2.8, 5.6, 600), Schedule(seed &+ 211, 1.9, 3.8, 600))
        }
    }

    /// How a Bot is painted.
    struct Look: Equatable, Sendable {
        var ink: UInt32
        var dark: Bool
        var pale: Bool

        /// The eyes' paint on the light theme; nil on the dark one, where they are holes.
        var eye: UInt32? { dark ? nil : pale ? 0xf2f2f2 : 0x111111 }
        func tone(_ shade: Double) -> UInt32 { BotCubo.faceTone(ink, shade) }
    }
}

// MARK: Easing and noise

@inline(__always) private func lerp(_ a: Double, _ b: Double, _ k: Double) -> Double { a + (b - a) * k }
@inline(__always) private func unit(_ v: Double) -> Double { min(max(v, 0), 1) }
@inline(__always) private func p2(_ x: Double) -> Double { x * x }
@inline(__always) private func p3(_ x: Double) -> Double { x * (x * x) }
private let tau = 2 * Double.pi

private func smooth(_ a: Double, _ b: Double, _ v: Double) -> Double {
    let k = unit((v - a) / (b - a))
    return k * k * (3 - 2 * k)
}

private func window(_ t: Double, _ a: Double, _ b: Double, _ c: Double, _ d: Double) -> Double {
    smooth(a, b, t) * (1 - smooth(c, d, t))
}

private func cubic(_ k0: Double) -> Double {
    let k = unit(k0)
    return k < 0.5 ? 4 * k * k * k : 1 - p3(-2 * k + 2) / 2
}

private func out(_ k: Double) -> Double { 1 - p3(1 - unit(k)) }
private func sine(_ k: Double) -> Double { (1 - cos(Double.pi * unit(k))) / 2 }

private func back(_ k: Double) -> Double {
    let x = unit(k) - 1
    return 1 + 2.6 * p3(x) + 1.6 * p2(x)
}

private func damp(_ t: Double, _ a: Double, _ d: Double, _ f: Double) -> Double {
    t < 0 ? 0 : a * exp(-d * t) * cos(f * t)
}

private func pulse(_ t: Double, _ a: Double, _ w: Double) -> Double { exp(-p2((t - a) / w)) }

private func blink(_ t: Double) -> Double {
    if !(0...0.24).contains(t) { return 0 }
    if t < 0.065 { return p3(t / 0.065) }
    if t < 0.1 { return 1 }
    return 1 - out((t - 0.1) / 0.14)
}

private func bell(_ t: Double, _ at: Double, _ d: Double) -> Double {
    t < at || t > at + d ? 0 : sin(Double.pi * (t - at) / d)
}

/// Degrees to radians as Rust's `to_radians` does it.
@inline(__always) private func radians(_ degrees: Double) -> Double { degrees * (Double.pi / 180) }

/// A float to `Int32`, saturating like Rust's `as`.
@inline(__always) private func int32(_ x: Double) -> Int32 {
    if x.isNaN { return 0 }
    if x >= 2147483647 { return .max }
    if x <= -2147483648 { return .min }
    return Int32(x)
}

private func hash(_ i: Int32, _ seed: UInt32) -> Double {
    var h = ((UInt32(bitPattern: i) ^ 0x9e3779b9) &* 0x85ebca6b) ^ (seed &* 0xc2b2ae35)
    h = (h ^ (h >> 13)) &* 0x27d4eb2f
    return Double(h ^ (h >> 16)) / 4294967296
}

private func noise(_ t: Double, _ seed: UInt32) -> Double {
    let f = t.rounded(.down)
    let i = int32(f)
    return lerp(hash(i, seed), hash(i &+ 1, seed), sine(t - f)) * 2 - 1
}

/// The truncated remainder (Rust's `%` on floats).
private func rem(_ a: Double, _ b: Double) -> Double { a.truncatingRemainder(dividingBy: b) }

// MARK: Clips

private typealias Stroke = BotCubo.Stroke
private typealias Sign = BotCubo.Sign
private typealias Pose = BotCubo.Pose
private typealias V = BotCubo.V

private func arrow(_ x: Double) -> Stroke {
    Stroke(V(x - 0.14 * 1.04, 0.31), V(x + 0.14 * 1.04, 0.05), V(x - 0.14 * 1.04, -0.21), w: 0.78)
}

private func bar(_ x: Double, _ y: Double, _ w: Double) -> Stroke { Stroke(V(-x, y), V(0, y), V(x, y), w: w) }

private func chip(_ x: Double, _ y: Double, _ size: Double, _ rot: Double, _ alpha: Double, _ light: Bool) -> BotCubo.Decor {
    BotCubo.Decor(block: false, x: x, y: y, size: size, sx: 1, sy: 1, rot: rot, alpha: alpha, light: light)
}

extension BotCubo.Persona {
    /// The base life every clip starts from: blinks, saccades, a drifting head and breathing.
    fileprivate func life(_ time: Double) -> Pose {
        var p = Pose.rest(face)
        if let event = blinks.last(time) {
            let t = time - event.at
            let second = hash(event.i, seed &+ 3) < 0.18 ? blink(t - 0.27) : 0
            p.both(max(blink(t), second))
        }
        let i = int32((time / 0.55).rounded(.down))
        let k = out((time - Double(i) * 0.55) / 0.05)
        func saccade(_ salt: UInt32, _ amp: Double) -> Double {
            (lerp(hash(i &- 1, seed &+ salt), hash(i, seed &+ salt), k) * 2 - 1) * amp
        }
        p.gu = saccade(31, 0.012)
        p.gv = saccade(32, 0.009)
        p.yaw = 2 * noise(time * 0.17, seed)
        p.pitch = 1.5 * noise(time * 0.13, seed &+ 1)
        p.roll = 1.1 * noise(time * 0.11, seed &+ 2)
        let b = sin(tau * time / 3.4)
        p.y = 0.012 * b
        p.sx -= 0.006 * b
        p.sy += 0.012 * b
        return p
    }

    /// A clip sampled independently of playback. `t` is the clip's clock (reset on entry), `time`
    /// the life clock that drives breathing and blinks; both in seconds.
    func sample(_ s: BotCubo.State, variant: UInt32, t: Double, time: Double) -> BotCubo.Pose {
        let v = variant % s.variants
        var p = life(time)
        let f = face
        switch s {
        case .idle: idle(&p, v, t, time)
        case .running:
            let hit = pulse(t, 0.2, 0.11)
            p.squash(0.04 * hit - (t > 0.32 ? damp(t - 0.32, 0.014, 7, 15) : 0))
            p.yaw = 0
            p.pitch = -5 - 3 * hit
            p.roll = 0
            p.y -= 0.006 * hit
            p.gv -= 0.045
            p.eyes = f.eyes(0.78, 1)
            if f == .terminale {
                let s = Sign.line(arrow(0.06 * hit))
                p.signs = BotCubo.Pair(s, s)
            }
        case .streaming:
            let k = cubic(t / 0.36)
            p.scale = 1 - k
            p.eyeAlpha = 1 - smooth(0, 0.6, k)
            p.both(smooth(0, 0.5, k))
            let spread = back((t - 0.06) / 0.42)
            for i in 0..<3 {
                let since = t - 0.42 - Double(i) * 0.15
                var lift = 0.0, sy = 1.0, rot = 0.0
                if since >= 0 {
                    let a = rem(since, 1)
                    if a < 0.44 {
                        let u = a / 0.44
                        lift = 0.34 * 4 * u * (1 - u)
                        sy += 0.14 * sin(Double.pi * u)
                        rot = (i == 1 ? -7 : 7) * sin(tau * u)
                    } else {
                        sy -= damp(a - 0.44, 0.2, 13, 24)
                    }
                }
                p.decor.append(BotCubo.Decor(block: true, x: Double(i - 1) * 1.04 * spread, y: -0.45 + lift, size: 0.34 * unit(spread),
                                             sx: 1 / sy.squareRoot(), sy: sy, rot: rot, alpha: 1, light: false))
            }
        case .working:
            let ph = min(rem(t, 3.2), 1.2)
            p.eyes = f.eyes(0.78, 1)
            p.gv -= 0.04
            let sq: Double
            if ph < 0.16 {
                sq = 0.1 * out(ph / 0.16)
            } else if ph < 0.66 {
                let u = (ph - 0.16) / 0.5
                p.y += 0.3 * 4 * u * (1 - u)
                let k = unit((ph - 0.18) / 0.44)
                if k < 1 { p.turnX = 90 * cubic(k) }
                sq = -0.07 * p2(1 - u)
            } else {
                sq = damp(ph - 0.66, 0.14, 8, 17)
            }
            p.squash(sq)
            p.eyeAlpha = unit(1 - smooth(0.12, 0.2, ph) + smooth(0.62, 0.72, ph))
            if ph >= 0.62 { p.both(1 - smooth(0.64, 0.8, ph)) }
            if f == .terminale { p.signs = BotCubo.Pair(.line(arrow(0)), .block(0, 0.62, 0.4, 0.24)) }
        case .reading: reading(&p, t)
        case .thinking: thinking(&p, t)
        case .searching: searching(&p, t)
        case .coding: coding(&p, t)
        case .progress: progress(&p, t, v)
        case .waiting: waiting(&p, t)
        case .orbit, .sending, .receiving: messages(&p, s, t)
        case .done: done(&p, v, t)
        case .failed: failed(&p, v, t)
        }
        return p
    }

    // MARK: Idle: Calmo and Curioso gestures, drowsiness, sleep, the terminal's cursor

    private enum Gesture { case look, check, curious, squint, wink, up, happy, surprise, shy, quiet }

    private static let calm: [(Gesture, Double)] = [
        (.look, 0.3), (.up, 0.12), (.squint, 0.1), (.happy, 0.1), (.check, 0.06), (.curious, 0.06), (.shy, 0.04), (.quiet, 0.22),
    ]
    private static let curious: [(Gesture, Double)] = [
        (.look, 0.24), (.check, 0.16), (.curious, 0.15), (.up, 0.08), (.surprise, 0.06), (.wink, 0.05), (.happy, 0.08), (.squint, 0.06), (.quiet, 0.12),
    ]

    private func gesture(_ p: inout Pose, _ v: UInt32, _ time: Double, _ force: Double) {
        if force <= 0.001 { return }
        let seed = self.seed &+ (v == 0 ? 101 : 211)
        guard let event = gestures[Int(v)].last(time) else { return }
        let (i, at, next) = (event.i, event.at, event.next)
        let dt = time - at
        let dur = min(next - at - 0.15, 1.3 + hash(i, seed &+ 42) * 1.6)
        if dt > dur { return }
        var choice = hash(i, seed &+ 41)
        var g = Gesture.quiet
        for (candidate, w) in v == 0 ? Self.calm : Self.curious {
            choice -= w
            if choice < 0 {
                g = candidate
                break
            }
        }
        let env = back(dt / 0.26) * (1 - cubic((dt - dur + 0.36) / 0.36)) * force * (v == 0 ? 0.85 : 1.05)
        let moving = (sin(Double.pi * unit(dt / 0.26)) + sin(Double.pi * unit((dt - dur + 0.36) / 0.36))) * force
        let r = hash(i, seed &+ 43) * 2 - 1
        let r2 = hash(i, seed &+ 44) * 2 - 1
        let side: Double = r < 0 ? -1 : 1
        var scale = 1.0, tall = 1.0, smear = 0.0
        switch g {
        case .look:
            p.gu += (0.1 + 0.11 * abs(r)) * side * env
            p.gv += 0.1 * r2 * env
            smear = 0.2 * moving
        case .check:
            let mid = dur * 0.48
            let k = 1 - 2 * smooth(mid - 0.12, mid + 0.12, dt)
            p.gu += 0.17 * side * k * env
            p.gv += 0.02 * env
            smear = 0.2 * moving + 0.24 * pulse(dt, mid, 0.1) * force
            p.yaw += 2 * side * k * env
        case .curious:
            p.gu += 0.05 * r * env
            p.gv += 0.04 * env
            scale += 0.22 * env
            p.roll += 8 * side * env
            p.pitch += 2 * env
        case .squint:
            p.gu += 0.12 * side * env
            tall -= 0.48 * env
            p.yaw += 4 * side * env
            smear = 0.12 * moving
        case .wink:
            let eye = side > 0 ? 1 : 0
            p.lids[eye] = max(p.lids[eye], window(dt, 0.12, 0.2, 0.55, 0.68))
            p.roll += 6 * side * env
            p.gu += 0.04 * side * env
        case .up:
            p.gu += 0.05 * r * env
            p.gv += 0.15 * env
            scale -= 0.06 * env
            p.pitch += 4 * env
            smear = 0.1 * moving
        case .happy:
            tall -= 0.42 * env
            scale += 0.05 * env
            p.gv += 0.03 * env
            p.pitch += 3 * env
            p.y += 0.035 * pulse(dt, 0.3, 0.11)
            p.roll += 3 * sin(dt * 7) * env
        case .surprise:
            scale += 0.18 * env
            tall += 0.1 * env
            p.both(max(blink(dt - 0.45), blink(dt - 0.72)))
            p.y += 0.03 * pulse(dt, 0.12, 0.08)
        case .shy:
            p.gu += 0.08 * r * env
            p.gv -= 0.12 * env
            tall -= 0.18 * env
            p.pitch -= 4 * env
            p.roll += 3 * side * env
            smear = 0.1 * moving
        case .quiet:
            break
        }
        p.scaleEyes(scale, tall * (1 - smear * 0.45), 1 + smear)
    }

    private func idle(_ p: inout Pose, _ v: UInt32, _ t: Double, _ time: Double) {
        let (sale, start, head): (UInt32, Double, Double) = v == 0 ? (101, 42, 0.8) : (211, 50, 1.05)
        let me = Int32(bitPattern: seed)
        let ts = t - start - 8 * hash(me, sale + 7)
        let tz = ts - 14
        let s = smooth(0, 5, ts)
        let z = smooth(0, 1.8, tz)
        let term = face == .terminale
        let side: Double = hash(me, sale + 9) < 0.5 ? -1 : 1
        let breath = sin(tau * time / lerp(3.4, lerp(4.4, 5.6, z), s))
        var wrapped = rem(tz, 11)
        if wrapped < 0 { wrapped += 11 }
        let amp = lerp(1, 1.9, z) + pulse(wrapped, 6, 0.9) * z * 1.2
        p.y = 0.012 * amp * breath - 0.02 * z
        p.sx = 1 - 0.006 * amp * breath
        p.sy = 1 + 0.012 * amp * breath - 0.01 * z
        gesture(&p, v, time, 1 - s)
        let nod: Double
        if ts < 5 {
            nod = 0
        } else {
            let ph = rem(ts - 5, 4.6)
            let k = int32(((ts - 5) / 4.6).rounded(.down))
            let down = 0.75 + 0.25 * hash(k, seed &+ 61)
            nod = down * (ph < 4.1 ? sine(ph / 4.1) : 1 - out((ph - 4.1) / 0.3))
        }
        if s > 0 {
            let u = (ts - 0.6) / 2.1
            let yawn = (0...1).contains(u) ? p2(sin(Double.pi * min(u * 1.25, 1))) * (1 - smooth(0.85, 1, u)) : 0
            let lid = term ? 0 : 0.38 * s + 0.32 * nod * s
            p.both(max(lid, yawn * 0.85))
            p.gv -= 0.04 * s
            p.pitch -= (2 + 5 * nod) * s - 6 * yawn
            p.roll += 2.5 * side * s
            p.sy += 0.05 * yawn
            p.sx -= 0.025 * yawn
            p.y += 0.02 * yawn
            p.scaleEyes(1, 1 - 0.5 * yawn, 1)
        }
        if z > 0 {
            let close = smooth(0, 0.5, z)
            let lid = term ? 0 : close * (1 - smooth(0.55, 1, z))
            p.lids = V(lerp(p.lids.x, lid, close), lerp(p.lids.y, lid, close))
            p.pitch += -5 * z + 1.5 * breath * z
            p.roll += 3 * side * z
            p.yaw += 4 * side * z
            p.gu = lerp(p.gu, 0.02 * side, z)
            p.gv = lerp(p.gv, -0.05, z)
            if z > 0.55, !term {
                let asleep = Sign.line(Stroke(V(-0.25, 0.02), V(0, -0.035), V(0.25, 0.02), w: 0.5))
                p.signs = BotCubo.Pair(asleep, asleep)
            }
        }
        if term {
            let k = smooth(0, 0.6, z)
            let open = lerp(1, 0.86, s) * (1 - k)
            let angle = radians(-16 * nod * s * (1 - z))
            let sn = sin(angle), cs = cos(angle)
            let w = lerp(0.17, 0.15, open)
            func turn(_ x: Double, _ y: Double) -> V { V(x * cs - y * sn, 0.05 + x * sn + y * cs) }
            p.signs[0] = .line(Stroke(turn(-w, 0.26 * open), turn(w, 0), turn(-w, -0.26 * open), w: lerp(0.78, 0.62, s)))
            if k > 0 {
                p.signs[1] = .line(bar(lerp(0.19, 0.17, k), lerp(-0.3, 0.05, k), lerp(0.78, 0.62, k)))
            } else {
                let x = (t / lerp(0.53, 0.95, s)).rounded(.down)
                let blinkOn = x.isFinite && abs(x) < 9e18 ? Int64(x) % 2 == 0 : true
                p.signs[1] = blinkOn ? .line(BotCubo.cursor) : .empty
            }
        }
        p.follow(head * (1 - 0.6 * z))
    }

    // MARK: Gaze-led clips: reading, searching, thinking, editing a file

    private func coding(_ p: inout Pose, _ t: Double) {
        let gt = rem(t, 7.6)
        let pause = gt >= 6
        let st = pause ? gt - 4.5 : rem(gt, 1.5)
        let after = st - 0.76
        let lift = st < 0.6 ? sine(st / 0.6) : st < 0.76 ? 1 - p3((st - 0.6) / 0.16) : 0
        let squash = after >= 0 && !(pause && after >= 0.9)
            ? 0.05 * exp(-after * 9) - damp(after, 0.015, 8, 18) * smooth(0.04, 0.08, after)
            : 0
        let hit = after >= 0 ? exp(-after * 7) : 0
        p.y += 0.04 * lift
        p.pitch += -9 + 4 * lift - 3 * hit
        p.squash(squash)
        let look = sine(1.4 * sin(Double.pi * unit((gt - 6) / 1.6)))
        p.pitch += 6 * look
        if gt > 7.01, gt < 7.25 { p.both(sin(Double.pi * (gt - 7.01) / 0.24)) }
        p.gv += lerp(-0.07, 0.01, look)
        p.gu += 0.03 * sin(tau * t / 9) * (1 - look)
        p.follow(0.3)
        if face == .terminale {
            let h = 0.3 - 0.06 * hit + 0.02 * lift
            p.signs = BotCubo.Pair(.line(BotCubo.prompt.moved(0, -0.03 * hit)), .block(-0.38 + h, 0.56, h, 0.22))
        } else {
            p.eyes = face.eyes(0.78, 1)
            p.scaleEyes(1, (0.82 - 0.14 * hit + 0.12 * look) / 0.78, 1)
        }
    }

    private func searching(_ p: inout Pose, _ t: Double) {
        let c = int32((t / 7.4).rounded(.down))
        let lt = rem(t, 7.4)
        func place(_ i: Int32) -> V {
            V((i % 2 == 0 ? 1 : -1) * (0.06 + 0.08 * hash(i, seed &+ 81)), -0.03 + 0.1 * hash(i, seed &+ 82))
        }
        var found = 0.0
        var focus = 0.0
        let g: V
        if lt < 6 {
            let i = int32((lt / 1.5).rounded(.down))
            let st = rem(lt, 1.5)
            let a = place(c &* 4 &+ i &- 1)
            let b = place(c &* 4 &+ i)
            focus = window(st, 0.5, 0.8, 1.3, 1.5)
            let e = cubic(st / 0.5)
            g = V(lerp(a.x, b.x, e), lerp(a.y, b.y, e))
        } else {
            let f = lt - 6
            found = back(f / 0.25) * (1 - smooth(1.05, 1.4, f))
            let hop = sin(Double.pi * unit((f - 0.08) / 0.42))
            p.eyes = face.eyes(1.1, 1)
            p.scaleEyes(1 + 0.1 * found, 1, 1)
            p.lids = V(min(p.lids.x, 0.05), min(p.lids.y, 0.05))
            p.y += 0.045 * hop
            p.sy += 0.03 * hop + damp(f - 0.5, -0.025, 7, 16)
            p.sx -= 0.015 * hop
            p.pitch += 3 * found
            g = place(c &* 4 &+ 3)
        }
        p.gu += g.x
        p.gv += g.y
        if found == 0 {
            p.eyes = face.eyes(1 - 0.1 * focus, 1)
            p.both(0.14 * focus)
        }
        p.yaw += p.gu * 85
        p.pitch += p.gv * 60
        p.roll -= p.gu * 8
        if face == .terminale, found <= 0.01, rem(t, 1.2) >= 0.75 { p.signs[1] = .empty }
    }

    private func thinking(_ p: inout Pose, _ t: Double) {
        let ev = thoughts.last(t)
        let i: Int32 = ev?.i ?? -1
        let dt: Double = ev.map { t - $0.at } ?? t + 10
        let k: Double = ev.map { sine((t - $0.at) / 1.1) } ?? 1
        func meta(_ i: Int32) -> SIMD4<Double> {
            if i < 0 { return SIMD4(-0.08, 0.1, -1, 0) }
            if i > 0, hash(i, seed &+ 73) < 0.22 { return SIMD4(0.01, -0.02, 0, 1) }
            let side: Double = (i % 2 == 0 ? -1 : 1) * (hash(i, seed &+ 72) < 0.2 ? -1 : 1)
            return SIMD4(side * (0.08 + 0.05 * hash(i, seed &+ 74)), 0.09 + 0.04 * hash(i, seed &+ 75), side, 0)
        }
        let a = meta(i &- 1)
        let b = meta(i)
        let u = lerp(a[0], b[0], k), v = lerp(a[1], b[1], k), r = lerp(a[2], b[2], k), pause = lerp(a[3], b[3], k)
        p.gu += u + 0.012 * noise(t * 0.3, seed &+ 76)
        p.gv += v + 0.01 * noise(t * 0.26, seed &+ 77)
        p.scaleEyes(0.96, lerp(0.92, 0.8, pause), 1)
        p.follow(0.75)
        p.roll += 6 * r
        let breath = sin(tau * t / 5.6)
        p.y += 0.01 * breath
        p.sy += 0.012 * breath
        p.sx -= 0.006 * breath
        p.both(0.28 * pause)
        if ev != nil {
            let d = dt - 0.2
            if (0...0.62).contains(d) {
                p.both(d < 0.18 ? sine(d / 0.18) : d < 0.3 ? 1 : 1 - sine((d - 0.3) / 0.32))
            }
            if face == .terminale, dt > 0.15, dt < 1.05 { p.signs[1] = .empty }
        }
    }

    private func reading(_ p: inout Pose, _ t: Double) {
        let term = face == .terminale
        let cycle = 4 * 2.04 + 1.1
        let page = int32((t / cycle).rounded(.down))
        let ct = rem(t, cycle)
        let lid = term ? 0.06 : 0.14
        p.pitch -= 4
        p.both(lid)
        if !term { p.eyes = face.eyes(1.06, 1.03) }
        let gu: Double, gv: Double
        if ct < 8.16 {
            let row = int32((ct / 2.04).rounded(.down))
            let n = page &* 4 &+ row
            let last = n % 4 == 3
            let len = last ? lerp(0.38, 0.55, hash(n, seed &+ 71)) : lerp(0.78, 1, hash(n, seed &+ 72))
            let count: Int32 = last ? 2 : hash(n, seed &+ 73) < 0.5 ? 3 : 4
            var fix = InlineArray<5, Double>(repeating: 0)
            var fixCount = 0
            for i in 0..<count {
                let jitter = i == 0 || i == count - 1 ? 0 : (hash(n &* 7 &+ i, seed &+ 74) - 0.5) * 0.12
                fix[fixCount] = unit(lerp(0.04, len - 0.04, Double(i) / Double(count - 1)) + jitter)
                fixCount += 1
            }
            let goesBack = !last && hash(n, seed &+ 75) < 0.22
            if goesBack {
                let inserted = fix[1] - 0.04
                var j = fixCount
                while j > 2 {
                    fix[j] = fix[j - 1]
                    j -= 1
                }
                fix[2] = inserted
                fixCount += 1
            }
            let rt = rem(ct, 2.04)
            if rt < 1.7 {
                let d = 1.7 / Double(fixCount)
                let q = rt / d
                let i = min(q > 0 ? Int(q) : 0, fixCount - 1)
                let lt = rt - Double(i) * d
                if i == 2, goesBack {
                    let s = sin(Double.pi * unit(lt / d))
                    p.both(lid + 0.22 * s)
                    p.pitch -= 1.5 * s
                }
                gu = -0.1 + 0.2 * lerp(fix[max(i - 1, 0)], fix[i], sine(lt / 0.16))
                gv = 0.05 - Double(row) * 0.034
            } else {
                let b = (rt - 1.7) / 0.34
                let e = cubic(b)
                if !term {
                    let smear = 0.16 * sin(Double.pi * b)
                    p.scaleEyes(1, 1 - 0.4 * smear, 1 + smear)
                }
                gu = -0.1 + 0.2 * lerp(fix[fixCount - 1], fix[0], e)
                gv = 0.05 - (Double(row) + e) * 0.034
            }
        } else {
            let pt = (ct - 8.16) / 1.1
            let side: Double = hash(page, seed &+ 76) < 0.5 ? 1 : -1
            p.roll += 3.5 * side * sin(Double.pi * pt)
            p.y += 0.012 * sin(Double.pi * pt)
            p.both(blink((pt - 0.45) * 1.1))
            gu = -0.1
            gv = lerp(0.05 - 4 * 0.034, 0.05, cubic(pt))
        }
        p.gu += gu
        p.gv += gv
        p.yaw += gu * 26
    }

    // MARK: Compaction

    private func progress(_ p: inout Pose, _ t: Double, _ v: UInt32) {
        let c = rem(t, 4.2)
        let f = face
        if v == 0 {
            let breath = window(c, 0, 0.45, 0.45, 0.57)
            let down = cubic((c - 0.45) / 0.6)
            let narrow = cubic((c - 1.05) / 0.5)
            let inside = 1 - back((c - 2.25) / 0.5)
            p.sy = lerp(p.sy, lerp(lerp(1, 0.64, down), 0.74, narrow), inside) + 0.035 * breath
            p.sx = lerp(p.sx, lerp(lerp(1, 1.16, down), 0.76, narrow), inside) - 0.01 * breath
            p.half[2] = lerp(1, 0.8, narrow * inside)
            p.rk = lerp(1, 0.55, narrow * inside)
            p.squash(damp(c - 2.75, 0.05, 8, 17))
            let effort = window(c, 0.45, 0.7, 2.2, 2.5)
            p.both(max(0.85 * window(c, 0.45, 0.65, 0.95, 1.2), 0.3 * effort))
            p.eyes = f.eyes(1 + 0.12 * breath, 1)
            p.scaleEyes(1, 1 - 0.1 * effort, 1)
            p.gv -= 0.02 * effort
            if f == .terminale {
                p.signs[0] = .line(arrow(0))
                if c > 0.6, c < 2.33 {
                    let s = Sign.line(bar(0.22, -0.02, 0.7))
                    p.signs = BotCubo.Pair(s, s)
                }
                if c > 2.17, c < 2.41 { p.both(1 - abs(c - 2.29) / 0.12) }
            }
        } else {
            var steps = 0.0
            var click = 0.0
            let beats: InlineArray<3, Double> = [0.3, 0.85, 1.4]
            for i in 0..<3 {
                let at = beats[i]
                let k = unit((c - at) / 0.2)
                steps += cubic(k)
                if c < 2.55 { p.roll += (i == 1 ? 3 : -3) * sin(Double.pi * k) }
                click += damp(c - at - 0.2, 0.03, 10, 22)
            }
            let lv = steps * (1 - back((c - 2.55) / 0.42)) / 3
            p.half = SIMD3(lerp(1, 0.62, lv), lerp(1, 1.07, lv), lerp(1, 0.86, lv))
            p.y += p.half[1] - 1
            p.rk = lerp(1, 0.6, lv)
            p.squash(click + damp(c - 2.97, 0.06, 8, 17))
            p.y += 0.08 * sin(Double.pi * unit((c - 2.55) / 0.42))
            if c > 1.6, c < 2.55 { p.x += 0.02 * noise(c * 3, seed &+ 81) }
            p.both(0.4 * lv)
            p.eyes = f.eyes(0.78, 1)
            let narrow = lerp(1, 0.74, lv)
            p.eyes = p.eyes.map { $0.map { V($0.x * narrow, $0.y) } }
            p.scaleEyes(1 + 0.14 * sin(Double.pi * unit((c - 2.55) / 0.6)), 1, 1)
            if f == .terminale {
                p.signs[0] = .line(arrow(0))
                if (0.5..<2.67).contains(c) { p.signs[1] = .block(0, 0.62, 0.4, 0.24) }
            }
        }
    }

    // MARK: Shared agents, waiting, success and failure

    private func messages(_ p: inout Pose, _ s: BotCubo.State, _ t: Double) {
        let bottom = -BotCubo.extent(0).y
        func hop(_ t: Double, _ d: Double, _ h: Double) -> V {
            if t < 0 { return V(0, 1) }
            if t < d {
                let u = t / d
                return V(h * 4 * u * (1 - u), 1 + 0.08 * sin(Double.pi * u))
            }
            return V(0, 1 - damp(t - d, 0.12, 12, 20))
        }
        switch s {
        case .orbit:
            let c = rem(t, 4.2)
            let spawn = back((t - 0.1) / 0.6)
            let look = -window(c, 1, 1.35, 2.15, 2.5)
            let h = hop(c - 1.45, 0.34, 0.2)
            p.decor.append(BotCubo.Decor(block: true, x: -lerp(1.36 * 0.6, 1.36, spawn), y: bottom + h.x, size: 0.2 * unit(spawn * 1.3),
                                         sx: 1 / h.y.squareRoot(), sy: h.y, rot: 0, alpha: 1, light: false))
            p.gu += 0.12 * look
            p.gv -= 0.02 * abs(look)
            p.yaw += 8 * look
            p.follow(0.25)
            happy(&p, 0.8 * window(c, 1.6, 1.75, 2.1, 2.35))
        case .sending:
            let u = unit((t - 0.36) / 0.75)
            let x = lerp(0.15, 1.65, u * u)
            let y = lerp(-bottom - 0.15, 1.35, u) + 0.4 * sin(Double.pi * u * 0.8)
            let charge = window(t, 0, 0.324, 0.36, 0.48)
            p.sy *= 1 - 0.06 * charge
            p.sx *= 1 + 0.03 * charge
            p.roll += 5 * charge
            let h = hop(t - 0.36, 0.32, 0.08)
            p.y += h.x
            p.sy *= h.y
            p.roll -= 5 * window(t, 0.36, 0.46, 0.71, 0.96)
            let follow = window(t, 0.26, 0.41, 1.05, 1.3)
            p.scaleEyes(1, 1 - 0.22 * charge, 1)
            p.gu += 0.04 * charge + 0.13 * follow * unit(x / 1.5)
            p.gv += 0.1 * follow * unit(y / 1.3)
            p.lids = V(0, 0)
            p.follow(0.45 * (1 - smooth(1.3, 1.55, t)))
            happy(&p, window(t, 1.08, 1.22, 1.38, 1.56))
            if t >= 0.36, u < 1 {
                p.decor.append(chip(x, y, 0.44 * lerp(1, 0.75, u), -200 * u, 1 - smooth(0.75, 1, u), false))
            }
        default:
            let u = unit(t / 0.42)
            let x = lerp(-1.5, 0.05, 1 - p2(1 - u))
            let y = lerp(1.6, 0.85, u * u) + 0.3 * sin(Double.pi * u)
            let before = 1 - smooth(0.37, 0.47, t)
            p.gu += 0.12 * min(max(x / 1.6, -1), 1) * before
            p.gv += 0.11 * min(max(y / 1.6, -0.3), 1) * before
            p.yaw += 7 * min(max(x / 1.6, -1), 1) * before
            p.x -= 0.04 * window(t, 0.1, 0.35, 0.42, 0.52) - 0.03 * window(t, 0.42, 0.48, 0.6, 0.8)
            let sq = damp(t - 0.42, 0.1, 9, 18)
            p.sy *= 1 - sq
            p.sx *= 1 + sq * 0.5
            let surprise = window(t, 0.42, 0.5, 0.62, 0.74)
            p.scaleEyes(1 + 0.18 * surprise, 1 + 0.06 * surprise, 1)
            p.gv += 0.04 * surprise
            let b = blink(t - 0.7)
            p.lids = V(b, b)
            p.follow(0.4 * before)
            if t < 0.5 {
                let k = smooth(0.38, 0.5, t)
                p.decor.append(chip(x, y, 0.44 * (1 - 0.6 * k), 220 * u, smooth(0, 0.15, u) * (1 - k), false))
            }
        }
    }

    private func happy(_ p: inout Pose, _ k: Double) {
        p.scaleEyes(1, 1 - 0.42 * k, 1 + 0.05 * k)
        p.gv += 0.025 * k
    }

    @discardableResult
    private func step(_ p: inout Pose, _ t: Double, _ h: Double) -> Double {
        if !(0...1.4).contains(t) { return 0 }
        if t < 0.11 {
            p.squash(0.07 * out(t / 0.11))
            return 0
        }
        if t < 0.43 {
            let u = (t - 0.11) / 0.32
            let air = sin(Double.pi * u)
            p.y += 4 * h * u * (1 - u)
            p.squash(-0.05 * air)
            return air
        }
        p.squash(damp(t - 0.43, 0.07, 9, 18))
        return 0
    }

    private func waiting(_ p: inout Pose, _ t: Double) {
        let k = smooth(0, 0.7, t)
        p.yaw *= 1 - 0.85 * k
        p.roll *= 1 - 0.8 * k
        p.pitch = p.pitch * (1 - 0.6 * k) + 13 * k
        p.sy += 0.035 * k
        p.sx -= 0.015 * k
        p.y += 0.015 * k
        p.gu *= 1 - 0.7 * k
        p.gv = p.gv * (1 - 0.5 * k) + 0.09 * k
        p.scaleEyes(1 + 0.08 * k, 1, 1)
        let r = sin(t * tau / 4.2)
        p.sy += 0.008 * r * k
        p.y += 0.006 * r * k
        if t >= 0.45 {
            var at = 0.45
            if let event = calls.last(t) {
                if event.at < 2.65 {
                    at = 0.45
                } else if event.at > 60, event.i % 2 == 1 {
                    at = calls.last(event.at - 0.01).map { $0.at } ?? 0.45
                } else {
                    at = event.at
                }
            }
            let air = step(&p, t - at, 0.1)
            if air > 0 {
                p.scaleEyes(1 + 0.07 * air, 1, 1)
                p.lids = V(0, 0)
                p.pitch += 3 * air
            }
        }
        if face == .terminale, rem(t, 1.1) >= 0.62 { p.signs[1] = .empty }
    }

    private func sigh(_ p: inout Pose, _ t: Double) {
        let s = bell(t, 0, 1.8)
        p.sy -= 0.045 * s
        p.sx += 0.02 * s
        p.y -= 0.02 * s
        p.both(0.45 * s)
    }

    private func sorry(_ p: inout Pose, _ k: Double, _ amount: Double) {
        let f = face
        let open = f.eyes(1, 1)
        let (gap, _, h) = f.style
        for i in 0..<2 {
            let side: Double = i == 0 ? -1 : 1
            var e = open[i].scaled(1, 1 - 0.34 * k, 1)
            let angle = f == .terminale ? 0 : 15 * side * k
            let s = sin(radians(angle)), c = cos(radians(angle))
            e = e.map { pt in
                let u = pt.x - gap * side
                let v = pt.y - 0.07
                return V(gap * side + u * c - v * s - side * 0.02 * h * k, 0.07 + u * s + v * c - 0.05 * h * k)
            }
            p.eyes[i] = p.eyes[i].blend(e, amount)
        }
    }

    private func failed(_ p: inout Pose, _ v: UInt32, _ t: Double) {
        let term = face == .terminale
        let closed = BotCubo.Pair(Sign.line(bar(0.19, 0, 0.78)), Sign.line(bar(0.19, -0.04, 0.78)))
        func cursor(_ off: Bool, _ dy: Double) -> Sign { off ? .empty : .line(BotCubo.cursor.moved(0, dy)) }
        switch v {
        case 0:
            let hit = t < 0.09 ? out(t / 0.09) : 1 - smooth(0.09, 0.5, t)
            p.sy -= 0.1 * hit
            p.sx += 0.06 * hit
            let shake = damp(t - 0.08, 1, 4.2, 34)
            p.x += 0.05 * shake
            p.roll += 5 * shake
            let down = smooth(0.4, 1, t) * (1 - 0.55 * smooth(4.4, 5.4, t))
            sorry(&p, 1, down)
            p.gv -= 0.06 * down
            p.gu *= 1 - 0.6 * down
            p.pitch -= 7 * down
            p.yaw *= 1 - 0.5 * down
            p.y -= 0.015 * down
            p.both(0.8 * (t < 0.06 ? t / 0.06 : 1 - smooth(0.25, 0.5, t)))
            sigh(&p, t - 2.1)
            p.pitch += 5 * bell(t, 4.5, 0.5)
            if term {
                p.signs = t < 0.55 ? closed : BotCubo.Pair(.line(BotCubo.prompt.moved(0, -0.03 * down)), cursor(t < 3.2, -0.06 * down))
            }
        case 1:
            let hit = t < 0.08 ? t / 0.08 : 1 - smooth(0.08, 0.4, t)
            p.sy -= 0.07 * hit
            p.sx += 0.04 * hit
            let a = max(t - 0.15, 0)
            let no = sin(a * 15) * exp(-a * 2.4) * smooth(0.1, 0.2, t)
            p.yaw += 13 * no
            p.gu -= 0.05 * no
            let down = window(t, 0.3, 0.8, 3.1, 3.6)
            sorry(&p, 1, down)
            p.gv -= 0.05 * down
            p.pitch -= 6 * down
            sigh(&p, t - 1.5)
            let a2 = max(t - 3.1, 0)
            let shake = sin(a2 * 55) * exp(-a2 * 7)
            p.sx += 0.03 * shake
            p.sy -= 0.03 * shake
            step(&p, t - 3.45, 0.06)
            if term {
                p.signs = BotCubo.Pair(.line(BotCubo.prompt.moved(0, -0.03 * down)), cursor(t > 0.3 && t < 3.1, -0.04 * down))
            }
        default:
            p.turnX += t < 0.22 ? -22 * out(t / 0.22) : damp(t - 0.22, -22, 4.2, 9)
            let wide = window(t, 0, 0.1, 0.5, 0.8)
            let down = window(t, 0.9, 1.4, 3.6, 4.4)
            p.scaleEyes(1 + 0.18 * wide, 1, 1)
            sorry(&p, 0.85, down)
            let lid = bell(t, 0.75, 0.35)
            p.both(lid)
            p.gv -= 0.05 * down
            p.pitch -= 5 * down
            p.roll += 4 * down
            sigh(&p, t - 2)
            let a = max(t - 3.6, 0)
            p.yaw += 8 * sin(a * 22) * exp(-a * 5)
            if term {
                p.signs = (t > 0.1 && t < 0.7) || lid > 0.5
                    ? closed
                    : BotCubo.Pair(.line(BotCubo.prompt.moved(0, -0.02 * down)), cursor(t < 3.6, -0.04 * down))
            }
        }
    }

    private func done(_ p: inout Pose, _ v: UInt32, _ t: Double) {
        let f = face
        let (gap, w, h) = f.style
        let me = Int32(bitPattern: seed)
        func dir(_ salt: UInt32) -> Double { hash(me, salt) < 0.5 ? -1 : 1 }
        func jump(_ t: Double, _ crouch: Double, _ air: Double, _ height: Double, _ sq: Double) -> V {
            if t < 0 { return V(0, 0) }
            if t < crouch { return V(0, sq * out(t / crouch)) }
            if t < crouch + air {
                let u = (t - crouch) / air
                return V(height * 4 * u * (1 - u), -0.06 * p2(1 - u))
            }
            return V(0, damp(t - crouch - air, sq * 1.1, 8, 16))
        }
        switch v {
        case 0:
            let j = jump(t, 0.16, 0.44, 0.26, 0.11)
            p.y += j.x
            p.squash(t >= 0.6 ? damp(t - 0.6, 0.12, 8, 16) : j.y)
            p.pitch += 8 * bell(t, 0.16, 0.44)
            let k = t < 1.45 ? back((t - 0.2) / 0.26) : 1 - cubic((t - 1.45) / 0.26)
            p.eyes[0] = p.eyes[0].scaled(1, 1 - 0.14 * unit(k), 1)
            if f == .terminale {
                p.eyes[1] = p.eyes[1].scaled(1 + 0.08 * unit(k), 1, 1)
                p.signs[1] = .line(BotCubo.cursor.blend(Stroke(V(-0.24, 0), V(-0.07, -0.2), V(0.27, 0.25), w: 0.72), k))
            } else {
                func at(_ x: Double, _ y: Double) -> V { V(gap + x * h, 0.07 + y * h) }
                p.eyes[1] = p.eyes[1].blend(Stroke(at(0.36, 0.38), at(-0.07, -0.2), at(-0.3, 0.03), w: w * 0.66), k)
            }
            if t < 1.8 { p.lids = V(0, 0) }
            let proud = window(t, 0.2, 0.5, 1.4, 1.8)
            p.gu += 0.03 * proud
            p.gv += 0.03 * proud
            p.pitch += 4 * proud
            p.roll += 4 * proud
            if (0.6..<1.15).contains(t) {
                let e = out((t - 0.6) / 0.55)
                for i in 0..<6 {
                    let a = radians(90 + (Double(i) - 2.5) * 26)
                    let d = 0.95 + 0.5 * e
                    p.decor.append(chip(cos(a) * d, sin(a) * d * 0.9, 0.15 * (1 - 0.4 * e), (i % 2 == 0 ? -120 : 120) * e,
                                        1 - (t - 0.6) / 0.55, i % 2 == 0))
                }
            }
        case 1:
            let a = jump(t - 0.12, 0.12, 0.34, 0.13, 0.08)
            let b = jump(t - 0.74, 0.12, 0.34, 0.13, 0.08)
            let s = t < 0.74 ? a : b
            p.y += s.x
            p.squash(s.y + (t >= 0.74 ? a.y * 0.3 : 0))
            let k = window(t, 0.08, 0.3, 1.35, 1.75)
            p.roll += dir(71) * 6 * sin(tau * (t - 0.12) / 1.24) * k
            p.pitch += 5 * k
            p.gv += 0.02 * k
            if t < 1.8 {
                let l = max(bell(t, 0.02, 0.18), bell(t, 1.53, 0.2))
                p.lids = V(l, l)
            }
            if t > 0.1, t < 1.62 {
                if f == .terminale {
                    for i in 0..<2 {
                        let y = 0.13 * max(sin(tau * (t - 0.3 - Double(i) * 0.17) / 0.62), 0) * window(t, 0.25, 0.4, 1.3, 1.5)
                        p.signs[i] = .line(Stroke(V(-0.21, -0.1), V(0, 0.14), V(0.21, -0.1), w: 0.78).moved(0, y))
                    }
                } else {
                    func smile(_ x: Double) -> Stroke {
                        Stroke(V(x - 0.2 * h, 0.07 - 0.06 * h), V(x, 0.07 + 0.1 * h), V(x + 0.2 * h, 0.07 - 0.06 * h), w: w * 0.52)
                    }
                    p.eyes = BotCubo.Pair(smile(-gap), smile(gap))
                }
            }
        case 2:
            let side = dir(73)
            let j = jump(t, 0.18, 0.78, 0.34, 0.12)
            p.y += j.x
            p.squash(j.y)
            if (0.18..<0.96).contains(t) {
                let k = unit((t - 0.2) / 0.7)
                if k < 1 { p.turnY = side * 360 * cubic(k) }
                p.roll -= side * 4 * sin(Double.pi * k)
            }
            p.eyeAlpha = unit(1 - smooth(0.16, 0.24, t) + smooth(0.9, 1, t))
            if t < 1.26 { p.both(t < 0.18 ? smooth(0.06, 0.18, t) : 1 - smooth(0.94, 1.14, t)) }
            let k = window(t, 0.96, 1.21, 1.55, 1.95)
            p.scaleEyes(1 + 0.12 * k * (1 + damp(t - 0.96, 0.35, 7, 14)), 1, 1)
            p.pitch += 5 * k
            p.roll += side * 4 * k
            p.gv += 0.025 * k
            if f == .terminale, t >= 0.18 {
                let c = back((t - 1.26) / 0.22)
                if c > 0.02 {
                    let lift = 0.12 * bell(t, 1.64, 0.3)
                    var s = BotCubo.cursor.map { V($0.x * c, $0.y + lift) }
                    s.w = 0.78 * c
                    p.signs[1] = .line(s)
                } else {
                    p.signs[1] = .empty
                }
            }
        default:
            let k = window(t, 0.04, 0.26, 1.5, 1.8)
            let nod = 10 * bell(t, 0.22, 0.42) + 7 * bell(t, 0.72, 0.4)
            p.pitch -= nod
            p.y -= 0.0012 * nod
            p.roll += dir(83) * 4 * k
            p.gv += 0.015 * k
            p.squash(0.03 * bell(t, 0.24, 0.3) + 0.02 * bell(t, 0.74, 0.3))
            if f == .terminale {
                if t < 1.9 { p.lids = V(0, 0) }
                let closed = bar(0.2, 0, 0.78)
                p.signs = BotCubo.Pair(.line(BotCubo.prompt.blend(closed, k)), .line(BotCubo.cursor.blend(closed, k)))
            } else {
                if t < 1.9 {
                    let l = max(bell(t, 0.02, 0.2), bell(t, 1.55, 0.22))
                    p.lids = V(l, l)
                }
                if t > 0.12, t < 1.66 {
                    p.eyes = BotCubo.Pair(bar(0.2 * h, 0.07 - 0.02 * h, w * 0.56).moved(-gap, 0),
                                          bar(0.2 * h, 0.07 - 0.02 * h, w * 0.56).moved(gap, 0))
                }
            }
        }
    }
}

// MARK: - Projection

/// A row-major 3×3 rotation, multiplied as the Rust engine does it.
private struct M3 {
    var r0: SIMD3<Double>
    var r1: SIMD3<Double>
    var r2: SIMD3<Double>

    subscript(i: Int) -> SIMD3<Double> { i == 0 ? r0 : i == 1 ? r1 : r2 }

    static func rotation(_ axis: Int, _ degrees: Double) -> M3 {
        let s = sin(radians(degrees)), c = cos(radians(degrees))
        switch axis {
        case 0: return M3(r0: SIMD3(1, 0, 0), r1: SIMD3(0, c, -s), r2: SIMD3(0, s, c))
        case 1: return M3(r0: SIMD3(c, 0, s), r1: SIMD3(0, 1, 0), r2: SIMD3(-s, 0, c))
        default: return M3(r0: SIMD3(c, -s, 0), r1: SIMD3(s, c, 0), r2: SIMD3(0, 0, 1))
        }
    }

    static func * (a: M3, b: M3) -> M3 {
        func row(_ r: SIMD3<Double>) -> SIMD3<Double> {
            SIMD3(r.x * b.r0.x + r.y * b.r1.x + r.z * b.r2.x,
                  r.x * b.r0.y + r.y * b.r1.y + r.z * b.r2.y,
                  r.x * b.r0.z + r.y * b.r1.z + r.z * b.r2.z)
        }
        return M3(r0: row(a.r0), r1: row(a.r1), r2: row(a.r2))
    }

    func apply(_ p: SIMD3<Double>) -> SIMD3<Double> {
        SIMD3(r0.x * p.x + r0.y * p.y + r0.z * p.z,
              r1.x * p.x + r1.y * p.y + r1.z * p.z,
              r2.x * p.x + r2.y * p.y + r2.z * p.z)
    }

    /// The three-quarter turn of the cube at rest: `Rz(19k)·Rx(15k)·Ry(24k)`, `k = 1 − facing`.
    static func rest(_ facing: Double) -> M3 {
        let k = 1 - facing
        return rotation(2, 19 * k) * (rotation(0, 15 * k) * rotation(1, 24 * k))
    }
}

/// How brightly the light falls on face `k` (light from up, left and front).
private func light(_ m: M3, _ k: Int) -> Double {
    (-0.42 * m.r0[k] + 0.8 * m.r1[k] + 0.44 * m.r2[k]) / (0.42 * 0.42 + 0.8 * 0.8 + 0.44 * 0.44).squareRoot()
}

private let lightBase = light(M3.rest(0), 2)

extension BotCubo {
    /// A visible face: its depth, its shade and its twelve-point polygon (corners split along the
    /// rounded edges, outer edges pushed past the silhouette that clips them).
    struct FacePolygon: Sendable {
        var depth: Double
        var shade: Double
        var points: InlineArray<12, V>

        static let empty = FacePolygon(depth: 0, shade: 0, points: InlineArray(repeating: .zero))
    }

    /// The cube projected: its rounded silhouette (a convex hull dilated by `radius`), its visible
    /// faces back to front, and the front face's plane for the eyes.
    struct Projection: Sendable {
        var hull: InlineArray<8, V>
        var hullCount: Int
        var radius: Double
        var faces: InlineArray<3, FacePolygon>
        var faceCount: Int
        /// Front-face units to body units (`proj.front`).
        var front: CGAffineTransform
        /// How much the front face looks at the viewer.
        var visibility: Double

        /// The darkest face's shade, the silhouette's fill.
        var darkest: Double {
            var d = Double.infinity
            for i in 0..<faceCount { d = min(d, faces[i].shade) }
            return d
        }
    }

    /// The body's half extents seen from `facing`, in body units.
    static func extent(_ facing: Double) -> V {
        let r = M3.rest(facing)
        func e(_ row: SIMD3<Double>) -> Double { abs(row.x) * 0.72 + abs(row.y) * 0.72 + abs(row.z) * 0.72 + 0.28 }
        return V(e(r.r0), e(r.r1))
    }

    /// Orthographic projection of the inner box dilated by a sphere (`motore/body.ts`).
    static func project(_ p: Pose, facing: Double) -> Projection {
        let head = M3.rotation(1, p.yaw) * (M3.rotation(0, -p.pitch) * M3.rotation(2, p.roll))
        let m = head * (M3.rest(facing) * (M3.rotation(1, p.turnY) * M3.rotation(0, p.turnX)))
        let r = min(0.28 * p.rk, 0.98 * min(min(p.half.x, p.half.y), p.half.z))
        let a = p.half - SIMD3(repeating: r)

        var verts = InlineArray<8, V>(repeating: .zero)
        for bits in 0..<8 {
            let c = SIMD3(bits & 1 == 0 ? -a.x : a.x, bits & 2 == 0 ? -a.y : a.y, bits & 4 == 0 ? -a.z : a.z)
            let v = m.apply(c)
            verts[bits] = V(v.x, v.y)
        }

        var faces = InlineArray<3, FacePolygon>(repeating: .empty)
        var faceCount = 0
        for k in 0..<3 {
            let mk = m.r2[k]
            let s: Double = mk.sign == .minus ? -1 : 1
            if abs(mk) <= 1e-4 { continue }
            let i = (k + 1) % 3, j = (k + 2) % 3
            let edges: InlineArray<4, (axis: Int, sg: Double)> = [(j, 1), (i, -1), (j, -1), (i, 1)]
            let corners: InlineArray<4, (si: Double, sj: Double)> = [(1, 1), (-1, 1), (-1, -1), (1, -1)]
            func push(_ v: inout SIMD3<Double>, _ e: (axis: Int, sg: Double)) {
                if m.r2[e.axis] * e.sg <= 1e-4 {
                    let len = hypot(m.r0[e.axis], m.r1[e.axis])
                    if len >= 1e-3 {
                        v.x += e.sg * m.r0[e.axis] * 1.6 * r / len
                        v.y += e.sg * m.r1[e.axis] * 1.6 * r / len
                    }
                }
            }
            func point(_ corner: (si: Double, sj: Double), _ e1: (axis: Int, sg: Double), _ e2: (axis: Int, sg: Double)?) -> V {
                var c = SIMD3<Double>(repeating: 0)
                c[k] = a[k] * s
                c[i] = a[i] * corner.si
                c[j] = a[j] * corner.sj
                let shift = r / (e2 == nil ? 2.0 : 3.0).squareRoot()
                c[k] += shift * s
                c[e1.axis] += e1.sg * shift
                if let e2 { c[e2.axis] += e2.sg * shift }
                var v = m.apply(c)
                push(&v, e1)
                if let e2 { push(&v, e2) }
                return V(v.x, v.y)
            }
            var polygon = FacePolygon(depth: mk * s, shade: light(m, k) * s - lightBase, points: InlineArray(repeating: .zero))
            for q in 0..<4 {
                let before = edges[(q + 3) % 4], after = edges[q]
                polygon.points[q * 3] = point(corners[q], before, nil)
                polygon.points[q * 3 + 1] = point(corners[q], before, after)
                polygon.points[q * 3 + 2] = point(corners[q], after, nil)
            }
            // Back to front, stably (`sort_by` on the depth).
            var at = faceCount
            while at > 0, faces[at - 1].depth > polygon.depth {
                faces[at] = faces[at - 1]
                at -= 1
            }
            faces[at] = polygon
            faceCount += 1
        }

        let (hull, hullCount) = convexHull(verts)
        return Projection(hull: hull, hullCount: hullCount, radius: r, faces: faces, faceCount: faceCount,
                          front: CGAffineTransform(a: m.r0.x, b: m.r1.x, c: m.r0.y, d: m.r1.y, tx: m.r0.z * p.half.z, ty: m.r1.z * p.half.z),
                          visibility: m.r2.z)
    }

    /// The convex hull counter-clockwise (y up), as Andrew's monotone chain in the Rust engine, without
    /// repeated points.
    private static func convexHull(_ input: InlineArray<8, V>) -> (InlineArray<8, V>, Int) {
        var v = input
        // Stable insertion sort by x, then y.
        for n in 1..<8 {
            let p = v[n]
            var at = n
            while at > 0, v[at - 1].x > p.x || (v[at - 1].x == p.x && v[at - 1].y > p.y) {
                v[at] = v[at - 1]
                at -= 1
            }
            v[at] = p
        }
        var h = InlineArray<16, V>(repeating: .zero)
        var count = 0
        func chain(reversed: Bool) {
            let start = count
            for n in 0..<8 {
                let p = v[reversed ? 7 - n : n]
                while count - start >= 2 {
                    let a = h[count - 2], b = h[count - 1]
                    if (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) > 1e-9 { break }
                    count -= 1
                }
                h[count] = p
                count += 1
            }
            count -= 1
        }
        chain(reversed: false)
        chain(reversed: true)
        var out = InlineArray<8, V>(repeating: .zero)
        var kept = 0
        for n in 0..<count {
            let p = h[n], q = h[(n + 1) % count]
            if hypot(q.x - p.x, q.y - p.y) > 1e-5, kept < 8 {
                out[kept] = p
                kept += 1
            }
        }
        return (out, kept)
    }
}

// MARK: - Colour

extension BotCubo {
    private static func lab(_ rgb: UInt32) -> SIMD3<Double> {
        func linear(_ shift: UInt32) -> Double {
            let v = Double((rgb >> shift) & 255) / 255
            return v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4)
        }
        let r = linear(16), g = linear(8), b = linear(0)
        let l = cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
        let m = cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
        let s = cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
        return SIMD3(0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
                     1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
                     0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s)
    }

    /// A face's tone: the ink mixed toward white (lit) or black (shaded) in OKLab (`face_tone`).
    static func faceTone(_ ink: UInt32, _ shade: Double) -> UInt32 {
        let sign: Double = shade.sign == .minus ? -1 : 1
        let q = (sign * max(abs(shade) - 0.03, 0) * 100 + 0.5).rounded(.down) / 100
        if q == 0 { return ink }
        let (to, k): (UInt32, Double) = q > 0 ? (0xffffff, min(q * 0.62, 0.4)) : (0, min(-q * 0.7, 0.46))
        let a = lab(ink), b = lab(to)
        let l0 = lerp(a.x, b.x, k), a0 = lerp(a.y, b.y, k), b0 = lerp(a.z, b.z, k)
        let l = p3(l0 + 0.3963377774 * a0 + 0.2158037573 * b0)
        let m = p3(l0 - 0.1055613458 * a0 - 0.0638541728 * b0)
        let s = p3(l0 - 0.0894841775 * a0 - 1.291485548 * b0)
        let channels = SIMD3(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
                             -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
                             -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
        var out: UInt32 = 0
        for i in 0..<3 {
            let c = channels[i]
            let gamma = c <= 0.0031308 ? 12.92 * c : 1.055 * pow(c, 1 / 2.4) - 0.055
            out = out << 8 | UInt32((min(max(gamma, 0), 1) * 255).rounded())
        }
        return out
    }
}

// MARK: - Paths

extension BotCubo {
    /// The silhouette (body units, y up): the hull dilated by its radius, minus `inset`.
    static func outline(_ proj: Projection, inset: Double = 0) -> CGPath {
        let path = CGMutablePath()
        let n = proj.hullCount
        guard n > 0 else { return path }
        let r = max(proj.radius - inset, 0.0001)
        func normal(_ i: Int) -> V {
            let a = proj.hull[i], b = proj.hull[(i + 1) % n]
            let d = b - a
            let l = hypot(d.x, d.y)
            return V(r * d.y / l, -r * d.x / l)
        }
        for i in 0..<n {
            let p = proj.hull[i]
            let a = normal((i + n - 1) % n), b = normal(i)
            let start = CGPoint(x: p.x + a.x, y: p.y + a.y)
            if i == 0 { path.move(to: start) } else { path.addLine(to: start) }
            path.addArc(center: CGPoint(x: p.x, y: p.y), radius: r, startAngle: atan2(a.y, a.x), endAngle: atan2(b.y, b.x), clockwise: false)
        }
        path.closeSubpath()
        return path
    }

    /// A face's polygon (body units, y up).
    static func facePath(_ face: FacePolygon) -> CGPath {
        let path = CGMutablePath()
        path.move(to: CGPoint(x: face.points[0].x, y: face.points[0].y))
        for i in 1..<12 { path.addLine(to: CGPoint(x: face.points[i].x, y: face.points[i].y)) }
        path.closeSubpath()
        return path
    }

    /// One mark of an eye, in the front face's plane: a round-capped polyline or a rounded block.
    struct EyeMark {
        enum Kind {
            case polyline(V, V, V, width: Double)
            case block(CGRect, radius: Double)
        }

        var kind: Kind
        var opacity: Double
        /// The lid's squash around the eye's middle, applied before the front face's plane.
        var lid: CGAffineTransform

        var path: CGPath {
            switch kind {
            case let .polyline(a, b, c, _):
                let path = CGMutablePath()
                path.move(to: CGPoint(x: a.x, y: a.y))
                path.addLine(to: CGPoint(x: b.x, y: b.y))
                path.addLine(to: CGPoint(x: c.x, y: c.y))
                return path
            case let .block(rect, radius):
                let r = min(radius, rect.width / 2, rect.height / 2)
                return CGPath(roundedRect: rect, cornerWidth: max(r, 0), cornerHeight: max(r, 0), transform: nil)
            }
        }

        /// The mark as a filled shape (strokes outlined), lid applied.
        var shape: CGPath {
            var lid = self.lid
            switch kind {
            case let .polyline(_, _, _, width):
                let outlined = path.copy(strokingWithWidth: width, lineCap: .round, lineJoin: .round, miterLimit: 10)
                return outlined.copy(using: &lid) ?? outlined
            case .block:
                return path.copy(using: &lid) ?? path
            }
        }
    }

    /// The eyes' opacity: the pose's, faded as the front face turns away.
    static func eyeAlpha(_ p: Pose, _ proj: Projection) -> Double { p.eyeAlpha * smooth(0.1, 0.3, proj.visibility) }

    /// Every mark of both eyes, as `render.rs` draws them; `px` is the size of a body unit in points
    /// (strokes never get thinner than 1.2 points, a lid never shuts below 1.3).
    static func forEachEyeMark(_ p: Pose, _ face: BotFaceStyle, px: Double, _ visit: (EyeMark) -> Void) {
        let (_, w, h) = face.style
        for i in 0..<2 {
            let e = p.eyes[i]
            let g = V(p.gu, p.gv)
            let p0 = e.p0 + g, p1 = e.p1 + g, p2 = e.p2 + g
            let cx = (p0.x + p1.x + p2.x) / 3
            let top = max(max(p0.y, p1.y), p2.y)
            let bottom = min(min(p0.y, p1.y), p2.y)
            let cy = (top + bottom) / 2
            let tall = top - bottom + e.w
            let lid = max(1 - p.lids[i] * 0.84, 1.3 / (px * tall))
            let squash = lid < 0.999
                ? CGAffineTransform(translationX: cx, y: cy).scaledBy(x: 1, y: lid).translatedBy(x: -cx, y: -cy)
                : .identity
            let bend: Double
            if case .capsule = p.signs[i] {
                bend = 1
            } else {
                bend = smooth(0.04, 0.18, (abs(p0.x - p1.x) + abs(p2.x - p1.x)) / h)
            }
            let sy = tall / h
            let sx = (e.w / w + sy) / 2
            if 1 - bend > 0.01 {
                switch p.signs[i] {
                case let .lines(line?):
                    func at(_ q: V) -> V { V(cx + q.x * h * sx, cy + q.y * h * sy) }
                    visit(EyeMark(kind: .polyline(at(line.p0), at(line.p1), at(line.p2), width: max(line.w * w * sx, 1.2 / px)),
                                  opacity: 1 - bend, lid: squash))
                case let .rect(x, y, hw0, hh0, rx):
                    let hw = w * hw0 * sx
                    let hh = h * hh0 * sy
                    let rect = CGRect(x: cx + x * h * sx - hw, y: cy + y * h * sy - hh, width: hw * 2, height: hh * 2)
                    visit(EyeMark(kind: .block(rect, radius: hw * rx), opacity: 1 - bend, lid: squash))
                default:
                    break
                }
            }
            if bend > 0.01 {
                visit(EyeMark(kind: .polyline(p0, p1, p2, width: max(e.w, 1.2 / px)), opacity: bend, lid: squash))
            }
        }
    }

    /// Both eyes as one filled path in body units (y up), for single-colour drawings.
    static func eyeShapes(_ p: Pose, _ face: BotFaceStyle, px: Double) -> CGPath {
        let proj = project(p, facing: facing)
        let path = CGMutablePath()
        forEachEyeMark(p, face, px: px) { mark in
            guard mark.opacity > 0.5 else { return }
            path.addPath(mark.shape, transform: proj.front)
        }
        return path
    }

    /// A body-unit path (y up) mapped into `rect` the way a still of that size draws it (y down).
    static func restPath(in rect: CGRect, _ make: () -> CGPath) -> CGPath {
        let px = pointsPerUnit(min(rect.width, rect.height))
        var t = CGAffineTransform(a: px, b: 0, c: 0, d: -px, tx: rect.midX, ty: rect.midY)
        let path = make()
        return path.copy(using: &t) ?? path
    }
}

/// The Bot Cubo's silhouette at rest, sized as its avatar of the same box: a backing for group
/// avatars and a mask for anything that must follow the cube.
struct BotCuboSilhouette: Shape {
    /// Points added around the body.
    var grow: CGFloat = 0

    func path(in rect: CGRect) -> Path {
        let side = min(rect.width, rect.height)
        let inset = grow / BotCubo.pointsPerUnit(side)
        return Path(BotCubo.restPath(in: rect) { BotCubo.outline(BotCubo.restProjection, inset: -Double(inset)) })
    }
}

// MARK: - Playback

/// A Bot's face in motion, as the desktop's `CuboPlayer`: while it plays, the engine runs its
/// clips (interruptions blend in, timed clips hand back to idle, idle itself lives on); when it
/// stops, the last frame eases back to the still in `returnTime`, after which the pose is exactly
/// `Pose.rest`. The clock only moves with drawn frames, at most 50 ms a frame.
@MainActor
final class BotCuboPlayer {
    let face: BotFaceStyle
    let seed: UInt32
    private let persona: BotCubo.Persona
    private var time = 0.0
    private var since = 0.0
    private var state = BotCubo.State.idle
    private var requested = BotCubo.State.idle
    private var variant: UInt32 = 0
    private var entries = InlineArray<15, UInt32>(repeating: 0)
    private var origin: BotCubo.Pose?
    private var active = false
    private var returning: (at: Double, pose: BotCubo.Pose)?
    private var lastDate: Date?

    init(face: BotFaceStyle, seed: UInt32) {
        self.face = face
        self.seed = seed
        persona = BotCubo.Persona(face: face, seed: seed)
    }

    /// Whether frames still change: playing, or on the way back to the still.
    var needsTick: Bool { active || returning != nil }

    /// The frame for `date`: the clock advances by the time since the last frame, then the state applies.
    func frame(at date: Date, state: BotCubo.State, playing: Bool) -> BotCubo.Pose {
        if let lastDate { advance(min(max(date.timeIntervalSince(lastDate), 0), 0.05)) }
        lastDate = date
        update(state: state, playing: playing)
        return pose()
    }

    /// A new state or a stop. While playing, only a change of the state asked for starts a clip.
    func update(state next: BotCubo.State, playing: Bool) {
        if playing {
            if !active {
                entries = InlineArray(repeating: 0)
                enter(.idle)
                since = time
                origin = nil
                returning = nil
                requested = .idle
                active = true
            }
            guard next != requested else { return }
            requested = next
            if next != state {
                origin = pose()
                enter(next)
                since = time
            }
        } else if active {
            returning = (time, pose())
            active = false
            origin = nil
            requested = .idle
        }
    }

    func advance(_ dt: Double) {
        guard dt.isFinite else { return }
        let end = time + max(dt, 0)
        if active, let d = state.duration(variant), end >= since + d {
            time = since + d
            origin = pose()
            enter(.idle)
            since = time
        }
        if !active, let r = returning, end - r.at >= BotCubo.returnTime { returning = nil }
        time = end
    }

    func pose() -> BotCubo.Pose {
        if active {
            let t = time - since
            var p = persona.sample(state, variant: variant, t: t, time: time)
            if let origin {
                if t < state.blend { p = .blend(origin, p, out(t / state.blend)) }
                if state.blinkIn { p.both(blink(t - 0.02)) }
            }
            return p
        }
        let rest = BotCubo.Pose.rest(face)
        guard let r = returning else { return rest }
        return .blend(r.pose, rest, cubic((time - r.at) / BotCubo.returnTime))
    }

    private func enter(_ next: BotCubo.State) {
        state = next
        let n = next.variants
        let count = entries[next.rawValue]
        variant = (count + persona.seed % n) % n
        entries[next.rawValue] = (count + 1) % n
    }
}

// MARK: - Glyph

extension BotCubo {
    /// The Bot Cubo as a one-colour glyph (the tab bar's and the sidebar's Bot mark), drawn in a
    /// `side`-point square of a y-down context: the soft cube at rest, `width` points across.
    /// Selected: the ink solid, with the seams between the three faces and the eyes cut through.
    /// Not selected: the silhouette as a `stroke`-point line, its edge where the solid one's is, the
    /// seams finer, the eyes filled.
    static func drawGlyph(in ctx: CGContext, side: CGFloat, face: BotFaceStyle, selected: Bool, ink: CGColor,
                          width: CGFloat = 21, stroke: CGFloat = 2, seam: CGFloat = 1.1) {
        let proj = restProjection
        let ext = extent(facing)
        let s = width / CGFloat(2 * ext.x)
        ctx.saveGState()
        defer { ctx.restoreGState() }
        ctx.translateBy(x: side / 2, y: side / 2)
        ctx.scaleBy(x: s, y: -s)
        ctx.setFillColor(ink)
        ctx.setStrokeColor(ink)
        ctx.setLineCap(.round)
        ctx.setLineJoin(.round)
        let eyes = eyeShapes(.rest(face), face, px: Double(s))
        let outline = outline(proj)
        func seams(width: CGFloat, within clip: CGPath) {
            ctx.saveGState()
            ctx.addPath(clip)
            ctx.clip()
            ctx.setLineWidth(width / s)
            for i in 0..<proj.faceCount { ctx.addPath(facePath(proj.faces[i])) }
            ctx.strokePath()
            ctx.restoreGState()
        }
        if selected {
            ctx.addPath(outline)
            ctx.fillPath()
            ctx.setBlendMode(.destinationOut)
            seams(width: seam, within: outline)
            ctx.addPath(eyes)
            ctx.fillPath()
            ctx.setBlendMode(.normal)
        } else {
            let line = BotCubo.outline(proj, inset: Double(stroke / 2 / s))
            ctx.setLineWidth(stroke / s)
            ctx.addPath(line)
            ctx.strokePath()
            seams(width: seam * 1.2, within: line)
            ctx.addPath(eyes)
            ctx.fillPath()
        }
    }
}
