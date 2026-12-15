//! `cadrega-shell --timeline-a11y [--data .test-data/timeline-corpus] [--out
//! .test-data/timeline-a11y/native] [--only <chat>,…] [--views <v>,…] [--width 760]
//! [--height 640]`
//!
//! The native timeline as a screen reader reads it (docs/shell.md, "The timeline:
//! accessibility"), on the corpus: a core alone on a copy of the corpus's data
//! (`CADREGA_FROZEN_RUNS=1`, its clock and time zone), each chat in each of its views read by
//! the native list in a window of the column's size (out of sight: alpha 0, the mouse through),
//! laid out whole, its elements published as the shell publishes them (the window's view lists
//! the timeline's root) and then read back **through the AX API on this process**, from another
//! thread, as an assistive technology reads them. For each render:
//!
//! - `<chat>.<view>.json`: the document (mod.rs `document`) in the web tree's schema, for
//!   scripts/shell/timeline-a11y/compare.mjs beside the web's (`web-tree.mjs`);
//! - `<chat>.<view>.ax.txt`: the tree as the AX API gives it (role, subrole, title or
//!   description, value, frame on screen, actions, identifier);
//! - `<chat>.<view>.check.txt`: what was tried through the API and what it answered: the tree
//!   against the document, a scroll to an element out of view (`AXScrollToVisible`), a press on
//!   a disclosure (`AXPress`, then its `AXExpanded`), what a point finds, a text's ranges.
use crate::accessibility::Accessibility;
use crate::kit::Mode;
use crate::surfaces::Surfaces;
use crate::timeline::layout::Rect;
use crate::timeline::listcheck::{appearance_of, quiet, start_core};
use crate::timeline::native::{self, Frame, NativeTimeline};
use crate::timeline::worklog::WorkLook;
use cadrega_core_client::{Appearance, TranscriptView};
use cocoa::base::{BOOL, YES, id, nil};
use cocoa::foundation::{NSAutoreleasePool, NSPoint, NSSize, NSString};
use gpui::{App, AppContext, AsyncApp, Bounds, Context, Entity, IntoElement, Render, Window, WindowBounds, WindowOptions, div, prelude::*, px, size};
use objc::rc::StrongPtr;
use objc::{msg_send, sel, sel_impl};
use serde_json::{Value, json};
use std::ffi::{CStr, c_char, c_void};
use std::path::PathBuf;
use std::time::Duration;

pub struct Options {
    data: PathBuf,
    out: PathBuf,
    only: Vec<String>,
    views: Vec<String>,
    width: f32,
    height: f32,
}

impl Options {
    pub fn parse(args: &[String]) -> Option<Options> {
        args.iter().position(|a| a == "--timeline-a11y")?;
        let value = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned();
        let list = |name: &str| value(name).map(|v| v.split(',').map(str::to_string).collect()).unwrap_or_default();
        Some(Options {
            data: value("--data").unwrap_or_else(|| ".test-data/timeline-corpus".into()).into(),
            out: value("--out").unwrap_or_else(|| ".test-data/timeline-a11y/native".into()).into(),
            only: list("--only"),
            views: list("--views"),
            width: value("--width").and_then(|w| w.parse().ok()).unwrap_or(760.),
            height: value("--height").and_then(|h| h.parse().ok()).unwrap_or(640.),
        })
    }
}

/// The window the check reads: the native timeline for one chat, its elements published as
/// the shell publishes them.
struct Host {
    timeline: Entity<NativeTimeline>,
    chat: String,
    width: f32,
    height: f32,
    now: Option<f64>,
    appearance: Appearance,
    look: WorkLook,
    accessibility: Accessibility<Host>,
    surfaces: Surfaces,
    /// What the timeline's accessibility frame took, each frame (ms).
    costs: Vec<f64>,
}

