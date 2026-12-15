import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo, type Server } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { ALWAYS, browserArguments, browserEnvironment, drivePage, dumpDom, findHeadless, headless, judge, pageUrl } from "./headless-chromium";

/**
 * The one module that starts a browser for a test (headless-chromium.ts): what it accepts as a
 * browser, what it gives every run, how a run ends; and that no other file under apps/ or scripts/
 * starts a browser by itself.
 */
const MODULE = join(process.cwd(), "apps/renderer/src/test/headless-chromium.ts");
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "hc-test-")));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
// The port switch, spelt here only in two pieces: the module must never contain it.
const PORT_SWITCH = "remote-debugging" + "-port";
const HOST_RULE = "--host-resolver-rules=MAP * ~NOTFOUND";

/** A stand-in for a headless shell on disk (never run): an executable file and the resource beside it. */
function shellAt(folder: string, name = "chrome-headless-shell") {
  mkdirSync(folder, { recursive: true });
  const binary = join(folder, name);
  writeFileSync(binary, "#!/bin/sh\nexit 0\n");
  chmodSync(binary, 0o755);
  writeFileSync(join(folder, "headless_lib_data.pak"), "");
  return binary;
}

describe("which binary is a browser for a test", () => {
  it("only a headless shell by its real path: nothing in an app bundle or an Applications folder, not through a link either", () => {
    const home = join(scratch, "home");
    const good = shellAt(join(scratch, "cache", "chrome-headless-shell-mac-arm64"));
    expect(judge(good, home)).toEqual({ binary: realpathSync(good) });
    // Inside an app bundle, and a link that leads there.
    const bundled = shellAt(join(scratch, "Chromium.app", "Contents", "MacOS"));
    expect(judge(bundled, home).why).toMatch(/inside an app bundle/);
    const link = join(scratch, "innocent-name");
    symlinkSync(bundled, link);
    expect(judge(link, home).why).toMatch(/inside an app bundle/);
    // Under ~/Applications (the account's own).
    const inHome = shellAt(join(home, "Applications", "tools"));
    expect(judge(inHome, home).why).toMatch(/under an Applications folder/);
    // Under /Applications: the owner's Google Chrome, if this Mac has it, is refused whatever it is called.
    const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    if (existsSync(chrome)) expect(judge(chrome, home).why).toMatch(/under an Applications folder/);
    // Not a headless shell: another name, or no headless resources beside it.
    expect(judge(shellAt(join(scratch, "other"), "chromium"), home).why).toMatch(/not a headless shell/);
    const bare = join(scratch, "bare", "chrome-headless-shell");
    mkdirSync(join(scratch, "bare"));
    writeFileSync(bare, "");
    chmodSync(bare, 0o755);
    expect(judge(bare, home).why).toMatch(/not a headless shell/);
    expect(judge(join(scratch, "nowhere"), home).why).toMatch(/does not exist/);
  });

  it("CADREGA_TEST_CHROMIUM refused is said, never passed over; else the newest Playwright headless shell; else none, and why", () => {
    const home = join(scratch, "playwright-home");
    const cache = join(home, "Library", "Caches", "ms-playwright");
    shellAt(join(cache, "chromium_headless_shell-999", "chrome-headless-shell-mac-arm64"));
    const newest = shellAt(join(cache, "chromium_headless_shell-1243", "chrome-headless-shell-mac-arm64"));
    expect(findHeadless({}, home)).toEqual({ binary: realpathSync(newest) });
    const bundled = shellAt(join(scratch, "Named.app", "Contents", "MacOS"));
    const refused = findHeadless({ CADREGA_TEST_CHROMIUM: bundled }, home);
    expect(refused.binary).toBeUndefined();
    expect(refused.why).toMatch(/^CADREGA_TEST_CHROMIUM refused: .*inside an app bundle/);
    expect(findHeadless({ CADREGA_TEST_CHROMIUM: newest }, home)).toEqual({ binary: realpathSync(newest) });
    expect(findHeadless({}, join(scratch, "empty-home")).why).toMatch(/^no chrome-headless-shell/);
  });
});

