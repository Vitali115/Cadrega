import Foundation
import Testing
@testable import Cadrega

@Suite("Panoramica & Environment")
struct PanoramicaAndEnvironmentTests {
    private func makeChat(
        id: String,
        title: String = "Chat",
        state: String = "completed",
        updatedAt: Double,
        isBot: Bool = false,
        unseen: Bool = false
    ) throws -> Conversation {
        var obj: [String: JSONValue] = [
            "id": .string(id),
            "title": .string(title),
            "cwd": "/tmp/proj",
            "provider": "claude",
            "model": "claude-opus-5-5",
            "state": .string(state),
            "updatedAt": .number(updatedAt),
        ]
        if isBot {
            obj["bot"] = ["name": .string(title), "shape": "hex", "color": "blue"]
        }
        if unseen {
            obj["unseen"] = .bool(true)
            obj["turnEndedAt"] = .number(updatedAt)
        }
        return try JSONValue.object(obj).decode(Conversation.self)
    }

    @MainActor @Test func reopeningVisibleChatKeepsItsNavigationStack() {
        let router = AppRouter()
        let visible = ChatRef(computerID: "mac", conversationID: "visible")
        let hidden = ChatRef(computerID: "mac", conversationID: "hidden")
        router.tab = .hub
        router.hubPath.append(HubRoute.projects)
        router.hubPath.append(visible)
        router.chatByTab = [.home: hidden, .hub: visible]

        router.openPanoramica()
        #expect(router.panoramicaInitialChat == visible)
        router.prepareChatUnderPanoramica(visible)
        #expect(router.tab == .hub)
        #expect(router.hubPath.count == 2)
        #expect(router.showingPanoramica)
        router.closePanoramica()
        #expect(!router.showingPanoramica)
    }

    @Test("PanoramicaFeed returns active chats only (attention -> running -> done) and skips cold chats and idle bots")
    func feedReturnsActiveOnlyAndSkipsColdAndIdleBots() throws {
        let now: Double = 10_000_000
        let chats = try [
            makeChat(id: "cold-old", title: "Old cold", state: "completed", updatedAt: now - 900_000),
            makeChat(id: "run-1", title: "Running", state: "running", updatedAt: now - 120_000),
            makeChat(id: "ask-1", title: "Needs input", state: "approval", updatedAt: now - 60_000),
            makeChat(id: "done-unseen", title: "Just finished", state: "completed", updatedAt: now - 30_000, unseen: true),
            makeChat(id: "bot-idle", title: "Idle Bot", state: "completed", updatedAt: now - 10_000, isBot: true),
            makeChat(id: "bot-run", title: "Active Bot", state: "running", updatedAt: now - 50_000, isBot: true),
        ]
        let source = ComputerChats(
            computerID: "mac",
            computerName: "Mac",
            conversations: chats,
            sidebar: SidebarState(),
            approvals: []
        )

        let feed = PanoramicaFeed.ordered([source])
        #expect(feed.map(\.entry.conversation.id) == ["ask-1", "bot-run", "run-1", "done-unseen"])
        #expect(feed.map(\.bucket) == [.attention, .running, .running, .done])

        // A chat pinned while Panoramica is open stays in place even after becoming inactive.
        let kept = PanoramicaFeed.ordered([source], keeping: ["mac/cold-old"])
        #expect(kept.map(\.entry.conversation.id) == ["ask-1", "bot-run", "run-1", "done-unseen", "cold-old"])
    }

