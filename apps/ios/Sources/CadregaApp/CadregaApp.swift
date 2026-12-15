import SwiftUI

@main
struct CadregaApp: App {
    @State private var hub: ComputerHub
    @State private var calls: CallCoordinator
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @Environment(\.scenePhase) private var phase
    @AppStorage("appearance") private var appearance = "system"

    init() {
        let hub = ComputerHub()
        _hub = State(initialValue: hub)
        let coordinator = CallCoordinator(hub: hub)
        _calls = State(initialValue: coordinator)
        NotificationCoordinator.shared.bind(hub: hub, calls: coordinator)
    }

    var body: some Scene {
        WindowGroup {
            CadregaWindow()
                .preferredColorScheme(appearance == "light" ? .light : appearance == "dark" ? .dark : nil)
                .tint(Color.ink)
                .environment(hub)
                .environment(calls)
                .task { KeyboardObserver.prepare() }
        }
        .onChange(of: phase, initial: true) { _, phase in
            guard ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] == nil else { return }
            switch phase {
            case .active:
                hub.didBecomeActive()
                NotificationCoordinator.shared.didBecomeActive()
            case .background:
                calls.didEnterBackground()
                hub.didEnterBackground()
                NotificationCoordinator.shared.didEnterBackground()
            default: break
            }
        }
    }
}

/// Each iPad window owns its navigation. Calls, sessions and APNs are process-wide.
private struct CadregaWindow: View {
    @State private var router = AppRouter()

    var body: some View { RootView().environment(router) }
}

/// Where the app is: the tab in front, each tab's path, and the sheets open.
@MainActor
@Observable
final class AppRouter {
    enum Tab: Hashable { case home, bots, hub }

    let sceneID = UUID()
    @ObservationIgnored weak var window: UIWindow?
    @ObservationIgnored var renderedNotices: [UUID: [RenderedNotice]] = [:]
    var notificationProgress: NotificationRouter.Progress?
    var highlightedApproval: RenderedNotice?
    var notificationUnavailable = false
    var tab: Tab = .home
    var homePath = NavigationPath()
    var botsPath = NavigationPath()
    var hubPath = NavigationPath()
    /// The Bot the Bot tab opens on: the last one picked, kept across launches.
    var activeBot: ChatRef? {
        didSet {
            if let activeBot, let data = try? JSONEncoder().encode(activeBot) { UserDefaults.standard.set(data, forKey: Self.activeBotKey) } else if activeBot == nil { UserDefaults.standard.removeObject(forKey: Self.activeBotKey) }
        }
    }
    var listMode: ListMode = .activity
    /// The Computer the lists show; nil: every one. Each place keeps its own.
    var computerFilter: String?
    var projectsComputerFilter: String?
    var artifactsComputerFilter: String?
    var newChat: NewChatRequest?
    var showingComputers = false
    var showingDrawer = false
    var showingBotPicker = false
    /// The one owner of Panoramica's motion: it drives the root's lift and the deck together, and
    /// the deck stays mounted from a lift's first frame to a dismissal's last (`panoramicaMounted`).
    @ObservationIgnored let panoramicaTransition = PanoramicaTransitionController()
    /// A lift on its way to the open deck: the button's, or a drag let go past the threshold.
    private var panoramicaCommitted = false
    /// Panoramica is the place in front: open, settling open, or expanding one of its cards into a
    /// chat. A finger still lifting the root has not opened it, and a dismissal has already left it.
    var showingPanoramica: Bool {
        switch panoramicaTransition.phase {
        case .open, .expandingToChat: true
        case .lifting: panoramicaCommitted
        case .closed, .dismissing: false
        }
    }
    /// The deck is on screen, behind the lifted root or in front of the seated one.
    var panoramicaMounted: Bool { panoramicaTransition.phase != .closed }
    @ObservationIgnored private(set) var panoramicaPresentationID = UUID()
    /// A card of the deck is growing into its chat, already seated beneath it.
    private(set) var isEnteringPanoramicaChat = false
    var panoramicaInitialChat: ChatRef?
    var panoramicaSlotID: String?
    var panoramicaComposerRef: ChatRef?
    var showingNotes = false
    /// The live chat currently on screen (outside Panoramica), so Notes inserts straight into its composer.
    var chatByTab: [Tab: ChatRef] = [:]
    var activeChatRef: ChatRef? { chatByTab[tab] }
    /// Incremented while full-screen readers (Page / Canvas / Widget) are pushed on screen.
    var hiddenTabBarCount = 0

