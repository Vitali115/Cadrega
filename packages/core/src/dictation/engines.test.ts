import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { antigravityDictationAuth, antigravityLoginRotated, resetGoogleSession, type LoginReaders } from "../../../providers/src/voice-auth";
import { ClipError, pcmAt, readClip, wavOf } from "./audio";
import { CLAUDE_VOICE_URL, transcribeClaude } from "./claude";
import { DictationError } from "./errors";
import { GEMINI_DICTATION_MODEL, transcribeGemini } from "./gemini";
import { GROK_STT_URL, transcribeGrok } from "./grok";
import { transcribeMeta } from "./meta";

/** A mono 16-bit clip of a 440 Hz tone at `rate`. */
function tone(seconds: number, rate = 24_000, amplitude = 8000) {
  const pcm = Buffer.alloc(Math.round(seconds * rate) * 2);
  for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(amplitude * Math.sin((2 * Math.PI * 440 * i) / rate)), i * 2);
  return wavOf(pcm, rate);
}

afterEach(() => {
  vi.unstubAllGlobals();
  resetGoogleSession();
});

/* ------------------------------------------------------------------ audio */

it("refuses what is not a usable clip before any engine sees it", () => {
  expect(() => readClip(Buffer.from("not audio"))).toThrow(ClipError);
  expect(() => readClip(wavOf(Buffer.alloc(0), 24_000))).toThrow("vuota");
  expect(() => readClip(tone(121))).toThrow("120 secondi");
  expect(readClip(tone(2)).seconds).toBeCloseTo(2, 3);
});

it("resamples 24 kHz to the 16 kHz Claude's stream takes, keeping the voice band, quickly", () => {
  const clip = readClip(tone(30));
  const started = performance.now();
  const pcm = pcmAt(clip, 16_000);
  const ms = performance.now() - started;
  expect(pcm.length).toBe(30 * 16_000 * 2);
  // A 440 Hz tone keeps its loudness through the low-pass.
  let peak = 0;
  for (let i = 1000; i < pcm.length / 2 - 1000; i++) peak = Math.max(peak, Math.abs(pcm.readInt16LE(i * 2)));
  expect(peak).toBeGreaterThan(7600);
  expect(peak).toBeLessThan(8400);
  expect(ms).toBeLessThan(500);
});

/* ----------------------------------------------------------------- Claude */

