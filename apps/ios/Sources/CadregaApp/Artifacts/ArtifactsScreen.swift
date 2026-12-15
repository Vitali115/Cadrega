import SwiftUI

/// Spazio, Immagini or Canvas, opened from the Hub: every connected Mac's pages, canvases and
/// widgets, or media, with the Mac pills and a search. A page opens in the native reader, a canvas
/// or a widget in the viewer, a picture in the lightbox.
struct ArtifactsScreen: View {
    @State private var filter: ArtifactFilter

    init(filter: ArtifactFilter) {
        _filter = State(initialValue: filter)
    }

    @Environment(ComputerHub.self) private var hub
    @Environment(AppRouter.self) private var router
    @State private var query = ""
    @State private var creating = false
    @State private var lightbox: MediaSelection?
    @State private var loadingMore = false

    private var title: String {
        switch filter {
        case .pages: "Spazio"
        case .media: "Immagini"
        case .canvas: "Canvas"
        case .all: "Artefatti"
        }
    }
    private var multiMac: Bool { hub.computers.count > 1 && router.artifactsComputerFilter == nil }
    private var loading: Bool { hub.computers.contains { $0.artifactsLoading } }
    private var scope: [Computer] { hub.computers.filter { router.artifactsComputerFilter == nil || $0.id == router.artifactsComputerFilter } }

