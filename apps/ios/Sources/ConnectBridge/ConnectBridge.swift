import CadregaConnectFFI
import Foundation
import Security

public struct ConnectBridgeError: LocalizedError, Sendable {
    public let message: String
    var keychainStatus: OSStatus?
    public var errorDescription: String? { message }
}

public struct PairedComputer: Codable, Sendable, Identifiable {
    public let fingerprint: String
    public let name: String
    public let relayURL: String
    public let roomID: String
    public let ticket: String
    public var id: String { fingerprint }
    enum CodingKeys: String, CodingKey {
        case fingerprint, name, ticket
        case relayURL = "relay_url", roomID = "room_id"
    }
}

public struct ComputerStatus: Decodable, Sendable, Identifiable {
    public let id: String
    public let name: String
    public let state: String
    public let road: String?
    public let localBaseURL: URL
    public let localToken: String
    public let hello: Hello?
    public let lastError: String?
    public let latencyMS: Int?
    public struct Hello: Decodable, Sendable {
        public struct Host: Decodable, Sendable {
            public let version: Int
            public let name: String?
            public let machine: String?
            public let capabilities: [String]?
        }
        public struct Core: Decodable, Sendable {
            public let origin: URL
            public let pid: Int
            public let startedAt: Double
            public let build: String
            public let release: String?
            public let wire: Int?
        }
        public let host: Host
        public let core: Core
    }
    enum CodingKeys: String, CodingKey {
        case id, state, name, road, hello
        case localBaseURL = "local_base_url", localToken = "local_token"
        case lastError = "last_error", latencyMS = "latency_ms"
    }
}

public struct PairingStatus: Decodable, Sendable {
    public let state: String
    public let words: [String]?
    public let computer: PairedComputer?
    public let error: String?
}

enum Vault {
    static let identity = "it.cadrega.connect.identity"
    static let computers = "it.cadrega.connect.computers"
    static func query(_ service: String, _ account: String? = nil) -> [String: Any] {
        var q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service]
        if let account { q[kSecAttrAccount as String] = account }
        return q
    }
    static func check(_ code: OSStatus) throws {
        guard code == errSecSuccess else {
            throw ConnectBridgeError(message: SecCopyErrorMessageString(code, nil) as String? ?? "Keychain error \(code)", keychainStatus: code)
        }
    }
    static func readSeed(service: String = identity) throws -> Data {
        var q = query(service, "ed25519")
        q[kSecReturnData as String] = true
        q[kSecReturnAttributes as String] = true
        var item: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &item)
        if status == errSecItemNotFound {
            var bytes = Data(count: 32)
            let generated = bytes.withUnsafeMutableBytes { raw in
                SecRandomCopyBytes(kSecRandomDefault, raw.count, raw.baseAddress!)
            }
            try check(generated)
            let added = add(bytes, service: service, account: "ed25519", accessibility: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly)
            if added == errSecDuplicateItem { return try readSeed(service: service) }
            try check(added)
            return bytes
        }
        try check(status)
        guard let attributes = item as? [String: Any],
              let data = attributes[kSecValueData as String] as? Data, data.count == 32
        else { throw ConnectBridgeError(message: "Invalid stored identity") }
        if attributes[kSecAttrAccessible as String] as? String != kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String {
            try check(SecItemUpdate(query(service, "ed25519") as CFDictionary,
                                    [kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly] as CFDictionary))
        }
        return data
    }
    static func add(_ bytes: Data, service: String, account: String, accessibility: CFString = kSecAttrAccessibleWhenUnlockedThisDeviceOnly) -> OSStatus {
        var item = query(service, account)
        item[kSecValueData as String] = bytes
        item[kSecAttrAccessible as String] = accessibility
        return SecItemAdd(item as CFDictionary, nil)
    }
    static func store(_ computer: PairedComputer) throws {
        let bytes = try JSONEncoder().encode(computer)
        let added = add(bytes, service: computers, account: computer.id)
        if added == errSecDuplicateItem {
            try check(SecItemUpdate(query(computers, computer.id) as CFDictionary, [kSecValueData as String: bytes] as CFDictionary))
        } else { try check(added) }
    }
    static func list() throws -> [PairedComputer] {
        var q = query(computers)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitAll
        var item: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &item)
        if status == errSecItemNotFound { return [] }
        try check(status)
        guard let records = item as? [Data] else { throw ConnectBridgeError(message: "Invalid stored computers") }
        return try records.map { try JSONDecoder().decode(PairedComputer.self, from: $0) }
    }
}

