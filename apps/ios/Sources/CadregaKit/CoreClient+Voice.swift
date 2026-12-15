import Foundation

/// What the Mac heard (`POST /voice/transcribe` → `{ result: { text, engine } }`).
public struct DictationTranscript: Decodable, Hashable, Sendable {
    public var text: String
    /// Who transcribed: "codex", "claude", "gemini", "meta", "grok"…
    public var engine: String?

    enum CodingKeys: String, CodingKey { case text, engine }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        text = c.lenient(String.self, .text) ?? ""
        engine = c.lenient(String.self, .engine)
    }
}

/// The dictation's text after the Mac's cleaner (contracts dictation.ts `DictationCleanup`).
public struct DictationCleanup: Decodable, Hashable, Sendable {
    /// What goes in the composer: the cleaned text, or what was said when it was refused.
    public var text: String
    /// What was said, word for word.
    public var raw: String
    public var cleaned: Bool
    /// The cleanup took words away: the text is never sent unseen.
    public var removed: Bool
    /// Why the raw text went in: "off", "empty", "tooLong", "refused", "timeout", "failed", "unavailable".
    public var kept: String?
    public var reason: String?

    enum CodingKeys: String, CodingKey { case text, raw, cleaned, removed, kept, reason }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        text = c.lenient(String.self, .text) ?? ""
        raw = c.lenient(String.self, .raw) ?? text
        cleaned = c.lenient(Bool.self, .cleaned) ?? false
        removed = c.lenient(Bool.self, .removed) ?? false
        kept = c.lenient(String.self, .kept)
        reason = c.lenient(String.self, .reason)
    }
}

/// A dictation the Mac could not transcribe: its words, and which engine failed how
/// (`{ error, engine, failure }`).
public struct DictationError: LocalizedError, Hashable, Sendable {
    public var message: String
    public var engine: String?
    /// "unavailable", "signedOut", "quota", "network", "failed"…
    public var failure: String?
    public var errorDescription: String? { message }

    /// The error an answer says, or nil when it says none.
    static func from(status: Int, body: Data) -> DictationError? {
        let object = try? JSONDecoder().decode(JSONValue.self, from: body)
        let message = object?["error"]?.string
        guard status != 200 || message != nil else { return nil }
        let fallback = status == 413 ? "La dettatura è limitata a 10 MB di audio." : "Il Mac non ha trascritto la registrazione (HTTP \(status))."
        return DictationError(message: message ?? fallback, engine: object?["engine"]?.string, failure: object?["failure"]?.string)
    }
}

/// A recorded clip as the Mac reads it (packages/core dictation/audio.ts `readClip`): RIFF/WAVE,
/// 16-bit PCM, at most 10 MB and 120 seconds.
public struct WAVClip: Hashable, Sendable {
    public static let maxBytes = 10 * 1024 * 1024
    public static let maxSeconds: Double = 120

    public var rate: Int
    public var channels: Int
    public var bits: Int
    public var format: Int
    public var dataBytes: Int

    public var seconds: Double {
        let frame = channels * bits / 8
        return rate > 0 && frame > 0 ? Double(dataBytes) / Double(frame) / Double(rate) : 0
    }

    /// What the Mac would refuse of this clip, in its own words; nil when it takes it.
    public var problem: String? {
        if seconds <= 0 { return "La registrazione è vuota." }
        if seconds > Self.maxSeconds { return "La dettatura è limitata a \(Int(Self.maxSeconds)) secondi per volta." }
        if format != 1 || bits != 16 { return "La registrazione non è PCM a 16 bit." }
        return nil
    }

    /// Reads a WAV's header and finds its `data` chunk, past any other chunk (AVAudioRecorder writes a `FLLR`).
    public static func inspect(_ data: Data) -> WAVClip? {
        let bytes = [UInt8](data)
        func ascii(_ at: Int) -> String { String(decoding: bytes[at..<at + 4], as: UTF8.self) }
        func u16(_ at: Int) -> Int { Int(bytes[at]) | Int(bytes[at + 1]) << 8 }
        func u32(_ at: Int) -> Int { u16(at) | u16(at + 2) << 16 }
        guard bytes.count >= 12, ascii(0) == "RIFF", ascii(8) == "WAVE" else { return nil }
        var clip = WAVClip(rate: 0, channels: 1, bits: 16, format: 1, dataBytes: 0)
        var at = 12
        while at + 8 <= bytes.count {
            let id = ascii(at), size = u32(at + 4)
            if id == "fmt ", at + 24 <= bytes.count {
                clip.format = u16(at + 8)
                clip.channels = max(1, u16(at + 10))
                clip.rate = u32(at + 12)
                clip.bits = u16(at + 22)
            }
            if id == "data" {
                clip.dataBytes = min(size, bytes.count - at - 8)
                return clip
            }
            at += 8 + size + size % 2
        }
        return clip
    }

