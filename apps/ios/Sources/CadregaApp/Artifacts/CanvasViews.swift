import SwiftUI
import WebKit

/// A page of a Computer in a web view. Its HTML was read from the Computer's core through the
/// loopback door with the bearer and made ready by `PageDocument` (the policy, the theme, a
/// board's frame): the web view only draws it, in a store of its own that nothing outlives, and
/// zooms and pans it natively.
struct HTMLPageView: UIViewRepresentable {
    var html: String
    var scheme: VisualTheme.Scheme

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        // No cookies, no storage shared with another page or kept after it.
        configuration.websiteDataStore = .nonPersistent()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = true
        configuration.ignoresViewportScaleLimits = true
        configuration.allowsInlineMediaPlayback = true
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = context.coordinator
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        view.scrollView.contentInsetAdjustmentBehavior = .automatic
        view.allowsBackForwardNavigationGestures = false
        view.allowsLinkPreview = false
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        view.overrideUserInterfaceStyle = switch scheme {
        case .automatic: .unspecified
        case .light: .light
        case .dark: .dark
        }
        guard context.coordinator.shown != html else { return }
        context.coordinator.shown = html
        view.loadHTMLString(html, baseURL: nil)
    }

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        view.stopLoading()
        view.navigationDelegate = nil
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate {
        var shown: String?

        /// The page is shown as it was handed over; it never navigates the viewer away. A link a
        /// person taps opens in Safari.
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            if action.targetFrame?.isMainFrame == false {
                let scheme = action.request.url?.scheme?.lowercased()
                return ["about", "data", "blob"].contains(scheme ?? "") ? .allow : .cancel
            }
            guard let url = action.request.url else { return .cancel }
            if url.scheme == "about" { return .allow }
            if action.navigationType == .linkActivated, let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http", url.host != "127.0.0.1", url.host != "localhost" {
                _ = await UIApplication.shared.open(url)
            }
            return .cancel
        }
    }
}

/// WebKit's processes started ahead of the first page: a web view kept for a moment with an
/// empty document, so the first board or widget opened paints without the wait of a cold start.
@MainActor
enum WebWarmUp {
    private static var view: WKWebView?
    private static var done = false

    static func start() {
        guard !done else { return }
        done = true
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        let warm = WKWebView(frame: CGRect(x: 0, y: 0, width: 2, height: 2), configuration: configuration)
        warm.loadHTMLString("<!doctype html><html><body></body></html>", baseURL: nil)
        view = warm
        Task {
            try? await Task.sleep(for: .seconds(20))
            view = nil
        }
    }
}

/// What a viewer shows while a page is read from its Mac, or when it could not be.
struct PageLoadOverlay: View {
    var loading: Bool
    var failure: String?
    var retry: () -> Void
    var body: some View {
        if let failure {
            ContentUnavailableView {
                Label("Pagina non raggiungibile", systemImage: "wifi.exclamationmark")
            } description: {
                Text(failure)
            } actions: {
                Button("Ricarica", action: retry).buttonStyle(.glass)
            }
        } else if loading {
            ProgressView()
                .padding(14)
                .glassEffect(.regular, in: .circle)
        }
    }
}

/// The viewer's own actions: reload, the scheme the page is drawn in, full screen.
struct ViewerMenu: View {
    @Binding var scheme: VisualTheme.Scheme
    @Binding var reload: Int
    @Binding var immersive: Bool
    var body: some View {
        Button { reload += 1 } label: { Label("Ricarica", systemImage: "arrow.clockwise") }
        Picker(selection: $scheme) {
            ForEach(VisualTheme.Scheme.allCases) { Text($0.label).tag($0) }
        } label: {
            Label("Tema della pagina", systemImage: "circle.lefthalf.filled")
        }
        .pickerStyle(.menu)
        Button {
            withAnimation(.snappy) { immersive = true }
        } label: { Label("Schermo intero", systemImage: "arrow.up.left.and.arrow.down.right") }
    }
}

