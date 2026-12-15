import Foundation

/// Two sample Macs with chats in every state, read through the same decoders as a core's answers:
/// for previews, the tests, and `CADREGA_DEMO=1`.
@MainActor
public enum DemoData {
    static func chat(_ id: String, _ title: String, cwd: String, provider: String, model: String, state: String = "completed", ago: Double, extra: [String: JSONValue] = [:]) -> JSONValue {
        let now = Date().timeIntervalSince1970 * 1000
        var object: [String: JSONValue] = [
            "id": .string(id), "title": .string(title), "cwd": .string(cwd), "provider": .string(provider), "model": .string(model),
            "state": .string(state), "updatedAt": .number(now - ago * 60_000), "createdAt": .number(now - ago * 60_000 - 3_600_000),
            "outcome": 2, "seen": 2, "turnEndedAt": .number(now - ago * 60_000),
        ]
        for (key, value) in extra { object[key] = value }
        return .object(object)
    }

    static func decode<T: Decodable>(_ value: JSONValue) -> T { try! value.decode(T.self) }

    public static func computers() -> [Computer] {
        let now = Date().timeIntervalSince1970 * 1000
        let pro = Computer(id: "demo-macbook-pro", name: "MacBook Pro", kind: .preview)
        pro.machine = "laptop"
        pro.link = .online
        pro.road = "lan"
        pro.latencyMS = 8
        let proChats: [JSONValue] = [
            chat("p1", "Liquid Glass per la tab bar", cwd: "/Users/demo/Projects/Atlas", provider: "claude", model: "claude-opus-5-5", state: "running", ago: 1,
                 extra: [
                    "runId": "run-p1",
                    "turnStartedAt": .number(now - 252_000),
                    "plan": [
                        "runId": "run-p1",
                        "turnId": "turn-p1",
                        "source": "cadrega",
                        "updatedAt": .number(now - 12_000),
                        "steps": [
                            ["content": "Mappare le barre disegnate a mano", "status": "completed"],
                            ["content": "Migrare la tab bar al vetro di iOS 26", "status": "completed"],
                            ["content": "Verificare contrasto in chiaro e OLED scuro", "status": "in_progress"],
                            ["content": "Lanciare la suite su simulatore iPhone 18 Pro", "status": "pending"],
                        ],
                    ],
                 ]),
            chat("p1-review", "Controllo del contrasto", cwd: "/Users/demo/Projects/Atlas", provider: "codex", model: "gpt-5.5-codex", state: "running", ago: 1,
                 extra: ["orchestra": ["parent": "p1", "key": "contrasto", "role": "Revisione", "live": ["runId": "run-review"]]]),
            chat("p2", "Rivedi la migrazione wire 4", cwd: "/Users/demo/Projects/Atlas", provider: "codex", model: "gpt-5.5-codex", state: "approval", ago: 3, extra: ["runId": "run-p2"]),
            chat("p3", "Teaser 3.5: musica e titoli", cwd: "/Users/demo/Projects/Orion", provider: "claude", model: "claude-sonnet-5-5", ago: 22, extra: ["outcome": 3, "seen": 2]),
            chat("p4", "Hero del sito, quarta passata", cwd: "/Users/demo/Projects/Orion", provider: "grok", model: "grok-5", ago: 180),
            chat("p5", "Idee per il nome della release", cwd: "/tmp/recenti/idee", provider: "claude", model: "claude-opus-5-5", ago: 60 * 26, extra: ["projectless": true]),
            chat("p6", "Bot Ricercatore", cwd: "/tmp/bots/ricercatore", provider: "claude", model: "claude-sonnet-5-5", state: "running", ago: 2,
                 extra: ["runId": "run-p6", "turnStartedAt": .number(now - 95_000),
                         "bot": ["name": "Ricercatore", "label": "Ricerca e fonti", "shape": "hex", "color": "blue", "description": "Cerca fonti affidabili, le legge per intero e le riassume con i link."],
                         "preview": ["text": "Ho trovato tre fonti nuove sul vetro di iOS 26.", "at": .number(now - 2_400_000)]]),
            chat("p7", "Bot Revisore", cwd: "/tmp/bots/revisore", provider: "codex", model: "gpt-5.5-codex", state: "approval", ago: 4,
                 extra: ["runId": "run-p7", "turnStartedAt": .number(now - 240_000),
                         "bot": ["name": "Revisore", "label": "Rilegge ogni diff", "shape": "shield", "color": "violet", "description": "Rilegge le modifiche prima che entrino nella linea principale e dice cosa non torna."],
                         "preview": ["text": "La seconda lettura è chiusa: due punti da sistemare.", "at": .number(now - 900_000)]]),
            chat("p8", "Bot Copy", cwd: "/tmp/bots/copy", provider: "claude", model: "claude-opus-5-5", ago: 75,
                 extra: ["outcome": 5, "seen": 4,
                         "bot": ["name": "Copy", "label": "Titoli e testi del sito", "shape": "sparkle", "color": "orange", "description": "Scrive titoli corti, in italiano, senza aggettivi di troppo."],
                         "preview": ["text": "Tre titoli per la hero: «Siediti. Lavorano loro.» è il mio preferito.", "at": .number(now - 4_500_000)]]),
            chat("p9", "Squadra lancio", cwd: "/tmp/bots/squadra", provider: "claude", model: "", ago: 130,
                 extra: ["group": ["members": ["p6", "p7", "p8"], "createdBy": "p6", "budget": 12],
                         "preview": ["text": "Copy: il teaser è pronto per la revisione.", "at": .number(now - 7_800_000), "author": "p8"]]),
        ]
        pro.conversations = proChats.map { decode($0) }
        pro.pullRequests = PullRequests.map(["p1": [["source": "branch", "pullRequest": [
            "url": "https://example.com/demo/pull/12", "number": 12, "title": "Tab bar", "state": "open", "isDraft": false, "syncedAt": .number(now),
        ]]]])
        pro.pulses = ["p6": decode(["doing": "tool", "tool": "web.search", "at": .number(now - 4_000)]), "p7": decode(["doing": "approval", "at": .number(now - 60_000)])]
        pro.approvals = [decode([
            "id": "ap1", "conversationId": "p2", "runId": "run-p2", "title": "Eseguire `pnpm test`?", "detail": "pnpm --filter core test -- wire4",
            "provider": "codex", "createdAt": .number(now - 180_000),
            "options": [["id": "deny", "label": "Nega", "allow": false, "scope": "once"], ["id": "once", "label": "Consenti una volta", "allow": true, "scope": "once"], ["id": "session", "label": "Consenti per la sessione", "allow": true, "scope": "session"]],
        ]), decode([
            "id": "ap2", "conversationId": "p7", "runId": "run-p7", "title": "Leggere packages/core/src/engine.ts?", "detail": "Read packages/core/src/engine.ts",
            "provider": "codex", "createdAt": .number(now - 60_000),
            "options": [["id": "deny", "label": "Nega", "allow": false, "scope": "once"], ["id": "once", "label": "Consenti una volta", "allow": true, "scope": "once"]],
        ])]
        pro.sidebar = SidebarState(pinned: ["p1", "p8", "p6", "p9"], pinnedProjects: ["/Users/demo/Projects/Atlas"], later: [LaterEntry(id: "p4", at: now - 7_200_000, until: now - 600_000), LaterEntry(id: "p5", at: now - 86_400_000)])
        pro.providers = [decode(["id": "claude", "label": "Claude", "available": true]), decode(["id": "codex", "label": "Codex", "available": true]), decode(["id": "grok", "label": "Grok", "available": true])]
        pro.catalog = decode([
            "models": [
                ["provider": "claude", "model": "claude-opus-5-5", "label": "Opus 5.5", "effort": "high", "efforts": ["low", "medium", "high", "xhigh", "max"], "isDefault": true],
                ["provider": "claude", "model": "claude-sonnet-5-5", "label": "Sonnet 5.5", "effort": "medium", "efforts": ["low", "medium", "high"]],
                ["provider": "claude", "providerInstanceId": "claude:lavoro", "model": "claude-opus-5-5", "label": "Opus 5.5", "accountName": "Lavoro", "effort": "high", "efforts": ["low", "medium", "high", "xhigh", "max"]],
                ["provider": "codex", "model": "gpt-5.5-codex", "label": "GPT-5.5 Codex", "effort": "medium", "efforts": ["minimal", "low", "medium", "high", "xhigh"], "isDefault": true],
                ["provider": "grok", "model": "grok-5", "label": "Grok 5", "effort": "", "efforts": []],
            ],
            "accounts": [["provider": "claude", "id": "claude:default", "name": "Personale", "enabled": true, "state": "connected"], ["provider": "claude", "id": "claude:lavoro", "name": "Lavoro", "enabled": true, "state": "connected"]],
            "errors": [:],
        ])
        pro.loadout = Loadout(slots: [ModelSelection(provider: .claude, model: "claude-opus-5-5", effort: "high"), nil, nil, nil, nil], defaultSlot: 0)
        pro.projects = Projects(items: [Project(cwd: "/Users/demo/Projects/Atlas", pinned: true, chats: 2), Project(cwd: "/Users/demo/Projects/Orion", chats: 2)], total: 2, defaultCwd: nil)
        pro.syncedAt = Date()
        pro.coreRelease = "3.5"
        pro.demo = DemoStore.macBookPro()
        pro.adopt(pro.demo!)

        let mini = Computer(id: "demo-mac-mini", name: "Mac mini", kind: .preview)
        mini.machine = "desktop"
        mini.link = .online
        mini.road = "relay"
        mini.latencyMS = 42
        let miniChats: [JSONValue] = [
            chat("m1", "Backup notturno dei render", cwd: "/Users/studio/render-farm", provider: "codex", model: "gpt-5.5-codex", state: "completed", ago: 9, extra: ["outcome": 4, "seen": 3]),
            chat("m2", "Pipeline video 4K", cwd: "/Users/studio/render-farm", provider: "codex", model: "gpt-5.5-codex", state: "running", ago: 0.5, extra: ["runId": "run-m2", "turnStartedAt": .number(now - 49_000)]),
            chat("m3", "Archivio foto: deduplicazione", cwd: "/Users/studio/archivio", provider: "claude", model: "claude-sonnet-5-5", state: "failed", ago: 95, extra: ["outcome": 1, "seen": 0]),
            chat("m4", "Bot Custode", cwd: "/tmp/bots/custode", provider: "codex", model: "gpt-5.5-codex", ago: 18,
                 extra: ["bot": ["name": "Custode dei render", "label": "Sorveglia la coda di notte", "shape": "house", "color": "green", "description": "Controlla la coda dei render ogni ora e avvisa quando un job si ferma."],
                         "preview": ["text": "Coda in ordine: 52 job conclusi, uno da rilanciare.", "at": .number(now - 1_080_000)]]),
            chat("m5", "Bot Archivista", cwd: "/tmp/bots/archivista", provider: "claude", model: "claude-sonnet-5-5", ago: 60 * 9,
                 extra: ["bot": ["name": "Archivista", "label": "Ordina e rinomina le foto", "shape": "cloud", "color": "yellow", "description": ""],
                         "preview": ["text": "Ho rinominato 214 foto di marzo.", "at": .number(now - 32_400_000)]]),
        ]
        mini.conversations = miniChats.map { decode($0) }
        mini.sidebar = SidebarState(later: [LaterEntry(id: "m3", at: now - 3_600_000, until: now + 5 * 3_600_000)])
        mini.providers = [decode(["id": "codex", "label": "Codex", "available": true]), decode(["id": "claude", "label": "Claude", "available": true])]
        mini.catalog = decode([
            "models": [
                ["provider": "codex", "model": "gpt-5.5-codex", "label": "GPT-5.5 Codex", "effort": "medium", "efforts": ["minimal", "low", "medium", "high", "xhigh"], "isDefault": true],
                ["provider": "codex", "model": "gpt-5.5-mini", "label": "GPT-5.5 mini", "effort": "low", "efforts": ["low", "medium"], "secondary": true],
                ["provider": "claude", "model": "claude-sonnet-5-5", "label": "Sonnet 5.5", "effort": "medium", "efforts": ["low", "medium", "high"], "isDefault": true],
            ],
            "errors": [:],
        ])
        mini.loadout = Loadout(slots: [ModelSelection(provider: .codex, model: "gpt-5.5-codex", effort: "medium")], defaultSlot: 0)
        mini.syncedAt = Date()
        mini.coreRelease = "3.4"
        mini.demo = DemoStore.macMini()
        mini.adopt(mini.demo!)
        // `CADREGA_DEMO_LINKS=mixed|three`: the sample Macs in different states, for the top pill.
        let links = ProcessInfo.processInfo.environment["CADREGA_DEMO_LINKS"]
        if links == "mixed" || links == "three" { mini.link = .connecting }
        if links == "three" {
            let studio = Computer(id: "demo-mac-studio", name: "Mac Studio", kind: .preview)
            studio.machine = "desktop"
            studio.link = .offline("Non raggiungibile")
            return [pro, mini, studio]
        }
        return [pro, mini]
    }

