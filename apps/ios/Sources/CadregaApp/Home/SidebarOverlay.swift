import SwiftUI

/// A frosted drawer with navigation, a single chat stream, search and quick actions.
struct SidebarOverlay: View {
    @Binding var isOpen: Bool
    @Environment(ComputerHub.self) private var hub
    @Environment(AppRouter.self) private var router
    @Environment(\.colorScheme) private var scheme
    @State private var query = ""
    @State private var searching = false
    @FocusState private var typing: Bool
    static let spring = Animation.spring(response: 0.42, dampingFraction: 0.86)
    var body: some View {
        GeometryReader { proxy in
            let width = proxy.size.width
            ZStack {
                if isOpen {
                    backdrop
                        .ignoresSafeArea()
                        .onTapGesture { close() }
                        .transition(.opacity)
                        .accessibilityLabel("Chiudi")
                        .accessibilityAddTraits(.isButton)
                    content(width: width, bottom: proxy.safeAreaInsets.bottom)
                        .transition(.modifier(active: Arrive(progress: 0), identity: Arrive(progress: 1)))
                }
            }
            .frame(width: proxy.size.width, height: proxy.size.height)
        }
        .allowsHitTesting(isOpen)
        .animation(Self.spring, value: isOpen)
        .onChange(of: isOpen) {
            if !isOpen {
                query = ""
                searching = false
                typing = false
            }
        }
        .onAppear {
            if let words = UserDefaults.standard.string(forKey: "ui.sidebarSearch") {
                query = words
                searching = true
            }
        }
    }

    private func close() {
        withAnimation(Self.spring) { isOpen = false }
    }

    /// The page behind, frosted: a heavy blur under a veil of the theme's own ground.
    private var backdrop: some View {
        ZStack {
            Rectangle().fill(.ultraThinMaterial)
            Color.canvas.opacity(scheme == .dark ? 0.55 : 0.6)
        }
        .contentShape(.rect)
    }

    private func content(width: CGFloat, bottom: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            ways
                .padding(.horizontal, 20)
                .padding(.top, 14)
            ChatBrowser(presentation: .sidebar(query: query, bottom: bottom, close: close))
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .overlay(alignment: .bottom) { controls }
        .gesture(DrawerDismissGesture(width: width, close: close))
    }

    // MARK: The three ways, and the cross

