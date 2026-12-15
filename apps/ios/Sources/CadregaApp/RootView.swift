import SwiftUI

private struct BottomDockHeightKey: EnvironmentKey {
    static let defaultValue: CGFloat = 0
}

extension EnvironmentValues {
    @Entry var navigationTab: AppRouter.Tab = .home

    /// Height reserved above the home indicator for the compact floating bottom dock (0 when hidden or keyboard is up).
    var bottomDockHeight: CGFloat {
        get { self[BottomDockHeightKey.self] }
        set { self[BottomDockHeightKey.self] = newValue }
    }
}

/// The app's three places (Home, Bot, Artefatti) in a compact floating Liquid Glass capsule,
/// flanked by bubble-less Panoramica (left) and Notes (right) icons, plus the left-edge drawer.
///
/// Panoramica lives behind the three places, not over them. A drag upward from the dock (its empty
/// space, or any of its icons) lifts the screen in front as the deck's focused card, under the
/// finger; the Panoramica icon runs the same motion by itself. One controller
/// (`router.panoramicaTransition`) drives the root, the deck and the dock, so nothing moves twice.
struct RootView: View {
    @Environment(\.scenePhase) private var scenePhase
    @Environment(ComputerHub.self) private var hub
    @Environment(CallCoordinator.self) private var calls
    @Environment(AppRouter.self) private var router
    @Environment(\.colorScheme) private var scheme
    @State private var keyboard = KeyboardObserver.State.shared
    @Namespace private var tabMorph

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// The whole screen: what a lift's distances are measured against.
    @State private var screen = CGSize.zero
    /// A drag that became a lift owns its touch: the icon under the finger does not fire as well.
    @State private var liftOwnsTouch = false

    static let dockClearance: CGFloat = 54

    private var showsBottomDock: Bool {
        !router.showingDrawer && !router.showingNotes && !keyboard.isUp
            && (router.panoramicaMounted || router.hiddenTabBarCount == 0)
    }

    /// A lift can start: nothing covers the dock, and Panoramica is neither open nor on its way.
    private var canLift: Bool {
        !router.showingDrawer && !router.showingNotes && !router.showingPanoramica && !keyboard.isUp
            && router.panoramicaTransition.phase == .closed
    }

