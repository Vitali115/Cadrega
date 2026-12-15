import { useEffect, useRef, useState } from "react";
import type { Client } from "@cadrega/client";
import type { DictationEngine } from "@cadrega/contracts";
import { useCell } from "./ui";
import {
  DictationTake,
  adoptDictationTake,
  dictationTake,
  releaseDictationTake,
  type DictationIntent,
} from "./voice/dictation";
import { dictationEngines } from "./voice/engines";
import { voiceSettings } from "./voice/settings";

/**
 * Dictation for one text field (voice/dictation.ts does the work): the first
 * toggle records the microphone, the next one has the core transcribe it and
 * hands the text to `onText`, with what the person asked it to do.
 *
 * With a `key` the dictation belongs to that composer and outlives it: leaving
 * the chat ends the recording and its text goes to `orphan`, a failure waits
 * there for a retry. Without one it ends with the field. `inline` keeps failures
 * for the field to show; otherwise they go to the window's banner.
 *
 * Who transcribes, and whether the text is cleaned, come from Settings › Voice ›
 * Dettatura. The cleanup runs only where `onSwap` can give back the words as
 * said (the composer): a field that cannot keeps them as they were transcribed.
 */
/** The total's beat and the fold into the microphone (voice.css dictation-close). */
const CLOSING_MS = 760;

export function useVoiceRecorder(props: {
  client: Client;
  cwd: string;
  accountId?: string;
  key?: string;
  inline?: boolean;
  /** Puts the text in the field; returns where it put it (its start), so «Originale» can act there only. */
  onText: (text: string, intent: DictationIntent) => number | void;
  orphan?: (text: string, key: string) => void;
  /** Puts `to` in place of `from` at `at`; false (nothing touched) unless the field holds exactly `from` there. */
  onSwap?: (from: string, to: string, at: number) => boolean;
  /** The field's text now: the review of a cleanup ends when its text is gone from it. */
  text?: string;
}) {
  const latest = useRef(props);
  latest.current = props;
  const [own] = useState(() => new DictationTake());
  const take = props.key ? dictationTake(props.key) : own;
  const info = useCell(take.state);
  const settings = useCell(voiceSettings(props.client).state).dictation;
  const engines = useCell(dictationEngines(props.client).state);
  useEffect(() => {
    void voiceSettings(props.client).load();
    void dictationEngines(props.client).load();
  }, [props.client]);
  useEffect(() => {
    const key = props.key,
      detach = take.attach((text, intent) =>
        latest.current.onText(text, intent),
      );
    if (key) adoptDictationTake(key, take);
    return () => {
      detach();
      if (!key) take.cancel();
      else if (!take.attached) {
        take.leave((text) => latest.current.orphan?.(text, key));
        releaseDictationTake(key, take);
      }
    };
  }, [take]);
  // The strip closes on the total for a moment once the text is delivered; a
  // cleaned text keeps it open on its review instead.
  const [closing, setClosing] = useState(false);
  const before = useRef(info.phase);
  useEffect(() => {
    const was = before.current;
    before.current = info.phase;
    if (info.review) {
      setClosing(false);
      return;
    }
    if ((was !== "transcribing" && was !== "cleaning") || info.phase !== "idle" || info.done === undefined) {
      if (info.phase !== "idle") setClosing(false);
      return;
    }
    setClosing(true);
    const timer = window.setTimeout(() => setClosing(false), CLOSING_MS);
    return () => clearTimeout(timer);
  }, [info.phase, info.done, info.review]);
  // A field without a place for failures: the window's banner, and nothing kept.
  useEffect(() => {
    if (latest.current.inline || info.phase !== "failed") return;
    latest.current.client.error.set(info.error ?? null);
    take.dismiss();
  }, [info.phase, take]);
  // The review ends by itself once the person has moved on: the text sent,
  // rewritten or deleted. No timer: it waits for them, never for a clock.
  const review = info.phase === "idle" ? info.review : undefined;
  // The choice becomes final once the cleaned text is no longer intact where it
  // was put (sent, or edited by hand): «Originale» goes.
  useEffect(() => {
    if (!review || props.text === undefined) return;
    if (review.at === undefined || props.text.slice(review.at, review.at + review.text.length) !== review.text) take.dismissReview();
  }, [review, props.text, take]);
  const start = () => {
    const { client, cwd, accountId, onSwap } = latest.current;
    void dictationEngines(client).load();
    void take.start({
      client,
      cwd,
      accountId,
      engine: settings.engine,
      cleanup: settings.cleanup.enabled && !!onSwap,
      afterSend: settings.cleanup.afterSend,
    });
  };
  const engine: DictationEngine = settings.engine;
  const status = engines?.engines.find((e) => e.engine === engine);
  const codex = engines?.engines.find((e) => e.engine === "codex");
  return {
    take,
    info,
    state: info.phase,
    /** The engine Settings name, and whether it can work here (undefined: not known yet). */
    engine,
    engineStatus: status,
    /** Recording, or about to, or its text still on its way (transcribed or cleaned). */
    busy:
      info.phase === "starting" ||
      info.phase === "recording" ||
      info.phase === "transcribing" ||
      info.phase === "cleaning",
    /** The text has just landed: the strip shows the total while it closes. */
    closing: closing && info.phase === "idle",
    /** A cleaned dictation in the field, with the words as said one press away. */
    review,
    start,
    /** Starts, or finishes into the field; ignored while either is under way. */
    toggle() {
      if (info.phase === "idle" || info.phase === "failed") start();
      // A double click must not end the recording it has just started.
      else if (
        info.phase === "recording" &&
        performance.now() - info.startedAt > 250
      )
        take.finish("insert");
    },
    finish: (intent: DictationIntent) => take.finish(intent),
    cancel: () => take.cancel(),
    retry: () => take.retry(),
    /** ChatGPT for the rest of this dictation: offered when another engine failed and ChatGPT can work. */
    retryWithChatGPT:
      info.phase === "failed" && info.failedEngine && info.failedEngine !== "codex" && codex?.available && info.kept > 0
        ? () => take.retry("codex")
        : undefined,
    skipCleanup: () => take.skipCleanup(),
    /** Back to the words as said: the latest dictation only, only where its cleaned text still is. */
    original: () => {
      const last = info.review;
      if (last?.cleaned && last.at !== undefined) latest.current.onSwap?.(last.text, last.raw, last.at);
      take.dismissReview();
    },
    keep: () => take.dismissReview(),
    dismiss: () => take.dismiss(),
  };
}
