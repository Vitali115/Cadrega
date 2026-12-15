import Foundation
import Testing
@testable import Cadrega

/// The Bot tab's list: only Bots, of every Mac, those that wait first.
@Suite("Bot lists")
struct BotListsTests {
    func chat(_ id: String, state: String = "completed", updated: Double = 1_000, _ extra: [String: JSONValue] = [:]) -> Conversation {
        var object: [String: JSONValue] = ["id": .string(id), "title": .string(id), "cwd": "/w/app", "provider": "claude", "state": .string(state), "updatedAt": .number(updated)]
        for (key, value) in extra { object[key] = value }
        return try! JSONValue.object(object).decode(Conversation.self)
    }

    func bot(_ id: String, name: String, state: String = "completed", updated: Double = 1_000, _ extra: [String: JSONValue] = [:]) -> Conversation {
        var more = extra
        more["bot"] = more["bot"] ?? ["name": .string(name), "label": "", "description": "", "shape": "hex", "color": "blue", "photo": ""]
        return chat(id, state: state, updated: updated, more)
    }

    func approval(_ chat: String) -> Approval {
        try! JSONValue.object(["id": .string("ap-\(chat)"), "conversationId": .string(chat), "runId": "r", "title": "x"]).decode(Approval.self)
    }

    func pulse(_ doing: String, tool: String? = nil, at: Double = 10) -> BotPulse {
        var object: [String: JSONValue] = ["doing": .string(doing), "at": .number(at)]
        if let tool { object["tool"] = .string(tool) }
        return try! JSONValue.object(object).decode(BotPulse.self)
    }

    @Test func onlyBotsAreListedNeverAnOrdinaryChat() {
        let pro = ComputerBots(computerID: "pro", computerName: "MacBook Pro", conversations: [
            chat("plain"),
            bot("b1", name: "Ricercatore"),
            bot("gone", name: "Cancellato", ["botDeletedAt": 5]),
            bot("under", name: "Avviato", ["orchestra": ["parent": "plain", "shown": false]]),
            bot("archived", name: "In archivio"),
            chat("group", ["group": ["members": ["b1"], "createdBy": "b1", "budget": 3]]),
        ], archived: ["archived"])
        let entries = BotLists.entries([pro])
        #expect(Set(entries.map(\.conversation.id)) == ["b1", "group"])
        #expect(entries.first { $0.conversation.id == "group" }?.isGroup == true)
        #expect(entries.first { $0.conversation.id == "b1" }?.isGroup == false)
        #expect(!BotLists.isBot(chat("plain")))
    }

    @Test func aBotStandsWhereItsStateItsApprovalsAndItsPulseSay() {
        #expect(BotLists.status(bot("a", name: "A", state: "approval", ["runId": "r"]), pulse: nil, waiting: false) == .attention)
        #expect(BotLists.status(bot("a", name: "A", state: "running", ["runId": "r"]), pulse: nil, waiting: true) == .attention)
        #expect(BotLists.status(bot("a", name: "A"), pulse: pulse("approval"), waiting: false) == .attention)
        #expect(BotLists.status(bot("a", name: "A", state: "running", ["runId": "r"]), pulse: nil, waiting: false) == .running)
        #expect(BotLists.status(bot("a", name: "A", state: "cancelling"), pulse: nil, waiting: false) == .running)
        #expect(BotLists.status(bot("a", name: "A"), pulse: pulse("tool", tool: "web.search"), waiting: false) == .running)
        #expect(BotLists.status(bot("a", name: "A"), pulse: pulse("idle"), waiting: false) == .ready)
        #expect(BotLists.status(bot("a", name: "A"), pulse: nil, waiting: false) == .ready)
        #expect(BotStatus.attention.label == "Richiede input" && BotStatus.running.label == "In corso" && BotStatus.ready.label == "Pronto")
    }

    @Test func thoseThatWaitComeFirstThenThoseAtWorkThenTheLatest() {
        let pro = ComputerBots(computerID: "pro", computerName: "MacBook Pro", conversations: [
            bot("old", name: "Vecchio", updated: 100),
            bot("new", name: "Nuovo", updated: 900),
            bot("run", name: "Al lavoro", state: "running", updated: 50, ["runId": "r"]),
            bot("ask", name: "Chiede", updated: 10),
        ], approvals: [approval("ask")])
        let mini = ComputerBots(computerID: "mini", computerName: "Mac mini", conversations: [bot("m", name: "Custode", updated: 500)], pulses: ["m": pulse("writing", at: 20)])
        let all = BotLists.entries([pro, mini])
        #expect(all.map(\.conversation.id) == ["ask", "m", "run", "new", "old"])
        #expect(all.map(\.status) == [.attention, .running, .running, .ready, .ready])
        // One Mac alone.
        #expect(BotLists.entries([pro, mini], on: "mini").map(\.id) == ["mini/m"])
        #expect(BotLists.entries([pro, mini], on: "nobody").isEmpty)
        #expect(BotLists.counts(all) == [.attention: 1, .running: 2, .ready: 2])
        #expect(all[0].ref == ChatRef(computerID: "pro", conversationID: "ask"))
    }

