import SwiftUI

/// The tab bar's three marks, drawn once at the screen's scale:
/// 1. Home: soft rounded pentagon house with arched doorway (traced 1:1 from the iOS reference).
/// 2. Bots: Segretario as a monochrome Bot Cubo, the soft cube of the real Bots.
/// 3. Applicazioni (Artefatti): 2×2 rounded-squircle app grid (traced 1:1 from the iOS reference).
@MainActor
enum TabIcons {
    /// The icon's box, in points: what an SF Symbol fills in a tab bar.
    static let side: CGFloat = 26

    private static var cache: [String: UIImage] = [:]

    /// Home: soft rounded house silhouette with an arched doorway cutout at bottom center.
    /// Proportions matched 1:1 to reference (18.5 × 16.8 on 24×24 grid, shoulder at 36% height,
    /// doorway 24% wide starting at 72% height).
    static func home(selected: Bool) -> UIImage {
        cached("home/\(selected)") {
            let format = UIGraphicsImageRendererFormat()
            format.scale = 3
            let image = UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: format).image { renderer in
                let ctx = renderer.cgContext
                ctx.scaleBy(x: side / 24, y: side / 24)
                ctx.setStrokeColor(UIColor.black.cgColor)
                ctx.setFillColor(UIColor.black.cgColor)
                ctx.setLineCap(.round)
                ctx.setLineJoin(.round)

                // House outer contour (width 18.6: x 2.7..21.3, height 17.0: y 3.5..20.5).
                let outer = CGMutablePath()
                // Start just left of top roof peak, arc smoothly over the peak (12, 3.5)
                outer.move(to: CGPoint(x: 10.2, y: 4.55))
                outer.addQuadCurve(to: CGPoint(x: 13.8, y: 4.55), control: CGPoint(x: 12.0, y: 3.15))
                // Right roof slope to right shoulder (21.3, 9.7)
                outer.addLine(to: CGPoint(x: 20.15, y: 8.75))
                outer.addQuadCurve(to: CGPoint(x: 21.3, y: 11.1), control: CGPoint(x: 21.3, y: 9.55))
                // Right vertical wall down to rounded bottom-right corner
                outer.addLine(to: CGPoint(x: 21.3, y: 17.55))
                outer.addQuadCurve(to: CGPoint(x: 18.35, y: 20.5), control: CGPoint(x: 21.3, y: 20.5))

                if selected {
                    // Bottom-right floor into arched doorway cutout (x 9.65..14.35, arch top y 14.9)
                    outer.addLine(to: CGPoint(x: 14.85, y: 20.5))
                    outer.addQuadCurve(to: CGPoint(x: 14.35, y: 19.95), control: CGPoint(x: 14.35, y: 20.5))
                    outer.addLine(to: CGPoint(x: 14.35, y: 17.25))
                    outer.addArc(center: CGPoint(x: 12.0, y: 17.25), radius: 2.35, startAngle: 0, endAngle: .pi, clockwise: true)
                    outer.addLine(to: CGPoint(x: 9.65, y: 19.95))
                    outer.addQuadCurve(to: CGPoint(x: 9.15, y: 20.5), control: CGPoint(x: 9.65, y: 20.5))
                    outer.addLine(to: CGPoint(x: 5.65, y: 20.5))
                    outer.addQuadCurve(to: CGPoint(x: 2.7, y: 17.55), control: CGPoint(x: 2.7, y: 20.5))
                    outer.addLine(to: CGPoint(x: 2.7, y: 11.1))
                    outer.addQuadCurve(to: CGPoint(x: 3.85, y: 8.75), control: CGPoint(x: 2.7, y: 9.55))
                    outer.closeSubpath()
                    ctx.addPath(outer)
                    ctx.fillPath()
                } else {
                    // Stroked outline of the exact same silhouette with a crisp doorway arch.
                    let strokeOuter = CGMutablePath()
                    strokeOuter.move(to: CGPoint(x: 10.3, y: 4.95))
                    strokeOuter.addQuadCurve(to: CGPoint(x: 13.7, y: 4.95), control: CGPoint(x: 12.0, y: 3.7))
                    strokeOuter.addLine(to: CGPoint(x: 19.35, y: 8.95))
                    strokeOuter.addQuadCurve(to: CGPoint(x: 20.35, y: 11.1), control: CGPoint(x: 20.35, y: 9.65))
                    strokeOuter.addLine(to: CGPoint(x: 20.35, y: 17.35))
                    strokeOuter.addQuadCurve(to: CGPoint(x: 17.85, y: 19.85), control: CGPoint(x: 20.35, y: 19.85))
                    strokeOuter.addLine(to: CGPoint(x: 14.3, y: 19.85))
                    strokeOuter.addLine(to: CGPoint(x: 14.3, y: 16.9))
                    strokeOuter.addArc(center: CGPoint(x: 12.0, y: 16.9), radius: 2.3, startAngle: 0, endAngle: .pi, clockwise: true)
                    strokeOuter.addLine(to: CGPoint(x: 9.7, y: 19.85))
                    strokeOuter.addLine(to: CGPoint(x: 6.15, y: 19.85))
                    strokeOuter.addQuadCurve(to: CGPoint(x: 3.65, y: 17.35), control: CGPoint(x: 3.65, y: 19.85))
                    strokeOuter.addLine(to: CGPoint(x: 3.65, y: 11.1))
                    strokeOuter.addQuadCurve(to: CGPoint(x: 4.65, y: 8.95), control: CGPoint(x: 3.65, y: 9.65))
                    strokeOuter.closeSubpath()
                    ctx.setLineWidth(2.0)
                    ctx.addPath(strokeOuter)
                    ctx.strokePath()
                }
            }
            return image.withRenderingMode(.alwaysTemplate)
        }
    }

    /// A new chat: the desktop's `compose` (apps/renderer icons.ts), a page with a pencil.
    static func compose(selected: Bool) -> UIImage {
        cached("compose/\(selected)") {
            stroked(width: selected ? 2.1 : 1.8) { ctx in
                ctx.addPath(SVGPath.path("M11 4H7a3 3 0 0 0-3 3v10a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3v-4"))
                ctx.addPath(SVGPath.path("M17.6 3.6a1.9 1.9 0 0 1 2.8 2.8L12.5 14.3 9 15l.7-3.5Z"))
            }
        }
    }

    /// Applicazioni (Artefatti): 2×2 rounded-squircle grid traced 1:1 from the iOS reference
    /// (55×55 px @3x, cell outer 8.36, gap 1.68, stroke 2.0, soft rounded squircle corners).
    static func artifacts(selected: Bool) -> UIImage {
        cached("apps/\(selected)") {
            let format = UIGraphicsImageRendererFormat()
            format.scale = 3
            let image = UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: format).image { renderer in
                let ctx = renderer.cgContext
                ctx.scaleBy(x: side / 24, y: side / 24)
                ctx.setStrokeColor(UIColor.black.cgColor)
                ctx.setFillColor(UIColor.black.cgColor)
                ctx.setLineCap(.round)
                ctx.setLineJoin(.round)

                if selected {
                    let cell: CGFloat = 8.2
                    let gap: CGFloat = 2.0
                    let origin: CGFloat = (24 - (cell * 2 + gap)) / 2
                    let radius: CGFloat = 3.0
                    for row in 0..<2 {
                        for col in 0..<2 {
                            let rect = CGRect(
                                x: origin + CGFloat(col) * (cell + gap),
                                y: origin + CGFloat(row) * (cell + gap),
                                width: cell,
                                height: cell
                            )
                            ctx.addPath(UIBezierPath(roundedRect: rect, cornerRadius: radius).cgPath)
                        }
                    }
                    ctx.fillPath()
                } else {
                    let stroke: CGFloat = 2.0
                    let cell: CGFloat = 6.35
                    let step: CGFloat = 10.05
                    let origin: CGFloat = (24 - (step + cell)) / 2
                    let radius: CGFloat = 2.35
                    ctx.setLineWidth(stroke)
                    for row in 0..<2 {
                        for col in 0..<2 {
                            let rect = CGRect(
                                x: origin + CGFloat(col) * step,
                                y: origin + CGFloat(row) * step,
                                width: cell,
                                height: cell
                            )
                            ctx.addPath(UIBezierPath(roundedRect: rect, cornerRadius: radius).cgPath)
                        }
                    }
                    ctx.strokePath()
                }
            }
            return image.withRenderingMode(.alwaysTemplate)
        }
    }

    /// The Bot Cubo's width in the box: optically level with the house and the app grid.
    static let botWidth: CGFloat = 20.5

    /// Bots: Segretario as the real Bots are drawn, the soft cube three quarters on with the eyes of
    /// its face (`BotFaceStyle`). Selected, solid ink with the seams between its faces and its eyes
    /// cut through; not selected, a 2-point outline (the house's and the grid's weight) with finer
    /// seams and filled eyes. One colour, so it takes the tab bar's tint like the other marks.
    static func bot(_ look: BotLook, selected: Bool = true, dark: Bool = false) -> UIImage? {
        let face = BotFaceStyle(shape: look.shape)
        return cached("bot/\(face.rawValue)/\(selected)/\(dark)") {
            let format = UIGraphicsImageRendererFormat()
            format.scale = 3
            let image = UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: format).image { renderer in
                BotCubo.drawGlyph(in: renderer.cgContext, side: side, face: face, selected: selected,
                                  ink: (dark ? UIColor.white : UIColor.black).cgColor, width: botWidth)
            }
            return image.withRenderingMode(.alwaysTemplate)
        }
    }

    private static func cached(_ key: String, _ make: () -> UIImage) -> UIImage {
        if let hit = cache[key] { return hit }
        let image = make()
        cache[key] = image
        return image
    }

    /// A template image from strokes on the 24-point grid, round caps and joins.
    private static func stroked(width: CGFloat, _ draw: (CGContext) -> Void) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 3
        let image = UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: format).image { renderer in
            let ctx = renderer.cgContext
            ctx.scaleBy(x: side / 24, y: side / 24)
            ctx.setStrokeColor(UIColor.black.cgColor)
            ctx.setFillColor(UIColor.black.cgColor)
            ctx.setLineWidth(width)
            ctx.setLineCap(.round)
            ctx.setLineJoin(.round)
            draw(ctx)
            ctx.strokePath()
        }
        return image.withRenderingMode(.alwaysTemplate)
    }
}

