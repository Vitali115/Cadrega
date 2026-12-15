import Foundation

/// Wire entry for `stash.get` / `stash.save` (packages/contracts `stashEntrySchema`).
public struct StashEntry: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var text: String
    public var attachments: [AttachmentInfo]
    /// Attached chats preserved intact across round-trips with Desktop Cadrega.
    public var chats: [JSONValue]?
    public var savedAt: Int64
    /// Nullable (not optional) on the wire: serialized as `null` when nil.
    public var conversationId: String?

    public init(
        id: String = UUID().uuidString.lowercased(),
        text: String,
        attachments: [AttachmentInfo] = [],
        chats: [JSONValue]? = nil,
        savedAt: Int64 = Int64(Date().timeIntervalSince1970 * 1000),
        conversationId: String? = nil
    ) {
        self.id = id.lowercased()
        self.text = String(text.prefix(StashDocument.maxEntryTextChars))
        self.attachments = attachments
        self.chats = chats
        self.savedAt = max(0, savedAt)
        self.conversationId = conversationId
    }

    public var json: JSONValue {
        var dict: [String: JSONValue] = [
            "id": .string(id.lowercased()),
            "text": .string(String(text.prefix(StashDocument.maxEntryTextChars))),
            "attachments": .array(attachments.map(\.stashJSON)),
            "savedAt": .number(Double(max(0, savedAt))),
            "conversationId": conversationId.map { .string(String($0.prefix(64))) } ?? .null
        ]
        if let chats, !chats.isEmpty {
            dict["chats"] = .array(chats)
        }
        return .object(dict)
    }
}

/// Wire archived stash entry (`stashEntrySchema.extend({ archivedAt })`).
public struct ArchivedStashEntry: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var text: String
    public var attachments: [AttachmentInfo]
    public var chats: [JSONValue]?
    public var savedAt: Int64
    public var conversationId: String?
    public var archivedAt: Int64

    public init(entry: StashEntry, archivedAt: Int64 = Int64(Date().timeIntervalSince1970 * 1000)) {
        self.id = entry.id.lowercased()
        self.text = entry.text
        self.attachments = entry.attachments
        self.chats = entry.chats
        self.savedAt = entry.savedAt
        self.conversationId = entry.conversationId
        self.archivedAt = archivedAt
    }

    public var json: JSONValue {
        var dict: [String: JSONValue] = [
            "id": .string(id.lowercased()),
            "text": .string(String(text.prefix(StashDocument.maxEntryTextChars))),
            "attachments": .array(attachments.map(\.stashJSON)),
            "savedAt": .number(Double(max(0, savedAt))),
            "conversationId": conversationId.map { .string(String($0.prefix(64))) } ?? .null,
            "archivedAt": .number(Double(archivedAt))
        ]
        if let chats, !chats.isEmpty {
            dict["chats"] = .array(chats)
        }
        return .object(dict)
    }
}

/// Full stash document matching Desktop Cadrega (`packages/contracts` `stashSchema`).
public struct StashDocument: Codable, Hashable, Sendable {
    public static let maxEntries = 200
    public static let maxChars = 250_000
    public static let maxEntryTextChars = 100_000

    public var version: Int
    public var revision: Int?
    public var entries: [StashEntry]
    public var archived: [ArchivedStashEntry]

    public init(version: Int = 1, revision: Int? = nil, entries: [StashEntry] = [], archived: [ArchivedStashEntry] = []) {
        self.version = version
        self.revision = revision
        self.entries = entries
        self.archived = archived
    }

    public static let empty = StashDocument(version: 1, revision: 0, entries: [], archived: [])

    public var json: JSONValue {
        var dict: [String: JSONValue] = [
            "version": .number(1),
            "entries": .array(entries.map(\.json)),
            "archived": .array(archived.map(\.json))
        ]
        if let revision {
            dict["revision"] = .number(Double(max(0, revision)))
        }
        return .object(dict)
    }

    /// Trims archived entries first, then oldest entries, to respect the core's 200-entry and 250k-char limits.
    public func fitted(maxChars: Int = StashDocument.maxChars, maxEntries: Int = StashDocument.maxEntries) -> StashDocument {
        var next = StashDocument(
            version: 1,
            revision: revision,
            entries: Array(entries.prefix(maxEntries)),
            archived: Array(archived.prefix(maxEntries))
        )
        let encoder = JSONEncoder()
        func byteSize(_ doc: StashDocument) -> Int {
            (try? encoder.encode(doc.json).count) ?? 0
        }
        while byteSize(next) > maxChars, !next.archived.isEmpty {
            next.archived.removeLast()
        }
        while byteSize(next) > maxChars, next.entries.count > 1 {
            next.entries.removeLast()
        }
        return next
    }
}

extension AttachmentInfo {
    var stashJSON: JSONValue {
        .object([
            "id": .string(id),
            "name": .string(name),
            "size": .number(Double(max(0, size))),
            "type": .string(type)
        ])
    }
}