impl Host {
    /// The shell's frame for the timeline, without drawing: its own, then its accessibility's,
    /// published on the window's view.
    fn drive(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let rect = Rect { x: 0., y: 0., w: self.width, h: self.height };
        let places = vec![(self.chat.clone(), rect, (0., self.width, 0.))];
        let look = self.look.clone();
        let make_look = move || look.clone();
        let now = self.now.unwrap_or_else(native::epoch_ms);
        let (appearance, chat) = (self.appearance.clone(), self.chat.clone());
        self.timeline.update(cx, |t, cx| {
            t.prepare(Frame { front: &chat, run: None, activity: Default::default(), approvals: &[], labels_on_screen: true, appearance: Some(&appearance), look_key: "a11y", make_look: &make_look, neighbours: &[], places: &places, clips: &[], unders: &[], window: (1440., 900.), now, moving: false, ahead: &[], chats_rev: (0, 0), accounts_rev: 0, accounts: &Default::default, docked: &[], underlaps: &[], footers: &[] }, window, cx);
            t.lay_out_all(&chat, now);
        });
        let started = std::time::Instant::now();
        let filled = self.timeline.update(cx, |t, cx| super::frame(t, window, cx, &|_| None));
        self.costs.push(started.elapsed().as_secs_f64() * 1000.);
        self.accessibility.begin();
        self.accessibility.slot("timeline");
        if let Some(f) = filled {
            self.accessibility.fill("timeline", f.root, crate::motion::Rect { x: f.rect.x, y: f.rect.y, w: f.rect.w, h: f.rect.h }, f.focused);
        }
        self.accessibility.commit(super::ns_view(window), &self.surfaces);
    }
}

impl Render for Host {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let rect = Rect { x: 0., y: 0., w: self.width, h: self.height };
        div().size_full().bg(self.look.md.background).child(NativeTimeline::element(&self.timeline, &self.chat, rect, 1., None::<crate::timeline::native::Watch<String>>, cx))
    }
}

