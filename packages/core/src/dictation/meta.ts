import { person } from "../../../shared/src/processes";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Clip } from "./audio";
import { DictationError, cancelled } from "./errors";

/**
 * Muse Code's own `muse voice transcribe <file>`: the CLI holds the Meta login
 * and prints the words on stdout. The clip is written to a private temporary
 * folder for the CLI to read and removed as soon as it answers, or the moment
 * the person cancels (the CLI is killed then).
 */
/** Ends a CLI: SIGTERM, then SIGKILL after 2 s if it is still alive. */
export function terminate(child: { kill(signal: NodeJS.Signals): boolean; exitCode: number | null; signalCode?: NodeJS.Signals | null }) {
  child.kill("SIGTERM");
  setTimeout(() => {
    if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL");
  }, 2_000).unref?.();
}

export interface MetaOptions {
  clip: Clip;
  binary: string;
  env: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}

export async function transcribeMeta(options: MetaOptions): Promise<string> {
  const deadline = AbortSignal.timeout(Math.round(30_000 + options.clip.seconds * 1000));
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  const dir = await mkdtemp(join(tmpdir(), "cadrega-dictation-"));
  try {
    const file = join(dir, "voice.wav");
    await writeFile(file, options.clip.wav, { mode: 0o600 });
    return await new Promise<string>((resolve, reject) => {
      if (signal.aborted) return reject(cancelled(signal, "meta"));
      const child = person.spawn(options.binary, ["voice", "transcribe", file], {
        cwd: dir,
        env: { ...options.env, MUSE_NO_AUTO_UPDATE: "1" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "",
        err = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        if (out.length < 1_000_000) out += chunk;
      });
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
        if (err.length < 8_000) err += chunk;
      });
      const abort = () => {
        terminate(child);
        reject(cancelled(signal, "meta"));
      };
      signal.addEventListener("abort", abort, { once: true });
      child.on("error", (error: NodeJS.ErrnoException) => {
        signal.removeEventListener("abort", abort);
        reject(
          new DictationError(
            error.code === "ENOENT" ? "Muse Code non è installato (manca il comando «muse»)." : "Muse Code non è partito.",
            "meta",
            "unavailable",
          ),
        );
      });
      child.on("close", (code) => {
        signal.removeEventListener("abort", abort);
        if (signal.aborted) return;
        if (code === 0) return resolve(out.trim());
        // The CLI's words only tell the kind of failure; the page gets our sentence and the exit code.
        const signedOut = /log(?:ged)? ?in|sign(?:ed)? ?in|auth|unauthori[sz]ed|\b401\b/i.test(err);
        reject(
          new DictationError(
            signedOut
              ? "Muse Code non ha un accesso a Meta: esegui «muse login»."
              : /\b402\b|billing/i.test(err)
                ? "Muse Code ha rifiutato la richiesta: il tuo account Meta non ha un abbonamento attivo (402)."
                : `Muse Code non ha trascritto (uscita ${code}).`,
            "meta",
            signedOut ? "signedOut" : /\b402\b|billing/i.test(err) ? "rejected" : "failed",
          ),
        );
      });
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
