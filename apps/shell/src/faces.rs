//! Native players for visible Bot faces. The shell's core model supplies pulses and outcomes.
//! A single cancellable timer advances the moving faces at up to 30 Hz. Settled faces use the
//! cached rest image and stationary gaze holds its last frame until the pointer moves again.
use crate::kit::faces::{self, Drawn};
use cadrega_bot_cubo::{Face, Look, Player, State, frame_svg, seed_of};
use cadrega_core_client::{BotPulse, Conversation, RunState};
use std::time::{Duration, Instant};
use crate::shell::Shell;
use gpui::{Bounds, Context, Pixels, Point, Window};
use std::collections::HashMap;

#[cfg(test)]
thread_local! {
    /// The faces each frame drew where they may move, by key, for the tests (sidebar/bot_frames_test.rs).
    pub(crate) static TOLD: std::cell::RefCell<Vec<Vec<String>>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// When the frame-by-frame dump of drawn faces began.
static DUMP_EPOCH: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();

/// Keep the same upper bound on concurrently animated faces as the web renderer.
const FACES_MAX: usize = 64;
const INTERVAL: Duration = Duration::from_nanos(1_000_000_000 / 30);

struct Playing {
    player: Player,
    size: f32,
    look: Look,
    dirty: bool,
}

#[derive(Default)]
pub struct LiveFaces {
    drawn: Vec<Drawn>,
    registered: Vec<Drawn>,
    players: HashMap<String, Playing>,
    profiles: HashMap<String, (&'static str, &'static str, crate::kit::css::Mode)>,
    tick: Option<gpui::Task<()>>,
    last: Option<Instant>,
    /// The pointer over a face that turns to it, relative to the face's box.
    pointer: Option<(String, f32, f32)>,
}

impl Shell {
    /// Collect registrations during tree construction and retire completed GPU frames.
    pub(crate) fn tell_faces(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let drawn = faces::take_drawn();
        #[cfg(test)]
        TOLD.with(|t| t.borrow_mut().push(drawn.iter().map(|d| d.key.clone()).collect()));
        // For the checks' frame by frame (CADREGA_MOTION_DUMP): each face this frame drew where it
        // may move, then the frame's end, so a Bot's faces in one frame are counted with the
        // chrome's flights of it (chrome_motion.rs `dump_faces`, before these).
        if crate::motion::dumping() {
            let since = *DUMP_EPOCH.get_or_init(std::time::Instant::now);
            for d in &drawn {
                crate::motion::dump(&format!("face-drawn:{}", d.key), since, 1.);
            }
            crate::motion::dump("frame", since, 0.);
        }
        let (committed, completed) = window.gpu_frames();
        for picture in faces::frame_drawn(window.window_handle().window_id(), committed, completed) {
            cx.drop_image(picture, Some(window));
        }
        self.faces.registered = drawn;
    }

    /// Reconcile local players after scrolling, when the visible face bounds are known.
    fn publish_faces(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let seen = faces::take_seen();
        let registered = std::mem::take(&mut self.faces.registered);
        // A Bot's card open: its face moves with its Bot, as the card's BotFace does.
        let card = match &self.sidebar.cards.shown {
            Some((crate::sidebar::cards::Card::Bot(id) | crate::sidebar::cards::Card::RailBot(id) | crate::sidebar::cards::Card::Tile(id), _))
                if self.model.as_ref().and_then(|m| m.state.conversation(id)).is_some_and(|c| c.bot.is_some() && c.group.is_none()) =>
            {
                Some(Drawn { key: format!("card:{id}"), conversation: id.clone(), size: 18., follows: false })
            }
            _ => None,
        };
        let drawn = chosen(registered, &seen, card, window.mouse_position());
        if self.faces.pointer.as_ref().is_some_and(|(key, ..)| !drawn.iter().any(|d| &d.key == key)) {
            self.faces.pointer = None;
        }
        self.faces.drawn = drawn;
        let visible = |key: &String| self.faces.drawn.iter().any(|d| d.key == *key);
        self.faces.players.retain(|key, _| visible(key));
        self.faces.profiles.retain(|key, _| visible(key));
        faces::forget_live(&|key| key.starts_with(faces::FLIGHT) || self.faces.players.contains_key(key));
        self.update_players(window, cx);
    }

    /// The pointer moving over a row or tile whose face turns to it, or leaving it (None).
    /// (Its place is the one the last frame laid out.)
    pub(crate) fn face_pointer(&mut self, key: &str, at: Option<Point<Pixels>>, cx: &mut Context<Self>) {
        let next = at.and_then(|p| {
            let b = *self.sidebar.placed.borrow().get(&format!("face:{key}"))?;
            Some((key.to_string(), f32::from(p.x - b.origin.x).round(), f32::from(p.y - b.origin.y).round()))
        });
        if next == self.faces.pointer || (next.is_none() && self.faces.pointer.as_ref().is_none_or(|(k, ..)| k != key)) {
            return;
        }
        self.faces.pointer = next;
        if self.faces.tick.is_none() { cx.notify(); }
    }

    fn update_players(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let now = self.now();
        let visible = self.in_sight();
        let Some(model) = &self.model else { return };
        for d in &self.faces.drawn {
            let Some(chat) = model.state.conversation(&d.conversation) else { continue };
            let Some(bot) = &chat.bot else { continue };
            let state = avatar_state(chat, model.state.pulses.get(&chat.id), now);
            let gaze = self.faces.pointer.as_ref().filter(|(k, ..)| d.follows && *k == d.key)
                .map(|(_, x, y)| [f64::from(*x), f64::from(*y)]);
            let shape = faces::shape(&bot.shape);
            let color = faces::color(&bot.color);
            let profile = (shape, color, self.theme.mode);
            let previous = self.faces.profiles.get(&d.key).copied();
            let changed_body = previous.is_some_and(|(old, ..)| old != shape);
            if previous != Some(profile) {
                self.faces.profiles.insert(d.key.clone(), profile);
                if d.key.starts_with("card:") {
                    self.sidebar.cards.face_rest(&chat.id, shape, color, self.theme.mode, cx);
                }
            }
            if state == State::Idle && gaze.is_none() && !changed_body && !self.faces.players.contains_key(&d.key) { continue; }
            let face = Face::of(shape);
            let look = faces::live_look(shape, color, self.theme.mode);
            let new = || Playing { player: Player::new(face, seed_of(&chat.id)), size: d.size, look, dirty: true };
            let slot = self.faces.players.entry(d.key.clone()).or_insert_with(new);
            if slot.player.face() != face { *slot = new(); }
            slot.dirty |= slot.look != look || slot.size != d.size;
            slot.look = look;
            slot.size = d.size;
            if changed_body && state == State::Idle { slot.player.settle_new_body(); } else { slot.player.set_state(state); }
            slot.player.pointer(gaze, f64::from(d.size));
        }
        let moving = self.faces.players.values().any(|p| p.dirty || p.player.needs_tick());
        if !visible || !moving {
            self.faces.tick = None;
            self.faces.last = None;
        } else if self.faces.tick.is_none() {
            let at = cx.background_executor().now();
            let last = *self.faces.last.get_or_insert(at);
            let timer = cx.background_executor().timer((last + INTERVAL).saturating_duration_since(at));
            self.faces.tick = Some(cx.spawn_in(window, async move |this, cx| {
                timer.await;
                let _ = this.update_in(cx, |shell, window, cx| shell.advance_faces(window, cx));
            }));
        }
    }

    fn advance_faces(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.faces.tick.take();
        if !self.in_sight() { self.faces.last = None; return; }
        let at = cx.background_executor().now();
        let dt = self.faces.last.replace(at).map_or(0., |prev| (at - prev).as_secs_f64().min(0.05));
        let mut frames = Vec::new();
        self.faces.players.retain(|key, slot| {
            if !slot.player.needs_tick() && !slot.dirty { return true; }
            slot.player.advance(dt);
            slot.dirty = false;
            let live = !slot.player.settled();
            let svg = live.then(|| frame_svg(&slot.player.pose(), slot.player.face(), slot.look, f64::from(slot.size)));
            frames.push((key.clone(), svg, (slot.size * 150.).round() / 100.));
            live
        });
        for (key, svg, canvas) in frames { self.face_frame(&key, svg, canvas, cx); }
        // A card can be the sole moving face and redraws in its own window.
        self.update_players(window, cx);
    }

    fn face_frame(&mut self, key: &str, svg: Option<String>, canvas: f32, cx: &mut Context<Self>) {
        // `CADREGA_FACES_DUMP=<folder>`: each frame as it came, for the checks to lay beside the app's.
        if let (Ok(dir), Some(svg)) = (std::env::var("CADREGA_FACES_DUMP"), svg.as_ref()) {
            let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis());
            let _ = std::fs::create_dir_all(&dir);
            let _ = std::fs::write(format!("{dir}/{}-{at}.svg", key.replace([':', '/'], "_")), svg);
        }
        if let Some(conversation) = key.strip_prefix("card:") {
            return self.sidebar.cards.face_frame(conversation, svg, cx);
        }
        // Made a picture when the window paints it (kit/faces.rs `live`): frames that come faster
        // than the window draws are never made.
        let rest = svg.is_none();
        // At rest already: nothing to draw again.
        if !faces::set_live(key, svg.map(|svg| (svg, canvas))) && rest {
            return;
        }
        cx.notify();
    }
}

