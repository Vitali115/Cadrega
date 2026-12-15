import Foundation
import Security
import Testing
import UserNotifications
@testable import Cadrega

@MainActor
final class PushDevice {
    let service = "test.push." + UUID().uuidString
    let token = Data([0, 1, 0, 15, 16, 255] + [UInt8](repeating: 42, count: 44))
    let topic = "app.cadrega.ios"
    var marker: URL { URL.temporaryDirectory.appending(path: service) }
    lazy var vault = PushVault(service: service, marker: marker)
    var unlocked = true
    var authorization = UNAuthorizationStatus.authorized
    var checks = 0
    var prompts = 0
    var requests = 0
    var cleared: [String] = []
    var system: NotificationSystem {
        NotificationSystem(authorization: { self.checks += 1; return self.authorization },
                           ask: { self.prompts += 1; self.authorization = .authorized; return true },
                           register: { self.requests += 1 }, unlocked: { self.unlocked },
                           clear: { link, _ in self.cleared.append(link) })
    }

    func coordinator(_ rig: WakeRig) -> NotificationCoordinator {
        let c = NotificationCoordinator(vault: vault, system: system, environment: .development, topic: topic)
        c.bind(hub: rig.hub, calls: rig.calls)
        c.didBecomeActive()
        return c
    }

    @discardableResult
    func install(_ mac: PairedComputer, visitorPin: String) throws -> PushRegistration {
        try vault.load()
        var record = try PushRegistration(mac: mac, visitorPin: visitorPin, topic: topic,
                                          environment: .development, token: token, revision: 0)
        record.status = .init(state: .verified, revision: 4, validUntilMs: nil)
        try vault.set(record, for: mac.id)
        return record
    }

    func clean() {
        SecItemDelete(Vault.query(service) as CFDictionary)
        try? FileManager.default.removeItem(at: marker)
    }
}

@Suite("Push registration per pairing")
@MainActor
struct PushRegistrationTests {
    @Test func hexPreservesEveryByteAndEnvironmentIsClosed() {
        #expect(PushRegistration.tokenHex(Data([0, 0, 1, 10, 15, 16, 255])) == "0000010a0f10ff")
        for size in [1, 32, 33, 100, 256] {
            #expect(PushRegistration.tokenHex(Data(repeating: 0, count: size)) == String(repeating: "00", count: size))
        }
        #expect(MobilePushEnvironment(rawValue: "sandbox") == nil)
        #expect(MobilePushEnvironment(rawValue: "") == nil)
        #expect(MobilePushEnvironment(rawValue: "production") == .production)
        let env = Bundle.main.object(forInfoDictionaryKey: "CadregaAPNsEnvironment") as? String
        #expect(env != nil && MobilePushEnvironment.current?.rawValue == env)
    }

    @Test func perMacSecretsRotationAndReinstall() throws {
        let bridge = WakeBridge(port: 1, state: "offline", locked: false)
        let device = PushDevice()
        defer { device.clean() }
        let a = try device.install(bridge.macs[0], visitorPin: bridge.fingerprint)
        let b = try device.install(bridge.macs[1], visitorPin: bridge.fingerprint)
        #expect(a.context.link.count == 22 && a.key?.count == 43 && a.context.installationId.count == 22)
        #expect(a.context.link != b.context.link && a.key != b.key && a.context.installationId != b.context.installationId)
        #expect(a.matches(token: device.token))
        #expect(!a.matches(token: device.token + Data([1])))
        let encoded = try JSONEncoder().encode(a)
        let text = String(decoding: encoded, as: UTF8.self)
        #expect(!text.contains(PushRegistration.tokenHex(device.token)))
        #expect(!text.contains(device.token.base64EncodedString()))
        var query = Vault.query(device.service)
        query[kSecReturnAttributes as String] = true
        var item: CFTypeRef?
        #expect(SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess)
        let attributes = try #require(item as? [String: Any])
        #expect(attributes[kSecAttrAccessible as String] as? String == kSecAttrAccessibleWhenUnlockedThisDeviceOnly as String)
        #expect(try device.marker.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true)
        device.vault.lock()
        #expect(device.vault.record(link: a.context.link) == nil)
        try device.vault.load()
        #expect(device.vault.record(link: a.context.link) == a)
        try FileManager.default.removeItem(at: device.marker)
        device.vault.lock()
        try device.vault.load()
        #expect(device.vault.records.count == 2)
        #expect(device.vault.records.values.allSatisfy { $0.key == nil && $0.status.state == .disabled })
    }

