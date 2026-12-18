import CoreGraphics
import Foundation

/// The mark a provider is drawn with: one per runtime the person can be talking to, and a neutral
/// one for any other. The mark says the runtime (Claude Code, Codex, Antigravity…), not the model:
/// a Claude model run by Antigravity still wears Antigravity's «A».
///
/// The outlines are the desktop's own, path for path (apps/renderer ModelPicker.tsx
/// `PROVIDER_PATHS`): 24 × 24 boxes filled with one colour (OpenCode's in two tones of it: its
/// recessed block, `innerPaths`, at `innerOpacity`). Where providers are chosen the picker paints
/// them in the account's colour (or the brand's, for Meta and Antigravity); everywhere else they
/// stay monochrome, in the ink of the text beside them.
public enum ProviderLogo: String, CaseIterable, Sendable, Hashable {
    /// Claude Code: the pixel critter.
    case claude
    /// Codex / OpenAI: the blossom with its prompt.
    case openai
    /// Antigravity (and Gemini): the «A».
    case antigravity
    /// Grok / xAI: the slash and its orbit.
    case grok
    /// Meta Code: the infinity loop.
    case meta
    /// OpenCode: T3 Code's monolith, its frame and its recessed block.
    case opencode
    /// Mistral Vibe: the pixel «M» of Mistral's five stripes, in one colour.
    case mistral
    /// The diagnostic stream: a terminal.
    case demo
    /// Any other provider: the desktop's plain block.
    case generic

    private static let byProvider: [String: ProviderLogo] = [
        "claude": .claude, "anthropic": .claude,
        "codex": .openai, "openai": .openai, "chatgpt": .openai,
        "antigravity": .antigravity, "gemini": .antigravity, "google": .antigravity,
        "grok": .grok, "xai": .grok,
        "meta": .meta, "muse": .meta, "llama": .meta,
        "opencode": .opencode,
        "mistral": .mistral, "vibe": .mistral,
        "demo": .demo,
    ]

    private static let byModel: [(String, ProviderLogo)] = [
        ("claude", .claude), ("opus", .claude), ("sonnet", .claude), ("haiku", .claude), ("fable", .claude),
        ("gpt", .openai), ("codex", .openai),
        ("gemini", .antigravity),
        ("grok", .grok),
        ("muse", .meta), ("llama", .meta),
        ("mistral", .mistral), ("devstral", .mistral), ("codestral", .mistral),
    ]

    /// The provider's own mark; for a provider nobody knows, the mark its model's name points to;
    /// else the neutral one. An account's instance id ("codex:work") reads as its provider.
    public init(provider: ProviderID, model: String = "") {
        let id = provider.rawValue.lowercased().split(separator: ":").first.map(String.init) ?? ""
        if let known = Self.byProvider[id] {
            self = known
            return
        }
        let name = model.lowercased()
        self = Self.byModel.first { name.contains($0.0) }?.1 ?? .generic
    }

    /// Who it is, for VoiceOver.
    public var name: String {
        switch self {
        case .claude: "Claude"
        case .openai: "Codex"
        case .antigravity: "Antigravity"
        case .grok: "Grok"
        case .meta: "Meta Code"
        case .opencode: "OpenCode"
        case .mistral: "Mistral Vibe"
        case .demo: "Diagnostic"
        case .generic: "Modello"
        }
    }

