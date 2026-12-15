import SwiftUI

/// The effort overlay's one instance: which composer it serves, whether it is drawn, and its
/// window above the keyboard.
@MainActor
@Observable
final class EffortOverlayController {
    static let shared = EffortOverlayController()

    private(set) var state = EffortOverlayState()
    /// Drawn: what the transitions follow, in the overlay's window and in the composer's.
    private(set) var shown = false
    /// The height the keyboard holds under the overlay (frozen there while it is open); 0: it was down.
    private(set) var keyboardHeight: CGFloat = 0
    /// How far above the screen's bottom the composer rested when it opened.
    private(set) var restingInset: CGFloat = 0
    @ObservationIgnored private weak var model: ComposerModel?
    @ObservationIgnored private var closing: Task<Void, Never>?

    static let spring = Animation.spring(response: 0.42, dampingFraction: 0.82)

    func isOpen(for model: ComposerModel) -> Bool { shown && self.model === model }

    func open(model: ComposerModel, chat: Conversation?, composerFrame: CGRect, adjustable: Bool, hub: ComputerHub, router: AppRouter) {
        closing?.cancel()
        self.model = model
        let screen = OverlayPresenter.scene?.screen.bounds.height ?? composerFrame.maxY
        restingInset = max(0, screen - composerFrame.maxY)
        // The keyboard, when it is up, stays up: frosted in its place, at its height.
        keyboardHeight = KeyboardFrost.shared.freeze(fallback: restingInset - 8)
        state.open(keyboardUp: keyboardHeight > 0, adjustable: adjustable)
        OverlayPresenter.shared.present(
            EffortOverlayView(model: model, chat: chat)
                .environment(hub)
                .environment(router)
                .tint(Color.ink))
        // One turn of the run loop: the window draws empty first, then everything arrives together.
        Task { @MainActor in
            withAnimation(Self.spring) { self.shown = true }
        }
    }

    func close() {
        guard shown else { return }
        withAnimation(.spring(response: 0.36, dampingFraction: 0.88)) { shown = false }
        KeyboardFrost.shared.thaw()
        closing?.cancel()
        closing = Task {
            try? await Task.sleep(for: .milliseconds(430))
            guard !Task.isCancelled else { return }
            state.close()
            model = nil
            OverlayPresenter.shared.dismiss()
        }
    }

    func toggleModels() {
        withAnimation(Self.spring) { state.toggleModels() }
    }

    func picked() {
        withAnimation(Self.spring) { state.picked() }
    }
}

/// Over the page and the open keyboard, both blurred where they are: the Macs at the top, and
/// above the keyboard whose model this is, at what effort, and the slider. The model's name opens
/// its accounts and models in place; a touch outside gives the composer back.
struct EffortOverlayView: View {
    @Bindable var model: ComposerModel
    /// The chat it writes to; nil: a new chat.
    var chat: Conversation?

    @Environment(ComputerHub.self) private var hub
    @Environment(\.colorScheme) private var scheme
    /// The account whose models are listed ("provider/instance"); nil: the selection's own.
    @State private var account: String?
    @State private var picks = 0

    private var controller: EffortOverlayController { .shared }
    private var computer: Computer? { model.computerID.flatMap { hub.computer($0) } }

    var body: some View {
        GeometryReader { proxy in
            let shown = controller.shown
            let top = OverlayPresenter.scene?.windows.first?.safeAreaInsets.top ?? 47
            let bottom = EffortOverlayState.bottomInset(keyboardHeight: controller.keyboardHeight, restingInset: controller.restingInset)
            ZStack {
                backdrop
                    .opacity(shown ? 1 : 0)
                    .onTapGesture { controller.close() }
                    .accessibilityLabel("Chiudi")
                    .accessibilityAddTraits(.isButton)
                if shown, let computer {
                    VStack(spacing: 0) {
                        macs(computer)
                            .padding(.top, top + 4)
                            .transition(.modifier(active: Rise(progress: 0, from: -10), identity: Rise(progress: 1, from: -10)))
                        Spacer(minLength: 12)
                        panel(computer, maxModels: EffortOverlayState.modelsHeight(screenHeight: proxy.size.height, topInset: top, bottomInset: bottom))
                            .padding(.horizontal, 16)
                            .padding(.bottom, bottom)
                            .transition(.modifier(active: Morph(progress: 0), identity: Morph(progress: 1)))
                    }
                }
            }
            .frame(width: proxy.size.width, height: proxy.size.height)
        }
        .ignoresSafeArea()
        .sensoryFeedback(.selection, trigger: picks)
        .onChange(of: model.computerID) { account = nil }
        .accessibilityAction(.escape) { controller.close() }
    }

    /// The page, frosted: a heavy blur under a veil of the theme's ground. The keyboard, when it
    /// is up, wears the same in its own place (`KeyboardFrost`).
    private var backdrop: some View {
        ZStack {
            Rectangle().fill(.ultraThinMaterial)
            Color.canvas.opacity(scheme == .dark ? 0.5 : 0.56)
        }
        .contentShape(.rect)
    }

