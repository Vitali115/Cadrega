import SwiftUI

/// The effort, by touch: a glass capsule, a track in the account's colour (its preset's scene by
/// night, its mark to its spark by day, with the preset's glow) that fills up to a white thumb, a
/// dot for every level the model takes. The thumb follows the finger and settles on the nearest level; a
/// touch anywhere on the track goes straight there. Every level crossed is felt.
struct EffortSlider: View {
    var scale: EffortScale
    /// The colour of the account the model runs on (Settings › Provider on the Mac).
    var preset: ProviderPreset
    /// The level picked.
    var index: Int
    /// The thumb crossed onto another level.
    var onStep: (Int) -> Void
    /// The finger let go.
    var onEnd: () -> Void

    /// The thumb's centre while a finger holds it.
    @State private var dragX: CGFloat?
    @State private var haptics = UIImpactFeedbackGenerator(style: .light)
    @Environment(\.colorScheme) private var scheme

    private let height: CGFloat = 58
    private let inset: CGFloat = 7

    var body: some View {
        GeometryReader { geometry in
            let thumb = height - inset * 2
            let start = inset + thumb / 2
            let end = max(start, geometry.size.width - inset - thumb / 2)
            let rest = scale.position(of: index, from: start, to: end)
            let x = dragX ?? rest
            let dark = scheme == .dark
            ZStack(alignment: .leading) {
                // The levels still ahead.
                ForEach(Array(scale.steps.enumerated()), id: \.offset) { step, _ in
                    Circle()
                        .fill(Color.inkTertiary)
                        .frame(width: 8, height: 8)
                        .position(x: scale.position(of: step, from: start, to: end), y: height / 2)
                }
                Capsule()
                    .fill(LinearGradient(colors: preset.fill(dark: dark), startPoint: .leading, endPoint: .trailing))
                    .frame(width: x + thumb / 2 - inset, height: thumb)
                    .shadow(color: preset.accent(dark: dark).opacity(dark ? 0.5 : 0.4), radius: 14)
                    .offset(x: inset)
                // The levels already passed, on the track.
                ForEach(Array(scale.steps.enumerated()), id: \.offset) { step, _ in
                    if scale.position(of: step, from: start, to: end) < x - thumb / 2 {
                        Circle()
                            .fill(.white.opacity(0.32))
                            .frame(width: 8, height: 8)
                            .position(x: scale.position(of: step, from: start, to: end), y: height / 2)
                    }
                }
                Circle()
                    .fill(.white)
                    .frame(width: thumb - 6, height: thumb - 6)
                    .shadow(color: .black.opacity(0.22), radius: 4, y: 1)
                    .scaleEffect(dragX == nil ? 1 : 1.06)
                    .position(x: x, y: height / 2)
            }
            .frame(width: geometry.size.width, height: height)
            .contentShape(.capsule)
            .gesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { value in
                        if dragX == nil { haptics.prepare() }
                        withAnimation(.interactiveSpring(response: 0.18, dampingFraction: 0.86)) {
                            dragX = min(max(value.location.x, start), end)
                        }
                        let step = scale.index(at: value.location.x, from: start, to: end)
                        if step != index {
                            haptics.impactOccurred()
                            onStep(step)
                        }
                    }
                    .onEnded { _ in
                        withAnimation(.spring(response: 0.3, dampingFraction: 0.72)) { dragX = nil }
                        onEnd()
                    }
            )
        }
        .frame(height: height)
        // A whisper of the account's scene in the glass.
        .glassEffect(.regular.tint(preset.scene(dark: scheme == .dark).opacity(scheme == .dark ? 0.22 : 0.08)), in: .capsule)
        .animation(.smooth(duration: 0.3), value: preset)
        .accessibilityElement()
        .accessibilityLabel("Impegno")
        .accessibilityValue(scale.steps.indices.contains(index) ? EffortScale.label(scale.steps[index]) : "")
        .accessibilityAdjustableAction { direction in
            let next = direction == .increment ? index + 1 : index - 1
            guard scale.steps.indices.contains(next) else { return }
            haptics.impactOccurred()
            onStep(next)
            onEnd()
        }
    }
}
