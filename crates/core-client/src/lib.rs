//! The core from Rust, for the native shell (docs/shell.md): its commands, its live events
//! and the types they carry, mirrored from packages/contracts.
//!
//! Nothing here blocks the caller or needs an async runtime: each call runs on a thread of
//! its own and answers through a future (a `futures` oneshot) or a callback, and the events
//! come from a thread holding the connection, on an unbounded channel. A GPUI app awaits
//! both in its tasks.
//!
//! ```ignore
//! let client = Client::new(Endpoint::new(&url, &token)?);
//! let (stream, mut events) = client.events(""); // what every window gets
//! cx.spawn(async move |this, cx| {
//!     while let Some(event) = events.next().await {
//!         // State says when to read a bootstrap: at the first open, after a break.
//!     }
//! })
//! .detach();
//! let rename = client.conversation_rename(&id, "Plan"); // a future: await it in a task
//! ```

// What this crate says never panics for an output that cannot be written (std's print macros
// do): it runs inside the shell's process, whose stderr may be a pipe that is full
// (apps/shell/src/main.rs has the same four, and says why; apps/shell/src/say.rs checks them).
// These shadow std's for the whole crate (defined before its modules).
#[allow(unused_macros)]
macro_rules! eprintln {
    ($($arg:tt)*) => {{
        use std::io::Write as _;
        let _ = writeln!(std::io::stderr(), $($arg)*);
    }};
}
#[allow(unused_macros)]
macro_rules! println {
    ($($arg:tt)*) => {{
        use std::io::Write as _;
        let _ = writeln!(std::io::stdout(), $($arg)*);
    }};
}
#[allow(unused_macros)]
macro_rules! eprint {
    ($($arg:tt)*) => {{
        use std::io::Write as _;
        let _ = write!(std::io::stderr(), $($arg)*);
    }};
}
#[allow(unused_macros)]
macro_rules! print {
    ($($arg:tt)*) => {{
        use std::io::Write as _;
        let _ = write!(std::io::stdout(), $($arg)*);
    }};
}

mod appearance;
pub mod capability;
mod client;
mod computer;
pub mod composer;
mod delegation;
pub mod artifacts;
pub use artifacts::{ARTIFACT_DRAG_MIME, ArtifactRef, MAX_ARTIFACT_ATTACHMENTS};
pub mod calls;
pub use calls::{CallCardMeta, TranscriptEntry, VoiceCallPush, VoiceCallRing, VoiceCallState};
mod error;
mod events;
mod inbox;
mod projects;
pub use projects::{Project, Projects, project_path};
mod push;
pub mod replica;
mod state;
mod style;
mod timeline;
mod types;
#[cfg(test)]
mod wire4;
pub mod voice;
mod workspace;

pub use appearance::{Appearance, CanvasToolbar, ChromeTheme, ChromeThemes, Glass, MovesetWalk, Panoramica, PanoramicaPreset, PlanPlacement, ProviderOrder, Theme, TranscriptView, UiFont};
pub use client::{Applied, Call, CallLimits, Client, Endpoint, UploadCancel};
pub use computer::{ChatKey, Computer, Pin, chat_id as is_chat_id};
pub use delegation::{ChatAddress, DelegationId, JobOrigin};
pub use error::Error;
pub use events::{EventStream, StreamEvent};
pub use inbox::{Events, StreamBound};
pub use push::{BotPulseChange, Event, Executions, FolderChange, Push, SavedEvent, SidebarChange, StyleChange, WorkspaceChange};
pub use state::{Changes, Since, State};
pub use style::{
    BotLight, Corners, ExceptionLight, FamilyId, LightMaterials, MaterialId, Mode, Paint, PaintSlot, RunShape, SelectionShape, StyleAuthor,
    StyleComponent, StyleDoc, StyleException, StyleFamilies, StyleFamily, StyleKind, StyleList, StyleMaterial, StyleMaterials, StyleShapes,
    StyleSummary, ViewsShape, hex_rgba,
};
pub use timeline::{
    Activity, AgentLane, BridgeMode, BridgeReceipt, Collaboration, EventContext, FileRef, GoalCompleted, Item, ItemComplete, ItemDelta, ItemKind, ItemPart, ItemStart,
    ItemStatus, ItemUpdate, NativeReferences, Page, PartDescriptor, PartEvent, PartOperation, Turn, TurnCompleted, TurnNative, TurnPhase,
    TurnPhaseChange, TurnStarted, TurnStatus, WorkspaceDiffEvent, utf16_len,
};
pub use types::{
    Approval, BotGroup, BotInboxEntry, BotPreview, BotProfile, BotPulse, Bootstrap, Conversation, ConversationGoal, ConversationGoalStatus, FlagOp, ForkBase, LaunchSelection, ModelCatalog, ModelDescriptor,
    NewConversation, QueuedMessage, ReadPair, StopAnswer, StopOutcome, StopTarget, ForkChats, ForkedChat, LinkNote, LinkStalled, OrchestraAsk, OrchestraDeliver, OrchestraForked, OrchestraHeld, OrchestraLink, OrchestraReport, OrchestraScore, OrchestraSettings, OrchestraSpent, OrchestraTreeState, OverBudget, Provider, ProviderInfo, ConversationWork, WorkLink, WorkMilestone,
    PulseMoment, ReadMarker, Resume, RunActivity, RunState, ScoreRef, ScoreTask, TreeBudget, TreeChats, TreeWork, TurnFailure, WorktreeRequest,
};
pub use workspace::{
    AgentsTab, BotsPlace, BrowserTab, CanvasTab, ChatTab, FileTab, Floating, FloatingAnchor, Later, NEW_CHAT, SIDEBAR_LATER, SIDEBAR_LATER_NOTE, saved_later, PanelView, ReviewScope, ReviewTab,
    SidebarFilter, SidebarGroupBy, SidebarSnapshot, SidebarSortBy, SidebarState, SidebarView, SortDirection, SpazioTab, TabKind, VoiceTabMeta, VoiceTabMode, WorkspaceLayout,
    WorkspaceSnapshot, WorkspaceState, WorkspaceTab,
};
