import SwiftUI

/// A request waiting for the person, answered here on its Mac's core (`approval.resolve`): a
/// permission with its choices (once, for the session, deny…), or questions to answer.
struct ApprovalCard: View {
    var approval: Approval
    var computer: Computer
    @State private var busy = false
    @State private var error: String?
    @State private var done = 0

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 7) {
                Image(systemName: approval.isPermission ? "hand.raised.fill" : "questionmark.bubble.fill")
                    .font(.system(size: 12))
                    .foregroundStyle(Color.amber)
                Text(approval.isPermission ? "Richiede il tuo permesso" : "Domande per te")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Color.inkSecondary)
            }
            if approval.isPermission {
                permission
            } else {
                QuestionsForm(approval: approval, busy: $busy) { answers, skipped, details in
                    await run { try await computer.answer(approval, answers: answers, skipped: skipped, details: details) }
                } decline: {
                    await run { try await computer.decline(approval) }
                }
            }
            if let error {
                Text(error).font(.caption).foregroundStyle(.red)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.tile, in: .rect(cornerRadius: 22, style: .continuous))
        .disabled(busy)
        .sensoryFeedback(.success, trigger: done)
    }

    @ViewBuilder private var permission: some View {
        Text(approval.title).font(.system(size: 17, weight: .semibold)).foregroundStyle(Color.ink)
        if !approval.detail.isEmpty {
            Text(approval.detail)
                .font(.system(size: 13, design: .monospaced))
                .foregroundStyle(Color.inkSecondary)
                .lineLimit(8)
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.tileRaised, in: .rect(cornerRadius: 12, style: .continuous))
        }
        if let reason = approval.reason, !reason.isEmpty {
            Text(reason).font(.system(size: 13)).foregroundStyle(Color.inkSecondary)
        }
        let allow = approval.choices.filter(\.allow)
        let deny = approval.choices.filter { !$0.allow }
        VStack(spacing: 8) {
            ForEach(allow) { option in
                // The narrowest yes leads; a wider one stands second.
                allowButton(option).buttonStyle(ActionButtonStyle(kind: option.scope == "once" || allow.count == 1 ? .primary : .secondary))
            }
            ForEach(deny) { option in
                Button {
                    Task { await run { try await computer.resolve(approval, option: option) } }
                } label: {
                    Text(option.label)
                }
                .buttonStyle(ActionButtonStyle(kind: .destructive))
            }
        }
        .padding(.top, 2)
    }

    private func allowButton(_ option: PermissionOption) -> some View {
        Button {
            Task { await run { try await computer.resolve(approval, option: option) } }
        } label: {
            VStack(spacing: 1) {
                Text(option.label)
                if let description = option.description, !description.isEmpty {
                    Text(description).font(.system(size: 11, weight: .regular)).opacity(0.7).lineLimit(2)
                }
            }
        }
    }

    private func run(_ work: () async throws -> Void) async {
        busy = true
        error = nil
        do {
            try await work()
            done += 1
        } catch {
            self.error = error.localizedDescription
        }
        busy = false
    }
}

/// Questions with their options (one or many), a free answer where allowed, and send or decline.
struct QuestionsForm: View {
    var approval: Approval
    @Binding var busy: Bool
    var submit: ([String: [String]], [String], String) async -> Void
    var decline: () async -> Void
    @State private var picked: [String: [String]] = [:]
    @State private var custom: [String: String] = [:]
    @State private var details = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            ForEach(approval.questions) { question in
                VStack(alignment: .leading, spacing: 8) {
                    Text(question.question).font(.system(size: 16, weight: .semibold)).foregroundStyle(Color.ink)
                    FlowOptions(question: question, picked: Binding(get: { picked[question.id] ?? [] }, set: { picked[question.id] = $0 }))
                    if question.allowCustomAnswer != false {
                        TextField("Un'altra risposta", text: Binding(get: { custom[question.id] ?? "" }, set: { custom[question.id] = $0 }), axis: .vertical)
                            .font(.system(size: 15))
                            .textFieldStyle(.plain)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 10)
                            .background(Color.tileRaised, in: .rect(cornerRadius: 12, style: .continuous))
                    }
                }
            }
            TextField("Dettagli (facoltativi)", text: $details, axis: .vertical)
                .font(.system(size: 15))
                .textFieldStyle(.plain)
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .background(Color.tileRaised, in: .rect(cornerRadius: 12, style: .continuous))
            HStack(spacing: 8) {
                Button("Rifiuta") { Task { await decline() } }
                    .buttonStyle(ActionButtonStyle(kind: .secondary))
                Button("Rispondi") { Task { await submit(answers, skipped, details) } }
                    .buttonStyle(ActionButtonStyle(kind: .primary))
                    .disabled(!complete)
            }
        }
    }

    private var answers: [String: [String]] {
        var out: [String: [String]] = [:]
        for question in approval.questions {
            var values = picked[question.id] ?? []
            let free = (custom[question.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if !free.isEmpty { values = question.multiSelect == true ? values + [free] : [free] }
            if !values.isEmpty { out[question.id] = values }
        }
        return out
    }

    private var skipped: [String] { approval.questions.filter { answers[$0.id] == nil && $0.required == false }.map(\.id) }

    private var complete: Bool {
        approval.questions.allSatisfy { $0.required == false || answers[$0.id] != nil }
    }
}

/// A question's options as quiet rows: one picked, or many for a multiple choice.
struct FlowOptions: View {
    var question: Question
    @Binding var picked: [String]
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(question.options, id: \.self) { option in
                let on = picked.contains(option)
                Button {
                    if question.multiSelect == true {
                        if on { picked.removeAll { $0 == option } } else { picked.append(option) }
                    } else {
                        picked = on ? [] : [option]
                    }
                } label: {
                    HStack(alignment: .top, spacing: 8) {
                        Image(systemName: question.multiSelect == true ? (on ? "checkmark.square.fill" : "square") : (on ? "largecircle.fill.circle" : "circle"))
                            .font(.system(size: 16))
                            .foregroundStyle(on ? Color.ink : Color.inkTertiary)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(option).font(.system(size: 15, weight: on ? .semibold : .regular)).foregroundStyle(Color.ink)
                            if let description = question.descriptions?[option] {
                                Text(description).font(.system(size: 12)).foregroundStyle(Color.inkSecondary)
                            }
                        }
                        .multilineTextAlignment(.leading)
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 10)
                    .background(Color.tileRaised, in: .rect(cornerRadius: 12, style: .continuous))
                    .overlay { if on { RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Color.ink, lineWidth: 1.5) } }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .sensoryFeedback(.selection, trigger: on)
            }
        }
    }
}

/// The buttons of a card that asks: one solid answer that leads, quiet ones beside it, a no in red.
struct ActionButtonStyle: ButtonStyle {
    enum Kind { case primary, secondary, destructive }
    var kind: Kind
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 15, weight: .semibold))
            .multilineTextAlignment(.center)
            .foregroundStyle(kind == .primary ? Color.onInkFill : kind == .destructive ? Color.red : Color.ink)
            .frame(maxWidth: .infinity, minHeight: 46)
            .padding(.horizontal, 12)
            .background(kind == .primary ? Color.inkFill : Color.tileRaised, in: .rect(cornerRadius: 14, style: .continuous))
            .opacity(enabled ? (configuration.isPressed ? 0.7 : 1) : 0.35)
            .contentShape(.rect)
            .animation(.snappy(duration: 0.15), value: configuration.isPressed)
    }
}
