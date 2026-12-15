import SwiftUI

/// Pairing with a Mac, step by step: the ten-character code its Cadrega shows, the four words both
/// ends then show, and the Mac saved in the Keychain with its bridge already open, so its chats,
/// Bots and artifacts arrive at once. The relay is Cadrega's own unless the person writes another
/// under «Relay e dispositivo», so the code alone is enough.
struct PairingFlowView: View {
    /// Called when the person leaves the wizard after a pairing completed.
    var finished: () -> Void
    @Environment(ComputerHub.self) private var hub
    @Environment(\.dismiss) private var dismiss
    @State private var model: PairingModel?
    @State private var advanced = false
    @FocusState private var focus: Field?

    enum Field { case code, relay, name }

    /// The bridge is at work or the words are shown: the way back is the wizard's own Annulla.
    private var underWay: Bool {
        guard let phase = model?.phase else { return false }
        if case .words = phase { return true }
        return phase.isBusy
    }

    var body: some View {
        ScrollView {
            if let model {
                VStack(spacing: 22) {
                    PairingSteps(phase: model.phase)
                    switch model.phase {
                    case .entry: entry(model)
                    case .connecting: waiting("In collegamento al Mac…", "Raggiungo il Mac attraverso il relay con il codice che hai scritto.", model)
                    case .words(let words): self.words(words, model)
                    case .waitingPeer: waiting("In attesa della conferma sul Mac…", "Conferma le stesse parole anche sul Mac.", model)
                    case .saving: waiting("Salvataggio nel Portachiavi…", "Il Mac ha accettato questo iPhone.", model)
                    case .completed(let name): completed(name)
                    case .failed(let why): failed(why, model)
                    }
                }
                .padding(.horizontal, 18)
                .padding(.top, 8)
                .padding(.bottom, 32)
                .animation(.snappy, value: model.phase)
                .sensoryFeedback(trigger: model.phase) { _, phase in
                    switch phase {
                    case .words: .impact(weight: .medium)
                    case .completed: .success
                    case .failed: .error
                    default: nil
                    }
                }
            }
        }
        .background(Color.canvas)
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle("Abbina un Mac")
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(underWay)
        .onAppear {
            guard model == nil else { return }
            let made = hub.pairingModel(deviceName: UIDevice.current.name)
            model = made
            advanced = made.relayOrigin == nil
            focus = .code
        }
        .onDisappear {
            if let model, !model.phase.isTerminal, model.phase != .entry { model.cancel() }
        }
    }

    // MARK: 1. The code

