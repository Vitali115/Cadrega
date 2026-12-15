import SwiftUI

/// The Bot tab: every Bot of every Mac, and only the Bots. A tap on one opens its chat on the tab's
/// own stack (`router.activeBot = ref`, then `router.botsPath.append(ref)`), with the standard Back
/// to come back here; the tab never jumps straight into a chat.
struct BotHomeScreen: View {
    @Environment(AppRouter.self) private var router

    @State private var pickerDetent: PresentationDetent = UserDefaults.standard.bool(forKey: "ui.botPicker") ? .large : .medium

    var body: some View {
        @Bindable var router = router
        BotListView { open($0) }
            .navigationTitle("Bot")
            // Home's and the Hub's bar: the drawer on the left, the title in the middle, the Macs on the right.
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { DrawerButton() }
                ToolbarItem(placement: .principal) {
                    Text("Bot")
                        .font(.system(size: 18, weight: .semibold))
                        .tracking(-0.36)
                        .foregroundStyle(Color.ink)
                        .accessibilityAddTraits(.isHeader)
                }
                ToolbarItem(placement: .topBarTrailing) { ComputersStatusButton() }
            }
            .sheet(isPresented: $router.showingBotPicker) {
                NavigationStack {
                    BotListView { ref in
                        router.showingBotPicker = false
                        router.activeBot = ref
                        router.botsPath = NavigationPath([ref])
                    }
                    .navigationTitle("I tuoi Bot")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button(role: .cancel) { router.showingBotPicker = false } label: { Image(systemName: "xmark") }
                        }
                    }
                }
                .presentationDetents([.medium, .large], selection: $pickerDetent)
                .presentationDragIndicator(.visible)
            }
    }

    /// The navigation contract: the Bot tapped becomes the one in front, and its chat is pushed on
    /// the Bot tab's stack (`ConversationScreen(ref:)` through `cadregaDestinations`).
    private func open(_ ref: ChatRef) {
        router.activeBot = ref
        router.botsPath.append(ref)
    }
}

/// The Bot in front, as a pill at the top of its chat: its face, its name, and the way to every
/// other Bot of every Mac.
struct BotSwitcherButton: View {
    var ref: ChatRef
    var name: String
    var computer: Computer?
    @Environment(ComputerHub.self) private var hub
    @Environment(AppRouter.self) private var router

    var body: some View {
        let entry = BotLists.entries(hub.computers.map(\.botSource)).first { $0.ref == ref }
        Button { router.showingBotPicker = true } label: {
            HStack(spacing: 8) {
                if let entry { BotAvatar(entry: entry, computer: computer, size: 32, live: true) }
                VStack(alignment: .leading, spacing: 0) {
                    Text(name).font(.system(size: 16, weight: .semibold)).lineLimit(1)
                    if hub.computers.count > 1, let computer {
                        Text(computer.name).font(.system(size: 11)).foregroundStyle(Color.inkSecondary).lineLimit(1)
                    }
                }
                Image(systemName: "chevron.down").font(.system(size: 11, weight: .semibold)).foregroundStyle(Color.inkSecondary)
            }
            .foregroundStyle(Color.ink)
            .padding(.horizontal, 6)
        }
        .accessibilityLabel("\(name). Cambia Bot")
    }
}

/// Every connected Mac's Bots: the pinned ones first as a grid of large live faces (Home's and the
/// desktop sidebar's pins), then the others as rich rows, those that wait for the person first,
/// then those at work. Searching shows every match as a row.
struct BotListView: View {
    var pick: (ChatRef) -> Void
    @Environment(ComputerHub.self) private var hub
    @Environment(AppRouter.self) private var router
    @State private var query = ""
    @State private var haptic = 0
    @State private var voiceBot: BotVoiceSection.Target?
    @State private var filter: String?

    private var multiMac: Bool { hub.computers.count > 1 && filter == nil }
    private static let columns = Array(repeating: GridItem(.flexible(), spacing: 10, alignment: .top), count: 3)

