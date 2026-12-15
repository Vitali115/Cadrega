import SwiftUI

extension ProviderLogo {
    /// The mark in its 24 × 24 box, built once from the desktop's outlines.
    static let unitPaths: [ProviderLogo: Path] = Dictionary(uniqueKeysWithValues: ProviderLogo.allCases.map { ($0, $0.buildUnitPath()) })
    /// Its second tone's outlines (OpenCode's recessed block), empty for the others.
    static let innerUnitPaths: [ProviderLogo: Path] = Dictionary(uniqueKeysWithValues: ProviderLogo.allCases.map { logo in
        var path = Path()
        for data in logo.innerPaths { path.addPath(Path(SVGPath.path(data))) }
        return (logo, path)
    })

    private func buildUnitPath() -> Path {
        var path = Path()
        for data in paths { path.addPath(Path(SVGPath.path(data))) }
        if let strokeWidth {
            return path.strokedPath(StrokeStyle(lineWidth: strokeWidth, lineCap: .round, lineJoin: .round))
        }
        return path
    }
}

/// A provider's mark as a shape: vectors, crisp at any size. `inner`: its second tone's outlines.
struct ProviderLogoShape: Shape {
    var logo: ProviderLogo
    var inner = false
    func path(in rect: CGRect) -> Path {
        let scale = min(rect.width, rect.height) / 24
        let transform = CGAffineTransform(translationX: rect.midX - 12 * scale, y: rect.midY - 12 * scale).scaledBy(x: scale, y: scale)
        return ((inner ? ProviderLogo.innerUnitPaths : ProviderLogo.unitPaths)[logo] ?? Path()).applying(transform)
    }
}

extension Color {
    /// A colour of the desktop's presets, written 0xRRGGBB.
    init(hex: UInt32, opacity: Double = 1) {
        self.init(.sRGB, red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255, opacity: opacity)
    }
}

extension ProviderPreset {
    /// The account's mark: deepened by day (`light.mark`), bright by night.
    func mark(dark: Bool) -> Color { Color(hex: dark ? mark : light.mark) }
    /// The picker's accent: the effort's word, the thumb's halo.
    func accent(dark: Bool) -> Color { Color(hex: dark ? accent : light.accent) }
    func spark(dark: Bool) -> Color { Color(hex: dark ? spark : light.spark) }
    /// The effort bar's fill: the scene's body to its light end by night; the mark to its spark by day.
    func fill(dark: Bool) -> [Color] {
        dark ? [Color(hex: scene[1]), Color(hex: scene[2])] : [Color(hex: light.mark), Color(hex: light.spark)]
    }
    /// The scene's ground, for a whisper of tint behind the bar.
    func scene(dark: Bool) -> Color { Color(hex: dark ? scene[0] : scene[3]) }
}

/// Whose chat this is, at a glance: the provider's mark beside a model's name, on a row, in a
/// header. Everywhere it stands with text it is monochrome, in that text's ink; only where a
/// provider and its account are chosen does it wear the account's colour (`preset`), and Meta and
/// Antigravity their brand's (`brand`), as the desktop's picker draws them.
struct ProviderMark: View {
    var provider: ProviderID
    /// For a provider nobody knows, its model's name can still say whose it is.
    var model = ""
    var size: CGFloat = 14
    /// The account's colour: the provider/account selector alone sets it.
    var preset: ProviderPreset? = nil
    /// Meta's blues and Antigravity's lights, in the selector.
    var brand = false
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let logo = ProviderLogo(provider: provider, model: model)
        Group {
            if brand, logo == .antigravity {
                AntigravityBrand().mask { ProviderLogoShape(logo: logo) }
            } else if brand, logo == .meta {
                ProviderLogoShape(logo: logo).fill(LinearGradient(colors: [Color(hex: 0x0064E0), Color(hex: 0x0082FB)], startPoint: .topLeading, endPoint: .bottomTrailing))
            } else if let preset {
                toned(logo, preset.mark(dark: scheme == .dark))
            } else {
                toned(logo, .foreground)
            }
        }
        .frame(width: size, height: size)
        .accessibilityLabel(provider.label)
    }

    /// The mark in one colour, and its second tone (OpenCode's block) in the same at `innerOpacity`.
    private func toned<S: ShapeStyle>(_ logo: ProviderLogo, _ style: S) -> some View {
        ZStack {
            if !logo.innerPaths.isEmpty {
                ProviderLogoShape(logo: logo, inner: true).fill(style).opacity(ProviderLogo.innerOpacity)
            }
            ProviderLogoShape(logo: logo).fill(style, style: FillStyle(eoFill: logo.evenOdd))
        }
    }
}

