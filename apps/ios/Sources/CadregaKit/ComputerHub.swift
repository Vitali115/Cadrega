import Foundation
import Observation
import Security

/// A core reached directly (`Cadrega 3: http://127.0.0.1:<port>/#<token>`), kept in the Keychain.
public struct DirectCoreRecord: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var address: String
}

/// Where the direct cores are kept: the Keychain (their token is a credential).
public struct DirectCoreStore: Sendable {
    let service: String
    public static let keychain = DirectCoreStore(service: "app.cadrega.ios.direct-cores")
    /// Nothing kept: previews and tests.
    public static let memory = DirectCoreStore(service: "")

    public func load() -> [DirectCoreRecord] {
        guard !service.isEmpty else { return [] }
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: "list", kSecReturnData as String: true]
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return [] }
        return (try? JSONDecoder().decode([DirectCoreRecord].self, from: data)) ?? []
    }

    public func save(_ records: [DirectCoreRecord]) {
        guard !service.isEmpty, let data = try? JSONEncoder().encode(records) else { return }
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: "list"]
        if SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary) == errSecItemNotFound {
            var add = query
            add[kSecValueData as String] = data
            add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            SecItemAdd(add as CFDictionary, nil)
        }
    }
}

/// A new conversation in the overview keeps its composer when the card's UIKit host is recycled.
@MainActor
public final class PanoramicaDraft: Identifiable {
    public let id = UUID()
    public let composer = ComposerModel(computerID: nil)
    public var slot: PanoramicaSlot { .newChat(id) }
}

/// Every Computer this iPhone works with, at once: the Macs paired through Cadrega Connect (the
/// Rust bridge keeps a loopback door per Mac) and the cores reached directly. The tabs read their
/// chats, Bots and artifacts from here; Stage 3's Computer manager, pairing and screen read the
/// same `computers` and `bridge`.
@MainActor
@Observable
public final class ComputerHub {
    let runSlots = RunSlots()
    /// Single consumer for live calls. Only the global socket delivers these, including on warm chats.
    @ObservationIgnored public var onVoicePush: ((VoicePushSource, Push) -> Void)?
    /// Synchronous loss/open notification from that same socket, even with no visible chat.
    @ObservationIgnored public var onVoiceLink: ((String) -> Void)?
    /// Shared warm sessions for open and active chats (reused across ConversationScreen & Panoramica).
    public let sessions = ChatSessionPool()
    /// Shared composer draft for Home's new-chat bar so Notes can insert directly into it.
    public let homeComposer = ComposerModel(computerID: nil)
    /// Multi-draft new-chat screens created inside Panoramica (persisted across swipes and re-entries).
    public private(set) var panoramicaDrafts: [PanoramicaDraft] = []

    @discardableResult
    public func createPanoramicaDraft(computerID: String? = nil, cwd: String? = nil) -> PanoramicaDraft {
        let target = computerID.flatMap { computer($0) } ?? defaultComputer
        let draft = PanoramicaDraft()
        if let target {
            draft.composer.retarget(to: target)
        }
        if let cwd { draft.composer.cwd = cwd }
        panoramicaDrafts.append(draft)
        return draft
    }

    public func panoramicaDraft(id: UUID) -> PanoramicaDraft? {
        panoramicaDrafts.first { $0.id == id }
    }

    public func removePanoramicaDraft(_ id: UUID) {
        panoramicaDrafts.removeAll { $0.id == id }
    }
    /// Unified Notes (Cadrega Stash) synced across iPhone local disk and connected Macs.
    public let notes: NotesStore
    public private(set) var computers: [Computer] = []
    /// This iPhone's Connect identity, once the bridge has opened.
    public private(set) var fingerprint: String?
    public private(set) var bridgeError: String?
    public private(set) var started = false
    /// What was kept of before (paired Macs, direct cores) is back in `computers`.
    public private(set) var restored = false
    /// The Computer the composer starts a new chat on, unless the person picks another.
    public var preferredComputerID: String? {
        didSet { UserDefaults.standard.set(preferredComputerID, forKey: "CadregaPreferredComputer") }
    }

    /// The relay submitted in the wizard, offered again even after a connection failure. Empty
    /// until a pairing is tried: the wizard then offers `RelayAddress.defaultOrigin`.
    public private(set) var lastRelay: String {
        didSet { UserDefaults.standard.set(lastRelay, forKey: "CadregaLastRelay") }
    }

