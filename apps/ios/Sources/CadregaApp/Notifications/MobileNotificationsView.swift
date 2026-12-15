import SwiftUI

struct MobileNotificationsView: View {
    let computer: Computer
    private let notifications = NotificationCoordinator.shared
    private var pin: String { computer.id }

    var body: some View {
        let registration = notifications.vault.records[pin]
        let optedIn = registration?.key != nil || notifications.requested.contains(pin)
        VStack(alignment: .leading, spacing: 8) {
            Label("Avvisami su questo iPhone", systemImage: optedIn ? "bell.fill" : "bell")
                .font(.subheadline.weight(.semibold))
            Text("Il Mac invia un avviso generico tramite il relay di Cadrega e Apple (APNs). La chat resta sul Mac. Dopo il primo avviso di verifica, scegli sul Mac quali categorie ricevere. Se il Mac è spento, gli avvisi non partono.")
                .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            if notifications.environment == nil {
                Text("Avvisi non disponibili in questa build.").font(.caption)
            } else {
                Text(notifications.messages[pin] ?? (registration?.status.state == .verified ? "Verificato" : optedIn ? "Da verificare" : "Disattivato"))
                    .font(.caption.weight(.medium))
                HStack {
                    if notifications.denied, let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                        Link("Impostazioni iOS", destination: url)
                    }
                    Button(optedIn ? "Verifica" : "Attiva") { Task { await notifications.enable(pin) } }
                        .disabled(notifications.busy.contains(pin) || !computer.isOnline)
                    if optedIn {
                        Button("Disattiva", role: .destructive) { Task { await notifications.disable(pin) } }
                    }
                    if notifications.busy.contains(pin) { ProgressView().controlSize(.small) }
                }
                .font(.subheadline).buttonStyle(.bordered)
            }
        }
    }
}

struct NotificationProgressView: View {
    @Environment(AppRouter.self) private var scene

    var body: some View {
        if let progress = scene.notificationProgress {
            VStack(spacing: 14) {
                if progress == .connecting {
                    ProgressView("In collegamento…")
                } else {
                    Text("Mac non raggiungibile").font(.headline)
                    Button("Riprova") { NotificationCoordinator.shared.router?.retry() }
                        .buttonStyle(.borderedProminent)
                }
                Button("Annulla", role: .cancel) { NotificationCoordinator.shared.router?.cancel() }
            }
            .padding(24)
            .background(.regularMaterial, in: .rect(cornerRadius: 22))
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color.black.opacity(0.12).ignoresSafeArea())
        }
    }
}
