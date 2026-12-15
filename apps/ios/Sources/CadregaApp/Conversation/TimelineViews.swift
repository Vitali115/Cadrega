import SwiftUI

/// The person's message: a soft bubble at the trailing edge, with its files above it. Neutral in
/// a chat; in a Bot's chat, the Bot's own colour with light text (`tint`).
struct UserBubble: View {
    static let collapseCharThreshold = 220
    static let collapseLineThreshold = 6

    var item: TimelineItem
    var tint: UserBubbleTint.Colors? = nil
    /// Its words can be selected with a hold; not where the whole message is held (a Bot's chat).
    var selectable = true
    @State private var expanded = false

    static func shouldCollapse(_ text: String) -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        if trimmed.count > collapseCharThreshold { return true }
        return trimmed.components(separatedBy: .newlines).count > collapseLineThreshold
    }

    private var collapsible: Bool { Self.shouldCollapse(item.text) }

    /// Matches desktop `UserMessageActions.tsx`: a steering message not yet read by the running turn
    /// clearly shows its pending/awaiting state rather than looking already delivered.
    private var steeringStatus: (label: String, symbol: String, accent: Color)? {
        guard item.userInput != nil else { return nil }
        switch item.userInputDelivery {
        case "pending":
            return ("Invio…", "clock", Color.inkSecondary)
        case "not_sent":
            return ("Non consegnato · resta in coda", "clock.badge.exclamationmark", Color.amber)
        case "unconfirmed":
            return ("Consegna non confermata", "exclamationmark.circle", Color.amber)
        default:
            if item.userInputAwaiting {
                return ("In attesa di lettura", "clock", Color.inkSecondary)
            }
            return nil
        }
    }

    var body: some View {
        let textColor = tint.map { Color(hex: $0.text) } ?? Color.onUserBubble
        HStack {
            Spacer(minLength: 56)
            VStack(alignment: .trailing, spacing: 6) {
                if let files = item.attachments, !files.isEmpty {
                    AttachmentStrip(files: files)
                }
                if !item.text.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(Inline.attributed(item.text))
                            .font(.system(size: 17))
                            .foregroundStyle(textColor)
                            .lineLimit(collapsible && !expanded ? Self.collapseLineThreshold : nil)
                            .selectableText(selectable)
                        if collapsible {
                            Button {
                                withAnimation(.snappy(duration: 0.24)) { expanded.toggle() }
                            } label: {
                                HStack(spacing: 4) {
                                    Text(expanded ? "Mostra meno" : "Mostra altro")
                                    Image(systemName: expanded ? "chevron.up" : "chevron.down")
                                        .font(.system(size: 11, weight: .semibold))
                                }
                                .font(.system(size: 13.5, weight: .semibold))
                                .foregroundStyle(textColor.opacity(0.72))
                                .padding(.top, 2)
                                .contentShape(.rect)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .background(tint.map { Color(hex: $0.fill) } ?? Color.userBubble, in: .rect(cornerRadius: 21, style: .continuous))
                    .opacity(steeringStatus == nil ? 1 : 0.72)
                }
                if let status = steeringStatus {
                    Label(status.label, systemImage: status.symbol)
                        .font(.caption2)
                        .foregroundStyle(status.accent)
                }
            }
        }
    }
}

/// Files of a message, as quiet chips.
struct AttachmentStrip: View {
    var files: [AttachmentInfo]
    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(files) { file in
                    HStack(spacing: 6) {
                        Image(systemName: file.isImage ? "photo" : "doc").font(.system(size: 12))
                        Text(file.name).font(.system(size: 13)).lineLimit(1)
                    }
                    .foregroundStyle(Color.ink)
                    .padding(.horizontal, 11)
                    .frame(height: 32)
                    .background(Color.tile, in: .capsule)
                }
            }
        }
        .defaultScrollAnchor(.trailing)
    }
}