/// The way out of full screen: a small glass button in the corner.
struct ExitImmersiveButton: View {
    @Binding var immersive: Bool
    var body: some View {
        Button {
            withAnimation(.snappy) { immersive = false }
        } label: {
            Image(systemName: "arrow.down.right.and.arrow.up.left")
                .font(.footnote.weight(.semibold))
                .frame(width: 40, height: 40)
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.interactive(), in: .circle)
        .padding(.trailing, 14)
        .padding(.top, 8)
        .accessibilityLabel("Esci da schermo intero")
    }
}

/// A canvas of a Mac: its boards one at a time, each an HTML page live in a web view (or an image
/// that zooms), with a glass bar to move between its pages and boards.
struct CanvasViewerScreen: View {
    let computerID: String
    let canvasID: String
    let title: String
    @Environment(ComputerHub.self) private var hub
    @State private var detail: CanvasDetail?
    @State private var loadError: String?
    @State private var pageID: String?
    @State private var boardID: String?
    /// A board that sets no scheme is drawn light, as on the Mac's canvas.
    @State private var scheme: VisualTheme.Scheme = .light
    @State private var reload = 0
    @State private var immersive = false
    /// The board shown: its page made ready, or its picture.
    @State private var document: String?
    @State private var picture: UIImage?
    @State private var loading = false
    @State private var failure: String?

    private var computer: Computer? { hub.computer(computerID) }
    private var boards: [CanvasBoardInfo] { pageID.flatMap { detail?.boards(on: $0) } ?? [] }
    private var board: CanvasBoardInfo? { boards.first { $0.id == boardID } ?? boards.first }
    private var index: Int { boards.firstIndex { $0.id == board?.id } ?? 0 }

    var body: some View {
        ZStack {
            Color.canvas.ignoresSafeArea()
            viewer
        }
        .safeAreaBar(edge: .bottom) { if !immersive, detail != nil { boardBar } }
        .overlay(alignment: .topTrailing) { if immersive { ExitImmersiveButton(immersive: $immersive) } }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(immersive ? .hidden : .visible, for: .navigationBar)
        .hidesBottomDock()
        .statusBarHidden(immersive)
        .toolbar {
            ToolbarItem(placement: .principal) {
                VStack(spacing: 1) {
                    Text(detail?.displayTitle ?? title).font(.headline).lineLimit(1)
                    HStack(spacing: 4) {
                        if let computer {
                            Image(systemName: computer.symbol)
                            Text(computer.name)
                        }
                        if boards.count > 1 { Text("· Tavola \(index + 1) di \(boards.count)") }
                    }
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                }
                .accessibilityElement(children: .combine)
            }
            ToolbarItem(placement: .topBarTrailing) {
                Menu { ViewerMenu(scheme: $scheme, reload: $reload, immersive: $immersive) } label: { Image(systemName: "ellipsis") }
            }
        }
        .task(id: canvasID) { await load() }
        .onChange(of: computer?.canvasChanges[canvasID]) {
            Task {
                await load()
                reload += 1
            }
        }
        .task(id: "\(board?.id ?? "")/\(reload)/\(computer?.isOnline == true)") { await loadBoard() }
        .sensoryFeedback(.selection, trigger: boardID)
    }

    private func load() async {
        guard let computer else {
            loadError = "Il Mac di questo canvas non è più tra i tuoi."
            return
        }
        do {
            guard let read = try await computer.canvas(canvasID) else {
                loadError = "Questo canvas non c'è più sul Mac."
                return
            }
            detail = read
            loadError = nil
            if pageID == nil || !read.pages.contains(where: { $0.id == pageID }) { pageID = read.firstPage?.id }
            if let pageID, !read.boards(on: pageID).contains(where: { $0.id == boardID }) { boardID = read.boards(on: pageID).first?.id }
        } catch {
            if detail == nil { loadError = error.localizedDescription }
        }
    }

    /// The board in front, read from its Mac: an HTML board's page set in its frame, an image
    /// board's picture at full size.
    private func loadBoard() async {
        picture = nil
        failure = nil
        guard let board, let computer, !board.blank, board.hasSource else {
            document = nil
            return
        }
        loading = true
        defer { loading = false }
        let file = CoreFile.canvasAsset(canvas: canvasID, board: board.id, hash: nil)
        if board.kind == .image {
            document = nil
            picture = await ImageStore.shared.image(on: computer, file, maxPixel: 3200)
            if picture == nil, !Task.isCancelled { failure = "Il Mac non ha inviato l'immagine di questa tavola." }
            return
        }
        do {
            let html = try await computer.html(file, bridge: false)
            guard !Task.isCancelled else { return }
            document = PageDocument.artboard(html, width: board.width, height: board.height)
        } catch is CancellationError {
            return
        } catch {
            document = nil
            failure = error.localizedDescription
        }
    }

