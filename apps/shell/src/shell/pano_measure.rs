//! Check-window observations. Nothing here asks for a paint, changes focus or sends page input.
use super::Shell;
use crate::{broker::model::ComputerEntry, front::{ChatKey, Front}, model::CHAT_TAB, pano::Step, sidebar::{Event, Frame, merged::Source}};
use gpui::App;
use serde_json::{Value, json};
use std::{cell::RefCell, rc::Rc, sync::atomic::Ordering, time::{Instant, SystemTime, UNIX_EPOCH}};

pub(crate) fn enabled() -> bool {
    static ON: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ON.get_or_init(|| crate::shield::enabled() && std::env::var("CADREGA_CHECK_P3_MEASURE").as_deref() == Ok("1"))
}

fn clock_ms() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs_f64() * 1000.
}

fn say(line: Value) {
    write_record(libc::STDERR_FILENO, "p3.measure", &line);
}

/// Only the verification window calls this. Every stage travels in the same atomic log.
pub(crate) fn wheel(stage: &str, data: Value) {
    say(json!({"v":1,"event":"wheel","at_ms":clock_ms(),"stage":stage,"data":data}));
}

fn write_record(fd: std::os::fd::RawFd, prefix: &str, line: &Value) {
    // The two helpers share this log. Formatting into stderr itself splits one record
    // across writes, even with Rust's process-local stderr lock.
    let record = format!("{prefix} {line}\n");
    unsafe { libc::write(fd, record.as_ptr().cast(), record.len()) };
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Motion { Open, Cross, Close }

impl Motion {
    fn name(self) -> &'static str {
        match self { Self::Open => "open", Self::Cross => "cross", Self::Close => "close" }
    }
}

// Render supplies the spring values it actually placed. The timestamp belongs to paint.
#[derive(Clone, Copy, Default)]
pub(super) struct Paint {
    p: f32,
    open_rest: bool,
    closed: bool,
    crossed: f32,
    cross_rest: bool,
}

impl Paint {
    pub(super) fn of(step: Option<&Step>, landed: bool, crossing: bool) -> Self {
        let Some(s) = step else { return Self { closed: true, cross_rest: true, ..Self::default() } };
        Self {
            p: if landed { 0. } else { s.p },
            open_rest: s.target > 0. && s.rest,
            closed: landed,
            crossed: s.cross.as_ref().map_or(1., |c| (1. - c.c).max(c.coming)),
            cross_rest: !crossing,
        }
    }
}

struct Trace {
    id: u64,
    kind: Motion,
    start: Instant,
    initial: f32,
    tick: u64,
    first_move: Option<u64>,
    // Microseconds from the handler, and the period if the display link ticked since last sample.
    frames: Vec<(u64, Option<u64>)>,
}

impl Trace {
    fn paint(&mut self, frame: Paint, us: u64, tick: u64, period: u64) -> bool {
        let moved = match self.kind { Motion::Cross => frame.crossed > 0., _ => frame.p != self.initial };
        if moved { self.first_move.get_or_insert(us); }
        self.frames.push((us, (tick != self.tick && period > 0).then_some(period)));
        self.tick = tick;
        match self.kind { Motion::Open => frame.open_rest, Motion::Cross => frame.cross_rest, Motion::Close => frame.closed }
    }

    fn finish(&self, status: &str) {
        say(json!({"v": 1, "event":"motion-end", "seq":self.id, "status":status,
            "first_move_us":self.first_move, "paints":self.frames}));
    }
}

#[derive(Default)]
struct Samples {
    seq: u64,
    // Only the destinations the shielded window's script will actually browse to.
    catalog: std::collections::BTreeMap<ChatKey, Value>,
    // Opening/closing and crossing have independent springs and can overlap.
    flight: Option<Trace>,
    cross: Option<Trace>,
    // The last space picked, including whether its page/reader was warm before previewing.
    preview: Option<(Front, Front, Value)>,
}

#[derive(Default, Clone)]
pub(super) struct Probe(Rc<RefCell<Samples>>);

impl Probe {
    pub(super) fn installed() -> Option<Self> { enabled().then(Self::default) }

