import CoreGraphics
import Foundation
import Testing
@testable import Cadrega

struct BrowserPipAndMediaTests {
    // MARK: - Timeline Folded Media Thumbnails

    @Test func timelineItemDecodesMediaAndFiltersThumbImages() throws {
        let json: JSONValue = [
            "id": "t1",
            "conversationId": "c1",
            "kind": "tool",
            "title": "Render views",
            "status": "completed",
            "order": 10,
            "media": [
                ["id": "a1", "name": "views.png", "size": 12000, "type": "image/png", "width": 1920, "height": 1080, "origin": "agent", "action": "created"],
                ["id": "a2", "name": "loading.png", "size": 0, "type": "image/png", "origin": "agent", "action": "created", "loading": true],
                ["id": "a3", "name": "spec.pdf", "size": 5000, "type": "application/pdf", "origin": "agent", "action": "read"],
                ["id": "a4", "name": "pose.webp", "size": 8000, "type": "image/webp", "width": 800, "height": 800, "origin": "agent", "action": "read"],
            ],
        ]
        let item = try json.decode(TimelineItem.self)
        #expect(item.media?.count == 4)
        #expect(item.imageMedia.map(\.id) == ["a1", "a4"])
    }

    @Test func workMediaStripDeduplicatesCapsAtThreeAndClampsRatio() {
        var step1 = TimelineItem(id: "s1", kind: .tool)
        step1.media = [
            MediaRef(id: "m1", name: "1.png", type: "image/png", width: 200, height: 1000),
            MediaRef(id: "m2", name: "2.png", type: "image/jpeg", width: 1600, height: 1000),
        ]
        var step2 = TimelineItem(id: "s2", kind: .tool)
        step2.media = [
            MediaRef(id: "m2", name: "2.png", type: "image/jpeg", width: 1600, height: 1000), // duplicate
            MediaRef(id: "m3", name: "3.png", type: "image/webp", width: 4000, height: 1000),
            MediaRef(id: "m4", name: "4.png", type: "image/gif"),
        ]
        let strip = WorkMediaStrip.collect(from: [step1, step2])
        #expect(strip.all.map(\.id) == ["m1", "m2", "m3", "m4"])
        #expect(strip.shown.map(\.id) == ["m2", "m3", "m4"])
        #expect(strip.more == 1)

        // Ratio clamped to desktop 1.2...1.8 range.
        #expect(WorkMediaStrip.thumbRatio(width: 200, height: 1000) == 1.2)
        #expect(WorkMediaStrip.thumbRatio(width: 1600, height: 1000) == 1.6)
        #expect(WorkMediaStrip.thumbRatio(width: 4000, height: 1000) == 1.8)
        #expect(WorkMediaStrip.thumbRatio(width: nil, height: nil) == WorkMediaStrip.defaultRatio)
    }

    @Test func timelineStatePatchAddsMediaToExistingStep() {
        var state = TimelineState(conversationID: "c1")
        let initial = TimelineItem(id: "step-1", conversationId: "c1", kind: .tool, title: "Snapshot", status: .running, order: 1, seq: 1)
        _ = state.apply(.itemStart(initial), seq: 1)
        let patch: [String: JSONValue] = [
            "media": [["id": "img-9", "name": "snap.png", "size": 4200, "type": "image/png", "width": 1280, "height": 720, "origin": "agent", "action": "created"]],
        ]
        let applied = state.apply(.itemUpdate(conversationID: "c1", itemID: "step-1", patch: patch), seq: 2)
        #expect(applied)
        #expect(state.items.first?.imageMedia.map(\.id) == ["img-9"])
    }

    // MARK: - Remote Browser Protocol & Binary Framing

