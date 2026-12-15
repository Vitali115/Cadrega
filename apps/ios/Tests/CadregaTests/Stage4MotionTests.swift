import CoreGraphics
import Foundation
import Testing
@testable import Cadrega

/// Stage 4 of the polish: Home's clean middle, the sidebar's three ways, the Macs in the top pill,
/// the effort overlay over the keyboard, a message held, answered and let go, and what goes to
/// the core for a reaction and an answer.
@Suite("Stage 4 motion")
struct Stage4MotionTests {
    // MARK: Home

    @Test func homeOffersThreeChatLists() {
        #expect(HomeCanvas.lists == [.projects, .activity, .later])
    }

    // MARK: Sidebar

    @Test func sidebarHasTheTabBarsThreeWaysInOrder() {
        #expect(SidebarNav.allCases == [.home, .bots, .artifacts])
        #expect(SidebarNav.allCases.map(\.title) == ["Home", "Bot", "Artefatti"])
    }

    @MainActor @Test func sidebarWaysLeadToTheirTabsAtTheirFirstScreen() {
        let router = AppRouter()
        router.showingDrawer = true
        router.hubPath.append(HubRoute.projects)
        router.go(.artifacts)
        #expect(router.tab == .hub)
        #expect(router.hubPath.isEmpty)
        #expect(!router.showingDrawer)
        #expect(router.atRoot)
        router.go(.bots)
        #expect(router.tab == .bots)
        router.go(.home)
        #expect(router.tab == .home)
        router.homePath.append(HubRoute.settings)
        #expect(!router.atRoot)
    }

    // MARK: The Macs in the top pill

    @Test func deviceStatusFollowsTheLinkAndTheRoad() {
        #expect(DeviceStatus(link: .online) == .online)
        #expect(DeviceStatus(link: .connecting) == .connecting)
        #expect(DeviceStatus(link: .offline("via")) == .offline)
        #expect(DeviceStatus(link: .online, reach: .invalidKey) == .refused)
        #expect(DeviceStatus(link: .offline("via"), reach: .connecting) == .connecting)
    }

    @Test func onlyThePickedMacKeepsItsName() {
        let pro = DeviceSegment(id: "a", name: "MacBook Pro di Alex", symbol: "laptopcomputer", status: .online)
        let mini = DeviceSegment(id: "b", name: "Mac mini", symbol: "macmini", status: .connecting)
        let studio = DeviceSegment(id: "c", name: "Mac Studio", symbol: "macstudio", status: .offline)

        let one = DevicePill.segments([pro], selectedID: "a")
        #expect(one.map(\.named) == [true])

        let two = DevicePill.segments([pro, mini], selectedID: "b")
        #expect(two.map(\.named) == [false, true])
        #expect(two.map(\.selected) == [false, true])
        #expect(two[0].name == "MacBook Pro")
        #expect(two.map(\.status) == [.online, .connecting])

        let three = DevicePill.segments([pro, mini, studio], selectedID: "c")
        #expect(three.map(\.named) == [false, false, true])
        #expect(three.map(\.selected) == [false, false, true])
        #expect(Set(three.map(\.status)).count == 3)

        // No pick, or one that is gone: the first Mac.
        #expect(DevicePill.segments([pro, mini], selectedID: nil).map(\.selected) == [true, false])
        #expect(DevicePill.segments([pro, mini], selectedID: "gone").map(\.selected) == [true, false])
        #expect(DevicePill.segments([], selectedID: nil).isEmpty)
    }

    @Test func devicePillReadsAloud() {
        let pro = DeviceSegment(id: "a", name: "MacBook Pro", symbol: "laptopcomputer", status: .online)
        let mini = DeviceSegment(id: "b", name: "Mac mini", symbol: "macmini", status: .offline)
        #expect(DevicePill.summary([]) == "Nessun Mac collegato")
        #expect(DevicePill.summary([pro]) == "MacBook Pro, collegato")
        #expect(DevicePill.summary([pro, mini]) == "1 Mac su 2 collegati")
        #expect(DevicePill.shortName("Alex's MacBook Air") == "MacBook Air")
        #expect(DevicePill.shortName("Mac mini") == "Mac mini")
    }

    // MARK: The effort overlay over the keyboard

