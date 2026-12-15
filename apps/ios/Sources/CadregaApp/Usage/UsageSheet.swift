import SwiftUI

/// Usage, as Screen Time shows a day: the time, the tokens or the cost of a day on a Mac, the week
/// it belongs to with its average, the day hour by hour, who did it (each account in its own
/// colour), then what is left of every account's five hours and week, and the chats or projects
/// the day went to. Every figure is the Mac's own (`usage.snapshot`, `usage.report`).
struct UsageSheet: View {
    /// The Mac it opens on; nil: the one new chats start on.
    var computerID: String?

    @Environment(ComputerHub.self) private var hub
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme
    @AppStorage("usage.metric") private var metricName = UsageMetric.time.rawValue
    @AppStorage("usage.grouping") private var grouping = "chat"
    @State private var pickedComputer: String?
    @State private var day = UsageDays.localDay()
    @State private var snapshot: UsageSnapshot?
    @State private var dayReport: UsageReport?
    @State private var weekReport: UsageReport?
    @State private var failure: String?
    @State private var loading = false
    @State private var refreshing = false
    @State private var reloads = 0
    @State private var showsOthers = false

    private var metric: UsageMetric { UsageMetric(rawValue: metricName) ?? .time }
    private var computer: Computer? {
        (pickedComputer ?? computerID).flatMap { hub.computer($0) } ?? hub.defaultComputer
    }
    private var today: String { UsageDays.localDay() }
    private var dark: Bool { scheme == .dark }

    private struct Question: Hashable {
        var computer: String?
        var day: String
        var metric: String
        var grouping: String
        var reloads: Int
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            ScrollView {
                VStack(spacing: 14) {
                    GlassSegmented(selection: Binding(get: { metric }, set: { metricName = $0.rawValue }), options: UsageMetric.allCases, label: \.title)
                    if let computer {
                        if let failure, dayReport == nil {
                            unavailable(failure)
                        } else {
                            mainCard(computer)
                            limitsCard(computer)
                            breakdownCard(computer)
                        }
                    } else {
                        unavailable("Collega un Mac per vedere il suo utilizzo.")
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 6)
                .padding(.bottom, 28)
                .animation(.snappy(duration: 0.28), value: dayReport)
                .animation(.snappy(duration: 0.28), value: weekReport)
            }
            .scrollIndicators(.hidden)
        }
        .background(Color.canvas)
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .presentationBackground(Color.canvas)
        .task(id: Question(computer: computer?.id, day: day, metric: metricName, grouping: grouping, reloads: reloads)) { await load() }
        .task(id: computer?.id) {
            // Opening is looking: the core reads what is older than a few minutes.
            try? await computer?.usageRefresh()
        }
        .sensoryFeedback(.selection, trigger: day)
    }

    // MARK: Header

