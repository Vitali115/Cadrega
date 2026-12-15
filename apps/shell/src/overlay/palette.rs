//! ⌘K, natively: the rows of SearchPalette.tsx with searchItems.ts (the chats, newest first,
//! then the actions and the settings), its filtering and its keys, and where each row lies.
//!
//! All of it is plain data: what the sheet draws (view.rs) and what a chosen row does
//! (`Run`, done by the window in mod.rs) are read from here, and the tests read it too.
use cadrega_core_client::Conversation;
use std::ops::Range;

/// The four kinds of row, and the filters over them (`FILTERS`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Category {
    Agents,
    Files,
    Actions,
    Settings,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Filter {
    All,
    Only(Category),
}

pub(crate) const FILTERS: [Filter; 5] =
    [Filter::All, Filter::Only(Category::Agents), Filter::Only(Category::Files), Filter::Only(Category::Actions), Filter::Only(Category::Settings)];

impl Filter {
    pub(crate) fn label(self) -> &'static str {
        match self {
            Filter::All => cadrega_i18n::t("shell.palette.all"),
            Filter::Only(Category::Agents) => cadrega_i18n::t("shell.palette.agents"),
            Filter::Only(Category::Files) => cadrega_i18n::t("shell.palette.files"),
            Filter::Only(Category::Actions) => cadrega_i18n::t("shell.palette.actions"),
            Filter::Only(Category::Settings) => cadrega_i18n::t("shell.palette.settings"),
        }
    }
    fn takes(self, category: Category) -> bool {
        match self {
            Filter::All => true,
            Filter::Only(only) => only == category,
        }
    }
}

impl Category {
    /// The heading its rows sit under: idle, and while searching (`SECTION_LABELS`).
    fn section(self, searching: bool) -> &'static str {
        match (self, searching) {
            (Category::Agents, false) => cadrega_i18n::t("shell.palette.recentAgents"),
            (Category::Agents, true) => cadrega_i18n::t("shell.palette.agents"),
            (Category::Files, false) => cadrega_i18n::t("shell.palette.recentFiles"),
            (Category::Files, true) => cadrega_i18n::t("shell.palette.files"),
            (Category::Actions, _) => cadrega_i18n::t("shell.palette.agent"),
            (Category::Settings, _) => cadrega_i18n::t("shell.palette.settings"),
        }
    }
}

