import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

/// Sample data's artifacts for a Computer of kind `preview`: pages that can be edited here, canvases
/// with their boards' HTML, a widget, and pictures drawn on the spot. Nothing of it leaves the app.
@MainActor
public final class DemoStore {
    var pages: [SpazioPage] = []
    var canvases: [CanvasDetail] = []
    var widgets: [WidgetEntry] = []
    /// "canvasID/boardID" → the board's HTML; a widget's sha256 → its page.
    var html: [String: String] = [:]
    /// An attachment's id → how its picture is drawn.
    var pictures: [(id: String, name: String, seed: Int, width: Int, height: Int, minutesAgo: Double, source: MediaItem.Source)] = []
    private var made: [String: Data] = [:]
    private var counter = 0

    func nextID(_ prefix: String) -> String {
        counter += 1
        return "\(prefix)\(counter)"
    }

    // MARK: Pages

    func edit(_ id: String, ops: [SpazioOp]) throws -> SpazioPage {
        guard let at = pages.firstIndex(where: { $0.id == id }) else { throw CoreError.rejected("Pagina non trovata") }
        var page = pages[at]
        for op in ops {
            if case .insert(let after, let blocks) = op {
                let made = blocks.map { SpazioBlock(id: nextID("demo-b"), type: $0.type, text: $0.text, checked: $0.checked ?? false, language: $0.language, pageID: $0.pageID, rows: $0.rows ?? []) }
                let index: Int
                if after == SpazioOp.end { index = page.blocks.count } else if let after, let found = page.blocks.firstIndex(where: { $0.id == after }) { index = found + 1 } else { index = 0 }
                page.blocks.insert(contentsOf: made, at: index)
            } else {
                page = page.applying(op)
            }
        }
        page.updatedAt = Date().timeIntervalSince1970 * 1000
        page.revision += 1
        pages[at] = page
        return page
    }

    func create(title: String, blocks: [SpazioBlockInput], project: String?) -> SpazioPage {
        let now = Date().timeIntervalSince1970 * 1000
        let made = blocks.map { SpazioBlock(id: nextID("demo-b"), type: $0.type, text: $0.text, checked: $0.checked ?? false, language: $0.language, pageID: $0.pageID, rows: $0.rows ?? []) }
        let page = SpazioPage(id: nextID("demo-page-"), title: title, blocks: made, updatedAt: now, project: project, revision: 1)
        pages.insert(page, at: 0)
        return page
    }

    // MARK: Files

    func html(_ file: CoreFile) -> String? {
        switch file {
        case .canvasAsset(let canvas, let board, _): html["\(canvas)/\(board)"]
        case .widget(let sha256): html[sha256]
        default: nil
        }
    }

    func previews(_ canvas: String) -> [String: CoreFile] {
        guard let detail = canvases.first(where: { $0.id == canvas }) else { return [:] }
        return Dictionary(uniqueKeysWithValues: detail.boards.map { ($0.id, CoreFile.canvasPreview(canvas: canvas, file: "\($0.id).png")) })
    }

    func data(_ file: CoreFile) -> Data? {
        let key = file.cacheKey
        if let data = made[key] { return data }
        let data: Data?
        switch file {
        case .attachment(let id), .thumbnail(let id):
            guard let picture = pictures.first(where: { $0.id == id }) else { return nil }
            let small = { if case .thumbnail = file { return true } else { return false } }()
            let scale = small ? 0.35 : 1
            data = DemoArt.png(seed: picture.seed, width: Int(Double(picture.width) * scale), height: Int(Double(picture.height) * scale))
        case .canvasAsset(_, let board, _):
            data = DemoArt.png(seed: board.unicodeScalars.reduce(0) { ($0 + Int($1.value)) % 7 } + 3, width: 1200, height: 800)
        case .canvasPreview(_, let name):
            data = DemoArt.png(seed: name.unicodeScalars.reduce(0) { ($0 + Int($1.value)) % 11 }, width: 640, height: 400, mockup: true)
        case .widgetPoster(let name):
            data = DemoArt.png(seed: name.count % 9, width: 720, height: 420, mockup: true)
        case .widget:
            data = nil
        }
        if let data { made[key] = data }
        return data
    }