    private var header: some View {
        HStack(spacing: 10) {
            Text("Usage")
                .font(.system(size: 28, weight: .semibold))
                .foregroundStyle(Color.ink)
                .accessibilityAddTraits(.isHeader)
            if hub.computers.count > 1, let computer {
                Menu {
                    ForEach(hub.computers) { other in
                        Button { pickedComputer = other.id } label: {
                            Label(other.isOnline ? other.name : "\(other.name) · non collegato", systemImage: other.id == computer.id ? "checkmark" : other.symbol)
                        }
                    }
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: computer.symbol).font(.system(size: 12, weight: .medium))
                        Text(DevicePill.shortName(computer.name)).font(.system(size: 14, weight: .medium)).lineLimit(1)
                        Image(systemName: "chevron.up.chevron.down").font(.system(size: 9, weight: .semibold)).foregroundStyle(Color.inkSecondary)
                    }
                    .foregroundStyle(Color.ink)
                    .padding(.horizontal, 11)
                    .frame(height: 32)
                    .background(Color.tile, in: .capsule)
                    .contentShape(.capsule)
                }
                .accessibilityLabel("Mac: \(computer.name)")
            }
            Spacer(minLength: 4)
            round("arrow.clockwise", label: "Leggi di nuovo", spinning: refreshing) { Task { await refresh() } }
            round("xmark", label: "Chiudi") { dismiss() }
        }
        .padding(.horizontal, 20)
        .padding(.top, 22)
        .padding(.bottom, 10)
    }

    private func round(_ symbol: String, label: String, spinning: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(Color.ink)
                .symbolEffect(.rotate, isActive: spinning)
                .frame(width: 36, height: 36)
                .contentShape(.circle)
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.interactive(), in: .circle)
        .accessibilityLabel(label)
    }

    // MARK: The day

    private func mainCard(_ computer: Computer) -> some View {
        let entries = computer.providerEntries
        let keys = UsagePalette.keys([weekReport, dayReport], entries: entries)
        let colour: (String) -> Color = { key in
            let style = UsagePalette.style(key, entries: entries)
            return Color(hex: dark ? style.dark : style.light)
        }
        return card {
            dayRow
            VStack(alignment: .leading, spacing: 3) {
                Text(dayReport.map { UsageFormat.label($0.total.value(metric), metric) } ?? "–")
                    .font(.system(size: 40, weight: .semibold))
                    .foregroundStyle(Color.ink)
                    .contentTransition(.numericText())
                    .minimumScaleFactor(0.6)
                    .lineLimit(1)
                Text(dayReport.map { UsageFormat.summary($0.total, metric) } ?? " ")
                    .font(.system(size: 13))
                    .foregroundStyle(Color.inkSecondary)
                    .lineLimit(2)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, 2)
            .accessibilityElement(children: .combine)
            if let week = weekReport {
                let model = UsageChartModel(points: week.points, keys: keys, metric: metric, averageUpTo: today)
                UsageBarChart(
                    model: model, metric: metric, height: 104, barWidth: 0.56, colour: colour,
                    label: { bar, _ in UsageDays.letter(bar.day) }, centred: true,
                    ticks: Array(model.bars.indices), dim: model.bars.firstIndex { $0.day == day }, average: true,
                    spoken: { "\(UsageDays.title($0.day, today: today)): \(UsageFormat.label($0.total, metric))" },
                    onPick: { bar in
                        guard bar.day <= today else { return }
                        withAnimation(.snappy) { day = bar.day }
                    })
                    .padding(.top, 10)
            }
            if let hours = dayReport {
                let model = UsageChartModel(points: hours.points, keys: keys, metric: metric)
                UsageBarChart(
                    model: model, metric: metric, height: 68, barWidth: 0.74, colour: colour,
                    label: { bar, _ in [0, 6, 12, 18].contains(bar.hour ?? -1) ? "\(bar.hour ?? 0)" : "" }, centred: false,
                    ticks: [0, 6, 12, 18], dim: nil, average: false,
                    spoken: { "Ore \($0.hour ?? 0): \(UsageFormat.label($0.total, metric))" })
                    .padding(.top, 8)
            }
            legend(entries: entries, colour: colour)
        }
        .overlay(alignment: .topTrailing) {
            if loading { ProgressView().controlSize(.small).padding(16) }
        }
    }

    private var dayRow: some View {
        HStack(spacing: 6) {
            step("chevron.left", label: "Giorno precedente", enabled: true) { day = UsageDays.plus(day, -1) }
            Text(UsageDays.title(day, today: today))
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(Color.ink)
                .contentTransition(.opacity)
                .frame(maxWidth: .infinity)
            if day != today {
                Button { withAnimation(.snappy) { day = today } } label: {
                    Text("Oggi")
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(Color.ink)
                        .padding(.horizontal, 10)
                        .frame(height: 28)
                        .background(Color.tileRaised, in: .capsule)
                }
                .buttonStyle(.plain)
                .transition(.scale(scale: 0.8).combined(with: .opacity))
            }
            step("chevron.right", label: "Giorno successivo", enabled: day < today) { day = UsageDays.step(day, 1, today: today) }
        }
    }

    private func step(_ symbol: String, label: String, enabled: Bool, action: @escaping () -> Void) -> some View {
        Button { withAnimation(.snappy) { action() } } label: {
            Image(systemName: symbol)
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(enabled ? Color.ink : Color.inkTertiary)
                .frame(width: 32, height: 32)
                .background(Color.tileRaised, in: .circle)
                .contentShape(.circle)
        }
        .buttonStyle(.plain)
        .disabled(!enabled)
        .accessibilityLabel(label)
    }

    /// Who did the day: each account's colour, name and share.
    @ViewBuilder private func legend(entries: [ProviderEntry], colour: @escaping (String) -> Color) -> some View {
        let rows = Array((dayReport?.legend(metric) ?? []).prefix(6))
        if rows.isEmpty {
            if dayReport != nil {
                Text("Niente in questo giorno.")
                    .font(.system(size: 13))
                    .foregroundStyle(Color.inkSecondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.top, 10)
            }
        } else {
            LazyVGrid(columns: [GridItem(.flexible(), spacing: 14), GridItem(.flexible())], alignment: .leading, spacing: 8) {
                ForEach(rows, id: \.key) { row in
                    HStack(spacing: 7) {
                        RoundedRectangle(cornerRadius: 2.5, style: .continuous).fill(colour(row.key)).frame(width: 9, height: 9)
                        Text(UsagePalette.style(row.key, entries: entries).name)
                            .font(.system(size: 13, weight: .medium))
                            .foregroundStyle(Color.ink)
                            .lineLimit(1)
                        Spacer(minLength: 2)
                        Text(UsageFormat.label(row.value, metric))
                            .font(.system(size: 13).monospacedDigit())
                            .foregroundStyle(Color.inkSecondary)
                            .lineLimit(1)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
            .padding(.top, 12)
        }
    }

    // MARK: Limits

    private func limitsCard(_ computer: Computer) -> some View {
        let now = nowMS()
        let entries = computer.providerEntries.filter { !$0.hidden && !$0.disabled && $0.provider != .demo }
        // The picker's accounts in its order; an account the snapshot alone knows comes after.
        var tiles: [(entry: ProviderEntry, gauge: UsageGauge)] = entries.map { ($0, UsageGauge(account: snapshot?.account($0.id), provider: $0.provider)) }
        for account in snapshot?.accounts ?? [] where !entries.contains(where: { $0.id == account.instanceId }) && computer.catalog == nil {
            tiles.append((ProviderEntry(id: account.instanceId, provider: account.provider, name: account.provider.label), UsageGauge(account: account, provider: account.provider)))
        }
        let shown = tiles.filter { $0.gauge.off == nil }, off = tiles.filter { $0.gauge.off != nil }
        return card {
            HStack(spacing: 10) {
                Text("Limiti")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(Color.ink)
                Spacer()
                keyMark(hours: true, text: "5 ore")
                keyMark(hours: false, text: "Settimana")
            }
            if snapshot == nil {
                Text(failure ?? "Lettura dei limiti…")
                    .font(.system(size: 13))
                    .foregroundStyle(Color.inkSecondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.top, 10)
            } else if tiles.isEmpty {
                Text("Nessun account da mostrare.")
                    .font(.system(size: 13))
                    .foregroundStyle(Color.inkSecondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.top, 10)
            } else {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 78), spacing: 6)], alignment: .leading, spacing: 12) {
                    ForEach(shown, id: \.entry.id) { UsageGaugeTile(entry: $0.entry, gauge: $0.gauge, now: now) }
                    if showsOthers {
                        ForEach(off, id: \.entry.id) { UsageGaugeTile(entry: $0.entry, gauge: $0.gauge, now: now) }
                    }
                    if !off.isEmpty {
                        Button { withAnimation(.snappy) { showsOthers.toggle() } } label: {
                            VStack(spacing: 5) {
                                ZStack {
                                    Circle().stroke(Color.inkTertiary, style: StrokeStyle(lineWidth: 2, lineCap: .round, dash: [2.4, 4]))
                                    Text(showsOthers ? "−" : "+\(off.count)")
                                        .font(.system(size: 14, weight: .medium))
                                        .foregroundStyle(Color.inkSecondary)
                                }
                                .frame(width: 52, height: 52)
                                Text("Altri").font(.system(size: 12)).foregroundStyle(Color.inkSecondary)
                                Text(showsOthers ? "Nascondi" : "Mostra").font(.system(size: 12)).foregroundStyle(Color.inkSecondary)
                            }
                            .frame(maxWidth: .infinity)
                            .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(showsOthers ? "Nascondi gli altri account" : "Mostra gli altri \(off.count) account")
                    }
                }
                .padding(.top, 12)
                if let checked = tiles.compactMap({ snapshot?.account($0.entry.id)?.limits?.checkedAt }).max(), checked > 0 {
                    Text("Aggiornati \(UsageFormat.agoLabel(checked, now: now))")
                        .font(.system(size: 12))
                        .foregroundStyle(Color.inkSecondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.top, 10)
                }
            }
        }
    }

    /// The dial in small, with one of its two arcs lit: which arc says what.
    private func keyMark(hours: Bool, text: String) -> some View {
        HStack(spacing: 4) {
            ZStack {
                UsageArcShape(arc: UsageGauge.hoursArc).stroke(hours ? Color.ink : Color.inkTertiary, style: StrokeStyle(lineWidth: 1.8, lineCap: .round))
                UsageArcShape(arc: UsageGauge.weekArc).stroke(hours ? Color.inkTertiary : Color.ink, style: StrokeStyle(lineWidth: 1.8, lineCap: .round))
            }
            .frame(width: 14, height: 14)
            Text(text).font(.system(size: 12)).foregroundStyle(Color.inkSecondary)
        }
        .accessibilityElement(children: .combine)
    }

    // MARK: Where the day went

    @ViewBuilder private func breakdownCard(_ computer: Computer) -> some View {
        let rows = dayReport?.rows ?? []
        let entries = computer.providerEntries
        let top = max(1, rows.map { $0.figures.value(metric) }.max() ?? 1)
        card {
            HStack {
                Text(grouping == "project" ? "Progetti" : "Chat")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(Color.ink)
                Spacer()
                Picker("Raggruppa", selection: $grouping) {
                    Text("Chat").tag("chat")
                    Text("Progetti").tag("project")
                }
                .pickerStyle(.segmented)
                .frame(width: 168)
            }
            if rows.isEmpty {
                Text(dayReport == nil ? "Lettura…" : "Niente in questo giorno.")
                    .font(.system(size: 13))
                    .foregroundStyle(Color.inkSecondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.top, 10)
            } else {
                VStack(spacing: 12) {
                    ForEach(rows) { row in
                        let value = row.figures.value(metric)
                        let style = row.instanceId.map { UsagePalette.style($0, entries: entries) }
                        let tint = style.map { Color(hex: dark ? $0.dark : $0.light) } ?? Color.inkSecondary
                        VStack(alignment: .leading, spacing: 5) {
                            HStack(alignment: .firstTextBaseline, spacing: 8) {
                                if let style {
                                    ProviderMark(provider: style.provider, size: 13, preset: style.preset ?? ProviderPreset.native(for: style.provider))
                                } else {
                                    Image(systemName: row.id == "bots" ? "cube" : row.id == "chats" ? "bubble.left" : row.id == "temp" ? "clock" : "folder")
                                        .font(.system(size: 12))
                                        .foregroundStyle(Color.inkSecondary)
                                }
                                Text(grouping == "project" ? UsageFormat.projectName(row.id) : row.label)
                                    .font(.system(size: 15))
                                    .foregroundStyle(Color.ink)
                                    .lineLimit(1)
                                Spacer(minLength: 6)
                                Text(UsageFormat.label(value, metric))
                                    .font(.system(size: 14).monospacedDigit())
                                    .foregroundStyle(Color.inkSecondary)
                            }
                            GeometryReader { proxy in
                                ZStack(alignment: .leading) {
                                    Capsule().fill(Color.ink.opacity(0.07))
                                    Capsule().fill(tint).frame(width: max(4, proxy.size.width * min(1, value / top)))
                                }
                            }
                            .frame(height: 4)
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
                .padding(.top, 12)
                if let report = dayReport, report.rowCount > rows.count {
                    Text("e altre \(report.rowCount - rows.count)")
                        .font(.system(size: 12))
                        .foregroundStyle(Color.inkSecondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.top, 10)
                }
            }
        }
    }

    // MARK: Pieces

    private func card<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 0) { content() }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.tile, in: .rect(cornerRadius: 22, style: .continuous))
    }

    private func unavailable(_ text: String) -> some View {
        ContentUnavailableView {
            Label("Utilizzo non disponibile", systemImage: "gauge.with.dots.needle.0percent")
        } description: {
            Text(text)
        } actions: {
            Button("Riprova") { reloads += 1 }.buttonStyle(.glass)
        }
        .padding(.top, 40)
    }

    // MARK: Reading

    /// The day hour by hour with its chats or projects, the week it is in, and the limits.
    private func load() async {
        guard let computer else { return }
        loading = true
        defer { loading = false }
        let week = UsageDays.week(of: day)
        async let limits = computer.usageSnapshot()
        async let hours = computer.usageReport(sinceDay: day, untilDay: day, resolution: "hour", metric: metric, groupBy: grouping, limit: 6)
        async let days = computer.usageReport(sinceDay: week[0], untilDay: week[6], resolution: "day", metric: metric)
        do {
            let (hourly, daily) = try await (hours, days)
            guard !Task.isCancelled else { return }
            dayReport = hourly
            weekReport = daily
            failure = nil
        } catch is CancellationError {
            return
        } catch {
            guard !Task.isCancelled else { return }
            failure = error.localizedDescription
        }
        if let read = try? await limits, !Task.isCancelled { snapshot = read }
    }

    /// «Leggi di nuovo»: the core reads its accounts and transcripts now, then everything is asked again.
    private func refresh() async {
        guard let computer, !refreshing else { return }
        refreshing = true
        defer { refreshing = false }
        try? await computer.usageRefresh(force: true)
        try? await Task.sleep(for: .milliseconds(computer.kind == .preview ? 500 : 1500))
        reloads += 1
    }
}

