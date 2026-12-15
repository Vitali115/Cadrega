import SwiftUI

/// A chat's row: its nine-dot run status or amber wait, its title, and a second line
/// that says what each list cares about: its project and model in Projects, its state and time in
/// Activity, its reminder in Later.
struct ChatRowView: View {
    var entry: ChatEntry
    var mode: ListMode
    var now: Double
    var showMac: Bool
    var symbol: String
    var modelLabel: String

    private var chat: Conversation { entry.conversation }

    var body: some View {
        if mode == .activity {
            ActivityChatRow(entry: entry, now: now, computerSymbol: showMac ? symbol : nil)
        } else {
            standardRow
        }
    }

    private var standardRow: some View {
        HStack(alignment: .top, spacing: 10) {
            StatusIndicator(entry: entry)
                .padding(.top, 1)
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline) {
                    Text(chat.displayTitle)
                        .font(.body.weight(chat.unseen ? .semibold : .regular))
                        .lineLimit(1)
                    Spacer(minLength: 6)
                    ChatRowSigns(entry: entry)
                    trailing
                }
                detail
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var trailing: some View {
        if mode == .later {
            if let later = entry.later {
                let time = ChatLists.laterTime(later, now: now)
                HStack(spacing: 4) {
                    if time.amber {
                        Circle().fill(Color.amber).frame(width: 6, height: 6)
                            .accessibilityHidden(true)
                    }
                    Text(time.text)
                        .font(.caption.weight(time.amber ? .semibold : .regular))
                        .foregroundStyle(time.amber ? Color.amber : .secondary)
                }
            }
        } else {
            HStack(spacing: 4) {
                if entry.later != nil {
                    Image(systemName: entry.later?.until.map { $0 <= now } == true ? "bell.badge.fill" : "bookmark.fill")
                        .font(.caption2)
                        .foregroundStyle(entry.later?.until.map { $0 <= now } == true ? Color.amber : .orange)
                }
                Text(chat.updatedAt.date, format: .relative(presentation: .numeric, unitsStyle: .narrow))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
    }

    @ViewBuilder private var detail: some View {
        HStack(spacing: 6) {
            if mode == .later {
                if let note = entry.later?.note, !note.isEmpty {
                    Text(note).lineLimit(1)
                } else {
                    Text(chat.projectName).lineLimit(1)
                }
                ProviderMark(provider: chat.provider, model: chat.model, size: 12)
            } else {
                ProviderMark(provider: chat.provider, model: chat.model, size: 12)
                Text(modelLabel).lineLimit(1)
            }
            if showMac {
                Spacer(minLength: 4)
                MacBadge(name: entry.computerName, symbol: symbol)
            }
        }
        .font(.caption)
        .foregroundStyle(.secondary)
    }
}

/// Activity and reminders on Home use the same status, project and timing as the Activity screen.
struct ActivityChatRow: View {
    var entry: ChatEntry
    var later = false
    var now: Double
    var computerSymbol: String?
    @Environment(\.isLiveSurface) private var isLiveSurface

    var body: some View {
        let chat = entry.conversation
        let titleText = chat.bot.flatMap { $0.name.isEmpty ? nil : $0.name } ?? chat.displayTitle
        return HStack(alignment: .top, spacing: 10) {
            VStack(alignment: .center, spacing: 5) {
                StatusIndicator(entry: entry, showsProvider: false)
                    .frame(width: 20, height: 20)
                ProviderMark(provider: chat.provider, model: chat.model, size: 13)
                    .foregroundStyle(Color.inkSecondary)
                    .frame(width: 20, height: 18)
            }
            .padding(.top, 1)

            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(titleText)
                        .font(.system(size: 16.5, weight: chat.unseen ? .semibold : .regular))
                        .foregroundStyle(Color.ink)
                        .lineLimit(1)
                    if entry.pinned, !later {
                        Image(systemName: "pin.fill")
                            .font(.system(size: 9))
                            .foregroundStyle(Color.inkTertiary)
                            .accessibilityLabel("Fissata")
                    }
                    Spacer(minLength: 4)
                    if let computerSymbol {
                        Image(systemName: computerSymbol)
                            .font(.system(size: 11))
                            .foregroundStyle(Color.inkTertiary)
                            .accessibilityLabel(entry.computerName)
                    }
                }
                .frame(minHeight: 20)

                HStack(spacing: 5) {
                    if later, let saved = entry.later {
                        reminder(saved, now: now)
                    } else {
                        Text(chat.projectless ? "Chat" : chat.projectName)
                            .font(.system(size: 13))
                            .foregroundStyle(Color.inkSecondary)
                            .lineLimit(1)
                        Text("·")
                            .font(.system(size: 12))
                            .foregroundStyle(Color.inkTertiary)
                        activityRowTime(entry, now: now)
                    }
                    Spacer(minLength: 6)
                    if !later, let saved = entry.later {
                        let due = saved.until.map { $0 <= now } == true
                        Image(systemName: due ? "bell.badge.fill" : "bookmark.fill")
                            .font(.system(size: 10.5))
                            .foregroundStyle(due ? Color.amber : Color.inkTertiary)
                            .accessibilityLabel(due ? "Promemoria arrivato" : "Salvata per dopo")
                    }
                    ChatRowSigns(entry: entry)
                }
                .frame(minHeight: 20)
            }
        }
        .padding(.vertical, 7)
        .contentShape(.rect)
    }

    @ViewBuilder private func activityRowTime(_ entry: ChatEntry, now: Double) -> some View {
        if entry.status == .running, isLiveSurface {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                let time = ChatLists.activityTime(entry, now: context.date.timeIntervalSince1970 * 1000)
                Text(time.text)
                    .font(.system(size: 13).monospacedDigit())
                    .foregroundStyle(Color.inkSecondary)
                    .lineLimit(1)
            }
        } else {
            let time = ChatLists.activityTime(entry, now: now)
            Text(time.text)
                .font(.system(size: 13, weight: time.amber ? .medium : .regular).monospacedDigit())
                .foregroundStyle(time.amber ? Color.amber : Color.inkTertiary)
                .lineLimit(1)
        }
    }

