import Foundation
import Observation

// Pairing with a Mac through Cadrega Connect, as crates/connect-ios/src/pair.rs runs it: the Mac
// shows a ten-character code (Crockford base32) and its relay; both ends then show the same four
// words, and the person confirms them on both. What is pure is here (the code's form, the relay's
// form, the phases and the moves between them), so the wizard only draws.

/// The code a Mac shows to let a device in: ten characters of Crockford's alphabet, written `XXXXX-XXXXX`.
public enum PairingCode {
    public static let length = 10
    static let alphabet = Set("0123456789ABCDEFGHJKMNPQRSTVWXYZ")

    /// A character as the bridge reads it: upper case, `O` as `0`, `I` and `L` as `1`; nil when it
    /// is not of the alphabet (`U`, punctuation).
    static func canonical(_ character: Character) -> Character? {
        guard let upper = character.uppercased().first else { return nil }
        let mapped: Character = upper == "O" ? "0" : (upper == "I" || upper == "L") ? "1" : upper
        return alphabet.contains(mapped) ? mapped : nil
    }

    /// What was typed as the code's characters alone, at most ten: spaces, dashes and anything
    /// outside the alphabet are left out. For a field that filters as the person types.
    public static func normalize(_ raw: String) -> String {
        var out = ""
        for character in raw {
            guard let mapped = canonical(character) else { continue }
            out.append(mapped)
            if out.count == length { break }
        }
        return out
    }

    /// The code as it is shown: `ABCDE-FGHJK`, the dash once the sixth character is there.
    public static func format(_ raw: String) -> String {
        let code = normalize(raw)
        guard code.count > 5 else { return code }
        return "\(code.prefix(5))-\(code.dropFirst(5))"
    }

    /// Ten characters, all of the alphabet.
    public static func isComplete(_ raw: String) -> Bool { normalize(raw).count == length }

    /// The code as pair.rs accepts it, strictly: spaces and dashes aside, exactly ten characters and
    /// every one of the alphabet. A text with anything else in it is not a code.
    public static func strict(_ raw: String) -> String? {
        var out = ""
        for character in raw where !character.isWhitespace && character != "-" {
            guard let mapped = canonical(character) else { return nil }
            out.append(mapped)
        }
        return out.count == length ? out : nil
    }

    /// The code inside a pasted text (a message, a line copied from the Mac's Connect settings): the
    /// text itself when it is a code, else a run of five and five characters in it, the one written
    /// with its dash first, then one written whole, then one with a space in the middle.
    public static func extract(from pasted: String) -> String? {
        if let whole = strict(pasted) { return whole }
        let pattern = #/\b([0-9A-Za-z]{5})([\s\-]?)([0-9A-Za-z]{5})\b/#
        var best: (rank: Int, code: String)?
        for match in pasted.matches(of: pattern) {
            guard let code = strict(String(match.1) + String(match.3)) else { continue }
            let rank = match.2 == "-" ? 0 : match.2.isEmpty ? 1 : 2
            if best == nil || rank < best!.rank { best = (rank, code) }
        }
        return best?.code
    }
}

/// A relay's address as the bridge takes it (relay.rs `origin`): an origin alone, `wss://host[:port]`,
/// or `ws://` for this device's own loopback (a relay run for a test).
public enum RelayAddress {
    /// Cadrega's own relay, the one a pairing uses unless the person writes another: on a fresh
    /// install the code alone is enough.
    public static let defaultOrigin = "wss://relay.cadrega.app"

    /// Whether a text names Cadrega's own relay, however it is written (`relay.cadrega.app`, a
    /// trailing slash, upper case).
    public static func isDefault(_ text: String) -> Bool { origin(text) == defaultOrigin }