    var body: some View {
        @Bindable var router = router
        let transition = router.panoramicaTransition
        ZStack {
            // Mounted from a lift's first frame to a dismissal's last, and never cross-faded: the
            // root above it is what moves. An expanded card leaves in one frame (the router's
            // atomic finish), onto the chat already seated in the root.
            if router.panoramicaMounted {
                PanoramicaScreen(transition: transition) { router.finishPanoramicaEntryAtomically() }
                    .environment(\.bottomDockHeight, keyboard.isUp ? 0 : Self.dockClearance)
                    .accessibilityHidden(router.showingNotes || !router.showingPanoramica)
                    .transition(.identity)
                    .zIndex(0)
            }
            // The three places, in a stage of their own: above the deck, and moved as one card
            // without moving any view's frame (see `LiftStage`).
            LiftStage(transition: transition, hub: hub, router: router, calls: calls)
                .ignoresSafeArea()
                .allowsHitTesting(transition.phase == .closed)
                .zIndex(1)
        }
        .background {
            Color.clear
                .onGeometryChange(for: CGSize.self) { $0.size } action: { screen = $0 }
                .ignoresSafeArea()
        }
        .sensoryFeedback(trigger: router.showingPanoramica) { _, shown in shown ? .impact(weight: .light) : nil }
        .overlay {
            ZStack {
                if router.atRoot, !router.showingDrawer, !router.panoramicaMounted {
                    SidebarEdge().frame(maxWidth: .infinity, alignment: .leading)
                }

                SidebarOverlay(isOpen: $router.showingDrawer)

                if router.showingNotes {
                    NotesOverlayView()
                        .transition(.opacity)
                        .zIndex(22)
                }
            }
        }
        .overlay(alignment: .bottom) {
            if showsBottomDock {
                bottomDock
            }
        }
        .overlay { NotificationProgressView() }
        .overlay(alignment: .top) { CallSurface() }
        .onChange(of: scenePhase, initial: true) { _, phase in
            NotificationCoordinator.shared.router?.scene(router, active: phase == .active)
        }
        .onDisappear { NotificationCoordinator.shared.router?.scene(router, active: false) }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.protectedDataWillBecomeUnavailableNotification)) { _ in
            NotificationCoordinator.shared.lock()
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.protectedDataDidBecomeAvailableNotification)) { _ in
            guard scenePhase == .active else { return }
            NotificationCoordinator.shared.didBecomeActive()
            if hub.waitingForUnlock { Task { await hub.start() } }
        }
        .onChange(of: hub.liveRunSlotKeys, initial: true) { _, live in
            hub.runSlots.keepRunSlots(live)
            hub.sessions.warmActive(from: hub)
        }
        .sheet(item: $router.newChat) { request in
            NewChatScreen(request: request)
        }
        .sheet(isPresented: $router.showingComputers) {
            ComputerManagerSheet()
        }
        .onChange(of: router.showingComputers) { _, showing in
            if !showing { router.notificationUnavailable = false }
        }
        // The first launch, with no Mac yet: how to pair one, before anything else.
        .onChange(of: hub.restored) { _, restored in
            if restored, hub.computers.isEmpty { router.showingComputers = true }
        }
    }

    /// Compact floating bottom bar: Panoramica (left) · compact 3-tab Liquid Glass pill (center) · Notes (right).
    /// Sits on a soft dock-only canvas fade so side icons stay legible over scrolling chat content while
    /// keeping the ComposerBar above 100% pure refractive Liquid Glass.
    ///
    /// The whole strip, down to the screen's edge, is where a lift starts: the empty space beside
    /// the pill takes the touch itself, and a drag that begins on an icon and goes up lifts too.
    /// The pill and the fade follow the transition's one hide value, so they tuck away with the
    /// lift and come back with the card that expands into a chat, never twice.
    private var bottomDock: some View {
        let transition = router.panoramicaTransition
        let closed = transition.phase == .closed
        return HStack(alignment: .center, spacing: 0) {
            panoramicaButton
            Spacer(minLength: 8)
            compactTabPill
                .modifier(DockTuck(transition: transition, travel: reduceMotion ? 0 : Self.dockClearance * 2))
                .allowsHitTesting(closed)
                .accessibilityHidden(!closed)
            Spacer(minLength: 8)
            notesButton
        }
        .padding(.horizontal, 14)
        .padding(.top, 4)
        .padding(.bottom, 2)
        .background {
            ZStack {
                LinearGradient(stops: [
                    .init(color: .clear, location: 0),
                    .init(color: Color.canvas.opacity(0.92), location: 0.24),
                    .init(color: Color.canvas, location: 0.48),
                    .init(color: Color.canvas, location: 1)
                ], startPoint: .top, endPoint: .bottom)
                .modifier(DockTuck(transition: transition, travel: 0))
                .allowsHitTesting(false)
                // The empty space on both sides of the pill, as tall as the dock and the home
                // indicator's area under it. Only while a lift can start: with Panoramica open the
                // deck's own cards are under here.
                Color.clear
                    .contentShape(.rect)
                    .allowsHitTesting(canLift)
            }
            .ignoresSafeArea(edges: .bottom)
        }
        .modifier(DockLift(enabled: canLift, container: screen, ownsTouch: $liftOwnsTouch))
    }

    /// Tightly-padded 3-tab Liquid Glass capsule: keeps icons at full size while trimming excess pill padding.
    private var compactTabPill: some View {
        HStack(spacing: 2) {
            tabPillItem(
                tab: .home,
                label: "Home",
                icon: TabIcons.home(selected: router.tab == .home),
                badge: hub.waiting.count
            )
            tabPillItem(
                tab: .bots,
                label: "Bot",
                icon: TabIcons.bot(hub.segretarioLook, selected: router.tab == .bots, dark: scheme == .dark),
                fallbackSymbol: "eyes",
                badge: 0
            )
            tabPillItem(
                tab: .hub,
                label: "Artefatti",
                icon: TabIcons.artifacts(selected: router.tab == .hub),
                badge: 0
            )
        }
        .padding(4)
        .glassEffect(.regular.interactive(), in: .capsule)
        .animation(.spring(response: 0.28, dampingFraction: 0.84), value: router.tab)
    }

    private func tabPillItem(tab: AppRouter.Tab, label: String, icon: UIImage?, fallbackSymbol: String = "circle", badge: Int) -> some View {
        let isSelected = router.tab == tab
        return Button {
            guard !liftOwnsTouch else { return }
            if router.tab == tab {
                router.popToRoot(tab)
            } else {
                router.tab = tab
            }
        } label: {
            Group {
                if let icon {
                    Image(uiImage: icon).renderingMode(.template)
                } else {
                    Image(systemName: fallbackSymbol).font(.system(size: 19, weight: .medium))
                }
            }
            .foregroundStyle(Color.ink)
            .overlay(alignment: .topTrailing) {
                if badge > 0 {
                    Text(badge > 99 ? "99+" : "\(badge)")
                        .font(.system(size: 10, weight: .bold).monospacedDigit())
                        .foregroundStyle(.white)
                        .padding(.horizontal, 4.5)
                        .frame(minWidth: 17, minHeight: 17)
                        .background(Color.red, in: .capsule)
                        .offset(x: 9, y: -6)
                }
            }
            .frame(width: 56, height: 40)
            .background {
                if isSelected {
                    Capsule()
                        .fill(Color.ink.opacity(scheme == .dark ? 0.16 : 0.09))
                        .matchedGeometryEffect(id: "root-tab-pill", in: tabMorph)
                }
            }
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(badge > 0 ? "\(label), \(badge) da leggere" : label)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }

    /// Clean bubble-less icon to the left of the central Liquid Glass tab bar: opens Panoramica
    /// (overlapping squares icon + active screens count badge) with the lift's own motion, and
    /// from Panoramica goes back to the screen beneath, which grows out of the focused card.
    private var panoramicaButton: some View {
        let count = PanoramicaFeed.ordered(hub.chats(topLevelOnly: true)).count
        return Button {
            guard !liftOwnsTouch else { return }
            if router.showingPanoramica {
                router.closePanoramica()
            } else {
                router.openPanoramica()
            }
        } label: {
            Image(systemName: "square.on.square")
                .font(.system(size: 18, weight: .medium))
                .foregroundStyle(Color.ink)
                .frame(width: 44, height: 44)
                .overlay(alignment: .topTrailing) {
                    if count > 0 {
                        Text(count > 99 ? "99+" : "\(count)")
                            .font(.system(size: 10, weight: .bold).monospacedDigit())
                            .foregroundStyle(Color.onInkFill)
                            .padding(.horizontal, 4.5)
                            .frame(minWidth: 17, minHeight: 17)
                            .background(Color.inkFill, in: .capsule)
                            .overlay { Capsule().stroke(Color.canvas, lineWidth: 1.5) }
                            .offset(x: -1, y: 2)
                    }
                }
                .contentShape(.circle)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(router.showingPanoramica ? "Torna alla schermata precedente" : count == 0 ? "Panoramica" : "Panoramica, \(count) schermate attive")
        .accessibilityHint(router.showingPanoramica ? "" : "Scorri le chat attive e le loro schede")
    }

    /// Clean bubble-less icon symmetrically opposite Panoramica (bottom-right of the tab bar):
    /// opens the frosted Notes (Stash) overlay with visual cards synced across iPhone and Mac.
    private var notesButton: some View {
        let count = hub.notes.items.count
        return Button {
            guard !liftOwnsTouch else { return }
            router.openNotes()
        } label: {
            Image(systemName: "note.text")
                .font(.system(size: 18, weight: .medium))
                .foregroundStyle(Color.ink)
                .frame(width: 44, height: 44)
                .overlay(alignment: .topTrailing) {
                    if count > 0 {
                        Text(count > 99 ? "99+" : "\(count)")
                            .font(.system(size: 10, weight: .bold).monospacedDigit())
                            .foregroundStyle(Color.onInkFill)
                            .padding(.horizontal, 4.5)
                            .frame(minWidth: 17, minHeight: 17)
                            .background(Color.inkFill, in: .capsule)
                            .overlay { Capsule().stroke(Color.canvas, lineWidth: 1.5) }
                            .offset(x: -1, y: 2)
                    }
                }
                .contentShape(.circle)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(count == 0 ? "Note" : "Note, \(count) salvate")
        .accessibilityHint("Apri le note salvate su iPhone e Mac")
    }
}

/// The three places (Home, Bot, Artefatti), each with its own stack: what a lift picks up as one
/// card. It reads the router by itself, so the stage that hosts it never has to hand it new values.
private struct RootPlaces: View {
    @Environment(AppRouter.self) private var router
    @State private var keyboard = KeyboardObserver.State.shared

    var body: some View {
        @Bindable var router = router
        ZStack {
            tabLayer(tab: .home) {
                NavigationStack(path: $router.homePath) {
                    HomeScreen().bottomDockClearance().cadregaDestinations()
                }
            }
            tabLayer(tab: .bots) {
                NavigationStack(path: $router.botsPath) {
                    BotHomeScreen().bottomDockClearance().cadregaDestinations()
                }
            }
            tabLayer(tab: .hub) {
                NavigationStack(path: $router.hubPath) {
                    HubScreen().bottomDockClearance().cadregaDestinations()
                }
            }
        }
        .environment(\.bottomDockHeight, !keyboard.isUp && router.hiddenTabBarCount == 0 ? RootView.dockClearance : 0)
        .environment(\.isLiveSurface, !router.showingPanoramica && !router.showingNotes)
        .accessibilityHidden(router.showingDrawer || router.showingPanoramica || router.showingNotes)
        .sensoryFeedback(.selection, trigger: router.tab)
    }

    @ViewBuilder
    private func tabLayer<Content: View>(tab: AppRouter.Tab, @ViewBuilder content: () -> Content) -> some View {
        let active = router.tab == tab
        content()
            .environment(\.navigationTab, tab)
            .opacity(active ? 1 : 0)
            .allowsHitTesting(active)
            .accessibilityHidden(!active)
            .zIndex(active ? 1 : 0)
    }
}

/// The live root as the deck's focused card, while a lift, a settle or a dismissal runs: clipped,
/// scaled around the screen's centre and moved (the deck's own layout of that card), above the
/// deck and with that card's shadow and rim. Open, it hands over to the deck's own card and stays
/// out of the way; a card that expands finds it full size again underneath, unseen until the deck
/// leaves in one frame.
///
/// The places live in a hosting controller of their own because of how the card is moved. UIKit
/// derives a view's safe area from frames: scale the root with a view transform and its frame
/// leaves the screen's edges, the navigation stacks lose the status bar's inset, and their bars
/// slide to the card's top mid-lift. So nothing here changes a frame: the card's geometry is the
/// stage layer's `sublayerTransform`, and the clip, rim and shadow are layer properties. That also
/// keeps a lift off SwiftUI's layout: the transition's display-link values are read in
/// `updateUIViewController` and written straight to Core Animation.
private struct LiftStage: UIViewControllerRepresentable {
    let transition: PanoramicaTransitionController
    let hub: ComputerHub
    let router: AppRouter
    let calls: CallCoordinator

    /// What the scene tells the places, carried across: a hosting controller does not hear it.
    @MainActor
    @Observable
    final class Scene {
        var phase = ScenePhase.active
    }

    private struct Places: View {
        let scene: Scene

        var body: some View {
            RootPlaces().environment(\.scenePhase, scene.phase)
        }
    }

    func makeCoordinator() -> Scene { Scene() }

    func makeUIViewController(context: Context) -> LiftStageController {
        // A hosting controller starts from an empty environment: what the app sets above the root
        // (the hub, the router, the tint) and the scene's phase are handed over here.
        context.coordinator.phase = context.environment.scenePhase
        return LiftStageController(router: router, places: AnyView(
            Places(scene: context.coordinator).environment(hub).environment(router).environment(calls).tint(Color.ink)
        ))
    }

    func updateUIViewController(_ controller: LiftStageController, context: Context) {
        if context.coordinator.phase != context.environment.scenePhase {
            context.coordinator.phase = context.environment.scenePhase
        }
        let phase = transition.phase
        switch phase {
        case .closed:
            controller.rest()
        case .expandingToChat:
            controller.rest(hidden: true)
        case .lifting, .dismissing, .open:
            controller.card(
                scale: transition.rootScale, offset: transition.rootOffset,
                radius: transition.rootCornerRadius, rise: min(1, transition.liftProgress * 5),
                handedOver: phase == .open
            )
        }
    }
}

@MainActor
private final class LiftStageController: UIViewController {
    private let host: UIHostingController<AnyView>
    /// What the transform moves: the shadow, the places and the rim, as one card.
    private let stage = UIView()
    private let shadow = UIView()
    private let rim = UIView()
    private var handedOver = false

    private weak var router: AppRouter?

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        router?.window = view.window
    }

    init(router: AppRouter, places: AnyView) {
        self.router = router
        host = UIHostingController(rootView: places)
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    /// Above the deck the stage takes no touch of its own: as a card, or handed over, what is
    /// under the finger is the deck.
    private final class Passthrough: UIView {
        override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
            let hit = super.hitTest(point, with: event)
            return hit === self ? nil : hit
        }
    }

    override func loadView() {
        view = Passthrough()
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear
        stage.frame = view.bounds
        stage.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(stage)

        shadow.backgroundColor = UIColor(Color.canvas)
        shadow.layer.cornerCurve = .continuous
        shadow.layer.shadowColor = UIColor.black.cgColor
        shadow.layer.shadowRadius = 14
        shadow.layer.shadowOffset = CGSize(width: 0, height: 7)
        shadow.layer.shadowOpacity = 0
        shadow.isUserInteractionEnabled = false
        shadow.isHidden = true

        rim.layer.cornerCurve = .continuous
        rim.layer.borderWidth = 0.75
        rim.isUserInteractionEnabled = false
        rim.isHidden = true

        addChild(host)
        host.view.backgroundColor = UIColor(Color.canvas)
        host.view.layer.cornerCurve = .continuous
        for element in [shadow, host.view!, rim] {
            element.frame = stage.bounds
            element.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            stage.addSubview(element)
        }
        host.didMove(toParent: self)
        updateRim()
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (self: LiftStageController, _) in
            self.updateRim()
        }
    }

    private func updateRim() {
        let dark = traitCollection.userInterfaceStyle == .dark
        rim.layer.borderColor = (dark ? UIColor.white.withAlphaComponent(0.14) : UIColor.black.withAlphaComponent(0.08)).cgColor
    }

    /// The places as they are with no deck: the whole screen, square, in front. Hidden under a
    /// card of the deck that grows into a chat.
    func rest(hidden: Bool = false) {
        handedOver = false
        stage.layer.removeAllAnimations()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        stage.layer.sublayerTransform = CATransform3DIdentity
        stage.alpha = hidden ? 0 : 1
        stage.isUserInteractionEnabled = !hidden
        host.view.layer.cornerRadius = 0
        host.view.layer.masksToBounds = false
        shadow.isHidden = true
        rim.isHidden = true
        CATransaction.commit()
    }

    /// The places as the deck's focused card. Landed on it (`handedOver`), the card dissolves into
    /// the deck's own: over the same chat nothing is seen to change, over another screen (Home, a
    /// list) it is one soft hand-over. The way back is immediate: the deck hides its card at once.
    func card(scale: CGFloat, offset: CGSize, radius: CGFloat, rise: CGFloat, handedOver: Bool) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        stage.isUserInteractionEnabled = false
        stage.layer.sublayerTransform = CATransform3DMakeAffineTransform(
            CGAffineTransform(translationX: offset.width, y: offset.height).scaledBy(x: scale, y: scale)
        )
        host.view.layer.cornerRadius = radius
        host.view.layer.masksToBounds = radius > 0
        shadow.isHidden = false
        shadow.layer.cornerRadius = radius
        shadow.layer.shadowOpacity = Float(0.24 * rise)
        shadow.layer.shadowPath = UIBezierPath(roundedRect: shadow.bounds, cornerRadius: radius).cgPath
        rim.isHidden = false
        rim.layer.cornerRadius = radius
        rim.alpha = rise
        CATransaction.commit()

        guard handedOver != self.handedOver else { return }
        self.handedOver = handedOver
        stage.layer.removeAllAnimations()
        if handedOver, !UIAccessibility.isReduceMotionEnabled {
            UIView.animate(withDuration: 0.16, delay: 0, options: [.curveEaseOut, .allowUserInteraction]) {
                self.stage.alpha = 0
            }
        } else {
            stage.alpha = handedOver ? 0 : 1
        }
    }
}

