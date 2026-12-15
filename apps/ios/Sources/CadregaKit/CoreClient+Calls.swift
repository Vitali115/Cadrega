import Foundation

public enum VoiceCallMode: String, Sendable {
    case inline, linked, bot
}

public struct VoiceCallPreferences: Sendable {
    public enum Engine: String, Sendable, Codable { case codex, grok, gemini }
    public enum Language: String, Sendable, Codable, CaseIterable { case auto, it, en, es, fr, de, pt }

    public var engine: Engine?
    public var voice: String?
    public var speed: Double?
    public var language: Language?

    public init(engine: Engine? = nil, voice: String? = nil, speed: Double? = nil, language: Language? = nil) {
        self.engine = engine
        self.voice = voice
        self.speed = speed
        self.language = language
    }

    fileprivate func params() throws -> [String: JSONValue] {
        var params: [String: JSONValue] = [:]
        if let engine { params["engine"] = .string(engine.rawValue) }
        if let voice { params["voice"] = try voiceString(voice, max: 80, trim: true) }
        if let speed {
            guard (0.5...2).contains(speed) else { throw CoreError.rejected("Velocità della voce non valida.") }
            params["speed"] = .number(speed)
        }
        if let language { params["language"] = .string(language.rawValue) }
        return params
    }
}

/// Zod measures strings in UTF-16. Never truncate a command, tool arguments or a sentence.
private func voiceString(_ value: String, max: Int = 200, trim: Bool = false, allowEmpty: Bool = false) throws -> JSONValue {
    let text = trim ? value.trimmingCharacters(in: .whitespacesAndNewlines) : value
    guard allowEmpty || !text.isEmpty else { throw CoreError.rejected("Manca un campo della chiamata.") }
    guard text.utf16.count <= max else { throw CoreError.tooLarge("Il campo supera il limite di \(max) caratteri.") }
    return .string(text)
}

/// Events the phone reports to the Mac for a front voice. Audio goes to the provider directly.
public enum VoiceRealtimeEvent: Sendable {
    case open
    case heard(text: String, overVoice: Bool, startedAt: Double? = nil)
    case replied
    case said(text: String, startedAt: Int64, endedAt: Int64, interrupted: Bool, audible: Bool)
    /// This id belongs to the provider's tool invocation, distinct from the outer callId.
    case call(callID: String, name: String, arguments: String)
    case closed(reason: String? = nil)

    func json() throws -> JSONValue {
        switch self {
        case .open: return ["type": "open"]
        case .replied: return ["type": "replied"]
        case let .heard(text, overVoice, startedAt):
            var event: [String: JSONValue] = [
                "type": "heard", "text": try voiceString(text, max: 4_000, trim: true), "overVoice": .bool(overVoice),
            ]
            if let startedAt {
                guard startedAt >= 0, JSONValue.isWireNumber(startedAt) else { throw CoreError.rejected("Inizio del parlato non valido.") }
                event["startedAt"] = .number(startedAt)
            }
            return .object(event)
        case let .said(text, startedAt, endedAt, interrupted, audible):
            guard startedAt >= 0, endedAt >= 0, JSONValue.isWireNumber(Double(startedAt)), JSONValue.isWireNumber(Double(endedAt)) else {
                throw CoreError.rejected("Tempi di riproduzione non validi.")
            }
            return [
                "type": "said", "text": try voiceString(text, max: 8_000, trim: true, allowEmpty: true),
                "startedAt": .number(Double(startedAt)), "endedAt": .number(Double(endedAt)),
                "interrupted": .bool(interrupted), "audible": .bool(audible),
            ]
        case let .call(callID, name, arguments):
            return [
                "type": "call", "callId": try voiceString(callID), "name": try voiceString(name, max: 64),
                "arguments": try voiceString(arguments, max: 20_000, allowEmpty: true),
            ]
        case .closed(let reason):
            var event: [String: JSONValue] = ["type": "closed"]
            if let reason { event["reason"] = try voiceString(reason, max: 400, allowEmpty: true) }
            return .object(event)
        }
    }
}

