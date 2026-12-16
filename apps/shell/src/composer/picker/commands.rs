use super::*;
use cadrega_core_client::composer::{SlashCommand, SlashCommandKind, TurnMode};
use cadrega_i18n::{t, tf};

#[derive(Clone, Debug, PartialEq)]
pub enum Choice {
    Attach,
    Command(SlashCommand, Option<String>),
}

#[derive(Clone, Debug)]
pub struct Commands {
    pub all: Rc<Vec<SlashCommand>>,
    pub provider: String,
    pub modes: Vec<TurnMode>,
    pub context: ContextView,
    pub query: String,
    pub slash: bool,
    pub highlight: usize,
    pub loading: bool,
}

pub fn label(mode: TurnMode) -> &'static str {
    match mode {
        TurnMode::Plan => t("shell.panel.plan"),
        TurnMode::Goal => t("composer.commands.goal"),
    }
}
pub fn glyph(mode: TurnMode) -> &'static str {
    match mode {
        TurnMode::Plan => "inline/command-plan",
        TurnMode::Goal => "inline/command-goal",
    }
}
fn title(c: &SlashCommand) -> &str {
    match c.mode {
        Some(TurnMode::Plan) => t("composer.commands.plan"),
        Some(TurnMode::Goal) => t("composer.commands.goal"),
        None if c.id == "compact" => t("composer.commands.compact"),
        None => &c.title,
    }
}
fn hint(c: &SlashCommand, context: &ContextView) -> String {
    match c.mode {
        Some(TurnMode::Plan) => t("composer.commands.planHint").into(),
        Some(TurnMode::Goal) => t("composer.commands.goalHint").into(),
        None if c.id == "compact" => match context.percent {
            Some(percent) => tf("composer.commands.compactUsage", &[("percent", &percent.to_string())]),
            None => t("composer.commands.compactHint").into(),
        },
        None => c.description.clone(),
    }
}

struct Row<'a> {
    command: Option<&'a SlashCommand>,
    heading: Option<String>,
}
impl Commands {
    fn rows(&self) -> Vec<Row<'_>> {
        let q = self.query.trim().trim_start_matches('/').to_lowercase();
        let mut rows = Vec::new();
        let mut previous = None;
        for c in self.all.iter() {
            if ![title(c), &c.command, &c.title].iter().any(|s| s.to_lowercase().contains(&q)) {continue}
            let mode = c.mode.is_some();
            let heading = (!self.slash && previous != Some(mode)).then(|| if mode { t("composer.commands.modes").into() } else { tf("composer.commands.commands", &[("provider", &self.provider)]) });
            rows.push(Row { command: Some(c), heading });
            previous = Some(mode);
        }
        if !self.slash && t("composer.commands.attach").to_lowercase().contains(&q) {
            rows.push(Row {command: None, heading: Some(t("composer.commands.context").into())});
        }
        rows
    }
    pub fn empty(&self) -> bool { self.rows().is_empty() }
    pub fn height(&self) -> f32 {
        let rows = self.rows();
        14. + if self.slash {0.} else {36.} + rows.len().max(1) as f32 * 35. + rows.iter().filter(|r| r.heading.is_some()).count() as f32 * 24.
    }
    fn choose(&self, i: usize) -> KeyOutcome<Choice> {
        match self.rows().get(i) {
            Some(Row{command: Some(c), ..}) => KeyOutcome::Commit(Choice::Command((*c).clone(), self.slash.then(||self.query.clone()))),
            Some(_) => KeyOutcome::Commit(Choice::Attach),
            None if self.slash && !self.loading => KeyOutcome::Ignored,
            None => KeyOutcome::Handled,
        }
    }
    pub fn handle(&mut self, key: &PickerKey) -> KeyOutcome<Choice> {
        let n = self.rows().len().max(1);
        match key {
            PickerKey::Escape => return KeyOutcome::Close,
            PickerKey::Down => self.highlight = (self.highlight + 1) % n,
            PickerKey::Up => self.highlight = (self.highlight + n - 1) % n,
            PickerKey::Enter | PickerKey::Tab => return self.choose(self.highlight),
            _ if self.slash => return KeyOutcome::Ignored,
            PickerKey::Text(s) => { self.query.push_str(s); self.highlight = 0; }
            PickerKey::Backspace => {self.query.pop();self.highlight = 0;}
            PickerKey::Remove => {self.query.clear();self.highlight = 0;}
            _ => {}
        }
        KeyOutcome::Handled
    }
}

