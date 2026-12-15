import SwiftUI

/// Progetti: a large title, «Tutti» and each Mac as pills, then every project as a flat row (its
/// folder, its name, a quiet chevron) with the pen that starts a chat in it on its Mac.
struct ProjectsScreen: View {
    @Environment(ComputerHub.self) private var hub
    @Environment(AppRouter.self) private var router

    var body: some View {
        @Bindable var router = router
        let rows = ProjectListEntry.rows(for: hub.computers.filter { router.projectsComputerFilter == nil || $0.id == router.projectsComputerFilter })
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                ScreenTitle(text: "Progetti")
                    .padding(.horizontal, 16)
                    .padding(.top, 4)
                    .padding(.bottom, 18)
                if hub.computers.count > 1 {
                    MacFilterRow(selection: $router.projectsComputerFilter)
                        .padding(.bottom, 26)
                }
                Text("Progetti")
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(Color.ink)
                    .padding(.horizontal, 16)
                    .padding(.bottom, 6)
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(rows) { row in projectRow(row) }
                }
            }
            .padding(.bottom, 32)
        }
        .background(Color.canvas)
        .overlay {
            if hub.computers.isEmpty {
                EmptyComputersView()
            } else if rows.isEmpty {
                ContentUnavailableView("Nessun progetto", systemImage: "folder", description: Text("I progetti dei tuoi Mac compaiono qui quando un Mac è collegato."))
            }
        }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button { router.compose(on: router.projectsComputerFilter) } label: { Label("Nuova chat", systemImage: "square.and.pencil") }
                    Button { Task { await hub.refreshAll() } } label: { Label("Aggiorna", systemImage: "arrow.clockwise") }
                    Button { router.showingComputers = true } label: { Label("Computer", systemImage: "macbook.and.iphone") }
                } label: { Image(systemName: "ellipsis").foregroundStyle(Color.ink) }
                .accessibilityLabel("Altro")
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await hub.refreshAll() }
    }

    private func projectRow(_ row: ProjectListEntry) -> some View {
        let computer = hub.computer(row.computerID)
        return ProjectListRow(
            computerID: row.computerID,
            project: row.project,
            entries: row.chats,
            computerSymbol: (hub.computers.count > 1 && router.projectsComputerFilter == nil) ? computer?.symbol : nil,
            computerName: computer?.name,
            onCompose: { router.compose(on: row.computerID, cwd: row.project.cwd) }
        )
        .padding(.leading, 18)
        .padding(.trailing, 10)
    }
}

/// Both project lists use the Mac's synced inventory, including projects with no chats yet.
struct ProjectListEntry: Identifiable {
    let computerID: String
    let project: Project
    let chats: [ChatEntry]
    var id: String { "\(computerID)/\(project.cwd)" }

    @MainActor static func rows(for computers: [Computer]) -> [ProjectListEntry] {
        computers.flatMap { computer in
            let chats = ChatLists.entries([computer.chats]).filter { !$0.conversation.projectless }
            let grouped = Dictionary(grouping: chats, by: \.conversation.cwd)
            return computer.projectChoices.map { project in
                ProjectListEntry(computerID: computer.id, project: project, chats: grouped[project.cwd] ?? [])
            }
        }
    }
}

/// Shared synced project row used 1:1 in both `ProjectsScreen` and Home's `Progetti` tab:
/// compact folder icon, name (plus optional git branch), pin/Mac indicators, live `ProjectSigns`, and compose button.
struct ProjectListRow: View {
    var computerID: String
    var project: Project
    var entries: [ChatEntry]
    var computerSymbol: String?
    var computerName: String?
    var onCompose: () -> Void

    var body: some View {
        HStack(spacing: 0) {
            NavigationLink(value: HubRoute.project(computerID: computerID, cwd: project.cwd)) {
                HStack(spacing: 12) {
                    Image(systemName: project.pinned ? "folder.fill" : "folder")
                        .font(.system(size: 17, weight: .regular))
                        .foregroundStyle(Color.ink)
                        .frame(width: 24)
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 5) {
                            Text(project.name)
                                .font(.system(size: 16.5, weight: .regular))
                                .foregroundStyle(Color.ink)
                                .lineLimit(1)
                            if project.pinned {
                                Image(systemName: "pin.fill")
                                    .font(.system(size: 9))
                                    .foregroundStyle(Color.inkTertiary)
                                    .accessibilityLabel("Progetto fissato")
                            }
                            Image(systemName: "chevron.right")
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(Color.inkTertiary)
                            if let computerSymbol {
                                Image(systemName: computerSymbol)
                                    .font(.system(size: 11))
                                    .foregroundStyle(Color.inkTertiary)
                                    .accessibilityLabel(computerName ?? "Mac")
                            }
                        }
                        if let branch = project.branch, !branch.isEmpty {
                            HStack(spacing: 3) {
                                Image(systemName: "arrow.triangle.branch")
                                    .font(.system(size: 9.5, weight: .medium))
                                Text(branch)
                                    .font(.system(size: 12))
                                    .lineLimit(1)
                            }
                            .foregroundStyle(Color.inkSecondary)
                        }
                    }
                    Spacer(minLength: 8)
                    ProjectSigns(entries: entries)
                }
                .padding(.vertical, 10)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)