/// Antigravity's brand: blurred lights of yellow, red, green and blue (ModelPicker.tsx
/// `PROVIDER_BRAND_PATHS`), on the 24-point grid, for its «A» to mask.
private struct AntigravityBrand: View {
    private static let blobs: [(String, UInt32, CGFloat)] = [
        ("M-1.018-3.992c-.408 3.591 2.686 6.89 6.91 7.37 4.225.48 7.98-2.043 8.387-5.633.408-3.59-2.686-6.89-6.91-7.37-4.225-.479-7.98 2.043-8.387 5.633z", 0xFFE432, 1.117),
        ("M15.269 7.747c1.058 4.557 5.691 7.374 10.348 6.293 4.657-1.082 7.575-5.653 6.516-10.21-1.058-4.556-5.691-7.374-10.348-6.292-4.657 1.082-7.575 5.653-6.516 10.21z", 0xFC413D, 5.4),
        ("M-12.443 10.804c1.338 4.703 7.36 7.11 13.453 5.378 6.092-1.733 9.947-6.95 8.61-11.652C8.282-.173 2.26-2.58-3.833-.848-9.925.884-13.78 6.1-12.443 10.804z", 0x00B95C, 4.591),
        ("M-7.608 14.703c3.352 3.424 9.126 3.208 12.896-.483 3.77-3.69 4.108-9.459.756-12.883C2.69-2.087-3.083-1.871-6.853 1.82c-3.77 3.69-4.108 9.458-.755 12.883z", 0x00B95C, 4.591),
        ("M9.932 27.617c1.04 4.482 5.384 7.303 9.7 6.3 4.316-1.002 6.971-5.448 5.93-9.93-1.04-4.483-5.384-7.304-9.7-6.301-4.316 1.002-6.971 5.448-5.93 9.93z", 0x3186FF, 4.363),
        ("M2.572-8.185C.392-3.329 2.778 2.472 7.9 4.771c5.122 2.3 11.042.227 13.222-4.63 2.18-4.855-.205-10.656-5.327-12.955-5.122-2.3-11.042-.227-13.222 4.63z", 0xFBBC04, 3.954),
        ("M-3.267 38.686c-5.277-2.072 3.742-19.117 5.984-24.83 2.243-5.712 8.34-8.664 13.616-6.592 5.278 2.071 11.533 13.482 9.29 19.195-2.242 5.713-23.613 14.298-28.89 12.227z", 0x3186FF, 3.531),
        ("M28.71 17.471c-1.413 1.649-5.1.808-8.236-1.878-3.135-2.687-4.531-6.201-3.118-7.85 1.412-1.649 5.1-.808 8.235 1.878s4.532 6.2 3.119 7.85z", 0x749BFF, 3.159),
        ("M18.163 9.077c5.81 3.93 12.502 4.19 14.946.577 2.443-3.612-.287-9.727-6.098-13.658-5.81-3.931-12.502-4.19-14.946-.577-2.443 3.612.287 9.727 6.098 13.658z", 0xFC413D, 2.669),
        ("M-.915 2.684c-1.44 3.473-.97 6.967 1.05 7.804 2.02.837 4.824-1.3 6.264-4.772 1.44-3.473.97-6.967-1.05-7.804-2.02-.837-4.824 1.3-6.264 4.772z", 0xFFEE48, 3.303),
    ]

    var body: some View {
        Canvas { context, bounds in
            let scale = min(bounds.width, bounds.height) / 24
            context.translateBy(x: bounds.width / 2 - 12 * scale, y: bounds.height / 2 - 12 * scale)
            context.scaleBy(x: scale, y: scale)
            for (data, colour, blur) in Self.blobs {
                var layer = context
                layer.addFilter(.blur(radius: blur * scale))
                layer.fill(Path(SVGPath.path(data)), with: .color(Color(hex: colour)))
            }
        }
    }
}

extension ProviderID {
    /// A Bot left in its provider's «original» colour wears its provider's own mark colour.
    var tint: Color {
        let preset = ProviderPreset.native(for: self)
        return Color(uiColor: UIColor { traits in
            let hex = traits.userInterfaceStyle == .dark ? preset.mark : preset.light.mark
            return UIColor(red: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
        })
    }
}
