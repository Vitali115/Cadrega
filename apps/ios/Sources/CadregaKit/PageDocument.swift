import Foundation

// A page of a Computer (a canvas board, a widget a chat showed) as this app hands it to its web
// view. The page's HTML is read from the Computer's core through the loopback door with the
// bearer; here it gets, first in its head, the policy every such page runs under and the theme's
// variables with both colour schemes, and a board is set in a frame of its own size.

public enum PageDocument {
    /// The only network a page reaches (packages/contracts/src/visual.ts `VISUAL_CDN`).
    public static let cdn = ["https://cdnjs.cloudflare.com", "https://cdn.jsdelivr.net", "https://unpkg.com", "https://esm.sh"]

    /// The policy every page runs under (`VISUAL_POLICY`), as a `<meta>` can say it: inline scripts
    /// and styles, embedded media, and nothing from the network but the CDNs. Its sandbox comes
    /// from where the page is put: a sandboxed frame for a board, a web view of its own for a widget.
    public static var policy: String {
        let hosts = cdn.joined(separator: " ")
        return "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' data: blob: \(hosts); style-src 'unsafe-inline' data: blob: \(hosts); img-src data: blob: \(hosts); font-src data: blob: \(hosts); media-src data: blob:; connect-src \(hosts); frame-src blob: data:; form-action 'none'; base-uri 'none'"
    }

    /// What goes first in a page's head: the policy, the theme, and a viewport when the page is the
    /// web view's own document (`viewport`: its content).
    static func head(scheme: VisualTheme.Scheme, viewport: String?) -> String {
        var head = "<meta http-equiv=\"Content-Security-Policy\" content=\"\(attribute(policy))\">"
        if let viewport { head += "<meta name=\"viewport\" content=\"\(attribute(viewport))\">" }
        head += "<style id=\"cadrega-ios-theme\">\(VisualTheme.styleSheet(scheme: scheme))</style>"
        return head
    }

    /// `html` with `head` first in its head, wherever its markup allows (core canvas-show.ts
    /// `withVisualBootstrap`): after `<head>`, else after `<html>`, else after the doctype, else
    /// at the very start. Only before the first script: inside one, a "<head>" is a string.
    public static func inserting(_ head: String, into html: String) -> String {
        // Only skip leading structural tags. A tag-like string in a comment or a
        // raw-text element must never become the insertion point for the policy.
        var rest = html[...]
        for tag in [#"^\s*<!doctype\s+html\s*>"#, #"^\s*<html(?:\s[^<>]*)?>"#, #"^\s*<head(?:\s[^<>]*)?>"#] {
            if let range = rest.range(of: tag, options: [.regularExpression, .caseInsensitive]) {
                rest = rest[range.upperBound...]
            }
        }
        if rest.startIndex != html.startIndex {
            return String(html[..<rest.startIndex]) + head + String(rest)
        }
        return head + html
    }

    /// A page that adapts to the phone (a widget), as the web view's own document: as wide as the
    /// device, zoomable, with the policy and the theme. The Computer's own theme, when its core put
    /// one in the page, comes later in the head and so wins.
    public static func page(_ html: String, scheme: VisualTheme.Scheme = .automatic) -> String {
        inserting(head(scheme: scheme, viewport: "width=device-width, initial-scale=1, minimum-scale=0.25, maximum-scale=10, user-scalable=yes"), into: html)
    }

    /// A board with a size of its own, as on the canvas: its page in a sandboxed frame exactly
    /// `width` × `height` CSS pixels (so it lays out as it was designed: its `100vh` is the board's
    /// height), set on a sheet with a soft shadow in a document the web view fits to the screen and
    /// zooms and pans natively. The frame has an origin of its own, runs scripts, and reaches
    /// nothing of this app.
    public static func artboard(_ html: String, width: Double, height: Double, scheme: VisualTheme.Scheme = .automatic) -> String {
        let w = max(1, Int(width.rounded())), h = max(1, Int(height.rounded()))
        let margin = max(16, Int((Double(w) * 0.035).rounded()))
        let framed = inserting(head(scheme: scheme, viewport: nil), into: html)
        return """
        <!doctype html><html><head><meta charset="utf-8">
        <meta name="viewport" content="width=\(w + margin * 2), minimum-scale=0.05, maximum-scale=10, user-scalable=yes">
        <style>
        :root{color-scheme:light dark}
        html,body{margin:0;background:transparent}
        body{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:\(margin)px;box-sizing:border-box}
        iframe{display:block;flex:none;border:0;width:\(w)px;height:\(h)px;background:light-dark(#ffffff,#141414);box-shadow:0 \(max(4, margin / 3))px \(margin * 2)px rgb(0 0 0 / .2)}
        </style></head><body><iframe title="Tavola" sandbox="allow-scripts allow-forms allow-modals" srcdoc="\(attribute(framed))"></iframe></body></html>
        """
    }

    /// A text as an attribute's value in double quotes.
    static func attribute(_ text: String) -> String {
        text.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "\"", with: "&quot;")
    }
}
