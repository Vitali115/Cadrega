import SwiftUI

/// An agent's message drawn natively: headings, paragraphs with bold, italic, inline code and
/// links, lists and tasks, quotes, rules, tables, and code blocks with their language and a copy button.
struct MarkdownView: View {
    var text: String
    /// Its words can be selected with a hold; not in a bubble that is held whole.
    var selectable = true
    var body: some View {
        let blocks = MarkdownRenderCache.blocks(for: text)
        VStack(alignment: .leading, spacing: 12) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                view(for: block)
            }
        }
        .font(.system(size: 17))
        .lineSpacing(3)
        .foregroundStyle(Color.ink)
        .selectableText(selectable)
    }

    @ViewBuilder private func view(for block: MarkdownBlock) -> some View {
        switch block {
        case .heading(let level, let text):
            Inline(text: text)
                .font(.system(size: level == 1 ? 24 : level == 2 ? 20 : 17, weight: .semibold))
                .padding(.top, level <= 2 ? 6 : 2)
        case .paragraph(let text):
            Inline(text: text)
        case .list(let items):
            VStack(alignment: .leading, spacing: 7) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Group {
                            if let checked = item.checked {
                                Image(systemName: checked ? "checkmark.square.fill" : "square")
                                    .foregroundStyle(checked ? Color.ink : Color.inkSecondary)
                            } else if let ordinal = item.ordinal {
                                Text("\(ordinal).").monospacedDigit().foregroundStyle(.secondary)
                            } else {
                                Text("•").foregroundStyle(.secondary)
                            }
                        }
                        .frame(minWidth: 16, alignment: .trailing)
                        Inline(text: item.text)
                    }
                    .padding(.leading, CGFloat(item.depth) * 16)
                }
            }
        case .quote(let text):
            HStack(alignment: .top, spacing: 10) {
                RoundedRectangle(cornerRadius: 1).fill(Color.inkTertiary).frame(width: 2)
                Inline(text: text).foregroundStyle(Color.inkSecondary)
            }
            .fixedSize(horizontal: false, vertical: true)
        case .code(let language, let code, let closed):
            CodeBlockView(language: language, code: code, closed: closed)
        case .rule:
            Rectangle().fill(Color.hairline).frame(height: 1).padding(.vertical, 6)
        case .table(let header, let rows):
            ScrollView(.horizontal, showsIndicators: false) {
                Grid(alignment: .leading, horizontalSpacing: 14, verticalSpacing: 6) {
                    GridRow { ForEach(Array(header.enumerated()), id: \.offset) { _, cell in Inline(text: cell).font(.subheadline.bold()) } }
                    Divider()
                    ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                        GridRow { ForEach(Array(row.enumerated()), id: \.offset) { _, cell in Inline(text: cell).font(.subheadline) } }
                    }
                }
                .padding(12)
            }
            .background(Color.tile, in: .rect(cornerRadius: 14, style: .continuous))
        }
    }
}

/// A line of text with its inline marks.
struct Inline: View {
    var text: String
    var body: some View {
        Text(Self.attributed(text))
            .fixedSize(horizontal: false, vertical: true)
            .tint(Color.accentBlue)
    }

    @MainActor
    static func attributed(_ text: String) -> AttributedString {
        MarkdownRenderCache.inline(for: text)
    }
}

/// A code block: its language on a badge, a copy button, the code scrolling sideways.
struct CodeBlockView: View {
    var language: String?
    var code: String
    var closed: Bool = true
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(language?.lowercased() ?? "codice")
                    .font(.system(size: 12, design: .monospaced))
                    .foregroundStyle(Color.inkSecondary)
                Spacer()
                Button {
                    UIPasteboard.general.string = code
                    copied = true
                    Task {
                        try? await Task.sleep(for: .seconds(1.5))
                        copied = false
                    }
                } label: {
                    Label(copied ? "Copiato" : "Copia", systemImage: copied ? "checkmark" : "doc.on.doc")
                        .font(.system(size: 12))
                        .foregroundStyle(Color.inkSecondary)
                        .contentTransition(.symbolEffect(.replace))
                }
                .buttonStyle(.plain)
                .sensoryFeedback(.success, trigger: copied) { _, new in new }
            }
            .padding(.horizontal, 14)
            .padding(.top, 10)
            .padding(.bottom, 6)
            ScrollView(.horizontal, showsIndicators: false) {
                Text(closed ? MarkdownRenderCache.highlight(code, language: language) : AttributedString(code))
                    .font(.system(size: 13, design: .monospaced))
                    .lineSpacing(2)
                    .textSelection(.enabled)
                    .padding(.horizontal, 14)
                    .padding(.bottom, 12)
                    .fixedSize(horizontal: true, vertical: false)
            }
        }
        .background(Color.tile, in: .rect(cornerRadius: 14, style: .continuous))
    }
}

