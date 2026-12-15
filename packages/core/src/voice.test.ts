import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { codexVoiceAuth } from "../../providers/src/voice-auth";
import { transcribe } from "./voice";

vi.mock("../../providers/src/voice-auth", () => ({ codexVoiceAuth: vi.fn() }));
const auth = vi.mocked(codexVoiceAuth);
const fetch = vi.fn<typeof globalThis.fetch>();

/** A canonical 24 kHz mono 16-bit clip; `claimed` overrides the data size. */
function wav(seconds: number, claimed?: number) {
  const size = Math.round(seconds * 48_000),
    clip = Buffer.alloc(44 + size);
  clip.write("RIFF", 0, "ascii");
  clip.writeUInt32LE(36 + size, 4);
  clip.write("WAVEfmt ", 8, "ascii");
  clip.writeUInt32LE(16, 16);
  clip.writeUInt16LE(1, 20);
  clip.writeUInt16LE(1, 22);
  clip.writeUInt32LE(24_000, 24);
  clip.writeUInt32LE(48_000, 28);
  clip.writeUInt16LE(2, 32);
  clip.writeUInt16LE(16, 34);
  clip.write("data", 36, "ascii");
  clip.writeUInt32LE(claimed ?? size, 40);
  return clip;
}
// What chatgpt.com returns for a token it does not accept.
const rejected = () =>
  new Response("<!DOCTYPE html><html><body>Forbidden</body></html>", {
    status: 403,
    headers: { "Content-Type": "text/html" },
  });

