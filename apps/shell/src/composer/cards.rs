//! The approvals' cards in the composer's band (Approvals.tsx): an approval that carries
//! `questions` is a questionnaire (`QuestionCard`), any other a permission (PermissionCard.tsx).
//! Their logic and their geometry live here, read by the layout (each card's height) and by the
//! drawing (where each part goes), so the two never disagree.
//!
//! A questionnaire is answered question by question: options chosen (one, or any with
//! `multiSelect`), an «Other» answer where the request allows free text, Skip and Next, and the
//! last Continue sends `approval.resolve` with every answer and the questions skipped. A
//! required question is never sent empty: Continue goes back to the first one left unanswered.
//!
//! A permission shows its title, its resource (three lines, the rest on request), its reason,
//! the command (five lines, the rest on request), «Nega», «Consenti sempre» behind a second,
//! deliberate click, and «Consenti una volta», each with the option id the provider offered.
use super::text::{TextMetrics, TextSpec};
use cadrega_core_client::Approval;
use cadrega_core_client::composer::{Answer, ApprovalResolution};
use gpui::Keystroke;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

// ── Questions ──────────────────────────────────────────────────────────────────────────────

/// contracts `Question`.
#[derive(Clone, Debug, PartialEq)]
pub struct Question {
    pub id: String,
    pub question: String,
    pub options: Vec<String>,
    pub descriptions: BTreeMap<String, String>,
    pub multi: bool,
    /// `required !== false`.
    pub required: bool,
    /// `allowCustomAnswer !== false`: an «Other» answer of the person's own words.
    pub custom: bool,
}

