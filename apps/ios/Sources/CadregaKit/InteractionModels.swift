import CoreGraphics
import Foundation

// The small states behind the app's motion: what Home shows in its middle, the sidebar's three
// ways, the Macs in the top pill, where the effort slider floats over the keyboard, and a
// message held, answered and let go. Plain values, so each can be checked without a screen.

/// The lists between Home's toolbar and composer.
public enum HomeCanvas {
    public static let lists = HomeList.allCases
}

/// The sidebar's ways, the same three as the tab bar's and in its order.
public enum SidebarNav: String, CaseIterable, Identifiable, Sendable {
    case home, bots, artifacts
    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .home: "Home"
        case .bots: "Bot"
        case .artifacts: "Artefatti"
        }
    }
}

// MARK: The Macs in the top pill

/// How a Mac is reached right now, as the pill's dot says it.
public enum DeviceStatus: String, Equatable, Sendable {
    case online, connecting, offline, refused

    public init(link: Computer.Link, reach: ComputerReach? = nil) {
        if reach == .invalidKey { self = .refused; return }
        if reach == .connecting { self = .connecting; return }
        switch link {
        case .online: self = .online
        case .connecting: self = .connecting
        case .offline: self = .offline
        }
    }

    public var label: String {
        switch self {
        case .online: "collegato"
        case .connecting: "in collegamento"
        case .offline: "non collegato"
        case .refused: "chiave rifiutata"
        }
    }
}

/// One Mac in the pill.
public struct DeviceSegment: Identifiable, Equatable, Sendable {
    public var id: String
    public var name: String
    public var symbol: String
    public var status: DeviceStatus
    public var selected: Bool
    /// Its name is written beside its drawing; else the drawing and the dot alone.
    public var named: Bool

    public init(id: String, name: String, symbol: String, status: DeviceStatus, selected: Bool = false, named: Bool = true) {
        self.id = id
        self.name = name
        self.symbol = symbol
        self.status = status
        self.selected = selected
        self.named = named
    }
}

public enum DevicePill {
    /// Only the picked Mac carries its name; every other Mac shows its icon (and dot when not settled online).
    public static let namedLimit = 1

    /// Every Mac, in the hub's order, the picked one marked. With no pick, the first is picked.
    public static func segments(_ devices: [DeviceSegment], selectedID: String?) -> [DeviceSegment] {
        let picked = devices.contains { $0.id == selectedID } ? selectedID : devices.first?.id
        return devices.map { device in
            var out = device
            out.selected = device.id == picked
            out.named = out.selected
            out.name = shortName(device.name)
            return out
        }
    }

    /// «MacBook Pro di Alex» is «MacBook Pro» in the pill.
    public static func shortName(_ name: String) -> String {
        let trimmed = name.trimmingCharacters(in: .whitespaces)
        for separator in [" di ", " de ", " of ", "’s ", "'s "] {
            if let range = trimmed.range(of: separator, options: .caseInsensitive) {
                let head = String(trimmed[..<range.lowerBound])
                let tail = String(trimmed[range.upperBound...])
                // «iMac di Anna» keeps the machine; «Alex's MacBook» keeps it too.
                let machine = separator.contains("s ") ? tail : head
                if !machine.isEmpty { return machine }
            }
        }
        return trimmed
    }

    /// «2 Mac su 3 collegati», read aloud.
    public static func summary(_ segments: [DeviceSegment]) -> String {
        guard !segments.isEmpty else { return "Nessun Mac collegato" }
        let online = segments.filter { $0.status == .online }.count
        return segments.count == 1 ? "\(segments[0].name), \(segments[0].status.label)" : "\(online) Mac su \(segments.count) collegati"
    }
}

/// A Mac's dot in the pill: always there while the Mac is not reached (amber, grey, red); green
/// only for a moment when the Mac connects, then gone, so that two Macs keep their names.
public struct DeviceDotVisibility: Equatable, Sendable {
    /// How long the green dot confirms a connection before it leaves.
    public static let settleDelay: TimeInterval = 2.5

