import Foundation
import Testing
@testable import Cadrega

@Suite("Timeline")
struct TimelineStateTests {
    func page(_ text: String) throws -> TimelinePage { try JSONDecoder().decode(TimelinePage.self, from: Data(text.utf8)) }
    func events(_ text: String) -> [JournalEvent] {
        guard case .events(let list) = Push.decode(text: #"{"type":"events","events":[\#(text)]}"#) else { return [] }
        return list.map(\.event)
    }

    @Test func liveEventsBuildAndStreamARecord() throws {
        var state = TimelineState(conversationID: "c")
        state.merge(try page(#"{"items":[{"id":"u","conversationId":"c","kind":"user","text":"ciao","status":"completed","order":1}],"turns":[]}"#), older: false)
        for event in events("""
        {"type":"turn.started","conversationId":"c","turn":{"id":"t","status":"running","startedAt":10},"seq":2},
        {"type":"item.start","item":{"id":"a","conversationId":"c","kind":"assistant","status":"running","turnId":"t"},"seq":3},
        {"type":"item.delta","conversationId":"c","itemId":"a","text":"Buon","seq":4},
        {"type":"item.delta","conversationId":"c","itemId":"a","text":"giorno","seq":5},
        {"type":"item.start","item":{"id":"x","conversationId":"c","kind":"tool","title":"ls","status":"running","turnId":"t"},"seq":6},
        {"type":"item.part","conversationId":"c","itemId":"x","part":{"id":"out","kind":"output","format":"text"},"operation":"append","revision":1,"text":"a\\n","seq":7},
        {"type":"item.part","conversationId":"c","itemId":"x","part":{"id":"out","kind":"output","format":"text"},"operation":"append","revision":2,"text":"b","seq":8},
        {"type":"item.update","conversationId":"c","itemId":"x","patch":{"title":"ls -la","activity":{"kind":"command","command":"ls -la"}},"seq":9},
        {"type":"item.complete","conversationId":"c","itemId":"x","status":"completed","seq":10},
        {"type":"item.delta","conversationId":"other","itemId":"a","text":"!","seq":11}
        """) { state.apply(event) }
        #expect(state.items.map(\.id) == ["u", "a", "x"])
        #expect(state.items[1].text == "Buongiorno")
        #expect(state.items[1].order == 3)
        #expect(state.items[2].parts?.first?.text == "a\nb")
        #expect(state.items[2].title == "ls -la")
        #expect(state.items[2].activity?.command == "ls -la")
        #expect(state.items[2].status == .completed)
        #expect(state.runningTurn?.id == "t")

        // The turn ends: what it left running ends with it.
        for event in events(#"{"type":"turn.completed","conversationId":"c","turnId":"t","status":"interrupted","endedAt":20,"failure":{"message":"fermato"},"seq":12}"#) { state.apply(event) }
        #expect(state.items[1].status == .interrupted)
        #expect(state.runningTurn == nil)
        #expect(state.turns["t"]?.failureMessage == "fermato")

        // A part replaced at a later revision.
        for event in events(#"{"type":"item.part","conversationId":"c","itemId":"x","part":{"id":"out","kind":"output"},"operation":"replace","revision":3,"text":"z","seq":13}"#) { state.apply(event) }
        #expect(state.items[2].parts?.first?.text == "z")
    }

    @Test func anOlderPageGoesBeforeAndTheCursorMoves() throws {
        var state = TimelineState(conversationID: "c")
        state.merge(try page(#"{"items":[{"id":"c3","kind":"user","status":"completed","order":30},{"id":"c4","kind":"assistant","text":"x","status":"completed","order":40}],"before":30}"#), older: false)
        #expect(state.hasOlder)
        state.merge(try page(#"{"items":[{"id":"c1","kind":"user","status":"completed","order":10},{"id":"c2","kind":"assistant","text":"y","status":"completed","order":20}]}"#), older: true)
        #expect(state.items.map(\.id) == ["c1", "c2", "c3", "c4"])
        #expect(!state.hasOlder)
        // The newest page read again (after a break) keeps every record once, in order.
        state.merge(try page(#"{"items":[{"id":"c4","kind":"assistant","text":"x!","status":"completed","order":40}],"before":40}"#), older: false)
        #expect(state.items.map(\.id) == ["c1", "c2", "c3", "c4"])
        #expect(state.items[3].text == "x!")
    }

    @Test func thoughtsAndToolsFoldIntoOneCardBetweenMessages() throws {
        var state = TimelineState(conversationID: "c")
        state.merge(try page("""
        {"items":[
          {"id":"1","kind":"user","text":"fai","status":"completed","order":1},
          {"id":"2","kind":"reasoning","text":"penso","status":"completed","order":2},
          {"id":"3","kind":"tool","title":"rg","status":"completed","order":3},
          {"id":"4","kind":"tool","title":"agente","status":"completed","order":4,"agent":{"id":"sub"}},
          {"id":"5","kind":"assistant","text":"fatto","status":"completed","order":5},
          {"id":"6","kind":"assistant","text":"","status":"completed","order":6},
          {"id":"7","kind":"tool","title":"domanda","status":"completed","order":7,"questionnaire":{"requestId":"q","state":"answered","questions":[]}},
          {"id":"8","kind":"notice","title":"Modello cambiato","status":"completed","order":8}]}
        """), older: false)
        let rows = state.rows
        #expect(rows.map(\.id) == ["1", "work-2", "5", "7", "8"])
        if case .work(_, let steps) = rows[1] { #expect(steps.map(\.id) == ["2", "3"]) } else { Issue.record("no work card") }
        if case .question = rows[3] {} else { Issue.record("no question row") }
    }

    @Test func aStepSaysWhatItDid() {
        var command = TimelineItem(id: "x", kind: .tool, title: "")
        command.activity = Activity(kind: "command", command: "pnpm test")
        #expect(WorkStep(command).symbol == "terminal")
        #expect(WorkStep(command).detail == "pnpm test")
        let thought = TimelineItem(id: "r", kind: .reasoning, text: "penso")
        #expect(WorkStep(thought).title == "Ragionamento")
    }
}

@Suite("Timeline · Smart Continuity")
struct BridgeReceiptTests {
    private func notice(bridge: JSONValue) throws -> TimelineItem {
        let item: JSONValue = ["id": "n", "kind": "notice", "title": "Modello", "text": "A → B", "bridge": bridge]
        return try item.decode()
    }

    @Test func bridgeReceiptDecodesWithThePageAndSurvivesEncoding() throws {
        let json = """
        {"items":[{"id":"n","kind":"notice","title":"Modello","text":"A → B","bridge":{
          "mode":"short_bridge","missed":4,"fromOrdinal":3,"toOrdinal":6,"afterSeq":40,"throughSeq":96,
          "providers":["codex","claude","future"],"chars":1200,"truncated":true,"masked":1,"lost":"not_found",
          "digest":{"pages":2}
        }}]}
        """
        let page = try JSONDecoder().decode(TimelinePage.self, from: Data(json.utf8))
        let item = try #require(page.items.first)
        let receipt = try #require(item.bridge)
        #expect(receipt.mode == "short_bridge")
        #expect(receipt.missed == 4)
        #expect(receipt.fromOrdinal == 3 && receipt.toOrdinal == 6)
        #expect(receipt.afterSeq == 40 && receipt.throughSeq == 96)
        #expect(receipt.providers == [.codex, .claude, ProviderID("future")])
        #expect(receipt.chars == 1200 && receipt.truncated && receipt.masked == 1)
        #expect(receipt.lost == "not_found")
        #expect(item.noticeText == "A → B · il nuovo modello ha ricevuto in breve i 4 turni che non aveva visto")
        let copy = try JSONValue.encoding(item).decode(TimelineItem.self)
        #expect(copy.bridge == receipt)
    }

    @Test func modelNoticeMatchesDesktopInEachMode() throws {
        let cases: [(String, Int, String)] = [
            ("short_bridge", 0, "il nuovo modello ha ricevuto in breve i 0 turni che non aveva visto"),
            ("short_bridge", 1, "il nuovo modello ha ricevuto in breve il turno che non aveva visto"),
            ("short_bridge", 4, "il nuovo modello ha ricevuto in breve i 4 turni che non aveva visto"),
            ("long_index", 1, "il nuovo modello ha ricevuto l'indice dei 1 turni che non aveva visto e li legge dalla cronologia se servono"),
            ("long_index", 73, "il nuovo modello ha ricevuto l'indice dei 73 turni che non aveva visto e li legge dalla cronologia se servono"),
            ("history_off", 1, "cronologia spenta: il nuovo modello non vede il turno precedente"),
            ("history_off", 12, "cronologia spenta: il nuovo modello non vede i 12 turni precedenti")
        ]
        for (mode, missed, words) in cases {
            let item = try notice(bridge: ["mode": .string(mode), "missed": .number(Double(missed))])
            #expect(item.noticeText == "A → B · \(words)")
        }
        var empty = try notice(bridge: ["mode": "history_off", "missed": 2])
        empty.text = ""
        #expect(empty.noticeText == " · cronologia spenta: il nuovo modello non vede i 2 turni precedenti")
    }

    @Test func standaloneAndAlreadyWrittenReceiptsAreNeverRepeated() throws {
        var item = try notice(bridge: ["mode": "short_bridge", "missed": 1])
        item.text = "il nuovo modello ha ricevuto in breve il turno che non aveva visto"
        item.title = "Continuità"
        #expect(item.noticeText == item.text)
        item.title = "Modello"
        item.text = "A → B · \(item.text)"
        #expect(item.noticeText == item.text)
        item.text = "già detto"
        for title in ["Continuità", "Limite d'uso", "modello", "Modello ", ""] {
            item.title = title
            #expect(item.noticeText == "già detto")
        }
    }

    @Test func unreadableOrFutureReceiptsLeaveTheNoticeIntact() throws {
        let broken: [JSONValue] = [.null, "?", 7, [1], ["mode": "short_bridge", "missed": "many"], ["mode": 3, "missed": 1]]
        for value in broken {
            let item = try notice(bridge: value)
            #expect(item.bridge == nil)
            #expect(item.noticeText == "A → B")
        }
        let future = try notice(bridge: ["mode": "folded_index", "missed": 9])
        #expect(future.bridge?.mode == "folded_index")
        #expect(future.noticeText == "A → B")
    }

    @MainActor @Test func liveReceiptUpdatesThePublishedRowInPlace() throws {
        let timeline = ChatTimeline(ref: ChatRef(computerID: "mac", conversationID: "c"))
        func update(_ patch: String, seq: Int) throws {
            let json = #"{"type":"item.update","conversationId":"c","itemId":"n","seq":\#(seq),"patch":\#(patch)}"#
            timeline.receive([try JSONDecoder().decode(SavedEvent.self, from: Data(json.utf8))])
        }
        let json = #"{"items":[{"id":"n","kind":"notice","title":"Modello","text":"A → B","seq":4}]}"#
        timeline.merge(try JSONDecoder().decode(TimelinePage.self, from: Data(json.utf8)))
        #expect(timeline.state.items.first?.noticeText == "A → B")
        try update(#"{"bridge":{"mode":"history_off","missed":1}}"#, seq: 5)
        guard case .notice(let item) = timeline.rows.first else {
            Issue.record("Missing model notice")
            return
        }
        #expect(timeline.rows.map(\.id) == ["n"])
        #expect(item.text == "A → B")
        #expect(item.noticeText == "A → B · cronologia spenta: il nuovo modello non vede il turno precedente")
        try update(#"{"status":"failed"}"#, seq: 6)
        #expect(timeline.state.items.first?.noticeText == item.noticeText)
        try update(#"{"bridge":null}"#, seq: 7)
        #expect(timeline.state.items.first?.noticeText == "A → B")
    }
}
