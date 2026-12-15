import SwiftUI

/// The line that says what works in a chat now, and the way to each thing (apps/renderer
/// AgentsStatusRow.tsx `WaitTasks`, `WaitBox`, `RunningChats`). It is one line with two places:
/// at the end of the timeline while that end is in view (`page`), and floating in glass above the
/// composer while the person reads further up (`sticky`); never both.
///
/// While the turn works, Cadrega's run glyph leads with what the run is doing and for how long.
/// When the chat itself is at rest and only what it started still works, Orchestra's mark leads.
/// Then a single chip groups the interactive marks: the chat's own
/// subagents (a creature or a shape, moving while it works) and processes (a prompt whose cursor
/// blinks), and past a hairline the chats its agent started, each its provider's mark in its
/// account's colour, with a dot when it asks or failed and the marks of what it runs itself.
/// Then the words, the kinds apart: «2 subagenti · 1 processo · 1 chat al lavoro».
struct WorkFooter: View {
    @Environment(\.isLiveSurface) private var isLiveSurface
    enum Style { case page, sticky }

    var chat: Conversation
    var timeline: ChatTimeline
    var computer: Computer
    /// The turn is at work and nothing waits for the person: the live row shows.
    var showsRun: Bool
    var style: Style = .page
    @Environment(AppRouter.self) private var router
    @State private var showsOrchestra = false
    @State private var inspected: ExecutionSummary?

    var body: some View {
        let line = timeline.workLine
        if WorkFooterPlacement.hasWork(showsRun: showsRun, line: line) {
            Group {
                if style == .sticky {
                    // Hug the intrinsic width when short; when the work strip overflows,
                    // scroll the whole strip smoothly inside the capsule without clipping hard edges.
                    ViewThatFits(in: .horizontal) {
                        stickyRow(line)
                            .fixedSize()
                            .padding(.leading, 12)
                            .padding(.trailing, line.isEmpty ? 13 : 10)
                        ScrollView(.horizontal, showsIndicators: false) {
                            stickyRow(line)
                                .padding(.horizontal, 12)
                                .frame(minHeight: 40)
                        }
                        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
                        .frame(maxWidth: .infinity)
                        .clipShape(.capsule)
                    }
                } else {
                    HStack(spacing: 8) {
                        lead(line)
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 8) {
                                if showsRun { elapsed }
                                if !line.isEmpty {
                                    WaitBox(line: line, computer: computer, runs: showsRun, style: .page, open: open, inspect: { inspected = $0 }, more: { showsOrchestra = true })
                                    if !showsRun { words(line) }
                                }
                            }
                            .padding(.trailing, 2)
                        }
                        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .modifier(FooterGround(style: style))
            .accessibilityElement(children: .contain)
            .accessibilityLabel(spoken(line))
            .sheet(isPresented: $showsOrchestra) {
                OrchestraSheet(chat: chat, timeline: timeline, computer: computer) { id in
                    showsOrchestra = false
                    router.open(ChatRef(computerID: computer.id, conversationID: id))
                }
                .presentationDetents([.medium, .large])
            }
            .sheet(item: $inspected) { execution in
                ExecutionSheet(execution: timeline.executions.first { $0.id == execution.id } ?? execution, chat: chat, computer: computer)
                    .presentationDetents([.medium, .large])
            }
        }
    }

    /// What leads the line, in the full ink: the run's own glyph while the turn works; Orchestra's
    /// mark when the chat rests and chats it started still work.
    @ViewBuilder private func lead(_ line: WorkLine) -> some View {
        if showsRun {
            RunProgressGlyphView(active: true, runID: chat.runID, startedAt: chat.turnStartedAt, size: 15)
                .foregroundStyle(Color.ink)
                .frame(width: 20, height: 24)
        } else if !line.chats.isEmpty {
            OrchestraMarkView(size: 18, working: line.chatsWorking)
                .foregroundStyle(Color.ink)
                .frame(width: 20, height: 24)
        }
    }

    /// Compact single-line sticky layout: glyph, elapsed time, and any live marks without nesting
    /// an extra card inside the glass capsule.
    private func stickyRow(_ line: WorkLine) -> some View {
        HStack(spacing: 7) {
            lead(line)
            stickyTrail(line)
        }
    }

    @ViewBuilder private func stickyTrail(_ line: WorkLine) -> some View {
        HStack(spacing: 7) {
            if showsRun { elapsed }
            if !line.isEmpty {
                if showsRun, chat.turnStartedAt != nil || chat.state == .cancelling {
                    Rectangle().fill(Color.ink.opacity(0.16)).frame(width: 1, height: 14)
                        .accessibilityHidden(true)
                }
                WaitBox(line: line, computer: computer, runs: showsRun, style: .sticky, open: open, inspect: { inspected = $0 }, more: { showsOrchestra = true })
                if !showsRun { words(line) }
            }
        }
    }

    /// How long the turn has been running (no status word like «Thinking» to keep space for marks).
    @ViewBuilder private var elapsed: some View {
        if chat.state == .cancelling {
            Text("In arresto…")
                .font(.system(size: style == .sticky ? 13 : 14))
                .foregroundStyle(Color.inkSecondary)
                .lineLimit(1)
        } else if let started = chat.turnStartedAt {
            if isLiveSurface {
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    Text(ChatLists.runningTime(max(0, Int((context.date.timeIntervalSince1970 * 1000 - started) / 1000))))
                        .font(.system(size: style == .sticky ? 13 : 14).monospacedDigit())
                        .foregroundStyle(Color.inkSecondary)
                        .lineLimit(1)
                }
            } else {
                Text(ChatLists.runningTime(max(0, Int((Date().timeIntervalSince1970 * 1000 - started) / 1000))))
                    .font(.system(size: style == .sticky ? 13 : 14).monospacedDigit())
                    .foregroundStyle(Color.inkSecondary)
                    .lineLimit(1)
            }
        }
    }

