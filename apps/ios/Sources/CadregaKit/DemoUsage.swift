import Foundation

/// Sample usage for the sample Macs: a working week across their accounts, hour by hour, with
/// limits in every state (fine, running low, used up), read through the same decoders as a core's
/// answers. The same day always gives the same figures.
public enum DemoUsage {
    struct Account {
        var key: String
        var provider: String
        /// How much of the day's work it does, and the hours it likes.
        var weight: Double
        var peak: Int
        /// Dollars and tokens for an hour of its work.
        var hourCost: Double
        var hourTokens: Double
    }

    static func accounts(for computerID: String) -> [Account] {
        computerID == "demo-mac-mini"
            ? [Account(key: "codex:default", provider: "codex", weight: 1.0, peak: 2, hourCost: 3.1, hourTokens: 2_600_000),
               Account(key: "claude:default", provider: "claude", weight: 0.35, peak: 16, hourCost: 5.2, hourTokens: 1_500_000)]
            : [Account(key: "claude:default", provider: "claude", weight: 1.0, peak: 11, hourCost: 6.4, hourTokens: 1_900_000),
               Account(key: "claude:lavoro", provider: "claude", weight: 0.55, peak: 15, hourCost: 6.4, hourTokens: 1_700_000),
               Account(key: "codex:default", provider: "codex", weight: 0.7, peak: 17, hourCost: 2.8, hourTokens: 2_400_000),
               Account(key: "grok:default", provider: "grok", weight: 0.16, peak: 21, hourCost: 1.2, hourTokens: 600_000)]
    }

    /// A number in 0…1 that a text always gives.
    static func noise(_ text: String) -> Double {
        var hash: UInt64 = 1_469_598_103_934_665_603
        for byte in text.utf8 { hash = (hash ^ UInt64(byte)) &* 1_099_511_628_211 }
        return Double(hash % 10_000) / 10_000
    }

    /// The minutes an account works in an hour of a day: a hump round its own peak, quiet at
    /// night, lighter at the weekend, and nothing in the hours still to come.
    static func minutes(_ account: Account, day: String, hour: Int, now: Date, timeZone: TimeZone) -> Double {
        let today = UsageDays.localDay(now, timeZone: timeZone)
        guard day <= today else { return 0 }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        if day == today, hour > calendar.component(.hour, from: now) { return 0 }
        let weekday = UsageDays.weekday(day)
        let weekend = weekday == 0 || weekday == 6 ? 0.35 : 1.0
        let distance = Double(min(abs(hour - account.peak), 24 - abs(hour - account.peak)))
        let hump = exp(-distance * distance / 14)
        let wobble = 0.45 + noise("\(account.key)|\(day)|\(hour)") * 0.9
        let dayMood = 0.6 + noise("\(account.key)|\(day)") * 0.8
        let value = 52 * account.weight * hump * wobble * dayMood * weekend
        return value < 2.5 ? 0 : min(58, value)
    }

    static func part(_ account: Account, minutes: Double) -> [String: JSONValue] {
        ["tokens": .number((account.hourTokens * minutes / 60).rounded()), "cost": .number(account.hourCost * minutes / 60), "activeMs": .number((minutes * 60_000).rounded())]
    }

    static func start(of day: String, hour: Int, timeZone: TimeZone) -> Double {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let pieces = day.split(separator: "-").compactMap { Int($0) }
        guard pieces.count == 3, let date = calendar.date(from: DateComponents(year: pieces[0], month: pieces[1], day: pieces[2], hour: hour)) else { return 0 }
        return date.timeIntervalSince1970 * 1000
    }

    static func days(from since: String, to until: String) -> [String] {
        var out: [String] = []
        var day = since
        while day <= until, out.count < 400 {
            out.append(day)
            day = UsageDays.plus(day, 1)
        }
        return out
    }