pub fn run(options: Options) {
    let corpus: Value = std::fs::read_to_string(options.data.join("corpus.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null);
    let now = corpus["now"].as_f64();
    // SAFETY: set before any thread of ours reads the environment or the local time.
    unsafe {
        if let Some(tz) = corpus["timeZone"].as_str() {
            std::env::set_var("TZ", tz);
        }
        // The timeline's elements are made whatever the readers.
        std::env::set_var("CADREGA_SHELL_ACCESSIBILITY", "1");
    }
    // Nothing pressed here copies: the clipboard is the person's.
    super::NO_CLIPBOARD.store(true, std::sync::atomic::Ordering::Relaxed);
    unsafe extern "C" {
        fn tzset();
    }
    // SAFETY: tzset reads TZ and has no other effect.
    unsafe { tzset() };
    let keep = |list: &Vec<String>, v: &str| list.is_empty() || list.iter().any(|x| x == v);
    let mut renders: Vec<(String, String)> = Vec::new();
    for chat in corpus["chats"].as_array().into_iter().flatten() {
        let id = chat["id"].as_str().unwrap_or_default().to_string();
        for view in chat["views"].as_array().into_iter().flatten().filter_map(Value::as_str) {
            if keep(&options.only, &id) && keep(&options.views, view) {
                renders.push((id.clone(), view.to_string()));
            }
        }
    }
    let (core, endpoint) = match start_core(&options.data) {
        Ok(started) => started,
        Err(error) => return eprintln!("timeline-a11y: {error}"),
    };
    // A Bot's chat in bubbles keeps its own web timeline (column.rs): not the native list's.
    let bots: Vec<String> = cadrega_core_client::Client::new(endpoint.clone())
        .call_blocking("bootstrap", Value::Null)
        .ok()
        .and_then(|b| b["conversations"].as_array().cloned())
        .into_iter()
        .flatten()
        .filter(|c| c["bot"].is_object() && c["bot"]["display"].as_str() != Some("full"))
        .filter_map(|c| c["id"].as_str().map(str::to_string))
        .collect();
    renders.retain(|(chat, _)| !bots.contains(chat));
    eprintln!("timeline-a11y: core at {}, {} renders", endpoint.origin(), renders.len());
    let _ = std::fs::create_dir_all(&options.out);
    let application = crate::shield::application();
    let (url, token) = (endpoint.origin(), endpoint.token().to_string());
    application.run(move |cx: &mut App| {
        crate::kit::init(cx);
        crate::timeline::fonts::register(cx);
        crate::accessibility::install();
        let core = core;
        cx.spawn(async move |cx: &mut AsyncApp| {
            let _core = core;
            let mut summary = Vec::new();
            for (chat, view) in &renders {
                let name = format!("{chat}.{view}");
                match render(cx, &options, &url, &token, chat, view, now).await {
                    Some(line) => summary.push(format!("{name}: {line}")),
                    None => summary.push(format!("{name}: not read")),
                }
                eprintln!("timeline-a11y {}", summary.last().map_or("", String::as_str));
            }
            let _ = std::fs::write(options.out.join("summary.txt"), summary.join("\n") + "\n");
            let _ = cx.update(|cx| cx.quit());
        })
        .detach();
    });
}

fn view_named(name: &str) -> TranscriptView {
    match name {
        "compact" => TranscriptView::Compact,
        "detailed" => TranscriptView::Detailed,
        _ => TranscriptView::Reasoning,
    }
}

/// Ticks the host's frame `n` times, `ms` apart, with the main thread free between them (to
/// answer the AX API).
async fn tick(cx: &mut AsyncApp, window: gpui::WindowHandle<Host>, n: usize, ms: u64) {
    for _ in 0..n {
        cx.background_executor().timer(Duration::from_millis(ms)).await;
        let _ = cx.update(|cx| window.update(cx, |host, w, cx| host.drive(w, cx)));
    }
}

/// Runs `f` on a thread of its own (the AX API asks this process's main thread, which must be
/// free to answer) and waits for it without blocking.
async fn off_main<R: Send + 'static>(f: impl FnOnce() -> R + Send + 'static) -> Option<R> {
    let (sender, receiver) = futures::channel::oneshot::channel();
    std::thread::spawn(move || {
        let _ = sender.send(f());
    });
    receiver.await.ok()
}

#[allow(clippy::too_many_arguments)]
async fn render(cx: &mut AsyncApp, options: &Options, url: &str, token: &str, chat: &str, view: &str, now: Option<f64>) -> Option<String> {
    let (mut appearance, kit, style) = appearance_of(&options.data, view_named(view));
    appearance.transcript_views = Default::default();
    let look = WorkLook::new(Mode::Dark, &style, kit.as_ref(), appearance.timeline_icons);
    let (w, h) = (options.width, options.height);
    let (url, token, chat_id) = (url.to_string(), token.to_string(), chat.to_string());
    let opened = cx
        .update(|cx| {
            let bounds = Bounds::centered(None, size(px(w), px(h)), cx);
            let mut made: Option<Entity<NativeTimeline>> = None;
            let window = cx
                .open_window(WindowOptions { window_bounds: Some(WindowBounds::Windowed(bounds)), focus: false, ..Default::default() }, |_, cx| {
                    let timeline = cx.new(|cx| {
                        let mut t = NativeTimeline::new(cx);
                        t.connect(&url, &token, cx);
                        t.frozen = now.is_some();
                        t
                    });
                    made = Some(timeline.clone());
                    cx.new(|_| Host { timeline, chat: chat_id, width: w, height: h, now, appearance, look, accessibility: Accessibility::new(), surfaces: Surfaces::new(), costs: Vec::new() })
                })
                .ok()?;
            let _ = window.update(cx, |_, win, _| quiet(win, 0.));
            Some((window, made?))
        })
        .ok()
        .flatten();
    let (window, timeline) = opened?;
    // Read, made into blocks and laid out: until nothing changes for a while.
    let mut settled = 0;
    let mut last = (0usize, 0f32);
    for _ in 0..200 {
        tick(cx, window, 1, 30).await;
        let state = cx
            .update(|cx| {
                let t = timeline.read(cx);
                let loaded = t.feed.as_ref().is_some_and(|f| f.timeline.selected() == chat && !f.timeline.loading() && !f.rows.is_empty()) && t.pictures_settled();
                let v = t.view(chat);
                (loaded, v.map_or(0, |v| v.list.items.len()), v.map_or(0., |v| v.list.content), v.is_some_and(|v| v.list.items.iter().all(|b| b.data.drawn.is_some() || matches!(b.data.spec.kind, crate::timeline::blocks::Kind::End))))
            })
            .unwrap_or((false, 0, 0., false));
        if state.0 && state.3 && state.1 > 1 && (state.1, state.2) == last {
            settled += 1;
            if settled >= 4 {
                break;
            }
        } else {
            settled = 0;
        }
        last = (state.1, state.2);
    }
    tick(cx, window, 3, 30).await;
    // The document, in the web tree's schema.
    let doc = cx.update(|cx| {
        let t = timeline.read(cx);
        let (v, f) = (t.view(chat)?, t.feed.as_ref()?);
        Some(super::document(v, f))
    });
    let doc = doc.ok().flatten()?;
    let mut ids = Vec::new();
    doc.walk(&mut |n, _| ids.push(n.id.clone()));
    // A disclosure of the work log to press (never a copy, never a fork).
    let mut disclosure: Option<(String, String)> = None;
    doc.walk(&mut |n, _| {
        if disclosure.is_none() && n.expanded.is_some() && matches!(n.press, Some(super::Press::Hit(_))) && !n.label.starts_with("Prosegui") {
            disclosure = Some((n.id.clone(), n.label.clone()));
        }
    });
    let view_ptr = cx.update(|cx| window.update(cx, |_, w, _| super::ns_view(w) as usize).unwrap_or(0)).unwrap_or(0);
    let json = json!({ "schema": "cadrega.timeline-a11y/1", "renderer": "native", "chat": chat, "view": view, "width": w, "tree": doc.web_json() });
    let _ = std::fs::write(options.out.join(format!("{chat}.{view}.json")), serde_json::to_string_pretty(&json).unwrap_or_default());
    let mut report = vec![format!("{chat} in {view}, a window of {w} × {h}: the document has {} elements", ids.len())];

    // 1. The tree through the AX API, against the document.
    let pid = std::process::id() as i32;
    let walked = off_main(move || walk(pid)).await.flatten();
    let Some(walked) = walked else {
        report.push("the AX API found no timeline under the window".into());
        let _ = std::fs::write(options.out.join(format!("{chat}.{view}.check.txt")), report.join("\n") + "\n");
        let _ = cx.update(|cx| window.update(cx, |_, w, _| w.remove_window()));
        return Some("no timeline through the AX API".into());
    };
    let _ = std::fs::write(options.out.join(format!("{chat}.{view}.ax.txt")), walked.lines.join("\n") + "\n");
    let ax_ids: Vec<String> = walked.elements.iter().map(|e| e.id.clone()).collect();
    let same = ax_ids == ids;
    report.push(format!("through the AX API: {} elements under \"{}\" ({}), in the document's order: {}", ax_ids.len(), walked.root_label, walked.root_role, if same { "yes".to_string() } else { first_difference(&ids, &ax_ids) }));
    let pressable = walked.elements.iter().filter(|e| e.press).count();
    let scrollable = walked.elements.iter().filter(|e| e.scroll).count();
    report.push(format!("actions: {pressable} pressable (AXPress), {scrollable} of {} with AXScrollToVisible", walked.elements.len()));
    let clip = walked.root_frame;
    let in_view = |f: (f64, f64, f64, f64)| f.1 >= clip.1 - 0.5 && f.1 + f.3 <= clip.1 + clip.3 + 0.5;
    let off = walked.elements.iter().filter(|e| e.frame.3 > 0. && !in_view(e.frame)).count();
    report.push(format!("frames: {off} elements out of the timeline's view ({:.0} × {:.0} at {:.0},{:.0} on screen), the rest in it", clip.2, clip.3, clip.0, clip.1));

    // 2. A scroll to the first element out of view, above: VoiceOver moving there.
    let target = walked.elements.iter().find(|e| e.depth == 1 && e.frame.3 > 0. && e.frame.1 + e.frame.3 < clip.1).map(|e| (e.id.clone(), e.frame));
    let scroll_before = cx.update(|cx| timeline.read(cx).view(chat).map_or(0., |v| v.list.scroll)).unwrap_or(0.);
    match target {
        Some((tid, frame)) => {
            let id2 = tid.clone();
            let done = off_main(move || act(pid, &id2, "AXScrollToVisible")).await.flatten();
            tick(cx, window, 4, 30).await;
            let after = off_main({
                let id3 = tid.clone();
                move || find(pid, &id3).map(|e| e.frame)
            })
            .await
            .flatten();
            let scroll_after = cx.update(|cx| timeline.read(cx).view(chat).map_or(0., |v| v.list.scroll)).unwrap_or(0.);
            let pinned = cx.update(|cx| timeline.read(cx).view(chat).is_some_and(|v| v.list.pinned)).unwrap_or(true);
            report.push(format!(
                "AXScrollToVisible on {tid} (at y {:.0}, above the view): {}; the list's scroll {:.0} → {:.0}, pinned {pinned}; now at y {}",
                frame.1,
                done.map_or("not sent".to_string(), |e| if e == 0 { "done".into() } else { format!("AXError {e}") }),
                scroll_before,
                scroll_after,
                after.map_or("?".to_string(), |f| format!("{:.0}{}", f.1, if in_view(f) { ", in view" } else { ", still out of view" }))
            ));
        }
        None => report.push("AXScrollToVisible: no element out of view (the chat fits)".into()),
    }

    // 3. A press on a disclosure, then its state read again.
    let expandable = walked.elements.iter().filter(|e| e.expanded.is_some()).count();
    report.push(format!("AXExpanded on {expandable} elements (the disclosures)"));
    match disclosure {
        Some((did, label)) => {
            let before = walked.elements.iter().find(|e| e.id == did).and_then(|e| e.expanded);
            let id2 = did.clone();
            let _ = off_main(move || act(pid, &id2, "AXScrollToVisible")).await;
            tick(cx, window, 3, 30).await;
            let id2 = did.clone();
            let done = off_main(move || act(pid, &id2, "AXPress")).await.flatten();
            tick(cx, window, 12, 40).await;
            let after = off_main({
                let id3 = did.clone();
                move || find(pid, &id3).map(|e| e.expanded)
            })
            .await
            .flatten();
            report.push(format!("AXPress on \"{label}\" ({did}): {}; expanded {before:?} → {}", done.map_or("not sent".to_string(), |e| if e == 0 { "done".into() } else { format!("AXError {e}") }), after.map_or("element gone".to_string(), |a| format!("{a:?}"))));
        }
        None => report.push("AXPress: no disclosure in this render".into()),
    }

    // 4. What a point finds, and a text's ranges.
    let walked = off_main(move || walk(pid)).await.flatten()?;
    let clip = walked.root_frame;
    let text = walked.elements.iter().rev().find(|e| e.role == "AXStaticText" && e.value.chars().count() > 12 && e.frame.1 >= clip.1 && e.frame.1 + e.frame.3 <= clip.1 + clip.3).map(|e| (e.id.clone(), e.frame));
    match text {
        Some((tid, f)) => {
            let (x, y) = (f.0 + 4., f.1 + f.3.min(16.) / 2.);
            let id2 = tid.clone();
            let probe = off_main(move || probe_text(pid, view_ptr, &id2, x, y)).await.flatten().unwrap_or_default();
            report.push(format!("a point at {x:.0},{y:.0} in {tid} finds {}", probe.hit));
            report.push(format!("its text: {} characters; characters 0–5 \"{}\" at {}; line of character 0: {}", probe.count, probe.first, probe.bounds, probe.line));
        }
        None => report.push("hit test: no text in view".into()),
    }
    // What the accessibility frame cost: the first (every element made), then the frames after.
    let costs = cx.update(|cx| window.update(cx, |h, _, _| h.costs.clone()).unwrap_or_default()).unwrap_or_default();
    if let Some(first) = costs.iter().position(|c| *c > 0.) {
        let built = costs[first..].iter().copied().fold(0., f64::max);
        let mut rest: Vec<f64> = costs[first + 1..].to_vec();
        rest.sort_by(f64::total_cmp);
        let median = rest.get(rest.len() / 2).copied().unwrap_or(0.);
        report.push(format!("cost: the frame that made the elements and the most of any {built:.2} ms; the others {median:.3} ms median ({} frames)", rest.len()));
    }
    let _ = std::fs::write(options.out.join(format!("{chat}.{view}.check.txt")), report.join("\n") + "\n");
    let _ = cx.update(|cx| window.update(cx, |_, w, _| w.remove_window()));
    Some(format!("{} elements, AX API {}", ids.len(), if same { "same" } else { "differs" }))
}

fn first_difference(a: &[String], b: &[String]) -> String {
    let at = a.iter().zip(b).position(|(x, y)| x != y).unwrap_or(a.len().min(b.len()));
    format!("no: first difference at {at} (document {:?}, AX API {:?}; {} against {})", a.get(at), b.get(at), a.len(), b.len())
}

// ── The AX API, on this process ──────────────────────────────────────────────────────────

type AXUIElementRef = *mut c_void;

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXUIElementCreateApplication(pid: i32) -> AXUIElementRef;
    fn AXUIElementCopyAttributeValue(element: AXUIElementRef, attribute: id, value: *mut id) -> i32;
    fn AXUIElementCopyParameterizedAttributeValue(element: AXUIElementRef, attribute: id, parameter: id, value: *mut id) -> i32;
    fn AXUIElementCopyActionNames(element: AXUIElementRef, names: *mut id) -> i32;
    fn AXUIElementPerformAction(element: AXUIElementRef, action: id) -> i32;
    fn AXUIElementCopyElementAtPosition(application: AXUIElementRef, x: f32, y: f32, element: *mut AXUIElementRef) -> i32;
    fn AXUIElementSetMessagingTimeout(element: AXUIElementRef, seconds: f32) -> i32;
    fn AXValueGetValue(value: id, kind: u32, out: *mut c_void) -> bool;
    fn AXValueCreate(kind: u32, value: *const c_void) -> id;
    fn CFRelease(object: *const c_void);
}

