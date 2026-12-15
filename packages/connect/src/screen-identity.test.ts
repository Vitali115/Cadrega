import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync, realpathSync } from "node:fs";
import { userInfo } from "node:os";
import { connect, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { forLog, heldBy, isAppleCode, parseNettop, readNettop, SCREEN_DAEMON, SCREEN_VIEWER, type AppleCode, type ToolResult, type ToolRunner } from "./code-identity";
import { isGreeting, openVerified } from "./screen-service";

/**
 * The two verified ends of the screen (docs/connect.md, «Lo schermo di un Computer»), checked on real
 * sockets of this test's own, only on fixture ports and never with Screen Sharing: macOS's own `nc`
 * (an Apple platform binary, `/usr/bin/nc`) stands for Apple's code, and this Node for anything
 * else. The same functions run in production with the screen daemon's and the viewer's identities.
 */
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
});
const NC: AppleCode = { path: "/usr/bin/nc", identifier: "com.apple.nc" };
const darwin = process.platform === "darwin";

/** A free loopback port of the test's. */
async function freePort() {
  const probe = createServer();
  const port = await new Promise<number>((resolve) => probe.listen(0, "127.0.0.1", () => resolve((probe.address() as { port: number }).port)));
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

/** `/usr/bin/nc` listening on a free loopback port of the test's, saying RFB's greeting to the one connection it takes. */
async function appleListener() {
  const port = await freePort();
  const child = spawn("/usr/bin/nc", ["-l", "127.0.0.1", String(port)], { stdio: ["pipe", "ignore", "ignore"] });
  child.stdin.write("RFB 003.889\n");
  cleanup.push(() => child.kill("SIGKILL"));
  return port;
}

/** openVerified, again while nothing listens yet (a refused connection takes nothing from nc). */
async function openWhenUp(port: number, expected: AppleCode) {
  for (let i = 0; ; i++) {
    const opened = await openVerified("127.0.0.1", port, expected, new AbortController().signal);
    if (opened.ok || opened.reason !== "no-service" || i > 60) return opened;
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe("who holds a socket, by macOS's own tools", () => {
  it("reads nettop's lines: the process line, then its sockets by 4-tuple", () => {
    const text = [
      ",state,",
      "launchd.1,,",
      "tcp4 127.0.0.1:8021<->*:*,Listen,",
      "Screen Sharing.4242,,",
      "tcp4 127.0.0.1:51000<->127.0.0.1:60000,Established,",
      "odd, name.77,,",
      "tcp4 127.0.0.1:41110<->127.0.0.1:51001,Established,",
      "node.99,,",
      "tcp4 127.0.0.1:60000<->127.0.0.1:51000,Established,",
    ].join("\n");
    expect(parseNettop(text, { address: "127.0.0.1", port: 51000 }, { address: "127.0.0.1", port: 60000 })).toEqual([4242]);
    expect(parseNettop(text, { address: "127.0.0.1", port: 41110 }, { address: "127.0.0.1", port: 51001 })).toEqual([77]);
    // The other end of the same connection is another socket, another process.
    expect(parseNettop(text, { address: "127.0.0.1", port: 60000 }, { address: "127.0.0.1", port: 51000 })).toEqual([99]);
    expect(parseNettop(text, { address: "127.0.0.1", port: 1 }, { address: "127.0.0.1", port: 2 })).toEqual([]);
  });

  /**
   * The shape seen on the Mac mini (macOS 26.1), as the ordinary user: a TCP connection of `nc` to its
   * loopback 41110, listed under its two owners, `nc.<pid>` holding the client's end and
   * `screensharingd.<pid>` the service's. Asked without `-x -J state` there, every line starts with
   * its time; with them (as the Computer asks, measured on 27.2) it does not. Both forms read alike.
   */
  const MINI_PORT = 61234;
  const mini = {
    plain: [
      ",state,",
      "launchd.1,,",
      "tcp6 *.41110<->*.*,Listen,",
      "tcp4 *:41110<->*:*,Listen,",
      "screensharingd.512,,",
      `tcp4 127.0.0.1:41110<->127.0.0.1:${MINI_PORT},Established,`,
      "tcp4 127.0.0.1:41110<->127.0.0.1:61233,TimeWait,",
      "nc.4321,,",
      `tcp4 127.0.0.1:${MINI_PORT}<->127.0.0.1:41110,Established,`,
      "apsd.396,,",
      "tcp4 192.168.0.60:65185<->198.51.100.42:5223,Established,",
    ].join("\n"),
    timed: [
      "time,,interface,state,bytes_in,bytes_out,rx_dupe,rx_ooo,re-tx,rtt_avg,rcvsize,tx_win,tc_class,tc_mgt,cc_algo,P,C,R,W,arch,",
      "05:58:56.507001,launchd.1,,,0,0,0,0,0,,,,,,,,,,,,",
      "05:58:56.491127,tcp6 *.41110<->*.*,,Listen,,,,,,,,,,-,cubic,-,-,-,-,so,",
      "05:58:56.491267,tcp4 *:41110<->*:*,,Listen,,,,,,,,,,-,cubic,-,-,-,-,so,",
      "05:58:56.507760,screensharingd.512,,,12,12,0,0,0,,,,,,,,,,,,",
      `05:58:56.506085,tcp4 127.0.0.1:41110<->127.0.0.1:${MINI_PORT},lo0,Established,0,12,0,0,0,0.06 ms,407800,407800,BE,-,cubic,-,-,-,-,so,`,
      "05:58:56.506090,tcp4 127.0.0.1:41110<->127.0.0.1:61233,lo0,TimeWait,0,0,0,0,0,0.05 ms,407800,407800,BE,-,cubic,-,-,-,-,so,",
      "05:58:56.507800,nc.4321,,,12,0,0,0,0,,,,,,,,,,,,",
      `05:58:56.506100,tcp4 127.0.0.1:${MINI_PORT}<->127.0.0.1:41110,lo0,Established,12,0,0,0,0,0.06 ms,408300,407800,BE,-,cubic,-,-,-,-,so,`,
      "05:58:56.646363,apsd.396,,,10928,166638,0,0,5392,,,,,,,,,,,,",
      "05:58:56.492133,tcp4 192.168.0.60:65185<->198.51.100.42:5223,en0,Established,10928,166638,0,0,5392,84.72 ms,131072,167040,RD,-,cubic,-,-,-,-,so,",
    ].join("\n"),
  };
  for (const form of ["plain", "timed"] as const)
    it(`reads the Mac mini's list (macOS 26.1), ${form === "plain" ? "with -x -J state" : "without -J: a time column first"}: the service's end is screensharingd's alone, the client's nc's alone`, () => {
      const text = mini[form];
      const service = { address: "127.0.0.1", port: 41110 };
      const probe = { address: "127.0.0.1", port: MINI_PORT };
      expect(readNettop(text).filter((s) => s.tuple.includes(`:${MINI_PORT}`)).map((s) => s.owner)).toEqual(["screensharingd.512", "nc.4321"]);
      expect(parseNettop(text, service, probe)).toEqual([512]);
      expect(parseNettop(text, probe, service)).toEqual([4321]);
      // The listener and another connection to 41110 are not this tuple.
      expect(parseNettop(text, service, { address: "127.0.0.1", port: 61235 })).toEqual([]);
      expect(parseNettop(text, { address: "127.0.0.1", port: 41110 }, { address: "127.0.0.1", port: 61233 })).toEqual([512]);
    });

  it("reads nettop's two forms alike on this Mac's own lines (macOS 27.2): a time column first, or none", () => {
    const local = { address: "127.0.0.1", port: 54502 };
    const remote = { address: "127.0.0.1", port: 54501 };
    expect(parseNettop(["node.7083,,", "tcp4 127.0.0.1:54502<->127.0.0.1:54501,Established,"].join("\n"), local, remote)).toEqual([7083]);
    expect(parseNettop(["05:58:56.507760,node.7083,,,0,0,0,0,0,,,,,,,,,,,,", "05:58:56.506085,tcp4 127.0.0.1:54502<->127.0.0.1:54501,lo0,Established,0,0"].join("\n"), local, remote)).toEqual([7083]);
    // A process line that cannot be read leaves its sockets to nobody: never to the process before it.
    expect(parseNettop(["node.7083,,", "05:58:56.1,a name, with a comma.9,,,0", "tcp4 127.0.0.1:54502<->127.0.0.1:54501,Established,"].join("\n"), local, remote)).toEqual([]);
    expect(parseNettop(["node.7083,,", "05:58:56.507760,", "tcp4 127.0.0.1:54502<->127.0.0.1:54501,Established,"].join("\n"), local, remote)).toEqual([]);
  });

  it("RFB's greeting is exactly twelve bytes `RFB xxx.yyy\\n`: Screen Sharing on macOS 26.1 says `RFB 003.889\\n`", () => {
    expect(isGreeting(Buffer.from("RFB 003.889\n", "latin1"))).toBe(true);
    expect(isGreeting(Buffer.from("RFB 003.008\n", "latin1"))).toBe(true);
    for (const not of ["RFB 003.889", "RFB 003.889\r", "RFB 3.889\n   ", "rfb 003.889\n", "HTTP/1.1 200", "RFB 003.889\n\n", "RFB 003.88a\n"]) expect(isGreeting(Buffer.from(not, "latin1")), JSON.stringify(not)).toBe(false);
  });

  it.runIf(darwin)("an Apple binary passes as itself and as nothing else; this Node passes as no Apple code", async () => {
    expect((await isAppleCode(process.pid, NC)).ok).toBe(false);
    expect((await isAppleCode(process.pid, SCREEN_VIEWER)).ok).toBe(false);
    const nc = spawn("/usr/bin/nc", ["-l", "127.0.0.1", String(await freePort())], { stdio: "ignore" });
    cleanup.push(() => nc.kill("SIGKILL"));
    await new Promise((r) => setTimeout(r, 200));
    expect(await isAppleCode(nc.pid!, NC)).toMatchObject({ ok: true });
    // Apple's, but not the screen daemon nor the viewer.
    expect((await isAppleCode(nc.pid!, SCREEN_DAEMON)).ok).toBe(false);
    expect((await isAppleCode(nc.pid!, SCREEN_VIEWER)).ok).toBe(false);
  });

  it.runIf(darwin)("the Computer's check: a service held by the expected Apple code is taken with its greeting; one held by anything else is not; nothing listening is «no-service»", async () => {
    const port = await appleListener();
    const opened = await openWhenUp(port, NC);
    expect(opened).toMatchObject({ ok: true });
    if (opened.ok) {
      expect(opened.first?.toString("latin1")).toBe("RFB 003.889\n");
      // Who was verified, for the log: the tuple, then the holder's identifier, path and pid.
      expect(opened.who).toMatch(new RegExp(`^127\\.0\\.0\\.1:${port}<->127\\.0\\.0\\.1:${opened.socket.localPort} held by com\\.apple\\.nc at /usr/bin/nc \\(pid \\d+\\): verified$`));
      opened.socket.destroy();
    }
    // A service of this Node's: speaks RFB, is not Apple's code.
    const sockets: Socket[] = [];
    const fake = createServer((s) => (s.on("error", () => {}), sockets.push(s), s.write("RFB 003.889\n")));
    await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
    cleanup.push(() => new Promise<void>((r) => (sockets.forEach((s) => s.destroy()), fake.close(() => r()))));
    const fakePort = (fake.address() as { port: number }).port;
    const notApple = await openVerified("127.0.0.1", fakePort, NC, new AbortController().signal);
    expect(notApple).toMatchObject({ ok: false, reason: "not-apple" });
    expect(notApple.who).toMatch(new RegExp(`^127\\.0\\.0\\.1:${fakePort}<->127\\.0\\.0\\.1:\\d+ held by node at \\S+ \\(pid ${process.pid}\\): path differs \\(expected /usr/bin/nc\\)$`));
    // What is not RFB is refused before anyone is asked.
    const other = createServer((s) => (s.on("error", () => {}), sockets.push(s), s.write("HTTP/1.1 200 OK\r\n")));
    await new Promise<void>((r) => other.listen(0, "127.0.0.1", r));
    cleanup.push(() => new Promise<void>((r) => other.close(() => r())));
    expect(await openVerified("127.0.0.1", (other.address() as { port: number }).port, NC, new AbortController().signal)).toEqual({ ok: false, reason: "not-apple", who: 'the greeting is not RFB\'s: "HTTP/1.1 200"' });
    // Nothing listening: a state, not an error.
    await new Promise<void>((r) => fake.close(() => r()));
    sockets.forEach((s) => s.destroy());
    expect(await openVerified("127.0.0.1", fakePort, NC, new AbortController().signal)).toEqual({ ok: false, reason: "no-service", who: `nothing listens on 127.0.0.1:${fakePort}` });
  });

  it.runIf(darwin)("this Mac's check: the process that connected to a port, found by its 4-tuple, is the expected Apple code or refused", async () => {
    const accepted: Socket[] = [];
    const server = createServer((s) => (s.on("error", () => {}), accepted.push(s)));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    cleanup.push(() => new Promise<void>((r) => (accepted.forEach((s) => s.destroy()), server.close(() => r()))));
    const port = (server.address() as { port: number }).port;
    // Apple's nc connects: it passes as itself, not as the viewer.
    const nc = spawn("/usr/bin/nc", ["127.0.0.1", String(port)], { stdio: ["pipe", "ignore", "ignore"] });
    cleanup.push(() => nc.kill("SIGKILL"));
    for (let i = 0; i < 100 && !accepted.length; i++) await new Promise((r) => setTimeout(r, 30));
    const first = accepted[0]!;
    const theirs = { address: "127.0.0.1", port: first.remotePort! };
    const ours = { address: "127.0.0.1", port: first.localPort! };
    expect(await heldBy(theirs, ours, NC)).toMatchObject({ ok: true });
    expect((await heldBy(theirs, ours, SCREEN_VIEWER)).ok).toBe(false);
    // This Node connects: refused.
    const mine = connect(port, "127.0.0.1");
    await once(mine, "connect");
    cleanup.push(() => mine.destroy());
    for (let i = 0; i < 100 && accepted.length < 2; i++) await new Promise((r) => setTimeout(r, 30));
    const second = accepted[1]!;
    expect((await heldBy({ address: "127.0.0.1", port: second.remotePort! }, { address: "127.0.0.1", port: second.localPort! }, NC)).ok).toBe(false);
  });
});

/**
 * What the log says at each step (docs/connect.md, «La prova a mano»): what was seen (identifier,
 * path, pid as codesign said them) and which step failed, so that one try on the owner's Macs tells
 * the fix. Every step is staged with tools of the test's own (the checks' last argument); the real
 * tools say the main ones further down.
 */
describe("what the log says, step by step", () => {
  const TUPLE = `127.0.0.1:41110<->127.0.0.1:${61234}`;
  const service = { address: "127.0.0.1", port: 41110 };
  const probe = { address: "127.0.0.1", port: 61234 };
  const DAEMON_SHOWN = `Executable=${SCREEN_DAEMON.path}\nIdentifier=${SCREEN_DAEMON.identifier}\nFormat=Mach-O universal (x86_64 arm64e)\nCodeDirectory v=20400 size=1 flags=0x0(none) hashes=1+1 location=embedded\nCDHash=aaaa\n`;
  const ok = (err = "", out = ""): ToolResult => ({ code: 0, out, err });
  const failed = (code: number, err: string): ToolResult => ({ code, out: "", err });
  const LIST = [",state,", "launchd.1,,", "tcp4 *:41110<->*:*,Listen,", "screensharingd.512,,", `tcp4 ${TUPLE},Established,`, "nc.4321,,", `tcp4 127.0.0.1:61234<->127.0.0.1:41110,Established,`].join("\n");
  /** Tools of the test's: nettop says `lists` in turn, codesign as each step is told. */
  function tools(answers: { lists?: ToolResult[]; verify?: ToolResult; shown?: ToolResult | ((pid: number) => ToolResult); anchor?: ToolResult; file?: ToolResult; arch?: Record<string, ToolResult> } = {}): ToolRunner {
    const lists = [...(answers.lists ?? [ok("", LIST)])];
    return async (file, args) => {
      if (file === "/usr/bin/nettop") return lists.length > 1 ? lists.shift()! : lists[0]!;
      if (args[0] === "--verify" && args[1]?.startsWith("+")) return answers.verify ?? ok();
      if (args[0] === "-d" && args.at(-1)?.startsWith("+")) return typeof answers.shown === "function" ? answers.shown(Number(args.at(-1)!.slice(1))) : (answers.shown ?? ok(DAEMON_SHOWN));
      if (args[0] === "--verify") return answers.anchor ?? ok();
      if (args.includes("--arch")) return answers.arch?.[args[args.indexOf("--arch") + 1]!] ?? ok(`CDHash=${args[args.indexOf("--arch") + 1]}-hash\n`);
      return answers.file ?? ok(DAEMON_SHOWN);
    };
  }
  // A live process whose pid the staged codesign speaks of: this one.
  const pid = process.pid;

  it("verified: the holder's identifier, path and pid", async () => {
    // nettop shows screensharingd's pid 512, which this test's codesign answers for: the check asks codesign about it, whatever its real process is.
    const check = await heldBy(service, probe, SCREEN_DAEMON, { run: tools({ lists: [ok("", LIST.replace(/screensharingd\.512/, `screensharingd.${pid}`))] }) });
    expect(check).toEqual({ ok: true, verdict: "apple", found: `${TUPLE} held by ${SCREEN_DAEMON.identifier} at ${SCREEN_DAEMON.path} (pid ${pid}): verified` });
  });

  it("nettop failed: its exit code and the first line it said, unverified", async () => {
    const check = await heldBy(service, probe, SCREEN_DAEMON, { run: tools({ lists: [failed(1, "\nnettop: kernel control unavailable\nsecond line\n")] }) });
    expect(check).toEqual({ ok: false, verdict: "unverified", found: `nettop failed asked who holds ${TUPLE} (exit 1: nettop: kernel control unavailable)` });
    const stopped = await heldBy(service, probe, SCREEN_DAEMON, { run: tools({ lists: [{ code: -1, out: "", err: "", why: "stopped after 5 s or at 4 MiB" }] }) });
    expect(stopped.found).toBe(`nettop failed asked who holds ${TUPLE} (exit -1 (stopped after 5 s or at 4 MiB))`);
  });

  it("nobody holds the tuple: unverified, with nettop's exit, its line count and up to six lines naming the two ports, each with its owner", async () => {
    const elsewhere = [",state,", "launchd.1,,", "tcp6 *.41110<->*.*,Listen,", "tcp4 *:41110<->*:*,Listen,", "screensharingd.512,,", "tcp4 127.0.0.1:41110<->127.0.0.1:61233,Established,", "tcp6 ::ffff:127.0.0.1.41110<->::ffff:127.0.0.1.61234,Established,", "nc.4321,,", "tcp4 127.0.0.1:61234<->127.0.0.1:41110,Established,", "a.1,,", "tcp4 127.0.0.1:41110<->127.0.0.1:1,Established,", "tcp4 127.0.0.1:41110<->127.0.0.1:2,Established,", "tcp4 127.0.0.1:41110<->127.0.0.1:3,Established,"].join("\n");
    const check = await heldBy(service, probe, SCREEN_DAEMON, { run: tools({ lists: [ok("", elsewhere)] }) });
    expect(check.ok).toBe(false);
    expect(check.verdict).toBe("unverified");
    expect(check.found).toBe(
      `nobody holds ${TUPLE} in nettop's list (exit 0, 13 lines; naming :61234 or :41110: ` +
        "screensharingd.512 tcp6 ::ffff:127.0.0.1.41110<->::ffff:127.0.0.1.61234, nc.4321 tcp4 127.0.0.1:61234<->127.0.0.1:41110, launchd.1 tcp6 *.41110<->*.*, launchd.1 tcp4 *:41110<->*:*, screensharingd.512 tcp4 127.0.0.1:41110<->127.0.0.1:61233, a.1 tcp4 127.0.0.1:41110<->127.0.0.1:1)",
    );
    const empty = await heldBy(service, probe, SCREEN_DAEMON, { run: tools({ lists: [ok("", ",state,\n")] }) });
    expect(empty.found).toBe(`nobody holds ${TUPLE} in nettop's list (exit 0, 1 lines; naming :61234 or :41110: none)`);
    // On this Mac the service is the viewing's port, the remote end: the viewer's own port is named first.
    const mine = await heldBy(probe, service, SCREEN_VIEWER, { service: 41110, run: tools({ lists: [ok("", ",state,\n")] }) });
    expect(mine.found).toBe(`nobody holds 127.0.0.1:61234<->127.0.0.1:41110 in nettop's list (exit 0, 1 lines; naming :61234 or :41110: none)`);
  });

  const at = (answers: Parameters<typeof tools>[0]) => heldBy(service, probe, SCREEN_DAEMON, { run: tools({ lists: [ok("", LIST.replace(/screensharingd\.512/, `screensharingd.${pid}`))], ...answers }) });
  const seen = (identifier = SCREEN_DAEMON.identifier, path = SCREEN_DAEMON.path) => `${TUPLE} held by ${identifier} at ${path} (pid ${pid})`;

  it.each([SCREEN_DAEMON, SCREEN_VIEWER])("rejects an unattributed row of the exact tuple in either snapshot ($identifier)", async (expected) => {
    const tuple = "tcp4 127.0.0.1:41111<->127.0.0.1:41112";
    const local = { address: "127.0.0.1", port: 41111 };
    const remote = { address: "127.0.0.1", port: 41112 };
    const known = `fixture.${pid},,\n${tuple},Established,`;
    const incomplete = `${known}\nunreadable owner\n${tuple},Established,`;
    const shown = ok(`Executable=${expected.path}\nIdentifier=${expected.identifier}\nCDHash=aaaa\n`);
    expect(parseNettop(incomplete, local, remote)).toEqual([]);
    for (const snapshots of [[incomplete, known], [known, incomplete]]) {
      const run = tools({ lists: snapshots.map((list) => ok("", list)), shown, file: shown });
      expect(await heldBy(local, remote, expected, { run })).toMatchObject({
        ok: false, verdict: "unverified", found: expect.stringContaining("unknown owner"),
      });
    }
  });

  it("dynamic validity false: not Apple's, with codesign's exit and first line", async () => {
    expect(await at({ verify: failed(1, `+${pid}: invalid signature (code or signature have been modified)\n`) })).toEqual({
      ok: false,
      verdict: "not-apple",
      found: `${seen()}: dynamic validity false (codesign --verify +${pid}: exit 1: +${pid}: invalid signature (code or signature have been modified))`,
    });
  });

  it("codesign could not show the process: unverified", async () => {
    expect((await at({ shown: failed(1, `+${pid}: No such process\n`) })).found).toBe(`${TUPLE} held by ? at ? (pid ${pid}): codesign could not show it (codesign -d +${pid}: exit 1: +${pid}: No such process)`);
    expect((await at({ shown: ok(`Executable=${SCREEN_DAEMON.path}\nIdentifier=${SCREEN_DAEMON.identifier}\n`) })).found).toBe(`${seen()}: codesign could not show it (codesign -d +${pid}: exit 0; without CDHash)`);
    expect((await at({ shown: failed(1, "x") })).verdict).toBe("unverified");
  });

  it("the process gone meanwhile: unverified", async () => {
    const child = spawn("/usr/bin/true");
    await once(child, "exit");
    const check = await heldBy(service, probe, SCREEN_DAEMON, { run: tools({ lists: [ok("", LIST.replace(/screensharingd\.512/, `screensharingd.${child.pid}`))] }) });
    expect(check).toEqual({ ok: false, verdict: "unverified", found: `${TUPLE} held by ${SCREEN_DAEMON.identifier} at ${SCREEN_DAEMON.path} (pid ${child.pid}): the process is gone` });
  });

  it("path differs, identifier differs: not Apple's, with what codesign said and what was expected", async () => {
    expect(await at({ shown: ok(`Executable=/usr/bin/nc\nIdentifier=com.apple.nc\nCDHash=bbbb\n`) })).toEqual({ ok: false, verdict: "not-apple", found: `${seen("com.apple.nc", "/usr/bin/nc")}: path differs (expected ${SCREEN_DAEMON.path})` });
    expect((await at({ shown: ok(`Executable=${SCREEN_DAEMON.path}\nIdentifier=com.apple.other\nCDHash=bbbb\n`) })).found).toBe(`${seen("com.apple.other")}: identifier differs (expected ${SCREEN_DAEMON.identifier})`);
  });

  it("the file fails the requirement; its signature cannot be shown; the CDHash is not among the file's", async () => {
    expect(await at({ anchor: failed(3, `${SCREEN_DAEMON.path}: test-requirement: code failed to satisfy specified code requirement(s)\n`) })).toEqual({
      ok: false,
      verdict: "not-apple",
      found: `${seen()}: the file fails anchor apple and identifier "${SCREEN_DAEMON.identifier}" (codesign --verify --strict -R: exit 3: ${SCREEN_DAEMON.path}: test-requirement: code failed to satisfy specified code requirement(s))`,
    });
    expect(await at({ file: failed(1, "unreadable\n") })).toEqual({ ok: false, verdict: "unverified", found: `${seen()}: the file's signature could not be shown (codesign -d: exit 1: unreadable)` });
    // The running code's CDHash (aaaa) against the file's, one per architecture.
    const other = DAEMON_SHOWN.replace("CDHash=aaaa", "CDHash=ffff");
    expect(await at({ file: ok(other) })).toEqual({ ok: false, verdict: "not-apple", found: `${seen()}: the CDHash aaaa is not among the file's (ffff, x86_64-hash, arm64e-hash)` });
    expect((await at({ file: ok(other), arch: { arm64e: ok("CDHash=aaaa\n") } })).ok).toBe(true);
  });

  it("every holder is checked; one not Apple's makes the verdict not-apple; holders that change meanwhile make it unverified", async () => {
    // Two live processes hold the service's end: this one and its parent.
    const two = ok("", LIST.replace(/screensharingd\.512/, `screensharingd.${pid}`) + `\nother.${process.ppid},,\ntcp4 ${TUPLE},Established,`);
    expect((await heldBy(service, probe, SCREEN_DAEMON, { run: tools({ lists: [two] }) })).ok).toBe(true);
    const nc = ok("Executable=/usr/bin/nc\nIdentifier=com.apple.nc\nCDHash=bbbb\n");
    const mixed = await heldBy(service, probe, SCREEN_DAEMON, { run: tools({ lists: [two], shown: (p) => (p === process.ppid ? nc : ok(DAEMON_SHOWN)) }) });
    expect(mixed).toEqual({ ok: false, verdict: "not-apple", found: `${seen()}: verified; com.apple.nc at /usr/bin/nc (pid ${process.ppid}): path differs (expected ${SCREEN_DAEMON.path})` });
    const before = ok("", LIST.replace(/screensharingd\.512/, `screensharingd.${pid}`));
    const changed = await heldBy(service, probe, SCREEN_DAEMON, { run: tools({ lists: [before, ok("", LIST.replace(/screensharingd\.512/, "screensharingd.1"))] }) });
    expect(changed).toEqual({ ok: false, verdict: "unverified", found: `${seen()}: verified; then the holders changed during the check (now: 1)` });
    const lost = await heldBy(service, probe, SCREEN_DAEMON, { run: tools({ lists: [before, failed(1, "gone")] }) });
    expect(lost.found).toBe(`${seen()}: verified; then nettop failed asked again (exit 1: gone)`);
  });

  it("nothing in a line carries an account's name: a home folder's path is masked, control characters go, the length is bounded", async () => {
    expect(forLog("/Users/mario.rossi/bin/x: code object is not signed at all")).toBe("/Users/…/bin/x: code object is not signed at all");
    expect(forLog('at /Users/someone/.nvm/node (pid 1); "/Users/x"')).toBe('at /Users/…/.nvm/node (pid 1); "/Users/…"');
    expect(forLog("a\nb\u0007c")).toBe("a?b?c");
    expect(forLog("x".repeat(400)).length).toBe(301);
    const shown = ok(`Executable=/Users/mario/Applications/Evil.app/Contents/MacOS/Evil\nIdentifier=com.evil\nCDHash=cccc\n`);
    const check = await at({ shown });
    expect(check.found).toBe(`${seen("com.evil", "/Users/…/Applications/Evil.app/Contents/MacOS/Evil")}: path differs (expected ${SCREEN_DAEMON.path})`);
    expect(check.found).not.toContain("mario");
  });

  it.runIf(darwin)("the real tools say the same: nc verified as itself; refused as the daemon or the viewer at «path differs»; this Node's path masked; a Developer ID binary at «the file fails anchor apple»", async () => {
    const nc = spawn("/usr/bin/nc", ["-l", "127.0.0.1", String(await freePort())], { stdio: "ignore" });
    cleanup.push(() => nc.kill("SIGKILL"));
    await new Promise((r) => setTimeout(r, 200));
    expect(await isAppleCode(nc.pid!, NC)).toEqual({ ok: true, verdict: "apple", found: `com.apple.nc at /usr/bin/nc (pid ${nc.pid}): verified` });
    expect(await isAppleCode(nc.pid!, SCREEN_DAEMON)).toEqual({ ok: false, verdict: "not-apple", found: `com.apple.nc at /usr/bin/nc (pid ${nc.pid}): path differs (expected ${SCREEN_DAEMON.path})` });
    expect((await isAppleCode(nc.pid!, SCREEN_VIEWER)).found).toBe(`com.apple.nc at /usr/bin/nc (pid ${nc.pid}): path differs (expected ${SCREEN_VIEWER.path})`);
    expect((await isAppleCode(nc.pid!, { path: "/usr/bin/nc", identifier: "com.apple.other" })).found).toBe(`com.apple.nc at /usr/bin/nc (pid ${nc.pid}): identifier differs (expected com.apple.other)`);
    const node = await isAppleCode(process.pid, NC);
    expect(node.verdict).toBe("not-apple");
    expect(node.found).toMatch(new RegExp(`^node at .+ \\(pid ${process.pid}\\): path differs \\(expected /usr/bin/nc\\)$`));
    expect(node.found).not.toContain(`/Users/${userInfo().username}`);
    // This Node's own binary, signed with a Developer ID: valid, the right path and identifier, but not Apple's anchor.
    const real = realpathSync(process.execPath);
    if (real.startsWith("/System/") || real.startsWith("/usr/")) return;
    const asItself = await isAppleCode(process.pid, { path: real, identifier: "node" });
    expect(asItself.verdict).toBe("not-apple");
    expect(asItself.found).toMatch(/: the file fails anchor apple and identifier "node" \(codesign --verify --strict -R: exit \d+: .*\)$/);
  });
});

describe("the fixed place and the internal seams", () => {
  const source = (file: string) => readFileSync(join(__dirname, file), "utf8");
  it("production builds the fixed connector and the verified handoff: the command line passes no seam, and nothing of the screen reads the environment", () => {
    const main = source("main.ts");
    // startHost and startViewer, each called with ONE argument (an object literal), never their internal one.
    expect(main).toMatch(/startHost\(\{[\s\S]*?\}\)\.then\(/);
    expect(main).not.toMatch(/startHost\([^)]*\},\s*\{/);
    expect(main).toMatch(/const viewer = startViewer\(\{[\s\S]*?\}\);/);
    const screenCommand = main.slice(main.indexOf("async function screen()"), main.indexOf("async function host()"));
    expect(screenCommand).toMatch(/startViewer\(\{/);
    expect(screenCommand).not.toMatch(/internals|admits/);
    expect(main).not.toMatch(/internals|screen:\s*\{\s*open/);
    // The connector is the fixed one unless a caller in this process gives another.
    expect(source("host.ts")).toMatch(/service: internals\.screen \?\? fixedScreenService\(\),/);
    expect(source("screen-service.ts")).toMatch(/export const SCREEN_HOST = "127\.0\.0\.1";\nexport const SCREEN_PORT = \d+;/);
    expect(source("screen-service.ts")).toMatch(/export function fixedScreenService\(\): ScreenService \{\n  if \(process\.platform !== "darwin"\) return \{ open: async \(\) => \(\{ ok: false, reason: "no-service", who: "Screen Sharing requires macOS" \}\) \};\n  return \{ open: \(signal, created\) => openVerified\(SCREEN_HOST, SCREEN_PORT, SCREEN_DAEMON, signal, created\) \};/);
    expect(source("viewer.ts")).toMatch(/const admits = internals\.admits \?\? appleViewer;/);
    for (const file of ["screen.ts", "screen-door.ts", "screen-service.ts", "code-identity.ts", "viewer.ts"]) expect(source(file), file).not.toMatch(/process\.env|getenv/);
    // The far side names nothing: the door reads no header of the stream but what the host checked before.
    expect(source("screen-door.ts")).not.toMatch(/headers\[|:path|:authority/);
  });
});
