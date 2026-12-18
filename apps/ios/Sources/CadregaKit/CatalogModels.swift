import Foundation

/// The model a chat runs on (contracts `selectionSchema`).
public struct ModelSelection: Codable, Hashable, Sendable {
    public var provider: ProviderID
    public var providerInstanceID: String?
    public var model: String
    public var effort: String
    public var fast: Bool

    public init(provider: ProviderID, providerInstanceID: String? = nil, model: String = "", effort: String = "", fast: Bool = false) {
        self.provider = provider
        self.providerInstanceID = providerInstanceID
        self.model = model
        self.effort = effort
        self.fast = fast
    }

    enum CodingKeys: String, CodingKey { case provider, providerInstanceId, model, effort, fast }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        provider = try c.decode(ProviderID.self, forKey: .provider)
        providerInstanceID = c.lenient(String.self, .providerInstanceId)
        model = c.lenient(String.self, .model) ?? ""
        effort = c.lenient(String.self, .effort) ?? ""
        fast = c.lenient(Bool.self, .fast) ?? false
    }
    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(provider, forKey: .provider)
        try c.encodeIfPresent(providerInstanceID, forKey: .providerInstanceId)
        try c.encode(model, forKey: .model)
        try c.encode(effort, forKey: .effort)
        try c.encode(fast, forKey: .fast)
    }

    /// The account it runs on, as an instance id.
    public var instance: String { providerInstanceID ?? provider.defaultInstance }

    public var json: JSONValue {
        var object: [String: JSONValue] = ["provider": .string(provider.rawValue), "model": .string(model), "effort": .string(effort), "fast": .bool(fast)]
        if let providerInstanceID { object["providerInstanceId"] = .string(providerInstanceID) }
        return .object(object)
    }
}

/// A model of a provider account (contracts `ModelDescriptor`).
public struct ModelDescriptor: Decodable, Hashable, Sendable, Identifiable {
    public var provider: ProviderID
    public var providerInstanceID: String?
    public var model: String
    public var effort: String
    public var fast: Bool
    public var label: String
    public var description: String
    public var efforts: [String]
    public var fastTier: String?
    public var isDefault: Bool
    public var secondary: Bool
    public var accountName: String?

    public var instance: String { providerInstanceID ?? provider.defaultInstance }
    public var id: String { "\(instance)/\(model)" }

    enum CodingKeys: String, CodingKey {
        case provider, providerInstanceId, model, effort, fast, label, description, efforts, fastTier, isDefault, secondary, accountName
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        provider = try c.decode(ProviderID.self, forKey: .provider)
        providerInstanceID = c.lenient(String.self, .providerInstanceId)
        model = c.lenient(String.self, .model) ?? ""
        effort = c.lenient(String.self, .effort) ?? ""
        fast = c.lenient(Bool.self, .fast) ?? false
        label = c.lenient(String.self, .label) ?? model
        description = c.lenient(String.self, .description) ?? ""
        efforts = c.lenient([String].self, .efforts) ?? []
        fastTier = c.lenient(String.self, .fastTier)
        isDefault = c.lenient(Bool.self, .isDefault) ?? false
        secondary = c.lenient(Bool.self, .secondary) ?? false
        accountName = c.lenient(String.self, .accountName)
    }

    public init(provider: ProviderID, providerInstanceID: String? = nil, model: String, label: String, effort: String = "", efforts: [String] = [], isDefault: Bool = false, secondary: Bool = false, accountName: String? = nil) {
        self.provider = provider
        self.providerInstanceID = providerInstanceID
        self.model = model
        self.effort = effort
        fast = false
        self.label = label
        description = ""
        self.efforts = efforts
        fastTier = nil
        self.isDefault = isDefault
        self.secondary = secondary
        self.accountName = accountName
    }
}

/// A sign-in of a provider (contracts/accounts.ts `ProviderAccount`). Codex's carry no provider.
public struct ProviderAccount: Decodable, Hashable, Sendable, Identifiable {
    public var provider: ProviderID
    public var id: String
    public var name: String
    public var enabled: Bool
    /// "connected", "signedOut", "unavailable", "disabled".
    public var state: String
    public var email: String?
    public var plan: String?
    enum CodingKeys: String, CodingKey { case provider, id, name, enabled, state, email, plan }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        let prefix = id.split(separator: ":").first.map(String.init)
        provider = c.lenient(ProviderID.self, .provider) ?? ProviderID(prefix ?? "codex")
        name = c.lenient(String.self, .name) ?? id
        enabled = c.lenient(Bool.self, .enabled) ?? true
        state = c.lenient(String.self, .state) ?? "connected"
        email = c.lenient(String.self, .email)
        plan = c.lenient(String.self, .plan)
    }
    public init(provider: ProviderID, id: String, name: String, enabled: Bool = true, state: String = "connected") {
        self.provider = provider
        self.id = id
        self.name = name
        self.enabled = enabled
        self.state = state
    }
    public var usable: Bool { enabled && state == "connected" }
}