/// Official Cadrega navbar mark (`▙▚`), matching desktop `apps/renderer/src/device/scene3d/parts.ts`
/// (`ui-monospace`, two `0.6 × 1.02 em` cells touching cleanly with crisp axis-aligned quadrants).
struct CadregaMark: Shape {
    func path(in rect: CGRect) -> Path {
        let srcW: CGFloat = 1.2
        let srcH: CGFloat = 1.02

        let scale = min(rect.width / srcW, rect.height / srcH)
        let offsetX = rect.minX + (rect.width - srcW * scale) / 2
        let offsetY = rect.minY + (rect.height - srcH * scale) / 2

        func pt(_ u: CGFloat, _ v: CGFloat) -> CGPoint {
            CGPoint(x: offsetX + u * scale, y: offsetY + v * scale)
        }

        var path = Path()
        // ▙: left column and bottom row
        path.move(to: pt(0, 0))
        path.addLine(to: pt(0.3, 0))
        path.addLine(to: pt(0.3, 0.51))
        path.addLine(to: pt(0.6, 0.51))
        path.addLine(to: pt(0.6, 1.02))
        path.addLine(to: pt(0, 1.02))
        path.closeSubpath()

        // ▚: top-left quadrant
        path.move(to: pt(0.6, 0))
        path.addLine(to: pt(0.9, 0))
        path.addLine(to: pt(0.9, 0.51))
        path.addLine(to: pt(0.6, 0.51))
        path.closeSubpath()

        // ▚: bottom-right quadrant
        path.move(to: pt(0.9, 0.51))
        path.addLine(to: pt(1.2, 0.51))
        path.addLine(to: pt(1.2, 1.02))
        path.addLine(to: pt(0.9, 1.02))
        path.closeSubpath()

        return path
    }
}