    /// The words, the kinds apart; a touch opens what they count.
    private func words(_ line: WorkLine) -> some View {
        Button { openLive(line) } label: {
            HStack(spacing: 0) {
                ForEach(Array(line.parts.enumerated()), id: \.element.id) { index, part in
                    if index > 0 { Text(" · ").foregroundStyle(Color.inkTertiary) }
                    Text(part.text).foregroundStyle(part.tone == .attention ? Color.amber : part.tone == .failure ? Color.red : Color.ink)
                }
            }
            .font(.system(size: 14))
            .lineLimit(1)
            .fixedSize()
            .frame(minHeight: 24)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityHint(line.chats.isEmpty ? "Mostra cosa sta facendo" : "Mostra le chat avviate")
    }

    /// One opens as itself, the started chats on their list.
    private func openLive(_ line: WorkLine) {
        if !line.chats.isEmpty { showsOrchestra = true } else if let first = line.own.first { inspected = first }
    }

    private func open(_ chatID: String) {
        router.open(ChatRef(computerID: computer.id, conversationID: chatID))
    }

    private func spoken(_ line: WorkLine) -> String {
        [showsRun ? status : nil, line.isEmpty ? nil : line.words].compactMap { $0 }.joined(separator: ", ")
    }

    /// What the run is doing now, in the desktop's words.
    private var status: String {
        if chat.state == .cancelling { return "In arresto…" }
        let phase = chat.runID.flatMap { run in timeline.state.turns.values.first { $0.runId == run && $0.status == .running }?.phase }
        return RunStatus.words(timeline.state.items, phase: phase, runID: chat.runID)
    }
}

/// Where the line stands: plain at the page's end, a glass capsule when it floats.
private struct FooterGround: ViewModifier {
    var style: WorkFooter.Style