/// The tab pill, and the dock's fade, on the transition's one hide value: they go with the lift
/// under the finger, frame by frame, and come back on the spring of the card that expands into a
/// chat (the value jumps there, the motion does not).
private struct DockTuck: ViewModifier {
    let transition: PanoramicaTransitionController
    /// How far down the content goes when hidden; 0 only fades it.
    let travel: CGFloat

    /// The deck's own spring for a card that grows to the full screen.
    static let expansion = Animation.interpolatingSpring(mass: 1, stiffness: 520, damping: 45)

    func body(content: Content) -> some View {
        let hide = transition.dockHideProgress
        let isExpanding = if case .expandingToChat = transition.phase { true } else { false }
        content
            .offset(y: travel * hide)
            .opacity(1 - hide)
            .animation(isExpanding ? Self.expansion : nil, value: hide)
    }
}

/// The lift's gesture, on the whole dock: a drag that goes upward picks up the screen in front and
/// carries it under the finger; let go, the router settles it into the deck or back. It runs
/// beside the icons' own taps, never before them: a tap, or a drag that does not go up, is theirs.
///
/// Its state lives here, so a moving finger re-evaluates this modifier and not the root.
private struct DockLift: ViewModifier {
    let enabled: Bool
    /// The whole screen: what the lift's distances are measured against.
    let container: CGSize
    @Binding var ownsTouch: Bool
    @Environment(AppRouter.self) private var router
    @GestureState private var touching = false
    /// Where the finger was when the drag became a lift: the lift starts from rest there.
    @State private var origin: CGSize?