    public var bridge: ConnectBridge? { link as? ConnectBridge }
    @ObservationIgnored private var link: (any ComputerLink)?
    @ObservationIgnored var openLink: () async throws -> any ComputerLink = { try await ConnectBridge.open() }
    @ObservationIgnored var onNotice: ((Computer, MobileNotice) -> Void)?
    @ObservationIgnored var onPairedOnline: ((Computer) -> Void)?
    @ObservationIgnored var onInvalidPairing: ((String) -> Void)?
    @ObservationIgnored var beforeForget: ((Computer) async -> Void)?
    @ObservationIgnored var hasActiveCall: () -> Bool = { false }
    @ObservationIgnored private var restoreTask: Task<Void, Never>?
    @ObservationIgnored private var attaching: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private var foregroundTask: Task<Void, Never>?
    @ObservationIgnored private var inBackground = false
    @ObservationIgnored private var wakeGeneration = 0
    @ObservationIgnored private var refreshPending = false
    private(set) var wakingComputerID: String?
    private(set) var waitingForUnlock = false
    func pairing(_ id: String) -> PairedComputer? { pairedRecords[id] }

    /// What the Keychain holds of each paired Computer, to open its bridge again.
    @ObservationIgnored private var pairedRecords: [String: PairedComputer] = [:]
    @ObservationIgnored private var statusLoop: Task<Void, Never>?
    @ObservationIgnored private let store: DirectCoreStore
    @ObservationIgnored private var directRecords: [DirectCoreRecord] = []

    public init(store: DirectCoreStore = .keychain, notesStorage: NotesDiskStorage? = nil) {
        self.store = store
        let resolvedStorage = notesStorage ?? (store.service.isEmpty ? .memory : .disk)
        self.notes = NotesStore(storage: resolvedStorage)
        preferredComputerID = UserDefaults.standard.string(forKey: "CadregaPreferredComputer")
        lastRelay = UserDefaults.standard.string(forKey: "CadregaLastRelay") ?? ""
    }

    /// Opens the bridge, restores the paired Computers and the direct cores, and keeps their states.
    /// A direct core may also come from the launch: `CADREGA_CORE` in the environment or
    /// `-CadregaCore "<address>"` among the arguments (the Simulator beside the Mac's core).
    public func start(preferredComputerID: String? = nil) async {
        await restoreIfNeeded()
        guard restored else { return }
        if let preferredComputerID { await attachSaved(preferredComputerID) }
        await resumeSecondaryWork()
    }

    private func restoreIfNeeded() async {
        guard !restored else { return }
        if restoreTask == nil {
            started = true
            restoreTask = Task {
                defer { restoreTask = nil }
                await restore()
            }
        }
        await restoreTask?.value
    }

    private func restore() async {
        waitingForUnlock = false
        bridgeError = nil
        do {
            if link == nil { link = try await openLink() }
            guard let link else { throw CoreError.offline }
            fingerprint = link.fingerprint
            let saved = try await link.savedComputers()
            for paired in saved {
                pairedRecords[paired.id] = paired
                if lastRelay.isEmpty { lastRelay = paired.relayURL }
                if computer(paired.id) == nil {
                    _ = addComputer(id: paired.id, name: paired.name, kind: .paired)
                }
            }
        } catch {
            if (error as? ConnectBridgeError)?.keychainStatus == errSecInteractionNotAllowed {
                waitingForUnlock = true
                bridgeError = "Sblocca iPhone per collegare i Mac."
                return
            }
            bridgeError = error.localizedDescription
            // A damaged Connect record must not prevent access to independent direct cores.
        }
        directRecords = store.load()
        let launched = ProcessInfo.processInfo.environment["CADREGA_CORE"] ?? UserDefaults.standard.string(forKey: "CadregaCore")
        if let launched, CoreEndpoint.parse(launched) != nil, !directRecords.contains(where: { $0.address == launched }) {
            let name = ProcessInfo.processInfo.environment["CADREGA_CORE_NAME"] ?? "Questo Mac"
            directRecords.removeAll { $0.id == "launch" }
            directRecords.append(DirectCoreRecord(id: "launch", name: name, address: launched))
        }
        for record in directRecords where computer(record.id) == nil {
            _ = addComputer(id: record.id, name: record.name, kind: .direct)
        }
        if ProcessInfo.processInfo.environment["CADREGA_DEMO"] == "1" { loadDemo() }
        refreshPending = true
        restored = bridgeError == nil
        if !restored {
            for record in directRecords { attachDirect(record) }
        }
    }

