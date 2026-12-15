import SwiftUI

/// Orchestra's mark (apps/renderer/src/OrchestraMark.tsx): a ring that is a squircle at rest and,
/// at each beat, breathes into a circle and back while it turns half a turn. Stroke 2 on a 24
/// grid, round caps, the ink of the text it stands with.
///
/// It beats only while `working` and with motion allowed. A beat is drawn thirty times a second
/// for its 1.6 s of motion; between the breath's end and the next beat nothing is drawn (the
/// schedule's next date is the next beat), and at rest it is not a timeline at all.
struct OrchestraMarkView: View {
    var size: CGFloat = 16
    /// Something under it works now: it beats.
    var working = false
    /// Drawn to its ink (2…22 of its 24 box), as a row's end measures its signs.
    var ink = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isLiveSurface) private var isLiveSurface
    @State private var start = Date()
    /// Which way its beats turn differs from mark to mark, as the desktop's coin does.
    @State private var seed = Int.random(in: 0..<1024)

    var body: some View {
        Group {
            if working, isLiveSurface, !reduceMotion {
                TimelineView(BeatSchedule(start: start)) { context in
                    let phase = OrchestraBeat.phase(now: context.date.timeIntervalSince1970, start: start.timeIntervalSince1970, seed: seed)
                    OrchestraRing(k: phase.k, ink: ink)
                        .stroke(style: StrokeStyle(lineWidth: size * 2 / (ink ? 20 : 24), lineCap: .round, lineJoin: .round))
                        .rotationEffect(.degrees(phase.angle))
                }
            } else {
                OrchestraRing(k: 0, ink: ink)
                    .stroke(style: StrokeStyle(lineWidth: size * 2 / (ink ? 20 : 24), lineCap: .round, lineJoin: .round))
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// The ring `k` of the way from the squircle (0) to the circle (1).
struct OrchestraRing: Shape {
    var k: Double
    var ink = false

    func path(in rect: CGRect) -> Path {
        let side = min(rect.width, rect.height)
        let scale = side / (ink ? 20 : 24)
        let origin: CGFloat = ink ? 2 : 0
        let transform = CGAffineTransform(translationX: rect.midX - side / 2 - origin * scale, y: rect.midY - side / 2 - origin * scale).scaledBy(x: scale, y: scale)
        return Path(SVGPath.path(OrchestraBeat.ringPath(k))).applying(transform)
    }
}

/// The dates a chain of beats is drawn at: thirty a second through each beat's motion, then
/// nothing until the next beat begins.
struct BeatSchedule: TimelineSchedule {
    var start: Date

    func entries(from startDate: Date, mode: TimelineScheduleMode) -> Entries {
        Entries(start: start, from: startDate)
    }

    struct Entries: Sequence, IteratorProtocol {
        let start: Date
        var beat: Int
        var frame: Int
        /// The frames of a beat's motion, the last one past its end so the mark comes to rest.
        static let frames = Int((OrchestraBeat.motionMs / 1000 * 30).rounded(.up)) + 1

        init(start: Date, from: Date) {
            self.start = start
            let elapsed = Swift.max(0, from.timeIntervalSince(start))
            beat = Int((elapsed / (OrchestraBeat.beatMs / 1000)).rounded(.down))
            let into = elapsed - Double(beat) * OrchestraBeat.beatMs / 1000
            frame = Swift.min(Self.frames, Int((into * 30).rounded(.down)))
        }

        mutating func next() -> Date? {
            if frame >= Self.frames {
                beat += 1
                frame = 0
            }
            defer { frame += 1 }
            return start.addingTimeInterval(Double(beat) * OrchestraBeat.beatMs / 1000 + Double(frame) / 30)
        }
    }
}
