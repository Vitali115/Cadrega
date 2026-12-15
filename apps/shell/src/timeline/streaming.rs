//! `streamingBlocks` (packages/client/src/streaming-markdown.ts), ported: Markdown being
//! written split into blocks that parse on their own, at blank lines outside fences and
//! never inside a list or a quote. Appending text only ever changes the last block, so
//! only the last block is parsed and laid out again.

#[derive(Clone, Debug, PartialEq)]
pub struct StreamingBlock {
    pub text: String,
    /// The code written so far when the block is a fence that has not closed.
    pub open_fence: Option<String>,
}

/// `^ {0,3}(`{3,}|~{3,})`: the fence's marker, if the line opens or closes one.
fn fence(line: &str) -> Option<&str> {
    let indent = line.len() - line.trim_start_matches(' ').len();
    if indent > 3 {
        return None;
    }
    let rest = &line[indent..];
    let ch = rest.chars().next()?;
    if ch != '`' && ch != '~' {
        return None;
    }
    let n = rest.len() - rest.trim_start_matches(ch).len();
    (n >= 3).then(|| &rest[..n])
}

/// `^(\s|[-*+]\s|\d{1,9}[.)]\s|>)`: a line that continues the structure before a blank line.
fn continues(line: &str) -> bool {
    let mut chars = line.chars();
    let Some(first) = chars.next() else { return false };
    if first.is_whitespace() || first == '>' {
        return true;
    }
    if matches!(first, '-' | '*' | '+') {
        return chars.next().is_some_and(char::is_whitespace);
    }
    let digits = line.len() - line.trim_start_matches(|c: char| c.is_ascii_digit()).len();
    if (1..=9).contains(&digits) {
        let mut rest = line[digits..].chars();
        return matches!(rest.next(), Some('.' | ')')) && rest.next().is_some_and(char::is_whitespace);
    }
    false
}

/// JavaScript's `trim()`: white space and line terminators, as `\s` has them.
fn blank(line: &str) -> bool {
    line.trim().is_empty()
}

pub fn streaming_blocks(text: &str) -> Vec<StreamingBlock> {
    let mut blocks = Vec::new();
    let mut current: Vec<&str> = Vec::new();
    let mut open: Option<(String, bool)> = None;
    let mut was_blank = false;
    let flush = |current: &mut Vec<&str>, blocks: &mut Vec<StreamingBlock>| {
        if current.iter().any(|l| !blank(l)) {
            blocks.push(StreamingBlock { text: current.join("\n"), open_fence: None });
        }
        current.clear();
    };
    for line in text.split('\n') {
        let mark = fence(line);
        if let Some((marker, _)) = &open {
            current.push(line);
            if let Some(mark) = mark
                && mark.chars().next() == marker.chars().next()
                && mark.len() >= marker.len()
                && line.trim()[mark.len()..].trim().is_empty()
            {
                open = None;
            }
            continue;
        }
        if blank(line) {
            was_blank = true;
            current.push(line);
            continue;
        }
        if was_blank && !continues(line) {
            flush(&mut current, &mut blocks);
        }
        was_blank = false;
        if let Some(mark) = mark {
            // A fence at the margin is a block of its own; an indented one belongs to its list.
            let own = !line.starts_with(char::is_whitespace);
            if own {
                flush(&mut current, &mut blocks);
            }
            open = Some((mark.to_string(), own));
        }
        current.push(line);
    }
    if let Some((_, true)) = open
        && !current.is_empty()
    {
        blocks.push(StreamingBlock { text: current.join("\n"), open_fence: Some(current[1..].join("\n")) });
        return blocks;
    }
    flush(&mut current, &mut blocks);
    blocks
}
