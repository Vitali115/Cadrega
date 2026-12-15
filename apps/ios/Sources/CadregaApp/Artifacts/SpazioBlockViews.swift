import SwiftUI

/// What a block can ask of the page that shows it.
struct SpazioBlockActions {
    /// An Elenco di controllo's item was tapped.
    var toggle: (SpazioBlock) -> Void = { _ in }
    /// A Sottopagina or a link was tapped: the page's id.
    var openPage: (String) -> Void = { _ in }
    /// A prompt's «Esegui»: its text.
    var run: (String) -> Void = { _ in }
    /// A photo was tapped: the block's photos and the one tapped.
    var show: ([SpazioImageRef], String) -> Void = { _, _ in }
    /// A page's title by its id, for a link.
    var title: (String) -> String? = { _ in nil }
}

/// One block of a Spazio page, drawn natively.
struct SpazioBlockView: View {
    var row: SpazioRow
    var computer: Computer?
    var tint: Color
    var actions: SpazioBlockActions

    private var block: SpazioBlock { row.block }

    var body: some View {
        content
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private var content: some View {
        if let level = block.type.headingLevel {
            Inline(text: block.text)
                .font(level == 1 ? .title.bold() : level == 2 ? .title2.bold() : level == 3 ? .title3.weight(.semibold) : .headline)
                .padding(.top, level <= 2 ? 6 : 2)
                .accessibilityAddTraits(.isHeader)
        } else {
            switch block.type {
            case .bullet:
                listRow { Text("•").font(.body.weight(.bold)).foregroundStyle(tint) }
            case .numbered:
                listRow { Text("\(row.ordinal ?? 1).").monospacedDigit().foregroundStyle(.secondary) }
            case .todo:
                todo
            case .quote:
                HStack(alignment: .top, spacing: 12) {
                    RoundedRectangle(cornerRadius: 2).fill(tint.opacity(0.7)).frame(width: 3)
                    Inline(text: block.text).font(.body.italic()).foregroundStyle(.secondary)
                }
                .fixedSize(horizontal: false, vertical: true)
            case .highlight:
                Callout(title: "Evidenza", symbol: "highlighter", tint: .amber, text: block.text)
            case .instructions:
                Callout(title: "Istruzioni per l'agente", symbol: "wand.and.stars", tint: .indigo, text: block.text)
            case .prompt:
                Callout(title: "Prompt", symbol: "text.bubble.fill", tint: tint, text: block.text) {
                    Button { actions.run(block.text) } label: {
                        Label("Esegui in una chat", systemImage: "play.fill").font(.footnote.weight(.semibold))
                    }
                    .buttonStyle(.glassProminent)
                    .controlSize(.small)
                    .disabled(block.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            case .code:
                CodeBlockView(language: block.language, code: block.text)
            case .divider:
                Divider().padding(.vertical, 6)
            case .table:
                SpazioTable(rows: block.rows)
            case .subpage, .link:
                pageLink
            case .image:
                photos
            case .file:
                file
            default:
                if block.text.isEmpty {
                    Color.clear.frame(height: 6)
                } else {
                    Inline(text: block.text)
                }
            }
        }
    }

    private func listRow(@ViewBuilder marker: () -> some View) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            marker().frame(minWidth: 20, alignment: .trailing)
            Inline(text: block.text)
        }
    }

    private var todo: some View {
        Button { actions.toggle(block) } label: {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Image(systemName: block.checked ? "checkmark.circle.fill" : "circle")
                    .font(.title3)
                    .foregroundStyle(block.checked ? tint : Color.secondary)
                    .contentTransition(.symbolEffect(.replace))
                    .frame(width: 26)
                Inline(text: block.text)
                    .strikethrough(block.checked, color: .secondary)
                    .foregroundStyle(block.checked ? .secondary : .primary)
                    .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
            }
            .padding(.vertical, 3)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(block.text)
        .accessibilityValue(block.checked ? "completata" : "da fare")
        .accessibilityAddTraits(.isToggle)
    }

    private var pageLink: some View {
        Button {
            if let id = block.pageID { actions.openPage(id) }
        } label: {
            HStack(spacing: 10) {
                Image(systemName: block.type == .subpage ? "doc.on.doc.fill" : "link")
                    .foregroundStyle(tint)
                    .frame(width: 26)
                Text(block.pageID.flatMap(actions.title) ?? (block.text.isEmpty ? "Pagina senza titolo" : block.text))
                    .font(.body.weight(.medium))
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
                Spacer(minLength: 4)
                Image(systemName: "chevron.right").font(.caption.weight(.bold)).foregroundStyle(.tertiary)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 11)
            .contentShape(.rect(cornerRadius: 16))
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 16))
        .disabled(block.pageID == nil)
    }

