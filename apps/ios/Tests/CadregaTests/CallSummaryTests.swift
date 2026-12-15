import Foundation
import SwiftUI
import Testing
@testable import Cadrega

@Suite("Bot call summaries", .serialized)
@MainActor
struct CallSummaryTests {
    private let ref = ChatRef(computerID: "mac", conversationID: "c")

    private func notice(kind: String = "bot", revision: Double = 3, count: UInt = 1) throws -> TimelineItem {
        var card = try VoiceFixture.decode(VoiceCallCard.self, VoiceFixture.card)
        card.kind = kind
        card.entryCount = count
        return TimelineItem(id: "peer-assigned-id", conversationId: "c", kind: .notice, text: "Chiamata vocale", order: 2, seq: revision, call: card)
    }

    private func request(revision: Double = 3, count: UInt = 1) throws -> CallSummaryRequest {
        let item = try notice(revision: revision, count: count)
        let chat = try VoiceFixture.chat()
        return try #require(CallSummaryRequest(ref: ref, computerID: ref.computerID, chat: chat, item: item))
    }

    @Test func bothBotProjectionsKeepCardsInOrderWithoutATurn() throws {
        let chat = try VoiceFixture.chat()
        let card = try notice()
        let rows = [
            TimelineItem(id: "u", conversationId: "c", kind: .user, text: "Ciao", order: 1),
            card,
            TimelineItem(id: "t", conversationId: "c", kind: .tool, order: 3),
            TimelineItem(id: "u2", conversationId: "c", kind: .user, text: "A dopo", order: 4),
        ]
        for display in [BotDisplay.final, .messages] {
            let shown = BotTimeline.items(rows, turns: [:], display: display, chat: chat)
            #expect(shown.map(\.id) == ["u", card.id, "u2"])
            #expect(BotTimeline.rows(shown).contains(.notice(card)))
        }
        var state = TimelineState(conversationID: chat.id)
        for item in rows { state.apply(.itemStart(item)) }
        #expect(state.rows.map(\.id) == ["u", "work-t", "u2"])
        state.apply(.conversation(chat))
        #expect(state.rows.map(\.id) == ["u", card.id, "work-t", "u2"])
        #expect(state.botRows(display: .final).map(\.id) == ["u", card.id, "u2"])
    }