describe("what every run is given", () => {
  it("headless, the mock Keychain, no network to go to, no port: the same switches in both forms, the page last", () => {
    const url = "file:///private/tmp/page.html";
    const dump = browserArguments("/f", url, { dump: true, virtualTimeMs: 10_000 });
    const drive = browserArguments("/f", url, { drive: true });
    for (const args of [dump, drive]) {
      expect(args.slice(0, ALWAYS.length)).toEqual([...ALWAYS]);
      expect(args[0]).toBe("--headless");
      expect(args.filter((a) => a.startsWith("--user-data-dir="))).toEqual(["--user-data-dir=/f"]);
      expect(args.at(-1)).toBe(url);
      expect(args.some((a) => a.includes(PORT_SWITCH))).toBe(false);
      // No network address in any argument: the only URL is the page's file:// one.
      expect(args.filter((a) => /[a-z]+:\/\//i.test(a))).toEqual([url]);
      expect(args.some((a) => /\b\d{1,3}(\.\d{1,3}){3}\b|localhost/i.test(a))).toBe(false);
    }
    for (const required of ["--use-mock-keychain", "--disable-background-networking", "--no-first-run", "--no-default-browser-check", "--disable-component-update", "--disable-sync",
      "--disable-extensions", "--disable-default-apps", "--metrics-recording-only", "--disable-features=MediaRouter,DialMediaRouteProvider,GlobalMediaControls",
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp", "--host-resolver-rules=MAP * ~NOTFOUND"])
      expect(ALWAYS).toContain(required);
    expect(dump.slice(ALWAYS.length + 1, -1)).toEqual(["--virtual-time-budget=10000", "--dump-dom"]);
    expect(drive.slice(ALWAYS.length + 1, -1)).toEqual(["--remote-debugging-pipe"]);
    expect(() => browserArguments("/f", "http://example.com/", { drive: true })).toThrow(/only a file:\/\/ page/);
    // The module itself never names the port switch.
    expect(readFileSync(MODULE, "utf8").includes(PORT_SWITCH)).toBe(false);
  });

  it("the guard's fingerprint of the browser's start follows its switches and its judgement, not its comments; it is the approved one", async () => {
    // The guard itself (scripts/check-shell-guard.mjs), on a copy of this module's text changed in memory.
    const guard = pathToFileURL(join(process.cwd(), "scripts/check-shell-guard.mjs")).href;
    const { directShellSignatures } = await import(guard);
    const name = "apps/renderer/src/test/headless-chromium.ts";
    const source = readFileSync(MODULE, "utf8");
    const print = (text: string) => (directShellSignatures(text, name) as string[])[0];
    const start = print(source);
    expect(start).toMatch(/^spawn\(headless\.binary\) [0-9a-f]{64}$/);
    const changed = (from: string, to: string) => {
      expect(source.includes(from), from).toBe(true);
      return print(source.replace(from, to));
    };
    // A switch dropped, the judgement loosened: another fingerprint, so the approval no longer holds.
    expect(changed('  "--use-mock-keychain",\n', "")).not.toBe(start);
    expect(changed('  "--headless",\n', "")).not.toBe(start);
    expect(changed('  "--host-resolver-rules=MAP * ~NOTFOUND",\n', "")).not.toBe(start);
    expect(changed('if (under(real, "/Applications") ||', 'if (false && under(real, "/Applications") ||')).not.toBe(start);
    expect(changed('if (real.split(sep).some((part) => lower(part).endsWith(".app")))', "if (false)")).not.toBe(start);
    expect(changed('const SHELL = "chrome-headless-shell";', 'const SHELL = "Google Chrome";')).not.toBe(start);
    // A comment is not the start.
    expect(changed("// `judge`, `findHeadless`", "// (a note) `judge`, `findHeadless`")).toBe(start);
    // And it is the one the allow-list approves.
    const approvals = JSON.parse(readFileSync(join(process.cwd(), "scripts/check-shell-allowlist.json"), "utf8"));
    expect(approvals[name]).toEqual([start]);
  });

  it("its folder as HOME and CFFIXED_USER_HOME, its TMPDIR inside, the system's PATH: nothing of the caller's environment", () => {
    expect(browserEnvironment("/f")).toEqual({ HOME: "/f", CFFIXED_USER_HOME: "/f", TMPDIR: "/f/tmp", PATH: "/usr/bin:/bin" });
  });

  it("only a page the test wrote in the temporary folder", () => {
    const page = join(scratch, "page.html");
    writeFileSync(page, "<p>x</p>");
    expect(pageUrl(page)).toBe(pathToFileURL(page).href);
    expect(() => pageUrl(join(scratch, "missing.html"))).toThrow(/no page/);
    expect(() => pageUrl(scratch)).toThrow(/not a page the test wrote/);
    expect(() => pageUrl(join(process.cwd(), "package.json"))).toThrow(/not a page the test wrote/);
  });
});

describe.skipIf(!headless.binary)("a run, with the headless shell", () => {
  const groupGone = (pid: number) => {
    try {
      process.kill(-pid, 0);
      return false;
    } catch {
      return true;
    }
  };
  const page = () => {
    const file = join(mkdtempSync(join(scratch, "page-")), "page.html");
    writeFileSync(file, '<!doctype html><pre id="result"></pre><script>document.getElementById("result").textContent = "ok " + (40 + 2); window.__ready = true;</script>');
    return file;
  };

  // The control run: the module's own start without its host rule, in this test only, against this
  // test's own loopback listeners; its own folder and process group, killed and removed at the end.
  const control = async (file: string) => {
    const folder = mkdtempSync(join(realpathSync(tmpdir()), "hc-"));
    mkdirSync(join(folder, "tmp"));
    const all = browserArguments(folder, pageUrl(file), { dump: true, virtualTimeMs: 3000 });
    const args = all.filter((a) => a !== HOST_RULE);
    expect(args.length).toBe(all.length - 1);
    const child = spawn(headless.binary!, args, { detached: true, env: browserEnvironment(folder), stdio: ["ignore", "pipe", "pipe"] });
    child.stdout!.resume();
    child.stderr!.resume();
    const kill = () => {
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        /* gone */
      }
    };
    const limit = setTimeout(kill, 30_000);
    try {
      await new Promise((resolve) => child.once("close", resolve));
    } finally {
      clearTimeout(limit);
      kill();
      rmSync(folder, { recursive: true, force: true });
    }
  };

  it("an address written out is stopped as a name is: no connection reaches the test's loopback listeners; without the rule the same page connects", async () => {
    const accepted = { v4: 0, v6: 0 };
    const listen = (host: string, key: "v4" | "v6") =>
      new Promise<Server>((resolve, reject) => {
        const server = createServer((socket) => {
          accepted[key]++;
          socket.destroy();
        });
        server.once("error", reject);
        server.listen(0, host, () => resolve(server));
      });
    const four = await listen("127.0.0.1", "v4");
    const six = await listen("::1", "v6");
    const port = (server: Server) => (server.address() as AddressInfo).port;
    try {
      const file = join(mkdtempSync(join(scratch, "ip-")), "page.html");
      writeFileSync(file, `<!doctype html><pre id="result"></pre><script>
        const v4 = "127.0.0.1:${port(four)}", v6 = "[::1]:${port(six)}";
        const outcome = (promise) => promise.then(() => "reached", () => "failed");
        Promise.all([
          outcome(fetch("http://" + v4 + "/f")),
          new Promise((r) => { const w = new WebSocket("ws://" + v4 + "/w"); w.onopen = () => r("reached"); w.onerror = () => r("failed"); }),
          new Promise((r) => { const i = new Image(); i.onload = () => r("reached"); i.onerror = () => r("failed"); i.src = "http://" + v4 + "/i.png"; }),
          outcome(fetch("http://" + v6 + "/f")),
        ]).then((said) => { document.getElementById("result").textContent = said.join(" "); });
      </script>`);
      // A: the module, with its rule.
      const ruled = await dumpDom(file, { virtualTimeMs: 3000, limitMs: 30_000 });
      expect(ruled.status, ruled.stderr.slice(-400)).toBe(0);
      const withRule = { ...accepted };
      // B: the control, without it: the listeners must hear it, or A's zero would prove nothing.
      accepted.v4 = accepted.v6 = 0;
      await control(file);
      const withoutRule = { ...accepted };
      console.info(`headless-chromium: loopback connections with the host rule ${JSON.stringify(withRule)}, without it ${JSON.stringify(withoutRule)}; the page said with it: ${/<pre id="result">([^<]*)<\/pre>/.exec(ruled.stdout)?.[1] ?? "-"}`);
      expect(withRule).toEqual({ v4: 0, v6: 0 });
      expect(withoutRule.v4, JSON.stringify(withoutRule)).toBeGreaterThan(0);
      expect(withoutRule.v6, JSON.stringify(withoutRule)).toBeGreaterThan(0);
    } finally {
      four.close();
      six.close();
    }
  }, 60_000);

  it("the DOM of a local page: the browser ends by itself, its folder goes", async () => {
    const dumped = await dumpDom(page(), { limitMs: 30_000 });
    expect(dumped.status, dumped.stderr.slice(-400)).toBe(0);
    expect(dumped.stdout).toContain('<pre id="result">ok 42</pre>');
    expect(existsSync(dumped.folder)).toBe(false);
  }, 40_000);

  it("a driven page over the pipe: no port listens in its group; closed, the group and the folder are gone", async () => {
    const driven = await drivePage(page(), { limitMs: 30_000 });
    try {
      let ready = false;
      for (let i = 0; i < 200 && !ready; i++) {
        ready = (await driven.send("Runtime.evaluate", { expression: "window.__ready === true", returnByValue: true })).result.value === true;
        if (!ready) await new Promise((r) => setTimeout(r, 25));
      }
      expect(ready).toBe(true);
      const value = await driven.send("Runtime.evaluate", { expression: "document.getElementById('result').textContent", returnByValue: true });
      expect(value.result.value).toBe("ok 42");
      // lsof: every TCP socket listening in the browser's process group (exit 1 and nothing said: none).
      const listening = spawnSync("/usr/sbin/lsof", ["-nP", "-a", "-g", String(driven.pid), "-iTCP", "-sTCP:LISTEN"], { encoding: "utf8" });
      expect(listening.stdout.trim()).toBe("");
    } finally {
      await driven.close();
    }
    expect(groupGone(driven.pid)).toBe(true);
    expect(existsSync(driven.folder)).toBe(false);
  }, 40_000);

  it("the worker killed outright: the pipe closes and the browser ends with it, nothing of its group left", async () => {
    // A stand-in for a test's worker: a Node process that drives a page with this module and says
    // the browser's pid and folder, then is killed with SIGKILL (no `finally`, no `exit` handler runs).
    const worker = join(mkdtempSync(join(scratch, "worker-")), "worker.mjs");
    writeFileSync(worker, `
      const { drivePage } = await import(${JSON.stringify(pathToFileURL(MODULE).href)});
      const driven = await drivePage(process.argv[2], { limitMs: 60_000 });
      process.stdout.write("pid " + driven.pid + " " + driven.folder + "\\n");
      setInterval(() => {}, 1000);
    `);
    const env = { PATH: "/usr/bin:/bin", HOME: homedir(), TMPDIR: tmpdir(), ...(process.env.CADREGA_TEST_CHROMIUM ? { CADREGA_TEST_CHROMIUM: process.env.CADREGA_TEST_CHROMIUM } : {}) };
    const parent = spawn(process.execPath, [worker, page()], { env, stdio: ["ignore", "pipe", "pipe"] });
    let said = "", errors = "";
    parent.stderr!.on("data", (c) => (errors += c));
    const line = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no browser said: " + errors.slice(-400))), 20_000);
      parent.stdout!.on("data", (c) => {
        said += c;
        const found = /^pid (\d+) (\S+)$/m.exec(said);
        if (found) {
          clearTimeout(timer);
          resolve(found[0]);
        }
      });
    });
    const [, pid, folder] = /^pid (\d+) (\S+)$/.exec(line)!;
    expect(groupGone(Number(pid))).toBe(false);
    parent.kill("SIGKILL");
    let gone = false;
    for (let i = 0; i < 100 && !gone; i++) {
      gone = groupGone(Number(pid));
      if (!gone) await new Promise((r) => setTimeout(r, 100));
    }
    try {
      expect(gone, "the browser's process group outlived its worker").toBe(true);
    } finally {
      // The killed worker could not remove its run's folder.
      if (!gone) process.kill(-Number(pid), "SIGKILL");
      rmSync(folder, { recursive: true, force: true });
    }
  }, 40_000);
});

describe("nothing else starts a browser", () => {
  it("no file under apps/ or scripts/ both loads child_process and names a browser, but this module (and this test)", () => {
    // «A browser»: a Chromium or Chrome build other than Cadrega's own Electron helper, as a file names
    // it to start it: the headless shell's name, Google Chrome, a Chromium app, Playwright's cache,
    // the variable that names one for the tests, or a switch only such a browser takes here. A file
    // that can start a process (it loads child_process) and names one of these starts a browser.
    // Electron, the shell and the scripts that drive them are not browsers: they are under the
    // shield's own inventory (check-shell-guard.mjs, check-shell-allowlist.json).
    const browser = /chrome-headless-shell|Google Chrome|Chromium\.app|ms-playwright|CADREGA_TEST_CHROMIUM|--dump-dom|remote-debugging-pipe/;
    const skip = new Set(["node_modules", "dist", "out", "target", "review-tests"]);
    const found: string[] = [];
    const walk = (folder: string) => {
      for (const entry of readdirSync(folder, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          if (!skip.has(entry.name) && !entry.name.startsWith(".")) walk(join(folder, entry.name));
          continue;
        }
        if (!/\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(entry.name)) continue;
        const path = join(folder, entry.name);
        const text = readFileSync(path, "utf8");
        if (/child_process/.test(text) && browser.test(text)) found.push(relative(process.cwd(), path));
      }
    };
    walk(join(process.cwd(), "apps"));
    walk(join(process.cwd(), "scripts"));
    expect(found.sort()).toEqual(["apps/renderer/src/test/headless-chromium.test.ts", "apps/renderer/src/test/headless-chromium.ts"]);
  });
});
