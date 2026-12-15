import Foundation

/// A stretch of work between two messages, in one line: how many steps, and what they were
/// («4 passaggi · Lettura di 2 file»).
public enum WorkSummary {
    public static func count(_ steps: Int) -> String { steps == 1 ? "1 passaggio" : "\(steps) passaggi" }

    /// While it runs: the step under way. Done: what most of it was (files read, files changed,
    /// commands, searches), else its last step's own title.
    public static func line(_ steps: [TimelineItem]) -> String {
        guard !steps.isEmpty else { return "" }
        if let current = steps.last(where: \.isRunning) {
            let step = WorkStep(current)
            return "\(count(steps.count)) · \(step.title)"
        }
        var read = Set<String>(), changed = Set<String>()
        var reads = 0, changes = 0, commands = 0, searches = 0
        for step in steps {
            let activity = step.activity
            switch activity?.kind ?? "" {
            case "file.read":
                reads += 1
                for file in activity?.files ?? [] { read.insert(file.path) }
            case let kind where kind.hasPrefix("file"):
                changes += 1
                for file in activity?.files ?? [] { changed.insert(file.path) }
            case "command": commands += 1
            case "search", "web", "web.search": searches += 1
            default: break
            }
        }
        var phrases: [(Int, String)] = []
        if reads > 0 { let n = max(read.count, reads); phrases.append((reads, n == 1 ? "Lettura di 1 file" : "Lettura di \(n) file")) }
        if changes > 0 { let n = max(changed.count, changes); phrases.append((changes, n == 1 ? "Modifica di 1 file" : "Modifica di \(n) file")) }
        if commands > 0 { phrases.append((commands, commands == 1 ? "1 comando" : "\(commands) comandi")) }
        if searches > 0 { phrases.append((searches, searches == 1 ? "1 ricerca" : "\(searches) ricerche")) }
        // The two kinds there were most of, in the order they are listed above when they tie.
        let top = phrases.enumerated().sorted { ($0.element.0, -$0.offset) > ($1.element.0, -$1.offset) }.prefix(2).sorted { $0.offset < $1.offset }.map(\.element.1)
        if top.isEmpty, let last = steps.last { return "\(count(steps.count)) · \(WorkStep(last).title)" }
        let failed = steps.filter { $0.status == .failed }.count
        return "\(count(steps.count)) · \(top.joined(separator: ", "))" + (failed > 0 ? " · \(failed == 1 ? "1 errore" : "\(failed) errori")" : "")
    }
}


/// Inline image thumbnails collected across a folded stretch of work (`apps/shell/src/timeline/worklog/rows.rs`).
public struct WorkMediaStrip: Equatable, Sendable {
    public static let maxShown = 3
    public static let minRatio = 1.2
    public static let maxRatio = 1.8
    public static let defaultRatio = 1.45

    /// Every unique image in chronological order (for paging in the lightbox).
    public var all: [MediaRef]
    /// Up to the three newest images, drawn on the right edge of the folded row.
    public var shown: [MediaRef]
    /// Count of images omitted from the compact row (`+N`).
    public var more: Int

    public var isEmpty: Bool { shown.isEmpty }

    public static func thumbRatio(width: Double?, height: Double?) -> Double {
        guard let width, let height, width > 0, height > 0 else { return defaultRatio }
        let ratio = width / height
        return min(maxRatio, max(minRatio, ratio))
    }

    public static func collect(from steps: [TimelineItem]) -> WorkMediaStrip {
        var seen = Set<String>()
        var ordered: [MediaRef] = []
        for step in steps {
            for ref in step.imageMedia where seen.insert(ref.id).inserted {
                ordered.append(ref)
            }
        }
        let shown = Array(ordered.suffix(maxShown))
        return WorkMediaStrip(all: ordered, shown: shown, more: max(0, ordered.count - shown.count))
    }
}