fn cf(s: &str) -> id {
    unsafe { NSString::alloc(nil).init_str(s).autorelease() }
}

unsafe fn copy(element: AXUIElementRef, attribute: &str) -> Option<StrongPtr> {
    let mut value: id = nil;
    (unsafe { AXUIElementCopyAttributeValue(element, cf(attribute), &mut value) } == 0 && value != nil).then(|| unsafe { StrongPtr::new(value) })
}

unsafe fn text(value: id) -> String {
    unsafe {
        let d: id = msg_send![value, description];
        CStr::from_ptr(NSString::UTF8String(d) as *const c_char).to_string_lossy().into_owned()
    }
}

unsafe fn string(element: AXUIElementRef, attribute: &str) -> Option<String> {
    unsafe { copy(element, attribute).map(|v| text(*v)) }
}

unsafe fn frame_of(element: AXUIElementRef) -> (f64, f64, f64, f64) {
    let (mut at, mut size) = (NSPoint::new(0., 0.), NSSize::new(0., 0.));
    unsafe {
        if let Some(p) = copy(element, "AXPosition") {
            AXValueGetValue(*p, 1, &mut at as *mut NSPoint as *mut c_void);
        }
        if let Some(s) = copy(element, "AXSize") {
            AXValueGetValue(*s, 2, &mut size as *mut NSSize as *mut c_void);
        }
    }
    (at.x, at.y, size.width, size.height)
}

