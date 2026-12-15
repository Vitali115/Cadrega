import Foundation
import Testing
@testable import Cadrega

/// What a check of a Mac's screen tunnel found, and how a Mac is reached, in the cards' words.
@Suite("Screen and reach")
struct ScreenReadinessTests {
    @Test func aRefusalIsReadFromTheBridgesWords() {
        // session.rs `tunnel`: «Tunnel refused (<status>, <cadrega-screen header or "connect">)».
        #expect(ScreenReadiness.classify(error: "Tunnel refused (403 Forbidden, off)") == .permissionOff)
        #expect(ScreenReadiness.classify(error: "Tunnel refused (503 Service Unavailable, no-service)") == .serviceOff)
        #expect(ScreenReadiness.classify(error: "Tunnel refused (409 Conflict, busy)") == .busy)
        #expect(ScreenReadiness.classify(error: "Tunnel refused (429 Too Many Requests, later)") == .later)
        #expect(ScreenReadiness.classify(error: "Tunnel refused (503 Service Unavailable, not-apple)") == .notApple)
        #expect(ScreenReadiness.classify(error: "Tunnel refused (503 Service Unavailable, unverified)") == .unverified)
        #expect(ScreenReadiness.classify(error: "Tunnel refused (503 Service Unavailable, closing)") == .closing)
        // A host of before the screen stream answers 403 with no reason of its own.
        #expect(ScreenReadiness.classify(error: "Tunnel refused (403 Forbidden, connect)") == .unsupported)
        #expect(ScreenReadiness.classify(error: "Tunnel refused (403, untrusted)") == .untrusted)
        #expect(ScreenReadiness.classify(error: "Screen requires paired Connect") == .notPaired)
        #expect(ScreenReadiness.classify(error: "revoked: host no longer trusts this device") == .untrusted)
        #expect(ScreenReadiness.classify(error: "pin_mismatch") == .untrusted)
        if case .unreachable(let why) = ScreenReadiness.classify(error: "deadline has elapsed") { #expect(why == "deadline has elapsed") } else { Issue.record("not unreachable") }
        if case .unreachable = ScreenReadiness.classify(error: "Tunnel refused (502 Bad Gateway, connect)") {} else { Issue.record("502 is no missing feature") }
        if case .unreachable = ScreenReadiness.classify(error: "") {} else { Issue.record("empty") }
    }

    @Test func theGreetingSaysTheProtocol() {
        #expect(ScreenReadiness.rfbVersion(Data("RFB 003.889\n".utf8)) == "003.889")
        #expect(ScreenReadiness.rfbVersion(Data("RFB 003.008\nextra".utf8)) == "003.008")
        #expect(ScreenReadiness.rfbVersion(Data("SSH-2.0-Open".utf8)) == nil)
        #expect(ScreenReadiness.rfbVersion(Data("RFB 003".utf8)) == nil)
        #expect(ScreenReadiness.rfbVersion(Data()) == nil)
    }

    @Test func theCardSaysExactlyWhatWasFound() {
        #expect(ScreenReadiness.ready(rfb: "003.889").title == "Permesso attivo sul Mac — tunnel RFB pronto")
        #expect(ScreenReadiness.permissionOff.title == "Attiva «può controllare lo schermo» nelle Impostazioni Computer del Mac")
        #expect(ScreenReadiness.serviceOff.title == "Condivisione schermo macOS non attiva")
        #expect(ScreenReadiness.ready(rfb: "003.889").isReady && !ScreenReadiness.busy.isReady)
        #expect(ScreenReadiness.ready(rfb: "003.889").detail(computer: "Mac mini").contains("RFB 003.889"))
        #expect(ScreenReadiness.ready(rfb: nil).detail(computer: "Mac mini").contains("non è arrivato"))
        #expect(ScreenReadiness.permissionOff.detail(computer: "Mac mini").contains("Su Mac mini"))
        // The Mac asks its consent first: a refusal further on means the consent was there.
        #expect(ScreenReadiness.ready(rfb: nil).permission == .ok && ScreenReadiness.ready(rfb: nil).service == .ok && ScreenReadiness.ready(rfb: nil).tunnel == .ok)
        #expect(ScreenReadiness.permissionOff.permission == .failed && ScreenReadiness.permissionOff.service == .unknown && ScreenReadiness.permissionOff.tunnel == .unknown)
        #expect(ScreenReadiness.serviceOff.permission == .ok && ScreenReadiness.serviceOff.service == .failed)
        #expect(ScreenReadiness.notApple.service == .failed && ScreenReadiness.unverified.service == .failed)
        #expect(ScreenReadiness.busy.permission == .unknown && ScreenReadiness.later.service == .unknown)
        #expect(ScreenReadiness.unreachable("x").tunnel == .failed && ScreenReadiness.unsupported.tunnel == .failed)
    }

    @Test func aMacsReachIsOneBadge() {
        #expect(ComputerReach.of(kind: .paired, link: .online, road: "lan", bridgeState: "connected") == .lan)
        #expect(ComputerReach.of(kind: .paired, link: .online, road: "direct", bridgeState: "connected") == .lan)
        #expect(ComputerReach.of(kind: .paired, link: .online, road: "relay", bridgeState: "connected") == .relay)
        #expect(ComputerReach.of(kind: .paired, link: .online, road: nil, bridgeState: "connected") == .connected)
        #expect(ComputerReach.of(kind: .direct, link: .online, road: nil, bridgeState: nil) == .local)
        #expect(ComputerReach.of(kind: .paired, link: .connecting, road: nil, bridgeState: "connecting") == .connecting)
        #expect(ComputerReach.of(kind: .paired, link: .offline("In collegamento…"), road: nil, bridgeState: "reconnecting") == .connecting)
        #expect(ComputerReach.of(kind: .paired, link: .offline("Relay closed"), road: nil, bridgeState: "offline") == .offline)
        // A key refused wins over whatever the socket still says.
        #expect(ComputerReach.of(kind: .paired, link: .online, road: "relay", bridgeState: "pin_mismatch") == .invalidKey)
        #expect(ComputerReach.of(kind: .paired, link: .offline("x"), road: nil, bridgeState: "revoked") == .invalidKey)
        #expect(ComputerReach.of(kind: .direct, link: .offline("x"), road: nil, bridgeState: nil, unauthorized: true) == .invalidKey)
        #expect(ComputerReach.lan.label == "LAN diretta" && ComputerReach.relay.label == "Relay" && ComputerReach.connecting.label == "Connessione…")
        #expect(ComputerReach.offline.label == "Offline" && ComputerReach.invalidKey.label == "Chiave non valida")
        #expect(ComputerReach.lan.isReachable && ComputerReach.local.isReachable && !ComputerReach.connecting.isReachable && !ComputerReach.invalidKey.isReachable)
    }

    @MainActor
    @Test func aSampleMacAnswersTheScreenCheckWithoutABridge() async {
        let hub = ComputerHub.preview()
        let pro = hub.computers[0], mini = hub.computers[1]
        #expect(pro.reach == .lan && mini.reach == .relay)
        #expect(pro.coreVersion == "Cadrega 3.5" && pro.symbol == "laptopcomputer" && mini.symbol == "macmini")
        #expect(await hub.checkScreen(of: pro) == .ready(rfb: "003.889"))
        #expect(await hub.checkScreen(of: mini) == .permissionOff)
        let direct = Computer(id: "d", name: "Questo Mac", kind: .direct)
        #expect(await hub.checkScreen(of: direct) == .notPaired)
        // The default for new chats: the one picked, else the first online.
        hub.preferredComputerID = nil
        #expect(hub.defaultComputer?.id == pro.id)
        hub.preferredComputerID = mini.id
        #expect(hub.defaultComputer?.id == mini.id)
        await hub.remove(mini)
        #expect(hub.preferredComputerID == nil && hub.computers.count == 1)
    }
}
