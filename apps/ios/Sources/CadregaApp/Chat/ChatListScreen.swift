import SwiftUI

/// Attività or Later (or the chats by project), opened from the Hub: every connected Mac's chats,
/// with the Mac pills when more than one Mac is there, and a search.
struct ChatListScreen: View {
    let mode: ListMode
    @Environment(ComputerHub.self) private var hub
    @Environment(AppRouter.self) private var router
    @State private var query = ""
    @State private var renaming: ChatEntry?
    @State private var newTitle = ""
    @State private var collapsed: Set<String> = []
    @State private var expandedActivity: Set<ChatStatus> = []
    @State private var actionError: String?
    @State private var haptic = 0

    var body: some View {
        @Bindable var router = router
        VStack(spacing: 0) {
            header
            TimelineView(.periodic(from: .now, by: 30)) { context in
                list(now: context.date.timeIntervalSince1970 * 1000)
                    .scrollContentBackground(.hidden)
            }
        }
        .background(Color.canvas)
        .navigationTitle(mode.label)
        .toolbarTitleDisplayMode(.inlineLarge)
        .searchable(text: $query, prompt: "Cerca nelle chat")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { router.compose(on: router.computerFilter) } label: { Image(systemName: "square.and.pencil").foregroundStyle(Color.ink) }
                    .accessibilityLabel("Nuova chat")
            }
        }
        .refreshable { await hub.refreshAll() }
        .alert("Rinomina la chat", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("Titolo", text: $newTitle)
            Button("Annulla", role: .cancel) { renaming = nil }
            Button("Rinomina") { rename() }
        }
        .alert("Non è stato possibile", isPresented: Binding(get: { actionError != nil }, set: { if !$0 { actionError = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(actionError ?? "") }
        .sensoryFeedback(.success, trigger: haptic)
    }

    private var chats: [ComputerChats] { hub.chats(on: router.computerFilter) }

    @ViewBuilder private var header: some View {
        @Bindable var router = router
        if hub.computers.count > 1 {
            MacFilterRow(selection: $router.computerFilter)
                .padding(.bottom, 8)
        }
    }

    // MARK: The lists

    @ViewBuilder private func list(now: Double) -> some View {
        if hub.computers.isEmpty {
            EmptyComputersView()
        } else if !query.isEmpty {
            List {
                ForEach(ChatLists.search(ChatLists.entries(chats), query: query)) { row($0, now: now, mode: .projects) }
            }
            .listStyle(.plain)
            .overlay { if ChatLists.search(ChatLists.entries(chats), query: query).isEmpty { ContentUnavailableView.search(text: query) } }
        } else {
            switch mode {
            case .projects: projects(now: now)
            case .activity: activity(now: now)
            case .later: later(now: now)
            }
        }
    }

    private var multiMac: Bool { hub.computers.count > 1 && router.computerFilter == nil }

    private func projects(now: Double) -> some View {
        let list = ChatLists.projects(chats)
        return List {
            if !list.pinned.isEmpty {
                Section {
                    ForEach(list.pinned) { row($0, now: now, mode: .projects, showMac: multiMac) }
                } header: {
                    Label("Fissate", systemImage: "pin.fill").font(.subheadline.weight(.semibold))
                }
            }
            ForEach(list.groups) { group in
                Section(isExpanded: expanded(group.id)) {
                    ForEach(group.chats) { row($0, now: now, mode: .projects, showMac: false) }
                } header: {
                    HStack(spacing: 8) {
                        Image(systemName: group.cwd == nil ? "clock" : group.pinnedProject ? "folder.fill" : "folder")
                            .foregroundStyle(.secondary)
                        Text(group.label).lineLimit(1).font(.subheadline.weight(.semibold))
                        if multiMac, let computer = hub.computer(group.computerID) {
                            MacBadge(name: computer.name, symbol: computer.symbol)
                        }
                        Spacer()
                        Button { router.compose(on: group.computerID, cwd: group.cwd) } label: { Image(systemName: "plus.circle") }
                            .buttonStyle(.borderless)
                            .accessibilityLabel("Nuova chat in \(group.label)")
                    }
                }
            }
        }
        .listStyle(.sidebar)
        .overlay { if list.groups.isEmpty && list.pinned.isEmpty { emptyList("Nessuna chat", "Avvia una chat su uno dei tuoi Mac da Home.") } }
    }

    private func activity(now: Double) -> some View {
        let groups = ChatLists.activity(chats)
        return List {
            ForEach(groups) { group in
                if group.status == .inactive || group.status == .running {
                    let isOpen = expandedActivity.contains(group.status)
                    Section {
                        if isOpen {
                            ForEach(group.chats) { row($0, now: now, mode: .activity) }
                        }
                    } header: {
                        Button {
                            withAnimation(.snappy) {
                                if isOpen { expandedActivity.remove(group.status) } else { expandedActivity.insert(group.status) }
                            }
                        } label: {
                            HStack {
                                activityHeader(group)
                                Spacer()
                                Image(systemName: isOpen ? "chevron.up" : "chevron.down")
                            }
                            .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                    }
                } else {
                    Section {
                        ForEach(group.chats) { row($0, now: now, mode: .activity) }
                    } header: { activityHeader(group) }
                }
            }
        }
        .listStyle(.plain)
        .overlay { if groups.isEmpty { emptyList("Nessuna attività", "Le chat in corso e quelle che aspettano te compaiono qui.") } }
    }

    private func activityHeader(_ group: ActivityGroup) -> some View {
        HStack {
            Text(group.status.label)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(group.status == .attention ? Color.amber : .secondary)
            Text("\(group.chats.count)").foregroundStyle(group.status == .running ? Color.ink : Color.inkSecondary)
        }
    }

    private func later(now: Double) -> some View {
        let groups = ChatLists.later(chats, now: now)
        return List {
            ForEach(groups) { group in
                Section {
                    ForEach(group.chats) { row($0, now: now, mode: .later) }
                } header: {
                    HStack {
                        Text(group.group.label).font(.subheadline.weight(.semibold)).foregroundStyle(group.group == .due ? Color.amber : .secondary)
                        Text("\(group.chats.count)").foregroundStyle(Color(uiColor: .secondaryLabel))
                    }
                }
            }
        }
        .listStyle(.plain)
        .overlay {
            if groups.isEmpty {
                emptyList("Niente per dopo", "Scorri una chat o tienila premuta per salvarla per dopo, con o senza promemoria.")
            }
        }
    }

    private func emptyList(_ title: String, _ text: String) -> some View {
        ContentUnavailableView(title, systemImage: mode.symbol, description: Text(text))
    }

    private func expanded(_ id: String) -> Binding<Bool> {
        Binding(get: { !collapsed.contains(id) }, set: { open in if open { collapsed.remove(id) } else { collapsed.insert(id) } })
    }

    // MARK: Rows

    /// A chat's row and, attached under it, the chats its agent started: each opens itself.
    @ViewBuilder private func row(_ entry: ChatEntry, now: Double, mode: ListMode, showMac: Bool? = nil) -> some View {
        let computer = hub.computer(entry.computerID)
        NavigationLink(value: entry.ref) {
            ChatRowView(entry: entry, mode: mode, now: now, showMac: showMac ?? multiMac, symbol: computer?.symbol ?? "desktopcomputer",
                        modelLabel: computer?.modelLabel(for: entry.conversation) ?? entry.conversation.model)
        }
        .listRowBackground(Color.canvas)
        .swipeActions(edge: .leading, allowsFullSwipe: true) { leadingSwipe(entry, mode: mode, now: now) }
        .swipeActions(edge: .trailing, allowsFullSwipe: mode != .later) { trailingSwipe(entry, mode: mode) }
        .contextMenu { ChatActionsMenu(entry: entry, perform: perform, rename: { startRename(entry) }, failed: { actionError = $0 }) }
        if OrchestraFolds.shared.isOpen(entry) {
            ForEach(entry.started) { started in
                NavigationLink(value: ChatRef(computerID: entry.computerID, conversationID: started.id)) {
                    StartedChatRow(chat: started, computerID: entry.computerID, modelLabel: ComposerOptions.shortLabel(computer?.modelLabel(for: started.conversation) ?? started.conversation.model))
                        .padding(.leading, 32)
                }
                .listRowBackground(Color.canvas)
                .listRowSeparator(.hidden, edges: .top)
            }
        }
    }

    @ViewBuilder private func leadingSwipe(_ entry: ChatEntry, mode: ListMode, now: Double) -> some View {
        if mode == .later {
            Button { perform(entry, .remind(id: entry.conversation.id, until: now + 3_600_000, at: now)) } label: { Label("Fra 1 ora", systemImage: "clock.arrow.circlepath") }
                .tint(.amber)
            if let tomorrow = ChatLists.laterPresets(now: now).first(where: { $0.id == "at:tomorrow:09:00" }) {
                Button { perform(entry, .remind(id: entry.conversation.id, until: tomorrow.until, at: now)) } label: { Label("Domani", systemImage: "sunrise") }
                    .tint(.indigo)
            }
        } else {
            Button { perform(entry, .pin(id: entry.conversation.id, pinned: !entry.pinned)) } label: {
                Label(entry.pinned ? "Togli" : "Fissa", systemImage: entry.pinned ? "pin.slash" : "pin")
            }
            .tint(.yellow)
        }
    }

    @ViewBuilder private func trailingSwipe(_ entry: ChatEntry, mode: ListMode) -> some View {
        if mode == .later {
            Button(role: .destructive) { perform(entry, .later(id: entry.conversation.id, later: false, at: nowMS())) } label: { Label("Togli", systemImage: "bookmark.slash") }
        } else {
            Button { perform(entry, .archive(id: entry.conversation.id, archived: true)) } label: { Label("Archivia", systemImage: "archivebox") }
                .tint(.gray)
            Button { perform(entry, .later(id: entry.conversation.id, later: entry.later == nil, at: nowMS())) } label: {
                Label(entry.later == nil ? "Per dopo" : "Togli", systemImage: entry.later == nil ? "bookmark" : "bookmark.slash")
            }
            .tint(.orange)
        }
    }

    private func perform(_ entry: ChatEntry, _ op: SidebarOp) {
        guard let computer = hub.computer(entry.computerID) else { return }
        Task {
            do {
                try await computer.apply(op)
                haptic += 1
            } catch {
                actionError = error.localizedDescription
            }
        }
    }

    private func startRename(_ entry: ChatEntry) {
        newTitle = entry.conversation.title
        renaming = entry
    }

    private func rename() {
        guard let entry = renaming, let computer = hub.computer(entry.computerID) else { return }
        let title = newTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        renaming = nil
        guard !title.isEmpty else { return }
        Task {
            do { try await computer.rename(entry.conversation.id, to: title) } catch { actionError = error.localizedDescription }
        }
    }
}

/// Projects | Activity | Later, in glass, with Later's count and its amber dot when a reminder has come.
struct ListSwitcher: View {
    @Binding var selection: ListMode
    var count: LaterCount
    @Namespace private var glass

    var body: some View {
        GlassEffectContainer(spacing: 4) {
            HStack(spacing: 2) {
                ForEach(ListMode.allCases) { mode in
                    Button {
                        withAnimation(.spring(response: 0.32, dampingFraction: 0.82)) { selection = mode }
                    } label: {
                        HStack(spacing: 5) {
                            Text(mode.label)
                            if mode == .later, count.saved > 0 {
                                Text("\(count.saved)")
                                    .font(.caption2.weight(.semibold).monospacedDigit())
                                    .foregroundStyle(.secondary)
                            }
                        }
                        .font(.subheadline.weight(selection == mode ? .semibold : .regular))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 8)
                        .overlay(alignment: .topTrailing) {
                            if mode == .later, count.due > 0 {
                                Circle().fill(Color.amber).frame(width: 8, height: 8).offset(x: -10, y: 4)
                                    .accessibilityLabel("\(count.due) promemoria")
                            }
                        }
                        .contentShape(.capsule)
                        .background {
                            if selection == mode {
                                Capsule().fill(.tint.opacity(0.16)).matchedGeometryEffect(id: "selected", in: glass)
                            }
                        }
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(selection == mode ? .isSelected : [])
                }
            }
            .padding(3)
            .glassEffect(.regular.interactive(), in: .capsule)
        }
        .sensoryFeedback(.selection, trigger: selection)
    }
}

/// «Tutti», then each Mac with its state, when more than one is there.
struct ComputerChips: View {
    @Environment(ComputerHub.self) private var hub
    @Binding var selection: String?

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            GlassEffectContainer(spacing: 6) {
                HStack(spacing: 6) {
                    chip(title: "Tutti", symbol: "square.grid.2x2", link: nil, id: nil)
                    ForEach(hub.computers) { computer in
                        chip(title: computer.name, symbol: computer.symbol, link: computer.link, id: computer.id)
                    }
                }
            }
        }
        .scrollClipDisabled()
        .sensoryFeedback(.selection, trigger: selection)
    }

    private func chip(title: String, symbol: String, link: Computer.Link?, id: String?) -> some View {
        Button {
            withAnimation(.snappy) { selection = id }
        } label: {
            HStack(spacing: 6) {
                Image(systemName: symbol).font(.caption)
                Text(title).font(.footnote.weight(selection == id ? .semibold : .regular))
                if let link { LinkDot(link: link) }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
        }
        .buttonStyle(.plain)
        .glassEffect(selection == id ? .regular.tint(.accentColor.opacity(0.3)).interactive() : .regular.interactive(), in: .capsule)
    }
}

/// No Mac yet: how to add one.
struct EmptyComputersView: View {
    @Environment(AppRouter.self) private var router
    @Environment(ComputerHub.self) private var hub
    var body: some View {
        ContentUnavailableView {
            Label("Nessun Mac collegato", systemImage: "macbook.and.iphone")
        } description: {
            Text("Collega il tuo MacBook Pro o il Mac mini con Cadrega Connect per vedere e avviare le chat da qui.")
        } actions: {
            Button("Collega un Mac") { router.showingComputers = true }
                .buttonStyle(.glassProminent)
            Button("Prova con dati di esempio") { hub.loadDemo() }
                .buttonStyle(.glass)
        }
    }
}
