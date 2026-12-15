import SwiftUI

/// A page of Spazio, read natively and written to from the phone: its blocks drawn one by one
/// (headings, text, lists, checklists that tick on the Mac, quotes, code, tables, the callouts for
/// agents, photos, links to other pages), a bar at the bottom to add a note, and the page's own
/// actions. It follows the page live: an agent writing on the Mac is seen here as it writes.
struct PageReaderScreen: View {
    let ref: PageRef
    @Environment(ComputerHub.self) private var hub
    @Environment(AppRouter.self) private var router
    @Environment(\.dismiss) private var dismiss
    @State private var page: SpazioPage?
    @State private var gone = false
    @State private var loadError: String?
    @State private var actionError: String?
    @State private var pending = 0
    @State private var draft = ""
    @State private var addKind: SpazioBlockType = .text
    @State private var adding = false
    @State private var editing: SpazioBlock?
    @State private var renaming = false
    @State private var newTitle = ""
    @State private var confirmingTrash = false
    @State private var lightbox: MediaSelection?
    @State private var ticked = 0
    @State private var added = 0
    /// The page's own title has scrolled away: the bar shows it.
    @State private var titleInBar = false
    @FocusState private var writing: Bool

    private var computer: Computer? { hub.computer(ref.computerID) }
    private var tint: Color { Color.named(page?.color) ?? .accentColor }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                if let page {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        header(page)
                        ForEach(SpazioDocument.rows(page.blocks)) { row in
                            SpazioBlockView(row: row, computer: computer, tint: tint, actions: actions)
                                .padding(.top, row.startsGroup ? 12 : 5)
                                .contextMenu { blockMenu(row.block) }
                                .id(row.id)
                        }
                        if page.blocks.isEmpty {
                            Text("Pagina vuota. Scrivi la prima nota qui sotto.")
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                                .padding(.top, 16)
                        }
                        Color.clear.frame(height: 28).id("page-end")
                    }
                    .padding(.horizontal, 18)
                    .padding(.top, 4)
                    .tint(tint)
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .onScrollGeometryChange(for: Bool.self) { geometry in
                geometry.contentOffset.y + geometry.contentInsets.top > 84
            } action: { _, past in
                withAnimation(.easeInOut(duration: 0.18)) { titleInBar = past }
            }
            .onChange(of: added) {
                withAnimation(.snappy) { proxy.scrollTo("page-end", anchor: .bottom) }
            }
        }
        .background(Color.canvas)
        .overlay { stateOverlay }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if page != nil, !gone { quickNote.background(Color.canvas) }
        }
        .navigationBarTitleDisplayMode(.inline)
        .hidesBottomDock()
        .toolbar { toolbar }
        .task(id: ref) { await load() }
        .onChange(of: computer?.pageRevisions[ref.pageID]) { _, revision in
            guard let revision else { return }
            if revision < 0 {
                gone = true
            } else if pending == 0, revision > (page?.revision ?? -1) {
                Task { await load() }
            }
        }
        .onChange(of: computer?.isOnline) { _, online in
            if online == true, page == nil { Task { await load() } }
        }
        .sheet(item: $editing) { block in
            BlockEditorSheet(block: block) { text in apply(.update(id: block.id, text: text)) }
        }
        .fullScreenCover(item: $lightbox) { MediaLightbox(selection: $0) }
        .alert("Rinomina la pagina", isPresented: $renaming) {
            TextField("Titolo", text: $newTitle)
            Button("Annulla", role: .cancel) {}
            Button("Rinomina") { apply(.title(newTitle.trimmingCharacters(in: .whitespacesAndNewlines))) }
        }
        .confirmationDialog("Spostare la pagina nel Cestino?", isPresented: $confirmingTrash, titleVisibility: .visible) {
            Button("Sposta nel Cestino", role: .destructive) { trash() }
            Button("Annulla", role: .cancel) {}
        } message: {
            Text("Resta nel Cestino di Spazio su \(computer?.name ?? "quel Mac"), da dove si può ripristinare.")
        }
        .alert("Non è stato possibile", isPresented: Binding(get: { actionError != nil }, set: { if !$0 { actionError = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(actionError ?? "") }
        .sensoryFeedback(.selection, trigger: ticked)
        .sensoryFeedback(.success, trigger: added)
    }

    // MARK: Loading

    private func load() async {
        guard let computer else {
            loadError = "Il Mac di questa pagina non è più tra i tuoi."
            return
        }
        do {
            if let read = try await computer.page(ref.pageID) {
                if pending == 0 { page = read }
                gone = false
                loadError = nil
            } else {
                gone = true
            }
        } catch {
            if page == nil { loadError = error.localizedDescription }
        }
    }

    @ViewBuilder private var stateOverlay: some View {
        if gone {
            ContentUnavailableView("Pagina non più disponibile", systemImage: "trash", description: Text("È stata spostata nel Cestino o eliminata sul Mac."))
                .background(.background)
        } else if page == nil {
            if let loadError {
                ContentUnavailableView {
                    Label("Pagina non raggiungibile", systemImage: "wifi.exclamationmark")
                } description: {
                    Text(loadError)
                } actions: {
                    Button("Riprova") { Task { await load() } }.buttonStyle(.glass)
                }
            } else {
                ProgressView()
            }
        }
    }

    // MARK: Header

    private func header(_ page: SpazioPage) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            if page.color != nil {
                Capsule().fill(tint.gradient).frame(width: 44, height: 5)
            }
            Text(page.displayTitle)
                .font(.largeTitle.bold())
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    if let computer { MacBadge(name: computer.name, symbol: computer.symbol) }
                    if let project = page.projectName { TagChip(text: project, symbol: "folder") }
                    ForEach(page.tags, id: \.self) { TagChip(text: $0, symbol: "number", tint: tint) }
                    if page.pinned { TagChip(text: "Fissata", symbol: "pin.fill", tint: .orange) }
                }
            }
            HStack(spacing: 6) {
                Image(systemName: page.updatedByAgent ? "sparkles" : "person.fill").font(.caption2)
                Text("Aggiornata \(page.updatedAt.date.shortRelative)\(page.updatedByAgent ? " da un agente" : "")")
            }
            .font(.caption)
            .foregroundStyle(.secondary)
            let progress = page.todoProgress
            if progress.total > 0 {
                VStack(alignment: .leading, spacing: 5) {
                    ProgressView(value: Double(progress.done), total: Double(progress.total))
                        .tint(progress.done == progress.total ? .green : tint)
                    Text(progress.total == 1 ? (progress.done == 1 ? "Voce completata" : "Una voce da completare") : "\(progress.done) di \(progress.total) voci completate")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .contentTransition(.numericText())
                }
                .padding(.vertical, 8)
                .animation(.snappy, value: progress.done)
            }
        }
        .padding(.bottom, 4)
    }

    // MARK: Edits

    /// An op applied here at once, then on the Mac; the Mac's answer is the page from then on.
    private func apply(_ op: SpazioOp) {
        guard let computer, let before = page else { return }
        page = before.applying(op)
        pending += 1
        Task {
            do {
                let saved = try await computer.editPage(ref.pageID, ops: [op])
                pending -= 1
                if pending == 0 { page = saved }
            } catch {
                pending -= 1
                if pending == 0 { page = (try? await computer.page(ref.pageID)) ?? before }
                actionError = error.localizedDescription
            }
        }
    }

    private var actions: SpazioBlockActions {
        SpazioBlockActions(
            toggle: { block in
                ticked += 1
                apply(.update(id: block.id, checked: !block.checked))
            },
            openPage: { id in router.push(ArtifactRoute.page(PageRef(computerID: ref.computerID, pageID: id))) },
            run: { text in router.compose(on: ref.computerID, cwd: page?.project, text: text) },
            show: { images, start in
                guard let computer else { return }
                let items = images.map { image in
                    MediaItem(computerID: computer.id, computerName: computer.name, attachmentID: image.id, name: image.name ?? "Immagine", type: "image/png", size: 0,
                              width: image.width, height: image.height, createdAt: page?.updatedAt ?? 0, source: .chat(conversationID: "", title: page?.displayTitle ?? "Pagina"), byAgent: false)
                }
                lightbox = MediaSelection(items: items, start: "\(computer.id)/\(start)", origin: page?.displayTitle)
            },
            title: { id in computer?.pageTitle(id) }
        )
    }

    @ViewBuilder private func blockMenu(_ block: SpazioBlock) -> some View {
        let editable = ![SpazioBlockType.divider, .table, .image, .file, .subpage, .link].contains(block.type)
        if !block.text.isEmpty {
            Button { UIPasteboard.general.string = block.text } label: { Label("Copia il testo", systemImage: "doc.on.doc") }
        }
        if editable {
            Button { editing = block } label: { Label("Modifica", systemImage: "pencil") }
            Menu {
                ForEach(QuickKind.allCases) { kind in
                    Button { apply(.update(id: block.id, type: kind.type)) } label: { Label(kind.label, systemImage: kind.symbol) }
                        .disabled(kind.type == block.type)
                }
            } label: { Label("Trasforma in", systemImage: "arrow.triangle.2.circlepath") }
        }
        Divider()
        Button(role: .destructive) { apply(.delete(id: block.id)) } label: { Label("Elimina il blocco", systemImage: "trash") }
    }

    private func trash() {
        guard let computer else { return }
        Task {
            do {
                try await computer.trashPage(ref.pageID)
                dismiss()
            } catch {
                actionError = error.localizedDescription
            }
        }
    }

    // MARK: The quick note

    private var quickNote: some View {
        GlassEffectContainer(spacing: 10) {
            HStack(alignment: .bottom, spacing: 10) {
                Menu {
                    Picker("Tipo", selection: $addKind) {
                        ForEach(QuickKind.allCases) { kind in
                            Label(kind.label, systemImage: kind.symbol).tag(kind.type)
                        }
                    }
                } label: {
                    Image(systemName: QuickKind.of(addKind).symbol)
                        .font(.body.weight(.medium))
                        .frame(width: 40, height: 40)
                        .contentTransition(.symbolEffect(.replace))
                }
                .glassEffect(.regular.interactive(), in: .circle)
                .accessibilityLabel("Tipo di blocco: \(QuickKind.of(addKind).label)")
                TextField(QuickKind.of(addKind).prompt, text: $draft, axis: .vertical)
                    .lineLimit(1...6)
                    .focused($writing)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 22))
                Button(action: add) {
                    Group {
                        if adding { ProgressView().tint(.white) } else { Image(systemName: "arrow.up").font(.body.weight(.bold)) }
                    }
                    .frame(width: 40, height: 40)
                }
                .buttonStyle(.glassProminent)
                .buttonBorderShape(.circle)
                .disabled(adding || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || computer?.isOnline != true)
                .accessibilityLabel("Aggiungi alla pagina")
            }
        }
        .padding(.horizontal, 14)
        .padding(.top, 6)
        .padding(.bottom, 8)
    }

    /// What was written, as blocks at the end of the page. A plain note is read as Markdown, so a
    /// line that starts with `- [ ]` is a checklist item and `# ` a heading; another kind makes one
    /// block of that kind per line.
    private func add() {
        guard let computer else { return }
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        let blocks = QuickKind.blocks(text, kind: addKind)
        guard !blocks.isEmpty else { return }
        adding = true
        Task {
            do {
                let saved = try await computer.editPage(ref.pageID, ops: [.insert(after: SpazioOp.end, blocks: blocks)])
                if pending == 0 { page = saved }
                draft = ""
                added += 1
            } catch {
                actionError = error.localizedDescription
            }
            adding = false
        }
    }

    // MARK: Toolbar

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .principal) {
            Text(page?.displayTitle ?? "")
                .font(.headline)
                .lineLimit(1)
                .opacity(titleInBar ? 1 : 0)
                .accessibilityHidden(!titleInBar)
        }
        ToolbarItem(placement: .topBarTrailing) {
            Menu {
                if let page {
                    Button {
                        Task { try? await computer?.pinPage(page.id, pinned: !page.pinned); await load() }
                    } label: { Label(page.pinned ? "Togli dalle fissate" : "Fissa in alto", systemImage: page.pinned ? "pin.slash" : "pin") }
                    Button {
                        newTitle = page.title
                        renaming = true
                    } label: { Label("Rinomina", systemImage: "pencil") }
                    Menu {
                        Button { apply(.color(nil)) } label: { Label("Nessuno", systemImage: page.color == nil ? "checkmark" : "circle.slash") }
                        ForEach(PageColor.all, id: \.name) { color in
                            Button { apply(.color(color.name)) } label: { Label(color.label, systemImage: page.color == color.name ? "checkmark.circle.fill" : "circle.fill") }
                                .tint(Color.named(color.name))
                        }
                    } label: { Label("Colore", systemImage: "paintpalette") }
                    Divider()
                    let markdown = "# \(page.displayTitle)\n\n" + SpazioDocument.markdown(page.blocks, titles: { computer?.pageTitle($0) })
                    Button { UIPasteboard.general.string = markdown } label: { Label("Copia come Markdown", systemImage: "doc.on.doc") }
                    ShareLink(item: markdown, subject: Text(page.displayTitle)) { Label("Condividi", systemImage: "square.and.arrow.up") }
                    if let chat = page.conversationID, let conversation = computer?.conversation(chat) {
                        Button { router.open(ChatRef(computerID: ref.computerID, conversationID: chat), bot: conversation.isBotLike) } label: { Label("Apri la chat della pagina", systemImage: "bubble.left.and.text.bubble.right") }
                    }
                    Divider()
                    Button(role: .destructive) { confirmingTrash = true } label: { Label("Sposta nel Cestino", systemImage: "trash") }
                }
            } label: {
                Image(systemName: "ellipsis")
            }
            .disabled(page == nil)
        }
    }
}

