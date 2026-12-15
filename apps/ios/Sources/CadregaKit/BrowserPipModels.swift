import CoreGraphics
import Foundation

// MARK: - Remote Browser Wire Models (`packages/contracts/src/browser-remote.ts` & `browser-door.ts`)

/// Whether the paired Mac allows other Computers / iPhone to see its browser (`browser.access`).
public struct BrowserAccess: Codable, Equatable, Sendable {
    public var allowed: Bool
    public var setOn: String

    public init(allowed: Bool, setOn: String = "") {
        self.allowed = allowed
        self.setOn = setOn
    }

    enum CodingKeys: String, CodingKey { case allowed, setOn }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        allowed = c.lenient(Bool.self, .allowed) ?? false
        setOn = c.lenient(String.self, .setOn) ?? ""
    }
}

/// Who currently holds a browser page (`agent`, `local`, or `remote`).
public struct BrowserHolder: Codable, Hashable, Sendable {
    public var kind: String
    public var computer: String?
    public var window: String?

    public init(kind: String = "agent", computer: String? = nil, window: String? = nil) {
        self.kind = kind
        self.computer = computer
        self.window = window
    }

    enum CodingKeys: String, CodingKey { case kind, computer, window }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        kind = c.lenient(String.self, .kind) ?? "agent"
        computer = c.lenient(String.self, .computer)
        window = c.lenient(String.self, .window)
    }
}

public struct BrowserViewport: Codable, Hashable, Sendable {
    public var width: Double
    public var height: Double
    public var scale: Double

    public init(width: Double = 1280, height: Double = 800, scale: Double = 2) {
        self.width = width
        self.height = height
        self.scale = scale
    }

    enum CodingKeys: String, CodingKey { case width, height, scale }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        width = c.number(.width) ?? 1280
        height = c.number(.height) ?? 800
        scale = c.number(.scale) ?? 1
    }
}

/// Live state of a single browser tab on the Mac (`browserSeenStateSchema`).
public struct BrowserPageState: Codable, Hashable, Sendable, Identifiable {
    public var id: String { pageId }
    public var pageId: String
    public var pageLife: Int
    public var conversationId: String
    public var url: String
    public var title: String
    public var document: Int
    public var geometry: Int
    public var viewport: BrowserViewport
    public var controlGeneration: Int
    public var holder: BrowserHolder
    public var takenOver: Bool
    public var agentWaiting: Bool
    public var back: Bool
    public var forward: Bool
    public var loading: Bool
    public var closed: Bool?

    public init(
        pageId: String,
        pageLife: Int = 1,
        conversationId: String,
        url: String = "",
        title: String = "",
        document: Int = 1,
        geometry: Int = 1,
        viewport: BrowserViewport = BrowserViewport(),
        controlGeneration: Int = 1,
        holder: BrowserHolder = BrowserHolder(),
        takenOver: Bool = false,
        agentWaiting: Bool = false,
        back: Bool = false,
        forward: Bool = false,
        loading: Bool = false,
        closed: Bool? = nil
    ) {
        self.pageId = pageId
        self.pageLife = pageLife
        self.conversationId = conversationId
        self.url = url
        self.title = title
        self.document = document
        self.geometry = geometry
        self.viewport = viewport
        self.controlGeneration = controlGeneration
        self.holder = holder
        self.takenOver = takenOver
        self.agentWaiting = agentWaiting
        self.back = back
        self.forward = forward
        self.loading = loading
        self.closed = closed
    }

    enum CodingKeys: String, CodingKey {
        case pageId, pageLife, conversationId, url, title, document, geometry, viewport
        case controlGeneration, holder, takenOver, agentWaiting, back, forward, loading, closed
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        pageId = try c.decode(String.self, forKey: .pageId)
        pageLife = Int(c.number(.pageLife) ?? 0)
        conversationId = c.lenient(String.self, .conversationId) ?? ""
        url = c.lenient(String.self, .url) ?? ""
        title = c.lenient(String.self, .title) ?? ""
        document = Int(c.number(.document) ?? 0)
        geometry = Int(c.number(.geometry) ?? 0)
        viewport = c.lenient(BrowserViewport.self, .viewport) ?? BrowserViewport()
        controlGeneration = Int(c.number(.controlGeneration) ?? 0)
        holder = c.lenient(BrowserHolder.self, .holder) ?? BrowserHolder()
        takenOver = c.lenient(Bool.self, .takenOver) ?? false
        agentWaiting = c.lenient(Bool.self, .agentWaiting) ?? false
        back = c.lenient(Bool.self, .back) ?? false
        forward = c.lenient(Bool.self, .forward) ?? false
        loading = c.lenient(Bool.self, .loading) ?? false
        closed = c.lenient(Bool.self, .closed)
    }