private struct Reply<T: Decodable>: Decodable {
    let ok: T?
    let error: String?
}

private func unpack<T: Decodable>(_ pointer: UnsafeMutablePointer<CChar>?, as: T.Type = T.self) throws -> T {
    guard let pointer else { throw ConnectBridgeError(message: "Missing Connect result") }
    defer { cadrega_connect_free_string(pointer) }
    let reply = try JSONDecoder().decode(Reply<T>.self, from: Data(bytes: pointer, count: strlen(pointer)))
    guard let result = reply.ok else { throw ConnectBridgeError(message: reply.error ?? "Invalid Connect result") }
    return result
}

/// Subset used by restore and notification wake. Pairing and screen tunnels stay on the real bridge.
protocol ComputerLink: Actor {
    nonisolated var fingerprint: String { get }
    func savedComputers() throws -> [PairedComputer]
    func statuses() throws -> [ComputerStatus]
    func addComputer(_ computer: PairedComputer) throws -> ComputerStatus
    func removeComputer(_ id: String) throws
    func forgetComputer(_ id: String) throws
}

public actor ConnectBridge: ComputerLink {
    public nonisolated let fingerprint: String
    private init(fingerprint: String) { self.fingerprint = fingerprint }

    public static func open() async throws -> ConnectBridge {
        let seed = try Vault.readSeed()
        let pin: String = try seed.withUnsafeBytes { bytes in
            try unpack(cadrega_connect_init(bytes.bindMemory(to: UInt8.self).baseAddress, bytes.count))
        }
        return ConnectBridge(fingerprint: pin)
    }

    public func savedComputers() throws -> [PairedComputer] { try Vault.list() }

    public func startPairing(code: String, relayURL: String, deviceName: String) throws -> UInt64 {
        try unpack(cadrega_connect_pair_start(code, relayURL, deviceName))
    }

    /// Poll until completed or failed, then release the handle. The saving transition
    /// acknowledges the host only after Keychain has accepted the paired record.
    public func pairingStatus(_ handle: UInt64) throws -> PairingStatus {
        let status: PairingStatus = try unpack(cadrega_connect_pair_status(handle))
        if status.state == "saving", let computer = status.computer, !acknowledged.contains(handle) {
            do { try Vault.store(computer) } catch {
                _ = try? unpack(cadrega_connect_pair_saved(handle, false), as: Bool.self)
                throw error
            }
            _ = try unpack(cadrega_connect_pair_saved(handle, true), as: Bool.self)
            acknowledged.insert(handle)
        }
        return status
    }
    private var acknowledged = Set<UInt64>()
    public func confirmPairing(_ handle: UInt64, approved: Bool) throws {
        _ = try unpack(cadrega_connect_pair_confirm(handle, approved), as: Bool.self)
    }
    public func cancelPairing(_ handle: UInt64) throws {
        _ = try unpack(cadrega_connect_pair_cancel(handle), as: Bool.self)
    }
    public func releasePairing(_ handle: UInt64) throws {
        acknowledged.remove(handle)
        _ = try unpack(cadrega_connect_pair_release(handle), as: Bool.self)
    }
    public func addComputer(configJSON: Data) throws -> ComputerStatus {
        guard let text = String(data: configJSON, encoding: .utf8), !text.utf8.contains(0) else { throw ConnectBridgeError(message: "Invalid computer JSON") }
        return try unpack(cadrega_connect_bridge_add_computer(text))
    }
    public func addComputer(_ computer: PairedComputer) throws -> ComputerStatus {
        try addComputer(configJSON: JSONEncoder().encode(computer))
    }
    public func statuses() throws -> [ComputerStatus] { try unpack(cadrega_connect_bridge_status_json()) }
    public func removeComputer(_ id: String) throws {
        _ = try unpack(cadrega_connect_bridge_remove_computer(id), as: Bool.self)
    }
    public func forgetComputer(_ id: String) throws {
        try removeComputer(id)
        let status = SecItemDelete(Vault.query(Vault.computers, id) as CFDictionary)
        if status != errSecItemNotFound { try Vault.check(status) }
    }
    public func openScreenTunnel(_ id: String) async throws -> UInt16 {
        try await Task.detached { try unpack(cadrega_connect_bridge_open_screen_tunnel(id), as: UInt16.self) }.value
    }
    public func closeScreenTunnel(_ id: String) async throws {
        _ = try await Task.detached { try unpack(cadrega_connect_bridge_close_screen_tunnel(id), as: Bool.self) }.value
    }
}
