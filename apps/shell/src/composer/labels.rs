//! The words and colours of the footer's controls, as the renderer writes them: the
//! providers' names (ui.tsx `providerLabel`), the permission modes (contracts
//! `permissionModes`), the efforts and the model button's parts (ModelPicker.tsx
//! `modelLabelParts`), its tooltip and the colour its mark takes on hover (ModelTrigger.tsx).
use super::fit::ModelParts;
use super::models::{ModelSelection, PermissionMode};
use crate::timeline::worklog::tint::{PRESETS, Preset};
use cadrega_core_client::{ModelCatalog, ModelDescriptor, Provider};
use gpui::Hsla;

/// The shortcut that opens the model picker, in the tooltip's chip.
pub const PICKER_KEYS: &str = "⌃⇧M";

pub fn provider_id(p: Provider) -> &'static str {
    match p {
        Provider::Codex => "codex",
        Provider::Claude => "claude",
        Provider::Grok => "grok",
        Provider::Meta => "meta",
        Provider::Antigravity => "antigravity",
        Provider::Opencode => "opencode",
        Provider::Mistral => "mistral",
        Provider::Demo => "demo",
        Provider::Unknown => "unknown",
    }
}

pub fn provider_label(p: Provider) -> &'static str {
    match p {
        Provider::Demo => "Diagnostic stream",
        Provider::Codex => "Codex",
        Provider::Grok => "Grok",
        Provider::Meta => "Muse",
        Provider::Antigravity => "Gemini",
        Provider::Opencode => "OpenCode",
        Provider::Mistral => "Mistral",
        _ => "Claude",
    }
}

/// Whether at least one real (non-diagnostic) provider has ready models in the catalog.
pub fn has_real_models(catalog: &ModelCatalog) -> bool {
    catalog.models.iter().any(|m| m.provider != Provider::Demo)
}

/// `instanceId`: the account a selection or a model runs on.
pub fn instance_id(provider: Provider, instance: Option<&str>) -> String {
    instance.map_or_else(|| format!("{}:default", provider_id(provider)), str::to_string)
}

/// One permission mode as the picker lists it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PermissionOption {
    pub mode: PermissionMode,
    pub label: &'static str,
    pub description: &'static str,
}

const fn opt(mode: PermissionMode, label: &'static str, description: &'static str) -> PermissionOption {
    PermissionOption { mode, label, description }
}

/// contracts `permissionModes(provider)`.
pub fn permission_modes(provider: Provider) -> Vec<PermissionOption> {
    use PermissionMode::*;
    let ask_codex = opt(Ask, cadrega_i18n::t("shell.composer.requestApproval"), cadrega_i18n::t("shell.composer.askBeforeWorkingOutsideThe"));
    match provider {
        Provider::Antigravity => vec![
            opt(Ask, cadrega_i18n::t("shell.composer.manual"), cadrega_i18n::t("shell.composer.nativeAntigravityRequestsAppearIn")),
            opt(AcceptEdits, cadrega_i18n::t("shell.composer.acceptEdits"), cadrega_i18n::t("shell.composer.allowFileEditsAndAsk")),
            opt(FullAccess, cadrega_i18n::t("shell.composer.fullAccess"), cadrega_i18n::t("shell.composer.allowToolsWithoutApprovalQuestions")),
        ],
        // OpenCode's own rules (ask or allow, tool by tool), set by the session's ruleset: no «auto».
        Provider::Opencode => vec![
            opt(Ask, cadrega_i18n::t("shell.composer.manual"), cadrega_i18n::t("shell.composer.opencodePermissionRequestsAppearIn")),
            opt(AcceptEdits, cadrega_i18n::t("shell.composer.acceptEdits"), cadrega_i18n::t("shell.composer.askForCommands")),
            opt(FullAccess, cadrega_i18n::t("shell.composer.fullAccess"), cadrega_i18n::t("shell.composer.allowToolsWithoutApprovalQuestions")),
        ],
        // Mistral Vibe's approval policies (ask, accept-edits, auto-approve); never its
        // smart-approve. The catalog's `permissionModes` says which the runtime advertised.
        Provider::Mistral => vec![
            opt(Ask, cadrega_i18n::t("shell.composer.manual"), cadrega_i18n::t("shell.composer.mistralPermissionRequestsAppearIn")),
            opt(AcceptEdits, cadrega_i18n::t("shell.composer.acceptEdits"), cadrega_i18n::t("shell.composer.askForCommands")),
            opt(FullAccess, cadrega_i18n::t("shell.composer.fullAccess"), cadrega_i18n::t("shell.composer.approveAllToolsWithoutRequests")),
        ],
        Provider::Meta => vec![
            opt(Ask, cadrega_i18n::t("shell.composer.nativePermissions"), cadrega_i18n::t("shell.composer.metaCodeManagesSandboxingAnd")),
            opt(FullAccess, cadrega_i18n::t("shell.composer.fullAccess"), cadrega_i18n::t("shell.composer.unsandboxedAccessWithoutApprovalPrompts")),
        ],
        Provider::Codex => vec![
            ask_codex,
            opt(Auto, cadrega_i18n::t("shell.composer.approveForMe"), cadrega_i18n::t("shell.composer.letTheNativeReviewerDecide")),
            opt(FullAccess, cadrega_i18n::t("shell.composer.fullAccess"), cadrega_i18n::t("shell.composer.unrestrictedAccessToTheInternet")),
        ],
        Provider::Claude => vec![
            opt(Auto, cadrega_i18n::t("shell.composer.auto"), cadrega_i18n::t("shell.composer.claudeHandlesPermissions")),
            opt(Ask, cadrega_i18n::t("shell.composer.manual"), cadrega_i18n::t("shell.composer.askBeforeActionsThatRequire")),
            opt(AcceptEdits, cadrega_i18n::t("shell.composer.acceptEdits"), cadrega_i18n::t("shell.composer.allowFileEditsAndKeep")),
            opt(FullAccess, cadrega_i18n::t("shell.composer.bypassPermissions"), cadrega_i18n::t("shell.composer.allowAllPermissionsWithoutApproval")),
        ],
        Provider::Grok => vec![
            opt(Auto, cadrega_i18n::t("shell.composer.auto"), cadrega_i18n::t("shell.composer.grokHandlesPermissions")),
            opt(Ask, cadrega_i18n::t("shell.composer.manual"), cadrega_i18n::t("shell.composer.askBeforeActionsThatRequire")),
            opt(AcceptEdits, cadrega_i18n::t("shell.composer.acceptEdits"), cadrega_i18n::t("shell.composer.allowFileEditsAndKeep")),
            opt(FullAccess, cadrega_i18n::t("shell.composer.bypassPermissions"), cadrega_i18n::t("shell.composer.allowAllPermissionsWithoutApproval")),
        ],
        _ => vec![ask_codex],
    }
}