    var body: some View {
        @Bindable var router = router
        content
            .background(Color.canvas)
            .navigationTitle(title)
            .toolbarTitleDisplayMode(.inlineLarge)
            .searchable(text: $query, prompt: filter == .media ? "Cerca nelle immagini" : filter == .canvas ? "Cerca canvas e widget" : "Cerca nelle pagine")
            .safeAreaBar(edge: .top) { header }
            .toolbar {
                if filter == .pages || filter == .all {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button { creating = true } label: { Image(systemName: "square.and.pencil").foregroundStyle(Color.ink) }
                            .disabled(hub.computers.isEmpty)
                            .accessibilityLabel("Nuova pagina")
                    }
                }
            }
            .task(id: hub.computers.filter(\.isOnline).map(\.id)) {
                WebWarmUp.start()
                await load()
            }
            .refreshable { await load(force: true) }
            .sheet(isPresented: $creating) {
                NewPageSheet(computerID: router.artifactsComputerFilter) { ref in
                    router.push(ArtifactRoute.page(ref))
                }
            }
            .fullScreenCover(item: $lightbox) { selection in
                MediaLightbox(selection: selection)
            }
    }

    private func load(force: Bool = false) async {
        await withTaskGroup(of: Void.self) { group in
            for computer in hub.computers where computer.isOnline {
                group.addTask { await computer.loadArtifacts(force: force) }
            }
        }
    }

    // MARK: Header

    @ViewBuilder private var header: some View {
        @Bindable var router = router
        if hub.computers.count > 1 {
            MacFilterRow(selection: $router.artifactsComputerFilter)
                .padding(.bottom, 8)
        }
    }

    // MARK: Content

    @ViewBuilder private var content: some View {
        let view = ArtifactLists.view(hub.computers.map(\.artifactSource), filter: filter, on: router.artifactsComputerFilter, query: query)
        if hub.computers.isEmpty {
            EmptyComputersView()
        } else {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 14) {
                    switch filter {
                    case .all: everything(view)
                    case .pages: pages(view.pages)
                    case .canvas: boards(view.boards)
                    case .media: media(view.media, all: view.media)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 4)
                .padding(.bottom, 96)
            }
            .overlay { if view.isEmpty { empty } }
        }
    }

    @ViewBuilder private var empty: some View {
        if !query.isEmpty {
            ContentUnavailableView.search(text: query)
        } else if loading {
            VStack(spacing: 10) {
                ProgressView()
                Text("Leggo gli artefatti dei tuoi Mac…").font(.subheadline).foregroundStyle(.secondary)
            }
        } else if scope.allSatisfy({ !$0.isOnline }) {
            ContentUnavailableView("Mac non collegati", systemImage: "wifi.slash", description: Text("Pagine, canvas e media compaiono quando un Mac è raggiungibile."))
        } else {
            switch filter {
            case .all: ContentUnavailableView("Ancora niente", systemImage: "square.stack.3d.up", description: Text("Le pagine di Spazio, i canvas e le immagini dei tuoi Mac compaiono qui."))
            case .pages:
                ContentUnavailableView {
                    Label("Nessuna pagina", systemImage: "doc.text")
                } description: {
                    Text("Scrivi una pagina di Spazio dal telefono, o chiedila a un agente.")
                } actions: {
                    Button("Nuova pagina") { creating = true }.buttonStyle(.glassProminent)
                }
            case .canvas: ContentUnavailableView("Nessun canvas", systemImage: "rectangle.3.group", description: Text("I canvas e i widget che gli agenti mostrano nelle chat compaiono qui."))
            case .media: ContentUnavailableView("Nessun media", systemImage: "photo.on.rectangle", description: Text("Le immagini delle chat e quelle generate in Immagini compaiono qui."))
            }
        }
    }

    /// «Tutti»: the first of each kind, each with the way to all of it; a search shows every match.
    @ViewBuilder private func everything(_ view: ArtifactsView) -> some View {
        let searching = !query.isEmpty
        if !view.pages.isEmpty {
            SectionHeader(title: "Pagine", symbol: "doc.text", count: view.pages.count, action: view.pages.count > 3 && !searching ? { show(.pages) } : nil)
            pages(searching ? view.pages : Array(view.pages.prefix(3)))
        }
        if !view.boards.isEmpty {
            SectionHeader(title: "Canvas e widget", symbol: "rectangle.3.group", count: view.boards.count, action: view.boards.count > 4 && !searching ? { show(.canvas) } : nil)
            boards(searching ? view.boards : Array(view.boards.prefix(4)))
        }
        if !view.media.isEmpty {
            SectionHeader(title: "Media", symbol: "photo.on.rectangle", count: view.media.count, action: view.media.count > 6 && !searching ? { show(.media) } : nil)
            media(searching ? view.media : Array(view.media.prefix(6)), all: view.media)
        }
    }

    private func show(_ filter: ArtifactFilter) {
        withAnimation(.spring(response: 0.32, dampingFraction: 0.82)) { self.filter = filter }
    }

    @ViewBuilder private func pages(_ entries: [PageEntry]) -> some View {
        ForEach(entries) { entry in
            NavigationLink(value: ArtifactRoute.page(entry.ref)) {
                PageCard(entry: entry, symbol: hub.computer(entry.computerID)?.symbol ?? "desktopcomputer", showMac: multiMac)
            }
            .buttonStyle(.plain)
            .contextMenu {
                Button {
                    Task { try? await hub.computer(entry.computerID)?.pinPage(entry.page.id, pinned: !entry.page.pinned) }
                } label: { Label(entry.page.pinned ? "Togli dalle fissate" : "Fissa in alto", systemImage: entry.page.pinned ? "pin.slash" : "pin") }
            }
        }
    }

    private func boards(_ entries: [BoardEntry]) -> some View {
        LazyVGrid(columns: [GridItem(.flexible(), spacing: HubTileView.gap), GridItem(.flexible(), spacing: HubTileView.gap)], spacing: HubTileView.gap) {
            ForEach(entries) { entry in
                NavigationLink(value: route(entry)) {
                    BoardCard(entry: entry, computer: hub.computer(entry.computerID), showMac: multiMac)
                }
                .buttonStyle(.plain)
            }
        }
    }

    private func route(_ entry: BoardEntry) -> ArtifactRoute {
        switch entry.content {
        case .canvas(let canvas): .canvas(computerID: entry.computerID, canvasID: canvas.id, title: canvas.displayTitle)
        case .widget(let widget): .widget(computerID: entry.computerID, widget: widget)
        }
    }

    @ViewBuilder private func media(_ items: [MediaItem], all: [MediaItem]) -> some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 3), count: 3), spacing: 3) {
            ForEach(items) { item in
                Button {
                    lightbox = MediaSelection(items: all, start: item.id)
                } label: {
                    MediaTile(item: item, computer: hub.computer(item.computerID), showMac: multiMac)
                }
                .buttonStyle(.plain)
            }
        }
        .clipShape(.rect(cornerRadius: HubTileView.corner, style: .continuous))
        if filter == .media, query.isEmpty, scope.contains(where: \.mediaHasMoreChats) {
            Button {
                loadingMore = true
                Task {
                    for computer in scope where computer.mediaHasMoreChats { await computer.loadMoreMedia() }
                    loadingMore = false
                }
            } label: {
                HStack(spacing: 8) {
                    if loadingMore { ProgressView().controlSize(.small) }
                    Text(loadingMore ? "Leggo altre chat…" : "Cerca nelle chat meno recenti")
                }
                .font(.subheadline.weight(.medium))
                .frame(maxWidth: .infinity)
                .padding(.vertical, 6)
            }
            .buttonStyle(.glass)
            .disabled(loadingMore)
            .padding(.top, 6)
        }
    }
}

/// A page's card: its colour on its edge, its title, its opening lines, and where it belongs.
struct PageCard: View {
    var entry: PageEntry
    var symbol: String
    var showMac: Bool