/// The page colours, with their names as the person reads them.
enum PageColor {
    static let all: [(name: String, label: String)] = [
        ("brown", "Marrone"), ("red", "Rosso"), ("orange", "Arancione"), ("yellow", "Giallo"), ("green", "Verde"),
        ("cyan", "Ciano"), ("blue", "Blu"), ("violet", "Viola"), ("magenta", "Magenta"),
    ]
}

/// The kinds of block the quick note writes, and a block can be turned into.
enum QuickKind: String, CaseIterable, Identifiable {
    case text, todo, bullet, heading, highlight, quote
    var id: String { rawValue }

    var type: SpazioBlockType {
        switch self {
        case .text: .text
        case .todo: .todo
        case .bullet: .bullet
        case .heading: .h2
        case .highlight: .highlight
        case .quote: .quote
        }
    }

    var label: String {
        switch self {
        case .text: "Testo"
        case .todo: "Da fare"
        case .bullet: "Punto elenco"
        case .heading: "Titolo"
        case .highlight: "Evidenza"
        case .quote: "Citazione"
        }
    }

    var symbol: String {
        switch self {
        case .text: "text.alignleft"
        case .todo: "checklist"
        case .bullet: "list.bullet"
        case .heading: "textformat.size"
        case .highlight: "highlighter"
        case .quote: "quote.opening"
        }
    }

