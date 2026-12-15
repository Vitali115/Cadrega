import Foundation

// The commands of Spazio, the canvases, the widgets and media, and the files they are read from,
// in the forms packages/contracts writes them. Every request carries the bearer: the Connect bridge
// strips any `token` or `key` from a query and puts the Computer's own credential on what it forwards.

extension CoreClient {
    // MARK: Spazio

    public func spazioList() async throws -> [SpazioPageSummary] {
        try await call("spazio.list", ["trash": false], as: LossyArray<SpazioPageSummary>.self).elements
    }

    /// A page with its blocks; nil when it is gone.
    public func spazioGet(id: String) async throws -> SpazioPage? {
        try await callOptional("spazio.get", ["id": .string(id)], as: SpazioPage.self)
    }

    public func spazioCreate(title: String, blocks: [SpazioBlockInput], project: String? = nil) async throws -> SpazioPage {
        var params: [String: JSONValue] = ["title": .string(String(title.prefix(500))), "blocks": .array(blocks.map(\.json))]
        if let project, !project.isEmpty { params["project"] = .string(project) }
        return try await call("spazio.create", params)
    }

    /// Changes to a page, applied in order; the page as it now is.
    public func spazioEdit(id: String, ops: [SpazioOp]) async throws -> SpazioPage {
        try await call("spazio.edit", ["id": .string(id), "ops": .array(ops.map(\.json))])
    }

    public func spazioPin(id: String, pinned: Bool) async throws -> SpazioPage {
        try await call("spazio.pin", ["id": .string(id), "pinned": .bool(pinned)])
    }

    /// Into the Cestino on its Computer, with its subpages; restored from there.
    public func spazioTrash(id: String) async throws {
        try await perform("spazio.trash", ["id": .string(id)])
    }

    // MARK: Canvas and widgets

    public func canvasList() async throws -> [CanvasSummary] {
        try await call("canvas.list", as: LossyArray<CanvasSummary>.self).elements
    }

    public func canvasGet(id: String) async throws -> CanvasDetail? {
        try await callOptional("canvas.get", ["id": .string(id)], as: CanvasDetail.self)
    }

    /// The stills the Computer has of a canvas' boards: board id → file under `/canvas/<id>/previews/`.
    public func canvasPreviews(id: String) async throws -> [String: String] {
        let raw = try await callOptional("canvas.previews", ["id": .string(id)], as: JSONValue.self)
        var out: [String: String] = [:]
        for (board, state) in raw?.object ?? [:] {
            if let file = state["file"]?.string { out[board] = file }
        }
        return out
    }

    /// The widgets of every chat, newest first, a page at a time.
    public func widgetsList(before: String? = nil, limit: Int = 60) async throws -> WidgetPage {
        var params: [String: JSONValue] = ["limit": .number(Double(min(max(limit, 1), 200)))]
        if let before { params["before"] = .string(before) }
        return try await call("widgets.list", params)
    }

    // MARK: Media

    /// One chat's images, oldest first.
    public func mediaList(conversationID: String) async throws -> [ChatMedia] {
        try await call("media.list", ["conversationId": .string(conversationID)], as: LossyArray<ChatMedia>.self).elements
    }

    /// The Immagini library, newest first.
    public func imagineList(limit: Int = 120) async throws -> [ImagineGeneration] {
        try await call("imagine.list", ["limit": .number(Double(min(max(limit, 1), 500)))], as: LossyArray<ImagineGeneration>.self).elements
    }

    // MARK: Files

    /// The request for a file of the core: a GET with the bearer. `bridge` asks for a page as the
    /// chat shows it (theme and colour schemes first in its head).
    public func fileRequest(_ file: CoreFile, bridge: Bool = false, timeout: TimeInterval = 60) -> URLRequest {
        var components = URLComponents(url: endpoint.baseURL.appending(path: "/"), resolvingAgainstBaseURL: false)!
        components.percentEncodedPath = file.path
        let query = file.query(bridge: bridge)
        if !query.isEmpty { components.queryItems = query }
        var request = URLRequest(url: components.url!)
        request.httpMethod = "GET"
        request.timeoutInterval = timeout
        request.setValue("Bearer \(endpoint.token)", forHTTPHeaderField: "Authorization")
        return request
    }

    /// A file's bytes.
    @concurrent
    public func data(_ file: CoreFile, bridge: Bool = false, timeout: TimeInterval = 120) async throws -> Data {
        let request = fileRequest(file, bridge: bridge, timeout: timeout)
        do {
            let (data, response) = try await session.data(for: request)
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard status == 200 else { throw CoreError.from(status: status, body: data) }
            return data
        } catch let error as CoreError {
            throw error
        } catch is CancellationError {
            throw CancellationError()
        } catch let error as URLError where error.code == .cancelled {
            throw CancellationError()
        } catch {
            throw CoreError.transport(error.localizedDescription)
        }
    }
}
