import Foundation

// Usage of a Computer's provider accounts, as its core reports it (packages/contracts usage.ts):
// the subscription windows of each account (`usage.snapshot`) and time, tokens and cost per hour
// or day, per account and per chat or project (`usage.report`). Read leniently: a field the core
// adds or leaves out never fails the whole answer.

/// One rolling allowance: Codex's five hours or week, Claude's, Grok's credits.
public struct UsageWindow: Decodable, Hashable, Sendable, Identifiable {
    /// Stable per provider: primary/secondary (Codex), five_hour/seven_day (Claude), credits (Grok).
    public var id: String
    /// "session", "weekly", "monthly" or "other".
    public var kind: String
    /// Share used, 0–100.
    public var usedPercent: Double
    /// When it refills, ms since the epoch.
    public var resetsAt: Double?
    public var windowMinutes: Double?
    /// Set on a window that counts one model alone (Claude's per-model week).
    public var model: String?

    public init(id: String, kind: String, usedPercent: Double, resetsAt: Double? = nil, windowMinutes: Double? = nil, model: String? = nil) {
        self.id = id
        self.kind = kind
        self.usedPercent = usedPercent
        self.resetsAt = resetsAt
        self.windowMinutes = windowMinutes
        self.model = model
    }

    enum CodingKeys: String, CodingKey { case id, kind, usedPercent, resetsAt, windowMinutes, model }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        kind = c.lenient(String.self, .kind) ?? "other"
        usedPercent = c.number(.usedPercent) ?? 0
        resetsAt = c.number(.resetsAt)
        windowMinutes = c.number(.windowMinutes)
        model = c.lenient(String.self, .model)
    }

    /// Share left, 0–100, rounded as the gauges show it (`leftPercent`).
    public var leftPercent: Int { Int((100 - max(0, min(100, usedPercent))).rounded()) }
    public var headroom: UsageHeadroom { UsageHeadroom(left: leftPercent) }
}

/// How much is left, as a colour says it (`headroomOf`).
public enum UsageHeadroom: String, Sendable, Equatable {
    case ok, low, critical, exhausted

    public init(left: Int) {
        self = left <= 0 ? .exhausted : left <= 10 ? .critical : left <= 25 ? .low : .ok
    }

    /// The gauges draw three: fine, running low (amber), and nothing left (red).
    public var isWarning: Bool { self == .low || self == .critical }
}

public struct UsageLimits: Decodable, Hashable, Sendable {
    public struct Unavailable: Decodable, Hashable, Sendable {
        /// "unsupported", "signedOut" or "failed".
        public var reason: String
        public var message: String?
        public init(reason: String, message: String? = nil) {
            self.reason = reason
            self.message = message
        }
    }

    public var checkedAt: Double
    /// "live", "probe" or "transcript".
    public var source: String
    public var windows: [UsageWindow]
    public var plan: String?
    /// Codex resets banked on the account.
    public var resetCredits: Int
    /// The last read failed; these are the last good windows.
    public var stale: Bool
    public var unavailable: Unavailable?

    public init(checkedAt: Double, source: String = "probe", windows: [UsageWindow], plan: String? = nil, resetCredits: Int = 0, stale: Bool = false, unavailable: Unavailable? = nil) {
        self.checkedAt = checkedAt
        self.source = source
        self.windows = windows
        self.plan = plan
        self.resetCredits = resetCredits
        self.stale = stale
        self.unavailable = unavailable
    }

    enum CodingKeys: String, CodingKey { case checkedAt, source, windows, plan, resetCredits, stale, unavailable }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        checkedAt = c.number(.checkedAt) ?? 0
        source = c.lenient(String.self, .source) ?? "probe"
        windows = c.lossy(UsageWindow.self, .windows)
        plan = c.lenient(String.self, .plan)
        resetCredits = Int(max(0, c.number(.resetCredits) ?? 0))
        stale = c.lenient(Bool.self, .stale) ?? false
        unavailable = c.lenient(Unavailable.self, .unavailable)
    }
}

