import Foundation
import CoreGraphics
import Testing
import UIKit
@testable import Cadrega

/// The Bot Cubo on iOS against the desktop: the projection and still of `crates/bot-cubo`, every
/// clip against the TypeScript engine's own vectors (`crates/bot-cubo/tests/poses.txt`), the OKLab
/// tones and eye paints (`colors.txt`, `apps/shell/assets/faces/faces.json`), the player, and the
/// tab bar's Bot mark.
@Suite("Bot Cubo") @MainActor
struct BotShapeTests {
    // MARK: Faces and geometry

    /// `faces.json` → `faces`: the face each of the 33 stored shapes wears.
    static let desktopFaces: [String: BotFaceStyle] = ["blob": .pillole, "pebble": .pillole, "bean": .pillole, "egg": .pillole, "squircle": .pillole, "tablet": .rettangoli, "capsule": .terminale, "cylinder": .rettangoli, "hex": .rettangoli, "gem": .pillole, "crystal": .pillole, "wedge": .terminale, "shield": .pillole, "dome": .pillole, "arch": .pillole, "cloud": .pillole, "teardrop": .pillole, "leaf": .pillole, "square": .rettangoli, "sparkle": .pillole, "clover": .pillole, "flower": .pillole, "heart": .pillole, "house": .rettangoli, "star": .pillole, "pumpkin": .pillole, "claude-code": .rettangoli, "codex": .terminale, "spark": .pillole, "nova": .pillole, "squint": .pillole, "doze": .pillole, "orbital-pebble": .pillole]

    @Test func everyStoredShapeWearsTheDesktopFace() {
        #expect(AvatarGeometry.shapes.count == 33)
        #expect(Set(AvatarGeometry.shapes) == Set(Self.desktopFaces.keys))
        for (shape, face) in Self.desktopFaces {
            #expect(BotFaceStyle(shape: shape) == face, "\(shape)")
            #expect(BotFaceStyle(shape: " \(shape) ") == face, "\(shape) with spaces")
        }
        #expect(BotFaceStyle(shape: "") == .pillole)
        #expect(BotFaceStyle(shape: "a-shape-of-tomorrow") == .pillole)
        #expect(Self.desktopFaces.values.filter { $0 == .rettangoli }.count == 6)
        #expect(Self.desktopFaces.values.filter { $0 == .terminale }.count == 3)
    }

    @Test func theStillIsTheDesktopStill() {
        let proj = BotCubo.restProjection
        // `pillole.svg`: viewBox -1.369…, eyes on `matrix(0.931 0.25 -0.211 0.963 0.298 -0.102)`.
        #expect(abs(BotCubo.stillHalf - 1.369) < 5e-4)
        let f = proj.front
        for (got, want) in [(f.a, 0.931), (f.b, 0.25), (f.c, -0.211), (f.d, 0.963), (f.tx, 0.298), (f.ty, -0.102)] {
            #expect(abs(Double(got) - want) < 6e-4)
        }
        #expect(proj.hullCount == 6)
        #expect(proj.faceCount == 3)
        // The silhouette is exactly the body's extent, 4% inside the still's box.
        let ext = BotCubo.extent(BotCubo.facing)
        let bounds = BotCubo.outline(proj).boundingBoxOfPath
        #expect(abs(Double(bounds.maxX) - ext.x) < 1e-3 && abs(Double(bounds.maxY) - ext.y) < 1e-3)
        #expect(abs(Double(bounds.minX) + ext.x) < 1e-3 && abs(Double(bounds.minY) + ext.y) < 1e-3)
        #expect(abs(max(ext.x, ext.y) * 1.04 - BotCubo.stillHalf) < 1e-12)
    }

