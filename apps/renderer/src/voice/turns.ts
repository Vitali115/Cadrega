import type { VoiceCallNote } from "@cadrega/contracts";

export const TURN_GRACE_MS = 420;
export const WORK_DELAYS = [13_000, 25_000, 45_000] as const;
export const IDLE_CHECK_MS = 28_000;
export const IDLE_END_MS = 22_000;
export const PAUSE_MS = 90_000;
const REQUEST_TIMEOUT_MS = 5_000;

export type Cue = "progress" | "check" | "goodbye";
type Timer = ReturnType<typeof setTimeout>;
interface Transport {
  now(): number;
  /** Includes queued samples, even if response.done arrived seconds ago. */
  playing(): boolean;
  busy(): boolean;
  speak(notes: VoiceCallNote[], cue?: Cue): void;
  working?(busy: boolean): void;
  cancelIdleEnd?(): void;
}

/** One owner of spontaneous replies. A tool output, a result and a timer cannot
 * each request audio in the gap between response.create and response.created. */
export class TurnTaking {
  userSpeaking = false;
  get assistantSpeaking() { return this.transport.playing(); }
  get workBusy() { return this.work !== undefined; }
  private work?: string;
  private questions = new Set<string>();
  private pendingUpdates: VoiceCallNote[] = [];
  private delivering: VoiceCallNote[] = [];
  private seen = new Set<string>();
  private progress?: VoiceCallNote;
  private reported = new Set<string>();
  private active = false;
  private followUp = false;
  private grace?: Timer;
  private requested?: Timer;
  private onset?: Timer;
  private loud = false;
  private silence?: Timer;
  private quietSince = 0;
  private paused = false;
  private checked = false;
  private idleEnd = false;

  constructor(private transport: Transport) {}

  start() {
    this.active = true;
    this.activity();
    this.flush();
  }

  stop() {
    this.active = false;
    clearTimeout(this.onset);
    clearTimeout(this.silence);
    clearTimeout(this.grace);
    this.release();
  }

  private activity(person = false) {
    this.quietSince = this.transport.now();
    clearTimeout(this.silence);
    if (person) {
      this.paused = this.checked = false;
      this.cancelEnd();
    }
  }

  private cancelEnd() {
    if (!this.idleEnd) return;
    this.idleEnd = false;
    this.transport.cancelIdleEnd?.();
  }

  /** Mic energy can delay a reply while the service VAD is in flight.
   * It cannot interrupt playback, produce a transcript or grant consent. */
  mic(pcm: Int16Array) {
    if (!this.active || this.userSpeaking || this.assistantSpeaking) return;
    let energy = 0;
    for (let i = 0; i < pcm.length; i++) energy += pcm[i]! ** 2;
    const above = energy > pcm.length * (0.03 * 32768) ** 2;
    const onset = above && !this.loud;
    this.loud = above;
    // A fan or sustained music must not extend the hold forever. Only
    // confirmed speech keeps the floor beyond this provisional window.
    if (!onset || this.onset) return;
    this.onset = setTimeout(() => {
      this.onset = undefined;
      this.flush();
    }, TURN_GRACE_MS);
  }

  speech(speaking: boolean) {
    clearTimeout(this.onset);
    this.onset = undefined;
    this.loud = false;
    if (speaking) {
      this.userSpeaking = true;
      this.activity(true);
      this.followUp = false;
      clearTimeout(this.grace);
      // A cut announcement still needs to be heard. Requeue it ahead of later news.
      this.retry();
      this.release();
    } else if (this.userSpeaking) {
      this.userSpeaking = false;
      this.activity();
      this.grace = setTimeout(() => {
        this.grace = undefined;
        this.flush();
      }, TURN_GRACE_MS);
    }
  }

  transcript(text: string) {
    this.personSpoke(text);
    this.flush();
  }

  private personSpoke(text: string) {
    this.activity(true);
    this.paused = /\b(?:aspetta(?: un (?:secondo|attimo|momento))?|dammi un (?:attimo|secondo|momento)|un attimo|wait a (?:second|moment)|give me a (?:second|moment)|hold on)\b/i.test(text);
  }

