import Foundation
import Testing
@testable import Cadrega

/// A pairing as the wizard drives it, scripted: what it is asked, and what it answers.
@MainActor
final class FakePairing: PairingDriving {
    var script: [PairingStatus]
    var confirmed: [Bool] = []
    var cancelled = 0
    var polls = 0
    /// The status given while the words wait for an answer.
    var afterConfirm: [PairingStatus] = []

    init(_ script: [PairingStatus]) { self.script = script }

    func status() async throws -> PairingStatus {
        polls += 1
        if script.count > 1 { return script.removeFirst() }
        return script[0]
    }

    func confirm(_ approved: Bool) async throws {
        confirmed.append(approved)
        script = afterConfirm
    }

    func cancel() async { cancelled += 1 }
}

func status(_ state: String, words: [String]? = nil, computer: String? = nil, error: String? = nil) -> PairingStatus {
    PairingStatus(state: state, words: words, computer: computer.map { PairedComputer(fingerprint: "fp-\($0)", name: $0, relayURL: "wss://relay.example", roomID: "room", ticket: "ticket") }, error: error)
}

/// Pairing with a Mac: the code's form, the relay's form, the phases and the wizard's moves.
@Suite("Pairing")
struct PairingTests {
    @Test func theCodeIsReadAsTheBridgeReadsIt() {
        // Upper case, no spaces or dashes, O as 0, I and L as 1; what is not of the alphabet is left out.
        #expect(PairingCode.normalize("abcde-fghjk") == "ABCDEFGHJK")
        #expect(PairingCode.normalize(" o0iIlL 7k-q2 ") == "0011117KQ2")
        #expect(PairingCode.normalize("7KQ2M-X9RTD-EXTRA") == "7KQ2MX9RTD")
        #expect(PairingCode.normalize("u?7!k") == "7K")
        #expect(PairingCode.normalize("") == "")
        // Shown five and five, the dash once the sixth is there.
        #expect(PairingCode.format("7kq2") == "7KQ2")
        #expect(PairingCode.format("7kq2m") == "7KQ2M")
        #expect(PairingCode.format("7kq2mx") == "7KQ2M-X")
        #expect(PairingCode.format("7KQ2M-X9RTD") == "7KQ2M-X9RTD")
        #expect(PairingCode.format("7KQ2M-") == "7KQ2M")
        #expect(PairingCode.isComplete("7kq2m x9rtd") && !PairingCode.isComplete("7KQ2M-X9RT"))
        // Strictly: exactly ten of the alphabet, or it is no code.
        #expect(PairingCode.strict("7KQ2M-X9RTD") == "7KQ2MX9RTD")
        #expect(PairingCode.strict("7kq2m x9rtd") == "7KQ2MX9RTD")
        #expect(PairingCode.strict("7KQ2M-X9RTU") == nil)
        #expect(PairingCode.strict("7KQ2M-X9RT") == nil)
        #expect(PairingCode.strict("7KQ2M-X9RTDD") == nil)
    }

    @Test func aPastedTextGivesItsCodeAndItsRelay() {
        #expect(PairingCode.extract(from: "7KQ2M-X9RTD") == "7KQ2MX9RTD")
        #expect(PairingCode.extract(from: "Codice: 7kq2m-x9rtd (scade tra 5 minuti)") == "7KQ2MX9RTD")
        // The one written with its dash, before two words that only happen to be five and five letters.
        #expect(PairingCode.extract(from: "hello pairs 7KQ2M-X9RTD") == "7KQ2MX9RTD")
        #expect(PairingCode.extract(from: "relay wss://relay.example.it codice 7KQ2MX9RTD") == "7KQ2MX9RTD")
        #expect(PairingCode.extract(from: "nessun codice qui!") == nil)
        #expect(PairingCode.extract(from: "") == nil)
        #expect(RelayAddress.extract(from: "Relay: wss://relay.example.it, codice 7KQ2M-X9RTD") == "wss://relay.example.it")
        #expect(RelayAddress.extract(from: "solo il codice 7KQ2M-X9RTD") == nil)
    }

    @Test func aRelayIsAnOriginAlone() {
        #expect(RelayAddress.origin("wss://relay.example.it") == "wss://relay.example.it")
        #expect(RelayAddress.origin("  WSS://Relay.Example.it/  ") == "wss://relay.example.it")
        #expect(RelayAddress.origin("relay.example.it") == "wss://relay.example.it")
        #expect(RelayAddress.origin("wss://relay.example.it:8443") == "wss://relay.example.it:8443")
        #expect(RelayAddress.origin("wss://relay.example.it:443") == "wss://relay.example.it")
        #expect(RelayAddress.origin("ws://127.0.0.1:8787") == "ws://127.0.0.1:8787")
        #expect(RelayAddress.origin("ws://localhost:8787/") == "ws://localhost:8787")
        // Never in clear to another machine, never more than an origin, never a credential in it.
        #expect(RelayAddress.origin("ws://relay.example.it") == nil)
        #expect(RelayAddress.origin("https://relay.example.it") == nil)
        #expect(RelayAddress.origin("wss://relay.example.it/v1/rooms") == nil)
        #expect(RelayAddress.origin("wss://relay.example.it?x=1") == nil)
        #expect(RelayAddress.origin("wss://user:pass@relay.example.it") == nil)
        #expect(RelayAddress.origin("wss://") == nil)
        #expect(RelayAddress.origin("due parole") == nil)
        #expect(RelayAddress.origin("") == nil)
    }

