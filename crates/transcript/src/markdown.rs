//! Markdown being streamed, split into blocks that can be parsed on their own:
//! `streamingBlocks` (packages/client/src/streaming-markdown.ts). Blocks end at blank lines
//! outside fences, never inside a list or a quote; a fence at the margin is a block of its own,
//! and while it has not closed its code so far is `open_fence`. Appending text only ever
//! changes the last block (or the last two, when a list marker joins the paragraph before it),
//! so a native view parses the settled blocks once and only the tail again.
use crate::js;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamingBlock {
    pub text: String,
    /// The code written so far when the block is a fence that has not closed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub open_fence: Option<String>,
}

/// `/^ {0,3}(`{3,}|~{3,})/`: the fence's run of backticks or tildes.
fn fence(line: &str) -> Option<&str> {
    let indent = line.len() - line.trim_start_matches(' ').len();
    if indent > 3 {
        return None;
    }
    let rest = &line[indent..];
    let mark = rest.chars().next().filter(|c| *c == '`' || *c == '~')?;
    let run = rest.len() - rest.trim_start_matches(mark).len();
    (run >= 3).then(|| &rest[..run])
}

/// `/^(\s|[-*+]\s|\d{1,9}[.)]\s|>)/`: lines that continue the structure before a blank line:
/// lists, quotes, indentation.
fn continues(line: &str) -> bool {
    let mut chars = line.chars();
    let Some(first) = chars.next() else { return false };
    if js::is_space(first) || first == '>' {
        return true;
    }
    if matches!(first, '-' | '*' | '+') {
        return chars.next().is_some_and(js::is_space);
    }
    let digits = line.bytes().take_while(u8::is_ascii_digit).count();
    if (1..=9).contains(&digits) {
        let mut after = line[digits..].chars();
        return after.next().is_some_and(|c| c == '.' || c == ')') && after.next().is_some_and(js::is_space);
    }
    false
}

struct Open {
    marker: String,
    own: bool,
}

pub fn streaming_blocks(text: &str) -> Vec<StreamingBlock> {
    let mut blocks = Vec::new();
    let mut current: Vec<&str> = Vec::new();
    let mut open: Option<Open> = None;
    let mut blank = false;
    let flush = |blocks: &mut Vec<StreamingBlock>, current: &mut Vec<&str>| {
        if current.iter().any(|line| !js::blank(line)) {
            blocks.push(StreamingBlock { text: current.join("\n"), open_fence: None });
        }
        current.clear();
    };
    for line in text.split('\n') {
        let mark = fence(line);
        if let Some(o) = &open {
            current.push(line);
            if let Some(mark) = mark {
                // The fence's own run, nothing after it but whitespace.
                let closes = mark.as_bytes()[0] == o.marker.as_bytes()[0] && mark.len() >= o.marker.len() && js::blank(&js::trim(line)[mark.len()..]);
                if closes {
                    open = None;
                }
            }
            continue;
        }
        if js::blank(line) {
            blank = true;
            current.push(line);
            continue;
        }
        if blank && !continues(line) {
            flush(&mut blocks, &mut current);
        }
        blank = false;
        if let Some(mark) = mark {
            // A fence at the margin is a block of its own: its growth never reparses the prose
            // above. An indented one belongs to its list.
            let own = !line.starts_with(js::is_space);
            if own {
                flush(&mut blocks, &mut current);
            }
            open = Some(Open { marker: mark.to_owned(), own });
        }
        current.push(line);
    }
    if open.is_some_and(|o| o.own) && !current.is_empty() {
        blocks.push(StreamingBlock { text: current.join("\n"), open_fence: Some(current[1..].join("\n")) });
        return blocks;
    }
    flush(&mut blocks, &mut current);
    blocks
}
