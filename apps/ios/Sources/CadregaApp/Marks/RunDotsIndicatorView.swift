import SwiftUI

/// The desktop sidebar's 12.5 pt square. All lists observing the same run share its clock and pattern.
struct RunDotsIndicatorView: View {
    let kind: RunDotsKind
    @Environment(ComputerHub.self) private var hub
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isLiveSurface) private var isLiveSurface

    var body: some View {
        Group {
            if case let .running(key) = kind, isLiveSurface, !reduceMotion {
                let slot = hub.runSlots.runSlot(key)
                TimelineView(.animation(minimumInterval: 1.0 / 30)) { _ in
                    let elapsed = ProcessInfo.processInfo.systemUptime - slot.start
                    grid { slot.pattern.dot($0, elapsed: elapsed) }
                }
            } else {
                grid { RunDot(opacity: kind.stillOpacity(at: $0)) }
            }
        }
        .frame(width: 12.5, height: 12.5)
        .accessibilityLabel(label)
    }

    private var ink: Color {
        switch kind {
        case .running: Color(hex: scheme == .dark ? 0xDDDDDD : 0x222222)
        case .failed: Color(hex: scheme == .dark ? 0xF87171 : 0x8E0707)
        case .stopped, .done: Color(hex: scheme == .dark ? 0xFCFCFC : 0x030303)
        }
    }

    private var label: String {
        switch kind {
        case .running: "In corso"
        case .failed: "Non riuscita"
        case .stopped: "Fermata"
        case .done: "Completata"
        }
    }

    private func grid(_ sample: @escaping (Int) -> RunDot) -> some View {
        let color = ink
        return Canvas { context, _ in
            for i in 0..<9 {
                let dot = sample(i)
                let size = 2.5 * dot.scale, inset = (2.5 - size) / 2
                let rect = CGRect(x: Double(i % 3) * 5 + inset, y: Double(i / 3) * 5 + inset, width: size, height: size)
                context.fill(Path(ellipseIn: rect), with: .color(color.opacity(dot.opacity)))
            }
        }
    }
}
