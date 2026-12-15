import CoreGraphics
import Foundation

// The line at the end of a chat's timeline (apps/renderer AgentsStatusRow.tsx): its words with
// their tones, which of the started chats' marks are in view, where the line stands (in the page,
// or floating above the composer while the page's end is out of view), the count beside the
// chat's title, and the marks the agents are drawn with (AgentAvatar.tsx).

extension WorkLine {
    /// How a part of the line's words is said.
    public enum Tone: String, Sendable, Hashable {
        case plain
        /// Someone asks the person something: the attention ink.
        case attention
        /// Something failed: red.
        case failure
    }

    public struct Part: Hashable, Sendable, Identifiable {
        public var text: String
        public var tone: Tone
        public var id: String { text }
    }

    /// The line's words, the kinds apart, each with its tone (`LineWords`): what works, then who
    /// asks, then who failed.
    public var parts: [Part] {
        let agents = own.filter { !$0.isProcess }.count
        let processes = own.count - agents
        let asking = chats.filter { $0.chatState == .approval }.count
        let failed = chats.filter { $0.chatState == .failed }.count
        let working = chats.count - asking - failed
        var out: [Part] = []
        if agents > 0 { out.append(Part(text: Self.counted(agents, "subagente", "subagenti"), tone: .plain)) }
        if processes > 0 { out.append(Part(text: Self.counted(processes, "processo", "processi"), tone: .plain)) }
        if working > 0 { out.append(Part(text: "\(working) chat al lavoro", tone: .plain)) }
        if asking > 0 { out.append(Part(text: Self.counted(asking, "chiede una risposta", "chiedono una risposta"), tone: .attention)) }
        if failed > 0 { out.append(Part(text: Self.counted(failed, "non riuscita", "non riuscite"), tone: .failure)) }
        return out
    }

    /// Chat marks in view: five from eight chats, else three, then «+N» (`chatsShown`).
    public static func chatsShown(_ count: Int) -> Int { count >= 8 ? 5 : 3 }

    /// The started chats whose marks the line draws, and how many are behind «+N».
    public var shownChats: (marks: [ExecutionSummary], more: Int) {
        let shown = Self.chatsShown(chats.count)
        return (Array(chats.prefix(shown)), max(0, chats.count - shown))
    }

    /// Orchestra's mark beats: one of the started chats is at work (not only asking).
    public var chatsWorking: Bool {
        chats.contains { $0.chatState == .running || $0.chatState == .waiting }
    }
}

/// Where the work line stands. It is one line: at the end of the timeline while that end is in
/// view, floating above the composer while it is not. Never both.
public enum WorkFooterPlacement: Equatable, Sendable {
    /// Nothing works: no line anywhere.
    case hidden
    /// At the end of the page, where the person is reading.
    case timeline
    /// The page's end is out of view: the line floats above the composer.
    case sticky

    /// Something to say: the chat's own turn at work, or anything it started still at work.
    public static func hasWork(showsRun: Bool, line: WorkLine) -> Bool { showsRun || !line.isEmpty }

    /// `messageHeld`: a message is lifted or answered, and the page under it steps back.
    public init(showsRun: Bool, line: WorkLine, atBottom: Bool, messageHeld: Bool = false) {
        if !Self.hasWork(showsRun: showsRun, line: line) {
            self = .hidden
        } else if atBottom {
            self = .timeline
        } else {
            self = messageHeld ? .hidden : .sticky
        }
    }

    /// The line is always laid out at the page's end while there is work: scrolled back down, it is there.
    public static func inTimeline(showsRun: Bool, line: WorkLine) -> Bool { hasWork(showsRun: showsRun, line: line) }
    public var showsSticky: Bool { self == .sticky }
}

/// Whether the end of a chat's page is in view, from where the page stands. With a work line at
/// its end, the end is in view until that line has gone under the composer too: only then does
/// the line float, so it is never drawn twice.
public enum TimelineEnd {
    /// The empty stretch that closes the page: scrolled back by less than this, the page is still at its end.
    public static let slack: CGFloat = 24
    /// The work line's row and the gap between it and the page's end.
    public static let workLine: CGFloat = 46

