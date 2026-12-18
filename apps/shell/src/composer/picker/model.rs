//! Vetro · Lista. One row per provider/model, resolving the best account before
//! ranking the list. Only committing a row changes the composer's selection.
use super::super::keys::{KeyOutcome, PickerKey, step};
use super::super::labels::{closed_label, context_of, effort_text, instance_id, level_of, level_suffix, provider_id, provider_label};
use super::super::models::ModelSelection;
use cadrega_core_client::{ModelCatalog, ModelDescriptor, Provider};
use serde_json::Value;
use std::cmp::Reverse;
use std::rc::Rc;
use unicode_segmentation::UnicodeSegmentation;

/// Only installed CLIs belong in the picker. The core decides which operations
/// are safe for this installation, including which alternate binary is newer.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CliVersionHint {
    pub provider: String,
    pub label: String,
    pub installed: String,
    pub latest: String,
    pub newer: bool,
    pub can_update: bool,
    pub alt_newer_path: Option<String>,
    pub updating: bool,
    pub updated: bool,
}

impl CliVersionHint {
    pub fn parse(value: &Value, completed: Option<&str>) -> Option<Vec<Self>> {
        // RPCs return ProviderVersions directly, SSE wraps it in another "versions".
        let versions = &value["versions"];
        let rows = versions.as_array().or_else(|| versions["versions"].as_array())?;
        Some(rows.iter().filter_map(|row| {
            let text = |key: &str| row[key].as_str().filter(|s| !s.trim().is_empty());
            let provider = text("provider")?;
            let newer = row["newer"] == true;
            let updating = row["updating"] == true;
            let alt_newer_path = row["alternateBinaries"].as_array().and_then(|bins| bins.iter()
                .filter(|bin| bin["newer"] == true)
                .find_map(|bin| bin["path"].as_str().filter(|p| !p.is_empty()).map(str::to_owned)));
            Some(Self {
                provider: provider.into(),
                label: text("label")?.into(),
                installed: text("installed")?.into(),
                latest: text("latest").unwrap_or_default().into(),
                newer,
                can_update: row["canUpdate"] == true,
                alt_newer_path,
                updating,
                updated: completed == Some(provider) && !newer && !updating && text("updateError").is_none(),
            })
        }).collect())
    }

    pub fn dot(&self, selected: Provider) -> bool {
        self.provider == provider_id(selected) && self.newer && !self.updating
    }
}

/// An account as Settings › Provider lists it: its colour, its name, whether it shows.
#[derive(Clone, Debug, PartialEq)]
pub struct ProviderEntry {
    pub id: String,
    pub provider: Provider,
    pub name: String,
    pub preset: Option<String>,
    pub hidden: bool,
    pub disabled: bool,
}

/// What the picker knows beyond the snapshot: Settings' accounts in order, and whether this
/// page is another Computer's (its signed-out accounts sign in over there).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct PickerContext {
    pub entries: Vec<ProviderEntry>,
    pub other_computer: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ModelStep {
    Effort,
    Catalog,
}

/// How much is left in an account's binding window (usage.ts `headroomOf`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Headroom {
    Ok,
    Low,
    Critical,
    Exhausted,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Account {
    pub entry: ProviderEntry,
    pub left: Option<(i64, Headroom)>,
    pub tip: String,
    pub note: Option<String>,
    pub disabled: bool,
}

