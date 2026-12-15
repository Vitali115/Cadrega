//! Projects put in order by hand (Sidebar.tsx `beginDrag`): a folder's header is the handle and
//! six points arm the drag; the folder follows the pointer up and down within the list, at 0.8
//! and over the others, which hold still; a line in the gap marks where it lands, a hollow cap
//! on its leading end (sidebar.css `.sb-drop-line`); let go, the new order goes: this Mac's
//! folders as `projects.order`, a paired Computer's places among them to this window's
//! presentation (merged.rs `dropped`). The end of a drag is no click: the folder does not fold.
//!
//! In «Per computer» a folder moves among its own Computer's, and a paired Computer's group is
//! put in order by its header the same way (this window's presentation, `Present::Order`).
use super::{Event, Ink, Shell};
use crate::computers_view::Present;
use gpui::{AnyElement, BoxShadow, Context, DispatchPhase, IntoElement, MouseMoveEvent, MouseUpEvent, ParentElement, Styled, Window, canvas, div, point, px, rgb, rgba};

const ARM: f32 = 6.;

/// What is held: a project folder, or a paired Computer's group of «Per computer».
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Held {
    Folder,
    Computer,
}

pub struct ProjectDrag {
    /// The one held: a folder's key in the window (merged.rs `Group::key`), or a Computer's pin.
    id: String,
    held: Held,
    start_y: f32,
    /// Each one's box (top, height) as the press found them, in the list's order.
    rects: Vec<(f32, f32)>,
    order: Vec<String>,
    from: usize,
    dy: f32,
    over: usize,
    active: bool,
}

/// What a project's group shows while one is dragged.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Mark {
    /// The folder in hand, `dy` off its place.
    Moving(f32),
    /// The slot it lands in: before this folder, or after it.
    Before,
    After,
}

impl ProjectDrag {
    /// Where the pointer is now: past the six points, the folder follows it within the list.
    fn moved(&mut self, y: f32) -> bool {
        let dy = y - self.start_y;
        if !self.active && dy.abs() < ARM {
            return false;
        }
        self.active = true;
        let (first, last, me) = (self.rects[0], self.rects[self.rects.len() - 1], self.rects[self.from]);
        let (min, max) = (first.0 - me.0, (last.0 + last.1) - (me.0 + me.1));
        self.dy = dy.clamp(min, max.max(min));
        let centre = me.0 + me.1 / 2. + self.dy;
        // The landing index: the other folders above the dragged one's centre.
        self.over = self.rects.iter().enumerate().filter(|(i, r)| *i != self.from && centre > r.0 + r.1 / 2.).count();
        true
    }

    /// The new order, if it lands elsewhere.
    fn landed(&self) -> Option<Vec<String>> {
        if !self.active || self.over == self.from {
            return None;
        }
        let mut order = self.order.clone();
        let moved = order.remove(self.from);
        order.insert(self.over, moved);
        Some(order)
    }

    /// What the one with this key shows meanwhile (nothing for one not among those moved).
    pub fn mark(&self, id: &str) -> Option<Mark> {
        if !self.active {
            return None;
        }
        if id == self.id {
            return Some(Mark::Moving(self.dy));
        }
        let index = self.order.iter().position(|k| k == id)?;
        (self.over != self.from && self.over == index).then_some(if self.over > self.from { Mark::After } else { Mark::Before })
    }
}

impl Shell {
    /// A folder's header pressed: its drag armed, the boxes of those it moves among as they are
    /// now (every folder of the list; in «Per computer» its own Computer's).
    pub(crate) fn press_project(&mut self, key: &str, y: f32) {
        let projects = &self.sidebar.projects;
        let Some(pressed) = projects.iter().find(|f| f.key == key) else { return };
        let apart = self.sidebar.drawn_by_computer;
        let keys: Vec<String> = projects.iter().filter(|f| !apart || f.computer == pressed.computer).map(|f| f.key.clone()).collect();
        self.arm(Held::Folder, key, keys, "project-box", y);
    }

    /// A paired Computer's group header pressed, in «Per computer»: its drag armed among the others.
    pub(crate) fn press_computer(&mut self, pin: &str, y: f32) {
        let keys = self.sidebar.computer_headers.clone();
        self.arm(Held::Computer, pin, keys, "computer-box", y);
    }

    fn arm(&mut self, held: Held, id: &str, order: Vec<String>, boxes: &str, y: f32) {
        let placed = self.sidebar.placed.borrow();
        let rects: Option<Vec<(f32, f32)>> = order.iter().map(|k| placed.get(&format!("{boxes}:{k}")).map(|b| (f32::from(b.origin.y), f32::from(b.size.height)))).collect();
        let (Some(rects), Some(from)) = (rects, order.iter().position(|k| k == id)) else { return };
        drop(placed);
        self.sidebar.project_drag = Some(ProjectDrag { id: id.to_string(), held, start_y: y, rects, order, from, dy: 0., over: from, active: false });
    }

    /// A folder's header clicked: none when a drag just ended on it.
    pub(crate) fn project_click_after_drag(&mut self) -> bool {
        std::mem::take(&mut self.sidebar.drag_ended)
    }

    fn project_moved(&mut self, y: f32, cx: &mut Context<Self>) {
        let Some(drag) = self.sidebar.project_drag.as_mut() else { return };
        let armed = drag.active;
        if drag.moved(y) {
            if !armed {
                self.sidebar.cards.remove(cx);
            }
            cx.notify();
        }
    }

