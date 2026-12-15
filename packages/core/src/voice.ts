import { t } from "@cadrega/i18n";
import type { CodexLaunch } from "../../providers/src/codex-instance";
import { randomBytes } from "node:crypto";
import { codexVoiceAuth } from "../../providers/src/voice-auth";
import { readClip } from "./dictation/audio";
import { DictationError, cancelled } from "./dictation/errors";

// The endpoint serves ChatGPT's web client; Synara sends this Safari string too.
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 " +
  "(KHTML, like Gecko) Version/17.4 Safari/605.1.15";

/**
 * Transcribes one dictation clip with the ChatGPT session Codex already holds
 * (the dictation engine «codex»); a clip without words gives "". The clip is
 * checked before anything leaves the machine; a rejected session is refreshed
 * and retried once. The other engines are in dictation/.
 */
export async function transcribe(audio: Buffer, cwd: string, launch?: CodexLaunch, signal?: AbortSignal): Promise<string> {
  const clip = readClip(audio);
  const boundary = `----cadrega${randomBytes(16).toString("hex")}`;
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="voice.wav"\r\nContent-Type: audio/wav\r\n\r\n`,
    ),
    clip.wav,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const deadline = AbortSignal.timeout(30_000);
  const until = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const post = async (refresh: boolean) => {
    const auth = await codexVoiceAuth(cwd, refresh, launch, until).catch((error: Error) => {
      throw cancelled(until, "codex") ?? error;
    });
    if (!auth)
      throw new DictationError(t("core.voice.needsCodex"), "codex", "signedOut");
    return fetch(auth.transcriptionUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${auth.token}`,
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
        "User-Agent": USER_AGENT,
      },
      body,
      redirect: "manual",
      signal: until,
    }).catch(() => {
      throw (
        cancelled(until, "codex") ??
        new DictationError(t("core.voice.chatgptUnreachable"), "codex", "network")
      );
    });
  };
  // A rejected session is answered with an HTML page: its body is never read.
  const rejected = (response: Response) =>
    response.status === 401 || response.status === 403;
  let response = await post(false);
  if (rejected(response)) {
    await response.body?.cancel();
    response = await post(true);
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw rejected(response)
      ? new DictationError(t("core.voice.chatgptExpired"), "codex", "expired")
      : new DictationError(t("core.voice.transcriptionFailed", { status: response.status }), "codex", "failed");
  }
  const data: { text?: unknown } | null = await response
    .json()
    .catch(() => null);
  // Silence comes back as {"text": ""}: no words, not a failure. The client
  // that recorded it knows whether there was any sound and says which.
  if (typeof data?.text !== "string")
    throw new DictationError(t("core.voice.noText"), "codex", "failed");
  return data.text.trim();
}