    @Test func challengeRequiresPendingMatchingLinkAndDeadline() throws {
        let bridge = WakeBridge(port: 1, state: "offline", locked: false)
        let device = PushDevice()
        defer { device.clean() }
        var a = try device.install(bridge.macs[0], visitorPin: bridge.fingerprint)
        let link = a.context.link
        #expect(throws: MobilePushFailure.stale) { try a.consumeProof(link: link, now: 1) }
        a.status = .init(state: .pending, revision: 2, validUntilMs: 200)
        #expect(throws: MobilePushFailure.stale) { try a.consumeProof(link: "other", now: 1) }
        #expect(throws: MobilePushFailure.stale) { try a.consumeProof(link: link, now: 200) }
        try a.consumeProof(link: link, now: 199)
        #expect(throws: MobilePushFailure.stale) { try a.consumeProof(link: link, now: 199) }
    }

    @Test func onlyGestureAsksAndVerificationUsesGlobalClientAndSingleNonce() async throws {
        let rig = try await WakeRig()
        let device = PushDevice()
        defer { rig.stop(); device.clean() }
        device.authorization = .notDetermined
        let c = device.coordinator(rig)
        try await rig.start()
        #expect(device.checks == 0 && device.prompts == 0 && device.requests == 0)
        await c.enable(rig.pin)
        #expect(device.prompts == 1 && device.requests == 1)
        c.received(token: device.token)
        try #require(await eventually { !c.busy.contains(rig.pin) })
        let record = try #require(device.vault.records[rig.pin])
        #expect(record.status.state == .pending)
        let command = try #require(rig.commands("mobile.push.register").first)
        #expect(command["clientId"]?.string == rig.hub.computer(rig.pin)?.client?.clientID)
        #expect(command["env"] == "development" && command["topic"] == "app.cadrega.ios")
        #expect(command["tokenHex"]?.string == PushRegistration.tokenHex(device.token))
        #expect(command["expectedRevision"] == 4 && command["link"]?.string == record.context.link)
        #expect(command["macPin"] == nil && command["visitorPin"] == nil)
        #expect(rig.commands("mobile.push.register").count == 1)
        let nonce = PushWire.encode(Data(repeating: 1, count: 16))
        let proof = try #require(PushEnvelope(userInfo: ["c": ["link": record.context.link, "v": 1, "nonce": nonce, "verify": true]],
                                              category: PushEnvelope.verifyCategory))
        #expect(!c.present(proof))
        c.tapped(proof)
        try #require(await eventually { c.messages[rig.pin] == "Verificato" })
        c.tapped(proof)
        try #require(await eventually { !c.busy.contains(rig.pin) })
        #expect(rig.commands("mobile.push.confirm") == [[
            "method": "mobile.push.confirm", "link": .string(record.context.link), "nonce": .string(nonce), "expectedRevision": 5
        ]])
        #expect(rig.core.requests.allSatisfy { !$0.path.contains(PushRegistration.tokenHex(device.token)) })
        c.received(token: device.token + Data([1]))
        try #require(await eventually { !c.busy.contains(rig.pin) })
        #expect(rig.commands("mobile.push.register").count == 1)
        #expect(c.messages[rig.pin]?.contains("Verifica di nuovo") == true)
        await c.enable(rig.pin)
        c.received(token: device.token + Data([1]))
        try #require(await eventually { rig.commands("mobile.push.register").count == 2 })
        let next = try #require(device.vault.records[rig.pin])
        #expect(next.context.link != record.context.link && next.key != record.key)
        #expect(next.context.installationId == record.context.installationId)
    }

    @Test func lockedVerificationTapIsConsumedOnceAfterUnlockWithoutAnotherPrompt() async throws {
        let rig = try await WakeRig()
        let device = PushDevice()
        defer { rig.stop(); device.clean() }
        var pending = try device.install(rig.target, visitorPin: rig.bridge.fingerprint)
        pending.status = .init(state: .pending, revision: 5, validUntilMs: PushWire.now + 60_000)
        try device.vault.set(pending, for: rig.pin)
        device.unlocked = false
        device.vault.lock()
        let c = device.coordinator(rig)
        let proof = try #require(PushEnvelope(userInfo: [
            "c": ["link": pending.context.link, "v": 1, "nonce": PushWire.encode(Data(repeating: 2, count: 16)), "verify": true]
        ], category: PushEnvelope.verifyCategory))
        c.tapped(proof)
        c.tapped(proof)
        try await rig.start()
        #expect(device.checks == 0 && rig.commands("mobile.push.confirm").isEmpty)
        device.unlocked = true
        c.didBecomeActive()
        try #require(await eventually { c.messages[rig.pin] == "Verificato" })
        #expect(device.prompts == 0 && rig.commands("mobile.push.confirm").count == 1)
        #expect(device.vault.records[rig.pin]?.status.state == .verified)
    }

    @Test func missingEnvironmentDoesNotRegisterOrEraseAnExistingPairing() async throws {
        let rig = try await WakeRig()
        let device = PushDevice()
        defer { rig.stop(); device.clean() }
        let record = try device.install(rig.target, visitorPin: rig.bridge.fingerprint)
        let c = NotificationCoordinator(vault: device.vault, system: device.system, environment: nil, topic: device.topic)
        c.bind(hub: rig.hub, calls: rig.calls)
        c.didBecomeActive()
        try await rig.start()
        await c.enable(rig.pin)
        c.received(token: device.token)
        #expect(device.prompts == 0 && device.requests == 0)
        #expect(rig.commands("mobile.push.register").isEmpty)
        #expect(device.vault.records[rig.pin] == record)
    }

    @Test func permissionRevocationAndForgetCleanOnlyTheIntendedPair() async throws {
        let rig = try await WakeRig()
        let device = PushDevice()
        defer { rig.stop(); device.clean() }
        try await rig.start()
        let a = try device.install(rig.target, visitorPin: rig.bridge.fingerprint)
        let b = try device.install(rig.bridge.macs[0], visitorPin: rig.bridge.fingerprint)
        let c = device.coordinator(rig)
        try #require(await eventually { device.checks > 0 })
        let mac = try #require(rig.hub.computer(rig.pin))
        await rig.hub.remove(mac)
        #expect(rig.commands("mobile.push.unregister").first?["link"]?.string == a.context.link)
        #expect(device.vault.records[rig.pin] == nil && device.cleared == [a.context.link])
        #expect(device.vault.record(link: b.context.link) != nil)
        device.authorization = .denied
        c.didBecomeActive()
        try #require(await eventually { device.vault.records.isEmpty })
        #expect(device.prompts == 0 && c.denied)
        #expect(rig.commands("mobile.push.unregister").count == 2)
    }

    @Test func offlineDisableDropsKeyAndRetriesOnlyUnregisterOnReconnect() async throws {
        let rig = try await WakeRig(state: "offline")
        let device = PushDevice()
        defer { rig.stop(); device.clean() }
        await rig.hub.start()
        let a = try device.install(rig.target, visitorPin: rig.bridge.fingerprint)
        let c = device.coordinator(rig)
        await c.disable(rig.pin)
        #expect(device.vault.record(link: a.context.link) == nil)
        #expect(device.vault.records[rig.pin]?.key == nil)
        #expect(c.messages[rig.pin]?.contains("non confermata") == true)
        await rig.bridge.setState("connected")
        let mac = try #require(rig.hub.computer(rig.pin))
        await rig.hub.reconnect(mac)
        try #require(await eventually { device.vault.records.isEmpty })
        #expect(rig.commands("mobile.push.unregister").count == 1)
        #expect(rig.commands("mobile.push.register").isEmpty)
    }

    @Test func staleRevisionIsReadAgainAndNeverOverwritten() async throws {
        let rig = try await WakeRig()
        let device = PushDevice()
        defer { rig.stop(); device.clean() }
        try await rig.start()
        rig.replies.statusBeforeConfirm.withLock { $0 = #"{"ok":false,"code":"stale"}"# }
        rig.replies.remote.withLock { $0 = #"{"ok":true,"state":"disabled","revision":8}"# }
        let c = device.coordinator(rig)
        await c.enable(rig.pin)
        c.received(token: device.token)
        try #require(await eventually { !c.busy.contains(rig.pin) })
        #expect(rig.commands("mobile.push.status").count == 2)
        #expect(rig.commands("mobile.push.register").count == 1)
        #expect(device.vault.records.isEmpty)
    }
}
