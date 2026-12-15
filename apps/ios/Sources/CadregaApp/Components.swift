import ImageIO
import SwiftUI
import UIKit

// What the Bot, Artefatti and Computer screens share: the palette's colours by name, a glass
// segmented control, small pills, pictures read from a Computer with its credential, and a
// picture that zooms under the fingers.

extension Color {
    /// A colour of the Bots' and the pages' palette by its name ("blue", "violet"…), or a `#rrggbb`.
    /// "black" is the theme's ink; nil when the name says no colour of its own.
    static func named(_ name: String?) -> Color? {
        switch name {
        case "black": return .primary
        case "brown": return Color(red: 0.66, green: 0.48, blue: 0.35)
        case "red": return Color(red: 0.93, green: 0.34, blue: 0.32)
        case "orange": return Color(red: 0.97, green: 0.56, blue: 0.22)
        case "yellow": return Color(red: 0.93, green: 0.72, blue: 0.16)
        case "green": return Color(red: 0.22, green: 0.72, blue: 0.45)
        case "cyan": return Color(red: 0.18, green: 0.72, blue: 0.84)
        case "blue": return Color(red: 0.26, green: 0.56, blue: 0.98)
        case "violet": return Color(red: 0.56, green: 0.45, blue: 0.97)
        case "magenta": return Color(red: 0.91, green: 0.38, blue: 0.72)
        case "gray": return Color(red: 0.56, green: 0.58, blue: 0.63)
        default:
            guard let name, name.hasPrefix("#"), name.count == 7, let value = Int(name.dropFirst(), radix: 16) else { return nil }
            return Color(red: Double((value >> 16) & 0xFF) / 255, green: Double((value >> 8) & 0xFF) / 255, blue: Double(value & 0xFF) / 255)
        }
    }
}

/// A glass capsule with one option picked: the Artefatti tab's filter.
struct GlassSegmented<Option: Hashable & Identifiable>: View {
    @Binding var selection: Option
    var options: [Option]
    var label: (Option) -> String
    /// A small number beside an option's label; nil shows none.
    var count: (Option) -> Int? = { _ in nil }
    @Namespace private var glass

    var body: some View {
        GlassEffectContainer(spacing: 4) {
            HStack(spacing: 2) {
                ForEach(options) { option in
                    Button {
                        withAnimation(.spring(response: 0.32, dampingFraction: 0.82)) { selection = option }
                    } label: {
                        HStack(spacing: 4) {
                            Text(label(option)).lineLimit(1).minimumScaleFactor(0.8)
                            if let count = count(option), count > 0 {
                                Text("\(count)")
                                    .font(.caption2.weight(.semibold).monospacedDigit())
                                    .foregroundStyle(.secondary)
                            }
                        }
                        .font(.subheadline.weight(selection == option ? .semibold : .regular))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 8)
                        .contentShape(.capsule)
                        .background {
                            if selection == option {
                                Capsule().fill(.tint.opacity(0.16)).matchedGeometryEffect(id: "selected", in: glass)
                            }
                        }
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(selection == option ? .isSelected : [])
                }
            }
            .padding(3)
            .glassEffect(.regular.interactive(), in: .capsule)
        }
        .sensoryFeedback(.selection, trigger: selection)
    }
}

/// A state in a few letters, on its colour: «In corso», «LAN diretta», «Chiave non valida».
struct StatusPill: View {
    var text: String
    var color: Color
    var symbol: String?
    var spinning = false
    var dots: RunDotsKind?

    var body: some View {
        HStack(spacing: 5) {
            if let dots {
                RunDotsIndicatorView(kind: dots)
                    .accessibilityHidden(true)
            } else if spinning {
                ProgressView().controlSize(.mini).tint(color)
            } else if let symbol {
                Image(systemName: symbol).font(.caption2.weight(.bold))
            } else {
                Circle().fill(color).frame(width: 6, height: 6)
            }
            Text(text).font(.caption.weight(.semibold)).lineLimit(1)
        }
        .foregroundStyle(color)
        .padding(.horizontal, 9)
        .padding(.vertical, 4)
        .background(color.opacity(0.14), in: Capsule())
        .fixedSize()
        .accessibilityElement(children: .combine)
    }
}

/// A small word on a quiet ground: a tag, a count.
struct TagChip: View {
    var text: String
    var symbol: String?
    var tint: Color = .secondary
    var body: some View {
        HStack(spacing: 3) {
            if let symbol { Image(systemName: symbol).font(.system(size: 9, weight: .semibold)) }
            Text(text).lineLimit(1)
        }
        .font(.caption2.weight(.medium))
        .foregroundStyle(tint)
        .padding(.horizontal, 7)
        .padding(.vertical, 3)
        .background(tint.opacity(0.12), in: Capsule())
    }
}

