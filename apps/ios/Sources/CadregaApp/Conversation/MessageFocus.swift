import SwiftUI
import UIKit

/// Where each message's row is on the screen, kept as it moves: read when one is held.
@MainActor
final class BubbleFrames {
    var rects: [String: CGRect] = [:]
}

extension View {
    /// Text that can be selected with a hold, or not: a message that is held whole is not.
    @ViewBuilder func selectableText(_ on: Bool) -> some View {
        if on { textSelection(.enabled) } else { textSelection(.disabled) }
    }
}

/// A message of a Bot's chat as the chat draws it: what it answers above it, its bubble, and the
/// reactions left on it under it.
struct MessageRow: View {
    var item: TimelineItem
    /// The person's own, at the trailing edge.
    var trailing: Bool
    var tint: UserBubbleTint.Colors?
    var botName: String
    var onReact: (String) -> Void = { _ in }

    var body: some View {
        let groups = MessageReactions.groups(MessageReactions.parse(item.reactions))
        VStack(alignment: trailing ? .trailing : .leading, spacing: 5) {
            if let reply = item.replyTo, !reply.text.isEmpty {
                ReplyQuote(reply: reply, botName: botName)
            }
            if trailing {
                UserBubble(item: item, tint: tint, selectable: false)
            } else {
                BotBubble(item: item, selectable: false)
            }
            if !groups.isEmpty {
                HStack(spacing: 5) {
                    ForEach(groups) { group in
                        Button { onReact(group.emoji) } label: {
                            HStack(spacing: 3) {
                                Text(group.emoji).font(.system(size: 14))
                                if group.count > 1 {
                                    Text("\(group.count)").font(.system(size: 12, weight: .medium).monospacedDigit()).foregroundStyle(Color.inkSecondary)
                                }
                            }
                            .padding(.horizontal, 8)
                            .frame(height: 26)
                            .background(group.mine ? Color.ink.opacity(0.14) : Color.tile, in: .capsule)
                            .overlay { if group.mine { Capsule().stroke(Color.ink.opacity(0.22), lineWidth: 0.5) } }
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("\(group.emoji), \(group.count)\(group.mine ? ", tua" : "")")
                        .transition(.scale(scale: 0.4).combined(with: .opacity))
                    }
                }
                .padding(.horizontal, 6)
            }
        }
        .frame(maxWidth: .infinity, alignment: trailing ? .trailing : .leading)
        .animation(.spring(response: 0.3, dampingFraction: 0.7), value: groups)
    }
}

/// The message an answer points to: a hairline and its first words.
struct ReplyQuote: View {
    var reply: ReplyRef
    var botName: String
    var body: some View {
        HStack(spacing: 7) {
            Image(systemName: "arrowshape.turn.up.left.fill").font(.system(size: 10))
            Text("\(reply.author == "person" ? "Tu" : botName): \(reply.text)")
                .font(.system(size: 13))
                .lineLimit(1)
        }
        .foregroundStyle(Color.inkSecondary)
        .padding(.horizontal, 10)
        .frame(maxWidth: 260, alignment: .leading)
        .fixedSize(horizontal: true, vertical: false)
        .accessibilityLabel("In risposta a \(reply.text)")
    }
}

/// Over the chat while a message is held or answered: the message itself, lifted out of the
/// blurred chat. Held, the reactions float just above it and the actions just under it; answered,
/// it slides down to dock a breath above the composer and the keyboard; let go, it goes back.
struct MessageFocusLayer: View {
    var focus: ReplyFocus
    var item: TimelineItem
    var trailing: Bool
    var tint: UserBubbleTint.Colors?
    var botName: String
    /// The message's row on the screen, live.
    var frame: CGRect
    /// The composer's top edge on the screen, live (it rises with the keyboard).
    var composerTop: CGFloat
    var onReact: (String) -> Void
    var onReply: () -> Void
    var onCopy: () -> Void
    var onSelect: () -> Void
    var onRelease: () -> Void

    @State private var more = false

    /// A docked message taller than this shows its first lines.
    private let dockedLimit: CGFloat = 168
    static let spring = Animation.spring(response: 0.46, dampingFraction: 0.84)

