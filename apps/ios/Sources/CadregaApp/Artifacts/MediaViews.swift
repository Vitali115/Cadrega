import AVKit
import SwiftUI

/// The pictures a lightbox pages through, and the one it opens on.
struct MediaSelection: Identifiable {
    let id = UUID()
    var items: [MediaItem]
    /// The id of the item shown first.
    var start: String
    /// What to say they come from, when they are not a chat's (a page's photos).
    var origin: String?
}

/// A tile of the Media grid: the picture's thumbnail, square, with a mark for a video and for
/// what an agent made.
struct MediaTile: View {
    var item: MediaItem
    var computer: Computer?
    var showMac: Bool

    var body: some View {
        Color.clear
            .aspectRatio(1, contentMode: .fit)
            .overlay {
                if item.isVideo {
                    ZStack {
                        Rectangle().fill(.quaternary)
                        Image(systemName: "play.rectangle.fill").font(.title).foregroundStyle(.secondary)
                    }
                } else {
                    RemoteImage(computer: computer, file: .thumbnail(item.attachmentID), maxPixel: 420)
                }
            }
            .clipped()
            .overlay(alignment: .bottomLeading) {
                HStack(spacing: 4) {
                    if case .generated = item.source { mark("sparkles") }
                    if item.isVideo { mark("video.fill") }
                    if showMac, let computer { mark(computer.symbol) }
                }
                .padding(5)
            }
            .contentShape(.rect)
            .accessibilityElement()
            .accessibilityLabel("\(item.name), \(item.origin)")
            .accessibilityAddTraits(.isImage)
    }

    private func mark(_ symbol: String) -> some View {
        Image(systemName: symbol)
            .font(.system(size: 9, weight: .bold))
            .foregroundStyle(.white)
            .padding(4)
            .background(.black.opacity(0.45), in: Circle())
    }
}

/// A picture full screen: it zooms under two fingers and pans, a swipe goes to the next, a tap
/// hides the glass around it. The glass says what it is and where it comes from, opens its chat,
/// and hands the original file to the share sheet.
struct MediaLightbox: View {
    var selection: MediaSelection
    @Environment(ComputerHub.self) private var hub
    @Environment(AppRouter.self) private var router
    @Environment(\.dismiss) private var dismiss
    @State private var current: String?
    @State private var chrome = true
    @State private var sharing = false
    @State private var shared: FileChip.SharedURL?
    @State private var shareError = false

    private var item: MediaItem? { selection.items.first { $0.id == current } ?? selection.items.first }
    private var index: Int { selection.items.firstIndex { $0.id == current } ?? 0 }

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            ScrollView(.horizontal) {
                LazyHStack(spacing: 0) {
                    ForEach(selection.items) { item in
                        MediaPage(item: item, computer: hub.computer(item.computerID)) {
                            withAnimation(.easeInOut(duration: 0.2)) { chrome.toggle() }
                        }
                        .containerRelativeFrame([.horizontal, .vertical])
                        .id(item.id)
                    }
                }
                .scrollTargetLayout()
            }
            .scrollTargetBehavior(.paging)
            .scrollPosition(id: $current)
            .scrollIndicators(.hidden)
            .ignoresSafeArea()
            if chrome {
                VStack(spacing: 0) {
                    top
                    Spacer()
                    if let item { caption(item) }
                }
                .transition(.opacity)
            }
        }
        .environment(\.colorScheme, .dark)
        .statusBarHidden(!chrome)
        .onAppear { if current == nil { current = selection.start } }
        .sheet(item: $shared) { file in
            ActivitySheet(items: [file.url]).presentationDetents([.medium, .large])
        }
        .sensoryFeedback(.error, trigger: shareError) { _, failed in failed }
    }

    private var top: some View {
        GlassEffectContainer(spacing: 12) {
            HStack {
                Button { dismiss() } label: {
                    Image(systemName: "xmark").font(.body.weight(.semibold)).frame(width: 44, height: 44)
                }
                .buttonStyle(.plain)
                .glassEffect(.regular.interactive(), in: .circle)
                .accessibilityLabel("Chiudi")
                Spacer()
                if selection.items.count > 1 {
                    Text("\(index + 1) di \(selection.items.count)")
                        .font(.footnote.weight(.semibold).monospacedDigit())
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .glassEffect(.regular, in: .capsule)
                        .contentTransition(.numericText())
                }
                Spacer()
                Button(action: share) {
                    Group {
                        if sharing { ProgressView() } else { Image(systemName: shareError ? "exclamationmark.triangle" : "square.and.arrow.up").font(.body.weight(.semibold)) }
                    }
                    .frame(width: 44, height: 44)
                }
                .buttonStyle(.plain)
                .glassEffect(.regular.interactive(), in: .circle)
                .disabled(sharing)
                .accessibilityLabel("Condividi")
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 6)
    }

    private func caption(_ item: MediaItem) -> some View {
        let computer = hub.computer(item.computerID)
        return HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(item.name.isEmpty ? "Immagine" : item.name)
                    .font(.subheadline.weight(.semibold))
                    .lineLimit(2)
                HStack(spacing: 5) {
                    Image(systemName: sourceSymbol(item)).font(.caption2)
                    Text(selection.origin ?? item.origin).lineLimit(2)
                }
                .font(.caption)
                .foregroundStyle(.secondary)
                HStack(spacing: 6) {
                    if let computer { MacBadge(name: computer.name, symbol: computer.symbol) }
                    if !item.facts.isEmpty { Text(item.facts).font(.caption2).foregroundStyle(.secondary).lineLimit(1) }
                }
            }
            Spacer(minLength: 4)
            if let chat = item.chat, !chat.conversationID.isEmpty, selection.origin == nil, let conversation = hub.conversation(chat) {
                Button {
                    dismiss()
                    router.open(chat, bot: conversation.isBotLike)
                } label: {
                    Label("Chat", systemImage: "bubble.left.and.text.bubble.right").font(.footnote.weight(.semibold))
                }
                .buttonStyle(.glassProminent)
                .accessibilityLabel("Apri la chat")
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .glassEffect(.regular, in: .rect(cornerRadius: 24))
        .padding(.horizontal, 14)
        .padding(.bottom, 10)
    }

    private func sourceSymbol(_ item: MediaItem) -> String {
        if selection.origin != nil { return "doc.text" }
        if case .generated = item.source { return "sparkles" }
        return "bubble.left"
    }

    /// The original file, read from its Mac and handed to the share sheet.
    private func share() {
        guard let item, let computer = hub.computer(item.computerID) else { return }
        sharing = true
        shareError = false
        Task {
            if let data = try? await computer.data(.attachment(item.attachmentID)), let url = ShareFile.write(data, name: Self.fileName(item)) {
                shared = FileChip.SharedURL(url: url)
            } else {
                shareError = true
            }
            sharing = false
        }
    }

    static func fileName(_ item: MediaItem) -> String {
        let name = item.name.isEmpty ? "immagine" : item.name
        guard (name as NSString).pathExtension.isEmpty else { return name }
        let ext = item.type.split(separator: "/").last.map(String.init) ?? "png"
        return "\(name).\(ext == "jpeg" ? "jpg" : ext)"
    }
}

