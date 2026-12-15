import SwiftUI

/// Home's top Bots section, matching Desktop's `BotSidebar` (`apps/renderer/src/bots/BotSidebar.tsx`):
/// pinned Bots as a centered 3-column avatar grid on top, remaining Bots as compact rows underneath
/// with last message preview, live/unread dots, optional Mac symbol, and long-press Pin/Unpin menu.
struct HomeBotsSection: View {
    var split: BotSidebarSplit
    var onOpen: (BotEntry) -> Void
    var onTogglePin: (BotEntry) -> Void
    var onToggleRead: (BotEntry) -> Void

    @Environment(ComputerHub.self) private var hub

    @State private var voiceBot: BotVoiceSection.Target?
    private var multiMac: Bool { hub.computers.count > 1 }
    private static let unreadBlue = Color(hex: 0x3C94FC)

    private var tileRows: [[BotEntry]] {
        stride(from: 0, to: split.tiles.count, by: 3).map { start in
            Array(split.tiles[start..<min(start + 3, split.tiles.count)])
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if !split.tiles.isEmpty {
                VStack(spacing: 12) {
                    ForEach(Array(tileRows.enumerated()), id: \.offset) { _, row in
                        HStack(alignment: .top, spacing: 8) {
                            ForEach(row) { entry in
                                pinnedTile(entry)
                            }
                        }
                        .frame(maxWidth: .infinity)
                    }
                }
                .padding(.top, 6)
                .padding(.bottom, split.rows.isEmpty ? 6 : 12)
            }

            if !split.rows.isEmpty {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(split.rows) { entry in
                        botRow(entry)
                    }
                }
            }
        }
        .padding(.bottom, 6)
        .sheet(item: $voiceBot) { BotVoiceSection(target: $0) }
        .animation(.spring(response: 0.36, dampingFraction: 0.86), value: split.tiles.map(\.id))
        .animation(.spring(response: 0.36, dampingFraction: 0.86), value: split.rows.map(\.id))
    }

    // MARK: Pinned Tile (66pt Bot Cubo + name)

    private func pinnedTile(_ entry: BotEntry) -> some View {
        let computer = hub.computer(entry.computerID)
        return Button {
            onOpen(entry)
        } label: {
            VStack(spacing: 6) {
                BotAvatar(entry: entry, computer: computer, size: 66, live: true)
                    .overlay(alignment: .bottomTrailing) { BotStatusDot(entry: entry, size: 11, ring: .canvas) }
                    .overlay(alignment: .topTrailing) {
                        // By the cube's top corner, where the round face's edge used to be.
                        if entry.unseen {
                            Circle()
                                .fill(Self.unreadBlue)
                                .frame(width: 9, height: 9)
                                .overlay { Circle().stroke(Color.canvas, lineWidth: 1.5) }
                                .offset(x: -1, y: 2)
                                .accessibilityLabel("Da leggere")
                        }
                    }
                Text(entry.name)
                    .font(.system(size: 15, weight: entry.unseen ? .semibold : .regular))
                    .foregroundStyle(Color.ink)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
            .frame(minWidth: 84, maxWidth: 108)
            .padding(.horizontal, 4)
            .padding(.vertical, 4)
            .contentShape(.rect(cornerRadius: 12))
        }
        .buttonStyle(SidebarRowStyle())
        .contextMenu { botMenu(entry) }
        .accessibilityLabel(entry.name)
        .accessibilityHint("Apre il Bot")
    }

    // MARK: Unpinned Row (42pt Bot Cubo + name + Mac icon + snippet)

    private func botRow(_ entry: BotEntry) -> some View {
        let computer = hub.computer(entry.computerID)
        let snippet = entry.snippet
        return Button {
            onOpen(entry)
        } label: {
            HStack(spacing: 12) {
                BotAvatar(entry: entry, computer: computer, size: 42, live: true)
                    .overlay(alignment: .bottomTrailing) { BotStatusDot(entry: entry, size: 9, ring: .canvas) }

                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 6) {
                        Text(entry.name)
                            .font(.system(size: 17.5, weight: entry.unseen ? .semibold : .medium))
                            .foregroundStyle(Color.ink)
                            .lineLimit(1)
                        if multiMac, let computer {
                            Image(systemName: computer.symbol)
                                .font(.system(size: 11))
                                .foregroundStyle(Color.inkTertiary)
                                .accessibilityLabel(computer.name)
                        }
                    }
                    if !snippet.isEmpty {
                        Text(snippet)
                            .font(.system(size: 15))
                            .foregroundStyle(Color.inkSecondary)
                            .lineLimit(1)
                            .truncationMode(.tail)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                if entry.unseen {
                    Circle()
                        .fill(Self.unreadBlue)
                        .frame(width: 7.5, height: 7.5)
                        .accessibilityLabel("Da leggere")
                }
            }
            .padding(.vertical, 6)
            .frame(minHeight: 56)
            .contentShape(.rect)
        }
        .buttonStyle(SidebarRowStyle())
        .contextMenu { botMenu(entry) }
        .accessibilityLabel(entry.name)
        .accessibilityHint("Apre il Bot")
    }

    @ViewBuilder private func botMenu(_ entry: BotEntry) -> some View {
        Button {
            onTogglePin(entry)
        } label: {
            Label(entry.pinned ? "Rimuovi dai fissati" : "Fissa", systemImage: entry.pinned ? "pin.slash" : "pin")
        }
        if entry.conversation.showsCallCards {
            Button("Voce del Bot", systemImage: "waveform") { voiceBot = .init(id: entry.ref) }
        }
        if entry.unseen {
            Button {
                onToggleRead(entry)
            } label: { Label("Segna come letto", systemImage: "envelope.open") }
        } else {
            Button {
                onToggleRead(entry)
            } label: { Label("Segna come non letto", systemImage: "envelope.badge") }
        }
        Divider()
        Button {
            UIPasteboard.general.string = entry.conversation.id
        } label: { Label("Copia ID conversazione", systemImage: "doc.on.doc") }
    }
}
