import Foundation
import Testing
@testable import Cadrega

struct ContextUsageTests {
    @Test func timelinePageDecodesContextViewAndSelectsPercentage() throws {
        let chat = try JSONValue.object([
            "id": "c1",
            "title": "Chat",
            "cwd": "/repo",
            "provider": "claude",
            "model": "claude-opus-5-5",
            "state": "completed",
            "updatedAt": 1000,
        ]).decode(Conversation.self)

        let pageJSON: JSONValue = [
            "items": [],
            "turns": [],
            "context": [
                "seq": 10,
                "activeTurn": .null,
                "sessions": [[
                    "session": [
                        "bindingId": "b1",
                        "conversationId": "c1",
                        "provider": "claude",
                        "providerInstanceId": "claude:default",
                        "workspace": "/repo",
                        "generation": 1,
                        "nativeId": "n1",
                        "model": "claude-opus-5-5",
                    ],
                    "snapshot": [
                        "status": "observed",
                        "source": "provider",
                        "method": "claude-context-usage",
                        "measuredAt": 1700000000000,
                        "model": "claude-opus-5-5",
                        "selectedModel": "claude-opus-5-5",
                        "nativeSessionId": "n1",
                        "turnId": "t1",
                        "runId": "r1",
                        "sessionBindingId": "b1",
                        "sessionGeneration": 1,
                        "seq": 10,
                        "used": 152_000,
                        "capacity": 200_000,
                        "autoCompactThreshold": 168_000,
                        "autoCompactEnabled": true,
                        "categories": [
                            "systemPrompt": 12_000,
                            "conversation": 110_000,
                        ],
                    ],
                ]],
            ],
        ]

        let page = try pageJSON.decode(TimelinePage.self)
        let view = try #require(page.context)
        let display = ContextDisplay.select(
            view: view,
            conversation: chat,
            selection: ModelSelection(provider: .claude, model: "claude-opus-5-5")
        )
        #expect(display.reason == .reported)
        #expect(display.percent == 76)
        #expect(display.level == .high)
        #expect(display.showsPercentBesideRing)
        #expect(display.isSegmented)
        #expect(display.unattributedTokens == 30_000)
        #expect(ContextDisplay.formatTokens(152_000) == "152.0K")
        #expect(ContextDisplay.formatTokens(200_000, capacity: true) == "200K")
        #expect(ContextDisplay.formatTokens(1_000_000, capacity: true) == "1M")
    }

    @Test func contextViewReducesLiveSessionBoundAndContextUpdatedEvents() throws {
        let chat = try JSONValue.object([
            "id": "c1",
            "title": "Chat",
            "cwd": "/repo",
            "provider": "codex",
            "model": "gpt-5.5-codex",
            "state": "running",
            "runId": "run-1",
            "updatedAt": 1000,
        ]).decode(Conversation.self)

        let turnStarted = try JSONValue.object([
            "seq": 2,
            "type": "turn.started",
            "conversationId": "c1",
            "turn": [
                "id": "turn-1",
                "conversationId": "c1",
                "runId": "run-1",
                "status": "running",
                "selection": ["provider": "codex", "model": "gpt-5.5-codex", "effort": "high"],
            ],
        ]).decode(SavedEvent.self)

        let sessionBound = try JSONValue.object([
            "seq": 3,
            "type": "session.bound",
            "conversationId": "c1",
            "context": ["turnId": "turn-1", "runId": "run-1"],
            "session": [
                "bindingId": "bind-1",
                "conversationId": "c1",
                "provider": "codex",
                "providerInstanceId": "codex:default",
                "workspace": "/repo",
                "generation": 2,
                "nativeId": "nat-1",
                "model": "gpt-5.5-codex",
            ],
        ]).decode(SavedEvent.self)

        let updated = try JSONValue.object([
            "seq": 4,
            "type": "context.updated",
            "conversationId": "c1",
            "context": [
                "turnId": "turn-1",
                "runId": "run-1",
                "sessionBindingId": "bind-1",
                "sessionGeneration": 2,
            ],
            "observation": [
                "status": "observed",
                "source": "provider",
                "method": "codex-last-request",
                "measuredAt": 1700000001000,
                "model": "gpt-5.5-codex",
                "nativeSessionId": "nat-1",
                "used": 200_000,
                "capacity": 200_000,
                "categories": [:],
            ],
        ]).decode(SavedEvent.self)

        let view = ContextView.empty
            .applying(turnStarted)
            .applying(sessionBound)
            .applying(updated)

        let display = ContextDisplay.select(
            view: view,
            conversation: chat,
            selection: ModelSelection(provider: .codex, model: "gpt-5.5-codex")
        )
        #expect(display.percent == 100)
        #expect(display.level == .full)
        #expect(!display.historical)
    }

    @Test func contextDisplayMarksCompactedAndModelChanged() throws {
        let chat = try JSONValue.object([
            "id": "c1",
            "title": "Chat",
            "cwd": "/repo",
            "provider": "claude",
            "model": "claude-sonnet-5-5",
            "state": "completed",
            "updatedAt": 1000,
        ]).decode(Conversation.self)

        let session = ContextSession(bindingId: "b1", conversationId: "c1", provider: .claude, workspace: "/repo", generation: 1, model: "claude-opus-5-5")
        let obs = ContextObservation(status: "observed", source: "provider", model: "claude-opus-5-5", used: 50_000, capacity: 200_000)
        let snap = ContextSnapshot(observation: obs, selectedModel: "claude-opus-5-5", turnId: "t1", runId: "r1", sessionBindingId: "b1", sessionGeneration: 1, seq: 5)
        let view = ContextView(sessions: [ContextSessionEntry(session: session, snapshot: snap)], activeTurn: nil, seq: 5)

        // Switching to a different model hides the stale percentage until confirmed.
        let changed = ContextDisplay.select(view: view, conversation: chat, selection: ModelSelection(provider: .claude, model: "claude-sonnet-5-5"))
        #expect(changed.reason == .modelChanged)
        #expect(changed.percent == nil)

        // Invalidated (compacted) snapshot reports compacted state.
        let compactedObs = ContextObservation(status: "invalidated", source: "provider", method: "compaction", model: "claude-opus-5-5", used: nil, capacity: 200_000)
        let compactedSnap = ContextSnapshot(observation: compactedObs, selectedModel: "claude-opus-5-5", turnId: "t2", runId: "r2", sessionBindingId: "b1", sessionGeneration: 1, seq: 6)
        let compactedView = ContextView(sessions: [ContextSessionEntry(session: session, snapshot: compactedSnap)], activeTurn: nil, seq: 6)
        let compacted = ContextDisplay.select(view: compactedView, conversation: chat, selection: ModelSelection(provider: .claude, model: "claude-opus-5-5"))
        #expect(compacted.reason == .compacted)
        #expect(compacted.percent == nil)
    }
}