    var prompt: String {
        switch self {
        case .text: "Aggiungi una nota…"
        case .todo: "Cosa c'è da fare?"
        case .bullet: "Un punto per riga"
        case .heading: "Titolo della sezione"
        case .highlight: "Da mettere in evidenza"
        case .quote: "Una citazione"
        }
    }

    static func of(_ type: SpazioBlockType) -> QuickKind { allCases.first { $0.type == type } ?? .text }

    /// The blocks a quick note makes: Markdown for a plain note; one block per line for a list,
    /// a checklist or a title; one block in all for a callout or a quote.
    static func blocks(_ text: String, kind: SpazioBlockType) -> [SpazioBlockInput] {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return [] }
        switch kind {
        case .text:
            return SpazioDocument.blocks(fromMarkdown: trimmed)
        case .todo, .bullet, .h2:
            return trimmed.split(whereSeparator: \.isNewline).map { String($0).trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
                .map { SpazioBlockInput(type: kind, text: $0, checked: kind == .todo ? false : nil) }
        default:
            return [SpazioBlockInput(type: kind, text: trimmed)]
        }
    }
}

/// A block's text, edited whole.
struct BlockEditorSheet: View {
    var block: SpazioBlock
    var save: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            TextEditor(text: $text)
                .font(block.type == .code ? .system(.callout, design: .monospaced) : .body)
                .focused($focused)
                .scrollContentBackground(.hidden)
                .padding(.horizontal, 14)
                .navigationTitle("Modifica \(QuickKind.of(block.type).label.lowercased())")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Annulla") { dismiss() } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Salva") {
                            save(text)
                            dismiss()
                        }
                        .disabled(text == block.text)
                    }
                }
        }
        .presentationDetents([.medium, .large])
        .onAppear {
            text = block.text
            focused = true
        }
    }
}

