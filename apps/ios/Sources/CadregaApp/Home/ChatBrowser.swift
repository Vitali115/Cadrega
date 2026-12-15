import SwiftUI

struct ChatBrowser: View {
    enum Presentation {
        case home(page: Binding<HomeList?>)
        case sidebar(query: String, bottom: CGFloat, close: () -> Void)
    }

    var presentation: Presentation
    @Environment(ComputerHub.self) private var hub
    @Environment(AppRouter.self) private var router
    @State private var pagerHeight: CGFloat = 0
    @State private var expandedActivity: Set<String> = []
    @State private var recentOpen = false
    @State private var unfolded: Set<String> = []
    @State private var renaming: ChatEntry?
    @State private var newTitle = ""
    @State private var actionError: String?
    @State private var done = 0

    private static let groupLimit = 5
    private var chats: [ComputerChats] { hub.chats(topLevelOnly: true) }

    var body: some View {
        TimelineView(.periodic(from: .now, by: 30)) { context in
            let now = context.date.timeIntervalSince1970 * 1000
            switch presentation {
            case let .home(page):
                pager(page: page, now: now)
            case let .sidebar(query, bottom, close):
                stream(query: query, bottom: bottom, now: now, close: close)
            }
        }
        .alert("Rinomina", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("Titolo", text: $newTitle)
            Button("Annulla", role: .cancel) { renaming = nil }
            Button("Rinomina") { rename() }
        }
        .alert("Non è stato possibile", isPresented: Binding(get: { actionError != nil }, set: { if !$0 { actionError = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(actionError ?? "") }
        .sensoryFeedback(.success, trigger: done)
    }

    /// Home's unified vertical scroll following Desktop's Sidebar hierarchy:
    /// Bots (pinned avatar grid + rows) -> Pinned chats («Fissati») -> active list (Progetti / Attività / Per dopo).
    private func pager(page: Binding<HomeList?>, now: Double) -> some View {
        let currentList = page.wrappedValue ?? .initial
        let botSplit = BotLists.sidebar(hub.computers.map(\.botSource))
        let pinnedChats = ChatLists.projects(chats).pinned
        return ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                LazyVStack(alignment: .leading, spacing: 0) {
                    if !botSplit.isEmpty {
                        HomeBotsSection(
                            split: botSplit,
                            onOpen: { entry in
                                router.activeBot = entry.ref
                                router.open(entry.ref)
                            },
                            onTogglePin: toggleBotPin,
                            onToggleRead: toggleBotRead
                        )
                    }
                    if !pinnedChats.isEmpty {
                        header("Fissati")
                        ForEach(pinnedChats) { chatRow($0, list: currentList == .later ? .activity : currentList, now: now) }
                    }
                    HomeListPill(selected: currentList, chats: chats) { list in
                        withAnimation(DevicesPill.spring) { page.wrappedValue = list }
                    }
                    .padding(.top, 16)
                    .padding(.bottom, 6)
                    switch currentList {
                    case .projects: projects(now: now, hasLeadingSections: !botSplit.isEmpty || !pinnedChats.isEmpty)
                    case .activity: activity(now: now, hasLeadingSections: !botSplit.isEmpty || !pinnedChats.isEmpty)
                    case .later: later(now: now)
                    }
                }
                .padding(.horizontal, 20)
                .frame(maxWidth: .infinity, alignment: .leading)
                // Room for the last row to clear the bottom pill and composer.
                Color.clear.frame(height: 16)
            }
            .frame(maxWidth: .infinity, minHeight: pagerHeight, alignment: .top)
            // A tap on empty ground dismisses the composer keyboard.
            .background { Color.clear.contentShape(.rect).onTapGesture { KeyboardObserver.dismiss() } }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { pagerHeight = $0 }
        .scrollIndicators(.hidden)
        .scrollDismissesKeyboard(.interactively)
        .refreshable { await hub.refreshAll() }
        .animation(.snappy(duration: 0.22), value: currentList)
        .accessibilityLabel(currentList.title)
    }

    @ViewBuilder private func projects(now: Double, hasLeadingSections: Bool) -> some View {
        let syncedRows = ProjectListEntry.rows(for: hub.computers)
        let recentGroups = ChatLists.projects(chats).groups.filter { $0.cwd == nil }

        if syncedRows.isEmpty, recentGroups.isEmpty, !hasLeadingSections {
            empty(hub.computers.isEmpty ? "Collega un Mac per vedere le chat" : "Nessun progetto", "I progetti dei tuoi Mac compaiono qui, sincronizzati.", symbol: "folder")
        }

        ForEach(syncedRows) { row in
            let computer = hub.computer(row.computerID)
            ProjectListRow(
                computerID: row.computerID,
                project: row.project,
                entries: row.chats,
                computerSymbol: hub.computers.count > 1 ? computer?.symbol : nil,
                computerName: computer?.name,
                onCompose: { router.compose(on: row.computerID, cwd: row.project.cwd) }
            )
            .contextMenu {
                Button { router.compose(on: row.computerID, cwd: row.project.cwd) } label: { Label("Nuova chat qui", systemImage: "square.and.pencil") }
                Button { pin(project: row.project.cwd, on: row.computerID, pinned: !row.project.pinned) } label: {
                    Label(row.project.pinned ? "Rimuovi dai fissati" : "Fissa progetto", systemImage: row.project.pinned ? "pin.slash" : "pin")
                }
            }
        }

        let recentChats = recentGroups.flatMap(\.chats)
        if !recentChats.isEmpty {
            collapsibleHeader("Recenti", count: recentChats.count, isOpen: recentOpen) {
                withAnimation(.snappy) { recentOpen.toggle() }
            }
            if recentOpen {
                let all = unfolded.contains("__recent__")
                ForEach(all ? recentChats : Array(recentChats.prefix(Self.groupLimit))) { chatRow($0, list: .projects, now: now) }
                if !all, recentChats.count > Self.groupLimit {
                    more("Altre \(recentChats.count - Self.groupLimit)") { unfolded.insert("__recent__") }
                }
            }
        }
    }

    @ViewBuilder private func activity(now: Double, hasLeadingSections: Bool) -> some View {
        let sections = SidebarLists.activity(chats, includeInactive: true, includePinned: false)
        if sections.isEmpty {
            if hasLeadingSections {
                header("Attività")
                Text("Nessuna chat attiva al momento.")
                    .font(.system(size: 14))
                    .foregroundStyle(Color.inkSecondary)
                    .padding(.vertical, 8)
            } else {
                empty(hub.computers.isEmpty ? "Collega un Mac per vedere le chat" : "Nessuna attività", "Le chat in corso, completate, inattive e quelle che aspettano te compaiono qui.", symbol: "bolt.horizontal")
            }
        }
        ForEach(sections) { section in
            if section.id == ChatStatus.inactive.rawValue || section.id == ChatStatus.running.rawValue {
                let isOpen = expandedActivity.contains(section.id)
                collapsibleHeader(section.title, count: section.chats.count, isOpen: isOpen, countColor: section.id == ChatStatus.running.rawValue ? .ink : .inkSecondary) {
                    withAnimation(.snappy) {
                        if isOpen { expandedActivity.remove(section.id) } else { expandedActivity.insert(section.id) }
                    }
                }
                if isOpen {
                    ForEach(section.chats) { chatRow($0, list: .activity, now: now) }
                }
            } else {
                header(section.title, count: section.chats.count, amber: section.amber)
                ForEach(section.chats) { chatRow($0, list: .activity, now: now) }
            }
        }
    }

    @ViewBuilder private func later(now: Double) -> some View {
        let sections = SidebarLists.later(chats, now: now)
        if sections.isEmpty {
            empty("Niente per dopo", "Tieni premuta una chat e scegli «Per dopo» o «Ricordamelo»: la ritrovi qui, con il suo promemoria.", symbol: "bookmark")
        }
        ForEach(sections) { section in
            header(section.title, count: section.chats.count, amber: section.amber)
            ForEach(section.chats) { chatRow($0, list: .later, now: now) }
        }
    }

    private func stream(query: String, bottom: CGFloat, now: Double, close: @escaping () -> Void) -> some View {
        let entries = ChatLists.entries(chats)
        return ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                if query.isEmpty {
                    header(entries.isEmpty ? "Nessuna chat" : "Chat")
                    ForEach(entries.filter(\.pinned)) { chatRow($0, list: .activity, now: now) }
                    ForEach(entries.filter { !$0.pinned }.sorted(by: ChatLists.newestFirst).prefix(60)) {
                        chatRow($0, list: .activity, now: now)
                    }
                } else {
                    let found = ChatLists.search(entries, query: query)
                    header(found.isEmpty ? "Nessuna chat" : "Chat", count: found.count)
                    ForEach(found.prefix(60)) { chatRow($0, list: .activity, now: now) }
                }
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 66 + bottom)
            .frame(maxWidth: .infinity, minHeight: pagerHeight, alignment: .topLeading)
            .background { Color.clear.contentShape(.rect).onTapGesture(perform: close) }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { pagerHeight = $0 }
        .scrollIndicators(.hidden)
        .scrollDismissesKeyboard(.interactively)
        .mask {
            VStack(spacing: 0) {
                Color.black
                LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom).frame(height: 32)
                Color.clear.frame(height: 50)
            }
        }
    }

