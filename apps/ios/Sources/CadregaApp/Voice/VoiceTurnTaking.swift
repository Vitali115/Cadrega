import Foundation

/// One value per call. Times are monotonic milliseconds supplied by the caller.
/// The transport wakes at nextDeadline, and reports generation, tools and
/// outstanding playback independently (response.done does not drain a speaker).
struct VoiceTurnTaking {
    enum Cue { case progress, check, goodbye }
    enum Event {
        case start, stop, tick, created, speech(Bool), transcript(String), mic(rms: Double)
        case settled(reply: Bool = false, cancelled: Bool = false)
        case note(callID: String, VoiceCallNote)
    }
    enum Action: Equatable {
        case speak([VoiceCallNote], Cue? = nil)
        case working(Bool), cancelIdleEnd
    }

    let callID: String
    init(callID: String) { self.callID = callID }

    private static let graceMS = 420.0
    private static let workDelays = [13_000.0, 25_000, 45_000]
    private(set) var nextDeadline: Double?
    private(set) var userSpeaking = false
    var workBusy: Bool { work != nil }
    var awaitingResponse: Bool { requested != nil }
    func hasSeen(_ note: VoiceCallNote) -> Bool { seen.contains(note.id) }
    private var active = false
    private var work: String?
    private var questions = Set<String>()
    private var pending: [VoiceCallNote] = []
    private var delivering: [VoiceCallNote] = []
    private var seen = Set<String>()
    private var progress: VoiceCallNote?
    private var reported = Set<String>()
    private var followUp = false
    private var grace: Double?
    private var requested: Double?
    private var onset: Double?
    private var loud = false
    private var quietSince = 0.0
    private var paused = false
    private var checked = false
    private var idleEnd = false

    mutating func step(_ event: Event, at now: Double, playing: Bool = false, busy: Bool = false) -> [Action] {
        var actions: [Action] = []
        if let grace, now >= grace { self.grace = nil }
        if let onset, now >= onset { self.onset = nil }
        if let requested, now >= requested {
            self.requested = nil
            quietSince = now
        }
        switch event {
        case .start:
            active = true
            quietSince = now
        case .stop:
            active = false
            nextDeadline = nil
            grace = nil
            onset = nil
            requested = nil
            return []
        case .tick: break
        case .mic(let rms):
            if active && !userSpeaking && !playing {
                let above = rms > 0.03
                if above && !loud && onset == nil { onset = now + Self.graceMS }
                loud = above
            }
        case .speech(let speaking):
            onset = nil
            loud = false
            if speaking {
                userSpeaking = true
                quietSince = now
                paused = false
                checked = false
                cancelEnd(&actions)
                followUp = false
                grace = nil
                retry()
                requested = nil
            } else if userSpeaking {
                userSpeaking = false
                quietSince = now
                grace = now + Self.graceMS
            }
        case .transcript(let text):
            personSpoke(text, now, &actions)
        case .created:
            requested = nil
            grace = nil
            followUp = false
            quietSince = now
        case .settled(let reply, let cancelled):
            if cancelled { retry() }
            quietSince = now
            if reply && !userSpeaking { followUp = true }
        case .note(let id, let note):
            if callID == id && seen.insert(note.id).inserted {
                receive(note, now, &actions)
                cancelEnd(&actions)
            }
        }
        nextDeadline = [grace, onset, requested].compactMap { $0 }.min()
        guard active, !idleEnd, !userSpeaking, nextDeadline == nil, !playing, !busy else { return actions }
        delivering.removeAll()
        if !pending.isEmpty || followUp {
            let notes = pending
            pending.removeAll()
            actions.append(.speak(notes))
            if followUp || notes.contains(where: \.speak) {
                followUp = false
                delivering = notes.filter {
                    $0.kind == "question" || $0.kind == "result" || $0.kind == "resume" || ($0.kind == nil && $0.speak)
                }
                request(now)
                return actions
            }
        }
        guard questions.isEmpty else { return actions }
        let delay: Double
        if workBusy {
            guard reported.count < Self.workDelays.count, let progress, !reported.contains(progress.text) else { return actions }
            delay = Self.workDelays[reported.count]
        } else {
            delay = checked ? 22_000 : 28_000
        }
        let deadline = quietSince + max(delay, paused ? 90_000 : 0)
        guard now >= deadline else {
            nextDeadline = deadline
            return actions
        }
        paused = false
        if workBusy, let progress {
            reported.insert(progress.text)
            actions.append(.speak([progress], .progress))
        } else if !checked {
            checked = true
            actions.append(.speak([], .check))
        } else {
            idleEnd = true
            actions.append(.speak([], .goodbye))
        }
        request(now)
        return actions
    }

