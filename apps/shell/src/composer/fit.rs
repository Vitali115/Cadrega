//! How much of the model button shows as the row narrows: modelFit.ts of `f4a3fe7d0`,
//! one to one. Its parts give way whole and in order (the account, then the effort, then the
//! model's name, down to the provider's mark alone); on the controls' own row the permission's
//! label is one more part, the second to go. A long placeholder gives up whole clauses from
//! its end, never letters. The step is found by trying them from the widest down and reading
//! the room the field (or the spacer) has at each, so the answer depends only on the row's
//! width and the other controls, never on the step shown: it cannot loop.

/// The model button's steps, widest first.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ModelFit {
    /// Mark, name, effort and account.
    Full,
    /// Mark, name and effort.
    Effort,
    /// Mark and name.
    Model,
    /// The provider's mark alone: the floor.
    Icon,
}
pub const MODEL_FITS: [ModelFit; 4] = [ModelFit::Full, ModelFit::Effort, ModelFit::Model, ModelFit::Icon];

impl ModelFit {
    pub fn shows_effort(self) -> bool {
        matches!(self, ModelFit::Full | ModelFit::Effort)
    }
    pub fn shows_account(self) -> bool {
        self == ModelFit::Full
    }
    pub fn shows_label(self) -> bool {
        self != ModelFit::Icon
    }
    pub fn order(self) -> usize {
        MODEL_FITS.iter().position(|f| *f == self).unwrap_or(3)
    }
}

/// The closed button's label in its parts: «Opus 5.5», «Molto alto», «Claudio».
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ModelParts {
    pub name: String,
    pub effort: String,
    pub account: Option<String>,
}

/// The steps that differ for these parts: no account means the first two are one.
pub fn fits_for(parts: &ModelParts) -> Vec<ModelFit> {
    MODEL_FITS
        .into_iter()
        .filter(|fit| !(*fit == ModelFit::Full && parts.account.as_deref().is_none_or(str::is_empty)) && !(*fit == ModelFit::Effort && parts.effort.is_empty()))
        .collect()
}

/// The widest step that leaves the field `reserve` pixels; the mark alone is the floor.
pub fn choose_fit(fits: &[ModelFit], mut room: impl FnMut(ModelFit) -> f32, reserve: f32) -> ModelFit {
    for &fit in fits {
        if fit == ModelFit::Icon || room(fit) >= reserve {
            return fit;
        }
    }
    ModelFit::Icon
}

/// Whether the permission's control shows its label («Accesso completo») or its icon alone.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum PermissionFit {
    Label,
    Icon,
}

/// A step of the row: the model's step and whether the permission still shows its label.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct FitStep {
    pub fit: ModelFit,
    pub permission: PermissionFit,
}

impl FitStep {
    pub const WIDEST: FitStep = FitStep { fit: ModelFit::Full, permission: PermissionFit::Label };
}

/// On the controls' own row the permission's label goes right after the account, before the
/// effort; on one line the permission is always its icon.
pub fn row_steps(fits: &[ModelFit], labelled: bool) -> Vec<FitStep> {
    if !labelled {
        return fits.iter().map(|&fit| FitStep { fit, permission: PermissionFit::Icon }).collect();
    }
    let mut steps: Vec<FitStep> = Vec::new();
    for &fit in fits {
        if fit == ModelFit::Full {
            steps.push(FitStep { fit, permission: PermissionFit::Label });
        } else if !steps.iter().any(|s| s.fit != ModelFit::Full) {
            steps.push(FitStep { fit, permission: PermissionFit::Label });
            steps.push(FitStep { fit, permission: PermissionFit::Icon });
        } else {
            steps.push(FitStep { fit, permission: PermissionFit::Icon });
        }
    }
    steps
}

/// The widest step of the row that leaves `reserve`; the last one is the floor.
pub fn choose_step(steps: &[FitStep], mut room: impl FnMut(FitStep) -> f32, reserve: f32) -> FitStep {
    for (i, &step) in steps.iter().enumerate() {
        if i + 1 == steps.len() || room(step) >= reserve {
            return step;
        }
    }
    *steps.last().unwrap_or(&FitStep { fit: ModelFit::Icon, permission: PermissionFit::Icon })
}

/// The field's reserve bounds: a breath after the placeholder, a floor and a cap.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ReserveBounds {
    pub breath: f32,
    pub floor: f32,
    pub cap: f32,
}
impl Default for ReserveBounds {
    fn default() -> Self {
        ReserveBounds { breath: 14., floor: 72., cap: 232. }
    }
}

/// JavaScript's `Math.round`: halves go up, also below zero.
pub fn js_round(v: f32) -> f32 {
    (v + 0.5).floor()
}

/// The room the field must keep: its placeholder whole and a breath after it, within bounds.
pub fn field_reserve(placeholder_width: f32, b: ReserveBounds) -> f32 {
    js_round(b.cap.min(b.floor.max(placeholder_width + b.breath)))
}

/// The placeholder's readings, longest first: its clauses dropped from the end at `,␠` and
/// `␠·␠`, never a word cut.
pub fn placeholder_steps(text: &str) -> Vec<String> {
    let mut cuts = Vec::new();
    let mut i = 0;
    while i < text.len() {
        let rest = &text[i..];
        // `,\s+`
        if rest.starts_with(',') {
            let ws = rest[1..].chars().take_while(|c| c.is_whitespace()).map(char::len_utf8).sum::<usize>();
            if ws > 0 {
                cuts.push(i);
                i += 1 + ws;
                continue;
            }
        }
        // `\s+·\s+`
        if rest.chars().next().is_some_and(char::is_whitespace) {
            let lead = rest.chars().take_while(|c| c.is_whitespace()).map(char::len_utf8).sum::<usize>();
            let after = &rest[lead..];
            if let Some(tail) = after.strip_prefix('·') {
                let trail = tail.chars().take_while(|c| c.is_whitespace()).map(char::len_utf8).sum::<usize>();
                if trail > 0 {
                    cuts.push(i);
                    i += lead + '·'.len_utf8() + trail;
                    continue;
                }
            }
        }
        i += text[i..].chars().next().map_or(1, char::len_utf8);
    }
    let mut out = vec![text.to_string()];
    out.extend(cuts.into_iter().rev().map(|at| text[..at].to_string()));
    out
}

/// The longest reading that fits `room`; the shortest when none does (it then fades at the edge).
pub fn placeholder_for<'a>(steps: &'a [String], room: f32, mut width: impl FnMut(&str) -> f32) -> &'a str {
    steps.iter().find(|t| width(t) <= room).or(steps.last()).map_or("", String::as_str)
}

/// What the field keeps for its placeholder: the longest reading under the cap, and a breath.
pub fn placeholder_reserve(steps: &[String], mut width: impl FnMut(&str) -> f32, b: ReserveBounds) -> f32 {
    let reading = steps.iter().find(|t| width(t) + b.breath <= b.cap).or(steps.last()).map_or("", String::as_str);
    field_reserve(width(reading), b)
}

/// The microphone that comes with the first letter: kept free, so typing never changes the step.
pub const MIC_ROOM: f32 = 32.;
/// On the expanded row, the least gap between the left group and the microphone and send.
pub const ROW_BREATH: f32 = 8.;

/// Reserve each mode in every candidate step, collapsing labels on narrow cards.
pub fn mode_width(card: f32, label: f32) -> f32 {
    if card < 540. { 30. } else { 41. + label.ceil() }
}
