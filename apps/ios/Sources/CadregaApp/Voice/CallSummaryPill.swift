import SwiftUI

extension VoiceCallCard {
    var pillTitle: String {
        let noun = videoEnabled ? "Videochiamata" : "Chiamata"
        switch outcome {
        case "missed": return direction == "incoming" ? "\(noun) persa" : "Chiamata senza risposta"
        case "declined": return "\(noun) rifiutata"
        case "failed": return "\(noun) interrotta"
        default: break
        }
        if summaryStatus == "pending" { return "Riepilogo in corso…" }
        var topic = title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if topic.isEmpty, summaryStatus == "ready" {
            topic = summary?.trimmingCharacters(in: .whitespacesAndNewlines)
                .split(whereSeparator: \.isNewline).first.map(String.init) ?? ""
        }
        guard !topic.isEmpty else { return videoEnabled ? "Videochiamata" : "Chat vocale" }
        return topic.count > 120 ? String(topic.prefix(119)) + "…" : topic
    }

    var pillDuration: String? {
        guard outcome == "ended" || outcome == "failed", durationMs > 0, JSONValue.isWireNumber(durationMs) else { return nil }
        let seconds = Int((durationMs / 1000).rounded())
        guard seconds > 0 else { return nil }
        let clock = String(format: "%02d:%02d", seconds / 60 % 60, seconds % 60)
        return seconds >= 3600 ? "\(seconds / 3600):\(clock)" : clock
    }

    var summaryLine: String? {
        if summaryStatus == "unavailable" { return "Riepilogo non disponibile." }
        guard summaryStatus == "ready", let summary = summary?.trimmingCharacters(in: .whitespacesAndNewlines),
              !summary.isEmpty, summary != pillTitle else { return nil }
        return summary
    }
}

/// A finished call expands in its journal position. Panoramica only draws the still, even when
/// the full chat has an expanded card for this call in the same pooled session.
struct CallSummaryPill: View {
    let request: CallSummaryRequest
    let computer: Computer
    let store: CallSummaryStore
    let speaker: String
    let tint: UserBubbleTint.Colors?
    let preview: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var copied = false

    private var card: VoiceCallCard { request.card }
    private var expanded: Bool { store.isOpen(request, preview: preview) }

    var body: some View {
        Group {
            if preview {
                line
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            } else if expanded {
                details
                    .onAppear { read() }
                    .onChange(of: request) { old, _ in
                        store.cancel(old)
                        read()
                    }
                    .onDisappear { store.cancel(request) }
            } else {
                Button { store.setOpen(true, for: request) } label: { line }
                    .accessibilityHint("Mostra la trascrizione")
            }
        }
        .buttonStyle(.plain)
        .frame(maxWidth: .infinity)
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.18), value: expanded)
    }

    private var line: some View {
        HStack(spacing: 7) {
            Image(systemName: "waveform").accessibilityHidden(true)
            Text(card.pillTitle)
                .fontWeight(.medium)
                .lineLimit(expanded ? nil : 1)
            if let time = card.pillDuration {
                Text("· \(time)").monospacedDigit().fixedSize()
            }
        }
        .font(.subheadline)
        .foregroundStyle(Color.inkSecondary)
        .padding(.horizontal, expanded ? 0 : 14)
        .padding(.vertical, 8)
        .background(expanded ? Color.clear : Color.pill, in: .capsule)
        .frame(minHeight: 44)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }

    private var details: some View {
        let content = store.content(for: request)
        return VStack(spacing: 12) {
            HStack(spacing: 2) {
                if case .transcript(let transcript) = content, !transcript.entries.isEmpty {
                    Button {
                        UIPasteboard.general.string = transcript.text(speaker: speaker)
                        copied = true
                    } label: {
                        Image(systemName: copied ? "checkmark" : "doc.on.doc").frame(width: 44, height: 44)
                    }
                    .accessibilityLabel(copied ? "Trascrizione copiata" : "Copia trascrizione")
                    .task(id: copied) {
                        guard copied else { return }
                        try? await Task.sleep(for: .milliseconds(1600))
                        copied = false
                    }
                }
                Button(action: close) { line.frame(maxWidth: .infinity) }
                    .accessibilityHint("Chiudi la trascrizione")
                Button(action: close) {
                    Image(systemName: "xmark").frame(width: 44, height: 44)
                }
                .accessibilityLabel("Chiudi la trascrizione")
            }
            .foregroundStyle(Color.inkSecondary)
            if let summary = card.summaryLine {
                Text(summary).font(.subheadline).foregroundStyle(Color.inkSecondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            switch content {
            case .loading, nil:
                ProgressView("Carico la trascrizione…").controlSize(.small)
            case .transcript(let transcript) where !transcript.entries.isEmpty:
                ForEach(transcript.entries) { entry in bubble(entry) }
            case .transcript:
                note("Questa chiamata non ha una trascrizione.")
            case .missing:
                note("La trascrizione non è su questo Mac. Se hai chiamato da un altro Computer, apri la chiamata lì.")
            case .mismatch:
                note("La trascrizione ricevuta non corrisponde a questa chiamata.")
            case .failed:
                note("Non riesco a leggere la trascrizione su questo Mac.")
            }
        }
        .padding(.horizontal, 12)
        .padding(.top, 4)
        .padding(.bottom, 14)
        .background(Color.tile, in: .rect(cornerRadius: 22))
    }

    private func bubble(_ entry: VoiceCallEntry) -> some View {
        let user = entry.role == "user"
        let fill = user ? (tint.map { Color(hex: $0.fill) } ?? Color.tileRaised) : Color.canvas
        let ink = user ? (tint.map { Color(hex: $0.text) } ?? Color.onUserBubble) : Color.ink
        return HStack {
            if user { Spacer(minLength: 32) }
            VStack(alignment: .leading, spacing: 4) {
                Text(entry.text).font(.callout)
                    .accessibilityLabel("\(user ? "Tu" : speaker), \(entry.text)")
                if entry.partial == true { Text("Parziale").font(.caption.italic()) }
                if entry.interrupted == true { Text("Interrotta").font(.caption.italic()) }
            }
            .foregroundStyle(ink)
            .padding(.horizontal, 13)
            .padding(.vertical, 9)
            .background(fill, in: .rect(cornerRadius: 17))
            .accessibilityElement(children: .combine)
            if !user { Spacer(minLength: 32) }
        }
    }

    private func note(_ text: String) -> some View {
        VStack(spacing: 2) {
            Text(text).font(.subheadline).multilineTextAlignment(.center).foregroundStyle(Color.inkSecondary)
            Button { read(retry: true) } label: {
                Label("Riprova", systemImage: "arrow.clockwise").frame(minHeight: 44)
            }
            .font(.subheadline.weight(.medium))
        }
    }

    private func read(retry: Bool = false) {
        guard expanded, computer.id == request.ref.computerID else { return }
        let client = computer.client
        store.read(request, retry: retry) { id in
            guard let client else { throw CoreError.offline }
            return try await client.voiceCallGet(callID: id)
        }
    }

    private func close() {
        store.setOpen(false, for: request)
        copied = false
    }
}
