import SwiftUI

/// A Bot's face drawn natively: the Bot Cubo (`BotCubo`), or its photo.
///
/// At rest it is the still: the soft cube three quarters on with its face's eyes, crisp and drawn
/// once. While the Bot works (`state` other than idle) or when asked to live at rest (`live`), the
/// desktop's engine plays it at 30 frames a second on a stage half as large again around its box
/// (jumps and turns leave the box, as on the desktop); when it stops, it eases back to the still.
/// Never in motion with Reduce Motion, off a live surface or outside an active scene.
struct BotShapeView: View {
    var shape: String
    var color: String
    var photoURL: URL?
    var state = "idle"
    var live = false
    var size: CGFloat
    var seed: String
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isLiveSurface) private var isLiveSurface
    @Environment(\.scenePhase) private var scene
    @State private var motion = BotCuboMotion()
    @State private var settling = false

    var body: some View {
        Group {
            if let photoURL {
                AsyncImage(url: photoURL) { phase in
                    if let image = phase.image { image.resizable().scaledToFill().clipShape(Circle()) }
                    else { avatar }
                }
            } else { avatar }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }

    /// Whether motion is allowed here at all.
    private var canMove: Bool { isLiveSurface && !reduceMotion && scene == .active }
    /// Whether the engine plays now (`playing` on the desktop).
    private var playing: Bool { canMove && (live || BotCubo.State(state) != .idle) }

    @ViewBuilder private var avatar: some View {
        let face = BotFaceStyle(shape: shape)
        let look = AvatarGeometry.look(shape: shape, color: color, dark: scheme == .dark)
        let px = BotCubo.pointsPerUnit(size)
        Group {
            if playing || settling {
                BotCuboStage(face: face, look: look, size: size, state: BotCubo.State(state), playing: playing,
                             running: playing || settling, seed: seed, motion: motion)
            } else {
                Canvas { context, area in
                    BotCuboPainter.paint(.rest(face), face: face, look: look, px: px, center: CGPoint(x: area.width / 2, y: area.height / 2),
                                         projection: BotCubo.restProjection, in: &context)
                }
            }
        }
        .onChange(of: playing) { was, now in
            if was, !now, canMove { settling = true }
        }
        .task(id: settling) {
            guard settling else { return }
            try? await Task.sleep(for: .seconds(BotCubo.returnTime + 0.1))
            settling = false
        }
    }
}

/// A moving face: the engine's frame at up to 30 a second, on a stage half as large again around
/// the box (its middle on the box's middle, so the still and the stage line up exactly).
private struct BotCuboStage: View {
    var face: BotFaceStyle
    var look: BotCubo.Look
    var size: CGFloat
    var state: BotCubo.State
    var playing: Bool
    /// Playing, or easing back to the still.
    var running: Bool
    var seed: String
    var motion: BotCuboMotion

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: !running)) { tick in
            canvas(at: tick.date)
        }
        .frame(width: size * BotCubo.liveScale, height: size * BotCubo.liveScale)
        .frame(width: size, height: size)
        .allowsHitTesting(false)
    }

    private func canvas(at date: Date) -> some View {
        let px = BotCubo.pointsPerUnit(size)
        return Canvas { context, area in
            let pose = motion.player(face: face, seed: seed).frame(at: date, state: state, playing: playing)
            BotCuboPainter.paint(pose, face: face, look: look, px: px, center: CGPoint(x: area.width / 2, y: area.height / 2), in: &context)
        }
    }
}

/// The player behind one face, made when it first moves and kept while the face and seed stay.
@MainActor
final class BotCuboMotion {
    private var current: BotCuboPlayer?

    func player(face: BotFaceStyle, seed: String) -> BotCuboPlayer {
        let n = BotCubo.seed(of: seed)
        if let current, current.face == face, current.seed == n { return current }
        let made = BotCuboPlayer(face: face, seed: n)
        current = made
        return made
    }
}