    func media(computerID: String, computerName: String) -> [MediaItem] {
        let now = Date().timeIntervalSince1970 * 1000
        return pictures.map { picture in
            MediaItem(computerID: computerID, computerName: computerName, attachmentID: picture.id, name: picture.name, type: "image/png",
                      size: Double(picture.width * picture.height) / 6, width: Double(picture.width), height: Double(picture.height),
                      createdAt: now - picture.minutesAgo * 60_000, source: picture.source, byAgent: true)
        }
    }

    // MARK: The two sample Macs

    static func block(_ id: String, _ type: SpazioBlockType, _ text: String = "", checked: Bool = false, language: String? = nil, pageID: String? = nil, rows: [[String]] = [], images: [SpazioImageRef] = []) -> SpazioBlock {
        SpazioBlock(id: id, type: type, text: text, checked: checked, language: language, pageID: pageID, rows: rows, images: images)
    }

    static func macBookPro() -> DemoStore {
        let now = Date().timeIntervalSince1970 * 1000
        let store = DemoStore()
        store.pictures = [
            ("pic-hero-a", "hero-notte.png", 0, 1440, 960, 12, .generated(prompt: "Una sedia di vetro su fondo scuro, luce radente", model: "grok-imagine-image-2.0")),
            ("pic-hero-b", "hero-alba.png", 1, 1440, 960, 14, .generated(prompt: "La stessa sedia all'alba, toni caldi", model: "grok-imagine-image-2.0")),
            ("pic-shot-1", "tab-bar-vetro.png", 2, 1179, 2556, 38, .chat(conversationID: "p1", title: "Liquid Glass per la tab bar")),
            ("pic-shot-2", "timeline-streaming.png", 4, 1179, 2556, 44, .chat(conversationID: "p1", title: "Liquid Glass per la tab bar")),
            ("pic-teaser", "teaser-frame-12.png", 5, 1920, 1080, 180, .chat(conversationID: "p3", title: "Teaser 3.5: musica e titoli")),
            ("pic-mood", "moodboard-hero.png", 6, 1600, 1200, 60 * 20, .chat(conversationID: "p4", title: "Hero del sito, quarta passata")),
            ("pic-icon", "icona-tinted.png", 7, 1024, 1024, 60 * 30, .generated(prompt: "Icona dell'app in versione tinted", model: "gpt-image-2")),
        ]
        let launch = SpazioPage(id: "page-lancio", title: "Lancio 3.5", blocks: [
            block("l1", .text, "Tutto quello che serve per uscire **venerdì**: cosa manca, chi lo fa, e le note per gli agenti."),
            block("l2", .h2, "Prima del rilascio"),
            block("l3", .todo, "Chiudere la revisione della tab bar in vetro", checked: true),
            block("l4", .todo, "Provare l'abbinamento su iPhone con il relay", checked: true),
            block("l5", .todo, "Registrare il teaser con la musica definitiva"),
            block("l6", .todo, "Scrivere le note di rilascio"),
            block("l7", .highlight, "La build per TestFlight parte solo quando le quattro voci sopra sono spuntate."),
            block("l8", .h2, "Ordine dei lavori"),
            block("l9", .numbered, "Congelare `codex/cadrega-3`"),
            block("l10", .numbered, "Suite intera sulla testa esatta"),
            block("l11", .numbered, "Installare sui due Mac, poi su iPhone"),
            block("l12", .quote, "Una versione si annuncia quando è già in mano a chi la usa."),
            block("l13", .h3, "Numeri"),
            block("l14", .table, rows: [["Voce", "Stato", "Chi"], ["App iOS", "In prova", "Claude"], ["Relay", "Pronto", "Codex"], ["Sito", "Da rivedere", "Grok"]]),
            block("l15", .code, "xcodebuild -project apps/ios/Cadrega.xcodeproj \\\n  -scheme Cadrega test", language: "bash"),
            block("l16", .divider),
            block("l17", .instructions, "Quando aggiorni questa pagina, spunta le voci completate invece di riscriverle, e aggiungi le novità in fondo."),
            block("l18", .prompt, "Rileggi la checklist del lancio 3.5 e dimmi cosa manca ancora, in ordine di rischio."),
            block("l19", .image, "Le due proposte per la hero", images: [SpazioImageRef(id: "pic-hero-a", kind: "output", name: "hero-notte.png", width: 1440, height: 960), SpazioImageRef(id: "pic-hero-b", kind: "output", name: "hero-alba.png", width: 1440, height: 960)]),
            block("l20", .subpage, "Note di rilascio", pageID: "page-note"),
        ], updatedAt: now - 9 * 60_000, project: "/Users/demo/Projects/Atlas", tags: ["lancio", "3.5"], color: "blue", pinned: true, revision: 14)
        var notes = SpazioPage(id: "page-note", title: "Note di rilascio", blocks: [
            block("n1", .h1, "Cadrega 3.5"),
            block("n2", .bullet, "L'app per iPhone, in vetro: chat, Bot e artefatti di ogni Mac"),
            block("n3", .bullet, "Abbinamento con quattro parole, senza password"),
            block("n4", .bullet, "Pagine di Spazio leggibili e modificabili dal telefono"),
        ], updatedAt: now - 50 * 60_000, project: "/Users/demo/Projects/Atlas", tags: ["3.5"], revision: 3)
        notes.parentID = "page-lancio"
        let hero = SpazioPage(id: "page-hero", title: "Idee per la hero", blocks: [
            block("h1", .text, "Tre direzioni, da provare sul canvas «Hero del sito»."),
            block("h2", .bullet, "La sedia come oggetto di vetro, ferma, con la luce che gira"),
            block("h3", .bullet, "Il titolo che entra parola per parola"),
            block("h4", .bullet, "Nessun video: solo il prodotto che lavora"),
            block("h5", .todo, "Scegliere la direzione con il Bot Copy"),
        ], updatedAt: now - 3 * 3_600_000, project: "/Users/demo/Projects/Orion", tags: ["sito"], color: "orange", revision: 6)
        store.pages = [launch, notes, hero]

        store.canvases = [
            CanvasDetail(id: "canvas-hero-1", title: "Hero del sito", pages: [CanvasPageInfo(id: "pg-desktop", name: "Desktop"), CanvasPageInfo(id: "pg-mobile", name: "Mobile")], boards: [
                CanvasBoardInfo(id: "hero-notte.dc.html", title: "Hero · notte", pageID: "pg-desktop", x: 0, y: 0, width: 1280, height: 800, kind: .html, blank: false, sha256: nil, hasSource: true),
                CanvasBoardInfo(id: "hero-alba.dc.html", title: "Hero · alba", pageID: "pg-desktop", x: 1360, y: 0, width: 1280, height: 800, kind: .html, blank: false, sha256: nil, hasSource: true),
                CanvasBoardInfo(id: "moodboard.png", title: "Moodboard", pageID: "pg-desktop", x: 0, y: 880, width: 1200, height: 800, kind: .image, blank: false, sha256: nil, hasSource: true),
                CanvasBoardInfo(id: "hero-mobile.dc.html", title: "Hero · iPhone", pageID: "pg-mobile", x: 0, y: 0, width: 390, height: 844, kind: .html, blank: false, sha256: nil, hasSource: true),
            ], updatedAt: now - 25 * 60_000, revision: 9),
        ]
        store.html["canvas-hero-1/hero-notte.dc.html"] = DemoPages.hero(title: "Ogni agente,<br>una sedia.", subtitle: "Cadrega mette Claude, Codex e Grok nella stessa stanza, sui tuoi Mac.", dark: true)
        store.html["canvas-hero-1/hero-alba.dc.html"] = DemoPages.hero(title: "Siediti.<br>Lavorano loro.", subtitle: "Chat, Bot e artefatti dei tuoi Mac, anche dal telefono.", dark: false)
        store.html["canvas-hero-1/hero-mobile.dc.html"] = DemoPages.hero(title: "Cadrega<br>in tasca.", subtitle: "I tuoi Mac, dal telefono.", dark: true, mobile: true)

        let widget = String(repeating: "a1", count: 32)
        store.html[widget] = DemoPages.tests
        store.widgets = [
            WidgetEntry(itemID: "w-item-1", conversationID: "p2", seq: 40, createdAt: now - 6 * 60_000,
                        visual: VisualRef(kind: "widget", sha256: widget, width: 1008, height: 560, posterDark: "tests-dark.jpg", posterLight: "tests-light.jpg", title: "Andamento dei test"),
                        chatTitle: "Rivedi la migrazione wire 4", provider: .codex, cwd: "/Users/demo/Projects/Atlas"),
        ]
        return store
    }

