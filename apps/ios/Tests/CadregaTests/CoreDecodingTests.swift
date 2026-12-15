import Foundation
import Testing
import Security
@testable import Cadrega

/// The core's answers and pushes read as crates/core-client reads them (its own tests' cases).
@Suite("Core decoding")
struct CoreDecodingTests {
    func json(_ text: String) -> Data { Data(text.utf8) }

    @Test func seedMigrationPreservesIdentityAndAccessibility() throws {
        let service = "test.connect.identity." + UUID().uuidString
        let query = Vault.query(service, "ed25519")
        defer { SecItemDelete(query as CFDictionary) }
        let seed = try Vault.readSeed(service: service)
        #expect(seed.count == 32)
        func accessibility() throws -> String? {
            var lookup = query
            lookup[kSecReturnAttributes as String] = true
            var attributes: CFTypeRef?
            try Vault.check(SecItemCopyMatching(lookup as CFDictionary, &attributes))
            return (attributes as? [String: Any])?[kSecAttrAccessible as String] as? String
        }
        #expect(try accessibility() == kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String)
        try Vault.check(SecItemUpdate(query as CFDictionary,
            [kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly] as CFDictionary))
        #expect(try Vault.readSeed(service: service) == seed)
        #expect(try accessibility() == kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String)
    }