/// The questions an approval carries; none for a permission.
pub fn questions_of(a: &Approval) -> Vec<Question> {
    a.questions
        .as_ref()
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(|q| {
                    let id = q.get("id")?.as_str()?.to_owned();
                    Some(Question {
                        id,
                        question: q.get("question").and_then(Value::as_str).unwrap_or_default().to_owned(),
                        options: q.get("options").and_then(Value::as_array).map(|o| o.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect()).unwrap_or_default(),
                        descriptions: q
                            .get("descriptions")
                            .and_then(Value::as_object)
                            .map(|d| d.iter().filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_owned()))).collect())
                            .unwrap_or_default(),
                        multi: q.get("multiSelect").and_then(Value::as_bool).unwrap_or(false),
                        required: q.get("required").and_then(Value::as_bool) != Some(false),
                        custom: q.get("allowCustomAnswer").and_then(Value::as_bool) != Some(false),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// contracts `questionsAnswered` for one question and its values.
pub fn answered(q: &Question, values: &[String], skipped: &[String]) -> bool {
    (!q.required || skipped.contains(&q.id) || !values.is_empty()) && (q.multi || values.len() <= 1) && (q.custom || values.iter().all(|v| q.options.contains(v)))
}

/// What Next or Skip did.
#[derive(Clone, Debug, PartialEq)]
pub enum Advance {
    /// On to the next question.
    Moved,
    /// A question before is still unanswered: the card went back to it.
    Back(usize),
    /// Every question answered or skipped: the resolution to send.
    Finish(ApprovalResolution),
}

/// One questionnaire as the person answers it (QuestionCard's state), with the ids its
/// resolution names captured when it appeared.
#[derive(Clone, Debug, PartialEq)]
pub struct QuestionCard {
    pub approval: String,
    pub conversation: String,
    pub run: String,
    pub questions: Vec<Question>,
    pub index: usize,
    pub answers: BTreeMap<String, Vec<String>>,
    pub custom: BTreeMap<String, String>,
    pub other: BTreeSet<String>,
    pub skipped: Vec<String>,
    pub collapsed: bool,
    pub recovery: bool,
}

impl QuestionCard {
    pub fn new(a: &Approval) -> Option<Self> {
        let questions = questions_of(a);
        (!questions.is_empty()).then(|| QuestionCard {
            approval: a.id.clone(),
            conversation: a.conversation_id.clone(),
            run: a.run_id.clone(),
            questions,
            index: 0,
            answers: BTreeMap::new(),
            custom: BTreeMap::new(),
            other: BTreeSet::new(),
            skipped: Vec::new(),
            collapsed: a.deferred_count > 0,
            recovery: a.recovery.is_some(),
        })
    }

    pub fn current(&self) -> &Question {
        &self.questions[self.index.min(self.questions.len() - 1)]
    }

    /// Each question's values as they would be sent now (`submitted`).
    pub fn submitted(&self) -> BTreeMap<String, Vec<String>> {
        self.questions
            .iter()
            .map(|q| {
                let chosen: Vec<String> = self.answers.get(&q.id).into_iter().flatten().map(|v| v.trim().to_owned()).filter(|v| !v.is_empty()).collect();
                let extra = if q.custom && self.other.contains(&q.id) { self.custom.get(&q.id).map(|t| t.trim().to_owned()).unwrap_or_default() } else { String::new() };
                let values = if q.multi {
                    let mut all = chosen;
                    if !extra.is_empty() {
                        all.push(extra);
                    }
                    all
                } else if !extra.is_empty() {
                    vec![extra]
                } else {
                    chosen.into_iter().take(1).collect()
                };
                (q.id.clone(), values)
            })
            .collect()
    }

    /// The values the current question has now.
    pub fn selected(&self) -> Vec<String> {
        self.submitted().remove(&self.current().id).unwrap_or_default()
    }

    /// Continue is pressable: the question in front has a valid answer.
    pub fn can_continue(&self) -> bool {
        let q = self.current();
        answered(q, &self.selected(), &[])
    }

    /// An option of the question in front, chosen (or, with several allowed, toggled).
    pub fn choose(&mut self, option: usize) {
        let q = self.current().clone();
        let Some(value) = q.options.get(option).cloned() else { return };
        self.skipped.retain(|id| *id != q.id);
        if q.multi {
            let selected = self.selected();
            let list = self.answers.entry(q.id.clone()).or_default();
            if selected.contains(&value) {
                list.retain(|v| *v != value);
            } else {
                list.push(value);
            }
        } else {
            self.answers.insert(q.id.clone(), vec![value]);
            self.other.remove(&q.id);
        }
    }

    /// «Other…» takes the keyboard: its words become the answer (the options' on a single choice).
    pub fn focus_other(&mut self) {
        let q = self.current().clone();
        if !q.custom {
            return;
        }
        self.other.insert(q.id.clone());
        if !q.multi {
            self.answers.insert(q.id, Vec::new());
        }
    }

    /// The words of «Other…» for the question in front.
    pub fn set_custom(&mut self, text: &str) {
        let q = self.current().clone();
        if !q.custom {
            return;
        }
        if !text.trim().is_empty() && !self.other.contains(&q.id) {
            self.focus_other();
        }
        self.custom.insert(q.id.clone(), text.to_owned());
        self.skipped.retain(|id| *id != q.id);
    }

    pub fn custom_text(&self) -> &str {
        self.custom.get(&self.current().id).map_or("", String::as_str)
    }

    pub fn previous(&mut self) {
        self.index = self.index.saturating_sub(1);
    }

    pub fn forward(&mut self) {
        self.index = (self.index + 1).min(self.questions.len() - 1);
    }

    /// Next (or Continue on the last), or Skip: QuestionCard's `next(skip)`.
    pub fn advance(&mut self, skip: bool) -> Advance {
        let q = self.current().clone();
        let mut omitted = self.skipped.clone();
        if skip {
            if !omitted.contains(&q.id) {
                omitted.push(q.id.clone());
            }
        } else {
            omitted.retain(|id| *id != q.id);
        }
        let mut values = self.submitted();
        if skip {
            values.insert(q.id.clone(), Vec::new());
            self.answers.insert(q.id.clone(), Vec::new());
            self.other.remove(&q.id);
        }
        self.skipped = omitted.clone();
        if self.index + 1 < self.questions.len() {
            self.index += 1;
            return Advance::Moved;
        }
        // `finish`: the first question left without a valid answer comes back to the front.
        if let Some(missing) = self.questions.iter().position(|q| !answered(q, values.get(&q.id).map_or(&[][..], Vec::as_slice), &omitted)) {
            self.index = missing;
            return Advance::Back(missing);
        }
        let answers = self
            .questions
            .iter()
            .map(|q| {
                let v = values.remove(&q.id).unwrap_or_default();
                let answer = if q.multi || omitted.contains(&q.id) && v.is_empty() { Answer::Choices(v) } else { Answer::Text(v.into_iter().next().unwrap_or_default()) };
                (q.id.clone(), answer)
            })
            .collect();
        Advance::Finish(ApprovalResolution {
            conversation_id: self.conversation.clone(),
            run_id: self.run.clone(),
            id: self.approval.clone(),
            allow: true,
            option_id: None,
            skipped: omitted,
            details: String::new(),
            attachments: Vec::new(),
            answers,
        })
    }

    /// A key while the card holds the keyboard: A, B, C… choose (QuestionCard's `onKeyDown`).
    pub fn letter(key: &Keystroke) -> Option<usize> {
        let m = &key.modifiers;
        if m.platform || m.control || m.alt || m.function {
            return None;
        }
        let c = key.key.chars().next().filter(|_| key.key.chars().count() == 1)?.to_ascii_uppercase();
        c.is_ascii_uppercase().then(|| (c as u8 - b'A') as usize)
    }
}

// ── Permissions ────────────────────────────────────────────────────────────────────────────

/// contracts `PermissionOption`.
#[derive(Clone, Debug, PartialEq)]
pub struct PermissionOption {
    pub id: String,
    pub label: String,
    pub allow: bool,
    pub scope: String,
    pub description: Option<String>,
}

/// The options an approval offers, `ONCE_OPTIONS` when it names none.
pub fn options_of(a: &Approval) -> Vec<PermissionOption> {
    let read: Vec<PermissionOption> = a
        .options
        .as_ref()
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(|o| {
                    Some(PermissionOption {
                        id: o.get("id")?.as_str()?.to_owned(),
                        label: o.get("label").and_then(Value::as_str).unwrap_or_default().to_owned(),
                        allow: o.get("allow")?.as_bool()?,
                        scope: o.get("scope").and_then(Value::as_str).unwrap_or("once").to_owned(),
                        description: o.get("description").and_then(Value::as_str).map(str::to_owned),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    if a.options.is_some() && !read.is_empty() {
        return read;
    }
    vec![
        PermissionOption { id: "deny".into(), label: cadrega_i18n::t("shell.composer.deny").into(), allow: false, scope: "once".into(), description: None },
        PermissionOption { id: "once".into(), label: cadrega_i18n::t("shell.composer.allowOnce").into(), allow: true, scope: "once".into(), description: None },
    ]
}

/// PermissionCard's three buttons: the refusal, the one-off grant, the remembered one.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct Choices {
    pub deny: Option<PermissionOption>,
    pub primary: Option<PermissionOption>,
    pub remember: Option<PermissionOption>,
}

pub fn choices(options: &[PermissionOption]) -> Choices {
    Choices {
        deny: options.iter().find(|o| !o.allow).cloned(),
        primary: options.iter().find(|o| o.allow && (o.scope == "once" || o.scope == "turn")).cloned(),
        remember: options.iter().find(|o| o.allow && (o.scope == "session" || o.scope == "persistent")).cloned(),
    }
}

/// What a shortcut of the card asks (permission-shortcuts.ts).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PermissionAction {
    Deny,
    Remember,
    Allow,
}

/// `permissionShortcut`: 1 or Esc deny, 2 asks to remember, 3 allows; ⌘↵ allows, ⇧⌘↵
/// remembers. A held key decides nothing.
pub fn shortcut(key: &Keystroke, held: bool) -> Option<PermissionAction> {
    let m = &key.modifiers;
    if held || m.alt {
        return None;
    }
    if m.platform || m.control {
        return (key.key == "enter").then_some(if m.shift { PermissionAction::Remember } else { PermissionAction::Allow });
    }
    if m.shift {
        return None;
    }
    match key.key.as_str() {
        "escape" | "1" => Some(PermissionAction::Deny),
        "2" => Some(PermissionAction::Remember),
        "3" => Some(PermissionAction::Allow),
        _ => None,
    }
}

/// The resolution of a permission with one of its options, its ids those it was shown with.
pub fn resolution(a: &Approval, option: &PermissionOption) -> ApprovalResolution {
    ApprovalResolution {
        conversation_id: a.conversation_id.clone(),
        run_id: a.run_id.clone(),
        id: a.id.clone(),
        allow: option.allow,
        option_id: Some(option.id.clone()),
        skipped: Vec::new(),
        details: String::new(),
        attachments: Vec::new(),
        answers: BTreeMap::new(),
    }
}

/// The words of «Mostra tutto» for a text cut short.
pub fn more_label(text: &str) -> String {
    let lines = text.split('\n').count();
    if lines > 1 { cadrega_i18n::tf("shell.composer.showLines", &[("lines", &(lines).to_string())]) } else { cadrega_i18n::tf("shell.composer.showCharacters", &[("value", &(group_thousands(text.chars().count())).to_string())]) }
}

fn group_thousands(n: usize) -> String {
    let digits = n.to_string();
    let mut out = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i) % 3 == 0 {
            out.push('.');
        }
        out.push(c);
    }
    out
}

// ── Geometry ───────────────────────────────────────────────────────────────────────────────

/// How many rows `text` takes at `width` in `spec`: words kept whole while they fit, a word
/// wider than the row broken anywhere (`overflow-wrap: anywhere`), a line break a row.
pub fn wrap_lines(text: &str, width: f32, spec: TextSpec, m: &TextMetrics) -> usize {
    let width = width.max(1.);
    text.split('\n')
        .map(|paragraph| {
            let mut rows = 1usize;
            let mut x = 0f32;
            for word in paragraph.split_inclusive(' ') {
                let w = m.width(word, spec);
                let bare = m.width(word.trim_end(), spec);
                if x > 0. && x + bare > width {
                    rows += 1;
                    x = 0.;
                }
                if bare > width {
                    rows += (bare / width).ceil() as usize - 1;
                    x = bare % width;
                } else {
                    x += w;
                }
            }
            rows
        })
        .sum()
}

/// Rows of monospace text (15 px ui-monospace: 0.6 em a character).
pub fn mono_lines(text: &str, width: f32, size: f32) -> usize {
    let per_row = ((width.max(1.)) / (size * 0.6)).floor().max(1.) as usize;
    text.split('\n').map(|p| p.chars().count().div_ceil(per_row).max(1)).sum()
}

/// permissions.css, at 1x.
pub mod permission_css {
    pub const BORDER: f32 = 1.;
    pub const PAD_TOP: f32 = 18.;
    pub const PAD_X: f32 = 14.;
    pub const PAD_BOTTOM: f32 = 14.;
    pub const TITLE: f32 = 24.;
    pub const BODY: f32 = 24.;
    pub const BODY_GAP: f32 = 14.;
    pub const RESOURCE_LINES: usize = 3;
    pub const RESOURCE_OPEN: f32 = 200.;
    pub const MORE_GAP: f32 = 6.;
    pub const MORE: f32 = 21.;
    pub const CODE_GAP: f32 = 16.;
    pub const CODE_PAD_Y: f32 = 10.;
    pub const CODE_PAD_X: f32 = 16.;
    pub const CODE_LINE: f32 = 24.;
    pub const CODE_LINES: usize = 5;
    pub const CODE_OPEN: f32 = 280.;
    pub const CODE_AFTER: f32 = 28.;
    pub const SMALL: f32 = 19.5;
    pub const BUTTON: f32 = 29.;
    pub const BUTTON_GAP: f32 = 10.;
    pub const ROW_GAP: f32 = 12.;
    pub const ERROR: f32 = 18.;
}

/// What the person opened or asked on a permission card.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct PermissionLook {
    pub resource_open: bool,
    pub detail_open: bool,
    pub confirm: bool,
}

/// Where each part of a permission card goes, from its top.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct PermissionGeometry {
    pub height: f32,
    pub title: f32,
    pub note: Option<f32>,
    /// The resource's box shown, and whether its text is cut (or open): «Mostra tutto».
    pub resource: Option<(f32, bool)>,
    pub reason: Option<f32>,
    /// The command's box (its padding included), and whether it is cut or open.
    pub detail: Option<(f32, bool)>,
    pub scope: Option<f32>,
    pub confirm: Option<f32>,
    pub error: Option<f32>,
    /// The buttons on one row, or the grants on a row of their own under «Nega».
    pub wrapped: bool,
}

