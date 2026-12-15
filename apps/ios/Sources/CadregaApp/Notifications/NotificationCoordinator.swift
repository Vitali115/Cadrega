import UIKit
import UserNotifications
import Observation

/// System operations are isolated so tests can drive consent and token rotation without prompting.
@MainActor
struct NotificationSystem {
    var authorization: () async -> UNAuthorizationStatus = {
        await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
    }
    var ask: () async throws -> Bool = {
        try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
    }
    var register: () -> Void = { UIApplication.shared.registerForRemoteNotifications() }
    var unlocked: () -> Bool = { UIApplication.shared.isProtectedDataAvailable }
    var clear: (_ link: String, _ eid: String?) -> Void = { link, eid in
        let center = UNUserNotificationCenter.current()
        center.getDeliveredNotifications { list in
            let identifiers = list.compactMap { notification -> String? in
                let request = notification.request
                guard let c = request.content.userInfo["c"] as? [String: Any], c["link"] as? String == link,
                      eid == nil || c["eid"] as? String == eid else { return nil }
                return request.identifier
            }
            if !identifiers.isEmpty { UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: identifiers) }
        }
    }
}

@MainActor @Observable
final class NotificationCoordinator {
    static let shared = NotificationCoordinator()
    let vault: PushVault
    let system: NotificationSystem
    let environment: MobilePushEnvironment?
    let topic: String
    private(set) var router: NotificationRouter?
    private(set) var denied = false
    private(set) var messages: [String: String] = [:]
    private(set) var busy = Set<String>()
    private(set) var requested = Set<String>()
    @ObservationIgnored private weak var hub: ComputerHub?
    @ObservationIgnored private var token: Data?
    @ObservationIgnored private var active = false
    @ObservationIgnored private var authorized = false
    @ObservationIgnored private var permissionCheck: Task<Void, Never>?
    @ObservationIgnored private var proofs: [PushEnvelope] = []
    private enum Launch { case tap(PushEnvelope?) }
    @ObservationIgnored private var earlyTap: Launch?
    @ObservationIgnored private var operations: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private var revoking = Set<String>()
    @ObservationIgnored private var forgotten = Set<String>()

    init(vault: PushVault = PushVault(), system: NotificationSystem = .init(),
         environment: MobilePushEnvironment? = .current, topic: String = Bundle.main.bundleIdentifier ?? "") {
        self.vault = vault
        self.system = system
        self.environment = environment
        self.topic = topic
    }

    func bind(hub: ComputerHub, calls: CallCoordinator) {
        self.hub = hub
        let router = NotificationRouter(hub: hub, calls: calls, vault: vault, system: system,
                                        environment: environment, topic: topic)
        self.router = router
        hub.hasActiveCall = { [weak calls] in calls?.busy == true }
        hub.onNotice = { [weak router] computer, notice in router?.notice(notice, on: computer) }
        hub.onPairedOnline = { [weak self] computer in self?.sync(computer.id) }
        hub.onInvalidPairing = { [weak self] id in self?.discard(id) }
        hub.beforeForget = { [weak self] computer in await self?.disable(computer.id, forgetting: true) }
        if case .tap(let envelope) = earlyTap { earlyTap = nil; router.tap(envelope) }
    }

    func present(_ envelope: PushEnvelope) -> Bool {
        if case .verify = envelope.content { acceptProof(envelope); return false }
        return router?.shouldPresent(envelope) == true
    }

    func tapped(_ envelope: PushEnvelope?) {
        if let envelope, case .verify = envelope.content { acceptProof(envelope); return }
        if let router { router.tap(envelope) } else { earlyTap = .tap(envelope) }
    }

    func lock() {
        vault.lock()
        router?.suspend()
    }

    func didEnterBackground() {
        active = false
        permissionCheck?.cancel()
        router?.suspend()
    }

    func didBecomeActive() {
        active = true
        guard system.unlocked() else { return }
        do { try vault.load() } catch { return }
        for pin in forgotten { discard(pin) }
        router?.resume()
        for pin in vault.records.keys where vault.records[pin]?.key == nil { sync(pin) }
        guard vault.records.values.contains(where: { $0.key != nil }) || !requested.isEmpty else { return }
        permissionCheck?.cancel()
        authorized = false
        permissionCheck = Task {
            let status = await system.authorization()
            guard !Task.isCancelled, active else { return }
            authorized = Self.permitted(status)
            denied = status == .denied
            if authorized {
                if environment != nil { system.register() }
                for pin in vault.records.keys { sync(pin) }
            } else {
                token = nil
                requested.removeAll()
                for pin in vault.records.keys where vault.records[pin]?.key != nil { await disable(pin) }
            }
        }
    }