    // MARK: Headings

    private func header(_ title: String, count: Int? = nil, amber: Bool = false) -> some View {
        HStack(spacing: 6) {
            Text(title)
                .font(.system(size: 15.5, weight: .semibold))
                .foregroundStyle(amber ? Color.amber : Color.inkSecondary)
            if let count {
                Text("\(count)")
                    .font(.system(size: 14).monospacedDigit())
                    .foregroundStyle(Color.inkTertiary)
            }
        }
        .padding(.top, 18)
        .padding(.bottom, 4)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(.rect)
        .onTapGesture { KeyboardObserver.dismiss() }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    private func collapsibleHeader(_ title: String, count: Int, isOpen: Bool, countColor: Color = .inkSecondary, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Image(systemName: "chevron.right")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(Color.inkTertiary)
                    .rotationEffect(.degrees(isOpen ? 90 : 0))
                Text(title)
                    .font(.system(size: 15.5, weight: .semibold))
                    .foregroundStyle(Color.inkSecondary)
                Text("\(count)")
                    .font(.system(size: 14).monospacedDigit())
                    .foregroundStyle(countColor)
                Spacer()
            }
            .padding(.top, 18)
            .padding(.bottom, 6)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(.isHeader)
        .accessibilityHint(isOpen ? "Chiude la sezione" : "Apre la sezione")
    }