    /// A Bot's page: what was said, and the work between (tools, a thought) its chat leaves out.
    static func botPage(_ id: String) -> TimelinePage {
        func item(_ key: String, _ kind: String, _ order: Double, run: String, text: String = "", title: String = "", phase: String? = nil) -> JSONValue {
            var object: [String: JSONValue] = ["id": .string("\(id)-\(key)"), "conversationId": .string(id), "runId": .string(run), "kind": .string(kind), "title": .string(title), "text": .string(text), "status": "completed", "order": .number(order), "seq": .number(order)]
            if let phase { object["responsePhase"] = .string(phase) }
            return .object(object)
        }
        let items: [JSONValue] = [
            item("u1", "user", 1, run: "r1", text: "Ciao! Mi trovi due fonti serie sul Liquid Glass di iOS 26?"),
            item("t1", "reasoning", 2, run: "r1", text: "Cerco nella documentazione Apple e nelle sessioni WWDC."),
            item("t2", "tool", 3, run: "r1", title: "web.search Liquid Glass"),
            item("t3", "tool", 4, run: "r1", title: "web.fetch developer.apple.com"),
            item("a1", "assistant", 5, run: "r1", text: "Eccole:\n\n1. **Apple Developer, Adopting Liquid Glass**: la guida ufficiale, con gli esempi di `glassEffect`.\n2. **WWDC25, Meet Liquid Glass**: la sessione che spiega quando usarlo e quando no.", phase: "final"),
            item("u2", "user", 6, run: "r2", text: "Perfetto. Riassumimi la regola principale in una riga."),
            item("t4", "tool", 7, run: "r2", title: "file.read appunti.md"),
            item("a2", "assistant", 8, run: "r2", text: "Il vetro è per i comandi che fluttuano sopra il contenuto, mai per il contenuto stesso.", phase: "final"),
        ]
        let turns: [JSONValue] = [
            ["id": "t-r1", "conversationId": .string(id), "runId": "r1", "status": "completed"],
            ["id": "t-r2", "conversationId": .string(id), "runId": "r2", "status": "completed"],
        ]
        return try! JSONValue.object(["items": .array(items), "turns": .array(turns)]).decode(TimelinePage.self)
    }