/// An attachment belonging to a unified Note, bridging local iPhone disk bytes and remote Mac attachment IDs.
public struct NoteAttachment: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var size: Int
    public var mimeType: String
    /// Filename inside the local Notes files directory, when bytes are persisted on iPhone.
    public var localFilename: String?
    /// Uploaded `AttachmentInfo` keyed by `Computer.id` on each synced Mac.
    public var remoteByComputer: [String: AttachmentInfo]

    public init(
        id: String = UUID().uuidString.lowercased(),
        name: String,
        size: Int,
        mimeType: String,
        localFilename: String? = nil,
        remoteByComputer: [String: AttachmentInfo] = [:]
    ) {
        self.id = id
        self.name = name
        self.size = size
        self.mimeType = mimeType
        self.localFilename = localFilename
        self.remoteByComputer = remoteByComputer
    }

    public var isImage: Bool { mimeType.hasPrefix("image/") }
}

/// Local iPhone-persisted note record (`notes.json`).
public struct LocalNoteRecord: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var text: String
    public var attachments: [NoteAttachment]
    public var chats: [JSONValue]?
    public var savedAt: Int64
    public var conversationId: String?
    /// Mac IDs that already received this exact `savedAt` version.
    public var syncedComputers: [String]
    /// Optional preferred Mac ID if the note was saved from a specific Mac context.
    public var preferredComputerID: String?

    public init(
        id: String = UUID().uuidString.lowercased(),
        text: String,
        attachments: [NoteAttachment] = [],
        chats: [JSONValue]? = nil,
        savedAt: Int64 = Int64(Date().timeIntervalSince1970 * 1000),
        conversationId: String? = nil,
        syncedComputers: [String] = [],
        preferredComputerID: String? = nil
    ) {
        self.id = id.lowercased()
        self.text = text
        self.attachments = attachments
        self.chats = chats
        self.savedAt = savedAt
        self.conversationId = conversationId
        self.syncedComputers = syncedComputers
        self.preferredComputerID = preferredComputerID
    }
}

/// Draft attachment held inside the New / Edit Note sheet before saving.
public struct NoteDraftAttachment: Identifiable, Hashable, Sendable {
    public var id: UUID
    public var name: String
    public var mimeType: String
    /// Raw bytes for a newly picked photo/file (or cached bytes for preview).
    public var data: Data?
    /// Set when editing a note and keeping an existing attachment intact.
    public var existing: NoteAttachment?

    public init(id: UUID = UUID(), name: String, mimeType: String, data: Data? = nil, existing: NoteAttachment? = nil) {
        self.id = id
        self.name = name
        self.mimeType = mimeType
        self.data = data
        self.existing = existing
    }

    public var isImage: Bool { mimeType.hasPrefix("image/") }
}

/// Unified Note presented in the iOS Notes overlay, deduplicated across iPhone and connected Macs.
public struct NoteItem: Identifiable, Hashable, Sendable {
    public var id: String
    public var text: String
    public var attachments: [NoteAttachment]
    public var chats: [JSONValue]?
    public var savedAt: Int64
    public var conversationId: String?
    public var isLocal: Bool
    /// Sorted IDs of Macs that currently hold this note.
    public var computerIDs: [String]
    public var pendingSync: Bool

    public init(
        id: String,
        text: String,
        attachments: [NoteAttachment],
        chats: [JSONValue]? = nil,
        savedAt: Int64,
        conversationId: String? = nil,
        isLocal: Bool,
        computerIDs: [String],
        pendingSync: Bool = false
    ) {
        self.id = id.lowercased()
        self.text = text
        self.attachments = attachments
        self.chats = chats
        self.savedAt = savedAt
        self.conversationId = conversationId
        self.isLocal = isLocal
        self.computerIDs = computerIDs
        self.pendingSync = pendingSync
    }

    public var savedAtDate: Date { Date(timeIntervalSince1970: Double(savedAt) / 1000) }
    public var imageAttachments: [NoteAttachment] { attachments.filter(\.isImage) }
    public var fileAttachments: [NoteAttachment] { attachments.filter { !$0.isImage } }
    public var hasImages: Bool { !imageAttachments.isEmpty }
    public var trimmedText: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    public var isSyncedAcrossDevices: Bool { isLocal && !computerIDs.isEmpty }
}

