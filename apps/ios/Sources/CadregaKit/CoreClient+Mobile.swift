import Foundation

enum MobilePushFailure: String, Error, Sendable {
    case unavailable, disabled, stale, forbidden, throttled, temporary, configuration
    case invalid = "invalid-registration"
}

struct MobilePushStatus: Codable, Equatable, Sendable {
    enum State: String, Codable { case disabled, pending, verified }
    let state: State
    let revision: UInt64
    let validUntilMs: UInt64?

    func current(at now: UInt64) -> Bool { validUntilMs.map { now < $0 } ?? (state == .verified) }
}

extension CoreClient {
    /// Keep server responses, which may contain diagnostics, out of the notification UI.
    private func pushRPC(_ method: String, _ params: [String: JSONValue], timeout: TimeInterval = 8) async throws -> JSONValue {
        guard !endpoint.direct else { throw MobilePushFailure.forbidden }
        let reply: JSONValue = try await call(method, params, timeout: timeout)
        guard reply["ok"] == true else {
            throw reply["code"]?.string.flatMap(MobilePushFailure.init) ?? .unavailable
        }
        return reply
    }

    private func pushState(_ method: String, _ params: [String: JSONValue]) async throws -> MobilePushStatus {
        let reply = try await pushRPC(method, params)
        guard let keys = reply.object?.keys, Set(keys).isSubset(of: ["ok", "state", "revision", "validUntilMs"]),
              reply["validUntilMs"]?.isNull != true, let status = try? reply.decode(MobilePushStatus.self),
              JSONValue.isWireNumber(Double(status.revision)), JSONValue.isWireNumber(Double(status.validUntilMs ?? 0))
        else { throw MobilePushFailure.invalid }
        return status
    }

    func mobilePushRegister(context: MobilePushContext, key: String, tokenHex: String,
                            expectedRevision: UInt64) async throws -> MobilePushStatus {
        guard context.valid, PushWire.bytes(key, count: 32) != nil,
              tokenHex.wholeMatch(of: /([0-9a-f]{2}){32,256}/) != nil,
              clientID.wholeMatch(of: /[A-Za-z0-9_.:-]{1,200}/) != nil,
              JSONValue.isWireNumber(Double(expectedRevision)) else { throw MobilePushFailure.invalid }
        return try await pushState("mobile.push.register", [
            "v": 1, "installationId": .string(context.installationId), "link": .string(context.link),
            "clientId": .string(clientID), "env": .string(context.env.rawValue), "topic": .string(context.topic),
            "tokenHex": .string(tokenHex), "key": .string(key), "expectedRevision": .number(Double(expectedRevision))
        ])
    }

    func mobilePushConfirm(link: String, expectedRevision: UInt64, nonce: String) async throws -> MobilePushStatus {
        guard PushWire.opaque(link), PushWire.opaque(nonce), JSONValue.isWireNumber(Double(expectedRevision))
        else { throw MobilePushFailure.invalid }
        return try await pushState("mobile.push.confirm", [
            "link": .string(link), "expectedRevision": .number(Double(expectedRevision)), "nonce": .string(nonce)
        ])
    }

    func mobilePushStatus(installationId: String? = nil) async throws -> MobilePushStatus {
        var params: [String: JSONValue] = [:]
        if let installationId {
            guard PushWire.installation(installationId) else { throw MobilePushFailure.invalid }
            params["installationId"] = .string(installationId)
        }
        return try await pushState("mobile.push.status", params)
    }

    func mobilePushUnregister(installationId: String, link: String, expectedRevision: UInt64? = nil) async throws {
        guard PushWire.installation(installationId), PushWire.opaque(link) else { throw MobilePushFailure.invalid }
        var params: [String: JSONValue] = ["installationId": .string(installationId), "link": .string(link)]
        if let expectedRevision {
            guard JSONValue.isWireNumber(Double(expectedRevision)) else { throw MobilePushFailure.invalid }
            params["expectedRevision"] = .number(Double(expectedRevision))
        }
        guard try await pushRPC("mobile.push.unregister", params, timeout: 3) == ["ok": true]
        else { throw MobilePushFailure.invalid }
    }

    func mobileNoticeSeen(_ notice: MobileNotice) async throws {
        guard notice.valid else { throw MobilePushFailure.invalid }
        guard try await pushRPC("mobile.notice.seen", [
            "eid": .string(notice.eid), "conversationId": .string(notice.conversationId)
        ], timeout: 1) == ["ok": true] else { throw MobilePushFailure.invalid }
    }
}