    /// `visibleBottom`: the lower edge of what shows, in the page's own measure; `contentHeight`: the page's height.
    public static func inView(visibleBottom: CGFloat, contentHeight: CGFloat, hasWorkLine: Bool) -> Bool {
        contentHeight - visibleBottom <= slack + (hasWorkLine ? workLine : 0)
    }
}

/// The count beside a chat's title: how many chats its agent started, whether one works, whether
/// one asks.
public struct OrchestraHeaderCount: Equatable, Sendable {
    public var total: Int
    public var working: Bool
    public var asks: Bool

    public init(nodes: [OrchestraNode]) {
        let all = OrchestraTree.flatten(nodes)
        total = all.count
        working = all.contains { $0.state == .running || $0.state == .waiting }
        asks = all.contains { $0.state == .approval }
    }

    /// Nothing started: nothing beside the title.
    public var isVisible: Bool { total > 0 }
    public var text: String { "\(total)" }
    public var spoken: String {
        let chats = total == 1 ? "1 chat avviata" : "\(total) chat avviate"
        return asks ? "\(chats), una chiede una risposta" : working ? "\(chats), al lavoro" : chats
    }
}

// MARK: The agents' marks (apps/renderer AgentAvatar.tsx)

/// A Claude subagent is one of Claude Code's pixel creatures; any other agent a shape of the
/// generic family. Creature, shape and colour are drawn from the execution's id, so an agent
/// keeps its mark for ever and wears the same one here as on the desktop.
public enum AgentMarks {
    /// The desktop's own hash (`h = h * 31 + code`, kept to 32 bits).
    public static func hash(_ id: String) -> UInt32 {
        var h: UInt32 = 0
        for unit in id.unicodeScalars {
            let code = UInt32(String(unit).utf16.first ?? 0)
            h = h &* 31 &+ code
        }
        return h
    }

    /// A creature on a 12 × 12 grid: "#" a pixel, "." a hole. `step` replaces some rows in the
    /// second frame of its walk.
    public struct Creature: Sendable {
        public var rows: [String]
        public var step: [Int: String]

        /// The second frame's rows.
        public var stepped: [String] { rows.enumerated().map { step[$0.offset] ?? $0.element } }
    }

    public static let creatures: [Creature] = [
        // Clawd, Claude Code's own
        Creature(rows: ["............", "............", "..########..", "..########..", "..#.####.#..", "..#.####.#..", "############", "############", "..########..", "..#.#..#.#..", "..#.#..#.#..", "............"],
                 step: [9: ".#.#....#.#.", 10: ".#.#....#.#."]),
        // antenna
        Creature(rows: [".....##.....", "......#.....", "...######...", "...#.##.#...", "...######...", ".##########.", ".##########.", "...######...", "...######...", "...#....#...", "...#....#...", "............"],
                 step: [0: "......##....", 9: "..#......#..", 10: "..#......#.."]),
        // spark
        Creature(rows: [".....##.....", ".....##.....", ".##..##..##.", ".###.##.###.", "..########..", "#####..#####", "#####..#####", "..########..", ".###.##.###.", ".##..##..##.", ".....##.....", ".....##....."],
                 step: [0: "............", 2: "..#..##..#..", 9: "..#..##..#..", 11: "............"]),
        // ghost
        Creature(rows: ["............", "....####....", "..########..", ".##########.", ".##.####.##.", ".##.####.##.", ".##########.", ".##########.", ".##########.", ".##########.", ".#.#.#.#.#..", "............"],
                 step: [10: "..#.#.#.#.#."]),
        // waving
        Creature(rows: ["............", "##........##", "##........##", ".##########.", "..#.####.#..", "..#.####.#..", "..########..", "..########..", "..########..", "..#.#..#.#..", "..#.#..#.#..", "............"],
                 step: [1: "............", 2: "............", 3: "..########..", 6: "############"]),
        // crab
        Creature(rows: ["............", "##........##", "##........##", ".#..####..#.", ".##########.", "..#.####.#..", "..#.####.#..", "..########..", "..########..", ".#.#....#.#.", "#..#....#..#", "............"],
                 step: [1: ".##......##.", 2: ".##......##."]),
        // octopus
        Creature(rows: ["............", "....####....", "..########..", ".##########.", ".##.####.##.", ".##.####.##.", ".##########.", "..########..", ".#.#.##.#.#.", "#..#.##.#..#", "#...#..#...#", "............"],
                 step: [9: ".#.#.##.#.#.", 10: ".#..#..#..#."]),
        // robot
        Creature(rows: [".....##.....", ".....##.....", ".##########.", ".##########.", ".##..##..##.", ".##..##..##.", ".##########.", ".###....###.", ".##########.", "...##..##...", "...##..##...", "............"],
                 step: [0: "............", 7: ".##########."]),
        // cat
        Creature(rows: ["............", ".#........#.", ".##......##.", ".###....###.", ".##########.", ".##.####.##.", ".##.####.##.", ".##########.", ".####..####.", "..########..", "...#....#...", "............"],
                 step: [5: ".##########.", 10: "..#......#.."]),
        // mushroom
        Creature(rows: ["............", "....####....", "..########..", ".##.####.##.", "############", "############", "....####....", "...#.##.#...", "...######...", "...######...", "...#....#...", "............"],
                 step: [10: "..#......#.."]),
        // invader
        Creature(rows: ["............", "............", ".....##.....", "....####....", "...######...", "..##.##.##..", "..########..", "....#..#....", "...#.##.#...", "..#.#..#.#..", "............", "............"],
                 step: [7: "...#.##.#...", 8: "..#......#..", 9: "...#....#..."]),
        // chick
        Creature(rows: ["............", ".....##.....", "....####....", "..########..", ".##..##..##.", ".##..##..##.", ".##########.", ".##########.", "..########..", "...##..##...", "............", "............"],
                 step: [4: ".##########.", 9: "..##....##.."]),
    ]