    /// Every stored shape, at every size the app draws, puts the same soft cube inside its box, its
    /// eyes on its front face.
    @Test func everyShapeFitsItsBoxWithItsEyesOnTheFace() {
        for shape in AvatarGeometry.shapes {
            let face = BotFaceStyle(shape: shape)
            for side in [22.0, 32, 42, 54, 64, 66, 112] as [CGFloat] {
                let box = CGRect(x: 0, y: 0, width: side, height: side)
                let body = BotCubo.restPath(in: box) { BotCubo.outline(BotCubo.restProjection) }
                let bounds = body.boundingBoxOfPath
                #expect(box.insetBy(dx: -0.01, dy: -0.01).contains(bounds), "\(shape) \(side)")
                #expect(bounds.width > side * 0.95, "\(shape) fills its box")
                let px = Double(BotCubo.pointsPerUnit(side))
                let eyes = BotCubo.restPath(in: box) { BotCubo.eyeShapes(.rest(face), face, px: px) }
                #expect(!eyes.isEmpty)
                let eyeBounds = eyes.boundingBoxOfPath
                for corner in [CGPoint(x: eyeBounds.minX, y: eyeBounds.minY), CGPoint(x: eyeBounds.maxX, y: eyeBounds.maxY),
                               CGPoint(x: eyeBounds.midX, y: eyeBounds.midY)] {
                    #expect(body.contains(corner), "\(shape) \(side): eyes inside the body")
                }
            }
        }
        #expect(!AvatarGeometry.body("squint").isEmpty && !AvatarGeometry.eyes("codex").isEmpty)
    }

