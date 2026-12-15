import Foundation

// packages/contracts/src/voice-{calls,realtime,engines}.ts. On reads the string discriminants
// are open: a newer engine, status or note kind survives a round trip through the journal.
// Commands use closed choices and explicit consent flags (CoreClient+Calls).

public struct VoiceCallEntry: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    /// "user", "assistant", "system".
    public var role: String
    public var text: String
    public var at: Double
    public var interrupted: Bool?
    public var partial: Bool?
}

/// Full record returned by get, decline and end. Times are epoch milliseconds, possibly fractional.
public struct VoiceCallRecord: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var conversationId: String
    public var linkedChatId: String?
    public var remoteComputerPin: String?
    public var kind: String
    public var direction: String
    public var engine: String
    public var voice: String
    public var speed: Double
    public var language: String
    public var videoEnabled: Bool
    public var startedAt: Double
    public var endedAt: Double?
    public var durationMs: Double?
    public var status: String
    public var reason: String?
    public var summaryStatus: String
    public var title: String?
    public var summary: String?
    public var entries: [VoiceCallEntry]
}

/// What list and voice.call.state carry. Never substitute an empty transcript for this count.
public struct VoiceCallState: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var conversationId: String
    public var linkedChatId: String?
    public var remoteComputerPin: String?
    public var kind: String
    public var direction: String
    public var engine: String
    public var voice: String
    public var speed: Double
    public var language: String
    public var videoEnabled: Bool
    public var startedAt: Double
    public var endedAt: Double?
    public var durationMs: Double?
    public var status: String
    public var reason: String?
    public var summaryStatus: String
    public var title: String?
    public var summary: String?
    public var entryCount: UInt
}

/// A finished call on a journal notice. Its conversation is the item's, never inferred from its id.
public struct VoiceCallCard: Codable, Hashable, Sendable {
    public var callId: String
    public var kind: String
    public var direction: String
    public var engine: String
    public var voice: String
    public var videoEnabled: Bool
    public var startedAt: Double
    public var endedAt: Double?
    public var durationMs: Double
    public var status: String
    public var entryCount: UInt
    public var summaryStatus: String
    public var title: String?
    public var summary: String?

    /// The wire calls this status ("ended", "missed", "declined", "failed").
    public var outcome: String { status }
}

public struct VoiceCallRing: Codable, Hashable, Sendable {
    public var callId: String
    public var conversationId: String
    /// Can also be the title of a normal chat for a requested callback.
    public var botName: String
    public var botColor: String?
    public var reason: String?
    public var video: Bool?
    public var at: Double
}

/// Used both in connection.notes and on voice.note. The push envelope supplies chat and call ids.
public struct VoiceCallNote: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var text: String
    public var speak: Bool
    /// v2: work, idle, progress, result, question, resolved, typed, resume. Absent on v1.
    public var kind: String?
    public var runId: String?
    public var questionId: String?
}

/// A possible echo, confirmed only by sending this offer's id with voice.text.
public struct VoiceOffer: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var text: String
}

/// Contains ephemeral socket credentials. Keep this in the active call only, never in the journal.
public struct VoiceConnection: Codable, Sendable {
    public var conversationId: String
    public var callId: String
    public var notes: [VoiceCallNote]?
    public var engine: String
    public var url: String
    public var protocols: [String]
    public var expiresAt: Double?
    public var session: [String: JSONValue]
    public var sampleRate: Int
}

/// start and answer share update's shape, except only update can return a session patch.
public struct VoiceCallUpdate: Codable, Sendable {
    public var call: VoiceCallRecord
    public var connection: VoiceConnection?
    public var linkedChatId: String?
    public var useCodexWebRtc: Bool?
    public var sessionPatch: [String: JSONValue]?
}

public struct VoiceSDPAnswer: Codable, Sendable {
    public var conversationId: String
    public var sdp: String
}

public struct VoiceRealtimeResult: Codable, Sendable {
    public var output: String?
    public var autoEndAfterReply: Bool?
}

public struct VoiceTextResult: Codable, Sendable {
    public var sent: Bool
}

public struct VoiceEngineStatus: Codable, Hashable, Sendable {
    public struct Account: Codable, Hashable, Sendable, Identifiable {
        public var id: String
        public var name: String
    }
    public struct Model: Codable, Hashable, Sendable, Identifiable {
        public var id: String
        public var label: String
    }
    public struct Voice: Codable, Hashable, Sendable, Identifiable {
        public var id: String
        public var label: String
        public var description: String?
        public var gender: String?
    }
    public struct Capabilities: Codable, Hashable, Sendable {
        public var frontAgent: Bool
        public var liveVoiceSwitch: Bool
        public var speed: Bool
        public var videoFrames: Bool
    }