    @Test func unrepresentableWireNumbersDoNotTrap() throws {
        let bootstrap = try JSONDecoder().decode(Bootstrap.self, from: json(#"{"conversations":[],"maxRuns":1e200}"#))
        #expect(bootstrap.maxRuns == nil)
        let file = try JSONDecoder().decode(SpazioFileRef.self, from: json(#"{"id":"f","name":"F","size":1e200}"#))
        #expect(file.byteCount == 0)
    }

    @Test func aConversationReadsWithOnlyItsRequiredFields() throws {
        let chat = try JSONDecoder().decode(Conversation.self, from: json("""
        {"id":"c1","title":"New chat","cwd":"/tmp","provider":"claude","model":"","state":"idle","runId":null,
         "updatedAt":1730000000000,"createdAt":1730000000000,"somethingNew":{"nested":true}}
        """))
        #expect(chat.provider == .claude)
        #expect(chat.state == .idle)
        #expect(chat.updatedAt == 1_730_000_000_000)
        #expect(chat.runID == nil)
        #expect(!chat.unseen)
    }

    @Test func valuesThisAppDoesNotKnowDoNotFailAChat() throws {
        let chat = try JSONDecoder().decode(Conversation.self, from: json("""
        {"id":"c1","title":"t","cwd":"/","provider":"newcomer","state":"dreaming","runId":"r","updatedAt":2,"turnEndedAt":5,"readAt":3,"turnStartedAt":"soon"}
        """))
        #expect(chat.provider.rawValue == "newcomer")
        #expect(chat.state.rawValue == "dreaming")
        #expect(chat.unseen)
        #expect(chat.turnStartedAt == nil)
    }

    @Test(arguments: [
        ("{}", UInt64(0), UInt64(0)),
        (#"{"turnEndedAt":50,"readAt":10}"#, 1, 0),
        (#"{"turnEndedAt":50}"#, 1, 0),
        (#"{"turnEndedAt":50,"readAt":90}"#, 1, 1),
        (#"{"bot":{"name":"B"},"turnEndedAt":50,"readAt":10}"#, 0, 0),
        (#"{"bot":{"name":"B"},"preview":{"text":"","at":50},"readAt":10}"#, 1, 0),
        (#"{"turnEndedAt":50,"readAt":90,"outcome":2,"seen":1}"#, 2, 1),
        (#"{"outcome":2,"seen":7}"#, 2, 2),
        (#"{"outcome":2,"seen":"x"}"#, 2, 0),
    ])
    func aRecordWithoutItsPairReadsAsWire4sMigration(extra: String, outcome: UInt64, seen: UInt64) throws {
        var object = try JSONDecoder().decode([String: JSONValue].self, from: json(extra))
        for (key, value) in ["id": "c", "title": "t", "cwd": "/", "provider": "codex", "state": "completed", "updatedAt": 1] as [String: JSONValue] { object[key] = value }
        let chat = try JSONValue.object(object).decode(Conversation.self)
        #expect(chat.outcome == outcome)
        #expect(chat.seen == seen)
    }

    @Test func aChatThatDoesNotReadLeavesTheOthersInTheBootstrap() throws {
        let boot = try JSONDecoder().decode(Bootstrap.self, from: json("""
        {"conversations":[
          {"id":"a","title":"t","cwd":"/","provider":"claude","state":"idle","updatedAt":1},
          {"id":"broken","title":"t","cwd":"/","provider":"claude","state":"idle","updatedAt":"yesterday"},
          {"title":"no id"},
          {"id":"b","title":"t","cwd":"/","provider":"claude","state":"idle","updatedAt":1}],
         "approvals":[],"defaultCwd":"/","providers":[{"id":"claude","label":"Claude","available":true}],"machine":"toaster"}
        """))
        #expect(boot.conversations.map(\.id) == ["a", "b"])
        #expect(boot.machine == nil)
        #expect(boot.providers.first?.id == .claude)
        // What is not a list of chats at all is no bootstrap.
        #expect(throws: (any Error).self) { try JSONDecoder().decode(Bootstrap.self, from: json(#"{"conversations":{},"approvals":[],"defaultCwd":"/","providers":[]}"#)) }
    }

    @Test func aStartedChatIsHiddenUnlessShown() throws {
        let base = #""id":"c1","title":"t","cwd":"/","provider":"codex","state":"idle","updatedAt":1"#
        let hidden = try JSONDecoder().decode(Conversation.self, from: json("{\(base),\"orchestra\":{\"parent\":\"p\",\"live\":{\"runId\":\"r\"}}}"))
        #expect(hidden.isHiddenStarted && hidden.orchestraAtWork)
        let shown = try JSONDecoder().decode(Conversation.self, from: json("{\(base),\"orchestra\":{\"parent\":\"p\",\"shown\":true}}"))
        #expect(!shown.isHiddenStarted && !shown.orchestraAtWork)
        let broken = try JSONDecoder().decode(Conversation.self, from: json("{\(base),\"orchestra\":{\"parent\":5}}"))
        #expect(broken.orchestraShown == nil)
    }

    @Test func approvalsReadTheirChoicesAndQuestions() throws {
        let permission = try JSONDecoder().decode(Approval.self, from: json("""
        {"id":"a","conversationId":"c1","runId":"r","title":"Bash","createdAt":1500,
         "options":[{"id":"deny","label":"Nega","allow":false,"scope":"once"},{"id":"session","label":"Per la sessione","allow":true,"scope":"session"}]}
        """))
        #expect(permission.isPermission)
        #expect(permission.choices.map(\.id) == ["deny", "session"])
        #expect(permission.createdAt == 1500)
        let plain = try JSONDecoder().decode(Approval.self, from: json(#"{"id":"a","conversationId":"c1","runId":"r","title":"Bash","createdAt":null}"#))
        #expect(plain.choices == PermissionOption.once)
        #expect(plain.createdAt == nil)
        let questions = try JSONDecoder().decode(Approval.self, from: json("""
        {"id":"q","conversationId":"c1","runId":"r","title":"Domande","questions":[{"id":"q1","question":"Quale?","options":["A","B"],"multiSelect":true},{"broken":1}]}
        """))
        #expect(!questions.isPermission)
        #expect(questions.questions.map(\.id) == ["q1"])
    }

    @Test func pushesReadByTheirType() throws {
        let events = Push.decode(text: """
        {"type":"events","events":[
          {"type":"conversation","conversation":{"id":"c1","title":"t","cwd":"/","provider":"demo","state":"idle","updatedAt":1},"seq":7},
          {"type":"item.delta","conversationId":"c1","itemId":"i","text":"hi","seq":8,"context":{"turnId":"t","runId":"r","scope":"agent-1"}},
          {"type":"item.start","item":{"conversationId":"c2"},"seq":9},
          {"type":"outbox.updated","conversationId":"c1","seq":10}]}
        """)
        guard case .events(let list) = events else { Issue.record("not events: \(events)"); return }
        #expect(list.count == 4)
        if case .conversation(let chat) = list[0].event { #expect(chat.id == "c1") } else { Issue.record("not a conversation") }
        if case .itemDelta(let chat, let item, let text) = list[1].event { #expect((chat, item, text) == ("c1", "i", "hi")) } else { Issue.record("not a delta") }
        #expect(list[1].scope == "agent-1")
        // An item.start without its record's fields is kept, and says which chat it was for.
        if case .other(let kind, let chat) = list[2].event { #expect(kind == "item.start" && chat == "c2") } else { Issue.record("not kept") }
        if case .other(let kind, _) = list[3].event { #expect(kind == "outbox.updated") } else { Issue.record("not other") }

        guard case .sidebar(let state, let revision, _) = Push.decode(text: #"{"type":"sidebar","revision":4,"sidebar":{"pinned":["a"],"later":[{"id":"a","at":1764547200000,"until":1764583200000,"note":"riprendere"},{"id":"b","at":1},{"id":"a","at":5},{"id":""}]}}"#) else {
            Issue.record("not a sidebar"); return
        }
        #expect(revision == 4)
        #expect(state.pinned == ["a"])
        #expect(state.later == [LaterEntry(id: "a", at: 1_764_547_200_000, until: 1_764_583_200_000, note: "riprendere"), LaterEntry(id: "b", at: 1)])
        if case .storageFailure(let why) = Push.decode(text: #"{"type":"reset","error":"archivio"}"#) { #expect(why == "archivio") } else { Issue.record("not a failure") }
        if case .reset = Push.decode(text: #"{"type":"reset"}"#) {} else { Issue.record("not a reset") }
        if case .other = Push.decode(text: #"{"type":"accounts","only":"needs"}"#) {} else { Issue.record("needs alone is no change of accounts") }
        if case .accounts = Push.decode(text: #"{"type":"accounts"}"#) {} else { Issue.record("not accounts") }
        if case .approvals(let list) = Push.decode(text: #"{"type":"approvals","approvals":[{"id":"a","conversationId":"c","runId":"r","title":"x"}]}"#) {
            #expect(list.count == 1)
        } else { Issue.record("not approvals") }
    }

    @Test func halfASurrogatePairReadsAsTheReplacementCharacter() throws {
        let read = { (text: String) in try JSONDecoder().decode([String: String].self, from: mendSurrogates(Data(text.utf8))) }
        #expect(try read(#"{"title":"Plan \ud83d"}"#)["title"] == "Plan \u{fffd}")
        #expect(try read(#"{"title":"\uDE00 plan"}"#)["title"] == "\u{fffd} plan")
        #expect(try read(#"{"title":"\ud83d\ude00 and \u00e9"}"#)["title"] == "😀 and é")
        #expect(try read(#"{"path":"C:\\ud83d\\"}"#)["path"] == #"C:\ud83d\"#)
        // A push whose chat title was cut in half an emoji is read, not dropped.
        let push = Push.decode(text: #"{"type":"events","events":[{"type":"conversation","seq":1,"conversation":{"id":"c1","title":"Plan \ud83d","cwd":"/","provider":"demo","state":"idle","updatedAt":1}}]}"#)
        guard case .events(let list) = push, case .conversation(let chat) = list[0].event else { Issue.record("dropped"); return }
        #expect(chat.title == "Plan \u{fffd}")
    }

    @Test func theCoresAddressReadsAsItPrintsIt() {
        let endpoint = CoreEndpoint.parse("Cadrega 3: http://127.0.0.1:51234/#ab12")
        #expect(endpoint?.baseURL.absoluteString == "http://127.0.0.1:51234")
        #expect(endpoint?.token == "ab12")
        #expect(endpoint?.direct == true)
        #expect(CoreEndpoint.parse("http://127.0.0.1:51234#ab12")?.token == "ab12")
        #expect(CoreEndpoint.parse("http://localhost:51234/#ab12") == nil)
        #expect(CoreEndpoint.parse("http://127.0.0.1:51234/") == nil)
        #expect(CoreEndpoint.parse("http://127.0.0.1:51234/#") == nil)
    }

    @Test func aCommandPutsTheMethodAmongItsParameters() throws {
        let body = try JSONDecoder().decode(JSONValue.self, from: CoreClient.body("conversation.read", ["conversationId": "c", "through": 3]))
        #expect(body == ["method": "conversation.read", "conversationId": "c", "through": 3])
        // Whole numbers go as integers, as zod's int() wants them.
        #expect(String(decoding: try JSONEncoder().encode(JSONValue.number(3)), as: UTF8.self) == "3")
        #expect(throws: CoreError.self) { try CoreClient.body("run.start", ["text": .string(String(repeating: "x", count: CoreClient.rpcLimit))]) }
    }

    @Test func theRowsOpsGoAsTheReducerReadsThem() {
        #expect(SidebarOp.pin(id: "a", pinned: true).json == ["type": "chat.pin", "id": "a", "pinned": true])
        #expect(SidebarOp.remind(id: "a", until: nil, at: 10.4).json == ["type": "chat.remind", "id": "a", "until": nil, "at": 10])
        #expect(SidebarOp.later(id: "a", later: true, at: 7).json == ["type": "chat.later", "id": "a", "later": true, "at": 7])
        #expect(SidebarOp.pin(id: "a", pinned: true).isFlag && !SidebarOp.later(id: "a", later: true, at: 1).isFlag)
    }

    @Test func theReducerMovesARowAsTheCoreWill() {
        var state = SidebarState(pinned: ["b"])
        do { let changed = state.apply(.pin(id: "a", pinned: true)); #expect(changed) }
        #expect(state.pinned == ["a", "b"])
        do { let changed = state.apply(.pin(id: "a", pinned: true)); #expect(!changed) }
        do { let changed = state.apply(.later(id: "a", later: true, at: 1)); #expect(changed) }
        do { let changed = state.apply(.remind(id: "a", until: 100, at: 2)); #expect(changed) }
        #expect(state.laterEntry("a") == LaterEntry(id: "a", at: 1, until: 100))
        do { let changed = state.apply(.laterTake(id: "a", at: 50)); #expect(!changed) }
        do { let changed = state.apply(.laterTake(id: "a", at: 100)); #expect(changed) }
        #expect(state.later.isEmpty)
        // Archiving takes the chat out of the pins and «Per dopo»; an archived chat is neither pinned nor saved.
        state.apply(.later(id: "a", later: true, at: 1))
        do { let changed = state.apply(.archive(id: "a", archived: true)); #expect(changed) }
        #expect(state.pinned == ["b"] && state.later.isEmpty)
        do { let changed = state.apply(.pin(id: "a", pinned: true)); #expect(!changed) }
        do { let changed = state.apply(.later(id: "a", later: true, at: 3)); #expect(!changed) }
    }

    @Test func aCatalogReadsItsModelsAccountsAndLevels() throws {
        let catalog = try JSONDecoder().decode(ModelCatalog.self, from: json("""
        {"models":[{"provider":"codex","model":"gpt","label":"GPT","efforts":["low","high"],"isDefault":true},{"provider":"claude","providerInstanceId":"claude:work","model":"opus","label":"Opus","accountName":"Lavoro"},{"label":"no provider"}],
         "errors":{"grok":"signed out"},"accounts":[{"id":"codex:default","name":"Personale","managed":true,"enabled":true,"state":"connected"},{"provider":"claude","id":"claude:work","name":"Lavoro","kind":"account","enabled":true,"state":"connected"}],
         "permissionModes":{"antigravity":["ask","fullAccess"]}}
        """))
        #expect(catalog.models.map(\.id) == ["codex:default/gpt", "claude:work/opus"])
        #expect(catalog.accounts.map(\.provider) == [.codex, .claude])
        #expect(catalog.permissionModes["antigravity"] == ["ask", "fullAccess"])
        let loadout = try JSONDecoder().decode(Loadout.self, from: json(#"{"slots":[null,{"provider":"claude","model":"opus","effort":"high","fast":false},null,null,null],"defaultSlot":1}"#))
        #expect(loadout.defaultSelection == ModelSelection(provider: .claude, model: "opus", effort: "high"))
    }

    @Test func aTimelinePageReadsItsRecordsAndTurns() throws {
        let page = try JSONDecoder().decode(TimelinePage.self, from: json("""
        {"items":[{"id":"i1","kind":"user","text":"ciao","status":"completed","order":3,"attachments":[{"id":"00000000-0000-0000-0000-000000000001","name":"a.png","size":3,"type":"image/png"}]},
                  {"id":"i2","kind":"tool","title":"ls","status":"running","order":4,"activity":{"kind":"command","command":"ls -la"},"parts":[{"id":"out","kind":"output","text":"a"}]},
                  {"kind":"user"}],
         "turns":[{"id":"t","status":"running","startedAt":null}],"before":2,"state":{"outcome":4,"seen":3}}
        """))
        #expect(page.items.map(\.id) == ["i1", "i2"])
        #expect(page.items[0].attachments?.first?.isImage == true)
        #expect(page.items[1].activity?.command == "ls -la")
        #expect(page.turns.first?.startedAt == nil)
        #expect(page.before == 2)
        #expect(page.outcome == 4)
    }
}