/// Mirrors bots/botState.ts, including the wall-clock lifetime of message and outcome pulses.
fn avatar_state(chat: &Conversation, pulse: Option<&BotPulse>, now: f64) -> State {
    let doing = pulse.map(|p| p.doing.as_str());
    if chat.state == RunState::Approval || doing == Some("approval") { return State::Waiting; }
    let event = pulse.and_then(|p| p.event.as_ref());
    if chat.run_id.is_some() {
        if let Some(e) = event {
            match e.kind.as_str() {
                "sent" if now - e.at < 1600. => return State::Sending,
                "received" if now - e.at < 1200. => return State::Receiving,
                _ => {}
            }
        }
        return match doing {
            Some("writing") => State::Streaming,
            Some("reasoning") => State::Thinking,
            Some("agents") => State::Orbit,
            Some("tool") => match pulse.and_then(|p| p.tool.as_deref()) {
                Some("command") => State::Running,
                Some("file.read" | "image") => State::Reading,
                Some("file.change") => State::Coding,
                Some("search" | "web") => State::Searching,
                Some("agent") => State::Orbit,
                Some("plan" | "goal") => State::Thinking,
                Some("compaction") => State::Progress,
                _ => State::Working,
            },
            _ => State::Working,
        };
    }
    match event.filter(|e| e.kind == "ended" && now - e.at < 8000.).map(|e| e.status.as_deref()) {
        Some(Some("failed")) => State::Failed,
        Some(Some("interrupted")) | None => State::Idle,
        _ => State::Done,
    }
}

