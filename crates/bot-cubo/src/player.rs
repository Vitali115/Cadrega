//! State entry, interruptible clip blending, gaze interpolation and the handoff to a still.
use super::*;
impl State {
    /// Number of clips cycled on successive entries to this state.
    pub fn variants(self) -> u32 {
        match self {
            Self::Idle | Self::Progress => 2,
            Self::Done => 4,
            Self::Failed => 3,
            _ => 1,
        }
    }
    fn duration(self, v: u32) -> Option<f64> {
        match (self, v) {
            (Self::Done, 3) => Some(2.2),
            (Self::Done, _) => Some(2.1),
            (Self::Sending, _) => Some(1.6),
            (Self::Receiving, _) => Some(1.2),
            (Self::Failed, 1) => Some(4.4),
            (Self::Failed, 2) => Some(5.),
            _ => None,
        }
    }
    fn blend(self) -> f64 {
        match self {
            Self::Waiting => 0.45,
            Self::Thinking => 0.5,
            Self::Failed => 0.12,
            Self::Progress => 0.4,
            _ => 0.32,
        }
    }
    fn follows(self, v: u32) -> f64 {
        match self {
            Self::Idle => 1.,
            Self::Waiting => 0.35,
            Self::Streaming | Self::Working => 0.2,
            Self::Thinking | Self::Reading | Self::Coding => 0.12,
            Self::Progress => 0.1,
            Self::Sending | Self::Receiving => 0.,
            Self::Done => {
                if v == 0 || v == 3 {
                    0.25
                } else {
                    0.2
                }
            }
            Self::Failed if v == 2 => 0.1,
            _ => 0.15,
        }
    }
    fn blink_in(self) -> bool {
        !matches!(
            self,
            Self::Working | Self::Done | Self::Failed | Self::Sending | Self::Receiving
        )
    }
}
/// A live sidebar face. A caller supplies elapsed *visible* time, state changes and local gaze.
pub struct Player {
    persona: Persona,
    time: f64,
    since: f64,
    requested: State,
    state: State,
    variant: u32,
    entries: [u32; 15],
    origin: Option<Pose>,
    active: bool,
    settle_until: f64,
    return_from: Option<(f64, Pose)>,
    target: Option<V>,
    gaze: [f64; 3],
    gaze_from: [f64; 3],
    gaze_since: f64,
    follow_from: f64,
}
impl Player {
    pub fn new(face: Face, seed: u32) -> Self {
        Self {
            persona: Persona::new(face, seed),
            time: 0.,
            since: 0.,
            requested: State::Idle,
            state: State::Idle,
            variant: 0,
            entries: [0; 15],
            origin: None,
            active: false,
            settle_until: 0.,
            return_from: None,
            target: None,
            gaze: [0.; 3],
            gaze_from: [0.; 3],
            gaze_since: -1.,
            follow_from: 0.,
        }
    }
    pub fn face(&self) -> Face {
        self.persona.face
    }
    fn enter(&mut self, state: State) {
        self.state = state;
        let count = &mut self.entries[state as usize];
        self.variant = (*count + self.persona.seed % state.variants()) % state.variants();
        *count = (*count + 1) % state.variants();
    }
    fn follow(&self) -> f64 {
        lerp(
            self.follow_from,
            self.state.follows(self.variant),
            out((self.time - self.since) / self.state.blend()),
        )
    }
    fn moving_gaze(&self) -> [f64; 3] {
        let k = out((self.time - self.gaze_since) / 0.28);
        let to = self
            .target
            .map_or([self.gaze_from[0], self.gaze_from[1], 0.], |[x, y]| {
                [x, y, 1.]
            });
        std::array::from_fn(|i| lerp(self.gaze_from[i], to[i], k))
    }
    pub fn set_state(&mut self, state: State) {
        if self.requested == state {
            return;
        }
        self.start_clip(state);
    }

    /// A profile change briefly animates the new body before it returns to its still.
    pub fn settle_new_body(&mut self) {
        self.start_clip(State::Idle);
    }

