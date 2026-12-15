//! Artefatti v3: an artifact attached to a message as a pointer (artifactReferenceSchema,
//! packages/contracts/src/artifact-references.ts). A Spazio page, a canvas (whole, or one of its
//! boards), a widget a chat showed, or a media file a chat keeps: what names it and a title for
//! its chip, never its contents. The same object from the draft's chip to the sent message,
//! through the queue, an edit and the Stash; duplicates and the limit compare `key`, never the
//! title. Attached only on a composer of a chat of this Computer: the door and the core refuse
//! `artifacts` from another Computer's page.
//!
//! Read as the contracts read it: a field a newer window adds is dropped, not refused; a list
//! that holds one this build cannot read costs only that one (`read_artifacts`).
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

/// The most artifacts one message attaches (`MAX_ARTIFACT_ATTACHMENTS`).
pub const MAX_ARTIFACT_ATTACHMENTS: usize = 12;
/// The drag's type: one JSON reference (`ARTIFACT_DRAG_MIME`).
pub const ARTIFACT_DRAG_MIME: &str = "application/x-cadrega-artifact";
/// The longest reference a drag carries as text: a few ids and a title, never content.
pub const ARTIFACT_DRAG_MAX: usize = 16_384;
/// The longest title, in UTF-16 units as zod counts (`TITLE`).
const TITLE: usize = 500;
/// The widest a widget's still is made (`WIDGET_STILL_MAX_WIDTH`): a reference wider is refused.
pub const WIDGET_STILL_MAX_WIDTH: f64 = 4096.;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum ArtifactRef {
    Page(PageRef),
    Canvas(CanvasRef),
    Widget(WidgetRef),
    Media(MediaRef),
}

/// A Spazio page.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageRef {
    pub id: String,
    pub title: String,
    /// The project it belongs to, by folder.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
    /// The colour name that tones its card.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

/// A canvas, whole or one board of it (`page_id` and `board_id`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasRef {
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pages: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub boards: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub board_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub board_title: Option<String>,
}

/// A widget a chat showed: the chat and the item, and its page's sha256 (never its HTML).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WidgetRef {
    pub conversation_id: String,
    pub item_id: String,
    pub title: String,
    pub sha256: String,
    /// "widget" (show_widget) or "board" (canvas_show).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visual_kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artifact_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub board: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<f64>,
}

/// A media file a chat keeps: its attachment's id (never a copy of its bytes).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaRef {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conversation_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mime_type: Option<String>,
}

/// UTF-16 units, as JavaScript's `length` and zod's `max` count them.
fn units(s: &str) -> usize {
    s.encode_utf16().count()
}

fn at_most(s: &str, n: usize) -> bool {
    units(s) <= n
}

fn optional(s: &Option<String>, n: usize) -> bool {
    s.as_deref().is_none_or(|s| at_most(s, n))
}

/// zod's `uuid()` (v4): RFC 9562's shape with its version and variant, or the nil and max UUIDs.
fn uuid(s: &str) -> bool {
    if s == "00000000-0000-0000-0000-000000000000" || s == "ffffffff-ffff-ffff-ffff-ffffffffffff" {
        return true;
    }
    let b = s.as_bytes();
    let hex = |range: std::ops::Range<usize>| b[range].iter().all(u8::is_ascii_hexdigit);
    b.len() == 36
        && [8, 13, 18, 23].iter().all(|&i| b[i] == b'-')
        && hex(0..8)
        && hex(9..13)
        && (b'1'..=b'8').contains(&b[14])
        && hex(15..18)
        && matches!(b[19], b'8' | b'9' | b'a' | b'b' | b'A' | b'B')
        && hex(20..23)
        && hex(24..36)
}

/// A Spazio page's id: 1 to 64 of letters, digits, `_` and `-`.
fn page_id(s: &str) -> bool {
    (1..=64).contains(&s.len()) && s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
}

fn sha256(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f'))
}

