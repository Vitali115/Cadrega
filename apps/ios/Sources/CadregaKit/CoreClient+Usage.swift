import Foundation

// Usage (packages/contracts usage.ts `usageCommands`): the accounts' limits, a read asked anew,
// and the history as a report of time, tokens and cost.

extension CoreClient {
    /// Every account's limits and today's tokens, as the core last read them; nil on a core without usage.
    public func usageSnapshot() async throws -> UsageSnapshot {
        try await callOptional("usage.snapshot", as: UsageSnapshot.self) ?? UsageSnapshot()
    }

    /// Reads what is older than a few minutes (limits, new transcript lines); `force` reads again
    /// now. Answered at once with what is known: the new values are in the next snapshot.
    public func usageRefresh(force: Bool = false) async throws {
        try await perform("usage.refresh", force ? ["force": true] : [:])
    }

    /// Time, tokens and cost of [sinceDay, untilDay] (`YYYY-MM-DD`), per bucket of `resolution`
    /// ("hour", "day", "week", "month") and, when `groupBy` is given, per row of that grouping.
    public func usageReport(sinceDay: String, untilDay: String, resolution: String, timeZone: String, metric: String, groupBy: String? = nil, limit: Int? = nil) async throws -> UsageReport {
        try await call("usage.report", Self.usageReportParams(sinceDay: sinceDay, untilDay: untilDay, resolution: resolution, timeZone: timeZone, metric: metric, groupBy: groupBy, limit: limit), timeout: 90)
    }

    static func usageReportParams(sinceDay: String, untilDay: String, resolution: String, timeZone: String, metric: String, groupBy: String?, limit: Int?) -> [String: JSONValue] {
        var params: [String: JSONValue] = [
            "sinceDay": .string(sinceDay), "untilDay": .string(untilDay), "resolution": .string(resolution),
            "timeZone": .string(timeZone), "metric": .string(metric),
        ]
        if let groupBy { params["groupBy"] = .string(groupBy) }
        if let limit { params["limit"] = .number(Double(min(max(limit, 1), 1000))) }
        return params
    }
}

// What the Usage sheet asks of a Computer: its core, or the sample data of a Mac of kind `preview`.
extension Computer {
    public func usageSnapshot() async throws -> UsageSnapshot {
        if kind == .preview { return DemoUsage.snapshot(for: id) }
        guard let client else { throw CoreError.offline }
        return try await client.usageSnapshot()
    }

    public func usageRefresh(force: Bool = false) async throws {
        if kind == .preview { return }
        guard let client else { throw CoreError.offline }
        try await client.usageRefresh(force: force)
    }

    public func usageReport(sinceDay: String, untilDay: String, resolution: String, timeZone: String = TimeZone.current.identifier, metric: UsageMetric, groupBy: String? = nil, limit: Int? = nil) async throws -> UsageReport {
        if kind == .preview {
            return DemoUsage.report(for: id, sinceDay: sinceDay, untilDay: untilDay, resolution: resolution, timeZone: timeZone, metric: metric, groupBy: groupBy, limit: limit)
        }
        guard let client else { throw CoreError.offline }
        return try await client.usageReport(sinceDay: sinceDay, untilDay: untilDay, resolution: resolution, timeZone: timeZone, metric: metric.rawValue, groupBy: groupBy, limit: limit)
    }

    /// Its accounts as the picker lists and colours them: the charts' names and colours.
    public var providerEntries: [ProviderEntry] {
        guard let catalog else { return [] }
        return ProviderEntry.entries(catalog: catalog, prefs: providerPrefs ?? ProviderPrefs())
    }
}