// One POST per command. A lost answer to start, answer or a tool must be reconciled on the Mac,
// never replayed. The clientID is that of the Mac's global /events connection.
extension CoreClient {
    public func voiceEngines() async throws -> [VoiceEngineStatus] {
        try await call("voice.engines")
    }

    public func voiceSettingsGet() async throws -> VoiceSettings {
        try await call("voice.settings.get")
    }

    /// The client is already connected to the owning Mac. remoteComputerPin is for Core-to-Core delegation.
    public func voiceCallStart(
        conversationID: String?, mode: VoiceCallMode? = nil, newLinked: Bool? = nil,
        preferences: VoiceCallPreferences = .init(), video: Bool = false, selection: ModelSelection? = nil
    ) async throws -> VoiceCallUpdate {
        var params = try preferences.params()
        params["clientId"] = try voiceString(clientID)
        params["video"] = .bool(video)
        if let conversationID { params["conversationId"] = try voiceString(conversationID) }
        if let mode { params["mode"] = .string(mode.rawValue) }
        if let newLinked { params["newLinked"] = .bool(newLinked) }
        if let selection { params["selection"] = selection.json }
        return try await call("voice.call.start", params)
    }

    public func voiceCallAnswer(callID: String, video: Bool = false) async throws -> VoiceCallUpdate {
        try await call("voice.call.answer", ["callId": voiceString(callID), "clientId": voiceString(clientID), "video": .bool(video)])
    }

    public func voiceCallUpdate(callID: String, preferences: VoiceCallPreferences = .init(), videoEnabled: Bool? = nil) async throws -> VoiceCallUpdate {
        var params = try preferences.params()
        params["callId"] = try voiceString(callID)
        if let videoEnabled { params["videoEnabled"] = .bool(videoEnabled) }
        return try await call("voice.call.update", params)
    }

    @discardableResult
    public func voiceCallDecline(callID: String, reason: String? = nil) async throws -> VoiceCallRecord {
        try await call("voice.call.decline", finishParams(callID, reason))
    }

    @discardableResult
    public func voiceCallEnd(callID: String, reason: String? = nil) async throws -> VoiceCallRecord {
        try await call("voice.call.end", finishParams(callID, reason))
    }

    private func finishParams(_ id: String, _ reason: String?) throws -> [String: JSONValue] {
        var params = ["callId": try voiceString(id)]
        if let reason { params["reason"] = try voiceString(reason, max: 800, trim: true, allowEmpty: true) }
        return params
    }

    public func voiceCallGet(callID: String, timeout: TimeInterval = 60) async throws -> VoiceCallRecord {
        try await call("voice.call.get", ["callId": voiceString(callID)], timeout: timeout)
    }

    public func voiceCallList(conversationID: String, limit: Int? = nil, timeout: TimeInterval = 60) async throws -> [VoiceCallState] {
        var params = ["conversationId": try voiceString(conversationID)]
        if let limit {
            guard (1...200).contains(limit) else { throw CoreError.rejected("Il limite per le chiamate deve essere fra 1 e 200.") }
            params["limit"] = .number(Double(limit))
        }
        return try await call("voice.call.list", params, timeout: timeout)
    }

    /// WebRTC handoff after voice.call.start or answer returned useCodexWebRtc.
    public func voiceStart(conversationID: String, callID: String, sdp: String) async throws -> VoiceSDPAnswer {
        let answer: VoiceSDPAnswer = try await call("voice.start", [
            "conversationId": voiceString(conversationID), "callId": voiceString(callID, max: 80),
            "clientId": voiceString(clientID), "sdp": voiceString(sdp, max: 200_000),
        ])
        guard answer.conversationId == conversationID, !answer.sdp.isEmpty else { throw CoreError.decode("Risposta SDP non valida.") }
        return answer
    }

    public func voiceRealtime(conversationID: String, callID: String, event: VoiceRealtimeEvent) async throws -> VoiceRealtimeResult {
        try await call("voice.realtime", [
            "conversationId": voiceString(conversationID), "callId": voiceString(callID, max: 80), "event": event.json(),
        ])
    }

