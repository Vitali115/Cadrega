import Foundation

struct VoiceInstant: Sendable {
    let uptime: Double
    let epoch: Double
    static var now: Self {
        Self(uptime: Double(DispatchTime.now().uptimeNanoseconds) / 1e6, epoch: Date().timeIntervalSince1970 * 1_000)
    }
}

/// Bracket mobile.capabilities with VoiceInstant.now. The Mac sampled its epoch
/// somewhere inside that RTT. Never use a wall clock adjustment as elapsed time.
struct VoiceClock: Sendable {
    private let anchor: VoiceInstant
    private let offset: Double
    private(set) var uncertainty: Double
    private(set) var trusted: Bool

    init(sent: VoiceInstant, coreEpoch: Double, received: VoiceInstant) {
        let rtt = received.uptime - sent.uptime
        let valid = (0...60_000).contains(rtt) && (0...9e15).contains(coreEpoch)
        anchor = received
        offset = valid ? coreEpoch - (sent.uptime + received.uptime) / 2 : received.epoch - received.uptime
        uncertainty = valid ? rtt / 2 + 1 : 0
        trusted = valid && abs(received.epoch - sent.epoch - rtt) <= 50
    }

    /// Older Mac or lost timing evidence. Transcripts still work, consent cannot.
    init(uncalibrated now: VoiceInstant = .now) {
        anchor = now
        offset = now.epoch - now.uptime
        uncertainty = 0
        trusted = false
    }

    mutating func observe(_ now: VoiceInstant) {
        let elapsed = now.uptime - anchor.uptime
        if elapsed < 0 || abs(now.epoch - anchor.epoch - elapsed) > 50 { trusted = false }
    }

    /// A later probe can disprove the original mapping (Mac wall clock jump).
    /// Never re-date samples already in flight or restore consent mid-call.
    mutating func verify(against sample: VoiceClock) {
        let bound = margin(at: sample.anchor.uptime) + sample.uncertainty
        if !sample.trusted || abs(offset - sample.offset) > bound { trusted = false }
    }

    mutating func invalidate() { trusted = false }

    func epoch(_ uptime: Double) -> Double { max(0, uptime + offset) }

    func margin(at uptime: Double) -> Double {
        // Allow for oscillator drift between measurements.
        uncertainty + abs(uptime - anchor.uptime) * 0.0001
    }
}

struct VoiceSpeechEvidence {
    struct Start {
        let uptime: Double?
        let overlap: Bool
    }

    private var voiceEnded = -Double.infinity
    private var boundary = -Double.infinity
    private var words: [(text: String, at: Double)] = []

    mutating func markBoundary(at now: Double) { boundary = max(now, boundary) }
    mutating func ended(at now: Double) { voiceEnded = max(now, voiceEnded) }

    mutating func remember(_ text: String, at now: Double) {
        words.append((text, now))
        if words.count > 12 { words.removeFirst() }
    }

    func start(micOrigin: Double?, audioStart: Double?, now: Double, playing: Bool) -> Start {
        guard let micOrigin, let audioStart, audioStart >= 0, micOrigin + audioStart <= now else {
            return Start(uptime: nil, overlap: true)
        }
        let uptime = micOrigin + audioStart
        return Start(uptime: uptime, overlap: playing || uptime - voiceEnded < 500)
    }

    func heard(_ text: String, start: Start?, clock: VoiceClock) -> VoiceRealtimeEvent {
        guard let start, let at = start.uptime, clock.trusted else { return .heard(text: text, overVoice: true) }
        let earliest = at - clock.margin(at: at)
        let over = start.overlap || earliest <= boundary || earliest - voiceEnded < 500 || likeVoice(text, since: at - 30_000)
        return .heard(text: text, overVoice: over, startedAt: clock.epoch(earliest))
    }

    private func likeVoice(_ text: String, since: Double) -> Bool {
        func tokens(_ text: String) -> [Substring] {
            text.lowercased().folding(options: .diacriticInsensitive, locale: nil)
                .split { !$0.isLetter && !$0.isNumber }.filter { $0.utf16.count >= 4 }
        }
        let heard = tokens(text)
        guard heard.count >= 2 else { return false }
        return words.contains { item in
            guard item.at >= since else { return false }
            let said = Set(tokens(item.text))
            return heard.filter(said.contains).count * 5 >= heard.count * 3
        }
    }
}