public struct UsageAccount: Decodable, Hashable, Sendable, Identifiable {
    public struct Tokens: Decodable, Hashable, Sendable {
        public var today: Double
        public var week: Double
        enum CodingKeys: String, CodingKey { case today, week }
        public init(today: Double, week: Double) {
            self.today = today
            self.week = week
        }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            today = c.number(.today) ?? 0
            week = c.number(.week) ?? 0
        }
    }

    public var instanceId: String
    public var provider: ProviderID
    public var limits: UsageLimits?
    public var tokens: Tokens?
    /// Other instances signed in to the same account: one capacity, shared.
    public var sharedWith: [String]

    public var id: String { instanceId }

    public init(instanceId: String, provider: ProviderID, limits: UsageLimits? = nil, tokens: Tokens? = nil, sharedWith: [String] = []) {
        self.instanceId = instanceId
        self.provider = provider
        self.limits = limits
        self.tokens = tokens
        self.sharedWith = sharedWith
    }

    enum CodingKeys: String, CodingKey { case instanceId, provider, limits, tokens, sharedWith }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        instanceId = try c.decode(String.self, forKey: .instanceId)
        provider = c.lenient(ProviderID.self, .provider) ?? ProviderID(String(instanceId.prefix { $0 != ":" }))
        limits = c.lenient(UsageLimits.self, .limits)
        tokens = c.lenient(Tokens.self, .tokens)
        sharedWith = c.lenient([String].self, .sharedWith) ?? []
    }
}

/// `usage.snapshot`: every account's limits and today's tokens.
public struct UsageSnapshot: Decodable, Hashable, Sendable {
    public var accounts: [UsageAccount]
    /// When the transcripts were last read; nil before the first scan.
    public var scannedAt: Double?
    public var scanning: Bool
    /// The core's zone, where "today" is counted.
    public var timeZone: String

    public init(accounts: [UsageAccount] = [], scannedAt: Double? = nil, scanning: Bool = false, timeZone: String = "UTC") {
        self.accounts = accounts
        self.scannedAt = scannedAt
        self.scanning = scanning
        self.timeZone = timeZone
    }

    enum CodingKeys: String, CodingKey { case accounts, scannedAt, scanning, timeZone }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        accounts = c.lossy(UsageAccount.self, .accounts)
        scannedAt = c.number(.scannedAt)
        scanning = c.lenient(Bool.self, .scanning) ?? false
        timeZone = c.lenient(String.self, .timeZone) ?? "UTC"
    }

    public func account(_ instanceID: String) -> UsageAccount? { accounts.first { $0.instanceId == instanceID } }
}

// MARK: The report

public enum UsageMetric: String, CaseIterable, Identifiable, Sendable {
    case time, tokens, cost
    public var id: String { rawValue }
    public var title: String {
        switch self {
        case .time: "Tempo"
        case .tokens: "Token"
        case .cost: "Costo"
        }
    }
}

public struct UsageTokenCounts: Decodable, Hashable, Sendable {
    /// Input not served from cache.
    public var input: Double
    public var cachedInput: Double
    public var cacheWrite: Double
    /// Includes reasoning.
    public var output: Double
    public var reasoning: Double

    public init(input: Double = 0, cachedInput: Double = 0, cacheWrite: Double = 0, output: Double = 0, reasoning: Double = 0) {
        self.input = input
        self.cachedInput = cachedInput
        self.cacheWrite = cacheWrite
        self.output = output
        self.reasoning = reasoning
    }

    enum CodingKeys: String, CodingKey { case input, cachedInput, cacheWrite, output, reasoning }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        input = c.number(.input) ?? 0
        cachedInput = c.number(.cachedInput) ?? 0
        cacheWrite = c.number(.cacheWrite) ?? 0
        output = c.number(.output) ?? 0
        reasoning = c.number(.reasoning) ?? 0
    }

    /// Everything processed (`tokenTotal`).
    public var total: Double { input + cachedInput + cacheWrite + output }
}

/// What one slice of the history amounts to.
public struct UsageFigures: Decodable, Hashable, Sendable {
    public var tokens: UsageTokenCounts
    /// API estimate in US dollars.
    public var cost: Double
    /// Tokens of models without a known price, left out of `cost`.
    public var unpriced: Double
    /// What the cache saved against uncached input, in dollars.
    public var cacheSavings: Double
    public var runs: Int
    /// Sum of the turns' durations: parallel turns add up.
    public var agentMs: Double
    /// Time with at least one turn running.
    public var activeMs: Double
    public var sessions: Int

    public init(tokens: UsageTokenCounts = UsageTokenCounts(), cost: Double = 0, unpriced: Double = 0, cacheSavings: Double = 0, runs: Int = 0, agentMs: Double = 0, activeMs: Double = 0, sessions: Int = 0) {
        self.tokens = tokens
        self.cost = cost
        self.unpriced = unpriced
        self.cacheSavings = cacheSavings
        self.runs = runs
        self.agentMs = agentMs
        self.activeMs = activeMs
        self.sessions = sessions
    }

