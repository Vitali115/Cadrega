import SwiftUI

/// A new chat: an empty page and the composer, with model, effort, project and Mac controls ready.
/// Tapping anywhere on the empty canvas dismisses the keyboard cleanly. Sent, it opens.
struct NewChatScreen: View {
    var request: NewChatRequest
    @State private var model = ComposerModel(computerID: nil)
    @Environment(AppRouter.self) private var router
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            NewChatContent(model: model, request: request, autoFocus: true) { ref in
                dismiss()
                router.open(ref)
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(role: .cancel) {
                        KeyboardObserver.dismiss()
                        dismiss()
                    } label: { Image(systemName: "xmark") }
                }
            }
        }
        .presentationDragIndicator(.visible)
    }
}

/// The sheet and overview cards each own their composer, including its project and attachments.
struct NewChatContent: View {
    var model: ComposerModel
    var request: NewChatRequest?
    var autoFocus = false
    var onDiscard: (() -> Void)?
    var onCreated: (ChatRef) -> Void

    @Environment(ComputerHub.self) private var hub
    @State private var appliedRequest = false

    private var computer: Computer? {
        model.computerID.flatMap { hub.computer($0) }
            ?? request?.computerID.flatMap { hub.computer($0) }
            ?? hub.defaultComputer
    }

    var body: some View {
        centeredBody
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background {
                Color.canvas.onTapGesture { KeyboardObserver.dismiss() }
            }
            .onChange(of: computer?.id, initial: true) {
                guard let computer else { return }
                if model.computerID != computer.id { model.retarget(to: computer) }
                if let request, !appliedRequest {
                    appliedRequest = true
                    if let cwd = request.cwd { model.cwd = cwd }
                    if let text = request.text { model.text = text }
                }
            }
            .onChange(of: computer?.catalog) { if let computer { model.settle(on: computer) } }
            .onChange(of: computer?.loadout) { if let computer { model.settle(on: computer) } }
    }

    private var centeredBody: some View {
        VStack(spacing: 0) {
            Spacer(minLength: 8)

            if let computer {
                VStack(spacing: 18) {
                    VStack(spacing: 6) {
                        Text("Nuova chat")
                            .font(.system(size: 22, weight: .semibold))
                            .foregroundStyle(Color.ink)
                        HStack(spacing: 6) {
                            Image(systemName: computer.symbol).font(.system(size: 12.5))
                            Text(model.cwd.map { "\(computer.name) · \(($0 as NSString).lastPathComponent)" } ?? computer.name)
                        }
                        .font(.system(size: 14))
                        .foregroundStyle(Color.inkSecondary)
                        .lineLimit(1)
                    }
                    .frame(maxWidth: .infinity)
                    .contentShape(.rect)
                    .onTapGesture { KeyboardObserver.dismiss() }

                    ComposerBar(
                        model: model,
                        computer: computer,
                        chat: nil,
                        autoFocus: autoFocus,
                        placeholder: "Fai una domanda",
                        alwaysExpanded: true,
                        showsMacChip: true,
                        macChipIconOnly: true,
                        showsProjectChip: true,
                        alwaysShowsProjectChip: true,
                        onSent: onCreated
                    )
                }
            } else {
                ContentUnavailableView("Nessun Mac", systemImage: "macbook.and.iphone", description: Text("Collega un Mac per avviare una chat."))
                    .padding(.horizontal, 32)
            }

            if let onDiscard {
                Button(role: .destructive) {
                    KeyboardObserver.dismiss()
                    onDiscard()
                } label: {
                    Label("Elimina bozza", systemImage: "xmark.circle")
                        .font(.system(size: 13.5, weight: .medium))
                        .foregroundStyle(Color.inkSecondary)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 6)
                        .contentShape(.capsule)
                }
                .buttonStyle(.plain)
                .disabled(model.sending)
            }
            Spacer(minLength: 8)
        }
    }
}