// MARK: The dial

/// An arc of the dial, as the desktop draws it: degrees from the top, either way round.
struct UsageArcShape: Shape {
    var arc: UsageGauge.Arc
    func path(in rect: CGRect) -> Path {
        var path = Path()
        // 0° is three o'clock for the system: the dial's 0° is twelve.
        path.addArc(center: CGPoint(x: rect.midX, y: rect.midY), radius: min(rect.width, rect.height) / 2,
                    startAngle: .degrees(arc.from - 90), endAngle: .degrees(arc.to - 90), clockwise: !arc.clockwise)
        return path
    }
}

/// One account's dial: its five hours over the top and its week round the rest (or one whole arc
/// for a week alone), its mark in the middle, its name, and what is left of what runs out first.
struct UsageGaugeTile: View {
    var entry: ProviderEntry
    var gauge: UsageGauge
    var now: Double
    @Environment(\.colorScheme) private var scheme

    private static let size: CGFloat = 52
    private static let stroke: CGFloat = 4

    var body: some View {
        let figure = gauge.figure(now: now)
        VStack(spacing: 5) {
            ZStack {
                switch gauge.shape {
                case .off:
                    Circle().stroke(Color.ink.opacity(0.08), lineWidth: 2.5)
                case .dual:
                    arc(UsageGauge.weekArc, gauge.long)
                    arc(UsageGauge.hoursArc, gauge.short)
                case .whole:
                    arc(UsageGauge.wholeArc, gauge.long)
                }
                ProviderMark(provider: entry.provider, size: 20, preset: entry.cardPreset)
                    .opacity(gauge.off == nil ? 1 : 0.38)
                    .saturation(gauge.off == nil ? 1 : 0)
            }
            .padding(Self.stroke / 2)
            .frame(width: Self.size, height: Self.size)
            .overlay(alignment: .topTrailing) {
                if gauge.tickets > 0 {
                    HStack(spacing: 2) {
                        Image(systemName: "ticket").font(.system(size: 8, weight: .semibold))
                        Text("\(gauge.tickets)").font(.system(size: 10, weight: .semibold).monospacedDigit())
                    }
                    .foregroundStyle(Color.ink)
                    .padding(.horizontal, 4)
                    .frame(height: 15)
                    .background(Color.tileRaised, in: .capsule)
                    .overlay { Capsule().stroke(Color.tile, lineWidth: 1.5) }
                    .offset(x: 9, y: -3)
                    .accessibilityLabel("\(gauge.tickets) reset in banca")
                }
            }
            Text(entry.name)
                .font(.system(size: 12))
                .foregroundStyle(Color.inkSecondary)
                .lineLimit(1)
            Text(figure.text)
                .font(.system(size: 12, weight: figure.headroom == nil ? .regular : .semibold).monospacedDigit())
                .foregroundStyle(colour(figure.headroom))
                .lineLimit(1)
                .minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken(figure.text))
    }