/// models.ts `pickerPermissionModes`: Antigravity lists only what its runtime reports;
/// Mistral Vibe too once its runtime has reported (an organization or
/// `enable_auto_approve = false` withholds auto-approve), all three before.
pub fn picker_permission_modes(provider: Provider, catalog: Option<&ModelCatalog>) -> Vec<PermissionOption> {
    let rows = permission_modes(provider);
    if provider == Provider::Mistral {
        let Some(reported) = catalog.and_then(|c| c.permission_modes.as_ref()).and_then(|m| m.get("mistral")) else { return rows };
        return rows.into_iter().filter(|r| reported.contains(&r.mode)).collect();
    }
    if provider != Provider::Antigravity {
        return rows;
    }
    let reported = catalog.and_then(|c| c.permission_modes.as_ref()).and_then(|m| m.get("antigravity")).cloned().unwrap_or_default();
    rows.into_iter().filter(|r| reported.contains(&r.mode)).collect()
}

/// The composer has the permission's control (Composer.tsx `permissioned`).
pub fn permissioned(provider: Provider, catalog: Option<&ModelCatalog>) -> bool {
    provider != Provider::Demo && !picker_permission_modes(provider, catalog).is_empty()
}

/// The thinking effort's words (ModelPicker.tsx `EFFORT_LABELS`, `effortText`).
pub fn effort_text(effort: &str) -> String {
    match effort {
        "auto" => cadrega_i18n::t("shell.composer.automatic").into(),
        "low" | "none" | "minimal" => cadrega_i18n::t("shell.composer.instant").into(),
        "medium" => cadrega_i18n::t("shell.composer.medium").into(),
        "high" => cadrega_i18n::t("shell.composer.high").into(),
        "xhigh" => cadrega_i18n::t("shell.composer.veryHigh").into(),
        "max" => cadrega_i18n::t("shell.composer.max").into(),
        "ultra" => cadrega_i18n::t("shell.composer.ultra").into(),
        // GPT-6.3 Astra's own level past Ultra (Codex 0.177), shown where the catalogue lists it.
        "persistent" => cadrega_i18n::t("shell.composer.persistent").into(),
        other => other.into(),
    }
}