    enum CodingKeys: String, CodingKey { case tokens, cost, unpriced, cacheSavings, runs, agentMs, activeMs, sessions }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        tokens = c.lenient(UsageTokenCounts.self, .tokens) ?? UsageTokenCounts()
        cost = c.number(.cost) ?? 0
        unpriced = c.number(.unpriced) ?? 0
        cacheSavings = c.number(.cacheSavings) ?? 0
        runs = Int(c.number(.runs) ?? 0)
        agentMs = c.number(.agentMs) ?? 0
        activeMs = c.number(.activeMs) ?? 0
        sessions = Int(c.number(.sessions) ?? 0)
    }

    public func value(_ metric: UsageMetric) -> Double {
        switch metric {
        case .time: activeMs
        case .tokens: tokens.total
        case .cost: cost
        }
    }
}

/// One series of the charts: an account (instance), or a harness outside Cadrega.
public struct UsageSeries: Decodable, Hashable, Sendable, Identifiable {
    public var key: String
    public var provider: String
    public var instanceId: String?
    public var id: String { key }

    public init(key: String, provider: String, instanceId: String? = nil) {
        self.key = key
        self.provider = provider
        self.instanceId = instanceId
    }

    enum CodingKeys: String, CodingKey { case key, provider, instanceId }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        key = try c.decode(String.self, forKey: .key)
        provider = c.lenient(String.self, .provider) ?? String(key.prefix { $0 != ":" })
        instanceId = c.lenient(String.self, .instanceId)
    }
}

/// A series' share of one bucket.
public struct UsagePart: Decodable, Hashable, Sendable {
    public var tokens: Double
    public var cost: Double
    public var activeMs: Double

    public init(tokens: Double = 0, cost: Double = 0, activeMs: Double = 0) {
        self.tokens = tokens
        self.cost = cost
        self.activeMs = activeMs
    }

    enum CodingKeys: String, CodingKey { case tokens, cost, activeMs }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        tokens = c.number(.tokens) ?? 0
        cost = c.number(.cost) ?? 0
        activeMs = c.number(.activeMs) ?? 0
    }

    public func value(_ metric: UsageMetric) -> Double {
        switch metric {
        case .time: activeMs
        case .tokens: tokens
        case .cost: cost
        }
    }
}

/// One bucket of a chart: an hour of a day, or a day of a week.
public struct UsagePoint: Decodable, Hashable, Sendable, Identifiable {
    /// Start of the bucket, ms since the epoch, in the report's zone.
    public var start: Double
    /// `YYYY-MM-DD` of the bucket's first day.
    public var day: String
    /// For hours, the hour 0–23.
    public var hour: Int?
    public var parts: [String: UsagePart]
    /// Active time over every series (a union, not a sum).
    public var activeMs: Double

    public var id: String { hour.map { "\(day)-\($0)" } ?? day }

    public init(start: Double, day: String, hour: Int? = nil, parts: [String: UsagePart] = [:], activeMs: Double = 0) {
        self.start = start
        self.day = day
        self.hour = hour
        self.parts = parts
        self.activeMs = activeMs
    }

    enum CodingKeys: String, CodingKey { case start, day, hour, parts, activeMs }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        start = c.number(.start) ?? 0
        day = try c.decode(String.self, forKey: .day)
        hour = c.number(.hour).map { Int($0) }
        parts = c.lenient([String: UsagePart].self, .parts) ?? [:]
        activeMs = c.number(.activeMs) ?? 0
    }

    /// The bucket's height for a metric: the sum of the series drawn.
    public func total(_ metric: UsageMetric, keys: [String]) -> Double {
        keys.reduce(0) { $0 + (parts[$1]?.value(metric) ?? 0) }
    }
}

/// A row of a grouping: a chat, a project, an account, a model.
public struct UsageRow: Decodable, Hashable, Sendable, Identifiable {
    public var id: String
    public var label: String
    public var detail: String?
    public var provider: String?
    public var instanceId: String?
    public var conversationId: String?
    public var environment: String?
    /// Project folder (a Cadrega chat's `cwd`, or a native session's).
    public var cwd: String?
    public var models: [String]
    public var lastAt: Double
    public var figures: UsageFigures
    public var isBot: Bool

