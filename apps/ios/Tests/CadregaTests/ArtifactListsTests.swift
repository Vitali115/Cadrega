import Foundation
import Testing
@testable import Cadrega

/// Canvases, widgets and media as the core answers them, the Artefatti tab's lists over several
/// Macs, the files they are read from, and the page handed to the web view.
@Suite("Artifacts")
struct ArtifactListsTests {
    func decode<T: Decodable>(_ json: String, as type: T.Type = T.self) throws -> T {
        try JSONDecoder().decode(T.self, from: Data(json.utf8))
    }

    static let canvas = """
    {"id":"0b0b0b0b-0000-4000-8000-000000000001","updatedAt":50,"revision":4,"path":"/data/canvas/x","pinned":false,
     "config":{"v":3,"title":"Hero","launch":{"view":"canvas","page":"p2"},"pages":[{"id":"p1","name":"Desktop"},{"id":"p2","name":"Mobile"},{"id":"p3","name":"Vuota"}],
       "boards":{
         "b.dc.html":{"x":1400,"y":10,"w":1280,"h":800,"title":"Seconda","page":"p1"},
         "a.dc.html":{"x":0,"y":0,"w":1280,"h":800,"page":"p1"},
         "sotto.png":{"x":0,"y":900,"w":600,"h":400,"page":"p1"},
         "telefono.html":{"x":0,"y":0,"w":390,"h":844,"page":"p2","blank":true},
         "fuori.html":{"x":5,"y":5,"w":10,"h":10,"page":"p2"}},
       "order":["sotto.png","b.dc.html","a.dc.html","telefono.html","assente.html"],"notes":{},"shapes":{}},
     "assets":{"a.dc.html":{"kind":"html","type":"text/html","bytes":120,"path":"/data/a","updatedAt":1,"sha256":"abc"},
               "b.dc.html":{"kind":"html","type":"text/html","bytes":90,"path":"/data/b","updatedAt":1},
               "sotto.png":{"kind":"image","type":"image/png","bytes":900,"path":"/data/s","updatedAt":1}}}
    """