pub(crate) fn faces_publisher(shell: gpui::Entity<Shell>) -> impl gpui::IntoElement {
    use gpui::Styled;
    gpui::canvas(move |_, window, cx| shell.update(cx, |shell, cx| shell.publish_faces(window, cx)), |_, _, _, _| {}).absolute().size_0()
}

/// Deduplicate visible faces. Under load keep the open card and the rows nearest the pointer.
fn chosen(registered: Vec<Drawn>, seen: &HashMap<String, Bounds<Pixels>>, card: Option<Drawn>, pointer: Point<Pixels>) -> Vec<Drawn> {
    let mut shown: Vec<(f32, Drawn)> = Vec::new();
    for d in registered {
        let Some(b) = seen.get(&d.key) else { continue };
        if shown.iter().any(|(_, s)| s.key == d.key) {
            continue;
        }
        // How far the pointer is from the face's box along one axis: nothing inside it.
        let far = |at: Pixels, from: Pixels, across: Pixels| (f32::from(from) - f32::from(at)).max(0.).max(f32::from(at) - f32::from(from) - f32::from(across));
        shown.push((far(pointer.x, b.origin.x, b.size.width).hypot(far(pointer.y, b.origin.y, b.size.height)), d));
    }
    let room = FACES_MAX - usize::from(card.is_some());
    if shown.len() > room {
        shown.sort_by(|a, b| a.0.total_cmp(&b.0));
        shown.truncate(room);
    }
    card.into_iter().chain(shown.into_iter().map(|(_, d)| d)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::helper::Helper;
    use gpui::{TestAppContext, px};
    use serde_json::json;

    /// The real root with `n` of this Mac's Bots in the sidebar, a helper up and a core.
    fn sidebar_of(cx: &mut TestAppContext, n: usize) -> gpui::WindowHandle<Shell> {
        cx.update(crate::app::init_test);
        let bots: Vec<serde_json::Value> = (0..n)
            .map(|i| json!({ "id": format!("bot-{i:02}"), "title": format!("Bot {i}"), "cwd": "/test", "provider": "demo", "state": "completed", "updatedAt": 1000 - i,
                "bot": { "name": format!("Bot {i}"), "label": "", "shape": "blob", "color": "blue" } }))
            .collect();
        cx.add_window(|_, cx| {
            let mut shell = Shell::new(Helper::ready_for_test(), cx);
            let fixture = serde_json::from_value(json!({
                "bootstrap": { "conversations": bots, "approvals": [], "providers": [], "defaultCwd": "/test" },
                "sidebar": { "bots": "sidebar", "width": 260, "pinned": [] },
                "showAll": true,
            }))
            .unwrap();
            shell.load_fixture(fixture);
            shell.core = Some(("http://127.0.0.1:9".into(), "fixture".into()));
            shell
        })
    }

    fn frames(cx: &mut TestAppContext, handle: gpui::WindowHandle<Shell>) {
        for _ in 0..4 {
            handle.update(cx, |_, window, _| window.refresh()).unwrap();
            cx.simulate_display_frame(handle.into());
            cx.run_until_parked();
        }
    }

    /// The registered keys and whether their bounds intersect the visible list.
    fn told(cx: &mut TestAppContext, handle: gpui::WindowHandle<Shell>) -> Vec<(String, bool)> {
        handle
            .update(cx, |shell, _, _| {
                let list = shell.sidebar.drawn_bounds().expect("the list laid out");
                let placed = shell.sidebar.placed.borrow();
                assert!(shell.surfaces.generation("faces").is_none());
                shell.faces.drawn.iter()
                    .map(|f| {
                        let key = f.key.clone();
                        let shown = placed.get(&format!("face:{key}")).is_some_and(|b| b.intersects(&list));
                        (key, shown)
                    })
                    .collect()
            })
            .unwrap()
    }

    #[test]
    fn native_faces_track_only_visible_rows_without_opening_a_page() {
        let mut cx = TestAppContext::single();
        let handle = sidebar_of(&mut cx, 65);
        frames(&mut cx, handle);
        let first = told(&mut cx, handle);
        let keys: std::collections::HashSet<&String> = first.iter().map(|(k, _)| k).collect();
        assert!(!first.is_empty() && first.len() < 65, "{} faces told", first.len());
        assert_eq!(keys.len(), first.len(), "each once");
        assert!(first.iter().all(|(_, shown)| *shown), "only faces the list shows: {first:?}");
        // Scrolled down the list: the faces it shows now, the first ones no longer.
        let list = handle.update(&mut cx, |shell, _, _| shell.sidebar.list_bounds().unwrap()).unwrap();
        let at = list.center();
        for _ in 0..6 {
            let wheel = gpui::ScrollWheelEvent { position: at, delta: gpui::ScrollDelta::Pixels(gpui::point(px(0.), px(-600.))), ..Default::default() };
            gpui::VisualTestContext::from_window(handle.into(), &cx).simulate_event(wheel);
            frames(&mut cx, handle);
        }
        let after = told(&mut cx, handle);
        assert!(!after.is_empty() && after.iter().all(|(_, shown)| *shown), "{after:?}");
        assert!(!after.iter().any(|(k, _)| k == &first[0].0), "the first face is out of sight: {after:?}");
        cx.quit();
    }

    #[test]
    fn native_faces_follow_a_pulse_then_stop_without_a_helper() {
        let mut cx = TestAppContext::single();
        let handle = sidebar_of(&mut cx, 1);
        handle.update(&mut cx, |shell, _, cx| {
            shell.helper = std::sync::Arc::new(Helper::none().0);
            let state = &mut shell.model.as_mut().unwrap().state;
            state.conversations[0].run_id = Some("turn".into());
            state.pulses.insert("bot-00".into(), serde_json::from_value(json!({"doing":"writing", "at":0})).unwrap());
            cx.notify();
        }).unwrap();
        frames(&mut cx, handle);
        cx.executor().advance_clock(Duration::from_millis(650));
        handle.update(&mut cx, |shell, _, cx| {
            assert!(shell.surfaces.generation("faces").is_none());
            let slot = shell.faces.players.values().next().expect("visible Bot has a native player");
            assert_eq!(slot.player.pose().scale, 0., "the writing clip has become three blocks");
            let state = &mut shell.model.as_mut().unwrap().state;
            state.conversations[0].run_id = None;
            state.pulses.clear();
            cx.notify();
        }).unwrap();
        frames(&mut cx, handle);
        cx.executor().advance_clock(Duration::from_secs(3));
        handle.update(&mut cx, |shell, _, _| {
            assert!(shell.faces.players.is_empty());
            assert!(shell.faces.tick.is_none(), "a static face has no timer");
        }).unwrap();
        cx.quit();
    }

    #[test]
    fn native_faces_resolve_tools_and_expire_moments_at_the_web_deadlines() {
        let mut chat: Conversation = serde_json::from_value(json!({
            "id": "b", "title": "Bot", "cwd": "/test", "provider": "demo", "state":"running", "runId":"r", "updatedAt":1
        })).unwrap();
        for (tool, expected) in [
            ("command", State::Running), ("file.read", State::Reading), ("image", State::Reading),
            ("file.change", State::Coding), ("web", State::Searching), ("search", State::Searching),
            ("agent", State::Orbit), ("plan", State::Thinking), ("goal", State::Thinking),
            ("compaction", State::Progress), ("mcp", State::Working), ("unknown", State::Working),
        ] {
            let pulse = serde_json::from_value(json!({"doing":"tool", "at":0, "tool":tool})).unwrap();
            assert_eq!(avatar_state(&chat, Some(&pulse), 0.), expected);
        }
        for (kind, expected, limit) in [("sent", State::Sending, 1600.), ("received", State::Receiving, 1200.)] {
            let pulse = serde_json::from_value(json!({"doing":"writing", "at":0, "event":{"type":kind,"at":0}})).unwrap();
            assert_eq!(avatar_state(&chat, Some(&pulse), limit - 1.), expected);
            assert_eq!(avatar_state(&chat, Some(&pulse), limit), State::Streaming);
            chat.state = RunState::Approval;
            assert_eq!(avatar_state(&chat, Some(&pulse), 0.), State::Waiting);
            chat.state = RunState::Running;
        }
        chat.run_id = None;
        for (status, expected) in [("completed", State::Done), ("failed", State::Failed), ("interrupted", State::Idle)] {
            let pulse = serde_json::from_value(json!({"doing":"idle", "at":0, "event":{"type":"ended","at":0,"status":status}})).unwrap();
            assert_eq!(avatar_state(&chat, Some(&pulse), 7999.), expected);
            assert_eq!(avatar_state(&chat, Some(&pulse), 8000.), State::Idle);
        }
    }

    fn drawn(key: &str) -> Drawn {
        Drawn { key: key.into(), conversation: key.into(), size: 36., follows: true }
    }

    #[test]
    fn native_faces_prioritize_the_card_and_nearest_rows() {
        let rows: Vec<Drawn> = (0..100).map(|i| drawn(&format!("row:{i}"))).collect();
        let seen: HashMap<String, Bounds<Pixels>> = (0..100).filter(|i| i % 10 != 9).map(|i| (format!("row:{i}"), Bounds::new(gpui::point(px(16.), px(48. * i as f32)), gpui::size(px(36.), px(36.))))).collect();
        let mut registered = rows.clone();
        registered.push(drawn("row:50"));
        let card = Drawn { key: "card:x".into(), conversation: "x".into(), size: 18., follows: false };
        let pointer = gpui::point(px(30.), px(48. * 50. + 10.));
        let told = chosen(registered.clone(), &seen, Some(card), pointer);
        assert_eq!(told.len(), FACES_MAX);
        assert_eq!((told[0].key.as_str(), told[1].key.as_str()), ("card:x", "row:50"));
        let keys: Vec<&str> = told.iter().map(|d| d.key.as_str()).collect();
        assert_eq!(keys.iter().collect::<std::collections::HashSet<_>>().len(), keys.len(), "each once");
        assert!(keys.iter().all(|k| *k == "card:x" || seen.contains_key(*k)), "only faces in sight");
        // Those left out are the farthest from the pointer.
        let far = |k: &str| (k.trim_start_matches("row:").parse::<f32>().unwrap() - 50.).abs();
        let kept = keys[1..].iter().map(|k| far(k)).fold(0., f32::max);
        let left = seen.keys().filter(|k| !keys.contains(&k.as_str())).map(|k| far(k)).fold(f32::INFINITY, f32::min);
        assert!(kept <= left, "kept up to {kept} rows away, left out from {left}");
        // Within the limit, every face in sight, as drawn.
        let few = chosen(rows[..20].to_vec(), &seen, None, pointer);
        assert_eq!(few.len(), 18);
    }

}