    /// A page of a chat's timeline, for the demo's chats.
    public static func page(_ conversationID: String) -> TimelinePage {
        if ["p6", "p7", "p8", "p9", "m4", "m5"].contains(conversationID) { return botPage(conversationID) }
        let items: [JSONValue] = [
            ["id": "i1", "conversationId": .string(conversationID), "kind": "user", "text": "Rendi la tab bar in **Liquid Glass** e aggiungi il pulsante per una nuova chat.", "status": "completed", "order": 1],
            ["id": "i2", "conversationId": .string(conversationID), "kind": "reasoning", "title": "Ragionamento", "text": "La tab bar nativa di iOS 26 è già in vetro: serve solo il TabView con le Tab.", "status": "completed", "order": 2],
            ["id": "i3", "conversationId": .string(conversationID), "kind": "tool", "title": "rg TabView", "status": "completed", "order": 3,
             "activity": ["kind": "command", "command": "rg -n TabView apps/ios"], "parts": [["id": "out", "kind": "output", "format": "text", "text": "RootView.swift:12: TabView(selection: $tab) {"]],
             "media": conversationID == "p1" ? [
                 ["id": "pic-hero-a", "name": "hero-notte.png", "size": 240_000, "type": "image/png", "width": 1440, "height": 960, "origin": "agent", "action": "read"],
                 ["id": "pic-hero-b", "name": "hero-alba.png", "size": 230_000, "type": "image/png", "width": 1440, "height": 960, "origin": "agent", "action": "read"],
             ] : []],
            ["id": "i4", "conversationId": .string(conversationID), "kind": "tool", "title": "Modifica RootView.swift", "status": "completed", "order": 4,
             "activity": ["kind": "file.edit", "files": [["path": "apps/ios/Sources/CadregaApp/RootView.swift"]]],
             "media": conversationID == "p1" ? [
                 ["id": "pic-shot-1", "name": "tab-bar-vetro.png", "size": 310_000, "type": "image/png", "width": 1440, "height": 960, "origin": "agent", "action": "created"],
             ] : []],
            ["id": "i5", "conversationId": .string(conversationID), "kind": "assistant", "status": "completed", "order": 5, "responsePhase": "final", "text": """
            Fatto. La barra ora usa il vetro nativo:

            ## Cosa è cambiato
            - `TabView` con tre **Tab**: Chat, Bot, Artefatti
            - `.tabBarMinimizeBehavior(.onScrollDown)` per ridurla scorrendo
            - un pulsante `+` in vetro per la nuova chat

            > Il vetro si adatta da solo al tema chiaro e scuro.

            ```swift
            TabView {
                Tab("Chat", systemImage: "bubble.left.and.bubble.right") { ChatListScreen() }
            }
            .tabBarMinimizeBehavior(.onScrollDown)
            ```

            Vuoi che aggiunga anche l'accessorio in basso con lo stato del turno?
            """],
        ]
        let demoContext: JSONValue = conversationID == "p1" ? [
            "seq": 12,
            "activeTurn": .null,
            "sessions": [[
                "session": [
                    "bindingId": "demo-bind-p1",
                    "conversationId": "p1",
                    "provider": "claude",
                    "providerInstanceId": "claude:default",
                    "workspace": "/Users/demo/Projects/Atlas",
                    "generation": 1,
                    "nativeId": "demo-native-p1",
                    "model": "claude-opus-5-5",
                ],
                "snapshot": [
                    "status": "observed",
                    "source": "provider",
                    "method": "claude-context-usage",
                    "measuredAt": .number(Date().timeIntervalSince1970 * 1000 - 15_000),
                    "model": "claude-opus-5-5",
                    "selectedModel": "claude-opus-5-5",
                    "nativeSessionId": "demo-native-p1",
                    "turnId": "demo-turn-1",
                    "runId": "run-p1",
                    "sessionBindingId": "demo-bind-p1",
                    "sessionGeneration": 1,
                    "seq": 12,
                    "used": 152_000,
                    "capacity": 200_000,
                    "autoCompactThreshold": 168_000,
                    "autoCompactEnabled": true,
                    "categories": [
                        "systemPrompt": 14_200,
                        "toolDefinitions": 28_400,
                        "rules": 6_800,
                        "skills": 9_600,
                        "mcp": 12_000,
                        "subagents": 8_200,
                        "conversation": 72_800,
                    ],
                ],
            ]],
        ] : .null
        return try! JSONValue.object(["items": .array(earlier(conversationID) + items), "turns": [], "context": demoContext]).decode(TimelinePage.self)
    }

