import Observation
import SwiftUI

/// A starter unfolds when the person taps its Orchestra badge.
@MainActor
@Observable
final class OrchestraFolds {
    static let shared = OrchestraFolds()
    private var opened: Set<String> = []

    func isOpen(_ entry: ChatEntry) -> Bool {
        opened.contains(entry.id)
    }

    func toggle(_ entry: ChatEntry) {
        if opened.contains(entry.id) { opened.remove(entry.id) } else { opened.insert(entry.id) }
    }
}

/// Orchestra at a starter's row end, as the desktop's sidebar draws it (`EndOrchestra`): the mark
/// cut to its ink and its number (what waits for the person, else the chats not ended, else how
/// many there were); amber while something waits for the person, beating while one works. A touch
/// opens or folds the chats under the row.
struct OrchestraBadge: View {
    var entry: ChatEntry
    @State private var folds = OrchestraFolds.shared

    var body: some View {
        if let mark = entry.orchestra {
            let active = mark.active > 0 || mark.working
            let ended = active ? entry.started.filter {
                [.completed, .failed, .interrupted].contains($0.state)
            }.count : 0
            Button {
                withAnimation(.snappy) { folds.toggle(entry) }
            } label: {
                HStack(spacing: 4) {
                    OrchestraMarkView(size: 13, working: mark.working, ink: true)
                    Text(verbatim: "\(mark.number)")
                        .font(.system(size: 13, weight: active ? .semibold : .regular).monospacedDigit())
                    if ended > 0 {
                        Image(systemName: "checkmark")
                            .font(.system(size: 9, weight: .semibold))
                        Text(verbatim: "\(ended)")
                            .font(.system(size: 13).monospacedDigit())
                            .foregroundStyle(mark.wants ? Color.inkSecondary : Color.white.opacity(0.65))
                    }
                }
                .foregroundStyle(mark.wants ? Color.amber : active ? Color.white : Color.inkSecondary)
                .padding(.horizontal, 7)
                .frame(height: 24)
                .background(active && !mark.wants ? Color(white: 0.16) : Color.tile, in: .capsule)
                .contentShape(.capsule)
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(Self.spoken(mark) + (ended > 0 ? ", \(ended) terminate" : ""))
            .accessibilityHint(folds.isOpen(entry) ? "Chiude le chat avviate" : "Mostra le chat avviate")
        }
    }

    static func spoken(_ mark: OrchestraIndicator) -> String {
        if mark.forYou > 0 { return "Orchestra: \(mark.forYou) \(mark.forYou == 1 ? "aspetta" : "aspettano") te" }
        if mark.active > 0 { return "Orchestra: \(mark.active) chat al lavoro" }
        return "Orchestra: \(mark.count) chat avviate"
    }
}

/// A child row shows its run status, provider and role underneath its starter.
struct StartedChatRow: View {
    var chat: StartedChat
    let computerID: String
    var modelLabel: String
    /// More quiet in the drawer, where rows are single lines.
    var compact = false

    @ViewBuilder private var statusMark: some View {
        switch chat.state {
        case .running: RunDotsIndicatorView(kind: .running(RunSlotKey(computerID: computerID, chat: chat.conversation)))
        case .failed: RunDotsIndicatorView(kind: .failed)
        case .interrupted: RunDotsIndicatorView(kind: .stopped)
        case .completed: RunDotsIndicatorView(kind: .done)
        default: StartedStateMark(state: chat.state, size: compact ? 13 : 15)
        }
    }

    var body: some View {
        HStack(alignment: .top, spacing: 9) {
            statusMark
                .frame(width: 20, height: 20)
            VStack(alignment: .leading, spacing: 2) {
                Text(chat.conversation.displayTitle)
                    .font(.system(size: compact ? 15 : 16))
                    .foregroundStyle(Color.ink)
                    .lineLimit(1)
                HStack(spacing: 5) {
                    ProviderMark(provider: chat.conversation.provider, model: chat.conversation.model, size: 11)
                    if !chat.label.isEmpty {
                        Text(chat.label).lineLimit(1)
                        Text("·").foregroundStyle(Color.inkTertiary)
                    }
                    Text(chat.state.word)
                        .foregroundStyle(chat.state == .approval ? Color.amber : chat.state == .failed ? Color.red : Color.inkSecondary)
                        .lineLimit(1)
                    if !compact, !modelLabel.isEmpty {
                        Text("·").foregroundStyle(Color.inkTertiary)
                        Text(modelLabel).lineLimit(1)
                    }
                }
                .font(.system(size: 13))
                .foregroundStyle(Color.inkSecondary)
            }
            Spacer(minLength: 4)
        }
        .padding(.leading, CGFloat(chat.depth) * 16)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(chat.conversation.displayTitle), \(chat.label), \(chat.state.word)")
        .accessibilityHint("Apre la chat avviata")
    }
}

/// A started chat's state as a sign: Orchestra's mark, beating while it works and still while it
/// waits; amber when it asks, red when it failed, quiet when it has ended.
struct StartedStateMark: View {
    var state: StartedState
    var size: CGFloat = 15

    var body: some View {
        switch state {
        case .running: OrchestraMarkView(size: size, working: true).foregroundStyle(Color.ink)
        case .queued, .waiting: OrchestraMarkView(size: size).foregroundStyle(Color.inkSecondary)
        case .approval: Image(systemName: "questionmark.bubble.fill").font(.system(size: size - 3)).foregroundStyle(Color.amber)
        case .failed: Image(systemName: "xmark.octagon.fill").font(.system(size: size - 3)).foregroundStyle(.red)
        case .interrupted: Image(systemName: "stop.circle").font(.system(size: size - 2)).foregroundStyle(Color.inkTertiary)
        case .completed: Image(systemName: "checkmark").font(.system(size: size - 5, weight: .semibold)).foregroundStyle(Color.inkTertiary)
        case .idle, .detached: OrchestraMarkView(size: size).foregroundStyle(Color.inkTertiary)
        }
    }
}

/// A row's signs at its end, in the desktop's order: the pull request, then Orchestra.
struct ChatRowSigns: View {
    var entry: ChatEntry
    var body: some View {
        HStack(spacing: 6) {
            if let pr = entry.pullRequest { PullRequestBadge(pr: pr, count: entry.pullRequests) }
            OrchestraBadge(entry: entry)
        }
    }
}
