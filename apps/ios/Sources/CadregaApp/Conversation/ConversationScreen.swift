import SwiftUI

/// One chat, live: its header (title, how many chats its agent started, its Mac, project, model),
/// its timeline sticking to the bottom while it streams (and letting go when the person scrolls
/// up), its open approvals, the line of what works at the timeline's end (floating above the
/// composer while that end is out of view), and the composer to send, queue or stop. In a Bot's chat a message held lifts with its reactions and its
/// actions; answered, it docks above the composer while the others blur.
struct ConversationScreen: View {
    let ref: ChatRef
    /// A chat that is its tab's first screen (no Back): the drawer and the Bot switcher are in its
    /// bar. The Bot tab opens on the list of Bots now and pushes its chats, so nothing passes it.
    var embedded = false
    /// When set, renders this exact live view inside Panoramica (1:1 identical, sharing the
    /// same `ChatSession` from `hub.sessions`; vertical scroll yields to TikTok paging and
    /// tapping enters the chat in-place with zero reload). The card carries a still of the chat's
    /// navigation bar and the same rows, so grown to the full screen it is the picture of the
    /// chat seated beneath it, and the deck can leave in one frame.
    var panoramicaEnter: (() -> Void)? = nil
    @Environment(ComputerHub.self) private var hub
    @Environment(AppRouter.self) private var router
    @Environment(\.navigationTab) private var navigationTab
    @Environment(\.scenePhase) private var scenePhase
    @State private var voiceBot: BotVoiceSection.Target?
    @State private var showsSummary = false
    @State private var mediaSelection: MediaSelection?
    @State private var bottomRequests = 0
    @State private var animateBottom = false
    @State private var atBottom = true
    @State private var renaming = false
    @State private var newTitle = ""
    @State private var actionError: String?
    @State private var showsDetail = false
    @State private var showsOrchestra = false
    /// Asked to read the page back from its start (a launch argument).
    @State private var topRequests = 0
    @AppStorage("bots.showsActivity") private var botsShowActivity = false
    /// The message held or answered.
    @State private var focus = ReplyFocus()
    @State private var frames = BubbleFrames()
    /// The lifted message's row on the screen, live.
    @State private var liftedFrame: CGRect = .zero
    /// The composer's top edge on the screen, live.
    @State private var composerTop: CGFloat = 0
    @State private var selecting: String?
    @State private var holds = 0
    @State private var sessionHolderID = UUID().uuidString
    @State private var followTask: Task<Void, Never>?
    /// The floating browser cards wait while a card of Panoramica grows into this chat (the card
    /// has none), then fade in once the deck has left.
    @State private var holdsPip = false
    @Environment(\.colorScheme) private var scheme
    @Environment(\.displayScale) private var displayScale

    init(ref: ChatRef, embedded: Bool = false, panoramicaEnter: (() -> Void)? = nil) {
        self.ref = ref
        self.embedded = embedded
        self.panoramicaEnter = panoramicaEnter
    }

    private var isPanoramica: Bool { panoramicaEnter != nil }
    private var session: ChatSession { hub.sessions.session(for: ref) }
    private var timeline: ChatTimeline { session.timeline }
    private var composer: ComposerModel { session.composer }
    private var browserDeck: BrowserDeckModel { session.browserDeck }
    private var summary: ChatSummaryModel { session.summary }

    private var computer: Computer? { hub.computer(ref.computerID) }
    private var chat: Conversation? { computer?.conversation(ref.conversationID) ?? timeline.state.conversation }
    private var approvals: [Approval] { computer?.approvals(for: ref.conversationID) ?? [] }
    private var hasSummaryActivity: Bool {
        !summary.environment.liveServers.isEmpty
            || !summary.environment.liveProcesses.isEmpty
            || timeline.executions.contains(where: { $0.isLive })
            || (chat?.plan?.isOpen == true && !(chat?.plan?.steps.isEmpty ?? true))
            || !browserDeck.allCards.isEmpty
    }
    /// A Bot's chat (or a group's): only what is said, unless the person asks for the work.
    private var isBot: Bool { chat?.isBotLike == true }
    private var botName: String { chat?.bot?.name.isEmpty == false ? chat!.bot!.name : (chat?.displayTitle ?? "Bot") }
    /// A Bot's chat reads as messages, in a card of Panoramica too (the same rows, still).
    private var usesMessageRows: Bool { isBot && !timeline.showsActivity }
    /// A Bot's chat as messages: each can be held, reacted to and answered.
    private var holdsMessages: Bool { !isPanoramica && usesMessageRows }
    /// The Bot's face, its name and the way to the other Bots as the bar's title: a Bot's chat on
    /// the Bot tab, over the list of Bots. A card of Panoramica shows the bar of where it lands.
    private var showsBotSwitcher: Bool {
        guard isBot else { return false }
        if embedded { return true }
        if isPanoramica { return router.activeChatRef == ref ? router.tab == .bots : true }
        return navigationTab == .bots
    }
    private var bubbleTint: UserBubbleTint.Colors? { UserBubbleTint.colors(for: chat, dark: scheme == .dark) }
    /// The turn is at work and nothing waits for the person: the work line leads with the run.
    /// A Bot says it is typing in its own bubble instead.
    private var showsRun: Bool {
        guard let chat else { return false }
        return chat.state.isWorking && approvals.isEmpty && !(isBot && !timeline.showsActivity)
    }
    /// The work line closes the page: its end counts as in view until that line has left it too.
    private var hasWorkLine: Bool { WorkFooterPlacement.hasWork(showsRun: showsRun, line: timeline.workLine) }
    /// Where the work line stands now: at the page's end, or floating while that end is out of view.
    private var footerPlacement: WorkFooterPlacement {
        WorkFooterPlacement(showsRun: showsRun, line: timeline.workLine, atBottom: atBottom, messageHeld: focus.phase != .idle)
    }