            Button(action: onCompose) {
                Image(systemName: "square.and.pencil")
                    .font(.system(size: 17))
                    .foregroundStyle(Color.inkSecondary)
                    .frame(width: 44, height: 44)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Nuova chat in \(project.name)")
        }
    }
}

/// A project's row end: the nine-dot indicator while a chat in it works (Orchestra's mark when only started
/// chats do), how many wait for the person, and the pull request its chats last touched.
struct ProjectSigns: View {
    var entries: [ChatEntry]
    var body: some View {
        let running = entries.first { $0.status == .running }
        let orchestra = entries.contains { $0.orchestra?.working == true }
        let waiting = entries.filter { $0.status == .attention }.count
        let linked = entries.filter { $0.pullRequest != nil }
        let open = linked.first { $0.pullRequest?.state == "open" } ?? linked.first
        HStack(spacing: 8) {
            if let pr = open?.pullRequest { PullRequestBadge(pr: pr, count: linked.count) }
            if waiting > 0 {
                Label("\(waiting)", systemImage: "hand.raised.fill")
                    .labelStyle(.titleAndIcon)
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(Color.amber)
                    .accessibilityLabel("\(waiting) \(waiting == 1 ? "chat aspetta" : "chat aspettano") te")
            }
            if let running {
                RunDotsIndicatorView(kind: .running(RunSlotKey(computerID: running.computerID, chat: running.conversation)))
            } else if orchestra {
                OrchestraMarkView(size: 15, working: true).foregroundStyle(Color.inkSecondary)
            }
        }
    }
}

/// One project: its folder and name, «Chat» and «Fonti», its chats as flat rows, and the
/// composer that starts a chat in it on its Mac.
struct ProjectDetailScreen: View {
    let computerID: String
    let cwd: String
    @Environment(ComputerHub.self) private var hub
    @Environment(AppRouter.self) private var router
    @State private var section: Section = .chats
    @State private var model: ComposerModel

    enum Section: Hashable { case chats, sources }

    init(computerID: String, cwd: String) {
        self.computerID = computerID
        self.cwd = cwd
        let model = ComposerModel(computerID: computerID)
        model.cwd = cwd
        _model = State(initialValue: model)
    }