    var body: some View {
        let sources = hub.computers.map(\.botSource)
        let all = BotLists.entries(sources, on: filter)
        let split = BotLists.sidebar(sources, on: filter)
        let searching = !query.trimmingCharacters(in: .whitespaces).isEmpty
        let found = searching ? BotLists.search(all, query: query) : []
        Group {
            if hub.computers.isEmpty {
                EmptyComputersView()
            } else {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 10) {
                        if hub.computers.count > 1 {
                            MacFilterRow(selection: $filter).padding(.horizontal, -16).padding(.bottom, 6)
                        }
                        if !all.isEmpty, !searching { BotSummary(entries: all) }
                        if searching {
                            ForEach(found) { card($0) }
                        } else {
                            if !split.tiles.isEmpty {
                                header("Fissati", count: split.tiles.count)
                                LazyVGrid(columns: Self.columns, spacing: 10) {
                                    ForEach(split.tiles) { tile($0) }
                                }
                                if !split.rows.isEmpty { header("Altri Bot", count: split.rows.count) }
                            }
                            ForEach(split.rows) { card($0) }
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.top, 4)
                    .padding(.bottom, 24)
                    .animation(.snappy, value: searching ? found.map(\.id) : split.tiles.map(\.id) + split.rows.map(\.id))
                }
                .overlay {
                    if all.isEmpty {
                        ContentUnavailableView {
                            Label("Nessun Bot", systemImage: "bubbles.and.sparkles")
                        } description: {
                            Text(filter == nil ? "I Bot creati in Cadrega sui tuoi Mac compaiono qui, con quello che stanno facendo." : "Su questo Mac non ci sono Bot.")
                        }
                    } else if searching, found.isEmpty {
                        ContentUnavailableView.search(text: query)
                    }
                }
            }
        }
        .background(Color.canvas)
        // Under the bar: at the bottom (iOS 26's default) it would sit behind the app's floating dock.
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Cerca tra i Bot")
        .refreshable { await hub.refreshAll() }
        .sheet(item: $voiceBot) { BotVoiceSection(target: $0) }
        .sensoryFeedback(.selection, trigger: haptic)
    }

    private func header(_ title: String, count: Int) -> some View {
        HStack(spacing: 6) {
            Text(title)
                .font(.system(size: 15.5, weight: .semibold))
                .foregroundStyle(Color.inkSecondary)
            Text("\(count)")
                .font(.system(size: 14).monospacedDigit())
                .foregroundStyle(Color.inkTertiary)
        }
        .padding(.horizontal, 4)
        .padding(.top, 8)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    private func tile(_ entry: BotEntry) -> some View {
        Button { pick(entry.ref) } label: {
            BotTile(entry: entry, computer: hub.computer(entry.computerID), showMac: multiMac, selected: entry.ref == router.activeBot)
        }
        .buttonStyle(HubTileStyle())
        .contextMenu { menu(entry) }
    }

    private func card(_ entry: BotEntry) -> some View {
        Button { pick(entry.ref) } label: {
            BotCard(entry: entry, computer: hub.computer(entry.computerID), showMac: multiMac, selected: entry.ref == router.activeBot)
        }
        .buttonStyle(HubTileStyle())
        .contextMenu { menu(entry) }
    }

    @ViewBuilder private func menu(_ entry: BotEntry) -> some View {
        let computer = hub.computer(entry.computerID)
        Button {
            Task { try? await computer?.pinChat(entry.conversation.id, !entry.pinned) }
            haptic += 1
        } label: { Label(entry.pinned ? "Rimuovi dai fissati" : "Fissa", systemImage: entry.pinned ? "pin.slash" : "pin") }
        if entry.conversation.showsCallCards {
            Button("Voce del Bot", systemImage: "waveform") { voiceBot = .init(id: entry.ref) }
        }
        if entry.unseen {
            Button {
                computer?.markRead(entry.conversation.id)
                haptic += 1
            } label: { Label("Segna come letto", systemImage: "envelope.open") }
        } else {
            Button {
                Task { try? await computer?.markUnread(entry.conversation.id) }
                haptic += 1
            } label: { Label("Segna come non letto", systemImage: "envelope.badge") }
        }
        if let description = entry.conversation.bot?.description, !description.isEmpty {
            Button { UIPasteboard.general.string = description } label: { Label("Copia le istruzioni", systemImage: "doc.on.doc") }
        }
    }
}

/// A pinned Bot as a tile of the grid: its live face, large, its name, and one line on what it is
/// doing (or, at rest, its Mac when there are several, else its role); the dots of Home's pins.
struct BotTile: View {
    var entry: BotEntry
    var computer: Computer?
    var showMac: Bool
    var selected = false

