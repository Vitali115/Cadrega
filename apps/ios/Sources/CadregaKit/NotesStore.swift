import Foundation
import Observation

/// Where local iPhone notes and their photo bytes live on disk.
public enum NotesDiskStorage: Sendable {
    /// Production store under `Application Support/CadregaNotes/`.
    case disk
    /// Custom directory (for unit tests).
    case directory(URL)
    /// Ephemeral in-memory storage (previews & demo mode).
    case memory

    var rootURL: URL? {
        switch self {
        case .memory:
            return nil
        case .directory(let url):
            return url
        case .disk:
            guard let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else {
                return nil
            }
            return appSupport.appendingPathComponent("CadregaNotes", isDirectory: true)
        }
    }
}

private struct LocalNotesManifest: Codable, Sendable {
    var version: Int = 1
    var notes: [LocalNoteRecord] = []
    /// Tombstones of note IDs deleted on iPhone (ms timestamp), so offline Macs archive them once back online.
    var deletedIDs: [String: Int64] = [:]
}

/// Manages unified Notes (Cadrega Stash) across local iPhone disk storage and every connected Mac.
///
/// Design principles:
/// - **Offline-first:** creating, editing, or viewing iPhone notes works with zero network latency;
///   all picked photos/files are written directly into `Application Support/CadregaNotes/files/`.
/// - **Cross-device sync:** pulls `stash.get` from every online Mac, deduplicates by UUID, and pushes
///   mobile notes/edits/deletions via `POST /attachments` + `stash.save(expectedRevision:)` with retry.
/// - **Zero flicker media:** keeps a bounded in-memory thumbnail cache and deduplicates concurrent fetches.
@MainActor
@Observable
public final class NotesStore {
    public private(set) var items: [NoteItem] = []
    public private(set) var syncing = false
    public var lastError: String?
    /// In-memory thumbnail/preview image data keyed by `NoteAttachment.id`.
    public private(set) var imageCache: [String: Data] = [:]

    @ObservationIgnored private let storage: NotesDiskStorage
    @ObservationIgnored private var localNotes: [LocalNoteRecord] = []
    @ObservationIgnored private var deletedIDs: [String: Int64] = [:]
    @ObservationIgnored private var remoteByComputer: [String: [StashEntry]] = [:]
    @ObservationIgnored private var onlineComputerIDs: Set<String> = []
    @ObservationIgnored private var demoMedia: [String: Data] = [:]
    @ObservationIgnored private var demoSeeded = false
    @ObservationIgnored private var loadedLocal = false
    @ObservationIgnored private var imageOrder: [String] = []
    @ObservationIgnored private var inFlightImages: [String: Task<Data?, Never>] = [:]
    @ObservationIgnored private var activeRefresh: Task<Void, Never>?

    private static let maxCachedImages = 64
    private static let tombstoneRetentionMS: Int64 = 30 * 24 * 60 * 60 * 1000

    public init(storage: NotesDiskStorage = .disk) {
        self.storage = storage
        loadLocal()
    }

    // MARK: Local persistence

    public func loadLocal() {
        guard !loadedLocal else { return }
        loadedLocal = true
        guard let root = storage.rootURL else {
            rebuildItems()
            return
        }
        let manifestURL = root.appendingPathComponent("notes.json")
        if let data = try? Data(contentsOf: manifestURL),
           let manifest = try? JSONDecoder().decode(LocalNotesManifest.self, from: data) {
            let cutoff = Self.nowMS() - Self.tombstoneRetentionMS
            localNotes = manifest.notes
            deletedIDs = manifest.deletedIDs.filter { $0.value >= cutoff }
        }
        rebuildItems()
    }

    private func persistLocal() {
        guard let root = storage.rootURL else { return }
        let fm = FileManager.default
        try? fm.createDirectory(at: root, withIntermediateDirectories: true)
        let manifest = LocalNotesManifest(version: 1, notes: localNotes, deletedIDs: deletedIDs)
        if let data = try? JSONEncoder().encode(manifest) {
            let url = root.appendingPathComponent("notes.json")
            try? data.write(to: url, options: .atomic)
        }
    }