    /// The chat that shows everything at work has a past long enough to read back through, so
    /// the page's end can go out of view.
    private static func earlier(_ conversationID: String) -> [JSONValue] {
        guard conversationID == "p1" else { return [] }
        return [
            ["id": "h1", "conversationId": "p1", "kind": "user", "text": "Prima di toccare la tab bar, dimmi dove sono le barre fatte a mano.", "status": "completed", "order": -5],
            ["id": "h2", "conversationId": "p1", "kind": "assistant", "status": "completed", "order": -4, "responsePhase": "final", "text": """
            Ne ho trovate tre, tutte disegnate a mano sopra il contenuto:

            ## Dove sono
            - `RootView.swift`: la barra in basso, un `HStack` con sfondo sfocato
            - `HubScreen.swift`: la barra del titolo, con il suo pulsante indietro
            - `ConversationScreen.swift`: la riga sopra il composer

            ## Cosa non torna
            1. Nessuna segue l'area sicura quando la tastiera sale.
            2. Lo sfondo sfocato non cambia con il tema scuro OLED.
            3. Il tocco sul bordo arriva alla lista sotto.

            Con iOS 26 le prime due diventano native; la terza resta nostra.
            """],
            ["id": "h3", "conversationId": "p1", "kind": "user", "text": "Bene. Parti dalla prima e fai controllare il contrasto a qualcun altro.", "status": "completed", "order": -3],
            ["id": "h4", "conversationId": "p1", "kind": "assistant", "status": "completed", "order": -2, "responsePhase": "final", "text": """
            Parto dalla barra in basso. Intanto ho avviato tre chat:

            - **Revisione** controlla il contrasto del vetro in chiaro e in scuro
            - **Test** fa girare la suite sul simulatore
            - **Testi** rilegge le etichette delle tab

            Un subagente cerca ogni `TabView` e la compilazione gira in background.
            """],
        ]
    }