    @Test func aPhaseIsWhatTheBridgeSays() {
        #expect(PairingPhase.from(status("connecting")) == .connecting)
        #expect(PairingPhase.from(status("words_ready", words: ["lago", "pietra", "vento", "ombra"])) == .words(["lago", "pietra", "vento", "ombra"]))
        #expect(PairingPhase.from(status("waiting_peer")) == .waitingPeer)
        #expect(PairingPhase.from(status("saving", computer: "MacBook Pro")) == .saving)
        #expect(PairingPhase.from(status("completed", computer: "Mac mini")) == .completed(name: "Mac mini"))
        #expect(PairingPhase.from(status("failed", error: "Words not confirmed on both devices")) == .failed("Le parole non sono state confermate su entrambi i dispositivi."))
        // Words that are not four, or a state it does not know: a failure, never a screen with nothing on it.
        if case .failed = PairingPhase.from(status("words_ready", words: ["una"])) {} else { Issue.record("three words missing") }
        if case .failed = PairingPhase.from(status("qualcosa")) {} else { Issue.record("unknown state") }
        #expect(PairingWords.failure("Invalid pairing code").contains("codice"))
        #expect(PairingWords.failure("Remote relay requires wss").contains("relay"))
        #expect(PairingWords.failure("deadline has elapsed").contains("tempo"))
        #expect(PairingWords.failure("qualcosa di nuovo") == "qualcosa di nuovo")
        #expect(PairingWords.failure("") == "L'abbinamento non è riuscito.")
        #expect(PairingWords.title(.words([])) == "Confronta le parole")
    }

    @Test func aPairingOnlyMovesForward() {
        let words = PairingPhase.words(["a", "b", "c", "d"])
        let order: [PairingPhase] = [.entry, .connecting, words, .waitingPeer, .saving, .completed(name: "Mac")]
        for (index, phase) in order.enumerated() {
            for (other, next) in order.enumerated() where other != index {
                let allowed = other > index || (other == 0 && phase.isTerminal)
                #expect(phase.canMove(to: next) == allowed, "\(phase) → \(next)")
            }
        }
        // A failure from anywhere under way; never from the entry, never after the end.
        #expect(!PairingPhase.entry.canMove(to: .failed("x")))
        #expect(PairingPhase.connecting.canMove(to: .failed("x")) && words.canMove(to: .failed("x")) && PairingPhase.saving.canMove(to: .failed("x")))
        #expect(!PairingPhase.completed(name: "Mac").canMove(to: .failed("x")))
        #expect(PairingPhase.failed("x").canMove(to: .entry) && !PairingPhase.failed("x").canMove(to: .connecting))
        #expect(PairingPhase.connecting.isBusy && PairingPhase.waitingPeer.isBusy && !words.isBusy && !PairingPhase.entry.isBusy)
    }

    @MainActor
    @Test func theWizardGoesFromTheCodeToTheMacSaved() async {
        let pairing = FakePairing([status("connecting"), status("connecting"), status("words_ready", words: ["lago", "pietra", "vento", "ombra"])])
        pairing.afterConfirm = [status("waiting_peer"), status("saving", computer: "MacBook Pro"), status("completed", computer: "MacBook Pro")]
        var asked: [String] = []
        let model = PairingModel(relay: "relay.example.it", deviceName: " iPhone di prova ", interval: .milliseconds(5)) { code, relay, name in
            asked = [code, relay, name]
            return pairing
        }
        // Nothing starts without a whole code.
        model.setCode("7kq2m")
        #expect(model.code == "7KQ2M" && !model.canStart)
        model.start()
        #expect(model.phase == .entry && model.entryError != nil)
        model.setCode("7kq2m-x9rtd")
        #expect(model.code == "7KQ2M-X9RTD" && model.canStart && model.entryError == nil)

        model.start()
        #expect(model.phase == .connecting)
        #expect(await eventually { if case .words = model.phase { true } else { false } })
        // The bridge gets the code bare, the relay as an origin, the name trimmed.
        #expect(asked == ["7KQ2MX9RTD", "wss://relay.example.it", "iPhone di prova"])
        #expect(model.phase == .words(["lago", "pietra", "vento", "ombra"]) && !model.answered)

        model.confirm(true)
        #expect(model.answered)
        model.confirm(true)
        #expect(await eventually { model.phase == .completed(name: "MacBook Pro") })
        // Answered once, however many taps; and polling stops at the end.
        #expect(pairing.confirmed == [true] && pairing.cancelled == 0)
        let polls = pairing.polls
        try? await Task.sleep(for: .milliseconds(60))
        #expect(pairing.polls == polls)
        // After the end the wizard can start over.
        model.retry()
        #expect(model.phase == .entry && model.code == "7KQ2M-X9RTD")
    }