    private mutating func request(_ now: Double) {
        requested = now + 5_000
        nextDeadline = requested
    }

    private mutating func retry() {
        pending.insert(contentsOf: delivering, at: 0)
        delivering.removeAll()
    }

    private mutating func cancelEnd(_ actions: inout [Action]) {
        guard idleEnd else { return }
        idleEnd = false
        actions.append(.cancelIdleEnd)
    }

    private mutating func personSpoke(_ text: String, _ now: Double, _ actions: inout [Action]) {
        quietSince = now
        checked = false
        cancelEnd(&actions)
        paused = text.range(
            of: #"\b(?:aspetta(?: un (?:secondo|attimo|momento))?|dammi un (?:attimo|secondo|momento)|un attimo|wait a (?:second|moment)|give me a (?:second|moment)|hold on)\b"#,
            options: [.regularExpression, .caseInsensitive]
        ) != nil
    }

    private mutating func receive(_ note: VoiceCallNote, _ now: Double, _ actions: inout [Action]) {
        switch note.kind {
        case "work", "progress":
            let run = note.runId ?? ""
            if work != run {
                work = run
                reported.removeAll()
                progress = nil
                checked = false
                quietSince = now
                actions.append(.working(true))
            }
            if note.kind == "progress" { progress = note }
        case "resolved":
            if let question = note.questionId {
                questions.remove(question)
                pending.removeAll { ($0.questionId ?? $0.id) == question }
                delivering.removeAll { ($0.questionId ?? $0.id) == question }
            }
            quietSince = now
        default:
            if (note.kind == "idle" || note.kind == "result") && (note.runId == nil || work == note.runId) {
                work = nil
                progress = nil
                actions.append(.working(false))
            }
            if note.kind == "question" {
                questions.insert(note.questionId ?? note.id)
                progress = nil
            }
            if note.kind == "typed" { personSpoke(note.text, now, &actions) }
            quietSince = now
            checked = false
            if note.kind != "idle" && (note.speak || note.kind != "question") { pending.append(note) }
        }
    }
}

/// A Core-approved end is irrevocable. An idle goodbye can still yield to the
/// person. Finishing the response, hearing the samples and committing the final
/// transcript to the Mac are three separate events.
struct VoiceFarewell {
    enum State { case normal, armed, goodbye, draining, committing, done }
    private(set) var state: State = .normal
    private(set) var idle = false
    private(set) var deadline: Double?

    mutating func arm() {
        guard state == .normal else { return }
        state = .armed
    }
    mutating func begin(at now: Double, idle: Bool) {
        self.idle = idle
        state = .goodbye
        deadline = now + 5_000
    }
    mutating func cancelIdle() {
        if idle && state != .done { self = Self() }
    }
    mutating func responseDone() {
        if state == .goodbye { state = .draining }
    }
    mutating func shouldCommit(at now: Double, drained: Bool) -> Bool {
        guard state == .draining && drained || deadline.map({ now >= $0 }) == true else { return false }
        state = .committing
        deadline = nil
        return true
    }
    mutating func committed() -> Bool {
        guard state == .committing else { return false }
        state = .done
        return true
    }
}