/// An element as the AX API gives it.
#[derive(Clone, Debug, Default)]
struct Read {
    id: String,
    role: String,
    label: String,
    value: String,
    expanded: Option<bool>,
    frame: (f64, f64, f64, f64),
    press: bool,
    scroll: bool,
    depth: usize,
}

unsafe fn read(element: AXUIElementRef, depth: usize) -> Read {
    unsafe {
        let mut names: id = nil;
        let actions: Vec<String> = if AXUIElementCopyActionNames(element, &mut names) == 0 && names != nil {
            let names = StrongPtr::new(names);
            let n: usize = msg_send![*names, count];
            (0..n).map(|i| text(msg_send![*names, objectAtIndex: i])).collect()
        } else {
            Vec::new()
        };
        let label = string(element, "AXTitle").filter(|s| !s.is_empty()).or_else(|| string(element, "AXDescription")).unwrap_or_default();
        Read {
            id: string(element, "AXIdentifier").unwrap_or_default(),
            role: string(element, "AXRole").unwrap_or_default(),
            label,
            value: string(element, "AXValue").unwrap_or_default(),
            expanded: copy(element, "AXExpanded").map(|v| {
                let b: BOOL = msg_send![*v, boolValue];
                b == YES
            }),
            frame: frame_of(element),
            press: actions.iter().any(|a| a == "AXPress"),
            scroll: actions.iter().any(|a| a == "AXScrollToVisible"),
            depth,
        }
    }
}