    static func macMini() -> DemoStore {
        let now = Date().timeIntervalSince1970 * 1000
        let store = DemoStore()
        store.pictures = [
            ("pic-render-1", "render-0412.png", 8, 1920, 1080, 22, .chat(conversationID: "m2", title: "Pipeline video 4K")),
            ("pic-render-2", "render-0413.png", 9, 1920, 1080, 26, .chat(conversationID: "m2", title: "Pipeline video 4K")),
            ("pic-archive", "contatto-foglio.png", 10, 1500, 1000, 95, .chat(conversationID: "m3", title: "Archivio foto: deduplicazione")),
        ]
        store.pages = [
            SpazioPage(id: "page-render", title: "Render farm: note operative", blocks: [
                block("r1", .text, "Cosa controllare quando la coda si ferma di notte."),
                block("r2", .todo, "Spazio libero sul volume dei render sopra i 200 GB", checked: true),
                block("r3", .todo, "Backup notturno concluso"),
                block("r4", .todo, "Nessun job in errore da più di un'ora"),
                block("r5", .table, rows: [["Coda", "Job", "Tempo medio"], ["4K", "12", "18 min"], ["Anteprime", "40", "2 min"]]),
                block("r6", .instructions, "Se un job fallisce due volte, fermati e scrivi qui il motivo invece di rilanciarlo."),
            ], updatedAt: now - 70 * 60_000, project: "/Users/studio/render-farm", tags: ["render", "notte"], color: "green", revision: 5),
        ]
        store.canvases = [
            CanvasDetail(id: "canvas-dash-2", title: "Cruscotto dei render", pages: [CanvasPageInfo(id: "pg-1", name: "Pagina 1")], boards: [
                CanvasBoardInfo(id: "cruscotto.dc.html", title: "Cruscotto", pageID: "pg-1", x: 0, y: 0, width: 1200, height: 760, kind: .html, blank: false, sha256: nil, hasSource: true),
            ], updatedAt: now - 4 * 3_600_000, revision: 4),
        ]
        store.html["canvas-dash-2/cruscotto.dc.html"] = DemoPages.dashboard
        return store
    }
}

