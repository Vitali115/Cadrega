import Foundation

// A Computer's artifacts: Spazio's pages, the canvases, the widgets its chats showed and media,
// read when the Artefatti tab shows them and kept fresh by the core's `spazio`, `canvas` and
// `imagine` pushes.
extension Computer {
    /// Its part of the Artefatti tab.
    public var artifactSource: ComputerArtifacts {
        ComputerArtifacts(computerID: id, computerName: name, pages: spazioPages, canvases: canvases, widgets: widgets, media: media)
    }

    /// Reads everything the Artefatti tab shows: the lists, then the pictures. What was read a
    /// moment ago is kept (its pushes keep it fresh meanwhile) unless `force` asks anew.
    public func loadArtifacts(force: Bool = false) async {
        if let demo {
            adopt(demo)
            return
        }
        guard client != nil, !artifactsLoading else { return }
        if !force, let read = artifactsLoadedAt, Date().timeIntervalSince(read) < 30 { return }
        artifactsLoading = true
        defer { artifactsLoading = false }
        await loadLists()
        await loadMedia()
        artifactsLoadedAt = Date()
    }

    /// Pages, canvases and widgets: three commands, each on its own (a core that does not know one
    /// still answers the others).
    func loadLists() async {
        guard let client else { return }
        async let pages = client.spazioList()
        async let boards = client.canvasList()
        async let shown = client.widgetsList(limit: 80)
        var failures: [String] = []
        do { spazioPages = try await pages } catch { failures.append(error.localizedDescription) }
        do { canvases = try await boards } catch { failures.append(error.localizedDescription) }
        if let page = try? await shown { widgets = page.widgets }
        artifactsError = failures.count == 2 ? failures.first : nil
    }

    /// The Immagini library and the images of its most recent chats.
    func loadMedia() async {
        guard let client else { return }
        let chats = ArtifactLists.mediaChats(conversations, limit: mediaChatLimit)
        mediaHasMoreChats = ArtifactLists.mediaChats(conversations, limit: mediaChatLimit + 1).count > chats.count
        async let library = client.imagineList(limit: 120)
        let read = await withTaskGroup(of: (Int, [ChatMedia]).self) { group -> [[ChatMedia]] in
            for (index, chat) in chats.enumerated() {
                group.addTask { (index, (try? await client.mediaList(conversationID: chat.id)) ?? []) }
            }
            var out = Array(repeating: [ChatMedia](), count: chats.count)
            for await (index, list) in group { out[index] = list }
            return out
        }
        let generations = (try? await library) ?? []
        media = ArtifactLists.mediaItems(computerID: id, computerName: name, generations: generations, chats: zip(chats, read).map { (conversation: $0, media: $1) })
    }

    /// Asks more of its chats for their images.
    public func loadMoreMedia() async {
        guard demo == nil, mediaHasMoreChats else { return }
        mediaChatLimit += 16
        await loadMedia()
    }