    private func more(_ title: String, action: @escaping () -> Void) -> some View {
        Button {
            withAnimation(.snappy) { action() }
        } label: {
            Text(title)
                .font(.system(size: 14))
                .foregroundStyle(Color.inkSecondary)
                .frame(minHeight: 40)
                .contentShape(.rect)
        }
        .buttonStyle(SidebarRowStyle())
    }

    private func empty(_ title: String, _ text: String, symbol: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Image(systemName: symbol)
                .font(.system(size: 22))
                .foregroundStyle(Color.inkTertiary)
                .padding(.bottom, 4)
            Text(title)
                .font(.system(size: 17, weight: .semibold))
                .foregroundStyle(Color.ink)
            Text(text)
                .font(.system(size: 15))
                .foregroundStyle(Color.inkSecondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.top, 28)
        .padding(.trailing, 24)
        .accessibilityElement(children: .combine)
    }

    // MARK: Chats

    /// A chat's row and, attached under it, the chats its agent started.
    @ViewBuilder private func chatRow(_ entry: ChatEntry, list: HomeList, now: Double) -> some View {
        chatButton(entry, list: list, now: now)
        if OrchestraFolds.shared.isOpen(entry) {
            ForEach(entry.started) { started in
                Button {
                    router.open(ChatRef(computerID: entry.computerID, conversationID: started.id))
                } label: {
                    StartedChatRow(chat: started, computerID: entry.computerID, modelLabel: "", compact: true)
                        .padding(.leading, 14)
                        .padding(.vertical, 6)
                }
                .buttonStyle(SidebarRowStyle())
            }
        }
    }

