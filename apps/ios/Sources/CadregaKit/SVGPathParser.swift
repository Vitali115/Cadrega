import CoreGraphics
import Foundation

/// SVG path data read into moves, lines and cubic curves: enough of the grammar for the marks
/// (M L H V C S Q T A Z, absolute and relative, with the compact number forms icons are written in).
public enum SVGPath {
    public enum Element: Hashable, Sendable {
        case move(CGPoint)
        case line(CGPoint)
        case curve(to: CGPoint, control1: CGPoint, control2: CGPoint)
        case close
    }

    public static func parse(_ data: String) -> [Element] {
        var scanner = Scanner(data)
        var out: [Element] = []
        var current = CGPoint.zero
        var start = CGPoint.zero
        var quadraticControl: CGPoint?
        var lastControl: CGPoint?
        var command: Character = "M"
        while let next = scanner.command(or: command) {
            command = next
            let relative = command.isLowercase
            func point(_ x: CGFloat, _ y: CGFloat) -> CGPoint { relative ? CGPoint(x: current.x + x, y: current.y + y) : CGPoint(x: x, y: y) }
            var nextQuadratic: CGPoint?
            var control: CGPoint?
            switch command.uppercased() {
            case "M":
                guard let x = scanner.number(), let y = scanner.number() else { return out }
                current = point(x, y)
                start = current
                out.append(.move(current))
                // Pairs after a move are lines.
                command = relative ? "l" : "L"
            case "L":
                guard let x = scanner.number(), let y = scanner.number() else { return out }
                current = point(x, y)
                out.append(.line(current))
            case "H":
                guard let x = scanner.number() else { return out }
                current = CGPoint(x: relative ? current.x + x : x, y: current.y)
                out.append(.line(current))
            case "V":
                guard let y = scanner.number() else { return out }
                current = CGPoint(x: current.x, y: relative ? current.y + y : y)
                out.append(.line(current))
            case "C":
                guard let x1 = scanner.number(), let y1 = scanner.number(), let x2 = scanner.number(), let y2 = scanner.number(), let x = scanner.number(), let y = scanner.number() else { return out }
                let c1 = point(x1, y1), c2 = point(x2, y2), end = point(x, y)
                out.append(.curve(to: end, control1: c1, control2: c2))
                control = c2
                current = end
            case "S":
                guard let x2 = scanner.number(), let y2 = scanner.number(), let x = scanner.number(), let y = scanner.number() else { return out }
                let c1 = lastControl.map { CGPoint(x: 2 * current.x - $0.x, y: 2 * current.y - $0.y) } ?? current
                let c2 = point(x2, y2), end = point(x, y)
                out.append(.curve(to: end, control1: c1, control2: c2))
                control = c2
                current = end
            case "Q", "T":
                let q: CGPoint
                if command.uppercased() == "Q" {
                    guard let x = scanner.number(), let y = scanner.number() else { return out }
                    q = point(x, y)
                } else {
                    q = quadraticControl.map { CGPoint(x: 2 * current.x - $0.x, y: 2 * current.y - $0.y) } ?? current
                }
                nextQuadratic = q
                guard let x = scanner.number(), let y = scanner.number() else { return out }
                let end = point(x, y)
                let c1 = CGPoint(x: current.x + 2 / 3 * (q.x - current.x), y: current.y + 2 / 3 * (q.y - current.y))
                let c2 = CGPoint(x: end.x + 2 / 3 * (q.x - end.x), y: end.y + 2 / 3 * (q.y - end.y))
                out.append(.curve(to: end, control1: c1, control2: c2))
                current = end
            case "A":
                guard let rx = scanner.number(), let ry = scanner.number(), let rotation = scanner.number(), let large = scanner.flag(), let sweep = scanner.flag(), let x = scanner.number(), let y = scanner.number() else { return out }
                let end = point(x, y)
                out.append(contentsOf: arc(from: current, to: end, rx: rx, ry: ry, rotation: rotation, large: large, sweep: sweep))
                current = end
            case "Z":
                out.append(.close)
                current = start
            default:
                return out
            }
            quadraticControl = nextQuadratic
            lastControl = control
        }
        return out
    }

    /// The box the path's points fall in (control points included: a bound, not the tight one).
    public static func bounds(_ elements: [Element]) -> CGRect {
        var points: [CGPoint] = []
        for element in elements {
            switch element {
            case .move(let p), .line(let p): points.append(p)
            case .curve(let to, let c1, let c2): points.append(contentsOf: [to, c1, c2])
            case .close: break
            }
        }
        guard let first = points.first else { return .zero }
        var minX = first.x, maxX = first.x, minY = first.y, maxY = first.y
        for p in points {
            minX = min(minX, p.x); maxX = max(maxX, p.x); minY = min(minY, p.y); maxY = max(maxY, p.y)
        }
        return CGRect(x: minX, y: minY, width: maxX - minX, height: maxY - minY)
    }