    public init(id: String, label: String, detail: String? = nil, provider: String? = nil, instanceId: String? = nil, conversationId: String? = nil, environment: String? = nil, cwd: String? = nil, models: [String] = [], lastAt: Double = 0, figures: UsageFigures = UsageFigures(), isBot: Bool = false) {
        self.id = id
        self.label = label
        self.detail = detail
        self.provider = provider
        self.instanceId = instanceId
        self.conversationId = conversationId
        self.environment = environment
        self.cwd = cwd
        self.models = models
        self.lastAt = lastAt
        self.figures = figures
        self.isBot = isBot
    }

    enum CodingKeys: String, CodingKey { case id, label, detail, provider, instanceId, conversationId, environment, cwd, models, lastAt, figures, bot }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        label = c.lenient(String.self, .label) ?? ""
        detail = c.lenient(String.self, .detail)
        provider = c.lenient(String.self, .provider)
        instanceId = c.lenient(String.self, .instanceId)
        conversationId = c.lenient(String.self, .conversationId)
        environment = c.lenient(String.self, .environment)
        cwd = c.lenient(String.self, .cwd)
        models = c.lenient([String].self, .models) ?? []
        lastAt = c.number(.lastAt) ?? 0
        figures = c.lenient(UsageFigures.self, .figures) ?? UsageFigures()
        isBot = c.lenient(JSONValue.self, .bot)?.object != nil
    }
}

public struct UsageCoverage: Decodable, Hashable, Sendable {
    public var provider: String
    public var instanceId: String?
    /// Oldest record kept, ms since the epoch; nil when nothing was read.
    public var since: Double?
    public var files: Int
    public var gone: Int

    enum CodingKeys: String, CodingKey { case provider, instanceId, since, files, gone }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        provider = c.lenient(String.self, .provider) ?? ""
        instanceId = c.lenient(String.self, .instanceId)
        since = c.number(.since)
        files = Int(c.number(.files) ?? 0)
        gone = Int(c.number(.gone) ?? 0)
    }
}

/// `usage.report`: time, tokens and cost of [sinceDay, untilDay], per bucket and per row.
public struct UsageReport: Decodable, Hashable, Sendable {
    public var sinceDay: String
    public var untilDay: String
    public var timeZone: String
    /// "hour", "day", "week" or "month".
    public var resolution: String
    public var total: UsageFigures
    public var series: [UsageSeries]
    public var points: [UsagePoint]
    /// Only when asked for, sorted by the requested metric, at most `limit`.
    public var rows: [UsageRow]
    /// Rows before the limit.
    public var rowCount: Int
    public var coverage: [UsageCoverage]
    public var scannedAt: Double?
    public var scanning: Bool

    public init(sinceDay: String, untilDay: String, timeZone: String, resolution: String, total: UsageFigures, series: [UsageSeries], points: [UsagePoint], rows: [UsageRow] = [], rowCount: Int? = nil, coverage: [UsageCoverage] = [], scannedAt: Double? = nil, scanning: Bool = false) {
        self.sinceDay = sinceDay
        self.untilDay = untilDay
        self.timeZone = timeZone
        self.resolution = resolution
        self.total = total
        self.series = series
        self.points = points
        self.rows = rows
        self.rowCount = rowCount ?? rows.count
        self.coverage = coverage
        self.scannedAt = scannedAt
        self.scanning = scanning
    }

    enum CodingKeys: String, CodingKey { case sinceDay, untilDay, timeZone, resolution, total, series, points, rows, rowCount, coverage, scannedAt, scanning }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        sinceDay = try c.decode(String.self, forKey: .sinceDay)
        untilDay = try c.decode(String.self, forKey: .untilDay)
        timeZone = c.lenient(String.self, .timeZone) ?? "UTC"
        resolution = c.lenient(String.self, .resolution) ?? "day"
        total = c.lenient(UsageFigures.self, .total) ?? UsageFigures()
        series = c.lossy(UsageSeries.self, .series)
        points = c.lossy(UsagePoint.self, .points)
        rows = c.lossy(UsageRow.self, .rows)
        rowCount = Int(c.number(.rowCount) ?? Double(rows.count))
        coverage = c.lossy(UsageCoverage.self, .coverage)
        scannedAt = c.number(.scannedAt)
        scanning = c.lenient(Bool.self, .scanning) ?? false
    }

    /// Each series' whole value in the report, the largest first: the legend.
    public func legend(_ metric: UsageMetric) -> [(key: String, value: Double)] {
        var per: [String: Double] = [:]
        for point in points {
            for (key, part) in point.parts { per[key, default: 0] += part.value(metric) }
        }
        return per.filter { $0.value > 0 }.sorted { ($0.value, $1.key) > ($1.value, $0.key) }.map { (key: $0.key, value: $0.value) }
    }
}

