import Foundation
import Testing
@testable import Cadrega

/// The answers that went missing on the iPhone («vedo i tool, ma poi non vedo la risposta»): how the
/// timeline reads its page, keeps what live events bring, and how a Bot's chat projects it.
@Suite("Bot timeline", .serialized)
struct BotTimelineTests {
    func page(_ text: String) throws -> TimelinePage { try JSONDecoder().decode(TimelinePage.self, from: Data(text.utf8)) }
    func saved(_ text: String) -> [SavedEvent] {
        guard case .events(let list) = Push.decode(text: #"{"type":"events","events":[\#(text)]}"#) else { return [] }
        return list
    }
    func item(_ id: String, _ kind: String, run: String = "r1", order: Int, seq: Int? = nil, status: String = "completed", title: String = "", text: String = "", extra: String = "") -> String {
        #"{"id":"\#(id)","conversationId":"c","runId":"\#(run)","kind":"\#(kind)","title":"\#(title)","text":"\#(text)","status":"\#(status)","order":\#(order),"seq":\#(seq ?? order)\#(extra.isEmpty ? "" : "," + extra)}"#
    }

    // MARK: The page

    @Test func theNewestPageIsReadOnTheRootLaneWithWholeRuns() async throws {
        let core = FakeCore()
        core.answers = ["timeline.page": #"{"items":[],"turns":[]}"#]
        let port = try await core.start()
        defer { core.stop() }
        let client = CoreClient(endpoint: CoreEndpoint(baseURL: URL(string: "http://127.0.0.1:\(port)")!, token: "secret", direct: true))
        _ = try await client.timelinePage(conversationID: "c", limit: 80)
        _ = try await client.timelinePage(conversationID: "c", before: 12, limit: 60)
        let reads = core.requests.filter { $0.path == "/rpc" }.compactMap { try? JSONDecoder().decode(JSONValue.self, from: $0.body) }
        #expect(reads.count == 2)
        for read in reads {
            #expect(read["method"] == "timeline.page")
            // Without it a subagent's records fill the page and push the chat's own answer out.
            #expect(read["scope"] == "root")
            #expect(read["wholeRuns"] == true)
        }
        #expect(reads[0]["limit"] == 80)
        #expect(reads[1]["before"] == 12)
    }

    @Test func recordsDecodeEveryFieldTheDesktopReads() throws {
        let p = try page(#"""
        {"items":[{"id":"a","conversationId":"c","runId":"r","kind":"assistant","title":"","text":"ciao","status":"completed","order":1,"seq":4,"length":4,
          "native":{"messageId":"m1","threadId":"t"},"botMessage":{"from":"x"},"routine":{"id":"rt"},"reactions":[{"emoji":"👍","by":"person","at":1}],"replyTo":{"itemId":"u","text":"ciao","author":"person"},
          "activity":{"kind":"mcp","tool":"cadrega__routine_finish","server":"cadrega","scope":"turn"}}],"turns":[]}
        """#)
        let a = try #require(p.items.first)
        #expect(a.native?.messageId == "m1")
        #expect(a.botMessage?["from"] == "x")
        #expect(a.routine?["id"] == "rt")
        #expect(a.reactions != nil)
        // The contracts' `ReplyRef`: the message answered, its words and who wrote it.
        #expect(a.replyTo?.itemId == "u")
        #expect(a.replyTo?.author == "person")
        #expect(a.length == 4)
        #expect(a.activity?.tool == "cadrega__routine_finish")
        #expect(a.activity?.scope == "turn")
    }

    // MARK: Live events

    @Test func theAnswerAfterManyToolsIsShown() throws {
        var state = TimelineState(conversationID: "c")
        var items = [item("u", "user", order: 1, text: "fai")]
        for i in 0..<60 { items.append(item("t\(i)", "tool", order: 2 + i)) }
        items.append(item("a", "assistant", order: 70, text: "Ecco fatto."))
        state.merge(try page(#"{"items":[\#(items.joined(separator: ","))],"turns":[{"id":"t","runId":"r1","status":"completed"}]}"#), older: false)
        guard case .assistant(let answer)? = state.rows.last else { Issue.record("the answer is not the last row"); return }
        #expect(answer.text == "Ecco fatto.")
        #expect(state.rows.count == 3)
    }

    @Test func aMessageStreamedAsPartsIsShownWithItsText() throws {
        var state = TimelineState(conversationID: "c")
        state.merge(try page(#"{"items":[\#(item("u", "user", order: 1, text: "ciao"))],"turns":[]}"#), older: false)
        for e in saved("""
        {"type":"item.start","item":{"id":"a","conversationId":"c","runId":"r1","kind":"assistant","title":"","text":"","status":"running"},"seq":5},
        {"type":"item.part","conversationId":"c","itemId":"a","part":{"id":"p","kind":"text","format":"text"},"operation":"append","baseRevision":0,"revision":1,"text":"Buon","seq":6},
        {"type":"item.part","conversationId":"c","itemId":"a","part":{"id":"p","kind":"text","format":"text"},"operation":"append","baseRevision":1,"revision":2,"text":"giorno","seq":7},
        {"type":"item.complete","conversationId":"c","itemId":"a","status":"completed","seq":8}
        """) { state.apply(e) }
        #expect(state.items.last?.text == "Buongiorno")
        guard case .assistant(let answer)? = state.rows.last else { Issue.record("no answer row"); return }
        #expect(answer.displayText == "Buongiorno")
    }

    @Test func anAssistantRecordWithOnlyPartsOrATitleStillReads() throws {
        let p = try page(#"""
        {"items":[{"id":"a","conversationId":"c","runId":"r","kind":"assistant","title":"","text":"","status":"completed","order":1,"parts":[{"id":"p","kind":"text","text":"Dalle parti"}]},
                  {"id":"b","conversationId":"c","runId":"r","kind":"assistant","title":"Dal titolo","text":"","status":"completed","order":2}],"turns":[]}
        """#)
        var state = TimelineState(conversationID: "c")
        state.merge(p, older: false)
        let texts = state.rows.compactMap { row -> String? in if case .assistant(let i) = row { return i.displayText }; return nil }
        #expect(texts == ["Dalle parti", "Dal titolo"])
    }

    @Test func eventsBufferedWhileThePageWasReadNeverEmptyTheAnswer() throws {
        // The socket opened, the Bot answered, then the page was read: the events that came in between
        // are applied after the page, and its records already hold them.
        var state = TimelineState(conversationID: "c")
        state.merge(try page(#"{"items":[\#(item("a", "assistant", order: 5, seq: 9, text: "Risposta intera"))],"turns":[]}"#), older: false)
        #expect(state.items.first?.seq == 9)
        for e in saved("""
        {"type":"item.start","item":{"id":"a","conversationId":"c","runId":"r1","kind":"assistant","title":"","text":"","status":"running"},"seq":5},
        {"type":"item.delta","conversationId":"c","itemId":"a","text":"Risposta","seq":6},
        {"type":"item.delta","conversationId":"c","itemId":"a","text":" intera","seq":7},
        {"type":"item.complete","conversationId":"c","itemId":"a","status":"completed","seq":9}
        """) { state.apply(e) }
        #expect(state.items.count == 1)
        #expect(state.items[0].text == "Risposta intera")
        #expect(state.items[0].status == .completed)
        // A newer delta still arrives.
        for e in saved(#"{"type":"item.delta","conversationId":"c","itemId":"a","text":"!","seq":10}"#) { state.apply(e) }
        #expect(state.items[0].text == "Risposta intera!")
    }

    @Test func aChildLanesEventsStayOutOfTheChat() throws {
        var state = TimelineState(conversationID: "c")
        let changed = saved("""
        {"type":"item.start","item":{"id":"k","conversationId":"c","runId":"r1","kind":"assistant","title":"","text":"del figlio","status":"completed"},"seq":5,"context":{"turnId":"t","runId":"r1","scope":"exec-1"}},
        {"type":"item.start","item":{"id":"p","conversationId":"c","runId":"r1","kind":"assistant","title":"","text":"sotto","status":"completed","parentItemId":"x"},"seq":6},
        {"type":"item.start","item":{"id":"a","conversationId":"c","runId":"r1","kind":"assistant","title":"","text":"mio","status":"completed"},"seq":7,"context":{"turnId":"t","runId":"r1","scope":"root"}}
        """).map { state.apply($0) }
        #expect(changed == [false, true, true])
        #expect(state.items.map(\.id) == ["p", "a"])
        #expect(state.rows.map(\.id) == ["a"])
    }

    @Test func anUpdateAddsToTheRecordsActivity() throws {
        var state = TimelineState(conversationID: "c")
        state.merge(try page(#"{"items":[\#(item("x", "tool", order: 1, extra: #""activity":{"kind":"command","command":"ls"}"#))],"turns":[]}"#), older: false)
        for e in saved(#"{"type":"item.update","conversationId":"c","itemId":"x","patch":{"activity":{"durationMs":12}},"seq":3}"#) { state.apply(e) }
        #expect(state.items[0].activity?.command == "ls")
        #expect(state.items[0].activity?.durationMs == 12)
    }

    // MARK: A Bot's projection

    func botState(_ items: [String], turns: String) throws -> TimelineState {
        var state = TimelineState(conversationID: "c")
        state.merge(try page(#"{"items":[\#(items.joined(separator: ","))],"turns":[\#(turns)]}"#), older: false)
        return state
    }

    @Test func aBotsChatHidesToolsAndShowsTheAnswer() throws {
        let state = try botState([
            item("u", "user", order: 1, text: "Ciao"),
            item("th", "reasoning", order: 2, text: "penso"),
            item("t1", "tool", order: 3),
            item("c1", "assistant", order: 4, text: "Guardo un attimo", extra: #""responsePhase":"commentary""#),
            item("t2", "tool", order: 5),
            item("a", "assistant", order: 6, text: "Ecco la risposta"),
        ], turns: #"{"id":"t","runId":"r1","status":"completed"}"#)
        let final = state.botRows(display: .final).map(\.id)
        #expect(final == ["u", "a"])
        // «messages»: every completed message, the commentary too; never a tool or a thought.
        let messages = state.botRows(display: .messages).map(\.id)
        #expect(messages == ["u", "c1", "a"])
    }

    @Test func aRoutineFinishAfterTheReportStillShowsIt() throws {
        let state = try botState([
            item("u", "user", order: 1, text: "Routine"),
            item("a", "assistant", order: 2, text: "Il resoconto"),
            item("f", "tool", order: 3, title: "mcp__cadrega_routines__routine_finish", extra: #""activity":{"kind":"mcp","tool":"mcp__cadrega_routines__routine_finish"}"#),
        ], turns: #"{"id":"t","runId":"r1","status":"completed"}"#)
        #expect(state.botRows(display: .final).map(\.id) == ["u", "a"])
    }

    @Test func anotherToolAfterTheLastMessageMeansNoAnswerYet() throws {
        let state = try botState([
            item("u", "user", order: 1, text: "Vai"),
            item("c", "assistant", order: 2, text: "Inizio"),
            item("t", "tool", order: 3),
        ], turns: #"{"id":"t","runId":"r1","status":"completed"}"#)
        #expect(state.botRows(display: .final).map(\.id) == ["u"])
    }

    @Test func aTrailingCommentaryIsNeverTakenForTheAnswer() throws {
        let state = try botState([
            item("u", "user", order: 1, text: "Vai"),
            item("c", "assistant", order: 2, text: "Un momento", extra: #""responsePhase":"commentary""#),
        ], turns: #"{"id":"t","runId":"r1","status":"completed"}"#)
        #expect(state.botRows(display: .final).map(\.id) == ["u"])
    }

    @Test func aRunningTurnShowsItsAnswerOnlyWhenWhole() throws {
        let state = try botState([
            item("u", "user", order: 1, text: "Vai"),
            item("a", "assistant", order: 2, status: "running", text: "Sto scri"),
        ], turns: #"{"id":"t","runId":"r1","status":"running"}"#)
        #expect(state.botRows(display: .final).map(\.id) == ["u"])
        #expect(state.botRows(display: .messages).map(\.id) == ["u"])
        #expect(state.botActivity(runID: "r1") == "Sta scrivendo…")
    }

    @Test func messagesSplitByTheProviderShowTogether() throws {
        let state = try botState([
            item("u", "user", order: 1, text: "Vai"),
            item("a1", "assistant", order: 2, text: "Prima metà", extra: #""native":{"messageId":"m"}"#),
            item("a2", "assistant", order: 3, text: "Seconda metà", extra: #""native":{"messageId":"m"}"#),
        ], turns: #"{"id":"t","runId":"r1","status":"completed"}"#)
        #expect(state.botRows(display: .final).map(\.id) == ["u", "a1", "a2"])
    }

    @Test func linesWithOtherBotsRoutinesQuestionsAndFailuresStay() throws {
        let state = try botState([
            item("u", "user", order: 1, text: "Vai"),
            item("bm", "notice", order: 2, text: "A Revisore", extra: #""botMessage":{"to":"Revisore"}"#),
            item("rt", "notice", order: 3, text: "Routine creata", extra: #""routine":{"id":"x"}"#),
            item("q", "tool", order: 4, extra: #""questionnaire":{"state":"pending"}"#),
            item("f", "notice", order: 5, status: "failed", text: "Fallito"),
            item("n", "notice", order: 6, text: "Modello cambiato"),
        ], turns: #"{"id":"t","runId":"r1","status":"running"}"#)
        let rows = state.botRows(display: .final)
        #expect(rows.map(\.id) == ["u", "bm", "rt", "q", "f"])
        if case .question = rows[3] {} else { Issue.record("an open question is a card") }
    }

    @Test func theBotsActivityNamesWhatItDoes() throws {
        let state = try botState([
            item("u", "user", order: 1, text: "Vai"),
            item("t", "tool", order: 2, status: "running", title: "x", extra: #""activity":{"kind":"command","command":"pnpm test\nsecond line"}"#),
        ], turns: #"{"id":"t","runId":"r1","status":"running","phase":"working"}"#)
        #expect(state.botActivity(runID: "r1") == "Sta eseguendo pnpm test")
        #expect(state.botActivity(runID: nil) == "")
        #expect(BotTimeline.activity([], runID: "r9", phase: "waiting_for_agents") == "In attesa…")
    }

    @Test func aBotPicksItsDisplayAsTheDesktopDoes() throws {
        let final = try JSONDecoder().decode(BotProfile.self, from: Data(#"{"name":"Dot","display":"final"}"#.utf8))
        let other = try JSONDecoder().decode(BotProfile.self, from: Data(#"{"name":"Dot"}"#.utf8))
        #expect(BotDisplay(final) == .final)
        #expect(BotDisplay(other) == .messages)
        #expect(BotDisplay(nil) == .messages)
    }

    // MARK: Reconnecting

    @MainActor
    @Test func everyOpenOfTheSocketReadsTheNewestPageAgain() async throws {
        let core = FakeCore()
        core.answers = [
            "bootstrap": LiveCoreTests.bootstrap,
            "sidebar.get": #"{"sidebar":{},"revision":1}"#,
            "models.list": #"{"models":[],"errors":{}}"#,
            "loadout.get": "null",
            "conversation.read": "{}",
            "timeline.page": #"{"items":[{"id":"u","conversationId":"c1","runId":"r1","kind":"user","title":"","text":"ciao","status":"completed","order":1,"seq":1}],"turns":[]}"#,
        ]
        let port = try await core.start()
        defer { core.stop() }
        let computer = Computer(id: "mac", name: "MacBook Pro", kind: .direct)
        computer.attach(CoreEndpoint(baseURL: URL(string: "http://127.0.0.1:\(port)")!, token: "secret", direct: true))
        defer { computer.detach() }
        #expect(await eventually { computer.client != nil })
        let timeline = ChatTimeline(ref: ChatRef(computerID: "mac", conversationID: "c1"))
        timeline.start(on: computer)
        defer { timeline.stop() }
        #expect(await eventually { timeline.loaded && timeline.rows.count == 1 })

        // While the socket is down the Bot answers: nothing of it is pushed to this phone.
        core.answers["timeline.page"] = #"{"items":[{"id":"u","conversationId":"c1","runId":"r1","kind":"user","title":"","text":"ciao","status":"completed","order":1,"seq":1},{"id":"a","conversationId":"c1","runId":"r1","kind":"assistant","title":"","text":"Eccomi","status":"completed","order":2,"seq":3}],"turns":[{"id":"t","runId":"r1","status":"completed"}]}"#
        core.dropSockets()
        #expect(await eventually { timeline.rows.count == 2 })
        #expect(timeline.reloads >= 2)

        // Stopped (the chat left the screen) and started again: read again too.
        timeline.stop()
        let before = timeline.reloads
        timeline.start(on: computer)
        #expect(await eventually { timeline.reloads > before })
    }

    @MainActor
    @Test func aBotsChatShowsOnlyWhatIsSaidUnlessAskedForTheWork() throws {
        let timeline = ChatTimeline(ref: ChatRef(computerID: "mac", conversationID: "c"))
        timeline.merge(try page(#"{"items":[\#([item("u", "user", order: 1, text: "Ciao"), item("t", "tool", order: 2), item("a", "assistant", order: 3, text: "Fatto")].joined(separator: ","))],"turns":[{"id":"t","runId":"r1","status":"completed"}]}"#))
        #expect(timeline.rows.count == 3)
        timeline.botDisplay = .final
        #expect(timeline.rows.map(\.id) == ["u", "a"])
        timeline.showsActivity = true
        #expect(timeline.rows.count == 3)
    }
}