    pub(super) fn catalog(&self, frame: &Frame, sources: &[Source], active: &[ChatKey], walk: &[ChatKey], spaces: &[Front]) {
        for (key, last) in &mut self.0.borrow_mut().catalog {
            let source = sources.iter().find(|s| &s.computer == key.computer());
            let row = source.and_then(|s| s.conversations.iter().find(|c| c.id == key.id()).map(|c| (s, c)));
            let status = row.map(|(s, c)| cadrega_sidebar::sidebar_status(c, &s.attention, s.held).id());
            let reading = catalog_facts(key, frame.conversations, frame.entries);
            let value = json!({"row":reading, "source":source.is_some(), "sidebar_status":status,
                "source_waiting":source.map(|s| s.attention.contains(key.id())),
                "source_archived":source.map(|s| s.state.archived.iter().any(|id| id == key.id())),
                "active_at":active.iter().position(|k| k == key), "walk_at":walk.iter().position(|k| k == key),
                "space_at":spaces.iter().position(|f| f.chat() == Some(key))});
            if *last != value {
                write_record(libc::STDERR_FILENO, "p3.catalog", &json!({"v":1,"at_ms":clock_ms(),"target":key.text(),"refresh":value}));
                *last = value;
            }
        }
    }

    fn motion(&self, kind: Motion, from: &Front, to: &Front, ready: Value, initial: f32, start: Instant) {
        let mut samples = self.0.borrow_mut();
        samples.seq += 1;
        let seq = samples.seq;
        match kind {
            Motion::Open => samples.preview = None,
            Motion::Cross => samples.preview = Some((from.clone(), to.clone(), ready.clone())),
            Motion::Close => (),
        }
        let slot = if kind == Motion::Cross { &mut samples.cross } else { &mut samples.flight };
        if let Some(previous) = slot.take() { previous.finish("interrupted"); }
        *slot = Some(Trace { id:seq, kind, start, initial, tick:crate::refresh::TICKS.load(Ordering::Relaxed),
            first_move:None, frames:Vec::new() });
        say(json!({"v":1, "event":"motion", "seq":seq, "motion":kind.name(), "at_ms":clock_ms(),
            "from":from.text(), "to":to.text(), "ready":ready}));
    }

    pub(super) fn painting(&self) -> bool {
        let samples = self.0.borrow();
        samples.flight.is_some() || samples.cross.is_some()
    }

    pub(super) fn painted(&self, frame: Paint) {
        let now = Instant::now();
        let tick = crate::refresh::TICKS.load(Ordering::Relaxed);
        let period = crate::refresh::PERIOD_US.load(Ordering::Relaxed);
        let mut samples = self.0.borrow_mut();
        let Samples { flight, cross, .. } = &mut *samples;
        for slot in [flight, cross] {
            if let Some(trace) = slot {
                let us = now.saturating_duration_since(trace.start).as_micros() as u64;
                if trace.paint(frame, us, tick, period) {
                    trace.finish("landed");
                    *slot = None;
                }
            }
        }
    }
}

/// The broker row as it stands in this window, including a partial or cached catalog.
/// No title, directory, message or connection data enters the check log.
fn catalog_facts(key: &ChatKey, local: &[cadrega_core_client::Conversation], entries: &[ComputerEntry]) -> Value {
    let entry = key.computer().pin().and_then(|pin| entries.iter().find(|e| &e.pin == pin));
    let rows = if key.computer().is_here() { local } else { entry.map_or(&[][..], |e| e.rows.as_slice()) };
    let chat = rows.iter().find(|c| c.id == key.id());
    json!({"count":rows.len(), "total":entry.map(|e| e.total), "live":entry.map(|e| e.live),
        "state":chat.map(|c| format!("{:?}",c.state).to_lowercase()), "run":chat.is_some_and(|c| cadrega_sidebar::run_id(c).is_some()),
        "waiting":entry.map(|e| e.waiting.contains(key.id())), "archived":entry.map(|e| e.archived.contains(key.id())),
        "hidden_started":chat.is_some_and(|c| c.is_hidden_started()), "bot":chat.is_some_and(|c| c.bot.is_some())})
}

impl Shell {
    pub(crate) fn measure_catalog_targets(&self, keys: std::collections::BTreeSet<ChatKey>) {
        if let Some(p) = &self.pano_probe {
            p.0.borrow_mut().catalog = keys.into_iter().map(|key| (key, Value::Null)).collect();
        }
    }

    pub(crate) fn catalog_sample(&self) -> Value {
        let Some(probe) = &self.pano_probe else { return Value::Null };
        let here = self.model.as_ref().map_or(&[][..], |m| m.state.conversations.as_slice());
        Value::Array(probe.0.borrow().catalog.iter().map(|(key, refresh)| {
            json!({"target":key.text(), "now":catalog_facts(key, here, self.paired_entries()), "refresh":refresh,
                "drawn_at":self.drawn_spaces().iter().position(|f| f.chat() == Some(key))})
        }).collect())
    }
    fn probe_ready(&self, to: &Front, cx: &App) -> Value {
        let reader = to.chat().and_then(|key| self.timeline_of(key));
        json!({"page": self.surfaces.is_ready(&self.column_surface(to)) && self.page_key(to).is_some(),
            "reader": reader.is_some_and(|(entity, id)| entity.read(cx).can_draw(id))})
    }

