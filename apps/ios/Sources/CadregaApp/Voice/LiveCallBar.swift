import SwiftUI

/// Outside all navigation stacks and UIKit deck cards. Only one foreground scene
/// presents controls, even if a second iPad window sees the same hub.
struct CallSurface: View {
    @Environment(CallCoordinator.self) private var calls
    @Environment(\.scenePhase) private var phase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(AppRouter.self) private var router
    private var sceneID: UUID { router.sceneID }

    var body: some View {
        VStack(spacing: 8) {
            if calls.presentingScene == sceneID {
                if let call = calls.current {
                    LiveCallBar(call: call).id(ObjectIdentifier(call))
                } else if let ring = calls.incoming {
                    IncomingCallView(ring: ring)
                        .onAppear {
                            let kind: MobilePushKind = ring.invite.kind == .botRing ? .botRing : .callback
                            router.renderedNotices[sceneID] = [
                                RenderedNotice(ref: ring.ref, kind: kind, subject: ring.invite.callId, tab: nil)
                            ]
                        }
                        .onDisappear { router.renderedNotices[sceneID] = nil }
                        .id(ring.id)
                }
                if let message = calls.message {
                    HStack {
                        Text(message).font(.subheadline).frame(maxWidth: .infinity, alignment: .leading)
                        Button { calls.message = nil } label: {
                            Image(systemName: "xmark").frame(width: 44, height: 44)
                        }
                        .accessibilityLabel("Chiudi avviso")
                    }
                    .padding(.leading, 14)
                    .padding(.vertical, 6)
                    .background(.regularMaterial, in: .rect(cornerRadius: 18))
                }
            }
        }
        .frame(maxWidth: 480)
        .padding(.horizontal, 12)
        .padding(.top, 54)
        .animation(reduceMotion ? nil : .snappy, value: calls.current != nil)
        .onChange(of: phase, initial: true) { _, phase in calls.scene(sceneID, active: phase == .active) }
        .onDisappear { calls.scene(sceneID, active: false) }
    }
}

struct LiveCallBar: View {
    let call: PhoneCall
    @Environment(CallCoordinator.self) private var calls
    @State private var mixer = false

    var body: some View {
        VStack(spacing: 4) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 4) { status.frame(minWidth: 132); controls }
                VStack(spacing: 0) { status; controls }
            }
            if let offer = call.offer {
                Divider()
                ScrollView {
                    Text(offer.text).font(.subheadline).frame(maxWidth: .infinity, alignment: .leading)
                }
                .frame(maxHeight: 92)
                .padding(.horizontal, 8)
                HStack {
                    Button("Ignora") { calls.respond(to: offer, in: call, send: false) }
                        .frame(minHeight: 44)
                    Spacer()
                    Button("Invia questa richiesta") { calls.respond(to: offer, in: call, send: true) }
                        .buttonStyle(.borderedProminent)
                        .controlSize(.large)
                }
                .padding(.horizontal, 8)
            }
        }
        .padding(8)
        .background(.regularMaterial, in: .rect(cornerRadius: 28))
        .overlay { RoundedRectangle(cornerRadius: 28).strokeBorder(Color.ink.opacity(0.10)) }
        .shadow(color: .black.opacity(0.12), radius: 12, y: 5)
        .sheet(isPresented: $mixer) {
            LiveMixer(call: call)
                .presentationDetents([.medium, .large])
        }
    }

    private var status: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(call.name).font(.subheadline.weight(.semibold))
            HStack(spacing: 4) {
                if let started = call.connectedAt {
                    Text(started, style: .timer).monospacedDigit().fixedSize()
                } else { ProgressView().controlSize(.mini) }
                Text(call.status)
            }
            .font(.caption)
            .foregroundStyle(Color.inkSecondary)
        }
        .lineLimit(1)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.leading, 8)
        .accessibilityElement(children: .combine)
    }

    private var controls: some View {
        HStack(spacing: 0) {
            Button { calls.toggleMute(call) } label: {
                icon(call.muted ? "mic.slash.fill" : "mic.fill")
                    .foregroundStyle(call.muted ? Color.red : Color.ink)
            }
            .accessibilityLabel(call.muted ? "Riattiva microfono" : "Disattiva microfono")
            .disabled(!call.live || call.adjusting)
            Menu {
                if !call.route.isEmpty { Text("In uso · \(call.route)") }
                Button("Altoparlante", systemImage: "speaker.wave.2.fill") { calls.route(.speaker, for: call) }
                if UIDevice.current.userInterfaceIdiom == .phone {
                    Button("Ricevitore", systemImage: "phone.fill") { calls.route(.receiver, for: call) }
                }
                Button("Bluetooth", systemImage: "headphones") { calls.route(.bluetooth, for: call) }
            } label: { icon("speaker.wave.2") }
                .accessibilityLabel("Uscita audio")
                .accessibilityValue(call.route)
                .disabled(!call.live || call.adjusting)
            Button { mixer = true } label: { icon("slider.horizontal.3") }
                .accessibilityLabel("Mixer della chiamata")
                .disabled(!call.live || call.adjusting || call.closing)
            Button(role: .destructive) { calls.hangUp(call) } label: {
                icon("phone.down.fill").foregroundStyle(.white).background(.red, in: .circle)
            }
            .accessibilityLabel("Termina chiamata")
            .disabled(call.ending)
        }
        .buttonStyle(.plain)
        .fixedSize()
    }

    private func icon(_ symbol: String) -> some View {
        Image(systemName: symbol).font(.system(size: 17, weight: .medium))
            .frame(width: 44, height: 44).contentShape(.rect)
    }
}

private struct LiveMixer: View {
    let call: PhoneCall
    @Environment(CallCoordinator.self) private var calls
    @Environment(\.dismiss) private var dismiss
    @State private var choice: VoiceChoice

    init(call: PhoneCall) {
        self.call = call
        _choice = State(initialValue: VoiceChoice(call.preferences))
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    VoiceControls(choice: $choice, engine: call.engine, live: true)
                } header: {
                    Text("Grok · \(call.name)")
                } footer: {
                    Text("Queste modifiche valgono solo per la chiamata in corso.")
                }
                Button("Termina chiamata", role: .destructive) { dismiss(); calls.hangUp(call) }
            }
            .navigationTitle("Voce")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Annulla") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Applica") {
                        calls.update(choice.livePreferences, for: call)
                        dismiss()
                    }
                    .disabled(call.closing || call.adjusting || choice == VoiceChoice(call.preferences))
                }
            }
        }
    }
}
