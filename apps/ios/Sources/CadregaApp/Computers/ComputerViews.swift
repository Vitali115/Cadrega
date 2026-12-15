import SwiftUI

/// The Macs' states in a glass capsule, top right on every tab: a dot each. Opens the Computer manager.
struct ComputerPill: View {
    @Environment(ComputerHub.self) private var hub
    @Environment(AppRouter.self) private var router

    var body: some View {
        Button { router.showingComputers = true } label: {
            HStack(spacing: 6) {
                Image(systemName: hub.computers.count > 1 ? "macbook.and.iphone" : (hub.computers.first?.symbol ?? "macbook"))
                    .font(.footnote)
                if hub.computers.isEmpty {
                    Text("Collega").font(.footnote.weight(.medium))
                } else {
                    HStack(spacing: 3) {
                        ForEach(hub.computers.prefix(4)) { LinkDot(link: $0.link, reach: $0.reach) }
                    }
                }
            }
            .padding(.horizontal, 4)
        }
        .accessibilityLabel("Computer: \(hub.online.count) collegati su \(hub.computers.count)")
    }
}

extension ComputerReach {
    var color: Color {
        switch self {
        case .lan, .connected: .green
        case .relay: Color(red: 0.25, green: 0.62, blue: 0.95)
        case .local: .indigo
        case .connecting: .amber
        case .offline: .gray
        case .invalidKey: .red
        }
    }
}

/// A Computer's reach as a pill: «LAN diretta», «Relay», «Connessione…», «Offline», «Chiave non valida».
struct ReachPill: View {
    var reach: ComputerReach
    var body: some View {
        StatusPill(text: reach.label, color: reach.color, symbol: reach == .connecting ? nil : reach.symbol, spinning: reach == .connecting)
    }
}

/// Every Mac this iPhone works with, and how to add one. Each paired Mac has its card: how it is
/// reached and how fast, its core's version, whether new chats start on it, and its actions
/// (reconnect, the screen, forget). With no Mac yet it opens on how to pair the first one.
struct ComputerManagerSheet: View {
    @Environment(ComputerHub.self) private var hub
    @Environment(AppRouter.self) private var router
    @Environment(\.dismiss) private var dismiss
    @State private var path: [Route] = []
    @State private var screen: ScreenTarget?
    @State private var forgetting: Computer?
    @State private var directOpen = false
    @State private var changed = 0
    @State private var revocationWarning: String?

    enum Route: Hashable { case pair }

    struct ScreenTarget: Identifiable {
        let id: String
    }

