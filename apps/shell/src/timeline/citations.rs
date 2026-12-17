//! Supporting sources in assistant prose, as in replyCitations.ts. Keep the
//! link's text, URL and position intact, including formatting within its label.
use super::links::{Destination, destination};
use super::markdown::{Block, Inline};

pub const ICON: &str = "citationQuote";
pub const PAD: f32 = 9.;

fn title(text: &str) -> Option<&str> {
    let (prefix, rest) = text.split_once(':').unwrap_or((text, ""));
    matches!(prefix.trim().to_ascii_lowercase().as_str(), "source" | "fonte").then(|| rest.trim())
}

fn cue(before: &str) -> bool {
    let Some(prefix) = before.trim_end().strip_suffix(':') else { return false };
    let word = prefix.trim_end().rsplit(|c: char| c.is_whitespace() || "(—–-".contains(c)).next().unwrap_or("");
    matches!(word.to_ascii_lowercase().as_str(), "fonte" | "fonti" | "source" | "sources" | "reference" | "references" | "riferimenti")
}

pub fn heading(text: &str) -> bool {
    text.len() < 32 && matches!(text.trim().trim_end_matches(':').trim_end().to_ascii_lowercase().as_str(),
        "fonti" | "sources" | "references" | "riferimenti" | "bibliografia")
}

/// Show the host from the validated address first, even for a misleading label.
pub fn tip(href: &str, description: Option<&str>) -> Option<String> {
    let url = url::Url::parse(href).ok()?;
    let host = &url[url::Position::BeforeHost..url::Position::AfterPort];
    let detail = description.map(|text| title(text).unwrap_or(text).trim()).unwrap_or("");
    Some(if detail.is_empty() { host.into() } else { format!("{host} · {detail}") })
}

fn mark(line: &mut Inline, sources: bool) {
    super::links::prepare_files(line);
    if line.links.is_empty() { return; }
    let (mut i, mut offset, mut plain_start) = (0, 0, 0);
    let mut series = false;
    // End of previous short source, group id, count. The gap stays selectable.
    let mut previous: Option<(usize, u16, usize)> = None;
    while i < line.runs.len() {
        let run = &line.runs[i];
        let Some(id) = run.mark.link else {
            offset += run.len;
            if run.mark.code.is_some() {
                plain_start = offset;
                series = false;
            }
            i += 1;
            continue;
        };
        let (first, start) = (i, offset);
        while i < line.runs.len() && line.runs[i].mark.link == Some(id) {
            offset += line.runs[i].len;
            i += 1;
        }
        let before = &line.text[plain_start..start];
        plain_start = offset;
        series = cue(before) || (series && !before.is_empty() && before.chars().all(|c| c.is_whitespace() || ",;·".contains(c)));
        let Some(link) = line.links.get(id as usize) else { continue };
        let label = line.text[start..offset].trim();
        if label.is_empty() || line.images.iter().any(|e| e.range.start < offset && e.range.end > start)
            || !(sources || link.title.as_deref().and_then(title).is_some() || title(label).is_some()
                || label.get(..6).is_some_and(|s| s.eq_ignore_ascii_case("fonte "))
                || series)
            || !matches!(destination(&link.href), Some(Destination::Web(_)))
        {
            series = false;
            continue;
        }
        let short = label.chars().count() <= 8;
        let (group, count) = if let Some((end, group, n)) = previous
            && short && n < 3 && &line.text[end..start] == " "
        {
            line.runs[first - 1].mark.citation = Some(group);
            (group, n + 1)
        } else {
            (id, 1)
        };
        for run in &mut line.runs[first..i] {
            run.mark.citation = Some(group);
        }
        previous = short.then_some((offset, group, count));
    }
}

pub fn prepare(blocks: &mut [Block], sources: bool) {
    let mut follows_heading = false;
    for block in blocks {
        let list = sources || follows_heading;
        follows_heading = false;
        match block {
            Block::Paragraph(line) | Block::Plain(line) | Block::Heading(_, line) => {
                follows_heading = heading(&line.text);
                mark(line, sources);
            }
            Block::List(items) => {
                for item in &mut items.items { prepare(&mut item.blocks, list); }
            }
            Block::Quote(children) => prepare(children, sources),
            Block::Footnotes(notes) => {
                for note in notes { prepare(&mut note.blocks, sources); }
            }
            Block::Table(table) => {
                for cell in table.head.iter_mut().chain(table.rows.iter_mut().flatten()) { mark(cell, sources); }
            }
            Block::Picture { .. } | Block::Code { .. } | Block::Rule => {}
        }
    }
}
