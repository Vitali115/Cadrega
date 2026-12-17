//! The timeline's text drawn natively: stage 6.2 of docs/shell.md, a prototype that decides
//! whether a native timeline can match the web one ("The timeline: native text,
//! feasibility"). An assistant's Markdown and a person's message, laid out as the web
//! build's stylesheets lay them out, selectable and copyable as the page is, and a check
//! mode (`--timeline-proto`) that writes their geometry to be held to the web build's.
//!
//! - `markdown` and `streaming`: the text read as react-markdown and remark-gfm read it;
//! - `links`: where a link goes;
//! - `style`: the stylesheets' values, resolved; `fonts`: the faces the kit lacked;
//! - `text`: one block's text in lines; `shaper`: GPUI's text system under it;
//! - `layout`: blocks, lists, quotes, code, tables and bubbles, and what a copy holds;
//! - `select`, `view`: selection, painting; `geometry`, `check`: the check mode;
//!   `corpus`: the corpus's renders, in the judge's schema.
//!
//! Stage 6.3a, the native list (docs/shell.md, "The timeline: the native list"), behind
//! `CADREGA_NATIVE_TIMELINE=1`:
//! - `feed`: a chat read from the core through crates/transcript's window and rows;
//! - `blocks`: rows as keyed blocks, laid out; `list`: their places and the scroll;
//! - `native`: the window's timeline (input, painting, chats kept); `listcheck`: the corpus
//!   through the real list (`--timeline-list`).
#![allow(dead_code)]
// Stage 6.4c, what a screen reader reads (marked: added by codex/ccui-tl-a11y).
pub mod access;
pub mod blocks;
pub mod budget;
pub mod chapters;
pub mod check;
mod citations;
pub mod corpus;
// The diff card's preview and a message's editor, drawn natively (no web island).
pub mod diffview;
pub mod edit;
pub mod feed;
pub mod find;
pub mod fonts;
pub mod geometry;
pub mod islands;
pub mod layout;
pub mod links;
pub mod list;
pub mod listcheck;
pub mod markdown;
pub mod native;
pub mod pictures;
pub mod reader;
mod reply_images;
pub mod select;
pub mod shaper;
pub mod streaming;
pub mod style;
pub mod text;
pub mod view;
// Stage 6.3b, the work log's rows (marked: added by codex/ccui-tl-worklog).
pub mod worklog;
