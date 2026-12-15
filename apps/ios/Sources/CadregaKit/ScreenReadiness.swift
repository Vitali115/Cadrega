import Foundation
import Network

// The screen of a paired Mac (docs/connect.md, «Lo schermo di un Computer»): a byte stream to that
// Mac's own Screen Sharing (RFB on 127.0.0.1:5900), carried inside Connect's sealed channel. The
// bridge opens it as a loopback port here (`openScreenTunnel`). This phase checks that the road is
// there end to end, and says exactly why when it is not; the touch canvas that speaks RFB over it
// comes next.

/// What a check of a Mac's screen tunnel found.
public enum ScreenReadiness: Equatable, Sendable {
    /// The Mac let this iPhone in and its Screen Sharing answered: `rfb` is the protocol version its
    /// greeting said («003.889»), nil when the tunnel opened and no greeting came in time.
    case ready(rfb: String?)
    /// The Mac has not given this iPhone the control of its screen (`off`).
    case permissionOff
    /// macOS Screen Sharing is not on on that Mac (`no-service`).
    case serviceOff
    /// Another computer is viewing that screen now (`busy`).
    case busy
    /// Asked again too soon after the last opening (`later`).
    case later
    /// What listens on the screen's port is not macOS Screen Sharing (`not-apple`).
    case notApple
    /// The Mac could not verify its screen service (`unverified`).
    case unverified
    /// Cadrega is closing on that Mac (`closing`).
    case closing
    /// That Mac's Cadrega does not know the screen stream yet.
    case unsupported
    /// The Mac no longer trusts this iPhone, or its key is not the one paired.
    case untrusted
    /// Not a Mac paired through Connect (a core reached directly, sample data).
    case notPaired
    /// No channel to the Mac now.
    case unreachable(String)

    /// The phase-two canvas can open on it.
    public var isReady: Bool {
        if case .ready = self { return true }
        return false
    }

    /// What the bridge's error says (bridge.rs `open_screen`, session.rs `tunnel`: «Tunnel refused
    /// (403, off)», the reason being the host's `cadrega-screen` header, or `connect` without one).
    public static func classify(error: String) -> ScreenReadiness {
        let text = error.trimmingCharacters(in: .whitespacesAndNewlines)
        if let match = text.firstMatch(of: #/Tunnel refused \((\d{3})[^,]*, ([a-z\-]+)\)/#) {
            let status = Int(match.1) ?? 0
            switch String(match.2) {
            case "off": return .permissionOff
            case "no-service": return .serviceOff
            case "busy": return .busy
            case "later": return .later
            case "not-apple": return .notApple
            case "unverified": return .unverified
            case "closing": return .closing
            case "untrusted": return .untrusted
            default: return status == 403 || status == 404 || status == 405 ? .unsupported : .unreachable(text)
            }
        }
        let lower = text.lowercased()
        if lower.contains("screen requires paired connect") { return .notPaired }
        if lower.contains("pin_mismatch") || lower.contains("revoked") { return .untrusted }
        if lower.contains("unknown computer") { return .unreachable("Il Mac non è tra quelli collegati.") }
        return .unreachable(text.isEmpty ? "Nessun collegamento con il Mac." : text)
    }