    @Test("PanoramicaCards separates Chat, Riepilogo, Agenti, and direct live-only swipe cards")
    func cardsOrderAndLiveFilter() throws {
        // 1. Plain active chat -> Chat + Riepilogo only.
        let plain = PanoramicaCards.build(executions: [], orchestra: nil, browserCards: [])
        #expect(plain.map(\.id) == ["chat", "summary"])

        // 2. Chat with finished agents only -> Chat + Riepilogo + Agenti (no extra swipe cards).
        let finishedOnly: [ExecutionSummary] = try [
            JSONValue.object([
                "id": "ag-done", "conversationId": "c1", "kind": "agent", "name": "DoneAgent",
                "status": "completed", "startSeq": 1, "startedAt": 1000,
            ]).decode(ExecutionSummary.self),
        ]
        let withFinished = PanoramicaCards.build(executions: finishedOnly, orchestra: nil, browserCards: [])
        #expect(withFinished.map(\.id) == ["chat", "summary", "agents"])

        // 3. Chat with live + finished agents + browser -> Chat, Riepilogo, Agenti, then ONLY live cards.
        let mixed: [ExecutionSummary] = try [
            JSONValue.object([
                "id": "ag-live", "conversationId": "c1", "kind": "agent", "name": "Scanner",
                "status": "running", "startSeq": 1, "startedAt": 1000,
            ]).decode(ExecutionSummary.self),
            JSONValue.object([
                "id": "ag-done", "conversationId": "c1", "kind": "agent", "name": "OldScanner",
                "status": "completed", "startSeq": 2, "startedAt": 900,
            ]).decode(ExecutionSummary.self),
            JSONValue.object([
                "id": "proc-1", "conversationId": "c1", "kind": "background-command", "name": "xcodebuild",
                "status": "running", "startSeq": 3, "background": true,
            ]).decode(ExecutionSummary.self),
            JSONValue.object([
                "id": "orch-live", "conversationId": "c1", "kind": "agent", "name": "rev",
                "status": "running", "startSeq": 4,
                "chat": ["id": "child-live", "key": "rev", "title": "Review", "role": "Revisione", "state": "running"],
            ]).decode(ExecutionSummary.self),
            JSONValue.object([
                "id": "orch-done", "conversationId": "c1", "kind": "agent", "name": "copy",
                "status": "completed", "startSeq": 5,
                "chat": ["id": "child-done", "key": "copy", "title": "Copy", "role": "Testi", "state": "completed"],
            ]).decode(ExecutionSummary.self),
        ]
        let browser = PipCardEntry(
            pageId: "pg-1",
            pageLife: 1,
            conversationId: "c1",
            title: "Preview",
            url: "http://localhost:5173",
            width: 1280,
            height: 800,
            activeAt: 1000,
            agentWaiting: false,
            loading: false
        )

        let cards = PanoramicaCards.build(executions: mixed, orchestra: nil, browserCards: [browser])
        #expect(cards.map(\.id) == ["chat", "summary", "agents", "orchestra:child-live", "subagent:ag-live", "browser:pg-1"])
    }

    @Test("Overview drafts keep separate composers and Notes targets the selected card after reopening")
    @MainActor
    func overviewDraftsAndNoteTarget() throws {
        let hub = ComputerHub.preview()
        let router = AppRouter()
        let computer = try #require(hub.defaultComputer)
        let first = hub.createPanoramicaDraft(computerID: computer.id, cwd: "/tmp/first")
        first.composer.text = "prima bozza"
        let second = hub.createPanoramicaDraft()
        second.composer.text = "seconda bozza"

        router.panoramicaSlotID = first.slot.id
        router.openPanoramica()
        router.closePanoramica()
        router.openPanoramica()
        router.openNotes()
        let target = try #require(router.activeComposerTarget(in: hub))
        #expect(target.composer === first.composer)
        #expect(!target.switchesToHome)
        #expect(target.composer.cwd == "/tmp/first")
        router.closeNotes()
        #expect(router.showingPanoramica)
        #expect(second.composer.text == "seconda bozza")

        hub.removePanoramicaDraft(second.id)
        #expect(hub.panoramicaDrafts.map(\.id) == [first.id])
        #expect(hub.panoramicaDraft(id: first.id)?.composer.text == "prima bozza")

        let chat = try #require(computer.conversations.first)
        let ref = ChatRef(computerID: computer.id, conversationID: chat.id)
        router.panoramicaSlotID = "\(computer.id)/\(chat.id)"
        router.panoramicaComposerRef = ref
        #expect(router.activeComposerTarget(in: hub)?.composer === hub.sessions.session(for: ref).composer)
    }

