import SwiftUI

extension PullRequestTone {
    /// The desktop's tone for this appearance (apps/renderer/src/pull-requests.css).
    func color(_ scheme: ColorScheme) -> Color {
        let (hex, alpha) = color(dark: scheme == .dark)
        return Color(hex: hex, opacity: alpha)
    }
}

extension PullRequestGlyphShape {
    /// The glyph in its 20 × 20 box, built once from the desktop's outlines.
    static let unitPaths: [PullRequestGlyphShape: Path] = Dictionary(uniqueKeysWithValues: allCases.map { shape in
        var path = Path()
        for data in shape.outlines { path.addPath(Path(SVGPath.path(data))) }
        return (shape, path.applying(CGAffineTransform(translationX: 2.87695, y: 2.45996)))
    })
}

/// One pull request's glyph, in the desktop's status tone: merged purple, closed red, the rest
/// grey; an open one read with its checks carries a dot, green when it can merge or passes,
/// yellow while it waits, red on a failure or a conflict.
struct PullRequestGlyph: View {
    var pr: PullRequest
    var size: CGFloat = 17
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let visual = pr.visual
        Canvas { context, bounds in
            let scale = min(bounds.width, bounds.height) / 20
            var layer = context
            layer.scaleBy(x: scale, y: scale)
            layer.fill(PullRequestGlyphShape.unitPaths[visual.glyph] ?? Path(), with: .color(visual.tone.color(scheme)))
            if let dot = visual.dot {
                layer.fill(Path(ellipseIn: CGRect(x: 15.141 - 3.141, y: 15.141 - 3.141, width: 6.282, height: 6.282)), with: .color(dot.color(scheme)))
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// A chat's pull request at a row's end, as the desktop's sidebar draws it: the number, then the
/// glyph; the number takes the glyph's own colour when it is merged or closed.
struct PullRequestBadge: View {
    var pr: PullRequest
    /// How many pull requests the chat has: past one, «+N» follows.
    var count = 1
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let visual = pr.visual
        HStack(spacing: 3) {
            Text(verbatim: "#\(pr.number)")
                .font(.system(size: 13).monospacedDigit())
                .foregroundStyle(visual.tone == .grey ? Color.inkSecondary : visual.tone.color(scheme))
            PullRequestGlyph(pr: pr, size: 17)
            if count > 1 {
                Text(verbatim: "+\(count - 1)").font(.system(size: 11)).foregroundStyle(Color.inkTertiary)
            }
        }
        .fixedSize()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Pull request \(pr.number), \(Self.spoken(visual))")
    }

    static func spoken(_ visual: PullRequestVisual) -> String {
        switch visual {
        case .open: "aperta"
        case .draft: "bozza"
        case .merged: "unita"
        case .closed: "chiusa"
        case .ready: "pronta da unire"
        case .successful: "controlli passati"
        case .inProgress: "controlli in corso"
        case .failing: "controlli non riusciti"
        }
    }
}

/// A pull request as a pill of its own (a chat's header, a sheet): glyph, number, and its state.
struct PullRequestPill: View {
    var pr: PullRequest
    @Environment(\.colorScheme) private var scheme
    @Environment(\.openURL) private var openURL

    var body: some View {
        Button {
            if let url = URL(string: pr.url) { openURL(url) }
        } label: {
            HStack(spacing: 5) {
                PullRequestGlyph(pr: pr, size: 16)
                Text(verbatim: "#\(pr.number)").font(.system(size: 13, weight: .medium).monospacedDigit())
                Text(pr.stateLabel).font(.system(size: 13)).foregroundStyle(Color.inkSecondary).lineLimit(1)
            }
            .foregroundStyle(pr.visual.tone == .grey ? Color.ink : pr.visual.tone.color(scheme))
            .padding(.horizontal, 10)
            .frame(height: 30)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.interactive(), in: .capsule)
        .accessibilityLabel("Pull request \(pr.number), \(PullRequestBadge.spoken(pr.visual)). Apre GitHub")
    }
}