    /// `usage.report` of a sample Mac.
    public static func report(for computerID: String, sinceDay: String, untilDay: String, resolution: String, timeZone: String, metric: UsageMetric, groupBy: String? = nil, limit: Int? = nil, now: Date = Date()) -> UsageReport {
        let zone = TimeZone(identifier: timeZone) ?? .current
        let accounts = accounts(for: computerID)
        var points: [JSONValue] = []
        var perAccount: [String: Double] = [:]
        var active = 0.0
        for day in days(from: sinceDay, to: untilDay) {
            var dayParts: [String: Double] = [:]
            var dayActive = 0.0
            for hour in 0..<24 {
                var parts: [String: JSONValue] = [:]
                var longest = 0.0, sum = 0.0
                for account in accounts {
                    let worked = minutes(account, day: day, hour: hour, now: now, timeZone: zone)
                    guard worked > 0 else { continue }
                    parts[account.key] = .object(part(account, minutes: worked))
                    dayParts[account.key, default: 0] += worked
                    perAccount[account.key, default: 0] += worked
                    longest = max(longest, worked)
                    sum += worked
                }
                // Accounts overlap in an hour: the union is less than their sum.
                let union = min(60, longest + (sum - longest) * 0.4)
                dayActive += union
                if resolution == "hour" {
                    points.append(["start": .number(start(of: day, hour: hour, timeZone: zone)), "day": .string(day), "hour": .number(Double(hour)), "parts": .object(parts), "activeMs": .number((union * 60_000).rounded())])
                }
            }
            active += dayActive
            if resolution != "hour" {
                var parts: [String: JSONValue] = [:]
                for account in accounts {
                    if let worked = dayParts[account.key] { parts[account.key] = .object(part(account, minutes: worked)) }
                }
                points.append(["start": .number(start(of: day, hour: 0, timeZone: zone)), "day": .string(day), "parts": .object(parts), "activeMs": .number((dayActive * 60_000).rounded())])
            }
        }
        let agent = perAccount.values.reduce(0, +)
        let total = figures(accounts: accounts, perAccount: perAccount, activeMinutes: active, agentMinutes: agent)
        var rows: [JSONValue] = []
        if let groupBy {
            rows = self.rows(for: computerID, groupBy: groupBy, accounts: accounts, perAccount: perAccount, activeMinutes: active, metric: metric)
            if let limit { rows = Array(rows.prefix(limit)) }
        }
        let series: [JSONValue] = accounts.filter { perAccount[$0.key] != nil }.map { ["key": .string($0.key), "provider": .string($0.provider), "instanceId": .string($0.key)] }
        let object: JSONValue = [
            "sinceDay": .string(sinceDay), "untilDay": .string(untilDay), "timeZone": .string(zone.identifier), "resolution": .string(resolution),
            "total": total, "series": .array(series), "points": .array(points), "rows": .array(rows), "rowCount": .number(Double(rows.count)),
            "coverage": .array(accounts.map { ["provider": .string($0.provider), "instanceId": .string($0.key), "since": .number(now.timeIntervalSince1970 * 1000 - 90 * 86_400_000), "files": 412, "gone": 37] }),
            "pricing": ["source": "bundled", "fetchedAt": .null, "unpricedModels": []],
            "scannedAt": .number(now.timeIntervalSince1970 * 1000 - 120_000), "scanning": false,
        ]
        return (try? object.decode(UsageReport.self)) ?? UsageReport(sinceDay: sinceDay, untilDay: untilDay, timeZone: zone.identifier, resolution: resolution, total: UsageFigures(), series: [], points: [])
    }

    static func figures(accounts: [Account], perAccount: [String: Double], activeMinutes: Double, agentMinutes: Double) -> JSONValue {
        var tokens = 0.0, cost = 0.0
        for account in accounts {
            let worked = perAccount[account.key] ?? 0
            tokens += account.hourTokens * worked / 60
            cost += account.hourCost * worked / 60
        }
        let runs = (agentMinutes / 9).rounded()
        return [
            "tokens": ["input": .number((tokens * 0.07).rounded()), "cachedInput": .number((tokens * 0.84).rounded()), "cacheWrite": .number((tokens * 0.05).rounded()), "output": .number((tokens * 0.04).rounded()), "reasoning": .number((tokens * 0.015).rounded())],
            "cost": .number(cost), "unpriced": 0, "cacheSavings": .number(cost * 2.6), "runs": .number(runs),
            "agentMs": .number((agentMinutes * 1.6 * 60_000).rounded()), "activeMs": .number((activeMinutes * 60_000).rounded()),
            "sessions": .number(max(agentMinutes > 0 ? 1 : 0, (runs / 3.4).rounded())),
        ]
    }

