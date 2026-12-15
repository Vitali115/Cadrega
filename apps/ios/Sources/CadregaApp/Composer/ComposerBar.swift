import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

enum ComposerActions: Hashable {
    case dictate, call
    var symbol: String { self == .dictate ? "mic" : "waveform" }
    var label: String { self == .dictate ? "Detta" : "Avvia chiamata vocale" }

    static func voice(for chat: Conversation?) -> [Self] {
        chat?.canCall == false ? [.dictate] : [.dictate, .call]
    }

    static func needsSecondRow(width: CGFloat, running: Bool) -> Bool {
        width > 0 && width < (running ? 350 : 305)
    }
}

/// Keep controls at their natural hit size. Move the whole action group below the model
/// when its name, a project, or a running turn would squeeze the row.
private struct ComposerActionsLayout: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let options = subviews[0].sizeThatFits(.unspecified)
        let actions = subviews[1].sizeThatFits(.unspecified)
        let width = proposal.width ?? options.width + actions.width
        let wraps = options.width + actions.width > width
        return CGSize(width: width, height: wraps ? options.height + actions.height : max(options.height, actions.height))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let options = subviews[0].sizeThatFits(.unspecified)
        let actions = subviews[1].sizeThatFits(.unspecified)
        let wraps = options.width + actions.width > bounds.width
        let available = wraps ? bounds.width : max(0, bounds.width - actions.width)
        subviews[0].place(at: bounds.origin, proposal: ProposedViewSize(width: available, height: options.height))
        subviews[1].place(at: CGPoint(x: bounds.maxX, y: bounds.maxY), anchor: .bottomTrailing, proposal: .unspecified)
    }
}

/// The glass composer shares one dictation, call and send group across its two layouts.
/// Touched or written in, it opens into two rows: the text, then one quiet line with +, whose
/// model this is and at what effort, and Send (Queue while a turn runs, Stop when there is
/// nothing to send). Everything else (files, the Mac, the project, the permission level, the
/// account) lives behind +; the model's line opens the effort and the models over the page and
/// the keyboard, which stay where they are and blur (`EffortOverlayView`).
struct ComposerBar: View {
    @Bindable var model: ComposerModel
    var computer: Computer
    /// The chat it writes to; nil: a new chat.
    var chat: Conversation?
    /// Context window usage for an existing chat (`timeline.contextView`).
    var contextView: ContextView = .empty
    /// The keyboard up as soon as it shows (a new chat's sheet); not on Home or in a project.
    var autoFocus = true
    var placeholder: String?
    /// Two rows even at rest and empty: Home's, where the model and its effort are there to touch.
    var alwaysExpanded = false
    /// The Mac of a new chat beside the model or trailing actions.
    var showsMacChip = true
    /// Show the Mac selector as its icon alone (with no text label), right before mic/send.
    var macChipIconOnly = false
    /// The chosen project's folder name beside the model; nothing at all without a project.
    var showsProjectChip = false
    /// When true (with `showsProjectChip`), shows a «Progetto» trigger even before one is chosen.
    var alwaysShowsProjectChip = false
    var onSent: (ChatRef) -> Void = { _ in }

    enum Panel: String, Identifiable { case plus, context; var id: String { rawValue } }

    @Environment(ComputerHub.self) private var hub
    @Environment(CallCoordinator.self) private var calls
    @State private var confirmCall = false
    @Environment(AppRouter.self) private var router
    @Environment(\.colorScheme) private var scheme
    @FocusState private var focused: Bool
    @Namespace private var morph
    @State private var panel: Panel?
    @State private var pickingPhotos = false
    @State private var photos: [PhotosPickerItem] = []
    @State private var importing = false
    @State private var takingPhoto = false
    @State private var choosingProject = false
    @State private var sent = 0
    @State private var noteSavedNotice = false
    /// Where the card is on the screen: the effort slider floats exactly there.
    @State private var cardFrame: CGRect = .zero
    @State private var recorder = VoiceRecorder()
    @State private var dictation: Task<Void, Never>?