    /// The origin a text names, or nil. A bare host is read as `wss://host`.
    public static func origin(_ text: String) -> String? {
        var trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !trimmed.contains(where: \.isWhitespace) else { return nil }
        if !trimmed.contains("://") { trimmed = "wss://" + trimmed }
        guard let parts = URLComponents(string: trimmed), let scheme = parts.scheme?.lowercased(), let host = parts.host?.lowercased(), !host.isEmpty else { return nil }
        guard parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil, parts.path.isEmpty || parts.path == "/" else { return nil }
        let loopback = ["localhost", "127.0.0.1", "[::1]", "::1"].contains(host)
        guard scheme == "wss" || (scheme == "ws" && loopback) else { return nil }
        let standard = scheme == "wss" ? 443 : 80
        let port = parts.port.flatMap { $0 == standard ? nil : ":\($0)" } ?? ""
        let shown = host.contains(":") && !host.hasPrefix("[") ? "[\(host)]" : host
        return "\(scheme)://\(shown)\(port)"
    }

    /// The relay inside a pasted text, when the Mac's line carries it beside the code.
    public static func extract(from pasted: String) -> String? {
        for word in pasted.split(whereSeparator: { $0.isWhitespace || $0 == "," || $0 == ";" }) {
            let token = String(word).trimmingCharacters(in: CharacterSet(charactersIn: "<>()[]«»\"'.,"))
            if token.lowercased().hasPrefix("wss://") || token.lowercased().hasPrefix("ws://"), let origin = origin(token) { return origin }
        }
        return nil
    }
}

/// Where a pairing is, as the wizard shows it.
public enum PairingPhase: Equatable, Sendable {
    /// The code and the relay are being written.
    case entry
    /// The bridge is reaching the Mac through the relay.
    case connecting
    /// Both ends show these four words: the person compares them.
    case words([String])
    /// Confirmed here; the Mac has still to confirm.
    case waitingPeer
    /// The Mac trusts this iPhone; its credentials are going into the Keychain.
    case saving
    case completed(name: String)
    case failed(String)

    /// The phase a bridge's status says (pair.rs: "connecting", "words_ready", "waiting_peer",
    /// "saving", "completed", "failed").
    public static func from(_ status: PairingStatus) -> PairingPhase {
        switch status.state {
        case "connecting": return .connecting
        case "words_ready":
            let words = status.words ?? []
            return words.count == 4 ? .words(words) : .failed(PairingWords.failure("Words missing"))
        case "waiting_peer": return .waitingPeer
        case "saving": return .saving
        case "completed": return .completed(name: status.computer?.name ?? "Mac")
        case "failed": return .failed(PairingWords.failure(status.error ?? ""))
        default: return .failed(PairingWords.failure(status.state))
        }
    }

    public var isTerminal: Bool {
        switch self {
        case .completed, .failed: true
        default: false
        }
    }

    /// The pairing is under way: nothing to write, the bridge is at work.
    public var isBusy: Bool {
        switch self {
        case .connecting, .waitingPeer, .saving: true
        default: false
        }
    }

    var rank: Int {
        switch self {
        case .entry: 0
        case .connecting: 1
        case .words: 2
        case .waitingPeer: 3
        case .saving: 4
        case .completed, .failed: 5
        }
    }

    /// Whether a pairing may go from this phase to `next`: only forward, a failure from anywhere
    /// under way, and back to the entry only once it has ended.
    public func canMove(to next: PairingPhase) -> Bool {
        if self == next { return true }
        if case .entry = next { return isTerminal }
        if isTerminal { return false }
        if case .failed = next { return self != .entry }
        return next.rank > rank
    }
}