    @Test func aRowSaysWhoTheBotIsAndWhatItDoes() {
        let profile: JSONValue = ["name": "  Custode dei render ", "label": "", "description": "Sorveglia la coda di notte.\nAvvisa quando un job si ferma.", "shape": "house", "color": "green", "photo": ""]
        let custode = bot("c", name: "", ["bot": profile, "preview": ["text": "Coda in ordine.", "at": 700], "turnEndedAt": 650])
        let quiet = BotLists.entries([ComputerBots(computerID: "mini", computerName: "Mac mini", conversations: [custode])])[0]
        #expect(quiet.name == "Custode dei render")
        #expect(quiet.monogram == "CD")
        #expect(quiet.role == "Sorveglia la coda di notte.")
        #expect(quiet.snippet == "Coda in ordine.")
        #expect(quiet.lastActivity == 1_000)

        let busy = BotLists.entries([ComputerBots(computerID: "mini", computerName: "Mac mini", conversations: [custode], pulses: ["c": pulse("tool", tool: "Bash", at: 2_000)])])[0]
        #expect(busy.status == .running)
        #expect(busy.snippet == "Usa Bash…")
        #expect(busy.lastActivity == 2_000)
        #expect(BotLists.doing(pulse("reasoning")) == "Sta pensando…")
        #expect(BotLists.doing(pulse("idle")) == nil)

        // A profile with no name falls back to the chat's title; one word gives one letter.
        let nameless = BotLists.entries([ComputerBots(computerID: "pro", computerName: "MacBook Pro", conversations: [bot("revisore", name: "")])])[0]
        #expect(nameless.name == "revisore")
        #expect(nameless.monogram == "R")
        #expect(nameless.role.isEmpty)
    }

    @Test func aSearchReadsTheNameTheRoleTheLastWordsAndTheMac() {
        let pro = ComputerBots(computerID: "pro", computerName: "MacBook Pro", conversations: [
            bot("r", name: "Ricercatore", ["bot": ["name": "Ricercatore", "label": "Ricerca e fonti", "description": ""], "preview": ["text": "Tre fonti nuove sul vetro.", "at": 5]]),
            bot("c", name: "Copy"),
        ])
        let mini = ComputerBots(computerID: "mini", computerName: "Mac mini", conversations: [bot("a", name: "Archivista")])
        let all = BotLists.entries([pro, mini])
        #expect(BotLists.search(all, query: "fonti").map(\.conversation.id) == ["r"])
        #expect(BotLists.search(all, query: "VETRO tre").map(\.conversation.id) == ["r"])
        #expect(BotLists.search(all, query: "mini").map(\.conversation.id) == ["a"])
        #expect(BotLists.search(all, query: "  ").count == 3)
        #expect(BotLists.search(all, query: "nessuno").isEmpty)
    }

    @MainActor
    @Test func theSampleMacsShowBotsOfBothAndOpenAsChats() {
        let hub = ComputerHub.preview()
        let entries = BotLists.entries(hub.computers.map(\.botSource))
        #expect(Set(entries.map(\.computerName)) == ["MacBook Pro", "Mac mini"])
        #expect(entries.allSatisfy { $0.conversation.isBotLike })
        #expect(entries.first?.status == .attention)
        // A Bot's ref is a chat of its Mac: what the timeline and the composer open.
        let first = entries[0]
        #expect(hub.conversation(first.ref)?.id == first.conversation.id)
        // The chat lists never show them.
        let listed = ChatLists.entries(hub.chats()).map(\.conversation.id)
        #expect(Set(listed).isDisjoint(with: entries.map(\.conversation.id)))
    }

    @Test func sidebarSplitsPinnedTilesInOldestFirstOrderAndUnpinnedRowsByActivity() {
        let group = bot("g", name: "Segretario…", updated: 1000, ["group": ["members": ["a", "b"], "createdBy": "a"]])
        let a = bot("a", name: "Segretario", updated: 5000)
        let b = bot("b", name: "Cleaner", updated: 2000)
        let c = bot("c", name: "Memorio", updated: 3000)
        let d = bot("d", name: "Segretario2", state: "running", updated: 1000, ["runId": "r1"])
        let ordinary = chat("plain", ["title": "Normal chat", "updatedAt": 9000])
        // sidebar.pinned stores newest pin first: c pinned last, then b, then g pinned first.
        let computer = ComputerBots(computerID: "pro", computerName: "MacBook Pro",
                                    conversations: [group, a, b, c, d, ordinary],
                                    pinned: ["plain", "c", "b", "g"])
        let split = BotLists.sidebar([computer])
        // Pinned Bot tiles appear oldest-first (matching Desktop botOrder.ts) and exclude ordinary chats.
        #expect(split.tiles.map(\.conversation.id) == ["g", "b", "c"])
        #expect(split.tiles.first?.isGroup == true)
        #expect(split.tiles.allSatisfy { $0.pinned })
        // Unpinned Bot rows put running before ready, excluding pinned Bots and ordinary chats.
        #expect(split.rows.map(\.conversation.id) == ["d", "a"])
        #expect(split.rows.allSatisfy { !$0.pinned })
    }
}