    var body: some View {
        GeometryReader { proxy in
            let origin = proxy.frame(in: .global).origin
            let local = frame.offsetBy(dx: -origin.x, dy: -origin.y)
            let bottom = composerTop - origin.y
            let menuHeight: CGFloat = more ? 0 : 148
            let pillHeight: CGFloat = more ? 46 + 132 : 46
            let place = ReplyFocus.placement(message: local, top: proxy.safeAreaInsets.top + 8, bottom: bottom - 6, pillHeight: pillHeight, menuHeight: menuHeight)
            let docked = min(local.height, dockedLimit)
            let y: CGFloat = switch focus.phase {
            case .focused: local.minY + place.shift
            case .replying: ReplyFocus.dockedY(messageHeight: docked, composerTop: bottom, gap: 4)
            case .idle, .returning: local.minY
            }
            ZStack(alignment: .topLeading) {
                if focus.isFocused {
                    Color.canvas.opacity(0.3)
                        .contentShape(.rect)
                        .onTapGesture(perform: onRelease)
                        .transition(.opacity)
                        .accessibilityLabel("Chiudi")
                        .accessibilityAddTraits(.isButton)
                }
                MessageRow(item: item, trailing: trailing, tint: tint, botName: botName)
                    .frame(width: local.width, height: local.height, alignment: .top)
                    .frame(height: focus.isReplying ? docked : local.height, alignment: .top)
                    .mask {
                        // A long message, docked, fades out at its lower edge.
                        if focus.isReplying, local.height > dockedLimit {
                            LinearGradient(stops: [.init(color: .black, location: 0.72), .init(color: .clear, location: 1)], startPoint: .top, endPoint: .bottom)
                        } else {
                            Color.black
                        }
                    }
                    .scaleEffect(focus.isFocused ? 1.035 : 1, anchor: trailing ? .trailing : .leading)
                    .shadow(color: .black.opacity(focus.isFocused ? 0.18 : 0), radius: 18, y: 8)
                    .offset(x: local.minX, y: y)
                    .animation(Self.spring, value: y)
                    .allowsHitTesting(false)
                if focus.isFocused {
                    pill
                        .frame(width: local.width, alignment: trailing ? .trailing : .leading)
                        .offset(x: local.minX, y: place.pillY)
                        .transition(.scale(scale: 0.35, anchor: trailing ? .bottomTrailing : .bottomLeading).combined(with: .opacity))
                    if !more {
                        menu
                            .frame(width: local.width, alignment: trailing ? .trailing : .leading)
                            .offset(x: local.minX, y: place.menuY)
                            .transition(.scale(scale: 0.5, anchor: trailing ? .topTrailing : .topLeading).combined(with: .opacity))
                    }
                }
            }
            .frame(width: proxy.size.width, height: proxy.size.height, alignment: .topLeading)
        }
        .ignoresSafeArea()
        .onChange(of: focus.isFocused) { _, held in if !held { more = false } }
    }

    // MARK: Reactions

    private var mine: Set<String> {
        Set(MessageReactions.parse(item.reactions).filter { $0.by == "person" }.map(\.emoji))
    }

    private var pill: some View {
        VStack(spacing: 4) {
            HStack(spacing: 1) {
                ForEach(MessageReactions.quick, id: \.self) { emoji($0) }
                Button {
                    withAnimation(.spring(response: 0.36, dampingFraction: 0.8)) { more.toggle() }
                } label: {
                    Image(systemName: more ? "chevron.up" : "face.smiling")
                        .font(.system(size: 19, weight: .regular))
                        .foregroundStyle(Color.inkSecondary)
                        .overlay(alignment: .topTrailing) {
                            if !more {
                                Image(systemName: "plus")
                                    .font(.system(size: 8, weight: .heavy))
                                    .foregroundStyle(Color.inkSecondary)
                                    .offset(x: 6, y: -3)
                            }
                        }
                        .frame(width: 38, height: 38)
                        .contentShape(.circle)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(more ? "Meno reazioni" : "Altre reazioni")
            }
            if more {
                LazyVGrid(columns: Array(repeating: GridItem(.fixed(38), spacing: 1), count: 6), spacing: 2) {
                    ForEach(MessageReactions.more, id: \.self) { emoji($0) }
                }
                .transition(.opacity.combined(with: .scale(scale: 0.9, anchor: .top)))
            }
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 4)
        .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 23))
    }

    private func emoji(_ emoji: String) -> some View {
        Button { onReact(emoji) } label: {
            Text(emoji)
                .font(.system(size: 24))
                .frame(width: 38, height: 38)
                .background { if mine.contains(emoji) { Circle().fill(Color.ink.opacity(0.16)) } }
                .contentShape(.circle)
        }
        .buttonStyle(EmojiStyle())
        .accessibilityLabel(mine.contains(emoji) ? "Togli \(emoji)" : "Reagisci con \(emoji)")
    }

    // MARK: Actions

    private var menu: some View {
        VStack(spacing: 0) {
            action("Rispondi", "arrowshape.turn.up.left", onReply)
            action("Copia", "doc.on.doc", onCopy)
            action("Seleziona testo", "text.cursor", onSelect)
        }
        .padding(.vertical, 6)
        .frame(width: 212)
        .glassEffect(.regular, in: .rect(cornerRadius: 22))
    }

    private func action(_ title: String, _ symbol: String, _ run: @escaping () -> Void) -> some View {
        Button(action: run) {
            HStack(spacing: 13) {
                Image(systemName: symbol)
                    .font(.system(size: 16, weight: .regular))
                    .frame(width: 22)
                Text(title).font(.system(size: 17))
                Spacer(minLength: 0)
            }
            .foregroundStyle(Color.ink)
            .padding(.horizontal, 18)
            .frame(height: 45)
            .contentShape(.rect)
        }
        .buttonStyle(SidebarRowStyle())
    }
}

/// An emoji swells under the finger.
private struct EmojiStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 1.32 : 1)
            .animation(.spring(response: 0.22, dampingFraction: 0.6), value: configuration.isPressed)
    }
}

/// A message's words, to select any part of.
struct SelectableTextSheet: View {
    var text: String
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            SelectableText(text: text)
                .ignoresSafeArea(edges: .bottom)
                .background(Color.canvas)
                .navigationTitle("Seleziona testo")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Fine") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }
}

private struct SelectableText: UIViewRepresentable {
    var text: String

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.isEditable = false
        view.isSelectable = true
        view.backgroundColor = .clear
        view.font = .systemFont(ofSize: 17)
        view.textContainerInset = UIEdgeInsets(top: 16, left: 16, bottom: 32, right: 16)
        view.adjustsFontForContentSizeCategory = true
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        if view.text != text { view.text = text }
    }
}