    /// The protocol version of an RFB greeting (`RFB 003.889\n`, twelve bytes), or nil.
    public static func rfbVersion(_ greeting: Data) -> String? {
        guard greeting.count >= 12, let text = String(data: greeting.prefix(12), encoding: .ascii),
              let match = text.wholeMatch(of: #/RFB (\d{3}\.\d{3})\n/#) else { return nil }
        return String(match.1)
    }

    /// The one line of its state.
    public var title: String {
        switch self {
        case .ready: "Permesso attivo sul Mac — tunnel RFB pronto"
        case .permissionOff: "Attiva «può controllare lo schermo» nelle Impostazioni Computer del Mac"
        case .serviceOff: "Condivisione schermo macOS non attiva"
        case .busy: "Schermo già aperto da un altro computer"
        case .later: "Riprova tra qualche secondo"
        case .notApple: "La porta dello schermo non è di Condivisione schermo"
        case .unverified: "Servizio schermo non verificato"
        case .closing: "Cadrega si sta chiudendo sul Mac"
        case .unsupported: "Il Cadrega del Mac va aggiornato"
        case .untrusted: "Chiave non valida"
        case .notPaired: "Solo per i Mac abbinati con Connect"
        case .unreachable: "Mac non raggiungibile"
        }
    }

    /// What it means and what to do, for `computer`.
    public func detail(computer: String) -> String {
        switch self {
        case .ready(let rfb):
            let said = rfb.map { " Condivisione schermo ha risposto con RFB \($0)." } ?? " Il tunnel si è aperto; il saluto RFB non è arrivato in tempo."
            return "\(computer) ha dato a questo iPhone il controllo dello schermo e il tunnel Connect arriva fino al suo servizio schermo.\(said)"
        case .permissionOff:
            return "\(computer) non ha dato a questo iPhone il controllo dello schermo. Su \(computer), in Impostazioni › Computer › Chi può entrare, accendi «… può controllare lo schermo» per questo iPhone. Il permesso resta ricordato."
        case .serviceOff:
            return "Su \(computer) accendi Impostazioni di Sistema › Generali › Condivisione › Condivisione schermo."
        case .busy:
            return "Lo schermo di \(computer) è già aperto da un altro computer: si apre a uno alla volta."
        case .later:
            return "\(computer) lascia qualche secondo tra un'apertura e l'altra dello schermo."
        case .notApple:
            return "Su \(computer) la porta dello schermo non è quella di Condivisione schermo di macOS: non si apre nulla."
        case .unverified:
            return "Su \(computer) non si è potuto verificare il servizio schermo: non si apre nulla."
        case .closing:
            return "\(computer) sta chiudendo Cadrega: lo schermo non si apre ora."
        case .unsupported:
            return "Il Cadrega di \(computer) non sa ancora mostrare lo schermo: aggiornalo."
        case .untrusted:
            return "\(computer) non riconosce più questo iPhone: dimenticalo qui e abbinalo di nuovo."
        case .notPaired:
            return "Lo schermo passa dentro Cadrega Connect: serve un Mac abbinato con il codice, non un core raggiunto direttamente."
        case .unreachable(let why):
            return "\(computer) non si raggiunge ora: lo schermo non si apre. \(why)"
        }
    }

    public var symbol: String {
        switch self {
        case .ready: "checkmark.seal.fill"
        case .permissionOff: "hand.raised.fill"
        case .serviceOff: "rectangle.on.rectangle.slash"
        case .busy: "person.2.fill"
        case .later: "clock"
        case .notApple, .unverified: "exclamationmark.shield"
        case .closing: "power"
        case .unsupported: "arrow.down.circle"
        case .untrusted: "key.slash"
        case .notPaired: "link.badge.plus"
        case .unreachable: "wifi.exclamationmark"
        }
    }
}

/// One of the things a Mac's screen needs, as a check found it.
public enum ScreenStepState: Sendable, Equatable {
    case ok
    case failed
    /// The check stopped before it could say.
    case unknown
}

extension ScreenReadiness {
    /// The Mac's consent, «… può controllare lo schermo». The host asks it first: a refusal further
    /// on (its screen service) means the consent was there.
    public var permission: ScreenStepState {
        switch self {
        case .ready, .serviceOff, .notApple, .unverified: .ok
        case .permissionOff: .failed
        default: .unknown
        }
    }

    /// macOS Screen Sharing on that Mac, verified as Apple's.
    public var service: ScreenStepState {
        switch self {
        case .ready: .ok
        case .serviceOff, .notApple, .unverified: .failed
        default: .unknown
        }
    }

    /// The Connect tunnel, from this iPhone to the screen service.
    public var tunnel: ScreenStepState {
        switch self {
        case .ready: .ok
        case .unreachable, .untrusted, .unsupported, .closing: .failed
        default: .unknown
        }
    }
}

/// The check itself: the tunnel opened through the bridge, the screen service's first word read
/// from it, and the tunnel closed again. Nothing stays open after it.
public enum ScreenProbe {
    public static func run(bridge: ConnectBridge, computerID: String) async -> ScreenReadiness {
        for attempt in 0..<2 {
            do {
                let port = try await bridge.openScreenTunnel(computerID)
                let greeting = await greeting(port: port)
                try? await bridge.closeScreenTunnel(computerID)
                return .ready(rfb: greeting.flatMap(ScreenReadiness.rfbVersion))
            } catch {
                let message = error.localizedDescription
                // A tunnel of before still open here: closed, and asked once more.
                if attempt == 0, message.contains("Screen already open") {
                    try? await bridge.closeScreenTunnel(computerID)
                    continue
                }
                return ScreenReadiness.classify(error: message)
            }
        }
        return .unreachable("Lo schermo è rimasto aperto da una prova precedente.")
    }

    /// The first twelve bytes the tunnel's loopback port says (RFB's ProtocolVersion), within `seconds`.
    static func greeting(port: UInt16, seconds: Double = 4) async -> Data? {
        guard let endpoint = NWEndpoint.Port(rawValue: port) else { return nil }
        let connection = NWConnection(host: "127.0.0.1", port: endpoint, using: .tcp)
        let once = ProbeOnce()
        return await withCheckedContinuation { (done: CheckedContinuation<Data?, Never>) in
            let finish: @Sendable (Data?) -> Void = { data in
                guard once.take() else { return }
                connection.cancel()
                done.resume(returning: data)
            }
            connection.stateUpdateHandler = { state in
                switch state {
                case .ready:
                    connection.receive(minimumIncompleteLength: 12, maximumLength: 12) { data, _, _, _ in finish(data) }
                case .failed, .cancelled:
                    finish(nil)
                default:
                    break
                }
            }
            connection.start(queue: .global(qos: .userInitiated))
            DispatchQueue.global().asyncAfter(deadline: .now() + seconds) { finish(nil) }
        }
    }
}

/// True the first time only.
private final class ProbeOnce: @unchecked Sendable {
    private let lock = NSLock()
    private var done = false
    func take() -> Bool { lock.withLock { defer { done = true }; return !done } }
}