/// A new page of Spazio, written on the phone: on which Mac, its title, its text as Markdown, and
/// the project it belongs to.
struct NewPageSheet: View {
    var computerID: String?
    var created: (PageRef) -> Void
    @Environment(ComputerHub.self) private var hub
    @Environment(\.dismiss) private var dismiss
    @State private var target: String?
    @State private var title = ""
    @State private var text = ""
    @State private var project: String?
    @State private var saving = false
    @State private var error: String?
    @FocusState private var field: Field?

    enum Field { case title, text }

    private var computer: Computer? { target.flatMap { hub.computer($0) } }
    private var blocks: [SpazioBlockInput] { SpazioDocument.blocks(fromMarkdown: text) }
    private var canSave: Bool { computer?.isOnline == true && !saving && !(title.trimmingCharacters(in: .whitespaces).isEmpty && blocks.isEmpty) }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if hub.computers.count > 1 {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("Su quale Mac").font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
                            ScrollView(.horizontal, showsIndicators: false) {
                                GlassEffectContainer(spacing: 8) {
                                    HStack(spacing: 8) {
                                        ForEach(hub.computers) { candidate in
                                            Button {
                                                withAnimation(.snappy) {
                                                    target = candidate.id
                                                    project = nil
                                                }
                                            } label: {
                                                HStack(spacing: 6) {
                                                    Image(systemName: candidate.symbol)
                                                    Text(candidate.name).font(.subheadline.weight(target == candidate.id ? .semibold : .regular))
                                                    LinkDot(link: candidate.link)
                                                }
                                                .padding(.horizontal, 14)
                                                .padding(.vertical, 9)
                                            }
                                            .buttonStyle(.plain)
                                            .glassEffect(target == candidate.id ? .regular.tint(.accentColor.opacity(0.3)).interactive() : .regular.interactive(), in: .capsule)
                                            .disabled(!candidate.isOnline)
                                        }
                                    }
                                }
                            }
                            .scrollClipDisabled()
                        }
                    }
                    VStack(alignment: .leading, spacing: 0) {
                        TextField("Titolo", text: $title, axis: .vertical)
                            .font(.title2.bold())
                            .focused($field, equals: .title)
                            .submitLabel(.next)
                            .onSubmit { field = .text }
                            .padding(.horizontal, 16)
                            .padding(.top, 14)
                            .padding(.bottom, 8)
                        Divider().padding(.horizontal, 16)
                        ZStack(alignment: .topLeading) {
                            if text.isEmpty {
                                Text("Scrivi qui. Il Markdown diventa blocchi:\n# Titolo\n- punto elenco\n- [ ] cosa da fare\n> citazione")
                                    .foregroundStyle(.tertiary)
                                    .padding(.horizontal, 5)
                                    .padding(.vertical, 8)
                                    .allowsHitTesting(false)
                            }
                            TextEditor(text: $text)
                                .focused($field, equals: .text)
                                .scrollContentBackground(.hidden)
                                .frame(minHeight: 220)
                        }
                        .padding(.horizontal, 11)
                        .padding(.bottom, 8)
                    }
                    .glassEffect(.regular, in: .rect(cornerRadius: 22))

                    HStack(spacing: 8) {
                        Menu {
                            Button { project = nil } label: { Label("Nessun progetto", systemImage: project == nil ? "checkmark" : "tray") }
                            ForEach(computer?.projectChoices ?? []) { choice in
                                Button { project = choice.cwd } label: { Label(choice.name, systemImage: project == choice.cwd ? "checkmark" : "folder") }
                            }
                        } label: {
                            GlassPill {
                                HStack(spacing: 5) {
                                    Image(systemName: project == nil ? "tray" : "folder")
                                    Text(project.map { ($0 as NSString).lastPathComponent } ?? "Nessun progetto")
                                    Image(systemName: "chevron.up.chevron.down").font(.caption2)
                                }
                            }
                        }
                        Spacer()
                        if !blocks.isEmpty {
                            Text(blocks.count == 1 ? "1 blocco" : "\(blocks.count) blocchi")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .contentTransition(.numericText())
                        }
                    }
                    if let error {
                        Label(error, systemImage: "exclamationmark.triangle.fill").font(.footnote).foregroundStyle(.red)
                    }
                }
                .padding(18)
            }
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle("Nuova pagina")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(role: .cancel) { dismiss() } label: { Image(systemName: "xmark") }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(action: save) {
                        if saving { ProgressView() } else { Text("Crea").fontWeight(.semibold) }
                    }
                    .disabled(!canSave)
                }
            }
        }
        .presentationDragIndicator(.visible)
        .onAppear {
            guard target == nil else { return }
            target = computerID.flatMap { hub.computer($0) }?.id ?? hub.defaultComputer?.id
            field = .title
        }
    }

    private func save() {
        guard let computer else { return }
        saving = true
        error = nil
        Task {
            do {
                let page = try await computer.createPage(title: title.trimmingCharacters(in: .whitespacesAndNewlines), blocks: blocks, project: project)
                dismiss()
                created(PageRef(computerID: computer.id, pageID: page.id))
            } catch {
                self.error = error.localizedDescription
            }
            saving = false
        }
    }
}