/// The wizard's words for what the bridge says.
public enum PairingWords {
    /// A failure as the person reads it; what is not known is shown as the bridge said it.
    public static func failure(_ raw: String) -> String {
        let text = raw.lowercased()
        if text.contains("invalid pairing code") { return "Il codice non è valido: controlla i dieci caratteri mostrati dal Mac." }
        if text.contains("expected relay origin") || text.contains("remote relay requires wss") || text.contains("relative url") {
            return "L'indirizzo del relay non è valido: serve la sola origine, per esempio \(RelayAddress.defaultOrigin)."
        }
        if text.contains("invalid device name") { return "Il nome di questo iPhone non è valido: usa da 1 a 64 caratteri." }
        if text.contains("words not confirmed") { return "Le parole non sono state confermate su entrambi i dispositivi." }
        if text.contains("pairing cancelled") { return "Abbinamento annullato." }
        if text.contains("peer left pairing") || text.contains("peer commitment mismatch") { return "Il Mac ha chiuso l'abbinamento. Genera un nuovo codice e riprova." }
        if text.contains("host did not grant trust") { return "Il Mac non ha dato accesso a questo iPhone." }
        if text.contains("local save failed") || text.contains("save was interrupted") { return "Il Mac ha accettato, ma il salvataggio nel Portachiavi non è riuscito. Riprova." }
        if text.contains("deadline has elapsed") || text.contains("timed out") { return "Il Mac non ha risposto in tempo: il codice potrebbe essere scaduto, o il relay non è raggiungibile." }
        if text.contains("relay") || text.contains("dns") || text.contains("connection refused") || text.contains("failed to lookup") {
            return "Relay non raggiungibile: controlla l'indirizzo e la rete."
        }
        if text.contains("initialize the connect identity") { return "Cadrega Connect non è pronto su questo iPhone." }
        return raw.isEmpty ? "L'abbinamento non è riuscito." : raw
    }

    public static func title(_ phase: PairingPhase) -> String {
        switch phase {
        case .entry: "Abbina un Mac"
        case .connecting: "In collegamento al Mac…"
        case .words: "Confronta le parole"
        case .waitingPeer: "In attesa della conferma sul Mac…"
        case .saving: "Salvataggio nel Portachiavi…"
        case .completed(let name): "\(name) è abbinato"
        case .failed: "Abbinamento non riuscito"
        }
    }
}

/// A pairing under way, as the wizard drives it: the bridge's `PairingSession`, or a scripted one.
@MainActor
public protocol PairingDriving: AnyObject {
    func status() async throws -> PairingStatus
    func confirm(_ approved: Bool) async throws
    func cancel() async
}

extension PairingSession: PairingDriving {}

/// The wizard's state: what is written, the phase, and the one poll that moves it.
@MainActor
@Observable
public final class PairingModel {
    public typealias Starter = @MainActor (_ code: String, _ relay: String, _ deviceName: String) async throws -> any PairingDriving

    /// The code as shown, `XXXXX-XXXXX`; set through `setCode`.
    public private(set) var code = ""
    public var relay: String
    public var deviceName: String
    public private(set) var phase: PairingPhase = .entry
    /// A reason the entry cannot start (a relay that is no origin), beside the field.
    public private(set) var entryError: String?
    /// The person has answered the words; the bridge has not said the next phase yet.
    public private(set) var answered = false

    @ObservationIgnored private var session: (any PairingDriving)?
    @ObservationIgnored private var polling: Task<Void, Never>?
    @ObservationIgnored private let starter: Starter
    @ObservationIgnored private let interval: Duration

    public init(relay: String = "", deviceName: String, interval: Duration = .milliseconds(400), starter: @escaping Starter) {
        self.relay = relay
        self.deviceName = deviceName
        self.interval = interval
        self.starter = starter
    }

    /// What was typed or pasted, kept in the code's form.
    public func setCode(_ raw: String) {
        code = PairingCode.format(raw)
        entryError = nil
    }

    /// A pasted text: its code, and its relay when it names one. False when it holds no code.
    @discardableResult
    public func paste(_ text: String) -> Bool {
        if let relay = RelayAddress.extract(from: text) { self.relay = relay }
        guard let found = PairingCode.extract(from: text) else { return false }
        code = PairingCode.format(found)
        entryError = nil
        return true
    }

    public var relayOrigin: String? { RelayAddress.origin(relay) }
    /// The relay written is Cadrega's own.
    public var usesDefaultRelay: Bool { RelayAddress.isDefault(relay) }

    /// Cadrega's own relay again, in place of whatever was written.
    public func restoreDefaultRelay() {
        relay = RelayAddress.defaultOrigin
        entryError = nil
    }

    public var trimmedName: String { deviceName.trimmingCharacters(in: .whitespacesAndNewlines) }
    public var canStart: Bool {
        phase == .entry && PairingCode.isComplete(code) && relayOrigin != nil && (1...64).contains(trimmedName.count)
    }

