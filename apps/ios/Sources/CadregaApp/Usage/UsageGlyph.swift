import SwiftUI

/// The gauge of the desktop's usage button (apps/renderer UsageMenu.tsx `UsageGlyph`): the dial's
/// open ring and its needle, the desktop's own two outlines on a 24-point grid. Fill it even-odd.
struct UsageGlyph: Shape {
    private static let dial = "M17.657 7.343a8 8 0 0 0-11.62 10.99 1 1 0 0 1-1.49 1.334C1.028 15.74 1.156 9.702 4.929 5.93c3.905-3.905 10.237-3.905 14.142 0 3.773 3.773 3.9 9.811.382 13.738a1 1 0 0 1-1.49-1.334 8 8 0 0 0-.306-10.99Z"
    private static let needle = "M10.362 14.853c1.203-1.718 3.765-3.675 5.2-4.698a.456.456 0 0 1 .713.5c-.471 1.697-1.434 4.775-2.636 6.492-.574.82-1.921 1.097-2.786.491-.864-.605-1.065-1.966-.491-2.785Z"

    /// Both outlines in their 24 × 24 box, read once.
    static let unit: Path = {
        var path = Path(SVGPath.path(dial))
        path.addPath(Path(SVGPath.path(needle)))
        return path
    }()

    func path(in rect: CGRect) -> Path {
        let scale = min(rect.width, rect.height) / 24
        return Self.unit.applying(CGAffineTransform(translationX: rect.midX - 12 * scale, y: rect.midY - 12 * scale).scaledBy(x: scale, y: scale))
    }
}