    private static let activeBotKey = "bots.active"

    init() {
        if let data = UserDefaults.standard.data(forKey: Self.activeBotKey) { activeBot = try? JSONDecoder().decode(ChatRef.self, from: data) }
        // For screenshots and UI checks: `-ui.tab hub -ui.route projects` at launch (arguments only, never stored).
        let defaults = UserDefaults.standard
        switch defaults.string(forKey: "ui.tab") {
        case "bots": tab = .bots
        case "hub": tab = .hub
        default: break
        }
        let routes: [String: HubRoute] = ["projects": .projects, "spazio": .spazio, "images": .images, "later": .later, "activity": .activity, "canvas": .canvas, "settings": .settings, "search": .search]
        if let name = defaults.string(forKey: "ui.route"), let route = routes[name] { hubPath = NavigationPath([route]) }
        if defaults.bool(forKey: "ui.botPicker") { showingBotPicker = true }
        if defaults.bool(forKey: "ui.drawer") { showingDrawer = true }
        var opensPanoramica = defaults.bool(forKey: "ui.panoramica")
        if defaults.bool(forKey: "ui.notes") { showingNotes = true }
        if let pchat = defaults.string(forKey: "ui.panoramicaChat")?.split(separator: "/"), pchat.count == 2 {
            panoramicaInitialChat = ChatRef(computerID: String(pchat[0]), conversationID: String(pchat[1]))
            opensPanoramica = true
        }
        // `-ui.chat <computerID>/<conversationID>` opens a chat on Home, `-ui.botChat …` a Bot's chat
        // on the Bot tab, over the list of Bots; `-ui.compose YES` the new chat's sheet.
        if let chat = defaults.string(forKey: "ui.chat")?.split(separator: "/"), chat.count == 2 {
            homePath = NavigationPath([ChatRef(computerID: String(chat[0]), conversationID: String(chat[1]))])
        }
        if let bot = defaults.string(forKey: "ui.botChat")?.split(separator: "/"), bot.count == 2 {
            let ref = ChatRef(computerID: String(bot[0]), conversationID: String(bot[1]))
            tab = .bots
            activeBot = ref
            botsPath = NavigationPath([ref])
        }
        if defaults.bool(forKey: "ui.compose") { newChat = NewChatRequest() }
        if opensPanoramica {
            panoramicaCommitted = true
            panoramicaTransition.openAnimated()
        }
    }

    /// Opens Panoramica in place, optionally starting on a specific active chat: the screen in
    /// front shrinks into the deck's focused card.
    func openPanoramica(startingAt ref: ChatRef? = nil) {
        panoramicaPresentationID = UUID()
        showingDrawer = false
        panoramicaInitialChat = ref ?? activeChatRef
        isEnteringPanoramicaChat = false
        panoramicaCommitted = true
        panoramicaTransition.openAnimated()
    }

    /// Closes Panoramica and returns to whatever screen was beneath: it grows back from the focused
    /// card. Not animated, or while a card is already expanding, the deck leaves in one frame.
    func closePanoramica(animated: Bool = true) {
        switch panoramicaTransition.phase {
        case .closed:
            isEnteringPanoramicaChat = false
            panoramicaCommitted = false
        case .lifting where animated, .open where animated:
            isEnteringPanoramicaChat = false
            panoramicaCommitted = false
            panoramicaTransition.closeAnimated()
        case .dismissing where animated:
            break
        default:
            finishPanoramicaEntryAtomically()
        }
    }

    /// The expanded card covers the screen exactly as the chat seated beneath it does: the deck
    /// leaves in one frame, with no animation and no cross-fade between the two.
    func finishPanoramicaEntryAtomically() {
        var tx = Transaction(animation: nil)
        tx.disablesAnimations = true
        withTransaction(tx) {
            isEnteringPanoramicaChat = false
            panoramicaCommitted = false
            panoramicaTransition.finishAtomicDismiss()
        }
    }

