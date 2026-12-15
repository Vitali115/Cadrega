import CryptoKit
import Foundation
import Security
import Observation

/// An entry belongs to a specific Connect pairing, including a change of room or ticket.
struct PushRegistration: Codable, Equatable, Sendable {
    let context: MobilePushContext
    let pairing: Data
    private(set) var key: String?
    private var tokenCheck: Data?
    var status: MobilePushStatus
    private(set) var proofConsumed = false

    static func tokenHex(_ token: Data) -> String {
        token.map { String(format: "%02x", $0) }.joined()
    }

    private static func random(_ count: Int) throws -> Data {
        var data = Data(count: count)
        try Vault.check(data.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, count, $0.baseAddress!) })
        return data
    }

    static func binding(_ mac: PairedComputer) -> Data {
        Data(SHA256.hash(data: PushWire.canonical([mac.id, mac.relayURL, mac.roomID, mac.ticket])))
    }

    init(mac: PairedComputer, visitorPin: String, topic: String, environment: MobilePushEnvironment,
         token: Data, installationId: String? = nil, revision: UInt64) throws {
        let secret = try Self.random(32)
        pairing = Self.binding(mac)
        context = try MobilePushContext(v: 1, macPin: mac.id, visitorPin: visitorPin,
                                        installationId: installationId ?? PushWire.encode(Self.random(16)),
                                        link: PushWire.encode(Self.random(16)), topic: topic, env: environment)
        guard context.valid else { throw MobilePushFailure.configuration }
        key = PushWire.encode(secret)
        // Detect a rotation across launches without retaining the APNs token.
        tokenCheck = Data(HMAC<SHA256>.authenticationCode(for: token, using: SymmetricKey(data: secret)))
        status = MobilePushStatus(state: .disabled, revision: revision, validUntilMs: nil)
    }

    func matches(token: Data) -> Bool {
        guard let key, let secret = PushWire.bytes(key, count: 32), let tokenCheck else { return false }
        return HMAC<SHA256>.isValidAuthenticationCode(tokenCheck, authenticating: token, using: SymmetricKey(data: secret))
    }

    mutating func consumeProof(link: String, now: UInt64) throws {
        guard key != nil, context.link == link, !proofConsumed, status.state == .pending,
              status.current(at: now) else { throw MobilePushFailure.stale }
        proofConsumed = true
    }

    /// Retain only the reference required for an offline unregister.
    mutating func deactivate() {
        key = nil
        tokenCheck = nil
        proofConsumed = true
        status = MobilePushStatus(state: .disabled, revision: status.revision, validUntilMs: nil)
    }
}

/// One atomic Keychain item. Never delete or replace Connect's seed or list of paired Macs.
@MainActor @Observable
final class PushVault {
    enum Failure: Error { case locked, unreadable }
    private let service: String
    private let marker: URL
    private(set) var records: [String: PushRegistration] = [:]
    private(set) var ready = false

    init(service: String = "app.cadrega.ios.mobile.push.v1",
         marker: URL = URL.applicationSupportDirectory.appending(path: "mobile-push-installation")) {
        self.service = service
        self.marker = marker
    }

    private var query: [String: Any] { Vault.query(service, "registrations") }

    private func check(_ code: OSStatus) throws {
        if code == errSecInteractionNotAllowed { throw Failure.locked }
        try Vault.check(code)
    }

    func lock() {
        ready = false
        records.removeAll()
    }

    func load() throws {
        guard !ready else { return }
        var request = query
        request[kSecReturnData as String] = true
        var item: CFTypeRef?
        let code = SecItemCopyMatching(request as CFDictionary, &item)
        var saved: [String: PushRegistration] = [:]
        if code != errSecItemNotFound {
            try check(code)
            guard let data = item as? Data else { throw Failure.unreadable }
            saved = try JSONDecoder().decode([String: PushRegistration].self, from: data)
        }
        var url = marker
        do {
            _ = try Data(contentsOf: url)
        } catch CocoaError.fileReadNoSuchFile {
            // Reinstall. Invalidate before creating the new marker, even if the device
            // still has a previous installation's Keychain and its Connect identity.
            if !saved.isEmpty {
                for id in saved.keys { saved[id]?.deactivate() }
                try persist(saved)
            }
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data([1]).write(to: url, options: [.atomic, .completeFileProtection])
        }
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try url.setResourceValues(values)
        records = saved
        ready = true
    }

    func set(_ record: PushRegistration?, for pin: String) throws {
        guard ready else { throw Failure.locked }
        guard record == nil || record?.context.macPin == pin else { throw Failure.unreadable }
        var next = records
        next[pin] = record
        try persist(next)
        records = next
    }

    private func persist(_ next: [String: PushRegistration]) throws {
        let data = try JSONEncoder().encode(next)
        let code = SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if code == errSecItemNotFound {
            try check(Vault.add(data, service: service, account: "registrations",
                                accessibility: kSecAttrAccessibleWhenUnlockedThisDeviceOnly))
        } else {
            try check(code)
        }
    }

    func record(link: String) -> PushRegistration? {
        records.values.first { $0.context.link == link && $0.key != nil }
    }
}