struct Walked {
    root_role: String,
    root_label: String,
    root_frame: (f64, f64, f64, f64),
    elements: Vec<Read>,
    lines: Vec<String>,
}

/// The timeline's root under this process's windows (its identifier "timeline").
unsafe fn root(app: AXUIElementRef) -> Option<StrongPtr> {
    unsafe fn search(e: AXUIElementRef, depth: usize) -> Option<StrongPtr> {
        unsafe {
            if string(e, "AXIdentifier").as_deref() == Some("timeline") {
                let e: id = e as id;
                let _: id = msg_send![e, retain];
                return Some(StrongPtr::new(e));
            }
            if depth > 4 {
                return None;
            }
            let children = copy(e, "AXChildren")?;
            let n: usize = msg_send![*children, count];
            (0..n).find_map(|i| {
                let c: id = msg_send![*children, objectAtIndex: i];
                search(c as AXUIElementRef, depth + 1)
            })
        }
    }
    unsafe {
        let windows = copy(app, "AXWindows")?;
        let n: usize = msg_send![*windows, count];
        (0..n).find_map(|i| {
            let w: id = msg_send![*windows, objectAtIndex: i];
            search(w as AXUIElementRef, 0)
        })
    }
}

/// Every element under the timeline's root, depth first, and the tree as text.
fn walk(pid: i32) -> Option<Walked> {
    unsafe {
        let pool = NSAutoreleasePool::new(nil);
        let app = AXUIElementCreateApplication(pid);
        AXUIElementSetMessagingTimeout(app, 5.);
        let found = root(app).map(|r| {
            let top = read(*r as AXUIElementRef, 0);
            let mut out = Walked { root_role: top.role.clone(), root_label: top.label.clone(), root_frame: top.frame, elements: Vec::new(), lines: Vec::new() };
            fn go(e: AXUIElementRef, depth: usize, out: &mut Walked) {
                unsafe {
                    let r = read(e, depth);
                    let subrole = string(e, "AXSubrole").map_or(String::new(), |s| format!("/{s}"));
                    let value = if r.value.is_empty() { String::new() } else { format!(" = {:?}", r.value.chars().take(60).collect::<String>()) };
                    let f = r.frame;
                    out.lines.push(format!(
                        "{}{}{subrole} {:?}{value}{} [{:.0} {:.0} {:.0} {:.0}]{}{} {}",
                        "  ".repeat(depth),
                        r.role,
                        r.label.chars().take(70).collect::<String>(),
                        r.expanded.map_or(String::new(), |x| format!(" expanded={x}")),
                        f.0,
                        f.1,
                        f.2,
                        f.3,
                        if r.press { " press" } else { "" },
                        if r.scroll { " scroll" } else { "" },
                        r.id
                    ));
                    if depth > 0 {
                        out.elements.push(r);
                    }
                    if depth > 24 {
                        return;
                    }
                    if let Some(children) = copy(e, "AXChildren") {
                        let n: usize = msg_send![*children, count];
                        for i in 0..n {
                            let c: id = msg_send![*children, objectAtIndex: i];
                            go(c as AXUIElementRef, depth + 1, out);
                        }
                    }
                }
            }
            go(*r as AXUIElementRef, 0, &mut out);
            out
        });
        // The root itself is the document's first element.
        let found = found.map(|mut w| {
            w.elements.insert(0, Read { id: "timeline".into(), role: w.root_role.clone(), label: w.root_label.clone(), frame: w.root_frame, ..Default::default() });
            w
        });
        CFRelease(app as *const c_void);
        pool.drain();
        found
    }
}

