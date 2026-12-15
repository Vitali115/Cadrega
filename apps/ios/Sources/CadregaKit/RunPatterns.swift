import Foundation

/// A sample of the desktop sidebar's nine-dot run indicator (renderer/src/runPatterns.ts).
struct RunDot: Equatable {
    let opacity: Double
    var scale: Double = 1

    static func reducedMotion(_ index: Int) -> Self {
        Self(opacity: index == 4 ? 0 : 0.6)
    }
}

struct RunPattern: Equatable {
    let id: Int
    let name: String
    let duration: Double

    static let all: [Self] = [
        Self(id: 1, name: "Attuale", duration: 1.05),
        Self(id: 2, name: "Orbita e nucleo", duration: 1.05),
        Self(id: 3, name: "Doppia cometa", duration: 1.2),
        Self(id: 4, name: "Cometa lunga", duration: 1.5),
        Self(id: 5, name: "Lettura", duration: 1.8),
        Self(id: 6, name: "Serpente", duration: 1.6),
        Self(id: 7, name: "Spirale", duration: 2.2),
        Self(id: 8, name: "Diagonale", duration: 1.2),
        Self(id: 9, name: "Righe", duration: 1.0),
        Self(id: 10, name: "Scanner", duration: 1.4),
        Self(id: 11, name: "Onda", duration: 1.3),
        Self(id: 12, name: "Implosione", duration: 1.3),
        Self(id: 13, name: "Croce e X", duration: 1.6),
        Self(id: 14, name: "Scacchiera", duration: 1.1),
        Self(id: 15, name: "Respiro", duration: 2.6),
        Self(id: 16, name: "Scintille", duration: 1),
        Self(id: 17, name: "Pioggia", duration: 1),
        Self(id: 18, name: "Equalizzatore", duration: 1),
        Self(id: 19, name: "Riempimento", duration: 3.0),
        Self(id: 20, name: "Lancetta", duration: 2.4),
        Self(id: 21, name: "Elica", duration: 1.6),
        Self(id: 23, name: "Tetris", duration: 3.4),
        Self(id: 24, name: "Rimbalzo", duration: 1),
        Self(id: 25, name: "Radar", duration: 1.8),
        Self(id: 26, name: "Marea", duration: 1.8),
        Self(id: 27, name: "Forme", duration: 4.2),
        Self(id: 28, name: "Angoli e lati", duration: 1.6),
        Self(id: 29, name: "Sinusoide", duration: 1.3),
        Self(id: 30, name: "Livello", duration: 2.6),
        Self(id: 32, name: "Lucciole", duration: 1),
    ]

    private static let original = [3, 6, 7, 8, 5, 2, 1, 0]
    private static let ring = [0, 1, 2, 5, 8, 7, 6, 3]
    private static let tetris = [6, 8, 7, 3, 5, 4, 1, 0, 2]
    private static let shapes = ["000010000", "010111010", "101010101", "111111111", "111101111", "101000101", "010101010"]
        .map { $0.map { $0 == "1" ? 1.0 : 0.0 } }