impl PickerView {
    pub(super) fn commands_card(&self, s: &Commands, window: &Window, cx: &mut Context<Self>) -> gpui::AnyElement {
        let theme = &self.theme;
        let sheet = popover_surface(theme.menu_sheet.clone(), Some(20.));
        let color = theme.menu.text;
        let muted = theme.muted;
        let font = theme.font;
        let rows = s.rows();
        let mut body = div().flex().flex_col().size_full().p(px(7.)).relative();
        if !s.slash {
            let query = if s.query.is_empty(){t("composer.commands.search").to_string()} else {s.query.clone()};
            body = body.child(text(font, 15., 36., 400., if s.query.is_empty(){muted} else {color}).px(px(12.)).h(px(36.)).flex_none().truncate().child(query));
        }
        let mut list = div().id("command-list")
            .on_scroll_wheel(cx.listener(|this, _, _, cx| {
                this.keyboard_focus = false;
                cx.notify();
            }))
            .flex_1().min_h(px(0.)).overflow_y_scroll().track_scroll(&self.scroll).flex().flex_col();
        if rows.is_empty(){
            list = list.child(text(font, 14., 35., 400., muted).px(px(12.)).child(if s.loading{"…"} else {t("composer.commands.empty")}));
        }
        for (i, row) in rows.iter().enumerate(){
            let mut item = div().flex_none().flex().flex_col();
            if let Some(h) = &row.heading {item = item.child(text(font, 12., 24., 500., muted).px(px(12.)).h(px(24.)).child(h.clone()));}
            let mut line = div().id(("command", i)).flex().items_center().h(px(35.)).px(px(12.)).gap(px(10.)).rounded(px(13.)).overflow_hidden().cursor_pointer()
                .when(i == s.highlight, |d| d.bg(theme.menu.hover))
                .on_hover(cx.listener(move |this, over: &bool, _, cx| if *over {this.hover_row(i, cx)}))
                .on_click(cx.listener(move |this, _, _, cx| if let PickerState::Commands(s) = &this.state {this.emit(s.choose(i).map(PickerCommit::Command), cx)}));
            let (symbol, name) = if let Some(c) = row.command {
                let image = if c.id == "compact" {
                    super::super::render::ring(color.opacity(0.2), color,(s.context.ratio/100.) as f32).into_any_element()
                } else {
                    let symbol = c.mode.map(glyph).unwrap_or(if c.kind == SlashCommandKind::Skill{"code"} else {"list"});
                    icon(symbol).size(px(16.)).color(color).into_any_element()
                };
                (image, title(c).to_string())
            } else {(icon("filePlus").size(px(16.)).color(color).into_any_element(), t("composer.commands.attach").to_string())};
            line = line.child(div().flex_none().size(px(16.)).child(symbol)).child(text(font, 15., 20., 500., color).max_w(gpui::relative(0.6)).flex_none().truncate().child(name));
            if let Some(c) = row.command {
                line = line.child(text(font, 15., 20., 400., muted).flex_1().min_w_0().truncate().child(hint(c, &s.context)));
                if let Some(mode) = c.mode {
                    if !s.slash && c.native == Some(true) {line = line.child(text(font, 11., 17., 400., muted).child(t("composer.commands.native")));}
                    if s.modes.contains(&mode){line = line.child(icon("check").size(px(16.)).color(color));}
                }
            }
            list = list.child(item.child(line));
        }
        body = body.child(list);
        let full = s.height() - 14. - if s.slash { 0. } else { 36. };
        let pad = crate::popover::CARD_PAD;
        let card = f32::from(window.viewport_size().height) - pad[1] - pad[3];
        let height = (full - (s.height() - card).max(0.)).max(1.);
        let top = (-f32::from(self.scroll.offset().y)).clamp(0., (full - height).max(0.));
        if full > height + 1. {
            let thumb = (height * height / full).max(10.).min(height);
            if top + height < full - 1. {
                let bg = sheet.fill.solid();
                body = body.child(div().absolute().bottom(px(7.)).left(px(7.)).right(px(12.)).h(px(36.)).bg(linear_gradient(180., linear_color_stop(bg.opacity(0.), 0.), linear_color_stop(bg, 1.))));
            }
            body = body.child(div().absolute().right(px(4.)).bottom(px(7.+(height-thumb)*(1.-top/(full-height)))).w(px(4.)).h(px(thumb)).rounded(px(2.)).bg(color.opacity(0.22)));
        }
        surface(&sheet, theme.corners).size_full().child(clipped(sheet.radius).child(body)).into_any_element()
    }
}