/// Pictures for the sample data, drawn here: a soft gradient with a few shapes of light, or a
/// page-like mock-up for a board's still.
enum DemoArt {
    static let palettes: [[(CGFloat, CGFloat, CGFloat)]] = [
        [(0.06, 0.09, 0.20), (0.22, 0.38, 0.86), (0.55, 0.78, 1.00)],
        [(0.98, 0.72, 0.42), (0.95, 0.42, 0.36), (0.42, 0.20, 0.44)],
        [(0.08, 0.20, 0.22), (0.10, 0.55, 0.52), (0.72, 0.95, 0.82)],
        [(0.16, 0.10, 0.30), (0.50, 0.30, 0.86), (0.96, 0.62, 0.86)],
        [(0.10, 0.12, 0.16), (0.30, 0.36, 0.46), (0.86, 0.90, 0.96)],
        [(0.95, 0.86, 0.60), (0.92, 0.55, 0.25), (0.45, 0.16, 0.12)],
        [(0.04, 0.16, 0.34), (0.08, 0.50, 0.78), (0.60, 0.92, 0.98)],
        [(0.92, 0.94, 0.98), (0.62, 0.72, 0.95), (0.30, 0.34, 0.72)],
        [(0.14, 0.06, 0.10), (0.70, 0.16, 0.30), (1.00, 0.70, 0.50)],
        [(0.05, 0.14, 0.10), (0.20, 0.50, 0.24), (0.86, 0.94, 0.52)],
        [(0.20, 0.20, 0.24), (0.52, 0.46, 0.40), (0.96, 0.90, 0.80)],
    ]

