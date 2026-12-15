//! What a chat's timeline shows and how it moves, as the web build decides it, for the native
//! shell (docs/shell.md, "The timeline's model"). Pure: no GPUI, no I/O, time given by the
//! caller. Each module is a port of the TypeScript it names, checked against it by the fixtures
//! scripts/shell/transcript-fixtures.ts writes (tests/fixtures.rs).
pub mod disclosure;
pub mod items;
pub mod js;
pub mod markdown;
pub mod messages;
pub mod smooth;
pub mod timeline;
pub mod views;
pub mod window;
pub mod work_log;

pub use items::{Merged, VISIBLE_TEXT_LIMIT, bound_parts, is_item_event, merge_item_event, with_parts};
pub use markdown::{StreamingBlock, streaming_blocks};
pub use messages::{BandLayout, Essence, band_layout, message_essence, open_width};
pub use work_log::*;
