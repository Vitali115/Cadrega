import Foundation
import Observation

/// A file picked for a message: its bytes kept until its Mac has them (a new chat's target may
/// change, and the file goes to the new one).
public struct PendingAttachment: Identifiable, Hashable, Sendable {
    public enum State: Hashable, Sendable {
        case uploading
        case ready(AttachmentInfo)
        case failed(String)
    }
    public let id: UUID
    public var name: String
    public var mimeType: String
    public var data: Data
    public var computerID: String
    public var state: State

    public var isImage: Bool { mimeType.hasPrefix("image/") }
    public var uploaded: AttachmentInfo? { if case .ready(let info) = state { return info }; return nil }
}

/// The composer's draft and what it sends: a new chat on the Mac picked (its project, model, effort,
/// account, permission level, files), or a message to a chat that is there (sent now, or queued
/// behind the running turn), and the Stop of the turn shown.
@MainActor
@Observable
public final class ComposerModel {
    /// nil: a new chat.
    public let conversationID: String?
    public private(set) var computerID: String?
    /// The project folder; nil: Recenti (a chat without a project, whose folder the core makes).
    public var cwd: String?
    public var selection: ModelSelection?
    /// nil: the Mac's own default level.
    public var permissionMode: String?
    public var text = ""
    /// The message of this chat the next one answers (a record's id); nil: an answer to none.
    public var replyTo: String?
    public private(set) var attachments: [PendingAttachment] = []
    public private(set) var sending = false
    /// A dictation recorded on the iPhone is with its Mac, being written out.
    public private(set) var transcribing = false
    public var error: String?

    public init(computerID: String?, conversationID: String? = nil) {
        self.computerID = computerID
        self.conversationID = conversationID
    }

    public var isNewChat: Bool { conversationID == nil }

    /// The target Mac changed (a new chat only): its own options decide the model, the level and the
    /// project; the files go to it.
    public func retarget(to computer: Computer) {
        guard isNewChat || computerID == nil else { return }
        let moved = computerID != computer.id
        computerID = computer.id
        let options = computer.composerOptions
        selection = options.resolve(selection)
        if let provider = selection?.provider { permissionMode = options.resolvePermission(permissionMode, provider: provider) } else { permissionMode = nil }
        if let cwd, !computer.projectChoices.contains(where: { $0.cwd == cwd }) { self.cwd = nil }
        if moved {
            for index in attachments.indices {
                attachments[index].computerID = computer.id
                attachments[index].state = .uploading
                upload(attachments[index].id, to: computer)
            }
        }
    }

    /// The draft settled on its Mac's options once they are read (a catalog that came after the draft).
    public func settle(on computer: Computer) {
        guard computer.id == computerID else { return }
        let options = computer.composerOptions
        if isNewChat || selection == nil { selection = options.resolve(selection) }
        if let provider = selection?.provider { permissionMode = options.resolvePermission(permissionMode, provider: provider) }
    }

    public func pick(provider: ProviderID, instance: String, on computer: Computer) {
        let options = computer.composerOptions
        let models = options.models(provider: provider, instance: instance)
        let model = models.first(where: \.isDefault) ?? models.first
        selection = options.resolve(ModelSelection(provider: provider, providerInstanceID: model?.providerInstanceID ?? (instance == provider.defaultInstance ? nil : instance), model: model?.model ?? "", effort: selection?.effort ?? ""))
        permissionMode = options.resolvePermission(permissionMode, provider: provider)
    }

    public func pick(model: ModelDescriptor, on computer: Computer) {
        selection = computer.composerOptions.resolve(ModelSelection(provider: model.provider, providerInstanceID: model.providerInstanceID, model: model.model, effort: selection?.effort ?? model.effort, fast: selection?.fast ?? false))
    }

    /// The effort picked on the slider, kept in the draft at once: a step this model takes, and only that.
    public func pick(effort: String, on computer: Computer) {
        guard var next = selection ?? computer.composerOptions.resolve(nil) else { return }
        guard computer.composerOptions.efforts(for: next).contains(effort) else { return }
        next.effort = effort
        selection = next
    }

    /// The slider let go: a new chat keeps the effort in its draft; a chat that is there takes it
    /// from its next turn.
    public func commitEffort(in hub: ComputerHub) async {
        guard !isNewChat, let selection else { return }
        await configure(selection, in: hub)
    }

    // MARK: Files

    public func attach(_ data: Data, name: String, mimeType: String, on computer: Computer) {
        let attachment = PendingAttachment(id: UUID(), name: name, mimeType: mimeType, data: data, computerID: computer.id, state: .uploading)
        attachments.append(attachment)
        upload(attachment.id, to: computer)
    }

    /// Attaches a file that is already stored on `computer` (zero re-upload), keeping `data` for preview.
    public func attachReady(_ info: AttachmentInfo, data: Data, on computer: Computer) {
        let attachment = PendingAttachment(id: UUID(), name: info.name, mimeType: info.type, data: data, computerID: computer.id, state: .ready(info))
        attachments.append(attachment)
    }

