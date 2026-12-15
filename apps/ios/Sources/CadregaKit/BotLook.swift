import Foundation

/// How a Bot's avatar looks: its shape and colour (contracts `BotProfile`).
public struct BotLook: Hashable, Sendable {
    public var shape: String
    public var color: String

    public init(shape: String, color: String) {
        self.shape = shape
        self.color = color
    }

    /// Segretario's own face where no Mac has said yet what it looks like: the squint, in blue.
    public static let segretarioFallback = BotLook(shape: "squint", color: "blue")

    /// The face of the Bot with this name (case and spaces aside), among the Macs' chats in the order
    /// given: the first that is a living Bot, its shape and colour, each filled from `fallback` when blank.
    public static func named(_ name: String, among computers: [[Conversation]], fallback: BotLook) -> BotLook? {
        let wanted = name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        for chats in computers {
            for chat in chats where chat.botDeletedAt == nil {
                guard let bot = chat.bot, bot.name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == wanted else { continue }
                let shape = bot.shape.trimmingCharacters(in: .whitespaces)
                let color = bot.color.trimmingCharacters(in: .whitespaces)
                return BotLook(shape: shape.isEmpty ? fallback.shape : shape, color: color.isEmpty ? fallback.color : color)
            }
        }
        return nil
    }

    /// Segretario's face for the Bot tab: the one a Mac lists (the linked Macs first), else its own.
    public static func segretario(among computers: [[Conversation]]) -> BotLook {
        named("Segretario", among: computers, fallback: segretarioFallback) ?? segretarioFallback
    }
}

@MainActor
extension ComputerHub {
    /// Segretario as the Macs list it, the linked ones first.
    public var segretarioLook: BotLook {
        let ordered = computers.filter(\.isOnline) + computers.filter { !$0.isOnline }
        return BotLook.segretario(among: ordered.map(\.bots))
    }
}

/// The person's own bubbles: neutral in a chat, in the Bot's colour in a Bot's chat (the desktop's
/// `BOT_BUBBLE`, a darker step than the Bot's body so white text reads on every hue).
public enum UserBubbleTint {
    /// A bubble's fill and its text, as 0xRRGGBB.
    public struct Colors: Hashable, Sendable {
        public var fill: UInt32
        public var text: UInt32
    }

    public static let dark: [String: UInt32] = [
        "brown": 0x8C5D31, "red": 0xCF2B35, "orange": 0xCD5309, "yellow": 0xC8770C, "green": 0x0E9F5A,
        "cyan": 0x0E9886, "blue": 0x116DD2, "violet": 0x7845D7, "magenta": 0xCF297E,
    ]
    public static let light: [String: UInt32] = [
        "brown": 0x86592E, "red": 0xC82532, "orange": 0xD2550A, "yellow": 0xC2730B, "green": 0x0D9655,
        "cyan": 0x0D9381, "blue": 0x126FD4, "violet": 0x7442D1, "magenta": 0xC82779,
    ]
    /// What "original" becomes on each body (`ORIGINAL_HUE`).
    static let originalHue: [String: String] = [
        "claude-code": "orange", "codex": "blue", "spark": "green", "nova": "gray", "squint": "blue", "doze": "orange", "orbital-pebble": "blue",
    ]
    static let hues: Set<String> = ["black", "brown", "red", "orange", "yellow", "green", "cyan", "blue", "violet", "magenta", "gray"]

    /// A Bot's colour as a palette hue: an official look reads as its character's hue, a colour
    /// nobody knows as blue (`paletteHue`, `botColor`).
    public static func hue(shape: String, color: String) -> String {
        let color = color.trimmingCharacters(in: .whitespaces)
        if color == "original" { return originalHue[shape.trimmingCharacters(in: .whitespaces)] ?? "blue" }
        return hues.contains(color) ? color : "blue"
    }

    /// The colours of the person's bubbles in this chat, or nil for the neutral ones: only a Bot's
    /// own chat is tinted, never a group's, a Bot with a photo, or a black or grey Bot.
    public static func colors(for chat: Conversation?, dark isDark: Bool) -> Colors? {
        guard let chat, let bot = chat.bot, !chat.isGroup, chat.botDeletedAt == nil, bot.photo.isEmpty else { return nil }
        guard let fill = (isDark ? dark : light)[hue(shape: bot.shape, color: bot.color)] else { return nil }
        return Colors(fill: fill, text: isDark ? 0xF5F5F5 : 0xFFFFFF)
    }
}
