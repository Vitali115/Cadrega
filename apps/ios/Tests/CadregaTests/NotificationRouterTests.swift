import CryptoKit
import SwiftUI
import Testing
import UserNotifications
@testable import Cadrega

@MainActor
private final class RouteRig {
    let mac: WakeRig
    let phone = PushDevice()
    let scene = AppRouter()
    let router: NotificationRouter
    let registration: PushRegistration
    let savedBot: ChatRef?

    init(state: String = "connected", timeout: Duration = .seconds(4)) async throws {
        mac = try await WakeRig(state: state)
        savedBot = scene.activeBot
        registration = try phone.install(mac.target, visitorPin: mac.bridge.fingerprint)
        router = NotificationRouter(hub: mac.hub, calls: mac.calls, vault: phone.vault, system: phone.system,
                                    environment: .development, topic: phone.topic, timeout: timeout)
        mac.hub.onNotice = { [weak router] computer, notice in router?.notice(notice, on: computer) }
    }

    func close() {
        router.cancel()
        scene.activeBot = savedBot
        mac.calls.scene(scene.sceneID, active: false)
        mac.stop()
        phone.clean()
    }

    func envelope(_ byte: UInt8 = 8, chat: String = "c", kind: MobilePushKind = .approval,
                  subject: String = "a", expired: Bool = false, actionExpired: Bool = false,
                  key: String? = nil) throws -> PushEnvelope {
        let eid = PushWire.encode(Data(repeating: byte, count: 16))
        let c = registration.context
        let now = PushWire.now
        var route: [String: Any] = ["kind": kind.rawValue, "conversationId": chat, "subjectId": subject,
                                    "issuedAtMs": now - 1000, "validUntilMs": expired ? now : now + 60_000]
        if kind.isInvite { route["actionUntilMs"] = actionExpired ? now : now + 30_000 }
        let clear = try JSONSerialization.data(withJSONObject: route)
        let derived = try #require(c.routeKey(key ?? registration.key!))
        let box = try AES.GCM.seal(clear, using: derived, authenticating: c.aad(eid))
        let encoded = try PushWire.encode(#require(box.combined))
        return try #require(PushEnvelope(userInfo: ["c": ["link": c.link, "v": 1, "box": encoded, "eid": eid]],
                                         category: PushEnvelope.openCategory))
    }
}

