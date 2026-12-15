import Foundation

/// The last words of a chat's live row: what the run is doing now, as the desktop says it
/// (packages/client/src/work-log.ts `runStatus` and `activityPhrase`). A tool at work says so in
/// the present tense; otherwise the model is thinking or writing.
public enum RunStatus {
    public static func words(_ items: [TimelineItem], phase: String? = nil, runID: String? = nil) -> String {
        if phase == "waiting_for_agents" { return "In attesa" }
        let active = items.last { $0.status == .running && !$0.isChild && (runID == nil || $0.runId.isEmpty || $0.runId == runID) }
        guard let active, active.kind != .reasoning else { return "Thinking" }
        if active.kind == .assistant { return "Writing" }
        guard active.kind == .tool else { return "Working" }
        let (verb, detail) = phrase(active)
        return detail.isEmpty ? verb : "\(verb) \(oneLine(detail))"
    }

    /// A tool at work, as a verb and what it works on.
    static func phrase(_ item: TimelineItem) -> (verb: String, detail: String) {
        let a = item.activity
        let files = (a?.files ?? []).map { ($0.path as NSString).lastPathComponent }.filter { !$0.isEmpty }.joined(separator: ", ")
        switch a?.kind {
        case "approval":
            let verb = a?.decision == "pending" ? "Approval required" : a?.decision == "allowed" ? "Approved" : a?.decision == "denied" ? "Denied" : "Approval interrupted"
            return (verb, item.title)
        case "command": return ("Running", a?.command ?? item.title)
        case "file.read": return ("Reading", files.isEmpty ? item.title : files)
        case "file.change": return a?.scope == "turn" ? ("Updated", "turn diff") : ("Editing", files.isEmpty ? item.title : files)
        case "search": return ("Searching", a?.queries?.isEmpty == false ? a!.queries!.joined(separator: ", ") : "workspace")
        case "web": return ("Searching web", a?.queries?.joined(separator: ", ") ?? "")
        case "agent": return (item.title.isEmpty ? "Agent" : item.title, a?.agentStatus == "unobserved" ? "completion not reported" : (a?.agentStatus ?? item.status.rawValue))
        case "compaction": return ("Compacting", "context")
        case "plan": return ("Updating", "plan")
        default: return ("Using", item.title.isEmpty ? "a tool" : item.title)
        }
    }

    /// One line of at most 120 characters: a command keeps its head.
    static func oneLine(_ text: String) -> String {
        let line = text.split(whereSeparator: \.isNewline).first.map(String.init) ?? ""
        return line.count > 120 ? String(line.prefix(119)) + "…" : line
    }
}