/// models.ts `catalogModelLabel` without the Contributor tier (`closedLabel`).
pub fn closed_label(m: &ModelDescriptor) -> String {
    if m.provider == Provider::Antigravity {
        return m.label.clone();
    }
    let mut label = m.label.trim_end().to_string();
    // `\s*\((low|medium|high)\)$`, case-insensitively. The suffix is ASCII: its start is read
    // only where it falls between two characters, so an accented or CJK label never splits.
    if let Some(level) = level_suffix(&label) {
        label.truncate(level);
        label = label.trim_end().to_string();
    }
    // `\s*(?:with\s+\S+\s+context|\(\S+\s+context\))$`
    let lower = label.to_ascii_lowercase();
    if lower.ends_with("context") {
        let words: Vec<&str> = label.split_whitespace().collect();
        let n = words.len();
        if n >= 3 && words[n - 3].eq_ignore_ascii_case("with") {
            label = words[..n - 3].join(" ");
        }
    } else if lower.ends_with("context)") {
        let words: Vec<&str> = label.split_whitespace().collect();
        let n = words.len();
        if n >= 2 && words[n - 2].starts_with('(') {
            label = words[..n - 2].join(" ");
        }
    }
    let label = label.trim().to_string();
    label.strip_suffix(" Contributor").map(str::to_string).unwrap_or(label)
}

/// Where a label's `(low|medium|high)` suffix starts (ModelPicker.tsx `LEVEL_SUFFIX`), on a
/// character boundary whatever the label's script.
pub fn level_suffix(label: &str) -> Option<usize> {
    let trimmed = label.trim_end();
    ["low", "medium", "high"].iter().find_map(|level| {
        let suffix = format!("({level})");
        let start = trimmed.len().checked_sub(suffix.len())?;
        (trimmed.is_char_boundary(start) && trimmed[start..].eq_ignore_ascii_case(&suffix)).then_some(start)
    })
}

/// The level a `(low|medium|high)` label names, lower case.
pub fn level_of(label: &str) -> Option<String> {
    let start = level_suffix(label)?;
    let trimmed = label.trim_end();
    Some(trimmed[start + 1..trimmed.len() - 1].to_ascii_lowercase())
}

/// The context size a label names (`with 1M context`, `(1M context)`), or none for the standard one.
pub fn context_of(label: &str) -> Option<String> {
    let words: Vec<&str> = label.split_whitespace().collect();
    let n = words.len();
    let last = words.last()?.to_ascii_lowercase();
    if last == "context" && n >= 3 && words[n - 3].eq_ignore_ascii_case("with") {
        return Some(words[n - 2].to_string());
    }
    if last == "context)" && n >= 2 && words[n - 2].starts_with('(') {
        return Some(words[n - 2].trim_start_matches('(').to_string());
    }
    None
}

/// contracts `modelMatches`: the catalog's row for a selection.
pub fn model_for<'a>(catalog: Option<&'a ModelCatalog>, s: &ModelSelection) -> Option<&'a ModelDescriptor> {
    let id = instance_id(s.provider, s.provider_instance_id.as_deref());
    catalog?.models.iter().find(|m| {
        instance_id(m.provider, m.provider_instance_id.as_deref()) == id
            && if s.model.is_empty() {
                m.is_default
            } else {
                m.model == s.model || m.resolved_model.as_deref() == Some(&s.model) || m.aliases.iter().any(|a| *a == s.model)
            }
    })
}

/// ModelPicker.tsx `modelLabelParts`.
pub fn model_label_parts(s: &ModelSelection, model: Option<&ModelDescriptor>, gone: bool) -> ModelParts {
    if gone {
        return ModelParts { name: s.model.clone(), effort: cadrega_i18n::t("shell.composer.unavailableLower").into(), account: None };
    }
    let name = model.map(closed_label).filter(|n| !n.is_empty()).unwrap_or_else(|| provider_label(s.provider).into());
    ModelParts { name, effort: effort_text(&s.effort), account: model.and_then(|m| m.account_name.clone()).filter(|a| !a.is_empty()) }
}

/// The account's name as the catalog knows it, for the tooltip of a model with none.
pub fn account_name(catalog: Option<&ModelCatalog>, s: &ModelSelection) -> Option<String> {
    let id = instance_id(s.provider, s.provider_instance_id.as_deref());
    catalog?.accounts.iter().find(|a| a.id == id).and_then(|a| a.name.clone()).filter(|n| !n.is_empty())
}

/// ModelTrigger.tsx `triggerTip`: everything a narrowed label leaves out, the account last.
pub fn trigger_tip(parts: &ModelParts, s: &ModelSelection, entry_name: Option<&str>) -> String {
    let account = parts.account.clone().or_else(|| entry_name.map(str::to_string)).unwrap_or_else(|| provider_label(s.provider).into());
    let mut out: Vec<String> = vec![parts.name.clone()];
    if !parts.effort.is_empty() {
        out.push(parts.effort.clone());
    }
    if s.fast {
        out.push(cadrega_i18n::t("shell.composer.speed").into());
    }
    out.push(account);
    out.retain(|p| !p.is_empty());
    out.join(" · ")
}