impl ArtifactRef {
    /// Whether it is one `artifactReferenceSchema` takes: every field within its bounds.
    pub fn valid(&self) -> bool {
        match self {
            ArtifactRef::Page(p) => page_id(&p.id) && at_most(&p.title, TITLE) && optional(&p.project, 4096) && optional(&p.color, 40),
            ArtifactRef::Canvas(c) => {
                uuid(&c.id) && at_most(&c.title, TITLE) && optional(&c.page_id, 120) && optional(&c.board_id, 120) && optional(&c.board_title, TITLE)
            }
            ArtifactRef::Widget(w) => {
                at_most(&w.conversation_id, 128)
                    && at_most(&w.item_id, 128)
                    && at_most(&w.title, TITLE)
                    && sha256(&w.sha256)
                    && w.visual_kind.as_deref().is_none_or(|k| k == "widget" || k == "board")
                    && w.artifact_id.as_deref().is_none_or(uuid)
                    && optional(&w.board, 120)
                    && optional(&w.run_id, 128)
                    && w.width.is_none_or(|x| x.is_finite() && x > 0. && x <= WIDGET_STILL_MAX_WIDTH)
            }
            ArtifactRef::Media(m) => (1..=128).contains(&units(&m.id)) && at_most(&m.name, TITLE) && optional(&m.conversation_id, 128) && optional(&m.mime_type, 200),
        }
    }

    /// A reference as a value carries it, if it is a valid one.
    pub fn read(value: &Value) -> Option<ArtifactRef> {
        serde_json::from_value::<ArtifactRef>(value.clone()).ok().filter(ArtifactRef::valid)
    }

    /// A reference as a drag carries it (one JSON object, at most `ARTIFACT_DRAG_MAX`), if valid.
    /// A title cut in an emoji (`JSON.stringify` writes its lone half as `\ud83d`, which serde_json
    /// refuses) reads with U+FFFD in its place, one UTF-16 unit for one (`mend_surrogates`).
    pub fn parse(raw: &str) -> Option<ArtifactRef> {
        if raw.is_empty() || raw.len() > ARTIFACT_DRAG_MAX {
            return None;
        }
        serde_json::from_str::<ArtifactRef>(&crate::push::mend_surrogates(raw)).ok().filter(ArtifactRef::valid)
    }

    /// Its identity (`artifactReferenceKey`), as duplicates and removal compare it.
    pub fn key(&self) -> String {
        match self {
            ArtifactRef::Page(p) => format!("page:{}", p.id),
            ArtifactRef::Canvas(c) => match &c.board_id {
                Some(board) if !board.is_empty() => format!("canvas:{}:{}:{}", c.id, c.page_id.as_deref().unwrap_or(""), board),
                _ => format!("canvas:{}", c.id),
            },
            ArtifactRef::Widget(w) => format!("widget:{}:{}", w.conversation_id, w.item_id),
            ArtifactRef::Media(m) => format!("media:{}", m.id),
        }
    }

    /// Its kind's name, as the contracts write it.
    pub fn kind(&self) -> &'static str {
        match self {
            ArtifactRef::Page(_) => "page",
            ArtifactRef::Canvas(_) => "canvas",
            ArtifactRef::Widget(_) => "widget",
            ArtifactRef::Media(_) => "media",
        }
    }

    /// A board of a canvas rather than the whole canvas.
    fn board(&self) -> bool {
        matches!(self, ArtifactRef::Canvas(c) if c.board_id.as_deref().is_some_and(|b| !b.is_empty()))
    }

    /// What its chip says, on one line (the renderer's `artifactTitle`): the title, a board's own
    /// before its canvas's, the file's name; each kind's word when there is none.
    pub fn label(&self) -> String {
        let named = |s: &str, otherwise: &str| {
            let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
            if s.is_empty() { otherwise.to_string() } else { s }
        };
        match self {
            ArtifactRef::Page(p) => named(&p.title, "Pagina senza titolo"),
            ArtifactRef::Canvas(c) if self.board() => format!("{} · {}", named(c.board_title.as_deref().unwrap_or(""), "Tavola"), named(&c.title, "Canvas")),
            ArtifactRef::Canvas(c) => named(&c.title, "Canvas"),
            ArtifactRef::Widget(w) => named(&w.title, "Widget"),
            ArtifactRef::Media(m) => named(&m.name, "Media"),
        }
    }

    /// What kind of thing it points to, in the person's words (`artifactKindLabel`).
    pub fn kind_label(&self) -> &'static str {
        match self {
            ArtifactRef::Page(_) => "Pagina",
            ArtifactRef::Canvas(_) if self.board() => "Tavola",
            ArtifactRef::Canvas(_) => "Canvas",
            ArtifactRef::Widget(w) if w.visual_kind.as_deref() == Some("board") => "Tavola",
            ArtifactRef::Widget(_) => "Widget",
            ArtifactRef::Media(_) => "Media",
        }
    }

    /// Its chip's glyph, an icon of the app's (`artifactGlyph`).
    pub fn glyph(&self) -> &'static str {
        match self {
            ArtifactRef::Page(_) => "codexPage",
            ArtifactRef::Canvas(_) if self.board() => "cxArtboard",
            ArtifactRef::Canvas(_) => "codexCanvas",
            ArtifactRef::Widget(_) => "codexWidget",
            ArtifactRef::Media(_) => "image",
        }
    }
}