    @Test func effortOverlayKeepsTheKeyboardAndFloatsAboveIt() {
        var overlay = EffortOverlayState()
        #expect(!overlay.isOpen)
        overlay.open(keyboardUp: true, adjustable: true)
        #expect(overlay.phase == .slider)
        #expect(overlay.keepsKeyboard)
        overlay.toggleModels()
        #expect(overlay.showsModels)
        overlay.picked()
        #expect(overlay.phase == .slider)
        overlay.toggleModels()
        overlay.toggleModels()
        #expect(overlay.phase == .slider)
        overlay.close()
        #expect(!overlay.isOpen)
        // Closed, the model's name opens nothing.
        overlay.toggleModels()
        #expect(overlay.phase == .closed)

        // A model with one effort opens on the models; with the keyboard down, nothing is kept.
        overlay.open(keyboardUp: false, adjustable: false)
        #expect(overlay.showsModels)
        #expect(!overlay.keepsKeyboard)
    }

    @Test func effortSliderStandsJustAboveTheKeyboardOrWhereTheComposerRests() {
        #expect(EffortOverlayState.bottomInset(keyboardHeight: 336, restingInset: 344) == 348)
        #expect(EffortOverlayState.bottomInset(keyboardHeight: 0, restingInset: 96) == 96)
        #expect(EffortOverlayState.bottomInset(keyboardHeight: 0, restingInset: 0) == 12)
        // The models' list takes what is left, within its bounds.
        #expect(EffortOverlayState.modelsHeight(screenHeight: 874, topInset: 62, bottomInset: 348) == 268)
        #expect(EffortOverlayState.modelsHeight(screenHeight: 874, topInset: 62, bottomInset: 96) == 380)
        #expect(EffortOverlayState.modelsHeight(screenHeight: 568, topInset: 20, bottomInset: 300) == 140)
    }

    // MARK: A message held, answered, let go

    @Test func aHeldMessageLiftsAndGoesBack() {
        var focus = ReplyFocus()
        #expect(focus.itemID == nil)
        #expect(focus.blur == 0)
        focus.hold("m1")
        #expect(focus.isFocused)
        #expect(focus.isLifted("m1"))
        #expect(!focus.isLifted("m2"))
        #expect(focus.blur > 0)
        #expect(focus.replyTo == nil)
        #expect(!focus.showsCancel)
        // Another hold while one is lifted does nothing.
        focus.hold("m2")
        #expect(focus.itemID == "m1")
        focus.release()
        #expect(focus.phase == .returning("m1"))
        #expect(focus.blur == 0)
        #expect(focus.isLifted("m1"))
        focus.settle()
        #expect(focus.phase == .idle)
    }

    @Test func rispondiDocksTheMessageAndTheCrossSendsItBack() {
        var focus = ReplyFocus()
        // Nothing held: nothing to answer.
        focus.reply()
        #expect(focus.phase == .idle)
        focus.hold("m1")
        let held = focus.blur
        focus.reply()
        #expect(focus.isReplying)
        #expect(focus.replyTo == "m1")
        #expect(focus.placeholder == "Rispondi")
        #expect(focus.showsCancel)
        #expect(focus.blur > held)
        // A touch outside is for a held message, not for an answer in the making.
        focus.release()
        #expect(focus.isReplying)
        focus.cancel()
        #expect(focus.phase == .returning("m1"))
        #expect(focus.replyTo == nil)
        #expect(focus.placeholder == nil)
        #expect(!focus.showsCancel)
        focus.settle()
        #expect(focus.phase == .idle)
        #expect(focus.itemID == nil)
    }

    @Test func theDockedMessageStandsABreathAboveTheComposer() {
        #expect(ReplyFocus.dockedY(messageHeight: 44, composerTop: 470, gap: 4) == 422)
        #expect(ReplyFocus.dockedY(messageHeight: 120, composerTop: 760) == 632)
    }

    @Test func reactionsAndActionsStayOnTheScreen() {
        // Room on both sides: the message stays where it is.
        let middle = ReplyFocus.placement(message: CGRect(x: 16, y: 300, width: 370, height: 60), top: 100, bottom: 760)
        #expect(middle.shift == 0)
        #expect(middle.pillY == 246)
        #expect(middle.menuY == 368)
        // Near the composer: everything moves up so that the actions fit.
        let low = ReplyFocus.placement(message: CGRect(x: 16, y: 640, width: 370, height: 60), top: 100, bottom: 760)
        #expect(low.shift == -96)
        #expect(low.menuY == 612)
        // Under the top bar: everything moves down so that the reactions fit.
        let high = ReplyFocus.placement(message: CGRect(x: 16, y: 110, width: 370, height: 60), top: 100, bottom: 760)
        #expect(high.pillY == 100)
        #expect(high.shift == 44)
    }

    // MARK: Reactions and answers