// MARK: Formatting (apps/renderer UsageActivity.tsx, UsageMenu.tsx)

public enum UsageFormat {
    private static func grouped(_ value: Double, fraction: Int = 0) -> String {
        let formatter = NumberFormatter()
        formatter.numberStyle = .decimal
        formatter.locale = Locale(identifier: "en_US")
        formatter.minimumFractionDigits = fraction
        formatter.maximumFractionDigits = fraction
        return formatter.string(from: NSNumber(value: value)) ?? "\(value)"
    }

    /// JavaScript's `Math.round`: halves go up.
    private static func jsRound(_ value: Double) -> Double { (value + 0.5).rounded(.down) }

    /// A number with one or two decimals, without the zeros a whole one would end in.
    private static func trimmed(_ value: Double, digits: Int) -> String {
        var text = String(format: "%.\(digits)f", value)
        if text.contains(".") {
            let zeros = String(repeating: "0", count: digits)
            if text.hasSuffix("." + zeros) { text.removeLast(digits + 1) }
        }
        return text
    }

    /// "2 h 17 min", "46 min", "<1 min"; past a hundred hours, hours only.
    public static func durationLabel(_ ms: Double) -> String {
        let minutes = Int(jsRound(ms / 60_000))
        if minutes < 1 { return ms > 0 ? "<1 min" : "0 min" }
        let h = minutes / 60, m = minutes % 60
        if h >= 100 { return "\(grouped(Double(h))) h" }
        return h > 0 ? (m > 0 ? "\(h) h \(m) min" : "\(h) h") : "\(minutes) min"
    }

    /// 980, 12K, 4.2M, 1.02B.
    public static func countLabel(_ n: Double) -> String {
        if n < 1000 { return String(Int(jsRound(n))) }
        let (value, unit): (Double, String) = n >= 1e9 ? (n / 1e9, "B") : n >= 1e6 ? (n / 1e6, "M") : (n / 1e3, "K")
        let digits = unit == "B" && value < 10 ? 2 : 1
        return "\(value >= 100 ? String(Int(jsRound(value))) : trimmed(value, digits: digits))\(unit)"
    }

    /// "$96.47"; from ten thousand, whole dollars.
    public static func dollarLabel(_ n: Double) -> String {
        n >= 10_000 ? "$\(grouped(jsRound(n)))" : "$\(grouped(n, fraction: 2))"
    }

    public static func label(_ value: Double, _ metric: UsageMetric) -> String {
        switch metric {
        case .time: durationLabel(value)
        case .tokens: countLabel(value)
        case .cost: dollarLabel(value)
        }
    }

    /// A round top for an axis: whole steps of time, 1/2/2.5/5 × 10ⁿ otherwise.
    public static func niceMax(_ value: Double, _ metric: UsageMetric) -> Double {
        if metric == .time {
            let steps: [Double] = [15, 30, 60, 120, 180, 240, 360, 480, 720, 960, 1440, 2880, 5760, 11_520, 23_040].map { $0 * 60_000 }
            return steps.first { $0 >= value } ?? (value / 86_400_000).rounded(.up) * 86_400_000
        }
        if value <= 0 { return 1 }
        let e = pow(10, floor(log10(value)))
        return [1, 2, 2.5, 5, 10].map { $0 * e }.first { $0 >= value } ?? 10 * e
    }

    /// The axis' own short words: "2 h", "30 min", "$5", "$3K", "4.2M".
    public static func axisLabel(_ value: Double, _ metric: UsageMetric) -> String {
        switch metric {
        case .time: value >= 3_600_000 ? "\(Int(jsRound(value / 3_600_000))) h" : "\(Int(jsRound(value / 60_000))) min"
        case .cost: value >= 1000 ? "$\(Int(jsRound(value / 1000)))K" : "$\(Int(jsRound(value)))"
        case .tokens: countLabel(value)
        }
    }

    /// The big figure's second line.
    public static func summary(_ total: UsageFigures, _ metric: UsageMetric) -> String {
        switch metric {
        case .time:
            "\(durationLabel(total.agentMs)) lavoro agenti · \(total.runs) run · \(total.sessions) chat"
        case .tokens:
            "\(countLabel(total.tokens.cachedInput)) in cache · \(countLabel(total.tokens.input)) non in cache · \(countLabel(total.tokens.output)) output"
        case .cost:
            "Stima API · la cache ha risparmiato \(dollarLabel(total.cacheSavings))" + (total.unpriced > 0 ? " · \(countLabel(total.unpriced)) token senza prezzo" : "")
        }
    }