/// The element with this identifier under the timeline.
unsafe fn element(app: AXUIElementRef, target: &str) -> Option<StrongPtr> {
    unsafe fn go(e: AXUIElementRef, target: &str, depth: usize) -> Option<StrongPtr> {
        unsafe {
            if string(e, "AXIdentifier").as_deref() == Some(target) {
                let e: id = e as id;
                let _: id = msg_send![e, retain];
                return Some(StrongPtr::new(e));
            }
            if depth > 24 {
                return None;
            }
            let children = copy(e, "AXChildren")?;
            let n: usize = msg_send![*children, count];
            (0..n).find_map(|i| {
                let c: id = msg_send![*children, objectAtIndex: i];
                go(c as AXUIElementRef, target, depth + 1)
            })
        }
    }
    unsafe {
        let r = root(app)?;
        go(*r as AXUIElementRef, target, 0)
    }
}

fn find(pid: i32, target: &str) -> Option<Read> {
    unsafe {
        let pool = NSAutoreleasePool::new(nil);
        let app = AXUIElementCreateApplication(pid);
        AXUIElementSetMessagingTimeout(app, 5.);
        let found = element(app, target).map(|e| read(*e as AXUIElementRef, 0));
        CFRelease(app as *const c_void);
        pool.drain();
        found
    }
}

