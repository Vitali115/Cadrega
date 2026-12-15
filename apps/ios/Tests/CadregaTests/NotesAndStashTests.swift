import Foundation
import Testing
@testable import Cadrega

@Suite("Notes & Stash")
struct NotesAndStashTests {
    @Test("StashEntry encodes wire JSON matching Core Zod schema (explicit conversationId: null, integer timestamps, chats preserved)")
    func wireEncodingMatchesCoreContract() throws {
        let att = AttachmentInfo(id: "att-1", name: "shot.png", size: 2048, type: "image/png")
        let chatRef: JSONValue = .object(["conversationId": .string("c1"), "title": .string("Design")])
        let entry = StashEntry(
            id: "A1B2C3D4-E5F6-4789-ABCD-0123456789AB",
            text: "Nota di prova",
            attachments: [att],
            chats: [chatRef],
            savedAt: 1_733_300_000_000,
            conversationId: nil
        )
        let doc = StashDocument(
            version: 1,
            revision: 4,
            entries: [entry],
            archived: [ArchivedStashEntry(entry: entry, archivedAt: 1_733_300_050_000)]
        )

        let data = try JSONEncoder().encode(doc.json)
        let raw = try JSONSerialization.jsonObject(with: data) as! [String: Any]
        #expect(raw["version"] as? Int == 1)
        #expect(raw["revision"] as? Int == 4)

        let entries = try #require(raw["entries"] as? [[String: Any]])
        #expect(entries.count == 1)
        #expect(entries[0]["id"] as? String == "a1b2c3d4-e5f6-4789-abcd-0123456789ab")
        #expect(entries[0]["conversationId"] is NSNull)
        #expect(entries[0]["savedAt"] as? Int64 == 1_733_300_000_000)
        #expect((entries[0]["chats"] as? [[String: Any]])?.count == 1)

        // Decodes back into StashDocument cleanly.
        let decoded = try JSONDecoder().decode(StashDocument.self, from: data)
        #expect(decoded.version == 1)
        #expect(decoded.revision == 4)
        #expect(decoded.entries.count == 1)
        #expect(decoded.entries[0].conversationId == nil)
        #expect(decoded.entries[0].attachments == [att])
        #expect(decoded.archived.count == 1)
        #expect(decoded.archived[0].archivedAt == 1_733_300_050_000)
    }

    @Test("StashDocument.fitted drops archived first, then oldest entries under byte budget")
    func fittedRespectsLimits() {
        let big = String(repeating: "a", count: 800)
        let entries = (0..<5).map { i in
            StashEntry(text: "\(i)-\(big)", savedAt: Int64(1000 - i))
        }
        let archived = (0..<5).map { i in
            ArchivedStashEntry(entry: StashEntry(text: "arch-\(i)-\(big)", savedAt: Int64(500 - i)), archivedAt: 600)
        }
        let doc = StashDocument(version: 1, revision: 2, entries: entries, archived: archived)
        let fitted = doc.fitted(maxChars: 2500, maxEntries: 3)
        #expect(fitted.archived.isEmpty)
        #expect(fitted.entries.count <= 3)
        #expect(fitted.entries.count >= 1)
        #expect(fitted.entries[0].text.hasPrefix("0-"))
    }

