import Foundation
import SwiftUI
import Testing
@testable import Cadrega

/// The router's side of the dock's lift, the deck's one-frame hand-off to a chat, and the Bot
/// tab's pushes: what `RootView` and `ConversationScreen` draw from.
@Suite("Gesture hand-off", .serialized)
@MainActor
struct GestureHandoffTests {
    private let bot = ChatRef(computerID: "mac", conversationID: "bot")
    private let screen = CGSize(width: 402, height: 874)

    /// The router keeps the Bot picked last in the defaults: a test leaves them as it found them.
    private func keepingStoredBot(_ body: () throws -> Void) rethrows {
        let key = "bots.active"
        let stored = UserDefaults.standard.data(forKey: key)
        defer {
            if let stored { UserDefaults.standard.set(stored, forKey: key) } else { UserDefaults.standard.removeObject(forKey: key) }
        }
        try body()
    }

    private func settled(
        _ transition: PanoramicaTransitionController, in phase: PanoramicaTransitionController.Phase
    ) async throws {
        let deadline = ContinuousClock.now + .seconds(2)
        while transition.phase != phase && ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(16))
        }
        #expect(transition.phase == phase)
    }

    private func up(_ points: CGFloat) -> CGSize { CGSize(width: 0, height: -points) }

    // MARK: The Bot tab

    @Test func openingABotPushesItsChatOverTheListOfBots() {
        keepingStoredBot {
            let router = AppRouter()
            router.showingDrawer = true
            router.open(bot, bot: true)
            #expect(router.tab == .bots)
            #expect(router.activeBot == bot)
            #expect(router.botsPath.count == 1)
            #expect(!router.atRoot)
            #expect(!router.showingDrawer)

            // Asked again, the same Bot is still one chat over the list.
            router.open(bot, bot: true)
            #expect(router.botsPath.count == 1)

            // Back, or the tab's own icon: the list, with that Bot still marked on it.
            router.popToRoot(.bots)
            #expect(router.botsPath.isEmpty)
            #expect(router.atRoot)
            #expect(router.activeBot == bot)

            // Another Bot from another tab replaces the chat, it does not stack on it.
            let other = ChatRef(computerID: "mac", conversationID: "other")
            router.open(bot, bot: true)
            router.go(.home)
            router.open(other, bot: true)
            #expect(router.tab == .bots)
            #expect(router.botsPath == NavigationPath([other]))
            #expect(router.activeBot == other)
        }
    }

    @Test func aChatThatIsNotABotStaysOffTheBotTab() {
        let router = AppRouter()
        let chat = ChatRef(computerID: "mac", conversationID: "chat")
        router.go(.bots)
        router.open(chat)
        #expect(router.tab == .home)
        #expect(router.homePath == NavigationPath([chat]))
        #expect(router.botsPath.isEmpty)
    }

    @Test func notesWriteToABotOnlyInsideItsChat() throws {
        try keepingStoredBot {
            let hub = ComputerHub.preview()
            let router = AppRouter()
            let computer = try #require(hub.defaultComputer)
            let chat = try #require(computer.conversations.first { $0.bot?.name.isEmpty == false })
            let ref = ChatRef(computerID: computer.id, conversationID: chat.id)

            // The list of Bots, with a Bot picked earlier: no chat is in front, so a note goes to
            // a new chat on Home.
            router.go(.bots)
            router.activeBot = ref
            let onList = try #require(router.activeComposerTarget(in: hub))
            #expect(onList.composer === hub.homeComposer)
            #expect(onList.switchesToHome)

            // Inside the Bot's chat (its screen names itself the chat in front): its composer.
            router.open(ref, bot: true)
            router.chatByTab[.bots] = ref
            let inChat = try #require(router.activeComposerTarget(in: hub))
            #expect(inChat.composer === hub.sessions.session(for: ref).composer)
            #expect(!inChat.switchesToHome)
            #expect(inChat.label == chat.bot?.name)

            // Back on the list.
            router.popToRoot(.bots)
            router.chatByTab[.bots] = nil
            let back = try #require(router.activeComposerTarget(in: hub))
            #expect(back.composer === hub.homeComposer)
            #expect(back.switchesToHome)
        }
    }

    // MARK: A card of the deck into its chat

    @Test func aBotEnteredFromTheDeckIsSeatedOverTheListAndTheDeckLeavesInOneFrame() {
        keepingStoredBot {
            let router = AppRouter()
            let transition = router.panoramicaTransition
            router.openPanoramica()
            #expect(router.showingPanoramica)
            #expect(router.panoramicaMounted)

            // The deck's order: the expansion begins, then the destination is seated.
            transition.beginExpansion(to: bot)
            router.prepareChatUnderPanoramica(bot, bot: true)
            #expect(router.isEnteringPanoramicaChat)
            #expect(router.tab == .bots)
            #expect(router.activeBot == bot)
            #expect(router.botsPath.count == 1)
            // Still Panoramica while the card grows; under it the chat is full size and the dock
            // is on its way back.
            #expect(router.showingPanoramica)
            #expect(transition.rootScale == 1 && transition.rootOffset == .zero)
            #expect(transition.dockHideProgress == 0)

            router.finishPanoramicaEntryAtomically()
            #expect(transition.phase == .closed)
            #expect(!router.showingPanoramica)
            #expect(!router.panoramicaMounted)
            #expect(!router.isEnteringPanoramicaChat)
            #expect(router.botsPath.count == 1)
            #expect(!router.atRoot)
        }
    }

    @Test func enteringTheBotAlreadyInFrontKeepsItsStack() {
        keepingStoredBot {
            let router = AppRouter()
            router.tab = .bots
            router.botsPath.append(bot)
            router.botsPath.append(HubRoute.settings)
            router.chatByTab = [.bots: bot]

            router.openPanoramica()
            #expect(router.panoramicaInitialChat == bot)
            router.prepareChatUnderPanoramica(bot, bot: true)
            #expect(router.isEnteringPanoramicaChat)
            #expect(router.botsPath.count == 2)
            router.finishPanoramicaEntryAtomically()
            #expect(router.botsPath.count == 2)
        }
    }

    @Test func closingWithoutAnimationDropsTheDeckAtOnce() {
        let router = AppRouter()
        let transition = router.panoramicaTransition
        router.openPanoramica()
        router.closePanoramica(animated: false)
        #expect(transition.phase == .closed)
        #expect(!router.showingPanoramica && !router.panoramicaMounted)
        #expect(transition.liftProgress == 0 && transition.rootCornerRadius == 0)

        // A card already growing into its chat cannot spring back to the deck: closing ends it
        // where it is going, on the chat.
        let chat = ChatRef(computerID: "mac", conversationID: "chat")
        router.openPanoramica()
        transition.beginExpansion(to: chat)
        router.prepareChatUnderPanoramica(chat)
        router.closePanoramica()
        #expect(transition.phase == .closed)
        #expect(!router.isEnteringPanoramicaChat)
        #expect(router.homePath == NavigationPath([chat]))

        // Closed already: nothing to do, and nothing left over.
        router.closePanoramica()
        router.closePanoramica(animated: false)
        #expect(transition.phase == .closed)
    }

    // MARK: The lift from the dock

    @Test func aLiftPastTheThresholdSettlesIntoTheOpenDeck() async throws {
        let router = AppRouter()
        let transition = router.panoramicaTransition
        let visible = ChatRef(computerID: "mac", conversationID: "visible")
        router.chatByTab = [.home: visible]

        #expect(router.beginPanoramicaLift())
        // The deck mounts behind the root, on the chat in front; Panoramica is not open yet.
        #expect(transition.phase == .lifting)
        #expect(router.panoramicaMounted)
        #expect(!router.showingPanoramica)
        #expect(router.panoramicaInitialChat == visible)
        // One lift at a time.
        #expect(!router.beginPanoramicaLift())

        // The root and the dock follow the finger, one way only.
        var hidden: CGFloat = 0
        var scale: CGFloat = 1
        for distance: CGFloat in [10, 40, 80, 120, 200, 320] {
            router.updatePanoramicaLift(translation: up(distance), containerSize: screen)
            #expect(transition.dockHideProgress >= hidden)
            #expect(transition.rootScale <= scale)
            hidden = transition.dockHideProgress
            scale = transition.rootScale
        }
        #expect(hidden == 1)
        #expect(Double(scale) == PanoramicaVerticalLayout.focusScale)
        #expect(!router.showingPanoramica)

        #expect(router.endPanoramicaLift(translation: up(120), velocity: .zero, containerSize: screen))
        #expect(router.showingPanoramica)
        try await settled(transition, in: .open)
        #expect(router.showingPanoramica)
        #expect(transition.dockHideProgress == 1)
        #expect(Double(transition.rootCornerRadius) == PanoramicaLiftCurve.cornerRadiusAtRest)

        // The dock's icon, from the open deck: the screen beneath grows back and the deck leaves.
        router.closePanoramica()
        #expect(transition.phase == .dismissing)
        #expect(!router.showingPanoramica)
        #expect(router.panoramicaMounted)
        try await settled(transition, in: .closed)
        #expect(!router.panoramicaMounted)
        #expect(transition.rootScale == 1 && transition.rootOffset == .zero)
        #expect(transition.rootCornerRadius == 0 && transition.dockHideProgress == 0)
    }

    @Test func aLiftLetGoEarlySpringsBackAndNothingElseChanges() async throws {
        let router = AppRouter()
        let transition = router.panoramicaTransition
        router.tab = .hub
        router.hubPath.append(HubRoute.projects)

        #expect(router.beginPanoramicaLift())
        router.updatePanoramicaLift(translation: up(40), containerSize: screen)
        #expect(!router.endPanoramicaLift(translation: up(40), velocity: .zero, containerSize: screen))
        #expect(transition.phase == .dismissing)
        #expect(!router.showingPanoramica)
        try await settled(transition, in: .closed)
        #expect(!router.panoramicaMounted)
        #expect(transition.rootScale == 1 && transition.rootOffset == .zero && transition.dockHideProgress == 0)
        #expect(router.tab == .hub)
        #expect(router.hubPath.count == 1)
        #expect(!router.isEnteringPanoramicaChat)

        // A short flick upward commits where the same distance held still does not.
        #expect(router.beginPanoramicaLift())
        #expect(router.endPanoramicaLift(translation: up(30), velocity: CGPoint(x: 0, y: -900), containerSize: screen))
        #expect(router.showingPanoramica)
        try await settled(transition, in: .open)
        router.closePanoramica(animated: false)

        // A touch the system takes away never ends: its lift goes back by itself.
        #expect(router.beginPanoramicaLift())
        router.updatePanoramicaLift(translation: up(150), containerSize: screen)
        router.cancelPanoramicaLift()
        #expect(transition.phase == .dismissing)
        #expect(!router.showingPanoramica)
        try await settled(transition, in: .closed)
    }

    @Test func aLiftDoesNotStartUnderTheDrawerNotesOrAnOpenDeck() async throws {
        let router = AppRouter()
        let transition = router.panoramicaTransition

        router.showingDrawer = true
        #expect(!router.beginPanoramicaLift())
        router.showingDrawer = false

        router.openNotes()
        #expect(!router.beginPanoramicaLift())
        router.closeNotes()
        #expect(transition.phase == .closed)
        #expect(!router.panoramicaMounted)

        // The icon's tap is the same motion by itself; while it runs, and once open, no lift.
        router.openPanoramica()
        #expect(router.showingPanoramica)
        #expect(!router.beginPanoramicaLift())
        try await settled(transition, in: .open)
        #expect(!router.beginPanoramicaLift())
        // A late cancel from a touch that no longer owns anything leaves the open deck alone.
        router.cancelPanoramicaLift()
        #expect(transition.phase == .open)

        // On its way out it can be called back: the same deck, not a second one.
        router.closePanoramica()
        #expect(transition.phase == .dismissing)
        router.openPanoramica()
        #expect(router.showingPanoramica)
        try await settled(transition, in: .open)
        router.closePanoramica(animated: false)
        #expect(!router.panoramicaMounted)
    }
}