    private func chatButton(_ entry: ChatEntry, list: HomeList, now: Double) -> some View {
        let computer = hub.computer(entry.computerID)
        let bot = entry.conversation.isBotLike
        return Button {
            router.open(entry.ref, bot: bot)
        } label: {
            if list == .activity || list == .later {
                ActivityChatRow(entry: entry, later: list == .later, now: now, computerSymbol: hub.computers.count > 1 ? computer?.symbol : nil)
            } else {
                compactChatRow(entry, computer: computer, bot: bot, now: now)
            }
        }
        .buttonStyle(SidebarRowStyle())
        .contextMenu {
            if !bot {
                ChatActionsMenu(entry: entry, perform: perform, rename: { startRename(entry) }, failed: { actionError = $0 })
            }
        }
        .accessibilityHint(bot ? "Apre il Bot" : "Apre la chat")
    }

    private func compactChatRow(_ entry: ChatEntry, computer: Computer?, bot: Bool, now: Double) -> some View {
        HStack(spacing: 10) {
            if !bot {
                ProviderMark(provider: entry.conversation.provider, model: entry.conversation.model, size: 15)
                    .foregroundStyle(Color.inkSecondary)
            }
            HStack(spacing: 6) {
                Text(bot && entry.conversation.bot?.name.isEmpty == false ? entry.conversation.bot!.name : entry.conversation.displayTitle)
                    .font(.system(size: 16.5, weight: entry.conversation.unseen ? .semibold : .regular))
                    .foregroundStyle(Color.ink)
                    .lineLimit(1)
                if entry.pinned {
                    Image(systemName: "pin.fill").font(.system(size: 9)).foregroundStyle(Color.inkTertiary)
                        .accessibilityLabel("Fissata")
                }
            }
            Spacer(minLength: 6)
            ChatRowSigns(entry: entry)
            StatusIndicator(entry: entry, showsProvider: false)
            if let saved = entry.later {
                let due = saved.until.map { $0 <= now } == true
                Image(systemName: due ? "bell.badge.fill" : "bookmark.fill")
                    .font(.system(size: 10))
                    .foregroundStyle(due ? Color.amber : Color.inkTertiary)
                    .accessibilityLabel(due ? "Promemoria arrivato" : "Salvata per dopo")
            }
            if hub.computers.count > 1, let computer {
                Image(systemName: computer.symbol).font(.system(size: 11)).foregroundStyle(Color.inkTertiary)
                    .accessibilityLabel(computer.name)
            }
        }
        .frame(minHeight: 42)
        .contentShape(.rect)
    }

    // MARK: What a held row does

    private func toggleBotPin(_ entry: BotEntry) {
        guard let computer = hub.computer(entry.computerID) else { return }
        Task {
            do {
                try await computer.pinChat(entry.conversation.id, !entry.pinned)
                done += 1
            } catch {
                actionError = error.localizedDescription
            }
        }
    }

    private func toggleBotRead(_ entry: BotEntry) {
        guard let computer = hub.computer(entry.computerID) else { return }
        Task {
            do {
                try await computer.markChatRead(entry.conversation.id, unread: !entry.unseen)
                done += 1
            } catch {
                actionError = error.localizedDescription
            }
        }
    }

    private func perform(_ entry: ChatEntry, _ op: SidebarOp) {
        guard let computer = hub.computer(entry.computerID) else { return }
        Task {
            do {
                try await computer.apply(op)
                done += 1
            } catch {
                actionError = error.localizedDescription
            }
        }
    }

    private func pin(project cwd: String, on computerID: String, pinned: Bool) {
        guard let computer = hub.computer(computerID) else { return }
        Task {
            do {
                try await computer.pinProject(cwd, pinned)
                done += 1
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
        guard !title.isEmpty, title != entry.conversation.title else { return }
        Task {
            do {
                try await computer.renameChat(entry.conversation.id, to: title)
                done += 1
            } catch {
                actionError = error.localizedDescription
            }
        }
    }

}