    private var botEntry: BotEntry? {
        guard let computer, let chat, isBot else { return nil }
        let pulse = computer.pulses[chat.id]
        return BotEntry(computerID: computer.id, computerName: computer.name, conversation: chat, pulse: pulse,
                        status: BotLists.status(chat, pulse: pulse, waiting: !approvals.isEmpty))
    }

    private var canRead: Bool {
        !isPanoramica && navigationTab == router.tab && scenePhase == .active &&
            router.notificationProgress == nil && router.isShowing(ref)
    }

    private func notice(_ kind: MobilePushKind, _ subject: String) -> RenderedNotice {
        RenderedNotice(ref: ref, kind: kind, subject: subject, tab: navigationTab)
    }

    private func outcomes(for row: TimelineRow, closing: Set<String>) -> [RenderedNotice] {
        guard !isPanoramica, focus.phase == .idle, case .assistant(let item) = row,
              item.status == .completed else { return [] }
        var result = isBot ? [notice(.botMessage, item.id)] : []
        if closing.contains(item.id), let turn = item.turnId, timeline.state.turns[turn]?.status == .completed {
            result.append(notice(.replyDone, turn))
        }
        return result
    }

    private var highlighted: String? {
        guard !isPanoramica, let key = router.highlightedApproval, key.ref == ref, key.tab == navigationTab,
              approvals.contains(where: { $0.id == key.subject }) else { return nil }
        return key.subject
    }