    @Test func aCanvasReadsItsPagesAndItsBoardsInReadingOrder() throws {
        let detail: CanvasDetail = try decode(Self.canvas)
        #expect(detail.displayTitle == "Hero" && detail.revision == 4)
        #expect(detail.pages.map(\.name) == ["Desktop", "Mobile", "Vuota"])
        // The order it gives, then whatever it left out; a name it lists that is no board is dropped.
        #expect(detail.boards.map(\.id) == ["sotto.png", "b.dc.html", "a.dc.html", "telefono.html", "fuori.html"])
        // On a page: by rows from the top, then from the left.
        #expect(detail.boards(on: "p1").map(\.id) == ["a.dc.html", "b.dc.html", "sotto.png"])
        let first = try #require(detail.boards(on: "p1").first)
        #expect(first.kind == .html && first.sha256 == "abc" && first.hasSource && first.name == "a")
        #expect(detail.boards(on: "p1")[1].name == "Seconda")
        #expect(detail.boards(on: "p1")[2].kind == .image)
        let phone = try #require(detail.boards(on: "p2").first { $0.id == "telefono.html" })
        #expect(phone.blank && !phone.hasSource && phone.width == 390 && phone.height == 844)
        // Pages with nothing to show are not offered; it opens where its launch says.
        #expect(detail.shownPages.map(\.id) == ["p1", "p2"])
        #expect(detail.firstPage?.id == "p2")
        let summary: CanvasSummary = try decode(#"{"id":"c","title":"Untitled","pages":2,"boards":5,"notes":1,"pinned":true,"origin":"agent","updatedAt":9,"revision":3}"#)
        #expect(summary.displayTitle == "Canvas senza titolo" && summary.boards == 5 && summary.pinned)
    }

    @Test func aWidgetReadsItsPageItsStillsAndItsChat() throws {
        let page: WidgetPage = try decode(#"""
        {"widgets":[
          {"itemId":"i1","conversationId":"c1","seq":40,"createdAt":900,"visual":{"kind":"widget","sha256":"aa11","width":1008,"height":504,"posters":{"dark":"aa11-dark.jpg"},"title":" Andamento "},"chat":{"title":"Chat uno","provider":"codex","cwd":"/w"}},
          {"itemId":"i2","conversationId":"c2","seq":39,"visual":{"kind":"board","artifactId":"art-1","board":"hero page.dc.html","sha256":"bb22","width":1280,"posters":{}},"chat":{"title":"","provider":"claude","bot":true,"archived":true}},
          {"itemId":"rotto","conversationId":"c3","visual":{"kind":"widget"}}
        ],"next":"cursor-1"}
        """#)
        #expect(page.widgets.map(\.itemID) == ["i1", "i2"] && page.next == "cursor-1")
        let widget = page.widgets[0]
        #expect(widget.displayTitle == "Andamento" && widget.provider == .codex && widget.visual.aspect == 2)
        // One theme's still stands for the other when that one was never taken.
        #expect(widget.visual.poster(dark: false) == "aa11-dark.jpg" && widget.visual.poster(dark: true) == "aa11-dark.jpg")
        #expect(widget.visual.file == .widget(sha256: "aa11"))
        let board = page.widgets[1]
        #expect(board.isBot && board.archived && board.displayTitle == "Widget")
        #expect(board.visual.file == .canvasAsset(canvas: "art-1", board: "hero page.dc.html", hash: "bb22"))
        #expect(board.visual.poster(dark: true) == nil)
        #expect(VisualRef(kind: "app", sha256: "x").file == nil)
    }

    @Test func aFileIsReadAtTheCoresOwnRoutesWithTheBearer() {
        #expect(CoreFile.attachment("0a-1").path == "/attachments/0a-1")
        #expect(CoreFile.thumbnail("0a-1").path == "/attachments/0a-1/thumb")
        #expect(CoreFile.canvasAsset(canvas: "art-1", board: "hero page.dc.html", hash: nil).path == "/canvas/art-1/assets/hero%20page.dc.html")
        #expect(CoreFile.canvasPreview(canvas: "art-1", file: "a b/c.png").path == "/canvas/art-1/previews/a%20b%2Fc.png")
        #expect(CoreFile.widgetPoster("aa-dark.jpg").path == "/widgets/posters/aa-dark.jpg")
        #expect(CoreFile.widget(sha256: "aa11").path == "/widgets/aa11.html")

        let client = CoreClient(endpoint: CoreEndpoint(baseURL: URL(string: "http://127.0.0.1:4100")!, token: "secret", direct: false))
        let board = client.fileRequest(.canvasAsset(canvas: "art-1", board: "hero page.dc.html", hash: "bb22"), bridge: true)
        #expect(board.url?.absoluteString == "http://127.0.0.1:4100/canvas/art-1/assets/hero%20page.dc.html?hash=bb22&bridge=1")
        #expect(board.value(forHTTPHeaderField: "Authorization") == "Bearer secret" && board.httpMethod == "GET")
        // Never a credential in the address: the bridge strips `token` and `key` from a query anyway.
        let widget = client.fileRequest(.widget(sha256: "aa11"), bridge: true)
        #expect(widget.url?.absoluteString == "http://127.0.0.1:4100/widgets/aa11.html?bridge=1")
        #expect(client.fileRequest(.thumbnail("0a-1")).url?.absoluteString == "http://127.0.0.1:4100/attachments/0a-1/thumb")
    }

    // MARK: The tab's lists

    func page(_ id: String, title: String, updated: Double, pinned: Bool = false, parent: String? = nil, tags: [String] = [], project: String? = nil) -> SpazioPageSummary {
        SpazioPageSummary(id: id, title: title, updatedAt: updated, pinned: pinned, project: project, tags: tags, parentID: parent)
    }

    func widget(_ id: String, chat: String, sha: String, at: Double, kind: String = "widget", artifact: String? = nil, title: String? = nil) -> WidgetEntry {
        WidgetEntry(itemID: id, conversationID: chat, createdAt: at, visual: VisualRef(kind: kind, artifactID: artifact, board: artifact == nil ? nil : "b.html", sha256: sha, title: title), chatTitle: "Chat \(chat)")
    }

    func media(_ computer: String, _ id: String, at: Double, name: String = "foto.png", source: MediaItem.Source = .chat(conversationID: "c1", title: "Chat uno")) -> MediaItem {
        MediaItem(computerID: computer, computerName: computer == "pro" ? "MacBook Pro" : "Mac mini", attachmentID: id, name: name, type: "image/png", size: 10, width: 4, height: 2, createdAt: at, source: source, byAgent: false)
    }

    var computers: [ComputerArtifacts] {
        [
            ComputerArtifacts(computerID: "pro", computerName: "MacBook Pro",
                              pages: [page("p1", title: "Lancio", updated: 10, tags: ["release"]), page("p2", title: "Idee", updated: 30), page("sub", title: "Note di rilascio", updated: 99, parent: "p1")],
                              canvases: [CanvasSummary(id: "art-1", title: "Hero", updatedAt: 20, boards: 3, notes: 1), CanvasSummary(id: "art-2", title: "Fissato", updatedAt: 1, pinned: true, pages: 2, boards: 1)],
                              widgets: [widget("w1", chat: "c1", sha: "s1", at: 50, title: "Test"), widget("w1-again", chat: "c1", sha: "s1", at: 40), widget("w-board", chat: "c2", sha: "s2", at: 60, kind: "board", artifact: "art-1"),
                                        widget("w-other", chat: "c2", sha: "s3", at: 5, kind: "board", artifact: "altrove"), widget("w-app", chat: "c3", sha: "s4", at: 70, kind: "app")],
                              media: [media("pro", "m1", at: 5), media("pro", "m2", at: 9, name: "hero.png", source: .generated(prompt: "Una sedia di vetro", model: "grok")), media("pro", "m1", at: 5)]),
            ComputerArtifacts(computerID: "mini", computerName: "Mac mini",
                              pages: [page("p9", title: "Render farm", updated: 20, pinned: true, project: "/Users/studio/render-farm")],
                              media: [media("mini", "m1", at: 7)]),
        ]
    }

    @Test func everyMacsArtifactsAreOneViewWithItsFilters() {
        let all = ArtifactLists.view(computers, filter: .all)
        // Pinned first, then the latest; a Sottopagina is reached from its page.
        #expect(all.pages.map(\.id) == ["mini/p9", "pro/p2", "pro/p1"])
        // A pinned canvas first; a widget that shows a board of a canvas listed is that canvas; the
        // same page shown twice in a chat is one card; an app's page is not offered.
        #expect(all.boards.map(\.id) == ["pro/canvas/art-2", "pro/widget/w1", "pro/canvas/art-1", "pro/widget/w-other"])
        #expect(all.boards[0].detail == "1 tavola · 2 pagine" && all.boards[2].detail == "3 tavole · 1 nota")
        #expect(all.boards[1].isWidget && all.boards[1].title == "Test" && all.boards[1].detail == "Chat c1")
        // Newest first, each once per Mac: the same id on another Mac is another picture.
        #expect(all.media.map(\.id) == ["pro/m2", "mini/m1", "pro/m1"])
        #expect(all.count == 10 && !all.isEmpty)

        #expect(ArtifactLists.view(computers, filter: .pages).boards.isEmpty)
        #expect(ArtifactLists.view(computers, filter: .canvas).pages.isEmpty)
        #expect(ArtifactLists.view(computers, filter: .media).media.count == 3)
        let mini = ArtifactLists.view(computers, filter: .all, on: "mini")
        #expect(mini.pages.map(\.id) == ["mini/p9"] && mini.boards.isEmpty && mini.media.map(\.id) == ["mini/m1"])
        #expect(ArtifactLists.view(computers, filter: .all, on: "nessuno").isEmpty)
        #expect(ArtifactFilter.allCases.map(\.label) == ["Tutti", "Pagine", "Canvas", "Media"])
    }

    @Test func aSearchReadsEveryKind() {
        // A search finds a Sottopagina too, and reads tags and projects.
        #expect(ArtifactLists.view(computers, filter: .all, query: "rilascio").pages.map(\.id) == ["pro/sub"])
        #expect(ArtifactLists.view(computers, filter: .all, query: "RELEASE").pages.map(\.id) == ["pro/p1"])
        #expect(ArtifactLists.view(computers, filter: .all, query: "render-farm").pages.map(\.id) == ["mini/p9"])
        #expect(ArtifactLists.view(computers, filter: .all, query: "hero").boards.map(\.id) == ["pro/canvas/art-1"])
        #expect(ArtifactLists.view(computers, filter: .all, query: "sedia vetro").media.map(\.id) == ["pro/m2"])
        #expect(ArtifactLists.view(computers, filter: .all, query: "mini").media.map(\.id) == ["mini/m1"])
        #expect(ArtifactLists.view(computers, filter: .all, query: "zzz").isEmpty)
    }

    @Test func aMacsMediaAreItsChatsImagesAndWhatImmaginiMade() throws {
        let chat: Conversation = try decode(#"{"id":"c1","title":"Teaser","cwd":"/w","provider":"claude","state":"idle","updatedAt":500}"#)
        let hidden: Conversation = try decode(#"{"id":"c2","title":"Sotto","cwd":"/w","provider":"claude","state":"idle","updatedAt":900,"orchestra":{"parent":"c1","shown":false}}"#)
        let old: Conversation = try decode(#"{"id":"c3","title":"Vecchia","cwd":"/w","provider":"claude","state":"idle","updatedAt":100}"#)
        #expect(ArtifactLists.mediaChats([old, hidden, chat], limit: 5).map(\.id) == ["c1", "c3"])
        #expect(ArtifactLists.mediaChats([old, hidden, chat], limit: 1).map(\.id) == ["c1"])

        let files: [ChatMedia] = try decode(#"[{"id":"a1","name":"schermata.png","size":2048,"type":"image/png","width":1179,"height":2556,"origin":"agent","action":"created","itemId":"i","runId":"r","createdAt":700},{"id":"a2","name":"foto.jpg","size":10,"type":"image/jpeg","origin":"user","action":"attached","itemId":"i","runId":"r"}]"#, as: LossyArray<ChatMedia>.self).elements
        let generations: [ImagineGeneration] = try decode(#"[{"id":"g1","prompt":"Una sedia","model":"grok-imagine","status":"done","createdAt":800,"outputs":[{"id":"o1","name":"sedia.png","type":"image/png","size":4096,"width":1024,"height":1024},{"id":"a1","name":"doppione.png","type":"image/png","size":1}]},{"id":"g2","prompt":"In corso","model":"m","status":"running","createdAt":900,"outputs":[]},{"id":"g3","prompt":"Video","model":"m","status":"done","createdAt":50,"outputs":[{"id":"v1","name":"clip.mp4","type":"video/mp4","size":9}]}]"#, as: LossyArray<ImagineGeneration>.self).elements
        let items = ArtifactLists.mediaItems(computerID: "pro", computerName: "MacBook Pro", generations: generations, chats: [(conversation: chat, media: files)])
        // Newest first; an attachment both a chat's and Immagini's is the chat's, which says where it was used.
        #expect(items.map(\.attachmentID) == ["o1", "a1", "a2", "v1"])
        #expect(items[1].chat == ChatRef(computerID: "pro", conversationID: "c1") && items[1].byAgent && items[1].origin == "Teaser")
        #expect(items[1].facts.hasPrefix("1179 × 2556"))
        // An image with no time of its own takes its chat's.
        #expect(items[2].createdAt == 500 && !items[2].byAgent)
        #expect(items[0].chat == nil && items[0].origin == "Una sedia" && items[0].aspect == 1)
        #expect(items[3].isVideo && !items[3].isImage)
    }

    // MARK: The page handed to the web view

    @Test func aPageGetsItsPolicyAndItsThemeFirstInItsHead() throws {
        let page = PageDocument.page("<!doctype html><html lang=\"it\"><head><title>x</title><style>body{color:red}</style></head><body><script>const s = '<head>'</script></body></html>")
        let head = try #require(page.range(of: "<head>"))
        let policy = try #require(page.range(of: "Content-Security-Policy"))
        let theme = try #require(page.range(of: "cadrega-ios-theme"))
        let own = try #require(page.range(of: "body{color:red}"))
        #expect(head.upperBound == page.range(of: "<meta http-equiv")?.lowerBound)
        #expect(policy.lowerBound < theme.lowerBound && theme.lowerBound < own.lowerBound)
        #expect(page.contains("width=device-width"))
        #expect(page.hasSuffix("<script>const s = '<head>'</script></body></html>"))
        // Without a head: after <html>, else after the doctype, else at the very start; never inside a script.
        #expect(PageDocument.inserting("[H]", into: "<html><body>x</body></html>") == "<html>[H]<body>x</body></html>")
        #expect(PageDocument.inserting("[H]", into: "<!DOCTYPE html><p>x</p>") == "<!DOCTYPE html>[H]<p>x</p>")
        #expect(PageDocument.inserting("[H]", into: "<p>x</p>") == "[H]<p>x</p>")
        #expect(PageDocument.inserting("[H]", into: "<script>'<head>'</script><p>x</p>") == "[H]<script>'<head>'</script><p>x</p>")
        #expect(PageDocument.inserting("[H]", into: "<header>x</header>") == "[H]<header>x</header>")
        #expect(PageDocument.inserting("[H]", into: "<!-- <head> -->content").hasPrefix("[H]"))
        // Nothing from the network but the CDNs, and no way out of the page.
        #expect(PageDocument.policy.contains("default-src 'none'") && PageDocument.policy.contains("connect-src https://cdnjs.cloudflare.com"))
        #expect(!PageDocument.policy.contains("127.0.0.1"))
    }

    @Test func aBoardIsSetInASandboxedFrameOfItsOwnSize() {
        let board = PageDocument.artboard("<html><head></head><body class=\"a&b\">ciao</body></html>", width: 1280.4, height: 800)
        #expect(board.contains("<iframe title=\"Tavola\" sandbox=\"allow-scripts allow-forms allow-modals\" srcdoc=\""))
        #expect(!board.contains("allow-same-origin") && !board.contains("allow-top-navigation"))
        #expect(board.contains("width:1280px;height:800px"))
        // The document around it is the board with a margin: the web view fits it and zooms it.
        #expect(board.contains("content=\"width=1370, minimum-scale=0.05, maximum-scale=10, user-scalable=yes\""))
        // The page travels as an attribute: its quotes and ampersands escaped, nothing closing the frame early.
        #expect(board.contains("&lt;") == false)
        #expect(board.contains("class=&quot;a&amp;b&quot;"))
        #expect(board.contains("http-equiv=&quot;Content-Security-Policy&quot;"))
        #expect(board.components(separatedBy: "<iframe").count == 2)
        #expect(PageDocument.artboard("x", width: 0, height: -5).contains("width:1px;height:1px"))
    }

    @Test func theThemeIsTheCoresOwnSheet() {
        // The values the core's formula gives for Cadrega's own palettes (contracts visual.ts).
        let colours = Dictionary(uniqueKeysWithValues: VisualTheme.colours().map { ($0.name, $0.value) })
        #expect(colours["background-primary"] == "light-dark(#e8e8e8, #1f1f1f)")
        #expect(colours["background-secondary"] == "light-dark(#f0f0f0, #1a1a1a)")
        #expect(colours["background-tertiary"] == "light-dark(#f9f9f9, #141414)")
        #expect(colours["text-primary"] == "light-dark(#212121, #dedede)")
        #expect(colours["text-secondary"] == "light-dark(#565656, #9f9f9f)")
        #expect(colours["border-tertiary"] == "light-dark(#dedede, #262626)")
        #expect(colours["text-info"] == "light-dark(#3588da, #55a7fb)")
        #expect(colours["background-info"] == "light-dark(#dcebfc, #1c2734)")
        #expect(colours["text-danger"] == "light-dark(#ab3a37, #d8625c)")
        #expect(colours["chart-1"] == "light-dark(#2a78d6, #3987e5)" && colours["chart-8"] == "light-dark(#e34948, #e66767)")
        #expect(colours["background-ghost"] == "transparent")
        #expect(VisualTheme.colours().count == 45)

        let sheet = VisualTheme.styleSheet()
        #expect(sheet.contains(":root{color-scheme:light dark;--color-background-primary:"))
        #expect(sheet.contains("@property --color-text-primary{syntax:\"<color>\";inherits:true;initial-value:transparent}"))
        #expect(sheet.contains("--font-sans:-apple-system") && sheet.contains("--border-radius-md:8px") && sheet.contains("--font-heading-md-size:15px"))
        #expect(VisualTheme.styleSheet(scheme: .dark).contains(":root{color-scheme:dark;"))
        #expect(VisualTheme.mix("#000000", "#ffffff", 1) == "#000000" && VisualTheme.mix("#000000", "#ffffff", 0) == "#ffffff")
    }

    @MainActor
    @Test func theSampleMacsFillTheTabAndServeTheirPages() async throws {
        let hub = ComputerHub.preview()
        for computer in hub.computers { await computer.loadArtifacts() }
        let view = ArtifactLists.view(hub.computers.map(\.artifactSource), filter: .all)
        #expect(Set(view.pages.map(\.computerName)) == ["MacBook Pro", "Mac mini"])
        #expect(view.boards.contains { $0.isWidget } && view.boards.contains { !$0.isWidget })
        #expect(view.media.count >= 9)
        let pro = try #require(hub.computer("demo-macbook-pro"))
        let canvas = try #require(pro.canvases.first)
        let detail = try #require(try await pro.canvas(canvas.id))
        let board = try #require(detail.boards.first { $0.kind == .html })
        let html = try await pro.html(.canvasAsset(canvas: canvas.id, board: board.id, hash: nil), bridge: false)
        #expect(PageDocument.artboard(html, width: board.width, height: board.height).contains("srcdoc="))
        // Pictures are bytes an image decoder reads.
        let picture = try await pro.data(.thumbnail(try #require(pro.media.first).attachmentID))
        #expect(picture.starts(with: [0x89, 0x50, 0x4E, 0x47]))
        await #expect(throws: CoreError.self) { try await pro.data(.attachment("assente")) }
    }
}