    @ViewBuilder private var viewer: some View {
        if let board {
            if board.blank || !board.hasSource {
                ContentUnavailableView("Tavola vuota", systemImage: "rectangle.dashed", description: Text("Questa tavola non ha ancora un contenuto."))
            } else if let picture {
                ZoomableImage(image: picture)
                    .ignoresSafeArea(edges: immersive ? .all : [])
            } else if let document {
                // One web view for every board: the next board is a new document in it, with no
                // new web process to wait for.
                HTMLPageView(html: document, scheme: scheme)
                    .ignoresSafeArea(edges: immersive ? .all : [])
            } else {
                PageLoadOverlay(loading: loading, failure: failure) { reload += 1 }
            }
        } else if let loadError {
            ContentUnavailableView {
                Label("Canvas non raggiungibile", systemImage: "wifi.exclamationmark")
            } description: {
                Text(loadError)
            } actions: {
                Button("Riprova") { Task { await load() } }.buttonStyle(.glass)
            }
        } else if detail != nil {
            ContentUnavailableView("Canvas vuoto", systemImage: "rectangle.3.group", description: Text("Non ha ancora tavole."))
        } else {
            ProgressView()
        }
    }

    // MARK: The bar of pages and boards

    private var boardBar: some View {
        VStack(spacing: 8) {
            if let detail, detail.shownPages.count > 1 {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(detail.shownPages) { page in
                            Button {
                                withAnimation(.snappy) {
                                    pageID = page.id
                                    boardID = detail.boards(on: page.id).first?.id
                                }
                            } label: {
                                Text(page.name.isEmpty ? "Pagina" : page.name)
                                    .font(.caption.weight(pageID == page.id ? .semibold : .regular))
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 6)
                                    .background(pageID == page.id ? AnyShapeStyle(.tint.opacity(0.2)) : AnyShapeStyle(.clear), in: Capsule())
                                    .contentShape(.capsule)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.horizontal, 6)
                }
                .scrollClipDisabled()
            }
            HStack(spacing: 8) {
                step(-1, symbol: "chevron.left", label: "Tavola precedente")
                ScrollViewReader { proxy in
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 6) {
                            ForEach(boards) { item in
                                Button {
                                    withAnimation(.snappy) { boardID = item.id }
                                } label: {
                                    HStack(spacing: 5) {
                                        Image(systemName: item.kind == .image ? "photo" : item.blank ? "rectangle.dashed" : "rectangle.on.rectangle")
                                            .font(.caption2)
                                        Text(item.name).lineLimit(1)
                                    }
                                    .font(.footnote.weight(board?.id == item.id ? .semibold : .regular))
                                    .padding(.horizontal, 11)
                                    .padding(.vertical, 7)
                                    .background(board?.id == item.id ? AnyShapeStyle(.tint.opacity(0.22)) : AnyShapeStyle(.quaternary.opacity(0.5)), in: Capsule())
                                    .contentShape(.capsule)
                                }
                                .buttonStyle(.plain)
                                .id(item.id)
                            }
                        }
                    }
                    .onChange(of: boardID) { _, id in
                        if let id { withAnimation(.snappy) { proxy.scrollTo(id, anchor: .center) } }
                    }
                }
                step(1, symbol: "chevron.right", label: "Tavola successiva")
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 9)
        .glassEffect(.regular, in: .rect(cornerRadius: 26))
        .padding(.horizontal, 12)
        .padding(.bottom, 6)
    }

    private func step(_ by: Int, symbol: String, label: String) -> some View {
        let target = index + by
        return Button {
            guard boards.indices.contains(target) else { return }
            withAnimation(.snappy) { boardID = boards[target].id }
        } label: {
            Image(systemName: symbol).font(.footnote.weight(.bold)).frame(width: 34, height: 34)
        }
        .buttonStyle(.plain)
        .background(.quaternary.opacity(0.5), in: Circle())
        .disabled(!boards.indices.contains(target))
        .opacity(boards.count > 1 ? 1 : 0)
        .accessibilityLabel(label)
    }
}

