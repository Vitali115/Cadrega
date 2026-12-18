import Foundation

/// An account's colour, the desktop's own (apps/renderer providers.ts `PRESETS`): its mark, the
/// picker's accent (the effort's word, the sparks) and the four colours of the effort bar's scene,
/// for the dark theme; the light theme deepens the mark and the accents.
public struct ProviderPreset: Hashable, Sendable, Identifiable {
    public struct Light: Hashable, Sendable {
        public var mark: UInt32
        public var accent: UInt32
        public var spark: UInt32
    }

    public var id: String
    public var name: String
    public var mark: UInt32
    public var accent: UInt32
    public var spark: UInt32
    public var scene: [UInt32]
    public var light: Light

    init(_ id: String, _ name: String, mark: UInt32, accent: UInt32, spark: UInt32, scene: [UInt32], light: (UInt32, UInt32, UInt32)) {
        self.id = id
        self.name = name
        self.mark = mark
        self.accent = accent
        self.spark = spark
        self.scene = scene
        self.light = Light(mark: light.0, accent: light.1, spark: light.2)
    }

    public static let all: [ProviderPreset] = [
        .init("violet", "Violet", mark: 0x838AFF, accent: 0xBCA7F0, spark: 0xEEDCFF, scene: [0x514A92, 0x8274CF, 0xB493E0, 0x6474BF], light: (0x5D56D8, 0x5532AE, 0x7349DF)),
        .init("blue", "Blue", mark: 0x459CFF, accent: 0x459CFF, spark: 0xB7DBFF, scene: [0x1D4D98, 0x2F7DE2, 0x7AB5FF, 0x3C67CC], light: (0x1F6FE0, 0x1F5FC4, 0x3D82E8)),
        .init("aqua", "Aqua", mark: 0x3FBFCE, accent: 0x8ED7E0, spark: 0xD7F7FB, scene: [0x1F5C66, 0x3A99A8, 0x8ED7E0, 0x3A7D9B], light: (0x13808F, 0x13707D, 0x2A95A5)),
        .init("green", "Green", mark: 0x5CC38D, accent: 0x98D6B2, spark: 0xDAF6E6, scene: [0x2C6348, 0x4B996F, 0x96D4B0, 0x3F8371], light: (0x268250, 0x237A4B, 0x35A068)),
        .init("sage", "Sage", mark: 0xB6BEBC, accent: 0xB9CDBF, spark: 0xDEF5E5, scene: [0x546260, 0x879C93, 0xB2C7B9, 0x727E80], light: (0x414947, 0x5D8369, 0x77B188)),
        .init("amber", "Amber", mark: 0xE2A543, accent: 0xEEC47F, spark: 0xFFF0D0, scene: [0x76572A, 0xBA8A40, 0xEBC17E, 0xA3763D], light: (0xA26A12, 0x94600F, 0xC7861F)),
        // Mistral Vibe's own: its logo's orange, amber and yellow, its stripes red to yellow for the scene.
        .init("mistral", "Mistral", mark: 0xFF8205, accent: 0xFFB84D, spark: 0xFFE27A, scene: [0xE10500, 0xFA500F, 0xFF8205, 0xFFD800], light: (0xC94F00, 0xB54700, 0xE06B00)),
        .init("terracotta", "Terracotta", mark: 0xC6785C, accent: 0xDDA48A, spark: 0xFFE0B4, scene: [0x79504A, 0xC48061, 0xE7B78C, 0xA96C54], light: (0xB0603F, 0xAE5A32, 0xDA7A4E)),
        .init("coral", "Coral", mark: 0xEF7262, accent: 0xF3A59B, spark: 0xFFE2DD, scene: [0x793B35, 0xC25F55, 0xEEA097, 0xA64D49], light: (0xC4452F, 0xB23A2C, 0xD9564A)),
        .init("pink", "Pink", mark: 0xE67DAA, accent: 0xEFADCB, spark: 0xFFE2EF, scene: [0x763F5A, 0xBC668F, 0xEAA6C6, 0x9F567C], light: (0xBB4079, 0xA8336A, 0xCF4F8B)),
        .init("graphite", "Graphite", mark: 0xF5F5F5, accent: 0xD5D4DF, spark: 0xFFFFFF, scene: [0x53565E, 0x92949D, 0xD0D0D5, 0x6E737E], light: (0x0A0A0A, 0x625F81, 0x7E79AF)),
    ]

    public static func byID(_ id: String?) -> ProviderPreset? {
        guard let id else { return nil }
        return all.first { $0.id == id }
    }

    /// Codex's own colour, and the first a new account takes.
    public static let codexID = "violet"
    public static let claudeID = "terracotta"
    public static let antigravityID = "amber"
    /// The order new accounts take the free colours in.
    public static let auto = ["violet", "aqua", "pink", "green", "amber", "coral", "blue", "sage", "terracotta", "graphite"]
    /// The colour a provider wears where the person chose none and cannot choose one. OpenCode's
    /// mark is monochrome by brand: Graphite, the text's ink, as Grok's; Mistral Vibe wears its own,
    /// Mistral, its logo's orange.
    public static let native: [String: String] = [
        "codex": codexID, "claude": claudeID, "antigravity": antigravityID,
        "grok": "graphite", "meta": "blue", "opencode": "graphite", "mistral": "mistral", "demo": "sage",
    ]

    /// A provider's own colour (`NATIVE_PRESETS`); an unknown one wears Sage.
    public static func native(for provider: ProviderID) -> ProviderPreset {
        byID(native[provider.rawValue]) ?? byID("sage")!
    }
}