    /// A saved chat's second line: when its reminder comes (amber once it has) and the person's note.
    private func reminder(_ saved: LaterEntry, now: Double) -> some View {
        let time = ChatLists.laterTime(saved, now: now)
        return HStack(spacing: 5) {
            Image(systemName: saved.until == nil ? "bookmark" : "clock")
                .font(.system(size: 10, weight: .medium))
            Text(time.text)
                .font(.system(size: 13, weight: time.amber ? .semibold : .regular))
            if let note = saved.note, !note.isEmpty {
                Text("·").foregroundStyle(Color.inkTertiary)
                Text(note).font(.system(size: 13)).foregroundStyle(Color.inkSecondary)
            }
        }
        .foregroundStyle(time.amber ? Color.amber : Color.inkSecondary)
        .lineLimit(1)
    }
}

/// A chat's long-press menu, in the desktop's own words and order (apps/renderer ChatMenu.tsx
/// `chatRowMenuItems`, laterMenu.ts): pin, «Per dopo» and «Ricordamelo» for a chat that can be
/// saved, the read state of a chat with an ending to read, rename, then archive.
struct ChatActionsMenu: View {
    var entry: ChatEntry
    var perform: (ChatEntry, SidebarOp) -> Void
    var rename: () -> Void
    /// What went wrong, in the person's words.
    var failed: (String) -> Void = { _ in }
    @Environment(ComputerHub.self) private var hub

    var body: some View {
        let id = entry.conversation.id
        let now = nowMS()
        Button { perform(entry, .pin(id: id, pinned: !entry.pinned)) } label: {
            Label(entry.pinned ? "Rimuovi dai fissati" : "Fissa", systemImage: entry.pinned ? "pin.slash" : "pin")
        }
        if SidebarLists.canSaveLater(entry) {
            Button { perform(entry, .later(id: id, later: entry.later == nil, at: now)) } label: {
                Label(entry.later == nil ? "Per dopo" : "Togli da Per dopo", systemImage: entry.later == nil ? "bookmark" : "bookmark.slash")
            }
            Menu {
                ForEach(ChatLists.reminderChoices(now: now)) { choice in
                    Button(choice.label) {
                        // A time that passed while the menu stayed open is said, never a reminder in the past.
                        let picked = nowMS()
                        guard let until = ChatLists.reminderUntil(choice, pickedAt: picked) else { return failed(ChatLists.reminderPassed) }
                        perform(entry, .remind(id: id, until: until, at: picked))
                    }
                }
                if entry.later?.until != nil {
                    Divider()
                    Button(role: .destructive) { perform(entry, .remind(id: id, until: nil, at: nowMS())) } label: {
                        Label("Rimuovi promemoria", systemImage: "bell.slash")
                    }
                }
            } label: {
                Label("Ricordamelo", systemImage: "clock")
            }
        }
        // Only a chat with an ending to read can be marked.
        if entry.conversation.outcome > 0 {
            let unseen = entry.conversation.unseen
            Button { mark(unread: !unseen) } label: {
                Label(unseen ? "Segna come letta" : "Segna come da leggere", systemImage: unseen ? "checkmark" : "bell")
            }
        }
        Button(action: rename) { Label("Rinomina", systemImage: "pencil") }
        Divider()
        Button(role: .destructive) { perform(entry, .archive(id: id, archived: true)) } label: { Label("Archivia", systemImage: "archivebox") }
    }

    private func mark(unread: Bool) {
        guard let computer = hub.computer(entry.computerID) else { return }
        let id = entry.conversation.id
        Task {
            do { try await computer.markChatRead(id, unread: unread) } catch { failed(error.localizedDescription) }
        }
    }
}