/// A widget a chat showed: the page live, as the chat shows it, with the chat it came from one tap away.
struct WidgetViewerScreen: View {
    let computerID: String
    let widget: WidgetEntry
    @Environment(ComputerHub.self) private var hub
    @Environment(AppRouter.self) private var router
    @State private var scheme: VisualTheme.Scheme = .automatic
    @State private var reload = 0
    @State private var immersive = false
    @State private var document: String?
    @State private var loading = false
    @State private var failure: String?

    private var computer: Computer? { hub.computer(computerID) }

    var body: some View {
        ZStack {
            Color.canvas.ignoresSafeArea()
            if let document {
                HTMLPageView(html: document, scheme: scheme)
                    .ignoresSafeArea(edges: immersive ? .all : .bottom)
            } else {
                PageLoadOverlay(loading: loading, failure: failure) { reload += 1 }
            }
        }
        .safeAreaBar(edge: .bottom) { if !immersive { origin } }
        .overlay(alignment: .topTrailing) { if immersive { ExitImmersiveButton(immersive: $immersive) } }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(immersive ? .hidden : .visible, for: .navigationBar)
        .hidesBottomDock()
        .statusBarHidden(immersive)
        .toolbar {
            ToolbarItem(placement: .principal) {
                VStack(spacing: 1) {
                    Text(widget.displayTitle).font(.headline).lineLimit(1)
                    HStack(spacing: 4) {
                        if let computer {
                            Image(systemName: computer.symbol)
                            Text(computer.name)
                        }
                        Text("· Widget")
                    }
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                }
                .accessibilityElement(children: .combine)
            }
            ToolbarItem(placement: .topBarTrailing) {
                Menu { ViewerMenu(scheme: $scheme, reload: $reload, immersive: $immersive) } label: { Image(systemName: "ellipsis") }
            }
        }
        .task(id: "\(widget.itemID)/\(reload)/\(computer?.isOnline == true)") { await load() }
    }

    /// The page as the chat shows it, read from its Mac. A board shown in a chat keeps the size it
    /// was laid out at; a widget adapts to the phone.
    private func load() async {
        document = nil
        failure = nil
        guard let computer else {
            failure = "Il Mac di questo widget non è più tra i tuoi."
            return
        }
        guard let file = widget.visual.file else {
            failure = "Questo tipo di pagina non si apre da qui."
            return
        }
        loading = true
        defer { loading = false }
        do {
            let html = try await computer.html(file, bridge: true)
            guard !Task.isCancelled else { return }
            if widget.visual.kind == "board", let height = widget.visual.height, height > 0, widget.visual.width > 0 {
                document = PageDocument.artboard(html, width: widget.visual.width, height: height)
            } else {
                document = PageDocument.page(html)
            }
        } catch is CancellationError {
            return
        } catch {
            failure = error.localizedDescription
        }
    }

    /// The chat that showed it, and the way to it.
    private var origin: some View {
        let chat = ChatRef(computerID: computerID, conversationID: widget.conversationID)
        let conversation = hub.conversation(chat)
        return HStack(spacing: 10) {
            if let provider = widget.provider { ProviderMark(provider: provider, size: 14) }
            VStack(alignment: .leading, spacing: 1) {
                Text(widget.chatTitle.isEmpty ? "Chat" : widget.chatTitle).font(.footnote.weight(.semibold)).lineLimit(1)
                if let created = widget.createdAt {
                    Text("Mostrato \(created.date.shortRelative)").font(.caption2).foregroundStyle(.secondary)
                }
            }
            Spacer(minLength: 6)
            if let conversation {
                Button {
                    router.open(chat, bot: conversation.isBotLike)
                } label: {
                    Label("Apri la chat", systemImage: "bubble.left.and.text.bubble.right").font(.footnote.weight(.semibold))
                }
                .buttonStyle(.glassProminent)
                .controlSize(.small)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .glassEffect(.regular, in: .capsule)
        .padding(.horizontal, 12)
        .padding(.bottom, 6)
    }
}
