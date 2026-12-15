//! Per-composer dictation. Capture and sequential Core requests live on workers.
//! The editor receives the finished text on its own thread and reports its UTF-8 offset.
use super::audio::{self, Capture, RATE};
use cadrega_core_client::{
    Client,
    voice::{Cleanup, FailureKind, TranscribeRequest, VoiceCancel, VoiceError},
};
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex, mpsc},
    thread,
    time::Duration,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Phase {
    Idle,
    Recording,
    Transcribing,
    Cleaning,
    Review,
    Failed,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Intent {
    Insert,
    Send,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AfterSend {
    Review,
    Send,
}
#[derive(Clone)]
pub struct Target {
    pub client: Client,
    pub request: TranscribeRequest,
    pub cleanup: bool,
    pub after_send: AfterSend,
}
#[derive(Clone, Debug)]
pub struct Review {
    pub at: usize,
    pub len: usize,
    pub raw: String,
    pub text: String,
    /// The cleanup changed the words («Testo sistemato», with «Originale»); false, it did not
    /// («Non sistemato»), and `reason` says why.
    pub cleaned: bool,
    pub reason: Option<String>,
}
impl Review {
    pub fn original(&self, draft: &mut String) -> bool {
        let span = self.at..self.at.saturating_add(self.len);
        if draft.get(span.clone()) != Some(self.text.as_str()) {
            return false;
        }
        draft.replace_range(span, &self.raw);
        true
    }
}
#[derive(Clone, Debug)]
pub struct Status {
    pub phase: Phase,
    pub intent: Intent,
    pub engine: Option<String>,
    pub retryable: bool,
    /// When this dictation was asked for: a second press right after it does not end it.
    pub started: Option<std::time::Instant>,
    pub last_level_at: Option<std::time::Instant>,
    pub level_step: Duration,
    pub seconds: f32,
    pub levels: VecDeque<f32>,
    pub error: Option<VoiceError>,
    pub review: Option<Review>,
}
struct Clip {
    audio: Vec<u8>,
    text: Option<String>,
}
struct Delivery {
    raw: String,
    text: String,
    review: bool,
    hold: bool,
    cleaned: bool,
    reason: Option<String>,
}
struct State {
    status: Status,
    epoch: u64,
    target: Option<Target>,
    cancel: VoiceCancel,
    prepare: VoiceCancel,
    clips: Vec<Clip>,
    delivery: Option<Delivery>,
    raw: Option<String>,
    retried: bool,
}
impl Default for State {
    fn default() -> Self {
        Self {
            status: Status {
                phase: Phase::Idle,
                intent: Intent::Insert,
                engine: None,
                retryable: false,
                started: None,
                last_level_at: None,
                level_step: Duration::from_millis(20),
                seconds: 0.,
                levels: VecDeque::new(),
                error: None,
                review: None,
            },
            epoch: 0,
            target: None,
            cancel: Default::default(),
            prepare: Default::default(),
            clips: vec![],
            delivery: None,
            raw: None,
            retried: false,
        }
    }
}
#[derive(Default)]
pub struct DictationTake {
    state: Arc<Mutex<State>>,
}
type Shared = Arc<Mutex<State>>;
impl DictationTake {
    pub fn phase(&self) -> Phase {
        self.state.lock().unwrap().status.phase
    }
    pub fn busy(&self) -> bool {
        matches!(self.phase(), Phase::Recording | Phase::Transcribing | Phase::Cleaning)
    }
    pub fn status(&self) -> Status {
        self.state.lock().unwrap().status.clone()
    }
    pub fn start(&self, target: Target) {
        let mut s = self.state.lock().unwrap();
        if matches!(
            s.status.phase,
            Phase::Recording | Phase::Transcribing | Phase::Cleaning
        ) {
            return;
        }
        let epoch = s.epoch + 1;
        s.cancel.cancel();
        s.prepare.cancel();
        let clips = std::mem::take(&mut s.clips);
        *s = State {
            clips,
            epoch,
            target: Some(target.clone()),
            ..Default::default()
        };
        s.status.phase = Phase::Recording;
        s.status.started = Some(std::time::Instant::now());
        s.status.engine = target.request.engine.clone();
        let shared = self.state.clone();
        let (tx, rx) = mpsc::channel();
        if target.cleanup {
            let core = target.client.clone();
            let prepare = s.prepare.clone();
            thread::spawn(move || {
                let _ = core.dictation_prepare_with(&prepare);
            });
        }
        thread::spawn(move || record(shared, epoch, tx));
        let shared = self.state.clone();
        thread::spawn(move || {
            retry_missing(&shared, epoch);
            for wav in rx {
                let mut s = shared.lock().unwrap();
                if s.epoch != epoch {
                    return;
                }
                let index = s.clips.len();
                s.clips.push(Clip {
                    audio: wav,
                    text: None,
                });
                drop(s);
                transcribe(&shared, epoch, index);
            }
            settle(&shared, epoch);
        });
    }
    pub fn finish(&self, intent: Intent) {
        let mut s = self.state.lock().unwrap();
        s.status.intent = intent;
        if s.status.phase == Phase::Recording {
            s.status.phase = Phase::Transcribing;
        }
    }
    pub fn cancel(&self) {
        let mut s = self.state.lock().unwrap();
        s.cancel.cancel();
        s.prepare.cancel();
        *s = State {
            epoch: s.epoch + 1,
            ..Default::default()
        };
    }
    pub fn retry(&self, engine: Option<String>) {
        let mut s = self.state.lock().unwrap();
        if s.status.phase != Phase::Failed || !s.clips.iter().any(|c| c.text.is_none()) {
            return;
        }
        if let Some(engine) = engine {
            s.status.engine = Some(engine.clone());
            s.target.as_mut().unwrap().request.engine = Some(engine);
        }
        s.status.phase = Phase::Transcribing;
        s.retried = true;
        s.status.retryable = false;
        s.status.error = None;
        let epoch = s.epoch;
        let shared = self.state.clone();
        thread::spawn(move || {
            retry_missing(&shared, epoch);
            settle(&shared, epoch);
        });
    }
    pub fn skip_cleanup(&self) {
        let mut s = self.state.lock().unwrap();
        if let Some(raw) = s.raw.take() {
            s.cancel.cancel();
            s.delivery = Some(Delivery {
                text: raw.clone(),
                raw,
                review: true,
                hold: false,
                cleaned: false,
                reason: Some(cadrega_i18n::t("shell.composer.youChoseToKeepThe").into()),
            });
        }
    }
    /// What a view reads of this dictation while it draws, without owning it.
    pub fn watch(&self) -> DictationWatch {
        DictationWatch(self.state.clone())
    }
    /// Called by the mounted editor, including after switching back. Delivery is consumed once.
    pub fn receive(&self, insert: impl FnOnce(&str, Intent) -> Option<usize>) -> bool {
        let mut s = self.state.lock().unwrap();
        let Some(d) = s.delivery.take() else {
            return false;
        };
        let intent = if d.hold {
            Intent::Insert
        } else {
            s.status.intent
        };
        let epoch = s.epoch;
        s.status.phase = Phase::Idle;
        drop(s);
        let at = insert(&d.text, intent);
        let mut s = self.state.lock().unwrap();
        if d.review
            && let Some(at) = at
            && s.epoch == epoch
        {
            s.status.phase = Phase::Review;
            s.status.review = Some(Review {
                at,
                len: d.text.len(),
                text: d.text,
                raw: d.raw,
                cleaned: d.cleaned,
                reason: d.reason,
            });
        }
        true
    }
    pub fn dismiss_review(&self) -> Option<Review> {
        let mut s = self.state.lock().unwrap();
        let review = s.status.review.take()?;
        s.status.phase = Phase::Idle;
        Some(review)
    }
}
impl Drop for DictationTake {
    fn drop(&mut self) {
        self.cancel();
    }
}

/// For the checks: a dictation put in a state without a microphone or a core.
#[cfg(test)]
impl DictationTake {
    pub(crate) fn set_for_test(&self, change: impl FnOnce(&mut Status)) {
        change(&mut self.state.lock().unwrap().status)
    }
    /// The words transcribed wait for their cleanup, as while «Sistemo il testo…» shows.
    pub(crate) fn clean_for_test(&self, raw: &str) {
        let mut s = self.state.lock().unwrap();
        s.status.phase = Phase::Cleaning;
        s.raw = Some(raw.into());
    }
    /// A text ready for the field: cleaned from `raw` (reviewed), or as said.
    pub(crate) fn deliver_for_test(&self, raw: &str, text: &str, hold: bool) {
        let mut s = self.state.lock().unwrap();
        let cleaned = raw != text;
        s.delivery = Some(Delivery { raw: raw.into(), text: text.into(), review: cleaned, hold, cleaned, reason: None });
    }
}

/// A dictation as its capsule reads it, frame by frame: its state, and the microphone's level
/// now. Never owns the take: dropped with its view, it cancels nothing.
#[derive(Clone)]
pub struct DictationWatch(Shared);
/// The newest block's loudness, and whether blocks still come (none for 400 ms: gone quiet).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Meter {
    pub phase: Phase,
    pub level: f32,
    pub fresh: bool,
    pub seconds: f32,
}
impl DictationWatch {
    /// The dictation's state, without the levels' history (the bars read `meter`).
    pub fn status(&self) -> Status {
        let s = self.0.lock().unwrap();
        let st = &s.status;
        Status {
            phase: st.phase,
            intent: st.intent,
            engine: st.engine.clone(),
            retryable: st.retryable,
            started: st.started,
            last_level_at: st.last_level_at,
            level_step: st.level_step,
            seconds: st.seconds,
            levels: VecDeque::new(),
            error: st.error.clone(),
            review: st.review.clone(),
        }
    }
    pub fn same(&self, other: &DictationWatch) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }
    pub fn phase(&self) -> Phase {
        self.0.lock().unwrap().status.phase
    }
    pub fn meter(&self) -> Meter {
        let s = self.0.lock().unwrap();
        Meter {
            phase: s.status.phase,
            level: s.status.levels.back().copied().unwrap_or(0.),
            fresh: s.status.last_level_at.is_some_and(|at| at.elapsed() < Duration::from_millis(400)),
            seconds: s.status.seconds,
        }
    }
    pub fn of(&self, take: &DictationTake) -> bool {
        Arc::ptr_eq(&self.0, &take.state)
    }
}