/// One page of the lightbox: the picture sharp as soon as it is read, its thumbnail meanwhile; a
/// video is read whole and then played.
struct MediaPage: View {
    var item: MediaItem
    var computer: Computer?
    var onTap: () -> Void
    @State private var image: UIImage?
    @State private var failed = false
    @State private var player: AVPlayer?
    @State private var loadingVideo = false

    var body: some View {
        ZStack {
            if item.isVideo {
                video
            } else if let image {
                ZoomableImage(image: image, onSingleTap: onTap)
            } else if failed {
                ContentUnavailableView("Immagine non raggiungibile", systemImage: "wifi.exclamationmark", description: Text("Il Mac non l'ha inviata. Riprova quando è collegato."))
            } else {
                ProgressView().controlSize(.large).tint(.white)
            }
        }
        .task(id: item.id) { await load() }
        .onDisappear { player?.pause() }
    }

    private func load() async {
        guard !item.isVideo, let computer else {
            failed = computer == nil
            return
        }
        // What the grid already holds, at once; then the picture at full size.
        if image == nil { image = ImageStore.shared.cached(computer.id, .thumbnail(item.attachmentID), maxPixel: 420) }
        let full = await ImageStore.shared.image(on: computer, .attachment(item.attachmentID), maxPixel: 3200)
        guard !Task.isCancelled else { return }
        if let full { image = full } else if image == nil { failed = true }
    }

    @ViewBuilder private var video: some View {
        if let player {
            VideoPlayer(player: player)
        } else {
            VStack(spacing: 14) {
                Button {
                    guard let computer, !loadingVideo else { return }
                    loadingVideo = true
                    Task {
                        if let data = try? await computer.data(.attachment(item.attachmentID)), let url = ShareFile.write(data, name: MediaLightbox.fileName(item)) {
                            let made = AVPlayer(url: url)
                            player = made
                            made.play()
                        } else {
                            failed = true
                        }
                        loadingVideo = false
                    }
                } label: {
                    Group {
                        if loadingVideo { ProgressView().controlSize(.large) } else { Image(systemName: "play.fill").font(.largeTitle) }
                    }
                    .frame(width: 88, height: 88)
                }
                .buttonStyle(.plain)
                .glassEffect(.regular.interactive(), in: .circle)
                Text(failed ? "Video non raggiungibile" : loadingVideo ? "Leggo il video dal Mac…" : item.name)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .contentShape(.rect)
            .onTapGesture(perform: onTap)
        }
    }
}
