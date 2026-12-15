import SwiftUI

/// Native iOS Riepilogo / Ambiente panel mirroring Desktop's `ActivityCard` (`ActivityPanel.tsx`):
/// project folder & git branch/diff, linked PRs, turn plan checklist, live servers, background
/// processes, Orchestra started chats, subagents, open browser tabs, media and widgets.
///
/// Works both inside a modal sheet from a chat's toolbar (`ActivitySummarySheet`) and embedded
/// directly as the «Riepilogo» horizontal tab inside `PanoramicaScreen`.
struct ActivitySummaryView: View {
    var chat: Conversation
    var timeline: ChatTimeline
    var computer: Computer
    var summary: ChatSummaryModel
    var browserDeck: BrowserDeckModel
    var embedded: Bool = false
    var onOpenChat: (String) -> Void
    var onOpenExecution: (ExecutionSummary) -> Void
    var onOpenBrowser: (PipCardEntry) -> Void
    var onOpenMedia: (MediaSelection) -> Void = { _ in }
    var onOpenWidget: (WidgetEntry) -> Void = { _ in }

    @State private var processesCollapsed = false
    @State private var planCollapsed = false
    @State private var copiedPath = false
    @Environment(\.openURL) private var openURL

    private var pullRequests: [ChatPullRequest] {
        computer.pullRequests[chat.id] ?? []
    }

    private var branchPRs: [ChatPullRequest] {
        guard let branch = summary.git?.branch, !branch.isEmpty else { return [] }
        return pullRequests.filter { ($0.branch ?? $0.pullRequest.headBranch) == branch }
    }

    private var otherPRs: [ChatPullRequest] {
        let onBranch = Set(branchPRs.map { $0.pullRequest.url })
        return pullRequests.filter { !onBranch.contains($0.pullRequest.url) }
    }

    private var orchestraNodes: [OrchestraNode] {
        OrchestraTree.flatten(OrchestraTree.nodes(timeline.executions, read: summary.orchestra?.chats))
    }

    private var subagents: [ExecutionSummary] {
        timeline.executions
            .filter { $0.chat == nil && !$0.isProcess }
            .sorted { a, b in
                if a.isLive != b.isLive { return a.isLive }
                return (a.startedAt ?? 0) > (b.startedAt ?? 0)
            }
    }

