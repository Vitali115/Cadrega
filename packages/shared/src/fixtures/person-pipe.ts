// For tests: a payload on a pipe (a FIFO), as the shell hands the person's environment
// (installation.rs `private_channel`): written and its writer closed, its read end returned.
import { execFileSync } from "node:child_process";
import { closeSync, constants, mkdtempSync, openSync, rmSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function pipeHolding(payload: string): number {
  const folder = mkdtempSync(join(tmpdir(), "cadrega-person-pipe-"));
  const fifo = join(folder, "pipe");
  execFileSync("/usr/bin/mkfifo", ["-m", "600", fifo]);
  const reader = openSync(fifo, constants.O_RDONLY | constants.O_NONBLOCK);
  const writer = openSync(fifo, constants.O_WRONLY);
  writeSync(writer, payload);
  closeSync(writer);
  // The pipe lives on in its open read end: its name and folder go now.
  rmSync(folder, { recursive: true, force: true });
  return reader;
}