    @Test("ChatSessionPool shares the exact same ChatSession per ChatRef and cleans up per computer")
    @MainActor
    func sessionPoolSharesIdentity() {
        let pool = ChatSessionPool(maxWarm: 4)
        let ref = ChatRef(computerID: "mac", conversationID: "c1")
        let s1 = pool.session(for: ref)
        let s2 = pool.session(for: ref)
        #expect(s1 === s2)
        #expect(pool.count == 1)

        pool.forget(computerID: "mac")
        #expect(pool.count == 0)
    }

    @Test("TurnPlan and EnvironmentSnapshot decode and filter live servers/processes")
    func turnPlanAndEnvironmentDecoding() throws {
        let convJSON: JSONValue = [
            "id": "c1", "title": "Test", "cwd": "/tmp/app", "provider": "claude", "model": "opus",
            "state": "running", "updatedAt": 1000,
            "plan": [
                "runId": "r1", "turnId": "t1", "source": "cadrega", "updatedAt": 1000,
                "steps": [
                    ["content": "Read files", "status": "completed"],
                    ["content": "Edit views", "status": "in_progress"],
                    ["content": "Run tests", "status": "pending"],
                ],
            ],
        ]
        let conv = try convJSON.decode(Conversation.self)
        #expect(conv.plan?.steps.count == 3)
        #expect(conv.plan?.isOpen == true)
        #expect(conv.plan?.progressLabel == "2 di 3")

        let envJSON: JSONValue = [
            "resources": [
                ["id": "r1", "conversationId": "c1", "terminalId": "t1", "kind": "terminal", "source": "agent",
                 "title": "Dev server", "command": "pnpm dev", "pid": 100, "status": "running", "startedAt": 10,
                 "ports": [5173], "usage": ["memoryMb": 1536, "cpu": 12.4]],
                ["id": "r2", "conversationId": "c1", "terminalId": "t1", "kind": "server", "source": "agent",
                 "title": "vite", "pid": 101, "status": "running", "startedAt": 11, "ports": [5173]],
                ["id": "r3", "conversationId": "c1", "kind": "terminal", "source": "agent",
                 "title": "Old", "command": "echo hi", "pid": 102, "status": "exited", "startedAt": 5],
            ],
        ]
        let snap = try envJSON.decode(EnvironmentSnapshot.self)
        #expect(snap.liveProcesses.map(\.id) == ["r1"])
        #expect(snap.liveServers.count == 2)
        #expect(snap.liveProcesses.first?.usage?.label == "1.5 GB · 12%")
    }

    @Test("PanoramicaPhysics returns 0 on cancelled half-swipe, ±1 on flick, and clamps edges")
    func panoramicaPhysicsRules() {
        // Cancelled half-swipe (small offset, zero velocity) returns 0
        #expect(PanoramicaPhysics.pageStep(offset: -80, velocity: 0, pageSpan: 700, currentIndex: 1, count: 4) == 0)
        // Past threshold commits +1 (drag up/left) or -1 (drag down/right)
        #expect(PanoramicaPhysics.pageStep(offset: -220, velocity: 0, pageSpan: 700, currentIndex: 1, count: 4) == 1)
        #expect(PanoramicaPhysics.pageStep(offset: 220, velocity: 0, pageSpan: 700, currentIndex: 1, count: 4) == -1)
        // High-velocity flick advances at most 1 slot
        #expect(PanoramicaPhysics.pageStep(offset: -40, velocity: -1800, pageSpan: 700, currentIndex: 1, count: 4) == 1)
        // Edge bounds return 0
        #expect(PanoramicaPhysics.pageStep(offset: 300, velocity: 1200, pageSpan: 700, currentIndex: 0, count: 4) == 0)
        #expect(PanoramicaPhysics.pageStep(offset: -300, velocity: -1200, pageSpan: 700, currentIndex: 3, count: 4) == 0)
        // Rubber band stays strictly inside limit
        #expect(PanoramicaPhysics.rubberBand(200, limit: 64) > 0)
        #expect(PanoramicaPhysics.rubberBand(200, limit: 64) < 64)
        #expect(PanoramicaPhysics.rubberBand(-200, limit: 64) > -64)
    }