    func body(content: Content) -> some View {
        switch style {
        case .page:
            content.padding(.vertical, 2)
        case .sticky:
            content
                .frame(height: 40)
                .glassEffect(.regular.interactive(), in: .capsule)
        }
    }
}

/// The box of the marks (`WaitBox`): the chat's own work, agents first, then terminals, every one
/// shown; past a hairline, the chats it started, the first few and «+N». While the turn runs the
/// started chats stand behind a small Orchestra mark (`RunningChats`).
struct WaitBox: View {
    var line: WorkLine
    var computer: Computer
    /// The chat's own turn runs: its glyph leads the line, so Orchestra's small mark opens the chats.
    var runs: Bool
    var style: WorkFooter.Style
    @Environment(\.pixelLength) private var pixelLength
    var open: (String) -> Void
    var inspect: (ExecutionSummary) -> Void
    var more: () -> Void

    var body: some View {
        let chats = line.shownChats
        HStack(spacing: 5) {
            ForEach(line.own) { execution in
                Button { inspect(execution) } label: {
                    if execution.isProcess {
                        ProcessGlyphView(size: 19, live: execution.isLive).foregroundStyle(Color.ink)
                    } else {
                        AgentAvatarView(id: execution.id, provider: execution.provider, size: 19, live: execution.status == "running")
                    }
                }
                .buttonStyle(.plain)
                .accessibilityLabel("\(execution.displayName), \(execution.statusWord)")
                .accessibilityHint("Mostra cosa sta facendo")
            }
            if !line.chats.isEmpty {
                if runs {
                    OrchestraMarkView(size: 13, working: line.chatsWorking)
                        .foregroundStyle(Color.ink)
                        .padding(.leading, line.own.isEmpty ? 0 : 3)
                    divider
                } else if !line.own.isEmpty {
                    divider
                }
                HStack(spacing: 11) {
                    ForEach(chats.marks) { execution in
                        if let chat = execution.chat {
                            ChatInLine(chat: chat, state: execution.chatState ?? .idle, fallback: execution.provider, computer: computer) { open(chat.id) }
                        }
                    }
                }
                if chats.more > 0 {
                    Button(action: more) {
                        Text("+\(chats.more)")
                            .font(.system(size: 13, weight: .semibold).monospacedDigit())
                            .foregroundStyle(Color.ink)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Altre \(chats.more) chat")
                }
            }
        }
        .padding(.horizontal, style == .page ? 7 : 0)
        .padding(.vertical, style == .page ? 3 : 0)
        .frame(minHeight: style == .page ? 28 : 24)
        .background {
            if style == .page {
                RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Color.tile)
            }
        }
        .overlay {
            if style == .page {
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .strokeBorder(Color.ink.opacity(0.14), lineWidth: pixelLength)
                    .allowsHitTesting(false)
            }
        }
    }

    private var divider: some View {
        Rectangle().fill(Color.ink.opacity(0.16)).frame(width: 1, height: 14).padding(.horizontal, 2)
            .accessibilityHidden(true)
    }
}

/// A started chat in the line (`ChatInLine`): its provider's mark in its account's colour,
/// a dot when it asks (amber) or failed (red), then the marks of its own agents and
/// processes at work and its own chats at work as Orchestra's small mark with their number.
struct ChatInLine: View {
    var chat: ChatPresence
    var state: StartedState
    var fallback: ProviderID?
    var computer: Computer
    var action: () -> Void