    /// The mark's outlines in its 24 × 24 box, as the desktop's SVG path data, one per `<path>`.
    public var paths: [String] {
        switch self {
        case .claude: [
            "M20.998 10.949H24v3.102h-3v3.028h-1.487V20H18v-2.921h-1.487V20H15v-2.921H9V20H7.488v-2.921H6V20H4.487v-2.921H3V14.05H0V10.95h3V5h17.998v5.949zM6 10.949h1.488V8.102H6v2.847zm10.51 0H18V8.102h-1.49v2.847z"
        ]
        case .openai: [
            "M9.064 3.344a4.578 4.578 0 012.285-.312c1 .115 1.891.54 2.673 1.275.01.01.024.017.037.021a.09.09 0 00.043 0 4.55 4.55 0 013.046.275l.047.022.116.057a4.581 4.581 0 012.188 2.399c.209.51.313 1.041.315 1.595a4.24 4.24 0 01-.134 1.223.123.123 0 00.03.115c.594.607.988 1.33 1.183 2.17.289 1.425-.007 2.71-.887 3.854l-.136.166a4.548 4.548 0 01-2.201 1.388.123.123 0 00-.081.076c-.191.551-.383 1.023-.74 1.494-.9 1.187-2.222 1.846-3.711 1.838-1.187-.006-2.239-.44-3.157-1.302a.107.107 0 00-.105-.024c-.388.125-.78.143-1.204.138a4.441 4.441 0 01-1.945-.466 4.544 4.544 0 01-1.61-1.335c-.152-.202-.303-.392-.414-.617a5.81 5.81 0 01-.37-.961 4.582 4.582 0 01-.014-2.298.124.124 0 00.006-.056.085.085 0 00-.027-.048 4.467 4.467 0 01-1.034-1.651 3.896 3.896 0 01-.251-1.192 5.189 5.189 0 01.141-1.6c.337-1.112.982-1.985 1.933-2.618.212-.141.413-.251.601-.33.215-.089.43-.164.646-.227a.098.098 0 00.065-.066 4.51 4.51 0 01.829-1.615 4.535 4.535 0 011.837-1.388zm3.482 10.565a.637.637 0 000 1.272h3.636a.637.637 0 100-1.272h-3.636zM8.462 9.23a.637.637 0 00-1.106.631l1.272 2.224-1.266 2.136a.636.636 0 101.095.649l1.454-2.455a.636.636 0 00.005-.64L8.462 9.23z"
        ]
        case .antigravity: [
            "M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z"
        ]
        case .grok: [
            "M9.26905 15.284L17.2479 9.36086C17.6391 9.07047 18.1981 9.18374 18.3845 9.63478C19.3655 12.0135 18.9272 14.8721 16.9755 16.8349C15.0238 18.7976 12.3082 19.228 9.8261 18.2477L7.1146 19.5102C11.0037 22.1834 15.7263 21.5223 18.6774 18.5525C21.0182 16.1985 21.7432 12.9897 21.0653 10.0961L21.0714 10.1023C20.0884 5.85143 21.3131 4.15233 23.8218 0.677913C23.8812 0.595532 23.9406 0.513151 24 0.428711L20.6987 3.74866V3.73836L9.267 15.2861",
            "M7.62249 16.7237C4.83113 14.0422 5.3124 9.89222 7.69417 7.49905C9.45541 5.72786 12.341 5.00497 14.86 6.06768L17.5653 4.81138C17.0779 4.45714 16.4533 4.07613 15.7365 3.80839C12.4966 2.46764 8.6178 3.13492 5.98413 5.78141C3.45081 8.32904 2.65415 12.2463 4.02219 15.5889C5.04412 18.0871 3.36889 19.8541 1.68137 21.6377C1.08337 22.2699 0.483318 22.9022 0 23.5716L7.62045 16.7257"
        ]
        case .meta: [
            "M6.897 4h-.024l-.031 2.615h.022c1.715 0 3.046 1.357 5.94 6.246l.175.297.012.02 1.62-2.438-.012-.019a48.763 48.763 0 00-1.098-1.716 28.01 28.01 0 00-1.175-1.629C10.413 4.932 8.812 4 6.896 4z",
            "M6.873 4C4.95 4.01 3.247 5.258 2.02 7.17a4.352 4.352 0 00-.01.017l2.254 1.231.011-.017c.718-1.083 1.61-1.774 2.568-1.785h.021L6.896 4h-.023z",
            "M2.019 7.17l-.011.017C1.2 8.447.598 9.995.274 11.664l-.005.022 2.534.6.004-.022c.27-1.467.786-2.828 1.456-3.845l.011-.017L2.02 7.17z",
            "M2.807 12.264l-2.533-.6-.005.022c-.177.918-.267 1.851-.269 2.786v.023l2.598.233v-.023a12.591 12.591 0 01.21-2.44z",
            "M2.677 15.537a5.462 5.462 0 01-.079-.813v-.022L0 14.468v.024a8.89 8.89 0 00.146 1.652l2.535-.585a4.106 4.106 0 01-.004-.022z",
            "M3.27 16.89c-.284-.31-.484-.756-.589-1.328l-.004-.021-2.535.585.004.021c.192 1.01.568 1.85 1.106 2.487l.014.017 2.018-1.745a2.106 2.106 0 01-.015-.016z",
            "M10.78 9.654c-1.528 2.35-2.454 3.825-2.454 3.825-2.035 3.2-2.739 3.917-3.871 3.917a1.545 1.545 0 01-1.186-.508l-2.017 1.744.014.017C2.01 19.518 3.058 20 4.356 20c1.963 0 3.374-.928 5.884-5.33l1.766-3.13a41.283 41.283 0 00-1.227-1.886z",
            "M13.502 5.946l-.016.016c-.4.43-.786.908-1.16 1.416.378.483.768 1.024 1.175 1.63.48-.743.928-1.345 1.367-1.807l.016-.016-1.382-1.24z",
            "M20.918 5.713C19.853 4.633 18.583 4 17.225 4c-1.432 0-2.637.787-3.723 1.944l-.016.016 1.382 1.24.016-.017c.715-.747 1.408-1.12 2.176-1.12.826 0 1.6.39 2.27 1.075l.015.016 1.589-1.425-.016-.016z",
            "M23.998 14.125c-.06-3.467-1.27-6.566-3.064-8.396l-.016-.016-1.588 1.424.015.016c1.35 1.392 2.277 3.98 2.361 6.971v.023h2.292v-.022z",
            "M23.998 14.15v-.023h-2.292v.022c.004.14.006.282.006.424 0 .815-.121 1.474-.368 1.95l-.011.022 1.708 1.782.013-.02c.62-.96.946-2.293.946-3.91 0-.083 0-.165-.002-.247z",
            "M21.344 16.52l-.011.02c-.214.402-.519.67-.917.787l.778 2.462a3.493 3.493 0 00.438-.182 3.558 3.558 0 001.366-1.218l.044-.065.012-.02-1.71-1.784z",
            "M19.92 17.393c-.262 0-.492-.039-.718-.14l-.798 2.522c.449.153.927.222 1.46.222.492 0 .943-.073 1.352-.215l-.78-2.462c-.167.05-.341.075-.517.073z",
            "M18.323 16.534l-.014-.017-1.836 1.914.016.017c.637.682 1.246 1.105 1.937 1.337l.797-2.52c-.291-.125-.573-.353-.9-.731z",
            "M18.309 16.515c-.55-.642-1.232-1.712-2.303-3.44l-1.396-2.336-.011-.02-1.62 2.438.012.02.989 1.668c.959 1.61 1.74 2.774 2.493 3.585l.016.016 1.834-1.914a2.353 2.353 0 01-.014-.017z"
        ]
        case .opencode: [
            "M20 22H4V2h16v20ZM16 6H8v12h8V6Z"
        ]
        case .mistral: [
            "M4.5 4.5h3v3h-3Zm12 0h3v3h-3ZM4.5 7.5h6v3h-6Zm9 0h6v3h-6ZM4.5 10.5h15v3h-15ZM4.5 13.5h3v3h-3Zm6 0h3v3h-3Zm6 0h3v3h-3ZM1.5 16.5h9v3h-9Zm12 0h9v3h-9Z"
        ]
        case .demo: [
            "M4 5h16v14H4Zm4 5 3 2.5L8 15m5 0h3"
        ]
        case .generic: ["M4 2h16v19H4Z"]
        }
    }

    /// Every outline as one path's data.
    public var pathData: String { paths.joined(separator: " ") }

    /// What a mark draws in its second tone, at `innerOpacity` of its colour: OpenCode's recessed
    /// block in the window's lower half. Kept apart from `paths`: one even-odd path would fill the
    /// block solid and lose the tone.
    public var innerPaths: [String] { self == .opencode ? ["M8 10h8v8H8Z"] : [] }
    /// The recessed block's opacity (OpenCode's mark and its creatures, `fill-opacity=".38"`).
    public static let innerOpacity = 0.38

    /// Claude's critter has its eyes as holes (`fill-rule="evenodd"`), OpenCode's frame its window;
    /// the others fill whole.
    public var evenOdd: Bool { self == .claude || self == .opencode }

    /// The diagnostic stream's terminal is a line, not a shape: its stroke's width in the box.
    public var strokeWidth: CGFloat? { self == .demo ? 1.7 : nil }
}