class FakeSocket {
  static last: FakeSocket;
  static script: (socket: FakeSocket) => void = () => {};
  binaryType = "";
  sent: Array<Buffer | string> = [];
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onerror?: () => void;
  onclose?: (event: { code: number; reason: string }) => void;
  closed = false;
  constructor(
    readonly url: string,
    readonly init: { headers: Record<string, string> },
  ) {
    FakeSocket.last = this;
    queueMicrotask(() => FakeSocket.script(this));
  }
  send(data: Buffer | string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
  emit(data: object) {
    this.onmessage?.({ data: JSON.stringify(data) });
  }
}
const Socket = FakeSocket as unknown as NonNullable<Parameters<typeof transcribeClaude>[0]["socket"]>;

it("sends Claude's stream the whole clip at 16 kHz with the CLI's headers, and joins its segments", async () => {
  FakeSocket.script = (s) => {
    s.onopen?.();
    s.emit({ type: "TranscriptText", data: "Ci vediamo" });
    s.emit({ type: "TranscriptText", data: "Ci vediamo martedì." });
    s.emit({ type: "TranscriptEndpoint" });
    // A later segment, well past a second after the first: it still belongs.
    setTimeout(() => {
      s.emit({ type: "TranscriptText", data: "Apri package.json." });
      s.emit({ type: "TranscriptEndpoint" });
      // The transcript ends only when the service closes normally.
      s.onclose?.({ code: 1000, reason: "" });
    }, 1_200);
  };
  const text = await transcribeClaude({
    clip: readClip(tone(1.37)),
    language: "it",
    auth: async () => ({ token: "claude-token", expiresAt: Date.now() + 3_600_000 }),
    refresh: async () => {},
    socket: Socket,
  });
  expect(text).toBe("Ci vediamo martedì. Apri package.json.");
  const s = FakeSocket.last;
  expect(s.url.startsWith(`${CLAUDE_VOICE_URL}?`)).toBe(true);
  const params = new URL(s.url).searchParams;
  expect(params.get("encoding")).toBe("linear16");
  expect(params.get("sample_rate")).toBe("16000");
  expect(params.get("language")).toBe("it");
  expect(s.init.headers.Authorization).toBe("Bearer claude-token");
  expect(s.init.headers["x-app"]).toBe("cli");
  expect(s.sent[0]).toBe('{"type":"KeepAlive"}');
  expect(s.sent.at(-1)).toBe('{"type":"CloseStream"}');
  const audio = s.sent.slice(1, -1).reduce((n, frame) => n + (frame as Buffer).length, 0);
  expect(audio).toBe(Math.floor(1.37 * 16_000) * 2);
  expect(s.closed).toBe(true);
});

it("lets the stream tell the language when Settings say automatic", async () => {
  FakeSocket.script = (s) => (s.onopen?.(), s.emit({ type: "TranscriptText", data: "ok" }), s.emit({ type: "TranscriptEndpoint" }), s.onclose?.({ code: 1000, reason: "" }));
  await transcribeClaude({ clip: readClip(tone(0.5)), language: "auto", auth: async () => ({ token: "t" }), refresh: async () => {}, socket: Socket });
  expect(new URL(FakeSocket.last.url).searchParams.has("language")).toBe(false);
});

it("has Claude Code renew an expired or refused sign-in once, then says it plainly", async () => {
  let token = "old",
    expiresAt = Date.now() - 1;
  const refresh = vi.fn(async () => {
    token = "new";
    expiresAt = Date.now() + 3_600_000;
  });
  FakeSocket.script = (s) => {
    if (s.init.headers.Authorization !== "Bearer new") return s.onerror?.();
    s.onopen?.();
    s.emit({ type: "TranscriptText", data: "rinnovato" });
    s.emit({ type: "TranscriptEndpoint" });
    s.onclose?.({ code: 1000, reason: "" });
  };
  await expect(
    transcribeClaude({ clip: readClip(tone(0.5)), language: "it", auth: async () => ({ token, expiresAt }), refresh, socket: Socket }),
  ).resolves.toBe("rinnovato");
  expect(refresh).toHaveBeenCalledOnce();
  // Refused twice: the person reads why, with no other engine standing in.
  FakeSocket.script = (s) => s.onerror?.();
  const failure = await transcribeClaude({
    clip: readClip(tone(0.5)),
    language: "it",
    auth: async () => ({ token: "x" }),
    refresh: async () => {},
    socket: Socket,
  }).catch((e: DictationError) => e);
  expect(failure).toBeInstanceOf(DictationError);
  expect(failure).toMatchObject({ engine: "claude", failure: "rejected" });
  expect((failure as Error).message).toMatch(/protocollo interno di Claude Code/);
  await expect(
    transcribeClaude({ clip: readClip(tone(0.5)), language: "it", auth: async () => null, refresh: async () => {}, socket: Socket }),
  ).rejects.toMatchObject({ engine: "claude", failure: "signedOut" });
});

it("closes Claude's stream when the person cancels", async () => {
  FakeSocket.script = (s) => s.onopen?.();
  const cancel = new AbortController();
  const work = transcribeClaude({ clip: readClip(tone(0.5)), language: "it", auth: async () => ({ token: "t" }), refresh: async () => {}, socket: Socket, signal: cancel.signal });
  await vi.waitFor(() => expect(FakeSocket.last.sent.length).toBeGreaterThan(0));
  cancel.abort();
  await expect(work).rejects.toMatchObject({ failure: "cancelled" });
  expect(FakeSocket.last.closed).toBe(true);
});

/* ------------------------------------------------------------------- Grok */

it("uploads the clip to xAI with the Grok login, the language first and the file last", async () => {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ text: " Ciao, è una prova. " }));
  vi.stubGlobal("fetch", fetch);
  // 1.37 s: a clip of any length (the real smoke found deadlines of fractional milliseconds refused).
  await expect(
    transcribeGrok({ clip: readClip(tone(1.37)), language: "it", auth: async () => ({ token: "grok-token", kind: "login" }), refresh: async () => {} }),
  ).resolves.toBe("Ciao, è una prova.");
  const [url, init] = fetch.mock.calls[0]!;
  expect(url).toBe(GROK_STT_URL);
  expect((init.headers as Record<string, string>).Authorization).toBe("Bearer grok-token");
  expect(init.redirect).toBe("error");
  const form = init.body as FormData;
  expect([...form.keys()]).toEqual(["language", "file"]);
});

