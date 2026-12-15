import type { DictationAuth } from "../../../providers/src/voice-auth";
import { type Clip, pcmAt } from "./audio";
import { DictationError, cancelled } from "./errors";

/**
 * Claude Code's own dictation: the stream its `/voice` uses, with the Claude.ai
 * login of the chosen profile. It is an INTERNAL protocol of the CLI, not a
 * public API (research_notes/voice-dictation-provider-check-2026-10-23.md):
 * it can change with any Claude Code release, and this engine then fails with a
 * plain message, never falling back to another.
 */
export const CLAUDE_VOICE_URL = "wss://api.anthropic.com/api/ws/speech_to_text/voice_stream";
/** The CLI version the SDK pins (its package.json's claudeCodeVersion), sent as the CLI does. */
const CLI_VERSION = "2.1.321";
/** 100 ms of 16 kHz mono 16-bit audio: the frame size the CLI sends. */
const FRAME = 3200;
/**
 * The transcript ends only when the service closes the stream normally (1000),
 * some 5 s after the last words (measured 15 November 2026). CloseStream is the
 * only end-of-audio message in the CLI's own protocol (2.1.321: KeepAlive and
 * CloseStream); the CLI stops at the first TranscriptEndpoint after it, which
 * suits live audio, not a clip sent at once, whose later segments can still be
 * on their way. An abnormal close, or the overall deadline, is a failure.
 */

export interface ClaudeStreamOptions {
  clip: Clip;
  language: string;
  auth: () => Promise<DictationAuth | null>;
  /** Asks Claude Code to renew the profile's sign-in; then `auth` reads it again. */
  refresh: () => Promise<void>;
  signal?: AbortSignal;
  /** For tests: a WebSocket constructor that accepts headers (Node's does). */
  socket?: new (url: string, init: { headers: Record<string, string> }) => WebSocket;
}

type Outcome = { text: string } | { status: "rejected" } | { status: "closed"; code: number };

/** One clip through the stream: the whole clip sent at once, then CloseStream. */
async function stream(options: ClaudeStreamOptions, token: string, pcm: Buffer): Promise<Outcome> {
  const params = new URLSearchParams({
    encoding: "linear16",
    sample_rate: "16000",
    channels: "1",
    endpointing_ms: "300",
    utterance_end_ms: "1000",
    use_conversation_engine: "true",
  });
  // Without a language the stream tells it itself (Italian checked on 15 November 2026).
  if (options.language !== "auto") params.set("language", options.language);
  // Cancelled before the stream exists: no socket is opened.
  if (options.signal?.aborted) throw cancelled(options.signal, "claude")!;
  const Socket = options.socket ?? (WebSocket as unknown as NonNullable<ClaudeStreamOptions["socket"]>);
  const socket = new Socket(`${CLAUDE_VOICE_URL}?${params}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      "User-Agent": `claude-cli/${CLI_VERSION} (external, cli)`,
      "x-app": "cli",
      "anthropic-client-platform": "claude_code_cli",
    },
  });
  socket.binaryType = "arraybuffer";
  return new Promise<Outcome>((resolve, reject) => {
    const segments: string[] = [];
    let current = "",
      opened = false,
      settled = false;
    const finish = (outcome: Outcome | Error) => {
      if (settled) return;
      settled = true;
      options.signal?.removeEventListener("abort", abort);
      try {
        socket.close();
      } catch {}
      if (outcome instanceof Error) reject(outcome);
      else resolve(outcome);
    };
    const text = () => [...segments, current].map((s) => s.trim()).filter(Boolean).join(" ");
    const abort = () => finish(cancelled(options.signal, "claude")!);
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) return abort();
    socket.onopen = () => {
      opened = true;
      socket.send(JSON.stringify({ type: "KeepAlive" }));
      for (let at = 0; at < pcm.length; at += FRAME) socket.send(pcm.subarray(at, at + FRAME));
      socket.send(JSON.stringify({ type: "CloseStream" }));
    };
    socket.onmessage = (event: MessageEvent) => {
      let data: { type?: string; data?: unknown; message?: unknown; description?: unknown; error_code?: unknown };
      try {
        data = JSON.parse(typeof event.data === "string" ? event.data : Buffer.from(event.data as ArrayBuffer).toString("utf8"));
      } catch {
        return;
      }
      // Each TranscriptText is the segment so far; an endpoint closes it.
      if (data.type === "TranscriptText" && typeof data.data === "string") current = data.data;
      else if (data.type === "TranscriptEndpoint") {
        if (current.trim()) segments.push(current);
        current = "";
      } else if (data.type === "TranscriptError" || data.type === "error") finish({ status: "rejected" });
    };
    socket.onerror = () => {
      // A refused upgrade (401/403) shows only as an error before open.
      if (!opened) finish({ status: "rejected" });
    };
    socket.onclose = (event: CloseEvent) => {
      // Only a normal close ends a transcript: a cut one (1006 and the like) is a
      // failure, so the clip's audio stays for «Riprova». Its reason is not read.
      if (opened && event.code === 1000) finish({ text: text() });
      else finish({ status: "closed", code: event.code });
    };
  });
}

/**
 * Transcribes one clip with Claude Code's stream; "" when it heard no words. An
 * expired or refused sign-in is renewed through Claude Code once and tried
 * again; a second refusal is said as it is.
 */
export async function transcribeClaude(options: ClaudeStreamOptions): Promise<string> {
  const pcm = pcmAt(options.clip, 16_000),
    seconds = pcm.length / 32_000;
  const deadline = AbortSignal.timeout(Math.round(20_000 + seconds * 1000));
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  const run = { ...options, signal };
  for (let attempt = 0; ; attempt++) {
    let auth = await options.auth();
    if (!auth)
      throw new DictationError(
        "Claude non ha un accesso con account Claude.ai per questo profilo: accedi in Impostazioni › Provider.",
        "claude",
        "signedOut",
      );
    if (auth.expiresAt !== undefined && auth.expiresAt <= Date.now() + 30_000) {
      await options.refresh().catch(() => {});
      auth = await options.auth();
      if (!auth || (auth.expiresAt !== undefined && auth.expiresAt <= Date.now()))
        throw new DictationError(
          "L'accesso a Claude è scaduto e Claude Code non l'ha rinnovato: accedi di nuovo in Impostazioni › Provider.",
          "claude",
          "expired",
        );
    }
    let outcome: Outcome;
    try {
      outcome = await stream(run, auth.token, pcm);
    } catch (error) {
      throw error instanceof DictationError
        ? error
        : new DictationError("Non riesco a raggiungere il servizio di dettatura di Claude.", "claude", "network");
    }
    if ("text" in outcome) return outcome.text;
    if (attempt === 0 && outcome.status === "rejected") {
      await options.refresh().catch(() => {});
      continue;
    }
    // Our own sentence and the close code: the service's words never reach the page.
    throw new DictationError(
      outcome.status === "rejected"
        ? "Il servizio di dettatura di Claude ha rifiutato la richiesta. È un protocollo interno di Claude Code e può essere cambiato."
        : `Claude ha chiuso la connessione (${outcome.code}).`,
      "claude",
      outcome.status === "rejected" ? "rejected" : "network",
    );
  }
}
