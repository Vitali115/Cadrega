import Observation
import SwiftUI
import UIKit

/// The keyboard: how much of the screen's bottom it covers, and the way to put it down.
@MainActor
enum KeyboardObserver {
    /// The height the keyboard covers at the bottom of the screen, from its own notices; 0 while it is down.
    @MainActor @Observable final class State {
        static let shared = State()
        var height: CGFloat = 0
        var isUp: Bool { height > 0 }
    }
    static var height: CGFloat { State.shared.height }
    private static var tokens: [NSObjectProtocol] = []

    static var isUp: Bool { height > 0 }

    private static func settle(_ end: CGRect) {
        let screen = OverlayPresenter.scene?.screen.bounds.height ?? 0
        // A floating or undocked keyboard covers nothing at the bottom.
        State.shared.height = end.maxY >= screen - 1 ? max(0, screen - end.minY) : 0
    }

    /// The keyboard down, whoever holds it.
    static func dismiss() {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }

    /// Once, at launch.
    static func prepare() {
        guard tokens.isEmpty else { return }
        let center = NotificationCenter.default
        for name in [UIResponder.keyboardWillShowNotification, UIResponder.keyboardDidChangeFrameNotification] {
            tokens.append(center.addObserver(forName: name, object: nil, queue: .main) { note in
                let end = (note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue ?? .zero
                MainActor.assumeIsolated { settle(end) }
            })
        }
        tokens.append(center.addObserver(forName: UIResponder.keyboardWillHideNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { State.shared.height = 0 }
        })
        #if DEBUG && targetEnvironment(simulator)
        // For screenshots in a Simulator that runs without its app: `-ui.softwareKeyboard YES` keeps
        // the on-screen keyboard although a hardware one is attached. Simulator debug builds only.
        if UserDefaults.standard.bool(forKey: "ui.softwareKeyboard"), let type = NSClassFromString("UIKeyboardImpl") as? NSObject.Type {
            let shared = Selector(("sharedInstance"))
            let minimize = Selector(("setAutomaticMinimizationEnabled:"))
            if type.responds(to: shared), let keyboard = type.perform(shared)?.takeUnretainedValue() as? NSObject, keyboard.responds(to: minimize) {
                keyboard.perform(minimize, with: nil)
            }
        }
        #endif
    }
}

extension UIResponder {
    private static weak var found: UIResponder?

    /// Who holds the keyboard now.
    static var currentFirst: UIResponder? {
        found = nil
        UIApplication.shared.sendAction(#selector(noteFirst(_:)), to: nil, from: nil, for: nil)
        return found
    }

    @objc private func noteFirst(_ sender: Any?) { UIResponder.found = self }
}

/// UIKit presents the real keyboard outside the app's window. While the picker is modal,
/// keep the responder and its input height, and frost a keycap silhouette in its place.
@MainActor
final class KeyboardFrost {
    static let shared = KeyboardFrost()

    private weak var holder: UIResponder?
    private var originalInput: UIView?
    private var host: UIHostingController<FrostedKeycaps>?

    @discardableResult
    func freeze(fallback: CGFloat = 0) -> CGFloat {
        guard host == nil, let page = OverlayPresenter.pageWindow,
              let holder = UIResponder.currentFirst, holder is UITextView || holder is UITextField else { return KeyboardObserver.height }
        let height = KeyboardObserver.height > 0 ? KeyboardObserver.height : fallback
        guard height > page.safeAreaInsets.bottom + 120, height < page.bounds.height * 0.7 else { return 0 }
        let host = UIHostingController(rootView: FrostedKeycaps())
        host.safeAreaRegions = []
        host.overrideUserInterfaceStyle = page.traitCollection.userInterfaceStyle
        host.view.frame = CGRect(x: 0, y: 0, width: page.bounds.width, height: height)
        host.view.backgroundColor = .clear
        self.host = host
        self.holder = holder
        originalInput = holder.inputView
        setInput(host.view, on: holder)
        return height
    }

    func thaw() {
        if let holder { setInput(originalInput, on: holder) }
        host = nil
        originalInput = nil
        holder = nil
    }

    private func setInput(_ view: UIView?, on holder: UIResponder) {
        if let text = holder as? UITextView { text.inputView = view }
        if let field = holder as? UITextField { field.inputView = view }
        UIView.performWithoutAnimation { holder.reloadInputViews() }
    }
}

/// Soft outlines carry the keyboard's position without displaying a draft or predictive text.
private struct FrostedKeycaps: View {
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        Canvas { context, size in
            let dark = scheme == .dark
            let width = size.width / 10
            let height = size.height / 6.5
            let rows: [[CGFloat]] = [Array(repeating: 1, count: 10), Array(repeating: 1, count: 9),
                                     [1.5] + Array(repeating: 1, count: 7) + [1.5], [1.6, 6.8, 1.6]]
            context.addFilter(.blur(radius: 3))
            for (row, keys) in rows.enumerated() {
                var x = (size.width - keys.reduce(0, +) * width) / 2
                for span in keys {
                    let rect = CGRect(x: x, y: CGFloat(row + 1) * height, width: span * width, height: height).insetBy(dx: 3, dy: 5)
                    context.fill(Path(roundedRect: rect, cornerRadius: 6),
                                 with: .color(dark ? .white.opacity(0.13) : .white.opacity(0.9)))
                    x += span * width
                }
            }
        }
        .background(scheme == .dark ? Color(white: 0.075) : Color(white: 0.90))
        .contentShape(.rect)
        .onTapGesture { EffortOverlayController.shared.close() }
        .accessibilityLabel("Chiudi selezione modello")
        .accessibilityAddTraits(.isButton)
    }
}

/// A window that never takes the keyboard from the page under it.
private final class OverlayWindow: UIWindow {
    override var canBecomeKey: Bool { false }
}

/// One SwiftUI view in a window of its own, above the page, which stays as it is underneath
/// (nothing resigns, nothing jumps) and blurs behind it.
@MainActor
final class OverlayPresenter {
    static let shared = OverlayPresenter()

    private var window: UIWindow?
    private weak var coveredPage: UIWindow?
    private var pageWasHiddenFromAccessibility = false

    static var scene: UIWindowScene? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        return scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
    }

    /// The app's own window, where its screens are.
    static var pageWindow: UIWindow? {
        guard let scene else { return nil }
        return scene.windows.first(where: \.isKeyWindow) ?? scene.windows.first { !($0 is OverlayWindow) }
    }

    var isPresenting: Bool { window != nil }

    func present<Content: View>(_ content: Content) {
        guard let scene = Self.scene else { return }
        let page = Self.pageWindow
        dismiss()
        let window = OverlayWindow(windowScene: scene)
        // As high as an app's window goes: above everything of the page's, under the keyboard's own.
        window.windowLevel = UIWindow.Level(rawValue: 10_000_000)
        window.backgroundColor = .clear
        // The page's own appearance (Impostazioni › Aspetto), not the system's.
        if let page { window.overrideUserInterfaceStyle = page.traitCollection.userInterfaceStyle }
        let host = UIHostingController(rootView: AnyView(content))
        host.view.backgroundColor = .clear
        host.view.accessibilityViewIsModal = true
        if let page {
            coveredPage = page
            pageWasHiddenFromAccessibility = page.accessibilityElementsHidden
            page.accessibilityElementsHidden = true
        }
        window.rootViewController = host
        window.isHidden = false
        self.window = window
    }

    func dismiss() {
        window?.isHidden = true
        window?.rootViewController = nil
        window = nil
        coveredPage?.accessibilityElementsHidden = pageWasHiddenFromAccessibility
        coveredPage = nil
    }
}