    public private(set) var status: DeviceStatus
    public private(set) var showsDot: Bool
    /// When the green dot leaves; nil while there is nothing to wait for.
    public private(set) var hidesAt: Date?

    /// A Mac first seen at `now`. `settled`: already past its confirmation (a screenshot's state).
    public init(status: DeviceStatus, at now: Date, settled: Bool = false) {
        self.status = status
        if status == .online, settled {
            showsDot = false
            hidesAt = nil
        } else {
            showsDot = true
            hidesAt = status == .online ? now.addingTimeInterval(Self.settleDelay) : nil
        }
    }

    /// The Mac's state as it now is: a change shows the dot at once in its new colour; on the way
    /// to online it stays for `settleDelay`. The same state again changes nothing.
    public mutating func update(_ next: DeviceStatus, at now: Date) {
        guard next != status else { return }
        status = next
        showsDot = true
        hidesAt = next == .online ? now.addingTimeInterval(Self.settleDelay) : nil
    }

    /// The clock moved on: a green dot whose time is up leaves.
    public mutating func settle(at now: Date) {
        guard status == .online, let hidesAt, now >= hidesAt else { return }
        showsDot = false
        self.hidesAt = nil
    }
}

// MARK: The composer's look

/// How a composer stands: Home's is open on two rows from the start, with the Mac as an
/// icon-only picker beside the trailing action and the project's name only when one is chosen.
public struct ComposerChrome: Equatable, Sendable {
    /// Two rows even at rest and empty: the model and its effort are there to touch.
    public var alwaysExpanded: Bool
    /// The Mac of a new chat, beside the model or trailing actions.
    public var showsMacChip: Bool
    /// When true, the Mac chip draws its icon alone (with no name) whenever at least one Mac is paired.
    public var macChipIconOnly: Bool
    /// The project's folder name beside the model, when one is chosen.
    public var showsProjectChip: Bool

    public init(alwaysExpanded: Bool = false, showsMacChip: Bool = true, macChipIconOnly: Bool = false, showsProjectChip: Bool = false) {
        self.alwaysExpanded = alwaysExpanded
        self.showsMacChip = showsMacChip
        self.macChipIconOnly = macChipIconOnly
        self.showsProjectChip = showsProjectChip
    }

    public static let standard = ComposerChrome()
    public static let home = ComposerChrome(alwaysExpanded: true, showsMacChip: true, macChipIconOnly: true, showsProjectChip: true)

    public func isExpanded(focused: Bool, hasDraft: Bool, plusOpen: Bool) -> Bool {
        alwaysExpanded || focused || hasDraft || plusOpen
    }

    /// The Mac's chip: a new chat's alone, where this composer shows it (1+ Macs when icon-only, 2+ otherwise).
    public func macChipVisible(newChat: Bool, computers: Int) -> Bool {
        showsMacChip && newChat && computers >= (macChipIconOnly ? 1 : 2)
    }

    /// The project's name as its chip writes it; nil (nothing at all) with no project chosen.
    public func projectLabel(newChat: Bool, cwd: String?) -> String? {
        guard showsProjectChip, newChat, let cwd = cwd?.trimmingCharacters(in: .whitespacesAndNewlines), !cwd.isEmpty else { return nil }
        let name = (cwd as NSString).lastPathComponent
        return name.isEmpty ? cwd : name
    }
}

// MARK: The effort overlay

/// The effort and the model, floating over the page and the open keyboard, which stay where they
/// are and blur underneath.
public struct EffortOverlayState: Equatable, Sendable {
    public enum Phase: Equatable, Sendable { case closed, slider, models }

    public private(set) var phase: Phase = .closed
    /// The keyboard was up when it opened: it stays up, under the blur, and is there on the way back.
    public private(set) var keepsKeyboard = false

    public init() {}