    private var ways: some View {
        ZStack(alignment: .topTrailing) {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(SidebarNav.allCases) { nav($0) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button(action: close) {
                Image(systemName: "xmark")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(Color.ink)
                    .frame(width: 40, height: 40)
                    .contentShape(.circle)
            }
            .buttonStyle(.plain)
            .glassEffect(.regular.interactive(), in: .circle)
            .padding(.top, 4)
            .accessibilityLabel("Chiudi la barra laterale")
        }
    }

    private func nav(_ item: SidebarNav) -> some View {
        let current = isCurrent(item)
        return Button { go(item) } label: {
            HStack(spacing: 13) {
                icon(item)
                    .frame(width: 28, height: 28)
                Text(item.title)
                    .font(.system(size: 20, weight: .medium))
                    .foregroundStyle(Color.ink)
                    .lineLimit(1)
            }
            .padding(.horizontal, 12)
            .frame(height: 48)
            .background { if current { Capsule().fill(Color.ink.opacity(0.09)) } }
            .contentShape(.capsule)
        }
        .buttonStyle(SidebarRowStyle())
        .padding(.leading, -12)
        .accessibilityAddTraits(current ? .isSelected : [])
    }

    /// The tab bar's own marks, at the tab bar's weight.
    @ViewBuilder private func icon(_ item: SidebarNav) -> some View {
        let selected = isCurrent(item)
        switch item {
        case .home:
            Image(uiImage: TabIcons.home(selected: selected)).renderingMode(.template).foregroundStyle(Color.ink)
        case .bots:
            if let face = TabIcons.bot(hub.segretarioLook, selected: selected, dark: scheme == .dark) {
                Image(uiImage: face).renderingMode(.template).foregroundStyle(Color.ink)
            } else {
                Image(systemName: "eyes").font(.system(size: 19)).foregroundStyle(Color.ink)
            }
        case .artifacts:
            Image(uiImage: TabIcons.artifacts(selected: selected)).renderingMode(.template).foregroundStyle(Color.ink)
        }
    }

    private func isCurrent(_ item: SidebarNav) -> Bool {
        switch item {
        case .home: router.tab == .home
        case .bots: router.tab == .bots
        case .artifacts: router.tab == .hub
        }
    }

    private func go(_ item: SidebarNav) {
        withAnimation(Self.spring) {
            router.go(item)
            isOpen = false
        }
    }

    // MARK: The glass at the bottom

    private var controls: some View {
        GlassEffectContainer(spacing: 10) {
            HStack(spacing: 10) {
                if searching {
                    HStack(spacing: 8) {
                        Image(systemName: "magnifyingglass").font(.system(size: 16, weight: .medium)).foregroundStyle(Color.inkSecondary)
                        TextField("Cerca tra le chat", text: $query)
                            .font(.system(size: 17))
                            .focused($typing)
                            .submitLabel(.search)
                            .autocorrectionDisabled()
                    }
                    .padding(.horizontal, 16)
                    .frame(height: 46)
                    .glassEffect(.regular.interactive(), in: .capsule)
                    .transition(.blurReplace)
                    circle("xmark", label: "Chiudi la ricerca") {
                        withAnimation(Self.spring) {
                            searching = false
                            query = ""
                            typing = false
                        }
                    }
                } else {
                    Button { router.compose() } label: {
                        HStack(spacing: 7) {
                            Image(uiImage: TabIcons.compose(selected: true))
                                .renderingMode(.template)
                                .resizable()
                                .frame(width: 19, height: 19)
                            Text("Nuova").font(.system(size: 16, weight: .semibold))
                        }
                        .foregroundStyle(Color.onSendFill)
                        .padding(.horizontal, 17)
                        .frame(height: 46)
                        .contentShape(.capsule)
                    }
                    .buttonStyle(.plain)
                    .glassEffect(.regular.tint(Color.sendFill).interactive(), in: .capsule)
                    .accessibilityLabel("Nuova chat")
                    .transition(.blurReplace)
                    Spacer(minLength: 0)
                    circle("magnifyingglass", label: "Cerca") {
                        withAnimation(Self.spring) { searching = true }
                        typing = true
                    }
                    circle("gearshape", label: "Impostazioni") { router.openHub(.settings) }
                }
            }
        }
        .padding(.horizontal, 20)
        .padding(.top, 8)
        .padding(.bottom, 6)
    }

    private func circle(_ symbol: String, label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 18, weight: .medium))
                .foregroundStyle(Color.ink)
                .frame(width: 46, height: 46)
                .contentShape(.circle)
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.interactive(), in: .circle)
        .accessibilityLabel(label)
    }
}

/// Recognize a flat leftward pan before a row can interpret its release as a tap.
private struct DrawerDismissGesture: UIGestureRecognizerRepresentable {
    let width: CGFloat
    let close: () -> Void

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
            guard let pan = gesture as? UIPanGestureRecognizer else { return false }
            let velocity = pan.velocity(in: pan.view)
            return velocity.x < 0 && abs(velocity.x) > abs(velocity.y) * 2.2
        }
    }

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.delegate = context.coordinator
        return pan
    }

    func handleUIGestureRecognizerAction(_ pan: UIPanGestureRecognizer, context: Context) {
        guard pan.state == .ended else { return }
        let travel = pan.translation(in: pan.view)
        if SidebarSwipe.closes(dx: travel.x, dy: travel.y, width: width) { close() }
    }
}

/// The list comes in from the left out of a blur, as the page behind it frosts.
private struct Arrive: ViewModifier {
    var progress: CGFloat
    func body(content: Content) -> some View {
        content
            .offset(x: (1 - progress) * -44)
            .blur(radius: (1 - progress) * 12)
            .opacity(progress)
    }
}

/// A row of the sidebar dims a little under the finger.
struct SidebarRowStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .opacity(configuration.isPressed ? 0.55 : 1)
            .animation(.snappy(duration: 0.16), value: configuration.isPressed)
    }
}

/// The left edge of a tab's first screen: a swipe from it opens the sidebar.
struct SidebarEdge: View {
    @Environment(AppRouter.self) private var router
    var body: some View {
        Color.clear
            .frame(width: 18)
            .frame(maxHeight: .infinity)
            .contentShape(.rect)
            .gesture(
                DragGesture(minimumDistance: 14)
                    .onEnded { value in
                        guard value.translation.width > 44, abs(value.translation.height) < 80 else { return }
                        withAnimation(SidebarOverlay.spring) { router.showingDrawer = true }
                    })
            .accessibilityHidden(true)
    }
}