/// A light syntax style: keywords, strings, numbers and comments, for the languages agents write most.
enum CodeHighlighter {
    static let keywords: Set<String> = [
        "func", "let", "var", "if", "else", "for", "while", "return", "struct", "class", "enum", "case", "switch", "import", "public", "private",
        "static", "async", "await", "try", "throw", "throws", "in", "guard", "self", "nil", "true", "false", "const", "function", "export", "default",
        "interface", "type", "new", "fn", "pub", "impl", "use", "mod", "match", "mut", "def", "from", "as", "with", "None", "True", "False", "where",
        "extension", "protocol", "some", "any", "do", "catch", "break", "continue", "echo", "then", "fi", "elif", "done", "package", "go",
    ]

    static func highlight(_ code: String, language: String?) -> AttributedString {
        var out = AttributedString()
        let comment = (language?.lowercased()).map { ["python", "py", "bash", "sh", "zsh", "shell", "ruby", "yaml", "yml", "toml"].contains($0) } == true ? "#" : "//"
        for (index, line) in code.components(separatedBy: "\n").enumerated() {
            if index > 0 { out += AttributedString("\n") }
            if let range = line.range(of: comment), !line[..<range.lowerBound].contains("\"") {
                out += tokens(String(line[..<range.lowerBound]))
                var rest = AttributedString(String(line[range.lowerBound...]))
                rest.foregroundColor = Color.inkSecondary
                out += rest
            } else {
                out += tokens(line)
            }
        }
        return out
    }

    static func tokens(_ line: String) -> AttributedString {
        var out = AttributedString()
        var word = ""
        var inString: Character?
        var literal = ""
        func flushWord() {
            guard !word.isEmpty else { return }
            var piece = AttributedString(word)
            if keywords.contains(word) {
                piece.foregroundColor = Color(red: 0.78, green: 0.30, blue: 0.62)
            } else if word.first?.isNumber == true {
                piece.foregroundColor = Color(red: 0.42, green: 0.45, blue: 0.95)
            } else if word.first?.isUppercase == true {
                piece.foregroundColor = Color(red: 0.20, green: 0.58, blue: 0.62)
            }
            out += piece
            word = ""
        }
        for character in line {
            if let quote = inString {
                literal.append(character)
                if character == quote {
                    var piece = AttributedString(literal)
                    piece.foregroundColor = Color(red: 0.80, green: 0.40, blue: 0.20)
                    out += piece
                    literal = ""
                    inString = nil
                }
                continue
            }
            if character == "\"" || character == "'" || character == "`" {
                flushWord()
                inString = character
                literal = String(character)
            } else if character.isLetter || character.isNumber || character == "_" {
                word.append(character)
            } else {
                flushWord()
                out += AttributedString(String(character))
            }
        }
        flushWord()
        if !literal.isEmpty {
            var piece = AttributedString(literal)
            piece.foregroundColor = Color(red: 0.80, green: 0.40, blue: 0.20)
            out += piece
        }
        return out
    }
}

/// Bounded main-actor render cache eliminating repeated markdown block parsing, inline
/// `AttributedString` construction, and linear syntax lexing on every SwiftUI diff pass.
@MainActor
private enum MarkdownRenderCache {
    private final class BlocksBox {
        let value: [MarkdownBlock]
        init(_ value: [MarkdownBlock]) { self.value = value }
    }
    private final class AttributedBox {
        let value: AttributedString
        init(_ value: AttributedString) { self.value = value }
    }

    private static let blockCache: NSCache<NSString, BlocksBox> = {
        let c = NSCache<NSString, BlocksBox>()
        c.countLimit = 400
        return c
    }()
    private static let inlineCache: NSCache<NSString, AttributedBox> = {
        let c = NSCache<NSString, AttributedBox>()
        c.countLimit = 800
        return c
    }()
    private static let codeCache: NSCache<NSString, AttributedBox> = {
        let c = NSCache<NSString, AttributedBox>()
        c.countLimit = 240
        return c
    }()

    static func blocks(for text: String) -> [MarkdownBlock] {
        let key = text as NSString
        if let hit = blockCache.object(forKey: key) { return hit.value }
        let parsed = Markdown.parse(text)
        blockCache.setObject(BlocksBox(parsed), forKey: key)
        return parsed
    }

    static func inline(for text: String) -> AttributedString {
        let key = text as NSString
        if let hit = inlineCache.object(forKey: key) { return hit.value }
        let options = AttributedString.MarkdownParsingOptions(
            interpretedSyntax: .inlineOnlyPreservingWhitespace,
            failurePolicy: .returnPartiallyParsedIfPossible
        )
        let rendered: AttributedString
        if var string = try? AttributedString(markdown: text, options: options) {
            for run in string.runs where run.inlinePresentationIntent?.contains(.code) == true {
                string[run.range].font = .system(.callout, design: .monospaced)
                string[run.range].backgroundColor = Color.ink.opacity(0.07)
            }
            rendered = string
        } else {
            rendered = AttributedString(text)
        }
        inlineCache.setObject(AttributedBox(rendered), forKey: key)
        return rendered
    }

    static func highlight(_ code: String, language: String?) -> AttributedString {
        let key = "\(language ?? "")\0\(code)" as NSString
        if let hit = codeCache.object(forKey: key) { return hit.value }
        let highlighted = CodeHighlighter.highlight(code, language: language)
        codeCache.setObject(AttributedBox(highlighted), forKey: key)
        return highlighted
    }
}