    func body(content: Content) -> some View {
        content
            .simultaneousGesture(
                DragGesture(minimumDistance: 4, coordinateSpace: .global)
                    .updating($touching) { _, state, _ in state = true }
                    .onChanged { changed($0) }
                    .onEnded { ended($0) }
            )
            .onChange(of: touching) { _, down in
                if !down { released() }
            }
    }

    private func changed(_ value: DragGesture.Value) {
        let moved = value.translation
        if origin == nil {
            // Upward, and more up than sideways: anything else stays a tap or a sideways slide.
            guard enabled, moved.height <= -6, -moved.height >= abs(moved.width),
                  container.height > 0, router.beginPanoramicaLift() else { return }
            origin = moved
            ownsTouch = true
        }
        guard let origin else { return }
        router.updatePanoramicaLift(
            translation: CGSize(width: moved.width - origin.width, height: moved.height - origin.height),
            containerSize: container
        )
    }

    private func ended(_ value: DragGesture.Value) {
        guard let origin else { return }
        self.origin = nil
        router.endPanoramicaLift(
            translation: CGSize(width: value.translation.width - origin.width, height: value.translation.height - origin.height),
            velocity: CGPoint(x: value.velocity.width, y: value.velocity.height),
            containerSize: container
        )
        returnTouch()
    }

