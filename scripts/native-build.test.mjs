import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  linkSync,
  lstatSync,
  symlinkSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
  existsSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { buildNative } from "./build.mjs";

test(
  "a failed native build removes stale addons and strict mode fails the check",
  { skip: process.platform !== "darwin" },
  () => {
    const root = mkdtempSync(join(tmpdir(), "cadrega-native-build-"));
    const cwd = process.cwd(),
      required = process.env.CADREGA_REQUIRE_NATIVE;
    try {
      process.chdir(root);
      mkdirSync("apps/desktop/native", { recursive: true });
      mkdirSync("dist/desktop", { recursive: true });
      writeFileSync(
        "apps/desktop/native/fixture.mm",
        "#error intentional build failure\n",
      );
      writeFileSync("dist/desktop/fixture.node", "stale addon");
      delete process.env.CADREGA_REQUIRE_NATIVE;
      buildNative("fixture", "feature disabled");
      assert.equal(existsSync("dist/desktop/fixture.node"), false);
      writeFileSync("dist/desktop/fixture.node", "stale addon");
      process.env.CADREGA_REQUIRE_NATIVE = "1";
      assert.throws(() => buildNative("fixture", "feature disabled"));
      assert.equal(existsSync("dist/desktop/fixture.node"), false);
    } finally {
      process.chdir(cwd);
      if (required === undefined) delete process.env.CADREGA_REQUIRE_NATIVE;
      else process.env.CADREGA_REQUIRE_NATIVE = required;
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test("the shared AppKit hooks permit only safe passive window ordering", { skip: process.platform !== "darwin" }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "cadrega-native-hooks-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fixture = fileURLToPath(new URL("../apps/native/shield-backstop.test.m", import.meta.url));
  const executable = join(root, "shield-hook-fixture");
  const compile = spawnSync("/usr/bin/clang", [
    "-fobjc-arc", "-fblocks", "-framework", "AppKit", "-framework", "CoreGraphics",
    fixture, "-o", executable,
  ], { encoding: "utf8" });
  assert.ifError(compile.error);
  assert.equal(compile.status, 0, compile.stderr);

  const run = (scenario) => {
    // Bounded: a fixture that hangs fails its test instead of outliving the run (26 Nov 2026: a
    // say-blocking-pipe-full fixture and its node --test were found alive four days later).
    const result = spawnSync(executable, [scenario], { encoding: "utf8", timeout: 20_000, killSignal: "SIGKILL" });
    assert.ifError(result.error);
    return result;
  };

  for (const [scenario, hidden] of [["show-inactive", 0], ["hidden", 1]]) {
    await t.test(`Electron showInactive forwards passive unhide with hidden=${hidden}`, () => {
      const result = run(scenario);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, `original unhide hidden=${hidden}\norderWindow -1 relativeTo 0\norderWindow 1 relativeTo 0\norderWindow 0 relativeTo 0\n`);
      assert.match(result.stderr, new RegExp(`before unhideWithoutActivation hidden=${hidden} active=0 policy=2 windows=1`));
      assert.match(result.stderr, /after unhideWithoutActivation hidden=0 active=0 policy=2 windows=1/);
      assert.match(result.stderr, /orderWindow:relativeTo: hidden=0 active=0 policy=2 level=-\d+ visible=0 occlusion=0x0/);
      assert.match(result.stderr, /orderFrontRegardless hidden=0 active=0 policy=2 level=-\d+ visible=1 occlusion=0x0/);
      assert.match(result.stderr, /orderOut: hidden=0 active=0 policy=2 level=-\d+ visible=1 occlusion=0x0/);
    });
  }

  await t.test("GPUI passive ordering and AppKit visibility keep the window non-key and non-main", () => {
    const result = run("gpui-order");
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "orderWindow 1 relativeTo 0\n");
  });

  const refusals = [
    ["unsafe-restore", "window ordered at a level outside the shield"],
    ["wrong-policy", "passive unhide requires an inactive Prohibited application"],
    ["active-after-restore", "passive unhide requires an inactive Prohibited application", "original unhide hidden=1\n"],
    ["hide", "hide:"],
    ["hide-others", "hideOtherApplications:"],
    ["unhide", "unhide:"],
    ["unhide-all", "unhideAllApplications:"],
    ["wrong-level", "window ordered at a level outside the shield"],
    ["pointer-enabled", "window ordered with pointer input enabled"],
    ["key-window", "window ordered with key or main capability"],
    ["make-key", "makeKeyAndOrderFront:"],
    ["make-main", "makeMainWindow"],
    ["visible-at-wrong-level", "window ordered at a level outside the shield"],
    ["raise-visible", "visible window level change", "orderWindow 1 relativeTo 0\n"],
    ["attach-wrong-level", "window ordered at a level outside the shield"],
  ];
  for (const [scenario, reason, orders = ""] of refusals) {
    await t.test(scenario, () => {
      const result = run(scenario);
      assert.equal(result.status, 79, result.stderr);
      // The reason, and for one about a window, which window: its class, its level against the
      // shield's, what it is and can do (diagnosis only: what is refused is as it was).
      const about = /^(window ordered|visible window)/.test(reason);
      const words = about ? String.raw` \[ShieldTestWindow level=-?\d+ shield=-?\d+ key=[01] main=[01] can-key=0 can-main=0 ignores-pointer=[01] visible=[01]\]` : "";
      assert.match(result.stderr, new RegExp(`shield violation pid \\d+: AppKit backstop: ${reason.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}${words}\n`), result.stderr);
      assert.equal(result.stdout, orders);
    });
  }

  // ---- A refusal's reason on a stderr that does not take it (shield-backstop.h
  // `shield_say_refusal`). On 2026-11-21 a helper ended with status 79 and its reason was
  // nowhere: it had been printed with C's stderr into a pipe that was full, or had been once.
  // The scenarios make their own stderr (a pipe filled to the brim); the check's profile is a
  // private folder here, named by the proof its launcher gives (CADREGA_CHECK_DATA).
  const line = "shield violation pid 1: AppKit backstop: a reason\n";
  // The bound the shield waits a pipe for is 20 ms; a loaded Mac is given room, a hang is not.
  const BOUND_MS = 250;
  const profileOf = (name) => {
    const path = join(realpathSync(root), name);
    mkdirSync(path, { mode: 0o700 });
    const info = lstatSync(path, { bigint: true });
    return { path, proof: JSON.stringify({ path, dev: String(info.dev), ino: String(info.ino) }), kept: join(path, "shield-refusals.log") };
  };
  const withProof = (proof, scenario) => {
    const before = process.env.CADREGA_CHECK_DATA;
    if (proof === undefined) delete process.env.CADREGA_CHECK_DATA;
    else process.env.CADREGA_CHECK_DATA = proof;
    try {
      const started = performance.now();
      const result = run(scenario);
      return { ...result, wall: performance.now() - started, took: Number(/took_ms=([\d.]+)/.exec(result.stdout)?.[1]) };
    } finally {
      if (before === undefined) delete process.env.CADREGA_CHECK_DATA;
      else process.env.CADREGA_CHECK_DATA = before;
    }
  };
  const keptIn = (profile) => (existsSync(profile.kept) ? readFileSync(profile.kept, "utf8") : undefined);

  for (const scenario of ["say-pipe-full", "say-blocking-pipe-full", "say-no-reader"]) {
    await t.test(`${scenario}: the reason is kept in the check's profile, and the wait is bounded`, () => {
      const profile = profileOf(scenario);
      const result = withProof(profile.proof, scenario);
      assert.equal(result.status, 0, result.stderr);
      assert.ok(result.took < BOUND_MS, `waited ${result.took} ms`);
      assert.equal(keptIn(profile), line);
      assert.equal(lstatSync(profile.kept).mode & 0o777, 0o600);
    });
  }

  await t.test("a pipe that takes the line within the wait gets it, and nothing is kept elsewhere", () => {
    const profile = profileOf("drained");
    const result = withProof(profile.proof, "say-pipe-drained");
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^arrived=1 /);
    assert.ok(result.took < BOUND_MS, `waited ${result.took} ms`);
    assert.equal(keptIn(profile), undefined);
  });

  await t.test("after one reason a full pipe refused, the next one arrives once the pipe is read", () => {
    const profile = profileOf("after-full");
    const result = withProof(profile.proof, "say-after-full");
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^arrived=1 /);
    // The first went to the profile, the second to the pipe.
    assert.equal(keptIn(profile), line);
  });

  await t.test("the real refusal on a full pipe: status 79 within the bound, its reason in the profile", () => {
    const profile = profileOf("halt");
    const result = withProof(profile.proof, "halt-pipe-full");
    assert.equal(result.status, 79, result.stderr);
    assert.equal(result.signal, null);
    assert.ok(result.wall < 2000, `the process took ${result.wall} ms to end`);
    assert.match(keptIn(profile), /^shield violation pid \d+: AppKit backstop: hide:\n$/);
  });

  await t.test("with no profile named, or one that is not the folder its proof names, nothing is written anywhere and the wait is still bounded", () => {
    const none = withProof(undefined, "say-pipe-full");
    assert.equal(none.status, 0, none.stderr);
    assert.ok(none.took < BOUND_MS, `waited ${none.took} ms`);
    const profile = profileOf("other");
    for (const proof of [
      profile.proof.replace(/"ino":"(\d+)"/, (_, ino) => `"ino":"${BigInt(ino) + 1n}"`),
      JSON.stringify({ path: profile.path + "/../other", dev: "1", ino: "1" }),
      "not a proof",
    ]) {
      const result = withProof(proof, "say-pipe-full");
      assert.equal(result.status, 0, result.stderr);
      assert.ok(result.took < BOUND_MS);
      assert.equal(keptIn(profile), undefined, proof);
    }
    // A profile other users can enter is not private: nothing is kept in it.
    chmodSync(profile.path, 0o755);
    assert.equal(withProof(profile.proof, "say-pipe-full").status, 0);
    assert.equal(keptIn(profile), undefined);
  });

  for (const scenario of ["say-stderr-closed", "say-socket-full"]) {
    await t.test(`${scenario}: the reason is kept in the check's profile, and the wait is bounded`, () => {
      const profile = profileOf(scenario);
      const result = withProof(profile.proof, scenario);
      assert.equal(result.status, 0, result.stderr);
      assert.ok(result.took < BOUND_MS, `waited ${result.took} ms`);
      assert.equal(keptIn(profile), line);
    });
  }

  await t.test("a FIFO where the kept file would be is not waited for: the writer returns, and the real refusal ends with 79", () => {
    // The shield's reviewer, on f5ccd19c: opened to write with no reader, a FIFO waits for ever, and
    // the check that it is a file came after. The refusal never ended.
    let profile = profileOf("fifo");
    const said = withProof(profile.proof, "say-fifo-at-name");
    assert.equal(said.status, 0, said.stderr);
    assert.ok(said.took < BOUND_MS, `waited ${said.took} ms`);
    assert.ok(lstatSync(profile.kept).isFIFO());
    profile = profileOf("fifo-halt");
    const halted = withProof(profile.proof, "halt-fifo-at-name");
    assert.equal(halted.status, 79, halted.stderr);
    assert.equal(halted.signal, null);
    assert.ok(halted.wall < 2000, `the process took ${halted.wall} ms to end`);
  });

  await t.test("a link where the kept file would be is not written through: nothing outside the profile changes", () => {
    for (const kind of ["symlink", "hardlink"]) {
      const profile = profileOf(kind);
      const outside = profile.path + ".outside";
      writeFileSync(outside, "untouched\n", { mode: 0o600 });
      if (kind === "symlink") symlinkSync(outside, profile.kept);
      else linkSync(outside, profile.kept);
      const result = withProof(profile.proof, "say-pipe-full");
      assert.equal(result.status, 0, result.stderr);
      assert.ok(result.took < BOUND_MS, `waited ${result.took} ms`);
      assert.equal(readFileSync(outside, "utf8"), "untouched\n", kind);
    }
  });

  await t.test("a reason longer than a line is cut, and is one line still", () => {
    const profile = profileOf("long");
    const result = withProof(profile.proof, "halt-long-reason");
    assert.equal(result.status, 79, result.stderr);
    const kept = keptIn(profile);
    assert.equal(Buffer.byteLength(kept), 511);
    assert.match(kept, /^shield violation pid \d+: AppKit backstop: x+\n$/);
  });

  for (const scenario of ["refuse-held", "refuse-held-blocked"]) {
    await t.test(`${scenario}: whatever holds the process after a refusal began, the deadline ends it with 79`, () => {
      const result = withProof(undefined, scenario);
      assert.equal(result.status, 79, result.stderr);
      assert.equal(result.signal, null);
      // 50 ms, and a loaded Mac's room; without the deadline the scenario waits for ever.
      assert.ok(result.wall < 2000, `the process took ${result.wall} ms to end`);
    });
  }

  await t.test("a stderr that takes the line is written as before: the reason there, nothing kept in the profile", () => {
    const profile = profileOf("free");
    const result = withProof(profile.proof, "hide");
    assert.equal(result.status, 79, result.stderr);
    assert.match(result.stderr, /^shield violation pid \d+: AppKit backstop: hide:\n$/);
    assert.equal(keptIn(profile), undefined);
  });
});