    /// A canonical mono 16-bit WAV around little-endian PCM samples (audio.ts `wavOf`).
    public static func wav(pcm: Data, rate: Int) -> Data {
        var head = Data()
        func put(_ text: String) { head.append(contentsOf: Array(text.utf8)) }
        func put32(_ value: Int) { withUnsafeBytes(of: UInt32(value).littleEndian) { head.append(contentsOf: $0) } }
        func put16(_ value: Int) { withUnsafeBytes(of: UInt16(value).littleEndian) { head.append(contentsOf: $0) } }
        put("RIFF"); put32(36 + pcm.count); put("WAVEfmt ")
        put32(16); put16(1); put16(1); put32(rate); put32(rate * 2); put16(2); put16(16)
        put("data"); put32(pcm.count)
        return head + pcm
    }
}

extension CoreClient {
    /// `encodeURIComponent`: what a query value keeps as it is; everything else is escaped, `+` and `&` too.
    static let queryValue = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.!~*'()")

    /// `/voice/transcribe?cwd=…&accountId=…` as the desktop's client writes it (packages/client
    /// `transcribe`): the chat's folder (empty for none) picks the account's project settings; the
    /// composer's Codex account is the one the codex engine uses when Settings name none.
    public static func transcribeURL(base: URL, cwd: String, accountID: String?) -> URL {
        func escaped(_ value: String) -> String { value.addingPercentEncoding(withAllowedCharacters: queryValue) ?? "" }
        var query = "cwd=\(escaped(cwd))"
        if let accountID, !accountID.isEmpty { query += "&accountId=\(escaped(accountID))" }
        var components = URLComponents(url: base.appending(path: "/voice/transcribe"), resolvingAgainstBaseURL: false)!
        components.percentEncodedQuery = query
        return components.url!
    }

    /// The recorded WAV, sent raw to the Mac, which transcribes it with the engine its Settings name.
    @concurrent
    public func transcribe(audio: Data, cwd: String?, accountID: String? = nil) async throws -> DictationTranscript {
        if audio.count > WAVClip.maxBytes { throw DictationError(message: "La dettatura è limitata a 10 MB di audio.") }
        var request = URLRequest(url: Self.transcribeURL(base: endpoint.baseURL, cwd: cwd ?? "", accountID: accountID))
        request.httpMethod = "POST"
        request.timeoutInterval = 180
        request.setValue("Bearer \(endpoint.token)", forHTTPHeaderField: "Authorization")
        request.setValue("audio/wav", forHTTPHeaderField: "Content-Type")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        let (body, response) = try await voiceTransport { try await self.session.upload(for: request, from: audio) }
        return try Self.transcript(status: (response as? HTTPURLResponse)?.statusCode ?? 0, body: body)
    }

    /// An answer of `/voice/transcribe` read: the text, or the Mac's error with its engine.
    static func transcript(status: Int, body: Data) throws -> DictationTranscript {
        if status == 401 { throw CoreError.unauthorized }
        if let error = DictationError.from(status: status, body: body) { throw error }
        guard let result = try? JSONDecoder().decode(Envelope<DictationTranscript>.self, from: body).result else {
            throw CoreError.decode("voice/transcribe: nessun risultato")
        }
        return result
    }

    /// A dictation has started: the Mac's cleaner readies itself while the person speaks. Best effort.
    @concurrent
    public func prepareDictation() async {
        guard let request = try? voiceCleanRequest(["prepare": .bool(true)]) else { return }
        _ = try? await session.data(for: request)
    }

    /// What was said, through the cleaner Settings › Dettatura name on the Mac (`kept: "off"` when none).
    @concurrent
    public func cleanDictation(text: String) async throws -> DictationCleanup {
        let request = try voiceCleanRequest(["text": .string(text)])
        let (body, response) = try await voiceTransport { try await self.session.data(for: request) }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if let error = DictationError.from(status: status, body: body) { throw error }
        guard let result = try? JSONDecoder().decode(Envelope<DictationCleanup>.self, from: body).result else {
            throw CoreError.decode("voice/clean: nessun risultato")
        }
        return result
    }

    func voiceCleanRequest(_ body: [String: JSONValue]) throws -> URLRequest {
        var request = request(path: "/voice/clean", timeout: 90)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(JSONValue.object(body))
        return request
    }

    private func voiceTransport<R>(_ work: () async throws -> R) async throws -> R {
        do {
            return try await work()
        } catch let error as URLError where error.code == .cancelled {
            throw CancellationError()
        } catch is CancellationError {
            throw CancellationError()
        } catch let error as URLError {
            throw CoreError.transport(error.localizedDescription)
        }
    }
}