/// A section's heading with what it counts and, when there is more, the way to all of it.
struct SectionHeader: View {
    var title: String
    var symbol: String
    var count: Int?
    var action: (() -> Void)?
    var body: some View {
        HStack(spacing: 8) {
            Label(title, systemImage: symbol).font(.headline)
            if let count { Text("\(count)").font(.subheadline.monospacedDigit()).foregroundStyle(.tertiary) }
            Spacer()
            if let action {
                Button(action: action) {
                    HStack(spacing: 2) {
                        Text("Tutti")
                        Image(systemName: "chevron.right").font(.caption2.weight(.bold))
                    }
                    .font(.subheadline)
                }
            }
        }
        .padding(.top, 6)
    }
}

// MARK: Pictures from a Computer

/// The pictures read from the Computers, decoded small and kept while memory allows.
@MainActor
final class ImageStore {
    static let shared = ImageStore()
    private let cache = NSCache<NSString, UIImage>()
    private var loading: [String: Task<UIImage?, Never>] = [:]

    init() { cache.totalCostLimit = 96 * 1024 * 1024 }

    static func key(_ computerID: String, _ file: CoreFile, _ maxPixel: CGFloat) -> String { "\(computerID)|\(file.cacheKey)|\(Int(maxPixel))" }

    func cached(_ computerID: String, _ file: CoreFile, maxPixel: CGFloat) -> UIImage? {
        cache.object(forKey: Self.key(computerID, file, maxPixel) as NSString)
    }

    /// The picture, at most `maxPixel` on its longer side; one read for those who ask at once.
    func image(on computer: Computer, _ file: CoreFile, maxPixel: CGFloat) async -> UIImage? {
        let key = Self.key(computer.id, file, maxPixel)
        if let hit = cache.object(forKey: key as NSString) { return hit }
        if let running = loading[key] { return await running.value }
        let task = Task<UIImage?, Never> {
            guard let data = try? await computer.data(file) else { return nil }
            return await Self.decode(data, maxPixel: maxPixel)
        }
        loading[key] = task
        let image = await task.value
        loading[key] = nil
        if let image { cache.setObject(image, forKey: key as NSString, cost: Int(image.size.width * image.size.height * image.scale * image.scale * 4)) }
        return image
    }

    /// Decoded off the main thread, never larger than it will be drawn.
    @concurrent
    static func decode(_ data: Data, maxPixel: CGFloat) async -> UIImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) else { return UIImage(data: data) }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: max(64, maxPixel),
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return UIImage(data: data) }
        return UIImage(cgImage: image)
    }
}

/// A picture of a Computer's: read with its credential, shown when it arrives, with a quiet
/// ground while it does and a mark when it cannot be read.
struct RemoteImage: View {
    var computer: Computer?
    var file: CoreFile
    /// The longer side it is decoded at, in pixels.
    var maxPixel: CGFloat = 700
    var contentMode: ContentMode = .fill
    var placeholder = "photo"
    @State private var image: UIImage?
    @State private var failed = false

    var body: some View {
        ZStack {
            if let image {
                Image(uiImage: image)
                    .resizable()
                    .aspectRatio(contentMode: contentMode)
                    .transition(.opacity)
            } else {
                Rectangle().fill(.quaternary.opacity(0.5))
                if failed {
                    Image(systemName: placeholder).font(.title3).foregroundStyle(.tertiary)
                } else {
                    ProgressView().controlSize(.small)
                }
            }
        }
        .task(id: computer.map { ImageStore.key($0.id, file, maxPixel) }) {
            guard let computer else {
                failed = true
                return
            }
            if let hit = ImageStore.shared.cached(computer.id, file, maxPixel: maxPixel) {
                image = hit
                return
            }
            image = nil
            failed = false
            let loaded = await ImageStore.shared.image(on: computer, file, maxPixel: maxPixel)
            guard !Task.isCancelled else { return }
            withAnimation(.easeOut(duration: 0.2)) { image = loaded }
            failed = loaded == nil
        }
    }
}