    private var liveSubagents: [ExecutionSummary] { subagents.filter(\.isLive) }
    private var finishedSubagents: [ExecutionSummary] { subagents.filter { !$0.isLive } }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 14) {
                projectCard
                if let plan = chat.plan, !plan.steps.isEmpty {
                    planCard(plan)
                }
                if !otherPRs.isEmpty {
                    pullRequestsCard(title: "Pull request", items: otherPRs)
                }
                if !summary.environment.liveServers.isEmpty {
                    serversCard(summary.environment.liveServers)
                }
                if !summary.environment.liveProcesses.isEmpty {
                    processesCard(summary.environment.liveProcesses)
                }
                if !orchestraNodes.isEmpty {
                    orchestraCard
                }
                if !subagents.isEmpty {
                    subagentsCard
                }
                if !browserDeck.allCards.isEmpty {
                    browserCard
                }
                if !summary.media.isEmpty {
                    mediaCard
                }
                if !summary.widgets.isEmpty {
                    widgetsCard
                }
                if summary.loaded, isQuiet {
                    quietNote
                }
            }
            .padding(.horizontal, embedded ? 16 : 20)
            .padding(.top, embedded ? 10 : 14)
            .padding(.bottom, 28)
        }
        .scrollIndicators(.hidden)
        .background(Color.canvas)
        .refreshable {
            summary.refresh(computer: computer, chat: chat)
        }
        .alert("Non è stato possibile", isPresented: Binding(
            get: { summary.errorMessage != nil },
            set: { if !$0 { summary.errorMessage = nil } }
        )) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(summary.errorMessage ?? "")
        }
    }

    private var isQuiet: Bool {
        (chat.plan?.steps.isEmpty ?? true)
            && summary.environment.liveServers.isEmpty
            && summary.environment.liveProcesses.isEmpty
            && orchestraNodes.isEmpty
            && subagents.isEmpty
            && browserDeck.allCards.isEmpty
            && summary.media.isEmpty
            && summary.widgets.isEmpty
            && otherPRs.isEmpty
    }

    // MARK: Project & Git

    private var projectCard: some View {
        card {
            HStack(spacing: 10) {
                Image(systemName: chat.projectless ? "clock" : "folder.fill")
                    .font(.system(size: 16, weight: .medium))
                    .foregroundStyle(Color.inkSecondary)
                VStack(alignment: .leading, spacing: 2) {
                    Text(chat.projectName)
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(Color.ink)
                        .lineLimit(1)
                    HStack(spacing: 5) {
                        Image(systemName: computer.symbol)
                            .font(.system(size: 11))
                        Text(computer.name)
                        Text("·")
                        ProviderMark(provider: chat.provider, model: chat.model, size: 11)
                        Text(ComposerOptions.shortLabel(computer.modelLabel(for: chat)))
                    }
                    .font(.system(size: 12.5))
                    .foregroundStyle(Color.inkSecondary)
                    .lineLimit(1)
                }
                Spacer(minLength: 8)
                if !chat.projectless, !chat.cwd.isEmpty {
                    Button {
                        UIPasteboard.general.string = chat.cwd
                        copiedPath = true
                        Task { @MainActor in
                            try? await Task.sleep(for: .seconds(1.5))
                            copiedPath = false
                        }
                    } label: {
                        Image(systemName: copiedPath ? "checkmark" : "doc.on.doc")
                            .font(.system(size: 13, weight: .medium))
                            .foregroundStyle(copiedPath ? Color.running : Color.inkSecondary)
                            .frame(width: 32, height: 32)
                            .background(Color.ink.opacity(0.06), in: .circle)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Copia percorso cartella")
                }
            }

            if let git = summary.git, !git.branch.isEmpty {
                Divider().overlay(Color.hairline)
                HStack(spacing: 8) {
                    Image(systemName: "arrow.triangle.branch")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Color.inkSecondary)
                    Text(git.branch)
                        .font(.system(size: 14, weight: .medium, design: .monospaced))
                        .foregroundStyle(Color.ink)
                        .lineLimit(1)
                    Spacer(minLength: 6)
                    if git.hasChanges {
                        HStack(spacing: 6) {
                            if git.additions > 0 {
                                Text("+\(git.additions)")
                                    .foregroundStyle(Color.green)
                            }
                            if git.deletions > 0 {
                                Text("-\(git.deletions)")
                                    .foregroundStyle(Color.red)
                            }
                            if git.files > 0 {
                                Text("\(git.files) file")
                                    .foregroundStyle(Color.inkTertiary)
                            }
                        }
                        .font(.system(size: 12.5, weight: .medium).monospacedDigit())
                    } else {
                        Text("Pulito")
                            .font(.system(size: 12.5))
                            .foregroundStyle(Color.inkTertiary)
                    }
                }
            } else if summary.loading, !chat.projectless {
                Divider().overlay(Color.hairline)
                HStack(spacing: 8) {
                    ProgressView().controlSize(.mini)
                    Text("Leggo stato Git e ambiente…")
                        .font(.system(size: 13))
                        .foregroundStyle(Color.inkSecondary)
                }
            }

            if !branchPRs.isEmpty {
                Divider().overlay(Color.hairline)
                ForEach(branchPRs, id: \.pullRequest.url) { item in
                    prRow(item)
                }
            }
        }
    }

    // MARK: Turn Plan

    private func planCard(_ plan: TurnPlan) -> some View {
        card {
            Button {
                withAnimation(.snappy) { planCollapsed.toggle() }
            } label: {
                sectionHeader("Piano", trailing: plan.progressLabel, collapsed: planCollapsed)
            }
            .buttonStyle(.plain)

            if !planCollapsed {
                VStack(alignment: .leading, spacing: 9) {
                    ForEach(Array(plan.steps.enumerated()), id: \.offset) { _, step in
                        HStack(alignment: .top, spacing: 9) {
                            planStepGlyph(step.status)
                                .padding(.top, 2)
                            Text(step.content)
                                .font(.system(size: 14.5, weight: step.status == .inProgress ? .semibold : .regular))
                                .foregroundStyle(step.status == .completed ? Color.inkSecondary : Color.ink)
                                .strikethrough(step.status == .completed, color: Color.inkTertiary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                .padding(.top, 2)
            }
        }
    }

    @ViewBuilder private func planStepGlyph(_ status: TurnPlanStatus) -> some View {
        switch status {
        case .completed:
            Image(systemName: "checkmark.circle.fill")
                .font(.system(size: 14))
                .foregroundStyle(Color.running)
        case .inProgress:
            Image(systemName: "circle.inset.filled")
                .font(.system(size: 14))
                .foregroundStyle(Color.ink)
        case .pending:
            Image(systemName: "circle")
                .font(.system(size: 14))
                .foregroundStyle(Color.inkTertiary)
        }
    }

    // MARK: Pull Requests

    private func pullRequestsCard(title: String, items: [ChatPullRequest]) -> some View {
        card {
            sectionHeader(title, count: items.count)
            ForEach(items, id: \.pullRequest.url) { item in
                prRow(item)
            }
        }
    }

    private func prRow(_ item: ChatPullRequest) -> some View {
        let pr = item.pullRequest
        return Button {
            if let url = URL(string: pr.url) { openURL(url) }
        } label: {
            HStack(spacing: 9) {
                PullRequestGlyph(pr: pr, size: 17)
                VStack(alignment: .leading, spacing: 1) {
                    Text(pr.title.isEmpty ? "PR #\(pr.number)" : pr.title)
                        .font(.system(size: 14.5, weight: .medium))
                        .foregroundStyle(Color.ink)
                        .lineLimit(1)
                    Text("#\(pr.number)")
                        .font(.system(size: 12).monospacedDigit())
                        .foregroundStyle(Color.inkSecondary)
                }
                Spacer(minLength: 6)
                Image(systemName: "arrow.up.right")
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(Color.inkTertiary)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }

    // MARK: Servers

    private func serversCard(_ servers: [EnvironmentResource]) -> some View {
        card {
            sectionHeader("Server", count: servers.count)
            ForEach(servers) { server in
                HStack(alignment: .center, spacing: 10) {
                    Circle()
                        .fill(Color.running)
                        .frame(width: 8, height: 8)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(server.displayTitle)
                            .font(.system(size: 15, weight: .medium))
                            .foregroundStyle(Color.ink)
                            .lineLimit(1)
                        HStack(spacing: 6) {
                            ForEach(server.allPorts.prefix(3), id: \.self) { port in
                                Text("localhost:\(port)")
                                    .font(.system(size: 12, weight: .medium, design: .monospaced))
                                    .foregroundStyle(Color.inkSecondary)
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 2)
                                    .background(Color.ink.opacity(0.07), in: .capsule)
                            }
                            if let usage = server.usage, !usage.label.isEmpty {
                                Text(usage.label)
                                    .font(.system(size: 12).monospacedDigit())
                                    .foregroundStyle(usage.isHeavy ? Color.amber : Color.inkTertiary)
                            }
                        }
                    }
                    Spacer(minLength: 6)
                }
                .padding(.vertical, 2)
            }
        }
    }

    // MARK: Background Processes

    private func processesCard(_ processes: [EnvironmentResource]) -> some View {
        card {
            Button {
                withAnimation(.snappy) { processesCollapsed.toggle() }
            } label: {
                sectionHeader("Processi in background", count: processes.count, collapsed: processesCollapsed)
            }
            .buttonStyle(.plain)

            if !processesCollapsed {
                ForEach(processes) { resource in
                    let stopping = resource.status == "stopping" || summary.stoppingIDs.contains(resource.id)
                    HStack(alignment: .center, spacing: 10) {
                        Image(systemName: "terminal")
                            .font(.system(size: 14, weight: .medium))
                            .foregroundStyle(Color.inkSecondary)
                            .frame(width: 22)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(resource.displayTitle)
                                .font(.system(size: 15, weight: .medium))
                                .foregroundStyle(Color.ink)
                                .lineLimit(1)
                            if let cmd = resource.command, !cmd.isEmpty, cmd != resource.displayTitle {
                                Text(cmd)
                                    .font(.system(size: 12, design: .monospaced))
                                    .foregroundStyle(Color.inkSecondary)
                                    .lineLimit(1)
                            }
                            if let usage = resource.usage, !usage.label.isEmpty {
                                Text(usage.label)
                                    .font(.system(size: 11.5).monospacedDigit())
                                    .foregroundStyle(usage.isHeavy ? Color.amber : Color.inkTertiary)
                            }
                        }
                        Spacer(minLength: 6)
                        Button {
                            Task { await summary.stopResource(resource, computer: computer) }
                        } label: {
                            if stopping {
                                ProgressView().controlSize(.mini)
                                    .frame(width: 28, height: 28)
                            } else {
                                Image(systemName: "stop.fill")
                                    .font(.system(size: 10))
                                    .foregroundStyle(Color.inkSecondary)
                                    .frame(width: 28, height: 28)
                                    .background(Color.ink.opacity(0.08), in: .circle)
                            }
                        }
                        .buttonStyle(.plain)
                        .disabled(stopping)
                        .accessibilityLabel("Ferma \(resource.displayTitle)")
                    }
                    .padding(.vertical, 2)
                }
            }
        }
    }

    // MARK: Orchestra Chats

    private var orchestraCard: some View {
        card {
            HStack(spacing: 6) {
                OrchestraMarkView(size: 15, working: orchestraNodes.contains { $0.state.atWork })
                    .foregroundStyle(Color.inkSecondary)
                sectionHeader("Chat avviate", count: orchestraNodes.count)
            }
            if let tree = summary.orchestra?.tree {
                OrchestraTreeFacts(tree: tree)
            }
            ForEach(orchestraNodes) { node in
                Button {
                    onOpenChat(node.chat.id)
                } label: {
                    OrchestraNodeRow(node: node, modelLabel: modelLabel(node.chat))
                        .padding(.vertical, 2)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
            }
        }
    }

    private func modelLabel(_ presence: ChatPresence) -> String {
        if let known = computer.conversation(presence.id) {
            return ComposerOptions.shortLabel(computer.modelLabel(for: known))
        }
        return presence.model ?? ""
    }

    // MARK: Subagents

    private var subagentsCard: some View {
        card {
            sectionHeader("Subagenti", count: subagents.count)
            ForEach(subagents) { execution in
                Button {
                    onOpenExecution(execution)
                } label: {
                    HStack(alignment: .center, spacing: 10) {
                        ExecutionMark(execution: execution, size: 17)
                            .frame(width: 22, height: 22)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(execution.displayName)
                                .font(.system(size: 15, weight: .medium))
                                .foregroundStyle(Color.ink)
                                .lineLimit(1)
                            HStack(spacing: 5) {
                                Text(execution.statusWord)
                                    .foregroundStyle(execution.isLive ? Color.running : Color.inkSecondary)
                                if let doing = execution.doing, !doing.isEmpty {
                                    Text("·").foregroundStyle(Color.inkTertiary)
                                    Text(doing).lineLimit(1)
                                }
                            }
                            .font(.system(size: 12.5))
                            .foregroundStyle(Color.inkSecondary)
                        }
                        Spacer(minLength: 6)
                        Image(systemName: "chevron.right")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(Color.inkTertiary)
                    }
                    .padding(.vertical, 3)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
            }
            if !finishedSubagents.isEmpty, !liveSubagents.isEmpty {
                Text("\(liveSubagents.count) in esecuzione · \(finishedSubagents.count) completati")
                    .font(.system(size: 12))
                    .foregroundStyle(Color.inkTertiary)
            }
        }
    }

    // MARK: Browser

    private var browserCard: some View {
        card {
            sectionHeader("Browser", count: browserDeck.allCards.count)
            ForEach(browserDeck.allCards) { page in
                Button {
                    onOpenBrowser(page)
                } label: {
                    HStack(spacing: 10) {
                        Image(systemName: "globe")
                            .font(.system(size: 15, weight: .medium))
                            .foregroundStyle(page.agentWaiting ? Color.amber : Color.inkSecondary)
                            .frame(width: 22)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(page.title.isEmpty ? page.url : page.title)
                                .font(.system(size: 15, weight: .medium))
                                .foregroundStyle(Color.ink)
                                .lineLimit(1)
                            Text(page.url)
                                .font(.system(size: 12))
                                .foregroundStyle(Color.inkSecondary)
                                .lineLimit(1)
                        }
                        Spacer(minLength: 6)
                        Image(systemName: "arrow.up.left.and.arrow.down.right")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(Color.inkTertiary)
                    }
                    .padding(.vertical, 2)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
            }
        }
    }

    // MARK: Media

    private var mediaCard: some View {
        card {
            sectionHeader("Media", count: summary.media.count)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(summary.media) { item in
                        let mediaItem = MediaItem(
                            computerID: computer.id,
                            computerName: computer.name,
                            attachmentID: item.id,
                            name: item.name,
                            type: item.type,
                            size: item.size,
                            width: item.width,
                            height: item.height,
                            createdAt: item.createdAt ?? 0,
                            source: .chat(conversationID: chat.id, title: chat.displayTitle),
                            byAgent: item.origin == "agent"
                        )
                        Button {
                            let all = summary.media.map {
                                MediaItem(
                                    computerID: computer.id,
                                    computerName: computer.name,
                                    attachmentID: $0.id,
                                    name: $0.name,
                                    type: $0.type,
                                    size: $0.size,
                                    width: $0.width,
                                    height: $0.height,
                                    createdAt: $0.createdAt ?? 0,
                                    source: .chat(conversationID: chat.id, title: chat.displayTitle),
                                    byAgent: $0.origin == "agent"
                                )
                            }
                            onOpenMedia(MediaSelection(items: all, start: mediaItem.id))
                        } label: {
                            MediaTile(item: mediaItem, computer: computer, showMac: false)
                                .frame(width: 72, height: 72)
                                .clipShape(.rect(cornerRadius: 12, style: .continuous))
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
    }

    // MARK: Widgets

    private var widgetsCard: some View {
        card {
            sectionHeader("Widget", count: summary.widgets.count)
            ForEach(summary.widgets) { widget in
                Button {
                    onOpenWidget(widget)
                } label: {
                    HStack(spacing: 10) {
                        Image(systemName: "rectangle.3.group")
                            .font(.system(size: 14, weight: .medium))
                            .foregroundStyle(Color.inkSecondary)
                            .frame(width: 22)
                        Text((widget.visual.title ?? "").isEmpty ? "Widget" : (widget.visual.title ?? ""))
                            .font(.system(size: 15, weight: .medium))
                            .foregroundStyle(Color.ink)
                            .lineLimit(1)
                        Spacer(minLength: 6)
                        Image(systemName: "chevron.right")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(Color.inkTertiary)
                    }
                    .padding(.vertical, 2)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
            }
        }
    }

    private var quietNote: some View {
        HStack(spacing: 8) {
            Image(systemName: "checkmark.circle")
                .foregroundStyle(Color.inkTertiary)
            Text("Nessun processo, subagente o server attivo in questa chat.")
                .font(.system(size: 14))
                .foregroundStyle(Color.inkSecondary)
        }
        .padding(.horizontal, 4)
        .padding(.top, 4)
    }

    // MARK: Layout Helpers

    private func card<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            content()
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.tile, in: .rect(cornerRadius: 18, style: .continuous))
    }

    private func sectionHeader(_ title: String, count: Int? = nil, trailing: String? = nil, collapsed: Bool? = nil) -> some View {
        HStack(spacing: 6) {
            Text(title)
                .font(.system(size: 13.5, weight: .semibold))
                .foregroundStyle(Color.inkSecondary)
            if let count {
                Text("\(count)")
                    .font(.system(size: 13).monospacedDigit())
                    .foregroundStyle(Color.inkTertiary)
            }
            Spacer(minLength: 6)
            if let trailing {
                Text(trailing)
                    .font(.system(size: 12.5).monospacedDigit())
                    .foregroundStyle(Color.inkTertiary)
            }
            if let collapsed {
                Image(systemName: "chevron.right")
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(Color.inkTertiary)
                    .rotationEffect(.degrees(collapsed ? 0 : 90))
            }
        }
        .contentShape(.rect)
        .accessibilityAddTraits(.isHeader)
    }
}

/// Modal presentation of `ActivitySummaryView` opened from `ConversationScreen`'s top-right toolbar.
struct ActivitySummarySheet: View {
    var chat: Conversation
    var timeline: ChatTimeline
    var computer: Computer
    var summary: ChatSummaryModel
    var browserDeck: BrowserDeckModel
    var onOpenChat: (String) -> Void
    var onOpenMedia: (MediaSelection) -> Void
    var onOpenWidget: (WidgetEntry) -> Void

    @State private var inspectedExecution: ExecutionSummary?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ActivitySummaryView(
                chat: chat,
                timeline: timeline,
                computer: computer,
                summary: summary,
                browserDeck: browserDeck,
                embedded: false,
                onOpenChat: { id in
                    dismiss()
                    onOpenChat(id)
                },
                onOpenExecution: { execution in
                    inspectedExecution = execution
                },
                onOpenBrowser: { page in
                    browserDeck.promote(page.pageId)
                    browserDeck.expanded = true
                    dismiss()
                },
                onOpenMedia: { selection in
                    dismiss()
                    onOpenMedia(selection)
                },
                onOpenWidget: { widget in
                    dismiss()
                    onOpenWidget(widget)
                }
            )
            .navigationTitle("Riepilogo")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Fine") { dismiss() }
                }
            }
            .sheet(item: $inspectedExecution) { execution in
                ExecutionSheet(
                    execution: timeline.executions.first { $0.id == execution.id } ?? execution,
                    chat: chat,
                    computer: computer
                )
                .presentationDetents([.medium, .large])
            }
        }
        .onAppear {
            summary.refresh(computer: computer, chat: chat)
        }
    }
}