    private func attachSaved(_ id: String) async {
        guard let link, let paired = pairedRecords[id], let target = computer(id), target.bridgeState == nil else { return }
        if let task = attaching[id] { return await task.value }
        let task = Task {
            defer { attaching[id] = nil }
            do {
                let status = try await link.addComputer(paired)
                if computer(id) === target, status.id == id { apply(status) }
            } catch {
                target.setOffline(error.localizedDescription)
            }
        }
        attaching[id] = task
        await task.value
    }

    private func resumeSecondaryWork(excluding completed: String? = nil) async {
        guard restored, !inBackground, wakingComputerID == nil, refreshPending else { return }
        let existing = computers.filter { $0.id != completed && $0.client != nil && $0.kind != .preview }
        for computer in computers where computer.kind == .paired {
            guard !inBackground, wakingComputerID == nil else { return }
            await attachSaved(computer.id)
        }
        guard !inBackground, wakingComputerID == nil, refreshPending else { return }
        refreshPending = false
        for record in directRecords where computer(record.id)?.client == nil { attachDirect(record) }
        for computer in existing { computer.refresh() }
        if statusLoop == nil { watchStatuses() }
        sessions.warmActive(from: self)
        Task { [weak self] in
            guard let self, self.wakingComputerID == nil, !self.inBackground else { return }
            await self.notes.refresh(from: self)
        }
    }

    enum WakeFailure: Error { case locked, unpaired, unreachable }
    static let sprint = [0, 100, 200, 400, 800]

    /// The caller owns the UI deadline. Only local bridge snapshots are polled at
    /// sprint frequency. Never tear down a healthy dial, a call or an occupied stream.
    func prepareForNotification(macPin: String, registration: PushRegistration? = nil) async throws -> Computer {
        wakeGeneration += 1
        let generation = wakeGeneration
        wakingComputerID = macPin
        let began = ContinuousClock.now
        var completed: String?
        defer {
            if generation == wakeGeneration {
                wakingComputerID = nil
                Task { await resumeSecondaryWork(excluding: completed) }
            }
        }
        await restoreIfNeeded()
        try Task.checkCancellation()
        if waitingForUnlock { throw WakeFailure.locked }
        guard restored, let link else { throw WakeFailure.unreachable }
        guard let target = computer(macPin), target.kind == .paired,
              let paired = pairedRecords[macPin] else { throw WakeFailure.unpaired }
        if let registration {
            guard registration.context.visitorPin == fingerprint, registration.context.macPin == macPin,
                  registration.pairing == PushRegistration.binding(paired) else { throw WakeFailure.unpaired }
        }
        await attachSaved(macPin)
        var attempt = 0
        var rebuilt = false
        while !Task.isCancelled, generation == wakeGeneration, !inBackground {
            guard computer(macPin) === target, target.reach != .invalidKey else { throw WakeFailure.unpaired }
            let delay = attempt < Self.sprint.count ? Self.sprint[attempt] : 3000
            attempt += 1
            if delay > 0 { try await Task.sleep(for: .milliseconds(delay)) }
            let state = try? await link.statuses().first { $0.id == macPin }
            try Task.checkCancellation()
            guard generation == wakeGeneration, !inBackground else { throw CancellationError() }
            guard computer(macPin) === target else { throw WakeFailure.unpaired }
            if let state { apply(state) }
            if target.reach == .invalidKey { throw WakeFailure.unpaired }
            if target.bridgeState == "connected", target.isOnline {
                if await target.bootstrapForWake(since: began) {
                    try Task.checkCancellation()
                    guard let client = target.client, let source = target.voiceSource else { continue }
                    if let registration {
                        let status = try await client.mobilePushStatus(installationId: registration.context.installationId)
                        try Task.checkCancellation()
                        guard status.state == .verified, status.current(at: PushWire.now) else { throw WakeFailure.unpaired }
                    }
                    guard generation == wakeGeneration, !inBackground else { throw CancellationError() }
                    guard computer(macPin) === target, target.voiceSource == source, target.bridgeState == "connected"
                    else { throw WakeFailure.unpaired }
                    completed = macPin
                    return target
                }
            } else if attempt >= Self.sprint.count, state?.state == "offline", !rebuilt,
                      await safeToRebuild(target), generation == wakeGeneration, !Task.isCancelled {
                rebuilt = true
                await reconnect(target)
                attempt = 0
            }
        }
        throw CancellationError()
    }