/// `appearance.providers` of a Computer (contracts `appearanceSchema`): the order Settings lists
/// providers in, each account's colour preset, and the instances hidden from the picker.
public struct ProviderPrefs: Decodable, Hashable, Sendable {
    public var order: [String]
    public var colors: [String: String]
    public var hidden: [String]

    public init(order: [String] = [], colors: [String: String] = [:], hidden: [String] = []) {
        self.order = order
        self.colors = colors
        self.hidden = hidden
    }

    enum CodingKeys: String, CodingKey { case order, colors, hidden }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        order = c.lenient([String].self, .order) ?? []
        colors = c.lenient([String: String].self, .colors) ?? [:]
        hidden = c.lenient([String].self, .hidden) ?? []
    }
}

/// What `appearance.get` answers that the iPhone reads: the providers' part alone.
public struct AppearanceDocument: Decodable, Hashable, Sendable {
    public var providers: ProviderPrefs
    enum CodingKeys: String, CodingKey { case providers }
    public init(providers: ProviderPrefs = ProviderPrefs()) { self.providers = providers }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        providers = c.lenient(ProviderPrefs.self, .providers) ?? ProviderPrefs()
    }
}

/// A provider instance as the picker and Settings list it (providers.ts `ProviderEntry`).
public struct ProviderEntry: Identifiable, Hashable, Sendable {
    /// The instance id: claude:default, codex:default, or a managed account.
    public var id: String
    public var provider: ProviderID
    public var name: String
    public var account: ProviderAccount?
    public var preset: ProviderPreset?
    public var hidden = false
    /// An account switched off in Settings: out of the picker.
    public var disabled = false
    /// The catalogue lists its models.
    public var ready = false

    /// Its colour as its card shows it: its own, or its provider's.
    public var cardPreset: ProviderPreset { preset ?? ProviderPreset.native(for: provider) }

    /// Every provider instance in the person's order, coloured as the desktop colours them
    /// (providers.ts `providerEntries`): the saved order first; an instance it does not know yet
    /// after the last one of its kind; Codex and Claude accounts in their saved colour or the next
    /// free one; Antigravity in its saved colour or Amber; OpenCode and Mistral Vibe in their saved
    /// colour, else none (their card then wears their provider's own, Graphite or Mistral).
    public static func entries(catalog: ModelCatalog, prefs: ProviderPrefs) -> [ProviderEntry] {
        let adapters: [ProviderID] = [.claude, .codex, .grok, .meta, .antigravity, .opencode, .mistral, .demo]
        var found: [ProviderEntry] = []
        func add(_ id: String, _ provider: ProviderID, _ name: String) -> Int {
            if let at = found.firstIndex(where: { $0.id == id }) { return at }
            found.append(ProviderEntry(id: id, provider: provider, name: name))
            return found.count - 1
        }
        for account in catalog.accounts {
            found[add(account.id, account.provider, account.name)].account = account
        }
        for model in catalog.models {
            found[add(model.instance, model.provider, model.accountName ?? model.provider.label)].ready = true
        }
        for provider in catalog.errors.keys.sorted() where provider != "codex" {
            let id = ProviderID(provider)
            _ = add(id.defaultInstance, id, id.label)
        }
        func rank(_ e: ProviderEntry) -> Int { adapters.firstIndex(of: e.provider) ?? adapters.count }
        // A stable sort: accounts keep the order the registry lists them in.
        let byDefault = found.enumerated().sorted { (rank($0.element), $0.offset) < (rank($1.element), $1.offset) }.map(\.element)
        var ordered: [ProviderEntry] = prefs.order.compactMap { id in found.first { $0.id == id } }
        for entry in byDefault where !ordered.contains(where: { $0.id == entry.id }) {
            var at = -1
            for (i, e) in ordered.enumerated() where e.provider == entry.provider || rank(e) < rank(entry) { at = i }
            ordered.insert(entry, at: at + 1)
        }
        // Codex keeps its colours; Claude's own account starts in terracotta; new accounts take free ones.
        var taken = Set(ordered.filter { $0.provider == .codex || $0.provider == .claude }.compactMap { ProviderPreset.byID(prefs.colors[$0.id])?.id })
        var colours: [String: ProviderPreset] = [:]
        for entry in byDefault.filter({ $0.provider == .codex }) + byDefault.filter({ $0.provider == .claude }) {
            var id = prefs.colors[entry.id]
            if ProviderPreset.byID(id) == nil {
                if entry.id == "claude:default" {
                    id = ProviderPreset.claudeID
                } else if entry.id == "codex:default", !taken.contains(ProviderPreset.codexID) {
                    id = ProviderPreset.codexID
                } else {
                    id = ProviderPreset.auto.first { !taken.contains($0) } ?? ProviderPreset.codexID
                }
                taken.insert(id!)
            }
            colours[entry.id] = ProviderPreset.byID(id)
        }
        for i in ordered.indices {
            let id = ordered[i].id
            if let colour = colours[id] { ordered[i].preset = colour }
            if ordered[i].provider == .antigravity {
                ordered[i].preset = ProviderPreset.byID(prefs.colors[id]) ?? ProviderPreset.byID(ProviderPreset.antigravityID)
            }
            if ordered[i].provider == .opencode || ordered[i].provider == .mistral {
                ordered[i].preset = ProviderPreset.byID(prefs.colors[id])
            }
            ordered[i].hidden = prefs.hidden.contains(id)
            ordered[i].disabled = ordered[i].account?.enabled == false
        }
        return ordered
    }
}