    /// What works in a sample chat (`executions.list`): the first chat of the first Mac has a
    /// subagent, a build in the background and three chats its agent started, one of them asking;
    /// a finished chat still has two of its started chats at work.
    public static func executions(_ conversationID: String) -> [ExecutionSummary] {
        let now = Date().timeIntervalSince1970 * 1000
        // A chat at rest whose started chats still work: Orchestra's mark leads its line.
        if conversationID == "p3" {
            let resting: [JSONValue] = [
                ["id": "demo-chat-music", "conversationId": "p3", "kind": "agent", "name": "musica", "status": "running", "startSeq": 2, "startedAt": .number(now - 420_000),
                 "chat": ["id": "p3-music", "key": "musica", "title": "Taglio della musica", "provider": "claude", "model": "claude-opus-5-5", "role": "Montaggio", "state": "running",
                          "doing": "Allinea i tagli al tempo", "spent": ["tokens": 31_000, "cost": 0.44]]],
                ["id": "demo-chat-titles", "conversationId": "p3", "kind": "agent", "name": "titoli", "status": "running", "startSeq": 3, "startedAt": .number(now - 300_000),
                 "chat": ["id": "p3-titles", "key": "titoli", "title": "Titoli di coda", "provider": "codex", "model": "gpt-5.5-codex", "role": "Testi", "state": "running",
                          "asks": true, "question": "Uso il carattere del sito o quello del teaser?"]],
            ]
            return resting.map { decode($0) }
        }
        guard conversationID == "p1" else { return [] }
        let list: [JSONValue] = [
            ["id": "demo-agent-tabview", "conversationId": "p1", "runId": "run-p1", "kind": "agent", "name": "Cerca i TabView", "status": "running", "startSeq": 3,
             "startedAt": .number(now - 118_000), "items": 9, "tools": 6, "provider": "claude", "lastActivity": "rg -n TabView apps/ios",
             "activations": [["prompt": "Trova ogni TabView dell'app e di' quali disegnano la barra a mano."]]],
            ["id": "demo-shell-build", "conversationId": "p1", "runId": "run-p1", "kind": "background-command", "name": "xcodebuild", "status": "running", "startSeq": 4,
             "startedAt": .number(now - 64_000), "command": "xcodebuild -scheme Cadrega -destination 'name=iPhone 18 Pro' build", "background": true],
            ["id": "demo-chat-review", "conversationId": "p1", "runId": "run-p1", "kind": "agent", "name": "contrasto", "status": "running", "startSeq": 5, "startedAt": .number(now - 200_000),
             "chat": ["id": "p1-review", "key": "contrasto", "title": "Controllo del contrasto", "provider": "codex", "model": "gpt-5.5-codex", "role": "Revisione", "state": "running",
                      "doing": "Misura il contrasto in scuro", "agents": 1, "agentsTotal": 1, "jobs": 1, "jobsTotal": 1,
                      "running": [["id": "demo-review-agent", "kind": "agent", "name": "Misure"], ["id": "demo-review-shell", "kind": "background-command", "name": "swift test"]],
                      "spent": ["tokens": 48_200, "cost": 0.62]]],
            ["id": "demo-chat-tests", "conversationId": "p1", "runId": "run-p1", "kind": "agent", "name": "test", "status": "running", "startSeq": 6, "startedAt": .number(now - 150_000),
             "chat": ["id": "p1-test", "key": "test", "title": "Suite sul simulatore", "provider": "claude", "model": "claude-sonnet-5-5", "role": "Test", "state": "running",
                      "asks": true, "question": "Posso cancellare i dati del simulatore?", "spent": ["tokens": 21_900, "cost": 0.18]]],
            ["id": "demo-chat-copy", "conversationId": "p1", "runId": "run-p1", "kind": "agent", "name": "testi", "status": "running", "startSeq": 7, "startedAt": .number(now - 96_000),
             "chat": ["id": "p1-copy", "key": "testi", "title": "Etichette delle tab", "provider": "grok", "model": "grok-5", "role": "Testi", "state": "running",
                      "doing": "Rilegge le etichette", "spent": ["tokens": 9_400, "cost": 0.07]]],
        ]
        return list.map { decode($0) }
    }