    /// An elliptical arc as cubic curves (the SVG implementation notes' centre parameterization).
    static func arc(from p0: CGPoint, to p1: CGPoint, rx: CGFloat, ry: CGFloat, rotation: CGFloat, large: Bool, sweep: Bool) -> [Element] {
        var rx = abs(rx), ry = abs(ry)
        guard rx > 0, ry > 0, p0 != p1 else { return p0 == p1 ? [] : [.line(p1)] }
        let phi = rotation * .pi / 180
        let cosPhi = cos(phi), sinPhi = sin(phi)
        let dx = (p0.x - p1.x) / 2, dy = (p0.y - p1.y) / 2
        let x1 = cosPhi * dx + sinPhi * dy, y1 = -sinPhi * dx + cosPhi * dy
        let lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry)
        if lambda > 1 {
            rx *= sqrt(lambda)
            ry *= sqrt(lambda)
        }
        let numerator = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1
        let denominator = rx * rx * y1 * y1 + ry * ry * x1 * x1
        var factor = denominator == 0 ? 0 : sqrt(max(0, numerator / denominator))
        if large == sweep { factor = -factor }
        let cxp = factor * rx * y1 / ry, cyp = -factor * ry * x1 / rx
        let cx = cosPhi * cxp - sinPhi * cyp + (p0.x + p1.x) / 2
        let cy = sinPhi * cxp + cosPhi * cyp + (p0.y + p1.y) / 2
        func angle(_ ux: CGFloat, _ uy: CGFloat, _ vx: CGFloat, _ vy: CGFloat) -> CGFloat {
            let dot = ux * vx + uy * vy
            let length = sqrt(ux * ux + uy * uy) * sqrt(vx * vx + vy * vy)
            var a = acos(max(-1, min(1, length == 0 ? 1 : dot / length)))
            if ux * vy - uy * vx < 0 { a = -a }
            return a
        }
        let theta = angle(1, 0, (x1 - cxp) / rx, (y1 - cyp) / ry)
        var delta = angle((x1 - cxp) / rx, (y1 - cyp) / ry, (-x1 - cxp) / rx, (-y1 - cyp) / ry)
        if !sweep, delta > 0 { delta -= 2 * .pi } else if sweep, delta < 0 { delta += 2 * .pi }
        let segments = max(1, Int(ceil(abs(delta) / (.pi / 2) - 1e-9)))
        let step = delta / CGFloat(segments)
        let t = 4 / 3 * tan(step / 4)
        var out: [Element] = []
        var a = theta
        func at(_ angle: CGFloat) -> CGPoint {
            CGPoint(x: cx + rx * cos(angle) * cosPhi - ry * sin(angle) * sinPhi, y: cy + rx * cos(angle) * sinPhi + ry * sin(angle) * cosPhi)
        }
        func tangent(_ angle: CGFloat) -> CGPoint {
            CGPoint(x: -rx * sin(angle) * cosPhi - ry * cos(angle) * sinPhi, y: -rx * sin(angle) * sinPhi + ry * cos(angle) * cosPhi)
        }
        for index in 0..<segments {
            let b = a + step
            let from = at(a), to = index == segments - 1 ? p1 : at(b)
            let d0 = tangent(a), d1 = tangent(b)
            out.append(.curve(to: to, control1: CGPoint(x: from.x + t * d0.x, y: from.y + t * d0.y), control2: CGPoint(x: to.x - t * d1.x, y: to.y - t * d1.y)))
            a = b
        }
        return out
    }

    /// Reads commands, numbers and arc flags off path data.
    struct Scanner {
        private let bytes: ContiguousArray<CChar>
        private var index = 0
        init(_ text: String) { bytes = text.utf8CString }

        private mutating func skipSeparators() {
            while [9, 10, 13, 32, 44].contains(bytes[index]) { index += 1 }
        }

        mutating func command(or previous: Character) -> Character? {
            skipSeparators()
            let byte = bytes[index]
            guard byte != 0 else { return nil }
            if (65...90).contains(byte) || (97...122).contains(byte) {
                index += 1
                return Character(UnicodeScalar(UInt8(byte)))
            }
            return previous.uppercased() == "Z" ? nil : previous
        }

        mutating func number() -> CGFloat? {
            skipSeparators()
            return bytes.withUnsafeBufferPointer { buffer in
                let start = buffer.baseAddress! + index
                var end: UnsafeMutablePointer<CChar>?
                let value = strtod(start, &end)
                guard let end, end != start, value.isFinite else { return nil }
                index += start.distance(to: UnsafePointer(end))
                return CGFloat(value)
            }
        }

        mutating func flag() -> Bool? {
            skipSeparators()
            guard bytes[index] == 48 || bytes[index] == 49 else { return nil }
            defer { index += 1 }
            return bytes[index] == 49
        }
    }

    static func path(_ data: String) -> CGPath {
        let path = CGMutablePath()
        for element in parse(data) {
            switch element {
            case .move(let p): path.move(to: p)
            case .line(let p): path.addLine(to: p)
            case .curve(let p, let a, let b): path.addCurve(to: p, control1: a, control2: b)
            case .close: path.closeSubpath()
            }
        }
        return path
    }
}