/// A button's width: `padding: 4px 9px`, its border, its words at 15 px and its keys.
pub fn button_width(label: &str, keys: &[&str], m: &TextMetrics) -> f32 {
    let kbd = |k: &str| (m.width(k, TextSpec::new(13., 400.)) + 8.).max(18.);
    let keys_w: f32 = if keys.is_empty() { 0. } else { 5. + keys.iter().map(|k| kbd(k) + 3.).sum::<f32>() };
    18. + 2. + m.width(label, TextSpec::new(15., 400.)) + keys_w
}

/// The labels and keys of the three buttons, as the card draws them.
pub fn permission_buttons(c: &Choices, keyboard: bool) -> [(String, Vec<&'static str>); 3] {
    let keys = |k: Vec<&'static str>| if keyboard { k } else { Vec::new() };
    [
        (cadrega_i18n::t("shell.composer.deny").into(), keys(vec!["1", "Esc"])),
        (c.remember.as_ref().map_or(cadrega_i18n::t("shell.composer.alwaysAllow").into(), |o| o.label.clone()), keys(vec!["2", "⇧", "⌘", "↵"])),
        (c.primary.as_ref().map_or(cadrega_i18n::t("shell.composer.allowOnce").into(), |o| o.label.clone()), keys(vec!["3", "⌘", "↵"])),
    ]
}

pub fn permission_geometry(a: &Approval, look: &PermissionLook, error: Option<&str>, keyboard: bool, paired: bool, width: f32, viewport_h: f32, m: &TextMetrics) -> PermissionGeometry {
    use permission_css::*;
    let inner = (width - 2. * BORDER - 2. * PAD_X).max(40.);
    // A hair narrower than the box: the text system's wrap never takes a row more than this.
    let text_w = inner - 4.;
    let body = TextSpec::new(16., 400.);
    let mut g = PermissionGeometry::default();
    let mut y = BORDER + PAD_TOP;
    g.title = wrap_lines(&a.title, text_w, TextSpec::new(16., 600.), m) as f32 * TITLE;
    y += g.title;
    if paired {
        let h = wrap_lines(paired_note(), text_w, TextSpec::new(13., 400.), m) as f32 * SMALL;
        g.note = Some(h);
        y += 6. + h;
    }
    if let Some(resource) = a.resource.as_deref().filter(|r| !r.is_empty()) {
        let lines = wrap_lines(resource, text_w, body, m);
        let cut = lines > RESOURCE_LINES;
        let h = if look.resource_open { (lines as f32 * BODY).min(RESOURCE_OPEN.min(0.28 * viewport_h).max(3. * BODY)) } else { lines.min(RESOURCE_LINES) as f32 * BODY };
        g.resource = Some((h, cut || look.resource_open));
        y += BODY_GAP + h + if cut || look.resource_open { MORE_GAP + MORE } else { 0. };
    }
    if let Some(reason) = a.reason.as_deref().filter(|r| !r.is_empty()) {
        let h = wrap_lines(reason, text_w, body, m) as f32 * BODY;
        g.reason = Some(h);
        y += BODY_GAP + h;
    }
    if !a.detail.is_empty() {
        let lines = mono_lines(&a.detail, inner - 2. * CODE_PAD_X - 4., 15.);
        let cut = lines > CODE_LINES;
        let text = if look.detail_open { (lines as f32 * CODE_LINE).min(CODE_OPEN.min(0.36 * viewport_h).max(5. * CODE_LINE + 2. * CODE_PAD_Y) - 2. * CODE_PAD_Y) } else { lines.min(CODE_LINES) as f32 * CODE_LINE };
        let h = text + 2. * CODE_PAD_Y;
        g.detail = Some((h, cut || look.detail_open));
        y += CODE_GAP + h + if cut || look.detail_open { MORE_GAP + MORE } else { 0. } + CODE_AFTER;
    } else {
        y += BODY_GAP;
    }
    let c = choices(&options_of(a));
    if let Some(p) = c.primary.as_ref().filter(|p| p.scope == "turn")
        && let Some(d) = p.description.as_deref()
    {
        let h = wrap_lines(d, text_w, TextSpec::new(13., 400.), m) as f32 * SMALL;
        g.scope = Some(h);
        // `.permission-scope { margin: -16px 0 16px }`: inside the command's 28 px after it.
        y += h + if g.detail.is_some() { 0. } else { 2. };
    }
    if look.confirm
        && let Some(r) = &c.remember
    {
        let words = r.description.as_deref().unwrap_or(remember_note());
        let h = 2. + 24. + wrap_lines(words, text_w - 26., TextSpec::new(13., 400.), m) as f32 * SMALL + 10. + BUTTON;
        g.confirm = Some(h);
        y += h + 16.;
    }
    if let Some(e) = error {
        let h = wrap_lines(e, text_w, TextSpec::new(13., 400.), m) as f32 * ERROR;
        g.error = Some(h);
        y += 10. + h + 10.;
    }
    let [deny, remember, primary] = permission_buttons(&c, keyboard);
    let need = button_width(&deny.0, &deny.1, m) + ROW_GAP + button_width(&remember.0, &remember.1, m) + BUTTON_GAP + button_width(&primary.0, &primary.1, m);
    g.wrapped = need > inner;
    y += if g.wrapped { 2. * BUTTON + ROW_GAP } else { BUTTON };
    g.height = (y + PAD_BOTTOM + BORDER).ceil();
    g
}

pub fn paired_note() -> &'static str { cadrega_i18n::t("shell.composer.clickToDecideYouCant") }
pub fn remember_note() -> &'static str { cadrega_i18n::t("shell.composer.thisPermissionAlsoAppliesTo") }

/// questions.css, at 1x.
pub mod question_css {
    pub const BORDER: f32 = 1.;
    pub const PAD_TOP: f32 = 10.;
    pub const PAD_X: f32 = 7.;
    pub const PAD_BOTTOM: f32 = 13.;
    pub const HEAD: f32 = 25.;
    pub const HEAD_AFTER: f32 = 12.;
    pub const INSET: f32 = 7.;
    pub const PROMPT: f32 = 27.;
    pub const PROMPT_AFTER: f32 = 14.;
    pub const HINT: f32 = 17.4;
    pub const OPTION_MIN: f32 = 39.;
    pub const OPTION_PAD: f32 = 7.;
    pub const OPTION_LINE: f32 = 23.2;
    pub const LETTER: f32 = 24.;
    pub const OPTION_GAP: f32 = 2.;
    pub const SMALL: f32 = 17.4;
    pub const OPTIONS_MAX: f32 = 330.;
    pub const FOOT_TOP: f32 = 18.;
    pub const FOOT: f32 = 30.;
}

/// Where each part of a questionnaire goes, from its top.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct QuestionGeometry {
    pub height: f32,
    pub recovery: bool,
    pub prompt: f32,
    pub hint: bool,
    /// Each option's height, then «Other» (its row) when the question allows it.
    pub options: Vec<f32>,
    pub other: Option<f32>,
    /// The options' box: at most min(330, 36vh), scrolled past it.
    pub list: f32,
}

