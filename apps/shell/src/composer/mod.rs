//! The native composer model. A view subscribes to one target, while effects
//! carry the target captured at the gesture across every await.
#![allow(dead_code)]
pub mod above;
pub mod attach;
pub mod audio;
pub mod dictation;
pub mod dictation_ui;
pub mod attempts;
pub mod cards;
pub mod client;
pub mod context;
pub mod drafts;
pub mod editor;
pub mod fit;
pub mod keys;
pub mod host;
pub mod labels;
pub mod layout;
pub mod models;
pub mod picker;
pub mod previews;
pub mod render;
pub mod state;
pub mod text;
pub mod voice;
#[allow(unused_imports)]
pub use state::*;
#[cfg(test)]
mod artifact_tests;
#[cfg(test)]
mod confirm_tests;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod ui_tests;

#[allow(unused_imports)]
pub use attach::{AttachSource, AttachmentState, DraftAttachment};
#[allow(unused_imports)]
pub use cadrega_core_client::{StopAnswer, StopTarget, composer::ChatReference};
#[allow(unused_imports)]
pub use client::{ComposerCapabilities, ComposerPort, ComposerWorker, CoreComposerPort};
#[allow(unused_imports)]
pub use drafts::{DraftStore, HelperDraftStore};
#[allow(unused_imports)]
pub use models::{ContextUsage, ModelSelection, PermissionMode};
#[allow(unused_imports)]
pub use layout::{Anchor, ComposerLayout, Control, FrameMode, Frozen, LayoutConstraints, Placement, PopoverKind, SendAction, TraySpec, measure};
#[allow(unused_imports)]
pub use picker::{ComposerPopovers, KeyRoute, PickerCommit, PickerState};
#[allow(unused_imports)]
pub use render::{ComposerView, ComposerViewEvent, FooterFrame};
#[allow(unused_imports)]
pub use text::{TextMetrics, TextSpec};

pub(crate) mod drafts_arbiter;