    @MainActor
    @Test func wordsThatDoNotMatchEndInAFailureAndAnnullaStopsTheBridge() async {
        let refused = FakePairing([status("words_ready", words: ["a", "b", "c", "d"])])
        refused.afterConfirm = [status("failed", error: "Words not confirmed on both devices")]
        let model = PairingModel(relay: "wss://relay.example.it", deviceName: "iPhone", interval: .milliseconds(5)) { _, _, _ in refused }
        model.setCode("7KQ2M-X9RTD")
        model.start()
        #expect(await eventually { if case .words = model.phase { true } else { false } })
        model.confirm(false)
        #expect(await eventually { model.phase == .failed("Le parole non sono state confermate su entrambi i dispositivi.") })
        #expect(refused.confirmed == [false])

        // Annulla while the bridge is at work: the pairing is cancelled there, and the code is kept.
        let slow = FakePairing([status("connecting")])
        let second = PairingModel(relay: "wss://relay.example.it", deviceName: "iPhone", interval: .milliseconds(5)) { _, _, _ in slow }
        second.setCode("7KQ2M-X9RTD")
        second.start()
        #expect(await eventually { slow.polls > 1 })
        second.cancel()
        #expect(second.phase == .entry && second.code == "7KQ2M-X9RTD")
        #expect(await eventually { slow.cancelled == 1 })

        // The bridge refuses to start: said in the wizard's words.
        let third = PairingModel(relay: "wss://relay.example.it", deviceName: "iPhone", interval: .milliseconds(5)) { _, _, _ in throw ConnectBridgeError(message: "Invalid pairing code") }
        third.setCode("7KQ2M-X9RTD")
        third.start()
        #expect(await eventually { if case .failed(let why) = third.phase { why.contains("codice") } else { false } })
    }

    @MainActor
    @Test func aRelayOrANameThatDoesNotReadStopsTheStartAndAPasteFillsBoth() {
        let model = PairingModel(relay: "", deviceName: "iPhone") { _, _, _ in FakePairing([status("connecting")]) }
        model.setCode("7KQ2M-X9RTD")
        #expect(!model.canStart)
        model.start()
        #expect(model.phase == .entry && model.entryError?.contains("relay") == true)
        model.relay = "https://non-un-relay.example"
        #expect(!model.canStart)
        #expect(model.paste("Relay wss://relay.example.it codice 7KQ2M-X9RTD"))
        #expect(model.relay == "wss://relay.example.it" && model.code == "7KQ2M-X9RTD" && model.canStart)
        #expect(!model.paste("niente"))
        model.deviceName = "   "
        #expect(!model.canStart)
        model.deviceName = String(repeating: "x", count: 65)
        #expect(!model.canStart)
    }

    @Test func cadregasOwnRelayIsTheDefault() {
        #expect(RelayAddress.defaultOrigin == "wss://relay.cadrega.app")
        // It is an origin as the bridge takes it: reading it gives it back unchanged.
        #expect(RelayAddress.origin(RelayAddress.defaultOrigin) == "wss://relay.cadrega.app")
        #expect(RelayAddress.isDefault("wss://relay.cadrega.app") && RelayAddress.isDefault(" Relay.Cadrega.app/ ") && RelayAddress.isDefault("wss://relay.cadrega.app:443"))
        #expect(!RelayAddress.isDefault("wss://relay.example.it") && !RelayAddress.isDefault("wss://relay.cadrega.app:8443") && !RelayAddress.isDefault("") && !RelayAddress.isDefault("https://relay.cadrega.app"))
        // The wizard's words name it where they give an example.
        #expect(PairingWords.failure("Expected relay origin").contains("wss://relay.cadrega.app"))
    }

