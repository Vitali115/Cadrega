import CoreGraphics
import Foundation

/// The efforts a model takes, as the steps of the composer's slider: in rising order, each with
/// its place along the track, and the step a touch lands on.
public struct EffortScale: Hashable, Sendable {
    /// The efforts in rising order ("low", "medium", "high"…), as the core takes them.
    public let steps: [String]

    /// The order the known efforts rise in.
    public static let order = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]

    /// From a model's own `efforts`: doubles dropped; sorted when every one is known, else kept
    /// in the catalog's order (a level nobody knows keeps the place its runtime gave it).
    public init(efforts: [String]) {
        var seen = Set<String>()
        let unique = efforts.filter { !$0.isEmpty && seen.insert($0).inserted }
        if unique.allSatisfy({ Self.order.contains($0) }) {
            steps = unique.sorted { (Self.order.firstIndex(of: $0) ?? 0) < (Self.order.firstIndex(of: $1) ?? 0) }
        } else {
            steps = unique
        }
    }

    public var count: Int { steps.count }
    /// A slider is worth showing: there is more than one level to choose.
    public var isAdjustable: Bool { steps.count > 1 }

    /// The step of an effort: its own; for one this model does not take, the nearest known level
    /// below it, else the lowest; nil when the model takes no effort at all.
    public func index(of effort: String) -> Int? {
        guard !steps.isEmpty else { return nil }
        if let exact = steps.firstIndex(of: effort) { return exact }
        guard let rank = Self.order.firstIndex(of: effort) else { return 0 }
        let below = steps.indices.last { (Self.order.firstIndex(of: steps[$0]) ?? .max) <= rank }
        return below ?? 0
    }

    /// Where a step sits along the track, 0 at the first and 1 at the last.
    public func fraction(at index: Int) -> Double {
        guard steps.count > 1 else { return 1 }
        return Double(min(max(index, 0), steps.count - 1)) / Double(steps.count - 1)
    }

    /// The step nearest a place along the track.
    public func index(atFraction fraction: Double) -> Int {
        guard steps.count > 1 else { return 0 }
        let clamped = min(max(fraction, 0), 1)
        return Int((clamped * Double(steps.count - 1)).rounded())
    }

    public func effort(atFraction fraction: Double) -> String? {
        steps.isEmpty ? nil : steps[index(atFraction: fraction)]
    }

    /// The thumb's centre for a step, on a track whose thumb travels from `start` to `end`.
    public func position(of index: Int, from start: CGFloat, to end: CGFloat) -> CGFloat {
        start + (end - start) * CGFloat(fraction(at: index))
    }

    /// The step a touch at `x` lands on, on the same track.
    public func index(at x: CGFloat, from start: CGFloat, to end: CGFloat) -> Int {
        guard end > start else { return 0 }
        return index(atFraction: Double((x - start) / (end - start)))
    }

    /// The words of an effort, as the slider says them.
    public static func label(_ effort: String) -> String {
        switch effort {
        case "none", "minimal": "Immediato"
        case "low": "Basso"
        case "medium": "Medio"
        case "high": "Alto"
        case "xhigh": "Molto alto"
        case "max": "Max"
        case "ultra": "Ultra"
        case "auto": "Automatico"
        case "": "Predefinito"
        default: effort.prefix(1).uppercased() + effort.dropFirst()
        }
    }
}

/// What the composer says of its model in one line: whose mark, the model's short name, the effort.
public struct ComposerSummary: Hashable, Sendable {
    public var provider: ProviderID
    public var logo: ProviderLogo
    /// "Opus 5.5", "GPT-5.5 Codex": the model's label without what the mark already says.
    public var model: String
    /// "Alto"; nil for a model that takes no effort.
    public var effort: String?
    /// The account's name, when the provider has more than one.
    public var account: String?
}

extension ComposerOptions {
    /// The slider's steps for a selection: the selected model's own efforts.
    public func scale(for selection: ModelSelection) -> EffortScale { EffortScale(efforts: efforts(for: selection)) }

    /// A model's label as the closed composer reads it: no "Claude " in front of what Claude's mark
    /// already says, no context-window suffix.
    public static func shortLabel(_ label: String) -> String {
        var out = label.trimmingCharacters(in: .whitespaces)
        if let range = out.range(of: #"\s*(with\s+\S+\s+context|\(\S+\s+context\))$"#, options: [.regularExpression, .caseInsensitive]) { out.removeSubrange(range) }
        if out.lowercased().hasPrefix("claude "), out.count > 7 { out.removeFirst(7) }
        return out
    }

    public func summary(for selection: ModelSelection) -> ComposerSummary {
        let scale = scale(for: selection)
        let accounts = provider(selection.provider)?.accounts ?? []
        return ComposerSummary(
            provider: selection.provider,
            logo: ProviderLogo(provider: selection.provider, model: selection.model),
            model: Self.shortLabel(label(for: selection)),
            effort: scale.steps.isEmpty ? nil : EffortScale.label(scale.steps.contains(selection.effort) ? selection.effort : scale.steps[scale.index(of: selection.effort) ?? 0]),
            account: accounts.count > 1 ? accounts.first { $0.id == selection.instance }?.label : nil)
    }
}