    var body: some View {
        let provider = chat.provider ?? fallback
        let failed = state == .failed
        // The core lists a few of what it runs: the rest as a number.
        let beyond = max(0, chat.agents + chat.jobs - chat.running.count)
        Button(action: action) {
            HStack(spacing: 3) {
                Group {
                    if let provider, ProviderLogo(provider: provider, model: chat.model ?? "") != .generic {
                        ProviderMark(provider: provider, model: chat.model ?? "", size: 19, preset: preset(provider), brand: true)
                    } else {
                        OrchestraMarkView(size: 19).foregroundStyle(Color.inkSecondary)
                    }
                }
                .overlay(alignment: .topTrailing) {
                    if state == .approval || failed {
                        Circle()
                            .fill(failed ? Color.red : Color.amber)
                            .frame(width: 7, height: 7)
                            .overlay { Circle().stroke(Color.canvas, lineWidth: 1.5) }
                            .offset(x: 2, y: -2)
                    }
                }
                if !failed {
                    ForEach(chat.running.prefix(4)) { running in
                        if running.kind == "agent" {
                            AgentAvatarView(id: running.id, provider: provider, size: 17, live: true)
                        } else {
                            ProcessGlyphView(size: 17, live: true).foregroundStyle(Color.ink)
                        }
                    }
                    if !chat.running.isEmpty, beyond > 0 {
                        Text("+\(beyond)").font(.system(size: 11, weight: .medium).monospacedDigit()).foregroundStyle(Color.inkSecondary)
                    }
                    if chat.chatsAtWork > 0 {
                        HStack(spacing: 2) {
                            OrchestraMarkView(size: 11, working: true)
                            Text("\(chat.chatsAtWork)").font(.system(size: 11, weight: .medium).monospacedDigit())
                        }
                        .foregroundStyle(Color.ink)
                    }
                }
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(chat.displayTitle), \(state.word)")
        .accessibilityHint("Apre la chat avviata")
    }

    /// The colour of the account it runs on, as the Mac's picker paints it; else its provider's own.
    private func preset(_ provider: ProviderID) -> ProviderPreset {
        if let account = chat.account, let entry = computer.providerEntries.first(where: { $0.id == account }) { return entry.cardPreset }
        return computer.providerEntries.first { $0.provider == provider }?.cardPreset ?? ProviderPreset.native(for: provider)
    }
}

/// An execution's sign: the run glyph while a subagent works, a terminal for a process, and how
/// it ended once it has.
struct ExecutionMark: View {
    var execution: ExecutionSummary
    var size: CGFloat = 12

    var body: some View {
        Group {
            switch execution.status {
            case "running", "waiting":
                if execution.isProcess {
                    Image(systemName: "terminal").font(.system(size: size, weight: .medium)).symbolEffect(.pulse, options: .repeating)
                } else {
                    RunProgressGlyphView(active: execution.status == "running", runID: execution.id, startedAt: execution.startedAt, size: size)
                }
            case "failed": Image(systemName: "xmark").font(.system(size: size - 1, weight: .semibold)).foregroundStyle(.red)
            case "stopped": Image(systemName: "stop.fill").font(.system(size: size - 3)).foregroundStyle(Color.inkTertiary)
            default: Image(systemName: execution.isProcess ? "terminal" : "checkmark").font(.system(size: size - 1, weight: .medium)).foregroundStyle(Color.inkTertiary)
            }
        }
        .frame(width: size + 6, height: size + 6)
    }
}

// MARK: Orchestra's sheet

/// Every chat the agent started, theirs under them: its state's sign, its title, its role, its
/// provider's mark and model, what it is doing, and what it has used. A touch opens the chat.
struct OrchestraSheet: View {
    var chat: Conversation
    var timeline: ChatTimeline
    var computer: Computer
    var open: (String) -> Void
    @State private var read: OrchestraChats?
    @Environment(\.dismiss) private var dismiss

    private var nodes: [OrchestraNode] { OrchestraTree.flatten(OrchestraTree.nodes(timeline.executions, read: read?.chats)) }

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    if let tree = read?.tree { OrchestraTreeFacts(tree: tree).padding(.bottom, 10) }
                    let nodes = nodes
                    let active = nodes.filter { $0.state.atWork }
                    let ended = nodes.filter { !$0.state.atWork }
                    if !active.isEmpty {
                        header("Al lavoro", active.count)
                        ForEach(active) { row($0) }
                    }
                    if !ended.isEmpty {
                        header("Finite", ended.count)
                        ForEach(ended) { row($0) }
                    }
                }
                .padding(.horizontal, 20)
                .padding(.bottom, 24)
            }
            .background(Color.canvas)
            .navigationTitle("Orchestra")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Fine") { dismiss() }
                }
            }
        }
        // Read when shown and again whenever a summary changes: what is under each chat, and the tree's spend.
        .task(id: timeline.executions) {
            guard let client = computer.client else { return }
            if let answer = try? await client.orchestraChats(conversationID: chat.id) { read = answer }
        }
    }

    private func header(_ title: String, _ count: Int) -> some View {
        HStack(spacing: 6) {
            Text(title).font(.system(size: 14, weight: .semibold))
            Text(verbatim: "\(count)").font(.system(size: 14))
        }
        .foregroundStyle(Color.inkSecondary)
        .padding(.top, 16)
        .padding(.bottom, 4)
        .accessibilityAddTraits(.isHeader)
    }

    private func row(_ node: OrchestraNode) -> some View {
        Button { open(node.chat.id) } label: {
            OrchestraNodeRow(node: node, modelLabel: modelLabel(node.chat))
        }
        .buttonStyle(.plain)
    }

    private func modelLabel(_ presence: ChatPresence) -> String {
        if let known = computer.conversation(presence.id) { return ComposerOptions.shortLabel(computer.modelLabel(for: known)) }
        return presence.model ?? ""
    }
}