    var body: some View {
        NavigationStack(path: $path) {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if router.notificationUnavailable {
                        Label("Questo avviso non è più disponibile. Scegli un Computer.", systemImage: "bell.slash")
                            .font(.subheadline)
                    }
                    if hub.computers.isEmpty {
                        welcome
                    } else {
                        Text("Computer collegati")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 4)
                        ForEach(hub.computers) { computer in
                            ComputerCard(computer: computer, openScreen: { screen = ScreenTarget(id: computer.id) }, forget: { forgetting = computer })
                        }
                    }
                    add
                    identity
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 32)
                .animation(.snappy, value: hub.computers.map(\.id))
            }
            .background(Color.canvas)
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle("Computer")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Fine") { dismiss() } }
            }
            .navigationDestination(for: Route.self) { _ in
                PairingFlowView { path.removeAll() }
            }
            .sheet(item: $screen) { target in
                if let computer = hub.computer(target.id) { ScreenSharingSheet(computer: computer) }
            }
            .confirmationDialog("Dimenticare \(forgetting?.name ?? "questo Computer")?", isPresented: Binding(get: { forgetting != nil }, set: { if !$0 { forgetting = nil } }), titleVisibility: .visible, presenting: forgetting) { computer in
                Button("Dimentica Computer", role: .destructive) {
                    Task {
                        await hub.remove(computer)
                        if computer.kind == .paired {
                            revocationWarning = NotificationCoordinator.shared.messages[computer.id]
                        }
                        router.forget(computer.id)
                        changed += 1
                    }
                }
                Button("Annulla", role: .cancel) {}
            } message: { computer in
                Text(computer.kind == .paired
                    ? "Le sue credenziali di Connect vengono tolte dal Portachiavi di questo iPhone. Per collegarlo di nuovo servirà un nuovo codice dal Mac."
                    : "Viene tolto da questo iPhone. Le chat restano sul Mac.")
            }
            .alert("Notifiche del Mac", isPresented: Binding(get: { revocationWarning != nil },
                                                            set: { if !$0 { revocationWarning = nil } })) {
                Button("OK", role: .cancel) {}
            } message: { Text(revocationWarning ?? "") }
            .sensoryFeedback(.success, trigger: changed)
        }
        .presentationDragIndicator(.visible)
    }

    // MARK: First launch

    private var welcome: some View {
        VStack(spacing: 14) {
            Image(systemName: "macbook.and.iphone")
                .font(.system(size: 54, weight: .light))
                .foregroundStyle(.tint)
                .symbolEffect(.pulse, options: .repeating.speed(0.5))
                .padding(.top, 8)
            Text("Collega i tuoi Mac")
                .font(.title2.bold())
            Text("Cadrega su iPhone lavora con il Cadrega dei tuoi Mac: le chat, i Bot, le pagine e i canvas restano lì, e da qui li vedi e li guidi. Abbina il MacBook Pro, il Mac mini o entrambi.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            Button { path.append(.pair) } label: {
                Label("Abbina un Mac", systemImage: "link.badge.plus")
                    .font(.body.weight(.semibold))
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 5)
            }
            .buttonStyle(.glassProminent)
            .padding(.top, 4)
        }
        .padding(20)
        .frame(maxWidth: .infinity)
    }

    // MARK: Add

    private var add: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(hub.computers.isEmpty ? "Altri modi" : "Aggiungi")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(.secondary)
                .padding(.horizontal, 4)
            VStack(spacing: 0) {
                if !hub.computers.isEmpty {
                    Button { path.append(.pair) } label: {
                        addRow("Abbina un Mac", "Con il codice di Cadrega Connect e quattro parole da confrontare", "link.badge.plus", chevron: true)
                    }
                    .buttonStyle(.plain)
                    Divider().padding(.leading, 54)
                }
                Button {
                    withAnimation(.snappy) { directOpen.toggle() }
                } label: {
                    addRow("Connessione diretta locale (Sviluppo / LAN)", "Un core raggiunto al suo indirizzo, per il Simulatore", "terminal", chevron: false, open: directOpen)
                }
                .buttonStyle(.plain)
                if directOpen {
                    DirectCoreForm { withAnimation(.snappy) { directOpen = false } }
                        .padding(.horizontal, 14)
                        .padding(.bottom, 14)
                        .transition(.opacity.combined(with: .move(edge: .top)))
                }
                if !hub.computers.contains(where: { $0.kind == .preview }) {
                    Divider().padding(.leading, 54)
                    Button {
                        withAnimation(.snappy) { hub.loadDemo() }
                        changed += 1
                    } label: {
                        addRow("Mac di esempio", "Due Mac finti con chat, Bot e artefatti, per provare l'app", "sparkles.rectangle.stack", chevron: false)
                    }
                    .buttonStyle(.plain)
                }
            }
            .background(Color.tile, in: .rect(cornerRadius: 18))
        }
    }

    private func addRow(_ title: String, _ detail: String, _ symbol: String, chevron: Bool, open: Bool? = nil) -> some View {
        HStack(spacing: 12) {
            Image(systemName: symbol)
                .font(.body.weight(.medium))
                .foregroundStyle(.tint)
                .frame(width: 28)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.body.weight(.medium)).multilineTextAlignment(.leading)
                Text(detail).font(.caption).foregroundStyle(.secondary).multilineTextAlignment(.leading)
            }
            Spacer(minLength: 6)
            if chevron {
                Image(systemName: "chevron.right").font(.caption.weight(.bold)).foregroundStyle(.tertiary)
            } else if let open {
                Image(systemName: "chevron.down").font(.caption.weight(.bold)).foregroundStyle(.tertiary).rotationEffect(.degrees(open ? 180 : 0))
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .contentShape(.rect)
    }

    // MARK: This iPhone

    @ViewBuilder private var identity: some View {
        if let fingerprint = hub.fingerprint {
            VStack(alignment: .leading, spacing: 4) {
                Label("Questo iPhone in Cadrega Connect", systemImage: "iphone")
                    .font(.caption.weight(.semibold))
                Text(String(fingerprint.prefix(24)) + "…")
                    .font(.caption2.monospaced())
                    .textSelection(.enabled)
                Text("La sua chiave resta nel Portachiavi di questo dispositivo. I Mac la riconoscono dopo l'abbinamento.")
                    .font(.caption2)
            }
            .foregroundStyle(.secondary)
            .padding(.horizontal, 4)
        } else if let error = hub.bridgeError {
            Label("Cadrega Connect non è pronto: \(error)", systemImage: "exclamationmark.triangle")
                .font(.caption)
                .foregroundStyle(.orange)
                .padding(.horizontal, 4)
        }
    }
}