    /// When a window refills: "17:12" today, "gio 21:20" within the week, "4 ott" later (`resetLabel`).
    public static func resetLabel(_ at: Double, now: Double, calendar: Calendar = .current) -> String {
        let date = Date(timeIntervalSince1970: at / 1000), today = Date(timeIntervalSince1970: now / 1000)
        var style = Date.FormatStyle(locale: Locale(identifier: "it_IT"), calendar: calendar, timeZone: calendar.timeZone)
        let parts = calendar.dateComponents([.hour, .minute], from: date)
        let time = String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
        if calendar.isDate(date, inSameDayAs: today) { return time }
        if at - now < 6 * 86_400_000 {
            style = style.weekday(.abbreviated)
            return "\(date.formatted(style)) \(time)"
        }
        return date.formatted(style.day().month(.abbreviated))
    }

    /// «Aggiornato 3 min fa».
    public static func agoLabel(_ at: Double, now: Double) -> String {
        let minutes = Int(((now - at) / 60_000).rounded(.down))
        if minutes < 1 { return "adesso" }
        if minutes < 60 { return "\(minutes) min fa" }
        let hours = minutes / 60
        return hours < 24 ? "\(hours) h fa" : "\(hours / 24) g fa"
    }

    /// A project's name as a row writes it (`projectName`).
    public static func projectName(_ path: String?) -> String {
        guard let path, !path.isEmpty, path != "none" else { return "Nessuna cartella" }
        switch path {
        case "bots": return "Bot"
        case "chats": return "Chat"
        case "temp": return "Cartelle temporanee"
        default: return (path as NSString).lastPathComponent
        }
    }
}

// MARK: Days

/// Days as the core names them (`YYYY-MM-DD`), counted without a clock: a day is a date, not 24 hours.
public enum UsageDays {
    private static var utc: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        return calendar
    }

    /// Today in a zone, as the core counts it.
    public static func localDay(_ date: Date = Date(), timeZone: TimeZone = .current) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 1970, parts.month ?? 1, parts.day ?? 1)
    }

    /// Noon UTC of a day: safe to ask its weekday and its number.
    static func noon(_ day: String) -> Date? {
        let pieces = day.split(separator: "-").compactMap { Int($0) }
        guard pieces.count == 3 else { return nil }
        return utc.date(from: DateComponents(year: pieces[0], month: pieces[1], day: pieces[2], hour: 12))
    }

    public static func plus(_ day: String, _ days: Int) -> String {
        guard let date = noon(day), let moved = utc.date(byAdding: .day, value: days, to: date) else { return day }
        return localDay(moved, timeZone: TimeZone(identifier: "UTC")!)
    }

    /// 0 Sunday … 6 Saturday.
    public static func weekday(_ day: String) -> Int {
        guard let date = noon(day) else { return 0 }
        return utc.component(.weekday, from: date) - 1
    }

    /// The Monday of a day's week.
    public static func mondayOf(_ day: String) -> String { plus(day, -((weekday(day) + 6) % 7)) }

    /// The seven days of a day's week, Monday first.
    public static func week(of day: String) -> [String] {
        let monday = mondayOf(day)
        return (0..<7).map { plus(monday, $0) }
    }

    static let letters = ["D", "L", "M", "M", "G", "V", "S"]
    static let names = ["Domenica", "Lunedì", "Martedì", "Mercoledì", "Giovedì", "Venerdì", "Sabato"]
    static let months = ["gen", "feb", "mar", "apr", "mag", "giu", "lug", "ago", "set", "ott", "nov", "dic"]

    /// A weekday's letter under its bar: L M M G V S D.
    public static func letter(_ day: String) -> String { letters[weekday(day)] }

    /// "4 dic".
    public static func short(_ day: String) -> String {
        guard let date = noon(day) else { return day }
        let parts = utc.dateComponents([.day, .month], from: date)
        return "\(parts.day ?? 1) \(months[(parts.month ?? 1) - 1])"
    }

    /// "Oggi, 4 dic", "Ieri, 3 dic", "Martedì, 1 dic".
    public static func title(_ day: String, today: String) -> String {
        let name = day == today ? "Oggi" : day == plus(today, -1) ? "Ieri" : names[weekday(day)]
        return "\(name), \(short(day))"
    }

    /// One day forward or back, never past today.
    public static func step(_ day: String, _ direction: Int, today: String) -> String {
        let next = plus(day, direction)
        return next <= today ? next : day
    }
}