    /// While a Bot moves, its body never leaves the stage half as large again around its box.
    @Test func everyFrameStaysOnItsStage() {
        let stage = Double(BotCubo.liveScale) * BotCubo.stillHalf
        for face in BotFaceStyle.allCases {
            let who = BotCubo.Persona(face: face, seed: BotCubo.seed(of: "bot-\(face)"))
            for state in BotCubo.State.allCases {
                for v in 0..<state.variants {
                    var t = 0.0
                    while t < 9 {
                        let p = who.sample(state, variant: v, t: t, time: t + 3.1)
                        let proj = BotCubo.project(p, facing: BotCubo.facing)
                        let body = CGAffineTransform(a: p.sx * p.scale, b: 0, c: 0, d: p.sy * p.scale, tx: p.x * p.scale,
                                                     ty: p.scale * (-BotCubo.extent(BotCubo.facing).y * (1 - p.sy) + p.y))
                        let bounds = BotCubo.outline(proj).boundingBoxOfPath.applying(body)
                        #expect(max(abs(bounds.minX), abs(bounds.maxX), abs(bounds.minY), abs(bounds.maxY)) <= stage,
                                "\(face) \(state) v\(v) t \(t)")
                        t += 0.137
                    }
                }
            }
        }
    }

    // MARK: Colour

    /// `faces.json` → `shades`: each ink's front, side and top tones at rest.
    static let desktopShades: [UInt32: [UInt32]] = [
        0x233039: [0x2a373f, 0x344149, 0x737c82],
        0x25868c: [0x318a90, 0x419196, 0x85b6b9],
        0x397ba9: [0x4180ac, 0x4d87b1, 0x89afcc],
        0x398162: [0x418667, 0x4d8c70, 0x8ab29e],
        0x67bcc5: [0x6ebfc7, 0x77c2ca, 0xa7d7dc],
        0x727d83: [0x778287, 0x7e888e, 0xa8afb3],
        0x72b18c: [0x77b490, 0x80b896, 0xabd0b9],
        0x75acd2: [0x7aafd4, 0x82b4d6, 0xaccde5],
        0x795da2: [0x7e63a6, 0x856cab, 0xac9cc8],
        0x8f654b: [0x936a51, 0x99725b, 0xbca090],
        0xa07c20: [0xa3812c, 0xa9883c, 0xc6b081],
        0xac537e: [0xb05983, 0xb56389, 0xd197b0],
        0xacb6bd: [0xafb9bf, 0xb3bdc3, 0xcdd3d7],
        0xae91d6: [0xb195d8, 0xb59bda, 0xcebde7],
        0xbb9475: [0xbe987a, 0xc19e81, 0xd6beab],
        0xbc4754: [0xbf4f5a, 0xc45a63, 0xdd9295],
        0xbd6132: [0xc0673b, 0xc47047, 0xdba085],
        0xd18cad: [0xd390b0, 0xd697b4, 0xe5b9cd],
        0xdce6ea: [0xdde7eb, 0xdfe8ec, 0xeaf0f2],
        0xe27179: [0xe4777e, 0xe67f85, 0xf2abad],
        0xe6bf60: [0xe7c167, 0xe8c571, 0xf0d9a4],
        0xe9915e: [0xea9564, 0xec9c6e, 0xf5bea0]
    ]

    @Test func restTonesAreTheDesktopsFaceTones() {
        let proj = BotCubo.restProjection
        let shades = (0..<proj.faceCount).map { proj.faces[$0].shade }.sorted()
        #expect(proj.darkest == shades[0])
        #expect(Self.desktopShades.count == 22)
        for (ink, tones) in Self.desktopShades {
            let got = shades.map { BotCubo.faceTone(ink, $0) }
            #expect(got == tones, "\(String(ink, radix: 16))")
            #expect(Set(got).count == 3, "three distinct faces")
            // Lit from above: the top is the lightest face, the front the darkest.
            #expect(luminance(got[2]) > luminance(got[1]) && luminance(got[1]) > luminance(got[0]))
        }
        // Every palette ink, both themes, has its three tones.
        for (_, pair) in AvatarGeometry.palette {
            for ink in [pair.light, pair.dark] { #expect(Self.desktopShades[ink] != nil) }
        }
    }

    @Test func tonesAndEyesMatchTheTypeScriptReference() {
        for row in Self.colors.split(separator: "\n") {
            let c = row.split(separator: " ").map(String.init)
            let look = BotCubo.Look(ink: UInt32(c[0], radix: 16)!, dark: c[2] == "1", pale: c[1] == "1")
            #expect(String(format: "%06x", BotCubo.faceTone(look.ink, Double(c[3])!)) == c[4], "\(row)")
            #expect((look.eye.map { String(format: "#%06x", $0) } ?? "transparent") == c[5], "\(row)")
        }
        // Painted near-black on light (pale on black's dark ink), cut through on dark.
        #expect(AvatarGeometry.look(shape: "blob", color: "blue", dark: false).eye == 0x111111)
        #expect(AvatarGeometry.look(shape: "blob", color: "black", dark: false).eye == 0xf2f2f2)
        #expect(AvatarGeometry.look(shape: "blob", color: "black", dark: true).eye == nil)
        #expect(AvatarGeometry.look(shape: "claude-code", color: "original", dark: false).ink == 0xbd6132)
    }

    // MARK: Motion

    @Test func everyClipMatchesTheTypeScriptEngine() {
        let names: [String: BotFaceStyle] = ["pillole": .pillole, "rettangoli": .rettangoli, "terminale": .terminale]
        let times = [0, 0.08, 0.23, 0.49, 0.78, 1.08, 1.58, 2.7, 4.1, 6.53, 10.17, 44.1, 65.3] + (0..<240).map { Double($0 * 371 + 53) / 1000 }
        var rows = 0
        for row in Self.poses.split(separator: "\n") {
            let c = row.split(separator: " ").map(String.init)
            let state = BotCubo.State(rawValue: Int(c[1])!)!
            let variant = UInt32(c[2])!
            var hashes = [UInt32](repeating: Self.basis, count: 4)
            for seed: UInt32 in [11, 1703, 9919] {
                let who = BotCubo.Persona(face: names[c[0]]!, seed: seed)
                for t in times { Self.channels(who.sample(state, variant: variant, t: t, time: t + 0.271), &hashes) }
            }
            for (i, channel) in ["body", "eyes", "signs", "decor"].enumerated() {
                #expect(hashes[i] == UInt32(c[3 + i])!, "\(c[0]) \(state) v\(variant) \(channel)")
            }
            rows += 1
        }
        #expect(rows == 66)
        #expect(BotCubo.seed(of: "") == 11)
        // `seedOf` in apps/renderer/src/bots/cubo/index.ts, UTF-16 units and all.
        #expect(BotCubo.seed(of: "bot-🌒") == 794 && BotCubo.seed(of: "chat-1") == 1542)
    }

    @Test func thePlayerPlaysThenSettlesOnTheExactStill() {
        for face in BotFaceStyle.allCases {
            let player = BotCuboPlayer(face: face, seed: 1703)
            #expect(player.pose() == .rest(face) && !player.needsTick)
            player.update(state: .thinking, playing: true)
            var moved = false
            for _ in 0..<90 {
                player.advance(1.0 / 30)
                if player.pose() != .rest(face) { moved = true }
            }
            #expect(moved && player.needsTick)
            // A timed clip hands back to idle on its own, still playing.
            player.update(state: .done, playing: true)
            for _ in 0..<80 { player.advance(1.0 / 30) }
            #expect(player.needsTick)
            // Stopping eases back to the still in half a second, then nothing moves.
            player.update(state: .idle, playing: false)
            #expect(player.pose() != .rest(face))
            for _ in 0..<16 { player.advance(1.0 / 30) }
            #expect(player.pose() == .rest(face))
            #expect(!player.needsTick)
            // The clock never jumps more than 50 ms a frame (two fresh twins: one late frame after
            // 30 s equals one after 50 ms), and ignores a broken step.
            let (one, twin) = (BotCuboPlayer(face: face, seed: 1703), BotCuboPlayer(face: face, seed: 1703))
            let date = Date(timeIntervalSinceReferenceDate: 0)  // steps of 0.05 s stay exact
            _ = one.frame(at: date, state: .working, playing: true)
            _ = twin.frame(at: date, state: .working, playing: true)
            let late = one.frame(at: date.addingTimeInterval(30), state: .working, playing: true)
            #expect(late == twin.frame(at: date.addingTimeInterval(0.05), state: .working, playing: true))
            #expect(late != one.frame(at: date.addingTimeInterval(30.1), state: .working, playing: true))
            one.advance(.nan)
            #expect(one.pose() == twin.frame(at: date.addingTimeInterval(0.1), state: .working, playing: true))
        }
        #expect(BotCubo.State("streaming") == .streaming && BotCubo.State("sleeping") == .idle && BotCubo.State("busy") == .working)
    }

    // MARK: The tab bar's Bot

    @Test func botTabIsTheCubeWithCutOrFilledEyesInBothThemes() throws {
        let face = BotFaceStyle(shape: BotLook.segretarioFallback.shape)
        #expect(face == .pillole)
        for dark in [false, true] {
            let ink: UInt8 = dark ? 255 : 0
            let solid = try Self.pixels(try #require(TabIcons.bot(.segretarioFallback, selected: true, dark: dark)?.cgImage))
            let outline = try Self.pixels(try #require(TabIcons.bot(.segretarioFallback, selected: false, dark: dark)?.cgImage))
            #expect(solid.width == 78 && outline.width == 78, "26 points at 3x")

            // Selected: solid ink in the colour of the theme, the eyes cut through.
            #expect(solid.opaque > solid.width * solid.height / 4 && solid.wrongColor(ink) == 0)
            for eye in Self.eyeCentres(face, width: solid.width) { #expect(solid.alpha(eye) == 0, "eye cut through") }
            // The seams between the cube's faces are cut too: transparent ink inside the body, away
            // from the eyes, which a round mark would not have.
            #expect(solid.holes(face) > 40)

            // Not selected: a line, its eyes filled.
            #expect(outline.opaque < solid.opaque * 3 / 4 && outline.opaque > solid.width * solid.height / 9)
            #expect(outline.wrongColor(ink) == 0)
            for eye in Self.eyeCentres(face, width: outline.width) { #expect(outline.alpha(eye) == 255, "eye filled") }

            // Square-ish, centred, as wide as the house and the grid: the cube, not the old circle.
            let box = solid.box
            #expect(abs(box.midX - 39) <= 1.5 && abs(box.midY - 39) <= 1.5)
            #expect(abs(box.width / 3 - TabIcons.botWidth) < 1.2)
            #expect(box.width / box.height > 1.0 && box.width / box.height < 1.15)
        }
        // Each face has its own mark.
        let marks = Set(["blob", "tablet", "codex"].map { TabIcons.bot(BotLook(shape: $0, color: "blue"))!.pngData()! })
        #expect(marks.count == 3)
    }

    @Test func pathsHandleAbsoluteRelativeAndReflectedControls() {
        let a = "M10 10 L20 10 H30 V20 C30 30 40 30 40 20 S50 10 60 20 Q70 30 80 20 T100 20 A10 10 0 0 1 120 20 Z"
        let b = "m10 10 l10 0 h10 v10 c0 10 10 10 10 0 s10 -10 20 0 q10 10 20 0 t20 0 a10 10 0 0120 0 z"
        #expect(SVGPath.parse(a) == SVGPath.parse(b))
        #expect(SVGPath.path("M0 0 Q10 20 20 0 T40 0").boundingBoxOfPath == CGRect(x: 0, y: -10, width: 40, height: 20))
        let arc = SVGPath.path("M10 0 A10 10 0 0 1 -10 0").boundingBoxOfPath
        #expect(abs(arc.width - 20) < 0.001 && abs(arc.height - 10) < 0.001)
    }

    // MARK: Helpers

    private func luminance(_ rgb: UInt32) -> Double {
        0.2126 * Double(rgb >> 16 & 255) + 0.7152 * Double(rgb >> 8 & 255) + 0.0722 * Double(rgb & 255)
    }

    /// The parity hash of `crates/bot-cubo/src/parity.rs`: channels quantised to 1e-7.
    static let basis: UInt32 = 2166136261

    static func add(_ h: inout UInt32, _ v: Double) {
        h = (h ^ UInt32(truncatingIfNeeded: Int64((v * 1e7 + 0.50001).rounded(.down)))) &* 16777619
    }

    static func stroke(_ h: inout UInt32, _ s: BotCubo.Stroke) {
        for p in [s.p0, s.p1, s.p2] {
            add(&h, p.x)
            add(&h, p.y)
        }
        add(&h, s.w)
    }

    static func channels(_ p: BotCubo.Pose, _ h: inout [UInt32]) {
        for v in [p.yaw, p.pitch, p.roll, p.turnX, p.turnY, p.x, p.y, p.sx, p.sy, p.scale, p.half.x, p.half.y, p.half.z,
                  p.rk, p.gu, p.gv, p.lids.x, p.lids.y, p.eyeAlpha] { add(&h[0], v) }
        stroke(&h[1], p.eyes.a)
        stroke(&h[1], p.eyes.b)
        for sign in [p.signs.a, p.signs.b] {
            switch sign {
            case .capsule: add(&h[2], 0)
            case .lines(let line):
                add(&h[2], 1)
                if let line { stroke(&h[2], line) }
            case let .rect(x, y, hw, hh, rx): for v in [2, x, y, hw, hh, rx] { add(&h[2], v) }
            }
        }
        for i in 0..<p.decor.count {
            let d = p.decor[i]
            for v in [d.block ? 1 : 0, d.x, d.y, d.size, d.sx, d.sy, d.rot, d.alpha, d.light ? 1 : 0] { add(&h[3], v) }
        }
    }

    /// Where the eyes' middles fall in a tab glyph's pixels.
    static func eyeCentres(_ face: BotFaceStyle, width: Int) -> [CGPoint] {
        let scale = CGFloat(width) / TabIcons.side
        let s = TabIcons.botWidth / CGFloat(2 * BotCubo.extent(BotCubo.facing).x)
        return [-face.style.gap, face.style.gap].map { u in
            let p = CGPoint(x: u, y: 0.07).applying(BotCubo.restProjection.front)
            return CGPoint(x: (TabIcons.side / 2 + p.x * s) * scale, y: (TabIcons.side / 2 - p.y * s) * scale)
        }
    }

    @MainActor
    struct Bitmap {
        var width: Int
        var height: Int
        var rgba: [UInt8]

        func alpha(_ p: CGPoint) -> UInt8 { rgba[(Int(p.y.rounded()) * width + Int(p.x.rounded())) * 4 + 3] }

        var opaque: Int {
            var count = 0
            for i in stride(from: 3, to: rgba.count, by: 4) where rgba[i] == 255 { count += 1 }
            return count
        }

        /// Fully opaque pixels that are not exactly the ink.
        func wrongColor(_ ink: UInt8) -> Int {
            var count = 0
            for i in stride(from: 0, to: rgba.count, by: 4) where rgba[i + 3] == 255 {
                let r: UInt8 = rgba[i], g: UInt8 = rgba[i + 1], b: UInt8 = rgba[i + 2]
                if r != ink || g != ink || b != ink { count += 1 }
            }
            return count
        }

        /// The box of every pixel with some ink.
        var box: CGRect {
            var minX = width, maxX = 0, minY = height, maxY = 0
            for y in 0..<height {
                for x in 0..<width where rgba[(y * width + x) * 4 + 3] > 0 {
                    minX = min(minX, x)
                    maxX = max(maxX, x)
                    minY = min(minY, y)
                    maxY = max(maxY, y)
                }
            }
            return CGRect(x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1)
        }

        /// Fully transparent pixels well inside the cube's silhouette and away from its eyes.
        func holes(_ face: BotFaceStyle) -> Int {
            let scale = CGFloat(width) / TabIcons.side
            let s = TabIcons.botWidth / CGFloat(2 * BotCubo.extent(BotCubo.facing).x) * scale
            var map = CGAffineTransform(a: s, b: 0, c: 0, d: -s, tx: CGFloat(width) / 2, ty: CGFloat(height) / 2)
            let inner = BotCubo.outline(BotCubo.restProjection, inset: Double(2 / s)).copy(using: &map)!
            let eyes = BotCubo.eyeShapes(.rest(face), face, px: Double(s / scale)).copy(using: &map)!.boundingBoxOfPath.insetBy(dx: -3, dy: -3)
            var count = 0
            for y in 0..<height {
                for x in 0..<width where rgba[(y * width + x) * 4 + 3] == 0 {
                    let p = CGPoint(x: CGFloat(x) + 0.5, y: CGFloat(y) + 0.5)
                    if inner.contains(p), !eyes.contains(p) { count += 1 }
                }
            }
            return count
        }
    }

    static func pixels(_ image: CGImage) throws -> Bitmap {
        let width = image.width, height = image.height
        var rgba = [UInt8](repeating: 0, count: width * height * 4)
        try rgba.withUnsafeMutableBytes { bytes in
            let context = try #require(CGContext(data: bytes.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                                                 space: CGColorSpaceCreateDeviceRGB(),
                                                 bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue))
            context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        }
        return Bitmap(width: width, height: height, rgba: rgba)
    }

    // MARK: Reference vectors (verbatim from crates/bot-cubo/tests)

    /// `poses.txt`: face, state, variant, then the body, eyes, signs and decor hashes.
    static let poses = """
pillole 0 0 1300751453 3609669639 2780604797 2166136261
pillole 0 1 1069518579 1875578461 2981670677 2166136261
pillole 1 0 2139387050 4019553481 3936654269 2166136261
pillole 2 0 751246250 2946003277 3936654269 1202644996
pillole 3 0 474317642 323697093 3936654269 2166136261
pillole 4 0 1881572974 4050419391 3936654269 1563043251
pillole 5 0 1767082096 2515712461 3936654269 2166136261
pillole 6 0 2784261024 2771669203 3936654269 2166136261
pillole 7 0 915322276 1769428085 3936654269 2166136261
pillole 8 0 1632500268 2817651625 3936654269 2166136261
pillole 9 0 520890747 2761106573 3936654269 2166136261
pillole 9 1 157616759 4274857179 3936654269 2166136261
pillole 10 0 2319787459 2515712461 3936654269 2166136261
pillole 11 0 1975108715 2082357537 3936654269 1572757515
pillole 12 0 2526674740 1577725659 3936654269 1983618764
pillole 13 0 3344930487 1389733443 3936654269 1688087557
pillole 13 1 4088646443 1006562125 3936654269 2166136261
pillole 13 2 1308744102 2815324465 3936654269 2166136261
pillole 13 3 4061417362 4278177357 3936654269 2166136261
pillole 14 0 266595921 595947213 3936654269 2166136261
pillole 14 1 3831989308 4084084759 3936654269 2166136261
pillole 14 2 1570991369 1569891007 3936654269 2166136261
rettangoli 0 0 1300751453 2890636851 92938197 2166136261
rettangoli 0 1 1069518579 941344179 721354789 2166136261
rettangoli 1 0 2139387050 339335695 2899106901 2166136261
rettangoli 2 0 751246250 3876491085 2899106901 1202644996
rettangoli 3 0 474317642 465581803 2899106901 2166136261
rettangoli 4 0 1881572974 3361436393 2899106901 1563043251
rettangoli 5 0 1767082096 3053398221 2899106901 2166136261
rettangoli 6 0 2784261024 3668675249 2899106901 2166136261
rettangoli 7 0 915322276 1326804781 2899106901 2166136261
rettangoli 8 0 1632500268 193180355 2899106901 2166136261
rettangoli 9 0 520890747 3769907845 2899106901 2166136261
rettangoli 9 1 157616759 2692354267 2899106901 2166136261
rettangoli 10 0 2319787459 3053398221 2899106901 2166136261
rettangoli 11 0 1975108715 2875123715 2899106901 1572757515
rettangoli 12 0 2526674740 1509931365 2899106901 1983618764
rettangoli 13 0 3344930487 3132111899 2899106901 1688087557
rettangoli 13 1 4088646443 4102925541 2899106901 2166136261
rettangoli 13 2 1308744102 1992318557 2899106901 2166136261
rettangoli 13 3 4061417362 309275731 2899106901 2166136261
rettangoli 14 0 266595921 2063219339 2899106901 2166136261
rettangoli 14 1 3831989308 3880735685 2899106901 2166136261
rettangoli 14 2 1570991369 3942884735 2899106901 2166136261
terminale 0 0 2569335741 4114508039 3460636202 2166136261
terminale 0 1 752084263 3529607133 3243904346 2166136261
terminale 1 0 2139387050 1723208265 3929606791 2166136261
terminale 2 0 751246250 1687444557 2074038981 1202644996
terminale 3 0 474317642 2306517445 1961137341 2166136261
terminale 4 0 1881572974 1078404031 2074038981 1563043251
terminale 5 0 1767082096 370041421 2326346821 2166136261
terminale 6 0 3813489912 1687444557 2074038981 2166136261
terminale 7 0 915322276 1687444557 2784121782 2166136261
terminale 8 0 1632500268 3532805673 1833007871 2166136261
terminale 9 0 3466335593 2290780941 925296677 2166136261
terminale 9 1 157616759 688644747 3360019317 2166136261
terminale 10 0 2319787459 370041421 2152327725 2166136261
terminale 11 0 1975108715 1426660001 2074038981 1572757515
terminale 12 0 2526674740 899433691 2074038981 1983618764
terminale 13 0 3344930487 1147040527 191283284 1688087557
terminale 13 1 4088646443 1687444557 2314598162 2166136261
terminale 13 2 1308744102 1259135153 4255881919 2166136261
terminale 13 3 2881302436 1687444557 3423835024 2166136261
terminale 14 0 266595921 4147584307 232595048 2166136261
terminale 14 1 3831989308 3910889927 1563906443 2166136261
terminale 14 2 1570991369 2606134303 4025790286 2166136261
"""

    /// `colors.txt`: ink, pale, dark, shade, tone, eye paint.
    static let colors = """
397ba9 0 0 -1 133147 #111111
397ba9 0 0 -0.28 2a5e82 #111111
397ba9 0 0 -0.015 397ba9 #111111
397ba9 0 0 0 397ba9 #111111
397ba9 0 0 0.17 4c86b1 #111111
397ba9 0 0 0.97 89afcc #111111
397ba9 0 1 -1 133147 transparent
397ba9 0 1 -0.28 2a5e82 transparent
397ba9 0 1 -0.015 397ba9 transparent
397ba9 0 1 0 397ba9 transparent
397ba9 0 1 0.17 4c86b1 transparent
397ba9 0 1 0.97 89afcc transparent
233039 1 0 -1 090f13 #f2f2f2
233039 1 0 -0.28 19232a #f2f2f2
233039 1 0 -0.015 233039 #f2f2f2
233039 1 0 0 233039 #f2f2f2
233039 1 0 0.17 333f48 #f2f2f2
233039 1 0 0.97 737c82 #f2f2f2
233039 1 1 -1 090f13 transparent
233039 1 1 -0.28 19232a transparent
233039 1 1 -0.015 233039 transparent
233039 1 1 0 233039 transparent
233039 1 1 0.17 333f48 transparent
233039 1 1 0.97 737c82 transparent
e6bf60 0 0 -1 635125 #111111
e6bf60 0 0 -0.28 b29348 #111111
e6bf60 0 0 -0.015 e6bf60 #111111
e6bf60 0 0 0 e6bf60 #111111
e6bf60 0 0 0.17 e8c570 #111111
e6bf60 0 0 0.97 f0d9a4 #111111
e6bf60 0 1 -1 635125 transparent
e6bf60 0 1 -0.28 b29348 transparent
e6bf60 0 1 -0.015 e6bf60 transparent
e6bf60 0 1 0 e6bf60 transparent
e6bf60 0 1 0.17 e8c570 transparent
e6bf60 0 1 0.97 f0d9a4 transparent
"""
}