    private func filesDirectory() -> URL? {
        guard let root = storage.rootURL else { return nil }
        let dir = root.appendingPathComponent("files", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    private func writeLocalFile(_ data: Data, id: String, name: String, mimeType: String) -> String? {
        let ext = Self.fileExtension(name: name, mimeType: mimeType)
        let filename = "\(id).\(ext)"
        if let dir = filesDirectory() {
            let url = dir.appendingPathComponent(filename)
            if (try? data.write(to: url, options: .atomic)) != nil {
                return filename
            }
            return nil
        } else {
            // In-memory store (demo / tests without disk).
            demoMedia[id] = data
            return nil
        }
    }

    private func readLocalFile(filename: String) -> Data? {
        guard let dir = filesDirectory() else { return nil }
        return try? Data(contentsOf: dir.appendingPathComponent(filename))
    }

    private func removeLocalFile(filename: String?) {
        guard let filename, let dir = filesDirectory() else { return }
        try? FileManager.default.removeItem(at: dir.appendingPathComponent(filename))
    }

    // MARK: Sync & Refresh

    /// Pulls `stash.get` from every online Mac, merges with local notes, and reconciles pending pushes/deletes.
    public func refresh(from hub: ComputerHub) async {
        loadLocal()
        if !hub.computers.isEmpty, hub.computers.allSatisfy({ $0.kind == .preview }) {
            seedDemo(computers: hub.computers)
            return
        }
        if let activeRefresh {
            await activeRefresh.value
            return
        }
        let task = Task { [weak self] in
            guard let self else { return }
            await self.performRefresh(from: hub)
        }
        activeRefresh = task
        await task.value
        activeRefresh = nil
    }

    private func performRefresh(from hub: ComputerHub) async {
        let targets = hub.computers.filter { $0.kind != .preview && $0.isOnline && $0.client != nil }
        onlineComputerIDs = Set(targets.map(\.id))
        guard !targets.isEmpty else {
            rebuildItems()
            return
        }

        syncing = true
        defer { syncing = false }

        let fetched: [(String, StashDocument?)] = await withTaskGroup(of: (String, StashDocument?).self) { group in
            for computer in targets {
                guard let client = computer.client else { continue }
                let id = computer.id
                group.addTask {
                    let doc = try? await client.stashGet()
                    return (id, doc)
                }
            }
            var out: [(String, StashDocument?)] = []
            for await pair in group { out.append(pair) }
            return out
        }

        var docsByComputer: [String: StashDocument] = [:]
        for (computerID, doc) in fetched {
            if let doc {
                docsByComputer[computerID] = doc
                remoteByComputer[computerID] = doc.entries
            } else {
                remoteByComputer[computerID] = []
            }
        }
        rebuildItems()

        // Reconcile pending tombstones on newly online Macs.
        if !deletedIDs.isEmpty {
            let deletedSet = Set(deletedIDs.keys)
            for computer in targets {
                let remoteEntries = remoteByComputer[computer.id] ?? []
                let toArchive = remoteEntries.map { $0.id.lowercased() }.filter { deletedSet.contains($0) }
                if !toArchive.isEmpty {
                    await archiveRemote(ids: Set(toArchive), on: computer)
                }
            }
        }

        // Push any local notes that haven't synced to currently online Macs yet.
        let pendingLocalIDs = localNotes
            .filter { record in
                let synced = Set(record.syncedComputers)
                return targets.contains { !synced.contains($0.id) }
            }
            .map(\.id)

        for noteID in pendingLocalIDs {
            await syncLocalNote(id: noteID, to: targets, hub: hub)
        }

        rebuildItems()
    }

    // MARK: Create / Edit / Delete

    /// Creates a new note locally (instant) and syncs it to online Macs in the background.
    @discardableResult
    public func createNote(
        text: String,
        attachments drafts: [NoteDraftAttachment] = [],
        conversationID: String? = nil,
        preferredComputerID: String? = nil,
        hub: ComputerHub
    ) async -> NoteItem? {
        loadLocal()
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty || !drafts.isEmpty else { return nil }

        let noteID = UUID().uuidString.lowercased()
        let now = Self.nowMS()
        var storedAttachments: [NoteAttachment] = []

        for draft in drafts {
            if let existing = draft.existing {
                storedAttachments.append(existing)
                if let data = draft.data { cacheImage(data, for: existing.id) }
            } else if let data = draft.data {
                let attID = UUID().uuidString.lowercased()
                let filename = writeLocalFile(data, id: attID, name: draft.name, mimeType: draft.mimeType)
                let attachment = NoteAttachment(
                    id: attID,
                    name: draft.name,
                    size: data.count,
                    mimeType: draft.mimeType,
                    localFilename: filename,
                    remoteByComputer: [:]
                )
                storedAttachments.append(attachment)
                if attachment.isImage { cacheImage(data, for: attID) }
            }
        }

        let isDemo = !hub.computers.isEmpty && hub.computers.allSatisfy { $0.kind == .preview }
        let syncedInitial = isDemo ? hub.computers.map(\.id) : []
        let record = LocalNoteRecord(
            id: noteID,
            text: text,
            attachments: storedAttachments,
            savedAt: now,
            conversationId: conversationID,
            syncedComputers: syncedInitial,
            preferredComputerID: preferredComputerID
        )

        deletedIDs.removeValue(forKey: noteID)
        localNotes.insert(record, at: 0)
        persistLocal()
        rebuildItems()

        if !isDemo {
            let targets = onlineTargets(in: hub)
            if !targets.isEmpty {
                await syncLocalNote(id: noteID, to: targets, hub: hub)
            }
        }

        return items.first { $0.id == noteID }
    }

    /// Saves the active composer's current draft (text + attached photos/files) straight into Notes.
    @discardableResult
    public func saveFromComposer(
        _ composer: ComposerModel,
        conversationID: String?,
        computer: Computer?,
        hub: ComputerHub
    ) async -> NoteItem? {
        let drafts: [NoteDraftAttachment] = composer.attachments.map { pending in
            if let uploaded = pending.uploaded, let computer {
                let attID = UUID().uuidString.lowercased()
                let filename = writeLocalFile(pending.data, id: attID, name: pending.name, mimeType: pending.mimeType)
                let existing = NoteAttachment(
                    id: attID,
                    name: pending.name,
                    size: pending.data.count,
                    mimeType: pending.mimeType,
                    localFilename: filename,
                    remoteByComputer: [computer.id: uploaded]
                )
                return NoteDraftAttachment(name: pending.name, mimeType: pending.mimeType, data: pending.data, existing: existing)
            }
            return NoteDraftAttachment(name: pending.name, mimeType: pending.mimeType, data: pending.data)
        }
        return await createNote(
            text: composer.text,
            attachments: drafts,
            conversationID: conversationID,
            preferredComputerID: computer?.id,
            hub: hub
        )
    }

    /// Updates an existing note's text and/or attachments locally and syncs to connected Macs.
    public func updateNote(
        id: String,
        text: String,
        attachments drafts: [NoteDraftAttachment],
        hub: ComputerHub
    ) async {
        loadLocal()
        let key = id.lowercased()
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty || !drafts.isEmpty else {
            await deleteNote(id: key, hub: hub)
            return
        }

        let existingItem = items.first { $0.id == key }
        let previousLocal = localNotes.first { $0.id == key }
        let keptIDs = Set(drafts.compactMap { $0.existing?.id })

        // Clean up removed local files.
        if let previousLocal {
            for att in previousLocal.attachments where !keptIDs.contains(att.id) {
                removeLocalFile(filename: att.localFilename)
            }
        }

        var nextAttachments: [NoteAttachment] = []
        for draft in drafts {
            if let existing = draft.existing {
                nextAttachments.append(existing)
                if let data = draft.data, existing.isImage { cacheImage(data, for: existing.id) }
            } else if let data = draft.data {
                let attID = UUID().uuidString.lowercased()
                let filename = writeLocalFile(data, id: attID, name: draft.name, mimeType: draft.mimeType)
                let attachment = NoteAttachment(
                    id: attID,
                    name: draft.name,
                    size: data.count,
                    mimeType: draft.mimeType,
                    localFilename: filename,
                    remoteByComputer: [:]
                )
                nextAttachments.append(attachment)
                if attachment.isImage { cacheImage(data, for: attID) }
            }
        }

        let now = Self.nowMS()
        let isDemo = !hub.computers.isEmpty && hub.computers.allSatisfy { $0.kind == .preview }
        let updated = LocalNoteRecord(
            id: key,
            text: text,
            attachments: nextAttachments,
            chats: previousLocal?.chats ?? existingItem?.chats,
            savedAt: now,
            conversationId: previousLocal?.conversationId ?? existingItem?.conversationId,
            syncedComputers: isDemo ? hub.computers.map(\.id) : [],
            preferredComputerID: previousLocal?.preferredComputerID
        )

        if let idx = localNotes.firstIndex(where: { $0.id == key }) {
            localNotes[idx] = updated
        } else {
            localNotes.insert(updated, at: 0)
        }
        persistLocal()
        rebuildItems()

        if !isDemo {
            let targets = onlineTargets(in: hub)
            if !targets.isEmpty {
                await syncLocalNote(id: key, to: targets, hub: hub)
            }
        }
    }

    /// Deletes a note locally and archives it on every connected Mac that holds it.
    public func deleteNote(id: String, hub: ComputerHub) async {
        loadLocal()
        let key = id.lowercased()
        if let idx = localNotes.firstIndex(where: { $0.id == key }) {
            let removed = localNotes.remove(at: idx)
            for att in removed.attachments {
                removeLocalFile(filename: att.localFilename)
                imageCache.removeValue(forKey: att.id)
                demoMedia.removeValue(forKey: att.id)
            }
        }
        deletedIDs[key] = Self.nowMS()
        for computerID in Array(remoteByComputer.keys) {
            remoteByComputer[computerID]?.removeAll { $0.id.lowercased() == key }
        }
        persistLocal()
        rebuildItems()

        let isDemo = !hub.computers.isEmpty && hub.computers.allSatisfy { $0.kind == .preview }
        guard !isDemo else { return }
        let targets = onlineTargets(in: hub)
        await withTaskGroup(of: Void.self) { group in
            for computer in targets {
                group.addTask { [weak self] in
                    await self?.archiveRemote(ids: [key], on: computer)
                }
            }
        }
    }

    // MARK: Media Resolution (Thumbnails & Full Bytes)

    /// Synchronous cache lookup so SwiftUI cards render cached photos on frame 0 with zero flash.
    public func cachedImageData(for attachment: NoteAttachment) -> Data? {
        if let hit = imageCache[attachment.id] { return hit }
        if let demo = demoMedia[attachment.id] { return demo }
        return nil
    }

    /// Loads thumbnail bytes for card display (memory cache -> local disk -> demo -> online Mac `/thumb` -> full).
    public func thumbnailData(for attachment: NoteAttachment, hub: ComputerHub) async -> Data? {
        if let hit = imageCache[attachment.id] { return hit }
        if let demo = demoMedia[attachment.id] {
            cacheImage(demo, for: attachment.id)
            return demo
        }
        if let filename = attachment.localFilename, let local = readLocalFile(filename: filename) {
            cacheImage(local, for: attachment.id)
            return local
        }
        if let existingTask = inFlightImages[attachment.id] {
            return await existingTask.value
        }

        let candidates: [(CoreClient, String)] = attachment.remoteByComputer.compactMap { computerID, info in
            guard let computer = hub.computer(computerID), computer.isOnline, let client = computer.client else { return nil }
            return (client, info.id)
        }
        guard !candidates.isEmpty else { return nil }

        let key = attachment.id
        let task = Task<Data?, Never> {
            for (client, remoteID) in candidates {
                if let thumb = try? await client.attachment(remoteID, thumbnail: true), !thumb.isEmpty {
                    return thumb
                }
                if let full = try? await client.attachment(remoteID, thumbnail: false), !full.isEmpty {
                    return full
                }
            }
            return nil
        }
        inFlightImages[key] = task
        let data = await task.value
        inFlightImages.removeValue(forKey: key)
        if let data { cacheImage(data, for: key) }
        return data
    }

    /// Loads full-resolution original bytes (used when inserting a photo into a different Mac or uploading).
    public func fullData(for attachment: NoteAttachment, hub: ComputerHub) async -> Data? {
        if let filename = attachment.localFilename, let local = readLocalFile(filename: filename) {
            return local
        }
        if let demo = demoMedia[attachment.id] {
            return demo
        }
        let candidates: [(CoreClient, String)] = attachment.remoteByComputer.compactMap { computerID, info in
            guard let computer = hub.computer(computerID), computer.isOnline, let client = computer.client else { return nil }
            return (client, info.id)
        }
        for (client, remoteID) in candidates {
            if let full = try? await client.attachment(remoteID, thumbnail: false), !full.isEmpty {
                if attachment.isImage { cacheImage(full, for: attachment.id) }
                return full
            }
        }
        return imageCache[attachment.id]
    }

    private func cacheImage(_ data: Data, for key: String) {
        if imageCache[key] == nil {
            imageOrder.append(key)
        }
        imageCache[key] = data
        while imageOrder.count > Self.maxCachedImages {
            let evicted = imageOrder.removeFirst()
            imageCache.removeValue(forKey: evicted)
        }
    }

    // MARK: Remote Push & Conflict Retry

    private func onlineTargets(in hub: ComputerHub) -> [Computer] {
        hub.computers.filter { $0.kind != .preview && $0.isOnline && $0.client != nil }
    }

    private func syncLocalNote(id: String, to targets: [Computer], hub: ComputerHub) async {
        let key = id.lowercased()
        guard let initialIndex = localNotes.firstIndex(where: { $0.id == key }) else { return }
        let snapshot = localNotes[initialIndex]

        for computer in targets {
            guard let client = computer.client else { continue }
            if snapshot.syncedComputers.contains(computer.id) { continue }

            // 1. Ensure every attachment is uploaded on this Mac.
            var uploadedForMac: [AttachmentInfo] = []
            var updatedAttachments = localNotes.first(where: { $0.id == key })?.attachments ?? snapshot.attachments
            var uploadFailed = false

            for idx in updatedAttachments.indices {
                let att = updatedAttachments[idx]
                if let already = att.remoteByComputer[computer.id] {
                    uploadedForMac.append(already)
                    continue
                }
                guard let bytes = await fullData(for: att, hub: hub) else {
                    uploadFailed = true
                    break
                }
                do {
                    let info = try await client.upload(bytes, name: att.name, mimeType: att.mimeType)
                    updatedAttachments[idx].remoteByComputer[computer.id] = info
                    uploadedForMac.append(info)
                } catch {
                    uploadFailed = true
                    lastError = "Sincronizzazione allegato su \(computer.name): \(error.localizedDescription)"
                    break
                }
            }
            if uploadFailed { continue }

            // 2. Write the StashEntry via stash.get -> stash.save with conflict retry.
            let currentRecord = localNotes.first(where: { $0.id == key }) ?? snapshot
            let entry = StashEntry(
                id: key,
                text: currentRecord.text,
                attachments: uploadedForMac,
                chats: currentRecord.chats,
                savedAt: currentRecord.savedAt,
                conversationId: currentRecord.conversationId
            )

            let saved = await saveWithConflictRetry(on: computer) { doc in
                var next = doc
                next.entries.removeAll { $0.id.lowercased() == key }
                next.archived.removeAll { $0.id.lowercased() == key }
                next.entries.insert(entry, at: 0)
                return next
            }

            if saved, let idx = localNotes.firstIndex(where: { $0.id == key }) {
                localNotes[idx].attachments = updatedAttachments
                if !localNotes[idx].syncedComputers.contains(computer.id) {
                    localNotes[idx].syncedComputers.append(computer.id)
                }
                var entries = remoteByComputer[computer.id] ?? []
                entries.removeAll { $0.id.lowercased() == key }
                entries.insert(entry, at: 0)
                remoteByComputer[computer.id] = entries
                persistLocal()
                rebuildItems()
            }
        }
    }

    private func archiveRemote(ids: Set<String>, on computer: Computer) async {
        let lowerIDs = Set(ids.map { $0.lowercased() })
        let now = Self.nowMS()
        let saved = await saveWithConflictRetry(on: computer) { doc in
            var next = doc
            let moving = next.entries.filter { lowerIDs.contains($0.id.lowercased()) }
            guard !moving.isEmpty else { return nil }
            next.entries.removeAll { lowerIDs.contains($0.id.lowercased()) }
            for entry in moving {
                next.archived.removeAll { $0.id.lowercased() == entry.id.lowercased() }
                next.archived.insert(ArchivedStashEntry(entry: entry, archivedAt: now), at: 0)
            }
            return next
        }
        if saved {
            remoteByComputer[computer.id]?.removeAll { lowerIDs.contains($0.id.lowercased()) }
        }
    }

    /// Reads the latest remote stash, applies `mutate`, and calls `stash.save`, retrying once on `stash_conflict`.
    private func saveWithConflictRetry(
        on computer: Computer,
        mutate: (StashDocument) -> StashDocument?
    ) async -> Bool {
        guard let client = computer.client else { return false }
        for attempt in 0..<2 {
            do {
                let current = try await client.stashGet() ?? .empty
                guard let next = mutate(current) else { return true }
                let expectedRevision = current.revision ?? 0
                _ = try await client.stashSave(next, expectedRevision: expectedRevision)
                return true
            } catch let error as CoreError {
                if case .conflict = error, attempt == 0 {
                    continue
                }
                lastError = "\(computer.name): \(error.localizedDescription)"
                return false
            } catch {
                lastError = "\(computer.name): \(error.localizedDescription)"
                return false
            }
        }
        return false
    }

    private func rebuildItems() {
        items = StashMerge.merge(
            local: localNotes,
            remoteByComputer: remoteByComputer,
            deletedIDs: Set(deletedIDs.keys),
            onlineComputerIDs: onlineComputerIDs
        )
    }

    // MARK: Demo Data

    public func seedDemo(computers: [Computer]) {
        guard !demoSeeded else { return }
        demoSeeded = true
        let now = Self.nowMS()
        let mac1 = computers.first?.id ?? "demo-mbp"
        let mac2 = computers.dropFirst().first?.id ?? mac1

        let shot1ID = "demo-note-img-1"
        let shot2ID = "demo-note-img-2"
        let shot3ID = "demo-note-img-3"
        let shot4ID = "demo-note-img-4"

        let png1 = DemoArt.png(seed: 2, width: 720, height: 420, mockup: true)
        let png2 = DemoArt.png(seed: 1, width: 480, height: 480, mockup: false)
        let png3 = DemoArt.png(seed: 4, width: 480, height: 480, mockup: true)
        let png4 = DemoArt.png(seed: 6, width: 480, height: 480, mockup: false)

        demoMedia[shot1ID] = png1
        demoMedia[shot2ID] = png2
        demoMedia[shot3ID] = png3
        demoMedia[shot4ID] = png4

        cacheImage(png1, for: shot1ID)
        cacheImage(png2, for: shot2ID)
        cacheImage(png3, for: shot3ID)
        cacheImage(png4, for: shot4ID)

        let att1 = NoteAttachment(
            id: shot1ID,
            name: "panoramica-card-blur.png",
            size: png1.count,
            mimeType: "image/png",
            remoteByComputer: [mac1: AttachmentInfo(id: shot1ID, name: "panoramica-card-blur.png", size: png1.count, type: "image/png")]
        )
        let att2 = NoteAttachment(
            id: shot2ID,
            name: "palette-tramonto.png",
            size: png2.count,
            mimeType: "image/png",
            remoteByComputer: [mac1: AttachmentInfo(id: shot2ID, name: "palette-tramonto.png", size: png2.count, type: "image/png")]
        )
        let att3 = NoteAttachment(
            id: shot3ID,
            name: "mockup-home-glass.png",
            size: png3.count,
            mimeType: "image/png",
            remoteByComputer: [mac1: AttachmentInfo(id: shot3ID, name: "mockup-home-glass.png", size: png3.count, type: "image/png")]
        )
        let att4 = NoteAttachment(
            id: shot4ID,
            name: "render-luce-notte.png",
            size: png4.count,
            mimeType: "image/png",
            remoteByComputer: [mac2: AttachmentInfo(id: shot4ID, name: "render-luce-notte.png", size: png4.count, type: "image/png")]
        )

        localNotes = [
            LocalNoteRecord(
                id: "11111111-1111-4111-8111-111111111111",
                text: "Rivedi il contrasto delle card in dark mode: tieni il blur leggermente più caldo dietro il compositore e verifica le ombre sul bordo continuo.",
                attachments: [att1],
                savedAt: now - 4 * 60_000,
                syncedComputers: [mac1]
            ),
            LocalNoteRecord(
                id: "22222222-2222-4222-8222-222222222222",
                text: "Tre reference visive per la hero del sito e l'icona di lancio. Confrontale prima di generare la variante finale.",
                attachments: [att2, att3, att4],
                savedAt: now - 38 * 60_000,
                syncedComputers: [mac1, mac2]
            ),
            LocalNoteRecord(
                id: "33333333-3333-4333-8333-333333333333",
                text: "Controlla i test di sincronizzazione offline: crea nota con foto senza rete, poi ricollega il MacBook Pro e verifica che appaia nello stash Desktop senza duplicati.",
                attachments: [],
                savedAt: now - 2 * 3600_000,
                syncedComputers: []
            )
        ]

        remoteByComputer[mac2] = [
            StashEntry(
                id: "44444444-4444-4444-8444-444444444444",
                text: "Prompt render 4K: luce radente a 28°, materiali vetro satinato e titanio naturale, zero rumore sulle basse luci.",
                attachments: [],
                savedAt: now - 5 * 3600_000,
                conversationId: "m2"
            )
        ]

        onlineComputerIDs = Set(computers.map(\.id))
        rebuildItems()
    }

    // MARK: Helpers

    private static func nowMS() -> Int64 {
        Int64(Date().timeIntervalSince1970 * 1000)
    }

    private static func fileExtension(name: String, mimeType: String) -> String {
        let ext = (name as NSString).pathExtension.lowercased()
        if !ext.isEmpty, ext.count <= 8, ext.allSatisfy({ $0.isLetter || $0.isNumber }) {
            return ext
        }
        switch mimeType.lowercased() {
        case "image/jpeg": return "jpg"
        case "image/png": return "png"
        case "image/webp": return "webp"
        case "image/gif": return "gif"
        case "application/pdf": return "pdf"
        default: return "bin"
        }
    }
}