    @ViewBuilder private var photos: some View {
        VStack(alignment: .leading, spacing: 6) {
            if block.images.isEmpty {
                HStack(spacing: 8) {
                    if block.generating { ProgressView().controlSize(.small) } else { Image(systemName: "photo") }
                    Text(block.generating ? "Immagine in creazione sul Mac…" : "Immagine non ancora caricata")
                }
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, minHeight: 90)
                .background(.quaternary.opacity(0.4), in: RoundedRectangle(cornerRadius: 16))
            } else {
                HStack(spacing: 6) {
                    ForEach(block.images.prefix(4)) { image in
                        Button { actions.show(block.images, image.id) } label: {
                            RemoteImage(computer: computer, file: .thumbnail(image.id), maxPixel: 900)
                                .frame(maxWidth: .infinity)
                                .aspectRatio(aspect(image), contentMode: .fit)
                                .clipShape(.rect(cornerRadius: 14))
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(image.name ?? "Immagine")
                    }
                }
            }
            if !block.text.isEmpty {
                Text(block.text).font(.caption).foregroundStyle(.secondary)
            }
        }
    }

    private func aspect(_ image: SpazioImageRef) -> CGFloat {
        guard let width = image.width, let height = image.height, width > 0, height > 0 else { return 4.0 / 3.0 }
        return min(max(CGFloat(width / height), 0.5), 2.4)
    }

    @ViewBuilder private var file: some View {
        if let file = block.file {
            FileChip(file: file, computer: computer)
        } else if !block.text.isEmpty {
            Inline(text: block.text)
        }
    }
}

/// A fenced block of a page: `:::evidenza`, `:::istruzioni`, `:::prompt`.
struct Callout<Footer: View>: View {
    var title: String
    var symbol: String
    var tint: Color
    var text: String
    @ViewBuilder var footer: Footer

    init(title: String, symbol: String, tint: Color, text: String, @ViewBuilder footer: () -> Footer) {
        self.title = title
        self.symbol = symbol
        self.tint = tint
        self.text = text
        self.footer = footer()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(title, systemImage: symbol)
                .font(.caption.weight(.semibold))
                .foregroundStyle(tint)
                .textCase(.uppercase)
            MarkdownView(text: text)
            footer
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(tint.opacity(0.10), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(tint.opacity(0.28), lineWidth: 1) }
    }
}

extension Callout where Footer == EmptyView {
    init(title: String, symbol: String, tint: Color, text: String) {
        self.init(title: title, symbol: symbol, tint: tint, text: text) { EmptyView() }
    }
}

/// A Tabella: its first row the header, scrolling sideways when it is wider than the page.
struct SpazioTable: View {
    var rows: [[String]]
    var body: some View {
        let width = rows.map(\.count).max() ?? 0
        if width == 0 {
            EmptyView()
        } else {
            ScrollView(.horizontal, showsIndicators: false) {
                Grid(alignment: .leading, horizontalSpacing: 18, verticalSpacing: 8) {
                    ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
                        GridRow {
                            ForEach(0..<width, id: \.self) { column in
                                Inline(text: column < row.count ? row[column] : "")
                                    .font(index == 0 ? .subheadline.weight(.semibold) : .subheadline)
                                    .foregroundStyle(index == 0 ? .secondary : .primary)
                            }
                        }
                        if index == 0, rows.count > 1 { Divider() }
                    }
                }
                .padding(14)
            }
            .background(Color.tile, in: .rect(cornerRadius: 16))
        }
    }
}

/// A File block: its name and size; a tap reads it from its Mac and hands it to the share sheet.
struct FileChip: View {
    var file: SpazioFileRef
    var computer: Computer?
    @State private var loading = false
    @State private var shared: SharedURL?
    @State private var failed = false

    struct SharedURL: Identifiable {
        let url: URL
        var id: URL { url }
    }

    var body: some View {
        Button {
            guard let computer, !loading else { return }
            loading = true
            failed = false
            Task {
                if let data = try? await computer.data(.attachment(file.id)), let url = ShareFile.write(data, name: file.name) {
                    shared = SharedURL(url: url)
                } else {
                    failed = true
                }
                loading = false
            }
        } label: {
            HStack(spacing: 10) {
                Image(systemName: failed ? "exclamationmark.triangle" : "doc.fill")
                    .foregroundStyle(failed ? Color.orange : .secondary)
                    .frame(width: 26)
                VStack(alignment: .leading, spacing: 1) {
                    Text(file.name).font(.subheadline.weight(.medium)).lineLimit(1)
                    Text(failed ? "Non è stato possibile leggerlo" : ByteCountFormatter.string(fromByteCount: file.byteCount, countStyle: .file))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer(minLength: 4)
                if loading { ProgressView().controlSize(.small) } else { Image(systemName: "square.and.arrow.up").foregroundStyle(.secondary) }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .contentShape(.rect(cornerRadius: 16))
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 16))
        .sheet(item: $shared) { item in
            ActivitySheet(items: [item.url]).presentationDetents([.medium, .large])
        }
    }
}

/// The system's share sheet, for what is already a file.
struct ActivitySheet: UIViewControllerRepresentable {
    var items: [Any]
    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: items, applicationActivities: nil)
    }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
