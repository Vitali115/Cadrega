//! A Markdown image earns a place in an answer only with an exact binding to one
//! of the answer's attachments. Never open a path or fetch a URL while drawing.

use super::blocks::Attachment;
use super::layout::Rect;
use super::markdown::{Block, Doc, Inline};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::ops::Range;

/// The words on either side of an image keep their formatting and links.
fn words(line: &Inline, range: Range<usize>, plain: bool, out: &mut Vec<Block>) {
    let text = &line.text[range.clone()];
    let start = range.start + text.len() - text.trim_start().len();
    let end = range.start + text.trim_end().len();
    if start >= end {
        return;
    }
    let mut fragment = Inline::default();
    let mut links = HashMap::new();
    for (r, mut mark) in line.ranges() {
        let span = start.max(r.start)..end.min(r.end);
        if !span.is_empty() {
            if let Some(old) = mark.link {
                mark.link = Some(*links.entry(old).or_insert_with(|| {
                    let next = fragment.links.len() as u16;
                    fragment.links.push(line.links[old as usize].clone());
                    next
                }));
            }
            fragment.push(&line.text[span], mark);
        }
    }
    out.push(if plain { Block::Plain(fragment) } else { Block::Paragraph(fragment) });
}

pub fn bind(
    docs: &mut [Doc],
    media: &[Value],
    sizes: &HashMap<String, (f32, f32)>,
    failed: &HashSet<String>,
    last: bool,
) -> Vec<Attachment> {
    let mut pictures = Vec::new();
    for doc in docs.iter_mut() {
        bind_blocks(&mut doc.blocks, media, sizes, failed, &mut pictures);
    }
    // Providers can send an image without any surrounding text or Markdown.
    // Put these once at the end, even when the answer spans many virtual rows.
    if last && let Some(doc) = docs.last_mut() {
        let mut seen: HashSet<_> = media.iter().filter(|m| m["src"].is_string()).filter_map(|m| m["id"].as_str()).collect();
        for file in media.iter().filter(|m| standalone(m)) {
            let Some(id) = file["id"].as_str() else { continue };
            if !seen.insert(id) { continue; }
            let label = file["name"].as_str().unwrap_or_else(|| cadrega_i18n::t("shell.timeline.picture"));
            let block = picture(file, sizes, failed, &mut pictures, label, None)
                .unwrap_or_else(|| Block::Paragraph(Inline::plain(label)));
            doc.blocks.push(block);
        }
    }
    pictures
}

fn standalone(file: &Value) -> bool {
    !file["src"].is_string() && matches!(file["action"].as_str(), Some("generated" | "created"))
}

fn picture(file: &Value, sizes: &HashMap<String, (f32, f32)>, failed: &HashSet<String>, pictures: &mut Vec<Attachment>, alt: &str, href: Option<&str>) -> Option<Block> {
    let id = file["id"].as_str()?;
    if pictures.len() >= 32 || failed.contains(id) || !matches!(file["type"].as_str(), Some("image/png" | "image/jpeg" | "image/webp" | "image/gif")) {
        return None;
    }
    let (width, height) = sizes.get(id).copied().unwrap_or_else(|| {
        match (file["width"].as_u64(), file["height"].as_u64()) {
            (Some(w), Some(h)) if w > 0 && h > 0 => (w as f32, h as f32),
            _ => (320., 240.),
        }
    });
    pictures.push(Attachment {
        id: id.into(),
        rect: Rect::default(),
        picture: true,
        texts: Vec::new(),
        icon: None,
        artifact: None,
        alt: alt.trim().to_owned(),
        href: href.filter(|s| !s.is_empty()).map(str::to_owned),
    });
    Some(Block::Picture { width: width as u32, height: height as u32 })
}

fn bind_blocks(
    blocks: &mut Vec<Block>,
    media: &[Value],
    sizes: &HashMap<String, (f32, f32)>,
    failed: &HashSet<String>,
    pictures: &mut Vec<Attachment>,
) {
    for mut block in std::mem::take(blocks) {
        match &mut block {
            Block::Quote(children) => bind_blocks(children, media, sizes, failed, pictures),
            Block::List(list) => {
                for item in &mut list.items {
                    bind_blocks(&mut item.blocks, media, sizes, failed, pictures);
                }
            }
            _ => {}
        }
        let plain = matches!(block, Block::Plain(_));
        let (Block::Paragraph(line) | Block::Plain(line)) = &block else {
            blocks.push(block);
            continue;
        };
        let mut start = 0;
        for image in &line.images {
            if pictures.len() >= 32 { break; }
            let Some(file) = media.iter().find(|f| f["src"].as_str() == Some(&image.src)) else { continue };
            let alt = &line.text[image.range.clone()];
            let Some(tile) = picture(file, sizes, failed, pictures, alt, image.outer.as_deref()) else { continue };
            words(line, start..image.range.start, plain, blocks);
            blocks.push(tile);
            start = image.range.end;
        }
        if start > 0 {
            words(line, start..line.text.len(), plain, blocks);
        } else {
            blocks.push(block);
        }
    }
}

