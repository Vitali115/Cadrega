import SwiftUI

/// A message between this chat and a chat it started (or its starter), or between Bots, as a card
/// (apps/renderer/src/MessageBand.tsx): received at the leading edge, sent at the trailing one;
/// Orchestra's mark, who it is with, what it is (Compito, Risposta, Nota, Messaggio), its essence
/// in a line; a touch extends it to the whole report, and the peer's name opens that chat.
struct ChatMessageCard: View {
    var item: TimelineItem
    var computer: Computer?
    var open: (String) -> Void
    @State private var extended = false

    var body: some View {
        if let message = ChatMessage(item) {
            let peer = message.peers.first.flatMap { computer?.conversation($0) }
            let essence = message.essence
            HStack(spacing: 0) {
                if !message.incoming { Spacer(minLength: 36) }
                VStack(alignment: .leading, spacing: 8) {
                    head(message, peer)
                    if extended {
                        MarkdownView(text: message.text)
                        if message.cut || message.rest {
                            Text(message.incoming && (message.kind == .task || message.kind == .message) ? "Testo abbreviato" : "Il resto è nella chat")
                                .font(.system(size: 12))
                                .foregroundStyle(Color.inkTertiary)
                        }
                    } else {
                        Text(Inline.attributed(essence.title))
                            .font(.system(size: 15))
                            .foregroundStyle(Color.ink)
                            .lineLimit(3)
                    }
                    if item.status == .interrupted, message.incoming {
                        Label("Non consegnato", systemImage: "exclamationmark.triangle").font(.caption).foregroundStyle(.orange)
                    }
                }
                .padding(14)
                .frame(maxWidth: extended ? .infinity : 320, alignment: .leading)
                .background(Color.tile, in: .rect(cornerRadius: 18, style: .continuous))
                .overlay { RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(Color.hairline, lineWidth: 0.5) }
                .contentShape(.rect)
                .onTapGesture { withAnimation(.snappy) { extended.toggle() } }
                if message.incoming { Spacer(minLength: 36) }
            }
            .accessibilityElement(children: .combine)
            .accessibilityHint(extended ? "Chiude il messaggio" : "Mostra tutto il messaggio")
        }
    }

    private func head(_ message: ChatMessage, _ peer: Conversation?) -> some View {
        let bot = peer?.bot != nil
        let name = peer.map { $0.bot?.name.isEmpty == false ? $0.bot!.name : $0.displayTitle } ?? (message.peers.isEmpty ? "Chat" : "Chat avviata")
        return VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                if bot {
                    Image(systemName: message.incoming ? "arrow.down.left" : "arrow.up.right").font(.system(size: 11, weight: .semibold))
                } else {
                    OrchestraMarkView(size: 14, working: peer.map { $0.orchestra?.isLive == true || $0.runID != nil } ?? false)
                }
                if let peer, !bot { ProviderMark(provider: peer.provider, model: peer.model, size: 11) }
                Button {
                    if let id = peer?.id { open(id) }
                } label: {
                    Text(name).font(.system(size: 13, weight: .semibold)).multilineTextAlignment(.leading)
                }
                .buttonStyle(.plain)
                .disabled(peer == nil)
                .accessibilityHint("Apre la chat")
                if message.peers.count > 1 { Text(verbatim: "+\(message.peers.count - 1)").font(.system(size: 12)) }
                Spacer(minLength: 4)
                if let at = item.createdAt {
                    Text(at.date, format: .dateTime.hour().minute()).font(.system(size: 12).monospacedDigit()).foregroundStyle(Color.inkSecondary)
                }
                Image(systemName: "chevron.right")
                    .font(.system(size: 10, weight: .semibold))
                    .rotationEffect(.degrees(extended ? 90 : 0))
                    .foregroundStyle(Color.inkSecondary)
            }
            if peer?.orchestra?.role != nil || message.kind != nil {
                HStack(spacing: 6) {
                    if let role = peer?.orchestra?.role {
                        Text(role)
                            .font(.system(size: 11, weight: .medium))
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Color.tileRaised, in: .capsule)
                            .lineLimit(1)
                    }
                    if let kind = message.kind { Text(kind.label).font(.system(size: 12)) }
                }
            }
        }
        .foregroundStyle(Color.inkSecondary)
    }
}

/// A note of Orchestra's own in what the agent was sent («[Orchestra: …]», a task handed down by a
/// starter): Orchestra's mark and the note in a quiet line, a touch for all of it; what follows
/// the note (a started chat's answer, the task itself) as a report under it, never as the
/// person's bubble.
struct OrchestraNoticeRow: View {
    var item: TimelineItem
    var computer: Computer?
    var open: (String) -> Void
    @State private var extended = false

    var body: some View {
        if let notice = OrchestraNotice(item.text) {
            let named = computer?.conversations.first { chat in
                guard let link = chat.orchestra else { return false }
                return (notice.key != nil && link.key == notice.key) || (notice.title != nil && chat.title == notice.title && link.parent == item.conversationId)
            }
            VStack(alignment: .leading, spacing: 8) {
                Button {
                    withAnimation(.snappy) { extended.toggle() }
                } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 7) {
                        OrchestraMarkView(size: 14).alignmentGuide(.firstTextBaseline) { $0[.bottom] - 2 }
                        Text(notice.isTask ? "Compito dal suo avviatore" : "Orchestra").font(.system(size: 13, weight: .semibold))
                        Text(extended ? "" : notice.line).font(.system(size: 13)).lineLimit(1)
                        Spacer(minLength: 4)
                        Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold)).rotationEffect(.degrees(extended ? 90 : 0))
                    }
                    .foregroundStyle(Color.inkSecondary)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityHint(extended ? "Chiude la nota" : "Mostra tutta la nota")
                if extended {
                    Text(notice.note).font(.system(size: 13)).foregroundStyle(Color.inkSecondary).textSelection(.enabled)
                }
                if let named {
                    Button { open(named.id) } label: {
                        HStack(spacing: 6) {
                            ProviderMark(provider: named.provider, model: named.model, size: 12)
                            Text(named.displayTitle).font(.system(size: 14, weight: .medium)).lineLimit(1)
                            if let role = named.orchestra?.role { Text(role).font(.system(size: 12)).foregroundStyle(Color.inkSecondary) }
                            Image(systemName: "arrow.up.right").font(.system(size: 10, weight: .semibold)).foregroundStyle(Color.inkTertiary)
                        }
                        .foregroundStyle(Color.ink)
                        .padding(.horizontal, 10)
                        .frame(height: 30)
                        .background(Color.tile, in: .capsule)
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint("Apre la chat avviata")
                }
                if !notice.body.isEmpty {
                    VStack(alignment: .leading, spacing: 0) {
                        if extended { MarkdownView(text: notice.body) } else {
                            Text(Inline.attributed(ChatMessage.essence(notice.body).title)).font(.system(size: 15)).foregroundStyle(Color.ink).lineLimit(3)
                        }
                    }
                    .padding(.leading, 12)
                    .overlay(alignment: .leading) { Rectangle().fill(Color.hairline).frame(width: 2) }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/// A step that stands for a whole chat the agent started, or a call of Orchestra's tools: its
/// mark, beating while it runs, in place of a spinner or a wrench.
struct OrchestraStepMark: View {
    var item: TimelineItem
    var body: some View {
        OrchestraMarkView(size: 13, working: item.isRunning)
    }
}

extension TimelineItem {
    /// The record is Orchestra's: a started chat's row, or a call of its tools.
    var isOrchestraStep: Bool { activity?.chat != nil || activity?.orchestraTool != nil }
}