    /// The chats or the projects of a sample Mac, sharing the period's work, the largest first.
    static func rows(for computerID: String, groupBy: String, accounts: [Account], perAccount: [String: Double], activeMinutes: Double, metric: UsageMetric) -> [JSONValue] {
        let mini = computerID == "demo-mac-mini"
        let chats: [(id: String, label: String, cwd: String, account: String, share: Double)] = mini
            ? [("m2", "Pipeline video 4K", "/Users/studio/render-farm", "codex:default", 0.52), ("m1", "Backup notturno dei render", "/Users/studio/render-farm", "codex:default", 0.27),
               ("m3", "Archivio foto: deduplicazione", "/Users/studio/archivio", "claude:default", 0.21)]
            : [("p1", "Liquid Glass per la tab bar", "/Users/demo/Projects/Atlas", "claude:default", 0.34), ("p2", "Rivedi la migrazione wire 4", "/Users/demo/Projects/Atlas", "codex:default", 0.22),
               ("p3", "Teaser 3.5: musica e titoli", "/Users/demo/Projects/Orion", "claude:lavoro", 0.18), ("p4", "Hero del sito, quarta passata", "/Users/demo/Projects/Orion", "grok:default", 0.09),
               ("p6", "Bot Ricercatore", "bots", "claude:default", 0.11), ("p5", "Idee per il nome della release", "chats", "claude:lavoro", 0.06)]
        let agent = perAccount.values.reduce(0, +)
        guard agent > 0 else { return [] }
        func row(id: String, label: String, detail: String?, cwd: String?, account: String?, share: Double) -> (Double, JSONValue) {
            let scaled = Dictionary(uniqueKeysWithValues: accounts.map { ($0.key, (perAccount[$0.key] ?? 0) * share) })
            let figures = figures(accounts: accounts, perAccount: scaled, activeMinutes: activeMinutes * share, agentMinutes: agent * share)
            var object: [String: JSONValue] = ["id": .string(id), "label": .string(label), "models": [], "lastAt": .number(Date().timeIntervalSince1970 * 1000), "figures": figures]
            if let detail { object["detail"] = .string(detail) }
            if let cwd { object["cwd"] = .string(cwd) }
            if let account {
                object["instanceId"] = .string(account)
                object["provider"] = .string(String(account.prefix { $0 != ":" }))
                object["conversationId"] = .string(id)
                object["environment"] = "cadrega"
            }
            return (share, .object(object))
        }
        if groupBy == "project" {
            var shares: [String: Double] = [:]
            var order: [String] = []
            for chat in chats {
                if shares[chat.cwd] == nil { order.append(chat.cwd) }
                shares[chat.cwd, default: 0] += chat.share
            }
            return order.map { row(id: $0, label: UsageFormat.projectName($0), detail: $0.hasPrefix("/") ? $0 : nil, cwd: $0.hasPrefix("/") ? $0 : nil, account: nil, share: shares[$0] ?? 0) }
                .sorted { $0.0 > $1.0 }.map(\.1)
        }
        return chats.map { row(id: $0.id, label: $0.label, detail: UsageFormat.projectName($0.cwd), cwd: $0.cwd, account: $0.account, share: $0.share) }
            .sorted { $0.0 > $1.0 }.map(\.1)
    }

    /// `usage.snapshot` of a sample Mac: a dial in every state.
    public static func snapshot(for computerID: String, now: Date = Date()) -> UsageSnapshot {
        let at = now.timeIntervalSince1970 * 1000
        func window(_ id: String, _ kind: String, _ used: Double, resetsIn hours: Double, minutes: Double) -> JSONValue {
            ["id": .string(id), "kind": .string(kind), "usedPercent": .number(used), "resetsAt": .number(at + hours * 3_600_000), "windowMinutes": .number(minutes)]
        }
        func account(_ id: String, _ provider: String, plan: String, windows: [JSONValue], tickets: Double = 0, today: Double, week: Double) -> JSONValue {
            var limits: [String: JSONValue] = ["checkedAt": .number(at - 180_000), "source": "probe", "windows": .array(windows), "plan": .string(plan)]
            if tickets > 0 { limits["resetCredits"] = .number(tickets) }
            return ["instanceId": .string(id), "provider": .string(provider), "limits": .object(limits), "tokens": ["today": .number(today), "week": .number(week)]]
        }
        let accounts: [JSONValue] = computerID == "demo-mac-mini"
            ? [account("codex:default", "codex", plan: "pro", windows: [window("primary", "session", 38, resetsIn: 3.4, minutes: 300), window("secondary", "weekly", 61, resetsIn: 74, minutes: 10_080)], tickets: 1, today: 9_400_000, week: 71_000_000),
               account("claude:default", "claude", plan: "Claude Pro", windows: [window("seven_day", "weekly", 22, resetsIn: 120, minutes: 10_080)], today: 2_100_000, week: 12_600_000)]
            : [account("claude:default", "claude", plan: "Claude Max", windows: [window("five_hour", "session", 46, resetsIn: 2.2, minutes: 300), window("seven_day", "weekly", 58, resetsIn: 92, minutes: 10_080)], today: 14_200_000, week: 96_000_000),
               account("claude:lavoro", "claude", plan: "Claude Max", windows: [window("five_hour", "session", 84, resetsIn: 1.1, minutes: 300), window("seven_day", "weekly", 71, resetsIn: 50, minutes: 10_080)], today: 8_900_000, week: 61_000_000),
               account("codex:default", "codex", plan: "pro", windows: [window("primary", "session", 100, resetsIn: 0.7, minutes: 300), window("secondary", "weekly", 44, resetsIn: 110, minutes: 10_080)], tickets: 2, today: 11_300_000, week: 80_500_000),
               ["instanceId": "grok:default", "provider": "grok", "limits": ["checkedAt": .number(at - 600_000), "source": "probe", "windows": [], "unavailable": ["reason": "unsupported"]], "tokens": ["today": 900_000, "week": 4_300_000]]]
        let object: JSONValue = ["accounts": .array(accounts), "scannedAt": .number(at - 120_000), "scanning": false, "timeZone": .string(TimeZone.current.identifier)]
        return (try? object.decode(UsageSnapshot.self)) ?? UsageSnapshot()
    }
}
