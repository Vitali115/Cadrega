import Foundation

/// A socket belongs to exactly one generation. Tests can deliver frames and
/// close events synchronously, including stale callbacks after close.
@VoiceMedia protocol GrokSocket: AnyObject, Sendable {
    func open(url: URL, protocols: [String], receive: @escaping @VoiceMedia (JSONValue) -> Void,
              closed: @escaping @VoiceMedia () -> Void)
    func send(_ event: JSONValue) throws
    func close()
}

private final class NoVoiceRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

@VoiceMedia final class GrokWebSocket: GrokSocket {
    private var session: URLSession?
    private var socket: URLSessionWebSocketTask?
    private var reader: Task<Void, Never>?
    private var writer: Task<Void, Never>?
    private var queue: [JSONValue] = []
    private var onClosed: (@VoiceMedia () -> Void)?

    func open(url: URL, protocols: [String], receive: @escaping @VoiceMedia (JSONValue) -> Void,
              closed: @escaping @VoiceMedia () -> Void) {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCredentialStorage = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        let session = URLSession(configuration: config, delegate: NoVoiceRedirect(), delegateQueue: nil)
        let socket = session.webSocketTask(with: url, protocols: protocols)
        socket.maximumMessageSize = 1_048_576
        self.session = session
        self.socket = socket
        onClosed = closed
        socket.resume()
        reader = Task { [weak self] in
            do {
                while !Task.isCancelled {
                    let bytes: Data
                    switch try await socket.receive() {
                    case .string(let value): bytes = Data(value.utf8)
                    case .data(let data): bytes = data
                    @unknown default: throw GrokFailure.protocolError
                    }
                    guard self?.socket === socket else { return }
                    receive(try JSONDecoder().decode(JSONValue.self, from: bytes))
                }
            } catch {
                if self?.socket === socket { self?.onClosed?() }
            }
        }
    }

    /// One Foundation write in flight. Control frames can pass unsent PCM on
    /// barge-in. Never drop mic samples and keep using their old time origin.
    func send(_ event: JSONValue) throws {
        guard let socket else { throw GrokFailure.disconnected }
        guard queue.count < 25 else { throw VoiceAudioFailure.overflow }
        let type = event["type"]?.string
        if type == "response.cancel" || type == "conversation.item.truncate" || type == "output_audio_buffer.clear" {
            // Keep control frames FIFO. In particular a cancellation must not
            // overtake its own response.create.
            let previous = queue.lastIndex { $0["type"] != "input_audio_buffer.append" }
            queue.insert(event, at: previous.map { $0 + 1 } ?? 0)
        } else {
            queue.append(event)
        }
        guard writer == nil else { return }
        writer = Task { [weak self] in
            guard let self else { return }
            defer { self.writer = nil }
            do {
                while !self.queue.isEmpty, self.socket === socket {
                    let data = try JSONEncoder().encode(self.queue.removeFirst())
                    try await socket.send(.string(String(decoding: data, as: UTF8.self)))
                }
            } catch {
                if self.socket === socket { self.onClosed?() }
            }
        }
    }

    func close() {
        onClosed = nil
        reader?.cancel()
        reader = nil
        writer?.cancel()
        writer = nil
        queue.removeAll()
        socket?.cancel(with: .normalClosure, reason: nil)
        socket = nil
        session?.invalidateAndCancel()
        session = nil
    }
}
