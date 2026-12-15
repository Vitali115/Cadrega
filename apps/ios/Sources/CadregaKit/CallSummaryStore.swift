import Foundation
import Observation

/// An eligible journal notice. Its revision is the item's last seq, independent of the Bot profile.
struct CallSummaryRequest: Hashable, Sendable {
    let ref: ChatRef
    let card: VoiceCallCard
    let revision: Double

    init?(ref: ChatRef, computerID: String, chat: Conversation?, item: TimelineItem) {
        guard ref.computerID == computerID, item.conversationId == ref.conversationID,
              let card = BotTimeline.callCard(item, in: chat) else { return nil }
        self.ref = ref
        self.card = card
        revision = item.seq
    }
}

struct CallTranscript: Equatable, Sendable {
    let entries: [VoiceCallEntry]

    init(_ entries: [VoiceCallEntry]) {
        self.entries = entries.compactMap { entry in
            guard entry.role == "user" || entry.role == "assistant" else { return nil }
            var line = entry
            line.text = entry.text.trimmingCharacters(in: .whitespacesAndNewlines)
            return line.text.isEmpty ? nil : line
        }.sorted { $0.at < $1.at }
    }

    /// One utterance per line, only when the person asks for a copy.
    func text(speaker: String) -> String {
        let name = speaker.trimmingCharacters(in: .whitespacesAndNewlines)
        return entries.map { entry in
            let author = entry.role == "user" ? "Tu" : (name.isEmpty ? "Voce" : name)
            let words = entry.text.split(whereSeparator: \.isNewline).map {
                $0.trimmingCharacters(in: .whitespaces)
            }.filter { !$0.isEmpty }.joined(separator: " ")
            return "\(author): \(words)"
        }.joined(separator: "\n")
    }
}

/// One per pooled ChatTimeline. ChatRef scopes both expansion and reads to the Mac and chat,
/// even if a different Mac uses the same call id. Only the currently requested version is visible.
@MainActor
@Observable
final class CallSummaryStore {
    enum Content: Equatable {
        case loading
        case transcript(CallTranscript)
        case missing
        case mismatch
        case failed
    }

    private struct Read {
        let request: CallSummaryRequest
        let content: Content
        var task: Task<Void, Never>?
    }

    private let ref: ChatRef
    private var opened = Set<String>()
    private var reads: [String: Read] = [:]

    init(ref: ChatRef) { self.ref = ref }

    func isOpen(_ request: CallSummaryRequest, preview: Bool = false) -> Bool {
        !preview && request.ref == ref && opened.contains(request.card.callId)
    }

    func setOpen(_ open: Bool, for request: CallSummaryRequest) {
        guard request.ref == ref else { return }
        let id = request.card.callId
        if open {
            opened.insert(id)
        } else {
            opened.remove(id)
            cancel(request)
        }
    }

    func content(for request: CallSummaryRequest) -> Content? {
        guard let read = reads[request.card.callId], read.request == request else { return nil }
        return read.content
    }

    /// A recycled row joins the existing read. Both seq and the card (including entryCount)
    /// participate in equality, so a newer page or patch replaces even an in-flight answer.
    @discardableResult
    func read(
        _ request: CallSummaryRequest, retry: Bool = false,
        fetch: @escaping @Sendable (String) async throws -> VoiceCallRecord
    ) -> Task<Void, Never>? {
        guard isOpen(request) else { return nil }
        let id = request.card.callId
        if let prior = reads[id] {
            if prior.request == request, !retry || prior.task != nil { return prior.task }
            prior.task?.cancel()
        }
        let task = Task { [weak self] in
            let content: Content
            do {
                try Task.checkCancellation()
                let record = try await fetch(id)
                try Task.checkCancellation()
                if record.id == id, record.conversationId == request.ref.conversationID, record.kind == "bot",
                   record.linkedChatId == nil, record.remoteComputerPin == nil {
                    content = .transcript(CallTranscript(record.entries))
                } else {
                    content = .mismatch
                }
            } catch CoreError.rejected("Chiamata non trovata."), CoreError.http(404, _) {
                // peer.voice.card replicates the notice only. Never probe another Mac for this id.
                content = .missing
            } catch {
                content = .failed
            }
            guard !Task.isCancelled else { return }
            self?.reads[id] = Read(request: request, content: content)
        }
        reads[id] = Read(request: request, content: .loading, task: task)
        return task
    }

    func cancel(_ request: CallSummaryRequest) {
        let id = request.card.callId
        guard let read = reads[id], read.request == request, let task = read.task else { return }
        task.cancel()
        reads[id] = nil
    }

    func cancelPending() {
        for read in reads.values where read.task != nil { cancel(read.request) }
    }

    func clear() {
        cancelPending()
        opened.removeAll()
        reads.removeAll()
    }
}
