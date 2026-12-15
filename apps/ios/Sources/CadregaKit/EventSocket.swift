import Foundation

/// What a live connection says (core-client events.rs `StreamEvent`).
public enum LiveEvent: Sendable {
    /// The socket is open: what the core pushes from now on arrives.
    case opened
    /// A push of the core, or `.reset` right after an `.opened` that follows a break.
    case push(Push)
    /// The connection could not open, or broke. It opens again by itself, soon at first, then every few seconds.
    case lost(String)
}

/// The core's live events over a WebSocket (`GET /events` upgraded; one text frame a push), through the
/// Connect bridge's loopback door or straight to a core. The core keeps no backlog: a stream that
/// comes back after a break says `.reset` right after it opens, and whoever keeps state reads it
/// again. Closing the stream (its consumer's task ending) closes the socket.
public enum EventSocket {
    static let firstRetry: Duration = .milliseconds(250)
    static let lastRetry: Duration = .seconds(5)
    /// Three missed heartbeats: the core is gone, or the connection is dead without saying so.
    static let keepAlive: Duration = .seconds(15)

    final class Holder: @unchecked Sendable {
        private let lock = NSLock()
        private var socket: URLSessionWebSocketTask?
        private var closed = false
        func set(_ task: URLSessionWebSocketTask?) -> Bool {
            lock.lock(); defer { lock.unlock() }
            if closed { task?.cancel(with: .goingAway, reason: nil); return false }
            socket = task
            return true
        }
        func close() {
            lock.lock(); defer { lock.unlock() }
            closed = true
            socket?.cancel(with: .goingAway, reason: nil)
            socket = nil
        }
    }

    /// The HTTP upgrade makes the subscription live. Its first application frame may arrive
    /// much later on an idle Mac, so open the timeline as soon as Foundation confirms the upgrade.
    private final class Handshake: NSObject, URLSessionWebSocketDelegate {
        let signal = AsyncThrowingStream<Void, Error>.makeStream()

        func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
            signal.continuation.yield(())
            signal.continuation.finish()
        }

        func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
            signal.continuation.finish(throwing: error ?? URLError(.networkConnectionLost))
        }

        func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
            signal.continuation.finish(throwing: URLError(.networkConnectionLost))
        }
    }

    /// The events of `conversationID` ("" for none: only what every window gets) and every window's.
    public static func stream(client: CoreClient, conversationID: String) -> AsyncStream<LiveEvent> {
        let (stream, continuation) = AsyncStream<LiveEvent>.makeStream(bufferingPolicy: .unbounded)
        let holder = Holder()
        let session = URLSession(configuration: .ephemeral)
        let task = Task.detached {
            var retry = firstRetry
            var missed = false
            while !Task.isCancelled {
                let socket = session.webSocketTask(with: client.eventsRequest(conversationID: conversationID))
                let handshake = Handshake()
                socket.delegate = handshake
                socket.maximumMessageSize = 64 << 20
                guard holder.set(socket) else { break }
                socket.resume()
                var opened = false
                do {
                    var opening = handshake.signal.stream.makeAsyncIterator()
                    guard try await opening.next() != nil, !Task.isCancelled else { break }
                    opened = true
                    retry = firstRetry
                    continuation.yield(.opened)
                    if missed {
                        missed = false
                        continuation.yield(.push(.reset))
                    }
                    let beat = Task.detached {
                        while !Task.isCancelled {
                            try? await Task.sleep(for: keepAlive)
                            if Task.isCancelled { return }
                            do { try await ping(socket, within: .seconds(20)) } catch {
                                socket.cancel(with: .goingAway, reason: nil)
                                return
                            }
                        }
                    }
                    defer { beat.cancel() }
                    while !Task.isCancelled {
                        switch try await socket.receive() {
                        case .string(let text): continuation.yield(.push(Push.decode(text: text)))
                        case .data(let data): continuation.yield(.push(Push.decode(data)))
                        @unknown default: break
                        }
                    }
                } catch {
                    socket.cancel(with: .goingAway, reason: nil)
                    if Task.isCancelled { break }
                    missed = missed || opened
                    continuation.yield(.lost(describe(error, socket: socket)))
                }
                if Task.isCancelled { break }
                try? await Task.sleep(for: retry)
                retry = min(retry * 2, lastRetry)
            }
            session.invalidateAndCancel()
            continuation.finish()
        }
        continuation.onTermination = { _ in
            task.cancel()
            holder.close()
        }
        return stream
    }

    /// A ping answered: the socket is open (the upgrade went through) and alive.
    static func ping(_ socket: URLSessionWebSocketTask, within limit: Duration) async throws {
        try await withThrowingTaskGroup(of: Void.self) { group in
            group.addTask {
                try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, Error>) in
                    socket.sendPing { error in
                        if let error { done.resume(throwing: error) } else { done.resume() }
                    }
                }
            }
            group.addTask {
                try await Task.sleep(for: limit)
                // Cancelling the socket answers the pending ping with an error: the group never waits on it.
                socket.cancel(with: .goingAway, reason: nil)
                throw URLError(.timedOut)
            }
            defer { group.cancelAll() }
            try await group.next()
        }
    }

    static func describe(_ error: Error, socket: URLSessionWebSocketTask) -> String {
        if let response = socket.response as? HTTPURLResponse, response.statusCode >= 400 {
            switch response.statusCode {
            case 401: return "Il Computer ha un'altra chiave."
            case 403: return "Il Computer ha rifiutato la connessione."
            case 503: return "Il Computer non è raggiungibile."
            default: return "Il Computer ha risposto \(response.statusCode)."
            }
        }
        if let error = error as? URLError {
            switch error.code {
            case .timedOut: return "Nessuna risposta dal Computer."
            case .cannotConnectToHost, .networkConnectionLost, .notConnectedToInternet: return "Il Computer non è raggiungibile."
            default: break
            }
        }
        return error.localizedDescription
    }
}