    private var computer: Computer? { hub.computer(computerID) }
    private var name: String { (cwd as NSString).lastPathComponent }
    private var project: Project? { computer?.projectChoices.first { $0.cwd == cwd } }
    private var chats: [ChatEntry] {
        guard let computer else { return [] }
        return ChatLists.entries([computer.chats])
            .filter { $0.conversation.cwd == cwd && !$0.conversation.isBotLike }
            .sorted { $0.conversation.updatedAt > $1.conversation.updatedAt }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 12) {
                    Image(systemName: "folder").font(.system(size: 26))
                    Text(name).font(.system(size: 30)).lineLimit(1).minimumScaleFactor(0.7)
                }
                .foregroundStyle(Color.ink)
                .padding(.horizontal, 16)
                .padding(.top, 4)
                .accessibilityAddTraits(.isHeader)
                if let computer {
                    HStack(spacing: 6) {
                        Circle().fill(LinkDot(link: computer.link, reach: computer.reach).color).frame(width: 6, height: 6)
                        Image(systemName: computer.symbol)
                        Text(computer.name)
                        if let branch = project?.branch { Text("·"); Image(systemName: "arrow.triangle.branch"); Text(branch) }
                    }
                    .font(.system(size: 13))
                    .foregroundStyle(Color.inkSecondary)
                    .padding(.horizontal, 16)
                    .padding(.top, 6)
                }
                HStack(spacing: 8) {
                    FilterPill(title: "Chat", selected: section == .chats) { withAnimation(.snappy) { section = .chats } }
                    FilterPill(title: "Fonti", selected: section == .sources) { withAnimation(.snappy) { section = .sources } }
                }
                .padding(.horizontal, 16)
                .padding(.top, 20)
                .padding(.bottom, 12)
                .sensoryFeedback(.selection, trigger: section)
                switch section {
                case .chats: chatList
                case .sources: sources
                }
            }
            .padding(.bottom, 24)
        }
        .background(Color.canvas)
        .scrollDismissesKeyboard(.interactively)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button { router.compose(on: computerID, cwd: cwd) } label: { Label("Nuova chat con opzioni", systemImage: "slider.horizontal.3") }
                    Button { UIPasteboard.general.string = cwd } label: { Label("Copia il percorso", systemImage: "doc.on.doc") }
                } label: { Image(systemName: "ellipsis").foregroundStyle(Color.ink) }
                .accessibilityLabel("Altro")
            }
        }
        .safeAreaBar(edge: .bottom) {
            if let computer {
                ComposerBar(model: model, computer: computer, chat: nil, autoFocus: false, placeholder: "Nuova chat in \(name)") { ref in
                    router.open(ref)
                }
            }
        }
        .onAppear { if let computer { model.settle(on: computer) } }
        .onChange(of: computer?.catalog) { if let computer { model.settle(on: computer); model.cwd = cwd } }
    }

    @ViewBuilder private var chatList: some View {
        let chats = chats
        if chats.isEmpty {
            Text("Nessuna chat in questo progetto. Scrivi qui sotto per iniziarne una su \(computer?.name ?? "questo Mac").")
                .font(.system(size: 15))
                .foregroundStyle(Color.inkSecondary)
                .padding(.horizontal, 16)
                .padding(.top, 20)
        } else {
            LazyVStack(alignment: .leading, spacing: 0) {
                ForEach(chats) { entry in
                    NavigationLink(value: entry.ref) {
                        HStack(alignment: .top, spacing: 10) {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(entry.conversation.displayTitle)
                                    .font(.system(size: 17))
                                    .foregroundStyle(Color.ink)
                                    .lineLimit(1)
                                HStack(spacing: 6) {
                                    ProviderMark(provider: entry.conversation.provider, model: entry.conversation.model, size: 13)
                                    Text(subtitle(entry)).lineLimit(1)
                                }
                                .font(.system(size: 15))
                                .foregroundStyle(Color.inkSecondary)
                            }
                            Spacer(minLength: 8)
                            ChatRowSigns(entry: entry)
                            StatusIndicator(entry: entry, showsProvider: false)
                        }
                        .padding(.vertical, 12)
                        .padding(.horizontal, 16)
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    if OrchestraFolds.shared.isOpen(entry) {
                        ForEach(entry.started) { started in
                            NavigationLink(value: ChatRef(computerID: entry.computerID, conversationID: started.id)) {
                                StartedChatRow(chat: started, computerID: entry.computerID, modelLabel: ComposerOptions.shortLabel(computer?.modelLabel(for: started.conversation) ?? started.conversation.model))
                                    .padding(.vertical, 8)
                                    .padding(.leading, 38)
                                    .padding(.trailing, 20)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }
        }
    }

    private func subtitle(_ entry: ChatEntry) -> String {
        if let preview = entry.conversation.preview?.text, !preview.isEmpty { return preview }
        let model = computer?.modelLabel(for: entry.conversation) ?? entry.conversation.model
        let age = entry.conversation.updatedAt.date.shortRelative
        return [entry.status == .inactive ? nil : entry.status.label, model.isEmpty ? nil : model, age].compactMap { $0 }.joined(separator: " · ")
    }

    @ViewBuilder private var sources: some View {
        let pages = ArtifactLists.view(hub.computers.map(\.artifactSource), filter: .pages, on: computerID, query: "").pages.filter { $0.page.project == cwd }
        VStack(alignment: .leading, spacing: 0) {
            fact("Percorso", cwd, "folder")
            if let branch = project?.branch { fact("Ramo", branch, "arrow.triangle.branch") }
            if let origin = project?.origin { fact("Origine", origin, "link") }
            if let computer { fact("Mac", computer.name, computer.symbol) }
            fact("Chat", "\(chats.count)", "bubble.left.and.bubble.right")
            if !pages.isEmpty {
                Text("Pagine di Spazio")
                    .font(.system(size: 17, weight: .semibold))
                    .padding(.top, 24)
                    .padding(.bottom, 4)
                ForEach(pages) { entry in
                    NavigationLink(value: ArtifactRoute.page(entry.ref)) {
                        HStack(spacing: 14) {
                            Image(systemName: "doc.text").frame(width: 24)
                            Text(entry.page.title.isEmpty ? "Senza titolo" : entry.page.title).lineLimit(1)
                            Spacer()
                            Image(systemName: "chevron.right").font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.inkTertiary)
                        }
                        .font(.system(size: 17))
                        .foregroundStyle(Color.ink)
                        .padding(.vertical, 12)
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .padding(.horizontal, 16)
    }

    private func fact(_ title: String, _ value: String, _ symbol: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 14) {
            Image(systemName: symbol).frame(width: 24).foregroundStyle(Color.inkSecondary)
            Text(title).foregroundStyle(Color.inkSecondary)
            Spacer(minLength: 12)
            Text(value).foregroundStyle(Color.ink).lineLimit(2).multilineTextAlignment(.trailing).textSelection(.enabled)
        }
        .font(.system(size: 16))
        .padding(.vertical, 11)
        .overlay(alignment: .bottom) { Rectangle().fill(Color.hairline).frame(height: 0.5) }
    }
}