/// The width of an option's words: the card, its padding, the option's, its letter and gap.
pub fn option_text_width(width: f32) -> f32 {
    use question_css::*;
    (width - 2. * BORDER - 2. * PAD_X - 2. * OPTION_PAD - LETTER - 10. - 4.).max(40.)
}

pub fn question_geometry(card: &QuestionCard, other_h: f32, width: f32, viewport_h: f32, m: &TextMetrics) -> QuestionGeometry {
    use question_css::*;
    let mut g = QuestionGeometry::default();
    let mut y = BORDER + PAD_TOP + HEAD + HEAD_AFTER;
    if card.collapsed {
        g.height = (BORDER + PAD_TOP + HEAD + PAD_BOTTOM + BORDER).ceil();
        return g;
    }
    let q = card.current();
    let text_w = width - 2. * BORDER - 2. * PAD_X - 2. * INSET - 4.;
    if card.recovery {
        g.recovery = true;
        y += wrap_lines(recovery(), text_w, TextSpec::new(12., 400.), m) as f32 * HINT + 5.;
    }
    g.prompt = (wrap_lines(&q.question, text_w, TextSpec::new(18., 400.), m) as f32 * PROMPT)
        .min((0.25 * viewport_h).clamp(2. * PROMPT, 220.));
    y += g.prompt + PROMPT_AFTER;
    if q.multi {
        g.hint = true;
        y += HINT + 5.;
    }
    let ow = option_text_width(width);
    for option in &q.options {
        let mut h = 2. * OPTION_PAD + wrap_lines(option, ow, TextSpec::new(16., 400.), m) as f32 * OPTION_LINE;
        if let Some(d) = q.descriptions.get(option) {
            h += 3. + wrap_lines(d, ow, TextSpec::new(12., 400.), m) as f32 * SMALL;
        }
        g.options.push(h.max(OPTION_MIN));
    }
    if q.custom {
        g.other = Some((2. * OPTION_PAD + other_h.max(OPTION_LINE)).max(OPTION_MIN));
    }
    let rows: Vec<f32> = g.options.iter().copied().chain(g.other).collect();
    let all = rows.iter().sum::<f32>() + OPTION_GAP * rows.len().saturating_sub(1) as f32;
    g.list = all.min(OPTIONS_MAX.min(0.36 * viewport_h).max(OPTION_MIN * 2.));
    y += g.list + FOOT_TOP + FOOT + PAD_BOTTOM + BORDER;
    g.height = y.ceil();
    g
}