    public var isOpen: Bool { phase != .closed }
    public var showsModels: Bool { phase == .models }

    /// `adjustable`: the model takes more than one effort; one alone opens on the models.
    public mutating func open(keyboardUp: Bool, adjustable: Bool) {
        keepsKeyboard = keyboardUp
        phase = adjustable ? .slider : .models
    }

    /// The model's name touched: its list opens over the slider, and closes again.
    public mutating func toggleModels() {
        guard isOpen else { return }
        phase = phase == .models ? .slider : .models
    }

    /// A model picked: back to the slider, on the new model's efforts.
    public mutating func picked() {
        if isOpen { phase = .slider }
    }

    public mutating func close() {
        phase = .closed
    }

    /// How far above the screen's bottom the slider's lower edge floats: just above the keyboard
    /// when it is up, else where the composer rests.
    public static func bottomInset(keyboardHeight: CGFloat, restingInset: CGFloat, gap: CGFloat = 12) -> CGFloat {
        keyboardHeight > 0 ? keyboardHeight + gap : max(restingInset, gap)
    }

    /// How tall the models' list may be: what is left between the top pill and the slider's header.
    public static func modelsHeight(screenHeight: CGFloat, topInset: CGFloat, bottomInset: CGFloat, sliderBlock: CGFloat = 132, pill: CGFloat = 64) -> CGFloat {
        min(380, max(140, screenHeight - topInset - pill - bottomInset - sliderBlock))
    }
}

// MARK: A message held, answered, let go

/// A message under the finger: held, it lifts with its reactions and its actions; «Rispondi»
/// docks it above the composer while the others blur; the cross sends it back.
public struct ReplyFocus: Equatable, Sendable {
    public enum Phase: Equatable, Sendable {
        case idle
        /// Held: the reactions above, the actions below.
        case focused(String)
        /// Docked above the composer; the next message answers it.
        case replying(String)
        /// On its way back to its place in the chat.
        case returning(String)
    }

    public private(set) var phase: Phase = .idle

    public init() {}

    /// The message lifted out of the chat, in any phase.
    public var itemID: String? {
        switch phase {
        case .idle: nil
        case .focused(let id), .replying(let id), .returning(let id): id
        }
    }

    public var isFocused: Bool { if case .focused = phase { true } else { false } }
    public var isReplying: Bool { if case .replying = phase { true } else { false } }

    /// The message the composer's next send answers.
    public var replyTo: String? { if case .replying(let id) = phase { id } else { nil } }

    /// The composer's words while it answers.
    public var placeholder: String? { isReplying ? "Rispondi" : nil }

    /// This message is drawn lifted: its place in the chat stays, empty.
    public func isLifted(_ id: String) -> Bool { itemID == id }

    /// How much the rest of the chat blurs.
    public var blur: CGFloat {
        switch phase {
        case .idle, .returning: 0
        case .focused: 6
        case .replying: 16
        }
    }

    /// The chat's own controls (the sidebar, the menu) step aside for the cross.
    public var showsCancel: Bool { isReplying }

    public mutating func hold(_ id: String) {
        guard phase == .idle else { return }
        phase = .focused(id)
    }

    /// A touch outside, or an action that is not an answer.
    public mutating func release() {
        if case .focused(let id) = phase { phase = .returning(id) }
    }

    public mutating func reply() {
        if case .focused(let id) = phase { phase = .replying(id) }
    }

    /// The cross, or the answer sent: the message goes back up as the blur clears.
    public mutating func cancel() {
        if case .replying(let id) = phase { phase = .returning(id) }
    }

    /// It is back in its place.
    public mutating func settle() {
        if case .returning = phase { phase = .idle }
    }

    /// Where the lifted message, its reactions and its actions stand.
    public struct Placement: Equatable, Sendable {
        /// How far the message moves from its place (negative: up) so that everything fits.
        public var shift: CGFloat
        public var pillY: CGFloat
        public var menuY: CGFloat
    }