    static let unreadBlue = Color(hex: 0x3C94FC)
    static let liveGreen = Color(hex: 0x05C166)
    static let face: CGFloat = 64

    private var caption: (text: String, color: Color) {
        switch entry.status {
        case .attention: (entry.status.label, .amber)
        case .running: (BotLists.doing(entry.pulse) ?? "Al lavoro…", BotAvatar.tint(for: entry))
        case .ready: (showMac ? entry.computerName : entry.role.isEmpty ? entry.status.label : entry.role, Color.inkSecondary)
        }
    }

    var body: some View {
        let caption = caption
        VStack(spacing: 8) {
            BotAvatar(entry: entry, computer: computer, size: Self.face, live: true)
                .overlay(alignment: .bottomTrailing) { BotStatusDot(entry: entry, size: 11) }
                .overlay(alignment: .topTrailing) {
                    if entry.unseen {
                        Circle()
                            .fill(Self.unreadBlue)
                            .frame(width: 10, height: 10)
                            .overlay { Circle().stroke(Color.tile, lineWidth: 2) }
                            .offset(x: -1, y: 2)
                            .accessibilityLabel("Da leggere")
                    }
                }
                .padding(.top, 2)
            VStack(spacing: 2) {
                Text(entry.name)
                    .font(.system(size: 15, weight: entry.unseen ? .semibold : .medium))
                    .foregroundStyle(Color.ink)
                    .lineLimit(1)
                Text(caption.text)
                    .font(.caption)
                    .foregroundStyle(caption.color)
                    .lineLimit(1)
            }
            .truncationMode(.tail)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 14)
        .frame(maxWidth: .infinity)
        .background(Color.tile, in: .rect(cornerRadius: 22, style: .continuous))
        .overlay { if selected { RoundedRectangle(cornerRadius: 22, style: .continuous).strokeBorder(Color.ink.opacity(0.5), lineWidth: 1) } }
        .contentShape(.rect(cornerRadius: 22))
        .accessibilityElement(children: .combine)
        .accessibilityHint("Apre la chat del Bot")
    }
}

/// A Bot's state as a dot by its face: amber while it waits for the person, green while it works.
struct BotStatusDot: View {
    var entry: BotEntry
    var size: CGFloat
    var ring: Color = .tile

    var body: some View {
        if entry.status == .attention {
            dot(.amber).accessibilityLabel("Richiede input")
        } else if entry.status == .running {
            dot(BotTile.liveGreen).accessibilityLabel("Al lavoro")
        }
    }

    private func dot(_ color: Color) -> some View {
        Circle()
            .fill(color)
            .frame(width: size, height: size)
            .overlay { Circle().stroke(ring, lineWidth: 2) }
            .offset(x: -size * 0.12, y: -size * 0.12)
    }
}

/// «5 Bot · 1 richiede input · 1 in corso», the counts as small pills.
struct BotSummary: View {
    var entries: [BotEntry]
    var body: some View {
        let counts = BotLists.counts(entries)
        HStack(spacing: 8) {
            Text(entries.count == 1 ? "1 Bot" : "\(entries.count) Bot")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.secondary)
            if let waiting = counts[.attention], waiting > 0 {
                StatusPill(text: waiting == 1 ? "1 richiede input" : "\(waiting) richiedono input", color: .amber, symbol: "hand.raised.fill")
            }
            if let running = counts[.running], let first = entries.first(where: { $0.status == .running }) {
                StatusPill(text: "\(running) in corso", color: .running, dots: .running(RunSlotKey(computerID: first.computerID, chat: first.conversation)))
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 4)
        .padding(.bottom, 2)
    }
}

/// A Bot's row, on a soft tile; the Bot in front has a hairline of ink.
struct BotCard: View {
    var entry: BotEntry
    var computer: Computer?
    var showMac: Bool
    var selected = false

    private var chat: Conversation { entry.conversation }
    private var tint: Color { BotAvatar.tint(for: entry) }

