import Observation
import UIKit

/// A single owner (AppRouter) drives both the root transform and PanoramicaScreen.
/// Keep the deck mounted through .dismissing. Only .closed removes it.
@MainActor
@Observable
final class PanoramicaTransitionController {
    enum Phase: Equatable {
        case closed
        case lifting
        case open
        case expandingToChat(ChatRef)
        case dismissing
    }

    private(set) var phase: Phase = .closed
    private(set) var liftProgress: CGFloat = 0
    private(set) var liftTranslation: CGSize = .zero
    @ObservationIgnored private let spring = PanoramicaSpring()

    private var curve: PanoramicaLiftCurve {
        PanoramicaLiftCurve(progress: liftProgress, translation: liftTranslation)
    }

    /// During expansion the destination is already at full size, hidden under the deck.
    private var rootCurve: PanoramicaLiftCurve {
        if case .expandingToChat = phase { return PanoramicaLiftCurve(progress: 0) }
        return curve
    }

    var backdropOpacity: CGFloat { curve.backdropOpacity }
    var neighborsReveal: CGFloat { curve.neighborsReveal }
    var dockHideProgress: CGFloat { rootCurve.dockHideProgress }
    var rootScale: CGFloat { rootCurve.scale }
    var rootCornerRadius: CGFloat { rootCurve.cornerRadius }
    var rootOffset: CGSize { CGSize(width: rootCurve.offsetX, height: rootCurve.offsetY) }
    var showsLiftedRoot: Bool { phase == .lifting || phase == .dismissing }

    func beginInteractiveLift() {
        guard phase == .closed else { return }
        spring.stop()
        phase = .lifting
    }

    func updateInteractiveLift(translation: CGSize, containerSize: CGSize) {
        guard phase == .lifting, !spring.isRunning else { return }
        liftTranslation = translation
        liftProgress = PanoramicaLiftCurve(translation: translation, containerSize: containerSize).progress
    }

    @discardableResult
    func endInteractiveLift(translation: CGSize, velocity: CGPoint, containerSize: CGSize) -> Bool {
        guard phase == .lifting, !spring.isRunning else { return false }
        updateInteractiveLift(translation: translation, containerSize: containerSize)
        let commit = PanoramicaLiftCurve.shouldCommitLift(
            translationY: translation.height, velocityY: velocity.y, containerHeight: containerSize.height
        )
        settle(open: commit, velocity: -velocity.y / max(140, containerSize.height * 0.23))
        return commit
    }

    func openAnimated() {
        guard phase != .open else { return }
        if case .expandingToChat = phase { return }
        settle(open: true)
    }

    func closeAnimated() {
        guard phase == .lifting || phase == .open else { return }
        settle(open: false)
    }

    func beginExpansion(to ref: ChatRef) {
        spring.stop()
        liftTranslation = .zero
        liftProgress = 1
        phase = .expandingToChat(ref)
    }

    /// Also safe for the router to call on an external presentation reset.
    func finishAtomicDismiss() {
        spring.stop()
        liftTranslation = .zero
        liftProgress = 0
        phase = .closed
    }

    private func settle(open: Bool, velocity: CGFloat = 0) {
        phase = open ? .lifting : .dismissing
        let target: CGFloat = open ? 1 : 0
        let distance = target - liftProgress
        let translation = liftTranslation
        spring.start(from: liftProgress, to: target, velocity: velocity) { [weak self] value in
            guard let self else { return }
            let remaining = distance == 0 ? 0 : min(1, max(0, (target - value) / distance))
            self.liftTranslation = CGSize(width: translation.width * remaining, height: translation.height * remaining)
            self.liftProgress = min(1, max(0, value))
        } completion: { [weak self] in
            self?.phase = open ? .open : .closed
        }
    }
}

/// Analytic critically damped spring. Evaluate at display time instead of integrating
/// frame deltas, so an interrupted animation can continue from its exact logical index.
@MainActor
final class PanoramicaSpring {
    private var link: CADisplayLink?
    private var startTime: CFTimeInterval = 0
    private var displacement: CGFloat = 0
    private var target: CGFloat = 0
    private var speed: CGFloat = 0
    private var frequency: CGFloat = 0
    private var update: ((CGFloat) -> Void)?
    private var completion: (() -> Void)?

    var isRunning: Bool { link != nil }

    func start(
        from: CGFloat, to: CGFloat, velocity: CGFloat, frequency: CGFloat = 23,
        update: @escaping (CGFloat) -> Void, completion: @escaping () -> Void
    ) {
        stop()
        guard abs(to - from) > 0.0001, !UIAccessibility.isReduceMotionEnabled else {
            update(to)
            completion()
            return
        }
        self.update = update
        self.completion = completion
        self.frequency = frequency
        target = to
        displacement = from - to
        // Do not fling past the last page when the projected target hits an edge.
        let limit = frequency * abs(displacement)
        speed = min(limit, max(-limit, velocity))
        startTime = CACurrentMediaTime()
        let link = CADisplayLink(target: self, selector: #selector(tick(_:)))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        self.link = link
        link.add(to: .main, forMode: .common)
    }

    func stop() {
        link?.invalidate()
        link = nil
        update = nil
        completion = nil
    }

    @objc private func tick(_ sender: CADisplayLink) {
        let t = max(0, sender.targetTimestamp - startTime)
        let residual = (displacement + (speed + frequency * displacement) * t) * exp(-frequency * t)
        if abs(residual) < 0.0005 {
            let onUpdate = update
            let onEnd = completion
            stop()
            onUpdate?(target)
            onEnd?()
        } else {
            update?(target + residual)
        }
    }
}