@Suite("Notification routing")
@MainActor
struct NotificationRouterTests {
    @Test func onlyOpenActionsAndStrictNoticeAreAccepted() {
        #expect(AppDelegate.accepts(action: UNNotificationDefaultActionIdentifier, category: PushEnvelope.verifyCategory))
        #expect(AppDelegate.accepts(action: AppDelegate.openAction, category: PushEnvelope.openCategory))
        #expect(!AppDelegate.accepts(action: "Approve", category: PushEnvelope.openCategory))
        #expect(!AppDelegate.accepts(action: UNNotificationDismissActionIdentifier, category: PushEnvelope.openCategory))
        let frame = #"{"type":"mobile.notice","eid":"paanqKmqq6ytrq-wsbKztA","kind":"approval","conversationId":"c","subjectId":"a","at":1}"#
        #expect(Push.decode(text: frame).kind == "mobile.notice")
        for value in [frame.replacingOccurrences(of: "approval", with: "url"),
                      frame.replacingOccurrences(of: "paan", with: "x"),
                      frame.replacingOccurrences(of: #""at":1"#, with: #""at":1,"extra":1"#)] {
            if case .mobileNotice = Push.decode(text: value) { Issue.record("Accepted an invalid notice") }
        }
    }

    @Test func lockedColdTapWaitsForOneSceneClosesDeckAndPreservesDraftAndPreferredMac() async throws {
        let r = try await RouteRig()
        defer { r.close() }
        let other = AppRouter()
        r.phone.unlocked = false
        r.phone.vault.lock()
        let event = try r.envelope()
        r.router.tap(event)
        r.router.tap(event)
        r.router.scene(other, active: true)
        r.router.scene(r.scene, active: true)
        r.scene.tab = .hub
        r.scene.openPanoramica()
        let session = r.mac.hub.sessions.session(for: r.mac.ref)
        session.composer.text = "Non perdere"
        let preferred = r.mac.hub.preferredComputerID
        #expect(!r.mac.hub.started)
        r.phone.unlocked = true
        r.router.resume()
        try #require(await eventually { r.scene.homePath.count == 1 })
        #expect(!r.scene.panoramicaMounted && r.scene.tab == .home)
        #expect(other.homePath.isEmpty && r.scene.hubPath.isEmpty)
        #expect(r.scene.highlightedApproval?.subject == "a")
        #expect(session.composer.text == "Non perdere" && session.activeHolders == 0)
        #expect(r.mac.hub.preferredComputerID == preferred)
        #expect(await r.mac.bridge.additions.first == r.mac.pin)
        #expect(await eventually { session.timeline.loaded })
        #expect(r.mac.commands("conversation.read").isEmpty)
        r.scene.homePath = NavigationPath()
        r.router.tap(event)
        #expect(!r.router.shouldPresent(event))
        #expect(r.scene.notificationProgress == nil && r.scene.homePath.isEmpty)
        #expect(r.mac.commands("mobile.push.status").count == 1)
    }

    @Test func latestTapWinsAndUnsavedSheetSurvives() async throws {
        let r = try await RouteRig()
        defer { r.close() }
        r.router.scene(r.scene, active: true)
        r.scene.newChat = NewChatRequest(text: "bozza")
        r.router.tap(try r.envelope())
        r.router.tap(try r.envelope(9, chat: "b", kind: .botMessage))
        try await Task.sleep(for: .milliseconds(180))
        #expect(r.scene.newChat?.text == "bozza" && !r.mac.hub.started)
        r.scene.newChat = nil
        try #require(await eventually { r.scene.botsPath.count == 1 })
        #expect(r.scene.activeBot == ChatRef(computerID: r.mac.pin, conversationID: "b"))
        #expect(r.scene.tab == .bots && r.scene.homePath.isEmpty)
        r.router.tap(try r.envelope(10, kind: .question, subject: "resolved"))
        try #require(await eventually { r.scene.homePath.count == 1 })
        #expect(r.scene.highlightedApproval == nil)
    }

    @Test func badKeyExpiredRemovedDeletedAndRemoteRevocationAreNeutral() async throws {
        let r = try await RouteRig()
        defer { r.close() }
        r.router.scene(r.scene, active: true)
        for envelope in [try r.envelope(key: r.mac.pin), try r.envelope(expired: true),
                         try r.envelope(10, chat: "missing"), try r.envelope(11, chat: "d", kind: .botMessage)] {
            r.router.tap(envelope)
            try #require(await eventually { r.scene.showingComputers })
            #expect(r.scene.homePath.isEmpty && r.scene.botsPath.isEmpty)
            r.scene.showingComputers = false
        }
        r.mac.replies.remote.withLock { $0 = #"{"ok":true,"state":"disabled","revision":5}"# }
        r.router.tap(try r.envelope())
        try #require(await eventually { r.scene.showingComputers })
        #expect(r.scene.homePath.isEmpty && r.scene.botsPath.isEmpty)
    }

    @Test func delayedWakeCanBeCancelledAndRetried() async throws {
        let r = try await RouteRig(state: "connecting", timeout: .milliseconds(350))
        defer { r.close() }
        r.router.scene(r.scene, active: true)
        r.router.tap(try r.envelope())
        try #require(await eventually { r.scene.notificationProgress == .connecting })
        r.router.cancel()
        #expect(r.scene.notificationProgress == nil)
        r.router.tap(try r.envelope(2))
        try #require(await eventually { r.scene.notificationProgress == .retry })
        #expect(r.scene.homePath.isEmpty)
        await r.mac.bridge.setState("connected")
        r.router.retry()
        try #require(await eventually { r.scene.homePath.count == 1 })
        #expect(r.mac.commands("mobile.push.status").count == 1)
    }

    @Test func activeSceneAndExactRenderedPanelAreRequiredForACK() async throws {
        let r = try await RouteRig()
        defer { r.close() }
        try await r.mac.start()
        let mac = try #require(r.mac.hub.computer(r.mac.pin))
        let eid = PushWire.encode(Data(repeating: 8, count: 16))
        let notice = MobileNotice(eid: eid, kind: .approval, conversationId: "c", subjectId: "a", at: 1)
        let panel = RenderedNotice(ref: r.mac.ref, kind: .approval, subject: "a", tab: .home)
        let id = UUID()
        r.scene.renderedNotices[id] = [panel]
        r.scene.chatByTab[.home] = r.mac.ref
        r.router.notice(notice, on: mac)
        r.router.scene(r.scene, active: true)
        let event = try r.envelope()
        #expect(!r.router.shouldPresent(event))
        r.scene.tab = .bots
        #expect(r.router.shouldPresent(try r.envelope(9)))
        #expect(!r.router.shouldPresent(try r.envelope(9)))
        r.scene.tab = .home
        r.scene.openPanoramica()
        #expect(r.router.shouldPresent(try r.envelope(10)))
        r.scene.closePanoramica(animated: false)
        r.scene.showingNotes = true
        #expect(r.router.shouldPresent(try r.envelope(11)))
        r.scene.showingNotes = false
        r.scene.chatByTab[.home] = ChatRef(computerID: r.mac.bridge.macs[0].id, conversationID: "c")
        #expect(r.router.shouldPresent(try r.envelope(12)))
        r.scene.chatByTab[.home] = r.mac.ref
        r.scene.renderedNotices[id] = nil
        #expect(r.router.shouldPresent(try r.envelope(13)))
        #expect(r.mac.commands("mobile.notice.seen").isEmpty)
        r.mac.core.push(#"{"type":"mobile.notice","eid":"\#(eid)","kind":"approval","conversationId":"c","subjectId":"a","at":1}"#)
        try await Task.sleep(for: .milliseconds(55))
        #expect(r.mac.commands("mobile.notice.seen").isEmpty)
        r.scene.renderedNotices[id] = [panel]
        try #require(await eventually { r.mac.commands("mobile.notice.seen").count == 1 })
        #expect(r.mac.commands("mobile.notice.seen").first == [
            "method": "mobile.notice.seen", "conversationId": "c", "eid": .string(eid)
        ])
        #expect(r.mac.commands("conversation.read").isEmpty)
    }

    @Test func expiredActionOpensChatOnlyAndLiveCallbackNeverAnswers() async throws {
        let r = try await RouteRig()
        defer { r.close() }
        try await r.mac.start()
        r.mac.calls.scene(r.scene.sceneID, active: true)
        r.router.scene(r.scene, active: true)
        try #require(await eventually { r.mac.commands("mobile.invite.current").count == 2 })
        let before = r.mac.commands("mobile.invite.current").count
        r.router.tap(try r.envelope(kind: .callback, subject: "v", actionExpired: true))
        try #require(await eventually { r.scene.homePath.count == 1 })
        #expect(r.mac.commands("mobile.invite.current").count == before)
        r.mac.replies.invite.withLock {
            $0 = #"{"kind":"callback","conversationId":"c","callId":"v","at":109000,"expiresAt":155000}"#
        }
        // The socket may independently recover the same ring on entering the foreground.
        r.mac.calls.refreshInvite(on: r.mac.pin)
        try #require(await eventually { !r.mac.commands("voice.call.get").isEmpty })
        try await Task.sleep(for: .milliseconds(80))
        #expect(r.mac.calls.incoming == nil)
        r.router.tap(try r.envelope(9, kind: .callback, subject: "v"))
        try #require(await eventually { r.mac.calls.incoming?.invite.callId == "v" })
        #expect(r.mac.calls.current == nil && r.mac.commands("voice.call.answer").isEmpty)
        #expect(r.mac.commands("voice.call.start").isEmpty)
    }
}