beforeEach(() => {
  vi.stubGlobal("fetch", fetch);
  auth.mockImplementation(async (_cwd, refresh) => ({
    token: refresh ? "fresh" : "stale",
    transcriptionUrl: "https://chatgpt.com/backend-api/transcribe",
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  fetch.mockReset();
  auth.mockReset();
});

it("uploads the clip as multipart voice.wav with the session token", async () => {
  fetch.mockResolvedValue(Response.json({ text: " Ciao, è una prova. " }));
  const clip = wav(2.98);
  await expect(transcribe(clip, "/work")).resolves.toBe("Ciao, è una prova.");
  expect(auth).toHaveBeenCalledExactlyOnceWith("/work", false, undefined, expect.any(AbortSignal));
  const [url, init] = fetch.mock.calls[0]!;
  expect(url).toBe("https://chatgpt.com/backend-api/transcribe");
  const headers = init!.headers as Record<string, string>;
  expect(headers.Authorization).toBe("Bearer stale");
  expect(headers["User-Agent"]).toMatch(/Safari\/605/);
  const boundary = headers["Content-Type"]!.match(
    /^multipart\/form-data; boundary=(-+cadrega[0-9a-f]{32})$/,
  )![1];
  const body = init!.body as Buffer;
  const head = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="voice.wav"\r\nContent-Type: audio/wav\r\n\r\n`;
  expect(body.subarray(0, head.length).toString()).toBe(head);
  expect(body.subarray(head.length, head.length + clip.length)).toEqual(clip);
  expect(body.subarray(head.length + clip.length).toString()).toBe(
    `\r\n--${boundary}--\r\n`,
  );
  expect(init!.redirect).toBe("manual");
});

it("refreshes a rejected session and retries exactly once", async () => {
  fetch
    .mockResolvedValueOnce(rejected())
    .mockResolvedValueOnce(Response.json({ text: "ok" }));
  await expect(transcribe(wav(1), "/work")).resolves.toBe("ok");
  expect(auth.mock.calls).toEqual([
    ["/work", false, undefined, expect.any(AbortSignal)],
    ["/work", true, undefined, expect.any(AbortSignal)],
  ]);
  const headers = fetch.mock.calls[1]![1]!.headers as Record<string, string>;
  expect(headers.Authorization).toBe("Bearer fresh");
});

it("reports an expired login after the one retry, without parsing the HTML", async () => {
  fetch.mockImplementation(async () => rejected());
  const failure = await transcribe(wav(1), "/work").catch((e: Error) => e);
  expect(failure).toBeInstanceOf(Error);
  expect(failure).not.toBeInstanceOf(SyntaxError);
  expect((failure as Error).message).toBe(
    "L'accesso a ChatGPT è scaduto: accedi di nuovo in Impostazioni › Provider.",
  );
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("names the status of any other failure and an answer it cannot read", async () => {
  fetch.mockResolvedValueOnce(new Response("upstream", { status: 502 }));
  await expect(transcribe(wav(1), "/work")).rejects.toThrow(
    "La trascrizione di ChatGPT non è riuscita (stato 502).",
  );
  fetch.mockResolvedValueOnce(Response.json({ transcript: "legacy field" }));
  await expect(transcribe(wav(1), "/work")).rejects.toThrow("senza testo");
  fetch.mockResolvedValueOnce(new Response("<html>", { status: 200 }));
  await expect(transcribe(wav(1), "/work")).rejects.toThrow("senza testo");
  // A redirect is not followed: the token must not travel to another host.
  fetch.mockResolvedValueOnce(
    new Response(null, { status: 302, headers: { Location: "/login" } }),
  );
  await expect(transcribe(wav(1), "/work")).rejects.toThrow("stato 302");
});

// What chatgpt.com answers for a clip of silence or noise (2026-10-30).
it("gives empty text for a clip without words", async () => {
  fetch.mockResolvedValueOnce(
    Response.json({ text: "", asset_pointer: "sediment://file_0", asset_format: "wav" }),
  );
  await expect(transcribe(wav(3), "/work")).resolves.toBe("");
  fetch.mockResolvedValueOnce(Response.json({ text: "   " }));
  await expect(transcribe(wav(1), "/work")).resolves.toBe("");
});

it("checks the clip before asking Codex or the network", async () => {
  await expect(transcribe(Buffer.from("not audio"), "/w")).rejects.toThrow(
    "non è un file WAV",
  );
  await expect(transcribe(wav(0), "/w")).rejects.toThrow("vuota");
  await expect(transcribe(wav(121), "/w")).rejects.toThrow(
    "limitata a 120 secondi",
  );
  await expect(
    transcribe(Buffer.concat([wav(1), Buffer.alloc(10 * 1024 * 1024)]), "/w"),
  ).rejects.toThrow("10 MB");
  expect(auth).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it("measures the sound that is there, not what the header claims", async () => {
  fetch.mockResolvedValue(Response.json({ text: "short" }));
  await expect(transcribe(wav(1, 500 * 48_000), "/w")).resolves.toBe("short");
});

it("needs a ChatGPT session and says so", async () => {
  auth.mockResolvedValue(null);
  await expect(transcribe(wav(1), "/work")).rejects.toThrow(
    "La dettatura con ChatGPT richiede Codex con l'accesso ChatGPT: accedi in Impostazioni › Provider.",
  );
  expect(fetch).not.toHaveBeenCalled();
});

it("accepts a 30-second clip, far beyond the /rpc body limit", async () => {
  fetch.mockResolvedValue(Response.json({ text: "long" }));
  const clip = wav(30);
  expect(clip.length).toBeGreaterThan(256_000 * 5);
  await expect(transcribe(clip, "/work")).resolves.toBe("long");
});

it("retries transcription only with the explicitly selected account", async () => {
  const launch = { instanceId: "codex:B", home: "/private/b", key: "B:1", storage: "keyring" as const };
  fetch.mockResolvedValueOnce(rejected()).mockResolvedValueOnce(Response.json({ text: "account B" }));
  await expect(transcribe(wav(1), "/work", launch)).resolves.toBe("account B");
  expect(auth.mock.calls).toEqual([["/work", false, launch, expect.any(AbortSignal)], ["/work", true, launch, expect.any(AbortSignal)]]);
});
