import Foundation

/// A Bot's chat as the desktop draws it (packages/client/src/bot-timeline.ts): a projection over the
/// same journal where tool results and reasoning stay in history, and only what is said remains.

/// `final` waits for each turn's answer; `messages` shows every text the Bot says, each when whole.
public enum BotDisplay: String, Sendable, Hashable {
    case final
    case messages

    /// As the desktop picks it: «final» only when the Bot asks for it.
    public init(_ profile: BotProfile?) {
        self = profile?.display == "final" ? .final : .messages
    }
}

extension Conversation {
    /// Groups share the Bot tab, but never its call history.
    public var showsCallCards: Bool { bot != nil && !isGroup && botDeletedAt == nil }
}

public enum BotTimeline {
    /// Shared by both projections and by the row. A peer can assign a random journal item id.
    public static func callCard(_ item: TimelineItem, in chat: Conversation?) -> VoiceCallCard? {
        guard let chat, chat.showsCallCards, !chat.id.isEmpty, item.conversationId == chat.id,
              !item.isChild, item.kind == .notice, let call = item.call, call.kind == "bot",
              (1...200).contains(call.callId.utf16.count) else { return nil }
        return call
    }

    /// A message to or from another Bot: a line in the chat, never a bubble.
    public static func isBotMessage(_ item: TimelineItem) -> Bool {
        item.botMessage != nil && (item.kind == .user || item.kind == .notice)
    }

    /// A question open while it waits, or a trace when abandoned. Once answered, the `answer:`
    /// user record carries the exchange in its place.
    static func openQuestion(_ item: TimelineItem) -> Bool {
        item.kind != .user && (item.questionnaireState == "pending" || item.questionnaireState == "interrupted")
    }

    /// A routine's own ending (`routine_finish`), however a provider names the call.
    static func routineFinish(_ item: TimelineItem) -> Bool {
        func ends(_ text: String, separators: [String]) -> Bool {
            guard text.hasSuffix("routine_finish") else { return false }
            let head = text.dropLast("routine_finish".count)
            return head.isEmpty || separators.contains { head.hasSuffix($0) }
        }
        return ends(item.activity?.tool ?? "", separators: ["__", "."]) || ends(item.title, separators: ["__"])
    }

    /// Each run's turn, by run id (the desktop keys its turns so).
    public static func turnsByRun(_ turns: [String: Turn]) -> [String: Turn] {
        var byRun: [String: Turn] = [:]
        for turn in turns.values where !turn.runId.isEmpty {
            if let known = byRun[turn.runId], (known.startedAt ?? 0) > (turn.startedAt ?? 0) { continue }
            byRun[turn.runId] = turn
        }
        return byRun
    }