    pub(super) fn measure_motion(&self, kind: Motion, to: &Front, cx: &App) {
        if let Some(p) = &self.pano_probe {
            let now = Instant::now();
            p.motion(kind, &self.current, to, self.probe_ready(to, cx),
                self.pano.as_ref().map_or(0., |p| p.progress()), now);
        }
    }

    fn measure_choice(&self, to: &Front, how: &str, at: f64, cx: &App) {
        let Some(probe) = &self.pano_probe else { return };
        let mut s = probe.0.borrow_mut();
        s.seq += 1;
        let preview = s.preview.as_ref().filter(|(_, dest, _)| how != "sidebar" && dest == to);
        say(json!({"v":1, "event":"choice", "seq":s.seq, "at_ms":at, "how":how,
            "from":preview.map_or(&self.current, |(from,_,_)| from).text(), "to":to.text(),
            "preview_ready":preview.map(|(_,_,ready)| ready), "ready":self.probe_ready(to, cx)}));
    }

    pub(crate) fn measure_row(&self, event: &Event, cx: &App) {
        if self.pano_probe.is_none() { return }
        let at = clock_ms();
        let to = match event {
            Event::Select(id) => Front::here(id),
            Event::SelectPaired(key) => Some(Front::Chat(key.clone())),
            _ => None,
        };
        if let Some(to) = to { self.measure_choice(&to, "sidebar", at, cx); }
    }

    pub(super) fn measure_close(&self, tab: Option<&str>, cx: &App) {
        let Some(probe) = &self.pano_probe else { return };
        if !self.pano_is_open() { return }
        let at = clock_ms();
        if tab == Some(CHAT_TAB) || (tab.is_none() && probe.0.borrow().preview.is_some()) {
            self.measure_choice(&self.current, if tab.is_some() { "window" } else { "close" }, at, cx);
        }
        self.measure_motion(Motion::Close, &self.current, cx);
    }
}

// No content from the keyboard or the draft enters these records.
pub(crate) fn attempt() {
    if enabled() { say(json!({"v":1, "event":"attempt", "at_ms":clock_ms()})); }
}

pub(crate) fn dropped(id: &str, gesture: &str) {
    if enabled() { say(json!({"v":1, "event":"drop", "at_ms":clock_ms(), "page":id, "gesture":gesture})); }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_measurement_is_written_as_one_complete_newline_terminated_record() {
        use std::{io::Read, os::{fd::AsRawFd, unix::net::UnixStream}};
        let (writer, mut reader) = UnixStream::pair().unwrap();
        let value = json!({"event":"motion-end", "paints":vec![(8311, 8333); 512]});
        write_record(writer.as_raw_fd(), "p3.measure", &value);
        drop(writer);
        let mut record = String::new();
        reader.read_to_string(&mut record).unwrap();
        assert_eq!(record, format!("p3.measure {value}\n"));
    }

    #[test]
    fn painted_frames_include_the_hold_and_only_fresh_display_periods() {
        let mut opening = Trace { id:1, kind:Motion::Open, start:Instant::now(), initial:0.,
            tick:4, first_move:None, frames:vec![] };
        assert!(!opening.paint(Paint::default(), 100, 4, 16667));
        assert!(!opening.paint(Paint { p:0.5, ..Paint::default() }, 8500, 5, 8333));
        assert!(opening.paint(Paint { p:1., open_rest:true, ..Paint::default() }, 25170, 7, 16667));
        assert_eq!(opening.first_move, Some(8500));
        assert_eq!(opening.frames, [(100,None),(8500,Some(8333)),(25170,Some(16667))]);
    }
    #[test]
    fn a_cross_does_not_end_when_the_opening_rests() {
        let mut cross = Trace { id:2, kind:Motion::Cross, start:Instant::now(), initial:1.,
            tick:0, first_move:None, frames:vec![] };
        assert!(!cross.paint(Paint { open_rest:true, p:1., ..Paint::default() }, 10, 1, 8333));
        assert!(cross.paint(Paint { cross_rest:true, crossed:1., ..Paint::default() }, 100, 2, 8333));
        assert_eq!(cross.first_move, Some(100));
    }
}