/// Performs an action on the element with this identifier: the AX API's error (0 is none).
fn act(pid: i32, target: &str, action: &str) -> Option<i32> {
    unsafe {
        let pool = NSAutoreleasePool::new(nil);
        let app = AXUIElementCreateApplication(pid);
        AXUIElementSetMessagingTimeout(app, 5.);
        let done = element(app, target).map(|e| AXUIElementPerformAction(*e as AXUIElementRef, cf(action)));
        CFRelease(app as *const c_void);
        pool.drain();
        done
    }
}

#[derive(Default)]
struct TextProbe {
    hit: String,
    count: String,
    first: String,
    bounds: String,
    line: String,
}

/// What a point finds, and a text's characters through the parameterized attributes.
fn probe_text(pid: i32, view: usize, target: &str, x: f64, y: f64) -> Option<TextProbe> {
    #[repr(C)]
    struct CFRange {
        location: isize,
        length: isize,
    }
    unsafe {
        let pool = NSAutoreleasePool::new(nil);
        let app = AXUIElementCreateApplication(pid);
        AXUIElementSetMessagingTimeout(app, 5.);
        let mut probe = TextProbe::default();
        let mut hit: AXUIElementRef = std::ptr::null_mut();
        let error = AXUIElementCopyElementAtPosition(app, x as f32, y as f32, &mut hit);
        let through_api = if hit.is_null() {
            format!("nothing through the AX API (AXError {error}: the check's window lets the mouse through)")
        } else {
            let r = read(hit, 0);
            CFRelease(hit as *const c_void);
            format!("{} {:?}{} through the AX API", r.role, r.id, if r.id == target { " (the same element)" } else { "" })
        };
        // The window's own answer (`accessibilityHitTest:` of its view, AppKit's coordinates).
        let screens: id = msg_send![objc::class!(NSScreen), screens];
        let main: id = msg_send![screens, firstObject];
        let height = if main == nil { 0. } else {
            let f: cocoa::foundation::NSRect = msg_send![main, frame];
            f.size.height
        };
        let found: id = if view == 0 { nil } else { msg_send![view as id, accessibilityHitTest: NSPoint::new(x, height - y)] };
        let found_id = if found == nil { String::new() } else {
            let i: id = msg_send![found, accessibilityIdentifier];
            if i == nil { String::new() } else { text(i) }
        };
        probe.hit = format!("{through_api}; the window's view finds {found_id:?}{}", if found_id == target { " (the same element)" } else { "" });
        if let Some(e) = element(app, target) {
            let e = *e as AXUIElementRef;
            probe.count = string(e, "AXNumberOfCharacters").unwrap_or_else(|| "?".into());
            let range = CFRange { location: 0, length: 5 };
            let param = AXValueCreate(4, &range as *const CFRange as *const c_void);
            let mut value: id = nil;
            if AXUIElementCopyParameterizedAttributeValue(e, cf("AXStringForRange"), param, &mut value) == 0 && value != nil {
                probe.first = text(value);
                CFRelease(value as *const c_void);
            }
            let mut value: id = nil;
            let error = AXUIElementCopyParameterizedAttributeValue(e, cf("AXBoundsForRange"), param, &mut value);
            probe.bounds = if error == 0 && value != nil {
                let mut r = cocoa::foundation::NSRect::new(NSPoint::new(0., 0.), NSSize::new(0., 0.));
                AXValueGetValue(value, 3, &mut r as *mut cocoa::foundation::NSRect as *mut c_void);
                CFRelease(value as *const c_void);
                format!("[{:.0} {:.0} {:.0} {:.0}]", r.origin.x, r.origin.y, r.size.width, r.size.height)
            } else {
                format!("AXError {error}")
            };
            CFRelease(param as *const c_void);
            let zero: id = msg_send![objc::class!(NSNumber), numberWithInt: 0];
            let mut value: id = nil;
            let error = AXUIElementCopyParameterizedAttributeValue(e, cf("AXLineForIndex"), zero, &mut value);
            probe.line = if error == 0 && value != nil {
                let s = text(value);
                CFRelease(value as *const c_void);
                s
            } else {
                format!("AXError {error}")
            };
        }
        CFRelease(app as *const c_void);
        pool.drain();
        Some(probe)
    }
}
