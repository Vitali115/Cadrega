// Compare the model's footer with the text in the bottom band of the window's own PNG.
import { execFile } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const script = fileURLToPath(new URL("./guscio-footer.swift", import.meta.url));

export const footerLine = (say) => / footer "([^"]*)"/.exec(say ?? "")?.[1] ?? "";
export const liveFooter = "Questa chat gira su «Studio». Da qui, per ora, la leggi.";
export const suspendedFooter = "Studio: la lettura riprende…";
export const limitedFooter = "Su «Studio» è stato raggiunto il limite di letture simultanee.";
export const stoppedFooter = "La lettura da «Studio» è sospesa.";
export const materialPicture = (path) => path.replace(/\.png$/, "-material.png");
export const offlineFooter = /^Studio non risponde · visto (oggi|ieri) alle \d{1,2}:\d{2}$/;

const words = (text) => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export async function drawnFooter(picture, expected, home) {
  let stdout;
  try {
    ({ stdout } = await run("/usr/bin/swift", ["-module-cache-path", join(home, "swift-modules"), script, picture], {
      env: { ...process.env, HOME: home, XDG_CACHE_HOME: join(home, "cache") },
      timeout: 45_000,
    }));
  } catch (error) {
    return { ok: false, text: error.stderr?.trim() || error.message };
  }
  const candidates = stdout.trim().split("\n").map(words);
  const match = !!expected && candidates.includes(words(expected));
  const stale = expected !== liveFooter && candidates.some((line) => line.includes(words("Da qui, per ora, la leggi.")));
  return { ok: match && !stale, text: stdout.trim().replaceAll("\n", " | ") };
}
