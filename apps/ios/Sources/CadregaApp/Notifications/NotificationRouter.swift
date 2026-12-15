import SwiftUI

/// A visible outcome, keyed by its actual Mac, chat, panel/turn and tab. A warm
/// timeline has no rendered outcomes. The call surface lives above every tab.
struct RenderedNotice: Equatable {
    let ref: ChatRef
    let kind: MobilePushKind
    let subject: String
    let tab: AppRouter.Tab?
}

@MainActor
final class NotificationRouter {
    enum Progress { case connecting, retry }
    private let hub: ComputerHub
    private let calls: CallCoordinator
    private let vault: PushVault
    private let system: NotificationSystem
    private let environment: MobilePushEnvironment?
    private let topic: String
    private let timeout: Duration
    private var scenes: [AppRouter] = []
    private var presented: [String] = []
    private var handled: [String] = []
    private var acknowledging = Set<String>()
    private var pending: PushEnvelope?
    private var neutral = false
    private var generation = 0
    private var navigation: Task<Void, Never>?
    private var deadline: Task<Void, Never>?
    private weak var owner: AppRouter?

    init(hub: ComputerHub, calls: CallCoordinator, vault: PushVault, system: NotificationSystem,
         environment: MobilePushEnvironment?, topic: String, timeout: Duration = .seconds(22)) {
        self.hub = hub
        self.calls = calls
        self.vault = vault
        self.system = system
        self.environment = environment
        self.topic = topic
        self.timeout = timeout
    }

    func scene(_ scene: AppRouter, active: Bool) {
        scenes.removeAll { $0 === scene }
        if active { scenes.append(scene) }
        if !active, owner === scene { suspend() }
        resume()
    }

    private func enabled(_ entry: PushRegistration) -> Bool {
        let c = entry.context
        return entry.key != nil && c.env == environment && c.topic == topic &&
            entry.status.state == .verified && entry.status.current(at: PushWire.now)
    }

    private func paired(_ entry: PushRegistration) -> Bool {
        let c = entry.context
        guard hub.fingerprint == c.visitorPin, let mac = hub.pairing(c.macPin),
              let target = hub.computer(c.macPin), target.kind == .paired, target.reach != .invalidKey
        else { return false }
        return entry.pairing == PushRegistration.binding(mac)
    }

    private func rendered(_ ref: ChatRef, _ kind: MobilePushKind, _ subject: String?) -> Bool {
        guard let subject else { return false }
        if kind == .approval || kind == .question {
            guard hub.computer(ref.computerID)?.approvals.contains(where: {
                $0.conversationID == ref.conversationID && $0.id == subject && $0.isPermission == (kind == .approval)
            }) == true else { return false }
        }
        return scenes.contains { scene in
            guard !scene.hasModal, !scene.panoramicaMounted, !scene.showingDrawer, scene.notificationProgress == nil else { return false }
            if kind.isInvite {
                guard calls.presentingScene == scene.sceneID, calls.incoming?.ref == ref,
                      calls.incoming?.invite.callId == subject else { return false }
            } else {
                guard scene.isShowing(ref) else { return false }
            }
            let key = RenderedNotice(ref: ref, kind: kind, subject: subject, tab: kind.isInvite ? nil : scene.tab)
            return scene.renderedNotices.values.contains { $0.contains(key) }
        }
    }

    private static func remember(_ eid: String, in list: inout [String]) {
        if list.count >= 128 { list.removeFirst() }
        list.append(eid)
    }

    func notice(_ notice: MobileNotice, on computer: Computer) {
        guard notice.valid, !scenes.isEmpty, computer.kind == .paired, let source = computer.voiceSource,
              let entry = vault.records[computer.id], enabled(entry), paired(entry),
              !handled.contains(notice.eid), acknowledging.insert(notice.eid).inserted else { return }
        let ref = ChatRef(computerID: computer.id, conversationID: notice.conversationId)
        Task {
            defer { acknowledging.remove(notice.eid) }
            let until = ContinuousClock.now.advanced(by: .milliseconds(notice.kind.isInvite ? 120 : 300))
            while !scenes.isEmpty, ContinuousClock.now < until, computer.voiceSource == source,
                  vault.record(link: entry.context.link) != nil, let client = computer.client {
                if rendered(ref, notice.kind, notice.subjectId) {
                    Self.remember(notice.eid, in: &handled)
                    try? await client.mobileNoticeSeen(notice)
                    system.clear(entry.context.link, notice.eid)
                    return
                }
                try? await Task.sleep(for: .milliseconds(16))
            }
        }
    }

    func shouldPresent(_ envelope: PushEnvelope) -> Bool {
        guard system.unlocked(), case .event(let eid, _) = envelope.content,
              !handled.contains(eid), !presented.contains(eid),
              let entry = vault.record(link: envelope.link), enabled(entry), paired(entry),
              let key = entry.key, let route = envelope.open(context: entry.context, key: key) else { return false }
        Self.remember(eid, in: &presented)
        let ref = ChatRef(computerID: entry.context.macPin, conversationID: route.conversationId)
        return !rendered(ref, route.kind, route.subjectId)
    }

    /// Keep only the most recent navigation, sealed, until protected data and a scene are available.
    func tap(_ envelope: PushEnvelope?) {
        if let envelope {
            guard case .event(let eid, _) = envelope.content, !handled.contains(eid), pending != envelope else { return }
        }
        cancel()
        pending = envelope
        neutral = envelope == nil
        resume()
    }