/// A started chat in Orchestra's sheet.
struct OrchestraNodeRow: View {
    @Environment(\.isLiveSurface) private var isLiveSurface
    var node: OrchestraNode
    var modelLabel: String

    var body: some View {
        let chat = node.chat
        let state = node.state
        HStack(alignment: .top, spacing: 11) {
            StartedStateMark(state: state, size: 17).frame(width: 22, height: 22)
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(chat.displayTitle).font(.system(size: 16)).foregroundStyle(Color.ink).lineLimit(1)
                    if let role = chat.role {
                        Text(role)
                            .font(.system(size: 11, weight: .medium))
                            .foregroundStyle(Color.inkSecondary)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Color.tile, in: .capsule)
                            .lineLimit(1)
                    }
                }
                HStack(spacing: 5) {
                    if let provider = chat.provider { ProviderMark(provider: provider, model: chat.model ?? "", size: 11) }
                    if !modelLabel.isEmpty {
                        Text(modelLabel).lineLimit(1)
                        Text("·").foregroundStyle(Color.inkTertiary)
                    }
                    Text(node.word)
                        .foregroundStyle(state == .approval ? Color.amber : state == .failed ? Color.red : Color.inkSecondary)
                        .lineLimit(1)
                    if chat.agents > 0 { Label("\(chat.agents)", systemImage: "person.2").labelStyle(.titleAndIcon) }
                    if chat.jobs > 0 { Label("\(chat.jobs)", systemImage: "terminal").labelStyle(.titleAndIcon) }
                }
                .font(.system(size: 13))
                .foregroundStyle(Color.inkSecondary)
                if state.atWork, let line = state == .approval ? chat.question : chat.doing, !line.isEmpty {
                    Text(line).font(.system(size: 13)).foregroundStyle(Color.inkSecondary).lineLimit(2)
                }
            }
            Spacer(minLength: 6)
            VStack(alignment: .trailing, spacing: 3) {
                if let figure = chat.used?.figure, !figure.isEmpty {
                    Text(figure).font(.system(size: 13).monospacedDigit()).foregroundStyle(chat.overBudget ? Color.amber : Color.inkSecondary)
                }
                if state == .running, let started = node.startedAt {
                    if isLiveSurface {
                        TimelineView(.periodic(from: .now, by: 1)) { context in
                            Text(ChatLists.runningTime(max(0, Int((context.date.timeIntervalSince1970 * 1000 - started) / 1000))))
                                .font(.system(size: 12).monospacedDigit())
                                .foregroundStyle(Color.inkTertiary)
                        }
                    } else {
                        Text(ChatLists.runningTime(max(0, Int((Date().timeIntervalSince1970 * 1000 - started) / 1000))))
                            .font(.system(size: 12).monospacedDigit())
                            .foregroundStyle(Color.inkTertiary)
                    }
                }
            }
            Image(systemName: "chevron.right").font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.inkTertiary).padding(.top, 4)
        }
        .padding(.leading, CGFloat(node.depth) * 18)
        .padding(.vertical, 10)
        .contentShape(.rect)
        .overlay(alignment: .bottom) { Rectangle().fill(Color.hairline).frame(height: 0.5) }
        .accessibilityElement(children: .combine)
        .accessibilityHint("Apre la chat")
    }
}