    private func safeToRebuild(_ target: Computer) async -> Bool {
        if let client = target.client, !(await client.session.allTasks).isEmpty { return false }
        let drafts = [homeComposer] + panoramicaDrafts.map(\.composer)
        return !hasActiveCall() && !inBackground && computer(target.id) === target &&
            target.bridgeState == "offline" && !sessions.hasCriticalWork(on: target.id) &&
            !drafts.contains { $0.computerID == target.id && ($0.uploading || $0.sending || $0.transcribing) }
    }

    // MARK: Reading

    public func computer(_ id: String) -> Computer? { computers.first { $0.id == id } }
    public var online: [Computer] { computers.filter(\.isOnline) }

    public func conversation(_ ref: ChatRef) -> Conversation? { computer(ref.computerID)?.conversation(ref.conversationID) }

    /// The chat lists' input, of every Computer or of one.
    public func chats(on computerID: String? = nil, topLevelOnly: Bool = false) -> [ComputerChats] {
        computers.filter { computerID == nil || $0.id == computerID }.map { computer in
            var input = computer.chats
            input.topLevelOnly = topLevelOnly
            return input
        }
    }

    /// Every approval waiting, on every Computer.
    public var waiting: [(Computer, Approval)] { computers.flatMap { c in c.approvals.map { (c, $0) } } }

    /// The Computer a new chat starts on: the one picked last, else the first online.
    public var defaultComputer: Computer? {
        if let id = preferredComputerID, let computer = computer(id) { return computer }
        return online.first ?? computers.first
    }

    // MARK: Direct cores

    /// A core reached at its own address: `Cadrega 3: http://127.0.0.1:<port>/#<token>`.
    @discardableResult
    public func addDirect(address: String, name: String) throws -> Computer {
        guard CoreEndpoint.parse(address) != nil else {
            throw CoreError.rejected("Indirizzo non valido: incolla la riga «Cadrega 3: http://127.0.0.1:…/#…».")
        }
        let record = DirectCoreRecord(id: "direct-\(UUID().uuidString.prefix(8).lowercased())", name: name.isEmpty ? "Mac" : name, address: address.trimmingCharacters(in: .whitespacesAndNewlines))
        directRecords.append(record)
        store.save(directRecords.filter { $0.id != "launch" })
        return attachDirect(record)
    }

    private func addComputer(id: String, name: String, kind: Computer.Kind) -> Computer {
        let computer = Computer(id: id, name: name, kind: kind)
        computer.onVoicePush = { [weak self] source, push in self?.onVoicePush?(source, push) }
        computer.isWakeTarget = { [weak self] in self?.wakingComputerID == id }
        computer.onNotice = { [weak self, weak computer] notice in
            if let computer { self?.onNotice?(computer, notice) }
        }
        computer.onVoiceLink = { [weak self, weak computer] id in
            self?.onVoiceLink?(id)
            if let computer, computer.kind == .paired, computer.voiceSource != nil {
                self?.onPairedOnline?(computer)
            }
        }
        computers.append(computer)
        return computer
    }

    @discardableResult
    private func attachDirect(_ record: DirectCoreRecord) -> Computer {
        let computer = self.computer(record.id) ?? addComputer(id: record.id, name: record.name, kind: .direct)
        if let endpoint = CoreEndpoint.parse(record.address) { computer.attach(endpoint) }
        return computer
    }

    /// A core reached at its own address, written as its parts: `http://127.0.0.1:<port>` and its token.
    @discardableResult
    public func addDirect(url: String, token: String, name: String) throws -> Computer {
        let base = url.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        return try addDirect(address: "\(base)/#\(token.trimmingCharacters(in: .whitespacesAndNewlines))", name: name)
    }