    private static func permitted(_ status: UNAuthorizationStatus) -> Bool {
        status == .authorized || status == .provisional || status == .ephemeral
    }

    /// The only path to requestAuthorization. A user gesture belongs to exactly one Mac.
    func enable(_ pin: String) async {
        guard environment != nil, let hub, hub.pairing(pin) != nil,
              hub.computer(pin)?.kind == .paired, system.unlocked(), !busy.contains(pin),
              !revoking.contains(pin) else { return }
        busy.insert(pin)
        defer { busy.remove(pin) }
        do {
            try vault.load()
            let status = await system.authorization()
            authorized = status == .notDetermined ? try await system.ask() : Self.permitted(status)
            denied = !authorized
            guard authorized, hub.pairing(pin) != nil else {
                messages[pin] = "Consenti gli avvisi nelle Impostazioni di iOS, poi tocca Attiva."
                return
            }
            messages[pin] = "Richiesta ad Apple…"
            requested.insert(pin)
            system.register()
        } catch { messages[pin] = "Attivazione non riuscita. Riprova." }
    }

    func received(token: Data) {
        guard authorized, environment != nil, !requested.isEmpty || vault.records.values.contains(where: { $0.key != nil })
        else { return }
        self.token = token
        for pin in Set(vault.records.keys).union(requested) { sync(pin) }
    }

    func registrationFailed() {
        token = nil
        for pin in Set(vault.records.keys).union(requested) {
            messages[pin] = "Apple non ha registrato questo iPhone. Riprova."
        }
        requested.removeAll()
    }

    private func acceptProof(_ envelope: PushEnvelope) {
        if !proofs.contains(envelope) {
            if proofs.count == 6 { proofs.removeFirst() }
            proofs.append(envelope)
        }
        if let record = vault.record(link: envelope.link) { sync(record.context.macPin) }
    }

    private func current(_ pin: String, _ client: CoreClient, _ record: PushRegistration?) -> Bool {
        !Task.isCancelled && vault.ready && hub?.computer(pin)?.client === client && vault.records[pin] == record && !forgotten.contains(pin)
    }