/// The agent's message: Markdown straight on the page, full width, and under a finished answer a
/// quiet row of what can be done with it. While it streams, the live row above the composer says so.
struct AssistantMessage: View {
    var item: TimelineItem
    /// The answer that closes a turn carries the actions.
    var showsActions = false
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !item.displayText.isEmpty { MarkdownView(text: item.displayText) }
            if item.status == .failed || item.status == .interrupted {
                Label(item.status == .failed ? "Non completato" : "Interrotto", systemImage: "exclamationmark.triangle")
                    .font(.caption)
                    .foregroundStyle(item.status == .failed ? .red : Color.inkSecondary)
            }
            if showsActions, !item.isRunning, !item.displayText.isEmpty {
                MessageActions(text: item.displayText)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Copy and share, small and grey, under an answer.
struct MessageActions: View {
    var text: String
    @State private var copied = false
    var body: some View {
        HStack(spacing: 4) {
            Button {
                UIPasteboard.general.string = text
                copied = true
                Task {
                    try? await Task.sleep(for: .seconds(1.4))
                    copied = false
                }
            } label: {
                Image(systemName: copied ? "checkmark" : "doc.on.doc")
                    .contentTransition(.symbolEffect(.replace))
                    .frame(width: 34, height: 32)
                    .contentShape(.rect)
            }
            .accessibilityLabel(copied ? "Copiato" : "Copia")
            ShareLink(item: text) {
                Image(systemName: "square.and.arrow.up")
                    .frame(width: 34, height: 32)
                    .contentShape(.rect)
            }
            .accessibilityLabel("Condividi")
        }
        .font(.system(size: 14, weight: .regular))
        .foregroundStyle(Color.inkSecondary)
        .buttonStyle(.plain)
        .padding(.leading, -9)
        .sensoryFeedback(.success, trigger: copied) { _, new in new }
    }
}

/// Three dots breathing: the agent is writing.
struct TypingDots: View {
    var body: some View {
        HStack(spacing: 4) {
            ForEach(0..<3) { index in
                Circle()
                    .frame(width: 6, height: 6)
                    .phaseAnimator([false, true]) { dot, full in
                        dot.opacity(full ? 1 : 0.25)
                    } animation: { _ in .easeInOut(duration: 0.6).delay(Double(index) * 0.2) }
            }
        }
        .foregroundStyle(Color.inkSecondary)
        .accessibilityLabel("Sta scrivendo")
    }
}

/// Thoughts and tools between two messages, folded into one quiet line («4 passaggi · Lettura di
/// 2 file ›»); opened, each step on a hairline, and a step opens to its input and output. Any
/// images read or made by those steps appear as crisp rounded thumbnails on the right edge, just
/// like Desktop (`rows.rs`), and open the lightbox on tap.
struct WorkDisclosure: View {
    var steps: [TimelineItem]
    var computer: Computer?
    var conversationID: String = ""
    var chatTitle: String = ""
    var onOpenMedia: ((MediaSelection) -> Void)?
    @State private var open = false
    @State private var openStep: String?

    private var running: Bool { steps.contains(where: \.isRunning) }
    private var failed: Bool { steps.contains { $0.status == .failed } }
    private var mediaStrip: WorkMediaStrip { WorkMediaStrip.collect(from: steps) }

    var body: some View {
        let strip = mediaStrip
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .center, spacing: 8) {
                Button {
                    withAnimation(.snappy) { open.toggle() }
                } label: {
                    HStack(spacing: 7) {
                        if running {
                            if steps.last(where: \.isRunning)?.isOrchestraStep == true {
                                OrchestraMarkView(size: 13, working: true)
                            } else {
                                RunProgressGlyphView(active: true, runID: steps.first?.runId, size: 11)
                            }
                        } else if failed {
                            Image(systemName: "exclamationmark.triangle").font(.system(size: 12)).foregroundStyle(.orange)
                        }
                        Text(WorkSummary.line(steps))
                            .font(.system(size: 15))
                            .lineLimit(1)
                            .contentTransition(.opacity)
                        Image(systemName: "chevron.right")
                            .font(.system(size: 10, weight: .semibold))
                            .rotationEffect(.degrees(open ? 90 : 0))
                    }
                    .foregroundStyle(Color.inkSecondary)
                    .padding(.vertical, 2)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityHint(open ? "Chiudi i passaggi" : "Mostra i passaggi")
                if !strip.isEmpty, !open, let computer {
                    Spacer(minLength: 6)
                    WorkThumbStripView(strip: strip, computer: computer, conversationID: conversationID, chatTitle: chatTitle) { selection in
                        onOpenMedia?(selection)
                    }
                    .transition(.scale(scale: 0.85, anchor: .trailing).combined(with: .opacity))
                }
            }
            if open {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(steps) { step in
                        StepRow(item: step, open: openStep == step.id, computer: computer, conversationID: conversationID, chatTitle: chatTitle, onOpenMedia: onOpenMedia) {
                            withAnimation(.snappy) { openStep = openStep == step.id ? nil : step.id }
                        }
                    }
                }
                .padding(.leading, 14)
                .overlay(alignment: .leading) {
                    Rectangle().fill(Color.hairline).frame(width: 1).padding(.vertical, 4)
                }
                .transition(.opacity)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Compact inline thumbnails aligned to the right edge of a folded work row or expanded tool step.
struct WorkThumbStripView: View {
    var strip: WorkMediaStrip
    var computer: Computer
    var conversationID: String
    var chatTitle: String
    var thumbHeight: CGFloat = 22
    var onOpen: (MediaSelection) -> Void

    var body: some View {
        HStack(spacing: 4) {
            if strip.more > 0 {
                Text("+\(strip.more)")
                    .font(.system(size: 10, weight: .semibold).monospacedDigit())
                    .foregroundStyle(Color.inkSecondary)
                    .padding(.horizontal, 5)
                    .frame(height: thumbHeight)
                    .background(Color.tile, in: .rect(cornerRadius: 5, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 5, style: .continuous).strokeBorder(Color.hairline, lineWidth: 0.5))
            }
            ForEach(strip.shown) { ref in
                WorkThumbButton(ref: ref, computer: computer, height: thumbHeight) {
                    onOpen(selection(startingAt: ref))
                }
            }
        }
    }

    private func selection(startingAt tapped: MediaRef) -> MediaSelection {
        let now = Date().timeIntervalSince1970 * 1000
        let items = strip.all.map { ref in
            MediaItem(
                computerID: computer.id,
                computerName: computer.name,
                attachmentID: ref.id,
                name: ref.name.isEmpty ? "Immagine" : ref.name,
                type: ref.type.isEmpty ? "image/png" : ref.type,
                size: ref.size,
                width: ref.width,
                height: ref.height,
                createdAt: now,
                source: .chat(conversationID: conversationID, title: chatTitle),
                byAgent: ref.origin != "user"
            )
        }
        let startID = "\(computer.id)/\(tapped.id)"
        return MediaSelection(items: items, start: startID)
    }
}

private struct WorkThumbButton: View {
    var ref: MediaRef
    var computer: Computer
    var height: CGFloat
    var action: () -> Void
    @State private var image: UIImage?
    @State private var appeared = false

    private var width: CGFloat {
        CGFloat(round(Double(height) * WorkMediaStrip.thumbRatio(width: ref.width, height: ref.height)))
    }

    var body: some View {
        Button(action: action) {
            ZStack {
                RoundedRectangle(cornerRadius: 5, style: .continuous)
                    .fill(Color.tile)
                if let image {
                    Image(uiImage: image)
                        .resizable()
                        .scaledToFill()
                        .frame(width: width, height: height)
                        .clipped()
                }
            }
            .frame(width: width, height: height)
            .clipShape(.rect(cornerRadius: 5, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 5, style: .continuous)
                    .strokeBorder(Color.primary.opacity(0.14), lineWidth: 0.5)
            )
            .scaleEffect(appeared ? 1 : 0.6)
            .opacity(appeared ? 1 : 0)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(ref.name.isEmpty ? "Anteprima immagine" : ref.name)
        .task(id: ref.id) {
            if let hit = ImageStore.shared.cached(computer.id, .thumbnail(ref.id), maxPixel: 180) {
                image = hit
                appeared = true
                return
            }
            var fetched = await ImageStore.shared.image(on: computer, .thumbnail(ref.id), maxPixel: 180)
            if fetched == nil {
                fetched = await ImageStore.shared.image(on: computer, .attachment(ref.id), maxPixel: 180)
            }
            guard !Task.isCancelled else { return }
            image = fetched
            withAnimation(.easeOut(duration: 0.20)) { appeared = true }
        }
        .onAppear {
            if !appeared {
                withAnimation(.easeOut(duration: 0.20)) { appeared = true }
            }
        }
    }
}

/// One step of a stretch of work.
struct StepRow: View {
    var item: TimelineItem
    var open: Bool
    var computer: Computer?
    var conversationID: String = ""
    var chatTitle: String = ""
    var onOpenMedia: ((MediaSelection) -> Void)?
    var toggle: () -> Void

    var body: some View {
        let step = WorkStep(item)
        VStack(alignment: .leading, spacing: 6) {
            Button(action: toggle) {
                HStack(alignment: .firstTextBaseline, spacing: 9) {
                    Group {
                        if item.isOrchestraStep { OrchestraMarkView(size: 12).alignmentGuide(.firstTextBaseline) { $0[.bottom] - 1 } } else { Image(systemName: step.symbol).font(.system(size: 12)) }
                    }
                    .foregroundStyle(Color.inkSecondary)
                    .frame(width: 18)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(step.title)
                            .font(.system(size: 14))
                            .foregroundStyle(Color.ink)
                            .lineLimit(open ? nil : 1)
                        if let detail = step.detail, !detail.isEmpty {
                            Text(detail)
                                .font(.system(size: 12, design: .monospaced))
                                .foregroundStyle(Color.inkSecondary)
                                .lineLimit(open ? 6 : 1)
                        }
                    }
                    Spacer(minLength: 4)
                    status
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            if !item.imageMedia.isEmpty, let computer, let onOpenMedia {
                let stepStrip = WorkMediaStrip.collect(from: [item])
                WorkThumbStripView(strip: stepStrip, computer: computer, conversationID: conversationID, chatTitle: chatTitle, thumbHeight: 26, onOpen: onOpenMedia)
                    .padding(.leading, 27)
            }
            if open { parts }
        }
        .padding(.vertical, 6)
    }

    @ViewBuilder private var status: some View {
        switch item.status {
        case .running:
            if item.isOrchestraStep { OrchestraStepMark(item: item).foregroundStyle(Color.inkSecondary) } else {
                RunProgressGlyphView(active: true, runID: item.id, size: 10).foregroundStyle(Color.inkSecondary)
            }
        case .failed: Image(systemName: "xmark").foregroundStyle(.red).font(.system(size: 11, weight: .semibold))
        case .interrupted: Image(systemName: "stop.circle").foregroundStyle(Color.inkSecondary).font(.system(size: 12))
        default: EmptyView()
        }
    }

    @ViewBuilder private var parts: some View {
        let shown = (item.parts ?? []).filter { !$0.text.isEmpty && $0.kind != "metadata" }
        if shown.isEmpty, item.kind == .reasoning, !item.text.isEmpty {
            Text(item.text).font(.system(size: 13)).foregroundStyle(Color.inkSecondary).padding(.leading, 27)
        }
        ForEach(shown) { part in
            VStack(alignment: .leading, spacing: 3) {
                Text(part.label ?? partLabel(part.kind))
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(Color.inkTertiary)
                ScrollView(.horizontal, showsIndicators: false) {
                    Text(String(part.text.suffix(1600)))
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(part.kind == "error" ? .red : Color.inkSecondary)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: true, vertical: false)
                }
                .padding(9)
                .background(Color.tile, in: .rect(cornerRadius: 10, style: .continuous))
            }
            .padding(.leading, 27)
        }
    }

    private func partLabel(_ kind: String) -> String {
        switch kind {
        case "input": "Input"
        case "output": "Output"
        case "diff": "Modifiche"
        case "error": "Errore"
        case "plan": "Piano"
        case "progress": "Avanzamento"
        case "summary", "reasoning": "Sintesi"
        default: kind.capitalized
        }
    }
}

/// A Bot's message: a soft grey bubble at the leading edge.
struct BotBubble: View {
    var item: TimelineItem
    var selectable = true
    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 6) {
                MarkdownView(text: item.displayText, selectable: selectable)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 11)
                    .background(Color.botBubble, in: .rect(cornerRadius: 22, style: .continuous))
                if item.status == .failed || item.status == .interrupted {
                    Label(item.status == .failed ? "Non completato" : "Interrotto", systemImage: "exclamationmark.triangle")
                        .font(.caption)
                        .foregroundStyle(item.status == .failed ? .red : Color.inkSecondary)
                }
            }
            Spacer(minLength: 44)
        }
    }
}

/// The Bot is at work: three dots in a bubble and, quietly, what it is doing («Sta pensando…»).
struct BotTypingRow: View {
    var text: String
    var body: some View {
        HStack(spacing: 10) {
            TypingDots()
                .padding(.horizontal, 16)
                .frame(height: 40)
                .background(Color.botBubble, in: .capsule)
            Text(text.isEmpty ? "Sta pensando…" : text)
                .font(.system(size: 14))
                .foregroundStyle(Color.inkSecondary)
                .lineLimit(1)
                .contentTransition(.opacity)
                .animation(.snappy, value: text)
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(text.isEmpty ? "Sta pensando" : text)
    }
}

/// A notice of the core's (a turn failed, a model changed…), a routine's line, a message with
/// another Bot: one quiet line in the middle.
struct NoticeRow: View {
    var item: TimelineItem
    private var symbol: String {
        if item.status == .failed { return "exclamationmark.triangle" }
        if item.routine != nil { return "timer" }
        if item.botMessage != nil { return "arrow.left.arrow.right" }
        return "info.circle"
    }
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: symbol)
            if item.title == "Modello" || item.title == "Continuità" {
                let body = item.noticeText
                VStack(alignment: .leading, spacing: 2) {
                    Text(item.title).fontWeight(.medium)
                    if !body.isEmpty, body != item.title {
                        Text(body)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            } else {
                Text(item.title.isEmpty ? item.displayText : item.title)
                    .lineLimit(3)
            }
        }
        .font(.caption)
        .foregroundStyle(item.status == .failed ? .orange : Color.inkSecondary)
        .frame(maxWidth: .infinity)
        .padding(.vertical, 4)
    }
}

/// A questionnaire the agent asked, as it now stands (answered, skipped); an open one is answered
/// on its approval card below.
struct QuestionnaireRow: View {
    var item: TimelineItem
    var body: some View {
        let questions = (item.questionnaire?["questions"]?.array ?? []).compactMap { $0["question"]?.string }
        let state = item.questionnaireState ?? "pending"
        VStack(alignment: .leading, spacing: 6) {
            Label(state == "pending" ? "Domande per te" : state == "answered" ? "Hai risposto" : "Domande chiuse", systemImage: "questionmark.bubble")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(state == "pending" ? Color.amber : Color.inkSecondary)
            ForEach(Array(questions.enumerated()), id: \.offset) { _, question in
                Text(question).font(.system(size: 15)).foregroundStyle(Color.ink)
            }
            if let answers = item.questionnaire?["answers"]?.object, !answers.isEmpty {
                Text(answers.values.map { $0.string ?? ($0.array ?? []).compactMap(\.string).joined(separator: ", ") }.joined(separator: " · "))
                    .font(.system(size: 14))
                    .foregroundStyle(Color.inkSecondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(Color.tile, in: .rect(cornerRadius: 18, style: .continuous))
    }
}