/// A Computer's card in the manager.
struct ComputerCard: View {
    var computer: Computer
    var openScreen: () -> Void
    var forget: () -> Void
    @Environment(ComputerHub.self) private var hub
    @State private var reconnecting = false
    @State private var tapped = 0

    private var isDefault: Bool { hub.defaultComputer?.id == computer.id }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: computer.symbol)
                    .font(.title2)
                    .frame(width: 50, height: 50)
                    .glassEffect(.regular.tint(computer.reach.color.opacity(0.18)), in: .circle)
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 6) {
                        Text(computer.name).font(.headline).lineLimit(1)
                        if isDefault { Image(systemName: "star.fill").font(.caption2).foregroundStyle(.yellow).accessibilityLabel("Predefinito") }
                    }
                    ReachPill(reach: computer.reach)
                    facts
                }
                Spacer(minLength: 0)
                if computer.loading { ProgressView().controlSize(.small) }
            }
            if let why = computer.reachDetail {
                Label(why, systemImage: "info.circle")
                    .font(.caption)
                    .foregroundStyle(computer.reach == .invalidKey ? .red : .secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Divider()
            // The default is always some Mac: the one picked, else the first online.
            Toggle(isOn: Binding(get: { isDefault }, set: { on in
                hub.preferredComputerID = on ? computer.id : (hub.preferredComputerID == computer.id ? nil : hub.preferredComputerID)
                tapped += 1
            })) {
                Text("Computer predefinito per nuove chat").font(.subheadline)
            }
            .tint(.accentColor)
            if computer.kind == .paired {
                Divider()
                MobileNotificationsView(computer: computer)
            }
            actions
        }
        .padding(16)
        .background(Color.tile, in: .rect(cornerRadius: 20))
        .sensoryFeedback(.selection, trigger: tapped)
        .accessibilityElement(children: .contain)
    }

    private var facts: some View {
        VStack(alignment: .leading, spacing: 2) {
            let line = [computer.latencyMS.map { "\($0) ms" }, computer.coreVersion, computer.kind == .preview ? "Dati di esempio" : nil].compactMap { $0 }
            if !line.isEmpty {
                Text(line.joined(separator: " · "))
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(.secondary)
            }
            if computer.hasData {
                let bots = computer.bots.count
                let chats = computer.conversations.filter { !$0.isBotLike && !$0.isHiddenStarted }.count
                let waiting = computer.approvals.count
                Text(["\(chats) chat", bots > 0 ? "\(bots) Bot" : nil, waiting > 0 ? "\(waiting) in attesa di te" : nil].compactMap { $0 }.joined(separator: " · "))
                    .font(.caption)
                    .foregroundStyle(waiting > 0 ? Color.amber : .secondary)
            }
        }
    }

    private var actions: some View {
        GlassEffectContainer(spacing: 8) {
            HStack(spacing: 8) {
                Button {
                    reconnecting = true
                    tapped += 1
                    Task {
                        await hub.reconnect(computer)
                        try? await Task.sleep(for: .milliseconds(700))
                        reconnecting = false
                    }
                } label: {
                    action("Riconnetti", "arrow.clockwise", spinning: reconnecting)
                }
                .buttonStyle(.plain)
                .glassEffect(.regular.interactive(), in: .capsule)
                .disabled(reconnecting)

                Button {
                    tapped += 1
                    openScreen()
                } label: {
                    action("Schermo", "rectangle.inset.filled.and.cursorarrow")
                }
                .buttonStyle(.plain)
                .glassEffect(.regular.interactive(), in: .capsule)

                Spacer(minLength: 0)

                Menu {
                    Button {
                        hub.preferredComputerID = computer.id
                        tapped += 1
                    } label: { Label("Imposta predefinito", systemImage: "star") }
                        .disabled(isDefault)
                    Button { computer.refresh() } label: { Label("Aggiorna le chat", systemImage: "arrow.triangle.2.circlepath") }
                    Divider()
                    Button(role: .destructive, action: forget) { Label("Dimentica Computer…", systemImage: "trash") }
                } label: {
                    Image(systemName: "ellipsis")
                        .font(.footnote.weight(.bold))
                        .frame(width: 38, height: 34)
                }
                .glassEffect(.regular.interactive(), in: .capsule)
                .accessibilityLabel("Altre azioni per \(computer.name)")
            }
        }
    }

    private func action(_ title: String, _ symbol: String, spinning: Bool = false) -> some View {
        HStack(spacing: 6) {
            if spinning { ProgressView().controlSize(.mini) } else { Image(systemName: symbol).font(.footnote.weight(.semibold)) }
            Text(title).font(.footnote.weight(.semibold))
        }
        .padding(.horizontal, 12)
        .frame(height: 34)
        .contentShape(.capsule)
    }
}