    /// Serialize register/confirm per peer. APNs can beat the register response, or
    /// return a rotated token while a previous negotiation is still in flight.
    private func sync(_ pin: String) {
        guard active, vault.ready, !busy.contains(pin), !revoking.contains(pin), let hub,
              let computer = hub.computer(pin), computer.kind == .paired,
              let mac = hub.pairing(pin), let visitor = hub.fingerprint else { return }
        let record = vault.records[pin]
        if let record, record.pairing != PushRegistration.binding(mac) || record.context.visitorPin != visitor {
            discard(pin)
            return
        }
        guard computer.isOnline, let client = computer.client, !client.endpoint.direct else {
            if requested.contains(pin) { messages[pin] = "In attesa del Mac…" }
            return
        }
        if let record, record.key == nil {
            Task { if vault.records[pin] == record { await disable(pin) } }
            return
        }
        guard authorized, let environment else { return }
        if let record, record.context.env != environment || record.context.topic != topic {
            discard(pin)
            return
        }
        let proof = record.flatMap { entry in proofs.first { $0.link == entry.context.link } }
        guard proof != nil || (token != nil && (requested.contains(pin) || record != nil)) else { return }
        let explicit = proof == nil && requested.remove(pin) != nil
        let sentToken = token
        busy.insert(pin)
        operations[pin] = Task {
            defer {
                operations[pin] = nil
                busy.remove(pin)
                if sentToken != token || requested.contains(pin) || proofs.contains(where: {
                    $0.link == vault.records[pin]?.context.link
                }) { sync(pin) }
            }
            do {
                guard current(pin, client, record) else { return }
                if let proof, case .verify(let nonce) = proof.content, var entry = record {
                    proofs.removeAll { $0.link == proof.link }
                    guard entry.status.state == .pending, !entry.proofConsumed else { return }
                    try entry.consumeProof(link: proof.link, now: PushWire.now)
                    try vault.set(entry, for: pin)
                    let status = try await client.mobilePushConfirm(link: proof.link,
                                                                    expectedRevision: entry.status.revision, nonce: nonce)
                    guard current(pin, client, entry), status.state == .verified, status.current(at: PushWire.now)
                    else { throw MobilePushFailure.stale }
                    entry.status = status
                    try vault.set(entry, for: pin)
                    messages[pin] = "Verificato"
                    return
                }
                guard let sentToken else { return }
                let hex = PushRegistration.tokenHex(sentToken)
                guard let caps = try await client.mobileCapabilities(), caps.push.enabled,
                      caps.push.environments.contains(environment.rawValue),
                      hex.utf8.count >= 64,
                      hex.utf8.count <= caps.push.maxTokenHexBytes else { throw MobilePushFailure.unavailable }
                try Task.checkCancellation()
                let remote = try await client.mobilePushStatus(installationId: record?.context.installationId)
                guard current(pin, client, record), authorized, active, token == sentToken else { return }
                var entry: PushRegistration
                if var existing = record, existing.matches(token: sentToken),
                   remote.state != .disabled, remote.current(at: PushWire.now),
                   !(explicit && remote.state == .pending) {
                    existing.status = remote
                    if remote.state == .pending && !explicit {
                        try vault.set(existing, for: pin)
                        messages[pin] = existing.proofConsumed ? "Verifica da ripetere" : "In attesa della verifica"
                        return
                    }
                    entry = existing
                } else {
                    guard explicit else {
                        if remote.state == .disabled { discard(pin) }
                        messages[pin] = "Verifica di nuovo per ricevere gli avvisi."
                        return
                    }
                    entry = try PushRegistration(mac: mac, visitorPin: visitor, topic: topic, environment: environment,
                                                 token: sentToken, installationId: record?.context.installationId,
                                                 revision: remote.revision)
                }
                guard let key = entry.key else { return }
                if let old = record, old.context.link != entry.context.link { system.clear(old.context.link, nil) }
                try vault.set(entry, for: pin)
                let result = try await client.mobilePushRegister(context: entry.context, key: key,
                                                                 tokenHex: hex, expectedRevision: remote.revision)
                guard current(pin, client, entry) else { return }
                if result.state == .disabled { discard(pin); return }
                entry.status = result
                if result.state == .pending, result.validUntilMs == nil {
                    // Older hosts can omit the challenge deadline. Bound the local window too.
                    entry.status = .init(state: .pending, revision: result.revision, validUntilMs: PushWire.now + 300_000)
                }
                try vault.set(entry, for: pin)
                messages[pin] = result.state == .verified ? "Verificato" : "In attesa dell’avviso di verifica"
            } catch MobilePushFailure.stale {
                guard !Task.isCancelled else { return }
                // A stale CAS is never retried as a fresh registration.
                if let entry = vault.records[pin],
                   let status = try? await client.mobilePushStatus(installationId: entry.context.installationId),
                   current(pin, client, entry), status.state == .disabled { discard(pin) }
                messages[pin] = "Stato cambiato sul Mac. Verifica di nuovo."
            } catch {
                guard !Task.isCancelled else { return }
                messages[pin] = "Verifica non riuscita. Controlla il Mac e riprova."
            }
        }
    }

    private func discard(_ pin: String) {
        operations[pin]?.cancel()
        requested.remove(pin)
        guard vault.ready else { forgotten.insert(pin); return }
        if let entry = vault.records[pin] {
            system.clear(entry.context.link, nil)
            proofs.removeAll { $0.link == entry.context.link }
            do { try vault.set(nil, for: pin) } catch { forgotten.insert(pin); return }
        }
        forgotten.remove(pin)
        messages[pin] = nil
    }

    func disable(_ pin: String, forgetting: Bool = false) async {
        operations[pin]?.cancel()
        requested.remove(pin)
        messages[pin] = nil
        guard vault.ready else { forgotten.insert(pin); return }
        guard var entry = vault.records[pin], revoking.insert(pin).inserted else { return }
        defer { revoking.remove(pin) }
        let context = entry.context
        system.clear(context.link, nil)
        proofs.removeAll { $0.link == context.link }
        let revision = entry.status.revision
        entry.deactivate()
        do {
            try vault.set(forgetting ? nil : entry, for: pin)
            guard let client = hub?.computer(pin)?.client, hub?.pairing(pin).map(PushRegistration.binding) == entry.pairing
            else { throw CoreError.offline }
            do {
                try await client.mobilePushUnregister(installationId: context.installationId, link: context.link,
                                                      expectedRevision: revision)
            } catch MobilePushFailure.stale {
                let latest = try await client.mobilePushStatus(installationId: context.installationId)
                if latest.state != .disabled {
                    try await client.mobilePushUnregister(installationId: context.installationId,
                                                         link: context.link, expectedRevision: latest.revision)
                }
            }
            if vault.records[pin] == entry { try vault.set(nil, for: pin) }
            messages[pin] = nil
        } catch {
            messages[pin] = "Revoca non confermata. Puoi rimuovere questo iPhone anche sul Mac."
        }
        if !vault.records.values.contains(where: { $0.key != nil }), requested.isEmpty { token = nil }
    }
}
