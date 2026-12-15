import SwiftUI

extension Color {
    /// Richiede input, a reminder come: the desktop sidebar's amber.
    static let amber = Color(uiColor: UIColor { traits in
        traits.userInterfaceStyle == .dark ? UIColor(red: 1.0, green: 0.70, blue: 0.18, alpha: 1) : UIColor(red: 0.56, green: 0.32, blue: 0.01, alpha: 1)
    })
    static let running = Color(uiColor: UIColor { traits in
        traits.userInterfaceStyle == .dark ? UIColor(red: 0.35, green: 0.62, blue: 1, alpha: 1) : UIColor(red: 0.12, green: 0.37, blue: 0.71, alpha: 1)
    })
}

/// The status column shared by activity, projects and the sidebar.
struct StatusIndicator: View {
    var entry: ChatEntry
    var showsProvider = true
    var body: some View {
        Group {
            if let kind = RunDotsKind(entry: entry) {
                RunDotsIndicatorView(kind: kind)
            } else if entry.status == .attention {
                Image(systemName: entry.asksPermission || entry.conversation.state == .approval ? "hand.raised.fill" : "questionmark.bubble.fill")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Color.amber)
                    .symbolEffect(.pulse, options: .repeating)
            } else if showsProvider {
                ProviderMark(provider: entry.conversation.provider, model: entry.conversation.model, size: 15)
            }
        }
        .frame(width: showsProvider ? 22 : nil, height: 22)
    }
}

/// A Mac's name with its drawing, small: on rows and groups when more than one Mac is connected.
struct MacBadge: View {
    var name: String
    var symbol: String
    var body: some View {
        // The whole name when it fits; the Mac's drawing alone on a crowded row.
        ViewThatFits(in: .horizontal) {
            badge(Label(name, systemImage: symbol).labelStyle(.titleAndIcon).fixedSize())
            badge(Image(systemName: symbol))
        }
        .accessibilityLabel(name)
    }

    private func badge(_ content: some View) -> some View {
        content
            .font(.caption2.weight(.medium))
            .foregroundStyle(Color(uiColor: .secondaryLabel))
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(.quaternary.opacity(0.6), in: Capsule())
            .lineLimit(1)
    }
}

/// A Mac's state as a dot: green online, amber connecting, grey away.
struct LinkDot: View {
    var link: Computer.Link
    /// When known, how it is reached: red for a key refused, amber while the bridge is still trying.
    var reach: ComputerReach?
    var body: some View {
        Circle()
            .fill(color)
            .frame(width: 8, height: 8)
            .overlay { Circle().stroke(.background, lineWidth: 1) }
    }
    var color: Color {
        if reach == .invalidKey { return .red }
        if reach == .connecting { return .amber }
        switch link {
        case .online: return .green
        case .connecting: return .amber
        case .offline: return .gray
        }
    }
}

/// A glass capsule of the composer's options.
struct GlassPill<Label: View>: View {
    var prominent = false
    @ViewBuilder var label: Label
    var body: some View {
        label
            .font(.footnote.weight(.medium))
            .lineLimit(1)
            .padding(.horizontal, 11)
            .padding(.vertical, 7)
            .glassEffect(prominent ? .regular.tint(.accentColor.opacity(0.35)).interactive() : .regular.interactive(), in: .capsule)
    }
}

extension Double {
    /// Milliseconds since the epoch as a date.
    var date: Date { Date(timeIntervalSince1970: self / 1000) }
}

/// Now in JavaScript's milliseconds.
func nowMS() -> Double { Date().timeIntervalSince1970 * 1000 }

// MARK: Surfaces and ink (the calm iOS 26 look: white or OLED black, soft tiles, crisp ink)

extension Color {
    private static func dynamic(light: UInt32, dark: UInt32) -> Color {
        Color(uiColor: UIColor { traits in
            let hex = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
        })
    }
    /// The ground every screen stands on: pure white, pure black.
    static let canvas = dynamic(light: 0xFFFFFF, dark: 0x000000)
    /// A soft tile on it: the Hub's squares, a bubble, a pill.
    static let tile = dynamic(light: 0xF5F5F7, dark: 0x1C1C1E)
    /// A pill a little quieter than a tile: filters, chips.
    static let pill = dynamic(light: 0xF3F3F5, dark: 0x1C1C1E)
    /// A tile pressed, or a second level on a tile.
    static let tileRaised = dynamic(light: 0xEBEBEF, dark: 0x2C2C2E)
    static let ink = dynamic(light: 0x000000, dark: 0xFFFFFF)
    static let inkSecondary = dynamic(light: 0x6E6E73, dark: 0x8E8E93)
    static let inkTertiary = dynamic(light: 0xAEAEB2, dark: 0x5A5A5E)
    static let hairline = dynamic(light: 0xE5E5EA, dark: 0x262628)
    /// What the ink fills: a selected pill's ground, the send button.
    static let inkFill = dynamic(light: 0x000000, dark: 0xFFFFFF)
    static let onInkFill = dynamic(light: 0xFFFFFF, dark: 0x000000)
    /// The person's bubble: a soft neutral by day, a deep blue by night.
    /// The person's bubble in a chat: a neutral surface and the text's own ink, light and dark. Only
    /// a Bot's chat tints it, in the Bot's colour (`UserBubbleTint`).
    static let userBubble = dynamic(light: 0xF0F0F2, dark: 0x1E1E20)
    static let onUserBubble = dynamic(light: 0x000000, dark: 0xFFFFFF)
    /// A Bot's bubble: soft grey either way.
    static let botBubble = dynamic(light: 0xF2F2F7, dark: 0x232325)
    /// The one accent: the effort track, the send button by night, a working dot.
    static let accentBlue = dynamic(light: 0x0A84FF, dark: 0x0A9DFF)
    /// Send: solid black by day, the accent by night.
    static let sendFill = dynamic(light: 0x000000, dark: 0x0A9DFF)
    /// What is written on it.
    static let onSendFill = Color.white
}