// MARK: Gauges (UsageMenu.tsx `gaugeOf`, `Figure`)

/// An account's dial: the five hours over the top, the week (or month) round the rest.
public struct UsageGauge: Equatable, Sendable {
    /// The session window (five hours).
    public var short: UsageWindow?
    /// The longer one: a week; a month on Free and Go; credits.
    public var long: UsageWindow?
    /// A verified Ultra account: no five hours at all.
    public var unlimited: Bool
    /// Nothing to show, and why, in the person's words.
    public var off: String?
    /// Codex's banked resets.
    public var tickets: Int

    public enum Shape: Equatable, Sendable { case off, dual, whole }

    /// Two arcs when there is a session window (or none by plan); one whole arc for a week alone.
    public var shape: Shape {
        if off != nil { return .off }
        return short != nil || unlimited ? .dual : .whole
    }

    public init(account: UsageAccount?, provider: ProviderID) {
        let limits = account?.limits
        let own = (limits?.windows ?? []).filter { $0.model == nil }
        short = own.first { $0.kind == "session" }
        long = own.first { $0.kind == "weekly" } ?? own.first { $0.kind == "monthly" } ?? own.first { $0.kind == "other" }
        let reason: String? = if let unavailable = limits?.unavailable, limits?.windows.isEmpty == true {
            unavailable.reason
        } else if limits == nil || (short == nil && long == nil) {
            "unread"
        } else {
            nil
        }
        off = reason.map { reason -> String in
            if provider == .meta { return "Non riportato" }
            switch reason {
            case "signedOut": return "Disconnesso"
            case "unsupported": return UsageGauge.planLabel(limits?.plan) == "API key" ? "Fatturazione API" : "Non riportato"
            default: return "Non letto"
            }
        }
        unlimited = short == nil && UsageGauge.planLabel(limits?.plan) == "Ultra" && limits?.windows.isEmpty == false
        tickets = limits?.resetCredits ?? 0
    }

    /// What runs out first: the window with the least left.
    public var binding: UsageWindow? {
        [short, long].compactMap { $0 }.min { $0.leftPercent < $1.leftPercent }
    }

    /// The dial's figure: what is left of what runs out first, or when it comes back.
    public func figure(now: Double, calendar: Calendar = .current) -> (text: String, headroom: UsageHeadroom?) {
        if let off { return (off, nil) }
        guard let first = binding else { return ("–", nil) }
        let state = first.headroom
        if state == .exhausted, let resetsAt = first.resetsAt {
            return ("torna \(UsageFormat.resetLabel(resetsAt, now: now, calendar: calendar))", state)
        }
        return ("\(first.leftPercent)%", state)
    }

    private static let planNames: [String: String] = [
        "prolite": "Pro 5x", "promax": "Pro Max", "self_serve_business_prolite": "Business", "self_serve_business_usage_based": "Business",
        "ent26": "Enterprise", "enterprise_cbp_automation": "Enterprise", "enterprise_cbp_usage_based": "Enterprise", "unknown": "",
    ]

    /// A plan in one wording (`planLabel`): "Claude Ultra" and "max" both read as the plan's name.
    public static func planLabel(_ plan: String?) -> String {
        var value = plan?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        for prefix in ["claude ", "chatgpt "] where value.lowercased().hasPrefix(prefix) {
            value = String(value.dropFirst(prefix.count)).trimmingCharacters(in: .whitespaces)
        }
        if let known = planNames[value.lowercased()] { return known }
        return value.split(whereSeparator: { $0 == "_" || $0.isWhitespace }).map { $0.prefix(1).uppercased() + $0.dropFirst() }.joined(separator: " ")
    }

    // The dial's geometry, in degrees from the top, clockwise (UsageMenu.tsx `TOP`, `GAP`).

    /// An arc of the dial: where it starts and ends, in degrees from the top, and which way it
    /// runs. What is left of a window is drawn from its start.
    public struct Arc: Equatable, Sendable {
        public var from: Double
        public var to: Double
        public var clockwise: Bool
        /// The angle it sweeps, in degrees.
        public var sweep: Double {
            let raw = clockwise ? to - from : from - to
            return raw < 0 ? raw + 360 : raw
        }
    }

