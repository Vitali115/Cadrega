//! The panel's edge as it opens and closes beside the chat (workspaceMotion.ts): a critically
//! damped spring on the panel's width, ω 45 opening (most of the way in its first frames),
//! 60 closing (gone in about 130 ms), the chat's column following it frame by frame. Opening,
//! the panel's page is laid out at its final width against the workspace's far side and the
//! edge uncovers it, the strip riding the edge laid out at the width shown; closing, the panel
//! goes with the edge, empty. To the full view and back, ω 25: the panel reflows at the width
//! shown; the chat keeps the width it has beside the panel, and with a tool in front its column
//! goes down as the floating card comes up (shell.rs `place_home`), the other way coming back.
//! At once, as in the web build: a change of chat, the divider dragged, a change of width while
//! open.
use crate::layout::{Moving, PANEL_EDGE, View};
use crate::shell::Shell;
use gpui::Window;
use std::time::Instant;

/// Where the edge goes, as the panel's state says.
#[derive(Clone, Debug, PartialEq)]
struct Target {
    owner: String,
    open: bool,
    full: bool,
    width: f32,
}

#[derive(Clone, Copy, Debug)]
struct Spring {
    from: f32,
    to: f32,
    at: Instant,
    v0: f32,
    /// ω, per millisecond.
    w: f32,
}

