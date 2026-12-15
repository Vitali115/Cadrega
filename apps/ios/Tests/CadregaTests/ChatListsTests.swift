import Foundation
import Testing
@testable import Cadrega

/// Projects, Activity and Later over the chats of several Macs, as the desktop sidebar builds them.
@Suite("Chat lists")
struct ChatListsTests {
    static let now = 1_800_000_000_000.0

    func chat(_ id: String, cwd: String = "/w/app", state: String = "completed", updated: Double = 1_000, _ extra: [String: JSONValue] = [:]) -> Conversation {
        var object: [String: JSONValue] = ["id": .string(id), "title": .string(id), "cwd": .string(cwd), "provider": "codex", "state": .string(state), "updatedAt": .number(updated)]
        for (key, value) in extra { object[key] = value }
        return try! JSONValue.object(object).decode(Conversation.self)
    }

    func approval(_ chat: String, createdAt: Double? = nil, questions: Bool = false) -> Approval {
        var object: [String: JSONValue] = ["id": .string("ap-\(chat)"), "conversationId": .string(chat), "runId": "r", "title": "x"]
        if let createdAt { object["createdAt"] = .number(createdAt) }
        if questions { object["questions"] = [["id": "q", "question": "?", "options": []]] }
        return try! JSONValue.object(object).decode(Approval.self)
    }

    @Test func aChatStandsWhereItsStateSays() {
        let attention: Set<String> = ["asked"]
        #expect(ChatLists.status(chat("a", state: "approval", ["runId": "r"]), attention: []) == .attention)
        #expect(ChatLists.status(chat("asked", state: "running", ["runId": "r"]), attention: attention) == .attention)
        #expect(ChatLists.status(chat("r", state: "running", ["runId": "r"]), attention: []) == .running)
        #expect(ChatLists.status(chat("c", state: "cancelling"), attention: []) == .running)
        #expect(ChatLists.status(chat("d", ["outcome": 2, "seen": 1, "turnEndedAt": 5]), attention: []) == .done)
        #expect(ChatLists.status(chat("i", ["outcome": 2, "seen": 2]), attention: []) == .inactive)
        // Its started chats at work keep it running; one of them asking puts it in Richiede input.
        #expect(ChatLists.status(chat("o", ["orchestra": ["parent": "p", "shown": true, "live": ["runId": "x"]]]), attention: []) == .running)
        #expect(ChatLists.status(chat("q", ["orchestraAsks": [["chat": "child", "at": 5, "kind": "question"]]]), attention: []) == .attention)
    }

    @Test func projectsListPinsThenEachMacsFoldersInTheirOrderThenRecenti() {
        let pro = ComputerChats(
            computerID: "pro", computerName: "MacBook Pro",
            conversations: [
                chat("p1", cwd: "/w/app", updated: 50), chat("p2", cwd: "/w/site", updated: 40), chat("p3", cwd: "/w/app", updated: 60),
                chat("p4", cwd: "/w/new", updated: 70), chat("p5", cwd: "/tmp/r", updated: 30, ["projectless": true]),
                chat("bot", cwd: "/b", updated: 99, ["bot": ["name": "B"]]), chat("arch", cwd: "/w/app", updated: 99),
                chat("hid", cwd: "/w/hidden", updated: 99), chat("started", cwd: "/w/app", updated: 99, ["orchestra": ["parent": "p1"]]),
                chat("pin", cwd: "/w/site", updated: 10),
            ],
            sidebar: SidebarState(pinned: ["pin"], projectOrder: ["/w/site", "/w/app"], archived: ["arch"], pinnedProjects: ["/w/app"], hiddenProjects: ["/w/hidden"]),
            approvals: [])
        let mini = ComputerChats(computerID: "mini", computerName: "Mac mini", conversations: [chat("m1", cwd: "/render", updated: 80)], sidebar: SidebarState(pinned: ["m1"]), approvals: [])
        let list = ChatLists.projects([pro, mini])
        #expect(list.pinned.map(\.id) == ["pro/pin", "mini/m1"])
        // Pinned projects first, then those never placed, then the order the person made.
        #expect(list.groups.map(\.id) == ["pro|/w/app", "pro|/w/new", "pro|/w/site", "pro|recent"])
        #expect(list.groups[0].chats.map(\.conversation.id) == ["p3", "p1"])
        #expect(list.groups[0].pinnedProject)
        #expect(list.groups[3].label == "Recenti" && list.groups[3].cwd == nil)
        #expect(list.groups.allSatisfy { $0.computerName == "MacBook Pro" })
        // Bots, archived chats, hidden projects and hidden started chats are no rows.
        let ids = Set(ChatLists.entries([pro]).map(\.conversation.id))
        #expect(!ids.contains("bot") && !ids.contains("arch") && !ids.contains("hid") && !ids.contains("started"))
    }