impl Account {
    pub fn quota(&self) -> String {
        self.left.map_or_else(|| "—".into(), |(n, _)| format!("{n}%"))
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum ModelRow {
    Model { index: usize, account: usize, label: String, checked: bool },
    SignIn { account: usize, disabled: bool },
    Unavailable { account: usize },
    MoreModels,
    BackToModels,
    CliUpdate {
        provider: String, label: String, installed: String, latest: String,
        can_update: bool, alt_newer_path: Option<String>, updating: bool, updated: bool,
    },
    ManageProviders,
    DefaultModel,
}

impl ModelRow {
    pub fn focusable(&self) -> bool {
        !matches!(self, Self::SignIn { disabled: true, .. } | Self::Unavailable { .. }
            | Self::CliUpdate { updating: true, .. } | Self::CliUpdate { updated: true, .. })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ModelFocus {
    Heading,
    Speed,
    Range,
    Context(usize),
    Row(usize),
}

/// Keep stable identities across snapshots, never indices into a previous catalog.
#[derive(Clone, Debug, PartialEq)]
pub struct AccountScope {
    pub title: String,
    provider: Provider,
    key: String,
    preferred: String,
    previous: String,
    cursor: usize,
}

#[derive(Clone, Debug, PartialEq)]
struct Recent {
    provider: Provider,
    instance: String,
    key: String,
    model: String,
    level: String,
}

#[derive(Clone, Copy, PartialOrd, Ord, PartialEq, Eq, Debug)]
struct Rank {
    literal: bool,
    points: usize,
}

/// The best matching account wins each model's row. Only then order the rows
/// by score and model recency, retaining catalog order for the remaining ties.
struct Candidate {
    row: ModelRow,
    rank: Rank,
    account_order: usize,
    model_order: usize,
    remembered_variant: bool,
}

impl Candidate {
    fn preference(&self) -> (Reverse<Rank>, usize, bool) {
        (Reverse(self.rank), self.account_order, !self.remembered_variant)
    }
}

/// What Settings page a row opens.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CatalogPage {
    Providers,
    ProviderVersions,
    Models,
}

#[derive(Clone, Debug, PartialEq)]
pub enum ModelCommit {
    /// A new selection: the draft (and the chat's configuration) follows; the picker stays open.
    Select(ModelSelection),
    CliUpdate { provider: String },
    CliUseBinary { provider: String, path: String },
    /// Settings, in place of the picker.
    Settings(CatalogPage),
}

#[derive(Clone, Debug, PartialEq)]
pub struct ModelPickerState {
    pub cli_hints: Rc<Vec<CliVersionHint>>,
    pub local: bool,
    pub models: Vec<ModelDescriptor>,
    pub selection: ModelSelection,
    pub accounts: Vec<Account>,
    pub other_computer: Option<String>,
    pub step: ModelStep,
    pub query: String,
    pub cursor: usize,
    pub selected_all: bool,
    pub scope: Option<AccountScope>,
    pub others: bool,
    // Most recent first. Account preferences and context/effort survive live catalog updates.
    recent: Vec<Recent>,
    pub rows: Vec<ModelRow>,
    pub focus: ModelFocus,
    /// The slider's levels for the selected model, and where it is.
    pub levels: Vec<String>,
    pub effort: usize,
    pub loading: bool,
    /// The level the slider shows when the core runs another (Max and Ultra are the picture's
    /// over the model's last effort): kept across snapshots while it still says the same.
    pub visual: Option<String>,
    /// The current model's context windows (ModelPicker.tsx `contexts`), Standard first: the
    /// models' indices, and each one's words.
    pub variants: Vec<(usize, String)>,
}

pub const ADAPTERS: [Provider; 8] = [Provider::Claude, Provider::Codex, Provider::Grok, Provider::Meta, Provider::Antigravity, Provider::Opencode, Provider::Mistral, Provider::Demo];

/// models.ts `catalogModelKey`: rows of the same base label are one row.
fn model_key(m: &ModelDescriptor) -> String {
    if matches!(m.provider, Provider::Antigravity | Provider::Opencode | Provider::Mistral) { m.model.clone() } else { closed_label(m) }
}

/// models.ts `catalogModelLabel`: the label without its level and its context.
fn base_label(m: &ModelDescriptor) -> String {
    let mut label = m.label.trim_end().to_string();
    if matches!(m.provider, Provider::Antigravity | Provider::Opencode | Provider::Mistral) {
        return label;
    }
    if let Some(at) = level_suffix(&label) {
        label.truncate(at);
    }
    let label = label.trim_end().to_string();
    match context_of(&label) {
        Some(_) => {
            let words: Vec<&str> = label.split_whitespace().collect();
            let cut = if words.last().is_some_and(|w| w.eq_ignore_ascii_case("context")) { 3 } else { 2 };
            words[..words.len().saturating_sub(cut)].join(" ")
        }
        None => label.trim().to_string(),
    }
}

/// ModelPicker.tsx `LEVEL_ORDER`.
pub const LEVEL_ORDER: [&str; 3] = ["low", "medium", "high"];

fn same_instance(a: &ModelDescriptor, b: &ModelDescriptor) -> bool {
    instance_id(a.provider, a.provider_instance_id.as_deref()) == instance_id(b.provider, b.provider_instance_id.as_deref())
}

/// ModelPicker.tsx `siblings`: the models one label offers at three levels (`… (low)`,
/// `… (medium)`, `… (high)`), low to high; the slider's levels pick among them.
pub fn siblings(models: &[ModelDescriptor], m: &ModelDescriptor) -> Vec<usize> {
    if matches!(m.provider, Provider::Antigravity | Provider::Opencode | Provider::Mistral) || level_suffix(&m.label).is_none() {
        return Vec::new();
    }
    let base = base_label(m);
    let mut kin: Vec<usize> = models.iter().enumerate().filter(|(_, x)| same_instance(x, m) && base_label(x) == base && level_suffix(&x.label).is_some()).map(|(i, _)| i).collect();
    kin.sort_by_key(|i| level_of(&models[*i].label).and_then(|l| LEVEL_ORDER.iter().position(|o| *o == l)).unwrap_or(LEVEL_ORDER.len()));
    kin
}

/// ModelPicker.tsx `contexts`: the models one label offers with another context window
/// (`… with 1M context`), Standard first; none when there is only one.
pub fn contexts(models: &[ModelDescriptor], m: &ModelDescriptor) -> Vec<usize> {
    if matches!(m.provider, Provider::Antigravity | Provider::Opencode | Provider::Mistral) {
        return Vec::new();
    }
    let base = base_label(m);
    let mut all: Vec<usize> = models.iter().enumerate().filter(|(_, x)| same_instance(x, m) && base_label(x) == base && level_suffix(&x.label).is_none()).map(|(i, _)| i).collect();
    if all.len() < 2 {
        return Vec::new();
    }
    all.sort_by_key(|i| context_of(&models[*i].label).is_some());
    all
}

/// The slider's levels for a model among its catalog: the siblings' three levels when it has
/// them (`visualLevels`), else its own efforts.
pub fn visual_levels(models: &[ModelDescriptor], m: Option<&ModelDescriptor>) -> Vec<String> {
    match m {
        Some(m) if !siblings(models, m).is_empty() => {
            let mut l: Vec<String> = LEVEL_ORDER.iter().map(|s| s.to_string()).collect();
            if !l.iter().any(|e| e == "max") {
                l.push("max".into());
            }
            if m.provider == Provider::Codex {
                l.push("ultra".into());
            }
            l
        }
        _ => levels_for(m),
    }
}

fn adapter_label(p: Provider) -> &'static str {
    if p == Provider::Demo { "Diagnostic" } else { provider_label(p) }
}

/// The slider's levels for a model (models.ts): its efforts (or «auto»), then «max» and, on
/// Codex, «ultra», which are the picture's.
pub fn levels_for(m: Option<&ModelDescriptor>) -> Vec<String> {
    let Some(m) = m else { return Vec::new() };
    let mut l: Vec<String> = if m.efforts.is_empty() { vec!["auto".into()] } else { m.efforts.clone() };
    if !matches!(m.provider, Provider::Antigravity | Provider::Opencode | Provider::Mistral) && !l.iter().any(|e| e == "max") {
        l.push("max".into());
    }
    if m.provider == Provider::Codex && !l.iter().any(|e| e == "ultra") {
        l.push("ultra".into());
    }
    l
}

/// `nativeEffort`: what the core receives for a level the slider shows.
pub fn native_effort(m: &ModelDescriptor, visual: &str) -> String {
    if m.efforts.iter().any(|e| e == visual) {
        visual.into()
    } else if visual == "auto" || m.efforts.is_empty() {
        String::new()
    } else {
        m.efforts.last().cloned().unwrap_or_default()
    }
}

/// The level a model opens on: the selection's, else its own default, else «high», else the first.
fn default_level(levels: &[String], m: Option<&ModelDescriptor>, wanted: &str) -> usize {
    let at = |e: &str| levels.iter().position(|l| l == e);
    at(if wanted.is_empty() { "auto" } else { wanted }).or_else(|| m.and_then(|m| at(&m.effort))).or_else(|| at("high")).unwrap_or(0)
}

/// usage.ts `bindingWindow` and `leftPercent`: the most used of the account's own windows.
pub fn left_of(limits: &Value) -> Option<(i64, Headroom)> {
    let windows = limits.get("windows")?.as_array()?;
    let best = windows.iter().filter(|w| w.get("model").is_none_or(Value::is_null)).max_by(|a, b| {
        let u = |w: &Value| w.get("usedPercent").and_then(Value::as_f64).unwrap_or(0.);
        u(a).total_cmp(&u(b))
    })?;
    let used = best.get("usedPercent")?.as_f64()?;
    let left = super::super::fit::js_round((100. - used.clamp(0., 100.)) as f32) as i64;
    let headroom = if left <= 0 {
        Headroom::Exhausted
    } else if left <= 10 {
        Headroom::Critical
    } else if left <= 25 {
        Headroom::Low
    } else {
        Headroom::Ok
    };
    Some((left, headroom))
}


/// Days since 1970 to a civil date (Howard Hinnant's algorithm).
fn civil(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

/// ModelPicker.tsx `quando`: «alle 17:12» today, «ven 17:20» within six days, else «4 ott».
/// Offsets are the zone's at each moment, in minutes east.
pub fn quando(at_ms: f64, now_ms: f64, offset_at: i32, offset_now: i32) -> String {
    let local = |ms: f64, off: i32| (ms / 1000.).floor() as i64 + i64::from(off) * 60;
    let (a, n) = (local(at_ms, offset_at), local(now_ms, offset_now));
    let (day_a, day_n) = (a.div_euclid(86_400), n.div_euclid(86_400));
    let secs = a.rem_euclid(86_400);
    let ora = format!("{:02}:{:02}", secs / 3600, secs % 3600 / 60);
    if day_a == day_n {
        return cadrega_i18n::tf("shell.composer.at", &[("ora", &(ora).to_string())]);
    }
    if at_ms - now_ms < 6. * 86_400_000. {
        return format!("{} {ora}", cadrega_sidebar::weekday_short((day_a + 4).rem_euclid(7) as usize));
    }
    let (_, m, d) = civil(day_a);
    format!("{d} {}", cadrega_sidebar::month_short((m - 1) as usize))
}

/// The provider row's tooltip: every window, what is left and when it refills.
pub fn usage_tip(limits: &Value, now_ms: f64, offset: impl Fn(f64) -> i32) -> Option<String> {
    let windows = limits.get("windows")?.as_array()?;
    let parts: Vec<String> = windows
        .iter()
        .filter_map(|w| {
            let used = w.get("usedPercent")?.as_f64()?;
            let left = super::super::fit::js_round((100. - used.clamp(0., 100.)) as f32) as i64;
            let name = match w.get("model").and_then(Value::as_str) {
                Some(m) => cadrega_i18n::tf("shell.composer.modelWeek", &[("m", &(m).to_string())]),
                None => match w.get("kind").and_then(Value::as_str).unwrap_or("other") {
                    "session" => cadrega_i18n::t("shell.composer.5Hours").into(),
                    "weekly" => cadrega_i18n::t("shell.composer.week").into(),
                    "monthly" => cadrega_i18n::t("shell.composer.month").into(),
                    _ => cadrega_i18n::t("shell.composer.credits").into(),
                },
            };
            let reset = w.get("resetsAt").and_then(Value::as_f64).map(|at| quando(at, now_ms, offset(at), offset(now_ms)));
            Some(match (left <= 0, reset) {
                (true, Some(r)) => cadrega_i18n::tf("shell.composer.exhaustedUntil", &[("name", &(name).to_string()), ("r", &(r).to_string())]),
                (true, None) => cadrega_i18n::tf("shell.composer.exhausted", &[("name", &(name).to_string())]),
                (false, Some(r)) => cadrega_i18n::tf("shell.composer.remainingUntil", &[("name", &(name).to_string()), ("left", &(left).to_string()), ("r", &(r).to_string())]),
                (false, None) => cadrega_i18n::tf("shell.composer.remaining", &[("name", &(name).to_string()), ("left", &(left).to_string())]),
            })
        })
        .collect();
    if parts.is_empty() {
        return None;
    }
    let stale = limits.get("stale").and_then(Value::as_bool).unwrap_or(false);
    Some(format!("{}{}", parts.join(" — "), if stale { cadrega_i18n::t("shell.composer.lastCheckFailed") } else { "" }))
}

/// providers.ts `providerEntries`: every account the catalog knows (its accounts, the
/// accounts of its models, the providers that answered with an error) in the person's order
/// (Settings › Provider): the saved order first, an account it does not know yet after the last
/// one of its kind; each with its colour, hidden or switched off as Settings says.
pub fn provider_entries(catalog: &ModelCatalog, prefs: &cadrega_core_client::ProviderOrder) -> Vec<ProviderEntry> {
    let mut found: Vec<ProviderEntry> = Vec::new();
    fn add(found: &mut Vec<ProviderEntry>, id: String, provider: Provider, name: String) -> usize {
        if let Some(i) = found.iter().position(|e| e.id == id) {
            return i;
        }
        found.push(ProviderEntry { id, provider, name, preset: None, hidden: false, disabled: false });
        found.len() - 1
    }
    for a in &catalog.accounts {
        let provider = a.provider.unwrap_or(Provider::Codex);
        let i = add(&mut found, a.id.clone(), provider, a.name.clone().filter(|n| !n.is_empty()).unwrap_or_else(|| adapter_label(provider).into()));
        found[i].disabled = a.enabled == Some(false);
    }
    for m in &catalog.models {
        add(&mut found, instance_id(m.provider, m.provider_instance_id.as_deref()), m.provider, m.account_name.clone().unwrap_or_else(|| adapter_label(m.provider).into()));
    }
    for key in catalog.errors.keys().filter(|p| *p != "codex") {
        if let Ok(provider) = serde_json::from_value::<Provider>(Value::String(key.clone()))
            && provider != Provider::Unknown
        {
            add(&mut found, format!("{key}:default"), provider, adapter_label(provider).into());
        }
    }
    let rank = |p: Provider| ADAPTERS.iter().position(|a| *a == p).unwrap_or(ADAPTERS.len());
    let mut by_default = found.clone();
    by_default.sort_by_key(|e| rank(e.provider));
    let mut ordered: Vec<ProviderEntry> = prefs.order.iter().filter_map(|id| found.iter().find(|e| &e.id == id).cloned()).collect();
    for e in by_default {
        if ordered.iter().any(|o| o.id == e.id) {
            continue;
        }
        let at = ordered.iter().rposition(|o| o.provider == e.provider || rank(o.provider) < rank(e.provider));
        ordered.insert(at.map_or(0, |i| i + 1), e);
    }
    let presets = crate::timeline::worklog::tint::account_presets(catalog, prefs);
    for e in &mut ordered {
        // An untinted Antigravity mark and trail carry the four native colours.
        e.preset = prefs.colors.get(&e.id).filter(|p| crate::sidebar::marks::preset_tint(p, false).is_some()).cloned()
            .or_else(|| (e.provider != Provider::Antigravity).then(|| presets.get(&e.id).map(|p| p.to_string())).flatten());
        e.hidden = prefs.hidden.contains(&e.id);
    }
    ordered
}

impl ModelPickerState {
    pub fn new(catalog: Option<&ModelCatalog>, usage: Option<&cadrega_core_client::composer::UsageSnapshot>, selection: &ModelSelection, cx: &PickerContext) -> Self {
        let mut s = ModelPickerState {
            cli_hints: Rc::default(),
            local: cx.other_computer.is_none(),
            models: Vec::new(),
            selection: selection.clone(),
            accounts: Vec::new(),
            other_computer: cx.other_computer.clone(),
            step: ModelStep::Effort,
            query: String::new(),
            cursor: 0,
            selected_all: false,
            scope: None,
            others: false,
            recent: Vec::new(),
            rows: Vec::new(),
            focus: ModelFocus::Heading,
            levels: Vec::new(),
            effort: 0,
            loading: true,
            visual: None,
            variants: Vec::new(),
        };
        s.sync(catalog, usage, selection, cx);
        s
    }

    /// Follows the store: the catalog, the accounts' usage and the selection.
    pub fn sync(&mut self, catalog: Option<&ModelCatalog>, usage: Option<&cadrega_core_client::composer::UsageSnapshot>, selection: &ModelSelection, cx: &PickerContext) {
        self.models = catalog.map(|c| c.models.clone()).unwrap_or_default();
        self.loading = catalog.is_none();
        self.selection = selection.clone();
        self.other_computer = cx.other_computer.clone();
        self.accounts = Self::entries(catalog, cx).into_iter().map(|entry| {
            let limits = usage.and_then(|u| u.accounts.iter().find(|a| a.instance_id == entry.id)?.limits.as_ref());
            let signed_in = !self.of_instance(&entry.id).is_empty();
            let note = (!signed_in).then(|| match &self.other_computer {
                Some(name) => cadrega_i18n::tf("shell.composer.connectingOn", &[("name", &(name).to_string())]),
                None => cadrega_i18n::t("shell.composer.signIn").into(),
            });
            let left = limits.filter(|_| signed_in).and_then(left_of);
            let details = note.clone().or_else(|| limits.and_then(|l| usage_tip(l, now_ms(), crate::seen::offset_at)))
                .unwrap_or_else(|| cadrega_i18n::t("shell.composer.quotaUnavailable").into());
            let tip = format!("{} · {details}", entry.name);
            Account { entry, note, left, tip, disabled: !signed_in && self.other_computer.is_some() }
        }).collect();
        self.refresh_selection();
        self.rebuild();
    }

    fn refresh_selection(&mut self) {
        self.levels = visual_levels(&self.models, self.current());
        self.effort = self.level_now();
        if self.levels.is_empty() && matches!(self.focus, ModelFocus::Range | ModelFocus::Speed) {
            self.focus = ModelFocus::Heading;
        }
        if let Some(m) = self.current() {
            let recent = Recent {
                provider: m.provider, instance: self.instance(), key: model_key(m),
                model: m.model.clone(), level: self.levels[self.effort].clone(),
            };
            self.recent.retain(|r| r.instance != recent.instance || r.key != recent.key);
            self.recent.insert(0, recent);
        }
        self.variants = self.current().map(|m| contexts(&self.models, m).into_iter().map(|i| (i, context_of(&self.models[i].label).unwrap_or_else(|| cadrega_i18n::t("shell.composer.standard").into()))).collect()).unwrap_or_default();
        if let ModelFocus::Context(i) = self.focus
            && i >= self.variants.len()
        {
            self.focus = ModelFocus::Heading;
        }
    }

    /// The slider's level for the selection: the level the picture holds (Max, Ultra) while the
    /// core runs what it stands for, a sibling's own level, else the selection's effort.
    fn level_now(&self) -> usize {
        let m = self.current();
        if let (Some(v), Some(m)) = (&self.visual, m)
            && let Some(i) = self.levels.iter().position(|l| l == v)
        {
            let kin = siblings(&self.models, m);
            let holds = if kin.is_empty() { native_effort(m, v) == self.selection.effort } else { !LEVEL_ORDER.contains(&v.as_str()) || level_of(&m.label).as_deref() == Some(v) };
            if holds {
                return i;
            }
        }
        if let Some(level) = m.filter(|m| !siblings(&self.models, m).is_empty()).and_then(|m| level_of(&m.label))
            && let Some(i) = self.levels.iter().position(|l| *l == level)
        {
            return i;
        }
        default_level(&self.levels, m, &self.selection.effort)
    }

    pub fn context_height(&self) -> f32 {
        if self.variants.is_empty() { 0. } else { 32. }
    }

    /// A context window chosen (`setModel`): the same level where it has it.
    pub fn choose_variant(&mut self, i: usize) -> KeyOutcome<ModelCommit> {
        let Some(&(index, _)) = self.variants.get(i) else { return KeyOutcome::Handled };
        let Some(m) = self.models.get(index).cloned() else { return KeyOutcome::Handled };
        if self.step == ModelStep::Effort || matches!(self.focus, ModelFocus::Context(_)) {
            self.focus = ModelFocus::Context(i);
        }
        let levels = visual_levels(&self.models, Some(&m));
        let wanted = self.levels.get(self.effort).cloned().unwrap_or_default();
        let level = if levels.contains(&wanted) { wanted } else { levels.get(default_level(&levels, Some(&m), "")).cloned().unwrap_or_default() };
        self.select(self.selection_for(&m, &level, self.speed()))
    }

    /// Settings' accounts in their order, those it hides left out; without Settings, every
    /// account the catalog knows in the adapters' order.
    fn entries(catalog: Option<&ModelCatalog>, cx: &PickerContext) -> Vec<ProviderEntry> {
        let Some(c) = catalog else { return Vec::new() };
        let entries = if cx.entries.is_empty() {
            provider_entries(c, &Default::default())
        } else {
            cx.entries.clone()
        };
        entries.into_iter().filter(|e| !e.hidden && !e.disabled && (
            c.models.iter().any(|m| instance_id(m.provider, m.provider_instance_id.as_deref()) == e.id)
            || c.accounts.iter().any(|a| {
                a.id == e.id
                    && a.enabled != Some(false)
                    && a.managed != Some(false)
                    && a.state.as_deref() != Some("unavailable")
            })
        )).collect()
    }

    fn instance(&self) -> String {
        instance_id(self.selection.provider, self.selection.provider_instance_id.as_deref())
    }

    pub fn current(&self) -> Option<&ModelDescriptor> {
        let id = self.instance();
        self.models.iter().find(|m| {
            instance_id(m.provider, m.provider_instance_id.as_deref()) == id
                && if self.selection.model.is_empty() {
                    m.is_default
                } else {
                    m.model == self.selection.model || m.resolved_model.as_deref() == Some(&self.selection.model) || m.aliases.contains(&self.selection.model)
                }
        })
    }

    fn of_instance(&self, id: &str) -> Vec<usize> {
        self.models.iter().enumerate().filter(|(_, m)| instance_id(m.provider, m.provider_instance_id.as_deref()) == id).map(|(i, _)| i).collect()
    }

    pub fn active(&self) -> Option<usize> {
        let id = self.instance();
        self.accounts.iter().position(|a| a.entry.id == id)
    }

    pub fn multiple(&self, provider: Provider) -> bool {
        self.accounts.iter().filter(|a| a.entry.provider == provider).nth(1).is_some()
    }

    /// The range stays put as the list opens, narrows to a match or switches to accounts.
    pub fn width(&self) -> f32 {
        422.
    }

    fn results(&self) -> Vec<ModelRow> {
        let query = normalize(&self.query);
        // A dotted version belongs to a single model. Do not assemble "5.0"
        // from the number of an account and a "200K" context suffix.
        let version = self.query.split_whitespace().find_map(|word| {
            let (major, minor) = word.split_once('.')?;
            let number = |s: &str| !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit());
            (number(major) && number(minor)).then(|| format!(" {major} {minor} "))
        });
        let scope = self.scope.as_ref();
        let current = self.current().map(model_key);
        let active = self.active();
        let mut more = false;
        let mut unavailable = Vec::new();
        let mut by_account: std::collections::HashMap<String, Vec<usize>> = Default::default();
        for (index, m) in self.models.iter().enumerate() {
            by_account.entry(instance_id(m.provider, m.provider_instance_id.as_deref())).or_default().push(index);
        }
        // Keep the catalog order for equal ranks. In account scope each instance gets a row.
        let mut models = indexmap::IndexMap::new();
        for (account, a) in self.accounts.iter().enumerate() {
            let e = &a.entry;
            if scope.is_some_and(|s| s.provider != e.provider) { continue }
            let name = normalize(&e.name);
            let provider = normalize(adapter_label(e.provider));
            let fields = [provider.as_str(), provider_id(e.provider)];
            let account_order = if scope.is_some_and(|s| s.preferred == e.id) { 0 } else {
                self.recent.iter().position(|r| r.instance == e.id).map_or(usize::MAX, |i| i + 1)
            };
            let mut available = false;
            for &index in by_account.get(&e.id).into_iter().flatten() {
                let m = &self.models[index];
                let key = model_key(m);
                if scope.is_some_and(|s| s.key != key) { continue }
                available = true;
                let checked = active == Some(account) && current.as_ref() == Some(&key);
                if scope.is_none() && query.is_empty() {
                    more |= m.secondary;
                    if m.secondary != self.others && !(checked && m.secondary) { continue }
                }
                let label = closed_label(m);
                let Some(rank) = (if query.is_empty() {
                    Some(Rank { literal: true, points: 0 })
                } else if scope.is_some() {
                    score(&query, &name, "", &[])
                } else {
                    let label = normalize(&label);
                    let id = normalize(&m.model);
                    if let Some(version) = &version
                        && !format!(" {label} ").contains(version) && !format!(" {id} ").contains(version)
                    { continue }
                    score(&query, &name, &label, &[fields[0], fields[1], &id])
                }) else { continue };
                let hit = Candidate {
                    row: ModelRow::Model { index, account, label, checked },
                    rank,
                    account_order,
                    model_order: self.recent.iter().position(|r| r.provider == m.provider && r.key == key).unwrap_or(usize::MAX),
                    remembered_variant: self.recent.iter().any(|r| r.instance == e.id && r.model == m.model),
                };
                let id = (provider_id(m.provider), key, scope.map(|_| account));
                use indexmap::map::Entry;
                match models.entry(id) {
                    Entry::Vacant(slot) => { slot.insert(hit); }
                    Entry::Occupied(mut slot) => {
                        if hit.preference() < slot.get().preference() { slot.insert(hit); }
                    }
                }
            }
            if !available && (scope.is_some() || a.note.is_some() && (!self.others || !query.is_empty())) {
                let Some(rank) = score(&query, &name, "", if scope.is_some() { &[] } else { &fields }) else { continue };
                let row = if a.note.is_some() { ModelRow::SignIn { account, disabled: a.disabled } } else { ModelRow::Unavailable { account } };
                unavailable.push(Candidate { row, rank, account_order, model_order: usize::MAX, remembered_variant: false });
            }
        }
        let mut hits: Vec<_> = models.into_values().chain(unavailable).collect();
        // Keep abbreviations useful, but a literal "Neon" should not be
        // followed by a fuzzy "Nemotron" in the short list.
        if hits.iter().any(|hit| hit.rank.literal) {
            hits.retain(|hit| hit.rank.literal);
        }
        hits.sort_by_key(|hit| (Reverse(hit.rank), if scope.is_some() { hit.account_order } else { hit.model_order }));
        let mut rows: Vec<_> = hits.into_iter().map(|hit| hit.row).collect();
        if scope.is_none() && self.query.trim().is_empty() {
            if self.others {
                rows.insert(0, ModelRow::BackToModels);
            } else if more {
                rows.push(ModelRow::MoreModels);
            }
            if self.local && self.other_computer.is_none() {
                rows.extend(self.cli_hints.iter()
                    .filter(|v| !v.installed.is_empty() && (v.newer || v.updating || v.updated))
                    .map(|v| ModelRow::CliUpdate {
                        provider: v.provider.clone(), label: v.label.clone(),
                        installed: v.installed.clone(), latest: v.latest.clone(),
                        can_update: v.can_update, alt_newer_path: v.alt_newer_path.clone(),
                        updating: v.updating, updated: v.updated && !v.newer,
                    }));
            }
            if !self.others && self.other_computer.is_none() {
                if active.is_some() && current.is_some() { rows.push(ModelRow::DefaultModel); }
                rows.push(ModelRow::ManageProviders);
            }
        }
        rows
    }

    pub fn rebuild(&mut self) {
        let rows = if self.step == ModelStep::Catalog { self.results() } else { Vec::new() };
        // Keep the initiating row in sight as it turns into a status and as newly
        // available models move it down. Repeated Enter on that status does nothing.
        if let Some(ModelRow::CliUpdate { provider, .. }) = self.focused_row().and_then(|i| self.rows.get(i)) {
            self.focus = rows.iter().position(|row| matches!(row, ModelRow::CliUpdate { provider: p, .. } if p == provider))
                .map(ModelFocus::Row).unwrap_or(ModelFocus::Heading);
            self.rows = rows;
            return;
        }
        self.rows = rows;
        if let ModelFocus::Row(i) = self.focus
            && !self.rows.get(i).is_some_and(ModelRow::focusable) {
            self.focus = self.entry_focus();
        }
    }

    fn entry_focus(&self) -> ModelFocus {
        self.rows.iter().position(ModelRow::focusable).map(ModelFocus::Row).unwrap_or(ModelFocus::Heading)
    }

    fn reset_rows(&mut self) {
        self.rebuild();
        self.focus = self.entry_focus();
    }

    pub fn clear_query(&mut self) {
        self.selected_all = false;
        self.query.clear();
        self.cursor = 0;
        self.reset_rows();
    }

    pub fn toggle_models(&mut self) {
        self.step = if self.step == ModelStep::Effort { ModelStep::Catalog } else { ModelStep::Effort };
        self.others = false;
        self.scope = None;
        self.clear_query();
    }

    pub fn open_accounts(&mut self, row: usize) {
        if self.scope.is_some() { return }
        let Some(ModelRow::Model { index, account, label, .. }) = self.rows.get(row) else { return };
        let m = &self.models[*index];
        if !self.multiple(m.provider) { return }
        self.scope = Some(AccountScope {
            title: label.clone(), provider: m.provider, key: model_key(m),
            preferred: self.accounts[*account].entry.id.clone(),
            previous: std::mem::take(&mut self.query), cursor: self.cursor,
        });
        self.clear_query();
    }

    pub fn open_brand(&mut self) {
        if self.step == ModelStep::Effort { self.toggle_models(); }
        if let Some(i) = self.rows.iter().position(|r| matches!(r, ModelRow::Model { checked: true, .. })) {
            self.open_accounts(i);
        }
    }

    pub fn back(&mut self) {
        self.selected_all = false;
        if let Some(scope) = self.scope.take() {
            self.query = scope.previous;
            self.cursor = scope.cursor;
            self.reset_rows();
            if let Some(i) = self.rows.iter().position(|row| matches!(row, ModelRow::Model { index, .. }
                if self.models[*index].provider == scope.provider && model_key(&self.models[*index]) == scope.key)) {
                self.focus = ModelFocus::Row(i);
            }
        } else if self.others {
            self.others = false;
            self.clear_query();
        } else {
            self.toggle_models();
        }
    }

    /// The heading shows the effort and the model side by side.
    pub fn heading(&self) -> (String, String) {
        let effort = effort_text(self.levels.get(self.effort).unwrap_or(&self.selection.effort));
        let name = if self.loading {
            cadrega_i18n::t("shell.composer.loadingCatalog").into()
        } else if !self.models.iter().any(|m| m.provider != Provider::Demo) {
            cadrega_i18n::t("shell.composer.noProvidersReady").into()
        } else {
            self.current().map_or_else(
                || if self.selection.model.is_empty() { provider_label(self.selection.provider).into() } else { self.selection.model.clone() },
                closed_label,
            )
        };
        (effort, name)
    }

    pub fn speed(&self) -> bool {
        self.supports_speed() && self.selection.fast
    }

    pub fn supports_speed(&self) -> bool {
        self.current().is_some_and(|m| m.fast_tier.is_some())
    }

    /// The selection a model row and a level make (`catalogSelection`).
    fn selection_for(&self, m: &ModelDescriptor, level: &str, fast: bool) -> ModelSelection {
        ModelSelection {
            provider: m.provider,
            provider_instance_id: m.provider_instance_id.clone(),
            model: m.model.clone(),
            effort: native_effort(m, level),
            fast: fast && m.fast_tier.is_some(),
        }
    }

    fn select(&mut self, next: ModelSelection) -> KeyOutcome<ModelCommit> {
        if next == self.selection {
            // A visual Max/Ultra may send the same native effort as the previous stop.
            self.refresh_selection();
            return KeyOutcome::Handled
        }
        self.selection = next.clone();
        self.refresh_selection();
        self.rebuild();
        KeyOutcome::Commit(ModelCommit::Select(next))
    }

    /// A model of the list: chosen at the level it opens on, back to the base.
    pub fn choose_model(&mut self, index: usize) -> KeyOutcome<ModelCommit> {
        let Some(m) = self.models.get(index).cloned() else { return KeyOutcome::Handled };
        let levels = visual_levels(&self.models, Some(&m));
        let id = instance_id(m.provider, m.provider_instance_id.as_deref());
        let key = model_key(&m);
        let wanted = self.recent.iter().find(|r| r.instance == id && r.key == key)
            .map(|r| r.level.clone()).unwrap_or_else(|| self.levels.get(self.effort).cloned().unwrap_or_default());
        let level = levels.get(default_level(&levels, Some(&m), &wanted)).cloned().unwrap_or_default();
        // A label offered at three levels: the sibling of the level kept.
        let kin = siblings(&self.models, &m);
        let chosen = kin.iter().find(|i| level_of(&self.models[**i].label).as_deref() == Some(level.as_str()))
            .or_else(|| if matches!(level.as_str(), "max" | "ultra") { kin.last() } else { kin.iter().find(|i| self.models[**i].is_default) })
            .or(kin.first()).map_or(m, |i| self.models[*i].clone());
        self.visual = Some(level.clone());
        if self.step == ModelStep::Catalog { self.toggle_models(); }
        self.select(self.selection_for(&chosen, &level, self.speed()))
    }

    /// The slider moved: committed at once, and shown at once (the store keeps the pick as the
    /// selection until the chat's configuration answers, so quick steps add up). On a label
    /// offered at three levels the level picks its sibling.
    pub fn set_effort(&mut self, level: usize) -> KeyOutcome<ModelCommit> {
        let level = level.min(self.levels.len().saturating_sub(1));
        self.effort = level;
        let Some(m) = self.current().cloned() else { return KeyOutcome::Handled };
        let visual = self.levels[level].clone();
        self.visual = Some(visual.clone());
        let kin = siblings(&self.models, &m);
        let sibling = if matches!(visual.as_str(), "max" | "ultra") { kin.last() } else {
            kin.iter().find(|i| level_of(&self.models[**i].label).as_deref() == Some(visual.as_str()))
        };
        let next = sibling.map_or(m, |i| self.models[*i].clone());
        let selection = self.selection_for(&next, &visual, self.speed());
        self.select(selection)
    }

    pub fn toggle_speed(&mut self) -> KeyOutcome<ModelCommit> {
        if !self.supports_speed() { return KeyOutcome::Handled }
        let mut next = self.selection.clone();
        next.fast = !next.fast;
        self.select(next)
    }

    pub fn activate(&mut self, row: usize) -> KeyOutcome<ModelCommit> {
        match self.rows.get(row) {
            Some(ModelRow::SignIn { disabled: false, .. }) => KeyOutcome::Commit(ModelCommit::Settings(CatalogPage::Providers)),
            Some(ModelRow::Model { index, .. }) => self.choose_model(*index),
            Some(ModelRow::MoreModels | ModelRow::BackToModels) => {
                self.others = !self.others;
                self.reset_rows();
                KeyOutcome::Handled
            }
            Some(ModelRow::CliUpdate { provider, can_update, alt_newer_path, updating: false, updated: false, .. })
                if self.local && self.other_computer.is_none() => {
                let provider = provider.clone();
                KeyOutcome::Commit(if *can_update {
                    ModelCommit::CliUpdate { provider }
                } else if let Some(path) = alt_newer_path {
                    ModelCommit::CliUseBinary { provider, path: path.clone() }
                } else {
                    ModelCommit::Settings(CatalogPage::ProviderVersions)
                })
            }
            Some(ModelRow::ManageProviders) => KeyOutcome::Commit(ModelCommit::Settings(CatalogPage::Providers)),
            Some(ModelRow::DefaultModel) => KeyOutcome::Commit(ModelCommit::Settings(CatalogPage::Models)),
            _ => KeyOutcome::Handled,
        }
    }

    pub fn handle_key(&mut self, key: &PickerKey) -> KeyOutcome<ModelCommit> {
        match key {
            PickerKey::Escape => {
                if self.step == ModelStep::Effort { return KeyOutcome::Close }
                self.back();
                KeyOutcome::Handled
            }
            PickerKey::SelectAll => {
                self.selected_all = !self.query.is_empty();
                self.cursor = self.query.len();
                KeyOutcome::Handled
            }
            PickerKey::Text(t) if self.step == ModelStep::Catalog || t != " " => {
                self.step = ModelStep::Catalog;
                if self.selected_all {
                    self.selected_all = false;
                    self.query.clear();
                    self.cursor = 0;
                }
                if t != "/" || !self.query.is_empty() {
                    self.query.insert_str(self.cursor, t);
                    self.cursor += t.len();
                }
                self.reset_rows();
                KeyOutcome::Handled
            }
            PickerKey::Backspace | PickerKey::Delete | PickerKey::Remove if self.step == ModelStep::Catalog => {
                if self.selected_all || *key == PickerKey::Remove {
                    self.clear_query();
                } else if *key == PickerKey::Delete {
                    if let Some(len) = self.query[self.cursor..].graphemes(true).next().map(str::len) {
                        self.query.drain(self.cursor..self.cursor + len);
                        self.reset_rows();
                    }
                } else if let Some((at, _)) = self.query[..self.cursor].grapheme_indices(true).next_back() {
                    self.query.drain(at..self.cursor);
                    self.cursor = at;
                    self.reset_rows();
                }
                KeyOutcome::Handled
            }
            PickerKey::Left | PickerKey::Right | PickerKey::AltLeft | PickerKey::AltRight if self.step == ModelStep::Catalog => {
                let right = matches!(key, PickerKey::Right | PickerKey::AltRight);
                if self.selected_all {
                    self.selected_all = false;
                    self.cursor = if right { self.query.len() } else { 0 };
                } else if self.query.is_empty() || matches!(key, PickerKey::AltLeft | PickerKey::AltRight) {
                    if right && let Some(i) = self.focused_row() {
                        self.open_accounts(i);
                    } else if !right && (self.scope.is_some() || self.others) {
                        self.back();
                    }
                } else if right {
                    self.cursor += self.query[self.cursor..].graphemes(true).next().map_or(0, str::len);
                } else {
                    self.cursor -= self.query[..self.cursor].graphemes(true).next_back().map_or(0, str::len);
                }
                KeyOutcome::Handled
            }
            PickerKey::Up | PickerKey::Down | PickerKey::Home | PickerKey::End if self.step == ModelStep::Catalog => {
                let enabled: Vec<bool> = self.rows.iter().map(ModelRow::focusable).collect();
                let from = match self.focus {
                    ModelFocus::Row(i) => Some(i),
                    _ => None,
                };
                let next = match key {
                    PickerKey::Down => step(&enabled, from, 1, true),
                    PickerKey::Up => step(&enabled, from, -1, true),
                    PickerKey::Home => super::super::keys::first(&enabled),
                    _ => super::super::keys::last(&enabled),
                };
                if let Some(i) = next {
                    self.focus = ModelFocus::Row(i);
                }
                KeyOutcome::Handled
            }
            PickerKey::Left | PickerKey::Right | PickerKey::Up | PickerKey::Down if matches!(self.focus, ModelFocus::Context(_)) => {
                let ModelFocus::Context(i) = self.focus else { unreachable!() };
                let n = self.variants.len().max(1) as i32;
                let step = if matches!(key, PickerKey::Right | PickerKey::Down) { 1 } else { -1 };
                self.choose_variant((i as i32 + step).rem_euclid(n) as usize)
            }
            PickerKey::Left | PickerKey::Right | PickerKey::Up | PickerKey::Down if self.step == ModelStep::Effort => {
                let up = matches!(key, PickerKey::Right | PickerKey::Up);
                let next = if up { (self.effort + 1).min(self.levels.len().saturating_sub(1)) } else { self.effort.saturating_sub(1) };
                if next == self.effort {
                    return KeyOutcome::Handled;
                }
                self.set_effort(next)
            }
            PickerKey::Home | PickerKey::End if self.step == ModelStep::Effort => {
                let to = if *key == PickerKey::Home { 0 } else { self.levels.len().saturating_sub(1) };
                if to == self.effort { KeyOutcome::Handled } else { self.set_effort(to) }
            }
            PickerKey::Tab | PickerKey::BackTab => {
                let dir = if *key == PickerKey::Tab { 1 } else { -1 };
                // The base's controls, then the list's rows: one ring.
                let mut ring = vec![ModelFocus::Heading];
                if self.supports_speed() { ring.push(ModelFocus::Speed); }
                if !self.levels.is_empty() { ring.push(ModelFocus::Range); }
                ring.extend((0..self.variants.len()).map(ModelFocus::Context));
                ring.extend(self.rows.iter().enumerate().filter(|(_, r)| r.focusable()).map(|(i, _)| ModelFocus::Row(i)));
                let at = ring.iter().position(|f| *f == self.focus).unwrap_or(1) as i32;
                self.focus = ring[(at + dir).rem_euclid(ring.len() as i32) as usize];
                KeyOutcome::Handled
            }
            PickerKey::Enter | PickerKey::Text(_) if matches!(key, PickerKey::Enter) || matches!(key, PickerKey::Text(t) if t == " ") => match self.focus {
                ModelFocus::Heading => {
                    if self.step == ModelStep::Catalog && !self.query.is_empty() {
                        // Enter with no match leaves the query ready to correct.
                        if let Some(i) = self.rows.iter().position(ModelRow::focusable) { return self.activate(i) }
                    } else {
                        self.back();
                    }
                    KeyOutcome::Handled
                }
                ModelFocus::Speed => self.toggle_speed(),
                ModelFocus::Range => KeyOutcome::Handled,
                ModelFocus::Context(i) => self.choose_variant(i),
                ModelFocus::Row(i) => self.activate(i),
            },
            PickerKey::PageUp | PickerKey::PageDown if self.step == ModelStep::Catalog => {
                let enabled: Vec<bool> = self.rows.iter().map(ModelRow::focusable).collect();
                let from = match self.focus {
                    ModelFocus::Row(i) => Some(i),
                    _ => None,
                };
                let mut at = from;
                for _ in 0..5 {
                    at = step(&enabled, at, if *key == PickerKey::PageDown { 1 } else { -1 }, false);
                }
                if let Some(i) = at {
                    self.focus = ModelFocus::Row(i);
                }
                KeyOutcome::Handled
            }
            PickerKey::Text(_) | PickerKey::Backspace => KeyOutcome::Handled,
            _ => KeyOutcome::Ignored,
        }
    }

    /// The row the keyboard is on, for the list to keep in sight.
    pub fn focused_row(&self) -> Option<usize> {
        match self.focus {
            ModelFocus::Row(i) => Some(i),
            _ => None,
        }
    }

    /// The tooltip of Speed's switch.
    pub fn speed_title(&self) -> String {
        cadrega_i18n::tf("shell.composer.speedStatus", &[("value", &(if self.speed() { cadrega_i18n::t("shell.composer.on") } else { cadrega_i18n::t("shell.composer.off") }).to_string())])
    }

    /// The mark in the title and the effort trail follow the selection.
    pub fn provider(&self) -> &'static str {
        provider_id(self.selection.provider)
    }
}

fn now_ms() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0., |d| d.as_millis() as f64)
}