    var body: some View {
        HStack(alignment: .top, spacing: 14) {
            BotAvatar(entry: entry, computer: computer, size: 54, live: true)
                .overlay(alignment: .bottomTrailing) { BotStatusDot(entry: entry, size: 10) }
            VStack(alignment: .leading, spacing: 5) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(entry.name)
                        .font(.headline)
                        .lineLimit(1)
                    if entry.unseen {
                        Circle().fill(Color.running).frame(width: 8, height: 8)
                            .accessibilityLabel("Nuovo messaggio")
                    }
                    Spacer(minLength: 6)
                    time
                }
                if !entry.role.isEmpty {
                    Text(entry.role)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                if !entry.snippet.isEmpty, entry.snippet != entry.role {
                    Text(entry.snippet)
                        .font(.subheadline)
                        .foregroundStyle(entry.status == .attention ? Color.amber : entry.status == .running ? tint : Color.primary.opacity(0.82))
                        .lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                footer.padding(.top, 3)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.tile, in: .rect(cornerRadius: 22, style: .continuous))
        .overlay { if selected { RoundedRectangle(cornerRadius: 22, style: .continuous).strokeBorder(Color.ink.opacity(0.5), lineWidth: 1) } }
        .contentShape(.rect(cornerRadius: 22))
        .accessibilityElement(children: .combine)
        .accessibilityHint("Apre la chat del Bot")
    }

    @Environment(\.isLiveSurface) private var isLiveSurface

    @ViewBuilder private var time: some View {
        if entry.status == .running, isLiveSurface, let started = chat.turnStartedAt {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                Text(ChatLists.runningTime(max(0, Int((context.date.timeIntervalSince1970 * 1000 - started) / 1000))))
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(tint)
            }
        } else {
            Text(entry.lastActivity.date.shortRelative)
                .font(.caption)
                .foregroundStyle(.secondary)
        }
    }

    private var footer: some View {
        HStack(spacing: 6) {
            switch entry.status {
            case .attention: StatusPill(text: entry.status.label, color: .amber, symbol: "hand.raised.fill")
            case .running: StatusPill(text: entry.status.label, color: tint, dots: .running(RunSlotKey(computerID: entry.computerID, chat: chat)))
            case .ready: StatusPill(text: entry.status.label, color: .green, dots: .ended(chat, completed: entry.unseen && chat.turnEndedAt != nil))
            }
            if entry.isGroup {
                TagChip(text: "Gruppo", symbol: "person.2.fill")
            } else {
                HStack(spacing: 3) {
                    ProviderMark(provider: chat.provider, model: chat.model, size: 12)
                    Text(computer?.modelLabel(for: chat) ?? chat.model)
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                .layoutPriority(-1)
            }
            Spacer(minLength: 4)
            if showMac { MacBadge(name: entry.computerName, symbol: computer?.symbol ?? "desktopcomputer").layoutPriority(-2) }
        }
    }
}

struct BotAvatar: View {
    var entry: BotEntry
    var computer: Computer?
    var size: CGFloat = 54
    /// Enables motion when the Bot is actively doing something (`state != "idle"`).
    var live = false
    /// Keep idle Bots still unless explicitly requested; active Bots always animate.
    var animateIdle = false
    @Environment(\.colorScheme) private var scheme
    private var tint: Color { Self.tint(for: entry) }

    static func tint(for entry: BotEntry) -> Color {
        if entry.isGroup { return .indigo }
        let name = entry.conversation.bot?.color
        if name == "original" { return entry.conversation.provider.tint }
        return Color.named(name) ?? Color.named("blue")!
    }

    var body: some View {
        Group {
            if entry.isGroup {
                group
            } else if let bot = entry.conversation.bot {
                let event = entry.pulse?.event
                let deadline = event.map { Date(timeIntervalSince1970: ($0.at + BotMotion.duration($0.type)) / 1000) }
                TimelineView(.explicit([Date.distantPast, deadline ?? .distantPast])) { tick in
                    let motion = live ? BotMotion.state(entry, now: max(Date(), tick.date)) : "idle"
                    ProfileFace(bot: bot, computer: computer, size: size, seed: entry.conversation.id,
                                state: motion, live: live && animateIdle)
                }
            }
        }
        .frame(width: size, height: size)
        .overlay(alignment: .bottomTrailing) { if !live { badge } }
    }