/// `models.list`: every provider account's models, and what went wrong asking for them.
public struct ModelCatalog: Decodable, Hashable, Sendable {
    public var models: [ModelDescriptor]
    public var errors: [String: String]
    public var accounts: [ProviderAccount]
    /// Modes runtimes advertise dynamically, by provider; absent: the contracts' table.
    public var permissionModes: [String: [String]]

    enum CodingKeys: String, CodingKey { case models, errors, accounts, permissionModes }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        models = c.lossy(ModelDescriptor.self, .models)
        errors = c.lenient([String: String].self, .errors) ?? [:]
        accounts = c.lossy(ProviderAccount.self, .accounts)
        permissionModes = c.lenient([String: [String]].self, .permissionModes) ?? [:]
    }
    public init(models: [ModelDescriptor], accounts: [ProviderAccount] = [], errors: [String: String] = [:], permissionModes: [String: [String]] = [:]) {
        self.models = models
        self.accounts = accounts
        self.errors = errors
        self.permissionModes = permissionModes
    }
}

/// The five model slots and the one a new chat starts on (`loadoutSchema`).
public struct Loadout: Decodable, Hashable, Sendable {
    public var slots: [ModelSelection?]
    public var defaultSlot: Int
    enum CodingKeys: String, CodingKey { case slots, defaultSlot }
    public init(slots: [ModelSelection?], defaultSlot: Int) {
        self.slots = slots
        self.defaultSlot = defaultSlot
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let raw = c.lenient([JSONValue].self, .slots) ?? []
        slots = raw.map { try? $0.decode(ModelSelection.self) }
        defaultSlot = Int(c.number(.defaultSlot) ?? 0)
    }
    public var defaultSelection: ModelSelection? {
        slots.indices.contains(defaultSlot) ? slots[defaultSlot] : slots.compactMap { $0 }.first
    }
}

/// A chat's permission level for its provider (contracts/permissions.ts `permissionModes`).
public struct PermissionModeOption: Hashable, Sendable, Identifiable {
    public var id: String
    public var label: String
    public var description: String

    public static func modes(for provider: ProviderID) -> [PermissionModeOption] {
        let askCodex = PermissionModeOption(id: "ask", label: "Richiedi approvazione", description: "Chiedi prima di operare fuori dal workspace o usare Internet")
        switch provider {
        case .antigravity:
            return [
                .init(id: "ask", label: "Manuale", description: "Le richieste native di Antigravity arrivano in questa chat"),
                .init(id: "acceptEdits", label: "Accetta modifiche", description: "Accetta le modifiche ai file; chiedi per gli altri strumenti"),
                .init(id: "fullAccess", label: "Accesso completo", description: "Accetta gli strumenti senza richieste di approvazione; le domande richiedono sempre una risposta"),
            ]
        case .opencode:
            // OpenCode's own rules (ask or allow, tool by tool), set by the session's ruleset: no «auto».
            return [
                .init(id: "ask", label: "Manuale", description: "Le richieste di permesso di OpenCode arrivano in questa chat"),
                .init(id: "acceptEdits", label: "Accetta modifiche", description: "Accetta le modifiche ai file; chiedi per comandi e altri strumenti"),
                .init(id: "fullAccess", label: "Accesso completo", description: "Accetta gli strumenti senza richieste di approvazione; le domande richiedono sempre una risposta"),
            ]
        case .mistral:
            // Mistral Vibe's approval policies (ask, accept-edits, auto-approve); never smart-approve.
            return [
                .init(id: "ask", label: "Manuale", description: "Le richieste di permesso di Mistral Vibe arrivano in questa chat"),
                .init(id: "acceptEdits", label: "Accetta modifiche", description: "Accetta le modifiche ai file; chiedi per comandi e altri strumenti"),
                .init(id: "fullAccess", label: "Accesso completo", description: "Approva tutti gli strumenti senza richieste; le domande richiedono sempre una risposta"),
            ]
        case .meta:
            return [
                .init(id: "ask", label: "Permessi nativi", description: "Sandbox e approvazioni gestiti da Meta Code; le richieste arrivano in questa chat"),
                .init(id: "fullAccess", label: "Accesso completo", description: "Accesso senza sandbox e senza richieste di approvazione"),
            ]
        case .codex:
            return [
                askCodex,
                .init(id: "auto", label: "Approva per me", description: "Affida le richieste al revisore nativo; le azioni rischiose possono essere bloccate"),
                .init(id: "fullAccess", label: "Accesso completo", description: "Accesso senza restrizioni a Internet e ai file del computer"),
            ]
        case .claude, .grok:
            let name = provider == .grok ? "Grok" : "Claude"
            return [
                .init(id: "auto", label: "Auto", description: "\(name) gestisce le decisioni sui permessi"),
                .init(id: "ask", label: "Manuale", description: "Chiedi prima delle operazioni che richiedono un permesso"),
                .init(id: "acceptEdits", label: "Accetta modifiche", description: "Accetta le modifiche ai file; gli altri permessi restano controllati"),
                .init(id: "fullAccess", label: "Ignora autorizzazioni", description: "Accetta tutti i permessi, senza i controlli di approvazione"),
            ]
        default:
            return [askCodex]
        }
    }
}