    /// The reactions sit just above the message and the actions just under it; when the actions
    /// would go under the composer, or the reactions over the top bar, everything moves together.
    public static func placement(message: CGRect, top: CGFloat, bottom: CGFloat, pillHeight: CGFloat = 46, menuHeight: CGFloat = 148, gap: CGFloat = 8) -> Placement {
        var shift: CGFloat = 0
        let overflow = message.maxY + gap + menuHeight - bottom
        if overflow > 0 { shift = -overflow }
        let headroom = message.minY + shift - gap - pillHeight - top
        if headroom < 0 { shift -= headroom }
        return Placement(shift: shift, pillY: message.minY + shift - gap - pillHeight, menuY: message.maxY + shift + gap)
    }

    /// Where the docked message's top edge is: its lower edge a breath above the composer.
    public static func dockedY(messageHeight: CGFloat, composerTop: CGFloat, gap: CGFloat = 8) -> CGFloat {
        composerTop - gap - messageHeight
    }
}

// MARK: Reactions

/// An emoji left on a message, and who left it.
public struct MessageReaction: Equatable, Sendable {
    public var emoji: String
    /// "person", or the Bot's chat.
    public var by: String

    public init(emoji: String, by: String) {
        self.emoji = emoji
        self.by = by
    }
}

public enum MessageReactions {
    /// The six in the pill, in the pill's order.
    public static let quick = ["❤️", "👍", "👎", "😂", "‼️", "✅"]
    /// What opens behind the pill's last button.
    public static let more = ["🙏", "🔥", "🎉", "👀", "🤔", "😮", "😢", "😡", "👏", "💯", "🚀", "⭐️", "💡", "🤝", "👌", "🙌", "❓", "🫡"]

    public struct Group: Identifiable, Equatable, Sendable {
        public var emoji: String
        public var count: Int
        /// The person left it: a touch takes it away.
        public var mine: Bool
        public var id: String { emoji }
    }

    /// A record's reactions as the core sends them (`[{ emoji, by, at }]`).
    public static func parse(_ value: JSONValue?) -> [MessageReaction] {
        (value?.array ?? []).compactMap { entry in
            guard let emoji = entry["emoji"]?.string, !emoji.isEmpty else { return nil }
            return MessageReaction(emoji: emoji, by: entry["by"]?.string ?? "")
        }
    }

    /// Each emoji once, in the order it first came, with how many left it.
    public static func groups(_ reactions: [MessageReaction]) -> [Group] {
        var out: [Group] = []
        for reaction in reactions {
            if let at = out.firstIndex(where: { $0.emoji == reaction.emoji }) {
                out[at].count += 1
                out[at].mine = out[at].mine || reaction.by == "person"
            } else {
                out.append(Group(emoji: reaction.emoji, count: 1, mine: reaction.by == "person"))
            }
        }
        return out
    }

    /// The person touched an emoji: it is left when it was not there, taken away when it was.
    public static func toggled(_ reactions: [MessageReaction], emoji: String) -> (reactions: [MessageReaction], on: Bool) {
        if reactions.contains(where: { $0.emoji == emoji && $0.by == "person" }) {
            return (reactions.filter { !($0.emoji == emoji && $0.by == "person") }, false)
        }
        return (reactions + [MessageReaction(emoji: emoji, by: "person")], true)
    }

    /// As a record carries them.
    public static func json(_ reactions: [MessageReaction], at: Double) -> JSONValue {
        .array(reactions.map { .object(["emoji": .string($0.emoji), "by": .string($0.by), "at": .number(at)]) })
    }
}

/// The message an answer points to, as the chat shows it above the answer.
public struct ReplyRef: Codable, Hashable, Sendable {
    public var itemId: String
    /// Its words when the answer was written.
    public var text: String
    /// "person", or the Bot or chat that wrote it.
    public var author: String

    public init(itemId: String, text: String, author: String) {
        self.itemId = itemId
        self.text = text
        self.author = author
    }
}