/// A core reached at its own address: its URL, its bearer token and a name. The Simulator shares
/// the Mac's loopback, so a core running on the same Mac is reached as it is.
struct DirectCoreForm: View {
    var done: () -> Void
    @Environment(ComputerHub.self) private var hub
    @State private var url = "http://127.0.0.1:"
    @State private var token = ""
    @State private var name = "Questo Mac"
    @State private var error: String?
    @FocusState private var focused: Bool

    private var ready: Bool { CoreEndpoint.parse("\(url.trimmingCharacters(in: .whitespaces))/#\(token.trimmingCharacters(in: .whitespaces))") != nil }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            field("URL", text: $url, prompt: "http://127.0.0.1:porta", mono: true).keyboardType(.URL)
            field("Bearer token", text: $token, prompt: "Il token dopo # nella riga del core", mono: true, secure: true)
            field("Nome", text: $name, prompt: "Questo Mac", mono: false)
            HStack(spacing: 10) {
                PasteButton(payloadType: String.self) { strings in
                    guard let line = strings.first, let endpoint = CoreEndpoint.parse(line) else {
                        error = "Negli appunti non c'è la riga «Cadrega 3: http://127.0.0.1:…/#…»."
                        return
                    }
                    url = endpoint.baseURL.absoluteString
                    token = endpoint.token
                    error = nil
                }
                .labelStyle(.titleAndIcon)
                .buttonBorderShape(.capsule)
                Spacer()
                Button("Aggiungi") {
                    do {
                        try hub.addDirect(url: url, token: token, name: name.trimmingCharacters(in: .whitespaces))
                        focused = false
                        done()
                    } catch {
                        self.error = error.localizedDescription
                    }
                }
                .buttonStyle(.glassProminent)
                .disabled(!ready)
            }
            if let error { Text(error).font(.caption).foregroundStyle(.red) }
            Text("Incolla la riga che il core stampa all'avvio («Cadrega 3: http://127.0.0.1:…/#…») o scrivi le due parti. Il core ascolta solo sul proprio Mac: da un iPhone vero si passa dall'abbinamento.")
                .font(.caption2)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func field(_ title: String, text: Binding<String>, prompt: String, mono: Bool, secure: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(title).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
            Group {
                if secure { SecureField(prompt, text: text) } else { TextField(prompt, text: text) }
            }
                .font(mono ? .system(.footnote, design: .monospaced) : .body)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .focused($focused)
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
                .background(.quaternary.opacity(0.45), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
    }
}
