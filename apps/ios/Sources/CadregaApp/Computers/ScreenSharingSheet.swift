import SwiftUI

/// The screen of a paired Mac, as far as this phase goes: a check that the road to it is there.
/// It opens the Connect tunnel to that Mac's Screen Sharing, reads the service's first word, and
/// closes the tunnel again; then it says exactly what it found and what to do. No picture of the
/// screen is shown: the touch canvas that speaks RFB over this tunnel comes with phase 2.
struct ScreenSharingSheet: View {
    var computer: Computer
    @Environment(ComputerHub.self) private var hub
    @Environment(\.dismiss) private var dismiss
    @State private var readiness: ScreenReadiness?
    @State private var checking = false
    @State private var coolingDown = false
    @State private var checks = 0

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    header
                    status
                    steps
                    phaseTwo
                }
                .padding(.horizontal, 18)
                .padding(.top, 6)
                .padding(.bottom, 28)
            }
            .background(Color.canvas)
            .navigationTitle("Schermo condiviso")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Fine") { dismiss() } }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                Button(action: check) {
                    HStack(spacing: 8) {
                        if checking { ProgressView().tint(Color.onInkFill) } else { Image(systemName: "arrow.clockwise") }
                        Text(checking ? "Verifica in corso…" : readiness == nil ? "Verifica ora" : "Verifica di nuovo")
                    }
                    .foregroundStyle(Color.onInkFill)
                    .font(.body.weight(.semibold))
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 5)
                }
                .buttonStyle(.glassProminent)
                .tint(Color.inkFill)
                .disabled(checking || coolingDown)
                .padding(.horizontal, 18)
                .padding(.vertical, 8)
                .background(Color.canvas)
            }
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .task { if readiness == nil { check() } }
        .sensoryFeedback(trigger: checks) { _, _ in
            guard let readiness else { return nil }
            return readiness.isReady ? .success : .warning
        }
    }

    /// One check: the tunnel opened, the greeting read, the tunnel closed. The Mac leaves a few
    /// seconds between two openings, so the button rests for as long.
    private func check() {
        guard !checking else { return }
        checking = true
        Task {
            let found = await hub.checkScreen(of: computer)
            withAnimation(.snappy) { readiness = found }
            checking = false
            checks += 1
            coolingDown = true
            try? await Task.sleep(for: .seconds(4))
            coolingDown = false
        }
    }

    private var header: some View {
        HStack(spacing: 12) {
            Image(systemName: computer.symbol)
                .font(.title2)
                .frame(width: 50, height: 50)
                .glassEffect(.regular, in: .circle)
            VStack(alignment: .leading, spacing: 4) {
                Text(computer.name).font(.headline)
                ReachPill(reach: computer.reach)
            }
            Spacer()
        }
    }

    private var tint: Color {
        guard let readiness else { return .accentColor }
        switch readiness {
        case .ready: return .green
        case .permissionOff, .serviceOff, .later, .busy: return .amber
        case .notPaired: return .secondary
        default: return .red
        }
    }

    private var status: some View {
        VStack(alignment: .leading, spacing: 10) {
            if checking && readiness == nil {
                HStack(spacing: 12) {
                    ProgressView()
                    Text("Apro il tunnel Connect verso lo schermo di \(computer.name)…")
                        .font(.subheadline)
                }
            } else if let readiness {
                Image(systemName: readiness.symbol)
                    .font(.system(size: 30, weight: .semibold))
                    .foregroundStyle(tint)
                    .contentTransition(.symbolEffect(.replace))
                Text(readiness.title)
                    .font(.title3.bold())
                    .fixedSize(horizontal: false, vertical: true)
                Text(readiness.detail(computer: computer.name))
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                if computer.kind == .preview {
                    TagChip(text: "Dati di esempio: nessun Mac è stato contattato", symbol: "sparkles.rectangle.stack")
                }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.tile, in: .rect(cornerRadius: 18))
        .opacity(checking && readiness != nil ? 0.6 : 1)
    }

    private var steps: some View {
        VStack(alignment: .leading, spacing: 0) {
            step("Mac abbinato con Cadrega Connect", "La chiave di questo iPhone è tra quelle che il Mac riconosce.", computer.kind == .direct ? .failed : readiness == .untrusted ? .failed : .ok)
            Divider().padding(.leading, 44)
            step("Permesso «può controllare lo schermo»", "Si accende sul Mac, in Impostazioni › Computer › Chi può entrare, e resta ricordato.", readiness?.permission ?? .unknown)
            Divider().padding(.leading, 44)
            step("Condivisione schermo di macOS", "Impostazioni di Sistema › Generali › Condivisione › Condivisione schermo.", readiness?.service ?? .unknown)
            Divider().padding(.leading, 44)
            step("Tunnel RFB da capo a capo", rfbNote, readiness?.tunnel ?? .unknown)
        }
        .overlay(alignment: .top) { Divider() }
    }

    private var rfbNote: String {
        if case .ready(let rfb?) = readiness { return "Aperto dentro il canale cifrato di Connect: il servizio schermo ha risposto «RFB \(rfb)»." }
        return "Un flusso di byte fino al servizio schermo del Mac, dentro il canale cifrato di Connect."
    }

    private func step(_ title: String, _ note: String, _ state: ScreenStepState) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Group {
                switch state {
                case .ok: Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
                case .failed: Image(systemName: "xmark.circle.fill").foregroundStyle(.red)
                case .unknown:
                    if checking { ProgressView().controlSize(.small) } else { Image(systemName: "circle.dashed").foregroundStyle(.secondary) }
                }
            }
            .font(.title3)
            .frame(width: 28, height: 28)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.subheadline.weight(.semibold))
                Text(note).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
        .accessibilityElement(children: .combine)
        .accessibilityValue(state == .ok ? "a posto" : state == .failed ? "da sistemare" : "non verificato")
    }

    private var phaseTwo: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Image(systemName: "hand.tap").foregroundStyle(.tint)
                Text("Canvas interattivo").font(.subheadline.weight(.semibold))
                Spacer()
                TagChip(text: "Fase 2", symbol: "clock", tint: .accentColor)
            }
            Text("Vedere e guidare lo schermo del Mac con il tocco arriva nella fase 2: è un client RFB/VNC che parlerà su questo stesso tunnel. Il permesso ricordato sul Mac e il tunnel Connect sono già collegati da capo a capo, ed è ciò che questa verifica prova.")
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            Text("La verifica apre il tunnel, legge il saluto del servizio schermo e lo richiude subito: nessuna immagine dello schermo viene mostrata o tenuta.")
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(alignment: .top) { Divider() }
    }
}