    /// The records a Bot's chat shows: what the person wrote, the Bot's messages (each turn's answer,
    /// or every completed message), open questions, lines with other Bots and routines, and the
    /// notices of a failure.
    public static func items(_ items: [TimelineItem], turns byRun: [String: Turn], display: BotDisplay = .final, chat: Conversation? = nil) -> [TimelineItem] {
        var shown = Set<String>()
        var runs: [String] = []
        var byRunItems: [String: [TimelineItem]] = [:]
        for item in items where !item.isChild && item.call == nil {
            if byRunItems[item.runId] == nil { runs.append(item.runId) }
            byRunItems[item.runId, default: []].append(item)
        }
        for runID in runs {
            let run = byRunItems[runID] ?? []
            if display == .messages {
                // Commentary is the point here: short texts, often, each arriving whole.
                for item in run where item.kind == .assistant && item.status == .completed && !item.displayText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    shown.insert(item.id)
                }
                continue
            }
            guard byRun[runID]?.status == .completed else { continue }
            let messages = run.filter { $0.kind == .assistant && $0.status == .completed }
            let explicit = messages.filter { $0.responsePhase == "final" }
            if !explicit.isEmpty {
                for message in explicit { shown.insert(message.id) }
                continue
            }
            // A terminal tool without an answer must not turn an earlier commentary into one.
            guard let last = messages.last, last.responsePhase != "commentary" else { continue }
            let after = run.filter { $0.order > last.order }
            // A routine's own ending (routine_finish) after its report is no further work.
            if last.responsePhase != "final", after.contains(where: { ($0.kind == .tool && !routineFinish($0)) || $0.kind == .user }) { continue }
            shown.insert(last.id)
            if let message = last.native?.messageId {
                for item in messages where item.native?.messageId == message && item.responsePhase != "commentary" { shown.insert(item.id) }
            }
        }
        return items.filter { item in
            guard !item.isChild else { return false }
            if item.call != nil { return callCard(item, in: chat) != nil }
            return item.kind == .user
                || shown.contains(item.id)
                || openQuestion(item)
                || isBotMessage(item)
                // A routine's lines (its creation, a change, a run's opening): one quiet line each.
                || item.routine != nil
                || (item.kind == .notice && (item.status == .failed || item.status == .interrupted) && item.questionnaire == nil)
        }
    }

    /// What the Bot is doing now, in the chat's own words: the latest root record still running
    /// names the activity; between two of them the model is thinking.
    public static func activity(_ items: [TimelineItem], runID: String?, phase: String? = nil) -> String {
        guard let runID, !runID.isEmpty else { return "" }
        guard let current = items.last(where: { $0.runId == runID && !$0.isChild && $0.status == .running }) else {
            return phase == "waiting_for_agents" ? "In attesa…" : "Sta pensando…"
        }
        let a = current.activity
        let files = (a?.files ?? []).map { ($0.path as NSString).lastPathComponent }.filter { !$0.isEmpty }.joined(separator: ", ")
        let queries = (a?.queries ?? []).filter { !$0.isEmpty }.joined(separator: ", ")
        switch current.kind {
        case .reasoning: return "Sta pensando…"
        case .assistant: return "Sta scrivendo…"
        case .user, .notice: return "Sta lavorando…"
        default: break
        }
        switch a?.kind {
        case "approval": return a?.decision == "pending" ? "Aspetto la tua risposta" : "Sta lavorando…"
        case "command": return "Sta eseguendo \(brief(a?.command ?? current.title))"
        case "file.read": return "Sta leggendo \(files.isEmpty ? brief(current.title) : files)"
        case "file.change": return a?.scope == "turn" ? "Sta lavorando…" : "Sta modificando \(files.isEmpty ? brief(current.title) : files)"
        case "search": return queries.isEmpty ? "Sta cercando nei file" : "Sta cercando \(queries)"
        case "web": return queries.isEmpty ? "Sta cercando sul web" : "Sta cercando sul web \(queries)"
        case "mcp": return "Sta usando \(a?.tool ?? a?.server ?? brief(current.title))"
        case "agent": return "Aspetta i sottoagenti…"
        case "compaction": return "Sta riordinando il contesto…"
        case "plan": return "Sta aggiornando il piano…"
        case "image": return "Sta guardando un'immagine"
        default:
            if let tool = a?.tool, !tool.isEmpty { return "Sta usando \(tool)" }
            let title = brief(current.title)
            return "Sta usando \(title.isEmpty ? "uno strumento" : title)"
        }
    }

    /// One line of a label: the first line of a command, cut where it stops reading.
    static func brief(_ text: String) -> String {
        let line = (text.split(separator: "\n", omittingEmptySubsequences: false).first.map(String.init) ?? "").trimmingCharacters(in: .whitespaces)
        return line.count > 48 ? String(line.prefix(47)) + "…" : line
    }

    /// The projection as rows: Bot-to-Bot lines folded between two bubbles, routines and failures
    /// as quiet notices, questions as cards.
    public static func rows(_ items: [TimelineItem]) -> [TimelineRow] {
        var rows: [TimelineRow] = []
        for item in items {
            if item.call != nil || item.routine != nil || isBotMessage(item) {
                rows.append(.notice(item))
            } else if openQuestion(item) || (item.questionnaire != nil && item.kind != .user) {
                rows.append(.question(item))
            } else {
                switch item.kind {
                case .user: rows.append(.user(item))
                case .assistant: rows.append(.assistant(item))
                default: rows.append(.notice(item))
                }
            }
        }
        return rows
    }
}

extension TimelineState {
    /// A Bot's chat, as its projection shows it.
    public func botRows(display: BotDisplay, chat: Conversation? = nil) -> [TimelineRow] {
        BotTimeline.rows(BotTimeline.items(items, turns: BotTimeline.turnsByRun(turns), display: display, chat: chat ?? conversation))
    }

    /// What the Bot is doing in `runID`, or nothing when no run is going.
    public func botActivity(runID: String?) -> String {
        guard let runID, !runID.isEmpty else { return "" }
        let phase = BotTimeline.turnsByRun(turns)[runID]?.phase
        return BotTimeline.activity(items, runID: runID, phase: phase)
    }
}