    @Test func rejectsHistoricalCardsEvenAsFailureNoticesOrInActivity() throws {
        let active = try VoiceFixture.chat()
        let otherChats: [Conversation?] = [
            nil, try VoiceFixture.chat(#""title":"Normale""#),
            try VoiceFixture.chat(#""group":{"members":["x"]}"#),
            try VoiceFixture.chat(#""bot":{},"group":{"members":[]}"#),
            try VoiceFixture.chat(#""bot":{},"botDeletedAt":0"#),
        ]
        let valid = try notice()
        func excluded(_ item: TimelineItem, _ chat: Conversation?) {
            var item = item
            item.status = .failed
            item.routine = ["id": "r"]
            for display in [BotDisplay.final, .messages] {
                #expect(BotTimeline.items([item], turns: [:], display: display, chat: chat).isEmpty)
            }
            var state = TimelineState(conversationID: item.conversationId)
            state.apply(.itemStart(item))
            #expect(state.rows(for: chat).isEmpty)
            #expect(CallSummaryRequest(ref: ref, computerID: "mac", chat: chat, item: item) == nil)
        }
        for chat in otherChats { excluded(valid, chat) }
        for kind in ["inline", "chat", "linked", "video", "callback", "future"] {
            excluded(try notice(kind: kind), active)
        }
        var child = valid
        child.parentItemId = "parent"
        excluded(child, active)
        child.parentItemId = nil
        child.agent = AgentLane(id: "a", name: nil)
        excluded(child, active)
        var wrong = valid
        wrong.conversationId = "another"
        excluded(wrong, active)
        #expect(CallSummaryRequest(ref: ref, computerID: "another-mac", chat: active, item: valid) == nil)
    }

    @Test func spokenMessagesAndBotToolReferencesRemainOrdinaryItems() throws {
        let page = try VoiceFixture.decode(TimelinePage.self, #"""
        {"items":[
         {"id":"u","conversationId":"c","kind":"user","voice":true,"voiceCallId":"v","text":"Chiamata vocale","saidAt":1.5},
         {"id":"a","conversationId":"c","kind":"assistant","voice":true,"text":"Ciao"},
         {"id":"n","conversationId":"c","kind":"notice","botMessage":{"call":"v","direction":"out"}},
         {"id":"bad-child","conversationId":"c","kind":"notice","agent":{},"call":\#(VoiceFixture.card)},
         {"id":"invalid","conversationId":"c","kind":"notice","title":"Chiamata","call":{"kind":"bot"}}],
         "turns":[]}
        """#)
        var state = TimelineState(conversationID: "c")
        state.merge(page, older: false)
        state.apply(.itemUpdate(conversationID: "c", itemID: "u", patch: ["title": "Ciao"]))
        #expect(state.rows.map(\.id) == ["u", "a", "n"])
        #expect(state.items.allSatisfy { $0.call == nil })
        #expect(state.items.first?.voiceCallId == "v" && state.items.first?.saidAt == 1.5)
        #expect(state.items.first?.voice == true)
    }

    @Test func startPatchAndReopenPreserveOneCardUntilBotDeletion() throws {
        let timeline = ChatTimeline(ref: ref)
        timeline.botDisplay = .final
        let wire = #"""
        {"type":"events","events":[
          {"type":"conversation","seq":1,"conversation":{"id":"c","provider":"codex","updatedAt":1,"bot":{}}},
          {"type":"item.start","seq":2,"item":{"id":"voice-call:c:v","conversationId":"c","kind":"notice","call":\#(VoiceFixture.card)}},
          {"type":"item.update","seq":3,"conversationId":"c","itemId":"voice-call:c:v","patch":{"title":"Chiamata"}}]}
        """#
        guard case .events(let initial) = Push.decode(text: wire) else { Issue.record("Missing events"); return }
        timeline.receive(initial)
        let first = try #require(timeline.state.items.first)
        var card = try #require(first.call)
        #expect(first.seq == 3 && card.summaryStatus == "pending")
        #expect(timeline.rows == [.notice(first)])
        #expect(TimelineState.patched(first, with: ["reactions": []])?.call == card)
        for (index, status) in ["ready", "unavailable"].enumerated() {
            card.summaryStatus = status
            card.title = status == "ready" ? "Prova di chiamata" : nil
            card.summary = status == "ready" ? "Testo breve." : nil
            let patch = try JSONValue.encoding(card).compactText
            let update = #"{"type":"item.update","seq":\#(index + 4),"conversationId":"c","itemId":"voice-call:c:v","patch":{"call":\#(patch)}}"#
            timeline.receive([try VoiceFixture.decode(SavedEvent.self, update)])
            timeline.showsActivity.toggle()
            guard case .notice(let item) = timeline.rows.first else { Issue.record("Card lost on update"); return }
            #expect(item.call == card && item.order == 2 && timeline.rows.count == 1)
        }
        // A stale page cannot put the old pending summary back.
        let page = try VoiceFixture.decode(TimelinePage.self, #"{"items":[\#(try JSONValue.encoding(first).compactText)]}"#)
        timeline.merge(page)
        #expect(timeline.state.items.first?.call == card)
        let gone = #"{"type":"conversation","seq":6,"conversation":{"id":"c","provider":"codex","updatedAt":2,"bot":{},"botDeletedAt":2}}"#
        timeline.receive([try VoiceFixture.decode(SavedEvent.self, gone)])
        #expect(timeline.rows.isEmpty)
        timeline.showsActivity = true
        #expect(timeline.rows.isEmpty)
    }

    @Test func headlineSeparatesSummaryFromOutcomeAndOmitsUnansweredDuration() throws {
        var card = try VoiceFixture.decode(VoiceCallCard.self, VoiceFixture.card)
        #expect(card.pillTitle == "Riepilogo in corso…" && card.pillDuration == "00:30")
        card.summaryStatus = "ready"
        card.summary = "  Prima riga.\nSeconda.  "
        #expect(card.pillTitle == "Prima riga.")
        card.title = "  Progetto demo  "
        card.durationMs = 3_728_500
        #expect(card.pillTitle == "Progetto demo" && card.pillDuration == "1:02:09")
        card.summaryStatus = "unavailable"
        #expect(card.summaryLine == "Riepilogo non disponibile.")
        card.status = "failed"
        card.durationMs = 0
        #expect(card.pillTitle == "Chiamata interrotta" && card.pillDuration == nil)
        card.durationMs = 45_000
        card.status = "missed"
        #expect(card.pillTitle == "Chiamata senza risposta" && card.pillDuration == nil)
        card.direction = "incoming"
        #expect(card.pillTitle == "Chiamata persa")
        card.status = "declined"
        #expect(card.pillTitle == "Chiamata rifiutata" && card.pillDuration == nil)
        card.status = "future"
        card.summaryStatus = "future"
        #expect(try JSONValue.encoding(card).decode(VoiceCallCard.self) == card)
    }

    @Test func transcriptOrdersSpokenLinesAndOmitsSystemAndBlankTextOnCopy() throws {
        let wire = #"""
        [{"id":"a","role":"assistant","text":"  A dopo.  ","at":3.5,"interrupted":true},
         {"id":"s","role":"system","text":"non copiare","at":1},
         {"id":"f","role":"unknown","text":"non copiare","at":3},
         {"id":"b","role":"assistant","text":" \n ","at":4},
         {"id":"u","role":"user","text":"  Ciao\n\n    \nDot  ","at":3.125,"partial":true}]
        """#
        let transcript = CallTranscript(try VoiceFixture.decode([VoiceCallEntry].self, wire))
        #expect(transcript.entries.map(\.id) == ["u", "a"])
        #expect(transcript.entries.first?.partial == true && transcript.entries.last?.interrupted == true)
        #expect(transcript.text(speaker: "Dot") == "Tu: Ciao Dot\nDot: A dopo.")
        #expect(CallTranscript([]).text(speaker: "Dot").isEmpty)
    }

    @Test func panoramicaRendersTheClosedPillEvenWithAnOpenTranscript() async throws {
        let mac = Computer(id: ref.computerID, name: "Mac", kind: .preview)
        let store = CallSummaryStore(ref: ref)
        let chat = try VoiceFixture.chat(#""bot":{"name":"Dot","color":"blue"}"#)
        var item = try notice(count: 2)
        item.call?.summaryStatus = "ready"
        item.call?.title = "Le date del viaggio"
        item.call?.summary = "Abbiamo scelto di partire sabato."
        let request = try #require(CallSummaryRequest(ref: ref, computerID: mac.id, chat: chat, item: item))
        func render(preview: Bool, name: String) throws -> CGSize {
            let pill = CallSummaryPill(request: request, computer: mac, store: store, speaker: "Dot",
                                       tint: UserBubbleTint.colors(for: chat, dark: false), preview: preview)
                .frame(width: 288).padding(16).background(Color.canvas)
                .environment(\.colorScheme, .light)
            let renderer = ImageRenderer(content: pill)
            renderer.scale = 2
            let image = try #require(renderer.uiImage)
            Attachment.record(try #require(image.pngData()), named: name + ".png")
            return image.size
        }
        let closed = try render(preview: false, name: "Pillola")
        store.setOpen(true, for: request)
        let preview = try render(preview: true, name: "Panoramica")
        #expect(preview == closed && store.content(for: request) == nil)
        await store.read(request) { _ in
            var record = try VoiceFixture.decode(VoiceCallRecord.self, VoiceFixture.record)
            record.entries[0].text = "Partiamo sabato?"
            record.entries.append(VoiceCallEntry(id: "a", role: "assistant", text: "Sabato va bene.", at: 150, interrupted: true))
            return record
        }?.value
        let open = try render(preview: false, name: "Trascrizione")
        #expect(open.width == closed.width && open.height > closed.height)
        #expect(try render(preview: true, name: "Panoramica con cache") == closed)
    }

    private actor Reader {
        var ids: [String] = []
        func fetch(_ id: String) throws -> VoiceCallRecord {
            ids.append(id)
            return try VoiceFixture.decode(VoiceCallRecord.self, VoiceFixture.record)
        }
    }

    @Test func cachedOnceAcrossRowRecyclingAndRefetchedForCountOrRevision() async throws {
        let reader = Reader()
        let store = CallSummaryStore(ref: ref)
        let current = try request()
        let fetch: @Sendable (String) async throws -> VoiceCallRecord = { try await reader.fetch($0) }
        #expect(store.read(current, fetch: fetch) == nil)
        store.setOpen(true, for: current)
        #expect(!store.isOpen(current, preview: true))
        let first = try #require(store.read(current, fetch: fetch))
        let duplicate = store.read(current, fetch: fetch)
        #expect(duplicate == first && store.content(for: current) == .loading)
        await first.value
        guard case .transcript(let transcript) = store.content(for: current) else {
            Issue.record("No transcript"); return
        }
        #expect(transcript.entries.first?.text == "Ciao")
        store.setOpen(false, for: current)
        store.setOpen(true, for: current)
        #expect(store.read(current, fetch: fetch) == nil)
        #expect(await reader.ids == ["v"])
        let recounted = try request(count: 2)
        let revised = try request(revision: 4, count: 2)
        for version in [recounted, revised] {
            #expect(store.isOpen(version) && store.content(for: version) == nil)
            await store.read(version, fetch: fetch)?.value
        }
        #expect(await reader.ids == ["v", "v", "v"])
        #expect(store.content(for: current) == nil)
    }

    @Test func missingRemoteEmptyAndErrorNeedAnExplicitRetry() async throws {
        let store = CallSummaryStore(ref: ref)
        let current = try request()
        store.setOpen(true, for: current)
        await store.read(current) { _ in throw CoreError.rejected("Chiamata non trovata.") }?.value
        #expect(store.content(for: current) == .missing)
        let automatic = store.read(current) { _ in throw CoreError.offline }
        #expect(automatic == nil && store.content(for: current) == .missing)
        await store.read(current, retry: true) { _ in throw CoreError.offline }?.value
        #expect(store.content(for: current) == .failed)
        let record = try VoiceFixture.decode(VoiceCallRecord.self, VoiceFixture.record)
        await store.read(current, retry: true) { _ in
            var empty = record
            empty.entries = []
            return empty
        }?.value
        #expect(store.content(for: current) == .transcript(CallTranscript([])))
        await store.read(current, retry: true) { _ in record }?.value
        #expect(store.content(for: current) == .transcript(CallTranscript(record.entries)))
    }

    @Test func wrongCallChatKindOrMacNeverRevealsAnyWords() async throws {
        let store = CallSummaryStore(ref: ref)
        let current = try request()
        store.setOpen(true, for: current)
        let record = try VoiceFixture.decode(VoiceCallRecord.self, VoiceFixture.record)
        var wrongChat = record
        wrongChat.conversationId = "other"
        var wrongID = record
        wrongID.id = "other"
        var linked = record
        linked.kind = "linked"
        var remote = record
        remote.remoteComputerPin = "elsewhere"
        for wrong in [wrongChat, wrongID, linked, remote] {
            await store.read(current, retry: true) { _ in wrong }?.value
            #expect(store.content(for: current) == .mismatch)
        }
        for other in [ChatRef(computerID: "other", conversationID: "c"), ChatRef(computerID: "mac", conversationID: "other")] {
            let differentStore = CallSummaryStore(ref: other)
            differentStore.setOpen(true, for: current)
            let task = differentStore.read(current) { _ in record }
            #expect(task == nil && !differentStore.isOpen(current))
        }
    }

    @Test func replacingAPendingRequestOrLeavingTheMacCancelsIt() async throws {
        let timeline = ChatTimeline(ref: ref)
        let store = timeline.callSummaries
        let first = try request()
        let next = try request(revision: 4)
        let record = try VoiceFixture.decode(VoiceCallRecord.self, VoiceFixture.record)
        store.setOpen(true, for: first)
        let started = AsyncStream<Void>.makeStream()
        let old = try #require(store.read(first) { _ in
            started.continuation.yield(())
            try? await Task.sleep(for: .seconds(3))
            return record
        })
        var iterator = started.stream.makeAsyncIterator()
        _ = await iterator.next()
        started.continuation.finish()
        await store.read(next) { _ in throw CoreError.offline }?.value
        await old.value
        #expect(old.isCancelled && store.content(for: next) == .failed && store.content(for: first) == nil)
        let inFlight = try #require(store.read(next, retry: true) { _ in record })
        timeline.isObserved = false
        await inFlight.value
        #expect(inFlight.isCancelled && store.content(for: next) == nil)
        timeline.stop()
        #expect(!store.isOpen(next))
    }
}
