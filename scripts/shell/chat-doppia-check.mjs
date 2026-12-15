// One audited shell and its own demo core. Read placements and drafts without taking pictures.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { checkFailure, createCheckData, launchShell } from "../check-shell.mjs";
import { CheckProcesses } from "../check-processes.mjs";
import { hold, removeHeld } from "../../packages/shared/src/held.ts";
import { page as cdpPage, portOwner } from "./pill-cdp.mjs";

const checkout = fileURLToPath(new URL("../../", import.meta.url));
const sideText = "only in the side chat";
const attempts = 10;
const phases = ["parent", "tool", "side", "typed", "returned"];

export function readPlacement(say, beliefs, fields) {
  const main = /, timeline (-|-?\d+\.\.-?\d+)(?=,|\))/.exec(say)?.[1];
  const side = /, side timeline (-|([^\s,()]+) (-?\d+\.\.-?\d+))(?=,|\))/.exec(say);
  const hasWidth = (range) => {
    const [left, right] = range.split("..").map(Number);
    return right > left;
  };
  const pages = new Map();
  for (const entry of beliefs.split("; ")) {
    const page = /^(\S+): at -?\d+,-?\d+ (\d+)x(\d+) o([\d.]+) (.*)$/.exec(entry);
    if (!page || +page[2] <= 0 || +page[3] <= 0 || +page[4] <= 0.01) continue;
    pages.set(page[1], /\bready true context [1-9]\d*\b/.test(page[5]));
  }
  return {
    card: say.includes(", floating card "),
    mainTimeline: main === "-" ? false : main && hasWidth(main) ? true : undefined,
    sideTimeline: side?.[1] === "-" ? null : side?.[2] && hasWidth(side[3]) ? side[2] : undefined,
    keyboard: /, keyboard (\S+),/.exec(say)?.[1],
    webChat: [...pages.keys()].some((id) => id.startsWith("chat:")),
    composers: [...pages.keys()].filter((id) => id === "composer" || id.startsWith("composer:")),
    placed: (id) => pages.has(id),
    ready: (id) => pages.get(id) === true,
    draft(id) {
      const value = /\bactive textarea\.composer-input \[\d+,\d+\] of (\d+) ("(?:[^"\\]|\\.)*")/.exec(fields.get(id) ?? "");
      const text = value && JSON.parse(value[2]);
      return value && text.length === Number(value[1]) ? text : undefined;
    },
  };
}

function inputScript(data) {
  const phase = (name, steps = [], retry = []) => [
    "await " + join(data, "go-" + name), ...steps,
    ...Array.from({ length: attempts }, (_, i) => [
      ...retry, "wait 250", `beliefs ${name}-${i}`, `say ${name}-${i}`,
    ]).flat(),
  ];
  return [
    // The parent is the only saved conversation during this switch. Repeating → after
    // it arrives just bounces at the end of the moveset while the first frame settles.
    ...phase("parent", [], ["key ctrl-cmd-right"]),
    ...phase("tool"),
    ...phase("side"),
    ...phase("typed", [`type 30 ${sideText}`]),
    ...phase("returned", ["press tip:strip-tab:chat"]),
    "await " + join(data, "go-quit"), "key cmd-q",
  ].join("; ");
}