    private var group: some View {
        let members = entry.conversation.groupMembers
            .compactMap { computer?.conversation($0) }
            .filter { $0.bot != nil && !$0.isGroup }
            .prefix(3)
        let count = members.count + 1
        let d = count == 1 ? size : count == 2 ? size * 2/3 : size * 5/9
        let r = size - d
        let discFill = scheme == .dark ? Color(hex: 0x202022) : Color(hex: 0xE6E6E9)
        let discText = scheme == .dark ? Color(hex: 0xA8A8AE) : Color(hex: 0x525258)
        return ZStack(alignment: .topLeading) {
            Circle().fill(discFill).overlay {
                Text(d >= 28 ? "EV" : "E")
                    .font(.system(size: d * 0.38, weight: .semibold))
                    .foregroundStyle(discText)
            }
            .frame(width: d, height: d)
            .offset(x: count == 3 ? r/2 : 0)
            ForEach(Array(members.enumerated()), id: \.element.id) { index, chat in
                if let profile = chat.bot {
                    ProfileFace(bot: profile, computer: computer, size: d, seed: chat.id, state: "idle", live: false)
                        .background {
                            if profile.photo.isEmpty {
                                BotCuboSilhouette(grow: 1.5).fill(Color.canvas)
                            } else {
                                Circle().fill(Color.canvas).padding(-1.5)
                            }
                        }
                        .offset(x: (count == 3 ? index == 1 : index != 1) ? r : 0,
                                y: count == 4 && index == 0 ? 0 : r)
                }
            }
        }.frame(width: size, height: size, alignment: .topLeading)
    }

    @ViewBuilder private var badge: some View {
        if entry.status == .attention {
            Image(systemName: "hand.raised.fill")
                .font(.system(size: size * 0.2, weight: .bold))
                .foregroundStyle(.white)
                .frame(width: size * 0.38, height: size * 0.38)
                .background(Color.amber, in: Circle())
                .overlay { Circle().stroke(Color(.systemBackground), lineWidth: 2) }
                .offset(x: 3, y: 3)
        } else if entry.status == .running {
            Circle()
                .fill(tint)
                .frame(width: size * 0.24, height: size * 0.24)
                .overlay { Circle().stroke(Color(.systemBackground), lineWidth: 2) }
                .offset(x: 1, y: 1)
        }
    }
}

private struct ProfileFace: View {
    var bot: BotProfile
    var computer: Computer?
    var size: CGFloat
    var seed: String
    var state = "idle"
    var live = false
    @State private var photo: UIImage?

    var body: some View {
        Group {
            if let photo {
                Image(uiImage: photo).resizable().scaledToFill().frame(width: size, height: size).clipShape(Circle())
            } else {
                BotShapeView(shape: bot.shape, color: bot.color, state: state, live: live, size: size, seed: seed)
            }
        }.task(id: [computer?.id ?? "", bot.photo]) {
            photo = nil
            guard let computer, !bot.photo.isEmpty else { return }
            let image = await ImageStore.shared.image(on: computer, .attachment(bot.photo), maxPixel: 384)
            if !Task.isCancelled { photo = image }
        }
    }
}

enum BotMotion {
    static func duration(_ event: String) -> Double {
        switch event { case "ended": 8000; case "sent": 1600; case "received": 1200; default: 0 }
    }

    static func state(_ entry: BotEntry, now: Date) -> String {
        if entry.status == .attention { return "waiting" }
        let event = entry.pulse?.event
        let recent = event.map { now.timeIntervalSince1970 * 1000 < $0.at + duration($0.type) } == true
        if entry.conversation.runID != nil || entry.status == .running {
            if recent, event?.type == "sent" { return "sending" }
            if recent, event?.type == "received" { return "receiving" }
            switch entry.pulse?.doing {
            case "writing": return "streaming"
            case "reasoning": return "thinking"
            case "agents": return "orbit"
            case "tool":
                switch entry.pulse?.tool {
                case "command": return "running"
                case "file.read", "image": return "reading"
                case "file.change": return "coding"
                case "search", "web", "web.search": return "searching"
                case "agent": return "orbit"
                case "plan", "goal": return "thinking"
                case "compaction": return "progress"
                default: return "working"
                }
            default: return "working"
            }
        }
        if recent, event?.type == "ended" {
            switch event?.status { case "failed": return "failed"; case "interrupted": return "idle"; default: return "done" }
        }
        return "idle"
    }
}