    private var page: SpazioPageSummary { entry.page }
    private var tint: Color { Color.named(page.color) ?? .accentColor }

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: page.parentID == nil ? "doc.text.fill" : "doc.on.doc.fill")
                .font(.system(size: 17, weight: .semibold))
                .foregroundStyle(tint)
                .frame(width: 38, height: 38)
                .background(tint.opacity(0.16), in: RoundedRectangle(cornerRadius: 11, style: .continuous))
            VStack(alignment: .leading, spacing: 5) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(page.displayTitle)
                        .font(.headline)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                    Spacer(minLength: 6)
                    if page.pinned { Image(systemName: "pin.fill").font(.caption2).foregroundStyle(.orange) }
                    Text(page.updatedAt.date.shortRelative)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                if !page.previewText.isEmpty {
                    Text(Inline.attributed(page.previewText))
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                }
                ViewThatFits(in: .horizontal) {
                    meta(tags: 3)
                    meta(tags: 1)
                    meta(tags: 0)
                }
                .padding(.top, 2)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(alignment: .leading) {
            if page.color != nil {
                Capsule().fill(tint).frame(width: 4).padding(.vertical, 16).padding(.leading, 4)
            }
        }
        .contentShape(.rect(cornerRadius: 22))
        .overlay(alignment: .bottom) {
            Rectangle().fill(Color.hairline).frame(height: 1).padding(.leading, 64)
        }
        .accessibilityElement(children: .combine)
    }

    private func meta(tags shown: Int) -> some View {
        HStack(spacing: 5) {
            if let project = page.projectName { TagChip(text: project, symbol: "folder") }
            ForEach(page.tags.prefix(shown), id: \.self) { TagChip(text: $0, symbol: "number", tint: tint) }
            if page.updatedByAgent { TagChip(text: "Agente", symbol: "sparkles") }
            Spacer(minLength: 4)
            if showMac { MacBadge(name: entry.computerName, symbol: symbol) }
        }
    }
}

/// A canvas' or a widget's card: its still when the Mac has one, its title, and what it is.
struct BoardCard: View {
    var entry: BoardEntry
    var computer: Computer?
    var showMac: Bool
    @Environment(\.colorScheme) private var scheme
    @State private var preview: CoreFile?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            // The picture never sizes the card: it fills a frame the column decides.
            Color.clear
                .aspectRatio(16.0 / 10.0, contentMode: .fit)
                .overlay { poster }
                .clipped()
            VStack(alignment: .leading, spacing: 4) {
                Text(entry.title)
                    .font(.subheadline.weight(.semibold))
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, minHeight: 36, alignment: .topLeading)
                Text(entry.detail)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                HStack(spacing: 4) {
                    TagChip(text: entry.isWidget ? "Widget" : "Canvas", symbol: entry.isWidget ? "sparkles.rectangle.stack" : "rectangle.3.group", tint: entry.isWidget ? .purple : .accentColor)
                    Spacer(minLength: 2)
                    if showMac, let computer {
                        Image(systemName: computer.symbol).font(.caption2).foregroundStyle(.secondary).accessibilityLabel(computer.name)
                    } else {
                        Text(entry.updatedAt.date.shortRelative).font(.caption2).foregroundStyle(.tertiary).lineLimit(1)
                    }
                }
                .padding(.top, 2)
            }
            .padding(10)
        }
        .clipShape(.rect(cornerRadius: HubTileView.corner, style: .continuous))
        .contentShape(.rect(cornerRadius: HubTileView.corner, style: .continuous))
        .background(Color.tile, in: .rect(cornerRadius: HubTileView.corner, style: .continuous))
        .task(id: entry.id) { await findPreview() }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var poster: some View {
        switch entry.content {
        case .widget(let widget):
            if let file = widget.visual.poster(dark: scheme == .dark) {
                RemoteImage(computer: computer, file: .widgetPoster(file), maxPixel: 640, placeholder: "sparkles.rectangle.stack")
            } else {
                placeholder("sparkles.rectangle.stack", .purple)
            }
        case .canvas:
            if let preview {
                RemoteImage(computer: computer, file: preview, maxPixel: 640, placeholder: "rectangle.3.group")
            } else {
                placeholder("rectangle.3.group", .accentColor)
            }
        }
    }

    private func placeholder(_ symbol: String, _ tint: Color) -> some View {
        ZStack {
            LinearGradient(colors: [tint.opacity(0.28), tint.opacity(0.08)], startPoint: .topLeading, endPoint: .bottomTrailing)
            Image(systemName: symbol).font(.system(size: 30, weight: .light)).foregroundStyle(tint.opacity(0.8))
        }
    }

    /// The still of a canvas' first board, when its Mac keeps one.
    private func findPreview() async {
        guard case .canvas(let canvas) = entry.content, let computer, preview == nil else { return }
        let files = await computer.canvasPreviews(canvas.id)
        preview = files.sorted { $0.key < $1.key }.first?.value
    }
}