    func dot(_ i: Int, elapsed: Double) -> RunDot {
        let t = max(0, elapsed)
        let p = fraction(t / duration)
        let column = i % 3, row = i / 3
        let c = Double(column), r = Double(row)
        let x = c - 1, y = r - 1
        let tau = 2 * Double.pi
        let wave = 0.5 - 0.5 * cos(tau * p)
        let distance = abs(x) + abs(y)
        let brightness: Double
        var scale = 1.0

        switch id {
        case 1, 2:
            if let k = Self.original.firstIndex(of: i) {
                brightness = keyframe((t + Double(k) * 0.13) / 1.05)
            } else if id == 2 {
                brightness = 0.25 + 0.6 * wave
            } else {
                return RunDot(opacity: 0)
            }
        case 3, 4:
            if let k = Self.ring.firstIndex(of: i) {
                let cycle = id == 3 ? 4.0 : 8.0
                let d = fraction((p * 8 - Double(k)) / cycle) * cycle
                let edge = cycle - 0.4
                brightness = d > edge ? (d - edge) / 0.4 : pow(linear(d, id == 3 ? 2.4 : 6.5), id == 3 ? 1.4 : 1.8)
            } else {
                brightness = 0
            }
        case 5: brightness = sequence([0, 1, 2, 3, 4, 5, 6, 7, 8], p, i, 0.3)
        case 6: brightness = sequence([0, 1, 2, 5, 4, 3, 6, 7, 8], p, i, 0.32)
        case 7:
            let k = [0, 1, 2, 5, 8, 7, 6, 3, 4].firstIndex(of: i)!
            brightness = pow(linear(abs(Double(k) - 8 * wave), 1.6), 1.2)
        case 8: brightness = keyframe(p - (c + r) * 0.11)
        case 9: brightness = keyframe(p - r * 0.17)
        case 10: brightness = pow(linear(abs(c - 2 * wave), 1.1), 1.3)
        case 11: brightness = keyframe(p - distance * 0.15)
        case 12: brightness = keyframe(p - (2 - distance) * 0.15)
        case 13:
            let s = smooth(0.5 + 1.3 * cos(tau * p))
            brightness = i == 4 ? 1 : (x == 0 || y == 0 ? s : 1 - s)
        case 14:
            let s = smooth(0.5 + 1.4 * cos(tau * p))
            brightness = (column + row).isMultiple(of: 2) ? 1 - s : s
        case 15:
            let e = 0.5 - 0.5 * cos(tau * (p - distance * 0.035))
            brightness = pow(e, 1.3)
            scale = 0.72 + 0.36 * e
        case 16:
            let period = 0.75 + hash(Double(i)) * 0.9
            brightness = pow(max(0, sin(tau * (t / period + hash(Double(i + 17))))), 5)
        case 17:
            let d = fraction(t / [0.95, 1.3, 1.1][column] + [0, 0.45, 0.7][column]) * 4.2 - 0.9 - r
            brightness = d >= 0 ? linear(d, 1.7) : linear(-d, 0.45)
        case 18:
            let carrier = 0.5 + 0.5 * sin(tau * t / [0.9, 0.7, 1.1][column] + c * 2.1)
            let modulation = 0.65 + 0.35 * sin(tau * t / [1.7, 1.3, 2.1][column] + c)
            brightness = clamp(0.3 + 2.7 * carrier * modulation - (2 - r))
        case 19:
            let k = Double([4, 0, 8, 2, 6, 1, 7, 3, 5].firstIndex(of: i)!) / 9
            brightness = smooth((p - 0.02 - k * 0.42) / 0.04) * (1 - smooth((p - 0.55 - k * 0.4) / 0.06))
        case 20:
            let u = p * 8, s = floor(u) + smooth((fraction(u) - 0.72) / 0.28)
            if let k = [1, 2, 5, 8, 7, 6, 3, 0].firstIndex(of: i) {
                let d = abs(Double(k) - s).truncatingRemainder(dividingBy: 8)
                brightness = linear(min(d, 8 - d), 1)
            } else { brightness = 1 }
        case 21:
            let u = p * 4, angle = (floor(u) + smooth((fraction(u) - 0.45) / 0.55)) * (.pi / 4)
            let d = abs((atan2(y, x) - angle).truncatingRemainder(dividingBy: .pi))
            brightness = i == 4 ? 1 : linear(min(d, .pi - d), .pi / 4)
        case 23:
            if p >= 0.75 {
                let q = (p - 0.75) / 0.25
                brightness = q < 0.45 ? (Int(q * 8).isMultiple(of: 2) ? 1 : 0.3) : 1 - smooth((q - 0.45) / 0.5)
            } else {
                let step = p / (0.75 / 9)
                let j = Int(step), u = fraction(step)
                let target = Self.tetris[j]
                let fall = -1 + Double(target / 3 + 1) * min(1, u * u * 1.15)
                if Self.tetris.firstIndex(of: i)! < j { brightness = 1 }
                else { brightness = column == target % 3 ? linear(abs(r - fall), 0.65) : 0 }
            }
        case 24:
            brightness = pow(linear(hypot(c - triangle(t / 1.35) * 2, r - triangle(t / 0.95) * 2), 1.05), 1.4)
        case 25:
            let d = fraction(p - fraction(atan2(x, -y) / tau))
            let b = pow(linear(d, 0.42), 1.5)
            let target = [2, 6, 8, 0, 5, 1][Int(floor(t / 1.8).truncatingRemainder(dividingBy: 6))]
            brightness = i == 4 ? 0.7 : (i == target ? max(b, linear(d, 0.95)) : b)
        case 26:
            let d = r - (-1.3 + 5 * p - c * 0.32)
            brightness = exp(-d * d / (2 * 0.42 * 0.42))
        case 27:
            let s = p * Double(Self.shapes.count), a = Int(s)
            let m = smooth((fraction(s) - 0.62) / 0.38)
            brightness = Self.shapes[a][i] * (1 - m) + Self.shapes[(a + 1) % Self.shapes.count][i] * m
        case 28: brightness = sequence([0, 2, 8, 6, 1, 5, 7, 3], p, i, 0.24)
        case 29: brightness = linear(abs(r - (1 + sin(tau * (p + c * 0.17)) * 1.05)), 0.8)
        case 30:
            let level = p < 0.45 ? 3 * smooth(p / 0.45) : (p < 0.55 ? 3 : 3 - 3 * smooth((p - 0.55) / 0.45))
            brightness = clamp(level - (2 - r))
        case 32:
            func glow(_ cx: Double, _ cy: Double) -> Double {
                exp(-(pow(c - cx, 2) + pow(r - cy, 2)) / 0.45)
            }
            brightness = clamp(glow(1 + cos(tau * t / 1.7) * 1.1, 1 + sin(tau * t / 1.15) * 1.1)
                             + glow(1 + cos(tau * t / 1.3 + 2) * 1.1, 1 + sin(tau * t / 1.9 + 1) * 1.1))
        default: preconditionFailure("Unknown run pattern")
        }
        return RunDot(opacity: 0.17 + 0.83 * clamp(brightness), scale: scale)
    }
}