    /// A Computer forgotten: a direct core's record, or a paired Mac's credentials in the Keychain.
    public func remove(_ computer: Computer) async {
        if computer.kind == .paired { await beforeForget?(computer) }
        sessions.forget(computerID: computer.id)
        computer.detach()
        computers.removeAll { $0.id == computer.id }
        switch computer.kind {
        case .direct:
            directRecords.removeAll { $0.id == computer.id }
            store.save(directRecords.filter { $0.id != "launch" })
        case .paired:
            try? await link?.forgetComputer(computer.id)
            pairedRecords[computer.id] = nil
        case .preview:
            break
        }
        if preferredComputerID == computer.id { preferredComputerID = nil }
    }

    /// Reaches a Computer again from the start: a paired Mac's bridge is opened anew (the way out of
    /// a key refused or a seat revoked, which the bridge does not retry by itself), a direct core's
    /// socket is opened again.
    public func reconnect(_ computer: Computer) async {
        switch computer.kind {
        case .preview:
            computer.link = .online
        case .direct:
            computer.detach()
            if let record = directRecords.first(where: { $0.id == computer.id }) { attachDirect(record) }
        case .paired:
            guard let bridge = link, let record = pairedRecords[computer.id] else {
                computer.setOffline(bridgeError ?? "Cadrega Connect non è pronto.")
                return
            }
            computer.detach()
            computer.link = .connecting
            computer.bridgeState = "connecting"
            try? await bridge.removeComputer(computer.id)
            do { apply(try await bridge.addComputer(record)) } catch { computer.setOffline(error.localizedDescription) }
        }
    }

    /// Checks that a Mac's screen can be reached through Connect: the tunnel opened, the screen
    /// service's first word read, the tunnel closed. Nothing stays open.
    public func checkScreen(of computer: Computer) async -> ScreenReadiness {
        switch computer.kind {
        case .preview:
            try? await Task.sleep(for: .milliseconds(900))
            return computer.name.localizedCaseInsensitiveContains("mini") ? .permissionOff : .ready(rfb: "003.889")
        case .direct:
            return .notPaired
        case .paired:
            guard let bridge else { return .unreachable(bridgeError ?? "Cadrega Connect non è pronto.") }
            return await ScreenProbe.run(bridge: bridge, computerID: computer.id)
        }
    }

    /// The wizard's model for a new pairing: the relay last used (Cadrega's own on a fresh install,
    /// so the code alone is enough), this device's name, and the bridge behind it (a scripted
    /// pairing with `CADREGA_DEMO_PAIRING=1`, for the Simulator).
    public func pairingModel(deviceName: String) -> PairingModel {
        let scripted = ProcessInfo.processInfo.environment["CADREGA_DEMO_PAIRING"] == "1"
        return PairingModel(relay: lastRelay.isEmpty ? RelayAddress.defaultOrigin : lastRelay, deviceName: deviceName) { [weak self] code, relay, name in
            guard let self else { throw CoreError.offline }
            self.lastRelay = relay
            if scripted { return ScriptedPairing(onCompleted: { [weak self] in self?.loadDemo() }) }
            return try await self.startPairing(code: code, relayURL: relay, deviceName: name)
        }
    }

    // MARK: Paired Computers

    /// The bridge's states, every few seconds: a Mac that comes online is attached at its loopback door.
    private func watchStatuses() {
        statusLoop?.cancel()
        statusLoop = Task { [weak self] in
            while !Task.isCancelled {
                guard let self, let bridge = self.link else { return }
                if self.wakingComputerID == nil, let statuses = try? await bridge.statuses(), self.wakingComputerID == nil, !Task.isCancelled {
                    for status in statuses { self.apply(status) }
                }
                try? await Task.sleep(for: .seconds(3))
            }
        }
    }

    private func apply(_ status: ComputerStatus) {
        guard let computer = computer(status.id), computer.kind == .paired,
              computer.bridgeState != "revoked", computer.bridgeState != "pin_mismatch" else { return }
        if !status.name.isEmpty { computer.name = status.name }
        computer.road = status.road
        computer.latencyMS = status.latencyMS
        computer.bridgeState = status.state
        if let hello = status.hello {
            computer.coreRelease = hello.core.release ?? computer.coreRelease
            computer.coreBuild = hello.core.build
            computer.wire = hello.core.wire ?? computer.wire
            if computer.machine == nil, let machine = hello.host.machine, ["laptop", "desktop", "server"].contains(machine) { computer.machine = machine }
        }
        if status.state == "revoked" || status.state == "pin_mismatch" {
            computer.detach()
            computer.setOffline("Verifica l’abbinamento sul Mac.")
            onInvalidPairing?(computer.id)
        } else if status.state == "connected" {
            let previous = computer.client
            computer.attach(CoreEndpoint(baseURL: status.localBaseURL, token: status.localToken, direct: false))
            if computer.client !== previous { sessions.rebind(to: computer) }
        } else if !computer.isOnline || computer.client == nil {
            computer.setOffline(status.lastError ?? "In collegamento…")
        }
    }

