import SwiftUI

/// One search across every Mac: chats, Bots, projects, and Spazio's pages, canvases and widgets.
struct SearchScreen: View {
    @Environment(ComputerHub.self) private var hub
    @Environment(AppRouter.self) private var router
    @State private var query = ""
    @State private var presented = true

    private var trimmed: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        List {
            if trimmed.isEmpty {
                Text("Cerca nelle chat, nei Bot, nei progetti e negli artefatti di tutti i tuoi Mac.")
                    .font(.system(size: 15))
                    .foregroundStyle(Color.inkSecondary)
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)
            } else {
                results
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(Color.canvas)
        .navigationTitle("Cerca")
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $query, isPresented: $presented, placement: .navigationBarDrawer(displayMode: .always), prompt: "Cerca")
        .task(id: hub.computers.filter(\.isOnline).map(\.id)) {
            await withTaskGroup(of: Void.self) { group in
                for computer in hub.computers where computer.isOnline { group.addTask { await computer.loadArtifacts(force: false) } }
            }
        }
    }

    @ViewBuilder private var results: some View {
        let chats = ChatLists.search(ChatLists.entries(hub.chats()), query: trimmed).filter { !$0.conversation.isBotLike }
        let bots = BotLists.search(BotLists.entries(hub.computers.map(\.botSource)), query: trimmed)
        let projects = hub.computers.flatMap { c in c.projectChoices.filter { $0.name.localizedStandardContains(trimmed) || $0.cwd.localizedStandardContains(trimmed) }.map { (c, $0) } }
        let artifacts = ArtifactLists.view(hub.computers.map(\.artifactSource), filter: .all, on: nil, query: trimmed)
        let multi = hub.computers.count > 1
        if chats.isEmpty && bots.isEmpty && projects.isEmpty && artifacts.isEmpty {
            ContentUnavailableView.search(text: trimmed)
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
        }
        if !bots.isEmpty {
            Section("Bot") {
                ForEach(bots.prefix(12)) { entry in
                    Button { router.open(entry.ref, bot: true) } label: {
                        result(entry.name, entry.role.isEmpty ? entry.snippet : entry.role, "bubbles.and.sparkles", mac: multi ? entry.computerName : nil)
                    }
                }
            }
        }
        if !chats.isEmpty {
            Section("Chat") {
                ForEach(chats.prefix(30)) { entry in
                    NavigationLink(value: entry.ref) {
                        result(entry.conversation.displayTitle, entry.conversation.projectName, "bubble.left", mac: multi ? entry.computerName : nil)
                    }
                }
            }
        }
        if !projects.isEmpty {
            Section("Progetti") {
                ForEach(projects.prefix(20), id: \.1.cwd) { computer, project in
                    NavigationLink(value: HubRoute.project(computerID: computer.id, cwd: project.cwd)) {
                        result(project.name, project.cwd, "folder", mac: multi ? computer.name : nil)
                    }
                }
            }
        }
        if !artifacts.pages.isEmpty {
            Section("Pagine") {
                ForEach(artifacts.pages.prefix(20)) { entry in
                    NavigationLink(value: ArtifactRoute.page(entry.ref)) {
                        result(entry.page.title.isEmpty ? "Senza titolo" : entry.page.title, entry.page.projectName ?? "Spazio", "doc.text", mac: multi ? entry.computerName : nil)
                    }
                }
            }
        }
        if !artifacts.boards.isEmpty {
            Section("Canvas e widget") {
                ForEach(artifacts.boards.prefix(20)) { entry in
                    NavigationLink(value: route(entry)) {
                        result(entry.title, entry.detail, "rectangle.3.group", mac: multi ? entry.computerName : nil)
                    }
                }
            }
        }
    }

    private func route(_ entry: BoardEntry) -> ArtifactRoute {
        switch entry.content {
        case .canvas(let canvas): .canvas(computerID: entry.computerID, canvasID: canvas.id, title: canvas.displayTitle)
        case .widget(let widget): .widget(computerID: entry.computerID, widget: widget)
        }
    }

    private func result(_ title: String, _ subtitle: String, _ symbol: String, mac: String?) -> some View {
        HStack(spacing: 14) {
            Image(systemName: symbol).font(.system(size: 17)).foregroundStyle(Color.inkSecondary).frame(width: 24)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.system(size: 17)).foregroundStyle(Color.ink).lineLimit(1)
                let line = [subtitle, mac].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
                if !line.isEmpty { Text(line).font(.system(size: 14)).foregroundStyle(Color.inkSecondary).lineLimit(1) }
            }
        }
        .padding(.vertical, 2)
    }
}

/// The app's settings: how it looks, your name for the greeting, how a Bot's chat reads, the Macs.
struct SettingsScreen: View {
    @Environment(ComputerHub.self) private var hub
    @Environment(AppRouter.self) private var router
    @AppStorage("appearance") private var appearance = "system"
    @AppStorage("person.name") private var name = ""
    @AppStorage("bots.showsActivity") private var botsShowActivity = false

    var body: some View {
        Form {
            Section("Aspetto") {
                Picker("Tema", selection: $appearance) {
                    Text("Sistema").tag("system")
                    Text("Chiaro").tag("light")
                    Text("Scuro").tag("dark")
                }
                .pickerStyle(.segmented)
                .listRowBackground(Color.tile)
                TextField("Il tuo nome, per il saluto", text: $name)
                    .textContentType(.givenName)
                    .listRowBackground(Color.tile)
            }
            Section {
                Toggle("Mostra l'attività dei Bot", isOn: $botsShowActivity)
                    .listRowBackground(Color.tile)
            } header: {
                Text("Bot")
            } footer: {
                Text("Spento, la chat di un Bot mostra solo i messaggi, come su Mac. Acceso, anche gli strumenti e i ragionamenti.")
            }
            Section("Computer") {
                Button { router.showingComputers = true } label: {
                    HStack {
                        Label("Gestisci i Mac", systemImage: "macbook.and.iphone")
                        Spacer()
                        Text("\(hub.online.count) di \(hub.computers.count) collegati").foregroundStyle(Color.inkSecondary)
                    }
                }
                .foregroundStyle(Color.ink)
                .listRowBackground(Color.tile)
                if !hub.computers.contains(where: { $0.kind == .preview }) {
                    Button { hub.loadDemo() } label: { Label("Prova con i Mac di esempio", systemImage: "wand.and.stars") }
                        .foregroundStyle(Color.ink)
                        .listRowBackground(Color.tile)
                }
            }
            Section("Informazioni") {
                LabeledContent("Versione", value: Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "—")
                    .listRowBackground(Color.tile)
            }
        }
        .scrollContentBackground(.hidden)
        .background(Color.canvas)
        .navigationTitle("Impostazioni")
        .navigationBarTitleDisplayMode(.inline)
    }
}