/// Where the tree stands: its chats, what works at once, what it has used.
struct OrchestraTreeFacts: View {
    var tree: OrchestraChats.Tree

    var body: some View {
        HStack(spacing: 14) {
            if let used = tree.chatsUsed {
                fact(tree.chatsLimit.map { "\(used) di \($0)" } ?? "\(used)", "chat")
            }
            if let working = tree.working {
                fact("\(working)", (tree.queued ?? 0) > 0 ? "al lavoro · \(tree.queued!) in coda" : "al lavoro")
            }
            if let spent = tree.spent, !spent.figure.isEmpty {
                fact(spent.figure, tree.budgetLimit.map { "di \(OrchestraSpent.dollars($0))" } ?? "usati", amber: tree.budgetReached)
            }
            Spacer(minLength: 0)
        }
        .padding(.top, 12)
    }

    private func fact(_ value: String, _ label: String, amber: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(value).font(.system(size: 17, weight: .semibold).monospacedDigit()).foregroundStyle(amber ? Color.amber : Color.ink)
            Text(label).font(.system(size: 12)).foregroundStyle(Color.inkSecondary)
        }
        .accessibilityElement(children: .combine)
    }
}

// MARK: A subagent's sheet

/// One subagent or process, looked into: its state and clock, what it was asked, what it is doing,
/// and the last steps of its own lane.
struct ExecutionSheet: View {
    var execution: ExecutionSummary
    var chat: Conversation
    var computer: Computer
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ExecutionDetailView(execution: execution, chat: chat, computer: computer)
                .navigationTitle(execution.displayName)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Fine") { dismiss() }
                    }
                }
        }
    }
}