/// Each artifact once, in order, at most `MAX_ARTIFACT_ATTACHMENTS` (`dedupeArtifactReferences`).
pub fn dedupe_artifacts(refs: impl IntoIterator<Item = ArtifactRef>) -> Vec<ArtifactRef> {
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for r in refs {
        if out.len() >= MAX_ARTIFACT_ATTACHMENTS {
            break;
        }
        if seen.insert(r.key()) {
            out.push(r);
        }
    }
    out
}

/// How many artifacts past the limit `current` and `more` together hold, each counted once by
/// its key (the renderer's `artifactsOver`): 0 when they fit in one message.
pub fn artifacts_over(current: &[ArtifactRef], more: &[ArtifactRef]) -> usize {
    let keys: std::collections::HashSet<String> = current.iter().chain(more).map(ArtifactRef::key).collect();
    keys.len().saturating_sub(MAX_ARTIFACT_ATTACHMENTS)
}

/// A list of references as a document holds it, read leniently: one that does not read is left
/// out, a duplicate keeps its first, past the limit the rest go; no list is none.
pub fn artifacts_of(raw: &Value) -> Vec<ArtifactRef> {
    dedupe_artifacts(raw.as_array().into_iter().flatten().filter_map(ArtifactRef::read))
}

/// What `artifacts.thumb` answers for a reference: the thing's natural size (its tile takes its
/// shape before any picture exists), its picture once there is one (a local file that exists
/// now, or the core's address), whether it is being made (ask again after a moment), and a whole
/// canvas's cover boards. A page has only its shape. Read leniently: what is missing is none.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ArtifactThumb {
    pub kind: String,
    pub w: f64,
    pub h: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub pending: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub stack: Vec<ThumbCard>,
    /// A media file's picture is an image the window shows (png, jpeg, gif, webp): only then does
    /// its tile open the image viewer.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub image: bool,
}

/// One of a whole canvas's cover boards in its thumb.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ThumbCard {
    pub w: f64,
    pub h: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

impl ArtifactThumb {
    /// Its natural size, if the core said a usable one.
    pub fn size(&self) -> Option<(f64, f64)> {
        (self.w.is_finite() && self.h.is_finite() && self.w > 0. && self.h > 0.).then_some((self.w, self.h))
    }
}