    @Test("PanoramicaDeckIndex freezes order mid-drag and reconciles cleanly on unfreeze")
    func panoramicaDeckIndexFreeze() {
        var index = PanoramicaDeckIndex(ids: ["a", "b", "c"])
        index.freeze()
        index.update(["c", "a", "b", "d"])
        #expect(index.ids == ["a", "b", "c"])
        let kept = index.unfreeze(keeping: "b")
        #expect(kept == "b")
        #expect(index.ids == ["c", "a", "b", "d"])
    }

    @Test("ChatSession idempotent holder leases preserve autoMarkRead and DeckMotionGate defers live events")
    @MainActor
    func sessionLeasesAndMotionGate() throws {
        let computer = Computer(id: "demo-macbook-pro", name: "MacBook Pro", kind: .preview)
        let pool = ChatSessionPool(maxWarm: 4)
        let ref = ChatRef(computerID: computer.id, conversationID: "p1")
        let session = pool.session(for: ref)

        // Repeated acquire from same holderID does not double-count
        session.acquire(holderID: "screen-a", on: computer, chat: computer.conversation("p1"), markAsRead: true)
        session.acquire(holderID: "screen-a", on: computer, chat: computer.conversation("p1"), markAsRead: true)
        #expect(session.activeHolders == 1)
        #expect(session.timeline.autoMarkRead == true)

        // Secondary Panoramica preview holder does not wipe out interactive autoMarkRead
        session.acquire(holderID: "pano-preview", on: computer, chat: computer.conversation("p1"), markAsRead: false)
        #expect(session.activeHolders == 2)
        #expect(session.timeline.autoMarkRead == true)

        // Motion gate defers live timeline rows until endInteraction()
        let beforeCount = session.timeline.rows.count
        DeckMotionGate.beginInteraction()
        let evJSON: JSONValue = [
            "seq": 99001,
            "scope": "root",
            "type": "item.start",
            "conversationId": "p1",
            "item": [
                "id": "live-msg-gate",
                "conversationId": "p1",
                "kind": "assistant_message",
                "text": "Deferred during swipe",
                "createdAt": 9999999,
            ],
        ]
        let ev = try evJSON.decode(SavedEvent.self)
        session.timeline.receive([ev])
        #expect(session.timeline.rows.count == beforeCount)

        DeckMotionGate.endInteraction()
        #expect(session.timeline.rows.count == beforeCount + 1)

        session.release(holderID: "screen-a")
        #expect(session.activeHolders == 1)
        #expect(session.timeline.autoMarkRead == false)
        session.release(holderID: "pano-preview")
        #expect(session.activeHolders == 0)
    }

    @Test("PanoramicaFeed includes Bots whose BotPulse reports active work")
    func botPulseActiveInPanoramica() throws {
        let botJSON: JSONValue = [
            "id": "b-pulse", "title": "Segretario", "provider": "claude", "model": "opus",
            "state": "idle", "updatedAt": 5000,
            "bot": ["name": "Segretario", "shape": "blob", "color": "#4f8ef7"],
        ]
        let bot = try botJSON.decode(Conversation.self)
        let pulse = BotPulse(event: nil, doing: "writing", tool: nil, at: 5000)
        let input = ComputerChats(
            computerID: "mac",
            computerName: "Mac",
            conversations: [bot],
            sidebar: SidebarState(),
            approvals: [],
            pulses: ["b-pulse": pulse]
        )
        let ordered = PanoramicaFeed.ordered([input])
        #expect(ordered.map(\.entry.conversation.id) == ["b-pulse"])
        #expect(ordered.first?.bucket == .running)
    }
}