    public var isClosed: Bool { closed == true }

    /// Short display label: page title, else host from URL, else "Browser".
    public var displayTitle: String {
        let clean = title.trimmingCharacters(in: .whitespacesAndNewlines)
        if !clean.isEmpty { return clean }
        if let parsed = URL(string: url), let host = parsed.host, !host.isEmpty {
            return host.replacingOccurrences(of: "^www\\.", with: "", options: .regularExpression)
        }
        return "Browser"
    }
}

public struct BrowserYou: Codable, Equatable, Sendable {
    public var computer: String
    public var window: String
}

public struct BrowserStatesAnswer: Decodable, Sendable {
    public var states: [BrowserPageState]
    public var you: BrowserYou?

    enum CodingKeys: String, CodingKey { case states, you }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        states = c.lossy(BrowserPageState.self, .states)
        you = c.lenient(BrowserYou.self, .you)
    }
}

// MARK: - Live Page Stream Framing (`packages/contracts/src/browser-remote.ts`)

/// Opens a live picture stream (`x-cadrega-page` base64url JSON).
public struct BrowserPageOpen: Encodable, Equatable, Sendable {
    public var mode: String = "picture"
    public var stream: String
    public var conversationId: String
    public var pageId: String
    public var pageLife: Int
    public var width: Int
    public var height: Int

    public init(stream: String = UUID().uuidString.lowercased(), conversationId: String, pageId: String, pageLife: Int, width: Int, height: Int) {
        self.stream = stream
        self.conversationId = conversationId
        self.pageId = pageId
        self.pageLife = pageLife
        self.width = max(1, min(8192, width))
        self.height = max(1, min(8192, height))
    }

    /// Base64url encoding without padding (matching `encodePageOpen` in `browser-door.ts`).
    public func encodedBase64URL() throws -> String {
        let data = try JSONEncoder().encode(self)
        return data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}

public struct BrowserPoint: Codable, Equatable, Sendable {
    public var x: Double
    public var y: Double
    public init(x: Double, y: Double) { self.x = x; self.y = y }
}

public struct BrowserDimensions: Codable, Equatable, Sendable {
    public var width: Double
    public var height: Double
    public init(width: Double, height: Double) { self.width = width; self.height = height }
}

public struct BrowserFrameHeader: Codable, Equatable, Sendable {
    public var stream: String
    public var frameId: Int
    public var pageId: String
    public var pageLife: Int
    public var document: Int
    public var geometry: Int
    public var css: BrowserDimensions
    public var image: BrowserDimensions
    public var cursor: BrowserPoint?
}

/// Decoded binary message from the Mac's `/browser-page` stream (after the bridge strips the 4-byte outer length).
public enum BrowserStreamMessage: Equatable, Sendable {
    case frame(BrowserFrameHeader, Data)
    case end(reason: String)
    case json(String)

    public static let kindJSON: UInt8 = 1
    public static let kindFrame: UInt8 = 2

    public static func decode(_ payload: Data) -> BrowserStreamMessage? {
        guard let kind = payload.first else { return nil }
        let body = payload.dropFirst()
        switch kind {
        case kindJSON:
            guard let obj = try? JSONDecoder().decode(JSONValue.self, from: Data(body)),
                  let t = obj["t"]?.string else { return nil }
            if t == "end" {
                return .end(reason: obj["reason"]?.string ?? "closed")
            }
            return .json(t)
        case kindFrame:
            guard body.count >= 4 else { return nil }
            let start = body.startIndex
            let b0 = UInt32(body[start])
            let b1 = UInt32(body[body.index(start, offsetBy: 1)])
            let b2 = UInt32(body[body.index(start, offsetBy: 2)])
            let b3 = UInt32(body[body.index(start, offsetBy: 3)])
            let headerLen = Int((b0 << 24) | (b1 << 16) | (b2 << 8) | b3)
            let headerStart = body.index(start, offsetBy: 4)
            guard headerLen > 0, body.count >= 4 + headerLen else { return nil }
            let headerEnd = body.index(headerStart, offsetBy: headerLen)
            let headerData = Data(body[headerStart..<headerEnd])
            guard let header = try? JSONDecoder().decode(BrowserFrameHeader.self, from: headerData) else { return nil }
            let imageData = Data(body[headerEnd...])
            return .frame(header, imageData)
        default:
            return nil
        }
    }

