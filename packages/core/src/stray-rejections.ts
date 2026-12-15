/**
 * Errors nobody handles in the core once its start is over (26 Nov 2026, decided for the owner by
 * the performance session's conductor). An unhandled REJECTION is a promise nobody awaits, work in
 * the background: it is written to the log with its stack and counted, and the core goes on with
 * every chat's turn. Before, Node ended the process (exit 1) and the window could only say
 * «Cadrega has to quit». After the first `STRAY_LOGGED` of a run, only a count per minute is
 * written, so a loop cannot fill the disk. An uncaught EXCEPTION still ends the core as Node does:
 * its state is not known. During the start, startup-read.ts's guard ends it on both, in fixed words.
 */
export const STRAY_LOGGED = 20;
interface Target {
  on(event: "unhandledRejection", listener: (reason: unknown) => void): unknown;
  off(event: "unhandledRejection", listener: (reason: unknown) => void): unknown;
}
export function logStrayRejections(target: Target = process, log: (line: string) => void = (line) => console.error(line)) {
  let count = 0,
    unsaid = 0;
  let minute: ReturnType<typeof setInterval> | undefined;
  const listener = (reason: unknown) => {
    count++;
    if (count <= STRAY_LOGGED) {
      log(`Cadrega core: unhandled rejection ${count}, the core goes on: ${described(reason)}`);
      if (count === STRAY_LOGGED) log("Cadrega core: from now on, unhandled rejections are only counted, once a minute");
      return;
    }
    unsaid++;
    if (minute) return;
    minute = setInterval(() => {
      if (!unsaid) return;
      log(`Cadrega core: ${unsaid} more unhandled rejections in the last minute (${count} since the start)`);
      unsaid = 0;
    }, 60_000);
    minute.unref?.();
  };
  target.on("unhandledRejection", listener);
  return {
    count: () => count,
    stop() {
      target.off("unhandledRejection", listener);
      clearInterval(minute);
    },
  };
}

/** The reason in words, never throwing: one that cannot be made a string (Object.create(null)) would end the core while being written. */
function described(reason: unknown) {
  try {
    return reason instanceof Error ? (reason.stack ?? `${reason.name}: ${reason.message}`) : String(reason);
  } catch {
    return "(a reason that cannot be written as text)";
  }
}