    static func png(seed: Int, width: Int, height: Int, mockup: Bool = false) -> Data {
        let width = max(16, width), height = max(16, height)
        let space = CGColorSpaceCreateDeviceRGB()
        guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return Data() }
        let palette = palettes[abs(seed) % palettes.count]
        let colours = palette.map { CGColor(colorSpace: space, components: [$0.0, $0.1, $0.2, 1])! } as CFArray
        let w = CGFloat(width), h = CGFloat(height)
        if let gradient = CGGradient(colorsSpace: space, colors: colours, locations: [0, 0.55, 1]) {
            let turn = CGFloat(abs(seed) % 4)
            context.drawLinearGradient(gradient, start: CGPoint(x: turn.truncatingRemainder(dividingBy: 2) * w, y: 0), end: CGPoint(x: w - turn.truncatingRemainder(dividingBy: 2) * w, y: h), options: [])
        }
        if mockup {
            // A page: a headline bar, lines of text, a few columns.
            context.setFillColor(CGColor(colorSpace: space, components: [1, 1, 1, 0.92])!)
            context.fill(CGRect(x: w * 0.08, y: h * 0.72, width: w * 0.46, height: h * 0.08))
            context.setFillColor(CGColor(colorSpace: space, components: [1, 1, 1, 0.55])!)
            for line in 0..<3 { context.fill(CGRect(x: w * 0.08, y: h * (0.60 - CGFloat(line) * 0.07), width: w * (0.62 - CGFloat(line) * 0.1), height: h * 0.03)) }
            for bar in 0..<6 {
                let tall = h * (0.10 + CGFloat((bar * 7 + abs(seed) * 3) % 9) * 0.03)
                context.setFillColor(CGColor(colorSpace: space, components: [1, 1, 1, bar % 2 == 0 ? 0.85 : 0.5])!)
                context.fill(CGRect(x: w * (0.60 + CGFloat(bar) * 0.055), y: h * 0.14, width: w * 0.035, height: tall))
            }
        } else {
            for index in 0..<5 {
                let radius = min(w, h) * (0.12 + CGFloat((index * 5 + abs(seed)) % 7) * 0.04)
                let x = w * CGFloat((index * 37 + abs(seed) * 13) % 100) / 100
                let y = h * CGFloat((index * 53 + abs(seed) * 29) % 100) / 100
                context.setFillColor(CGColor(colorSpace: space, components: [1, 1, 1, 0.07 + CGFloat(index) * 0.02])!)
                context.fillEllipse(in: CGRect(x: x - radius, y: y - radius, width: radius * 2, height: radius * 2))
            }
        }
        guard let image = context.makeImage() else { return Data() }
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil) else { return Data() }
        CGImageDestinationAddImage(destination, image, nil)
        guard CGImageDestinationFinalize(destination) else { return Data() }
        return data as Data
    }
}

/// The sample boards' and widget's pages: self-contained HTML styled with the theme's variables.
enum DemoPages {
    static func hero(title: String, subtitle: String, dark: Bool, mobile: Bool = false) -> String {
        let background = dark ? "radial-gradient(120% 90% at 20% 10%, #24408f 0%, #0b1026 55%, #05060d 100%)" : "radial-gradient(120% 90% at 80% 0%, #ffd9a8 0%, #f6a27a 45%, #7a3d6b 100%)"
        let ink = dark ? "#f4f6ff" : "#2a1024"
        return """
        <!doctype html><html lang="it"><head><meta charset="utf-8"><title>Hero</title><style>
        html,body{margin:0;height:100%}
        body{font-family:var(--font-sans);background:\(background);color:\(ink);display:flex;flex-direction:column;justify-content:center;padding:\(mobile ? "40px 28px" : "0 96px");box-sizing:border-box;min-height:\(mobile ? 844 : 800)px}
        .tag{display:inline-block;font-size:\(mobile ? 13 : 15)px;letter-spacing:.14em;text-transform:uppercase;opacity:.75;margin-bottom:\(mobile ? 18 : 28)px}
        h1{font-size:\(mobile ? 52 : 104)px;line-height:1;margin:0 0 \(mobile ? 20 : 32)px;font-weight:700;letter-spacing:-.03em}
        p{font-size:\(mobile ? 18 : 26)px;line-height:1.35;max-width:\(mobile ? 320 : 720)px;margin:0 0 \(mobile ? 28 : 44)px;opacity:.86}
        .row{display:flex;gap:14px;flex-wrap:wrap}
        .cta{font:600 \(mobile ? 16 : 19)px var(--font-sans);padding:\(mobile ? "14px 22px" : "18px 30px");border-radius:999px;border:0;background:\(ink);color:\(dark ? "#0b1026" : "#ffe9d2")}
        .ghost{background:transparent;color:\(ink);box-shadow:inset 0 0 0 1.5px \(ink)55}
        </style></head><body>
        <span class="tag">Cadrega 3.5</span><h1>\(title)</h1><p>\(subtitle)</p>
        <div class="row"><button class="cta">Scarica per Mac</button><button class="cta ghost">Guarda il teaser</button></div>
        </body></html>
        """
    }