it("has the Grok CLI renew a refused login once, and names a refusal in Italian", async () => {
  let token = "old";
  const refresh = vi.fn(async () => void (token = "new"));
  const fetch = vi.fn(async (_url: string, init: RequestInit) =>
    (init.headers as Record<string, string>).Authorization === "Bearer new" ? Response.json({ text: "ok" }) : new Response("{}", { status: 401 }),
  );
  vi.stubGlobal("fetch", fetch);
  await expect(transcribeGrok({ clip: readClip(tone(1)), language: "auto", auth: async () => ({ token, kind: "login" }), refresh })).resolves.toBe("ok");
  expect(refresh).toHaveBeenCalledOnce();
  expect([...(fetch.mock.calls[0]![1].body as FormData).keys()]).toEqual(["file"]);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "no credits" }, { status: 403 })));
  const refused = await transcribeGrok({ clip: readClip(tone(1)), language: "it", auth: async () => ({ token: "grok-login-token-0123456789", kind: "login" }), refresh: async () => {} }).catch(
    (e: DictationError) => e,
  );
  expect(refused).toMatchObject({ engine: "grok", failure: "rejected" });
  // Our sentence and the status only: the provider's words («no credits») never reach the page.
  expect((refused as Error).message).toBe("Grok ha rifiutato l'accesso (403).");
  await expect(transcribeGrok({ clip: readClip(tone(1)), language: "it", auth: async () => null, refresh: async () => {} })).rejects.toMatchObject({
    failure: "signedOut",
  });
});

/* ------------------------------------------------------------------- Meta */

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "cadrega-dictation-test-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});
async function fakeMuse(body: string) {
  const path = join(dir, "muse");
  await writeFile(path, `#!/bin/sh\n${body}\n`);
  await chmod(path, 0o755);
  return path;
}

it("runs muse voice transcribe on a private copy of the clip and reads stdout", async () => {
  const binary = await fakeMuse('[ "$1 $2" = "voice transcribe" ] && [ -f "$3" ] && [ "$MUSE_NO_AUTO_UPDATE" = 1 ] && echo "  Ciao Meta  " && exit 0; exit 9');
  await expect(transcribeMeta({ clip: readClip(tone(1.37)), binary, env: process.env })).resolves.toBe("Ciao Meta");
});

it("kills Muse Code when the person cancels, and says what is missing", async () => {
  const binary = await fakeMuse(`echo $$ > "${join(dir, "pid")}"; sleep 30`);
  const cancel = new AbortController();
  const work = transcribeMeta({ clip: readClip(tone(1)), binary, env: process.env, signal: cancel.signal });
  await vi.waitFor(async () => expect(await stat(join(dir, "pid")).catch(() => null)).not.toBeNull());
  cancel.abort();
  await expect(work).rejects.toMatchObject({ engine: "meta", failure: "cancelled" });
  const pid = Number(await readFile(join(dir, "pid"), "utf8"));
  await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow());
  await expect(transcribeMeta({ clip: readClip(tone(1)), binary: join(dir, "missing"), env: process.env })).rejects.toMatchObject({ failure: "unavailable" });
  const unauthorized = await fakeMuse('echo "error: not logged in" >&2; exit 1');
  await expect(transcribeMeta({ clip: readClip(tone(1)), binary: unauthorized, env: process.env })).rejects.toMatchObject({ failure: "signedOut" });
});

/* ----------------------------------------------------------------- Gemini */

const LOGIN = JSON.stringify({
  client_id: "client.apps.googleusercontent.com",
  client_secret: "secret",
  refresh_token: "stored-refresh",
  token_uri: "https://oauth2.googleapis.com/token",
  project_id: "proj",
});
/** Google's side: the token endpoint, loadCodeAssist and generateContent. */
function google(options: { rotate?: boolean; transcript?: string } = {}) {
  const calls: Array<{ url: string; body: string }> = [];
  const fetcher = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input),
      body = String(init?.body ?? "");
    calls.push({ url, body });
    if (url === "https://oauth2.googleapis.com/token")
      return Response.json({ access_token: `access-${calls.length}`, expires_in: 3599, ...(options.rotate ? { refresh_token: "rotated" } : {}) });
    if (url.endsWith(":loadCodeAssist")) return Response.json({ cloudaicompanionProject: "proj", paidTier: { id: "free-tier" } });
    if (url.endsWith(":generateContent"))
      return Response.json({ response: { candidates: [{ content: { parts: [{ text: "pensiero", thought: true }, { text: options.transcript ?? "Apri package.json." }] } }] } });
    return new Response("?", { status: 404 });
  });
  return { fetcher: fetcher as unknown as typeof fetch, calls };
}

