import SwiftUI

// The marks of what works in a chat (apps/renderer AgentAvatar.tsx): a Claude subagent as one of
// Claude Code's pixel creatures, stepping while it works; any other agent as a shape of the
// generic family, its centre breathing; a background process as a prompt whose cursor blinks.

/// An agent's own mark, drawn from its execution's id: the same creature or shape, in the same
/// colour, as the desktop draws for it.
struct AgentAvatarView: View {
    var id: String
    /// The provider that runs the agent: Claude's are creatures, the rest shapes.
    var provider: ProviderID?
    var size: CGFloat = 16
    /// It works now: it moves.
    var live = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isLiveSurface) private var isLiveSurface

    var body: some View {
        Group {
            if provider == .claude {
                let drawn = AgentMarks.creature(for: id)
                let creature = AgentMarks.creatures[drawn.index]
                if live, isLiveSurface, !reduceMotion {
                    TimelineView(.periodic(from: .now, by: 0.4)) { context in
                        PixelFrame(rows: AgentMarks.stepFrame(at: context.date.timeIntervalSinceReferenceDate) == 0 ? creature.rows : creature.stepped, colour: Color(hex: drawn.colour))
                    }
                } else {
                    PixelFrame(rows: creature.rows, colour: Color(hex: drawn.colour))
                }
            } else {
                GenericAgentMark(id: id, live: live && !reduceMotion)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// One frame of a creature: its pixels as whole rectangles on the 24-point grid.
private struct PixelFrame: View {
    var rows: [String]
    var colour: Color

    var body: some View {
        Canvas { context, bounds in
            let scale = min(bounds.width, bounds.height) / 24
            var path = Path()
            for rect in AgentMarks.pixels(rows) {
                path.addRect(CGRect(x: rect.minX * scale, y: rect.minY * scale, width: rect.width * scale, height: rect.height * scale))
            }
            context.fill(path, with: .color(colour))
        }
    }
}

/// A shape of the generic family in its gradient, with a white centre that breathes while the
/// agent works.
private struct GenericAgentMark: View {
    var id: String
    var live: Bool

    var body: some View {
        let drawn = AgentMarks.shape(for: id)
        let shape = GenericAgentShape(index: drawn.index)
        GeometryReader { proxy in
            let scale = min(proxy.size.width, proxy.size.height) / 24
            let centre = GenericAgentShape.dot(drawn.index)
            ZStack(alignment: .topLeading) {
                shape.fill(LinearGradient(colors: [Color(hex: drawn.colours.0), Color(hex: drawn.colours.1)], startPoint: .topLeading, endPoint: .bottomTrailing),
                           style: FillStyle(eoFill: drawn.index == 3))
                Circle()
                    .fill(Color.white.opacity(0.9))
                    .frame(width: 4.6 * scale, height: 4.6 * scale)
                    .phaseAnimator(live ? [1.0, 0.45] : [1.0]) { dot, phase in
                        dot.scaleEffect(0.7 + 0.3 * phase).opacity(0.35 + 0.65 * phase)
                    } animation: { _ in .easeInOut(duration: 0.8) }
                    .offset(x: (centre.x - 2.3) * scale, y: (centre.y - 2.3) * scale)
            }
        }
    }
}

/// The twelve generic shapes on the 24-point grid (AgentAvatar.tsx `SHAPES`), in their order.
struct GenericAgentShape: Shape {
    var index: Int

    /// Where a shape's white centre sits.
    static func dot(_ index: Int) -> CGPoint {
        switch index {
        case 5: CGPoint(x: 12, y: 12.4)
        case 7: CGPoint(x: 12, y: 13.2)
        case 10: CGPoint(x: 12, y: 14.6)
        default: CGPoint(x: 12, y: 12)
        }
    }

    private static func around(_ count: Int, radius: CGFloat, size: CGFloat, start: CGFloat = -90) -> Path {
        var path = Path()
        for i in 0..<count {
            let a = (start + 360 / CGFloat(count) * CGFloat(i)) * .pi / 180
            path.addEllipse(in: CGRect(x: 12 + radius * cos(a) - size, y: 12 + radius * sin(a) - size, width: size * 2, height: size * 2))
        }
        return path
    }

    private static func polygon(_ count: Int, radius: CGFloat, start: CGFloat = -90) -> Path {
        var path = Path()
        for i in 0..<count {
            let a = (start + 360 / CGFloat(count) * CGFloat(i)) * .pi / 180
            let point = CGPoint(x: 12 + radius * cos(a), y: 12 + radius * sin(a))
            if i == 0 { path.move(to: point) } else { path.addLine(to: point) }
        }
        path.closeSubpath()
        return path
    }

    private static func rotated(_ path: Path, _ degrees: CGFloat) -> Path {
        path.applying(CGAffineTransform(translationX: 12, y: 12).rotated(by: degrees * .pi / 180).translatedBy(x: -12, y: -12))
    }

    static let units: [Path] = [
        // six petals
        [0, 60, 120, 180, 240, 300].reduce(into: Path()) { path, angle in
            path.addPath(rotated(Path(ellipseIn: CGRect(x: 9.1, y: 0.9, width: 5.8, height: 10.8)), angle))
        },
        // a diamond
        rotated(Path(roundedRect: CGRect(x: 5, y: 5, width: 14, height: 14), cornerRadius: 2.6), 45),
        around(4, radius: 5.4, size: 4.4),
        // a ring (filled even-odd)
        Path(SVGPath.path("M12 2.6a9.4 9.4 0 1 1 0 18.8 9.4 9.4 0 0 1 0-18.8Zm0 4.6a4.8 4.8 0 1 0 0 9.6 4.8 4.8 0 0 0 0-9.6Z")),
        Path(SVGPath.path("M12 2.4 20.4 7.2v9.6L12 21.6 3.6 16.8V7.2Z")),
        Path(SVGPath.path("M12 2.6l2.7 5.9 6.4.7-4.8 4.3 1.3 6.3L12 16.6l-5.6 3.2 1.3-6.3-4.8-4.3 6.4-.7Z")),
        {
            var path = around(8, radius: 6.8, size: 2.7)
            path.addEllipse(in: CGRect(x: 7, y: 7, width: 10, height: 10))
            return path
        }(),
        {
            var path = Path()
            path.move(to: CGPoint(x: 12, y: 3.2))
            path.addLine(to: CGPoint(x: 20.6, y: 18.2))
            path.addLine(to: CGPoint(x: 3.4, y: 18.2))
            path.closeSubpath()
            return path.strokedPath(StrokeStyle(lineWidth: 2.6, lineJoin: .round)).union(path)
        }(),
        around(3, radius: 5, size: 4.7),
        rotated(Path(roundedRect: CGRect(x: 2.4, y: 7.4, width: 19.2, height: 9.2), cornerRadius: 4.6), -45),
        Path(SVGPath.path("M12 2.4c2.4 3 7.6 8.2 7.6 12.4a7.6 7.6 0 0 1-15.2 0c0-4.2 5.2-9.4 7.6-12.4Z")),
        polygon(8, radius: 9.8, start: -112.5),
    ]

    func path(in rect: CGRect) -> Path {
        let scale = min(rect.width, rect.height) / 24
        let unit = Self.units[min(max(index, 0), Self.units.count - 1)]
        return unit.applying(CGAffineTransform(translationX: rect.midX - 12 * scale, y: rect.midY - 12 * scale).scaledBy(x: scale, y: scale))
    }
}

/// Background work started by a tool: a prompt, `>_`, whose cursor blinks while it runs
/// (AgentAvatar.tsx `ProcessMark`, the shell's glyph).
struct ProcessGlyphView: View {
    var size: CGFloat = 16
    var live = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isLiveSurface) private var isLiveSurface

    private static let chevron = Path(SVGPath.path("m7.4 8.6 3.2 3.2-3.2 3.2"))
    private static let cursor = Path(SVGPath.path("M12.9 15.6h3.9"))

    var body: some View {
        let scale = size / 24
        let transform = CGAffineTransform(scaleX: scale, y: scale)
        let style = StrokeStyle(lineWidth: 1.9 * scale, lineCap: .round, lineJoin: .round)
        ZStack {
            RoundedRectangle(cornerRadius: 6 * scale, style: .circular)
                .fill(Color.ink.opacity(0.10))
                .overlay {
                    RoundedRectangle(cornerRadius: 6 * scale, style: .circular)
                        .stroke(Color.ink.opacity(0.16), lineWidth: scale)
                }
                .frame(width: 21 * scale, height: 21 * scale)
            Self.chevron.applying(transform).stroke(style: style)
            if live, isLiveSurface, !reduceMotion {
                TimelineView(.periodic(from: .now, by: 0.55)) { context in
                    Self.cursor.applying(transform).stroke(style: style)
                        .opacity(Int((context.date.timeIntervalSinceReferenceDate / 0.55).rounded(.down)) % 2 == 0 ? 1 : 0.15)
                }
            } else {
                Self.cursor.applying(transform).stroke(style: style)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}