    /// The finger is gone. A touch that ended has been through `ended`; one the system took away
    /// (an alert, the app switcher) only gets here, and its lift goes back.
    private func released() {
        Task { @MainActor in
            guard origin != nil else { return }
            origin = nil
            router.cancelPanoramicaLift()
            returnTouch()
        }
    }

    /// The icon under the finger gets its taps back once this touch's own tap can no longer fire.
    private func returnTouch() {
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(160))
            if origin == nil { ownsTouch = false }
        }
    }
}

/// Reserves bottom safe area inside a `NavigationStack` screen so composers and scroll ends sit cleanly
/// above the compact floating bottom dock without overlapping it, while still letting scroll views pass behind.
private struct BottomDockClearanceModifier: ViewModifier {
    @Environment(\.bottomDockHeight) private var height

    func body(content: Content) -> some View {
        content.safeAreaInset(edge: .bottom, spacing: 0) {
            if height > 0 {
                Color.clear
                    .frame(height: height)
                    .allowsHitTesting(false)
            }
        }
    }
}

/// Hides the floating bottom dock while full-screen artifact readers are on screen.
private struct HidesBottomDockModifier: ViewModifier {
    @Environment(AppRouter.self) private var router
    @State private var hidden = false

    func body(content: Content) -> some View {
        content
            .onAppear {
                guard !hidden else { return }
                hidden = true
                router.hiddenTabBarCount += 1
            }
            .onDisappear {
                guard hidden else { return }
                hidden = false
                router.hiddenTabBarCount = max(0, router.hiddenTabBarCount - 1)
            }
    }
}