async function run() {
  assert(process.env.CADREGA_CHECK_AUDIT_DIR, "Run through scripts/check-audit.mjs chat-doppia");
  const data = createCheckData();
  const held = hold(data);
  const coreFile = join(data, "core");
  const groups = new CheckProcesses();
  const interrupted = new AbortController();
  const interrupt = () => interrupted.abort(new Error("Chat placement scene interrupted"));
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(name, interrupt);
  const signal = AbortSignal.any([checkFailure, interrupted.signal]);
  let child, parentPage;
  let outcome;
  const observations = new Map();
  const release = (name) => writeFileSync(join(data, "go-" + name), "");
  async function until(read, description, ms = 30_000) {
    const deadline = performance.now() + ms;
    do {
      signal.throwIfAborted();
      const value = await read();
      if (value) return value;
      if (outcome) throw new Error(`Checked shell exited while waiting for ${description} (${JSON.stringify(outcome)})`);
      await delay(100, undefined, { signal });
    } while (performance.now() < deadline);
    throw new Error(`Timed out waiting for ${description}`);
  }
  function snapshot(phase, condition) {
    assert(phases.includes(phase));
    return until(() => {
      for (let i = 0; i < attempts; i++) {
        const observed = observations.get(`${phase}-${i}`);
        if (!observed?.say || observed.beliefs === undefined) continue;
        const state = readPlacement(observed.say, observed.beliefs, observed.fields);
        if (condition(state)) {
          console.log(`${phase}: ${observed.say}; composers ${state.composers.join(", ")}`);
          return state;
        }
      }
    }, phase === "side" ? "side placement (requires the side timeline field in Shell::say)" : phase + " placement");
  }
  const onlyComposer = (state, id) => state.composers.length === 1 && state.composers[0] === id && state.ready(id);
  async function devtools(work) {
    const limit = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
    limit.throwIfAborted();
    let stop;
    const deadline = new Promise((_, reject) => {
      stop = () => reject(limit.reason);
      limit.addEventListener("abort", stop, { once: true });
    });
    try { return await Promise.race([deadline, work(limit)]); }
    finally { limit.removeEventListener("abort", stop); }
  }
  try {
    child = launchShell(join(checkout, "target/release/cadrega-shell"), [
      "--input", inputScript(data), "--", "--use-mock-keychain", "--remote-debugging-port=0",
    ], { stdio: ["ignore", "ignore", "pipe"], env: {
      CADREGA_DATA_DIR: data,
      CADREGA_SHELL_CORE_FILE: coreFile,
      CADREGA_SHELL_SHIELD: "1",
      CADREGA_SHELL_SEEN: "1",
      CADREGA_SHELL_SIZE: "1450x950",
      CADREGA_SHELL_CHECK: "1",
      CADREGA_NATIVE_TIMELINE: "1",
      CADREGA_DEMO: "1",
      CADREGA_USAGE: "0",
      CADREGA_PROVIDER_VERSIONS: "0",
      CADREGA_PULL_REQUESTS: "0",
      CADREGA_CHECK_AUDIT_DIR: process.env.CADREGA_CHECK_AUDIT_DIR,
    } });
    groups.record(child);
    child.once("exit", (code, signal) => { outcome = { code, signal }; });
    createInterface({ input: child.stderr }).on("line", (line) => {
      const message = /^(beliefs|say) ([\w-]+): (.*)$/.exec(line);
      if (!message) return;
      const [, kind, label, body] = message;
      const observed = observations.get(label) ?? { fields: new Map() };
      const page = kind === "say" && /^  (\S+): (.*)$/.exec(body);
      if (page) observed.fields.set(page[1], page[2]);
      else observed[kind] = body;
      observations.set(label, observed);
    });
    const core = await until(() => {
      let url, token;
      try { [url, token] = readFileSync(coreFile, "utf8").trim().split("\n"); }
      catch (error) { if (error.code === "ENOENT") return; throw error; }
      if (!url || !token) return;
      const address = new URL(url);
      assert.equal(url, address.origin);
      assert.equal(address.protocol, "http:");
      assert.equal(address.hostname, "127.0.0.1");
      return { url, token };
    }, "the checked shell’s own core");
    const rpc = async (command) => {
      const reply = await fetch(core.url + "/rpc", {
        method: "POST", redirect: "error", headers: { Authorization: `Bearer ${core.token}`, "Content-Type": "application/json" },
        body: JSON.stringify(command), signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      });
      const body = await reply.json();
      assert(reply.ok && !body.error, `RPC ${command.method} failed: ${JSON.stringify(body.error ?? reply.status)}`);
      return body.result;
    };
    const workspace = (...ops) => rpc({ method: "workspace.apply", ops });
    const demo = async (title) => {
      const { id } = await rpc({ method: "conversation.create", title, provider: "demo", cwd: data });
      await rpc({ method: "run.start", conversationId: id, text: title });
      await until(async () => {
        const chat = (await rpc({ method: "bootstrap" })).conversations.find((item) => item.id === id);
        return chat && !chat.runId;
      }, title + " demo turn");
      return id;
    };

    const parent = await demo("Parent chat");
    release("parent");
    await snapshot("parent", (s) => !s.card && s.mainTimeline === true && onlyComposer(s, "composer"));
    // Only the main composer exists at this point. Keep its own page to read
    // its draft after returning, whether or not the strip click blurs the field.
    const port = await until(() => {
      const file = join(data, "DevToolsActivePort");
      let assigned;
      try { assigned = Number(readFileSync(file, "utf8").split("\n")[0]); }
      catch (error) { if (error.code === "ENOENT") return; throw error; }
      return Number.isInteger(assigned) && assigned > 0 && assigned <= 65535 &&
        portOwner(assigned, child.pid).ours ? assigned : undefined;
    }, "the checked helper's DevTools port");
    const parentInput = `[data-composer-chat="${parent}"]:not([inert]) textarea.composer-input`;
    parentPage = await devtools((limit) => cdpPage(port, parentInput, 8000, limit));
    const parentDraft = () => devtools(() =>
      parentPage.evaluate(`document.querySelector(${JSON.stringify(parentInput)})?.value`));
    const original = await parentDraft();
    assert.equal(original, "", "The parent starts with an empty draft");
    const tool = randomUUID();
    await workspace({ type: "tool.open", owner: parent, tool: "agents", id: tool },
      { type: "view.set", owner: parent, view: "full", id: randomUUID() });
    release("tool");
    const toolSurface = "tab:" + tool;
    // The control checks where the card is drawn relative to the selected tab.
    const control = await snapshot("tool", (s) => s.card && s.mainTimeline === false &&
      s.sideTimeline === null && s.placed(toolSurface) && onlyComposer(s, "composer"));
    console.log(`Subagenti ${toolSurface} is placed under the card (page ready: ${control.ready(toolSurface)}).`);

    const side = await demo("Side chat");
    await workspace({ type: "chat.open", owner: parent, conversationId: side, title: "Side chat", id: randomUUID() });
    const sidePlacement = (s) => !s.card && s.mainTimeline === false && s.sideTimeline === side &&
      s.keyboard === "composer:side" && !s.webChat && onlyComposer(s, "composer:side");
    release("side");
    await snapshot("side", (s) => sidePlacement(s) && s.draft("composer:side") === "");
    release("typed");
    await snapshot("typed", (s) => sidePlacement(s) && s.draft("composer:side") === sideText);
    console.log("The shell's input reached the side composer.");

    release("returned");
    await snapshot("returned", (s) => !s.card && s.mainTimeline === true && s.sideTimeline === null &&
      onlyComposer(s, "composer") && !s.placed(toolSurface));
    const returned = await until(async () => {
      const value = await parentDraft();
      return value === undefined ? undefined : { value };
    }, "the parent's visible composer draft");
    assert.equal(returned.value, original, "The side keystrokes left the parent’s draft unchanged");
    console.log("The strip's Chat tab restored the parent column and its original draft.");
    release("quit");
    assert.deepEqual(await until(() => outcome, "clean shell shutdown", 20_000), { code: 0, signal: null });
  } finally {
    parentPage?.close();
    try {
      if (!await groups.stop()) throw new Error("The chat placement scene still has a supervised process");
      removeHeld(held, "the chat placement scene's check profile");
    } finally {
      for (const name of ["SIGINT", "SIGTERM", "SIGHUP"]) process.off(name, interrupt);
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await run();