    /// An arc's track and, over it, the part that is left; a window the plan does not have is dotted.
    @ViewBuilder private func arc(_ shape: UsageGauge.Arc, _ window: UsageWindow?) -> some View {
        if let window {
            UsageArcShape(arc: shape).stroke(Color.ink.opacity(0.12), style: StrokeStyle(lineWidth: Self.stroke, lineCap: .round))
            if window.leftPercent > 0 {
                UsageArcShape(arc: shape)
                    .trim(from: 0, to: UsageGauge.fill(window))
                    .stroke(ring(window.headroom), style: StrokeStyle(lineWidth: Self.stroke, lineCap: .round))
            }
        } else {
            UsageArcShape(arc: shape).stroke(Color.ink.opacity(0.2), style: StrokeStyle(lineWidth: 3, lineCap: .round, dash: [0.1, 5.4]))
        }
    }

    private var green: Color { Color(hex: scheme == .dark ? 0x5CC38D : 0x268250) }

    private func ring(_ headroom: UsageHeadroom) -> Color {
        headroom.isWarning ? .amber : headroom == .exhausted ? .red : green
    }

    private func colour(_ headroom: UsageHeadroom?) -> Color {
        guard let headroom else { return Color.inkTertiary }
        return headroom == .exhausted ? .red : headroom.isWarning ? .amber : Color.ink
    }