    @Test func activityGroupsByStateEachByItsOwnMoment() throws {
        let now = Self.now
        let computer = ComputerChats(
            computerID: "pro", computerName: "Pro",
            conversations: [
                chat("wait-old", state: "approval", updated: now - 9_000, ["runId": "r"]),
                chat("wait-new", state: "running", updated: now - 1_000, ["runId": "r"]),
                chat("run-a", state: "running", updated: now, ["runId": "a", "turnStartedAt": .number(now - 60_000)]),
                chat("run-b", state: "running", updated: now - 50_000, ["runId": "b", "turnStartedAt": .number(now - 5_000)]),
                chat("done", updated: now - 3_000, ["outcome": 1, "seen": 0, "turnEndedAt": .number(now - 3_000)]),
                chat("idle", updated: now - 100_000, ["outcome": 1, "seen": 1, "turnEndedAt": .number(now - 300_000)]),
            ],
            sidebar: SidebarState(),
            approvals: [approval("wait-new", createdAt: now - 20_000, questions: true)])
        let groups = ChatLists.activity([computer])
        try #require(groups.map(\.status) == [.attention, .running, .done, .inactive])
        // Richiede input by since when it waits: the approval opened 20 s ago is older than the chat updated 9 s ago.
        #expect(groups[0].chats.map(\.conversation.id) == ["wait-old", "wait-new"])
        // In corso by when the turn began, the latest first.
        #expect(groups[1].chats.map(\.conversation.id) == ["run-b", "run-a"])
        let asked = groups[0].chats[1]
        #expect(!asked.asksPermission)
        #expect(ChatLists.activityTime(asked, now: now) == ("attende te · 20s", true))
        #expect(ChatLists.activityTime(groups[1].chats[1], now: now).text == "1m 00s")
        #expect(ChatLists.activityTime(groups[2].chats[0], now: now).text == "finita ora")
        #expect(ChatLists.activityTime(groups[3].chats[0], now: now).text == "5m fa")
        #expect(ChatLists.activity([computer], includeInactive: false).map(\.status) == [.attention, .running, .done])
    }

    @Test func laterGroupsDueThenSavedThenComingAndCountsTheAmberDot() {
        let now = Self.now
        let sidebar = SidebarState(archived: ["gone"], later: [
            LaterEntry(id: "due-old", at: 1, until: now - 60_000),
            LaterEntry(id: "due-new", at: 2, until: now - 1_000),
            LaterEntry(id: "saved-old", at: 10),
            LaterEntry(id: "saved-new", at: 20),
            LaterEntry(id: "soon", at: 3, until: now + 60_000),
            LaterEntry(id: "later", at: 4, until: now + 600_000),
            LaterEntry(id: "gone", at: 5),
            LaterEntry(id: "missing", at: 6),
        ])
        let ids = ["due-old", "due-new", "saved-old", "saved-new", "soon", "later", "gone"]
        let pro = ComputerChats(computerID: "pro", computerName: "Pro", conversations: ids.map { chat($0) }, sidebar: sidebar, approvals: [])
        let groups = ChatLists.later([pro], now: now)
        #expect(groups.map(\.group) == [.due, .saved, .coming])
        #expect(groups[0].chats.map(\.conversation.id) == ["due-new", "due-old"])
        #expect(groups[1].chats.map(\.conversation.id) == ["saved-new", "saved-old"])
        #expect(groups[2].chats.map(\.conversation.id) == ["soon", "later"])
        let mini = ComputerChats(computerID: "mini", computerName: "Mini", conversations: [chat("m")], sidebar: SidebarState(later: [LaterEntry(id: "m", at: 1, until: now - 5)]), approvals: [])
        #expect(ChatLists.laterCount([pro, mini], now: now) == LaterCount(saved: 7, due: 3, next: now + 60_000))
        #expect(ChatLists.laterTime(LaterEntry(id: "x", at: now - 5 * 86_400_000), now: now) == ("salvata 5d fa", false))
        #expect(ChatLists.laterTime(LaterEntry(id: "x", at: 1, until: now - 12 * 60_000), now: now) == ("12m fa", true))
    }