    /// Inserts a Note (text + all its photos/files) into this composer without clobbering an existing draft.
    /// Attachments already present on `computer` attach instantly; photos from iPhone disk or another Mac
    /// are seamlessly uploaded to `computer`.
    public func insertNote(_ note: NoteItem, notes: NotesStore, on computer: Computer, in hub: ComputerHub) async {
        let noteText = note.trimmedText
        if !noteText.isEmpty {
            let current = text.trimmingCharacters(in: .whitespacesAndNewlines)
            if current.isEmpty {
                text = noteText
            } else {
                let separator = (current.contains("\n") || noteText.contains("\n")) ? "\n\n" : "\n"
                text = text.replacingOccurrences(of: #"\s+$"#, with: "", options: .regularExpression) + separator + noteText
            }
        }
        error = nil
        for attachment in note.attachments {
            if let existing = attachment.remoteByComputer[computer.id], computer.kind != .preview {
                let preview = await notes.thumbnailData(for: attachment, hub: hub) ?? Data()
                attachReady(existing, data: preview, on: computer)
            } else if let full = await notes.fullData(for: attachment, hub: hub), !full.isEmpty {
                attach(full, name: attachment.name, mimeType: attachment.mimeType, on: computer)
            } else if let existing = attachment.remoteByComputer[computer.id] {
                let preview = notes.cachedImageData(for: attachment) ?? Data()
                attachReady(existing, data: preview, on: computer)
            }
        }
    }

    public func remove(_ id: UUID) { attachments.removeAll { $0.id == id } }

    private func upload(_ id: UUID, to computer: Computer) {
        guard let attachment = attachments.first(where: { $0.id == id }) else { return }
        guard let client = computer.client else {
            if computer.kind == .preview {
                set(id, .ready(AttachmentInfo(id: UUID().uuidString.lowercased(), name: attachment.name, size: attachment.data.count, type: attachment.mimeType)))
            } else {
                set(id, .failed(CoreError.offline.localizedDescription))
            }
            return
        }
        Task {
            do {
                let info = try await client.upload(attachment.data, name: attachment.name, mimeType: attachment.mimeType)
                if attachments.first(where: { $0.id == id })?.computerID == computer.id { set(id, .ready(info)) }
            } catch {
                set(id, .failed(error.localizedDescription))
            }
        }
    }

    private func set(_ id: UUID, _ state: PendingAttachment.State) {
        guard let index = attachments.firstIndex(where: { $0.id == id }) else { return }
        attachments[index].state = state
    }

    public var uploading: Bool { attachments.contains { $0.state == .uploading } }

    public var canSend: Bool {
        let hasText = !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let hasFiles = attachments.contains { $0.uploaded != nil }
        return (hasText || hasFiles) && !sending && !uploading && computerID != nil
    }

    /// A voice-only chat begins without submitting text, files or a turn.
    /// Keep a sheet's draft available in the newly opened chat as well.
    func copyDraft(to destination: ComposerModel) {
        guard isNewChat, destination.computerID == computerID, !uploading,
              destination.text.isEmpty, destination.attachments.isEmpty else { return }
        destination.text = text
        destination.attachments = attachments
    }

    // MARK: Sending

    /// Sends the draft: a new chat made on its Mac and started, or a message to the chat (queued
    /// behind its turn when one runs). Answers the chat it went to.
    @discardableResult
    public func send(in hub: ComputerHub) async -> ChatRef? {
        guard canSend, let computerID, let computer = hub.computer(computerID) else { return nil }
        let message = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let files = attachments.compactMap(\.uploaded).map(\.id)
        sending = true
        error = nil
        defer { sending = false }
        if computer.kind == .preview {
            text = ""
            attachments = []
            replyTo = nil
            return conversationID.map { ChatRef(computerID: computerID, conversationID: $0) } ?? computer.conversations.first.map { ChatRef(computerID: computerID, conversationID: $0.id) }
        }
        guard let client = computer.client else {
            error = CoreError.offline.localizedDescription
            return nil
        }
        do {
            if let conversationID {
                let running = computer.conversation(conversationID)?.runID != nil
                if running {
                    let saved = try await client.queueAdd(conversationID: conversationID, text: message, attachments: files, replyTo: replyTo)
                    computer.mergeQueued(saved)
                } else {
                    try await client.runStart(conversationID: conversationID, text: message, attachments: files, selection: nil, replyTo: replyTo)
                }
                text = ""
                attachments = []
                replyTo = nil
                return ChatRef(computerID: computerID, conversationID: conversationID)
            }
            guard let selection = selection ?? computer.composerOptions.resolve(nil) else {
                throw CoreError.rejected("Nessun modello disponibile su \(computer.name).")
            }
            let permissions = permissionMode.map { [selection.provider.rawValue: $0] }
            let chat = try await client.conversationCreate(cwd: cwd, nameHint: message, selection: selection, permissions: permissions, launchID: UUID().uuidString.lowercased())
            computer.upsert(chat)
            // From another Mac a chat is born at that Computer's own level; a level picked here follows.
            if let permissionMode, !client.endpoint.direct {
                try? await client.permissionsConfigure(conversationID: chat.id, provider: selection.provider, mode: permissionMode)
            }
            try await client.runStart(conversationID: chat.id, text: message, attachments: files, selection: selection)
            text = ""
            attachments = []
            hub.preferredComputerID = computerID
            return ChatRef(computerID: computerID, conversationID: chat.id)
        } catch {
            self.error = error.localizedDescription
            return nil
        }
    }

    /// The Stop of the turn shown.
    // MARK: Dictation

    /// The words dictated, in the draft: after what is written, a space between, or alone.
    public nonisolated static func joined(draft: String, dictated: String) -> String {
        let words = dictated.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return draft }
        let before = draft.replacingOccurrences(of: #"\s+$"#, with: "", options: .regularExpression)
        guard !before.isEmpty else { return words }
        return before + (draft.hasSuffix("\n") ? "\n" : " ") + words
    }

    /// A dictation has started: the Mac readies its cleaner while the person speaks.
    public func prepareDictation(in hub: ComputerHub) {
        guard let computerID, let client = hub.computer(computerID)?.client else { return }
        Task { await client.prepareDictation() }
    }

    /// The WAV recorded on the iPhone, sent to this draft's Mac: it transcribes it (and cleans it when
    /// its Settings say so), and the words join the draft. What goes wrong is said in `error`.
    /// `cwd` is the chat's folder (empty for none): it picks the account's project settings.
    public func dictate(_ wav: Data, cwd: String?, in hub: ComputerHub) async {
        guard let computerID, let computer = hub.computer(computerID), let client = computer.client else {
            error = "Nessun Mac collegato: la dettatura la trascrive il Mac."
            return
        }
        guard let clip = WAVClip.inspect(wav) else {
            error = "La registrazione non è un file WAV."
            return
        }
        if let problem = clip.problem {
            error = problem
            return
        }
        transcribing = true
        defer { transcribing = false }
        do {
            let account = selection?.provider == .codex ? selection?.instance : nil
            let heard = try await client.transcribe(audio: wav, cwd: cwd, accountID: account)
            var words = heard.text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !words.isEmpty else {
                error = "\(computer.name) non ha sentito parole nella registrazione."
                return
            }
            // The cleaner is the Mac's choice; when it fails, the words go in as said.
            if let cleaned = try? await client.cleanDictation(text: words) {
                let text = cleaned.text.trimmingCharacters(in: .whitespacesAndNewlines)
                if !text.isEmpty { words = text }
            }
            try Task.checkCancellation()
            text = Self.joined(draft: text, dictated: words)
            error = nil
        } catch is CancellationError {
            return
        } catch {
            self.error = error.localizedDescription
        }
    }

    public func stop(in hub: ComputerHub) async {
        guard let computerID, let conversationID, let computer = hub.computer(computerID), let client = computer.client,
              let target = computer.conversation(conversationID)?.stopTarget else { return }
        do { _ = try await client.runCancel(conversationID: conversationID, target: target) } catch { self.error = error.localizedDescription }
    }

    /// A chat that is there runs on the model picked here from its next turn (`conversation.configure`).
    public func configure(_ selection: ModelSelection, in hub: ComputerHub) async {
        guard let computerID, let conversationID, let computer = hub.computer(computerID) else { return }
        self.selection = selection
        guard let client = computer.client else { return }
        do {
            let chat = try await client.conversationConfigure(conversationID: conversationID, selection: selection)
            computer.upsert(chat)
        } catch {
            self.error = error.localizedDescription
        }
    }

    /// A chat that is there takes the level picked here (`permissions.configure`).
    public func configurePermission(_ mode: String, in hub: ComputerHub) async {
        guard let computerID, let conversationID, let computer = hub.computer(computerID), let provider = computer.conversation(conversationID)?.provider else { return }
        permissionMode = mode
        guard let client = computer.client else { return }
        do { try await client.permissionsConfigure(conversationID: conversationID, provider: provider, mode: mode) } catch { self.error = error.localizedDescription }
    }

    /// The draft of a chat that is there starts from what the chat runs on.
    public func adopt(_ chat: Conversation) {
        selection = ModelSelection(provider: chat.provider, providerInstanceID: chat.providerInstanceID, model: chat.model, effort: chat.effort ?? "", fast: chat.fast)
        permissionMode = chat.permissions[chat.provider.rawValue]
        cwd = chat.projectless ? nil : chat.cwd
    }
}
