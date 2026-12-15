import { release, userInfo } from "node:os";
import { parseScreenProbeArgs } from "./screen-probe-args";
import { SCREEN_DAEMON, type AppleCode } from "./code-identity";
import { fixedScreenService, openVerified, SCREEN_HOST, SCREEN_PORT, type ScreenOpened } from "./screen-service";

/**
 * The Computer's screen check, alone, for the lead to run on a Mac as its ordinary user (over SSH):
 * EXACTLY what the host runs before it pipes a byte (screen-service.ts `fixedScreenService`, the one
 * connector a production host makes): a connection to 127.0.0.1:5900, RFB's twelve-byte greeting,
 * nettop, codesign. It prints the verdict and what the log would say (what was seen, which step
 * failed), sends NOTHING to the service, and closes the connection. Bundled into one file that needs
 * nothing beside it (docs/connect.md, «La sonda dello schermo»):
 *
 *   npx esbuild packages/connect/src/screen-probe.ts --bundle --platform=node --format=esm \
 *     --target=node20 --outfile=$TMPDIR/screen-probe.mjs
 *   node screen-probe.mjs                      # on the Mac to check
 *
 * Exit: 0 verified, 1 nothing listens (`no-service`), 2 `not-apple`, 3 `unverified`, 64 usage.
 *
 * `--test-against <port>` is for this probe's own tests only: the same check against a loopback port
 * of the test's, with macOS's `/usr/bin/nc` standing for the daemon (never 5900, never the daemon).
 */
const NC: AppleCode = { path: "/usr/bin/nc", identifier: "com.apple.nc" };
const EXIT = { ok: 0, "no-service": 1, "not-apple": 2, unverified: 3 } as const;
/** However long the check takes (its own limits: 10 s for the greeting, 5 s per tool), it ends by then. */
const OVERALL_MS = 60_000;

function usage(why: string): never {
  process.stderr.write(`screen-probe: ${why}\nUsage: screen-probe.mjs            (the Computer's check of 127.0.0.1:5900, as its host runs it)\n`);
  process.exit(64);
}

async function main() {
  let test: number | undefined;
  try {
    test = parseScreenProbeArgs(process.argv.slice(2));
  } catch (error) {
    usage((error as Error).message);
  }
  const expected = test === undefined ? SCREEN_DAEMON : NC;
  const port = test ?? SCREEN_PORT;
  const say = (line: string) => process.stdout.write(`screen-probe: ${line}\n`);
  say(`Darwin ${release()}, uid ${userInfo().uid}${test === undefined ? "" : " (TEST: a port of the test's, /usr/bin/nc for the daemon)"}`);
  say(`connecting to ${SCREEN_HOST}:${port}, expecting ${expected.identifier} at ${expected.path}`);
  const overall = AbortSignal.timeout(OVERALL_MS);
  const started = Date.now();
  // Production: the very connector a host makes. Test: the same function, on the test's port.
  const opened: ScreenOpened = test === undefined ? await fixedScreenService().open(overall) : await openVerified(SCREEN_HOST, port, expected, overall);
  const verdict = opened.ok ? "ok" : opened.reason;
  say(`verdict: ${verdict} (${Date.now() - started} ms)`);
  say(`seen: ${opened.who ?? "nothing said"}`);
  if (opened.ok) {
    say(`greeting: ${JSON.stringify(opened.first?.toString("latin1") ?? "")}`);
    // Nothing is sent: the connection ends here, as the host's own would on a refusal.
    opened.socket.resetAndDestroy();
  }
  process.stdout.write(`screen-probe-result ${JSON.stringify({ verdict, who: opened.who ?? null })}\n`);
  process.exitCode = EXIT[verdict];
}

void main().catch((error: Error) => {
  process.stderr.write(`screen-probe: failed: ${error.message}\n`);
  process.exit(3);
});