    public static func ackData(frameId: Int) -> Data {
        var out = Data([kindJSON])
        let json = #"{"t":"ack","frameId":\#(frameId)}"#
        out.append(contentsOf: json.utf8)
        return out
    }

    public static func sizeData(width: Int, height: Int) -> Data {
        var out = Data([kindJSON])
        let w = max(1, min(8192, width))
        let h = max(1, min(8192, height))
        let json = #"{"t":"size","width":\#(w),"height":\#(h)}"#
        out.append(contentsOf: json.utf8)
        return out
    }
}

// MARK: - PiP Deck Geometry, Ordering & Throw Physics (`apps/renderer/src/pip/deck.ts`)

public enum PipCorner: String, CaseIterable, Codable, Hashable, Sendable {
    case topLeft = "top-left"
    case topRight = "top-right"
    case bottomLeft = "bottom-left"
    case bottomRight = "bottom-right"

    public var isLeft: Bool { self == .topLeft || self == .bottomLeft }
    public var isTop: Bool { self == .topLeft || self == .topRight }
}

/// A card shown in the floating PiP deck.
public struct PipCardEntry: Identifiable, Hashable, Sendable {
    public var id: String { pageId }
    public var pageId: String
    public var pageLife: Int
    public var conversationId: String
    public var title: String
    public var url: String
    public var ownerTitle: String?
    public var ownerProvider: ProviderID?
    public var width: Double
    public var height: Double
    public var activeAt: Double
    public var agentWaiting: Bool
    public var loading: Bool

    public init(
        pageId: String,
        pageLife: Int = 1,
        conversationId: String,
        title: String,
        url: String = "",
        ownerTitle: String? = nil,
        ownerProvider: ProviderID? = nil,
        width: Double = 1280,
        height: Double = 800,
        activeAt: Double = 0,
        agentWaiting: Bool = false,
        loading: Bool = false
    ) {
        self.pageId = pageId
        self.pageLife = pageLife
        self.conversationId = conversationId
        self.title = title
        self.url = url
        self.ownerTitle = ownerTitle
        self.ownerProvider = ownerProvider
        self.width = max(1, width)
        self.height = max(1, height)
        self.activeAt = activeAt
        self.agentWaiting = agentWaiting
        self.loading = loading
    }
}

public struct PipSpringParams: Equatable, Sendable {
    public var stiffness: Double
    public var damping: Double
    public init(stiffness: Double, damping: Double) {
        self.stiffness = stiffness
        self.damping = damping
    }
}

/// Pure geometry and spring parameters ported 1:1 from Desktop `apps/renderer/src/pip/deck.ts` & `PipDeck.tsx`.
public enum PipDeckLayout {
    public static let maxVisible = 5
    public static let mobileMargin: CGFloat = 14
    public static let mobileFanX: CGFloat = 16
    public static let mobileFanY: CGFloat = 13
    public static let mobileObstacleGap: CGFloat = 12
    public static let mobileLongestSide: CGFloat = 176

    /// Exact Desktop entrance spring (`PipDeck.tsx`: stiffness 185, damping 18).
    public static let enterSpring = PipSpringParams(stiffness: 185, damping: 18)

    /// Exact Desktop drag/release springs (`deck.ts` `SPRING`), softer for cards further back (`depth`).
    public static func dragSpring(depth: Int) -> PipSpringParams {
        if depth <= 0 { return PipSpringParams(stiffness: 900, damping: 55) }
        let d = Double(depth)
        return PipSpringParams(stiffness: 260 / (1 + 0.18 * d), damping: 32 / (1 + 0.08 * d))
    }

