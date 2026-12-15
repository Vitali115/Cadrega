import Foundation

extension CoreClient {
    /// Whether the Mac's «Browser da altri Computer» switch is enabled (`browser.access`).
    public func browserAccess() async throws -> BrowserAccess {
        try await call("browser.access")
    }

    /// The live browser tabs of a chat (or one specific tab) on the paired Mac (`browser.state`).
    public func browserState(conversationID: String, pageID: String? = nil) async throws -> BrowserStatesAnswer {
        var params: [String: JSONValue] = ["conversationId": .string(conversationID)]
        if let pageID { params["pageId"] = .string(pageID) }
        return try await call("browser.state", params)
    }

    /// WebSocket URL for the local Connect bridge's `/browser-page` stream (`CONNECT page` upstream).
    public func browserPageWebSocketURL(open: BrowserPageOpen) throws -> URL {
        let encoded = try open.encodedBase64URL()
        guard var components = URLComponents(url: endpoint.baseURL, resolvingAgainstBaseURL: false) else {
            throw CoreError.transport("Indirizzo del Computer non valido.")
        }
        components.scheme = components.scheme == "https" ? "wss" : "ws"
        components.path = "/browser-page"
        components.queryItems = [URLQueryItem(name: "open", value: encoded)]
        guard let url = components.url else {
            throw CoreError.transport("Indirizzo dello stream browser non valido.")
        }
        return url
    }
}

/// Live picture stream of a single remote browser page over the local Connect bridge WebSocket.
public final class BrowserPageStream: @unchecked Sendable {
    public enum Event: Sendable {
        case frame(BrowserFrameHeader, Data)
        case ended(String)
        case failed(String)
    }

    private let lock = NSLock()
    private var socket: URLSessionWebSocketTask?
    private var session: URLSession?
    private var closed = false

    public init() {}

    public func open(client: CoreClient, open: BrowserPageOpen) -> AsyncStream<Event> {
        let (stream, continuation) = AsyncStream<Event>.makeStream(bufferingPolicy: .bufferingNewest(4))
        let task = Task.detached { [weak self] in
            guard let self else {
                continuation.finish()
                return
            }
            let url: URL
            do {
                url = try client.browserPageWebSocketURL(open: open)
            } catch {
                continuation.yield(.failed(error.localizedDescription))
                continuation.finish()
                return
            }
            var request = URLRequest(url: url)
            request.setValue("Bearer \(client.endpoint.token)", forHTTPHeaderField: "Authorization")
            let config = URLSessionConfiguration.ephemeral
            config.waitsForConnectivity = false
            config.timeoutIntervalForRequest = 15
            let urlSession = URLSession(configuration: config)
            let ws = urlSession.webSocketTask(with: request)
            ws.maximumMessageSize = 2 * 1024 * 1024
            self.set(socket: ws, session: urlSession)
            ws.resume()

            defer {
                self.close()
                continuation.finish()
            }

            while !Task.isCancelled {
                do {
                    let message = try await ws.receive()
                    let payload: Data
                    switch message {
                    case .data(let data): payload = data
                    case .string(let text):
                        var wrapped = Data([BrowserStreamMessage.kindJSON])
                        wrapped.append(contentsOf: text.utf8)
                        payload = wrapped
                    @unknown default: continue
                    }
                    guard let decoded = BrowserStreamMessage.decode(payload) else { continue }
                    switch decoded {
                    case .frame(let header, let jpeg):
                        // Ack immediately so the Mac's frame pacer sends the next frame smoothly.
                        let ack = BrowserStreamMessage.ackData(frameId: header.frameId)
                        ws.send(.data(ack)) { _ in }
                        continuation.yield(.frame(header, jpeg))
                    case .end(let reason):
                        continuation.yield(.ended(reason))
                        return
                    case .json:
                        break
                    }
                } catch {
                    if !Task.isCancelled {
                        continuation.yield(.failed(Self.describe(error, socket: ws)))
                    }
                    return
                }
            }
        }
        continuation.onTermination = { [weak self] _ in
            task.cancel()
            self?.close()
        }
        return stream
    }

    /// Tells the Mac helper to resize the picture stream (e.g. when expanding to the full sheet).
    public func sendSize(width: Int, height: Int) {
        lock.lock()
        let ws = closed ? nil : socket
        lock.unlock()
        guard let ws else { return }
        ws.send(.data(BrowserStreamMessage.sizeData(width: width, height: height))) { _ in }
    }

    public func close() {
        lock.lock()
        closed = true
        let ws = socket
        let s = session
        socket = nil
        session = nil
        lock.unlock()
        ws?.cancel(with: .goingAway, reason: nil)
        s?.invalidateAndCancel()
    }

    private func set(socket: URLSessionWebSocketTask, session: URLSession) {
        lock.lock()
        if closed {
            lock.unlock()
            socket.cancel(with: .goingAway, reason: nil)
            session.invalidateAndCancel()
            return
        }
        self.socket = socket
        self.session = session
        lock.unlock()
    }

    private static func describe(_ error: Error, socket: URLSessionWebSocketTask) -> String {
        if let res = socket.response as? HTTPURLResponse {
            if let code = res.value(forHTTPHeaderField: "cadrega-page"), !code.isEmpty {
                return code
            }
            if res.statusCode == 403 { return "off" }
        }
        return error.localizedDescription
    }
}