    private func spoken(_ figure: String) -> String {
        var parts = [entry.name]
        if gauge.off != nil {
            parts.append(figure)
        } else {
            if let short = gauge.short { parts.append("5 ore: resta il \(short.leftPercent)%") }
            if let long = gauge.long { parts.append("\(long.kind == "monthly" ? "mese" : "settimana"): resta il \(long.leftPercent)%") }
            if gauge.tickets > 0 { parts.append("\(gauge.tickets) reset in banca") }
        }
        return parts.joined(separator: ", ")
    }
}

// MARK: The charts

/// Stacked bars as Screen Time draws them: each account's share in its colour, faint lines for
/// the scale, the scale's top and its zero at the right, the labels underneath, and (for a week)
/// the average as a dashed line. A bar can be touched when `onPick` is given.
struct UsageBarChart: View {
    var model: UsageChartModel
    var metric: UsageMetric
    var height: CGFloat
    /// A bar's share of its column's width.
    var barWidth: CGFloat
    var colour: (String) -> Color
    /// What is written under a bar; nothing for most hours.
    var label: (UsageChartModel.Bar, Int) -> String
    /// Under the bar's middle (the week's letters), or at its left edge (the hours).
    var centred: Bool
    /// The columns a faint vertical line stands at the left of.
    var ticks: [Int]
    /// The one bar in full colour; the others step back.
    var dim: Int?
    var average: Bool
    var spoken: (UsageChartModel.Bar) -> String
    var onPick: ((UsageChartModel.Bar) -> Void)?