    private func entry(_ model: PairingModel) -> some View {
        @Bindable var model = model
        return VStack(spacing: 18) {
            VStack(spacing: 6) {
                Text("Scrivi il codice del Mac")
                    .font(.title2.bold())
                Text("Sul Mac apri Cadrega › Impostazioni › Computer e scegli di collegare un dispositivo: mostra un codice di dieci caratteri.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            CodeTiles(code: model.code, focused: focus == .code)
                .contentShape(.rect)
                .onTapGesture { focus = .code }
                .background {
                    // The field that takes the typing: the tiles show what it holds.
                    TextField("Codice", text: Binding(get: { model.code }, set: { model.setCode($0) }))
                        .focused($focus, equals: .code)
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                        .keyboardType(.asciiCapable)
                        .textContentType(.oneTimeCode)
                        .submitLabel(.go)
                        .onSubmit { if model.canStart { start(model) } }
                        .opacity(0.02)
                        .accessibilityLabel("Codice di abbinamento")
                        .accessibilityValue(model.code)
                }
            HStack(spacing: 10) {
                PasteButton(payloadType: String.self) { strings in
                    guard let text = strings.first else { return }
                    if model.paste(text) {
                        if model.relayOrigin == nil { advanced = true }
                    } else {
                        model.setCode(text)
                    }
                }
                .labelStyle(.titleAndIcon)
                .buttonBorderShape(.capsule)
                if !model.code.isEmpty {
                    Button { model.setCode("") } label: { Label("Cancella", systemImage: "xmark.circle") }
                        .buttonStyle(.glass)
                }
            }
            advancedSection(model)
            if let error = model.entryError {
                Label(error, systemImage: "exclamationmark.triangle.fill").font(.footnote).foregroundStyle(.red)
            }
            Button { start(model) } label: {
                Text("Collega")
                    .font(.body.weight(.semibold))
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 5)
            }
            .buttonStyle(.glassProminent)
            .disabled(!model.canStart)
            if hub.bridge == nil, ProcessInfo.processInfo.environment["CADREGA_DEMO_PAIRING"] != "1" {
                Label(hub.bridgeError.map { "Cadrega Connect non è pronto: \($0)" } ?? "Cadrega Connect si sta avviando…", systemImage: "hourglass")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
    }

    private func advancedSection(_ model: PairingModel) -> some View {
        @Bindable var model = model
        return VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(.snappy) { advanced.toggle() }
            } label: {
                HStack {
                    Label("Relay e dispositivo", systemImage: "network").font(.subheadline.weight(.medium))
                    Spacer()
                    if !advanced, let relay = model.relayOrigin {
                        Text(relay.replacingOccurrences(of: "wss://", with: "")).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                    }
                    Image(systemName: "chevron.down").font(.caption.weight(.bold)).foregroundStyle(.tertiary).rotationEffect(.degrees(advanced ? 180 : 0))
                }
                .padding(14)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            if advanced {
                VStack(alignment: .leading, spacing: 12) {
                    labelled("Relay", badge: model.usesDefaultRelay ? "Sessione Connect cifrata da dispositivo a dispositivo" : nil, note: relayNote(model)) {
                        // One tap back to Cadrega's own relay, once another (or nothing) is written.
                        if !model.usesDefaultRelay {
                            Button {
                                withAnimation(.snappy) { model.restoreDefaultRelay() }
                            } label: {
                                Label("Ripristina predefinito", systemImage: "arrow.uturn.backward")
                                    .font(.caption.weight(.semibold))
                                    .padding(.vertical, 4)
                                    .contentShape(.rect)
                            }
                            .buttonStyle(.borderless)
                            .transition(.opacity)
                        }
                    } field: {
                        TextField(RelayAddress.defaultOrigin, text: $model.relay)
                            .keyboardType(.URL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .focused($focus, equals: .relay)
                            .font(.system(.footnote, design: .monospaced))
                    }
                    labelled("Nome di questo dispositivo", note: "Il Mac lo mostra tra chi può entrare.") {
                        TextField("iPhone", text: $model.deviceName)
                            .focused($focus, equals: .name)
                            .autocorrectionDisabled()
                    }
                }
                .padding(.horizontal, 14)
                .padding(.bottom, 14)
                .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
        .background(Color.tile, in: .rect(cornerRadius: 18))
    }

    /// What stands under the relay's field: how to change Cadrega's own, what a custom one is, or
    /// why what is written is not a relay.
    private func relayNote(_ model: PairingModel) -> String {
        if model.usesDefaultRelay { return "Per usare un tuo relay, scrivi qui la sua origine (wss://…)." }
        if model.relayOrigin != nil { return "Relay personalizzato: deve essere lo stesso che il Mac usa per Connect, mostrato accanto al codice." }
        if model.relay.isEmpty { return "Scrivi l'origine del relay che il Mac usa per Connect (wss://…), o ripristina quello di Cadrega." }
        return "Serve la sola origine, per esempio \(RelayAddress.defaultOrigin)."
    }

    /// A field with its title, what stands beside the title (`accessory`), a line that vouches for
    /// what the field holds (`badge`), and a note under it.
    private func labelled<Accessory: View, Field: View>(_ title: String, badge: String? = nil, note: String, @ViewBuilder accessory: () -> Accessory = { EmptyView() }, @ViewBuilder field: () -> Field) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline) {
                Text(title).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                Spacer(minLength: 8)
                accessory()
            }
            field()
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .background(.quaternary.opacity(0.45), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            if let badge {
                Label(badge, systemImage: "lock.shield.fill")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.green)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 2)
            }
            Text(note).font(.caption2).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func start(_ model: PairingModel) {
        focus = nil
        model.start()
    }

    // MARK: 2. Connecting, waiting, saving

    private func waiting(_ title: String, _ detail: String, _ model: PairingModel) -> some View {
        VStack(spacing: 16) {
            ProgressView()
                .controlSize(.large)
                .frame(width: 96, height: 96)
                .glassEffect(.regular, in: .circle)
            Text(title).font(.title3.bold()).multilineTextAlignment(.center)
            Text(detail).font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
            Button("Annulla", role: .cancel) { model.cancel() }
                .buttonStyle(.glass)
                .padding(.top, 6)
        }
        .padding(.top, 24)
        .frame(maxWidth: .infinity)
    }

    // MARK: 3. The four words

    private func words(_ words: [String], _ model: PairingModel) -> some View {
        VStack(spacing: 18) {
            VStack(spacing: 6) {
                Text("Confronta le parole")
                    .font(.title2.bold())
                Text("Conferma che le parole coincidano sul Mac")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }
            GlassEffectContainer(spacing: 12) {
                LazyVGrid(columns: [GridItem(.flexible(), spacing: 12), GridItem(.flexible(), spacing: 12)], spacing: 12) {
                    ForEach(Array(words.enumerated()), id: \.offset) { index, word in
                        VStack(spacing: 4) {
                            Text("\(index + 1)")
                                .font(.caption2.weight(.bold).monospacedDigit())
                                .foregroundStyle(.secondary)
                            Text(word)
                                .font(.system(.title2, design: .rounded).weight(.bold))
                                .lineLimit(1)
                                .minimumScaleFactor(0.6)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 18)
                        .glassEffect(.regular.tint(.accentColor.opacity(0.14)), in: .rect(cornerRadius: 22))
                    }
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel("Parole: \(words.joined(separator: ", "))")
            Text("Se anche una sola è diversa, qualcun altro si è messo in mezzo: annulla e chiedi un nuovo codice.")
                .font(.caption)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            if model.answered {
                ProgressView().padding(.top, 4)
            } else {
                VStack(spacing: 10) {
                    Button { model.confirm(true) } label: {
                        Label("Conferma", systemImage: "checkmark")
                            .font(.body.weight(.semibold))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 5)
                    }
                    .buttonStyle(.glassProminent)
                    Button(role: .destructive) { model.confirm(false) } label: {
                        Text("Annulla").frame(maxWidth: .infinity).padding(.vertical, 5)
                    }
                    .buttonStyle(.glass)
                }
            }
        }
    }

    // MARK: 4. Done, or not

    private func completed(_ name: String) -> some View {
        VStack(spacing: 16) {
            Image(systemName: "checkmark.seal.fill")
                .font(.system(size: 64))
                .foregroundStyle(.green)
                .symbolEffect(.bounce, value: name)
                .frame(width: 120, height: 120)
                .glassEffect(.regular.tint(.green.opacity(0.18)), in: .circle)
            Text("\(name) è abbinato").font(.title2.bold()).multilineTextAlignment(.center)
            Text("Le sue chat, i progetti, i Bot e gli artefatti stanno arrivando. Da qui in poi si collega da solo, in rete locale quando sei a casa e dal relay quando sei fuori.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            Button {
                finished()
            } label: {
                Text("Fatto").font(.body.weight(.semibold)).frame(maxWidth: .infinity).padding(.vertical, 5)
            }
            .buttonStyle(.glassProminent)
            .padding(.top, 6)
        }
        .padding(.top, 16)
    }

    private func failed(_ why: String, _ model: PairingModel) -> some View {
        VStack(spacing: 16) {
            Image(systemName: "xmark.octagon.fill")
                .font(.system(size: 56))
                .foregroundStyle(.red)
                .frame(width: 112, height: 112)
                .glassEffect(.regular.tint(.red.opacity(0.16)), in: .circle)
            Text("Abbinamento non riuscito").font(.title3.bold())
            Text(why)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            Button {
                model.retry()
                focus = .code
            } label: {
                Text("Riprova").font(.body.weight(.semibold)).frame(maxWidth: .infinity).padding(.vertical, 5)
            }
            .buttonStyle(.glassProminent)
            .padding(.top, 6)
        }
        .padding(.top, 16)
    }
}

/// Where the wizard is: the code, the words, done.
struct PairingSteps: View {
    var phase: PairingPhase

    private var step: Int {
        switch phase {
        case .entry, .connecting: 0
        case .words, .waitingPeer, .saving: 1
        case .completed: 2
        case .failed: -1
        }
    }

    var body: some View {
        HStack(spacing: 6) {
            ForEach(Array(["Codice", "Parole", "Fatto"].enumerated()), id: \.offset) { index, title in
                HStack(spacing: 5) {
                    Image(systemName: index < step || step == 2 ? "checkmark.circle.fill" : index == step ? "\(index + 1).circle.fill" : "\(index + 1).circle")
                        .foregroundStyle(index <= step ? Color.accentColor : .secondary)
                    Text(title)
                        .font(.caption.weight(index == step ? .semibold : .regular))
                        .foregroundStyle(index == step ? .primary : .secondary)
                }
                if index < 2 {
                    Rectangle().fill(index < step ? Color.accentColor.opacity(0.6) : Color.secondary.opacity(0.25)).frame(height: 1.5).frame(maxWidth: 34)
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
        .glassEffect(.regular, in: .capsule)
        .opacity(step < 0 ? 0.5 : 1)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Passo \(max(step, 0) + 1) di 3")
    }
}

/// The code as ten glass tiles, five and five.
struct CodeTiles: View {
    /// As shown: `ABCDE-FGHJK`.
    var code: String
    var focused: Bool

    var body: some View {
        let characters = Array(PairingCode.normalize(code))
        GlassEffectContainer(spacing: 5) {
            HStack(spacing: 5) {
                ForEach(0..<PairingCode.length, id: \.self) { index in
                    if index == 5 {
                        Capsule().fill(.secondary.opacity(0.5)).frame(width: 9, height: 2.5)
                    }
                    Text(index < characters.count ? String(characters[index]) : " ")
                        .font(.system(.title3, design: .monospaced).weight(.semibold))
                        .frame(maxWidth: .infinity)
                        .frame(height: 46)
                        .glassEffect(focused && index == min(characters.count, PairingCode.length - 1) ? .regular.tint(.accentColor.opacity(0.35)) : .regular, in: .rect(cornerRadius: 11))
                        .contentTransition(.numericText())
                }
            }
        }
        .animation(.snappy(duration: 0.18), value: code)
        .accessibilityHidden(true)
    }
}
