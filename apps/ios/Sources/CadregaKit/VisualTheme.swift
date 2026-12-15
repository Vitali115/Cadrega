import Foundation

// The theme a page shown from a Computer gets (packages/contracts/src/visual.ts `visualStyleSheet`):
// the style variables of MCP Apps (--color-background-primary, --color-text-secondary,
// --color-border-tertiary, --font-sans, --border-radius-md…) plus --color-chart-1…8, each colour a
// `light-dark()` so it follows the page's colour scheme. The core puts the person's own palette
// first in a page's head; this app puts Cadrega's own before it, so a page always has the
// variables and both schemes here, and the Computer's palette still wins where it comes.

/// One mode's colours: the surface, the ink written on it, the accent, and how far apart the greys sit.
public struct VisualPalette: Hashable, Sendable {
    public var surface: String
    public var ink: String
    public var accent: String
    public var contrast: Double

    public init(surface: String, ink: String, accent: String, contrast: Double = 50) {
        self.surface = surface
        self.ink = ink
        self.accent = accent
        self.contrast = contrast
    }

    /// Cadrega's own colours (`VISUAL_PALETTES`).
    public static let dark = VisualPalette(surface: "#141414", ink: "#dedede", accent: "#339cff")
    public static let light = VisualPalette(surface: "#f9f9f9", ink: "#212121", accent: "#339cff")
}

public enum VisualTheme {
    /// The scheme a page is drawn in here.
    public enum Scheme: String, Sendable, CaseIterable, Identifiable {
        /// Follows the iPhone's light or dark mode.
        case automatic
        case light
        case dark
        public var id: String { rawValue }
        public var label: String {
            switch self {
            case .automatic: "Automatico"
            case .light: "Chiaro"
            case .dark: "Scuro"
            }
        }

        var css: String {
            switch self {
            case .automatic: "light dark"
            case .light: "light"
            case .dark: "dark"
            }
        }
    }

    static let chart: [(String, String)] = [
        ("#2a78d6", "#3987e5"), ("#eb6834", "#d95926"), ("#1baf7a", "#199e70"), ("#eda100", "#c98500"),
        ("#e87ba4", "#d55181"), ("#008300", "#008300"), ("#6250d6", "#9085e9"), ("#e34948", "#e66767"),
    ]
    static let success = "#0ca30c", warning = "#fab219", danger = "#d03b3b"

    /// The colour variables, in the order the core writes them.
    public static func colours(light: VisualPalette = .light, dark: VisualPalette = .dark) -> [(name: String, value: String)] {
        func both(_ pick: (VisualPalette) -> String) -> String { "light-dark(\(pick(light)), \(pick(dark)))" }
        func grey(_ share: Double) -> (VisualPalette) -> String {
            { p in mix(p.ink, p.surface, min(1, (share / 100) * (0.5 + p.contrast / 100))) }
        }
        func tint(_ hue: @escaping (VisualPalette) -> String, _ share: Double) -> (VisualPalette) -> String {
            { p in mix(hue(p), p.surface, share) }
        }
        func toward(_ hue: String, _ share: Double) -> (VisualPalette) -> String { { p in mix(hue, p.ink, share) } }
        let accent: (VisualPalette) -> String = { $0.accent }
        var out: [(String, String)] = [
            ("background-primary", both(grey(7))),
            ("background-secondary", both(grey(3.5))),
            ("background-tertiary", both { $0.surface }),
            ("background-inverse", both { $0.ink }),
            ("background-ghost", "transparent"),
            ("background-info", both(tint(accent, 0.16))),
            ("background-danger", both(tint({ _ in danger }, 0.16))),
            ("background-success", both(tint({ _ in success }, 0.16))),
            ("background-warning", both(tint({ _ in warning }, 0.18))),
            ("background-disabled", both(grey(5))),
            ("text-primary", both { $0.ink }),
            ("text-secondary", both(grey(72))),
            ("text-tertiary", both(grey(52))),
            ("text-inverse", both { $0.surface }),
            ("text-ghost", both(grey(38))),
            ("text-info", both { mix($0.accent, $0.ink, 0.85) }),
            ("text-danger", both(toward(danger, 0.8))),
            ("text-success", both(toward(success, 0.75))),
            ("text-warning", both(toward(warning, 0.7))),
            ("text-disabled", both(grey(35))),
            ("border-primary", both(grey(30))),
            ("border-secondary", both(grey(20))),
            ("border-tertiary", both(grey(11))),
            ("border-inverse", both { $0.ink }),
            ("border-ghost", "transparent"),
            ("border-info", both(tint(accent, 0.55))),
            ("border-danger", both(tint({ _ in danger }, 0.55))),
            ("border-success", both(tint({ _ in success }, 0.55))),
            ("border-warning", both(tint({ _ in warning }, 0.55))),
            ("border-disabled", both(grey(8))),
            ("ring-primary", both(accent)),
            ("ring-secondary", both(grey(40))),
            ("ring-inverse", both { $0.surface }),
            ("ring-info", both(accent)),
            ("ring-danger", both { _ in danger }),
            ("ring-success", both { _ in success }),
            ("ring-warning", both { _ in warning }),
        ]
        for (index, pair) in chart.enumerated() { out.append(("chart-\(index + 1)", "light-dark(\(pair.0), \(pair.1))")) }
        return out.map { (name: $0.0, value: $0.1) }
    }