/// `#[serde(deserialize_with)]` for a document's `artifacts` (`artifacts_of`).
pub fn read_artifacts<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<ArtifactRef>, D::Error> {
    Ok(artifacts_of(&Value::deserialize(d)?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const CANVAS: &str = "00000000-0000-4000-8000-000000000006";
    const SHA: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    fn read(v: Value) -> Option<ArtifactRef> {
        ArtifactRef::parse(&v.to_string())
    }

    /// Every kind reads as the renderer drags it, and goes back out as it came.
    #[test]
    fn every_kind_reads_and_round_trips() {
        let page = json!({ "kind": "page", "id": "page_1", "title": "Note di lavoro", "project": "/work", "color": "blue" });
        let canvas = json!({ "kind": "canvas", "id": CANVAS, "title": "Tavole", "pages": 2, "boards": 5 });
        let board = json!({ "kind": "canvas", "id": CANVAS, "title": "Tavole", "pageId": "p1", "boardId": "hero.dc.html", "boardTitle": "Hero" });
        let widget = json!({ "kind": "widget", "conversationId": "c1", "itemId": "i1", "title": "Grafico", "sha256": SHA, "visualKind": "board", "artifactId": CANVAS, "board": "b", "runId": "r", "width": 640.5 });
        let media = json!({ "kind": "media", "id": "att-1", "name": "foto.png", "conversationId": "c1", "mimeType": "image/png" });
        for v in [&page, &canvas, &board, &widget, &media] {
            let r = read(v.clone()).unwrap_or_else(|| panic!("{v}"));
            assert_eq!(&serde_json::to_value(&r).unwrap(), v);
        }
        // The chip's words, kind and glyph, as the renderer's (artifactReferences.ts).
        let words = |v: &Value| read(v.clone()).map(|r| (r.label(), r.kind_label(), r.glyph())).unwrap();
        assert_eq!(words(&board), ("Hero · Tavole".into(), "Tavola", "cxArtboard"));
        assert_eq!(words(&canvas), ("Tavole".into(), "Canvas", "codexCanvas"));
        assert_eq!(words(&page), ("Note di lavoro".into(), "Pagina", "codexPage"));
        assert_eq!(words(&widget), ("Grafico".into(), "Tavola", "codexWidget"));
        assert_eq!(words(&media), ("foto.png".into(), "Media", "image"));
        let unnamed = json!({ "kind": "canvas", "id": CANVAS, "title": "", "pageId": "p1", "boardId": "b7" });
        assert_eq!(read(unnamed).unwrap().label(), "Tavola · Canvas");
        assert_eq!(read(json!({ "kind": "page", "id": "p", "title": "  " })).unwrap().label(), "Pagina senza titolo");
        // A field a newer window adds is dropped, as zod drops it.
        let newer = read(json!({ "kind": "page", "id": "p", "title": "T", "cover": "x" })).unwrap();
        assert_eq!(serde_json::to_value(newer).unwrap(), json!({ "kind": "page", "id": "p", "title": "T" }));
    }

    /// What the schema refuses is no reference: a kind it does not know, a field missing, an id
    /// out of shape, a title too long, broken JSON, a payload past the drag's limit.
    #[test]
    fn what_the_schema_refuses_does_not_read() {
        for v in [
            json!({ "kind": "folder", "id": "x", "title": "T" }),
            json!({ "id": "x", "title": "T" }),
            json!({ "kind": "page", "title": "T" }),
            json!({ "kind": "page", "id": "a b", "title": "T" }),
            json!({ "kind": "page", "id": "p".repeat(65), "title": "T" }),
            json!({ "kind": "page", "id": "p", "title": "x".repeat(501) }),
            json!({ "kind": "page", "id": "p", "title": "😀".repeat(251) }),
            json!({ "kind": "canvas", "id": "not-a-uuid", "title": "T" }),
            json!({ "kind": "canvas", "id": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "title": "T" }),
            json!({ "kind": "widget", "conversationId": "c", "itemId": "i", "title": "T", "sha256": "ABC" }),
            json!({ "kind": "widget", "conversationId": "c", "itemId": "i", "title": "T", "sha256": SHA, "visualKind": "page" }),
            json!({ "kind": "widget", "conversationId": "c", "itemId": "i", "title": "T", "sha256": SHA, "width": 0 }),
            json!({ "kind": "widget", "conversationId": "c", "itemId": "i", "title": "T", "sha256": SHA, "width": 4096.5 }),
            json!({ "kind": "media", "id": "", "name": "a.png" }),
            json!({ "kind": "media", "id": "m", "name": "a.png", "mimeType": "x".repeat(201) }),
            json!("page"),
            json!(null),
        ] {
            assert!(read(v.clone()).is_none(), "{v}");
        }
        assert!(ArtifactRef::parse("{\"kind\":\"page\",").is_none());
        assert!(ArtifactRef::parse("").is_none());
        let long = json!({ "kind": "page", "id": "p", "title": "T", "pad": "x".repeat(ARTIFACT_DRAG_MAX) }).to_string();
        assert!(ArtifactRef::parse(&long).is_none());
        // A title cut in an emoji, as JSON.stringify writes it: read, its half as U+FFFD.
        let cut = format!(r#"{{"kind":"page","id":"p","title":"{}\ud83d"}}"#, "x".repeat(TITLE - 1));
        let mended = ArtifactRef::parse(&cut).expect("a half emoji costs only itself");
        assert_eq!(mended.label(), format!("{}\u{fffd}", "x".repeat(TITLE - 1)));
        assert!(ArtifactRef::parse(r#"{"kind":"page","id":"p","title":"ok \ud83d\ude80"}"#).is_some_and(|r| r.label() == "ok 🚀"));
        // The widest still the core makes is a width still taken.
        assert!(read(json!({ "kind": "widget", "conversationId": "c", "itemId": "i", "title": "T", "sha256": SHA, "width": 4096 })).is_some());
        // The nil and max UUIDs are zod's too.
        assert!(read(json!({ "kind": "canvas", "id": "00000000-0000-0000-0000-000000000000", "title": "T" })).is_some());
        assert!(read(json!({ "kind": "canvas", "id": "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA", "title": "T" })).is_some());
    }

    /// The key is `artifactReferenceKey`'s: a board is its own artifact, the whole canvas another,
    /// a widget its chat's item, whatever the title says.
    #[test]
    fn the_key_is_the_contracts_and_dedupe_keeps_twelve() {
        let r = |v: Value| read(v).unwrap();
        assert_eq!(r(json!({ "kind": "page", "id": "p1", "title": "A" })).key(), "page:p1");
        assert_eq!(r(json!({ "kind": "canvas", "id": CANVAS, "title": "A" })).key(), format!("canvas:{CANVAS}"));
        assert_eq!(r(json!({ "kind": "canvas", "id": CANVAS, "title": "A", "boardId": "b" })).key(), format!("canvas:{CANVAS}::b"));
        assert_eq!(r(json!({ "kind": "canvas", "id": CANVAS, "title": "A", "pageId": "p", "boardId": "b" })).key(), format!("canvas:{CANVAS}:p:b"));
        assert_eq!(r(json!({ "kind": "widget", "conversationId": "c", "itemId": "i", "title": "A", "sha256": SHA })).key(), "widget:c:i");
        assert_eq!(r(json!({ "kind": "media", "id": "m", "name": "A" })).key(), "media:m");
        let same = [r(json!({ "kind": "page", "id": "p1", "title": "A" })), r(json!({ "kind": "page", "id": "p1", "title": "B" }))];
        assert_eq!(dedupe_artifacts(same.clone()), [same[0].clone()]);
        let many = (0..20).map(|i| r(json!({ "kind": "page", "id": format!("p{i}"), "title": "T" })));
        let kept = dedupe_artifacts(many);
        assert_eq!(kept.len(), MAX_ARTIFACT_ATTACHMENTS);
        assert_eq!(kept.last().unwrap().key(), "page:p11");
    }

    /// `artifacts.thumb`'s answer, as the core writes it: every field read, the missing ones none.
    #[test]
    fn a_thumb_reads_whole_or_in_part() {
        let whole: ArtifactThumb = serde_json::from_value(json!({ "kind": "canvas", "w": 1440, "h": 900, "path": "/tmp/a.png", "pending": true, "stack": [{ "w": 800, "h": 600, "path": "/tmp/b.png" }, { "w": 10, "h": 20, "url": "/canvas/x/previews/y.png" }], "later": 1 })).unwrap();
        assert_eq!((whole.kind.as_str(), whole.size(), whole.pending, whole.stack.len()), ("canvas", Some((1440., 900.)), true, 2));
        assert_eq!(whole.stack[1].url.as_deref(), Some("/canvas/x/previews/y.png"));
        let photo: ArtifactThumb = serde_json::from_value(json!({ "kind": "media", "w": 512, "h": 512, "url": "/attachments/a", "path": "/d/a", "image": true })).unwrap();
        assert!(photo.image && !whole.image);
        let page: ArtifactThumb = serde_json::from_value(json!({ "kind": "page", "w": 0, "h": 0 })).unwrap();
        assert_eq!((page.size(), page.path, page.pending), (None, None, false));
        assert_eq!(serde_json::from_value::<ArtifactThumb>(json!({})).unwrap(), ArtifactThumb::default());
    }

    /// The tiles' pins (`artifacts.pin`, `artifacts.pins`) are the web gallery's: their push reads
    /// here as one this crate does not know, whole, and costs the stream nothing.
    #[test]
    fn the_pins_push_reads_as_another_push() {
        let push = crate::Push::from_json(&json!({ "type": "artifacts", "kind": "pins", "pins": [{ "kind": "page", "id": "p1", "title": "A" }] }).to_string());
        let crate::Push::Other { kind, value } = push else { panic!("{push:?}") };
        assert_eq!((kind.as_str(), value["pins"][0]["id"].as_str()), ("artifacts", Some("p1")));
    }

    /// A document's list costs only the references that do not read.
    #[test]
    fn a_list_reads_leniently() {
        let list = json!([{ "kind": "page", "id": "p1", "title": "A" }, { "kind": "nope" }, 7, { "kind": "page", "id": "p1", "title": "again" }, { "kind": "media", "id": "m", "name": "n" }]);
        assert_eq!(artifacts_of(&list).iter().map(ArtifactRef::key).collect::<Vec<_>>(), ["page:p1", "media:m"]);
        assert!(artifacts_of(&json!(null)).is_empty() && artifacts_of(&json!({ "a": 1 })).is_empty());
    }
}
