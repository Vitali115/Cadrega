import Foundation

/// An account of a provider on one Computer, as the composer offers it, in its own colour.
public struct AccountChoice: Identifiable, Hashable, Sendable {
    /// The provider instance id ("claude:default", "codex:work").
    public var id: String
    public var label: String
    public var detail: String?
    /// The account's colour (Settings › Provider on the Mac), else its provider's own.
    public var preset: ProviderPreset
    /// Signed in, but its catalogue lists nothing: to be signed in again from the Mac.
    public var signedOut = false

    public init(id: String, label: String, detail: String? = nil, preset: ProviderPreset, signedOut: Bool = false) {
        self.id = id
        self.label = label
        self.detail = detail
        self.preset = preset
        self.signedOut = signedOut
    }
}

/// A provider of one Computer, with its accounts.
public struct ProviderChoice: Identifiable, Hashable, Sendable {
    public var provider: ProviderID
    public var label: String
    public var accounts: [AccountChoice]
    public var error: String?
    public var id: String { provider.rawValue }
}

/// An account's models as the picker lists them: the current ones, and the older ones the
/// catalogue marks secondary («Altri modelli»), each model once (its context and level variants
/// read as one row, as the desktop's picker reads them).
public struct ModelRows: Hashable, Sendable {
    public var main: [ModelDescriptor]
    public var others: [ModelDescriptor]
}

/// What the composer offers for one Computer: its real providers, accounts, models, efforts and
/// permission levels (`models.list`, `bootstrap.providers`, `loadout.get`, `appearance.get`), and how
/// a draft's choices settle on it. Switching the target Mac re-resolves the draft against that Mac's
/// options at once.
public struct ComposerOptions: Sendable, Hashable {
    public var providers: [ProviderChoice]
    public var models: [ModelDescriptor]
    public var defaultSelection: ModelSelection?
    public var permissionModes: [String: [String]]

    public init(catalog: ModelCatalog?, providers available: [ProviderInfo], loadout: Loadout?, prefs: ProviderPrefs? = nil) {
        let catalog = catalog ?? ModelCatalog(models: [])
        let usable = Set(available.filter(\.available).map(\.id))
        let labels = Dictionary(available.map { ($0.id, $0.label) }, uniquingKeysWith: { a, _ in a })
        // A provider the core lists as available, or one whose models the catalog has.
        var models = catalog.models.filter { usable.isEmpty || usable.contains($0.provider) }
        if models.contains(where: { $0.provider != .demo }) { models.removeAll { $0.provider == .demo } }
        // Settings' list on the Mac, in its order and colours, less the hidden and the switched off;
        // an account that lists nothing (signed out) stays, to be signed in again from the Mac.
        let entries = ProviderEntry.entries(catalog: catalog, prefs: prefs ?? ProviderPrefs())
        let present = Set(models.map(\.instance))
        let shown = entries.filter { entry in
            !entry.hidden && !entry.disabled && (present.contains(entry.id) || (entry.account != nil && (usable.isEmpty || usable.contains(entry.provider)) && !(entry.provider == .demo)))
        }
        let hiddenInstances = Set(entries.filter { $0.hidden || $0.disabled }.map(\.id))
        models.removeAll { hiddenInstances.contains($0.instance) }
        self.models = models
        var order: [ProviderID] = []
        for entry in shown where !order.contains(entry.provider) { order.append(entry.provider) }
        for info in available where info.available && info.id != .demo && !order.contains(info.id) { order.append(info.id) }
        self.providers = order.map { provider in
            var accounts = shown.filter { $0.provider == provider }.map { entry -> AccountChoice in
                let label = entry.account?.name ?? (entry.id == provider.defaultInstance ? "Predefinito" : entry.name)
                return AccountChoice(id: entry.id, label: label, detail: entry.account?.email ?? entry.account?.plan,
                                     preset: entry.cardPreset, signedOut: !present.contains(entry.id))
            }
            if accounts.isEmpty {
                accounts = [AccountChoice(id: provider.defaultInstance, label: "Predefinito", preset: ProviderPreset.native(for: provider))]
            }
            return ProviderChoice(provider: provider, label: labels[provider] ?? provider.label, accounts: accounts, error: catalog.errors[provider.rawValue])
        }
        defaultSelection = loadout?.defaultSelection
        permissionModes = catalog.permissionModes
    }

    /// An account's colour, for whatever it runs: its own, else its provider's.
    public func preset(for selection: ModelSelection) -> ProviderPreset {
        provider(selection.provider)?.accounts.first { $0.id == selection.instance }?.preset ?? ProviderPreset.native(for: selection.provider)
    }

    /// A model's name without its level or context suffix (renderer models.ts `catalogModelLabel`).
    public static func baseLabel(_ model: ModelDescriptor) -> String {
        guard model.provider != .antigravity else { return model.label }
        var out = model.label
        for pattern in [#"\s*\((low|medium|high)\)$"#, #"\s*(?:with\s+\S+\s+context|\(\S+\s+context\))$"#] {
            if let range = out.range(of: pattern, options: [.regularExpression, .caseInsensitive]) { out.removeSubrange(range) }
        }
        return out.trimmingCharacters(in: .whitespaces)
    }