    public static func releaseSpring(depth: Int) -> PipSpringParams {
        if depth <= 0 { return PipSpringParams(stiffness: 320, damping: 42) }
        let d = Double(depth)
        return PipSpringParams(stiffness: 150 / (1 + 0.18 * d), damping: 30 / (1 + 0.08 * d))
    }

    /// Card size: longest side equals `longestSide`, preserving viewport aspect ratio.
    public static func cardSize(width: Double, height: Double, longestSide: CGFloat = mobileLongestSide) -> CGSize {
        let w = max(1, width)
        let h = max(1, height)
        let ratio = Double(longestSide) / max(w, h)
        return CGSize(width: max(1, round(w * ratio)), height: max(1, round(h * ratio)))
    }

    /// Bounding size of the whole fanned deck.
    public static func deckBox(sizes: [CGSize], fanX: CGFloat = mobileFanX, fanY: CGFloat = mobileFanY) -> CGSize {
        var maxW: CGFloat = 0
        var maxH: CGFloat = 0
        for (i, s) in sizes.enumerated() {
            maxW = max(maxW, s.width + CGFloat(i) * fanX)
            maxH = max(maxH, s.height + CGFloat(i) * fanY)
        }
        return CGSize(width: maxW, height: maxH)
    }

    public static func cornerPoint(area: CGRect, corner: PipCorner, margin: CGFloat = mobileMargin) -> CGPoint {
        CGPoint(
            x: corner.isLeft ? area.minX + margin : area.maxX - margin,
            y: corner.isTop ? area.minY + margin : area.maxY - margin
        )
    }

    /// Top-left origin of card `index` hanging from `point` in `corner` (fanned inward toward center).
    public static func restOrigin(corner: PipCorner, point: CGPoint, size: CGSize, index: Int, fanX: CGFloat = mobileFanX, fanY: CGFloat = mobileFanY) -> CGPoint {
        let i = CGFloat(index)
        return CGPoint(
            x: corner.isLeft ? point.x + i * fanX : point.x - size.width - i * fanX,
            y: corner.isTop ? point.y + i * fanY : point.y - size.height - i * fanY
        )
    }

    /// Corner anchor shifted vertically away from floating obstacles (at most 6 passes, matching `deck.ts`).
    public static func anchor(area: CGRect, corner: PipCorner, deck: CGSize, obstacles: [CGRect] = [], margin: CGFloat = mobileMargin, obstacleGap: CGFloat = mobileObstacleGap) -> CGPoint {
        var point = cornerPoint(area: area, corner: corner, margin: margin)
        let grown = obstacles
            .filter { $0.width > 0 && $0.height > 0 }
            .map { $0.insetBy(dx: -obstacleGap, dy: -obstacleGap) }
        for _ in 0..<6 {
            let box = CGRect(
                x: corner.isLeft ? point.x : point.x - deck.width,
                y: corner.isTop ? point.y : point.y - deck.height,
                width: deck.width,
                height: deck.height
            )
            guard let hit = grown.first(where: { $0.intersects(box) }) else { break }
            point.y = corner.isTop ? hit.maxY : hit.minY
        }
        // Keep inside the safe area even if obstacles push too far.
        if corner.isTop {
            point.y = min(point.y, max(area.minY + margin, area.maxY - margin - deck.height))
        } else {
            point.y = max(point.y, min(area.maxY - margin, area.minY + margin + deck.height))
        }
        return point
    }

    /// Resting top-left origins for every card in the deck.
    public static func restingTargets(
        area: CGRect,
        corner: PipCorner,
        sizes: [CGSize],
        obstacles: [CGRect] = [],
        margin: CGFloat = mobileMargin,
        fanX: CGFloat = mobileFanX,
        fanY: CGFloat = mobileFanY,
        obstacleGap: CGFloat = mobileObstacleGap
    ) -> [CGPoint] {
        let point = anchor(area: area, corner: corner, deck: deckBox(sizes: sizes, fanX: fanX, fanY: fanY), obstacles: obstacles, margin: margin, obstacleGap: obstacleGap)
        return sizes.enumerated().map { idx, size in
            restOrigin(corner: corner, point: point, size: size, index: idx, fanX: fanX, fanY: fanY)
        }
    }