    @Test func pushDecodesBrowserStateAndBrowserAccess() {
        let stateJSON = """
        {"type":"browserState","state":{"pageId":"p-1","pageLife":2,"conversationId":"c-1","url":"http://localhost:3000","title":"App","document":3,"geometry":1,"viewport":{"width":1280,"height":800,"scale":2},"controlGeneration":4,"holder":{"kind":"agent"},"held":null,"takenOver":false,"agentWaiting":true,"back":false,"forward":false,"loading":false}}
        """
        let push = Push.decode(text: stateJSON)
        guard case .browserState(let page) = push else {
            Issue.record("Expected browserState push, got \(push)")
            return
        }
        #expect(page.pageId == "p-1")
        #expect(page.pageLife == 2)
        #expect(page.agentWaiting)
        #expect(page.viewport.width == 1280)

        let accessPush = Push.decode(text: #"{"type":"browserAccess","access":{"allowed":true,"setOn":"Impostazioni"}}"#)
        guard case .browserAccess(let access) = accessPush else {
            Issue.record("Expected browserAccess push")
            return
        }
        #expect(access.allowed)
        #expect(access.setOn == "Impostazioni")
    }

    @Test func browserStreamDecodesBinaryFrameAndEncodesAck() throws {
        let header = BrowserFrameHeader(
            stream: "s-1",
            frameId: 42,
            pageId: "p-1",
            pageLife: 1,
            document: 2,
            geometry: 1,
            css: BrowserDimensions(width: 1280, height: 800),
            image: BrowserDimensions(width: 640, height: 400),
            cursor: BrowserPoint(x: 320, y: 200)
        )
        let headerBytes = try JSONEncoder().encode(header)
        let jpegBytes = Data([0xFF, 0xD8, 0xFF, 0xD9])
        var payload = Data([BrowserStreamMessage.kindFrame])
        var lenBE = UInt32(headerBytes.count).bigEndian
        withUnsafeBytes(of: &lenBE) { payload.append(contentsOf: $0) }
        payload.append(headerBytes)
        payload.append(jpegBytes)

        let decoded = BrowserStreamMessage.decode(payload)
        guard case .frame(let h, let img) = decoded else {
            Issue.record("Expected decoded frame")
            return
        }
        #expect(h == header)
        #expect(img == jpegBytes)

        let ack = BrowserStreamMessage.ackData(frameId: 42)
        #expect(ack.first == BrowserStreamMessage.kindJSON)
        let ackJSON = String(decoding: ack.dropFirst(), as: UTF8.self)
        #expect(ackJSON == #"{"t":"ack","frameId":42}"#)

        let endPayload = Data([BrowserStreamMessage.kindJSON]) + Data(#"{"t":"end","reason":"closed"}"#.utf8)
        #expect(BrowserStreamMessage.decode(endPayload) == .end(reason: "closed"))

        let open = BrowserPageOpen(stream: "11111111-1111-4111-8111-111111111111", conversationId: "c1", pageId: "p1", pageLife: 3, width: 720, height: 450)
        let b64 = try open.encodedBase64URL()
        #expect(!b64.contains("+") && !b64.contains("/") && !b64.contains("="))
    }

    // MARK: - PiP Deck Geometry, Corner Throw & Multi-Screen Switching

    @Test func pipDeckLayoutFansInwardAndThrowsToExpectedCorner() {
        let area = CGRect(x: 0, y: 0, width: 390, height: 700)
        let sizes = [CGSize(width: 176, height: 110), CGSize(width: 176, height: 110)]
        let topRight = PipDeckLayout.restingTargets(area: area, corner: .topRight, sizes: sizes)
        // Front card sits at right margin; second card fans inward (left & down).
        #expect(topRight[0].x > topRight[1].x)
        #expect(topRight[0].y < topRight[1].y)

        let bottomLeft = PipDeckLayout.restingTargets(area: area, corner: .bottomLeft, sizes: sizes)
        // Front card sits at bottom-left; second card fans inward (right & up).
        #expect(bottomLeft[0].x < bottomLeft[1].x)
        #expect(bottomLeft[0].y > bottomLeft[1].y)

        // Throwing downward-left from top-right lands in bottomLeft.
        let frontRect = CGRect(origin: CGPoint(x: 120, y: 380), size: sizes[0])
        let landed = PipDeckLayout.landing(area: area, front: frontRect, velocity: CGVector(dx: -1200, dy: 1400), fallback: .topRight)
        #expect(landed == .bottomLeft)
    }

    @Test func pipDeckCapsAtFiveAndKeepsFrontCard() {
        let entries = (0..<7).map { i in
            PipCardEntry(pageId: "p\(i)", conversationId: i == 0 ? "front" : "child", title: "Page \(i)", activeAt: Double(i * 100))
        }
        let result = PipDeckLayout.deckCards(entries, frontConversationID: "front")
        #expect(result.shown.count == PipDeckLayout.maxVisible)
        #expect(result.shown.first?.id == "p0")
        #expect(result.more == 2)
    }

    @Test @MainActor func browserDeckModelPromotesCyclesAndRemovesClosedPages() {
        let computer = Computer(id: "mac-1", name: "Mac", kind: .direct)
        let deck = BrowserDeckModel(conversationID: "c1")
        computer.applyBrowserState(BrowserPageState(pageId: "page-a", conversationId: "c1", title: "Alpha"))
        computer.applyBrowserState(BrowserPageState(pageId: "page-b", conversationId: "c1", title: "Beta"))
        deck.sync(computer: computer, executions: [])
        #expect(deck.allCards.map(\.id) == ["page-a", "page-b"])

        deck.promote("page-b")
        #expect(deck.frontCard?.id == "page-b")

        deck.cycleNext()
        #expect(deck.frontCard?.id == "page-a")

        computer.applyBrowserState(BrowserPageState(pageId: "page-a", conversationId: "c1", title: "Alpha", closed: true))
        deck.sync(computer: computer, executions: [])
        #expect(deck.allCards.map(\.id) == ["page-b"])
    }
}
