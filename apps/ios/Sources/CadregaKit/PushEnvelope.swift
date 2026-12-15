import CryptoKit
import Foundation

enum MobilePushEnvironment: String, Codable, Sendable {
    case development, production

    static var current: Self? {
        (Bundle.main.object(forInfoDictionaryKey: "CadregaAPNsEnvironment") as? String).flatMap(Self.init)
    }
}

enum MobilePushKind: String, Codable, Sendable {
    case replyDone, question, approval, blockingError, botMessage, botRing, callback, scoreDone, scoreFailed

    var isInvite: Bool { self == .botRing || self == .callback }
}

enum PushWire {
    static var now: UInt64 { UInt64(Date.now.timeIntervalSince1970 * 1000) }

    static func encode(_ bytes: Data) -> String {
        bytes.base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    static func bytes(_ value: String, count: Int? = nil) -> Data? {
        let n = value.utf8.count
        guard n > 0, n <= 3876, count.map({ n == ($0 * 8 + 5) / 6 }) ?? true else { return nil }
        let padded = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
            + String(repeating: "=", count: (4 - n % 4) % 4)
        guard let data = Data(base64Encoded: padded), encode(data) == value else { return nil }
        return data
    }

    static func opaque(_ value: String) -> Bool { bytes(value, count: 16) != nil }

    static func installation(_ value: String) -> Bool {
        opaque(value) || value.wholeMatch(of: /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/) != nil
    }

    static func destination(_ conversation: String, _ subject: String?) -> Bool {
        conversation.wholeMatch(of: /[A-Za-z0-9_-]{1,128}/) != nil &&
        (subject.map { $0.wholeMatch(of: /[A-Za-z0-9_-][A-Za-z0-9_.-]{0,199}/) != nil } ?? true)
    }

    static func canonical(_ fields: [String]) -> Data {
        var data = Data()
        for field in fields {
            var size = UInt32(field.utf8.count).bigEndian
            withUnsafeBytes(of: &size) { data.append(contentsOf: $0) }
            data.append(contentsOf: field.utf8)
        }
        return data
    }
}

struct MobilePushContext: Codable, Equatable, Sendable {
    let v: Int
    let macPin, visitorPin, installationId, link, topic: String
    let env: MobilePushEnvironment

    var valid: Bool {
        v == 1 && macPin != visitorPin && PushWire.bytes(macPin, count: 32) != nil &&
        PushWire.bytes(visitorPin, count: 32) != nil && PushWire.installation(installationId) &&
        PushWire.opaque(link) && topic.utf8.count <= 255 && topic.wholeMatch(of: /[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+/) != nil
    }

    private var fields: [String] { [String(v), macPin, visitorPin, installationId, link, topic, env.rawValue] }
    var contextBytes: Data { PushWire.canonical(fields) }
    func aad(_ eid: String) -> Data { PushWire.canonical(["cadrega.push.aad.v1"] + fields + [eid]) }

    func routeKey(_ key: String) -> SymmetricKey? {
        guard valid, let secret = PushWire.bytes(key, count: 32) else { return nil }
        return HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: secret),
                                      salt: Data(SHA256.hash(data: contextBytes)),
                                      info: Data("cadrega.push.route.v1".utf8), outputByteCount: 32)
    }
}

struct MobilePushRoute: Decodable, Equatable, Sendable {
    let kind: MobilePushKind
    let conversationId: String
    let subjectId: String?
    let issuedAtMs, validUntilMs: UInt64
    let actionUntilMs: UInt64?

    func valid(at now: UInt64) -> Bool {
        guard PushWire.destination(conversationId, subjectId), validUntilMs > issuedAtMs,
              JSONValue.isWireNumber(Double(validUntilMs)), now < validUntilMs else { return false }
        guard let actionUntilMs else { return true }
        return kind.isInvite && (issuedAtMs...validUntilMs).contains(actionUntilMs)
    }

    func canInvite(at now: UInt64) -> Bool {
        valid(at: now) && kind.isInvite && subjectId != nil && now < (actionUntilMs ?? 0)
    }
}

/// Only the opaque outer record crosses the UserNotifications delegate boundary.
struct PushEnvelope: Sendable, Equatable {
    static let openCategory = "CADREGA_OPEN_V1"
    static let verifyCategory = "CADREGA_VERIFY_V1"

    enum Content: Sendable, Equatable {
        case event(eid: String, box: String)
        case verify(nonce: String)
    }

    let link: String
    let content: Content

    init?(userInfo: [AnyHashable: Any], category: String) {
        guard let c = userInfo["c"] as? [String: Any], JSONSerialization.isValidJSONObject(c),
              let data = try? JSONSerialization.data(withJSONObject: c), data.count <= 4096,
              let json = try? JSONDecoder().decode(JSONValue.self, from: data),
              json["v"] == 1, let link = json["link"]?.string, PushWire.opaque(link), c.count == 4 else { return nil }
        self.link = link
        switch category {
        case Self.verifyCategory:
            guard json["verify"] == true, let nonce = json["nonce"]?.string, PushWire.opaque(nonce) else { return nil }
            content = .verify(nonce: nonce)
        case Self.openCategory:
            guard let eid = json["eid"]?.string, PushWire.opaque(eid),
                  let box = json["box"]?.string, let bytes = PushWire.bytes(box), bytes.count > 28 else { return nil }
            content = .event(eid: eid, box: box)
        default: return nil
        }
    }

    func open(context: MobilePushContext, key: String, now: UInt64 = PushWire.now) -> MobilePushRoute? {
        guard context.link == link, case let .event(eid, box) = content,
              let bytes = PushWire.bytes(box), let sealed = try? AES.GCM.SealedBox(combined: bytes),
              let derived = context.routeKey(key),
              let clear = try? AES.GCM.open(sealed, using: derived, authenticating: context.aad(eid)),
              String(data: clear, encoding: .utf8) != nil,
              let object = try? JSONDecoder().decode([String: JSONValue].self, from: clear),
              Set(object.keys).isSubset(of: ["kind", "conversationId", "subjectId", "issuedAtMs", "validUntilMs", "actionUntilMs"]),
              !object.values.contains(.null),
              let route = try? JSONDecoder().decode(MobilePushRoute.self, from: clear), route.valid(at: now)
        else { return nil }
        return route
    }
}