    /// Fonts, sizes, radii and shadows, as the core writes them.
    public static let rest: [(name: String, value: String)] = {
        var out: [(String, String)] = [
            ("font-sans", "-apple-system, BlinkMacSystemFont, \"SF Pro Text\", system-ui, sans-serif"),
            ("font-mono", "ui-monospace, \"SF Mono\", Menlo, Consolas, monospace"),
            ("font-weight-normal", "400"), ("font-weight-medium", "500"), ("font-weight-semibold", "600"), ("font-weight-bold", "700"),
        ]
        let sizes: [(String, Int, Int)] = [
            ("text-xs", 11, 16), ("text-sm", 12, 17), ("text-md", 13, 19), ("text-lg", 15, 22), ("heading-xs", 12, 16), ("heading-sm", 13, 18),
            ("heading-md", 15, 20), ("heading-lg", 17, 22), ("heading-xl", 20, 26), ("heading-2xl", 24, 30), ("heading-3xl", 30, 36),
        ]
        for (name, size, line) in sizes {
            out.append(("font-\(name)-size", "\(size)px"))
            out.append(("font-\(name)-line-height", "\(line)px"))
        }
        out += [
            ("border-radius-xs", "3px"), ("border-radius-sm", "5px"), ("border-radius-md", "8px"), ("border-radius-lg", "12px"),
            ("border-radius-xl", "16px"), ("border-radius-full", "9999px"), ("border-width-regular", "1px"),
            ("shadow-hairline", "0 0 0 1px var(--color-border-tertiary)"), ("shadow-sm", "0 1px 2px rgb(0 0 0 / 0.12)"),
            ("shadow-md", "0 4px 12px rgb(0 0 0 / 0.16)"), ("shadow-lg", "0 12px 32px rgb(0 0 0 / 0.22)"),
        ]
        return out.map { (name: $0.0, value: $0.1) }
    }()

    /// The style sheet: every colour registered as a `<color>` (a script reads it resolved), the
    /// variables on `:root`, and the scheme the page is drawn in.
    public static func styleSheet(scheme: Scheme = .automatic, light: VisualPalette = .light, dark: VisualPalette = .dark) -> String {
        let colours = colours(light: light, dark: dark)
        let registered = colours.map { "@property --color-\($0.name){syntax:\"<color>\";inherits:true;initial-value:transparent}" }.joined()
        let variables = (colours.map { "--color-\($0.name):\($0.value)" } + rest.map { "--\($0.name):\($0.value)" }).joined(separator: ";")
        return "\(registered):root{color-scheme:\(scheme.css);\(variables)}"
    }

    // MARK: Colour mixing in OKLab, as the core does it

    static func linear(_ c: Double) -> Double { c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4) }
    static func gamma(_ c: Double) -> Double { c <= 0.0031308 ? 12.92 * c : 1.055 * pow(c, 1 / 2.4) - 0.055 }

    static func oklab(_ colour: String) -> (Double, Double, Double) {
        let digits = Array(colour.dropFirst())
        func channel(_ at: Int) -> Double {
            guard digits.count >= at + 2, let value = Int(String(digits[at..<at + 2]), radix: 16) else { return 0 }
            return linear(Double(value) / 255)
        }
        let r = channel(0), g = channel(2), b = channel(4)
        let l = cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
        let m = cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
        let s = cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
        return (0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
                1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
                0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s)
    }

    static func hex(_ lab: (Double, Double, Double)) -> String {
        let l = pow(lab.0 + 0.3963377774 * lab.1 + 0.2158037573 * lab.2, 3)
        let m = pow(lab.0 - 0.1055613458 * lab.1 - 0.0638541728 * lab.2, 3)
        let s = pow(lab.0 - 0.0894841775 * lab.1 - 1.291485548 * lab.2, 3)
        let channels = [
            4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
            -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
            -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
        ]
        return "#" + channels.map { c in
            let value = Int((min(1, max(0, gamma(c))) * 255).rounded())
            let text = String(value, radix: 16)
            return text.count == 1 ? "0" + text : text
        }.joined()
    }

    /// `share` of `a` and the rest of `b`, mixed in OKLab, as #rrggbb.
    public static func mix(_ a: String, _ b: String, _ share: Double) -> String {
        let x = oklab(a), y = oklab(b)
        return hex((x.0 * share + y.0 * (1 - share), x.1 * share + y.1 * (1 - share), x.2 * share + y.2 * (1 - share)))
    }
}