    /// Starts the pairing and polls it until it ends.
    public func start() {
        guard phase == .entry else { return }
        guard PairingCode.isComplete(code) else {
            entryError = "Il codice ha dieci caratteri."
            return
        }
        guard let origin = relayOrigin else {
            entryError = "L'indirizzo del relay non è valido: serve la sola origine, per esempio \(RelayAddress.defaultOrigin)."
            return
        }
        guard (1...64).contains(trimmedName.count) else {
            entryError = "Dai un nome a questo iPhone (da 1 a 64 caratteri)."
            return
        }
        entryError = nil
        answered = false
        move(to: .connecting)
        let code = PairingCode.normalize(self.code)
        let name = trimmedName
        polling?.cancel()
        polling = Task { [weak self] in
            guard let self else { return }
            do {
                let session = try await self.starter(code, origin, name)
                if Task.isCancelled {
                    await session.cancel()
                    return
                }
                self.session = session
                while !Task.isCancelled {
                    let status = try await session.status()
                    self.apply(status)
                    if self.phase.isTerminal { return }
                    try? await Task.sleep(for: self.interval)
                }
            } catch is CancellationError {
                return
            } catch {
                guard !Task.isCancelled else { return }
                self.move(to: .failed(PairingWords.failure(error.localizedDescription)))
            }
        }
    }

    /// A status of the bridge's, taken only when it moves the pairing forward.
    public func apply(_ status: PairingStatus) {
        let next = PairingPhase.from(status)
        if next != phase { answered = false }
        move(to: next)
    }

    /// The person's answer to the words: they match, or they do not.
    public func confirm(_ approved: Bool) {
        guard case .words = phase, !answered, let session else { return }
        answered = true
        Task { [weak self] in
            do {
                try await session.confirm(approved)
            } catch {
                self?.move(to: .failed(PairingWords.failure(error.localizedDescription)))
            }
        }
    }

    /// Stops a pairing under way and goes back to the entry, keeping what was written.
    public func cancel() {
        polling?.cancel()
        polling = nil
        if let session, !phase.isTerminal {
            Task { await session.cancel() }
        }
        session = nil
        answered = false
        phase = .entry
    }

    /// After a failure: the entry again, the code kept to be corrected.
    public func retry() {
        guard phase.isTerminal else { return }
        polling?.cancel()
        polling = nil
        session = nil
        answered = false
        phase = .entry
    }

    private func move(to next: PairingPhase) {
        guard phase.canMove(to: next) else { return }
        phase = next
    }
}

/// A pairing that plays itself, for the Simulator and the previews (`CADREGA_DEMO_PAIRING=1`):
/// the phases a real one goes through, with no Mac.
@MainActor
public final class ScriptedPairing: PairingDriving {
    private var polls = 0
    private var answer: Bool?
    private var pollsAfterAnswer = 0
    private let name: String
    private let onCompleted: @MainActor () -> Void
    private var told = false
    public private(set) var cancelled = false

    public init(name: String = "MacBook Pro", onCompleted: @escaping @MainActor () -> Void = {}) {
        self.name = name
        self.onCompleted = onCompleted
    }

    public func status() async throws -> PairingStatus {
        polls += 1
        if polls <= 2 { return PairingStatus(state: "connecting", words: nil, computer: nil, error: nil) }
        guard let answer else { return PairingStatus(state: "words_ready", words: ["lago", "pietra", "vento", "ombra"], computer: nil, error: nil) }
        guard answer else { return PairingStatus(state: "failed", words: nil, computer: nil, error: "Words not confirmed on both devices") }
        pollsAfterAnswer += 1
        let computer = PairedComputer(fingerprint: "demo-paired", name: name, relayURL: RelayAddress.defaultOrigin, roomID: "", ticket: "")
        if pollsAfterAnswer <= 2 { return PairingStatus(state: "waiting_peer", words: nil, computer: nil, error: nil) }
        if pollsAfterAnswer == 3 { return PairingStatus(state: "saving", words: nil, computer: computer, error: nil) }
        if !told {
            told = true
            onCompleted()
        }
        return PairingStatus(state: "completed", words: nil, computer: computer, error: nil)
    }

    public func confirm(_ approved: Bool) async throws { answer = approved }
    public func cancel() async { cancelled = true }
}