it("transcribes with Gemini through Antigravity's endpoint, with the model that got code words right", async () => {
  const file = join(dir, "antigravity-acp", "antigravity-oauth-token");
  await (await import("node:fs/promises")).mkdir(join(dir, "antigravity-acp"));
  await writeFile(file, LOGIN);
  const { fetcher, calls } = google();
  const auth = () => antigravityDictationAuth(dir, undefined, fetcher);
  await expect(transcribeGemini({ clip: readClip(tone(1, 16_000)), language: "it", auth, forget: () => {}, fetcher, enabled: true })).resolves.toBe("Apri package.json.");
  const generate = calls.find((c) => c.url.endsWith(":generateContent"))!;
  expect(generate.url).toBe("https://daily-cloudcode-pa.googleapis.com/v1internal:generateContent");
  const body = JSON.parse(generate.body);
  expect(body.model).toBe(GEMINI_DICTATION_MODEL);
  expect(GEMINI_DICTATION_MODEL).toBe("gemini-3.8-flash-low");
  expect(body.project).toBe("proj");
  expect(body.request.contents[0].parts[1].inlineData.mimeType).toBe("audio/wav");
  expect(body.request.contents[0].parts[0].text).toMatch(/package\.json/);
});

it("asks Google for one access token per expiry, in memory, and never writes the stored login", async () => {
  await (await import("node:fs/promises")).mkdir(join(dir, "antigravity-acp"));
  const file = join(dir, "antigravity-acp", "antigravity-oauth-token");
  await writeFile(file, LOGIN);
  const before = await stat(file);
  const { fetcher, calls } = google();
  const logs = vi.spyOn(console, "log"),
    errors = vi.spyOn(console, "error"),
    warns = vi.spyOn(console, "warn");
  // The reader the core uses can only read: there is nothing in it that writes.
  const readers: LoginReaders = { keychain: async () => null, file: (path) => readFile(path, "utf8").catch(() => null) };
  const auth = () => antigravityDictationAuth(dir, readers, fetcher);
  for (let i = 0; i < 3; i++)
    await transcribeGemini({ clip: readClip(tone(1, 16_000)), language: "it", auth, forget: () => {}, fetcher, enabled: true });
  expect(calls.filter((c) => c.url.includes("oauth2")).length).toBe(1);
  expect(calls.filter((c) => c.url.endsWith(":generateContent")).length).toBe(3);
  expect(await readFile(file, "utf8")).toBe(LOGIN);
  expect((await stat(file)).mtimeMs).toBe(before.mtimeMs);
  const printed = [...logs.mock.calls, ...errors.mock.calls, ...warns.mock.calls].flat().join(" ");
  expect(printed).not.toMatch(/access-|stored-refresh|secret/);
  logs.mockRestore();
  errors.mockRestore();
  warns.mockRestore();
});

it("stops Gemini for the session and says why when Google rotates the login, using none of it", async () => {
  await (await import("node:fs/promises")).mkdir(join(dir, "antigravity-acp"));
  const file = join(dir, "antigravity-acp", "antigravity-oauth-token");
  await writeFile(file, LOGIN);
  const { fetcher, calls } = google({ rotate: true });
  const auth = () => antigravityDictationAuth(dir, undefined, fetcher);
  const failure = await transcribeGemini({ clip: readClip(tone(1, 16_000)), language: "it", auth, forget: () => {}, fetcher, enabled: true }).catch((e) => e);
  expect(failure).toMatchObject({ engine: "gemini", failure: "expired" });
  expect(failure.message).toMatch(/rinnovato da Antigravity stesso: apri una volta una chat con Gemini/);
  // Neither the rotated token nor the access token that came with it was used or kept.
  expect(calls.filter((c) => !c.url.includes("oauth2"))).toHaveLength(0);
  expect(await readFile(file, "utf8")).toBe(LOGIN);
  expect(antigravityLoginRotated()).toBe(true);
  // Later clips do not even ask Google again.
  await expect(transcribeGemini({ clip: readClip(tone(1, 16_000)), language: "it", auth, forget: () => {}, fetcher, enabled: true })).rejects.toMatchObject({
    failure: "expired",
  });
  expect(calls.filter((c) => c.url.includes("oauth2"))).toHaveLength(1);
});

it("refuses half a Gemini transcript: a cut-off answer is a failure, never text", async () => {
  await (await import("node:fs/promises")).mkdir(join(dir, "antigravity-acp"));
  await writeFile(join(dir, "antigravity-acp", "antigravity-oauth-token"), LOGIN);
  const { fetcher, calls } = google();
  const cut = vi.fn(async (input: string | URL | Request, init?: RequestInit) =>
    String(input).endsWith(":generateContent")
      ? Response.json({ response: { candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [{ text: "Eh, allora, apri package.json" }] } }] } })
      : fetcher(input, init),
  ) as unknown as typeof fetch;
  const auth = () => antigravityDictationAuth(dir, undefined, cut);
  await expect(transcribeGemini({ clip: readClip(tone(1.37, 16_000)), language: "it", auth, forget: () => {}, fetcher: cut, enabled: true })).rejects.toMatchObject({
    engine: "gemini",
    failure: "failed",
  });
  expect(calls.length).toBeGreaterThan(0);
});