fn normalize(s: &str) -> String {
    // Foundation's diacritic folding handles both precomposed and combining accents.
    let folded = if s.is_ascii() { s.to_ascii_lowercase() } else {
        use cocoa::base::{id, nil};
        use core_foundation::{base::TCFType, string::CFString};
        use objc::{msg_send, sel, sel_impl};
        let source = CFString::new(s);
        unsafe {
            let string = source.as_concrete_TypeRef() as id;
            // NSDiacriticInsensitiveSearch
            let result: id = msg_send![string, stringByFoldingWithOptions: 128usize locale: nil];
            CFString::wrap_under_get_rule(result.cast()).to_string().to_lowercase()
        }
    };
    folded.split(|c: char| !c.is_alphanumeric()).filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" ")
}

fn grade(field: &str, term: &str) -> usize {
    if field == term { return 16 }
    if field.split_whitespace().any(|w| w == term) { return 11 }
    if field.starts_with(term) { return 9 }
    if field.contains(term) || field.contains(' ') && field.replace(' ', "").contains(term) { return 6 }
    if term.chars().count() < 3 || term.chars().any(char::is_numeric) { return 0 }
    let mut chars = field.chars();
    usize::from(term.chars().all(|c| chars.any(|x| x == c)))
}

/// Every term must match a field on the same account. Full names disambiguate e.g.
/// “Claude 5 Opus” from a bare match of the digit in the model's version.
fn score(query: &str, name: &str, label: &str, other: &[&str]) -> Option<Rank> {
    if query.is_empty() { return Some(Rank { literal: true, points: 0 }) }
    let fields = || [name, label].into_iter().chain(other.iter().copied());
    let mut rank = 0;
    let mut literal = true;
    for term in query.split_whitespace() {
        let best = fields().map(|field| grade(field, term)).max()?;
        if best == 0 { return None }
        literal &= best > 1;
        rank += 10 * best;
    }
    let phrase = format!(" {query} ");
    if fields().any(|f| f == query) { rank += 240; }
    if name.contains(' ') && phrase.contains(&format!(" {name} ")) { rank += 180; }
    if !label.is_empty() && phrase.contains(&format!(" {label} ")) { rank += 100 + label.chars().count(); }
    Some(Rank { literal, points: rank })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fuzzy_terms_are_order_independent_and_literals_rank_first() {
        let q = normalize("  AstrA  GPT-6 ");
        assert_eq!(q, "astra gpt 6");
        let exact = score(&q, "", "gpt 6 astra", &[]).unwrap();
        assert!(exact > score(&q, "", "g p t 6 a s t r a", &[]).unwrap());
        assert_eq!(score(&q, "", "gpt 6 sol", &[]), None);
    }

    #[test]
    fn vetro_ranks_whole_fields_words_prefixes_substrings_and_fuzzy_matches() {
        assert_eq!(normalize(" ClÁuDÍo…OPuS / 5.5"), "claudio opus 5 5");
        assert_eq!(normalize("Clau\u{301}dio"), "claudio");
        assert_eq!(grade("sol", "sol"), 16);
        assert_eq!(grade("gpt 6 sol", "sol"), 11);
        assert_eq!(grade("solstice", "sol"), 9);
        assert_eq!(grade("gpt 6 sol", "6sol"), 6);
        assert_eq!(grade("codex", "cdx"), 1);
        assert_eq!(grade("codex", "cx"), 0);
        assert_eq!(grade("codex 3", "cd3"), 0);
        assert!(score("claude 5 opus", "claude 5", "opus 5 5", &["claude"]) >
            score("claude 5 opus", "claude 2", "opus 5 5", &["claude"]));
    }

    #[test]
    fn vetro_literal_names_and_versions_do_not_mix_unrelated_hits() {
        let c: ModelCatalog = serde_json::from_value(serde_json::json!({"models":[
            {"provider":"claude","accountName":"Claude 5","model":"opus-4-6","label":"Opus 4.6 200K"},
            {"provider":"claude","accountName":"Claude 5","model":"opus-5-5","label":"Opus 5.5"},
            {"provider":"antigravity","model":"neon","label":"Gemini Neon"},
            {"provider":"codex","model":"nemotron","label":"Nemotron"}
        ]})).unwrap();
        let sel = ModelSelection { provider: Provider::Claude, provider_instance_id: None, model: "opus-5-5".into(), effort: "high".into(), fast: false };
        let mut s = ModelPickerState::new(Some(&c), None, &sel, &PickerContext::default());
        for (q, expected) in [("neon", vec![2]), ("nmtrn", vec![3]), ("opus 5.0", vec![]), ("opus 5.5", vec![1])] {
            s.clear_query();
            s.handle_key(&PickerKey::Text(q.into()));
            let matches: Vec<_> = s.rows.iter().filter_map(|row| match row {
                ModelRow::Model { index, .. } => Some(*index), _ => None,
            }).collect();
            assert_eq!(matches, expected, "{q}");
        }
    }

    #[test]
    fn vetro_combines_terms_before_deduplicating_and_remembers_the_last_account() {
        let c: ModelCatalog = serde_json::from_value(serde_json::json!({"models": [
            {"provider":"codex","providerInstanceId":"codex:3","accountName":"Codex 3","model":"sol","label":"GPT-6 Sol","efforts":["low","high"]},
            {"provider":"codex","providerInstanceId":"codex:2","accountName":"Codex 2","model":"sol","label":"GPT-6 Sol","efforts":["low","high"]},
            {"provider":"claude","accountName":"Cláudio","model":"opus","label":"Opus 5.5"},
            {"provider":"antigravity","accountName":"Gemini 4","model":"neon","label":"Gemini Neon"}
        ]})).unwrap();
        let sel = ModelSelection { provider: Provider::Codex, provider_instance_id: Some("codex:2".into()), model: "sol".into(), effort: "low".into(), fast: false };
        let mut s = ModelPickerState::new(Some(&c), None, &sel, &PickerContext::default());
        let search = |s: &mut ModelPickerState, query: &str| {
            s.clear_query();
            s.handle_key(&PickerKey::Text(query.into()));
            assert_eq!(s.rows.len(), 1, "{query}");
            let ModelRow::Model { index, .. } = s.rows[0] else { panic!() };
            index
        };
        assert_eq!(search(&mut s, "sol"), 1, "active beats account order");
        assert_eq!(search(&mut s, "gemini 4"), 3);
        assert_eq!(search(&mut s, "claudio opus"), 2);
        assert_eq!(search(&mut s, "sol cdx 3"), 0);
        assert_eq!(search(&mut s, "codex 3 sol"), 0);
        s.handle_key(&PickerKey::Enter);
        assert_eq!(s.selection.provider_instance_id.as_deref(), Some("codex:3"));
        s.set_effort(1);
        assert_eq!(search(&mut s, "claude opus"), 2);
        s.handle_key(&PickerKey::Enter);
        assert_eq!(search(&mut s, "sol"), 0, "remembered account breaks a tie");
        s.handle_key(&PickerKey::Enter);
        assert_eq!(s.selection.effort, "high");
        assert_eq!(search(&mut s, "codex 2 sol"), 1);
        s.handle_key(&PickerKey::Enter);
        assert_eq!(s.selection, sel);
    }

    #[test]
    fn antigravity_keeps_the_native_spectrum_until_given_an_account_colour() {
        let catalog: ModelCatalog = serde_json::from_value(serde_json::json!({
            "models":[{"model":"gemini", "provider":"antigravity", "label":"Gemini"}]
        })).unwrap();
        let mut prefs = cadrega_core_client::ProviderOrder::default();
        assert_eq!(provider_entries(&catalog, &prefs)[0].preset, None);
        prefs.colors.insert("antigravity:default".into(), "amber".into());
        assert_eq!(provider_entries(&catalog, &prefs)[0].preset.as_deref(), Some("amber"));
    }
}
