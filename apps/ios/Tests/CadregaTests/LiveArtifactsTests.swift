import Foundation
import Testing
@testable import Cadrega

/// Spazio, canvases, widgets and media against a core on the loopback: the commands as the core
/// reads them, the files read with the bearer, and a Computer's artifacts kept live.
@Suite("Live artifacts", .serialized)
struct LiveArtifactsTests {
    static let page = #"{"id":"pg1","title":"Lancio","blocks":[{"id":"b1","type":"todo","text":"Provare","checked":false}],"createdAt":1,"updatedAt":40,"createdBy":{"kind":"user"},"updatedBy":{"kind":"user"},"revision":3}"#
    static let ticked = #"{"id":"pg1","title":"Lancio","blocks":[{"id":"b1","type":"todo","text":"Provare","checked":true}],"createdAt":1,"updatedAt":50,"createdBy":{"kind":"user"},"updatedBy":{"kind":"user"},"revision":4}"#
    static let png = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3])

    func core() async throws -> (FakeCore, CoreEndpoint) {
        let core = FakeCore()
        core.answers = [
            "bootstrap": #"{"conversations":[{"id":"c1","title":"Teaser","cwd":"/w/app","provider":"claude","state":"idle","updatedAt":10},{"id":"c2","title":"Altra","cwd":"/w/app","provider":"codex","state":"idle","updatedAt":5}],"approvals":[],"defaultCwd":"/w","providers":[]}"#,
            "sidebar.get": "null",
            "models.list": #"{"models":[],"errors":{}}"#,
            "loadout.get": "null",
            "spazio.list": #"[{"id":"pg1","title":"Lancio","updatedAt":40,"updatedBy":{"kind":"user"},"revision":3,"blocks":1,"preview":[{"type":"todo","text":"Provare","checked":false}]},{"non":"una pagina"}]"#,
            "spazio.get": Self.page,
            "spazio.edit": Self.ticked,
            "spazio.create": #"{"id":"pg2","title":"Nuova","blocks":[{"id":"n1","type":"text","text":"ciao"}],"createdAt":60,"updatedAt":60,"createdBy":{"kind":"user"},"updatedBy":{"kind":"user"},"project":"/w/app","revision":0}"#,
            "spazio.pin": Self.page,
            "spazio.trash": #"{"trashed":true}"#,
            "canvas.list": #"[{"id":"art-1","title":"Hero","pages":1,"boards":2,"notes":0,"pinned":false,"origin":"agent","updatedAt":30,"revision":2}]"#,
            "canvas.get": #"{"id":"art-1","updatedAt":30,"revision":2,"config":{"v":3,"title":"Hero","pages":[{"id":"p1","name":"Pagina 1"}],"boards":{"hero.dc.html":{"x":0,"y":0,"w":1280,"h":800,"page":"p1"}},"order":["hero.dc.html"]},"assets":{"hero.dc.html":{"kind":"html","type":"text/html","bytes":40,"path":"/x","updatedAt":1}}}"#,
            "canvas.previews": #"{"hero.dc.html":{"file":"hero.dc.html-1.png","current":true}}"#,
            "widgets.list": #"{"widgets":[{"itemId":"i1","conversationId":"c1","seq":7,"createdAt":35,"visual":{"kind":"widget","sha256":"aa11","width":1008,"posters":{"light":"aa11-light.jpg"}},"chat":{"title":"Teaser","provider":"claude"}}]}"#,
            "imagine.list": #"[{"id":"g1","prompt":"Una sedia","model":"grok-imagine","status":"done","createdAt":80,"outputs":[{"id":"00000000-0000-4000-8000-0000000000a1","name":"sedia.png","type":"image/png","size":11}]}]"#,
            "media.list": #"[{"id":"00000000-0000-4000-8000-0000000000b2","name":"schermata.png","size":11,"type":"image/png","origin":"agent","action":"created","itemId":"i","runId":"r","createdAt":70}]"#,
        ]
        core.files = [
            "/attachments/00000000-0000-4000-8000-0000000000a1/thumb": ("image/jpeg", Self.png),
            "/canvas/art-1/assets/hero.dc.html": ("text/html; charset=utf-8", Data("<html><head></head><body>Hero</body></html>".utf8)),
            "/widgets/aa11.html": ("text/html; charset=utf-8", Data("<html><body>Widget</body></html>".utf8)),
        ]
        let port = try await core.start()
        return (core, CoreEndpoint(baseURL: URL(string: "http://127.0.0.1:\(port)")!, token: "secret", direct: false))
    }

    func bodies(_ core: FakeCore, _ method: String) -> [JSONValue] {
        core.requests.filter { $0.path == "/rpc" }.compactMap { try? JSONDecoder().decode(JSONValue.self, from: $0.body) }.filter { $0["method"]?.string == method }
    }

    @Test func thePagesCommandsGoAsTheCoreReadsThem() async throws {
        let (core, endpoint) = try await core()
        defer { core.stop() }
        let client = CoreClient(endpoint: endpoint)
        #expect(try await client.spazioList().map(\.id) == ["pg1"])
        #expect(try await client.spazioGet(id: "pg1")?.blocks.first?.checked == false)
        let saved = try await client.spazioEdit(id: "pg1", ops: [.update(id: "b1", checked: true), .insert(after: SpazioOp.end, blocks: [SpazioBlockInput(type: .todo, text: "Altro", checked: false)])])
        #expect(saved.revision == 4 && saved.blocks[0].checked)
        let made = try await client.spazioCreate(title: "Nuova", blocks: SpazioDocument.blocks(fromMarkdown: "ciao"), project: "/w/app")
        #expect(made.id == "pg2" && made.projectName == "app")
        _ = try await client.spazioPin(id: "pg1", pinned: true)
        try await client.spazioTrash(id: "pg1")

        #expect(bodies(core, "spazio.list") == [["method": "spazio.list", "trash": false]])
        #expect(bodies(core, "spazio.get") == [["method": "spazio.get", "id": "pg1"]])
        #expect(bodies(core, "spazio.edit") == [["method": "spazio.edit", "id": "pg1", "ops": [["op": "update", "id": "b1", "checked": true], ["op": "insert", "after": "end", "blocks": [["type": "todo", "text": "Altro", "checked": false]]]]]])
        #expect(bodies(core, "spazio.create") == [["method": "spazio.create", "title": "Nuova", "blocks": [["type": "text", "text": "ciao"]], "project": "/w/app"]])
        #expect(bodies(core, "spazio.pin") == [["method": "spazio.pin", "id": "pg1", "pinned": true]])
        #expect(bodies(core, "spazio.trash") == [["method": "spazio.trash", "id": "pg1"]])
        #expect(core.requests.allSatisfy { $0.headers["authorization"] == "Bearer secret" })
    }

    @Test func canvasesWidgetsAndMediaAreReadAndTheirFilesComeWithTheBearer() async throws {
        let (core, endpoint) = try await core()
        defer { core.stop() }
        let client = CoreClient(endpoint: endpoint)
        #expect(try await client.canvasList().map(\.displayTitle) == ["Hero"])
        #expect(try await client.canvasGet(id: "art-1")?.boards.map(\.id) == ["hero.dc.html"])
        #expect(try await client.canvasPreviews(id: "art-1") == ["hero.dc.html": "hero.dc.html-1.png"])
        #expect(try await client.widgetsList(limit: 500).widgets.map(\.itemID) == ["i1"])
        #expect(try await client.mediaList(conversationID: "c1").map(\.name) == ["schermata.png"])
        #expect(try await client.imagineList().first?.outputs.count == 1)
        #expect(bodies(core, "canvas.get") == [["method": "canvas.get", "id": "art-1"]])
        // Asked a page at a time, never more than the core gives.
        #expect(bodies(core, "widgets.list") == [["method": "widgets.list", "limit": 200]])
        #expect(bodies(core, "media.list") == [["method": "media.list", "conversationId": "c1"]])
        #expect(bodies(core, "imagine.list") == [["method": "imagine.list", "limit": 120]])

        #expect(try await client.data(.thumbnail("00000000-0000-4000-8000-0000000000a1")) == Self.png)
        let board = try await client.data(.canvasAsset(canvas: "art-1", board: "hero.dc.html", hash: nil))
        #expect(String(decoding: board, as: UTF8.self).contains("Hero"))
        _ = try await client.data(.widget(sha256: "aa11"), bridge: true)
        let reads = core.requests.filter { $0.method == "GET" }
        #expect(reads.map(\.path) == ["/attachments/00000000-0000-4000-8000-0000000000a1/thumb", "/canvas/art-1/assets/hero.dc.html", "/widgets/aa11.html?bridge=1"])
        #expect(reads.allSatisfy { $0.headers["authorization"] == "Bearer secret" && !$0.path.contains("token") })
        // Another key, a file that is not there: said as such.
        let wrong = CoreClient(endpoint: CoreEndpoint(baseURL: endpoint.baseURL, token: "other", direct: false))
        await #expect(throws: CoreError.unauthorized) { try await wrong.data(.widget(sha256: "aa11")) }
        await #expect(throws: CoreError.self) { try await client.data(.attachment("assente")) }
    }

    @MainActor
    @Test func aComputerKeepsItsArtifactsAndFollowsThePagesThatChange() async throws {
        let (core, endpoint) = try await core()
        defer { core.stop() }
        let computer = Computer(id: "mac", name: "MacBook Pro", kind: .paired)
        computer.attach(endpoint)
        defer { computer.detach() }
        #expect(await eventually { computer.isOnline && computer.conversations.count == 2 })
        await computer.loadArtifacts()
        #expect(computer.spazioPages.map(\.id) == ["pg1"] && computer.canvases.map(\.id) == ["art-1"] && computer.widgets.map(\.itemID) == ["i1"])
        // Immagini's output and each chat's image, once each (the same file in two chats is one).
        #expect(computer.media.map(\.attachmentID) == ["00000000-0000-4000-8000-0000000000a1", "00000000-0000-4000-8000-0000000000b2"])
        #expect(computer.media[1].chat?.conversationID == "c1" && computer.media[0].chat == nil)
        #expect(Set(bodies(core, "media.list").compactMap { $0["conversationId"]?.string }) == ["c1", "c2"])
        #expect(computer.artifactsLoadedAt != nil && computer.artifactsError == nil && !computer.mediaHasMoreChats)
        let view = ArtifactLists.view([computer.artifactSource], filter: .all)
        #expect(view.pages.count == 1 && view.boards.count == 2 && view.media.count == 2)

        // A tick: sent as one op, and the page's card follows what the core answered.
        let page = try #require(try await computer.page("pg1"))
        let saved = try await computer.editPage(page.id, ops: [.update(id: "b1", checked: true)])
        #expect(saved.todoProgress.done == 1 && computer.pageRevisions["pg1"] == 4)
        #expect(computer.spazioPages.first?.revision == 4 && computer.spazioPages.first?.preview.first?.checked == true)

        // Someone else writes on the Mac: the push says the page moved, and the lists are read again.
        core.answers["spazio.list"] = #"[{"id":"pg1","title":"Lancio riscritto","updatedAt":90,"updatedBy":{"kind":"agent"},"revision":9,"blocks":4,"preview":[]}]"#
        core.push(#"{"type":"spazio","kind":"updated","pageId":"pg1","revision":9,"by":{"kind":"agent"}}"#)
        #expect(await eventually { computer.pageRevisions["pg1"] == 9 && computer.spazioPages.first?.title == "Lancio riscritto" })
        core.push(#"{"type":"spazio","kind":"trashed","pageId":"pg1","revision":10,"by":{"kind":"user"}}"#)
        #expect(await eventually { computer.pageRevisions["pg1"] == -1 })
        core.push(#"{"type":"canvas","kind":"updated","artifactId":"art-1","revision":3,"origin":"agent"}"#)
        #expect(await eventually { computer.canvasChanges["art-1"] == 1 })

        // A board's page and a picture, through the same door.
        #expect(try await computer.html(.widget(sha256: "aa11"), bridge: true).contains("Widget"))
        #expect(try await computer.data(.thumbnail("00000000-0000-4000-8000-0000000000a1")) == Self.png)
        #expect(await computer.canvasPreviews("art-1") == ["hero.dc.html": .canvasPreview(canvas: "art-1", file: "hero.dc.html-1.png")])
    }

    @Test func thePushesOfArtifactsAreRead() {
        if case .spazio(let kind, let page, let revision) = Push.decode(text: #"{"type":"spazio","kind":"created","pageId":"pg7","revision":0,"by":{"kind":"user"}}"#) {
            #expect(kind == "created" && page == "pg7" && revision == 0)
        } else { Issue.record("spazio push") }
        // page_open asks a desktop to bring a page forward: no page id of a change here is no change.
        if case .spazio(let kind, _, let revision) = Push.decode(text: #"{"type":"spazio","kind":"open","pageId":"pg7"}"#) { #expect(kind == "open" && revision == nil) } else { Issue.record("open") }
        if case .canvas(let kind, let id) = Push.decode(text: #"{"type":"canvas","kind":"deleted","artifactId":"a1","revision":1,"origin":"ui"}"#) { #expect(kind == "deleted" && id == "a1") } else { Issue.record("canvas push") }
        if case .imagine = Push.decode(text: #"{"type":"imagine","generation":{"id":"g"}}"#) {} else { Issue.record("imagine push") }
        #expect(Push.decode(text: #"{"type":"spazio","kind":"updated"}"#).kind == "spazio")
    }
}