    @discardableResult
    public func voiceText(conversationID: String, callID: String, text: String, offerID: String? = nil) async throws -> VoiceTextResult {
        var params = try [
            "conversationId": voiceString(conversationID), "callId": voiceString(callID, max: 80),
            "text": voiceString(text, max: 20_000, trim: true),
        ]
        if let offerID { params["offerId"] = try voiceString(offerID, max: 80) }
        return try await call("voice.text", params)
    }
}

extension CoreClient {
    /// Older Cores used Zod's discriminated-union error on the method field.
    /// No network failure or authorization refusal means "old Mac".
    static func lacksMobileCapabilities(_ error: CoreError) -> Bool {
        let message: String
        switch error {
        case .rejected(let text), .http(404, let text), .http(501, let text): message = text
        default: return false
        }
        let text = message.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if text == "unknown mobile.capabilities" { return true }
        if ["method not found", "unknown method", "metodo sconosciuto", "metodo non trovato"].contains(where: {
            text == $0 || text.hasPrefix($0 + ": mobile.capabilities") || text == "\($0) mobile.capabilities"
        }) { return true }
        guard let issues = try? JSONDecoder().decode([JSONValue].self, from: Data(message.utf8)),
              issues.count == 1, let issue = issues.first, issue["path"] == ["method"] else { return false }
        return issue["code"] == "invalid_union_discriminator" ||
            (issue["code"] == "invalid_union" && issue["discriminator"] == "method" && issue["errors"] == [])
    }

    public func mobileCapabilities() async throws -> MobileCapabilities? {
        do {
            let result: MobileCapabilities = try await call("mobile.capabilities", ["clientId": voiceString(clientID)], timeout: 8)
            guard result.version == 1, JSONValue.isWireNumber(Double(result.nowMs)),
                  (1...512).contains(result.push.maxTokenHexBytes), result.push.enabled == !result.push.environments.isEmpty else {
                throw CoreError.decode("Versione o capacità del Mac non valide.")
            }
            return result
        } catch let error as CoreError where Self.lacksMobileCapabilities(error) { return nil }
    }

    public func mobileInviteCurrent() async throws -> MobileActiveInvite? {
        struct Result: Decodable { let invite: MobileActiveInvite? }
        let result: Result = try await call("mobile.invite.current", timeout: 8)
        guard let invite = result.invite else { return nil }
        guard !invite.conversationId.isEmpty, !invite.callId.isEmpty, invite.expiresAt > invite.at,
              JSONValue.isWireNumber(Double(invite.expiresAt)) else { throw CoreError.decode("Invito non valido.") }
        return invite
    }

    public func mobileBotVoiceUpdate(conversationID: String, expectedRevision: UInt64, patch: MobileBotVoicePatch,
                                     consent: MobileBotVoiceConsent? = nil) async throws -> MobileBotVoiceUpdateResult {
        guard patch != .init(), patch.engine != .gemini, JSONValue.isWireNumber(Double(expectedRevision)),
              patch.speed.map({ (0.5...2).contains($0) }) ?? true,
              patch.voice.map({ $0.range(of: #"^[A-Za-z0-9_.-]{0,80}$"#, options: .regularExpression) != nil }) ?? true
        else { throw CoreError.rejected("Preferenze della voce non valide.") }
        var params: [String: JSONValue] = [
            "conversationId": try voiceString(conversationID), "expectedRevision": .number(Double(expectedRevision)),
            "patch": try .encoding(patch),
        ]
        if patch.allowIncomingCalls == true {
            guard let consent, consent.conversationId == conversationID,
                  consent.computerPin.range(of: #"^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$"#, options: .regularExpression) != nil
            else { throw CoreError.rejected("Conferma le chiamate per questo Bot sul suo Mac.") }
            params["consent"] = try .encoding(consent)
        }
        let result: MobileBotVoiceUpdateResult = try await call("mobile.botVoice.update", params)
        guard result.conversationId == conversationID, result.botRevision == expectedRevision + 1 else {
            throw CoreError.decode("Il Mac non ha confermato la modifica del Bot.")
        }
        return result
    }
}