    static let dashboard = """
    <!doctype html><html lang="it"><head><meta charset="utf-8"><title>Cruscotto</title><style>
    html,body{margin:0}
    body{font-family:var(--font-sans);background:var(--color-background-tertiary);color:var(--color-text-primary);padding:40px 48px;min-height:760px;box-sizing:border-box}
    h1{font-size:30px;margin:0 0 6px} .sub{color:var(--color-text-secondary);font-size:16px;margin-bottom:28px}
    .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:18px;margin-bottom:26px}
    .card{background:var(--color-background-secondary);border:1px solid var(--color-border-tertiary);border-radius:16px;padding:20px}
    .k{font-size:13px;color:var(--color-text-secondary);text-transform:uppercase;letter-spacing:.08em} .v{font-size:40px;font-weight:700;margin-top:6px}
    .ok{color:var(--color-text-success)} .warn{color:var(--color-text-warning)}
    .bars{display:flex;align-items:flex-end;gap:14px;height:260px}
    .bar{flex:1;border-radius:10px 10px 0 0;background:var(--color-chart-1)} .bar:nth-child(even){background:var(--color-chart-3)}
    </style></head><body>
    <h1>Cruscotto dei render</h1><div class="sub">Mac mini · ultime 24 ore</div>
    <div class="grid"><div class="card"><div class="k">Job conclusi</div><div class="v ok">52</div></div><div class="card"><div class="k">In coda</div><div class="v">7</div></div><div class="card"><div class="k">Falliti</div><div class="v warn">1</div></div></div>
    <div class="card"><div class="k">Minuti per job</div><div class="bars" style="margin-top:16px">
    <div class="bar" style="height:42%"></div><div class="bar" style="height:64%"></div><div class="bar" style="height:38%"></div><div class="bar" style="height:86%"></div><div class="bar" style="height:58%"></div><div class="bar" style="height:72%"></div><div class="bar" style="height:47%"></div><div class="bar" style="height:91%"></div>
    </div></div></body></html>
    """

    static let tests = """
    <!doctype html><html lang="it"><head><meta charset="utf-8"><title>Andamento dei test</title><style>
    body{font-family:var(--font-sans);margin:0;padding:20px;color:var(--color-text-primary);background:var(--color-background-tertiary)}
    h2{margin:0 0 4px;font-size:var(--font-heading-xl-size)} .sub{color:var(--color-text-secondary);font-size:var(--font-text-lg-size);margin-bottom:18px}
    .row{display:flex;align-items:center;gap:12px;margin:10px 0} .name{width:92px;font-size:14px;color:var(--color-text-secondary)}
    .track{flex:1;height:14px;border-radius:999px;background:var(--color-background-primary);overflow:hidden;border:1px solid var(--color-border-tertiary)}
    .fill{height:100%;border-radius:999px;background:var(--color-chart-3);transition:width .5s ease}
    .n{width:64px;text-align:right;font:600 14px var(--font-mono)}
    button{margin-top:16px;font:600 15px var(--font-sans);padding:11px 18px;border-radius:999px;border:1px solid var(--color-border-secondary);background:var(--color-background-secondary);color:var(--color-text-primary)}
    .note{margin-top:12px;font-size:13px;color:var(--color-text-tertiary)}
    </style></head><body>
    <h2>Andamento dei test</h2><div class="sub">wire 4 · ultima esecuzione</div>
    <div id="rows"></div><button id="again">Riesegui</button><div class="note" id="note">36 test, 6 suite</div>
    <script>
    const suites=[['Decodifica',9,9],['Timeline',6,6],['Liste',8,8],['Composer',5,5],['Markdown',4,4],['Core vivo',4,4]];
    const draw=()=>{document.getElementById('rows').innerHTML=suites.map(([n,ok,all])=>`<div class="row"><div class="name">${n}</div><div class="track"><div class="fill" style="width:${Math.round(ok/all*100)}%"></div></div><div class="n">${ok}/${all}</div></div>`).join('')};
    draw();let runs=1;document.getElementById('again').addEventListener('click',()=>{runs++;document.getElementById('note').textContent='36 test, 6 suite · eseguiti '+runs+' volte';draw()});
    </script></body></html>
    """
}