    /// The models of an account as the picker lists them: one row a model, the current ones in the
    /// list, the older ones apart.
    public func rows(provider: ProviderID, instance: String) -> ModelRows {
        var seen = Set<String>()
        let all = models.filter { $0.provider == provider && $0.instance == instance }.filter { model in
            seen.insert(model.provider == .antigravity ? model.model : Self.baseLabel(model)).inserted
        }
        return ModelRows(main: all.filter { !$0.secondary }, others: all.filter(\.secondary))
    }

    public var isEmpty: Bool { providers.isEmpty }

    public func provider(_ id: ProviderID) -> ProviderChoice? { providers.first { $0.provider == id } }

    /// The models of an account, its main ones first, then the others («Altri modelli»).
    public func models(provider: ProviderID, instance: String) -> [ModelDescriptor] {
        let list = models.filter { $0.provider == provider && $0.instance == instance }
        return list.filter { !$0.secondary } + list.filter(\.secondary)
    }

    public func model(for selection: ModelSelection) -> ModelDescriptor? {
        models.first { $0.provider == selection.provider && $0.instance == selection.instance && $0.model == selection.model }
    }

    /// The efforts the selected model takes («low», «medium», «high», «xhigh», «max»…).
    public func efforts(for selection: ModelSelection) -> [String] { model(for: selection)?.efforts ?? [] }

    /// The permission levels of a provider on this Computer: those its runtime advertises, else the contracts' table.
    public func permissionOptions(_ provider: ProviderID) -> [PermissionModeOption] {
        let table = PermissionModeOption.modes(for: provider)
        guard let advertised = permissionModes[provider.rawValue], !advertised.isEmpty else { return table }
        return advertised.map { id in table.first { $0.id == id } ?? PermissionModeOption(id: id, label: id, description: "") }
    }

    /// A draft's selection settled on this Computer: kept when this Mac has that model; the same model
    /// on another account of the same provider; else this Mac's default slot; else its catalog's
    /// default; else its first model. The effort is kept when the model takes it, else the model's own.
    public func resolve(_ draft: ModelSelection?) -> ModelSelection? {
        func settled(_ selection: ModelSelection, _ model: ModelDescriptor) -> ModelSelection {
            var out = selection
            out.providerInstanceID = model.providerInstanceID
            out.model = model.model
            if !model.efforts.isEmpty, !model.efforts.contains(out.effort) { out.effort = model.effort.isEmpty ? (model.efforts.contains("medium") ? "medium" : model.efforts[0]) : model.effort }
            if model.efforts.isEmpty { out.effort = model.effort }
            if model.fastTier == nil { out.fast = false }
            return out
        }
        if let draft {
            if let exact = model(for: draft) { return settled(draft, exact) }
            let sameModel = models.filter { $0.provider == draft.provider && $0.model == draft.model && !draft.model.isEmpty }
            if let other = sameModel.first(where: { $0.instance == draft.provider.defaultInstance }) ?? sameModel.first { return settled(draft, other) }
        }
        if let base = defaultSelection {
            if let exact = model(for: base) { return settled(base, exact) }
            if let sameProvider = models.first(where: { $0.provider == base.provider && $0.isDefault }) ?? models.first(where: { $0.provider == base.provider }) {
                return settled(base, sameProvider)
            }
        }
        if let draft, let sameProvider = models.first(where: { $0.provider == draft.provider && $0.isDefault }) ?? models.first(where: { $0.provider == draft.provider }) {
            return settled(ModelSelection(provider: draft.provider, effort: draft.effort), sameProvider)
        }
        if let fallback = models.first(where: \.isDefault) ?? models.first {
            return settled(ModelSelection(provider: fallback.provider, providerInstanceID: fallback.providerInstanceID, model: fallback.model, effort: fallback.effort), fallback)
        }
        // A catalog not read yet: a provider alone, and the core picks its model.
        if let draft, provider(draft.provider) != nil { return draft }
        if let base = defaultSelection { return base }
        return providers.first.map { ModelSelection(provider: $0.provider) }
    }

    /// A permission level kept when this Mac's provider offers it; nil is that Computer's own default.
    public func resolvePermission(_ mode: String?, provider: ProviderID) -> String? {
        guard let mode else { return nil }
        return permissionOptions(provider).contains { $0.id == mode } ? mode : nil
    }

    /// The model's words for a selection: its label, else the model id, else the provider.
    public func label(for selection: ModelSelection) -> String {
        if let model = model(for: selection) { return model.label }
        return selection.model.isEmpty ? (provider(selection.provider)?.label ?? selection.provider.label) : selection.model
    }
}

/// The words of an effort.
public func effortLabel(_ effort: String) -> String { EffortScale.label(effort) }
