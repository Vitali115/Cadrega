import Foundation
import Testing
@testable import Cadrega

/// Stage 2 of the polish: the run glyph's schedules and Orchestra's beat against the desktop's own
/// numbers (computed from apps/renderer/src/runProgressGlyphModel.ts and OrchestraMark.tsx), pull
/// request states and colours, the tree of started chats, and whose bubbles are tinted.
@Suite("Stage 2 polish")
struct Stage2PolishTests {
    func chat(_ id: String, _ extra: [String: JSONValue] = [:]) -> Conversation {
        var object: [String: JSONValue] = ["id": .string(id), "title": .string(id), "cwd": "/w/app", "provider": "claude", "state": "completed", "updatedAt": 1_000]
        for (key, value) in extra { object[key] = value }
        return try! JSONValue.object(object).decode(Conversation.self)
    }

    // MARK: Run glyph

    @Test func aRunPlaysTheDesktopsSchedule() {
        typealias G = RunProgressGlyph
        #expect(G.mode("run-1") == .mixed)
        #expect(G.mode("run-2") == .classic)
        #expect(G.mode("k200") == .classic)
        // (key, elapsed) → index, variant, cycles, start, end; as the desktop's model answers.
        let expected: [(String, Double, Int, G.Variant, Int, Double, Double)] = [
            ("run-1", 0, 0, .cubic, 76, 0, 197_600),
            ("run-1", 500_000, 2, .progressive, 47, 411_800, 534_000),
            ("run-1", 3_600_000, 20, .progressive, 79, 3_504_800, 3_710_200),
            ("started:unknown", 500_000, 3, .opticalWeightYoyo, 57, 494_000, 733_400),
            ("a", 3_600_000, 19, .cubic, 65, 3_510_800, 3_679_800),
            ("città-è", 130_000, 0, .inverted, 92, 0, 239_200),
            ("run-17", 3_600_000, 22, .progressiveYoyo, 47, 3_577_800, 3_775_200),
            ("0f3c9a52-7b1e-4c1d-9a3e-2f6f0c7d1e55", 500_000, 2, .progressive, 73, 397_800, 587_600),
        ]
        for (key, at, index, variant, cycles, start, end) in expected {
            let segment = G.segment(key, at: at)
            #expect(segment == G.Segment(index: index, variant: variant, cycleCount: cycles, startMs: start, endMs: end), "\(key) at \(at)")
            // Whole cycles, two to four minutes, and never the variant before it again.
            #expect(segment.durationMs >= G.minSegmentMs && segment.durationMs <= G.maxSegmentMs)
            if segment.index > 0 { #expect(G.segment(key, at: segment.startMs - 1).variant != segment.variant) }
        }
        // The same key, the same schedule, every time.
        #expect(G.segment("run-1", at: 500_000) == G.segment("run-1", at: 500_000))
        #expect(G.runKey(runID: " r9 ", startedAt: 5) == "r9")
        #expect(G.runKey(runID: nil, startedAt: 1_733_300_000_000) == "started:1733300000000")
        #expect(G.runKey(runID: "", startedAt: nil) == "started:unknown")
    }

    @Test func aFrameIsTheDesktopsGlyphAndScale() {
        typealias G = RunProgressGlyph
        #expect(G.glyphs.count == 13 && G.glyphs.first == "❘" && G.glyphs.last == "▟")
        #expect(G.classicFrame(at: 0) == G.Frame(glyph: "❘", glyphIndex: 0, scale: 1))
        #expect(G.classicFrame(at: 125).glyph == "❙")
        #expect(G.classicFrame(at: 1600).glyphIndex == 0)
        let expected: [(G.Variant, Double, Int, String, Double)] = [
            (.progressive, 650, 3, "▖", 0.79), (.opticalWeight, 1300, 6, "▙", 1.21), (.inverted, 2000, 9, "▜", 0.776923),
            (.progressiveYoyo, 1000, 6, "▙", 0.981317), (.progressiveYoyo, 3200, 6, "▙", 0.981317),
            (.opticalWeightYoyo, 900, 4, "▗", 1.0225), (.cubic, 1900, 9, "▜", 1.246919), (.cubic, -5, 0, "❘", 0.62),
        ]
        for (variant, at, index, glyph, scale) in expected {
            let frame = G.frame(variant, at: at)
            #expect(frame.glyphIndex == index && frame.glyph == glyph, "\(variant) at \(at)")
            #expect(abs(frame.scale - scale) < 0.000_001, "\(variant) at \(at): \(frame.scale)")
        }
        // At rest and under Reduce Motion: ▚, still.
        #expect(G.restFrame.glyph == "▚" && G.glyphs[G.restFrame.glyphIndex] == "▚" && G.restFrame.scale == 1)
        // A classic run never scales; a mixed one follows its segment.
        #expect(G.frame(runKey: "run-2", at: 125) == G.classicFrame(at: 125))
        #expect(G.frame(runKey: "run-1", at: 1900) == G.frame(.cubic, at: 1900))
    }

    // MARK: Orchestra's beat

    @Test func aBeatBreathesAndTurnsAsTheDesktops() {
        #expect(OrchestraBeat.beatMs == 3000 && OrchestraBeat.turnMs == 1500 && OrchestraBeat.breathMs == 1600)
        let expected: [(Double, Double, Double, Double)] = [
            (0, 180, 0, 0), (200, 180, 0.129162, 92.6744), (400, 180, 0.5, 152.825), (750, -180, 0.992413, -195.7321),
            (800, 180, 1, 197.0827), (1200, 180, 0.5, 187.6454), (1499, 180, 0.031754, 180.0001), (1500, 180, 0.031114, 0),
            (1600, 180, 0, 0), (2500, 180, 0, 0),
        ]
        for (ms, turn, k, angle) in expected {
            let beat = OrchestraBeat.at(ms, turn: turn)
            #expect(abs(beat.k - k) < 0.000_001, "k at \(ms): \(beat.k)")
            #expect(abs(beat.angle - angle) < 0.0001, "angle at \(ms): \(beat.angle)")
        }
        // The spring goes past half a turn and comes back to it.
        #expect(OrchestraBeat.at(800, turn: 180).angle > 180)
        #expect(OrchestraBeat.ringPath(0) == OrchestraBeat.squircle)
        #expect(OrchestraBeat.ringPath(1) == OrchestraBeat.circle)
        #expect(OrchestraBeat.ringPath(0.5) == "M12 3c6.085 0 9 2.915 9 9s-2.915 9-9 9-9-2.915-9-9 2.915-9 9-9")
    }

    @Test func aChainOfBeatsRestsBetweenThem() {
        // 1.7 s into a beat it has come to rest; the next begins at 3 s; a turn is half a turn either way.
        #expect(OrchestraBeat.phase(now: 101.7, start: 100).moving == false)
        #expect(OrchestraBeat.phase(now: 103.4, start: 100).moving == true)
        #expect(abs(OrchestraBeat.phase(now: 103.4, start: 100).k - OrchestraBeat.at(400, turn: 180).k) < 1e-6)
        #expect(Set((0..<64).map { OrchestraBeat.turn(beat: $0) }) == [180, -180])
        #expect(OrchestraBeat.turn(beat: 7, seed: 3) == OrchestraBeat.turn(beat: 7, seed: 3))
        // The schedule draws thirty frames a second through the motion, then jumps to the next beat.
        let start = Date(timeIntervalSince1970: 1_000)
        let dates = Array(BeatSchedule.Entries(start: start, from: start).prefix(BeatSchedule.Entries.frames + 2)).map { $0.timeIntervalSince(start) }
        #expect(dates[0] == 0 && abs(dates[1] - 1.0 / 30) < 1e-6)
        #expect(dates[BeatSchedule.Entries.frames - 1] >= OrchestraBeat.motionMs / 1000)
        #expect(abs(dates[BeatSchedule.Entries.frames] - 3) < 1e-6)
    }

    // MARK: Pull requests

    func pr(_ extra: [String: JSONValue]) -> PullRequest {
        var object: [String: JSONValue] = ["url": "https://github.com/o/r/pull/12", "host": "github.com", "repository": "o/r", "number": 12, "title": "T", "state": "open", "isDraft": false, "syncedAt": 5]
        for (key, value) in extra { object[key] = value }
        return try! JSONValue.object(object).decode(PullRequest.self)
    }

    @Test func aPullRequestWearsTheDesktopsStateAndColours() {
        #expect(pr([:]).visual == .open)
        #expect(pr(["isDraft": true]).visual == .draft)
        #expect(pr(["state": "merged"]).visual == .merged)
        #expect(pr(["state": "closed", "checks": "failing"]).visual == .closed)
        // Read with its checks: ready, successful, in progress, failing.
        #expect(pr(["checks": "passing", "mergeable": "mergeable", "mergeState": "CLEAN"]).visual == .ready)
        #expect(pr(["checks": "pending", "mergeable": "mergeable", "mergeState": "UNSTABLE"]).visual == .ready)
        #expect(pr(["checks": "passing", "mergeable": "mergeable", "mergeState": "BLOCKED"]).visual == .successful)
        #expect(pr(["checks": "pending"]).visual == .inProgress)
        #expect(pr(["checks": .null]).visual == .inProgress)
        #expect(pr(["checks": "failing"]).visual == .failing)
        #expect(pr(["checks": "passing", "mergeable": "conflicting"]).visual == .failing)
        // A draft's checks do not make it a dot; a state nobody knows draws as closed.
        #expect(pr(["isDraft": true, "checks": "failing"]).visual == .draft)
        #expect(pr(["state": "__proto__"]).visual == .closed)

        #expect(PullRequestVisual.merged.tone == .purple && PullRequestVisual.closed.tone == .red)
        #expect(PullRequestVisual.allCases.filter { $0 != .merged && $0 != .closed }.allSatisfy { $0.tone == .grey })
        #expect(PullRequestVisual.ready.dot == .green && PullRequestVisual.successful.dot == .green)
        #expect(PullRequestVisual.inProgress.dot == .yellow && PullRequestVisual.failing.dot == .red && PullRequestVisual.open.dot == nil)
        #expect(PullRequestVisual.failing.glyph == .dot && PullRequestVisual.draft.glyph == .draft)
        // pull-requests.css, dark and light.
        #expect(PullRequestTone.purple.color(dark: true).hex == 0xAD7BF9 && PullRequestTone.purple.color(dark: false).hex == 0x924FF7)
        #expect(PullRequestTone.red.color(dark: true).hex == 0xFF6764 && PullRequestTone.red.color(dark: false).hex == 0xE02E2A)
        #expect(PullRequestTone.green.color(dark: true).hex == 0x40C977 && PullRequestTone.green.color(dark: false).hex == 0x00A240)
        #expect(PullRequestTone.yellow.color(dark: true).hex == 0xFFD240 && PullRequestTone.yellow.color(dark: false).hex == 0xD9A400)
        #expect(PullRequestTone.grey.color(dark: true) == (0xFCFCFC, 0.58) && PullRequestTone.grey.color(dark: false) == (0x1F1F1F, 0.5))
    }

    @Test func aChatShowsItsCurrentPullRequest() {
        func linked(_ number: Double, _ extra: [String: JSONValue]) -> JSONValue {
            var object: [String: JSONValue] = ["url": .string("https://github.com/o/r/pull/\(Int(number))"), "number": .number(number), "state": "open", "isDraft": false, "syncedAt": 1]
            for (key, value) in extra { object[key] = value }
            return ["source": "branch", "pullRequest": .object(object)]
        }
        let map = PullRequests.map(["c": [linked(1, ["state": "merged", "updatedAt": 90]), linked(2, ["isDraft": true, "updatedAt": 80]), linked(3, ["updatedAt": 10]), "junk"], "bad": "x"])
        #expect(map["c"]?.count == 3 && map["bad"] == [])
        // The open one ready for review, else any open one, else the one updated last.
        #expect(PullRequests.current(map["c"])?.pullRequest.number == 3)
        #expect(PullRequests.current(Array(map["c"]!.prefix(2)))?.pullRequest.number == 2)
        #expect(PullRequests.current(Array(map["c"]!.prefix(1)))?.pullRequest.number == 1)
        #expect(PullRequests.current([]) == nil)
        // A push changes the chats it names; an empty list takes the chat's away.
        let merged = PullRequests.merge(map, ["c": [], "d": map["c"]!])
        #expect(merged["c"] == nil && merged["d"]?.count == 3)

        let bootstrap = try! JSONValue.object(["conversations": [], "pullRequests": ["c": [linked(7, [:])]]]).decode(Bootstrap.self)
        #expect(bootstrap.pullRequests["c"]?.first?.pullRequest.number == 7)
        if case .pullRequests(let pushed) = Push.decode(text: #"{"type":"pullRequests","conversations":{"c":[{"source":"agent","pullRequest":{"url":"u","number":4,"state":"closed"}}]}}"#) {
            #expect(pushed["c"]?.first?.pullRequest.visual == .closed && pushed["c"]?.first?.source == "agent")
        } else { Issue.record("not a pullRequests push") }

        let rows = ChatLists.entries([ComputerChats(computerID: "m", computerName: "Mac", conversations: [chat("c"), chat("x")], sidebar: SidebarState(), approvals: [], pullRequests: map)])
        #expect(rows.first { $0.conversation.id == "c" }?.pullRequest?.number == 3)
        #expect(rows.first { $0.conversation.id == "c" }?.pullRequests == 3)
        #expect(rows.first { $0.conversation.id == "x" }?.pullRequest == nil)
    }

    // MARK: Orchestra

    @MainActor @Test func startedChatsStandUnderTheirStarter() throws {
        func started(_ id: String, parent: String, at: Double, _ link: [String: JSONValue] = [:], _ extra: [String: JSONValue] = [:]) -> Conversation {
            var orchestra: [String: JSONValue] = ["parent": .string(parent), "root": "root", "depth": 1, "key": .string("k-\(id)"), "context": "prompt"]
            for (key, value) in link { orchestra[key] = value }
            var object = extra
            object["orchestra"] = .object(orchestra)
            object["createdAt"] = .number(at)
            return chat(id, object)
        }
        let conversations = [
            chat("root"),
            started("b", parent: "root", at: 20, ["role": "tests", "live": ["runId": "r", "turnId": "t", "startedAt": 5]], ["runId": "r", "state": "running"]),
            started("a", parent: "root", at: 10, ["role": "review", "shown": true, "report": ["status": "completed", "at": 9, "read": true]]),
            started("a1", parent: "a", at: 30, ["pending": ["text": "go", "at": 3]]),
            started("c", parent: "root", at: 40, ["report": ["status": "failed", "at": 9, "failure": ["class": "auth"]]]),
            chat("other"),
        ]
        let link = conversations[1].orchestra
        #expect(link?.parent == "root" && link?.key == "k-b" && link?.role == "tests" && link?.isLive == true && link?.atWork == true)
        #expect(conversations[2].orchestraShown == true && conversations[1].isHiddenStarted && conversations[0].orchestra == nil)

        // By starter, in the order they were made; the tree depth first.
        let children = OrchestraTree.children(conversations)
        #expect(children["root"]?.map(\.id) == ["a", "b", "c"] && children["a"]?.map(\.id) == ["a1"] && children["other"] == nil)
        let tree = OrchestraTree.started(under: "root", children: children)
        #expect(tree.map(\.id) == ["a", "a1", "b", "c"])
        #expect(tree.map(\.depth) == [0, 1, 0, 0])
        #expect(tree.map(\.state) == [.completed, .queued, .running, .failed])
        #expect(tree.map(\.label) == ["review", "k-a1", "tests", "k-c"])
        #expect(StartedState.running.word == "Al lavoro" && StartedState.queued.word == "In coda" && StartedState.failed.word == "Non riuscita")

        // The starter's mark: four chats, one working, the failure that wants a sign-in is for the person.
        let mark = OrchestraTree.indicators(conversations)["root"]
        #expect(mark?.count == 4 && mark?.working == true && mark?.active == 3)
        #expect(mark?.forYou == 1 && mark?.wants == true && mark?.number == 1)
        #expect(OrchestraTree.indicators(conversations)["a"]?.number == 1)

        // The lists carry the tree on the starter's row, and keep a hidden started chat out of the rows.
        var computer = ComputerChats(computerID: "m", computerName: "Mac", conversations: conversations, sidebar: SidebarState(), approvals: [])
        #expect(Set(ChatLists.entries([computer]).map(\.conversation.id)) == ["root", "a", "other"])
        computer.topLevelOnly = true
        let rows = ChatLists.entries([computer])
        #expect(Set(rows.map(\.conversation.id)) == ["root", "other"])
        let parent = try #require(rows.first { $0.conversation.id == "root" })
        #expect(parent.started.map(\.id) == ["a", "a1", "b", "c"])
        let folds = OrchestraFolds()
        #expect(!folds.isOpen(parent))
        folds.toggle(parent)
        #expect(folds.isOpen(parent))
        folds.toggle(parent)
        #expect(!folds.isOpen(parent))
        #expect(rows.first { $0.conversation.id == "other" }?.orchestra == nil)
    }

    @Test func theFooterLineSaysWhatStillWorks() throws {
        let raw = #"""
        [{"id":"e1","conversationId":"c","runId":"r","kind":"agent","name":"Explore","status":"running","startSeq":3,"lastActivity":"Reading a.ts","activations":[{"prompt":"Find it"}]},
         {"id":"e2","kind":"background-command","name":"Agent","status":"running","startSeq":1,"command":"npm test"},
         {"id":"e3","kind":"agent","name":"Old","status":"completed","startSeq":2},
         {"id":"e4","kind":"agent","name":"review","status":"running","startSeq":5,"chat":{"id":"k1","key":"review","title":"Review","provider":"codex","role":"review","state":"running","doing":"Reading","spent":{"tokens":1200,"cost":0.42},"branch":{"tokens":5300,"cost":1.5}}},
         {"id":"e5","kind":"agent","name":"tests","status":"running","startSeq":4,"chat":{"id":"k2","key":"tests","state":"running","asks":true,"question":"Which?"}},
         {"id":"e6","kind":"agent","name":"gone","status":"failed","startSeq":6,"chat":{"id":"k3","key":"gone","state":"failed","unread":true}},
         {"id":"e7","kind":"agent","name":"memo","status":"running","startSeq":7,"chat":{"id":"k4","key":"memo","state":"running","elsewhere":"orig"}}]
        """#
        let executions = try JSONDecoder().decode(LossyArray<ExecutionSummary>.self, from: Data(raw.utf8)).elements
        #expect(executions.count == 7 && executions[0].prompt == "Find it" && executions[0].doing == "Reading a.ts")
        #expect(executions[1].displayName == "Comando in background" && executions[1].isProcess)
        let line = WorkLine(executions)
        // Its own agents first, then its processes; the chats at work, the failure that is news; no memory of a fork.
        #expect(line.own.map(\.id) == ["e1", "e2"])
        #expect(line.chats.map(\.id) == ["e5", "e4", "e6"])
        #expect(line.words == "1 subagente · 1 processo · 1 chat al lavoro · 1 chiede una risposta · 1 non riuscita")
        #expect(WorkLine([executions[2]]).isEmpty)

        let nodes = OrchestraTree.nodes(executions)
        #expect(nodes.map(\.id) == ["k2", "k1", "k3"])
        #expect(nodes.map(\.state) == [.approval, .running, .failed])
        #expect(nodes[1].chat.used?.figure == "$1.50" && nodes[1].chat.role == "review" && nodes[1].chat.provider == .codex)
        // What `orchestra.chats` read puts each chat's own under it, and the rows stay live.
        let read = try JSONDecoder().decode(OrchestraChats.self, from: Data(#"{"chats":[{"id":"k1","key":"review","state":"completed","under":[{"id":"k9","key":"deep","state":"queued"}]}],"tree":{"chats":{"used":3,"limit":24,"more":0},"atOnce":{"working":2,"queued":1,"limit":4},"spent":{"tokens":9000,"cost":2}}}"#.utf8))
        let whole = OrchestraTree.flatten(OrchestraTree.nodes(executions, read: read.chats))
        #expect(whole.map(\.id) == ["k1", "k9", "k2", "k3"] && whole.map(\.depth) == [0, 1, 0, 0])
        #expect(whole[0].state == .running && whole[1].state == .queued)
        #expect(read.tree?.chatsUsed == 3 && read.tree?.working == 2 && read.tree?.spent?.figure == "$2.00")
        #expect(OrchestraSpent.count(4000) == "4K" && OrchestraSpent.count(1_250_000) == "1.3M" && OrchestraSpent.count(812) == "812")

        if case .executions(let id, let pushed) = Push.decode(text: #"{"type":"executions","conversationId":"c","executions":"# + raw + "}") {
            #expect(id == "c" && pushed.count == 7)
        } else { Issue.record("not an executions push") }
    }

    @Test func messagesBetweenChatsAreCardsNotBubbles() throws {
        func item(_ json: String) throws -> TimelineItem { try JSONDecoder().decode(TimelineItem.self, from: Data(json.utf8)) }
        let task = try item(#"{"id":"1","kind":"user","text":"Whole task, longer than the message.","botMessage":{"direction":"in","peers":["p"],"text":"Whole task","hop":0,"kind":"task"}}"#)
        let call = try item(#"{"id":"2","kind":"tool","title":"orchestra_send","activity":{"kind":"mcp","server":"cadrega_orchestra","tool":"mcp__cadrega_orchestra__orchestra_send"}}"#)
        let sent = try item(#"{"id":"3","kind":"notice","botMessage":{"direction":"out","peers":["k"],"text":"**Fix the build.** Then report.","hop":0,"kind":"message","call":"2","cut":true}}"#)
        let note = try item(#"{"id":"4","kind":"user","text":"[Orchestra: \"Review\" (key review), a chat you started, has ended. This message is from Cadrega, not from the person.]\n\n## Report\nAll good."}"#)
        let person = try item(#"{"id":"5","kind":"user","text":"Thanks [not a note]"}"#)

        #expect(ChatMessage(task)?.incoming == true && ChatMessage(task)?.kind == .task && ChatMessage(task)?.text == "Whole task, longer than the message.")
        #expect(ChatMessage(sent)?.kind?.label == "Messaggio" && ChatMessage(sent)?.essence.title == "Fix the build." && ChatMessage(sent)?.cut == true)
        #expect(ChatMessage(person) == nil)
        #expect(call.activity?.orchestraTool == "orchestra_send")
        let notice = OrchestraNotice(note.text)
        #expect(notice?.title == "Review" && notice?.key == "review" && notice?.isTask == false)
        #expect(notice?.body == "## Report\nAll good." && notice?.line.hasSuffix("has ended.") == true)
        #expect(OrchestraNotice("[Task from the chat \"X\" (id abc), given to you]\nDo it")?.isTask == true)
        #expect(OrchestraNotice(person.text) == nil)

        var state = TimelineState(conversationID: "")
        let page = try JSONDecoder().decode(TimelinePage.self, from: JSONEncoder().encode(["items": [task, call, sent, note, person]]))
        state.merge(page, older: false)
        // The card stands for its own tool call; Orchestra's note is no bubble; the person's message is.
        #expect(state.rows.map(\.id) == ["1", "3", "4", "5"])
        if case .message = state.rows[0], case .message = state.rows[1], case .orchestra = state.rows[2], case .user = state.rows[3] {} else { Issue.record("wrong rows: \(state.rows)") }
        #expect(RunStatus.words([]) == "Thinking" && RunStatus.words([], phase: "waiting_for_agents") == "In attesa")
    }

    // MARK: Bubbles

    @Test func onlyABotsChatTintsThePersonsBubbles() {
        func bot(_ shape: String, _ color: String, photo: String = "", _ extra: [String: JSONValue] = [:]) -> Conversation {
            var object = extra
            object["bot"] = ["name": "Segretario", "shape": .string(shape), "color": .string(color), "photo": .string(photo)]
            return chat("b", object)
        }
        // A chat: neutral, light and dark.
        #expect(UserBubbleTint.colors(for: chat("c"), dark: true) == nil)
        #expect(UserBubbleTint.colors(for: chat("c"), dark: false) == nil)
        #expect(UserBubbleTint.colors(for: nil, dark: true) == nil)
        // A Bot's chat: the Bot's own hue, the desktop's bubble step, light text on both grounds.
        #expect(UserBubbleTint.colors(for: bot("hex", "violet"), dark: true) == .init(fill: 0x7845D7, text: 0xF5F5F5))
        #expect(UserBubbleTint.colors(for: bot("hex", "violet"), dark: false) == .init(fill: 0x7442D1, text: 0xFFFFFF))
        // «original» reads as the character's hue; a colour nobody knows as blue.
        #expect(UserBubbleTint.colors(for: bot("claude-code", "original"), dark: true)?.fill == 0xCD5309)
        #expect(UserBubbleTint.colors(for: bot("squint", "original"), dark: false)?.fill == 0x126FD4)
        #expect(UserBubbleTint.colors(for: bot("hex", "teal"), dark: true)?.fill == 0x116DD2)
        // Black, grey, a photo, a group: the neutral bubble.
        #expect(UserBubbleTint.colors(for: bot("hex", "black"), dark: true) == nil)
        #expect(UserBubbleTint.colors(for: bot("nova", "original"), dark: true) == nil)
        #expect(UserBubbleTint.colors(for: bot("hex", "red", photo: "p.png"), dark: true) == nil)
        #expect(UserBubbleTint.colors(for: bot("hex", "red", ["group": ["members": ["a", "b"]]]), dark: true) == nil)
    }
}