    /// Target corner after dragging & releasing (`apps/renderer/src/pip/deck.ts` `landing`).
    public static func landing(
        area: CGRect,
        front: CGRect,
        velocity: CGVector,
        fallback: PipCorner,
        deck: CGSize? = nil,
        obstacles: [CGRect] = [],
        margin: CGFloat = mobileMargin,
        obstacleGap: CGFloat = mobileObstacleGap
    ) -> PipCorner {
        let speed = hypot(velocity.dx, velocity.dy)
        let t = min(0.45, max(0.18, speed / 3600.0))
        let px = front.minX + velocity.dx * 0.55 * t
        let py = front.minY + velocity.dy * 0.55 * t
        let deckSize = deck ?? front.size
        var best = fallback
        var bestScore = CGFloat.greatestFiniteMagnitude
        for corner in PipCorner.allCases {
            let point = anchor(area: area, corner: corner, deck: deckSize, obstacles: obstacles, margin: margin, obstacleGap: obstacleGap)
            let r = restOrigin(corner: corner, point: point, size: front.size, index: 0, fanX: 0, fanY: 0)
            let dx = r.x - front.minX
            let dy = r.y - front.minY
            let distFromFront = max(1, hypot(dx, dy))
            let toward: CGFloat = speed > 0 ? ((dx * velocity.dx + dy * velocity.dy) / distFromFront / speed) : 0
            let score = hypot(r.x - px, r.y - py) - speed * toward * 0.12
            if score < bestScore {
                bestScore = score
                best = corner
            }
        }
        return best
    }

    /// Cap the deck at 5 cards (`maxVisible`), keeping the front card and the 4 most recently active behind it.
    public static func deckCards(_ cards: [PipCardEntry], frontConversationID: String) -> (shown: [PipCardEntry], more: Int) {
        guard cards.count > maxVisible else { return (cards, 0) }
        let first = cards[0]
        let rest = Array(cards.dropFirst())
        let orderIndex = Dictionary(uniqueKeysWithValues: cards.enumerated().map { ($1.id, $0) })
        let chosen = Set(
            rest.sorted { a, b in
                if a.activeAt != b.activeAt { return a.activeAt > b.activeAt }
                let aOwn = a.conversationId == frontConversationID ? 0 : 1
                let bOwn = b.conversationId == frontConversationID ? 0 : 1
                if aOwn != bOwn { return aOwn < bOwn }
                return (orderIndex[a.id] ?? 0) < (orderIndex[b.id] ?? 0)
            }
            .prefix(maxVisible - 1)
            .map(\.id)
        )
        let shown = [first] + rest.filter { chosen.contains($0.id) }
        return (shown, max(0, cards.count - shown.count))
    }

    /// Chat ids in this chat's Orchestra tree (itself + started child chats), plus labels for child chats.
    public static func chatTree(
        front: String,
        conversations: [Conversation],
        executions: [ExecutionSummary]
    ) -> (ids: Set<String>, labels: [String: (title: String, provider: ProviderID?)]) {
        var ids: Set<String> = front.isEmpty ? [] : [front]
        var labels: [String: (title: String, provider: ProviderID?)] = [:]
        // Child chats from Conversation.orchestra.parent (any depth).
        var childrenByParent: [String: [Conversation]] = [:]
        for chat in conversations where chat.bot == nil {
            if let parent = chat.orchestra?.parent, !parent.isEmpty {
                childrenByParent[parent, default: []].append(chat)
            }
        }
        var stack = [front]
        while let current = stack.popLast() {
            for child in childrenByParent[current] ?? [] where ids.insert(child.id).inserted {
                labels[child.id] = (child.displayTitle, child.provider)
                stack.append(child.id)
            }
        }
        // Also include live Orchestra executions whose child chat might not be in the sidebar snapshot yet.
        for exec in executions {
            if let started = exec.chat, !started.id.isEmpty, started.id != front {
                ids.insert(started.id)
                if labels[started.id] == nil {
                    let label = (started.title?.isEmpty == false ? started.title! : exec.name)
                    labels[started.id] = (label, started.provider)
                }
            }
        }
        return (ids, labels)
    }
}