impl Spring {
    fn value_at(&self, ms: f32) -> f32 {
        let dt = ms.max(0.);
        let a = self.from - self.to;
        self.to + (a + (self.v0 + self.w * a) * dt) * (-self.w * dt).exp()
    }
    fn ms(&self, now: Instant) -> f32 {
        now.saturating_duration_since(self.at).as_secs_f32() * 1000.
    }
    fn value(&self, now: Instant) -> f32 {
        self.value_at(self.ms(now))
    }
    /// Points a millisecond.
    fn velocity(&self, now: Instant) -> f32 {
        let t = self.ms(now);
        if t > 0. { self.value_at(t + 0.5) - self.value_at(t - 0.5) } else { 0. }
    }
    fn settled(&self, now: Instant) -> bool {
        let t = self.ms(now);
        t > 40. && (self.value_at(t) - self.to).abs() < 0.5 && self.velocity(now).abs() < 0.01
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
enum Kind {
    Open,
    Close,
    Full,
    #[default]
    Still,
}

#[derive(Default)]
pub struct Edge {
    last: Option<Target>,
    spring: Option<Spring>,
    kind: Kind,
    /// The width the page is laid out at while it moves (`--workspace-target`).
    laid: f32,
    /// The chat's width as the full view began (`--chat-width`).
    chat_laid: f32,
}

impl Edge {
    /// The panel's state now (`to_px` its width in points as laid out, open or not), as the
    /// web build's `go`; `immediate`: the divider is being dragged.
    fn go(&mut self, target: Target, to_px: impl Fn(&Target) -> f32, workspace: f32, immediate: bool, now: Instant) {
        if self.last.as_ref() == Some(&target) {
            return;
        }
        let previous = self.last.replace(target.clone());
        let to = to_px(&target);
        let from = match (&self.spring, &previous) {
            (Some(s), _) => s.value(now),
            (None, Some(p)) => to_px(p),
            (None, None) => to,
        };
        let opening = previous.as_ref().is_none_or(|p| !p.open) || from < 1.;
        let was_full = previous.as_ref().is_some_and(|p| p.open && p.full);
        // Back from the full view the way it came (the card goes, the chat's column comes up),
        // no longer at once.
        let kind = if !target.open {
            Kind::Close
        } else if target.full || was_full {
            Kind::Full
        } else if opening {
            Kind::Open
        } else {
            Kind::Still
        };
        let jump = previous.as_ref().is_some_and(|p| p.owner != target.owner);
        if immediate || jump || previous.is_none() || (to - from).abs() < 1. || (kind == Kind::Still && self.kind == Kind::Still) {
            self.stop();
            return;
        }
        let omega = match kind {
            Kind::Close => 60.,
            Kind::Full => 25.,
            _ => 45.,
        };
        let v0 = self.spring.map_or(0., |s| s.velocity(now));
        self.spring = Some(Spring { from, to, at: now, v0, w: omega / 1000. });
        let kind = if kind == Kind::Still { Kind::Open } else { kind };
        if self.kind != kind {
            self.kind = kind;
            self.laid = to;
        }
        // The chat's width beside the panel, going or coming back: the narrower panel's.
        if kind == Kind::Full {
            self.chat_laid = (workspace - from.min(to)).max(0.).round();
        }
    }

    fn stop(&mut self) {
        self.spring = None;
        self.kind = Kind::Still;
    }

    /// Where the edge is this frame; none once it rests.
    fn moving(&mut self, now: Instant) -> Option<Moving> {
        let s = self.spring?;
        let held = held();
        if held.is_none() && s.settled(now) {
            self.stop();
            return None;
        }
        let full = self.kind == Kind::Full;
        let basis = held.map_or_else(|| s.value(now), |k| s.from + (s.to - s.from) * k);
        Some(Moving { basis: basis.max(0.), laid: if self.kind == Kind::Open { self.laid } else { 0. }, full, chat_laid: self.chat_laid })
    }
}

/// `CADREGA_EDGE_AT=<k>` (the checks' pictures): every motion of the edge held `k` of its way.
fn held() -> Option<f32> {
    static HELD: std::sync::OnceLock<Option<f32>> = std::sync::OnceLock::new();
    *HELD.get_or_init(|| std::env::var("CADREGA_EDGE_AT").ok().and_then(|v| v.parse::<f32>().ok()))
}

impl Shell {
    /// Once a frame, before the chat in front is laid out: its panel's edge told where the
    /// panel's state puts it, and where it is on its way (`frame_for` reads it).
    pub(crate) fn step_panel_edge(&mut self, window: &mut Window) {
        // Not before the workspace is known: the panel as it first comes is where it is.
        if self.model.as_ref().is_none_or(|m| m.workspace.is_none()) {
            return;
        }
        let Some(owner) = self.current.local().map(str::to_string) else { return };
        let (mut frame, panel) = self.frame_for(&self.current.clone());
        frame.moving = None;
        let target = Target { owner, open: panel.open, full: panel.full, width: frame.panel };
        // Its width as the layout gives it, open beside the chat.
        let to_px = |t: &Target| {
            if !t.open {
                return 0.;
            }
            let regions = crate::layout::Frame { panel_open: true, view: if t.full { View::Full } else { View::Side }, panel: t.width, moving: None, chrome: None, ..frame }.regions();
            regions.body.map_or(0., |b| b.w + PANEL_EDGE)
        };
        let now = Instant::now();
        let workspace = frame.regions().workspace.w;
        // With macOS's Reduce Motion the panel is where it goes at once, as the web build's
        // under `prefers-reduced-motion` (workspaceMotion.ts); asked as its state changes.
        let at_once = self.panel_width.is_some() || (self.panel.edge.last.as_ref() != Some(&target) && crate::motion::reduced());
        self.panel.edge.go(target, to_px, workspace, at_once, now);
        self.panel.moving = self.panel.edge.moving(now);
        if let Some(m) = self.panel.moving {
            crate::motion::dump("panel", self.panel.edge.spring.map_or(now, |s| s.at), m.basis);
            window.request_animation_frame();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn target(open: bool) -> Target {
        Target { owner: "a".into(), open, full: false, width: 600. }
    }

    #[test]
    fn the_edge_opens_on_a_spring_and_closes_faster() {
        let px = |t: &Target| if t.open { 600. } else { 0. };
        let mut e = Edge::default();
        let t0 = Instant::now();
        // The first state is where it is.
        e.go(target(false), px, 1150., false, t0);
        assert!(e.moving(t0).is_none());
        e.go(target(true), px, 1150., false, t0);
        let m = e.moving(t0 + Duration::from_millis(16)).unwrap();
        // ω 45, critically damped: (1 + ωt) e^-ωt of the way left after 16 ms.
        let left = (1. + 0.045 * 16.) * (-0.045f32 * 16.).exp();
        assert!((m.basis - 600. * (1. - left)).abs() < 0.5 && m.laid == 600., "{m:?}");
        assert!(e.moving(t0 + Duration::from_millis(400)).is_none());
        // Closing: empty, and nearly gone by 130 ms.
        let t1 = t0 + Duration::from_millis(500);
        e.go(target(false), px, 1150., false, t1);
        let m = e.moving(t1 + Duration::from_millis(16)).unwrap();
        assert_eq!(m.laid, 0.);
        assert!(e.moving(t1 + Duration::from_millis(130)).is_none_or(|m| m.basis < 15.));
        // To the full view on ω 25, the chat keeping the width it had.
        let t2 = t1 + Duration::from_millis(400);
        e.go(target(true), px, 1150., false, t2);
        e.moving(t2 + Duration::from_millis(400));
        e.go(Target { full: true, ..target(true) }, |t| if t.full { 1150. } else if t.open { 600. } else { 0. }, 1150., false, t2 + Duration::from_millis(500));
        let m = e.moving(t2 + Duration::from_millis(516)).unwrap();
        assert!(m.full && m.chat_laid == 550. && m.basis > 600. && m.basis < 700., "{m:?}");
        // Back from it the way it came, the chat keeping the width it will have beside the panel.
        e.go(target(true), px, 1150., false, t2 + Duration::from_millis(520));
        let m = e.moving(t2 + Duration::from_millis(536)).unwrap();
        assert!(m.full && m.chat_laid == 550., "{m:?}");
        assert!(e.moving(t2 + Duration::from_millis(1100)).is_none());
        // A change of chat is at once.
        e.go(Target { owner: "b".into(), ..target(true) }, px, 1150., false, t1 + Duration::from_millis(600));
        assert!(e.moving(t1 + Duration::from_millis(616)).is_none());
    }
}