    /// A new chat: every Mac, to pick where it starts. A chat that is there: its own Mac.
    @ViewBuilder private func macs(_ computer: Computer) -> some View {
        if chat == nil {
            DevicesPill(selectedID: computer.id, onPick: { model.retarget(to: $0) }, opensManager: false)
        } else {
            HStack(spacing: 6) {
                Circle().fill(DeviceStatus(link: computer.link, reach: computer.reach).color).frame(width: 7, height: 7)
                Image(systemName: computer.symbol).font(.system(size: 13, weight: .medium))
                Text(DevicePill.shortName(computer.name)).font(.system(size: 13, weight: .semibold)).lineLimit(1)
            }
            .foregroundStyle(Color.ink)
            .padding(.horizontal, 14)
            .frame(height: 36)
            .glassEffect(.regular, in: .capsule)
            .accessibilityElement(children: .combine)
            .accessibilityLabel("Mac: \(computer.name)")
        }
    }

    @ViewBuilder private func panel(_ computer: Computer, maxModels: CGFloat) -> some View {
        let options = computer.composerOptions
        VStack(spacing: 14) {
            if controller.state.showsModels || model.selection == nil {
                models(computer, options, maxHeight: maxModels)
                    .transition(.modifier(active: Rise(progress: 0, from: 18), identity: Rise(progress: 1, from: 18)))
            }
            if let selection = model.selection {
                let scale = options.scale(for: selection)
                header(selection, options)
                if scale.isAdjustable {
                    EffortSlider(scale: scale, preset: options.preset(for: selection), index: scale.index(of: selection.effort) ?? 0) { step in
                        model.pick(effort: scale.steps[step], on: computer)
                    } onEnd: {
                        Task { await model.commitEffort(in: hub) }
                    }
                    .transition(.blurReplace)
                }
            }
        }
        .frame(maxWidth: .infinity)
    }