pub fn recovery() -> &'static str { cadrega_i18n::t("shell.composer.thePreviousTurnWasInterrupted") }

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn approval(questions: Value) -> Approval {
        serde_json::from_value(json!({"id": "ap1", "conversationId": "c1", "runId": "r1", "title": "Domande", "questions": questions})).unwrap()
    }

    fn metrics() -> TextMetrics<'static> {
        TextMetrics::fixed(0.525)
    }

    #[test]
    fn a_questionnaire_sends_every_answer_and_the_skipped_with_its_ids() {
        let a = approval(json!([
            {"id": "q1", "question": "Which?", "options": ["A1", "B1"]},
            {"id": "q2", "question": "Any?", "options": ["X", "Y", "Z"], "multiSelect": true},
            {"id": "q3", "question": "Name?", "options": []},
        ]));
        let mut card = QuestionCard::new(&a).unwrap();
        assert!(!card.can_continue(), "a required question waits for its answer");
        card.choose(1);
        assert_eq!(card.selected(), vec!["B1".to_string()]);
        assert_eq!(card.advance(false), Advance::Moved);
        card.choose(0);
        card.choose(2);
        card.choose(0);
        assert_eq!(card.selected(), vec!["Z".to_string()]);
        assert_eq!(card.advance(false), Advance::Moved);
        card.set_custom("  Ada  ");
        let Advance::Finish(r) = card.advance(false) else { panic!("finishes") };
        assert_eq!((r.conversation_id.as_str(), r.run_id.as_str(), r.id.as_str(), r.allow, r.option_id.clone()), ("c1", "r1", "ap1", true, None));
        assert!(r.skipped.is_empty());
        let answers = serde_json::to_value(&r.answers).unwrap();
        assert_eq!(answers, json!({"q1": "B1", "q2": ["Z"], "q3": "Ada"}));
    }

    #[test]
    fn skip_omits_a_question_and_a_required_one_never_goes_empty() {
        let a = approval(json!([
            {"id": "q1", "question": "Which?", "options": ["A1", "B1"]},
            {"id": "q2", "question": "Sure?", "options": ["Yes", "No"]},
        ]));
        let mut card = QuestionCard::new(&a).unwrap();
        assert_eq!(card.advance(true), Advance::Moved);
        // Next on the last with q2 unanswered and not skipped: back to it, nothing sent.
        card.index = 1;
        assert_eq!(card.advance(false), Advance::Back(1));
        assert_eq!(card.index, 1);
        let Advance::Finish(r) = card.advance(true) else { panic!("skipping the last finishes") };
        assert_eq!(r.skipped, vec!["q1".to_string(), "q2".to_string()]);
        assert_eq!(serde_json::to_value(&r.answers).unwrap(), json!({"q1": [], "q2": []}));
        // A question not required may go empty without a skip.
        let mut optional = QuestionCard::new(&approval(json!([{"id": "q", "question": "?", "options": ["a"], "required": false}]))).unwrap();
        assert!(optional.can_continue());
        assert!(matches!(optional.advance(false), Advance::Finish(r) if r.skipped.is_empty()));
    }

    #[test]
    fn fixed_choices_refuse_free_text_and_letters_pick_options() {
        let a = approval(json!([{"id": "q", "question": "?", "options": ["a", "b"], "allowCustomAnswer": false}]));
        let mut card = QuestionCard::new(&a).unwrap();
        card.set_custom("mine");
        assert!(card.selected().is_empty() && !card.can_continue());
        let key = |k: &str| Keystroke { modifiers: Default::default(), key: k.into(), key_char: Some(k.into()) };
        assert_eq!(QuestionCard::letter(&key("b")), Some(1));
        assert_eq!(QuestionCard::letter(&key("enter")), None);
        card.choose(QuestionCard::letter(&key("a")).unwrap());
        assert!(card.can_continue());
        // A single choice: «Other…» takes the place of the option.
        let mut free = QuestionCard::new(&approval(json!([{"id": "q", "question": "?", "options": ["a"]}]))).unwrap();
        free.choose(0);
        free.focus_other();
        free.set_custom("b");
        assert_eq!(free.selected(), vec!["b".to_string()]);
    }

    #[test]
    fn permission_options_buttons_shortcuts_and_resolution() {
        let mut a = approval(Value::Null);
        a.options = Some(json!([
            {"id": "no", "label": "Nega", "allow": false, "scope": "once"},
            {"id": "yes", "label": "Consenti", "allow": true, "scope": "turn", "description": "Per questo turno"},
            {"id": "always", "label": "Consenti sempre", "allow": true, "scope": "persistent", "description": "Regola per git status"},
        ]));
        let c = choices(&options_of(&a));
        assert_eq!(c.deny.as_ref().unwrap().id, "no");
        assert_eq!(c.primary.as_ref().unwrap().id, "yes");
        assert_eq!(c.remember.as_ref().unwrap().id, "always");
        let r = resolution(&a, c.remember.as_ref().unwrap());
        assert_eq!((r.allow, r.option_id.as_deref(), r.run_id.as_str()), (true, Some("always"), "r1"));
        let none = choices(&options_of(&approval(Value::Null)));
        assert_eq!((none.deny.unwrap().id, none.primary.unwrap().id, none.remember), ("deny".to_string(), "once".to_string(), None));
        let key = |k: &str, m: gpui::Modifiers| Keystroke { modifiers: m, key: k.into(), key_char: None };
        let plain = gpui::Modifiers::default();
        assert_eq!(shortcut(&key("1", plain), false), Some(PermissionAction::Deny));
        assert_eq!(shortcut(&key("escape", plain), false), Some(PermissionAction::Deny));
        assert_eq!(shortcut(&key("2", plain), false), Some(PermissionAction::Remember));
        assert_eq!(shortcut(&key("3", plain), false), Some(PermissionAction::Allow));
        assert_eq!(shortcut(&key("3", plain), true), None, "a held key decides nothing");
        assert_eq!(shortcut(&key("enter", gpui::Modifiers { platform: true, ..plain }), false), Some(PermissionAction::Allow));
        assert_eq!(shortcut(&key("enter", gpui::Modifiers { platform: true, shift: true, ..plain }), false), Some(PermissionAction::Remember));
        assert_eq!(shortcut(&key("a", plain), false), None);
        assert_eq!(more_label("a\nb\nc"), "Mostra tutto · 3 righe");
        assert_eq!(more_label(&"x".repeat(1234)), "Mostra tutto · 1.234 caratteri");
    }

    #[test]
    fn a_long_command_grows_the_card_and_opens_on_request() {
        let m = metrics();
        let mut a = approval(Value::Null);
        a.title = "Eseguire un comando?".into();
        a.detail = (0..40).map(|i| format!("echo line {i}")).collect::<Vec<_>>().join("\n");
        a.resource = Some("/Users/me/project ".repeat(30));
        a.reason = Some("Serve per costruire il progetto".into());
        let closed = permission_geometry(&a, &PermissionLook::default(), None, true, false, 700., 900., &m);
        assert!(closed.height > 119., "the card grows past the old fixed band");
        assert_eq!(closed.detail.unwrap(), (5. * 24. + 20., true), "five lines, the rest on request");
        assert_eq!(closed.resource.unwrap(), (72., true), "three lines of the resource");
        let open = permission_geometry(&a, &PermissionLook { detail_open: true, resource_open: true, confirm: false }, Some("Non inviato"), true, false, 700., 900., &m);
        assert!(open.height > closed.height && open.detail.unwrap().0 > closed.detail.unwrap().0);
        assert!(open.error.is_some());
        let narrow = permission_geometry(&a, &PermissionLook::default(), None, true, false, 360., 900., &m);
        assert!(narrow.wrapped && !closed.wrapped);
        let lines = wrap_lines("alpha beta gamma", 60., TextSpec::new(16., 400.), &m);
        assert_eq!(lines, 3);
        assert_eq!(wrap_lines(&"x".repeat(50), 84., TextSpec::new(16., 400.), &m), 5);
    }

    #[test]
    fn a_questionnaire_measures_its_question_options_and_footer() {
        let m = metrics();
        let a = approval(json!([{"id": "q", "question": "Pick", "options": ["a", "b"], "descriptions": {"b": "the second"}, "multiSelect": true}]));
        let card = QuestionCard::new(&a).unwrap();
        let g = question_geometry(&card, 23.2, 700., 900., &m);
        assert_eq!(g.options.len(), 2);
        assert_eq!(g.options[0], 39.);
        assert!(g.options[1] > 39., "a description adds its line");
        assert!(g.hint && g.other.is_some());
        let mut folded = card.clone();
        folded.collapsed = true;
        assert!(question_geometry(&folded, 23.2, 700., 900., &m).height < g.height);
    }
}