    func cancel() {
        suspend()
        pending = nil
        neutral = false
    }

    func suspend() {
        generation += 1
        navigation?.cancel()
        deadline?.cancel()
        navigation = nil
        deadline = nil
        owner?.notificationProgress = nil
        owner = nil
    }

    func retry() { suspend(); resume() }

    func resume() {
        guard pending != nil || neutral, owner == nil, system.unlocked(),
              let scene = scenes.last(where: { !$0.hasModal }) ?? scenes.last else { return }
        do { try vault.load() }
        catch PushVault.Failure.locked { return }
        catch { neutral = true; pending = nil }
        owner = scene
        let ticket = generation
        navigation = Task {
            guard !Task.isCancelled else { return }
            // Never dismiss a document editor, pairing wizard, call mixer or a new chat.
            guard await available(scene, ticket) else { return }
            guard let envelope = pending, case let .event(eid, _) = envelope.content,
                  let entry = vault.record(link: envelope.link), enabled(entry), let key = entry.key,
                  let route = envelope.open(context: entry.context, key: key) else {
                unavailable(scene)
                return
            }
            if !handled.contains(eid) { Self.remember(eid, in: &handled) }
            scene.notificationProgress = .connecting
            deadline = Task {
                do { try await Task.sleep(for: timeout) } catch { return }
                guard generation == ticket else { return }
                navigation?.cancel()
                scene.notificationProgress = .retry
            }
            let pin = entry.context.macPin
            if route.kind.isInvite { calls.limitInvite(on: pin, to: route) }
            do {
                let target = try await hub.prepareForNotification(macPin: pin, registration: entry)
                try Task.checkCancellation()
                deadline?.cancel()
                let source = target.voiceSource
                guard await available(scene, ticket) else { return }
                guard let current = vault.record(link: envelope.link), enabled(current), paired(current),
                      source != nil, target.voiceSource == source, route.valid(at: PushWire.now),
                      let chat = target.conversation(route.conversationId), chat.botDeletedAt == nil,
                      route.kind != .botRing || chat.bot != nil,
                      route.kind != .botMessage || chat.isBotLike else { unavailable(scene); return }
                let ref = ChatRef(computerID: pin, conversationID: chat.id)
                let session = hub.sessions.session(for: ref)
                session.warm(on: target, chat: chat)
                session.timeline.refreshForWake()
                scene.openNotification(ref, bot: chat.isBotLike, route: route, approvals: target.approvals)
                if route.canInvite(at: PushWire.now) {
                    calls.refreshInvite(on: pin, notification: route)
                }
                system.clear(envelope.link, eid)
                cancel()
            } catch {
                guard generation == ticket, !Task.isCancelled else { return }
                deadline?.cancel()
                switch error {
                case ComputerHub.WakeFailure.locked: suspend()
                case ComputerHub.WakeFailure.unpaired, MobilePushFailure.disabled, MobilePushFailure.forbidden:
                    if await available(scene, ticket) { unavailable(scene) }
                default: scene.notificationProgress = .retry
                }
            }
        }
    }

    private func available(_ scene: AppRouter, _ ticket: Int) async -> Bool {
        while scene.hasModal, generation == ticket, !Task.isCancelled {
            try? await Task.sleep(for: .milliseconds(150))
        }
        return generation == ticket && !Task.isCancelled && system.unlocked() && owner === scene
    }

    private func unavailable(_ scene: AppRouter) {
        cancel()
        scene.closePanoramica(animated: false)
        scene.showingDrawer = false
        scene.notificationUnavailable = true
        scene.showingComputers = true
    }
}

extension AppRouter {
    var hasModal: Bool {
        newChat != nil || showingComputers || showingNotes || showingBotPicker || window?.isHidden == true ||
            window?.rootViewController?.presentedViewController != nil
    }

    func isShowing(_ ref: ChatRef) -> Bool {
        activeChatRef == ref && !panoramicaMounted && !showingDrawer && !hasModal && hiddenTabBarCount == 0
    }

    func openNotification(_ ref: ChatRef, bot: Bool, route: MobilePushRoute, approvals: [Approval]) {
        closePanoramica(animated: false)
        showingDrawer = false
        if bot {
            open(ref, bot: true)
        } else {
            tab = .home
            homePath = NavigationPath([ref])
        }
        highlightedApproval = nil
        if route.kind == .approval || route.kind == .question,
           let approval = approvals.first(where: { $0.conversationID == ref.conversationID && $0.id == route.subjectId }),
           approval.isPermission == (route.kind == .approval) {
            highlightedApproval = RenderedNotice(ref: ref, kind: route.kind, subject: approval.id, tab: tab)
        }
    }
}

/// A LazyVStack may instantiate rows well outside the viewport. Only report rows
/// that SwiftUI actually found inside the scroll viewport, including live updates.
struct NoticeVisibility: ViewModifier {
    @Environment(AppRouter.self) private var router
    let outcomes: [RenderedNotice]
    @State private var visible = false
    @State private var id = UUID()

    func body(content: Content) -> some View {
        content
            .onScrollVisibilityChange(threshold: 0.1) { shown in
                visible = shown
                router.renderedNotices[id] = shown ? outcomes : nil
            }
            .onChange(of: outcomes) { _, value in
                if visible { router.renderedNotices[id] = value }
            }
            .onDisappear { visible = false; router.renderedNotices[id] = nil }
    }
}