/// A viewer opens only the pictures in this answer, never other tools' input.
pub fn files(record: &cadrega_core_client::Item) -> Vec<Value> {
    if record.kind == cadrega_core_client::ItemKind::User {
        return record.attachments.clone().unwrap_or_default();
    }
    let mut seen = HashSet::new();
    record.media.iter().flatten().filter(|m| (m["src"].is_string() || standalone(m)) && seen.insert(m["id"].as_str())).cloned().collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kit::{Mode, style::StyleDoc};
    use crate::timeline::{access, layout::answer_at, markdown::parse, style::Look, text::tests::Fixed};
    use serde_json::json;

    #[test]
    fn in_place_between_words_with_viewer_and_outer_link() {
        let media = [
            json!({"src":"/project/a.png","id":"a","type":"image/png","width":1024,"height":512}),
            json!({"src":"file:///project/b.webp","id":"b","type":"image/webp","width":500,"height":1500}),
        ];
        let mut docs = [parse("**Prima** ![A *foto*](/project/a.png) poi [il sito](https://a.org).\n\n[![B](file:///project/b.webp)](https://b.org)")];
        let pictures = bind(&mut docs, &media, &HashMap::new(), &HashSet::new(), true);
        assert_eq!(pictures.len(), 2);
        assert_eq!(pictures[0].alt, "A foto");
        assert_eq!(pictures[1].href.as_deref(), Some("https://b.org"));
        let Block::Paragraph(line) = &docs[0].blocks[0] else { panic!() };
        assert_eq!(line.text, "Prima");
        assert!(line.runs[0].mark.strong);
        let Block::Paragraph(line) = &docs[0].blocks[2] else { panic!() };
        assert_eq!(line.text, "poi il sito.");
        assert_eq!(line.links[0].href, "https://a.org");
        let look = Look::new(Mode::Dark, StyleDoc::flat(), None);
        let (laid, _) = answer_at(&mut Fixed, &look, &docs, 300.);
        let places: Vec<_> = laid.boxes.iter().filter(|b| b.role == "md.picture").map(|b| b.rect).collect();
        assert_eq!(places.len(), 2);
        assert!(places[0].y > laid.texts[0].y && places[0].y + places[0].h < laid.texts[1].y);
        assert_eq!((places[0].w, places[0].h), (300., 151.));
        assert_eq!(places[1].h, 320.);
        let nodes = access::reply_nodes("p", &laid, &[], "record", &pictures);
        assert!(matches!(&nodes[1].press, Some(access::Press::Picture(item, id)) if item == "record" && id == "a"));
        assert!(matches!(&nodes[3].press, Some(access::Press::Link(href)) if href == "https://b.org"));
        assert_eq!(nodes[1].children[0].label, "A foto");
    }

    #[test]
    fn no_fetch_by_name_or_unbound_path_no_capture_inside_code() {
        let mut docs = [parse("![Web](https://a.org/a.png) ![missing](a.png)\n\n`![example](/folder/a.png)`\n\n![failed](/folder/a.png)\n\n> ![ok][x]\n\n[x]: ./real.png")];
        let media = [
            json!({"id":"read","name":"a.png","type":"image/png"}),
            json!({"id":"failed","src":"/folder/a.png","type":"image/png"}),
            json!({"id":"ok","src":"./real.png","type":"image/png"}),
        ];
        let pics = bind(&mut docs, &media, &HashMap::new(), &HashSet::from(["failed".into()]), true);
        assert_eq!(pics.len(), 1);
        assert_eq!(pics[0].id, "ok");
        let Block::Paragraph(line) = &docs[0].blocks[0] else { panic!() };
        assert_eq!(line.text, "Web missing");
        assert_eq!(line.links[0].href, "https://a.org/a.png");
        let Block::Paragraph(line) = &docs[0].blocks[2] else { panic!() };
        assert_eq!(line.text, "failed");
    }

    #[test]
    fn image_only_answers_and_generated_pictures_once_at_the_end() {
        let mut docs = [parse("")];
        let media = [
            json!({"id":"read","action":"read","type":"image/png"}),
            json!({"id":"made","action":"generated","name":"pic.png","type":"image/png"}),
            json!({"id":"made","action":"generated","type":"image/png"}),
            json!({"id":"shown","action":"generated","type":"image/png"}),
            json!({"id":"shown","action":"generated","type":"image/png","src":"pic.png"}),
        ];
        assert!(bind(&mut docs, &media, &HashMap::new(), &HashSet::new(), false).is_empty());
        let pics = bind(&mut docs, &media, &HashMap::new(), &HashSet::new(), true);
        assert_eq!(pics.len(), 1);
        assert_eq!(pics[0].alt, "pic.png");
        assert!(matches!(docs[0].blocks.as_slice(), [Block::Picture { .. }]));
    }
}