    /// «Opus 5.5 · Molto alto ›»: whose model, which one, the effort under the thumb in the
    /// account's colour. A touch opens the accounts and the models, in place.
    private func header(_ selection: ModelSelection, _ options: ComposerOptions) -> some View {
        let summary = options.summary(for: selection)
        return Button { controller.toggleModels() } label: {
            HStack(spacing: 7) {
                ProviderMark(provider: selection.provider, model: selection.model, size: 18)
                    .foregroundStyle(Color.ink)
                Text(summary.model)
                    .font(.system(size: 19, weight: .semibold))
                    .foregroundStyle(Color.ink)
                    .contentTransition(.opacity)
                if let effort = summary.effort {
                    Text(effort)
                        .font(.system(size: 19))
                        .foregroundStyle(options.preset(for: selection).accent(dark: scheme == .dark))
                        .contentTransition(.opacity)
                }
                Image(systemName: "chevron.right")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(Color.inkSecondary)
                    .rotationEffect(.degrees(controller.state.showsModels ? -90 : 0))
            }
            .lineLimit(1)
            .padding(.horizontal, 14)
            .frame(height: 40)
            .contentShape(.rect)
            .animation(.snappy(duration: 0.2), value: summary.model)
            .animation(.snappy(duration: 0.18), value: summary.effort)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(summary.provider.label), \(summary.model)\(summary.effort.map { ", \($0)" } ?? "")")
        .accessibilityHint(controller.state.showsModels ? "Chiude i modelli" : "Cambia account o modello")
    }

    // MARK: Accounts and models, in place

    private struct Slot: Identifiable {
        var provider: ProviderChoice
        var account: AccountChoice
        var id: String { "\(provider.provider.rawValue)/\(account.id)" }
    }

    /// Each provider's accounts in their own colours (only here do the marks wear them), and the
    /// models of the one picked.
    private func models(_ computer: Computer, _ options: ComposerOptions, maxHeight: CGFloat) -> some View {
        let slots = options.providers.flatMap { provider in provider.accounts.map { Slot(provider: provider, account: $0) } }
        let own = model.selection.map { "\($0.provider.rawValue)/\($0.instance)" }
        let current = slots.first { $0.id == (account ?? own) } ?? slots.first
        let rows = current.map { options.rows(provider: $0.provider.provider, instance: $0.account.id) }
        let list = (rows?.main ?? []) + (rows?.others ?? [])
        return VStack(spacing: 0) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(slots) { slot in chip(slot, selected: slot.id == current?.id) }
                }
                .padding(.horizontal, 14)
            }
            .padding(.vertical, 12)
            Rectangle().fill(Color.hairline).frame(height: 0.5)
            if list.isEmpty {
                Text(slots.isEmpty
                     ? (computer.catalog == nil ? "Lettura dei modelli…" : "I modelli arrivano dalle impostazioni di \(computer.name).")
                     : (current?.account.signedOut == true ? "Accedi di nuovo a \(current?.account.label ?? "") dalle impostazioni di \(computer.name)." : "Nessun modello per questo account."))
                    .font(.system(size: 14))
                    .foregroundStyle(Color.inkSecondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(16)
            } else {
                ScrollView {
                    VStack(spacing: 0) {
                        ForEach(Array(list.enumerated()), id: \.element.id) { index, descriptor in
                            if index > 0 { Rectangle().fill(Color.hairline).frame(height: 0.5).padding(.leading, 18) }
                            Button { pick(descriptor, on: computer, options) } label: {
                                row(descriptor, preset: current?.account.preset ?? ProviderPreset.native(for: descriptor.provider), options: options)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
                .frame(height: min(max(96, maxHeight - 62), CGFloat(list.count) * 51))
            }
        }
        .glassEffect(.regular, in: .rect(cornerRadius: 26))
        .clipShape(.rect(cornerRadius: 26, style: .continuous))
    }

    private func chip(_ slot: Slot, selected: Bool) -> some View {
        let colour = slot.account.preset.mark(dark: scheme == .dark)
        let single = slot.provider.accounts.count == 1
        return Button {
            picks += 1
            withAnimation(.snappy) { account = slot.id }
        } label: {
            HStack(spacing: 6) {
                ProviderMark(provider: slot.provider.provider, size: 14, preset: slot.account.preset)
                Text(single ? slot.provider.label : slot.account.label)
                    .font(.system(size: 14, weight: selected ? .semibold : .regular))
            }
            .foregroundStyle(Color.ink)
            .padding(.horizontal, 12)
            .frame(height: 34)
            .background(selected ? colour.opacity(scheme == .dark ? 0.24 : 0.14) : Color.ink.opacity(0.06), in: .capsule)
            .overlay { Capsule().stroke(selected ? colour.opacity(0.7) : .clear, lineWidth: 1) }
            .opacity(slot.account.signedOut ? 0.55 : 1)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(single ? slot.provider.label : "\(slot.provider.label), account \(slot.account.label)")
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private func isPicked(_ descriptor: ModelDescriptor, _ options: ComposerOptions) -> Bool {
        guard let selection = model.selection, selection.provider == descriptor.provider, selection.instance == descriptor.instance else { return false }
        return selection.model == descriptor.model || ComposerOptions.baseLabel(options.model(for: selection) ?? descriptor) == ComposerOptions.baseLabel(descriptor)
    }

    private func row(_ descriptor: ModelDescriptor, preset: ProviderPreset, options: ComposerOptions) -> some View {
        let picked = isPicked(descriptor, options)
        return HStack(spacing: 10) {
            Text(ComposerOptions.shortLabel(ComposerOptions.baseLabel(descriptor)))
                .font(.system(size: 17, weight: picked ? .semibold : .regular))
                .foregroundStyle(Color.ink)
                .lineLimit(1)
            if descriptor.isDefault { Text("predefinito").font(.system(size: 12)).foregroundStyle(Color.inkSecondary) }
            Spacer(minLength: 0)
            if picked {
                Image(systemName: "checkmark").font(.system(size: 14, weight: .semibold)).foregroundStyle(preset.accent(dark: scheme == .dark))
            }
        }
        .padding(.horizontal, 18)
        .frame(height: 50)
        .contentShape(.rect)
        .accessibilityAddTraits(picked ? .isSelected : [])
    }

    /// A new chat takes the model with its first message; a chat that is there is told at once.
    private func pick(_ descriptor: ModelDescriptor, on computer: Computer, _ options: ComposerOptions) {
        picks += 1
        if chat != nil {
            var next = options.resolve(ModelSelection(provider: descriptor.provider, providerInstanceID: descriptor.providerInstanceID, model: descriptor.model, effort: model.selection?.effort ?? descriptor.effort))
                ?? ModelSelection(provider: descriptor.provider, model: descriptor.model)
            next.fast = false
            Task { await model.configure(next, in: hub) }
        } else {
            withAnimation(.snappy) { model.pick(model: descriptor, on: computer) }
        }
        account = nil
        if options.scale(for: model.selection ?? ModelSelection(provider: descriptor.provider, model: descriptor.model)).isAdjustable || chat != nil {
            controller.picked()
        } else {
            controller.close()
        }
    }
}

/// The slider and its header leave towards the composer's own model line, and come from it:
/// smaller, blurred, clear.
private struct Morph: ViewModifier {
    var progress: CGFloat
    func body(content: Content) -> some View {
        content
            .scaleEffect(0.4 + 0.6 * progress, anchor: UnitPoint(x: 0.22, y: 0.92))
            .blur(radius: (1 - progress) * 14)
            .opacity(progress)
    }
}

/// Something arrives from a few points away, out of a blur.
private struct Rise: ViewModifier {
    var progress: CGFloat
    var from: CGFloat
    func body(content: Content) -> some View {
        content
            .offset(y: (1 - progress) * from)
            .scaleEffect(0.94 + 0.06 * progress)
            .blur(radius: (1 - progress) * 10)
            .opacity(progress)
    }
}