    @MainActor
    @Test func aModelLeavesAndReturnsToCadregasOwnRelay() {
        // Still nothing unless it is given: the hub is the one that offers the default.
        let bare = PairingModel(deviceName: "iPhone") { _, _, _ in FakePairing([status("connecting")]) }
        #expect(bare.relay.isEmpty && !bare.usesDefaultRelay && bare.relayOrigin == nil)

        let model = PairingModel(relay: RelayAddress.defaultOrigin, deviceName: "iPhone") { _, _, _ in FakePairing([status("connecting")]) }
        #expect(model.usesDefaultRelay && !model.canStart)
        model.setCode("7KQ2M-X9RTD")
        #expect(model.canStart)
        // A custom relay, written or pasted with the code, takes its place.
        model.relay = "relay.example.it:8443"
        #expect(!model.usesDefaultRelay && model.relayOrigin == "wss://relay.example.it:8443" && model.canStart)
        #expect(model.paste("Relay wss://altro.example.it codice 7KQ2M-X9RTD"))
        #expect(model.relay == "wss://altro.example.it" && !model.usesDefaultRelay)
        // A code pasted alone leaves the relay as it is.
        model.restoreDefaultRelay()
        #expect(model.paste("7KQ2M-X9RTD") && model.usesDefaultRelay)
        // What is no relay stops the start; one tap brings Cadrega's own back, and the reason goes.
        model.relay = "https://non-un-relay.example"
        #expect(!model.canStart && !model.usesDefaultRelay)
        model.start()
        #expect(model.phase == .entry && model.entryError?.contains("relay") == true)
        model.restoreDefaultRelay()
        #expect(model.relay == "wss://relay.cadrega.app" && model.usesDefaultRelay && model.entryError == nil && model.canStart)
    }

    /// The hub keeps the last relay in the standard defaults: this test alone touches that key, and
    /// puts back what was there.
    @MainActor
    @Test func theHubOffersCadregasRelayUntilAnotherIsUsed() async {
        let key = "CadregaLastRelay"
        let before = UserDefaults.standard.string(forKey: key)
        defer {
            if let before { UserDefaults.standard.set(before, forKey: key) } else { UserDefaults.standard.removeObject(forKey: key) }
        }
        UserDefaults.standard.removeObject(forKey: key)

        // A fresh install: Cadrega's own relay is there, so the ten characters are all it takes.
        let hub = ComputerHub(store: .memory)
        #expect(hub.lastRelay.isEmpty)
        let fresh = hub.pairingModel(deviceName: "iPhone")
        #expect(fresh.relay == "wss://relay.cadrega.app" && fresh.relayOrigin == RelayAddress.defaultOrigin && fresh.usesDefaultRelay)
        #expect(!fresh.canStart)
        fresh.setCode("7KQ2M-X9RTD")
        #expect(fresh.canStart)
        // Offering it is not using it: nothing is kept until a pairing is tried.
        #expect(hub.lastRelay.isEmpty && UserDefaults.standard.string(forKey: key) == nil)

        // A custom relay, submitted: kept even though the pairing fails (no bridge here), and
        // offered again by the next wizard and after a relaunch.
        let scripted = ProcessInfo.processInfo.environment["CADREGA_DEMO_PAIRING"] == "1"
        let custom = hub.pairingModel(deviceName: "iPhone")
        custom.relay = "Relay.Example.it:8443/"
        custom.setCode("7KQ2M-X9RTD")
        #expect(custom.canStart && !custom.usesDefaultRelay)
        custom.start()
        #expect(await eventually { hub.lastRelay == "wss://relay.example.it:8443" })
        if !scripted {
            #expect(await eventually { if case .failed = custom.phase { true } else { false } })
        }
        custom.cancel()
        #expect(UserDefaults.standard.string(forKey: key) == "wss://relay.example.it:8443")
        let again = hub.pairingModel(deviceName: "iPhone")
        #expect(again.relay == "wss://relay.example.it:8443" && !again.usesDefaultRelay)
        #expect(ComputerHub(store: .memory).pairingModel(deviceName: "iPhone").relay == "wss://relay.example.it:8443")

        // Back to Cadrega's own in one move, and that is what is kept once it is submitted.
        again.restoreDefaultRelay()
        again.setCode("7KQ2M-X9RTD")
        #expect(again.canStart)
        again.start()
        #expect(await eventually { hub.lastRelay == RelayAddress.defaultOrigin })
        again.cancel()
        #expect(hub.pairingModel(deviceName: "iPhone").usesDefaultRelay)
    }

    @MainActor
    @Test func theScriptedPairingPlaysEveryPhase() async {
        var completed = 0
        let scripted = ScriptedPairing(name: "Mac di prova") { completed += 1 }
        let model = PairingModel(relay: "wss://relay.example", deviceName: "iPhone", interval: .milliseconds(2)) { _, _, _ in scripted }
        model.setCode("7KQ2M-X9RTD")
        model.start()
        #expect(await eventually { if case .words(let words) = model.phase { words.count == 4 } else { false } })
        model.confirm(true)
        #expect(await eventually { model.phase == .completed(name: "Mac di prova") })
        #expect(completed == 1)
    }
}