    /// A push said its artifacts changed: the lists are read again, once for a burst of pushes.
    func artifactsChanged() {
        guard artifactsLoadedAt != nil, demo == nil else { return }
        artifactsReload?.cancel()
        artifactsReload = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(700))
            guard !Task.isCancelled else { return }
            await self?.loadLists()
        }
    }

    func adopt(_ demo: DemoStore) {
        spazioPages = demo.pages.map(\.summary).sorted { $0.updatedAt > $1.updatedAt }
        canvases = demo.canvases.map { CanvasSummary(id: $0.id, title: $0.title, updatedAt: $0.updatedAt, pinned: $0.id.hasSuffix("1"), pages: $0.pages.count, boards: $0.boards.count) }
        widgets = demo.widgets
        media = demo.media(computerID: id, computerName: name)
        artifactsLoadedAt = Date()
    }

    // MARK: Pages

    /// A page with its blocks; nil when it is gone.
    public func page(_ id: String) async throws -> SpazioPage? {
        if let demo { return demo.pages.first { $0.id == id } }
        guard let client else { throw CoreError.offline }
        let page = try await client.spazioGet(id: id)
        if let page { remember(page) }
        return page
    }

    /// Changes to a page; the page as the core now holds it.
    @discardableResult
    public func editPage(_ id: String, ops: [SpazioOp]) async throws -> SpazioPage {
        if let demo {
            let page = try demo.edit(id, ops: ops)
            remember(page)
            return page
        }
        guard let client else { throw CoreError.offline }
        let page = try await client.spazioEdit(id: id, ops: ops)
        remember(page)
        return page
    }

    /// A new page, written here.
    public func createPage(title: String, blocks: [SpazioBlockInput], project: String? = nil) async throws -> SpazioPage {
        if let demo {
            let page = demo.create(title: title, blocks: blocks, project: project)
            remember(page)
            return page
        }
        guard let client else { throw CoreError.offline }
        let page = try await client.spazioCreate(title: title, blocks: blocks, project: project)
        remember(page)
        return page
    }

    public func pinPage(_ id: String, pinned: Bool) async throws {
        if let demo {
            guard let at = demo.pages.firstIndex(where: { $0.id == id }) else { return }
            demo.pages[at].pinned = pinned
            remember(demo.pages[at])
            return
        }
        guard let client else { throw CoreError.offline }
        remember(try await client.spazioPin(id: id, pinned: pinned))
    }

    /// Into the Cestino of its Computer, where it can be restored.
    public func trashPage(_ id: String) async throws {
        if let demo {
            demo.pages.removeAll { $0.id == id }
        } else {
            guard let client else { throw CoreError.offline }
            try await client.spazioTrash(id: id)
        }
        spazioPages.removeAll { $0.id == id || $0.parentID == id }
    }

    /// A page as the core now holds it, in its place in the list.
    func remember(_ page: SpazioPage) {
        pageRevisions[page.id] = page.revision
        spazioPages.removeAll { $0.id == page.id }
        let summary = page.summary
        let at = spazioPages.firstIndex { $0.updatedAt < summary.updatedAt } ?? spazioPages.endIndex
        spazioPages.insert(summary, at: at)
    }

    /// A page's title, for a link to it.
    public func pageTitle(_ id: String) -> String? {
        spazioPages.first { $0.id == id }.map(\.displayTitle)
    }

    // MARK: Canvases

    public func canvas(_ id: String) async throws -> CanvasDetail? {
        if let demo { return demo.canvases.first { $0.id == id } }
        guard let client else { throw CoreError.offline }
        return try await client.canvasGet(id: id)
    }

    /// The stills its Computer has of a canvas' boards: board id → the file to read.
    public func canvasPreviews(_ id: String) async -> [String: CoreFile] {
        if let demo { return demo.previews(id) }
        guard let client, let files = try? await client.canvasPreviews(id: id) else { return [:] }
        return files.mapValues { .canvasPreview(canvas: id, file: $0) }
    }

    // MARK: Files

    /// A file's bytes, read with this Computer's credential.
    public func data(_ file: CoreFile) async throws -> Data {
        if let demo {
            guard let data = demo.data(file) else { throw CoreError.http(404, "Non trovato") }
            return data
        }
        guard let client else { throw CoreError.offline }
        return try await client.data(file)
    }

    /// A page's HTML (a board's source, a widget's page), read with this Computer's credential.
    /// `bridge`: as the chat shows it, with the person's theme and both colour schemes first in
    /// its head.
    public func html(_ file: CoreFile, bridge: Bool) async throws -> String {
        if let demo {
            guard let html = demo.html(file) else { throw CoreError.http(404, "Non trovato") }
            return html
        }
        guard let client else { throw CoreError.offline }
        return String(decoding: try await client.data(file, bridge: bridge), as: UTF8.self)
    }
}