    private static let axis: CGFloat = 40
    @Environment(\.colorScheme) private var scheme
    private var averageColor: Color { Color(hex: scheme == .dark ? 0x67C794 : 0x226E49) }

    var body: some View {
        VStack(spacing: 4) {
            HStack(alignment: .top, spacing: 0) {
                plot
                VStack(alignment: .leading) {
                    Text(UsageFormat.axisLabel(model.max, metric))
                    Spacer(minLength: 0)
                    Text("0")
                }
                .font(.system(size: 10).monospacedDigit())
                .foregroundStyle(Color.inkSecondary)
                .padding(.leading, 6)
                .offset(y: -5)
                .frame(width: Self.axis, height: height + 10, alignment: .leading)
                .accessibilityHidden(true)
            }
            .frame(height: height)
            HStack(spacing: 0) {
                ForEach(Array(model.bars.enumerated()), id: \.element.id) { index, bar in
                    Text(label(bar, index))
                        .font(.system(size: 11, weight: dim == index ? .semibold : .regular))
                        .foregroundStyle(dim == index ? Color.ink : Color.inkSecondary)
                        .fixedSize()
                        .frame(maxWidth: .infinity, alignment: centred ? .center : .leading)
                        .frame(height: 13)
                }
                Color.clear.frame(width: Self.axis, height: 1)
            }
            .accessibilityHidden(true)
        }
    }