extension PanoramicaAndEnvironmentTests {
    @Test("Shingled cards fit three distinct left edges and slide over the focus from the right")
    func shingleDepthAndLayerOrder() {
        let stage = CGSize(width: 402, height: 874)
        let card = CGSize(width: stage.width * 0.8, height: stage.height * 0.8)
        func layout(_ index: Double) -> PanoramicaShingleLayout.CardTransform {
            PanoramicaShingleLayout.transform(delta: index, stageSize: stage, cardSize: card)
        }
        let center = layout(0)
        #expect(center.scale == PanoramicaVerticalLayout.focusScale)
        #expect(center.offsetX == 0 && center.dimAlpha == 0)
        #expect(center.headerOpacity == 1 && center.opacity == 1)
        var previous = center
        var lastEdge = (stage.width - card.width) / 2
        var previousPeek = lastEdge
        for distance in 1...3 {
            let item = layout(-Double(distance))
            let edge = stage.width * (1 - item.scale) / 2 + item.offsetX
            let peek = lastEdge - edge
            #expect(edge > 0 && peek > 2 && peek < previousPeek)
            #expect(item.offsetX < previous.offsetX && item.scale < previous.scale)
            #expect(item.dimAlpha > previous.dimAlpha && item.dimAlpha <= 0.34)
            #expect(item.zIndex < previous.zIndex)
            #expect(item.headerOpacity == 0 && item.opacity == 1)
            previous = item
            previousPeek = peek
            lastEdge = edge
        }
        #expect(layout(-4).opacity == 0)
        let right = layout(1)
        #expect(right.zIndex > center.zIndex && right.dimAlpha == 0)
        #expect(right.offsetX < card.width && right.offsetX > card.width * 0.85)
        #expect(layout(0.5).offsetX == right.offsetX / 2)
        #expect(layout(0.5).scale > right.scale)
        for i in -30...10 {
            let delta = Double(i) / 10
            #expect(layout(delta).zIndex < layout(delta + 0.01).zIndex)
            #expect(layout(delta).offsetX < layout(delta + 0.01).offsetX)
        }
    }

    @Test("Horizontal momentum projects from the fractional position, including multi-page flicks")
    func momentumTargets() {
        func target(_ index: Double, _ velocity: Double, count: Int = 12) -> Int {
            PanoramicaShingleLayout.targetIndex(current: index, velocityX: velocity, cardSpan: 300, count: count)
        }
        #expect(target(0.48, 0) == 0)
        #expect(target(0.52, 0) == 1)
        #expect(target(1.3, -300) == 2)
        #expect(target(1.3, -3_600) == 7)
        #expect(target(8.7, 3_600) == 3)
        #expect(target(5, 20_000) == 0)
        #expect(target(5, -20_000) == 11)
        #expect(target(2, -3_600, count: 0) == 0)
        #expect(target(2, -3_600, count: 1) == 0)
    }

    @Test("Full-height slots extend behind both safe areas with a constant seam during a drag",
          arguments: [390.0, 667.0, 812.0, 874.0, 956.0, 1194.0])
    func verticalCoverage(height: Double) {
        let stage = CGSize(width: 402, height: height)
        func slot(_ index: Double) -> PanoramicaVerticalLayout.Transform {
            PanoramicaVerticalLayout.transform(deltaY: index, stageSize: stage)
        }
        let center = slot(0)
        let up = slot(-1)
        let down = slot(1)
        #expect(center.scale == 0.8 && center.dimAlpha == 0)
        #expect(up.centerY < 0 && up.centerY + height * up.scale / 2 > 0)
        #expect(down.centerY > height && down.centerY - height * down.scale / 2 < height)
        #expect(down.opacity == 1 && up.opacity == 1)
        #expect(down.dimAlpha > 0 && down.scale < center.scale)
        #expect(slot(0.5).scale > down.scale && slot(0.5).scale < center.scale)
        for frame in 0...10 {
            let progress = Double(frame) / 10
            let outgoing = slot(-progress)
            let incoming = slot(1 - progress)
            let gap = incoming.centerY - outgoing.centerY - (incoming.scale + outgoing.scale) * height / 2
            #expect(gap > 0 && gap < 12.001)
        }
    }