/// Reusable scrollable body of `ExecutionSheet`, shared between the modal sheet and
/// Panoramica's live subagent card (zero duplicated state or UI).
struct ExecutionDetailView: View {
    @Environment(\.isLiveSurface) private var isLiveSurface
    var execution: ExecutionSummary
    var chat: Conversation
    var computer: Computer
    @State private var steps: [TimelineItem] = []
    @State private var loaded = false
    @State private var openStep: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                HStack(spacing: 10) {
                    ExecutionMark(execution: execution, size: 16)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(execution.statusWord).font(.system(size: 16, weight: .semibold)).foregroundStyle(Color.ink)
                        facts
                    }
                }
                if let doing = execution.doing, execution.isLive {
                    Text(doing).font(.system(size: 15)).foregroundStyle(Color.ink)
                }
                if let command = execution.command, !command.isEmpty {
                    block("Comando", command, mono: true)
                }
                if let prompt = execution.prompt {
                    block("Compito", prompt, mono: false)
                }
                if !steps.isEmpty {
                    Text("Passaggi").font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.inkSecondary)
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(steps) { step in
                            if step.kind == .assistant {
                                MarkdownView(text: step.displayText).padding(.vertical, 8)
                            } else {
                                StepRow(item: step, open: openStep == step.id) {
                                    withAnimation(.snappy) { openStep = openStep == step.id ? nil : step.id }
                                }
                            }
                        }
                    }
                } else if !loaded, !execution.isProcess {
                    HStack(spacing: 8) {
                        RunProgressGlyphView(active: true, runID: execution.id, size: 12)
                        Text("Leggo i passaggi…")
                    }
                    .font(.system(size: 14))
                    .foregroundStyle(Color.inkSecondary)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 20)
            .padding(.vertical, 16)
        }
        .background(Color.canvas)
        .task(id: "\(execution.id)|\(execution.items)|\(execution.status)") {
            guard !execution.isProcess, let client = computer.client else {
                loaded = true
                return
            }
            if let page = try? await client.lanePage(conversationID: chat.id, scope: execution.id, limit: 40) {
                steps = page.items.filter { $0.kind == .tool || $0.kind == .reasoning || ($0.kind == .assistant && !$0.displayText.isEmpty) }.suffix(30)
            }
            loaded = true
        }
    }

    @ViewBuilder private var facts: some View {
        HStack(spacing: 6) {
            if let provider = execution.provider ?? Optional(chat.provider) { ProviderMark(provider: provider, size: 11) }
            if let started = execution.startedAt {
                if execution.isLive {
                    if isLiveSurface {
                        TimelineView(.periodic(from: .now, by: 1)) { context in
                            Text(ChatLists.runningTime(max(0, Int((context.date.timeIntervalSince1970 * 1000 - started) / 1000))))
                        }
                    } else {
                        Text(ChatLists.runningTime(max(0, Int((Date().timeIntervalSince1970 * 1000 - started) / 1000))))
                    }
                } else if let ended = execution.endedAt {
                    Text(ChatLists.runningTime(max(0, Int((ended - started) / 1000))))
                }
            }
            if execution.tools > 0 { Text("· \(execution.tools) \(execution.tools == 1 ? "strumento" : "strumenti")") }
            if let tokens = execution.tokens, tokens > 0 { Text("· \(OrchestraSpent.count(tokens)) token") }
        }
        .font(.system(size: 13).monospacedDigit())
        .foregroundStyle(Color.inkSecondary)
    }

    private func block(_ title: String, _ text: String, mono: Bool) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.inkSecondary)
            Text(text)
                .font(mono ? .system(size: 13, design: .monospaced) : .system(size: 15))
                .foregroundStyle(Color.ink)
                .lineLimit(mono ? 6 : 12)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(12)
                .background(Color.tile, in: .rect(cornerRadius: 14, style: .continuous))
        }
    }
}

/// Native full-screen Agenti card (Orchestra + Subagenti + Processi) reusing the exact same
/// rows and sheets as `OrchestraSheet` and `ExecutionSheet`.
struct AgentsOverviewView: View {
    var chat: Conversation
    var timeline: ChatTimeline
    var computer: Computer
    var summary: ChatSummaryModel
    var onOpenChat: (String) -> Void
    @State private var selectedExecution: ExecutionSummary?

    private var orchestraNodes: [OrchestraNode] {
        OrchestraTree.flatten(OrchestraTree.nodes(timeline.executions, read: summary.orchestra?.chats))
    }

    private var workingNodes: [OrchestraNode] {
        orchestraNodes.filter { $0.state.atWork || $0.chat.asks }
    }

    private var finishedNodes: [OrchestraNode] {
        orchestraNodes.filter { !$0.state.atWork && !$0.chat.asks }
    }

    private var subagents: [ExecutionSummary] {
        timeline.executions
            .filter { $0.chat == nil && !$0.isProcess }
            .sorted { a, b in
                if a.isLive != b.isLive { return a.isLive }
                return (a.startedAt ?? 0) > (b.startedAt ?? 0)
            }
    }

