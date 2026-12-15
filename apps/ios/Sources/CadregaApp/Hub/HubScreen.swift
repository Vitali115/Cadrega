import SwiftUI

/// The Hub: every place of Cadrega as a soft square, two by two (Progetti, Spazio, Immagini,
/// Later, Attività, Canvas, Computer, Impostazioni). Held, a square can be pinned first or moved;
/// the order is kept. A search pill waits above the tab bar.
struct HubScreen: View {
    @Environment(ComputerHub.self) private var hub
    @Environment(AppRouter.self) private var router
    @AppStorage("hub.order") private var storedOrder = ""
    @AppStorage("hub.pinned") private var storedPinned = ""
    @State private var haptic = 0

    var body: some View {
        TimelineView(.periodic(from: .now, by: 60)) { context in
            grid(now: context.date.timeIntervalSince1970 * 1000)
        }
        .background(Color.canvas)
        .toolbar {
            ToolbarItem(placement: .topBarLeading) { DrawerButton() }
            ToolbarItem(placement: .principal) { DevicesPill() }
            ToolbarItem(placement: .topBarTrailing) {
                Button { router.push(HubRoute.settings) } label: { Image(systemName: "gearshape").foregroundStyle(Color.ink) }
                    .accessibilityLabel("Impostazioni")
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .safeAreaBar(edge: .bottom) { searchPill }
        .sensoryFeedback(.selection, trigger: haptic)
    }

    // MARK: The squares

    private var order: [HubTile] { HubTile.ordered(stored: storedOrder, pinned: pinned) }
    private var pinned: [HubTile] { storedPinned.split(separator: ",").compactMap { HubTile(rawValue: String($0)) } }

    private func grid(now: Double) -> some View {
        ScrollView {
            VStack(spacing: 20) {
                // Edge to edge: the squares' own margin is the screen's, with one gap between them.
                LazyVGrid(columns: [GridItem(.flexible(), spacing: HubTileView.gap), GridItem(.flexible(), spacing: HubTileView.gap)], spacing: HubTileView.gap) {
                    ForEach(order) { tile in
                        Button { open(tile) } label: {
                            HubTileView(tile: tile, badge: badge(tile, now: now), dot: dot(tile), pinned: pinned.contains(tile))
                        }
                        .buttonStyle(HubTileStyle())
                        .contextMenu { menu(tile) }
                        .accessibilityHint(tile.hint)
                    }
                }
                Text("Tocca e tieni premuto un elemento per fissarlo o riordinare")
                    .font(.system(size: 13))
                    .foregroundStyle(Color.inkSecondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 32)
            }
            .padding(.horizontal, HubTileView.margin)
            .padding(.top, 6)
            .padding(.bottom, 24)
            .animation(.snappy, value: order)
        }
    }

    private func open(_ tile: HubTile) {
        switch tile {
        case .projects: router.push(HubRoute.projects)
        case .spazio: router.push(HubRoute.spazio)
        case .images: router.push(HubRoute.images)
        case .later: router.push(HubRoute.later)
        case .activity: router.push(HubRoute.activity)
        case .canvas: router.push(HubRoute.canvas)
        case .computer: router.showingComputers = true
        case .settings: router.push(HubRoute.settings)
        }
    }

    private func badge(_ tile: HubTile, now: Double) -> Int? {
        switch tile {
        case .later:
            let count = ChatLists.laterCount(hub.chats(), now: now)
            return count.due > 0 ? count.due : nil
        case .activity:
            let waiting = ChatLists.entries(hub.chats()).filter { $0.status == .attention }.count
            return waiting > 0 ? waiting : nil
        default: return nil
        }
    }

    private func dot(_ tile: HubTile) -> Color? {
        guard tile == .computer, !hub.computers.isEmpty else { return nil }
        return hub.online.isEmpty ? Color.inkTertiary : .green
    }

    @ViewBuilder private func menu(_ tile: HubTile) -> some View {
        let isPinned = pinned.contains(tile)
        Button {
            var next = pinned.filter { $0 != tile }
            if !isPinned { next.insert(tile, at: 0) }
            storedPinned = next.map(\.rawValue).joined(separator: ",")
            haptic += 1
        } label: { Label(isPinned ? "Togli dalle fissate" : "Fissa in alto", systemImage: isPinned ? "pin.slash" : "pin") }
        Section("Riordina") {
            Button { move(tile, by: -1) } label: { Label("Sposta prima", systemImage: "arrow.left") }
                .disabled(!canMove(tile, by: -1))
            Button { move(tile, by: 1) } label: { Label("Sposta dopo", systemImage: "arrow.right") }
                .disabled(!canMove(tile, by: 1))
            Button { storedOrder = ""; storedPinned = ""; haptic += 1 } label: { Label("Ordine iniziale", systemImage: "arrow.counterclockwise") }
        }
    }

    /// A square moves among its own kind: the pinned among the pinned, the others among the others.
    private func canMove(_ tile: HubTile, by step: Int) -> Bool {
        let list = order
        guard let at = list.firstIndex(of: tile), list.indices.contains(at + step) else { return false }
        let pins = Set(pinned)
        return pins.contains(list[at + step]) == pins.contains(tile)
    }

    private func move(_ tile: HubTile, by step: Int) {
        guard canMove(tile, by: step) else { return }
        var list = order
        let at = list.firstIndex(of: tile)!
        list.swapAt(at, at + step)
        let pins = Set(pinned)
        storedOrder = list.map(\.rawValue).joined(separator: ",")
        if pins.contains(tile) { storedPinned = list.filter { pins.contains($0) }.map(\.rawValue).joined(separator: ",") }
        haptic += 1
    }

    // MARK: Search

    private var searchPill: some View {
        Button { router.push(HubRoute.search) } label: {
            ZStack {
                Text("Cerca").font(.system(size: 17)).foregroundStyle(Color.inkSecondary)
                HStack {
                    Image(systemName: "magnifyingglass").font(.system(size: 19)).foregroundStyle(Color.ink)
                    Spacer()
                }
                .padding(.horizontal, 18)
            }
            .frame(height: 52)
            .frame(maxWidth: .infinity)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.interactive(), in: .capsule)
        .padding(.horizontal, 16)
        .padding(.top, 6)
        .padding(.bottom, 8)
        .accessibilityLabel("Cerca in chat, Bot, progetti e artefatti")
    }
}

/// The places of the Hub, in their first order.
enum HubTile: String, CaseIterable, Identifiable, Hashable {
    case projects, spazio, images, later, activity, canvas, computer, settings
    var id: String { rawValue }

    var title: String {
        switch self {
        case .projects: "Progetti"
        case .spazio: "Spazio"
        case .images: "Immagini"
        case .later: "Later"
        case .activity: "Attività"
        case .canvas: "Canvas"
        case .computer: "Computer"
        case .settings: "Impostazioni"
        }
    }

    var symbol: String {
        switch self {
        case .projects: "folder.fill"
        case .spazio: "doc.on.doc.fill"
        case .images: "photo.stack.fill"
        case .later: "clock.fill"
        case .activity: "bolt.fill"
        case .canvas: "rectangle.3.group.fill"
        case .computer: "macmini.fill"
        case .settings: "slider.horizontal.3"
        }
    }

    var tint: Color {
        switch self {
        case .projects: Color(red: 0.36, green: 0.68, blue: 0.98)
        case .spazio: Color(red: 0.98, green: 0.72, blue: 0.24)
        case .images: Color(red: 0.30, green: 0.58, blue: 0.97)
        case .later: Color(red: 0.55, green: 0.38, blue: 0.93)
        case .activity: Color(red: 0.38, green: 0.42, blue: 0.96)
        case .canvas: Color(red: 0.20, green: 0.74, blue: 0.70)
        case .computer: Color(red: 0.18, green: 0.75, blue: 0.48)
        case .settings: Color(red: 0.62, green: 0.40, blue: 0.95)
        }
    }

    var hint: String {
        switch self {
        case .projects: "I progetti di ogni Mac"
        case .spazio: "Le pagine di Spazio"
        case .images: "Le immagini delle chat e di Immagini"
        case .later: "Le chat salvate per dopo e i promemoria"
        case .activity: "Le chat al lavoro e quelle che aspettano te"
        case .canvas: "Canvas e widget"
        case .computer: "I Mac collegati e lo schermo condiviso"
        case .settings: "App e connessione"
        }
    }

    /// The stored order, with any square it misses at its first place; the pinned ones first.
    static func ordered(stored: String, pinned: [HubTile]) -> [HubTile] {
        var list = stored.split(separator: ",").compactMap { HubTile(rawValue: String($0)) }
        var seen = Set<HubTile>()
        list = list.filter { seen.insert($0).inserted }
        for tile in allCases where !seen.contains(tile) { list.append(tile) }
        let pins = pinned.filter { list.contains($0) }
        return pins + list.filter { !pins.contains($0) }
    }
}

/// One square: its title at the top, its symbol at the bottom, a count or a dot when there is news.
struct HubTileView: View {
    var tile: HubTile
    var badge: Int?
    var dot: Color?
    var pinned: Bool

    /// The screen's margin, the gap between two squares, and a square's corner.
    static let margin: CGFloat = 16
    static let gap: CGFloat = 10
    static let corner: CGFloat = 22

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline) {
                Text(tile.title)
                    .font(.system(size: 17, weight: .medium))
                    .foregroundStyle(Color.ink)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
                Spacer(minLength: 4)
                if pinned {
                    Image(systemName: "pin.fill").font(.system(size: 10)).foregroundStyle(Color.inkTertiary)
                        .accessibilityLabel("Fissata")
                }
            }
            Spacer(minLength: 16)
            HStack(alignment: .bottom) {
                Image(systemName: tile.symbol)
                    .font(.system(size: 27, weight: .medium))
                    .frame(height: 30, alignment: .bottom)
                    .foregroundStyle(tile.tint.gradient)
                    .overlay(alignment: .topTrailing) {
                        if let dot {
                            Circle().fill(dot).frame(width: 9, height: 9)
                                .overlay { Circle().stroke(Color.tile, lineWidth: 2) }
                                .offset(x: 4, y: -3)
                        }
                    }
                Spacer()
                if let badge {
                    Text("\(badge)")
                        .font(.system(size: 13, weight: .semibold).monospacedDigit())
                        .foregroundStyle(Color.onInkFill)
                        .padding(.horizontal, 7)
                        .frame(minWidth: 22, minHeight: 22)
                        .background(tile.tint, in: .capsule)
                        .accessibilityLabel("\(badge) da vedere")
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 16)
        .padding(.bottom, 16)
        .frame(maxWidth: .infinity, minHeight: 112, alignment: .leading)
        .background(Color.tile, in: .rect(cornerRadius: Self.corner, style: .continuous))
        .contentShape(.rect(cornerRadius: Self.corner, style: .continuous))
    }
}

/// A square sinks a little while pressed.
struct HubTileStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .opacity(configuration.isPressed ? 0.85 : 1)
            .animation(.snappy(duration: 0.18), value: configuration.isPressed)
    }
}