    private var conversationContent: some View {
        ScrollViewReader { proxy in
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 18) {
                if timeline.state.hasOlder {
                    Button {
                        Task { await timeline.loadOlder() }
                    } label: {
                        if timeline.loadingOlder { ProgressView().controlSize(.small) } else { Label("Messaggi precedenti", systemImage: "arrow.up.circle") }
                    }
                    .font(.system(size: 14))
                    .foregroundStyle(Color.inkSecondary)
                    .buttonStyle(.plain)
                    .frame(maxWidth: .infinity)
                }
                if isBot, timeline.loaded, timeline.rows.isEmpty {
                    VStack(spacing: 18) {
                        if let botEntry { BotAvatar(entry: botEntry, computer: computer, size: 112, live: true) }
                        Text("Scrivi a \(botName) per iniziare.")
                            .font(.system(size: 15))
                            .foregroundStyle(Color.inkSecondary)
                            .frame(maxWidth: .infinity)
                    }
                    .containerRelativeFrame(.vertical) { height, _ in max(170, height - 64) }
                }
                let closing = closingAnswers
                ForEach(timeline.rows) { row in
                    rowView(row, closing: closing)
                        .modifier(NoticeVisibility(outcomes: outcomes(for: row, closing: closing)))
                        .id(row.id)
                }
                // A Bot says it is typing in its own bubble; a chat's work line closes the page, below.
                if let chat, chat.state.isWorking, approvals.isEmpty, isBot, !timeline.showsActivity {
                    BotTypingRow(text: timeline.botActivity)
                }
                if let computer {
                    ForEach(approvals) { approval in
                        ApprovalCard(approval: approval, computer: computer)
                            .overlay {
                                if highlighted == approval.id {
                                    RoundedRectangle(cornerRadius: 16).stroke(Color.accentColor, lineWidth: 2)
                                        .allowsHitTesting(false)
                                }
                            }
                            .modifier(NoticeVisibility(outcomes: isPanoramica ? [] : [
                                notice(approval.isPermission ? .approval : .question, approval.id)
                            ]))
                            .id("approval-\(approval.id)")
                    }
                    ForEach(computer.queued(for: ref.conversationID)) { queued in
                        QueuedRow(message: queued, computer: computer, chat: chat)
                    }
                }
                if let turn = timeline.state.turns.values.filter({ $0.status == .failed }).max(by: { ($0.endedAt ?? 0) < ($1.endedAt ?? 0) }), let failure = turn.failureMessage, chat?.state == .failed {
                    Label(failure, systemImage: "exclamationmark.triangle").font(.system(size: 13)).foregroundStyle(.orange)
                        .modifier(NoticeVisibility(outcomes: isPanoramica ? [] : [notice(.blockingError, turn.id)]))
                }
                // What works now, where the page ends (the desktop's place for it). Out of view, it
                // floats above the composer instead: one line, never two.
                if let computer, let chat {
                    WorkFooter(chat: chat, timeline: timeline, computer: computer, showsRun: showsRun)
                }
                Color.clear.frame(height: TimelineEnd.slack).id("bottom")
            }
            .padding(.horizontal, 16)
            .padding(.top, 8)
            // A message held or answered: the others blur where they are.
            .blur(radius: focus.blur)
            .opacity(focus.isReplying ? 0.72 : 1)
            .accessibilityHidden(focus.phase != .idle)
        }
        .scrollEdgeEffectHidden(true, for: .bottom)
        .scrollDisabled(isPanoramica || focus.phase != .idle)
        // The page's end in view: the timeline follows what streams; out of view, it lets the person
        // read. Read from where the page stands, so the work line that closes it counts as its end.
        .onScrollGeometryChange(for: Bool.self) { [hasWork = hasWorkLine, skip = isPanoramica] geometry in
            if skip { return true }
            // What shows ends where the composer begins: the page runs on under it.
            return TimelineEnd.inView(visibleBottom: geometry.visibleRect.maxY - geometry.contentInsets.bottom, contentHeight: geometry.contentSize.height, hasWorkLine: hasWork)
        } action: { _, inView in
            guard !isPanoramica, atBottom != inView else { return }
            withAnimation(.snappy) { atBottom = inView }
        }
        .onChange(of: bottomRequests) {
            if animateBottom { withAnimation(.snappy) { proxy.scrollTo("bottom", anchor: .bottom) } } else { proxy.scrollTo("bottom", anchor: .bottom) }
            // Sent to its end, the page is at its end. While a long page settles, the last word on
            // where it stands can be an old one (the end out of view for a moment of its first
            // layout): without this the line would float over a page that shows its end.
            if !atBottom { withAnimation(.snappy) { atBottom = true } }
        }
        .onChange(of: highlighted, initial: true) { _, id in
            if let id { proxy.scrollTo("approval-\(id)", anchor: .center) }
        }
        .onChange(of: topRequests) {
            if let first = timeline.rows.first { proxy.scrollTo(first.id, anchor: .top) }
        }
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        // Following: new content keeps the bottom in view. Reading above: what is read stays put.
        .defaultScrollAnchor(atBottom ? .bottom : .top, for: .sizeChanges)
        .scrollDismissesKeyboard(.interactively)
        .contentShape(.rect)
        .onTapGesture {
            if let panoramicaEnter { panoramicaEnter() }
        }
        .onChange(of: approvals.count) {
            if !isPanoramica { followBottom(animated: true) }
        }
        .onChange(of: timeline.loaded) {
            if !isPanoramica { followBottom() }
        }
        .overlay(alignment: .bottom) {
            if !atBottom, focus.phase == .idle {
                // Reading further up: the way back down, and beside it what still works.
                GlassEffectContainer(spacing: 8) {
                    HStack(spacing: 8) {
                        if footerPlacement.showsSticky, let computer, let chat {
                            WorkFooter(chat: chat, timeline: timeline, computer: computer, showsRun: showsRun, style: .sticky)
                                .layoutPriority(0)
                        }
                        Button {
                            followBottom(animated: true)
                        } label: {
                            Image(systemName: "arrow.down")
                                .font(.system(size: 15, weight: .medium))
                                .foregroundStyle(Color.ink)
                                .frame(width: 40, height: 40)
                                .contentShape(.circle)
                        }
                        .buttonStyle(.plain)
                        .glassEffect(.regular.interactive(), in: .circle)
                        .fixedSize()
                        .layoutPriority(1)
                        .accessibilityLabel("In fondo")
                    }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 10)
                .transition(.scale(scale: 0.92, anchor: .bottom).combined(with: .opacity))
            }
        }
        }
        .overlay {
            if !isPanoramica, !holdsPip, focus.phase == .idle, timeline.loaded {
                BrowserPipDeckOverlay(deck: browserDeck)
                    .transition(.opacity)
            }
        }
        .overlay {
            if !timeline.loaded {
                if let error = timeline.error {
                    ContentUnavailableView("Chat non raggiungibile", systemImage: "wifi.exclamationmark", description: Text(error))
                } else {
                    ProgressView()
                }
            }
        }
        .safeAreaBar(edge: .bottom) {
            if let computer, let chat {
                Group {
                    if let panoramicaEnter {
                        ComposerBar(model: composer, computer: computer, chat: chat, contextView: timeline.contextView, placeholder: isBot ? "Invia un messaggio a \(botName)" : nil)
                            .allowsHitTesting(false)
                            .contentShape(.rect)
                            .onTapGesture { panoramicaEnter() }
                    } else {
                        ComposerBar(model: composer, computer: computer, chat: chat, contextView: timeline.contextView, placeholder: isBot ? "Invia un messaggio a \(botName)" : nil)
                    }
                }
                .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).minY } action: { composerTop = $0 }
            }
        }
        .background(Color.canvas)
        .overlay {
            if let id = focus.itemID, let lifted = liftedItem(id) {
                MessageFocusLayer(focus: focus, item: lifted, trailing: lifted.kind == .user, tint: bubbleTint, botName: botName,
                                  frame: liftedFrame, composerTop: composerTop,
                                  onReact: { emoji in
                                      react(emoji, to: lifted)
                                      release(after: 0.28)
                                  },
                                  onReply: startReply,
                                  onCopy: {
                                      UIPasteboard.general.string = text(of: lifted)
                                      holds += 1
                                      release()
                                  },
                                  onSelect: {
                                      selecting = text(of: lifted)
                                      release()
                                  },
                                  onRelease: { release() })
            }
        }
        .modifier(ConversationChromeModifier(isPanoramica: isPanoramica, hidesBack: focus.showsCancel, cardBar: cardBar) {
            toolbar
        })
        .sensoryFeedback(.impact(weight: .medium), trigger: holds)
        .sheet(item: Binding(get: { selecting.map(SelectedText.init) }, set: { selecting = $0?.text })) { SelectableTextSheet(text: $0.text) }
        .fullScreenCover(item: $mediaSelection) { MediaLightbox(selection: $0) }
        .sheet(isPresented: $showsSummary) {
            if let chat, let computer {
                ActivitySummarySheet(
                    chat: chat,
                    timeline: timeline,
                    computer: computer,
                    summary: summary,
                    browserDeck: browserDeck,
                    onOpenChat: { id in
                        router.open(ChatRef(computerID: ref.computerID, conversationID: id), bot: computer.conversation(id)?.isBotLike == true)
                    },
                    onOpenMedia: { mediaSelection = $0 },
                    onOpenWidget: { widget in
                        router.push(ArtifactRoute.widget(computerID: ref.computerID, widget: widget))
                    }
                )
                .presentationDetents([.medium, .large])
            }
        }
        .sheet(isPresented: $showsOrchestra) {
            if let chat, let computer {
                OrchestraSheet(chat: chat, timeline: timeline, computer: computer) { id in
                    showsOrchestra = false
                    router.open(ChatRef(computerID: ref.computerID, conversationID: id), bot: computer.conversation(id)?.isBotLike == true)
                }
                .presentationDetents([.medium, .large])
            }
        }
        // The answer left (sent, or given up from elsewhere): the message goes back to its place.
        .onChange(of: composer.replyTo) { _, target in
            if target == nil, focus.isReplying { endReply() }
        }
        .alert("Rinomina la chat", isPresented: $renaming) {
            TextField("Titolo", text: $newTitle)
            Button("Annulla", role: .cancel) {}
            Button("Rinomina") { rename() }
        }
        .alert("Non è stato possibile", isPresented: Binding(get: { actionError != nil }, set: { if !$0 { actionError = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(actionError ?? "") }
        .task(id: computer?.isOnline) {
            guard let computer else { return }
            project()
            session.acquire(holderID: sessionHolderID, on: computer, chat: chat, markAsRead: canRead)
            if !isPanoramica {
                #if DEBUG
                if UserDefaults.standard.bool(forKey: "ui.summary") {
                    summary.refresh(computer: computer, chat: chat)
                    showsSummary = true
                }
                #endif
                await playFooterArgument()
                await playLaunchArgument()
            }
        }
        .onChange(of: showsSummary) { _, shown in
            if shown, let computer { summary.refresh(computer: computer, chat: chat) }
        }
        .onAppear {
            if !isPanoramica {
                router.chatByTab[navigationTab] = ref
                if router.isEnteringPanoramicaChat { holdsPip = true }
            }
        }
        // A card of Panoramica grows into this chat. The card shows the chat's end and no browser
        // cards: seated under it, this page goes to its end too, and its browser cards come back
        // by themselves once the deck has left.
        .onChange(of: router.isEnteringPanoramicaChat) { _, entering in
            guard !isPanoramica else { return }
            if entering {
                guard router.activeChatRef == ref else { return }
                holdsPip = true
                followTask?.cancel()
                animateBottom = false
                bottomRequests += 1
            } else if holdsPip {
                withAnimation(.easeOut(duration: 0.22)) { holdsPip = false }
            }
        }
        .onDisappear {
            followTask?.cancel()
            followTask = nil
            session.release(holderID: sessionHolderID)
            if !isPanoramica, router.chatByTab[navigationTab] == ref { router.chatByTab[navigationTab] = nil }
        }
    }

    var body: some View {
        conversationContent
            .onChange(of: canRead) { _, visible in
                guard !isPanoramica, let computer else { return }
                session.acquire(holderID: sessionHolderID, on: computer, chat: chat, markAsRead: visible)
            }
            .sheet(item: $voiceBot) { BotVoiceSection(target: $0) }
            .onChange(of: computer?.browserRevision) { syncBrowserDeck() }
            .onChange(of: timeline.executions) { syncBrowserDeck() }
            .onChange(of: chat?.bot?.display) { project() }
            .onChange(of: chat?.showsCallCards) { timeline.refreshCallVisibility() }
            .onChange(of: isBot) { project() }
            .onChange(of: botsShowActivity) { project() }
    }

    private func syncBrowserDeck() {
        if let computer { browserDeck.sync(computer: computer, executions: timeline.executions) }
    }

    /// A Bot's chat reads as the desktop's: its projection, unless the person asks for the work.
    private func project() {
        timeline.botDisplay = isBot ? BotDisplay(chat?.bot) : nil
        timeline.showsActivity = botsShowActivity
    }

    /// To the bottom once the rows just changed are laid out (coalesced, single settle).
    private func followBottom(animated: Bool = false) {
        guard !isPanoramica else { return }
        followTask?.cancel()
        followTask = Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(40))
            guard !Task.isCancelled else { return }
            animateBottom = animated
            bottomRequests += 1
        }
    }

    /// The answers that close a turn (the last before the person speaks again, or the last of all
    /// once the turn is over): they carry the actions.
    private var closingAnswers: Set<String> {
        var out = Set<String>()
        var last: String?
        for row in timeline.rows {
            switch row {
            case .assistant(let item): last = item.id
            case .user:
                if let last { out.insert(last) }
                last = nil
            default: break
            }
        }
        if let last, chat?.state.isWorking != true { out.insert(last) }
        return out
    }

    @ViewBuilder private func rowView(_ row: TimelineRow, closing: Set<String>) -> some View {
        switch row {
        case .user(let item):
            if usesMessageRows { heldRow(item, trailing: true) } else { UserBubble(item: item, tint: bubbleTint) }
        case .message(let item): ChatMessageCard(item: item, computer: computer) { openStarted($0) }
        case .orchestra(let item): OrchestraNoticeRow(item: item, computer: computer) { openStarted($0) }
        case .assistant(let item):
            if usesMessageRows { heldRow(item, trailing: false) } else { AssistantMessage(item: item, showsActions: closing.contains(item.id)) }
        case .work(_, let steps):
            WorkDisclosure(
                steps: steps,
                computer: computer,
                conversationID: ref.conversationID,
                chatTitle: chat?.displayTitle ?? "",
                onOpenMedia: { mediaSelection = $0 }
            )
        case .notice(let item):
            if item.call != nil {
                if let computer, let request = CallSummaryRequest(ref: ref, computerID: computer.id, chat: chat, item: item) {
                    CallSummaryPill(request: request, computer: computer, store: timeline.callSummaries,
                                    speaker: botName, tint: bubbleTint, preview: isPanoramica)
                        .id(ref)
                }
            } else if ChatMessage(item) != nil {
                ChatMessageCard(item: item, computer: computer) { openStarted($0) }
            } else {
                NoticeRow(item: item)
            }
        case .question(let item): QuestionnaireRow(item: item)
        }
    }

    // MARK: A message held, answered, let go

    /// A message of a Bot's chat: held, it lifts; its place in the chat stays, empty, meanwhile.
    /// In a card of Panoramica the row is the same and nothing holds it.
    private func heldRow(_ item: TimelineItem, trailing: Bool) -> some View {
        MessageRow(item: item, trailing: trailing, tint: bubbleTint, botName: botName) { react($0, to: item) }
            .opacity(focus.isLifted(item.id) ? 0 : 1)
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { rect in
                guard holdsMessages else { return }
                frames.rects[item.id] = rect
                if focus.itemID == item.id { liftedFrame = rect }
            }
            .onLongPressGesture(minimumDuration: 0.32, maximumDistance: 14) {
                if holdsMessages { hold(item) }
            }
            .accessibilityAction(named: "Rispondi") {
                guard holdsMessages else { return }
                hold(item)
                startReply()
            }
    }

    private func liftedItem(_ id: String) -> TimelineItem? {
        for row in timeline.rows {
            switch row {
            case .user(let item) where item.id == id: return item
            case .assistant(let item) where item.id == id: return item
            default: continue
            }
        }
        return nil
    }

    private func text(of item: TimelineItem) -> String { item.kind == .user ? item.text : item.displayText }

    private func hold(_ item: TimelineItem) {
        guard focus.phase == .idle, let rect = frames.rects[item.id] else { return }
        liftedFrame = rect
        holds += 1
        withAnimation(.spring(response: 0.34, dampingFraction: 0.74)) { focus.hold(item.id) }
    }

    /// A touch outside, or an action done: the message goes back, the chat clears.
    private func release(after seconds: Double = 0) {
        Task {
            if seconds > 0 { try? await Task.sleep(for: .seconds(seconds)) }
            withAnimation(MessageFocusLayer.spring) { focus.release() }
            await settleSoon()
        }
    }

    /// «Rispondi»: the others blur, the message slides down to dock above the composer, and the
    /// keyboard comes up for the answer.
    private func startReply() {
        guard let id = focus.itemID, focus.isFocused else { return }
        withAnimation(MessageFocusLayer.spring) { focus.reply() }
        composer.replyTo = id
    }

    /// The cross: no answer after all.
    private func cancelReply() {
        composer.replyTo = nil
        KeyboardObserver.dismiss()
        if focus.isReplying { endReply() }
    }

    private func endReply() {
        withAnimation(MessageFocusLayer.spring) { focus.cancel() }
        Task { await settleSoon() }
    }

    /// Back in its place: the lifted copy leaves and the chat's own row shows again, where it is.
    private func settleSoon() async {
        try? await Task.sleep(for: .milliseconds(620))
        focus.settle()
    }

    private func react(_ emoji: String, to item: TimelineItem) {
        holds += 1
        Task { await timeline.react(emoji, to: item.id) }
    }

    /// For screenshots: `-ui.workFooter sticky` reads the page back from its start, so its end
    /// leaves the view and the work line floats above the composer (an argument only, never stored).
    private func playFooterArgument() async {
        guard UserDefaults.standard.string(forKey: "ui.workFooter") == "sticky" else { return }
        for _ in 0..<40 {
            try? await Task.sleep(for: .milliseconds(150))
            if timeline.loaded { break }
        }
        // After the page has followed its own end (`followBottom`).
        try? await Task.sleep(for: .milliseconds(700))
        topRequests += 1
    }

    /// For screenshots and UI checks: `-ui.message hold|more|reply|reacted` on the chat's last
    /// Bot message (arguments only, never stored).
    private func playLaunchArgument() async {
        guard let wanted = UserDefaults.standard.string(forKey: "ui.message"), isBot else { return }
        for _ in 0..<40 {
            try? await Task.sleep(for: .milliseconds(150))
            if timeline.loaded, !frames.rects.isEmpty { break }
        }
        try? await Task.sleep(for: .milliseconds(500))
        let target = timeline.rows.reversed().compactMap { row -> TimelineItem? in
            if case .assistant(let item) = row { return item }
            return nil
        }.first
        guard let target, frames.rects[target.id] != nil else { return }
        if wanted == "reacted" {
            await timeline.react("❤️", to: target.id)
            await timeline.react("👍", to: target.id)
            return
        }
        hold(target)
        guard wanted == "reply" else { return }
        try? await Task.sleep(for: .milliseconds(700))
        startReply()
    }

    /// A chat this one started, or the one that started it, in front.
    private func openStarted(_ id: String) {
        guard let target = computer?.conversation(id) else { return }
        router.open(ChatRef(computerID: ref.computerID, conversationID: id), bot: target.isBotLike)
    }

    // MARK: Header

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        let orchestraCount = OrchestraHeaderCount(nodes: timeline.startedChats)
        if embedded, !focus.showsCancel {
            ToolbarItem(placement: .topBarLeading) { DrawerButton() }
        }
        ToolbarItem(placement: .principal) { principal }
        if focus.showsCancel {
            ToolbarItem(placement: .topBarTrailing) {
                // An answer in the making: the chat's own controls step aside for the way out.
                Button(action: cancelReply) {
                    Image(systemName: "xmark").font(.system(size: 15, weight: .semibold)).foregroundStyle(Color.ink)
                }
                .accessibilityLabel("Annulla la risposta")
            }
        } else {
            if orchestraCount.isVisible {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        showsOrchestra = true
                    } label: {
                        orchestraLabel(orchestraCount)
                    }
                    .accessibilityLabel(orchestraCount.asks ? "Sessioni orchestrate: \(orchestraCount.text), una chiede risposta" : "Sessioni orchestrate: \(orchestraCount.text)")
                }
                ToolbarSpacer(.fixed, placement: .topBarTrailing)
            }
            ToolbarItem(placement: .topBarTrailing) {
                HStack(spacing: 14) {
                    Button {
                        showsSummary = true
                    } label: {
                        summaryGlyph
                    }
                    .accessibilityLabel("Riepilogo e ambiente")

                    Menu {
                        if let chat, let computer { menu(chat, computer) }
                    } label: {
                        Image(systemName: "ellipsis").foregroundStyle(Color.ink)
                    }
                    .accessibilityLabel("Altro")
                }
            }
        }
    }

    /// The bar's title: the chat's own, or on the Bot tab the Bot's live face and name with the way
    /// to the other Bots (Back returns to their list).
    @ViewBuilder private var principal: some View {
        if showsBotSwitcher {
            BotSwitcherButton(ref: ref, name: botName, computer: computer)
        } else {
            title
        }
    }

    /// Orchestra's mark and how many chats this one started; an amber dot when one of them asks.
    private func orchestraLabel(_ count: OrchestraHeaderCount) -> some View {
        HStack(spacing: 4) {
            OrchestraMarkView(size: 14, working: count.working)
            Text(count.text)
                .font(.system(size: 13, weight: .semibold).monospacedDigit())
        }
        .foregroundStyle(Color.ink)
        .overlay(alignment: .topTrailing) {
            if count.asks {
                Circle()
                    .fill(Color.amber)
                    .frame(width: 6, height: 6)
                    .offset(x: 4, y: -2)
            }
        }
    }

    /// The way to the chat's summary, with a dot while something of its environment is live.
    private var summaryGlyph: some View {
        Image(systemName: "list.bullet.rectangle")
            .foregroundStyle(Color.ink)
            .overlay(alignment: .topTrailing) {
                if hasSummaryActivity {
                    Circle()
                        .fill(Color.running)
                        .frame(width: 6, height: 6)
                        .offset(x: 3, y: -2)
                }
            }
    }

    /// The chat's navigation bar as a still, for a card of Panoramica: the system bar's height,
    /// places and glass (Back, the title, the chat's controls), drawn from the same pieces. A card
    /// grown to the full screen then lines up with the chat seated beneath it: nothing jumps when
    /// the deck leaves. It takes no touch: the card's own tap enters the chat.
    private var cardBar: some View {
        let count = OrchestraHeaderCount(nodes: timeline.startedChats)
        return CardBarLayout(scale: displayScale) {
            Image(systemName: "chevron.backward")
                .font(CardBarLayout.backGlyph)
                .imageScale(.large)
                .foregroundStyle(Color.ink)
                .offset(x: -0.2)
                .frame(width: CardBarLayout.height, height: CardBarLayout.height)
                .glassEffect(.regular, in: .circle)
            // A bar draws its symbols a size up, the title's too.
            principal.imageScale(.large)
            HStack(spacing: CardBarLayout.itemSpacing) {
                if count.isVisible {
                    orchestraLabel(count)
                        .padding(.horizontal, CardBarLayout.itemPadding)
                        .frame(minWidth: CardBarLayout.height, minHeight: CardBarLayout.height)
                        .glassEffect(.regular, in: .capsule)
                }
                HStack(spacing: CardBarLayout.pairSpacing) {
                    summaryGlyph
                    Image(systemName: "ellipsis").foregroundStyle(Color.ink)
                }
                .font(CardBarLayout.glyph)
                .imageScale(.large)
                .padding(.horizontal, CardBarLayout.pairPadding)
                .frame(minWidth: CardBarLayout.height, minHeight: CardBarLayout.height)
                .glassEffect(.regular, in: .capsule)
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    /// Rich two-line header taking full advantage of the taller Liquid Glass navigation bar:
    /// Line 1: chat title + linked PR badge when present.
    /// Line 2: folder icon + project name and device icon + device name (tap toggles model detail).
    private var title: some View {
        let prs = computer?.pullRequests[ref.conversationID] ?? []
        let activePR = PullRequests.current(prs)?.pullRequest
        return Button {
            withAnimation(.snappy) { showsDetail.toggle() }
        } label: {
            HStack(spacing: 7) {
                if let botEntry { BotAvatar(entry: botEntry, computer: computer, size: 32, live: true) }
                VStack(spacing: 2) {
                    HStack(spacing: 5) {
                        Text(chat.map { $0.bot?.name.isEmpty == false ? $0.bot!.name : $0.displayTitle } ?? "Chat")
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(Color.ink)
                            .lineLimit(1)
                        if let activePR {
                            PullRequestBadge(pr: activePR, count: prs.count)
                        }
                    }
                    if let chat, let computer {
                        HStack(spacing: 5) {
                            if showsDetail {
                                ProviderMark(provider: chat.provider, model: chat.model, size: 11)
                                Text(ComposerOptions.shortLabel(computer.modelLabel(for: chat)))
                                if let role = chat.orchestra?.role {
                                    Text("·")
                                    OrchestraMarkView(size: 11)
                                    Text(role)
                                }
                            } else {
                                if !chat.projectless, !chat.projectName.isEmpty {
                                    HStack(spacing: 2.5) {
                                        Image(systemName: "folder")
                                            .font(.system(size: 10, weight: .medium))
                                        Text(chat.projectName)
                                    }
                                    .layoutPriority(1)
                                }
                                Image(systemName: computer.symbol)
                                    .font(.system(size: 10.5, weight: .medium))
                                    .accessibilityLabel(computer.name)
                            }
                        }
                        .font(.system(size: 11))
                        .foregroundStyle(Color.inkSecondary)
                        .lineLimit(1)
                    }
                }
            }
            .frame(maxWidth: 235)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityHint("Mostra il modello e i dettagli")
    }

    /// What was said, as plain text, to share.
    private var transcript: String {
        timeline.rows.compactMap { row -> String? in
            switch row {
            case .user(let item): item.text.isEmpty ? nil : "Tu: \(item.text)"
            case .assistant(let item): item.displayText.isEmpty ? nil : item.displayText
            default: nil
            }
        }
        .joined(separator: "\n\n")
    }

    @ViewBuilder private func menu(_ chat: Conversation, _ computer: Computer) -> some View {
        let pinned = computer.sidebar.isPinned(chat.id)
        let later = computer.sidebar.laterEntry(chat.id)
        Button { router.compose(on: computer.id, cwd: chat.isBotLike || chat.projectless ? nil : chat.cwd) } label: { Label("Nuova chat", systemImage: "square.and.pencil") }
        Button { router.openPanoramica(startingAt: ref) } label: { Label("Apri in Panoramica", systemImage: "square.on.square") }
        Section(chat.bot?.name.isEmpty == false ? chat.bot!.name : chat.displayTitle) {
            Button {
                newTitle = chat.title
                renaming = true
            } label: { Label("Rinomina", systemImage: "pencil") }
            ShareLink(item: transcript) { Label("Condividi", systemImage: "square.and.arrow.up") }
            Button { apply(.pin(id: chat.id, pinned: !pinned)) } label: { Label(pinned ? "Togli dalle fissate" : "Fissa", systemImage: pinned ? "pin.slash" : "pin") }
            Menu {
                Button { apply(.later(id: chat.id, later: later == nil, at: nowMS())) } label: {
                    Label(later == nil ? "Salva in Later" : "Togli da Later", systemImage: later == nil ? "bookmark" : "bookmark.slash")
                }
                Section("Ricordamelo") {
                    ForEach(ChatLists.laterPresets(now: nowMS())) { preset in
                        Button("\(preset.label)  \(preset.when)") { apply(.remind(id: chat.id, until: preset.until, at: nowMS())) }
                    }
                }
            } label: { Label("Ricorda più tardi", systemImage: "clock") }
            if chat.showsCallCards {
                Button("Voce del Bot", systemImage: "waveform") { voiceBot = .init(id: ref) }
            }
            if chat.isBotLike {
                Button { botsShowActivity.toggle() } label: {
                    Label(botsShowActivity ? "Nascondi passaggi tool" : "Mostra passaggi tool", systemImage: botsShowActivity ? "eye.slash" : "wrench.and.screwdriver")
                }
            }
            Button {
                Task { try? await computer.markUnread(chat.id) }
            } label: { Label("Segna come non letta", systemImage: "envelope.badge") }
        }
        Button {
            apply(.archive(id: chat.id, archived: true))
            if router.activeBot == ref { router.activeBot = nil }
            if !embedded { router.back() }
        } label: { Label("Archivia", systemImage: "archivebox") }
    }

    private func apply(_ op: SidebarOp) {
        guard let computer else { return }
        Task {
            do { try await computer.apply(op) } catch { actionError = error.localizedDescription }
        }
    }

    private func rename() {
        let title = newTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty, let computer else { return }
        Task {
            do { try await computer.rename(ref.conversationID, to: title) } catch { actionError = error.localizedDescription }
        }
    }
}

/// Beside a chat's title: Orchestra's mark, beating while a started chat works, and how many
/// chats the agent started; an amber dot when one of them asks. A touch opens their list.
struct StartedCountBadge: View {
    var count: OrchestraHeaderCount
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 3) {
                OrchestraMarkView(size: 12, working: count.working)
                Text(count.text).font(.system(size: 12, weight: .semibold).monospacedDigit())
                if count.asks { Circle().fill(Color.amber).frame(width: 5, height: 5).padding(.leading, 1) }
            }
            .foregroundStyle(Color.inkSecondary)
            .padding(.horizontal, 6)
            .frame(height: 20)
            .background(Color.tile, in: .capsule)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .fixedSize()
        .layoutPriority(1)
        .accessibilityLabel(count.spoken)
        .accessibilityHint("Mostra le chat avviate")
    }
}

/// A message's words on their way to the selection sheet.
private struct SelectedText: Identifiable {
    var text: String
    var id: String { text }
}

/// A message waiting in the Outbox behind the running turn, kept in live sync via `outbox.updated`.
struct QueuedRow: View {
    var message: QueuedMessage
    var computer: Computer
    var chat: Conversation?
    @State private var busy = false

    private var isSending: Bool { message.state == "sending" || busy }
    private var isUncertain: Bool { message.state == "uncertain" }
    private var running: Bool { chat?.runID != nil }
    private var canSendNow: Bool {
        guard !isSending, computer.client != nil else { return false }
        if running { return chat?.canSteer != false }
        return true
    }

    var body: some View {
        HStack {
            Spacer(minLength: 56)
            VStack(alignment: .trailing, spacing: 5) {
                Text(message.text)
                    .font(.system(size: 17))
                    .foregroundStyle(Color.onUserBubble)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .background(Color.userBubble, in: .rect(cornerRadius: 21, style: .continuous))
                    .opacity(0.6)
                HStack(spacing: 10) {
                    Label(statusText, systemImage: isUncertain ? "exclamationmark.triangle" : "clock")
                        .font(.caption2)
                        .foregroundStyle(isUncertain || message.error != nil ? Color.amber : Color.inkSecondary)
                    if canSendNow {
                        Button {
                            sendNow()
                        } label: {
                            Text(isUncertain ? "Riprova" : running ? "Invia ora" : "Invia")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(Color.ink)
                        }
                        .buttonStyle(.plain)
                    }
                    if !isSending, computer.client != nil {
                        Button {
                            remove()
                        } label: {
                            Text("Rimuovi")
                                .font(.caption2.weight(.medium))
                                .foregroundStyle(Color.inkSecondary)
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
    }

    private var statusText: String {
        if let err = message.error, !err.isEmpty { return err }
        if isSending { return "Invio…" }
        if isUncertain { return "Stato incerto" }
        return "In coda · parte alla fine del turno"
    }

    private func sendNow() {
        guard let client = computer.client, !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            if let saved = try? await client.queueSend(
                conversationID: message.conversationID,
                queueID: message.id,
                revision: message.revision,
                steer: running,
                retryUncertain: isUncertain
            ) {
                computer.mergeQueued(saved)
            }
        }
    }

    private func remove() {
        guard let client = computer.client, !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            if let saved = try? await client.queueRemove(
                conversationID: message.conversationID,
                queueID: message.id,
                revision: message.revision
            ) {
                computer.mergeQueued(saved)
            }
        }
    }
}


/// The chat's chrome: in a `NavigationStack`, the system bar with the chat's toolbar; in a card of
/// Panoramica (no stack there), a still of that bar in the same place, above the same safe area.
private struct ConversationChromeModifier<Bar: View, T: ToolbarContent>: ViewModifier {
    var isPanoramica: Bool
    var hidesBack: Bool
    var cardBar: Bar
    @ToolbarContentBuilder var toolbarContent: () -> T

    #if DEBUG
    /// `-ui.chromeProbe YES`: a pushed chat wears the card's still bar instead of the system's, to
    /// compare the two pictures of one chat (an argument only, never stored).
    private static var probesCardBar: Bool { UserDefaults.standard.bool(forKey: "ui.chromeProbe") }
    #else
    private static var probesCardBar: Bool { false }
    #endif

    func body(content: Content) -> some View {
        if isPanoramica {
            still(content)
        } else if Self.probesCardBar {
            still(content).toolbar(.hidden, for: .navigationBar)
        } else {
            content
                .navigationBarTitleDisplayMode(.inline)
                .navigationBarBackButtonHidden(hidesBack)
                .toolbar(.visible, for: .tabBar)
                .toolbar { toolbarContent() }
        }
    }
}

extension ConversationChromeModifier {
    /// The still bar where the system's is: its controls soften the page under them as a bar
    /// does, and the page keeps the same clear strip under it that the system bar keeps.
    private func still(_ content: Content) -> some View {
        content
            .safeAreaInset(edge: .top, spacing: 0) { Color.clear.frame(height: CardBarLayout.skirt) }
            .safeAreaBar(edge: .top, spacing: 0) { cardBar }
    }
}

/// The places of the system's inline navigation bar on iPhone, for the card's still of it: Back
/// at the leading margin, the chat's controls at the trailing one, and the title between them.
private struct CardBarLayout: Layout {
    /// The display's scale: the system bar seats its title on a whole pixel.
    var scale: CGFloat = 3

    static let height: CGFloat = 44
    /// What the system bar keeps of the safe area under its controls.
    static let skirt: CGFloat = 10
    static let margin: CGFloat = 16
    // Measured on the system bar (iOS 26, @3x), to the pixel: the glass of one control, of the
    // pair of controls that share one, the room between two, and around the title.
    static let itemSpacing: CGFloat = 37 / 3
    static let itemPadding: CGFloat = 10
    static let pairPadding: CGFloat = 6
    static let pairSpacing: CGFloat = 55 / 3
    static let titleGapLeading: CGFloat = 12
    static let titleGapTrailing: CGFloat = 11.5
    static let glyph = Font.system(size: 17, weight: .medium)
    static let backGlyph = Font.system(size: 17, weight: .semibold)

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        CGSize(width: proposal.width ?? 0, height: Self.height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard subviews.count == 3 else { return }
        let back = subviews[0], title = subviews[1], controls = subviews[2]
        let backSize = back.sizeThatFits(.unspecified)
        let controlsSize = controls.sizeThatFits(.unspecified)
        back.place(at: CGPoint(x: bounds.minX + Self.margin, y: bounds.midY), anchor: .leading, proposal: .unspecified)
        controls.place(at: CGPoint(x: bounds.maxX - Self.margin, y: bounds.midY), anchor: .trailing, proposal: .unspecified)
        // The system's rule: a title that fits centred in the bar sits there; one that would touch
        // the controls is given all the room between them, and stands at its leading end.
        let low = bounds.minX + Self.margin + backSize.width + Self.titleGapLeading
        let high = bounds.maxX - Self.margin - controlsSize.width - Self.titleGapTrailing
        let ideal = title.sizeThatFits(.unspecified).width
        let width = min(ideal, max(0, high - low))
        let centred = ((bounds.midX - width / 2) * scale).rounded(.down) / scale
        let x = centred >= low && centred + width <= high ? centred : low
        let fitted = ProposedViewSize(width: width, height: Self.height)
        let top = ((bounds.midY - title.sizeThatFits(fitted).height / 2) * scale).rounded(.down) / scale
        title.place(at: CGPoint(x: x, y: top), anchor: .topLeading, proposal: fitted)
    }
}