  created() {
    this.release();
    clearTimeout(this.grace);
    this.grace = undefined;
    this.followUp = false;
    this.activity();
  }

  private release() {
    clearTimeout(this.requested);
    this.requested = undefined;
  }

  private retry() {
    this.pendingUpdates.unshift(...this.delivering);
    this.delivering = [];
  }

  /** response.done, playback drain, and tool completion all release different locks. */
  settled(reply = false, cancelled = false) {
    if (cancelled) this.retry();
    this.activity();
    if (reply && !this.userSpeaking) this.followUp = true;
    this.flush();
  }

  receive(note: VoiceCallNote) {
    if (this.seen.has(note.id)) return;
    this.seen.add(note.id);
    const { kind, runId, questionId } = note;
    if (kind === "work" || kind === "progress") {
      if (this.work !== (runId ?? "")) {
        this.work = runId ?? "";
        this.reported.clear();
        this.progress = undefined;
        this.checked = false;
        this.activity();
        this.transport.working?.(true);
      }
      if (kind === "progress") this.progress = note;
    } else if (kind === "resolved") {
      if (questionId) {
        this.questions.delete(questionId);
        this.pendingUpdates = this.pendingUpdates.filter(n => n.questionId !== questionId);
        this.delivering = this.delivering.filter(n => n.questionId !== questionId);
      }
      this.activity();
    } else {
      if (kind === "idle" || kind === "result") {
        if (!runId || this.work === runId) {
          this.work = this.progress = undefined;
          this.transport.working?.(false);
        }
      }
      if (kind === "question") {
        this.questions.add(questionId ?? note.id);
        this.progress = undefined;
      }
      if (kind === "typed") this.personSpoke(note.text);
      else this.activity();
      this.checked = false;
      if (kind !== "idle" && (note.speak || kind !== "question")) this.pendingUpdates.push(note);
    }
    this.cancelEnd();
    this.flush();
  }

  private flush() {
    if (!this.active || this.idleEnd || this.userSpeaking || this.onset || this.grace || this.requested ||
        this.assistantSpeaking || this.transport.busy()) return;
    this.delivering = [];
    if (this.pendingUpdates.length || this.followUp) {
      const notes = this.pendingUpdates.splice(0);
      if (this.followUp || notes.some(n => n.speak)) {
        this.followUp = false;
        this.delivering = notes.filter(n => n.kind === "question" || n.kind === "result" || n.kind === "resume" || (!n.kind && n.speak));
        return this.request(notes);
      }
      this.transport.speak(notes);
    }
    if (this.questions.size) return;
    const delay = this.workBusy ? WORK_DELAYS[this.reported.size] : this.checked ? IDLE_END_MS : IDLE_CHECK_MS;
    if (!delay || (this.workBusy && (!this.progress || this.reported.has(this.progress.text)))) return;
    const wait = Math.max(delay, this.paused ? PAUSE_MS : 0);
    clearTimeout(this.silence);
    this.silence = setTimeout(() => {
      if (!this.active || this.userSpeaking || this.onset || this.grace || this.requested || this.assistantSpeaking ||
          this.transport.busy() || this.questions.size || this.pendingUpdates.length) return;
      this.paused = false;
      if (this.workBusy) {
        if (!this.progress || this.reported.has(this.progress.text)) return;
        this.reported.add(this.progress.text);
        this.request([this.progress], "progress");
      } else if (!this.checked) {
        this.checked = true;
        this.request([], "check");
      } else {
        this.idleEnd = true;
        this.request([], "goodbye");
      }
    }, Math.max(0, wait - (this.transport.now() - this.quietSince)));
  }

  private request(notes: VoiceCallNote[], cue?: Cue) {
    clearTimeout(this.silence);
    this.requested = setTimeout(() => {
      this.release();
      this.settled();
    }, REQUEST_TIMEOUT_MS);
    this.transport.speak(notes, cue);
  }
}
