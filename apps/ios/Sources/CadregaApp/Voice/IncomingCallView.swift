import SwiftUI

struct IncomingCallView: View {
    let ring: IncomingCall
    @Environment(CallCoordinator.self) private var calls
    @Environment(ComputerHub.self) private var hub

    var body: some View {
        VStack(spacing: 10) {
            HStack(spacing: 12) {
                Image(systemName: ring.invite.kind == .callback ? "phone.arrow.down.left" : "phone.fill")
                    .font(.title2).foregroundStyle(Color.running)
                VStack(alignment: .leading, spacing: 2) {
                    Text(ring.invite.kind == .callback ? "Richiamata richiesta" : "Chiamata del Bot")
                        .font(.caption.weight(.medium)).foregroundStyle(Color.inkSecondary)
                    Text(ring.name).font(.headline).lineLimit(2)
                    if let mac = hub.computer(ring.source.computerID) { Text(mac.name).font(.caption) }
                }
                Spacer()
                TimelineView(.periodic(from: .now, by: 1)) { _ in
                    let seconds = Int(ceil(ring.remaining(at: VoiceInstant.now.uptime) / 1000))
                    Text("\(seconds) s").monospacedDigit().font(.subheadline)
                        .accessibilityLabel("\(seconds) secondi per rispondere")
                }
            }
            Text(ring.engine == "grok" ? "Rispondendo invii l’audio direttamente a Grok (xAI)." :
                    "Rispondi sul Mac. Su iPhone le chiamate dirette usano Grok.")
                .font(.footnote).foregroundStyle(Color.inkSecondary)
                .frame(maxWidth: .infinity, alignment: .leading)
            HStack {
                Button(role: .destructive) { calls.decline(ring) } label: {
                    Label("Rifiuta", systemImage: "phone.down.fill").frame(maxWidth: .infinity, minHeight: 44)
                }
                .tint(.red)
                Button { calls.answer(ring) } label: {
                    Label("Rispondi", systemImage: "phone.fill").frame(maxWidth: .infinity, minHeight: 44)
                }
                .tint(.green)
                .disabled(ring.engine != "grok")
            }
            .buttonStyle(.borderedProminent)
            .font(.subheadline.weight(.semibold))
        }
        .padding(16)
        .background(.regularMaterial, in: .rect(cornerRadius: 26))
        .shadow(color: .black.opacity(0.15), radius: 14, y: 6)
        .sensoryFeedback(.impact(weight: .medium), trigger: ring.id)
    }
}