    private var options: ComposerOptions { computer.composerOptions }
    private var running: Bool { chat?.runID != nil || chat?.state.isWorking == true }
    private var hasDraft: Bool { !model.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !model.attachments.isEmpty }
    private var chrome: ComposerChrome { ComposerChrome(alwaysExpanded: alwaysExpanded, showsMacChip: showsMacChip, macChipIconOnly: macChipIconOnly, showsProjectChip: showsProjectChip) }
    private var expanded: Bool {
        chrome.isExpanded(focused: focused, hasDraft: hasDraft, plusOpen: panel == .plus)
            || ComposerActions.needsSecondRow(width: cardFrame.width, running: running)
    }
    private var projectLabel: String? { chrome.projectLabel(newChat: chat == nil, cwd: model.cwd) }
    private var summary: ComposerSummary? { model.selection.map { options.summary(for: $0) } }
    private var scale: EffortScale { model.selection.map { options.scale(for: $0) } ?? EffortScale(efforts: []) }
    private var choosesMac: Bool { chrome.macChipVisible(newChat: chat == nil, computers: hub.computers.count) }
    /// Normal started chats show the live context ring (matching Desktop `Composer.tsx`: hidden on new chat and Bot chats).
    private var showsContextRing: Bool {
        guard let chat else { return false }
        return !chat.isBotLike
    }
    private var contextSelection: ModelSelection {
        if let sel = model.selection { return sel }
        if let chat { return ModelSelection(provider: chat.provider, providerInstanceID: chat.providerInstanceID, model: chat.model, effort: chat.effort ?? "") }
        return ModelSelection(provider: .claude, model: "")
    }
    private var contextDisplay: ContextDisplay? {
        guard showsContextRing, let chat else { return nil }
        return ContextDisplay.select(view: contextView, conversation: chat, selection: contextSelection)
    }
    private var activeProvider: (provider: ProviderID, model: String)? {
        if let chat, chat.isGroup { return nil }
        if let sel = model.selection { return (sel.provider, sel.model) }
        if let chat { return (chat.provider, chat.model) }
        return nil
    }
    private var panelAnchor: UnitPoint {
        panel == .context ? UnitPoint(x: 0.78, y: 0) : UnitPoint(x: 0.09, y: 0)
    }
    private var listening: Bool { recorder.phase == .recording || model.transcribing }
    /// The effort overlay is over this composer: the card steps aside for the slider.
    private var choosingEffort: Bool { EffortOverlayController.shared.isOpen(for: model) }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if noteSavedNotice {
                Label("Salvata nelle note", systemImage: "checkmark.circle.fill")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(Color.ink)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(Color.pill, in: .capsule)
                    .transition(.opacity.combined(with: .move(edge: .bottom)))
            }
            if let error = model.error {
                Label(error, systemImage: "exclamationmark.triangle.fill")
                    .font(.caption)
                    .foregroundStyle(.red)
                    .lineLimit(3)
                    .padding(.horizontal, 8)
                    .onTapGesture { model.error = nil }
            }
            if listening {
                DictationBar(recorder: recorder, transcribing: model.transcribing, computerName: computer.name,
                             tint: model.selection.map { options.preset(for: $0).mark(dark: scheme == .dark) } ?? Color.ink,
                             onCancel: cancelDictation, onStop: stopDictation)
                    .transition(.blurReplace)
            } else {
                card
                    // A system popover: it floats over the page, takes its own touches, and a touch elsewhere closes it.
                    .popover(item: $panel, attachmentAnchor: .point(panelAnchor), arrowEdge: .bottom) { active in
                        Group {
                            switch active {
                            case .plus:
                                ComposerPlusMenu(model: model, computer: computer, chat: chat) { action in
                                    close()
                                    // The popover leaves first: two presentations at once and the second is lost.
                                    Task {
                                        try? await Task.sleep(for: .milliseconds(450))
                                        switch action {
                                        case .camera: openCamera()
                                        case .photos: pickingPhotos = true
                                        case .files: importing = true
                                        case .notes: router.openNotes()
                                        case .saveNote:
                                            await hub.notes.saveFromComposer(model, conversationID: chat?.id, computer: computer, hub: hub)
                                            withAnimation(.snappy) { noteSavedNotice = true }
                                            try? await Task.sleep(for: .seconds(1.8))
                                            withAnimation(.snappy) { noteSavedNotice = false }
                                        case .project: choosingProject = true
                                        }
                                    }
                                }
                            case .context:
                                if let display = contextDisplay {
                                    ContextUsagePanel(display: display, close: { panel = nil })
                                }
                            }
                        }
                        .presentationCompactAdaptation(.popover)
                    }
                    .transition(.blurReplace)
                    .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { cardFrame = $0 }
                    .opacity(choosingEffort ? 0 : 1)
                    .blur(radius: choosingEffort ? 12 : 0)
                    .scaleEffect(choosingEffort ? 0.96 : 1)
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 6)
        .padding(.bottom, 8)
        .animation(.spring(response: 0.34, dampingFraction: 0.86), value: expanded)
        .animation(.spring(response: 0.34, dampingFraction: 0.86), value: panel)
        .animation(EffortOverlayController.spring, value: choosingEffort)
        .animation(.snappy, value: model.attachments.count)
        .animation(.spring(response: 0.34, dampingFraction: 0.86), value: listening)
        .sensoryFeedback(.impact(weight: .light), trigger: recorder.phase)
        .sensoryFeedback(.impact(weight: .medium), trigger: sent)
        .photosPicker(isPresented: $pickingPhotos, selection: $photos, maxSelectionCount: 10, matching: .images)
        .onChange(of: photos) { _, items in
            guard !items.isEmpty else { return }
            Task { await load(items) }
        }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            if case .success(let urls) = result { load(urls) }
        }
        .fullScreenCover(isPresented: $takingPhoto) {
            CameraPicker { image in
                if let data = image.jpegData(compressionQuality: 0.88) {
                    model.attach(data, name: "Foto \(model.attachments.count + 1).jpg", mimeType: "image/jpeg", on: computer)
                }
            }
            .ignoresSafeArea()
        }
        .sheet(isPresented: $choosingProject) {
            ProjectPickerSheet(model: model, computer: computer)
        }
        // An answer to a message: the keyboard comes up for it.
        .onChange(of: model.replyTo) { _, target in if target != nil { focused = true } }
        // Leaving the composer while it listens throws the recording away.
        .onDisappear {
            recorder.cancel()
            if choosingEffort { EffortOverlayController.shared.close() }
        }
        .onAppear {
            if chat == nil, autoFocus { focused = true }
            // For screenshots and UI checks: `-ui.draft "…" -ui.composer plus|effort|effortKeyboard|models|focus` (arguments only, never stored).
            let defaults = UserDefaults.standard
            if let draft = defaults.string(forKey: "ui.draft"), model.text.isEmpty { model.text = draft }
            switch defaults.string(forKey: "ui.composer") {
            case "plus": panel = .plus
            case "context": if showsContextRing { panel = .context }
            case "effort": openEffortSoon(after: 0.9)
            case "models": openEffortSoon(after: 0.9, models: true)
            case "effortKeyboard":
                focused = true
                openEffortSoon(after: 1.6)
            case "focus": focused = true
            default: break
            }
        }
    }

    // MARK: The card

    private var card: some View {
        VStack(alignment: .leading, spacing: 0) {
            if expanded, !model.attachments.isEmpty {
                attachmentStrip
                    .padding(.top, 12)
            }
            HStack(alignment: .center, spacing: 0) {
                if !expanded {
                    plusButton.matchedGeometryEffect(id: "plus", in: morph)
                    if let provider = activeProvider {
                        collapsedProviderButton(provider: provider.provider, model: provider.model)
                    }
                }
                let prompt = model.replyTo != nil ? "Rispondi" : placeholder ?? (chat == nil ? "Chiedi qualcosa…" : running ? "Scrivi: partirà alla fine del turno" : "Scrivi un messaggio")
                TextField(prompt, text: $model.text, prompt: Text(prompt).foregroundStyle(Color.inkSecondary), axis: .vertical)
                    .font(.system(size: 17))
                    .lineLimit(1...6)
                    .multilineTextAlignment(expanded || activeProvider != nil ? .leading : .center)
                    .focused($focused)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, expanded ? 18 : 4)
                    .padding(.top, expanded ? 15 : 0)
                    .padding(.bottom, expanded ? 6 : 0)
                if !expanded {
                    actions.padding(.trailing, 6)
                }
            }
            .frame(minHeight: expanded ? nil : 52)
            if expanded {
                ComposerActionsLayout {
                    HStack(spacing: 0) {
                        plusButton.matchedGeometryEffect(id: "plus", in: morph)
                        modelButton.layoutPriority(1)
                        Spacer(minLength: 4)
                        if let projectLabel {
                            projectChip(projectLabel)
                        } else if showsProjectChip && alwaysShowsProjectChip && chat == nil {
                            emptyProjectChip
                        }
                        if choosesMac {
                            macChip(named: !macChipIconOnly).fixedSize().layoutPriority(2)
                        }
                    }
                    actions
                }
                .padding(.leading, 2)
                .padding(.trailing, 8)
                .padding(.bottom, 6)
            }
        }
        .contentShape(.rect)
        .onTapGesture { focused = true }
        .glassEffect(.regular.interactive(), in: .rect(cornerRadius: expanded ? 24 : 26))
    }

    private var plusButton: some View {
        Button {
            panel = panel == .plus ? nil : .plus
        } label: {
            Image(systemName: "plus")
                .font(.system(size: 21, weight: .regular))
                .foregroundStyle(Color.ink)
                .rotationEffect(.degrees(panel == .plus ? 45 : 0))
                .frame(width: 40, height: 44)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(panel == .plus ? "Chiudi" : "Allega e opzioni")
    }

    /// The active provider mark beside `+` when collapsed, so the provider is always visible at a glance
    /// and a single tap opens the model/effort picker.
    private func collapsedProviderButton(provider: ProviderID, model modelID: String) -> some View {
        Button(action: openEffort) {
            ProviderMark(provider: provider, model: modelID, size: 15)
                .foregroundStyle(Color.ink)
                .matchedGeometryEffect(id: "providerMark", in: morph)
                .frame(width: 28, height: 44)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(summary.map { "Modello \($0.model)" } ?? "Provider \(provider.label)")
        .accessibilityHint("Cambia modello o impegno")
    }

    /// Whose model, which one, at what effort: «Opus 5.5 Alto». It opens the effort slider, or the
    /// models when this one takes a single effort.
    private var modelButton: some View {
        Button(action: openEffort) {
            HStack(spacing: 6) {
                if let selection = model.selection, let summary {
                    ProviderMark(provider: selection.provider, model: selection.model, size: 15)
                        .foregroundStyle(Color.ink)
                        .matchedGeometryEffect(id: "providerMark", in: morph)
                    Text(summary.model)
                        .font(.system(size: 15, weight: .medium))
                        .foregroundStyle(Color.ink)
                    if let effort = summary.effort {
                        Text(effort)
                            .font(.system(size: 15))
                            .foregroundStyle(Color.inkSecondary)
                            .contentTransition(.opacity)
                    }
                } else {
                    Image(systemName: "cpu").font(.system(size: 13))
                    Text(computer.catalog == nil ? "Modelli…" : "Modello").font(.system(size: 15, weight: .medium))
                }
            }
            .lineLimit(1)
            .padding(.horizontal, 6)
            .frame(height: 44)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(summary.map { "\($0.provider.label), \($0.model)\($0.effort.map { ", \($0)" } ?? "")" } ?? "Modello")
        .accessibilityHint("Cambia impegno, modello o Mac")
    }

    /// Where a new chat starts: on Home, icon-only right before mic/send; a touch switches Mac or opens Computer settings.
    private func macChip(named: Bool) -> some View {
        let status = DeviceStatus(link: computer.link, reach: computer.reach)
        return Menu {
            ForEach(hub.computers) { other in
                Button {
                    hub.preferredComputerID = other.id
                    model.retarget(to: other)
                } label: {
                    Label(other.isOnline ? other.name : "\(other.name) · non collegato", systemImage: other.id == computer.id ? "checkmark" : other.symbol)
                }
            }
            Divider()
            Button { router.showingComputers = true } label: {
                Label("Computer e connessione", systemImage: "macbook.and.iphone")
            }
        } label: {
            HStack(spacing: 4) {
                Image(systemName: computer.symbol)
                    .font(.system(size: named ? 11 : 15, weight: .regular))
                    .overlay(alignment: .topTrailing) {
                        if !named, status != .online {
                            Circle()
                                .fill(status.color)
                                .frame(width: 6, height: 6)
                                .offset(x: 4, y: -3)
                        }
                    }
                if named { Text(computer.name).font(.system(size: 12)) }
            }
            .foregroundStyle(Color.inkSecondary)
            .lineLimit(1)
            .padding(.horizontal, named ? 8 : 6)
            .frame(minWidth: named ? nil : 34)
            .frame(height: 44)
            .contentShape(.rect)
        }
        .accessibilityLabel("Nuova chat su \(computer.name)")
        .accessibilityHint("Cambia Mac o apre Computer e connessione")
    }

    /// One-tap project picker shown in new-chat composers before a project is selected.
    private var emptyProjectChip: some View {
        Button {
            choosingProject = true
        } label: {
            HStack(spacing: 4) {
                Image(systemName: "folder.badge.plus").font(.system(size: 13))
                Text("Progetto").font(.system(size: 13.5)).lineLimit(1)
            }
            .foregroundStyle(Color.inkSecondary)
            .padding(.horizontal, 8)
            .frame(height: 44)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Scegli progetto")
        .accessibilityHint("Seleziona la cartella di progetto per questa chat")
    }

    /// A new chat's project, by its folder's name: a touch changes it or takes it away.
    private func projectChip(_ name: String) -> some View {
        Menu {
            Button { choosingProject = true } label: { Label("Cambia progetto…", systemImage: "folder") }
            Button(role: .destructive) { model.cwd = nil } label: { Label("Nessun progetto", systemImage: "xmark") }
        } label: {
            HStack(spacing: 5) {
                Image(systemName: "folder").font(.system(size: 13))
                Text(name).font(.system(size: 14)).lineLimit(1).truncationMode(.middle)
            }
            .foregroundStyle(Color.inkSecondary)
            .padding(.horizontal, 8)
            .frame(height: 44)
            .contentShape(.rect)
        }
        .accessibilityLabel("Progetto \(name)")
        .accessibilityHint("Cambia o toglie il progetto")
    }

    private var actions: some View {
        HStack(spacing: 0) {
            if let display = contextDisplay {
                ContextRingButton(display: display, showsPercentLabel: false, action: toggleContextPanel)
                    .matchedGeometryEffect(id: "contextRing", in: morph)
            }
            ForEach(ComposerActions.voice(for: chat), id: \.self) { action in
                Button {
                    switch action {
                    case .dictate: startDictation()
                    case .call: confirmCall = true
                    }
                } label: {
                    Image(systemName: action.symbol)
                        .font(.system(size: 19, weight: action == .call ? .medium : .regular))
                        .frame(width: 44, height: 44)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(action.label)
                .accessibilityHint(action == .dictate ? "\(computer.name) trascrive la voce nella bozza" : "Audio diretto a Grok. La bozza resta intatta.")
                .disabled(computer.client == nil || calls.current != nil ||
                          (action == .call && (calls.busy || !computer.isOnline || model.sending || (chat == nil && model.uploading))))
            }
            turnButtons
        }
        .fixedSize()
        .confirmationDialog("Chiamata vocale con Grok", isPresented: $confirmCall, titleVisibility: .visible) {
            if calls.restriction(on: computer) == nil {
                Button(chat == nil ? "Crea chat e chiama con Grok" : "Chiama con Grok") {
                    focused = false
                    calls.startGrok(on: computer, chatID: chat?.id, draft: chat == nil ? model : nil, created: onSent)
                }
            }
            Button("Detta nella bozza", action: startDictation)
            Button("Annulla", role: .cancel) {}
        } message: {
            if let reason = calls.restriction(on: computer) {
                Text(reason)
            } else {
                Text("Su iPhone le chiamate dirette usano Grok, anche se hai scelto Codex sul Mac. L’audio va a xAI con l’account configurato su \(computer.name). La scelta vale solo per questa chiamata.")
            }
        }
    }

    @ViewBuilder private var turnButtons: some View {
        if running {
            Button {
                Task { await model.stop(in: hub) }
                sent += 1
            } label: {
                Image(systemName: "stop.fill")
                    .font(.system(size: 12, weight: .bold))
                    .foregroundStyle(Color.onInkFill)
                    .frame(width: 34, height: 34)
                    .background(Color.inkFill, in: .circle)
                    .frame(width: 44, height: 44).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Ferma il turno")
        }
        if hasDraft {
            Button(action: send) {
                Group {
                    if model.sending || model.uploading {
                        ProgressView().tint(.white)
                    } else {
                        Image(systemName: "arrow.up").font(.system(size: 15, weight: .bold))
                    }
                }
                .foregroundStyle(model.canSend ? Color.white : Color.inkTertiary)
                .frame(width: 34, height: 34)
                .background(model.canSend ? Color.sendFill : Color.tileRaised, in: .circle)
                // A turn runs: this message waits behind it.
                .overlay(alignment: .topTrailing) {
                    if running {
                        Image(systemName: "clock.fill")
                            .font(.system(size: 11))
                            .foregroundStyle(Color.ink, Color.canvas)
                            .offset(x: 4, y: -4)
                    }
                }
                .frame(width: 44, height: 44).contentShape(.rect)
                .animation(.snappy, value: model.canSend)
            }
            .buttonStyle(.plain)
            .disabled(!model.canSend)
            .accessibilityLabel(running ? "Metti in coda" : "Invia")
        }
    }

    private var attachmentStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(model.attachments) { file in
                    ZStack(alignment: .topTrailing) {
                        Group {
                            if file.isImage, let image = UIImage(data: file.data)?.preparingThumbnail(of: CGSize(width: 168, height: 168)) {
                                Image(uiImage: image).resizable().scaledToFill().frame(width: 56, height: 56)
                            } else {
                                VStack(spacing: 3) {
                                    Image(systemName: "doc").font(.system(size: 17))
                                    Text(file.name).font(.system(size: 9)).lineLimit(1).padding(.horizontal, 4)
                                }
                                .foregroundStyle(Color.inkSecondary)
                                .frame(width: 72, height: 56)
                                .background(Color.tileRaised)
                            }
                        }
                        .clipShape(.rect(cornerRadius: 12, style: .continuous))
                        .overlay {
                            switch file.state {
                            case .uploading: ProgressView().controlSize(.small).tint(.white).frame(maxWidth: .infinity, maxHeight: .infinity).background(.black.opacity(0.35), in: .rect(cornerRadius: 12, style: .continuous))
                            case .failed: Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.white, .red)
                            case .ready: EmptyView()
                            }
                        }
                        Button { model.remove(file.id) } label: {
                            Image(systemName: "xmark.circle.fill")
                                .font(.system(size: 17))
                                .foregroundStyle(Color.onInkFill, Color.inkFill)
                        }
                        .buttonStyle(.plain)
                        .offset(x: 5, y: -5)
                        .accessibilityLabel("Togli \(file.name)")
                    }
                }
            }
            .padding(.horizontal, 14)
            .padding(.top, 5)
        }
    }

    // MARK: The effort overlay

    /// The effort and the models, over the page and the keyboard: nothing is dismissed, nothing
    /// jumps; the keyboard, when it is up, stays up under the blur.
    private func openEffort() {
        panel = nil
        EffortOverlayController.shared.open(model: model, chat: chat, composerFrame: cardFrame, adjustable: scale.isAdjustable, hub: hub, router: router)
    }

    private func openEffortSoon(after seconds: Double, models: Bool = false) {
        Task {
            try? await Task.sleep(for: .seconds(seconds))
            guard model.selection != nil else { return }
            openEffort()
            if models {
                try? await Task.sleep(for: .seconds(0.5))
                if !EffortOverlayController.shared.state.showsModels { EffortOverlayController.shared.toggleModels() }
            }
        }
    }

    private func toggleContextPanel() {
        let opening = panel != .context
        panel = opening ? .context : nil
        if opening, let chat, computer.kind != .preview, let client = computer.client {
            Task { try? await client.contextRefresh(conversationID: chat.id) }
        }
    }

    private func close() {
        panel = nil
    }

    // MARK: Dictation

    private func startDictation() {
        focused = false
        panel = nil
        Task {
            do {
                try await recorder.start()
                recorder.onLimit = { stopDictation() }
                model.prepareDictation(in: hub)
            } catch is CancellationError {
                return
            } catch {
                model.error = error.localizedDescription
            }
        }
    }

    private func stopDictation() {
        guard let wav = recorder.stop() else { return }
        let cwd = chat?.cwd ?? model.cwd
        dictation = Task { await model.dictate(wav, cwd: cwd, in: hub) }
    }

    private func cancelDictation() {
        if model.transcribing {
            dictation?.cancel()
            dictation = nil
        } else {
            recorder.cancel()
        }
    }

    // MARK: Actions

    private func send() {
        sent += 1
        Task {
            if let ref = await model.send(in: hub) { onSent(ref) }
        }
    }

    private func openCamera() {
        if UIImagePickerController.isSourceTypeAvailable(.camera) {
            takingPhoto = true
        } else {
            model.error = "La fotocamera non è disponibile su questo dispositivo."
        }
    }

    private func load(_ items: [PhotosPickerItem]) async {
        for (index, item) in items.enumerated() {
            guard let data = try? await item.loadTransferable(type: Data.self) else { continue }
            let type = item.supportedContentTypes.first
            let readable: Set<String> = ["public.jpeg", "public.png", "com.compuserve.gif", "org.webmproject.webp"]
            if let type, readable.contains(type.identifier) {
                model.attach(data, name: "Foto \(index + 1).\(type.preferredFilenameExtension ?? "jpg")", mimeType: type.preferredMIMEType ?? "image/jpeg", on: computer)
            } else if let jpeg = UIImage(data: data)?.jpegData(compressionQuality: 0.88) {
                // HEIC and the others: as JPEG, which every provider reads.
                model.attach(jpeg, name: "Foto \(index + 1).jpg", mimeType: "image/jpeg", on: computer)
            }
        }
        photos = []
    }

    private func load(_ urls: [URL]) {
        for url in urls {
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            guard let data = try? Data(contentsOf: url) else { continue }
            let mime = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
            model.attach(data, name: url.lastPathComponent, mimeType: mime, on: computer)
        }
    }
}

/// The camera, for a photo taken now.
struct CameraPicker: UIViewControllerRepresentable {
    var onImage: (UIImage) -> Void
    @Environment(\.dismiss) private var dismiss

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ controller: UIImagePickerController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(onImage: onImage) { dismiss() } }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let onImage: (UIImage) -> Void
        let done: () -> Void
        init(onImage: @escaping (UIImage) -> Void, done: @escaping () -> Void) {
            self.onImage = onImage
            self.done = done
        }

        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            if let image = info[.originalImage] as? UIImage { onImage(image) }
            done()
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { done() }
    }
}