    @Test func ricordamelosRowsAtAFixedMoment() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "Europe/Rome"))
        func at(_ y: Int, _ m: Int, _ d: Int, _ h: Int, _ min: Int = 0) -> Double {
            calendar.date(from: DateComponents(year: y, month: m, day: d, hour: h, minute: min))!.timeIntervalSince1970 * 1000
        }
        // Thursday 3 December 2026, 12:00.
        let thursday = ChatLists.laterPresets(now: at(2026, 12, 3, 12), calendar: calendar)
        #expect(thursday.map(\.label) == ["Fra 1 ora", "Fra 3 ore", "Stasera", "Domani", "Lunedì"])
        #expect(thursday.map(\.when) == ["13:00", "15:00", "18:00", "9:00", "9:00"])
        #expect(thursday[3].until == at(2026, 12, 4, 9))
        // Sunday 10:00: tomorrow 9:00 and Monday 9:00 are one minute: the first listed keeps it.
        let sunday = ChatLists.laterPresets(now: at(2026, 12, 6, 10), calendar: calendar)
        #expect(sunday.map(\.id) == ["after:60", "after:180", "at:today:18:00", "at:tomorrow:09:00"])
        // Monday 8:30: next Monday is a week on; this evening is still to come.
        let monday = ChatLists.laterPresets(now: at(2026, 12, 7, 8, 30), calendar: calendar)
        #expect(monday.last?.label == "Lunedì prossimo")
        // Late evening: today 18:00 has passed and is not offered; an hour on is tomorrow.
        let late = ChatLists.laterPresets(now: at(2026, 12, 3, 23, 30), calendar: calendar)
        #expect(!late.map(\.id).contains("at:today:18:00"))
        #expect(late.first?.when == "ven 0:30")
    }

    @Test func agesInTheFewestCharacters() {
        #expect(ChatLists.age(59) == "59s")
        #expect(ChatLists.age(60) == "1m")
        #expect(ChatLists.age(3_600) == "1h")
        #expect(ChatLists.age(6 * 86_400) == "6d")
        #expect(ChatLists.age(7 * 86_400) == "1w")
        #expect(ChatLists.age(30 * 86_400) == "1mo")
        #expect(ChatLists.age(365 * 86_400) == "1y")
        #expect(ChatLists.runningTime(49) == "49s")
        #expect(ChatLists.runningTime(252) == "4m 12s")
        #expect(ChatLists.runningTime(3_725) == "1h 02m 05s")
    }

    @Test func searchFindsEveryWordInTitleProjectOrMac() {
        let pro = ComputerChats(computerID: "pro", computerName: "MacBook Pro", conversations: [chat("Wire migrazione", cwd: "/w/cadrega"), chat("Teaser", cwd: "/w/site")], sidebar: SidebarState(), approvals: [])
        let found = ChatLists.search(ChatLists.entries([pro]), query: "cadrega WIRE")
        #expect(found.map(\.conversation.id) == ["Wire migrazione"])
        #expect(ChatLists.search(ChatLists.entries([pro]), query: "macbook").count == 2)
    }
}