    @Test("The lifted root tracks the finger and lands exactly on the centered full-screen shell")
    func liftCurveGeometry() {
        let size = CGSize(width: 402, height: 874)
        func lift(_ y: Double) -> PanoramicaLiftCurve {
            PanoramicaLiftCurve(translation: CGSize(width: 42, height: y), containerSize: size)
        }
        let start = lift(100)
        #expect(start.progress == 0 && start.scale == 1 && start.cornerRadius == 0)
        #expect(start.offsetX == 0 && start.offsetY == 0)
        #expect(start.backdropOpacity == 0 && start.neighborsReveal == 0 && start.dockHideProgress == 0)
        let middle = lift(-84)
        #expect(middle.progress > 0 && middle.progress < 1)
        #expect(middle.scale < 1 && middle.scale > 0.8)
        #expect(middle.cornerRadius > 0 && middle.cornerRadius < 38)
        #expect(middle.offsetX > 0 && middle.offsetX < 42 && middle.offsetY < 0)
        let end = lift(-5_000)
        let focus = PanoramicaVerticalLayout.transform(deltaY: 0, stageSize: size)
        #expect(end.progress == 1 && end.scale == focus.scale && end.cornerRadius == 38)
        #expect(end.offsetX == 0 && end.offsetY == focus.centerY - size.height / 2)
        #expect(end.backdropOpacity == 1 && end.neighborsReveal == 1 && end.dockHideProgress == 1)
    }

    @Test("Lift commits on distance or on a deliberate upward flick")
    func liftThresholds() {
        func commit(_ y: Double, _ velocity: Double) -> Bool {
            PanoramicaLiftCurve.shouldCommitLift(translationY: y, velocityY: velocity, containerHeight: 874)
        }
        #expect(commit(-84, 0))
        #expect(!commit(-83, 0))
        #expect(commit(-19, -420))
        #expect(!commit(-19, -419))
        #expect(!commit(-18, -1_000))
        #expect(!commit(20, -1_000))
        #expect(!commit(-42, 500))
    }

    @MainActor @Test func transitionContractAndAtomicReset() {
        let controller = PanoramicaTransitionController()
        let size = CGSize(width: 402, height: 874)
        let drag = CGSize(width: 20, height: -90)
        #expect(controller.phase == .closed && controller.rootScale == 1)
        controller.beginInteractiveLift()
        controller.updateInteractiveLift(translation: drag, containerSize: size)
        #expect(controller.phase == .lifting && controller.liftTranslation == drag)
        let projected = PanoramicaLiftCurve(translation: drag, containerSize: size)
        #expect(Double(controller.rootScale) == projected.scale)
        #expect(Double(controller.liftProgress) == projected.progress)
        #expect(controller.endInteractiveLift(translation: drag, velocity: .zero, containerSize: size))
        let ref = ChatRef(computerID: "mac", conversationID: "destination")
        controller.beginExpansion(to: ref)
        #expect(controller.phase == .expandingToChat(ref))
        #expect(controller.backdropOpacity == 1 && controller.rootScale == 1 && controller.rootOffset == .zero)
        #expect(controller.dockHideProgress == 0)
        controller.finishAtomicDismiss()
        #expect(controller.phase == .closed && controller.liftProgress == 0)
        controller.beginInteractiveLift()
        #expect(!controller.endInteractiveLift(translation: .zero, velocity: .zero, containerSize: size))
        #expect(controller.phase == .closed && controller.rootCornerRadius == 0)
    }

    @MainActor @Test func transitionSpringsSettleAndCanReverse() async throws {
        let controller = PanoramicaTransitionController()
        func waitForPhase(_ phase: PanoramicaTransitionController.Phase) async throws {
            let deadline = ContinuousClock.now + .seconds(2)
            while controller.phase != phase && ContinuousClock.now < deadline {
                try await Task.sleep(for: .milliseconds(16))
            }
            #expect(controller.phase == phase)
        }
        controller.openAnimated()
        try await waitForPhase(.open)
        #expect(controller.liftProgress == 1 && controller.neighborsReveal == 1)
        #expect(controller.rootCornerRadius == 38)
        controller.closeAnimated()
        try await waitForPhase(.closed)
        #expect(controller.rootOffset == .zero && controller.dockHideProgress == 0)
        controller.beginInteractiveLift()
        let size = CGSize(width: 402, height: 874)
        let drag = CGSize(width: 30, height: -42)
        let committed = controller.endInteractiveLift(translation: drag, velocity: .zero, containerSize: size)
        #expect(!committed)
        controller.openAnimated()
        try await waitForPhase(.open)
        #expect(controller.liftTranslation == .zero)
        #expect(Double(controller.rootOffset.height) == PanoramicaVerticalLayout.focusOffsetY)
    }
}