extension View {
    func bottomDockClearance() -> some View {
        modifier(BottomDockClearanceModifier())
    }

    func hidesBottomDock() -> some View {
        modifier(HidesBottomDockModifier())
    }

    /// Every screen a tab can push: a chat, a Hub place, a page, a canvas or a widget.
    func cadregaDestinations() -> some View {
        self
            .navigationDestination(for: ChatRef.self) { ConversationScreen(ref: $0).bottomDockClearance() }
            .navigationDestination(for: HubRoute.self) { route in
                Group {
                    switch route {
                    case .projects: ProjectsScreen()
                    case .project(let computerID, let cwd): ProjectDetailScreen(computerID: computerID, cwd: cwd)
                    case .spazio: ArtifactsScreen(filter: .pages)
                    case .images: ArtifactsScreen(filter: .media)
                    case .canvas: ArtifactsScreen(filter: .canvas)
                    case .later: ChatListScreen(mode: .later)
                    case .activity: ChatListScreen(mode: .activity)
                    case .settings: SettingsScreen()
                    case .search: SearchScreen()
                    }
                }
                .bottomDockClearance()
            }
            .navigationDestination(for: ArtifactRoute.self) { route in
                switch route {
                case .page(let ref): PageReaderScreen(ref: ref)
                case .canvas(let computerID, let canvasID, let title): CanvasViewerScreen(computerID: computerID, canvasID: canvasID, title: title)
                case .widget(let computerID, let widget): WidgetViewerScreen(computerID: computerID, widget: widget)
                }
            }
    }
}