fn record(shared: Shared, epoch: u64, tx: mpsc::Sender<Vec<u8>>) {
    let capture = match Capture::open(|| {
        let s = shared.lock().unwrap();
        s.epoch == epoch && s.status.phase == Phase::Recording
    }) {
        Ok(c) => c,
        Err(error) => {
            let mut s = shared.lock().unwrap();
            if s.epoch == epoch {
                if matches!(error, audio::MicError::Cancelled) {
                    s.status.phase = Phase::Idle;
                    return;
                }
                s.status.phase = Phase::Failed;
                s.status.error = Some(VoiceError {
                    kind: FailureKind::Unavailable,
                    engine: None,
                    message: match error {
                        audio::MicError::Cancelled => unreachable!(),
                        audio::MicError::Denied => cadrega_i18n::t("shell.composer.microphoneAccessDenied").into(),
                        audio::MicError::Device(code) => {
                            cadrega_i18n::tf("shell.composer.microphoneCode", &[("code", &(code).to_string())])
                        }
                    },
                });
            }
            return;
        }
    };
    let mut clip = ClipBuilder::default();
    let mut total = 0usize;
    let started = std::time::Instant::now();
    let mut last_input = started;
    loop {
        let s = shared.lock().unwrap();
        if s.epoch != epoch {
            return;
        }
        if s.status.phase != Phase::Recording || started.elapsed() >= Duration::from_secs(1800) {
            break;
        }
        drop(s);
        match capture.blocks.recv_timeout(Duration::from_millis(100)) {
            Ok(block) => {
                last_input = std::time::Instant::now();
                total += block.len();
                let level = audio::rms(&block);
                let mut s = shared.lock().unwrap();
                if s.epoch != epoch {
                    return;
                }
                s.status.seconds = total as f32 / RATE as f32;
                s.status.last_level_at = Some(last_input);
                s.status.level_step = Duration::from_secs_f32(block.len() as f32 / RATE as f32);
                if s.status.levels.len() == 600 {
                    s.status.levels.pop_front();
                }
                s.status.levels.push_back(audio::normalized_level(level));
                drop(s);
                clip.push(block, level, &tx);
                if total >= RATE as usize * 1800 {
                    break;
                }
            }
            Err(_) if !capture.running() || last_input.elapsed() >= Duration::from_secs(3) => break,
            Err(_) => {}
        }
    }
    capture.stop();
    for block in capture.blocks.try_iter() {
        let level = audio::rms(&block);
        clip.push(block, level, &tx);
    }
    clip.cut(clip.blocks.len(), &tx);
    let mut s = shared.lock().unwrap();
    if s.epoch == epoch {
        s.status.phase = Phase::Transcribing;
    }
}
#[derive(Default)]
struct ClipBuilder {
    blocks: Vec<Vec<f32>>,
    levels: Vec<f32>,
    samples: usize,
}
impl ClipBuilder {
    fn push(&mut self, block: Vec<f32>, level: f32, tx: &mpsc::Sender<Vec<u8>>) {
        let n = block.len();
        if n == 0 {
            return;
        }
        self.samples += n;
        self.blocks.push(block);
        self.levels.push(level);
        if self.samples < 60 * RATE as usize {
            return;
        }
        let recent = (RATE as usize * 3 / 10).div_ceil(n).max(2);
        // Only sort the levels when the recent tail could actually be a pause.
        let tail = &self.levels[self.levels.len().saturating_sub(recent)..];
        if tail.iter().all(|l| *l <= 0.02) {
            let mut sorted = self.levels.clone();
            let k = sorted.len() * 15 / 100;
            let (_, quiet, _) = sorted.select_nth_unstable_by(k, f32::total_cmp);
            if tail.iter().all(|l| *l <= (*quiet * 2.).clamp(0.003, 0.02)) {
                self.cut(self.blocks.len(), tx);
                return;
            }
        }
        if self.samples >= 110 * RATE as usize {
            let from = self
                .levels
                .len()
                .saturating_sub((10 * RATE as usize).div_ceil(n));
            let (i, _) = self.levels[from..]
                .iter()
                .enumerate()
                .min_by(|a, b| a.1.total_cmp(b.1))
                .unwrap();
            self.cut(from + i + 1, tx);
        }
    }
    fn cut(&mut self, count: usize, tx: &mpsc::Sender<Vec<u8>>) {
        let loud = self.levels.drain(..count).fold(0., f32::max);
        let samples: Vec<_> = self.blocks.drain(..count).flatten().collect();
        self.samples -= samples.len();
        if loud >= 0.0015 {
            let _ = tx.send(audio::encode_wav(&samples, RATE));
        }
    }
}
fn transcribe(shared: &Shared, epoch: u64, index: usize) {
    let s = shared.lock().unwrap();
    if s.epoch != epoch {
        return;
    }
    let target = s.target.clone().unwrap();
    let opts = TranscribeRequest {
        cancel: s.cancel.clone(),
        ..target.request
    };
    let wav = s.clips[index].audio.clone();
    drop(s);
    let result = target.client.dictation_transcribe(wav, opts);
    let mut s = shared.lock().unwrap();
    if s.epoch != epoch {
        return;
    }
    match result {
        Ok(t) => {
            s.status.engine = Some(t.engine);
            s.clips[index].text = Some(t.text.trim().to_owned());
            s.clips[index].audio = vec![];
        }
        Err(e) => {
            s.status.error = Some(e);
        }
    }
}
fn retry_missing(shared: &Shared, epoch: u64) {
    let s = shared.lock().unwrap();
    if s.epoch != epoch {
        return;
    }
    let missing: Vec<_> = s
        .clips
        .iter()
        .enumerate()
        .filter(|(_, c)| c.text.is_none())
        .map(|(i, _)| i)
        .collect();
    drop(s);
    for i in missing {
        transcribe(shared, epoch, i);
    }
}
fn settle(shared: &Shared, epoch: u64) {
    let mut s = shared.lock().unwrap();
    if s.epoch != epoch || s.status.phase != Phase::Transcribing {
        return;
    }
    if s.clips.iter().any(|c| c.text.is_none()) {
        if !s.retried
            && s.status
                .error
                .as_ref()
                .is_some_and(|e| e.kind == FailureKind::Network)
        {
            s.retried = true;
            drop(s);
            retry_missing(shared, epoch);
            settle(shared, epoch);
        } else {
            s.status.retryable = true;
            s.status.phase = Phase::Failed;
        }
        return;
    }
    s.status.error = None;
    let raw = s
        .clips
        .drain(..)
        .filter_map(|c| c.text.filter(|t| !t.is_empty()))
        .collect::<Vec<_>>()
        .join(" ");
    if raw.is_empty() {
        s.status.phase = Phase::Failed;
        s.status.error = Some(VoiceError {
            kind: FailureKind::Rejected,
            message: cadrega_i18n::t("shell.composer.noSpeechDetectedInThe").into(),
            engine: None,
        });
        return;
    }
    let target = s.target.clone().unwrap();
    if !target.cleanup {
        s.delivery = Some(Delivery {
            text: raw.clone(),
            raw,
            review: false,
            hold: false,
            cleaned: false,
            reason: None,
        });
        return;
    }
    s.status.phase = Phase::Cleaning;
    s.raw = Some(raw.clone());
    let cancel = s.cancel.clone();
    drop(s);
    let clean = target
        .client
        .dictation_clean_with(&raw, &cancel)
        .unwrap_or_else(|e| Cleanup {
            raw: raw.clone(),
            text: raw.clone(),
            cleaned: false,
            removed: None,
            reason: Some(cadrega_i18n::tf("shell.composer.couldntCleanUpTheText", &[("value", &(e.message).to_string())])),
        });
    let mut s = shared.lock().unwrap();
    if s.epoch != epoch || s.raw.take().is_none() {
        return;
    }
    s.delivery = Some(Delivery {
        hold: clean.cleaned
            && clean.removed != Some(false)
            && target.after_send == AfterSend::Review,
        review: clean.cleaned || clean.reason.is_some(),
        cleaned: clean.cleaned,
        reason: clean.reason.clone(),
        raw: if clean.raw.is_empty() {
            raw.clone()
        } else {
            clean.raw
        },
        text: if clean.text.is_empty() {
            raw
        } else {
            clean.text
        },
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader, Read, Write},
        net::TcpListener,
    };
    fn core(listener: &TcpListener) -> Client {
        Client::new(
            cadrega_core_client::Endpoint::new(
                &format!("http://{}", listener.local_addr().unwrap()),
                "test",
            )
            .unwrap(),
        )
    }
    fn reply(listener: &TcpListener, status: u16, json: &str) -> String {
        let (mut socket, _) = listener.accept().unwrap();
        let mut reader = BufReader::new(&mut socket);
        let mut head = String::new();
        while !head.ends_with("\r\n\r\n") {
            assert!(reader.read_line(&mut head).unwrap() > 0);
        }
        let length = head
            .lines()
            .find_map(|s| s.strip_prefix("Content-Length: "))
            .unwrap()
            .parse()
            .unwrap();
        let mut body = vec![0; length];
        reader.read_exact(&mut body).unwrap();
        write!(
            socket,
            "HTTP/1.1 {status} result\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{json}",
            json.len()
        )
        .unwrap();
        head
    }
    #[test]
    fn failed_clip_retries_once_then_uses_requested_engine() {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let client = core(&l);
        let wire = thread::spawn(move || {
            // Drop the first response as if a tunnel closed.
            drop(l.accept().unwrap());
            reply(&l, 400, r#"{"failure":"expired","error":"expired"}"#);
            let request = reply(&l, 200, r#"{"result":{"text":"two","engine":"codex"}}"#);
            assert!(request.contains("engine=codex"));
        });
        let take = DictationTake::default();
        {
            let mut s = take.state.lock().unwrap();
            s.status.phase = Phase::Recording;
            s.target = Some(Target {
                client,
                cleanup: false,
                after_send: AfterSend::Review,
                request: Default::default(),
            });
            s.clips = vec![
                Clip {
                    text: Some("one".into()),
                    audio: vec![],
                },
                Clip {
                    text: None,
                    audio: vec![1],
                },
            ];
        }
        take.finish(Intent::Send);
        transcribe(&take.state, 0, 1);
        settle(&take.state, 0);
        assert_eq!(take.status().phase, Phase::Failed);
        assert_eq!(take.status().error.unwrap().kind, FailureKind::Expired);
        take.retry(Some("codex".into()));
        wire.join().unwrap();
        let limit = std::time::Instant::now() + Duration::from_secs(3);
        while !take.receive(|t, i| {
            assert_eq!((t, i), ("one two", Intent::Send));
            None
        }) {
            assert!(std::time::Instant::now() < limit);
            thread::yield_now()
        }
        assert_eq!(take.status().phase, Phase::Idle);
    }
    #[test]
    fn after_send_controls_delivery_and_review_restores_only_the_recorded_span() {
        for policy in [AfterSend::Send, AfterSend::Review] {
            let l = TcpListener::bind("127.0.0.1:0").unwrap();
            let client = core(&l);
            let wire = thread::spawn(move || {
                reply(
                    &l,
                    200,
                    r#"{"result":{"raw":"è sì","text":"Sì.","cleaned":true,"removed":true}}"#,
                )
            });
            let take = DictationTake::default();
            {
                let mut s = take.state.lock().unwrap();
                s.status.phase = Phase::Recording;
                s.target = Some(Target {
                    client,
                    cleanup: true,
                    after_send: policy,
                    request: Default::default(),
                });
                s.clips.push(Clip {
                    text: Some("è sì".into()),
                    audio: vec![],
                });
            }
            take.finish(Intent::Send);
            assert_eq!(take.status().phase, Phase::Transcribing);
            settle(&take.state, 0);
            wire.join().unwrap();
            let mut draft = String::from("Sì. 🙃 ");
            assert!(take.receive(|t, i| {
                assert_eq!(t, "Sì.");
                if policy == AfterSend::Send {
                    assert_eq!(i, Intent::Send);
                    return None;
                }
                assert_eq!(i, Intent::Insert);
                let at = draft.len();
                draft.push_str(t);
                Some(at)
            }));
            if policy == AfterSend::Review {
                assert_eq!(take.status().phase, Phase::Review);
                let r = take.dismiss_review().unwrap();
                assert!(!r.original(&mut draft.replace("🙃 Sì.", "🙃 No.")));
                assert!(r.original(&mut draft));
                assert_eq!(draft, "Sì. 🙃 è sì");
            }
            assert_eq!(take.status().phase, Phase::Idle);
        }
    }
    #[test]
    fn skip_and_cancel_supersede_pending_cleanup() {
        let take = DictationTake::default();
        {
            let mut s = take.state.lock().unwrap();
            s.status.phase = Phase::Cleaning;
            s.raw = Some("words".into());
        }
        take.finish(Intent::Send);
        take.skip_cleanup();
        assert!(take.receive(|t, i| {
            assert_eq!((t, i), ("words", Intent::Send));
            None
        }));
        take.cancel();
        assert!(!take.receive(|_, _| panic!()));
        assert_eq!(take.status().phase, Phase::Idle);
        settle(&take.state, 0);
        assert_eq!(take.status().phase, Phase::Idle);
    }
    #[test]
    fn silence_is_omitted_and_a_pause_cuts_only_after_a_minute() {
        let (tx, rx) = mpsc::channel();
        let mut b = ClipBuilder::default();
        b.push(vec![0.; 480], 0., &tx);
        b.cut(1, &tx);
        assert!(rx.try_recv().is_err());
        for _ in 0..2999 {
            b.push(vec![0.1; 480], 0.1, &tx);
        }
        for _ in 0..14 {
            b.push(vec![0.; 480], 0., &tx);
        }
        assert!(rx.try_recv().is_err());
        b.push(vec![0.; 480], 0., &tx);
        assert_eq!(rx.try_recv().unwrap().len(), 44 + 2 * 3014 * 480);
        assert_eq!(b.samples, 0);
    }
}