/// The colour a provider wears where nobody chose one (providers.ts `NATIVE_PRESETS`). OpenCode
/// has none: its mark is the text's ink (w9-opencode-creatures §5, §6), so the model button's
/// mark under the pointer takes the label's own ink, or the colour the person chose for the account.
pub fn native_preset(provider: Provider) -> Option<&'static Preset> {
    let id = match provider {
        Provider::Codex => "violet",
        Provider::Claude => "terracotta",
        Provider::Antigravity => "amber",
        Provider::Grok => "graphite",
        Provider::Meta => "blue",
        Provider::Mistral => "mistral",
        Provider::Demo => "sage",
        Provider::Opencode | Provider::Unknown => return None,
    };
    PRESETS.iter().find(|p| p.id == id)
}

pub fn preset(id: &str) -> Option<&'static Preset> {
    PRESETS.iter().find(|p| p.id == id)
}

/// ModelTrigger.tsx `triggerHue`: the account's own colour (`account_preset`, from Settings ›
/// Provider), or its provider's; the mark's colour for the dark theme and for the light one.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Hue {
    pub dark: Hsla,
    pub light: Hsla,
}

impl Hue {
    pub fn of(preset: &Preset) -> Hue {
        let c = |s: &str| crate::kit::css::color(s).unwrap_or(gpui::transparent_black());
        Hue { dark: c(preset.mark), light: c(preset.light_mark) }
    }
    pub fn in_mode(self, light: bool) -> Hsla {
        if light { self.light } else { self.dark }
    }
}

pub fn trigger_hue(s: &ModelSelection, account_preset: Option<&str>) -> Option<Hue> {
    account_preset.and_then(preset).or_else(|| native_preset(s.provider)).map(Hue::of)
}

/// The permission's label for a mode, or «Non disponibile».
pub fn permission_label(provider: Provider, catalog: Option<&ModelCatalog>, mode: PermissionMode) -> &'static str {
    picker_permission_modes(provider, catalog).iter().find(|o| o.mode == mode).map_or(cadrega_i18n::t("shell.composer.unavailable"), |o| o.label)
}