    private var plot: some View {
        GeometryReader { proxy in
            let size = proxy.size
            let column = size.width / CGFloat(max(1, model.bars.count))
            ZStack(alignment: .topLeading) {
                Canvas { context, canvas in
                    let line = GraphicsContext.Shading.color(Color.ink.opacity(0.09))
                    for y in [0.5, canvas.height / 2, canvas.height - 0.5] {
                        context.fill(Path(CGRect(x: 0, y: y - 0.5, width: canvas.width, height: 1)), with: line)
                    }
                    for tick in ticks {
                        context.fill(Path(CGRect(x: CGFloat(tick) * column, y: 0, width: 1, height: canvas.height)), with: line)
                    }
                    context.fill(Path(CGRect(x: canvas.width - 1, y: 0, width: 1, height: canvas.height)), with: line)
                }
                HStack(alignment: .bottom, spacing: 0) {
                    ForEach(Array(model.bars.enumerated()), id: \.element.id) { index, bar in
                        self.column(bar, index: index, height: size.height)
                            .padding(.horizontal, column * (1 - barWidth) / 2)
                            .frame(width: column, height: size.height, alignment: .bottom)
                            .contentShape(.rect)
                            .onTapGesture { onPick?(bar) }
                            .accessibilityElement(children: .ignore)
                            .accessibilityLabel(spoken(bar))
                            .accessibilityAddTraits(onPick == nil ? [] : .isButton)
                    }
                }
                if average, model.average > 0 {
                    let y = size.height * (1 - min(1, model.average / model.max))
                    Path { path in
                        path.move(to: CGPoint(x: 0, y: y))
                        path.addLine(to: CGPoint(x: size.width, y: y))
                    }
                    .stroke(averageColor, style: StrokeStyle(lineWidth: 1.5, dash: [4, 3]))
                    Text("media")
                        .font(.system(size: 10, weight: .medium))
                        .foregroundStyle(averageColor)
                        .padding(.horizontal, 3)
                        .background(Color.tile)
                        .position(x: size.width - 20, y: max(7, y - 8))
                        .accessibilityLabel("Media: \(UsageFormat.label(model.average, metric))")
                }
            }
        }
    }

    private func column(_ bar: UsageChartModel.Bar, index: Int, height: CGFloat) -> some View {
        let dimmed = dim != nil && dim != index
        return VStack(spacing: 0) {
            // The first series stands at the bottom.
            ForEach(Array(bar.parts.reversed()), id: \.key) { part in
                Rectangle()
                    .fill(colour(part.key))
                    .frame(height: max(1.5, height * min(1, part.value / model.max)))
            }
        }
        .clipShape(UnevenRoundedRectangle(topLeadingRadius: 3, topTrailingRadius: 3, style: .continuous))
        .opacity(dimmed ? 0.78 : 1)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
    }
}