    @Test("StashMerge deduplicates UUIDs across local iPhone + multiple Macs and merges remote attachment maps")
    func mergeDeduplicatesAndEnriches() {
        let sharedID = "11111111-2222-4333-8444-555555555555"
        let localAtt = NoteAttachment(
            id: "local-att-1",
            name: "photo.jpg",
            size: 1200,
            mimeType: "image/jpeg",
            localFilename: "local-att-1.jpg",
            remoteByComputer: ["mbp": AttachmentInfo(id: "mbp-att", name: "photo.jpg", size: 1200, type: "image/jpeg")]
        )
        let local = [
            LocalNoteRecord(id: sharedID, text: "Testo unificato", attachments: [localAtt], savedAt: 2000, syncedComputers: ["mbp"]),
            LocalNoteRecord(id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", text: "Eliminata", savedAt: 1500)
        ]
        let remoteMiniEntry = StashEntry(
            id: sharedID.uppercased(),
            text: "Testo vecchio",
            attachments: [AttachmentInfo(id: "mini-att", name: "photo.jpg", size: 1200, type: "image/jpeg")],
            savedAt: 1900
        )
        let macOnly = StashEntry(
            id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            text: "Creata su Mac mini",
            savedAt: 3000
        )

        let merged = StashMerge.merge(
            local: local,
            remoteByComputer: ["mini": [remoteMiniEntry, macOnly]],
            deletedIDs: ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"],
            onlineComputerIDs: ["mbp", "mini"]
        )

        #expect(merged.count == 2)
        // Newest first
        #expect(merged[0].id == "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb")
        #expect(merged[0].isLocal == false)
        #expect(merged[0].computerIDs == ["mini"])

        // Deduplicated shared note keeps newer local text and both Mac attachment IDs
        let shared = merged[1]
        #expect(shared.id == sharedID)
        #expect(shared.text == "Testo unificato")
        #expect(shared.isLocal == true)
        #expect(shared.computerIDs == ["mbp", "mini"])
        #expect(shared.attachments.count == 1)
        #expect(shared.attachments[0].remoteByComputer["mbp"]?.id == "mbp-att")
        #expect(shared.attachments[0].remoteByComputer["mini"]?.id == "mini-att")
    }

    @Test("NotesStore persists notes and real image bytes to local disk and reloads cleanly")
    @MainActor
    func localDiskRoundTripAndCleanup() async throws {
        let tempDir = FileManager.default.temporaryDirectory.appendingPathComponent("cadrega-notes-test-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let hub = ComputerHub(store: .memory, notesStorage: .directory(tempDir))
        let imageBytes = DemoArt.png(seed: 3, width: 64, height: 64)
        #expect(!imageBytes.isEmpty)

        let created = await hub.notes.createNote(
            text: "Appunto offline con foto",
            attachments: [NoteDraftAttachment(name: "schermata.png", mimeType: "image/png", data: imageBytes)],
            hub: hub
        )
        let note = try #require(created)
        #expect(note.attachments.count == 1)
        let filename = try #require(note.attachments[0].localFilename)
        let fileURL = tempDir.appendingPathComponent("files/\(filename)")
        #expect(FileManager.default.fileExists(atPath: fileURL.path))

        // Reload in a brand-new NotesStore instance pointing to the same directory.
        let reloaded = NotesStore(storage: .directory(tempDir))
        #expect(reloaded.items.count == 1)
        #expect(reloaded.items[0].id == note.id)
        #expect(reloaded.items[0].text == "Appunto offline con foto")
        let restoredBytes = await reloaded.fullData(for: reloaded.items[0].attachments[0], hub: hub)
        #expect(restoredBytes == imageBytes)

        // Delete removes note and deletes file on disk.
        await reloaded.deleteNote(id: note.id, hub: hub)
        #expect(reloaded.items.isEmpty)
        #expect(!FileManager.default.fileExists(atPath: fileURL.path))
    }

    @Test("ComposerModel.insertNote appends text without overwriting draft and attaches photos")
    @MainActor
    func insertNoteIntoComposer() async throws {
        let hub = ComputerHub.preview()
        let computer = try #require(hub.computers.first)
        let composer = ComposerModel(computerID: computer.id)
        composer.text = "Bozza già scritta"

        let note = try #require(hub.notes.items.first(where: { $0.hasImages }))
        await composer.insertNote(note, notes: hub.notes, on: computer, in: hub)

        #expect(composer.text.hasPrefix("Bozza già scritta"))
        #expect(composer.text.contains(note.trimmedText))
        #expect(composer.attachments.count == note.attachments.count)
        #expect(composer.attachments.allSatisfy { $0.uploaded != nil })
    }

    @Test("UserBubble.shouldCollapse collapses long or multi-line user messages and keeps short ones intact")
    @MainActor
    func userBubbleCollapseThreshold() {
        #expect(UserBubble.shouldCollapse("Ciao!") == false)
        #expect(UserBubble.shouldCollapse("Linea 1\nLinea 2\nLinea 3") == false)
        #expect(UserBubble.shouldCollapse(String(repeating: "a", count: UserBubble.collapseCharThreshold)) == false)
        #expect(UserBubble.shouldCollapse(String(repeating: "a", count: UserBubble.collapseCharThreshold + 1)) == true)
        #expect(UserBubble.shouldCollapse((1...7).map { "Riga \($0)" }.joined(separator: "\n")) == true)
    }

    @MainActor @Test func outboxUpdatedPushSyncsLiveEditsAndClearsSentRows() {
        let computer = Computer(id: "mac-1", name: "Mac", kind: .preview)
        let added = Push.decode(text: #"{"type":"events","events":[{"seq":1,"type":"outbox.updated","conversationId":"c1","message":{"id":"q1","conversationId":"c1","text":"Prima bozza","state":"queued","revision":1}}]}"#)
        computer.apply(added)
        #expect(computer.queued(for: "c1").map(\.text) == ["Prima bozza"])

        // Live edit on desktop bumps revision and updates text in place
        let edited = Push.decode(text: #"{"type":"events","events":[{"seq":2,"type":"outbox.updated","conversationId":"c1","message":{"id":"q1","conversationId":"c1","text":"Bozza corretta","state":"queued","revision":2}}]}"#)
        computer.apply(edited)
        #expect(computer.queued(for: "c1").map(\.text) == ["Bozza corretta"])

        // Stale older revision must never overwrite newer text
        computer.apply(added)
        #expect(computer.queued(for: "c1").map(\.text) == ["Bozza corretta"])

        // Terminal "sent" removes row from pending outbox immediately
        let sent = Push.decode(text: #"{"type":"events","events":[{"seq":3,"type":"outbox.updated","conversationId":"c1","message":{"id":"q1","conversationId":"c1","text":"Bozza corretta","state":"sent","revision":3}}]}"#)
        computer.apply(sent)
        #expect(computer.queued(for: "c1").isEmpty)
    }

    @Test func timelineHidesWithdrawnSteeringAndFlagsAwaitingInput() throws {
        var state = TimelineState(conversationID: "c1")
        let awaitingJSON = #"{"id":"u1","conversationId":"c1","kind":"user","text":"Aspetta un attimo","status":"completed","order":1,"seq":1,"userInput":{"queueId":"q1","delivery":"input_channel","awaiting":true}}"#
        let withdrawnJSON = #"{"id":"u2","conversationId":"c1","kind":"user","text":"Ritirato prima della lettura","status":"completed","order":2,"seq":2,"userInput":{"queueId":"q2","delivery":"withdrawn"}}"#
        let u1 = try JSONDecoder().decode(TimelineItem.self, from: Data(awaitingJSON.utf8))
        let u2 = try JSONDecoder().decode(TimelineItem.self, from: Data(withdrawnJSON.utf8))

        #expect(u1.userInputAwaiting == true)
        #expect(u1.isWithdrawnUserInput == false)
        #expect(u2.isWithdrawnUserInput == true)

        state.apply(.itemStart(u1), seq: 1)
        state.apply(.itemStart(u2), seq: 2)
        let rowIDs = state.rows.map(\.id)
        #expect(rowIDs == ["u1"])
    }
}
