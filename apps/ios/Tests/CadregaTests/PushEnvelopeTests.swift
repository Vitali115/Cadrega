import CryptoKit
import Foundation
import Testing
@testable import Cadrega

private final class VectorBundle {}

private struct Vector: Decodable {
    let name, key, eid, nonce, box, plaintext: String
    let routeKeyHex, contextHex, aadHex, saltHex: String
    let context: MobilePushContext
    let route: MobilePushRoute
    let valid: Bool

    static func load(_ name: String) throws -> Self {
        let url = try #require(Bundle(for: VectorBundle.self).url(forResource: "mobile-push-vectors", withExtension: "json"))
        let vectors = try JSONDecoder().decode([Vector].self, from: Data(contentsOf: url))
        try #require(vectors.count == 6)
        return try #require(vectors.first { $0.name == name })
    }

    func envelope(box: String? = nil, eid: String? = nil) throws -> PushEnvelope {
        try #require(PushEnvelope(userInfo: ["c": ["v": 1, "link": context.link, "eid": eid ?? self.eid, "box": box ?? self.box]],
                                  category: PushEnvelope.openCategory))
    }
}

@Suite("PushEnvelope · CryptoKit ↔ Node")
struct PushEnvelopeTests {
    private func verify(_ name: String) throws {
        let vector = try Vector.load(name)
        let context = vector.context
        let key = try #require(context.routeKey(vector.key))
        let hex = PushRegistration.tokenHex
        #expect(hex(context.contextBytes) == vector.contextHex)
        #expect(hex(Data(SHA256.hash(data: context.contextBytes))) == vector.saltHex)
        #expect(hex(context.aad(vector.eid)) == vector.aadHex)
        #expect(key.withUnsafeBytes { hex(Data($0)) } == vector.routeKeyHex)
        let opened = try vector.envelope().open(context: context, key: vector.key, now: vector.route.issuedAtMs)
        #expect(opened == (vector.valid ? vector.route : nil))
        let nonce = try AES.GCM.Nonce(data: #require(PushWire.bytes(vector.nonce)))
        let sealed = try AES.GCM.seal(Data(vector.plaintext.utf8), using: key, nonce: nonce, authenticating: context.aad(vector.eid))
        #expect((PushWire.encode(try #require(sealed.combined)) == vector.box) == vector.valid)
    }

    @Test func nodeReplyDone() throws { try verify("replyDone") }
    @Test func nodeApprovalUUID() throws { try verify("approval") }
    @Test func nodeBotRing() throws { try verify("botRing") }
    @Test func nodeCallback() throws { try verify("callback") }
    @Test func nodeTamperedTag() throws { try verify("tampered-tag") }
    @Test func nodeWrongEID() throws { try verify("wrong-eid") }

    @Test func nonceCiphertextTagAndBothPinsAreBound() throws {
        let v = try Vector.load("botRing")
        let bytes = try #require(PushWire.bytes(v.box))
        for index in [0, 11, 12, bytes.count - 1] {
            var corrupt = bytes
            corrupt[index] ^= 1
            let e = try v.envelope(box: PushWire.encode(corrupt))
            #expect(e.open(context: v.context, key: v.key, now: v.route.issuedAtMs) == nil)
        }
        let c = v.context
        let envelope = try v.envelope()
        let wrong = MobilePushContext(v: 1, macPin: c.visitorPin, visitorPin: c.macPin,
                                      installationId: c.installationId, link: c.link, topic: c.topic, env: c.env)
        #expect(envelope.open(context: wrong, key: v.key, now: v.route.issuedAtMs) == nil)
        #expect(envelope.open(context: c, key: c.macPin, now: v.route.issuedAtMs) == nil)
    }

    @Test func actionAndNavigationHaveIndependentExclusiveDeadlines() throws {
        for name in ["botRing", "callback"] {
            let v = try Vector.load(name)
            let envelope = try v.envelope()
            let action = try #require(v.route.actionUntilMs)
            #expect(v.route.canInvite(at: action - 1))
            #expect(!v.route.canInvite(at: action))
            #expect(envelope.open(context: v.context, key: v.key, now: action) == v.route)
            #expect(envelope.open(context: v.context, key: v.key, now: v.route.validUntilMs) == nil)
        }
    }

    @Test func rejectsUnknownFieldsVersionsAndNoncanonicalEncoding() throws {
        let v = try Vector.load("replyDone")
        let base: [String: Any] = ["v": 1, "eid": v.eid, "box": v.box, "link": v.context.link]
        let changes: [[String: Any]] = [
            ["v": 2], ["v": true], ["v": "1"], ["extra": 0], ["link": v.eid + "="],
            ["box": v.box + "="], ["box": String(repeating: "A", count: 3877)], ["box": "AA"],
            ["eid": String(repeating: "B", count: 22)]
        ]
        for change in changes {
            let c = base.merging(change) { _, new in new }
            #expect(PushEnvelope(userInfo: ["c": c], category: PushEnvelope.openCategory) == nil)
        }
        #expect(PushEnvelope(userInfo: ["c": base], category: PushEnvelope.verifyCategory) == nil)
        let proof: [String: Any] = ["v": 1, "link": v.context.link, "nonce": v.eid, "verify": true]
        #expect(PushEnvelope(userInfo: ["c": proof], category: PushEnvelope.verifyCategory)?.content == .verify(nonce: v.eid))
        #expect(PushEnvelope(userInfo: ["c": proof], category: PushEnvelope.openCategory) == nil)
    }

    @Test func authenticatedJSONStillRequiresStrictRouteSchema() throws {
        let v = try Vector.load("replyDone")
        let key = try #require(v.context.routeKey(v.key))
        for suffix in [#","url":"https://example.org"}"#, #","subjectId":null}"#, #","actionUntilMs":1800000000001}"#] {
            let payload = Data((v.plaintext.dropLast() + suffix).utf8)
            let sealed = try AES.GCM.seal(payload, using: key, authenticating: v.context.aad(v.eid))
            let e = try v.envelope(box: PushWire.encode(#require(sealed.combined)))
            #expect(e.open(context: v.context, key: v.key, now: v.route.issuedAtMs) == nil)
        }
    }
}
