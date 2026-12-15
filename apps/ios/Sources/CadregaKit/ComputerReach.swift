import Foundation

/// How a Computer is reached now, as its card says it in one badge.
public enum ComputerReach: Equatable, Sendable {
    /// Straight over the local network, no relay in between.
    case lan
    /// Through the Connect relay.
    case relay
    /// Collegato, by a road the bridge did not name.
    case connected
    /// A core reached at its own loopback address (the Simulator beside the Mac's core).
    case local
    case connecting
    case offline
    /// The Mac's key is not the one paired, the Mac no longer trusts this iPhone, or a direct core
    /// has another token.
    case invalidKey

    public var label: String {
        switch self {
        case .lan: "LAN diretta"
        case .relay: "Relay"
        case .connected: "Collegato"
        case .local: "Core locale"
        case .connecting: "Connessione…"
        case .offline: "Offline"
        case .invalidKey: "Chiave non valida"
        }
    }

    public var symbol: String {
        switch self {
        case .lan: "wifi"
        case .relay: "arrow.triangle.swap"
        case .connected: "checkmark.circle"
        case .local: "terminal"
        case .connecting: "arrow.triangle.2.circlepath"
        case .offline: "wifi.slash"
        case .invalidKey: "key.slash"
        }
    }

    public var isReachable: Bool {
        switch self {
        case .lan, .relay, .connected, .local: true
        case .connecting, .offline, .invalidKey: false
        }
    }

    /// From what is known of a Computer: its kind, its socket, the road and the state the Connect
    /// bridge says ("connecting", "connected", "reconnecting", "offline", "pin_mismatch", "revoked").
    public static func of(kind: Computer.Kind, link: Computer.Link, road: String?, bridgeState: String?, unauthorized: Bool = false) -> ComputerReach {
        if bridgeState == "pin_mismatch" || bridgeState == "revoked" || unauthorized { return .invalidKey }
        switch link {
        case .online:
            switch road {
            case "lan", "direct": return kind == .direct ? .local : .lan
            case "relay": return .relay
            default: return kind == .direct ? .local : .connected
            }
        case .connecting:
            return .connecting
        case .offline:
            return bridgeState == "connecting" || bridgeState == "reconnecting" ? .connecting : .offline
        }
    }
}

extension Computer {
    public var reach: ComputerReach {
        ComputerReach.of(kind: kind, link: link, road: road, bridgeState: bridgeState, unauthorized: lastError == CoreError.unauthorized.errorDescription)
    }

    /// Why it is not reached, in the bridge's or the socket's words; nil when it is.
    public var reachDetail: String? {
        switch reach {
        case .invalidKey:
            return kind == .direct ? "Il core ha un'altra chiave: aggiungilo di nuovo con la riga che stampa ora." : "Il Mac non riconosce più questo iPhone: dimenticalo e abbinalo di nuovo."
        case .offline, .connecting:
            if case .offline(let why) = link, !why.isEmpty, why != "In collegamento…" { return why }
            return nil
        default:
            return nil
        }
    }

    /// «Cadrega 3.5 · wire 4», as its hello said.
    public var coreVersion: String? {
        let release = coreRelease.flatMap { $0.isEmpty ? nil : "Cadrega \($0)" } ?? coreBuild.flatMap { $0.isEmpty ? nil : "build \($0.prefix(8))" }
        guard let release else { return nil }
        return wire.map { "\(release) · wire \($0)" } ?? release
    }
}