    fn start_clip(&mut self, state: State) {
        self.requested = state;
        if !self.active {
            self.entries = [0; 15];
            self.enter(State::Idle);
            self.since = self.time;
            self.origin = None;
            self.active = true;
            self.follow_from = 0.;
            self.return_from = None;
            self.gaze_from = [0.; 3];
            self.gaze_since = self.time
        }
        if state != self.state {
            self.origin = Some(self.pose());
            self.follow_from = self.follow();
            self.enter(state);
            self.since = self.time
        }
        self.settle_until = if state == State::Idle {
            self.time + 1.4
        } else {
            f64::INFINITY
        };
    }
    /// Pointer relative to the face in logical pixels, with screen y increasing downwards.
    pub fn pointer(&mut self, point: Option<V>, size: f64) {
        if !size.is_finite() || point.is_some_and(|[x, y]| !x.is_finite() || !y.is_finite()) {
            return;
        }
        let next = point.map(|[x, y]| {
            [
                ((x - size / 2.) / 160.).clamp(-1., 1.),
                ((size / 2. - y) / 160.).clamp(-1., 1.),
            ]
        });
        if next != self.target {
            self.gaze_from = self.moving_gaze();
            self.gaze_since = self.time;
            self.target = next
        }
    }
    pub fn advance(&mut self, dt: f64) {
        if !dt.is_finite() { return; }
        let end = self.time + dt.max(0.);
        if !end.is_finite() { return; }
        if self.active {
            if let Some(d) = self.state.duration(self.variant)
                && end >= self.since + d
            {
                self.time = self.since + d;
                self.origin = Some(self.pose());
                self.enter(State::Idle);
                self.since = self.time
            }
            if self.requested == State::Idle && end >= self.settle_until {
                self.time = self.settle_until;
                self.return_from = Some((self.time, self.pose()));
                self.active = false;
                self.gaze = self.target.map_or([0.; 3], |[x, y]| [x, y, 1.])
            }
        }
        if !self.active {
            let k = 1. - (-(end - self.time) * 9.).exp();
            // On pointer leave, hold the direction while its weight fades to zero.
            let target = self
                .target
                .map_or([self.gaze[0], self.gaze[1], 0.], |[x, y]| [x, y, 1.]);
            for (v, to) in self.gaze.iter_mut().zip(target) {
                *v = lerp(*v, to, k);
                if (*v - to).abs() < 1e-8 {
                    *v = to
                }
            }
            if (self.gaze[2] - target[2]).abs() < 0.004 {
                self.gaze[2] = target[2]
            }
            if self.gaze[2] == 0. {
                self.gaze = [0.; 3]
            }
            if self
                .return_from
                .as_ref()
                .is_some_and(|(t, _)| end - t >= 0.5)
            {
                self.return_from = None
            }
        }
        self.time = end;
    }
    pub fn settled(&self) -> bool {
        !self.active && self.return_from.is_none() && self.target.is_none() && self.gaze[2] == 0.
    }
    pub fn needs_tick(&self) -> bool {
        self.active
            || self.return_from.is_some()
            || self.gaze != self.target.map_or([0.; 3], |[x, y]| [x, y, 1.])
    }
    pub fn pose(&self) -> Pose {
        if self.active {
            let t = self.time - self.since;
            let mut p = self.persona.sample(self.state, self.variant, t, self.time);
            if let Some(a) = &self.origin {
                if t < self.state.blend() {
                    p = Pose::blend(a, p, out(t / self.state.blend()))
                }
                if self.state.blink_in() {
                    p.both(blink(t - 0.02))
                }
            }
            let g = self.moving_gaze();
            if g[2] * self.follow() > 0.001 {
                p.gaze(g, self.follow())
            }
            p
        } else {
            let mut p = Pose::rest(self.face());
            let mut f = 1.;
            if let Some((at, a)) = &self.return_from {
                f = cubic((self.time - at) / 0.5);
                p = Pose::blend(a, p, f)
            }
            p.gaze(self.gaze, f);
            p
        }
    }
}

#[cfg(test)]
#[test]
fn non_finite_inputs_leave_the_next_valid_frame_intact() {
    let mut player = Player::new(Face::Terminale, 17);
    let mut control = Player::new(Face::Terminale, 17);
    for invalid in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        player.advance(invalid);
        player.pointer(Some([invalid, 2.]), 32.);
        player.pointer(Some([1., invalid]), 32.);
        player.pointer(Some([1., 2.]), invalid);
        assert_eq!(player.target, control.target);
    }
    for p in [&mut player, &mut control] {
        p.pointer(Some([12., 3.]), 32.);
        p.advance(0.1);
    }
    assert_eq!(player.pose(), control.pose());
}