private func fraction(_ x: Double) -> Double { x - floor(x) }
private func clamp(_ x: Double) -> Double { min(1, max(0, x)) }
private func linear(_ d: Double, _ width: Double) -> Double { max(0, 1 - d / width) }
private func triangle(_ u: Double) -> Double { 1 - abs(2 * fraction(u) - 1) }
private func hash(_ n: Double) -> Double { fraction(sin(n * 12.9898 + 78.233) * 43758.5453) }
private func smooth(_ x: Double) -> Double {
    let u = clamp(x)
    return u * u * (3 - 2 * u)
}
private func keyframe(_ phase: Double) -> Double {
    let x = fraction(phase)
    if x < 0.35 { return x / 0.35 }
    if x < 0.7 { return 1 - (x - 0.35) / 0.35 * 0.94 }
    return 0.06 * (1 - (x - 0.7) / 0.3)
}
private func sequence(_ order: [Int], _ p: Double, _ i: Int, _ width: Double) -> Double {
    guard let k = order.firstIndex(of: i) else { return 0 }
    let x = fraction(p - Double(k) / Double(order.count))
    return x < 0.03 ? x / 0.03 : max(0, 1 - (x - 0.03) / width)
}

struct RunSlotKey: Hashable {
    let computerID: String
    let runID: String?
    let fallbackID: String?

    init(computerID: String, chat: Conversation) {
        self.computerID = computerID
        runID = chat.runID
        fallbackID = runID == nil ? chat.id : nil
    }
}

struct RunSlot: Equatable {
    let pattern: RunPattern
    let start: TimeInterval
}

@MainActor
final class RunSlots {
    private(set) var assigned: [RunSlotKey: RunSlot] = [:]

    func runSlot(_ key: RunSlotKey) -> RunSlot {
        if let slot = assigned[key] { return slot }
        let counts = Dictionary(assigned.values.map { ($0.pattern.id, 1) }, uniquingKeysWith: +)
        let least = RunPattern.all.map { counts[$0.id, default: 0] }.min()!
        let free = RunPattern.all.filter { counts[$0.id, default: 0] == least }
        let slot = RunSlot(pattern: free.randomElement()!, start: ProcessInfo.processInfo.systemUptime)
        assigned[key] = slot
        return slot
    }

    func keepRunSlots(_ live: Set<RunSlotKey>) {
        assigned = assigned.filter { live.contains($0.key) }
    }
}

extension ComputerHub {
    var liveRunSlotKeys: Set<RunSlotKey> {
        var live = Set<RunSlotKey>()
        for computer in computers {
            for chat in computer.conversations {
                let pulse = computer.pulses[chat.id]?.doing
                if chat.runID != nil || chat.state.isWorking || chat.orchestraAtWork
                    || (chat.isBotLike && pulse.map { !$0.isEmpty && $0 != "idle" } == true) {
                    live.insert(RunSlotKey(computerID: computer.id, chat: chat))
                }
            }
        }
        return live
    }
}

enum RunDotsKind: Equatable {
    case running(RunSlotKey), failed, stopped, done

    static func ended(_ chat: Conversation, completed: Bool) -> Self? {
        if chat.state == .failed { return .failed }
        if chat.state == .interrupted { return .stopped }
        return completed ? .done : nil
    }

    init?(entry: ChatEntry) {
        switch entry.status {
        case .running: self = .running(RunSlotKey(computerID: entry.computerID, chat: entry.conversation))
        case .attention: return nil
        case .inactive, .done:
            guard let kind = Self.ended(entry.conversation, completed: entry.status == .done) else { return nil }
            self = kind
        }
    }

    func stillOpacity(at i: Int) -> Double {
        switch self {
        case .running: RunDot.reducedMotion(i).opacity
        case .failed: [0, 2, 4, 6, 8].contains(i) ? 0.95 : 0
        case .stopped: 0.26
        case .done: (3...5).contains(i) ? 0.42 : 0
        }
    }
}