/// Pure merge engine: deduplicates notes by UUID across iPhone local disk and N connected Macs.
public enum StashMerge {
    public static func merge(
        local: [LocalNoteRecord],
        remoteByComputer: [String: [StashEntry]],
        deletedIDs: Set<String> = [],
        onlineComputerIDs: Set<String> = []
    ) -> [NoteItem] {
        struct Bucket {
            var id: String
            var text: String
            var attachments: [NoteAttachment]
            var chats: [JSONValue]?
            var savedAt: Int64
            var conversationId: String?
            var isLocal: Bool
            var computerIDs: Set<String>
            var pendingSync: Bool
        }

        var buckets: [String: Bucket] = [:]

        for record in local {
            let key = record.id.lowercased()
            if deletedIDs.contains(key) { continue }
            let syncedSet = Set(record.syncedComputers)
            let pending = !onlineComputerIDs.isEmpty && !onlineComputerIDs.isSubset(of: syncedSet)
            buckets[key] = Bucket(
                id: key,
                text: record.text,
                attachments: record.attachments,
                chats: record.chats,
                savedAt: record.savedAt,
                conversationId: record.conversationId,
                isLocal: true,
                computerIDs: syncedSet,
                pendingSync: pending
            )
        }

        for computerID in remoteByComputer.keys.sorted() {
            guard let entries = remoteByComputer[computerID] else { continue }
            for entry in entries {
                let key = entry.id.lowercased()
                if deletedIDs.contains(key) { continue }

                if var existing = buckets[key] {
                    existing.computerIDs.insert(computerID)
                    if entry.savedAt > existing.savedAt {
                        // Remote edit is newer: adopt its text and merge attachment references.
                        existing.text = entry.text
                        existing.savedAt = entry.savedAt
                        existing.chats = entry.chats ?? existing.chats
                        existing.conversationId = entry.conversationId ?? existing.conversationId
                        existing.attachments = mergeAttachments(primary: entry.attachments, primaryComputerID: computerID, fallback: existing.attachments)
                        existing.pendingSync = false
                    } else {
                        // Existing (local or newer Mac) stays primary: enrich remoteByComputer map.
                        existing.attachments = attachRemoteMappings(existing.attachments, from: entry.attachments, computerID: computerID)
                        if existing.chats == nil, let chats = entry.chats { existing.chats = chats }
                    }
                    buckets[key] = existing
                } else {
                    let mapped = entry.attachments.map { info in
                        NoteAttachment(
                            id: "\(key):\(info.id)",
                            name: info.name,
                            size: info.size,
                            mimeType: info.type,
                            localFilename: nil,
                            remoteByComputer: [computerID: info]
                        )
                    }
                    buckets[key] = Bucket(
                        id: key,
                        text: entry.text,
                        attachments: mapped,
                        chats: entry.chats,
                        savedAt: entry.savedAt,
                        conversationId: entry.conversationId,
                        isLocal: false,
                        computerIDs: [computerID],
                        pendingSync: false
                    )
                }
            }
        }

        return buckets.values
            .map { bucket in
                NoteItem(
                    id: bucket.id,
                    text: bucket.text,
                    attachments: bucket.attachments,
                    chats: bucket.chats,
                    savedAt: bucket.savedAt,
                    conversationId: bucket.conversationId,
                    isLocal: bucket.isLocal,
                    computerIDs: bucket.computerIDs.sorted(),
                    pendingSync: bucket.pendingSync
                )
            }
            .sorted { lhs, rhs in
                if lhs.savedAt != rhs.savedAt { return lhs.savedAt > rhs.savedAt }
                return lhs.id < rhs.id
            }
    }

    private static func attachRemoteMappings(_ existing: [NoteAttachment], from remote: [AttachmentInfo], computerID: String) -> [NoteAttachment] {
        var result = existing
        var usedRemote = Set<Int>()
        for i in result.indices {
            if result[i].remoteByComputer[computerID] != nil { continue }
            if i < remote.count, !usedRemote.contains(i),
               remote[i].name == result[i].name, remote[i].type == result[i].mimeType {
                result[i].remoteByComputer[computerID] = remote[i]
                usedRemote.insert(i)
            } else if let matchIndex = remote.indices.first(where: { !usedRemote.contains($0) && remote[$0].name == result[i].name && remote[$0].type == result[i].mimeType }) {
                result[i].remoteByComputer[computerID] = remote[matchIndex]
                usedRemote.insert(matchIndex)
            }
        }
        return result
    }

    private static func mergeAttachments(primary: [AttachmentInfo], primaryComputerID: String, fallback: [NoteAttachment]) -> [NoteAttachment] {
        var usedFallback = Set<Int>()
        return primary.enumerated().map { index, info in
            var matched: NoteAttachment?
            if index < fallback.count, !usedFallback.contains(index),
               fallback[index].name == info.name, fallback[index].mimeType == info.type {
                matched = fallback[index]
                usedFallback.insert(index)
            } else if let idx = fallback.indices.first(where: { !usedFallback.contains($0) && fallback[$0].name == info.name && fallback[$0].mimeType == info.type }) {
                matched = fallback[idx]
                usedFallback.insert(idx)
            }
            var remotes = matched?.remoteByComputer ?? [:]
            remotes[primaryComputerID] = info
            return NoteAttachment(
                id: matched?.id ?? info.id,
                name: info.name,
                size: info.size,
                mimeType: info.type,
                localFilename: matched?.localFilename,
                remoteByComputer: remotes
            )
        }
    }
}