    /// A finger starts lifting the screen in front from the dock: the deck mounts behind it, on the
    /// chat in front when there is one. False when a lift cannot start here.
    @discardableResult
    func beginPanoramicaLift() -> Bool {
        guard panoramicaTransition.phase == .closed, !showingDrawer, !showingNotes else { return false }
        panoramicaPresentationID = UUID()
        panoramicaInitialChat = activeChatRef
        isEnteringPanoramicaChat = false
        panoramicaCommitted = false
        panoramicaTransition.beginInteractiveLift()
        return true
    }

    func updatePanoramicaLift(translation: CGSize, containerSize: CGSize) {
        panoramicaTransition.updateInteractiveLift(translation: translation, containerSize: containerSize)
    }

    /// The finger left. Far enough, or flicked upward, the lift settles into the open deck (true);
    /// otherwise the screen springs back to where it was and nothing else changes.
    @discardableResult
    func endPanoramicaLift(translation: CGSize, velocity: CGPoint, containerSize: CGSize) -> Bool {
        let committed = panoramicaTransition.endInteractiveLift(translation: translation, velocity: velocity, containerSize: containerSize)
        if committed { panoramicaCommitted = true }
        return committed
    }

    /// The touch was taken away before it ended (a system gesture, an alert): the screen goes back.
    func cancelPanoramicaLift() {
        guard panoramicaTransition.phase == .lifting, !panoramicaCommitted else { return }
        panoramicaTransition.closeAnimated()
    }

    /// Opens the frosted Notes (Stash) overlay above the current screen.
    func openNotes() {
        showingDrawer = false
        withAnimation(.spring(duration: 0.24, bounce: 0)) {
            showingNotes = true
        }
    }

    /// Dismisses the frosted Notes overlay smoothly.
    func closeNotes() {
        withAnimation(.spring(duration: 0.2, bounce: 0)) {
            showingNotes = false
        }
    }

    struct ComposerTarget {
        var composer: ComposerModel
        var computer: Computer
        var label: String
        var switchesToHome: Bool
    }

    /// Resolves whichever composer is currently active: the open conversation (a Bot's too, once
    /// its chat is pushed over the list of Bots) or Home's new-chat composer.
    func activeComposerTarget(in hub: ComputerHub) -> ComposerTarget? {
        if showingPanoramica,
           let draft = hub.panoramicaDrafts.first(where: { $0.slot.id == panoramicaSlotID }) {
            guard let computer = draft.composer.computerID.flatMap({ hub.computer($0) }) else { return nil }
            return ComposerTarget(composer: draft.composer, computer: computer, label: "Nuova chat", switchesToHome: false)
        }
        let ref = showingPanoramica ? panoramicaComposerRef : activeChatRef
        if let ref, let computer = hub.computer(ref.computerID) {
            let session = hub.sessions.session(for: ref)
            let chat = computer.conversation(ref.conversationID)
            let title = chat?.bot.flatMap { $0.name.isEmpty ? nil : $0.name } ?? chat?.displayTitle ?? "chat attiva"
            return ComposerTarget(composer: session.composer, computer: computer, label: title, switchesToHome: false)
        }
        if showingPanoramica { return nil }
        // The Bot tab at its list has no chat in front: the Bot picked last is not a target.
        guard let computer = hub.homeComposer.computerID.flatMap({ hub.computer($0) }) ?? hub.defaultComputer else {
            return nil
        }
        if hub.homeComposer.computerID == nil {
            hub.homeComposer.retarget(to: computer)
        }
        let needsSwitch = tab != .home || !homePath.isEmpty
        return ComposerTarget(composer: hub.homeComposer, computer: computer, label: "Nuova chat", switchesToHome: needsSwitch)
    }

    /// Seat the destination below the expanding card, with no animation: it is hidden until the
    /// card covers it. Returning to the visible chat keeps its navigation stack, scroll position
    /// and current composer in place. A Bot's chat sits over the list of Bots, as when opened there.
    func prepareChatUnderPanoramica(_ ref: ChatRef, bot: Bool = false) {
        isEnteringPanoramicaChat = true
        guard activeChatRef != ref else { return }
        var tx = Transaction(animation: nil)
        tx.disablesAnimations = true
        withTransaction(tx) {
            showingDrawer = false
            if bot {
                tab = .bots
                activeBot = ref
                botsPath = NavigationPath([ref])
            } else {
                tab = .home
                homePath = NavigationPath([ref])
            }
        }
    }

