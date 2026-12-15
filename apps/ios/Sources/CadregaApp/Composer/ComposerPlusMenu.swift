import SwiftUI

/// What + opens, in a popover above the composer: a photo taken now, photos, files; then where and
/// how the chat runs: its Mac, its project, its permission level and account. The last three
/// open in place, a level deeper, and come back.
struct ComposerPlusMenu: View {
    enum Action { case camera, photos, files, notes, saveNote, project }
    private enum Page { case root, mac, access }

    @Bindable var model: ComposerModel
    var computer: Computer
    var chat: Conversation?
    var perform: (Action) -> Void

    @Environment(ComputerHub.self) private var hub
    @State private var page: Page = .root

    private var options: ComposerOptions { computer.composerOptions }
    private var provider: ProviderID? { model.selection?.provider ?? chat?.provider }
    private var levels: [PermissionModeOption] { provider.map { options.permissionOptions($0) } ?? [] }
    private var level: String? { model.permissionMode ?? chat?.runningPermissionMode }
    private var accounts: [AccountChoice] { model.selection.flatMap { options.provider($0.provider)?.accounts } ?? [] }
    private var projectName: String {
        if let chat { return chat.projectless ? "Nessuno" : chat.projectName }
        return model.cwd.map { ($0 as NSString).lastPathComponent } ?? "Nessuno"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            switch page {
            case .root: root
            case .mac: macs
            case .access: access
            }
        }
        .padding(.vertical, 8)
        .frame(width: 286, alignment: .leading)
        .animation(.snappy(duration: 0.24), value: page)
        .sensoryFeedback(.selection, trigger: page)
    }

    // MARK: Pages

    @ViewBuilder private var root: some View {
        row("Fotocamera", symbol: "camera") { perform(.camera) }
        row("Foto", symbol: "photo") { perform(.photos) }
        row("File", symbol: "paperclip") { perform(.files) }
        row("Note", symbol: "note.text", value: hub.notes.items.isEmpty ? nil : "\(hub.notes.items.count)") { perform(.notes) }
        if !model.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !model.attachments.isEmpty {
            row("Salva nelle note", symbol: "square.and.arrow.down.on.square") { perform(.saveNote) }
        }
        Rectangle().fill(Color.hairline).frame(height: 1).padding(.horizontal, 18).padding(.vertical, 6)
        if chat == nil, hub.computers.count > 1 {
            row("Mac", symbol: computer.symbol, value: computer.name, chevron: true) { page = .mac }
        } else {
            row("Mac", symbol: computer.symbol, value: computer.name)
        }
        if chat == nil {
            row("Progetto", symbol: "folder", value: projectName, chevron: true) { perform(.project) }
        } else {
            row("Progetto", symbol: "folder", value: projectName)
        }
        if provider != nil {
            row("Permessi & Account", symbol: "lock.shield", value: accounts.count > 1 ? nil : levelLabel, chevron: true) { page = .access }
        }
    }

    @ViewBuilder private var macs: some View {
        back("Mac")
        ForEach(hub.computers) { other in
            row(other.name, symbol: other.symbol, value: other.isOnline ? nil : "non collegato", checked: other.id == computer.id) {
                model.retarget(to: other)
                page = .root
            }
        }
    }

    @ViewBuilder private var access: some View {
        back("Permessi & Account")
        if chat == nil {
            row("Predefinito di \(computer.name)", symbol: computer.symbol, checked: model.permissionMode == nil) { model.permissionMode = nil }
        }
        ForEach(levels) { option in
            row(option.label, symbol: option.id == "fullAccess" ? "lock.open" : "lock.shield", detail: option.description, checked: level == option.id) {
                if chat != nil { Task { await model.configurePermission(option.id, in: hub) } } else { model.permissionMode = option.id }
            }
        }
        if accounts.count > 1, let selection = model.selection {
            Rectangle().fill(Color.hairline).frame(height: 1).padding(.horizontal, 18).padding(.vertical, 6)
            ForEach(accounts) { account in
                row(account.label, symbol: "person.crop.circle", detail: account.detail, checked: account.id == selection.instance) { pick(account, from: selection) }
            }
        }
    }

    private var levelLabel: String? { level.flatMap { id in levels.first { $0.id == id }?.label } }

    private func pick(_ account: AccountChoice, from selection: ModelSelection) {
        guard chat != nil else {
            model.pick(provider: selection.provider, instance: account.id, on: computer)
            return
        }
        let models = options.models(provider: selection.provider, instance: account.id)
        guard let pick = models.first(where: { $0.model == selection.model }) ?? models.first else { return }
        var next = selection
        next.providerInstanceID = pick.providerInstanceID
        next.model = pick.model
        Task { await model.configure(next, in: hub) }
    }

    // MARK: Rows

    private func back(_ title: String) -> some View {
        Button { page = .root } label: {
            HStack(spacing: 8) {
                Image(systemName: "chevron.left").font(.system(size: 13, weight: .semibold))
                Text(title).font(.system(size: 13, weight: .semibold))
                Spacer(minLength: 0)
            }
            .foregroundStyle(Color.inkSecondary)
            .padding(.horizontal, 20)
            .frame(height: 36)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Indietro")
    }

    private func row(_ title: String, symbol: String, value: String? = nil, detail: String? = nil, chevron: Bool = false, checked: Bool = false, action: (() -> Void)? = nil) -> some View {
        Button { action?() } label: {
            HStack(spacing: 14) {
                Image(systemName: symbol)
                    .font(.system(size: 15, weight: .regular))
                    .foregroundStyle(Color.ink)
                    .frame(width: 34, height: 34)
                    .background(Color.ink.opacity(0.07), in: .circle)
                VStack(alignment: .leading, spacing: 1) {
                    Text(title)
                        .font(.system(size: 17, weight: checked ? .semibold : .regular))
                        .foregroundStyle(Color.ink)
                        .lineLimit(1)
                    if let detail, !detail.isEmpty {
                        Text(detail)
                            .font(.system(size: 12))
                            .foregroundStyle(Color.inkSecondary)
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)
                    }
                }
                Spacer(minLength: 6)
                if let value {
                    Text(value)
                        .font(.system(size: 14))
                        .foregroundStyle(Color.inkSecondary)
                        .lineLimit(1)
                        .frame(maxWidth: 112, alignment: .trailing)
                }
                if checked {
                    Image(systemName: "checkmark").font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.ink)
                } else if chevron {
                    Image(systemName: "chevron.right").font(.system(size: 11, weight: .semibold)).foregroundStyle(Color.inkTertiary)
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 7)
            .frame(minHeight: 50)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(action == nil)
        .accessibilityLabel(value.map { "\(title): \($0)" } ?? title)
    }
}