    /// The five hours' arc spans ±`top` round the top; `gap` between it and the week's.
    public static let top: Double = 42
    public static let gap: Double = 24
    /// The five hours: over the top, clockwise.
    public static let hoursArc = Arc(from: -top, to: top, clockwise: true)
    /// The week: round the bottom, from the upper left to the upper right.
    public static let weekArc = Arc(from: 360 - top - gap, to: top + gap, clockwise: false)
    /// A window alone (a week, a month): the whole circle but a gap at the top.
    public static let wholeArc = Arc(from: 360 - gap / 2, to: gap / 2, clockwise: false)

    /// The share of an arc that is drawn for what is left: none at all once nothing is.
    public static func fill(_ window: UsageWindow) -> Double { Double(window.leftPercent) / 100 }
}

// MARK: Colours of the series (UsageActivity.tsx `OWN`, `GREY`)

/// A series as its bars and its legend show it.
public struct UsageSeriesStyle: Hashable, Sendable {
    public var key: String
    public var name: String
    public var provider: ProviderID
    /// The bar's colour by night and by day, 0xRRGGBB.
    public var dark: UInt32
    public var light: UInt32
    public var preset: ProviderPreset?
}

public enum UsagePalette {
    static let own: [String: (UInt32, UInt32)] = [
        "claude": (0xC6785C, 0xB0603F), "codex": (0x838AFF, 0x5D56D8), "grok": (0xE6E6E6, 0x3A3A3A),
        "meta": (0x459CFF, 0x1F6FE0), "antigravity": (0xE2A543, 0xA26A12),
        // OpenCode's monolith: its frame by night and by day (T3 Code's two-tone mark).
        "opencode": (0xF1ECEC, 0x211E1E),
        // Mistral's own orange (`PRESETS` mistral: mark, light mark).
        "mistral": (0xFF8205, 0xC94F00),
    ]
    static let grey: (UInt32, UInt32) = (0x8A8A8A, 0x707070)

    /// A series' name and colours: its account's own colour where the Mac lists the account, its
    /// provider's otherwise, grey for one nobody knows.
    public static func style(_ key: String, entries: [ProviderEntry]) -> UsageSeriesStyle {
        let entry = entries.first { $0.id == key }
        let provider = entry?.provider ?? ProviderID(String(key.prefix { $0 != ":" }))
        let colours = entry?.preset.map { ($0.mark, $0.light.mark) } ?? own[provider.rawValue] ?? grey
        let name = entry?.name ?? (provider == .codex && key.contains(":") && key != "codex:default" ? "Codex (rimosso)" : provider.label)
        return UsageSeriesStyle(key: key, name: name, provider: provider, dark: colours.0, light: colours.1, preset: entry?.preset)
    }

    /// The series of the charts in the picker's order, the ones it does not list after, by name.
    public static func keys(_ reports: [UsageReport?], entries: [ProviderEntry]) -> [String] {
        var all = Set<String>()
        for report in reports { for series in report?.series ?? [] { all.insert(series.key) } }
        let order = entries.map(\.id)
        return all.sorted { a, b in
            let (x, y) = (order.firstIndex(of: a) ?? 99, order.firstIndex(of: b) ?? 99)
            return x != y ? x < y : a < b
        }
    }
}

/// A chart's shape, worked out once: each bar's height by series, the axis' top, the average.
public struct UsageChartModel: Equatable, Sendable {
    public struct Bar: Equatable, Sendable, Identifiable {
        public var id: String
        public var day: String
        public var hour: Int?
        /// Each series' value, in the order they stack from the bottom.
        public var parts: [(key: String, value: Double)]
        public var total: Double

        public static func == (a: Bar, b: Bar) -> Bool {
            a.id == b.id && a.total == b.total && a.parts.map(\.key) == b.parts.map(\.key) && a.parts.map(\.value) == b.parts.map(\.value)
        }
    }

    public var bars: [Bar]
    public var max: Double
    /// The mean of the days up to today; 0 when not asked for.
    public var average: Double

    public init(points: [UsagePoint], keys: [String], metric: UsageMetric, averageUpTo today: String? = nil) {
        bars = points.map { point in
            let parts = keys.compactMap { key -> (key: String, value: Double)? in
                guard let value = point.parts[key]?.value(metric), value > 0 else { return nil }
                return (key: key, value: value)
            }
            return Bar(id: point.id, day: point.day, hour: point.hour, parts: parts, total: parts.reduce(0) { $0 + $1.value })
        }
        max = UsageFormat.niceMax(Swift.max(1, bars.map(\.total).max() ?? 0), metric)
        if let today {
            let past = bars.filter { $0.day <= today }
            average = past.isEmpty ? 0 : past.reduce(0) { $0 + $1.total } / Double(past.count)
        } else {
            average = 0
        }
    }
}