/// Paints a Bot Cubo frame into a SwiftUI context, in `render.rs`'s order: the silhouette in the
/// darkest tone, the visible faces clipped to it (each stroked in its own tone so no seam shows),
/// the eyes in the front face's plane (painted on light, cut through on dark), then whatever the
/// clip throws around the body.
enum BotCuboPainter {
    /// `px` is the size of a body unit in points; `center` the body's place in the context.
    static func paint(_ p: BotCubo.Pose, face: BotFaceStyle, look: BotCubo.Look, px: CGFloat, center: CGPoint,
                      projection: BotCubo.Projection? = nil, in context: inout GraphicsContext) {
        let proj = projection ?? BotCubo.project(p, facing: BotCubo.facing)
        let unit = Double(px)
        var root = context
        root.translateBy(x: center.x, y: center.y)
        root.scaleBy(x: px, y: -px)

        if p.scale > 0.01 {
            var body = root
            body.concatenate(CGAffineTransform(a: p.sx * p.scale, b: 0, c: 0, d: p.sy * p.scale,
                                               tx: p.x * p.scale, ty: p.scale * (-restExtent.y * (1 - p.sy) + p.y)))
            let alpha = BotCubo.eyeAlpha(p, proj)
            let seam = 0.7 / (unit * p.scale)
            if look.dark, alpha > 0.01 {
                body.drawLayer { layer in
                    layer.opacity = 1
                    layer.blendMode = .normal
                    fill(proj, look: look, seam: seam, in: &layer)
                    var cut = layer
                    cut.blendMode = .destinationOut
                    eyes(p, face: face, proj: proj, px: unit, alpha: alpha, paint: .black, in: &cut)
                }
            } else {
                fill(proj, look: look, seam: seam, in: &body)
                if alpha > 0.01 {
                    eyes(p, face: face, proj: proj, px: unit, alpha: alpha, paint: BotCubo.color(look.eye ?? 0x111111), in: &body)
                }
            }
        }

        for i in 0..<p.decor.count {
            let d = p.decor[i]
            if d.alpha <= 0.004 { continue }
            if d.block {
                if d.size <= 0.002 { continue }
                let sx = d.size * d.sx, sy = d.size * d.sy
                var block = root
                block.translateBy(x: d.x, y: d.y)
                block.rotate(by: .degrees(d.rot))
                block.scaleBy(x: sx, y: sy)
                block.translateBy(x: 0, y: blockExtent.y)
                let seam = 0.7 / (unit * min(sx, sy))
                if d.alpha < 0.999 {
                    block.opacity *= min(d.alpha, 1)
                    block.drawLayer { layer in
                        layer.opacity = 1
                        fill(BotCubo.blockProjection, look: look, seam: seam, in: &layer)
                    }
                } else {
                    fill(BotCubo.blockProjection, look: look, seam: seam, in: &block)
                }
            } else {
                let s = max(d.size, 2 / unit)
                var chip = root
                chip.translateBy(x: d.x, y: d.y)
                chip.rotate(by: .degrees(d.rot))
                chip.translateBy(x: -d.x, y: -d.y)
                chip.opacity *= d.alpha
                chip.fill(Path(roundedRect: CGRect(x: d.x - s / 2, y: d.y - s / 2, width: s, height: s), cornerRadius: s * 0.28, style: .circular),
                          with: .color(BotCubo.color(look.tone(d.light ? 0.35 : 0))))
            }
        }
    }

    private static let restExtent = BotCubo.extent(BotCubo.facing)
    private static let blockExtent = BotCubo.extent(0)

    /// The body: silhouette, then the faces clipped to it.
    static func fill(_ proj: BotCubo.Projection, look: BotCubo.Look, seam: Double, in context: inout GraphicsContext) {
        let outline = Path(BotCubo.outline(proj))
        context.fill(outline, with: .color(BotCubo.color(look.tone(proj.darkest))))
        var faces = context
        faces.clip(to: outline)
        for i in 0..<proj.faceCount {
            let face = proj.faces[i]
            let tone = GraphicsContext.Shading.color(BotCubo.color(look.tone(face.shade)))
            let path = Path(BotCubo.facePath(face))
            faces.fill(path, with: tone)
            faces.stroke(path, with: tone, style: StrokeStyle(lineWidth: seam, lineJoin: .round))
        }
    }

    /// Both eyes in the front face's plane, as one group of opacity `alpha`.
    private static func eyes(_ p: BotCubo.Pose, face: BotFaceStyle, proj: BotCubo.Projection, px: Double, alpha: Double,
                             paint: Color, in context: inout GraphicsContext) {
        var plane = context
        plane.concatenate(proj.front)
        let shading = GraphicsContext.Shading.color(paint)
        func draw(_ c: inout GraphicsContext) {
            BotCubo.forEachEyeMark(p, face, px: px) { mark in
                var m = c
                m.concatenate(mark.lid)
                m.opacity *= mark.opacity
                switch mark.kind {
                case let .polyline(_, _, _, width):
                    m.stroke(Path(mark.path), with: shading, style: StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round))
                case .block:
                    m.fill(Path(mark.path), with: shading)
                }
            }
        }
        if alpha < 0.999 {
            plane.opacity *= alpha
            plane.drawLayer { layer in
                layer.opacity = 1
                layer.blendMode = .normal
                draw(&layer)
            }
        } else {
            draw(&plane)
        }
    }
}