    public var engine: String
    public var available: Bool
    public var reason: String?
    public var accounts: [Account]?
    public var models: [Model]?
    public var voices: [Voice]?
    public var capabilities: Capabilities?
    public var note: String?
}

public struct VoiceSettings: Codable, Hashable, Sendable {
    public struct Cleanup: Codable, Hashable, Sendable {
        public var enabled: Bool
        public var level: String
        public var provider: String?
        public var model: String?
        public var afterSend: String?
    }
    public struct Dictation: Codable, Hashable, Sendable {
        public var engine: String
        public var account: String?
        public var language: String
        public var cleanup: Cleanup?
    }
    public struct OrbLook: Codable, Hashable, Sendable {
        public var type: String?
        public var palette: String?
    }
    public struct Realtime: Codable, Hashable, Sendable {
        public var engine: String
        public var speed: Double?
        public var language: String?
        public var account: String?
        public var voices: [String: String]?
        public var looks: [String: [String: OrbLook]]?
    }

    // Older Macs can return just the original Codex voice settings.
    public var voice: String
    public var language: String
    public var style: String?
    public var instructions: String?
    public var effortNotice: Bool?
    public var effortNoticeDismissed: Bool?
    public var pill: Bool?
    public var pillShortcut: String?
    public var voiceShortcut: String?
    public var dictation: Dictation?
    public var realtime: Realtime?
}

public struct BotVoiceSettings: Codable, Hashable, Sendable {
    public var engine: String?
    public var voice: String?
    public var speed: Double?
    public var language: String?
    public var allowIncomingCalls: Bool?
}

// Connect mobile v1. A missing method is represented by nil, never a fabricated Mac clock.
public struct MobileCapabilities: Codable, Equatable, Sendable {
    public struct Voice: Codable, Equatable, Sendable {
        public let transports: [String]
        public let notesV2: Bool
        public let botVoiceUpdate: Bool
        public let invites: Bool
        public let callback: Bool
    }
    public struct Push: Codable, Equatable, Sendable {
        public let enabled: Bool
        public let environments: [String]
        public let maxTokenHexBytes: Int
    }
    public let version: Int
    public let nowMs: UInt64
    public let voice: Voice
    public let push: Push
}

public struct MobileActiveInvite: Codable, Equatable, Sendable {
    public enum Kind: String, Codable, Sendable { case botRing, callback }
    public let kind: Kind
    public let conversationId: String
    public let callId: String
    public let runId: String?
    public let at: UInt64
    public let expiresAt: UInt64
    public let botName: String?
}

public struct MobileBotVoicePatch: Codable, Equatable, Sendable {
    public var engine: VoiceCallPreferences.Engine?
    /// Omitted keeps the current value. The mobile contract accepts "" as an explicit reset.
    public var voice: String?
    public var language: VoiceCallPreferences.Language?
    public var speed: Double?
    public var allowIncomingCalls: Bool?

    public init(engine: VoiceCallPreferences.Engine? = nil, voice: String? = nil,
                language: VoiceCallPreferences.Language? = nil, speed: Double? = nil, allowIncomingCalls: Bool? = nil) {
        self.engine = engine
        self.voice = voice
        self.language = language
        self.speed = speed
        self.allowIncomingCalls = allowIncomingCalls
    }
}

public struct MobileBotVoiceConsent: Codable, Equatable, Sendable {
    public let computerPin: String
    public let conversationId: String
    public init(computerPin: String, conversationId: String) {
        self.computerPin = computerPin
        self.conversationId = conversationId
    }
}

public struct MobileBotVoiceUpdateResult: Codable, Equatable, Sendable {
    public let conversationId: String
    public let botRevision: UInt64
    public let voice: BotVoiceSettings
}

enum BotVoiceRefusal: String, LocalizedError {
    case stale, homeOnly = "home-only", forbidden, notBot = "not-bot"

    var errorDescription: String? {
        switch self {
        case .stale: "Il profilo è cambiato sul Mac. Controlla i valori aggiornati e conferma di nuovo."
        case .homeOnly, .forbidden: "Modifica sul Mac del Bot"
        case .notBot: "Questo Bot non è più disponibile."
        }
    }
}