    /// Opens a chat where it belongs: a Bot's on the Bot tab, pushed over the list of Bots (Back
    /// returns to it), any other on the tab in front (Home when the Bot tab is in front).
    func open(_ ref: ChatRef, bot: Bool = false) {
        showingDrawer = false
        if bot {
            tab = .bots
            activeBot = ref
            botsPath = NavigationPath([ref])
            return
        }
        switch tab {
        case .hub: hubPath.append(ref)
        case .home: homePath.append(ref)
        case .bots:
            tab = .home
            homePath = NavigationPath([ref])
        }
    }

    /// Pops the given tab back to its root screen when its tab icon is tapped while already selected.
    func popToRoot(_ target: Tab) {
        switch target {
        case .home: homePath = NavigationPath()
        case .bots: botsPath = NavigationPath()
        case .hub: hubPath = NavigationPath()
        }
    }

    /// One of the sidebar's three ways: the tab it names, at its first screen.
    func go(_ nav: SidebarNav) {
        showingDrawer = false
        switch nav {
        case .home:
            tab = .home
            homePath = NavigationPath()
        case .bots:
            tab = .bots
            botsPath = NavigationPath()
        case .artifacts:
            tab = .hub
            hubPath = NavigationPath()
        }
    }

    /// The tab in front shows its first screen: the sidebar opens with a swipe from the left edge.
    var atRoot: Bool {
        switch tab {
        case .home: homePath.isEmpty
        case .bots: botsPath.isEmpty
        case .hub: hubPath.isEmpty
        }
    }

    /// Something pushed on the tab in front: a page, a canvas, a Hub place.
    func push<Value: Hashable>(_ value: Value) {
        switch tab {
        case .home: homePath.append(value)
        case .bots: botsPath.append(value)
        case .hub: hubPath.append(value)
        }
    }

    /// A Hub place, opened from anywhere (the drawer, Home): on the Hub tab, at its root.
    func openHub(_ route: HubRoute) {
        showingDrawer = false
        tab = .hub
        hubPath = NavigationPath([route])
    }

    /// The screen in front is gone (a chat archived): one step back.
    func back() {
        switch tab {
        case .home: if !homePath.isEmpty { homePath.removeLast() }
        case .bots: if !botsPath.isEmpty { botsPath.removeLast() }
        case .hub: if !hubPath.isEmpty { hubPath.removeLast() }
        }
    }

    /// The composer for a new chat, on a Mac or the default one, with a text already written.
    func compose(on computerID: String? = nil, cwd: String? = nil, text: String? = nil) {
        showingDrawer = false
        newChat = NewChatRequest(computerID: computerID, cwd: cwd, text: text)
    }

    /// A Computer is gone: nothing of it stays open or filtered.
    func forget(_ computerID: String) {
        homePath = NavigationPath()
        botsPath = NavigationPath()
        hubPath = NavigationPath()
        if activeBot?.computerID == computerID { activeBot = nil }
        chatByTab = chatByTab.filter { $0.value.computerID != computerID }
        if computerFilter == computerID { computerFilter = nil }
        if projectsComputerFilter == computerID { projectsComputerFilter = nil }
        if artifactsComputerFilter == computerID { artifactsComputerFilter = nil }
    }
}

/// The places of the Hub, each a screen of its own.
enum HubRoute: Hashable {
    case projects
    case project(computerID: String, cwd: String)
    case spazio
    case images
    case later
    case activity
    case canvas
    case settings
    case search
}

struct NewChatRequest: Identifiable {
    let id = UUID()
    var computerID: String?
    var cwd: String?
    var text: String?
}

/// What the Artefatti tab opens.
enum ArtifactRoute: Hashable {
    case page(PageRef)
    case canvas(computerID: String, canvasID: String, title: String)
    case widget(computerID: String, widget: WidgetEntry)

    var computerID: String {
        switch self {
        case .page(let ref): ref.computerID
        case .canvas(let id, _, _), .widget(let id, _): id
        }
    }
}

/// The chat lists the Hub opens.
enum ListMode: String, CaseIterable, Identifiable {
    case projects, activity, later
    var id: String { rawValue }
    var label: String {
        switch self {
        case .projects: "Progetti"
        case .activity: "Attività"
        case .later: "Later"
        }
    }
    var symbol: String {
        switch self {
        case .projects: "folder"
        case .activity: "bolt.horizontal"
        case .later: "bookmark"
        }
    }
}