    /// Claude's warm palette: terracotta, peach, coral, kraft, clay, sand and kin.
    public static let claudeColours: [UInt32] = [
        0xD97757, 0xEBA47E, 0xE0886B, 0xC9AE88, 0xB95E3D, 0xE3C9A0, 0xC76B4A, 0xE8A091, 0xD4A35C, 0xA8714F, 0xF0A58A, 0xD8C6AE,
    ]

    /// Twelve pairs for the generic shapes, light to deep, each readable on both grounds.
    public static let genericColours: [(UInt32, UInt32)] = [
        (0xE07BAA, 0xB4507F), (0x9077D0, 0x6A51AE), (0xFF8E8B, 0xD85252), (0x62D3C4, 0x2F9C8F), (0xF2B950, 0xCF891F), (0x86CF7E, 0x4C9F5A),
        (0x6BB8F2, 0x2F7FCB), (0xFFA266, 0xE0672B), (0xC2DE6A, 0x8AAE2F), (0x8C97F2, 0x5160CF), (0xF58DAA, 0xC94E76), (0x63D6EA, 0x2799B8),
    ]
    /// How many shapes the generic family has.
    public static let shapeCount = 12

    /// The creature and the colour an id draws.
    public static func creature(for id: String) -> (index: Int, colour: UInt32) {
        let h = hash(id)
        let index = Int(h % UInt32(creatures.count))
        return (index, claudeColours[Int((h / UInt32(creatures.count)) % UInt32(claudeColours.count))])
    }

    /// The generic shape and the colours an id draws.
    public static func shape(for id: String) -> (index: Int, colours: (UInt32, UInt32)) {
        let h = hash(id)
        return (Int(h % UInt32(shapeCount)), genericColours[Int((h / UInt32(shapeCount)) % UInt32(genericColours.count))])
    }

    /// A frame as rectangles on the 24-point grid (two units a pixel): each run of pixels side by
    /// side is one rectangle, so no seam shows between them.
    public static func pixels(_ rows: [String]) -> [CGRect] {
        var out: [CGRect] = []
        for (y, row) in rows.enumerated() {
            let cells = Array(row)
            var x = 0
            while x < cells.count {
                guard cells[x] == "#" else {
                    x += 1
                    continue
                }
                let start = x
                while x < cells.count, cells[x] == "#" { x += 1 }
                out.append(CGRect(x: start * 2, y: y * 2, width: (x - start) * 2, height: 2))
            }
        }
        return out
    }

    /// Which of a creature's two frames shows at a moment: each for 0.4 s (`agent-step`, 0.8 s a cycle).
    public static func stepFrame(at time: TimeInterval) -> Int {
        Int((time / 0.4).rounded(.down)) % 2 == 0 ? 0 : 1
    }
}