/// What a chosen row does, done by the window (mod.rs `Shell::run_palette`): each is what
/// OverlaySurface.tsx's `SearchLayer` asks of the shell for the same row.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Run {
    /// A chat of this Mac in front.
    Chat(String),
    NewChat,
    Imagine,
    /// Artefatti in the new chat's place (Artefatti v3).
    Artifacts,
    NewRecent,
    OpenFolder,
    /// The tool's tab in front in the panel of the chat in front (`workspace.showTool`).
    ShowTool(&'static str),
    /// A new tab of the tool (`workspace.openTool`).
    OpenTool(&'static str),
    ToggleActivity,
    ToggleSidebar,
    ToggleWorkspace,
    Settings(&'static str),
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Item {
    pub id: String,
    pub category: Category,
    /// The renderer's icon by name; a chat has its dot instead.
    pub icon: &'static str,
    pub label: String,
    /// A chat's project or «Bot»; a setting's line.
    pub project: Option<String>,
    pub time: Option<String>,
    pub shortcut: &'static [&'static str],
    pub keywords: String,
    pub run: Run,
}

fn action(id: &str, icon: &'static str, label: &str, shortcut: &'static [&'static str], keywords: &str, run: Run) -> Item {
    Item { id: id.into(), category: Category::Actions, icon, label: label.into(), project: None, time: None, shortcut, keywords: keywords.into(), run }
}

fn setting(id: &str, icon: &'static str, label: &str, project: &str, keywords: &str, section: &'static str) -> Item {
    Item {
        id: id.into(),
        category: Category::Settings,
        icon,
        label: label.into(),
        project: Some(project.into()),
        time: None,
        shortcut: &[],
        keywords: keywords.into(),
        run: Run::Settings(section),
    }
}

/// The palette's rows (`searchItems`). `media`: Immagini is on; `now` in ms since the epoch.
///
/// «Show/Hide the Pill» is not among them: the pill is a window of the desktop helper's, shown
/// and hidden through its page bridge (`cadregaDesktop.pill`), which the shell has no word for.
pub(crate) fn items(conversations: &[Conversation], media: bool, now: f64) -> Vec<Item> {
    // A chat an agent started is reached from the chat that started it, unless the person put
    // it in the sidebar.
    let mut chats: Vec<&Conversation> =
        conversations.iter().filter(|c| c.bot_deleted_at.unwrap_or(0.) == 0. && c.orchestra.as_ref().is_none_or(|o| o.shown)).collect();
    chats.sort_by(|a, b| b.updated_at.total_cmp(&a.updated_at));
    let mut out: Vec<Item> = chats
        .into_iter()
        .map(|c| Item {
            id: format!("agent:{}", c.id),
            category: Category::Agents,
            icon: "",
            label: c.title.clone(),
            project: Some(if c.bot.is_some() { "Bot".into() } else { cadrega_sidebar::basename(&c.cwd).to_string() }),
            time: Some(cadrega_sidebar::relative_time(c.updated_at, now)),
            shortcut: &[],
            keywords: c.cwd.clone(),
            run: Run::Chat(c.id.clone()),
        })
        .collect();
    out.push(action("new-chat", "plus", cadrega_i18n::t("shell.palette.newChat"), &["⌘", "N"], "new agent nuovo", Run::NewChat));
    if media {
        out.push(action("open-imagine", "image", cadrega_i18n::t("shell.palette.openImages"), &["⌘", "I"], "immagini immagine foto video genera grok imagine image picture", Run::Imagine));
    }
    out.push(action("open-artifacts", "sidebar/artifacts", cadrega_i18n::t("shell.palette.openArtifacts"), &crate::sidebar::ARTIFACTS_KEYS, "artefatti artifacts tavole pagine widget media galleria", Run::Artifacts));
    out.extend([
        action("new-chat-without-project", "plus", cadrega_i18n::t("shell.palette.newProjectlessChat"), &["⌥", "⌘", "N"], "recents recenti senza progetto chat sandbox", Run::NewRecent),
        action("open-folder", "folder", cadrega_i18n::t("shell.palette.openFolder"), &[], "project directory cartella progetto", Run::OpenFolder),
        action("open-canvas", "codexCanvas", cadrega_i18n::t("shell.palette.openCanvas"), &[], "canvas draw disegno workspace", Run::ShowTool("canvas")),
        action("open-terminal", "codexTerminal", cadrega_i18n::t("shell.palette.openTerminal"), &[], "shell console terminal", Run::ShowTool("terminal")),
        action("toggle-activity", "activity", cadrega_i18n::t("shell.palette.activityPanel"), &[], "processi background subagenti ramo modifiche activity summary", Run::ToggleActivity),
        action("new-canvas", "codexCanvas", cadrega_i18n::t("shell.palette.newCanvas"), &[], "canvas draw disegno tab", Run::OpenTool("canvas")),
        action("toggle-sidebar", "sidebar", cadrega_i18n::t("shell.palette.toggleSidebar"), &["⌘", "B"], "navigation barra laterale", Run::ToggleSidebar),
        action("toggle-workspace", "panel", cadrega_i18n::t("shell.palette.toggleWorkspacePanel"), &[], "tools tabs pannello", Run::ToggleWorkspace),
        setting("connect-settings", "layers", "Connect", cadrega_i18n::t("shell.palette.servicesYourAgentsCanReach"), "wallet mcp services connect connettori accessi servizi", "connect"),
        setting("appearance", "stAppearance", cadrega_i18n::t("shell.palette.appearance"), cadrega_i18n::t("shell.palette.themeAndBlur"), "appearance aspetto theme light dark blur glass trasparenza tema chiaro scuro", "appearance"),
        setting("bots-settings", "stBots", "Bots", cadrega_i18n::t("shell.palette.chatsAndBots"), "bot messaggi chat agenti scrivere impostazioni", "bots"),
        setting("orchestra-settings", "codexSideChat", "Orchestra", cadrega_i18n::t("shell.palette.chatsYourAgentsStart"), "orchestra agenti avviano chat subagenti provider limiti impostazioni", "orchestra"),
        setting(
            "notifications-settings",
            "bell",
            cadrega_i18n::t("shell.palette.notifications"),
            cadrega_i18n::t("shell.palette.whatTheCapsuleShowsAnd"),
            "notifications notifiche notifica capsula isola island notch avvisi limiti non disturbare do not disturb silenzia durata impostazioni",
            "notifications",
        ),
        setting("providers", "stProviders", cadrega_i18n::t("shell.palette.providers"), cadrega_i18n::t("shell.palette.codexAccountsOrderAndColors"), "provider account codex chatgpt login colore ordine impostazioni", "providers"),
        setting("default-models", "stModels", cadrega_i18n::t("shell.palette.defaultModels"), cadrega_i18n::t("shell.palette.models"), "model loadout effort impostazioni", "models"),
        setting("voice-settings", "stVoice", cadrega_i18n::t("shell.palette.voice"), cadrega_i18n::t("shell.palette.voiceChatAndThePill"), "voice voce pill pillola realtime lingua shortcut impostazioni", "voice"),
        setting("deleted-bots", "stTrash", cadrega_i18n::t("shell.palette.deletedBots"), cadrega_i18n::t("shell.palette.restoreABotOrA"), "deleted bots restore ripristina eliminati cestino", "deleted-bots"),
        setting("chat-history", "clock", cadrega_i18n::t("shell.palette.chatHistory"), cadrega_i18n::t("shell.palette.whatAnAgentCanRead"), "history cronologia other chats altre chat attach allega agents", "history"),
        setting("archived-chats", "cxArchive", cadrega_i18n::t("shell.palette.archivedChats"), cadrega_i18n::t("shell.palette.restoreAnArchivedChat"), "archived chats archive restore unarchive archivio archiviate ripristina", "archived-chats"),
    ]);
    out
}

/// A letter without its accent, as NFD followed by dropping the combining marks leaves it
/// (`fold`): the Latin letters of the languages the app is written in.
fn unaccent(c: char) -> char {
    match c {
        'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' | 'ā' | 'ă' | 'ą' => 'a',
        'ç' | 'ć' | 'ĉ' | 'ċ' | 'č' => 'c',
        'ď' => 'd',
        'è' | 'é' | 'ê' | 'ë' | 'ē' | 'ĕ' | 'ė' | 'ę' | 'ě' => 'e',
        'ĝ' | 'ğ' | 'ġ' | 'ģ' => 'g',
        'ĥ' => 'h',
        'ì' | 'í' | 'î' | 'ï' | 'ĩ' | 'ī' | 'ĭ' | 'į' => 'i',
        'ĵ' => 'j',
        'ķ' => 'k',
        'ĺ' | 'ļ' | 'ľ' => 'l',
        'ñ' | 'ń' | 'ņ' | 'ň' => 'n',
        'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ō' | 'ŏ' | 'ő' => 'o',
        'ŕ' | 'ŗ' | 'ř' => 'r',
        'ś' | 'ŝ' | 'ş' | 'š' => 's',
        'ţ' | 'ť' => 't',
        'ù' | 'ú' | 'û' | 'ü' | 'ũ' | 'ū' | 'ŭ' | 'ů' | 'ű' | 'ų' => 'u',
        'ŵ' => 'w',
        'ý' | 'ÿ' | 'ŷ' => 'y',
        'ź' | 'ż' | 'ž' => 'z',
        other => other,
    }
}

/// Text as the search compares it (`fold`): without accents, lower case, every run of what is
/// neither a letter nor a digit one space, none at its ends.
pub(crate) fn fold(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut gap = false;
    for c in value.chars().flat_map(char::to_lowercase) {
        // A combining mark left by text already decomposed.
        if ('\u{300}'..='\u{36f}').contains(&c) {
            continue;
        }
        let c = unaccent(c);
        if c.is_alphanumeric() {
            if gap && !out.is_empty() {
                out.push(' ');
            }
            gap = false;
            out.push(c);
        } else {
            gap = true;
        }
    }
    out
}

/// The parts of `text` a query's terms match, in order and apart, as byte ranges of it
/// (`highlight`: each term found in the label's lower case, wherever it occurs).
pub(crate) fn highlight(text: &str, query: &str) -> Vec<Range<usize>> {
    let folded = fold(query);
    let terms: Vec<&str> = folded.split(' ').filter(|t| !t.is_empty()).collect();
    if terms.is_empty() {
        return Vec::new();
    }
    // The label in lower case, each of its bytes with the character of `text` it came from.
    let mut lower = String::with_capacity(text.len());
    let mut from: Vec<Range<usize>> = Vec::with_capacity(text.len());
    for (at, c) in text.char_indices() {
        for l in c.to_lowercase() {
            lower.push(l);
            from.extend(std::iter::repeat_n(at..at + c.len_utf8(), l.len_utf8()));
        }
    }
    let mut ranges: Vec<Range<usize>> = Vec::new();
    for term in terms {
        let mut start = 0;
        while let Some(found) = lower[start..].find(term) {
            let (a, b) = (start + found, start + found + term.len());
            ranges.push(from[a].start..from[b - 1].end);
            start = b;
        }
    }
    ranges.sort_by_key(|r| r.start);
    let mut out: Vec<Range<usize>> = Vec::new();
    for range in ranges {
        if out.last().is_none_or(|last| range.start >= last.end) {
            out.push(range);
        }
    }
    out
}

/// A heading and the rows under it, as indices of the items.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Group {
    pub label: &'static str,
    pub rows: Vec<usize>,
}

/// The rows a query and a filter leave, under their headings (`groups`): every term somewhere
/// in the label, the project or the keywords; under each heading the label that is the query
/// first, then one that begins with it, then one with every term, then the rest, each kept in
/// the order it came.
pub(crate) fn groups(items: &[Item], query: &str, filter: Filter) -> Vec<Group> {
    let needle = fold(query);
    let terms: Vec<&str> = needle.split(' ').filter(|t| !t.is_empty()).collect();
    let mut sections: Vec<(&'static str, Vec<(u8, usize)>)> = Vec::new();
    for (at, item) in items.iter().enumerate() {
        if !filter.takes(item.category) {
            continue;
        }
        let title = fold(&item.label);
        let score = if needle.is_empty() {
            0
        } else {
            let haystack = fold(&[item.label.as_str(), item.project.as_deref().unwrap_or(""), item.keywords.as_str()].join(" "));
            if !terms.iter().all(|term| haystack.contains(term)) {
                continue;
            }
            if title == needle {
                0
            } else if title.starts_with(&needle) {
                1
            } else if terms.iter().all(|term| title.contains(term)) {
                2
            } else {
                3
            }
        };
        let label = item.category.section(!needle.is_empty());
        match sections.iter_mut().find(|(l, _)| *l == label) {
            Some((_, rows)) => rows.push((score, at)),
            None => sections.push((label, vec![(score, at)])),
        }
    }
    sections
        .into_iter()
        .map(|(label, mut rows)| {
            rows.sort_by_key(|(score, _)| *score);
            Group { label, rows: rows.into_iter().map(|(_, at)| at).collect() }
        })
        .collect()
}

// ── Where things lie (search-palette.css) ───────────────────────────────────────

pub(crate) const WIDTH: f32 = 794.;
pub(crate) const HEIGHT: f32 = 646.;
/// The field's band, the filters' band, the foot.
pub(crate) const FIELD: f32 = 54.;
pub(crate) const FILTERS_BAND: f32 = 56.;
pub(crate) const FOOT: f32 = 38.;
/// A heading, a row, the room between two groups, under the last row, beside the rows.
pub(crate) const LABEL: f32 = 36.;
pub(crate) const ROW: f32 = 38.5;
pub(crate) const GROUP_GAP: f32 = 15.;
pub(crate) const BOTTOM: f32 = 12.;
pub(crate) const SIDE: f32 = 10.;
/// How near the panel's edge the row in front may come (`reveal`).
const REVEAL: f32 = 3.;

/// The sheet's box in a window of this size (`.glass-search` and its media rules): centred,
/// then moved by the offsets a wide and tall enough window gives it.
pub(crate) fn sheet_rect(window: (f32, f32)) -> [f32; 4] {
    let (vw, vh) = window;
    let narrow = vw <= 540.;
    let w = if narrow { vw - 20. } else { WIDTH.min(vw - 32.) }.max(0.);
    let h = if vh <= 740. { vh - 32. } else if narrow { HEIGHT.min(vh - 32.) } else { HEIGHT.min(vh - 64.) }.max(0.);
    let dx = if vw <= 840. { 0. } else { 3.5 };
    let dy = if vh <= 740. || narrow { 0. } else { 17. };
    [((vw - w) / 2. + dx).round(), ((vh - h) / 2. + dy).round(), w, h]
}

/// One thing in the panel: a heading or a row (its index among the rows), with where it lies
/// from the panel's top, before any scroll.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Laid {
    Label { group: usize, y: f32 },
    Row { row: usize, item: usize, y: f32 },
}

/// What the palette shows now: the rows, the query and the filter, the row in front, how far
/// the rows have scrolled.
#[derive(Clone, Debug)]
pub(crate) struct Palette {
    pub items: Vec<Item>,
    pub query: String,
    pub filter: Filter,
    pub groups: Vec<Group>,
    /// The row in front, among the rows shown.
    pub active: usize,
    pub scroll: f32,
}

impl Palette {
    pub(crate) fn new(items: Vec<Item>) -> Self {
        let groups = groups(&items, "", Filter::All);
        Self { items, query: String::new(), filter: Filter::All, groups, active: 0, scroll: 0. }
    }

    /// The rows shown, in order: indices of the items.
    pub(crate) fn rows(&self) -> impl Iterator<Item = usize> + '_ {
        self.groups.iter().flat_map(|g| g.rows.iter().copied())
    }

    pub(crate) fn count(&self) -> usize {
        self.groups.iter().map(|g| g.rows.len()).sum()
    }

    /// A new query or filter: the first row in front, the rows back at their top.
    fn refilter(&mut self) {
        self.groups = groups(&self.items, &self.query, self.filter);
        self.active = 0;
        self.scroll = 0.;
    }

    pub(crate) fn set_query(&mut self, query: &str) {
        if self.query != query {
            self.query = query.to_string();
            self.refilter();
        }
    }

    pub(crate) fn set_filter(&mut self, filter: Filter) {
        if self.filter != filter {
            self.filter = filter;
            self.refilter();
        }
    }

    /// ⌥← and ⌥→, ⌃⇥ and ⌃⇧⇥: the filter before or after, round.
    pub(crate) fn move_filter(&mut self, step: isize) {
        let at = FILTERS.iter().position(|f| *f == self.filter).unwrap_or(0) as isize;
        self.set_filter(FILTERS[(at + step).rem_euclid(FILTERS.len() as isize) as usize]);
    }

    /// ↑ and ↓: the row before or after in front, round, and in sight in a panel `height` tall.
    pub(crate) fn move_active(&mut self, step: isize, height: f32) {
        let count = self.count() as isize;
        if count == 0 {
            return;
        }
        self.active = (self.active as isize + step).rem_euclid(count) as usize;
        self.reveal(height);
    }

    /// The pointer over a row: that row in front (no scroll: it is in sight).
    pub(crate) fn hover(&mut self, row: usize) -> bool {
        if row < self.count() && row != self.active {
            self.active = row;
            return true;
        }
        false
    }

    /// The item the row in front stands for.
    pub(crate) fn chosen(&self) -> Option<&Item> {
        self.rows().nth(self.active).map(|at| &self.items[at])
    }

    /// Headings and rows, each where it lies in the panel.
    pub(crate) fn laid(&self) -> Vec<Laid> {
        let mut out = Vec::new();
        let (mut y, mut row) = (0., 0);
        for (group, g) in self.groups.iter().enumerate() {
            if group > 0 {
                y += GROUP_GAP;
            }
            out.push(Laid::Label { group, y });
            y += LABEL;
            for item in &g.rows {
                out.push(Laid::Row { row, item: *item, y });
                y += ROW;
                row += 1;
            }
        }
        out
    }

    /// How tall the rows are, with the room under the last.
    pub(crate) fn content_height(&self) -> f32 {
        let groups = self.groups.len() as f32;
        if groups == 0. {
            return 0.;
        }
        groups * LABEL + (groups - 1.) * GROUP_GAP + self.count() as f32 * ROW + BOTTOM
    }

    fn max_scroll(&self, height: f32) -> f32 {
        (self.content_height() - height).max(0.)
    }

    /// Two fingers or a wheel over the rows: true if they moved.
    pub(crate) fn scroll_by(&mut self, dy: f32, height: f32) -> bool {
        let next = (self.scroll - dy).clamp(0., self.max_scroll(height));
        let moved = next != self.scroll;
        self.scroll = next;
        moved
    }

    /// The row in front brought in sight, three points from the panel's edge (`reveal`).
    fn reveal(&mut self, height: f32) {
        let Some(y) = self.laid().into_iter().find_map(|l| match l {
            Laid::Row { row, y, .. } if row == self.active => Some(y),
            _ => None,
        }) else {
            return;
        };
        if y - self.scroll < REVEAL {
            self.scroll = y - REVEAL;
        } else if y + ROW - self.scroll > height - REVEAL {
            self.scroll = y + ROW - height + REVEAL;
        }
        self.scroll = self.scroll.clamp(0., self.max_scroll(height));
    }

    /// The thumb over the rows, as (top, height) in the panel, when they do not all fit
    /// (`updateScrollbar`: never shorter than 32).
    pub(crate) fn thumb(&self, height: f32) -> Option<(f32, f32)> {
        let content = self.content_height();
        if content <= height || height <= 0. {
            return None;
        }
        let thumb = (height * height / content).max(32.);
        Some((self.scroll / (content - height) * (height - thumb), thumb))
    }
}