// The helper's look at its application (apps/desktop/native/shield-application.h, called by
// check-shield.mm `inspect`): read once, judged from those values, and a refusal says what was
// judged and what LaunchServices says when asked again. No AppKit is started: the readings are the
// fixture's.
test("the helper judges its application's readings as it read them, and says them", { skip: process.platform !== "darwin" }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "cadrega-native-application-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fixture = fileURLToPath(new URL("../apps/desktop/native/shield-application.test.m", import.meta.url));
  const executable = join(root, "shield-application-fixture");
  const compile = spawnSync("/usr/bin/clang", ["-fobjc-arc", "-fblocks", "-framework", "AppKit", "-framework", "CoreGraphics", fixture, "-o", executable], { encoding: "utf8" });
  assert.ifError(compile.error);
  assert.equal(compile.status, 0, compile.stderr);
  const run = (scenario) => {
    const result = spawnSync(executable, [scenario], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" }, timeout: 20_000, killSignal: "SIGKILL" });
    assert.ifError(result.error);
    return result;
  };
  const reason = "helper shield violation pid \\d+: application unavailable, active, or policy differs from Prohibited";
  const differed = (policy, process, fresh, stage) =>
    `helper shield pid \\d+: process reading differed once: policy=${policy} process-policy=${process} fresh-policy=${fresh} stage=${stage}\\n`;
  const passed = (scenario, lines) => {
    const result = run(scenario);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "passed\n");
    assert.match(result.stderr, new RegExp(`^${lines.join("")}$`), result.stderr);
  };
  const refused = (scenario, said, { before = [], between = "" } = {}) => {
    const result = run(scenario);
    assert.equal(result.status, 79, result.stderr);
    assert.match(result.stderr, new RegExp(`^${before.join("")}${reason} \\[${said}\\]\\n$`), result.stderr);
    assert.equal(result.stdout, between);
  };
  const sample = "activation policy sample";
  const armed = "armed \\[cadrega-shield-test\\]";
  const state = (stage, policy, process, fresh, active = 0) => `stage=${stage} app=1 windows=1 active=${active} policy=${policy} process-policy=${process} fresh-policy=${fresh}`;
  await t.test("as the shield wants it: passed, nothing said", () => {
    passed("fine", []);
    passed("armed", []);
  });
  // While another app starts on the Mac, NSApp's policy and the process's read for an instant the type
  // the bundle declares (0 for the Electron.app of node_modules) and LaunchServices does not answer by pid.
  await t.test("a policy reading differs and LaunchServices does not confirm it: no refusal, one line the audit counts", () => {
    passed("declared-once", [differed(0, 0, -1, sample)]);
    passed("missing-unanswered", [differed(2, -1, -1, sample)]);
    passed("differed-once", [differed(2, -1, 2, sample)]);
    // Two differences not in a row: two lines, no refusal.
    passed("differed-again-later", [differed(2, -1, 2, sample), differed(2, 0, 2, sample)]);
    // An episode: the checks that differ while its doubt is open say nothing more (the stages of a window).
    passed("armed-missing", [differed(2, -1, 2, armed)]);
    passed("burst", [differed(0, 0, -1, "window created")]);
    passed("stages-in-a-row", [differed(2, 0, 2, "window created")]);
  });
  await t.test("LaunchServices asked again answers with another type: a real change, 79 at once", () => {
    refused("declared-answered", state(sample, 0, 0, 0));
    refused("accessory-answered", state("window created", 1, 1, 1));
    refused("process-answered", state(sample, 2, 0, 0));
  });
  await t.test("at arming the process's policy and its fresh answer are not judged; NSApp's policy confirmed is a real change", () => {
    refused("armed-missing-answered", state(sample, 0, 0, 0), { before: [differed(2, -1, 0, armed)], between: "armed\n" });
    refused("armed-nsapp", state(armed, 0, 2, 0));
  });
  await t.test("the same difference at the next sample: 79, the line saying both readings", () => {
    refused("declared-twice", `${state(sample, 0, 0, -1)}; before: stage=${sample} policy=0 process-policy=0 fresh-policy=-1`, { before: [differed(0, 0, -1, sample)] });
    refused("differed-twice", `${state(sample, 2, 0, -1)}; before: stage=${sample} policy=2 process-policy=0 fresh-policy=-1`, { before: [differed(2, 0, -1, sample)] });
    // A stage never decides a doubt: neither one that differs (the same episode) nor one in order.
    refused("differed-at-stage", `${state(sample, 2, -1, 2)}; before: stage=window created policy=2 process-policy=-1 fresh-policy=2`, {
      before: [differed(2, -1, 2, "window created")], between: "between\n",
    });
    refused("stage-does-not-clear", `${state(sample, 2, 0, 2)}; before: stage=window created policy=2 process-policy=-1 fresh-policy=2`, { before: [differed(2, -1, 2, "window created")], between: "between\n" });
  });
  await t.test("the third episode in a process is refused, whatever came between", () => {
    // Differing at every other sample (the reviewer's bench, turned around).
    refused("alternate", `${state(sample, 0, 0, 2)}; episode 3 in this process, before: stage=${sample} policy=0 process-policy=0 fresh-policy=2`, {
      before: [differed(0, 0, 2, sample), differed(0, 0, 2, sample)], between: "checked 1\nchecked 2\nchecked 3\nchecked 4\n",
    });
    // Differing only at stages, with a sample in order between each.
    refused("stages-with-samples", `${state("window created", 2, 0, 2)}; episode 3 in this process, before: stage=window created policy=2 process-policy=0 fresh-policy=2`, {
      before: [differed(2, 0, 2, "window created"), differed(2, 0, 2, "window created")], between: "checked 1\nchecked 2\n",
    });
  });
  await t.test("NSApp active is refused at once, also while a policy reading is in doubt", () => {
    refused("active", state(sample, 2, 2, 2, 1));
    refused("active-at-stage", state("window ordered", 2, 2, 2, 1));
    refused("active-in-doubt", state("window created", 2, 2, -1, 1), { before: [differed(0, 0, -1, sample)] });
  });
});