    private var processes: [ExecutionSummary] {
        timeline.executions
            .filter { $0.chat == nil && $0.isProcess }
            .sorted { a, b in
                if a.isLive != b.isLive { return a.isLive }
                return (a.startedAt ?? 0) > (b.startedAt ?? 0)
            }
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                if let tree = summary.orchestra?.tree {
                    OrchestraTreeFacts(tree: tree)
                        .padding(.bottom, 8)
                }

                if !workingNodes.isEmpty {
                    sectionHeader("Orchestra al lavoro", workingNodes.count)
                    ForEach(workingNodes) { node in
                        Button { onOpenChat(node.chat.id) } label: {
                            OrchestraNodeRow(node: node, modelLabel: modelLabel(node.chat))
                        }
                        .buttonStyle(.plain)
                    }
                }

                if !subagents.isEmpty {
                    sectionHeader("Subagenti", subagents.count)
                    ForEach(subagents) { exec in
                        Button { selectedExecution = exec } label: {
                            executionRow(exec)
                        }
                        .buttonStyle(.plain)
                    }
                }

                if !finishedNodes.isEmpty {
                    sectionHeader("Chat Orchestra concluse", finishedNodes.count)
                    ForEach(finishedNodes) { node in
                        Button { onOpenChat(node.chat.id) } label: {
                            OrchestraNodeRow(node: node, modelLabel: modelLabel(node.chat))
                        }
                        .buttonStyle(.plain)
                    }
                }

                if !processes.isEmpty {
                    sectionHeader("Processi", processes.count)
                    ForEach(processes) { proc in
                        Button { selectedExecution = proc } label: {
                            executionRow(proc)
                        }
                        .buttonStyle(.plain)
                    }
                }

                if orchestraNodes.isEmpty && subagents.isEmpty && processes.isEmpty {
                    ContentUnavailableView(
                        "Nessun agente attivo",
                        systemImage: "person.2",
                        description: Text("Subagenti, chat di Orchestra e processi compaiono qui.")
                    )
                    .padding(.top, 48)
                }
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 32)
        }
        .background(Color.canvas)
        .sheet(item: $selectedExecution) { exec in
            ExecutionSheet(execution: exec, chat: chat, computer: computer)
                .presentationDetents([.medium, .large])
        }
        .task(id: timeline.executions.count) {
            if summary.orchestra == nil, computer.kind != .preview {
                summary.warmIfNeeded(computer: computer, chat: chat)
            }
        }
    }

    private func sectionHeader(_ title: String, _ count: Int) -> some View {
        HStack(spacing: 6) {
            Text(title).font(.system(size: 14, weight: .semibold))
            Text(verbatim: "\(count)").font(.system(size: 14)).foregroundStyle(Color.inkTertiary)
        }
        .foregroundStyle(Color.inkSecondary)
        .padding(.top, 16)
        .padding(.bottom, 4)
        .accessibilityAddTraits(.isHeader)
    }

    private func executionRow(_ exec: ExecutionSummary) -> some View {
        HStack(alignment: .top, spacing: 11) {
            ExecutionMark(execution: exec, size: 16).frame(width: 22, height: 22)
            VStack(alignment: .leading, spacing: 3) {
                Text(exec.displayName)
                    .font(.system(size: 16))
                    .foregroundStyle(Color.ink)
                    .lineLimit(1)
                HStack(spacing: 5) {
                    Text(exec.statusWord)
                        .foregroundStyle(exec.isLive ? Color.running : (exec.status == "failed" ? Color.red : Color.inkSecondary))
                    if exec.tools > 0 {
                        Text("· \(exec.tools) \(exec.tools == 1 ? "strumento" : "strumenti")")
                    }
                    if let tokens = exec.tokens, tokens > 0 {
                        Text("· \(OrchestraSpent.count(tokens)) token")
                    }
                }
                .font(.system(size: 13))
                .foregroundStyle(Color.inkSecondary)
                .lineLimit(1)
                if let doing = exec.doing, !doing.isEmpty, exec.isLive {
                    Text(doing)
                        .font(.system(size: 13))
                        .foregroundStyle(Color.inkSecondary)
                        .lineLimit(2)
                }
            }
            Spacer(minLength: 6)
            Image(systemName: "chevron.right")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(Color.inkTertiary)
                .padding(.top, 4)
        }
        .padding(.vertical, 10)
        .contentShape(.rect)
        .overlay(alignment: .bottom) { Rectangle().fill(Color.hairline).frame(height: 0.5) }
    }

    private func modelLabel(_ presence: ChatPresence) -> String {
        if let known = computer.conversation(presence.id) {
            return ComposerOptions.shortLabel(computer.modelLabel(for: known))
        }
        return presence.model ?? ""
    }
}
