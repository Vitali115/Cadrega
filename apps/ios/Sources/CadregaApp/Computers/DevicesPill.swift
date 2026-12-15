import SwiftUI

extension DeviceStatus {
    /// The dot: green collegato, amber while the bridge tries, grey when not reached, red for a key refused.
    var color: Color {
        switch self {
        case .online: .green
        case .connecting: .amber
        case .offline: Color.inkTertiary
        case .refused: .red
        }
    }
}

/// Every paired Mac and how it is reached, in one glass pill at the top: the Mac's drawing and its
/// name, and a dot only while it says something: amber, grey or red for a Mac not reached, green
/// for a moment when one connects, then gone, so that two Macs keep both their names. A touch
/// makes a Mac the one new chats start on; the one already picked, touched again, opens the
/// Computer sheet. Narrow, it keeps the picked Mac's name alone, then none.
struct DevicesPill: View {
    /// The Mac picked; nil: the one a new chat starts on.
    var selectedID: String?
    /// A Mac touched; nil: it becomes the one new chats start on.
    var onPick: ((Computer) -> Void)?
    /// The picked Mac, touched again, opens the Computer sheet.
    var opensManager = true

    @Environment(ComputerHub.self) private var hub
    @Environment(AppRouter.self) private var router
    @Namespace private var glass
    @State private var picks = 0
    /// Each Mac's dot: kept here, above the three widths the pill tries, so that a narrower or a
    /// wider row never shows the green again.
    @State private var dots: [String: DeviceDotVisibility] = [:]

    private enum Names: String { case given, none }

    static let spring = Animation.spring(response: 0.34, dampingFraction: 0.82)

    /// For screenshots: `-ui.devicesPillState settled|connecting|changed` (arguments only, never
    /// stored). `settled`: the green dots already gone; `changed`: the green dots held; `connecting`:
    /// every Mac but the picked one still on its way.
    private static let staged: String? = {
        #if DEBUG
        return UserDefaults.standard.string(forKey: "ui.devicesPillState")
        #else
        return nil
        #endif
    }()

    private var segments: [DeviceSegment] {
        let all = hub.computers.map {
            DeviceSegment(id: $0.id, name: $0.name, symbol: $0.symbol, status: DeviceStatus(link: $0.link, reach: $0.reach))
        }
        var out = DevicePill.segments(all, selectedID: selectedID ?? hub.defaultComputer?.id)
        if Self.staged == "connecting" {
            for index in out.indices where !out[index].selected || out.count == 1 { out[index].status = .connecting }
        }
        return out
    }

    private func showsDot(_ segment: DeviceSegment) -> Bool {
        if let dot = dots[segment.id], dot.status == segment.status { return dot.showsDot }
        return DeviceDotVisibility(status: segment.status, at: .now, settled: Self.staged == "settled").showsDot
    }

    /// The dots follow the Macs' states: a change shows its dot at once, and a green one leaves
    /// when its moment is over.
    private func follow(_ segments: [DeviceSegment]) async {
        let now = Date()
        withAnimation(Self.spring) {
            dots = dots.filter { id, _ in segments.contains { $0.id == id } }
            for segment in segments {
                if dots[segment.id] == nil {
                    dots[segment.id] = DeviceDotVisibility(status: segment.status, at: now, settled: Self.staged == "settled")
                } else {
                    dots[segment.id]?.update(segment.status, at: now)
                }
            }
        }
        guard Self.staged != "changed" else { return }
        while let next = dots.values.compactMap(\.hidesAt).min() {
            try? await Task.sleep(for: .seconds(max(0.05, next.timeIntervalSinceNow)))
            if Task.isCancelled { return }
            withAnimation(Self.spring) {
                for id in dots.keys { dots[id]?.settle(at: Date()) }
            }
        }
    }

    var body: some View {
        let segments = segments
        Group {
            if segments.isEmpty {
                Button { router.showingComputers = true } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "macbook.and.iphone").font(.system(size: 13, weight: .medium))
                        Text("Collega un Mac").font(.system(size: 13, weight: .medium))
                    }
                    .padding(.horizontal, 14)
                    .frame(height: 36)
                    .contentShape(.capsule)
                }
                .buttonStyle(.plain)
            } else {
                ViewThatFits(in: .horizontal) {
                    row(segments, .given)
                    row(segments, .none)
                }
                .padding(3)
            }
        }
        .foregroundStyle(Color.ink)
        .glassEffect(.regular.interactive(), in: .capsule)
        .animation(Self.spring, value: segments)
        .task(id: segments.map { "\($0.id):\($0.status.rawValue)" }) { await follow(segments) }
        .sensoryFeedback(.selection, trigger: picks)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(DevicePill.summary(segments))
    }

    private func row(_ segments: [DeviceSegment], _ names: Names) -> some View {
        HStack(spacing: 0) {
            ForEach(segments) { segment in
                chip(segment, named: names == .given ? segment.named : false, group: names.rawValue)
            }
        }
    }

    private func chip(_ segment: DeviceSegment, named: Bool, group: String) -> some View {
        Button { pick(segment) } label: {
            HStack(spacing: 4) {
                if showsDot(segment) {
                    StatusDot(status: segment.status)
                        .transition(.scale(scale: 0.2).combined(with: .opacity))
                }
                Image(systemName: segment.symbol)
                    .font(.system(size: 12, weight: .medium))
                if named {
                    Text(segment.name)
                        .font(.system(size: 13, weight: segment.selected ? .semibold : .regular))
                        .lineLimit(1)
                        .fixedSize()
                }
            }
            .foregroundStyle(segment.selected ? Color.ink : Color.inkSecondary)
            .padding(.horizontal, named ? 10 : 8)
            .frame(height: 30)
            .background {
                if segment.selected {
                    Capsule().fill(Color.ink.opacity(0.11)).matchedGeometryEffect(id: "picked-\(group)", in: glass)
                }
            }
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .contextMenu {
            if let computer = hub.computer(segment.id) {
                Section("\(computer.name) · \(segment.status.label)") {
                    Button { choose(computer) } label: { Label("Usa per le nuove chat", systemImage: "checkmark.circle") }
                    Button { router.showingComputers = true } label: { Label("Computer e connessione", systemImage: "macbook.and.iphone") }
                }
            }
        }
        .accessibilityLabel("\(segment.name), \(segment.status.label)")
        .accessibilityAddTraits(segment.selected ? .isSelected : [])
        .accessibilityHint(segment.selected && opensManager ? "Apre Computer e connessione" : "Sceglie questo Mac")
    }

    private func pick(_ segment: DeviceSegment) {
        guard let computer = hub.computer(segment.id) else { return }
        if segment.selected {
            if opensManager { router.showingComputers = true }
            return
        }
        choose(computer)
    }

    private func choose(_ computer: Computer) {
        picks += 1
        withAnimation(Self.spring) {
            if let onPick { onPick(computer) } else { hub.preferredComputerID = computer.id }
        }
    }
}

/// A Mac's state as a dot; it breathes while the bridge is still trying.
private struct StatusDot: View {
    var status: DeviceStatus
    var body: some View {
        Circle()
            .fill(status.color)
            .frame(width: 7, height: 7)
            .phaseAnimator(status == .connecting ? [1.0, 0.75] : [1.0]) { dot, opacity in
                dot.opacity(opacity)
            } animation: { _ in .easeInOut(duration: 0.8) }
            .accessibilityHidden(true)
    }
}
