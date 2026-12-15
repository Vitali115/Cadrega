import CoreGraphics
import Foundation
import Testing
@testable import Cadrega

/// Stage 5 of the polish: Home's three lists and the swipe between them, the reminders and
/// the commands of a row's menu, the green dot that leaves the Macs' pill, Home's open composer,
/// Usage as the core tells it and as the sheet writes it, and the line of what works in a chat
/// with the count beside its title.
@Suite("Stage 5 polish")
struct Stage5PolishTests {
    static let now = 1_800_000_000_000.0

    func chat(_ id: String, cwd: String = "/w/app", state: String = "completed", updated: Double = 1_000, _ extra: [String: JSONValue] = [:]) -> Conversation {
        var object: [String: JSONValue] = ["id": .string(id), "title": .string(id), "cwd": .string(cwd), "provider": "codex", "state": .string(state), "updatedAt": .number(updated)]
        for (key, value) in extra { object[key] = value }
        return try! JSONValue.object(object).decode(Conversation.self)
    }

    static var rome: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Europe/Rome")!
        return calendar
    }

    /// A moment in Rome, ms since the epoch.
    static func moment(_ day: Int, _ hour: Int, _ minute: Int = 0, month: Int = 12) -> Double {
        rome.date(from: DateComponents(year: 2026, month: month, day: day, hour: hour, minute: minute))!.timeIntervalSince1970 * 1000
    }

    // MARK: Home's three lists

    @Test func homeHasThreeListsInTheDesktopsOrderAndOpensOnActivity() {
        #expect(HomeList.allCases.map(\.title) == ["Progetti", "Attività", "Per dopo"])
        #expect(HomeList.allCases.map(\.symbol) == ["folder", "bolt.horizontal", "bookmark"])
        #expect(HomeList.initial == .activity)
        #expect(HomeList(stored: nil) == .activity)
        #expect(HomeList(stored: "later") == .later)
        #expect(HomeList(stored: "projects") == .projects)
        #expect(HomeList(stored: "altro") == .activity)
        #expect(HomeList.projects.step(1) == .activity)
        #expect(HomeList.activity.step(1) == .later)
        #expect(HomeList.activity.step(-1) == .projects)
        // No list past the ends.
        #expect(HomeList.later.step(1) == nil)
        #expect(HomeList.projects.step(-1) == nil)
    }

    @Test func onlyALongFlatPullLeftClosesTheDrawer() {
        #expect(SidebarSwipe.closes(dx: -150, dy: 20, width: 400))
        #expect(!SidebarSwipe.closes(dx: -100, dy: 0, width: 400))
        #expect(!SidebarSwipe.closes(dx: -150, dy: 100, width: 400))
        #expect(!SidebarSwipe.closes(dx: -30, dy: 400, width: 400))
        #expect(!SidebarSwipe.closes(dx: 200, dy: 0, width: 400))
    }

    @Test func aPinnedSavedChildOnlyAppearsInsideItsParentsTreeOnHome() {
        let sidebar = SidebarState(pinned: ["child"], later: [LaterEntry(id: "child", at: Self.now)])
        let child = chat("child", ["orchestra": ["parent": "parent", "shown": true]])
        var computer = ComputerChats(computerID: "m", computerName: "Mac",
                                     conversations: [chat("parent", state: "running", ["runId": "r1"]), child], sidebar: sidebar, approvals: [])
        computer.topLevelOnly = true
        let computers = [computer]
        let projects = ChatLists.projects(computers)
        #expect(projects.pinned.isEmpty)
        #expect(projects.groups.flatMap(\.chats).map(\.conversation.id) == ["parent"])
        #expect(SidebarLists.activity(computers).flatMap(\.chats).map(\.conversation.id) == ["parent"])
        #expect(SidebarLists.later(computers, now: Self.now).isEmpty)
        #expect(ChatLists.laterCount(computers, now: Self.now).saved == 0)
    }

    @Test func activityHeadsWithThePinnedAndLaterWithWhatHasCome() {
        let now = Self.now
        let pro = ComputerChats(
            computerID: "pro", computerName: "MacBook Pro",
            conversations: [
                chat("pin", state: "running", updated: 90, ["runId": "r1"]),
                chat("ask", state: "approval", updated: 80, ["runId": "r2"]),
                chat("run", state: "running", updated: 70, ["runId": "r3"]),
                chat("done", updated: 60, ["outcome": 2, "seen": 1, "turnEndedAt": 5]),
                chat("idle", updated: 50, ["outcome": 2, "seen": 2]),
                chat("due", updated: 40, ["outcome": 2, "seen": 2]),
                chat("soon", updated: 30, ["outcome": 2, "seen": 2]),
                chat("kept", updated: 20, ["outcome": 2, "seen": 2]),
            ],
            sidebar: SidebarState(pinned: ["pin"], later: [
                LaterEntry(id: "due", at: now - 9_000, until: now - 1_000), LaterEntry(id: "soon", at: now - 8_000, until: now + 3_600_000), LaterEntry(id: "kept", at: now - 7_000),
            ]),
            approvals: [])

        let activity = SidebarLists.activity([pro])
        #expect(activity.first?.id == "pinned")
        #expect(activity.first?.title == "Fissati")
        #expect(activity.first?.chats.map(\.conversation.id) == ["pin"])
        #expect(activity.dropFirst().map(\.title) == ["Richiede input", "In corso", "Completate"])
        #expect(activity.map(\.amber) == [false, true, false, false])
        #expect(!activity.flatMap(\.chats).contains { $0.conversation.id == "idle" })
        // Inattivo is opt-in only.
        #expect(SidebarLists.activity([pro], includeInactive: true).dropFirst().map(\.title) == ["Richiede input", "In corso", "Completate", "Inattivo"])
        // A pinned chat stands among the pinned alone.
        #expect(!activity.dropFirst().flatMap(\.chats).contains { $0.conversation.id == "pin" })
        #expect(activity[2].chats.map(\.conversation.id) == ["run"])
        // Nothing pinned: no heading for it.
        var plain = pro
        plain.sidebar.pinned = []
        #expect(SidebarLists.activity([plain]).first?.id != "pinned")

        let later = SidebarLists.later([pro], now: now)
        #expect(later.map(\.title) == ["Ora", "In programma", "Salvati"])
        #expect(later.map(\.amber) == [true, false, false])
        #expect(later.map { $0.chats.map(\.conversation.id) } == [["due"], ["soon"], ["kept"]])
        #expect(SidebarLists.later([plain], now: now - 5_000).map(\.title) == ["In programma", "Salvati"])

        // The switch's badge: how many are saved; once one has come, how many have, in amber.
        let count = ChatLists.laterCount([pro], now: now)
        #expect(count.saved == 3 && count.due == 1)
        #expect(SidebarLists.laterBadge(count)?.text == "1")
        #expect(SidebarLists.laterBadge(count)?.amber == true)
        let none = SidebarLists.laterBadge(LaterCount(saved: 2, due: 0, next: nil))
        #expect(none?.text == "2" && none?.amber == false)
        #expect(SidebarLists.laterBadge(LaterCount(saved: 0, due: 0, next: nil)) == nil)

        let entry = ChatLists.entries([pro])[0]
        #expect(SidebarLists.canSaveLater(entry))
        #expect(!SidebarLists.canSaveLater(entry, archived: true))
    }

    // MARK: «Ricordamelo»

    @Test func remindersAreAlwaysAhead() {
        let calendar = Self.rome
        // Wednesday 2 December 2026, ten in the morning.
        let morning = Self.moment(2, 10)
        let choices = ChatLists.reminderChoices(now: morning, calendar: calendar)
        #expect(choices.map(\.id) == ["hour", "tonight", "tomorrow", "week"])
        #expect(choices.map(\.label) == ["Tra 1 ora", "Stasera (18:00)", "Domani mattina (09:00)", "Prossima settimana"])
        #expect(choices.map(\.until) == [morning + 3_600_000, Self.moment(2, 18), Self.moment(3, 9), Self.moment(7, 9)])
        #expect(choices.allSatisfy { $0.until > morning })

        // After six, this evening is gone.
        let evening = Self.moment(2, 19, 30)
        let late = ChatLists.reminderChoices(now: evening, calendar: calendar)
        #expect(late.map(\.id) == ["hour", "tomorrow", "week"])
        #expect(late.allSatisfy { $0.until > evening })

        // On a Monday, next week is the Monday after.
        let monday = ChatLists.reminderChoices(now: Self.moment(30, 10, month: 11), calendar: calendar)
        #expect(monday.last?.until == Self.moment(7, 9))
        // On a Sunday evening, tomorrow morning and next week are the same minute: one choice.
        let sunday = ChatLists.reminderChoices(now: Self.moment(6, 20), calendar: calendar)
        #expect(sunday.map(\.id) == ["hour", "tomorrow"])
        // Every hour of a week, nothing is ever offered behind the clock, nor twice.
        for hour in 0..<(24 * 7) {
            let at = Self.moment(1, 0) + Double(hour) * 3_600_000 + 60_000
            let offered = ChatLists.reminderChoices(now: at, calendar: calendar)
            #expect(offered.allSatisfy { $0.until > at })
            #expect(Set(offered.map(\.until)).count == offered.count)
            #expect(offered.first?.id == "hour")
        }
    }

    @Test func aReminderPickedLateIsCountedFromThen() throws {
        let morning = Self.moment(2, 10)
        let choices = ChatLists.reminderChoices(now: morning, calendar: Self.rome)
        let hour = try #require(choices.first { $0.id == "hour" })
        let tonight = try #require(choices.first { $0.id == "tonight" })
        // The menu stayed open twenty minutes: an hour from the touch, not from the opening.
        #expect(ChatLists.reminderUntil(hour, pickedAt: morning + 1_200_000) == morning + 1_200_000 + 3_600_000)
        #expect(ChatLists.reminderUntil(tonight, pickedAt: morning + 1_200_000) == Self.moment(2, 18))
        // Left open past six: that time has gone by.
        #expect(ChatLists.reminderUntil(tonight, pickedAt: Self.moment(2, 18, 5)) == nil)
    }

    // MARK: A row's menu

    @Test func theRowsMenuGoesToTheCoreAsItsContractSays() {
        let pin = SidebarOp.pin(id: "c1", pinned: true).json
        #expect(pin["type"]?.string == "chat.pin" && pin["id"]?.string == "c1" && pin["pinned"] == .bool(true))
        let later = SidebarOp.later(id: "c1", later: true, at: 1_000.4).json
        #expect(later["type"]?.string == "chat.later" && later["later"] == .bool(true) && later["at"] == .number(1_000))
        let remind = SidebarOp.remind(id: "c1", until: 5_000, at: 1_000).json
        #expect(remind["type"]?.string == "chat.remind" && remind["until"] == .number(5_000) && remind["at"] == .number(1_000))
        // A reminder taken away is told as null, not left out.
        #expect(SidebarOp.remind(id: "c1", until: nil, at: 1_000).json["until"] == .null)
        let take = SidebarOp.laterTake(id: "c1", at: 9).json
        #expect(take["type"]?.string == "chat.later.take" && take["at"] == .number(9))
        let archive = SidebarOp.archive(id: "c1", archived: true).json
        #expect(archive["type"]?.string == "chat.archive" && archive["archived"] == .bool(true))
        let project = SidebarOp.pinProject(cwd: "/w/app", pinned: false).json
        #expect(project["type"]?.string == "project.pin" && project["cwd"]?.string == "/w/app" && project["pinned"] == .bool(false))
    }

    @Test func theArrangementChangesAsTheMenuSays() {
        var state = SidebarState()
        /// Applies an op and says whether anything changed.
        func change(_ op: SidebarOp) -> Bool { state.apply(op) }

        #expect(change(.pin(id: "a", pinned: true)))
        #expect(state.isPinned("a"))
        #expect(!change(.pin(id: "a", pinned: true)))
        #expect(change(.later(id: "a", later: true, at: 10)))
        #expect(state.laterEntry("a") != nil && state.laterEntry("a")?.until == nil)
        // A reminder on a chat already saved sets its time; on one that is not, saves it too.
        #expect(change(.remind(id: "a", until: 500, at: 20)))
        #expect(state.laterEntry("a")?.until == 500 && state.laterEntry("a")?.at == 10)
        #expect(change(.remind(id: "b", until: 900, at: 30)))
        #expect(state.laterEntry("b")?.at == 30 && state.laterEntry("b")?.until == 900)
        // The time taken away: the chat stays saved.
        #expect(change(.remind(id: "a", until: nil, at: 40)))
        #expect(state.laterEntry("a") != nil && state.laterEntry("a")?.until == nil)
        // Taken only once its reminder has come.
        #expect(!change(.laterTake(id: "b", at: 100)))
        #expect(change(.laterTake(id: "b", at: 900)))
        #expect(state.laterEntry("b") == nil)
        // Archived: out of the pins and of «Per dopo», and not to be pinned or saved again.
        #expect(change(.archive(id: "a", archived: true)))
        #expect(state.isArchived("a") && !state.isPinned("a") && state.laterEntry("a") == nil)
        #expect(!change(.pin(id: "a", pinned: true)))
        #expect(!change(.later(id: "a", later: true, at: 50)))
        #expect(change(.pinProject(cwd: "/w/app", pinned: true)))
        #expect(state.pinnedProjects == ["/w/app"])
        #expect(change(.pinProject(cwd: "/w/app", pinned: false)))
        #expect(state.pinnedProjects.isEmpty)
    }

    @MainActor @Test func aSampleMacKeepsWhatTheMenuDoes() async throws {
        let pro = try #require(DemoData.computers().first)
        let now = Self.now
        try await pro.pinChat("p2", true)
        #expect(pro.sidebar.isPinned("p2"))
        try await pro.pinChat("p2", false)
        #expect(!pro.sidebar.isPinned("p2"))

        try await pro.setChatLater("p2", true, at: now)
        #expect(pro.sidebar.laterEntry("p2")?.at == now)
        try await pro.remindChat("p2", until: now + 3_600_000, at: now)
        #expect(pro.sidebar.laterEntry("p2")?.until == now + 3_600_000)
        try await pro.remindChat("p2", until: nil, at: now)
        #expect(pro.sidebar.laterEntry("p2") != nil && pro.sidebar.laterEntry("p2")?.until == nil)
        // A time already past is refused here and changes nothing.
        await #expect(throws: CoreError.rejected(ChatLists.reminderPassed)) {
            try await pro.remindChat("p2", until: now - 1, at: now)
        }
        #expect(pro.sidebar.laterEntry("p2")?.until == nil)
        try await pro.setChatLater("p2", false, at: now)
        #expect(pro.sidebar.laterEntry("p2") == nil)

        let cwd = "/Users/demo/Projects/Atlas"
        try await pro.pinProject(cwd, false)
        #expect(pro.projectChoices.first { $0.cwd == cwd }?.pinned == false)
        try await pro.pinProject(cwd, true)
        #expect(pro.sidebar.pinnedProjects == [cwd])
        #expect(pro.projectChoices.first { $0.cwd == cwd }?.pinned == true)
        try await pro.renameChat("p2", to: "  Wire 4, seconda lettura \n")
        #expect(pro.conversation("p2")?.title == "Wire 4, seconda lettura")
        try await pro.renameChat("p2", to: "   ")
        #expect(pro.conversation("p2")?.title == "Wire 4, seconda lettura")

        // p3 ended after it was last seen.
        #expect(pro.conversation("p3")?.unseen == true)
        try await pro.markChatRead("p3")
        #expect(pro.conversation("p3")?.unseen == false)
        try await pro.markChatRead("p3", unread: true)
        #expect(pro.conversation("p3")?.unseen == true)

        try await pro.archiveChat("p1")
        #expect(pro.sidebar.isArchived("p1") && !pro.sidebar.isPinned("p1"))
    }

    @MainActor @Test func aMacOutOfReachPutsEverythingBack() async {
        let mini = Computer(id: "far", name: "Mac mini", kind: .paired)
        mini.conversations = [chat("c1", ["outcome": 3, "seen": 2])]
        await #expect(throws: CoreError.offline) { try await mini.pinChat("c1", true) }
        #expect(!mini.sidebar.isPinned("c1"))
        await #expect(throws: CoreError.offline) { try await mini.setChatLater("c1", true, at: Self.now) }
        #expect(mini.sidebar.laterEntry("c1") == nil)
        await #expect(throws: CoreError.offline) { try await mini.archiveChat("c1") }
        #expect(!mini.sidebar.isArchived("c1"))
        await #expect(throws: CoreError.offline) { try await mini.pinProject("/w/app", true) }
        #expect(mini.sidebar.pinnedProjects.isEmpty)
        await #expect(throws: CoreError.offline) { try await mini.renameChat("c1", to: "Altro") }
        #expect(mini.conversation("c1")?.title == "c1")
        await #expect(throws: CoreError.offline) { try await mini.markChatRead("c1") }
        #expect(mini.conversation("c1")?.unseen == true)
    }

    // MARK: The Macs' pill

    @Test func theGreenDotConfirmsAConnectionAndLeaves() {
        let start = Date(timeIntervalSince1970: 1_000)
        #expect(DeviceDotVisibility.settleDelay == 2.5)
        // Already online when first seen: green for a moment.
        var dot = DeviceDotVisibility(status: .online, at: start)
        #expect(dot.showsDot && dot.hidesAt == start.addingTimeInterval(2.5))
        dot.settle(at: start.addingTimeInterval(2.4))
        #expect(dot.showsDot)
        dot.settle(at: start.addingTimeInterval(2.5))
        #expect(!dot.showsDot && dot.hidesAt == nil)
        // The same state again changes nothing: the dot stays away.
        dot.update(.online, at: start.addingTimeInterval(10))
        #expect(!dot.showsDot)

        // Away from online: the dot is back at once, and stays.
        dot.update(.offline, at: start.addingTimeInterval(20))
        #expect(dot.showsDot && dot.hidesAt == nil && dot.status == .offline)
        dot.settle(at: start.addingTimeInterval(500))
        #expect(dot.showsDot)
        dot.update(.connecting, at: start.addingTimeInterval(510))
        #expect(dot.showsDot && dot.hidesAt == nil)
        // Back online: green again for its moment, then gone.
        let back = start.addingTimeInterval(520)
        dot.update(.online, at: back)
        #expect(dot.showsDot && dot.hidesAt == back.addingTimeInterval(2.5))
        dot.settle(at: back.addingTimeInterval(3))
        #expect(!dot.showsDot)
    }

    @Test func aMacNotReachedAlwaysShowsItsDot() {
        let start = Date(timeIntervalSince1970: 1_000)
        for status in [DeviceStatus.connecting, .offline, .refused] {
            var dot = DeviceDotVisibility(status: status, at: start)
            #expect(dot.showsDot && dot.hidesAt == nil)
            dot.settle(at: start.addingTimeInterval(3_600))
            #expect(dot.showsDot)
            // A screenshot's «settled» hides the green dot alone.
            #expect(DeviceDotVisibility(status: status, at: start, settled: true).showsDot)
        }
        #expect(!DeviceDotVisibility(status: .online, at: start, settled: true).showsDot)
    }

    // MARK: Home's composer

    @Test func homesComposerIsOpenWithIconOnlyMacAndNamesOnlyAChosenProject() {
        let home = ComposerChrome.home
        let standard = ComposerChrome.standard
        // Two rows from the start: the model and its effort are there to touch.
        #expect(home.isExpanded(focused: false, hasDraft: false, plusOpen: false))
        #expect(!standard.isExpanded(focused: false, hasDraft: false, plusOpen: false))
        #expect(standard.isExpanded(focused: true, hasDraft: false, plusOpen: false))
        #expect(standard.isExpanded(focused: false, hasDraft: true, plusOpen: false))
        #expect(standard.isExpanded(focused: false, hasDraft: false, plusOpen: true))
        // Home's composer shows the Mac icon-only picker whenever at least one Mac is paired.
        #expect(home.showsMacChip && home.macChipIconOnly)
        #expect(home.macChipVisible(newChat: true, computers: 1))
        #expect(home.macChipVisible(newChat: true, computers: 2))
        #expect(!home.macChipVisible(newChat: true, computers: 0))
        #expect(!home.macChipVisible(newChat: false, computers: 2))
        #expect(!standard.macChipIconOnly)
        #expect(standard.macChipVisible(newChat: true, computers: 2))
        #expect(!standard.macChipVisible(newChat: true, computers: 1))
        #expect(!standard.macChipVisible(newChat: false, computers: 2))
        // The project: its folder's name when one is chosen, nothing at all otherwise.
        #expect(home.projectLabel(newChat: true, cwd: nil) == nil)
        #expect(home.projectLabel(newChat: true, cwd: "") == nil)
        #expect(home.projectLabel(newChat: true, cwd: "  \n") == nil)
        #expect(home.projectLabel(newChat: true, cwd: "/Users/demo/Projects/Atlas") == "Atlas")
        #expect(home.projectLabel(newChat: false, cwd: "/Users/demo/Projects/Atlas") == nil)
        #expect(standard.projectLabel(newChat: true, cwd: "/Users/demo/Projects/Atlas") == nil)
    }

    // MARK: Usage

    static let snapshotJSON = """
    {"accounts":[
      {"instanceId":"claude:default","provider":"claude","limits":{"checkedAt":1800000000000,"source":"probe","plan":"Claude Max","windows":[
        {"id":"five_hour","kind":"session","usedPercent":37.4,"resetsAt":1800003600000,"windowMinutes":300},
        {"id":"seven_day","kind":"weekly","usedPercent":91,"resetsAt":1800400000000,"windowMinutes":10080},
        {"id":"seven_day_opus","kind":"weekly","usedPercent":3,"model":"opus"}]},"tokens":{"today":4200000,"week":51000000},"sharedWith":["claude:lavoro"]},
      {"instanceId":"codex:work","limits":{"checkedAt":1800000000000,"source":"cache","stale":true,"plan":"pro","resetCredits":2,"windows":[
        {"id":"secondary","kind":"weekly","usedPercent":100,"resetsAt":1800090000000,"windowMinutes":10080}]},"tokens":null},
      {"instanceId":"grok:default","provider":"grok","limits":{"checkedAt":1800000000000,"source":"probe","windows":[],"unavailable":{"reason":"signedOut","message":"Sign in"}}},
      {"provider":"claude"}
    ],"scannedAt":1799999990000,"scanning":true,"timeZone":"Europe/Rome"}
    """

    static let reportJSON = """
    {"sinceDay":"2026-11-30","untilDay":"2026-12-06","timeZone":"Europe/Rome","resolution":"day",
     "total":{"tokens":{"input":1000,"cachedInput":4000,"cacheWrite":500,"output":700,"reasoning":300},"cost":18.4,"unpriced":0,"cacheSavings":6.25,"runs":24,"agentMs":13200000,"activeMs":8220000,"sessions":7},
     "series":[{"key":"claude:default","provider":"claude","instanceId":"claude:default"},{"key":"codex:work"}],
     "points":[
       {"start":1796000000000,"day":"2026-11-30","parts":{"claude:default":{"tokens":100,"cost":1.5,"activeMs":3600000},"codex:work":{"tokens":50,"cost":0.5,"activeMs":1800000}},"activeMs":4000000},
       {"start":1796086400000,"day":"2026-12-01","parts":{"claude:default":{"tokens":300,"cost":3,"activeMs":7200000}},"activeMs":7200000},
       {"start":1796172800000,"day":"2026-12-02","parts":{},"activeMs":0},
       {"start":1796300000000,"day":"2026-12-04","hour":14,"parts":{},"activeMs":0}],
     "rows":[
       {"id":"/w/app","label":"app","cwd":"/w/app","models":["claude-opus-5-5"],"lastAt":5,"figures":{"cost":2,"activeMs":60000,"tokens":{"input":10,"output":5}},"bot":{"name":"B"}},
       {"label":"senza id"}],
     "rowCount":9,"coverage":[{"provider":"claude","instanceId":"claude:default","since":1790000000000,"files":12,"gone":1}],"scannedAt":1799999990000,"scanning":true}
    """

    @Test func theSnapshotReadsAsTheCoreTellsIt() throws {
        let snapshot = try JSONDecoder().decode(UsageSnapshot.self, from: Data(Self.snapshotJSON.utf8))
        // An account without its id is no account; the others are all read.
        #expect(snapshot.accounts.map(\.instanceId) == ["claude:default", "codex:work", "grok:default"])
        #expect(snapshot.scanning && snapshot.scannedAt == 1_799_999_990_000 && snapshot.timeZone == "Europe/Rome")
        let claude = try #require(snapshot.account("claude:default"))
        #expect(claude.provider == .claude && claude.sharedWith == ["claude:lavoro"])
        #expect(claude.tokens?.today == 4_200_000 && claude.tokens?.week == 51_000_000)
        #expect(claude.limits?.windows.map(\.kind) == ["session", "weekly", "weekly"])
        #expect(claude.limits?.windows.first?.windowMinutes == 300)
        // The provider is in the id when the core leaves it out.
        let codex = try #require(snapshot.account("codex:work"))
        #expect(codex.provider == .codex && codex.tokens == nil)
        #expect(codex.limits?.stale == true && codex.limits?.resetCredits == 2 && codex.limits?.source == "cache")
        #expect(snapshot.account("grok:default")?.limits?.unavailable?.reason == "signedOut")
        #expect(snapshot.account("nessuno") == nil)
        // A core that knows nothing of usage yet.
        let empty = try JSONDecoder().decode(UsageSnapshot.self, from: Data("{}".utf8))
        #expect(empty.accounts.isEmpty && !empty.scanning && empty.timeZone == "UTC")
    }

    @Test func aDialShowsWhatRunsOutFirst() throws {
        let snapshot = try JSONDecoder().decode(UsageSnapshot.self, from: Data(Self.snapshotJSON.utf8))
        let now = 1_800_000_000_000.0
        // Five hours and a week: two arcs. A model's own window is not the account's.
        let claude = UsageGauge(account: snapshot.account("claude:default"), provider: .claude)
        #expect(claude.shape == .dual && claude.off == nil && !claude.unlimited)
        #expect(claude.short?.leftPercent == 63 && claude.long?.leftPercent == 9)
        #expect(claude.long?.id == "seven_day")
        #expect(claude.binding?.id == "seven_day")
        let figure = claude.figure(now: now, calendar: Self.rome)
        #expect(figure.text == "9%" && figure.headroom == .critical)
        #expect(claude.short?.headroom == .ok)
        // A week alone: one whole arc. Nothing left: when it comes back, in red; Codex's banked resets beside it.
        let codex = UsageGauge(account: snapshot.account("codex:work"), provider: .codex)
        #expect(codex.shape == .whole && codex.tickets == 2)
        let spent = codex.figure(now: now, calendar: Self.rome)
        #expect(spent.headroom == .exhausted)
        #expect(spent.text == "torna \(UsageFormat.resetLabel(1_800_090_000_000, now: now, calendar: Self.rome))")
        #expect(spent.text.hasPrefix("torna "))
        // Signed out, never read, not reported.
        let grok = UsageGauge(account: snapshot.account("grok:default"), provider: .grok)
        #expect(grok.shape == .off && grok.off == "Disconnesso")
        #expect(grok.figure(now: now).text == "Disconnesso" && grok.figure(now: now).headroom == nil)
        #expect(UsageGauge(account: nil, provider: .claude).off == "Non letto")
        #expect(UsageGauge(account: nil, provider: .meta).off == "Non riportato")
        // Ultra: no five hours at all, and still two arcs.
        let ultra = UsageAccount(instanceId: "claude:ultra", provider: .claude, limits: UsageLimits(checkedAt: now, windows: [UsageWindow(id: "seven_day", kind: "weekly", usedPercent: 40)], plan: "Claude Ultra"))
        #expect(UsageGauge(account: ultra, provider: .claude).unlimited && UsageGauge(account: ultra, provider: .claude).shape == .dual)

        // The colours' thresholds.
        #expect(UsageHeadroom(left: 0) == .exhausted && UsageHeadroom(left: 1) == .critical && UsageHeadroom(left: 10) == .critical)
        #expect(UsageHeadroom(left: 11) == .low && UsageHeadroom(left: 25) == .low && UsageHeadroom(left: 26) == .ok)
        #expect(UsageHeadroom.low.isWarning && UsageHeadroom.critical.isWarning && !UsageHeadroom.ok.isWarning && !UsageHeadroom.exhausted.isWarning)
        #expect(UsageWindow(id: "w", kind: "session", usedPercent: 140).leftPercent == 0)
        #expect(UsageWindow(id: "w", kind: "session", usedPercent: -5).leftPercent == 100)

        // The dial's geometry: the five hours over the top, the week round the rest, a gap each side.
        #expect(UsageGauge.hoursArc.sweep == 84)
        #expect(UsageGauge.weekArc.sweep == 228)
        #expect(UsageGauge.hoursArc.sweep + UsageGauge.weekArc.sweep + 2 * UsageGauge.gap == 360)
        #expect(UsageGauge.wholeArc.sweep == 336)
        #expect(UsageGauge.fill(UsageWindow(id: "w", kind: "session", usedPercent: 37.4)) == 0.63)
        #expect(UsageGauge.fill(UsageWindow(id: "w", kind: "session", usedPercent: 100)) == 0)
        #expect(UsageGauge.planLabel("Claude Max") == "Max" && UsageGauge.planLabel("prolite") == "Pro 5x" && UsageGauge.planLabel(nil) == "")
    }

    @Test func theReportReadsAsTheCoreTellsIt() throws {
        let report = try JSONDecoder().decode(UsageReport.self, from: Data(Self.reportJSON.utf8))
        #expect(report.sinceDay == "2026-11-30" && report.untilDay == "2026-12-06" && report.resolution == "day" && report.timeZone == "Europe/Rome")
        #expect(report.total.value(.time) == 8_220_000)
        #expect(report.total.value(.tokens) == 6_200)
        #expect(report.total.value(.cost) == 18.4)
        #expect(report.total.runs == 24 && report.total.sessions == 7 && report.total.agentMs == 13_200_000 && report.total.cacheSavings == 6.25)
        #expect(report.total.tokens.reasoning == 300)
        // A series without its provider says it in its key.
        #expect(report.series.map(\.key) == ["claude:default", "codex:work"])
        #expect(report.series.map(\.provider) == ["claude", "codex"])
        #expect(report.points.count == 4)
        let keys = ["claude:default", "codex:work"]
        #expect(report.points[0].total(.time, keys: keys) == 5_400_000)
        #expect(report.points[0].total(.cost, keys: keys) == 2)
        #expect(report.points[0].total(.tokens, keys: ["codex:work"]) == 50)
        #expect(report.points[0].id == "2026-11-30" && report.points[3].id == "2026-12-04-14" && report.points[3].hour == 14)
        let legend = report.legend(.tokens)
        #expect(legend.map(\.key) == keys && legend.map(\.value) == [400, 50])
        // A row without its id is left out; the count is the core's.
        #expect(report.rows.map(\.id) == ["/w/app"])
        #expect(report.rows[0].isBot && report.rows[0].models == ["claude-opus-5-5"] && report.rows[0].figures.tokens.total == 15)
        #expect(report.rowCount == 9 && report.scanning && report.scannedAt == 1_799_999_990_000)
        #expect(report.coverage.first?.files == 12 && report.coverage.first?.gone == 1)

        // The week's chart: each day's bar by series, a round top, the mean of the days so far.
        let chart = UsageChartModel(points: Array(report.points.prefix(3)), keys: keys, metric: .time, averageUpTo: "2026-12-01")
        #expect(chart.bars.map(\.total) == [5_400_000, 7_200_000, 0])
        #expect(chart.bars[0].parts.map(\.key) == keys && chart.bars[1].parts.map(\.key) == ["claude:default"] && chart.bars[2].parts.isEmpty)
        #expect(chart.max == 7_200_000)
        #expect(chart.average == 6_300_000)
        #expect(UsageChartModel(points: [], keys: keys, metric: .cost).average == 0)
    }

    @Test func usageIsWrittenAsTheDesktopWritesIt() throws {
        #expect(UsageFormat.durationLabel(8_220_000) == "2 h 17 min")
        #expect(UsageFormat.durationLabel(46 * 60_000) == "46 min")
        #expect(UsageFormat.durationLabel(7_200_000) == "2 h")
        #expect(UsageFormat.durationLabel(20_000) == "<1 min")
        #expect(UsageFormat.durationLabel(0) == "0 min")
        #expect(UsageFormat.durationLabel(1_234 * 3_600_000) == "1,234 h")

        #expect(UsageFormat.countLabel(980) == "980")
        #expect(UsageFormat.countLabel(12_000) == "12K")
        #expect(UsageFormat.countLabel(4_200_000) == "4.2M")
        #expect(UsageFormat.countLabel(123_456) == "123K")
        #expect(UsageFormat.countLabel(1_020_000_000) == "1.02B")

        #expect(UsageFormat.dollarLabel(96.47) == "$96.47")
        #expect(UsageFormat.dollarLabel(18.4) == "$18.40")
        #expect(UsageFormat.dollarLabel(1_234.5) == "$1,234.50")
        #expect(UsageFormat.dollarLabel(12_345.6) == "$12,346")

        #expect(UsageFormat.label(8_220_000, .time) == "2 h 17 min")
        #expect(UsageFormat.label(4_200_000, .tokens) == "4.2M")
        #expect(UsageFormat.label(18.4, .cost) == "$18.40")

        // An axis ends on a round figure.
        #expect(UsageFormat.niceMax(50 * 60_000, .time) == 3_600_000)
        #expect(UsageFormat.niceMax(7_200_000, .time) == 7_200_000)
        #expect(UsageFormat.niceMax(7_200_001, .time) == 10_800_000)
        #expect(UsageFormat.niceMax(0, .tokens) == 1)
        #expect(UsageFormat.niceMax(4_200, .tokens) == 5_000)
        #expect(UsageFormat.niceMax(18.4, .cost) == 20)
        #expect(UsageFormat.niceMax(2.2, .cost) == 2.5)
        #expect(UsageFormat.axisLabel(7_200_000, .time) == "2 h")
        #expect(UsageFormat.axisLabel(1_800_000, .time) == "30 min")
        #expect(UsageFormat.axisLabel(5, .cost) == "$5")
        #expect(UsageFormat.axisLabel(3_000, .cost) == "$3K")

        let total = try JSONDecoder().decode(UsageReport.self, from: Data(Self.reportJSON.utf8)).total
        #expect(UsageFormat.summary(total, .time) == "3 h 40 min lavoro agenti · 24 run · 7 chat")
        #expect(UsageFormat.summary(total, .tokens) == "4K in cache · 1K non in cache · 700 output")
        #expect(UsageFormat.summary(total, .cost) == "Stima API · la cache ha risparmiato $6.25")
        #expect(UsageMetric.allCases.map(\.title) == ["Tempo", "Token", "Costo"])

        #expect(UsageFormat.agoLabel(1_000_000, now: 1_000_000 + 30_000) == "adesso")
        #expect(UsageFormat.agoLabel(1_000_000, now: 1_000_000 + 180_000) == "3 min fa")
        #expect(UsageFormat.projectName("/Users/demo/Projects/Atlas") == "Atlas")
        #expect(UsageFormat.projectName(nil) == "Nessuna cartella" && UsageFormat.projectName("bots") == "Bot")
    }

    @Test func theWeekStartsOnMondayAndNoDayIsPastToday() {
        // Friday 4 December 2026.
        let today = "2026-12-04"
        #expect(UsageDays.week(of: today) == ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"])
        #expect(UsageDays.week(of: today).map(UsageDays.letter) == ["L", "M", "M", "G", "V", "S", "D"])
        #expect(UsageDays.mondayOf("2026-12-06") == "2026-11-30" && UsageDays.mondayOf("2026-11-30") == "2026-11-30")
        #expect(UsageDays.plus("2026-12-31", 1) == "2027-01-01" && UsageDays.plus("2026-03-01", -1) == "2026-02-28")
        #expect(UsageDays.title(today, today: today) == "Oggi, 4 dic")
        #expect(UsageDays.title("2026-12-03", today: today) == "Ieri, 3 dic")
        #expect(UsageDays.title("2026-12-01", today: today) == "Martedì, 1 dic")
        #expect(UsageDays.step(today, 1, today: today) == today)
        #expect(UsageDays.step(today, -1, today: today) == "2026-12-03")
        #expect(UsageDays.step("2026-12-03", 1, today: today) == today)
        let noon = Self.rome.date(from: DateComponents(year: 2026, month: 12, day: 4, hour: 0, minute: 30))!
        #expect(UsageDays.localDay(noon, timeZone: TimeZone(identifier: "Europe/Rome")!) == "2026-12-04")
        #expect(UsageDays.localDay(noon, timeZone: TimeZone(identifier: "UTC")!) == "2026-12-03")
    }

    @Test func aReportIsAskedAsTheContractSays() {
        let day = CoreClient.usageReportParams(sinceDay: "2026-12-04", untilDay: "2026-12-04", resolution: "hour", timeZone: "Europe/Rome", metric: "time", groupBy: nil, limit: nil)
        #expect(day["sinceDay"]?.string == "2026-12-04" && day["untilDay"]?.string == "2026-12-04")
        #expect(day["resolution"]?.string == "hour" && day["timeZone"]?.string == "Europe/Rome" && day["metric"]?.string == "time")
        #expect(day["groupBy"] == nil && day["limit"] == nil)
        let rows = CoreClient.usageReportParams(sinceDay: "2026-12-04", untilDay: "2026-12-04", resolution: "day", timeZone: "UTC", metric: "cost", groupBy: "project", limit: 6)
        #expect(rows["groupBy"]?.string == "project" && rows["limit"] == .number(6))
        #expect(CoreClient.usageReportParams(sinceDay: "a", untilDay: "b", resolution: "day", timeZone: "UTC", metric: "cost", groupBy: "chat", limit: 0)["limit"] == .number(1))
        #expect(CoreClient.usageReportParams(sinceDay: "a", untilDay: "b", resolution: "day", timeZone: "UTC", metric: "cost", groupBy: "chat", limit: 5_000)["limit"] == .number(1_000))
    }

    @MainActor @Test func aSampleMacHasADayAWeekAndItsDials() async throws {
        let pro = try #require(DemoData.computers().first)
        let zone = TimeZone.current
        let today = UsageDays.localDay(Date(), timeZone: zone)
        let week = UsageDays.week(of: today)

        let hours = try await pro.usageReport(sinceDay: today, untilDay: today, resolution: "hour", timeZone: zone.identifier, metric: .time)
        #expect(hours.points.count == 24)
        #expect(hours.points.map(\.hour) == Array(0..<24).map(Optional.some))
        #expect(hours.points.allSatisfy { $0.day == today })

        let days = try await pro.usageReport(sinceDay: week[0], untilDay: week[6], resolution: "day", timeZone: zone.identifier, metric: .time)
        #expect(days.points.map(\.day) == week)
        #expect(days.series.count >= 2)
        #expect(days.total.value(.time) > 0 && days.total.value(.tokens) > 0 && days.total.value(.cost) > 0)
        // Nothing is counted for the days still to come.
        let keys = days.series.map(\.key)
        #expect(days.points.filter { $0.day > today }.allSatisfy { $0.total(.time, keys: keys) == 0 })

        let rows = try await pro.usageReport(sinceDay: today, untilDay: today, resolution: "day", timeZone: zone.identifier, metric: .time, groupBy: "project", limit: 6)
        #expect(!rows.rows.isEmpty && rows.rows.count <= 6)

        let snapshot = try await pro.usageSnapshot()
        let shapes = snapshot.accounts.map { UsageGauge(account: $0, provider: $0.provider).shape }
        #expect(shapes.contains(.dual) && shapes.contains(.off))
        // One account has nothing left of its five hours: it says when it comes back.
        let spent = try #require(snapshot.accounts.map { UsageGauge(account: $0, provider: $0.provider) }.first { $0.binding?.headroom == .exhausted })
        #expect(spent.figure(now: Date().timeIntervalSince1970 * 1000).text.hasPrefix("torna "))
        #expect(spent.tickets == 2)
        try await pro.usageRefresh(force: true)
    }

    // MARK: The line of what works

    static let executionsJSON = """
    [{"id":"e1","kind":"agent","name":"Explore","status":"running","startSeq":3},
     {"id":"e2","kind":"background-command","name":"pnpm test","status":"running","startSeq":1},
     {"id":"e3","kind":"agent","name":"Plan","status":"waiting","startSeq":2},
     {"id":"e0","kind":"agent","name":"done","status":"completed","startSeq":0},
     {"id":"k1","kind":"agent","name":"review","status":"running","startSeq":5,"chat":{"id":"c1","key":"review","title":"Review","provider":"codex","state":"running"}},
     {"id":"k2","kind":"agent","name":"tests","status":"running","startSeq":4,"chat":{"id":"c2","key":"tests","provider":"claude","state":"running","asks":true,"question":"Which?"}},
     {"id":"k3","kind":"agent","name":"gone","status":"failed","startSeq":6,"chat":{"id":"c3","key":"gone","state":"failed","unread":true}},
     {"id":"k4","kind":"agent","name":"memo","status":"running","startSeq":7,"chat":{"id":"c4","key":"memo","state":"running","elsewhere":"orig"}},
     {"id":"k5","kind":"agent","name":"left","status":"running","startSeq":8,"chat":{"id":"c5","key":"left","state":"detached"}},
     {"id":"k6","kind":"agent","name":"read","status":"failed","startSeq":9,"chat":{"id":"c6","key":"read","state":"failed","unread":false}}]
    """

    func executions(_ json: String = Stage5PolishTests.executionsJSON) throws -> [ExecutionSummary] {
        try JSONDecoder().decode([ExecutionSummary].self, from: Data(json.utf8))
    }

    @Test func theLineSaysWhatWorksThenWhoAsksThenWhoFailed() throws {
        let line = WorkLine(try executions())
        // The chat's own agents first, then its processes; the started chats in the order they were made.
        #expect(line.own.map(\.id) == ["e3", "e1", "e2"])
        #expect(line.chats.map(\.id) == ["k2", "k1", "k3"])
        #expect(line.parts.map(\.text) == ["2 subagenti", "1 processo", "1 chat al lavoro", "1 chiede una risposta", "1 non riuscita"])
        #expect(line.parts.map(\.tone) == [.plain, .plain, .plain, .attention, .failure])
        #expect(line.words == "2 subagenti · 1 processo · 1 chat al lavoro · 1 chiede una risposta · 1 non riuscita")
        #expect(line.chatsWorking)

        // One of each, and several.
        let one = WorkLine([ExecutionSummary(id: "a"), ExecutionSummary(id: "c", chat: ChatPresence(id: "x", state: "running"))])
        #expect(one.words == "1 subagente · 1 chat al lavoro")
        var asking = ChatPresence(id: "y", state: "running")
        asking.asks = true
        var other = asking
        other.id = "z"
        let many = WorkLine([
            ExecutionSummary(id: "p1", kind: "background-command"), ExecutionSummary(id: "p2", kind: "background-task"),
            ExecutionSummary(id: "c1", startSeq: 1, chat: asking), ExecutionSummary(id: "c2", startSeq: 2, chat: other),
        ])
        #expect(many.words == "2 processi · 2 chiedono una risposta")
        // Only asked, nothing at work: Orchestra's mark stands still.
        #expect(!many.chatsWorking)

        // A failure is news only while the others still work; nothing at work, no line.
        var failed = ChatPresence(id: "f", state: "failed")
        failed.unread = true
        #expect(WorkLine([ExecutionSummary(id: "f", status: "failed", chat: failed)]).isEmpty)
        #expect(WorkLine([ExecutionSummary(id: "old", status: "completed")]).isEmpty)
        #expect(WorkLine([]).parts.isEmpty && WorkLine([]).words.isEmpty)
    }

    @Test func aFewChatMarksStandInTheLineAndTheRestAreANumber() {
        #expect(WorkLine.chatsShown(1) == 3 && WorkLine.chatsShown(7) == 3)
        #expect(WorkLine.chatsShown(8) == 5 && WorkLine.chatsShown(40) == 5)
        func line(_ count: Int) -> WorkLine {
            WorkLine((0..<count).map { ExecutionSummary(id: "c\($0)", startSeq: Double($0), chat: ChatPresence(id: "x\($0)", state: "running")) })
        }
        #expect(line(2).shownChats.marks.count == 2 && line(2).shownChats.more == 0)
        #expect(line(5).shownChats.marks.map(\.id) == ["c0", "c1", "c2"] && line(5).shownChats.more == 2)
        #expect(line(9).shownChats.marks.count == 5 && line(9).shownChats.more == 4)
    }

    @Test func theLineIsAtThePagesEndOrFloatsNeverBoth() throws {
        let work = WorkLine(try executions())
        let nothing = WorkLine([])
        // Nothing works: no line anywhere, wherever the page is.
        #expect(WorkFooterPlacement(showsRun: false, line: nothing, atBottom: true) == .hidden)
        #expect(WorkFooterPlacement(showsRun: false, line: nothing, atBottom: false) == .hidden)
        #expect(!WorkFooterPlacement.inTimeline(showsRun: false, line: nothing))
        // The page's end in view: the line is there, and nothing floats.
        let bottom = WorkFooterPlacement(showsRun: false, line: work, atBottom: true)
        #expect(bottom == .timeline && !bottom.showsSticky)
        // Read back up: the same line floats above the composer.
        let above = WorkFooterPlacement(showsRun: false, line: work, atBottom: false)
        #expect(above == .sticky && above.showsSticky)
        // The turn alone at work is work enough.
        #expect(WorkFooterPlacement(showsRun: true, line: nothing, atBottom: true) == .timeline)
        #expect(WorkFooterPlacement(showsRun: true, line: nothing, atBottom: false) == .sticky)
        #expect(WorkFooterPlacement.hasWork(showsRun: true, line: nothing) && WorkFooterPlacement.inTimeline(showsRun: true, line: nothing))
        // A message held or answered: nothing floats over it.
        #expect(WorkFooterPlacement(showsRun: true, line: work, atBottom: false, messageHeld: true) == .hidden)
        #expect(WorkFooterPlacement(showsRun: true, line: work, atBottom: true, messageHeld: true) == .timeline)
        // One place at a time, for every case.
        for showsRun in [true, false] {
            for line in [work, nothing] {
                for atBottom in [true, false] {
                    let placement = WorkFooterPlacement(showsRun: showsRun, line: line, atBottom: atBottom)
                    #expect(!(placement == .timeline && placement.showsSticky))
                    #expect(placement.showsSticky == (!atBottom && WorkFooterPlacement.hasWork(showsRun: showsRun, line: line)))
                }
            }
        }
    }

    @Test func thePagesEndIsInViewUntilTheWorkLineHasLeftToo() {
        // A page shorter than the screen, or scrolled to its end, or pulled past it.
        #expect(TimelineEnd.inView(visibleBottom: 700, contentHeight: 300, hasWorkLine: false))
        #expect(TimelineEnd.inView(visibleBottom: 2_000, contentHeight: 2_000, hasWorkLine: false))
        #expect(TimelineEnd.inView(visibleBottom: 2_040, contentHeight: 2_000, hasWorkLine: false))
        // Back by less than the page's empty close: still at its end.
        #expect(TimelineEnd.inView(visibleBottom: 1_976, contentHeight: 2_000, hasWorkLine: false))
        #expect(!TimelineEnd.inView(visibleBottom: 1_975, contentHeight: 2_000, hasWorkLine: false))
        // With a work line there, the end stays in view while the line does: it floats only once it has left.
        #expect(TimelineEnd.inView(visibleBottom: 1_975, contentHeight: 2_000, hasWorkLine: true))
        #expect(TimelineEnd.inView(visibleBottom: 1_930, contentHeight: 2_000, hasWorkLine: true))
        #expect(!TimelineEnd.inView(visibleBottom: 1_929, contentHeight: 2_000, hasWorkLine: true))
        #expect(!TimelineEnd.inView(visibleBottom: 900, contentHeight: 2_000, hasWorkLine: true))
    }

    @Test func theTitleCountsEveryChatTheAgentStarted() throws {
        let list = try executions()
        // A fork's memory of a chat that stayed elsewhere is not its own; the ended ones still count.
        let count = OrchestraHeaderCount(nodes: OrchestraTree.nodes(list))
        #expect(count.total == 5 && count.text == "5" && count.isVisible)
        #expect(count.working && count.asks)
        #expect(count.spoken == "5 chat avviate, una chiede una risposta")

        // The chats under a started chat count too.
        let under = ChatPresence(id: "c1", key: "review", state: "running", under: [ChatPresence(id: "d1", state: "completed"), ChatPresence(id: "d2", state: "completed")])
        let deep = OrchestraHeaderCount(nodes: OrchestraTree.nodes([list[4]], read: [under]))
        #expect(deep.total == 3 && deep.working && !deep.asks)
        #expect(deep.spoken == "3 chat avviate, al lavoro")

        let ended = OrchestraHeaderCount(nodes: OrchestraTree.nodes([ExecutionSummary(id: "k", status: "completed", chat: ChatPresence(id: "c", state: "completed"))]))
        #expect(ended.total == 1 && !ended.working && !ended.asks && ended.spoken == "1 chat avviata")
        // Nothing started: nothing beside the title.
        let none = OrchestraHeaderCount(nodes: OrchestraTree.nodes(Array(list.prefix(4))))
        #expect(none.total == 0 && !none.isVisible)
    }

    @MainActor @Test func aSampleChatShowsEverythingAtWork() throws {
        let pro = try #require(DemoData.computers().first)
        let timeline = ChatTimeline(ref: ChatRef(computerID: pro.id, conversationID: "p1"))
        timeline.start(on: pro)
        let line = timeline.workLine
        #expect(line.own.map(\.isProcess) == [false, true])
        #expect(line.words == "1 subagente · 1 processo · 2 chat al lavoro · 1 chiede una risposta")
        #expect(line.chats.compactMap { $0.chat?.provider } == [.codex, .claude, .grok])
        // The first started chat runs an agent and a terminal of its own.
        #expect(line.chats.first?.chat?.running.map(\.kind) == ["agent", "background-command"])
        let count = OrchestraHeaderCount(nodes: timeline.startedChats)
        #expect(count.total == 3 && count.working && count.asks)
        // A past long enough to read back through, so the line can float.
        #expect(timeline.rows.count >= 6)

        // A chat at rest whose started chats still work: Orchestra's mark leads its line.
        let rest = ChatTimeline(ref: ChatRef(computerID: pro.id, conversationID: "p3"))
        rest.start(on: pro)
        #expect(rest.workLine.own.isEmpty && rest.workLine.words == "1 chat al lavoro · 1 chiede una risposta")
        #expect(pro.conversation("p3")?.state.isWorking == false)
        #expect(WorkFooterPlacement(showsRun: false, line: rest.workLine, atBottom: true) == .timeline)

        // Any other chat: no line, no count.
        let quiet = ChatTimeline(ref: ChatRef(computerID: pro.id, conversationID: "p4"))
        quiet.start(on: pro)
        #expect(quiet.workLine.isEmpty && !OrchestraHeaderCount(nodes: quiet.startedChats).isVisible)
    }

    // MARK: The agents' marks

    @Test func anAgentKeepsItsMark() {
        // The desktop's own hash.
        #expect(AgentMarks.hash("") == 0)
        #expect(AgentMarks.hash("a") == 97)
        #expect(AgentMarks.hash("ab") == 97 * 31 + 98)
        let first = AgentMarks.creature(for: "toolu_01ABC")
        let again = AgentMarks.creature(for: "toolu_01ABC")
        #expect(first.index == again.index && first.colour == again.colour)
        #expect(AgentMarks.claudeColours.contains(first.colour))
        for id in ["a", "toolu_01", "demo-agent-tabview", "0f3c9a52-77aa-4d0e-9f1b-2a6d1c5e8b10", "è"] {
            #expect(AgentMarks.creatures.indices.contains(AgentMarks.creature(for: id).index))
            #expect((0..<AgentMarks.shapeCount).contains(AgentMarks.shape(for: id).index))
        }
        #expect(AgentMarks.claudeColours.count == 12 && AgentMarks.genericColours.count == 12 && AgentMarks.shapeCount == 12)
    }

    @Test func everyCreatureIsTwelveByTwelveAndSteps() {
        #expect(AgentMarks.creatures.count == 12)
        for creature in AgentMarks.creatures {
            #expect(creature.rows.count == 12 && creature.rows.allSatisfy { $0.count == 12 })
            #expect(creature.stepped.count == 12 && creature.stepped.allSatisfy { $0.count == 12 })
            #expect(creature.rows.joined().allSatisfy { $0 == "#" || $0 == "." })
            // Its second frame is another drawing: it walks.
            #expect(creature.stepped != creature.rows)
            #expect(!AgentMarks.pixels(creature.rows).isEmpty)
        }
        // Each run of pixels side by side is one rectangle, two points a pixel.
        #expect(AgentMarks.pixels(["##.#", "...."]) == [CGRect(x: 0, y: 0, width: 4, height: 2), CGRect(x: 6, y: 0, width: 2, height: 2)])
        #expect(AgentMarks.pixels([".", "#"]) == [CGRect(x: 0, y: 2, width: 2, height: 2)])
        // 0.4 s a frame.
        #expect(AgentMarks.stepFrame(at: 0.1) == 0 && AgentMarks.stepFrame(at: 0.5) == 1 && AgentMarks.stepFrame(at: 0.9) == 0)
    }
}