    public static func gitSummary(cwd: String) -> GitSummary? {
        guard !cwd.isEmpty else { return nil }
        if cwd.contains("Atlas") {
            return GitSummary(branch: "feat/ios-app", additions: 428, deletions: 94, files: 11)
        }
        return GitSummary(branch: "main", additions: 36, deletions: 8, files: 2)
    }

    public static func environment(_ conversationID: String) -> EnvironmentSnapshot {
        let now = Date().timeIntervalSince1970 * 1000
        guard conversationID == "p1" else { return EnvironmentSnapshot() }
        return EnvironmentSnapshot(resources: [
            EnvironmentResource(
                id: "env-vite",
                conversationId: "p1",
                terminalId: "term-vite",
                kind: "terminal",
                source: "agent",
                title: "Dev server",
                command: "pnpm --filter renderer dev",
                cwd: "/Users/demo/Projects/Atlas",
                pid: 48210,
                status: "running",
                startedAt: now - 480_000,
                ports: [5173],
                startedBy: "agent",
                listening: [ListeningPort(port: 5173, since: now - 475_000)],
                usage: EnvironmentUsage(memoryMb: 312, cpu: 4.2)
            ),
            EnvironmentResource(
                id: "env-xcode",
                conversationId: "p1",
                terminalId: "term-xcode",
                kind: "terminal",
                source: "agent",
                title: "xcodebuild test",
                command: "xcodebuild -scheme Cadrega -destination 'name=iPhone 18 Pro' test",
                cwd: "/Users/demo/Projects/Atlas/apps/ios",
                pid: 49104,
                status: "running",
                startedAt: now - 64_000,
                ports: [],
                startedBy: "agent",
                listening: [],
                usage: EnvironmentUsage(memoryMb: 1840, cpu: 62.5)
            ),
        ])
    }

    public static func chatMedia(_ conversationID: String) -> [ChatMedia] {
        guard conversationID == "p1" else { return [] }
        let now = Date().timeIntervalSince1970 * 1000
        let list: [JSONValue] = [
            ["id": "demo-img-1", "name": "tabbar-dark.png", "size": 142_000, "type": "image/png", "width": 1179, "height": 2556, "origin": "agent", "action": "created", "createdAt": .number(now - 300_000)],
            ["id": "demo-img-2", "name": "tabbar-light.png", "size": 128_000, "type": "image/png", "width": 1179, "height": 2556, "origin": "agent", "action": "created", "createdAt": .number(now - 180_000)],
        ]
        return list.map { decode($0) }
    }
}