    /// Pairing with a Mac: its code and its relay, shown in its Cadrega's Connect settings.
    public func startPairing(code: String, relayURL: String, deviceName: String) async throws -> PairingSession {
        guard let bridge else { throw CoreError.rejected(bridgeError ?? "Cadrega Connect non è pronto.") }
        let handle = try await bridge.startPairing(code: code, relayURL: relayURL, deviceName: deviceName)
        return PairingSession(hub: self, bridge: bridge, handle: handle)
    }

    /// A pairing completed: the Mac is kept, and attached as soon as the bridge reaches it.
    func paired(_ computer: PairedComputer) async {
        guard let bridge else { return }
        if pairedRecords[computer.id] != nil {
            onInvalidPairing?(computer.id)
            self.computer(computer.id)?.detach()
            self.computer(computer.id)?.bridgeState = nil
        }
        pairedRecords[computer.id] = computer
        lastRelay = computer.relayURL
        let entry = self.computer(computer.id) ?? addComputer(id: computer.id, name: computer.name, kind: .paired)
        do { apply(try await bridge.addComputer(computer)) } catch { entry.setOffline(error.localizedDescription) }
    }

    /// Every Computer's state read again, waited for: what a pull to refresh holds its spinner on.
    public func refreshAll() async {
        let real = computers.filter { $0.kind != .preview }
        for computer in real { computer.refresh() }
        try? await Task.sleep(for: .milliseconds(450))
        let deadline = Date().addingTimeInterval(6)
        while !Task.isCancelled, real.contains(where: \.loading), Date() < deadline {
            try? await Task.sleep(for: .milliseconds(120))
        }
    }

    // MARK: Foreground and background

    /// Back in front: every socket that broke meanwhile opens again and reads its state anew.
    public func didBecomeActive() {
        inBackground = false
        refreshPending = true
        foregroundTask?.cancel()
        foregroundTask = Task {
            // Give the notification response delivered during activation first choice.
            do { try await Task.sleep(for: .milliseconds(100)) } catch { return }
            await start()
        }
    }

    public func didEnterBackground() {
        inBackground = true
        foregroundTask?.cancel()
        statusLoop?.cancel()
        statusLoop = nil
    }

    // MARK: Demo

    /// Two sample Macs, for previews and for trying the app without a core.
    public func loadDemo() {
        for computer in DemoData.computers() where self.computer(computer.id) == nil { computers.append(computer) }
        notes.seedDemo(computers: computers)
    }

    public static func preview() -> ComputerHub {
        let hub = ComputerHub(store: .memory)
        hub.started = true
        hub.restored = true
        hub.loadDemo()
        return hub
    }
}

/// A pairing under way: poll it until `completed` or `failed`, confirming the words in between.
@MainActor
public final class PairingSession {
    unowned let hub: ComputerHub
    let bridge: ConnectBridge
    public let handle: UInt64
    private var released = false

    init(hub: ComputerHub, bridge: ConnectBridge, handle: UInt64) {
        self.hub = hub
        self.bridge = bridge
        self.handle = handle
    }

    /// "connecting", "words_ready" (compare the words with the Mac's), "waiting_peer", "saving",
    /// "completed", "failed".
    public func status() async throws -> PairingStatus {
        let status = try await bridge.pairingStatus(handle)
        if status.state == "completed", let computer = status.computer {
            await hub.paired(computer)
            await release()
        } else if status.state == "failed" {
            await release()
        }
        return status
    }

    public func confirm(_ approved: Bool) async throws { try await bridge.confirmPairing(handle, approved: approved) }

    public func cancel() async {
        try? await bridge.cancelPairing(handle)
        await release()
    }

    private func release() async {
        guard !released else { return }
        released = true
        try? await bridge.releasePairing(handle)
    }
}