    @Test func reactionsGroupAndToggle() {
        #expect(MessageReactions.quick == ["❤️", "👍", "👎", "😂", "‼️", "✅"])
        let json: JSONValue = [["emoji": "❤️", "by": "person", "at": 1], ["emoji": "👍", "by": "bot-1", "at": 2], ["emoji": "👍", "by": "person", "at": 3], ["by": "x"]]
        let parsed = MessageReactions.parse(json)
        #expect(parsed.count == 3)
        let groups = MessageReactions.groups(parsed)
        #expect(groups.map(\.emoji) == ["❤️", "👍"])
        #expect(groups.map(\.count) == [1, 2])
        #expect(groups.map(\.mine) == [true, true])

        let off = MessageReactions.toggled(parsed, emoji: "❤️")
        #expect(!off.on)
        #expect(MessageReactions.groups(off.reactions).map(\.emoji) == ["👍"])
        let on = MessageReactions.toggled(parsed, emoji: "✅")
        #expect(on.on)
        #expect(on.reactions.last == MessageReaction(emoji: "✅", by: "person"))
        #expect(MessageReactions.parse(MessageReactions.json(on.reactions, at: 9)) == on.reactions)
        #expect(MessageReactions.parse(nil).isEmpty)
    }

    @Test func aReactionAndAnAnswerGoToTheCoreAsItsContractsSay() {
        let react = CoreClient.reactParams(conversationID: "c1", itemID: "i1", emoji: "👍", on: true)
        #expect(react["conversationId"]?.string == "c1")
        #expect(react["itemId"]?.string == "i1")
        #expect(react["emoji"]?.string == "👍")
        #expect(react["on"] == .bool(true))

        let answer = CoreClient.runStartParams(conversationID: "c1", text: "Sì", attachments: [], selection: nil, replyTo: "i1")
        #expect(answer["replyTo"]?.string == "i1")
        #expect(answer["text"]?.string == "Sì")
        let plain = CoreClient.runStartParams(conversationID: "c1", text: "Sì", attachments: [], selection: nil, replyTo: nil)
        #expect(plain["replyTo"] == nil)
    }

    @Test func aRecordCarriesWhatItAnswersAndItsReactions() throws {
        let item = try JSONValue.object([
            "id": "i2", "conversationId": "c1", "kind": "user", "text": "Sì", "status": "completed", "order": 2,
            "replyTo": ["itemId": "i1", "text": "Vuoi darmi un nome?", "author": "bot-1"],
            "reactions": [["emoji": "✅", "by": "person", "at": 5]],
        ]).decode(TimelineItem.self)
        #expect(item.replyTo == ReplyRef(itemId: "i1", text: "Vuoi darmi un nome?", author: "bot-1"))
        #expect(MessageReactions.parse(item.reactions) == [MessageReaction(emoji: "✅", by: "person")])
        // A record without an answer reads as before.
        let plain = try JSONValue.object(["id": "i3", "conversationId": "c1", "kind": "assistant", "text": "Ciao", "status": "completed", "order": 3]).decode(TimelineItem.self)
        #expect(plain.replyTo == nil)
    }

    @MainActor @Test func aReactionShowsAtOnceOnASampleMac() async throws {
        let computers = DemoData.computers()
        let pro = try #require(computers.first)
        let bot = try #require(pro.conversations.first { $0.isBotLike })
        let timeline = ChatTimeline(ref: ChatRef(computerID: pro.id, conversationID: bot.id))
        timeline.start(on: pro)
        let target = try #require(timeline.state.items.last { $0.kind == .assistant })
        func reactions() -> [MessageReaction] {
            MessageReactions.parse(timeline.state.items.first(where: { $0.id == target.id })?.reactions)
        }
        await timeline.react("❤️", to: target.id)
        #expect(MessageReactions.groups(reactions()).map(\.emoji) == ["❤️"])
        await timeline.react("❤️", to: target.id)
        #expect(reactions().isEmpty)
    }

    @MainActor @Test func theComposerAnswersAMessageOnce() async {
        let hub = ComputerHub()
        let pro = DemoData.computers()[0]
        let model = ComposerModel(computerID: pro.id, conversationID: pro.conversations.first?.id)
        #expect(model.replyTo == nil)
        model.replyTo = "i1"
        #expect(model.replyTo == "i1")
        // Without its Mac in the hub nothing is sent, and the answer stays to be sent.
        model.text = "Sì"
        _ = await model.send(in: hub)
        #expect(model.replyTo == "i1")
    }
}