/// A round Liquid Glass button of the top bars: ☰ on the left, a status or a gear on the right.
struct GlassCircleButton<Label: View>: View {
    var accessibility: String
    var action: () -> Void
    @ViewBuilder var label: Label

    var body: some View {
        Button(action: action) {
            label
                .font(.system(size: 17, weight: .medium))
                .foregroundStyle(Color.ink)
                .frame(width: 44, height: 44)
                .contentShape(.circle)
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.interactive(), in: .circle)
        .accessibilityLabel(accessibility)
    }
}

/// The two short lines of the menu glyph, as in the reference: a long one above a short one.
struct DrawerGlyph: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            Capsule().frame(width: 18, height: 2.2)
            Capsule().frame(width: 11, height: 2.2)
        }
        .frame(width: 18, height: 18, alignment: .leading)
    }
}

/// The ☰ button that opens the history drawer (a toolbar item: the bar gives it its glass).
struct DrawerButton: View {
    @Environment(AppRouter.self) private var router
    var body: some View {
        Button {
            withAnimation(SidebarOverlay.spring) { router.showingDrawer = true }
        } label: { DrawerGlyph().foregroundStyle(Color.ink) }
        .accessibilityLabel("Cronologia e chat")
    }
}

/// The Macs' state as one round button: the Mac's drawing and a green dot while one is online.
struct ComputersStatusButton: View {
    @Environment(ComputerHub.self) private var hub
    @Environment(AppRouter.self) private var router
    var body: some View {
        Button {
            router.showingComputers = true
        } label: {
            Image(systemName: hub.computers.count > 1 ? "macbook.and.iphone" : (hub.computers.first?.symbol ?? "macbook"))
                .font(.system(size: 15, weight: .medium))
                .overlay(alignment: .topTrailing) {
                    if !hub.computers.isEmpty {
                        Circle()
                            .fill(hub.online.isEmpty ? Color.inkTertiary : Color.green)
                            .frame(width: 7, height: 7)
                            .offset(x: 5, y: -4)
                    }
                }
                .foregroundStyle(Color.ink)
        }
        .accessibilityLabel("Computer: \(hub.online.count) collegati su \(hub.computers.count)")
    }
}

/// A filter capsule: solid ink when picked, a soft pill otherwise; with a Mac's dot and drawing.
struct FilterPill: View {
    var title: String
    var symbol: String?
    var dot: Color?
    var selected: Bool
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 7) {
                if let dot { Circle().fill(dot).frame(width: 7, height: 7) }
                if let symbol { Image(systemName: symbol).font(.system(size: 14, weight: .regular)) }
                Text(title).font(.system(size: 16, weight: selected ? .semibold : .regular))
            }
            .lineLimit(1)
            .padding(.horizontal, 16)
            .frame(height: 40)
            .foregroundStyle(selected ? Color.onInkFill : Color.ink)
            .background(selected ? Color.inkFill : Color.pill, in: .capsule)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// «Tutti», then each Mac with its dot and its drawing, as the Codex filter row.
struct MacFilterRow: View {
    @Environment(ComputerHub.self) private var hub
    @Binding var selection: String?

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                FilterPill(title: "Tutti", selected: selection == nil) { withAnimation(.snappy) { selection = nil } }
                ForEach(hub.computers) { computer in
                    FilterPill(title: computer.name, symbol: computer.symbol, dot: LinkDot(link: computer.link, reach: computer.reach).color, selected: selection == computer.id) {
                        withAnimation(.snappy) { selection = computer.id }
                    }
                }
            }
            .padding(.horizontal, 20)
        }
        .scrollClipDisabled()
        .sensoryFeedback(.selection, trigger: selection)
    }
}

/// A screen's large title, left, in the reference's weight.
struct ScreenTitle: View {
    var text: String
    var body: some View {
        Text(text)
            .font(.system(size: 34, weight: .regular))
            .foregroundStyle(Color.ink)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityAddTraits(.isHeader)
    }
}

extension EnvironmentValues {
    /// False while a surface is covered (e.g. Home behind Panoramica) or while a deck card is
    /// mid-drag / off-screen, pausing 30–60 Hz animations, JavaScriptCore avatars, and clocks.
    @Entry var isLiveSurface: Bool = true
}