    /// A hold whose release the window never heard: the folder is back where it was, the
    /// order as it is.
    fn project_let_be(&mut self, cx: &mut Context<Self>) {
        if self.sidebar.project_drag.take().is_some_and(|drag| drag.active) {
            cx.notify();
        }
    }

    fn project_let_go(&mut self, cx: &mut Context<Self>) {
        let Some(drag) = self.sidebar.project_drag.take() else { return };
        if !drag.active {
            return;
        }
        self.sidebar.drag_ended = true;
        if let Some(order) = drag.landed() {
            match drag.held {
                Held::Computer => {
                    let pins = order.iter().filter_map(|p| crate::front::Pin::new(p)).collect();
                    self.sidebar_event(Event::Present(Present::Order(pins)), cx);
                }
                Held::Folder => self.folders_dropped(&order, cx),
            }
        }
        cx.notify();
    }

    /// Folders dropped in a new order (their keys): this Mac's order to its core, by its own
    /// folders' paths only; a paired Computer's places to this window's presentation.
    fn folders_dropped(&mut self, order: &[String], cx: &mut Context<Self>) {
        let folders: Vec<super::merged::Folder> = order.iter().filter_map(|k| self.sidebar.projects.iter().find(|f| f.key == *k).cloned()).collect();
        let positions = self.sidebar.computers.positions.clone();
        let (op, slots) = match folders.first().map(|f| f.computer.clone()) {
            Some(crate::front::Computer::Paired(pin)) if self.sidebar.drawn_by_computer => {
                let cwds: Vec<String> = folders.iter().map(|f| f.cwd.clone()).collect();
                (None, Some(super::merged::dropped_within(&pin, &cwds, &positions)))
            }
            _ => {
                let pinned = self.model.as_ref().and_then(|m| m.sidebar.as_ref()).map(|s| s.pinned_projects.clone()).unwrap_or_default();
                super::merged::dropped(&folders, &pinned, &positions)
            }
        };
        if let Some(op) = op {
            self.sidebar_event(Event::Arrange(op), cx);
        }
        if let Some(slots) = slots {
            self.sidebar_event(Event::Present(Present::Positions(slots)), cx);
        }
    }
}

/// While a folder's header is held: the pointer followed anywhere in the window.
pub fn follow(cx: &mut Context<Shell>) -> AnyElement {
    let entity = cx.entity();
    canvas(
        |_, _, _| (),
        move |_, _, window: &mut Window, _| {
            let moved = entity.clone();
            window.on_mouse_event(move |e: &MouseMoveEvent, phase, _, cx| {
                if phase == DispatchPhase::Capture {
                    moved.update(cx, |shell, cx| if crate::shell::let_go_unheard(e) { shell.project_let_be(cx) } else { shell.project_moved(f32::from(e.position.y), cx) });
                }
            });
            let up = entity.clone();
            window.on_mouse_event(move |_: &MouseUpEvent, phase, _, cx| {
                if phase == DispatchPhase::Capture {
                    up.update(cx, |shell, cx| shell.project_let_go(cx));
                }
            });
        },
    )
    .absolute()
    .size_0()
    .into_any_element()
}

/// The landing line, in the gap before or after a folder (`.sb-drop-line`).
pub fn line(mark: Mark, ink: &Ink) -> AnyElement {
    let ink_line = rgb(0xfcfcfc);
    let cap = div()
        .absolute()
        .left(px(-1.))
        .top(px(1. - 3.))
        .size(px(6.))
        .rounded_full()
        .border(px(1.5))
        .border_color(ink_line)
        .bg(ink.card);
    let d = div()
        .absolute()
        .left(px(4.))
        .right(px(4.))
        .h(px(2.))
        .rounded_full()
        .bg(ink_line)
        .shadow(vec![BoxShadow { color: rgba(0xfcfcfc24).into(), offset: point(px(0.), px(0.)), blur_radius: px(0.), spread_radius: px(3.) }])
        .child(cap);
    match mark {
        Mark::After => d.bottom(px(-8.)),
        _ => d.top(px(-8.)),
    }
    .into_any_element()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_lands_where_its_centre_is() {
        let mut d = ProjectDrag {
            id: "b".into(),
            held: Held::Folder,
            start_y: 100.,
            rects: vec![(0., 80.), (94., 40.), (148., 120.)],
            order: vec!["a".into(), "b".into(), "c".into()],
            from: 1,
            dy: 0.,
            over: 1,
            active: false,
        };
        // Five points are not a drag.
        assert!(!d.moved(105.) && d.mark("b").is_none());
        // Down past the last one's middle: after it, held within the list.
        assert!(d.moved(400.));
        assert_eq!((d.dy, d.over), (268. - 134., 2));
        assert_eq!(d.mark("c"), Some(Mark::After));
        assert_eq!(d.mark("b"), Some(Mark::Moving(134.)));
        assert_eq!(d.landed().unwrap(), ["a", "c", "b"]);
        // Up to the top: before the first.
        d.moved(-100.);
        assert_eq!((d.over, d.mark("a")), (0, Some(Mark::Before)));
        assert_eq!(d.landed().unwrap(), ["b", "a", "c"]);
    }
}
