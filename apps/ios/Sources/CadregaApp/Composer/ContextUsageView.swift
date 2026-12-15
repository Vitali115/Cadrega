import SwiftUI

/// Live context window ring shown in the composer bar of normal started chats,
/// matching Desktop's `ContextUsage` (`apps/renderer/src/ContextUsage.tsx`).
/// Shows a subtle ring while below 70%, adds the numeric `%` in amber above 70%,
/// and shifts to coral at 100%. Tapping triggers `action` to toggle `ContextUsagePanel`.
struct ContextRingButton: View {
    var display: ContextDisplay
    var showsPercentLabel: Bool = true
    var action: () -> Void

    @Environment(\.colorScheme) private var scheme

    private var trackColor: Color {
        scheme == .dark ? Color(hex: 0x3C3C3C) : Color(hex: 0xD1D1D1)
    }

    private var fillColor: Color {
        switch display.level {
        case .full: Color(hex: 0xDD8176)
        case .high: Color(hex: 0xF0B96F)
        case .normal: scheme == .dark ? Color(hex: 0x999999) : Color(hex: 0x666666)
        }
    }

    var body: some View {
        let pct = display.percent
        Button(action: action) {
            HStack(spacing: 5) {
                if showsPercentLabel, let pct {
                    Text("\(pct)%")
                        .font(.system(size: 12, weight: .medium).monospacedDigit())
                        .foregroundStyle(display.level == .normal ? Color.inkSecondary : fillColor)
                        .contentTransition(.numericText())
                }
                ZStack {
                    Circle()
                        .stroke(trackColor, lineWidth: 2.3)
                    Circle()
                        .trim(from: 0, to: CGFloat(display.ratio / 100))
                        .stroke(fillColor, style: StrokeStyle(lineWidth: 2.3, lineCap: .butt))
                        .rotationEffect(.degrees(-90))
                        .animation(.easeInOut(duration: 0.24), value: display.ratio)
                }
                .frame(width: 17, height: 17)
            }
            .padding(.horizontal, showsPercentLabel && pct != nil ? 5 : 4)
            .frame(minWidth: 32, minHeight: 44)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(pct.map { "Contesto al \($0)%" } ?? "Utilizzo contesto non riportato")
        .accessibilityHint("Mostra il dettaglio della finestra di contesto")
    }
}

/// Detail popover matching Desktop's `.context-usage-panel` (`ContextUsage.tsx`):
/// percentage, used/capacity token totals, 7-category segmented color bar, legend, and source note.
struct ContextUsagePanel: View {
    var display: ContextDisplay
    var close: () -> Void
    @Environment(\.colorScheme) private var scheme

    private var usage: ContextSnapshot? { display.snapshot }

    private var subtitle: String {
        switch display.reason {
        case .compacted:
            return "Contesto compattato · in attesa di un nuovo report"
        case .modelChanged:
            return "In attesa di un report per il modello selezionato"
        case .unreported:
            return "Utilizzo del contesto non ancora riportato dal provider"
        case .reported:
            guard let usage else { return "" }
            let model = usage.model ?? "Modello non riportato"
            let kind = display.historical ? "Ultimo report" : "Turno corrente"
            let time = usage.measuredAt > 0
                ? Date(timeIntervalSince1970: usage.measuredAt / 1000).formatted(date: .omitted, time: .shortened)
                : ""
            let src = usage.source == "estimated" ? "Stimato" : "Report del provider"
            return [display.provider.label, model, kind, time, src].filter { !$0.isEmpty }.joined(separator: " · ")
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 11) {
            HStack {
                Text("Utilizzo contesto")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(Color.ink)
                Spacer()
                Button(action: close) {
                    Image(systemName: "xmark")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(Color.inkSecondary)
                        .frame(width: 26, height: 26)
                        .contentShape(.circle)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Chiudi")
            }

            HStack(alignment: .firstTextBaseline) {
                Text(display.percent.map { "\($0)% pieno" } ?? "Non riportato")
                    .font(.system(size: 14, weight: .medium).monospacedDigit())
                    .foregroundStyle(Color.ink)
                Spacer(minLength: 8)
                Text(usage.map { "~\(ContextDisplay.formatTokens($0.used)) / \(ContextDisplay.formatTokens($0.capacity, capacity: true)) token" } ?? "Token non riportati")
                    .font(.system(size: 13).monospacedDigit())
                    .foregroundStyle(Color.inkSecondary)
                    .lineLimit(1)
            }

            segmentedBar

            VStack(spacing: 7) {
                ForEach(ContextCategory.allCases) { category in
                    HStack(spacing: 9) {
                        RoundedRectangle(cornerRadius: 3, style: .continuous)
                            .fill(Color(hex: category.hex))
                            .frame(width: 13, height: 13)
                        Text(category.label)
                            .font(.system(size: 14))
                            .foregroundStyle(Color.ink)
                        Spacer(minLength: 8)
                        Text(ContextDisplay.formatTokens(usage?.tokens(for: category)))
                            .font(.system(size: 13).monospacedDigit())
                            .foregroundStyle(Color.inkSecondary)
                    }
                }
            }
            .padding(.top, 2)

            VStack(alignment: .leading, spacing: 3) {
                Text(subtitle)
                    .font(.system(size: 12))
                    .foregroundStyle(Color.inkSecondary)
                if let threshold = usage?.autoCompactThreshold {
                    Text(
                        usage?.autoCompactEnabled == false
                            ? "Compattazione automatica disattivata"
                            : "Compattazione automatica a ~\(ContextDisplay.formatTokens(threshold)) token"
                    )
                    .font(.system(size: 12))
                    .foregroundStyle(Color.inkSecondary)
                }
                if usage != nil, !display.isConsistent {
                    Text("Le stime per categoria differiscono dal totale riportato.")
                        .font(.system(size: 12))
                        .foregroundStyle(Color.inkSecondary)
                }
            }
            .padding(.top, 2)
        }
        .padding(14)
        .frame(width: 312)
    }

    private var segmentedBar: some View {
        GeometryReader { geo in
            let totalWidth = max(1, geo.size.width)
            let cap = usage?.capacity ?? 0
            HStack(spacing: 1) {
                if display.isSegmented, let usage, cap > 0 {
                    ForEach(ContextCategory.allCases) { category in
                        if let value = usage.tokens(for: category), value > 0 {
                            let fraction = min(1, value / cap)
                            RoundedRectangle(cornerRadius: 1.5, style: .continuous)
                                .fill(Color(hex: category.hex))
                                .frame(width: max(2, totalWidth * CGFloat(fraction)))
                        }
                    }
                    if display.unattributedTokens > 0 {
                        let fraction = min(1, display.unattributedTokens / cap)
                        RoundedRectangle(cornerRadius: 1.5, style: .continuous)
                            .fill(Color(hex: 0x999999))
                            .frame(width: max(2, totalWidth * CGFloat(fraction)))
                    }
                } else if display.ratio > 0 {
                    RoundedRectangle(cornerRadius: 1.5, style: .continuous)
                        .fill(Color(hex: 0x999999))
                        .frame(width: max(2, totalWidth * CGFloat(display.ratio / 100)))
                }
                RoundedRectangle(cornerRadius: 1.5, style: .continuous)
                    .fill(scheme == .dark ? Color(hex: 0x373737) : Color(hex: 0xE2E2E2))
                    .frame(maxWidth: .infinity)
            }
        }
        .frame(height: 6)
        .clipShape(.rect(cornerRadius: 4, style: .continuous))
    }
}