/// contracts `permissionModeFor`: the draft's mode for a provider, «ask» when none.
pub fn permission_key(provider: Provider) -> &'static str {
    provider_id(provider)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn model(label: &str) -> ModelDescriptor {
        serde_json::from_value(serde_json::json!({"provider": "grok", "model": "m", "label": label, "effort": "", "efforts": [], "isDefault": false})).unwrap()
    }

    #[test]
    fn every_level_a_catalog_lists_has_its_word() {
        // GPT-6.3 Astra's own level past Ultra reads as a word, not as the catalog's key.
        assert_eq!(effort_text("ultra"), "Ultra");
        assert_eq!(effort_text("persistent"), "Persistente");
        // A level this build does not know still shows, as the catalog names it.
        assert_eq!(effort_text("relentless"), "relentless");
    }

    #[test]
    fn closed_label_never_splits_a_multibyte_character() {
        for (label, closed) in [
            ("Grok 4 Rápido", "Grok 4 Rápido"),
            ("Grok 4 Rápido (high)", "Grok 4 Rápido"),
            ("Rá (low)", "Rá"),
            ("クロード", "クロード"),
            ("クロード (MEDIUM)", "クロード"),
            ("模型高速", "模型高速"),
            ("🚀🚀", "🚀🚀"),
            ("🚀 Rocket (low)", "🚀 Rocket"),
            ("Ünïcödé with 1M context", "Ünïcödé"),
            ("Ünïcödé (1M context)", "Ünïcödé"),
            ("é", "é"),
            ("", ""),
        ] {
            assert_eq!(closed_label(&model(label)), closed, "{label}");
        }
    }

    #[test]
    fn level_and_context_suffixes_read_on_character_boundaries() {
        assert_eq!(level_suffix("Grok 4 Rápido"), None);
        assert_eq!(level_of("Sonnet (High)").as_deref(), Some("high"));
        assert_eq!(level_of("Ráp (low) "), Some("low".into()));
        assert_eq!(level_of("日本語"), None);
        assert_eq!(context_of("Sonnet 4.5 with 1M context").as_deref(), Some("1M"));
        assert_eq!(context_of("Sonnet 4.5 (1M context)").as_deref(), Some("1M"));
        assert_eq!(context_of("Sonnet 4.5"), None);
        assert_eq!(context_of("🚀"), None);
    }

    #[test]
    fn opencode_is_named_and_permitted_as_the_contracts_say() {
        assert_eq!((provider_id(Provider::Opencode), provider_label(Provider::Opencode)), ("opencode", "OpenCode"));
        assert_eq!(instance_id(Provider::Opencode, None), "opencode:default");
        // contracts `permissionModes("opencode")`: ask, acceptEdits, fullAccess, in that order, no «auto».
        let modes = permission_modes(Provider::Opencode);
        assert_eq!(modes.iter().map(|o| o.mode).collect::<Vec<_>>(), [PermissionMode::Ask, PermissionMode::AcceptEdits, PermissionMode::FullAccess]);
        let contracts = include_str!("../../../../packages/contracts/src/permissions.ts");
        let block = contracts.split("provider === \"opencode\"").nth(1).and_then(|b| b.split("if (provider").next()).expect("the contracts list OpenCode's modes");
        for o in &modes {
            assert!(block.contains(&format!("label: \"{}\"", o.label)) && block.contains(&format!("description: \"{}\"", o.description)), "{:?} differs from permissions.ts", o.mode);
        }
        // Every mode stays offered: no runtime report narrows them, as it does Antigravity's.
        assert_eq!(picker_permission_modes(Provider::Opencode, None), modes);
        assert!(permissioned(Provider::Opencode, None));
        // No colour of its own: the mark keeps the label's ink unless the person chose one for the account.
        assert!(native_preset(Provider::Opencode).is_none());
        let s = ModelSelection { provider: Provider::Opencode, provider_instance_id: None, model: "opencode/big-pickle".into(), effort: String::new(), fast: false };
        assert_eq!(trigger_hue(&s, None), None);
        assert_eq!(trigger_hue(&s, Some("aqua")), Some(Hue::of(preset("aqua").unwrap())));
    }

    #[test]
    fn mistral_is_named_permitted_and_coloured_as_the_contracts_say() {
        assert_eq!((provider_id(Provider::Mistral), provider_label(Provider::Mistral)), ("mistral", "Mistral"));
        assert_eq!(instance_id(Provider::Mistral, None), "mistral:default");
        // contracts `permissionModes("mistral")`: Vibe's ask, accept-edits, auto-approve; no «auto».
        let modes = permission_modes(Provider::Mistral);
        assert_eq!(modes.iter().map(|o| o.mode).collect::<Vec<_>>(), [PermissionMode::Ask, PermissionMode::AcceptEdits, PermissionMode::FullAccess]);
        let contracts = include_str!("../../../../packages/contracts/src/permissions.ts");
        let block = contracts.split("provider === \"mistral\"").nth(1).and_then(|b| b.split("if (provider").next()).expect("the contracts list Mistral's modes");
        for o in &modes {
            assert!(block.contains(&format!("label: \"{}\"", o.label)), "{:?}'s label differs from permissions.ts", o.mode);
            assert!(block.contains(&format!("description: \"{}\"", o.description)), "{:?}'s description differs from permissions.ts", o.mode);
        }
        assert!(permissioned(Provider::Mistral, None));
        assert_eq!(picker_permission_modes(Provider::Mistral, None), modes, "all three before the runtime reports");
        // An organization or `enable_auto_approve = false` withholds auto-approve: the runtime's report narrows them.
        let catalog: ModelCatalog = serde_json::from_value(serde_json::json!({ "models": [], "permissionModes": { "mistral": ["ask", "acceptEdits"] } })).unwrap();
        assert_eq!(picker_permission_modes(Provider::Mistral, Some(&catalog)).iter().map(|o| o.mode).collect::<Vec<_>>(), [PermissionMode::Ask, PermissionMode::AcceptEdits]);
        // Its own orange where nobody chose a colour (providers.ts `NATIVE_PRESETS`), no longer Coral.
        assert_eq!(native_preset(Provider::Mistral).map(|p| p.id), Some("mistral"));
        let s = ModelSelection { provider: Provider::Mistral, provider_instance_id: None, model: "mistral-5-0-nano".into(), effort: "low".into(), fast: false };
        assert_eq!(trigger_hue(&s, None), Some(Hue::of(preset("mistral").unwrap())));
        assert_eq!((preset("mistral").unwrap().mark, preset("mistral").unwrap().light_mark), ("#ff8205", "#c94f00"));
        // A colour chosen for the account still wins.
        assert_eq!(trigger_hue(&s, Some("aqua")), Some(Hue::of(preset("aqua").unwrap())));
    }
}
