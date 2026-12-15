import SwiftUI

/// Cadrega's run glyph (apps/renderer/src/RunProgressGlyph.tsx): block glyphs from ❘ to ▟ drawn one
/// frame at a time, each run on its own schedule of six scale variants, one run in twenty on the
/// classic 120 ms cycle. It stands wherever a turn is at work, in place of a spinner. Thirty steps
/// a second while it moves; `▚`, still, when the run rests or motion is reduced.
///
/// The glyphs are drawn, not typed: the three bars and the ten quadrant blocks on the full block's
/// own grid, so every frame is centred on the same ink whatever fonts the phone has (the desktop
/// measures each glyph's ink to the same end).
struct RunProgressGlyphView: View {
    /// A turn is at work: it moves.
    var active = true
    var runID: String? = nil
    /// When the run began (ms since the epoch), so a glyph shown again resumes its schedule.
    var startedAt: Double? = nil
    /// The glyph's height at scale 1.
    var size: CGFloat = 14
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isLiveSurface) private var isLiveSurface
    @State private var shownAt = Date()

    var body: some View {
        let key = RunProgressGlyph.runKey(runID: runID, startedAt: startedAt)
        Group {
            if active, isLiveSurface, !reduceMotion {
                TimelineView(.animation(minimumInterval: 1.0 / 30)) { context in
                    let began = startedAt.map { $0 / 1000 } ?? shownAt.timeIntervalSince1970
                    RunGlyphCanvas(frame: RunProgressGlyph.frame(runKey: key, at: (context.date.timeIntervalSince1970 - began) * 1000), size: size)
                }
            } else {
                RunGlyphCanvas(frame: RunProgressGlyph.restFrame, size: size)
            }
        }
        // The box of the largest frame, so the glyph's breath moves nothing around it.
        .frame(width: size * 1.05, height: size * 1.36)
        .accessibilityElement()
        .accessibilityLabel(active ? "Al lavoro" : "")
        .accessibilityHidden(!active)
    }
}

/// One frame of the glyph, in the ink of the text it stands with.
private struct RunGlyphCanvas: View {
    var frame: RunProgressGlyph.Frame
    var size: CGFloat

    var body: some View {
        Canvas { context, bounds in
            // The full block's cell: three fifths as wide as it is tall, as a block is set.
            let cell = CGSize(width: size * 0.6, height: size)
            var layer = context
            layer.translateBy(x: bounds.width / 2, y: bounds.height / 2)
            layer.scaleBy(x: frame.scale, y: frame.scale)
            layer.fill(Self.path(frame.glyphIndex, in: CGRect(x: -cell.width / 2, y: -cell.height / 2, width: cell.width, height: cell.height)), with: .foreground)
        }
    }

    /// The glyph's ink in the block's cell: a bar of its weight, or its quadrants.
    static func path(_ index: Int, in cell: CGRect) -> Path {
        var path = Path()
        switch index {
        case 0, 1, 2:
            // ❘ ❙ ❚: light, medium and heavy vertical bars.
            let width = cell.width * [0.14, 0.28, 0.46][index]
            path.addRect(CGRect(x: cell.midX - width / 2, y: cell.minY + cell.height * 0.06, width: width, height: cell.height * 0.88))
        default:
            // ▖ ▗ ▘ ▙ ▚ ▛ ▜ ▝ ▞ ▟: upper left, upper right, lower left, lower right.
            let quadrants: [[Bool]] = [
                [false, false, true, false], [false, false, false, true], [true, false, false, false], [true, false, true, true],
                [true, false, false, true], [true, true, true, false], [true, true, false, true], [false, true, false, false],
                [false, true, true, false], [false, true, true, true],
            ]
            let on = quadrants[min(max(index - 3, 0), quadrants.count - 1)]
            let half = CGSize(width: cell.width / 2, height: cell.height / 2)
            for (i, filled) in on.enumerated() where filled {
                path.addRect(CGRect(x: cell.minX + (i % 2 == 1 ? half.width : 0), y: cell.minY + (i >= 2 ? half.height : 0), width: half.width, height: half.height))
            }
        }
        return path
    }
}