/// A picture that zooms with two fingers, pans, and steps between fitting and close with a double tap.
struct ZoomableImage: UIViewRepresentable {
    var image: UIImage
    var onSingleTap: () -> Void = {}

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> UIScrollView {
        let scroll = UIScrollView()
        scroll.delegate = context.coordinator
        scroll.showsVerticalScrollIndicator = false
        scroll.showsHorizontalScrollIndicator = false
        scroll.bouncesZoom = true
        scroll.contentInsetAdjustmentBehavior = .never
        scroll.backgroundColor = .clear
        let view = UIImageView(image: image)
        view.contentMode = .scaleAspectFit
        view.isUserInteractionEnabled = true
        view.isAccessibilityElement = true
        view.accessibilityTraits = .image
        scroll.addSubview(view)
        context.coordinator.imageView = view
        let double = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.doubleTap(_:)))
        double.numberOfTapsRequired = 2
        scroll.addGestureRecognizer(double)
        let single = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.singleTap))
        single.require(toFail: double)
        scroll.addGestureRecognizer(single)
        return scroll
    }

    func updateUIView(_ scroll: UIScrollView, context: Context) {
        context.coordinator.parent = self
        if context.coordinator.imageView?.image !== image {
            context.coordinator.imageView?.image = image
            context.coordinator.laidOut = .zero
        }
        context.coordinator.layout(scroll)
    }

    @MainActor
    final class Coordinator: NSObject, UIScrollViewDelegate {
        var parent: ZoomableImage
        weak var imageView: UIImageView?
        var laidOut: CGSize = .zero

        init(_ parent: ZoomableImage) { self.parent = parent }

        /// The picture fitted to the view, once per size: zoom starts from there.
        func layout(_ scroll: UIScrollView) {
            DispatchQueue.main.async { [weak self, weak scroll] in
                guard let self, let scroll, let view = self.imageView, let image = view.image else { return }
                let bounds = scroll.bounds.size
                guard bounds.width > 0, bounds.height > 0, bounds != self.laidOut else { return }
                self.laidOut = bounds
                let size = image.size
                guard size.width > 0, size.height > 0 else { return }
                let fit = min(bounds.width / size.width, bounds.height / size.height)
                scroll.zoomScale = 1
                view.frame = CGRect(origin: .zero, size: CGSize(width: size.width * fit, height: size.height * fit))
                scroll.contentSize = view.frame.size
                scroll.minimumZoomScale = 1
                scroll.maximumZoomScale = max(4, 3 / fit)
                self.center(scroll)
            }
        }

        func center(_ scroll: UIScrollView) {
            guard let view = imageView else { return }
            let x = max(0, (scroll.bounds.width - view.frame.width) / 2)
            let y = max(0, (scroll.bounds.height - view.frame.height) / 2)
            scroll.contentInset = UIEdgeInsets(top: y, left: x, bottom: y, right: x)
        }

        func viewForZooming(in scrollView: UIScrollView) -> UIView? { imageView }
        func scrollViewDidZoom(_ scrollView: UIScrollView) { center(scrollView) }

        @objc func doubleTap(_ gesture: UITapGestureRecognizer) {
            guard let scroll = gesture.view as? UIScrollView, let view = imageView else { return }
            if scroll.zoomScale > scroll.minimumZoomScale + 0.01 {
                scroll.setZoomScale(scroll.minimumZoomScale, animated: true)
            } else {
                let point = gesture.location(in: view)
                let scale = min(scroll.maximumZoomScale, 2.5)
                let size = CGSize(width: scroll.bounds.width / scale, height: scroll.bounds.height / scale)
                scroll.zoom(to: CGRect(x: point.x - size.width / 2, y: point.y - size.height / 2, width: size.width, height: size.height), animated: true)
            }
        }

        @objc func singleTap() { parent.onSingleTap() }
    }
}

/// A file made ready to leave the app: its bytes written under a name, for the share sheet.
enum ShareFile {
    static func write(_ data: Data, name: String) -> URL? {
        let folder = FileManager.default.temporaryDirectory.appending(path: "Condivisi", directoryHint: .isDirectory)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let safe = name.replacingOccurrences(of: "/", with: "-").trimmingCharacters(in: .whitespacesAndNewlines)
        let url = folder.appending(path: safe.isEmpty ? "file" : safe)
        do {
            try data.write(to: url, options: .atomic)
            return url
        } catch {
            return nil
        }
    }
}

extension Date {
    /// «3 min fa», «ieri»: when something last changed, short.
    var shortRelative: String {
        let formatter = RelativeDateTimeFormatter()
        formatter.unitsStyle = .abbreviated
        formatter.locale = Locale(identifier: "it_IT")
        let seconds = Date().timeIntervalSince(self)
        if seconds < 45 { return "adesso" }
        return formatter.localizedString(for: self, relativeTo: Date())
    }
}
