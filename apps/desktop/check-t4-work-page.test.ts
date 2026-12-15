import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { T4_WORK_PAGE, t4WorkPageLine, t4WorkPageOn, t4WorkPageRequest } from "./check-t4-work-page";

const PIN = "KKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKK";

class El {
  children: El[] = [];
  parent: El | null = null;
  disabled = false;
  inert = false;
  textContent = "";
  constructor(
    public tag: string,
    public attrs: Record<string, string> = {},
    public rect = { x: 0, y: 0, width: 100, height: 24 },
    text = "",
  ) {
    this.textContent = text;
  }
  get dataset(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(this.attrs)) {
      if (!k.startsWith("data-")) continue;
      const camel = k.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
      out[camel] = v;
    }
    return out;
  }
  add(...kids: El[]) {
    for (const k of kids) {
      k.parent = this;
      this.children.push(k);
    }
    return this;
  }
  contains(target: El | null): boolean {
    let cur = target;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parent;
    }
    return false;
  }
  getAttribute(name: string) {
    return name in this.attrs ? this.attrs[name]! : null;
  }
  hasAttribute(name: string) {
    return name in this.attrs;
  }
  getBoundingClientRect() {
    return this.rect;
  }
  matches(sel: string) {
    const m = /^\[([^\]=]+)\]$/.exec(sel);
    return m ? m[1]! in this.attrs : false;
  }
  closest(sel: string): El | null {
    let cur: El | null = this;
    while (cur) {
      if (cur.matches(sel)) return cur;
      cur = cur.parent;
    }
    return null;
  }
  querySelectorAll(sel: string): El[] {
    const out: El[] = [];
    const walk = (n: El) => {
      for (const c of n.children) {
        if (c.matches(sel)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel: string): El | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }
}

function hitTest(root: El) {
  const inside = (e: El, x: number, y: number) => {
    const r = e.rect;
    return x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height;
  };
  return (x: number, y: number) => {
    let found: El | null = null;
    const walk = (e: El) => {
      for (const c of e.children) {
        if (c.rect.width > 0 && c.rect.height > 0 && inside(c, x, y)) found = c;
        walk(c);
      }
    };
    walk(root);
    return found;
  };
}

describe("check-t4-work-page (shield reviewer / MERGE contract)", () => {
  it("enforces three gates: CADREGA_SHELL_CHECK=1, isShielded(), and CADREGA_CHECK_T4_WORK_PAGES=1 read at request time", () => {
    const env: { CADREGA_CHECK_T4_WORK_PAGES?: string } = {};
    expect(t4WorkPageOn(true, env)).toBe(false);
    expect(t4WorkPageOn(false, { CADREGA_CHECK_T4_WORK_PAGES: "1" })).toBe(false);
    expect(t4WorkPageOn(true, { CADREGA_CHECK_T4_WORK_PAGES: "true" })).toBe(false);
    env.CADREGA_CHECK_T4_WORK_PAGES = "1";
    expect(t4WorkPageOn(true, env)).toBe(true);
    env.CADREGA_CHECK_T4_WORK_PAGES = "0";
    expect(t4WorkPageOn(true, env)).toBe(false);
  });

  it("admits only the allow-listed work-out/chat-reference surface kinds with positive #<n> generation and rejects sibling kinds", () => {
    expect(t4WorkPageRequest({ type: "check.t4-work-page", id: "composer#1", label: "s1" })).toEqual({ id: "composer#1", label: "s1", kind: "composer" });
    expect(t4WorkPageRequest({ type: "check.t4-work-page", id: "composer:side#2", label: "s2" })).toEqual({ id: "composer:side#2", label: "s2", kind: "composer-side" });
    expect(t4WorkPageRequest({ type: "check.t4-work-page", id: `composer@${PIN}#3`, label: "s3" })).toEqual({ id: `composer@${PIN}#3`, label: "s3", kind: "composer-remote" });
    expect(t4WorkPageRequest({ type: "check.t4-work-page", id: "activity#4", label: "s4" })).toEqual({ id: "activity#4", label: "s4", kind: "activity" });
    expect(t4WorkPageRequest({ type: "check.t4-work-page", id: `activity@${PIN}/same#5`, label: "s5" })).toEqual({ id: `activity@${PIN}/same#5`, label: "s5", kind: "activity-remote" });
    expect(t4WorkPageRequest({ type: "check.t4-work-page", id: "chat:same#6", label: "s6" })).toEqual({ id: "chat:same#6", label: "s6", kind: "chat" });
    expect(t4WorkPageRequest({ type: "check.t4-work-page", id: "chat:00112233-4455-4677-8899-aabbccddeeff#7", label: "s7" })).toEqual({
      id: "chat:00112233-4455-4677-8899-aabbccddeeff#7",
      label: "s7",
      kind: "chat",
    });

    for (const bad of [
      // Missing or zero generation
      { type: "check.t4-work-page", id: "composer", label: "s" },
      { type: "check.t4-work-page", id: "composer#0", label: "s" },
      { type: "check.t4-work-page", id: "composer:side", label: "s" },
      { type: "check.t4-work-page", id: `composer@${PIN}`, label: "s" },
      { type: "check.t4-work-page", id: `activity@${PIN}/same`, label: "s" },
      { type: "check.t4-work-page", id: "chat:same", label: "s" },
      { type: "check.t4-work-page", id: "chat:same#0", label: "s" },
      // Non-existent / invalid chat surface ids (paired chats use native timeline + composer@<pin>)
      { type: "check.t4-work-page", id: "chat#6", label: "s" },
      { type: "check.t4-work-page", id: "chat:#6", label: "s" },
      { type: "check.t4-work-page", id: "chat:bad/id#6", label: "s" },
      { type: "check.t4-work-page", id: "chat:bad:id#6", label: "s" },
      { type: "check.t4-work-page", id: `chat:${"a".repeat(129)}#6`, label: "s" },
      { type: "check.t4-work-page", id: `chat@${PIN}/same#7`, label: "s" },
      // Sibling surface kinds rejected (never widened)
      { type: "check.t4-work-page", id: `tab@${PIN}/same/agents#1`, label: "s" },
      { type: "check.t4-work-page", id: `tab@${PIN}/same/browser#1`, label: "s" },
      { type: "check.t4-work-page", id: `tab@${PIN}/same/media#1`, label: "s" },
      { type: "check.t4-work-page", id: `tab@${PIN}/same/bot#1`, label: "s" },
      // Invalid pin / label / message type
      { type: "check.t4-work-page", id: "composer@short#1", label: "s" },
      { type: "check.t4-work-page", id: "composer#1", label: "bad label!" },
      { type: "check.t4-work-page", id: "composer#1", label: "a".repeat(81) },
      { type: "check.t4-work", id: "composer#1", label: "s" },
      null,
    ]) {
      expect(t4WorkPageRequest(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it("is a fixed read-only DOM script: no writes, globals, events, focus, clicks, eval, or network", () => {
    for (const forbidden of [
      "dispatchEvent",
      ".click(",
      ".focus(",
      "setAttribute",
      "innerHTML",
      "eval(",
      "Function(",
      "fetch(",
      "addEventListener",
      "window.__",
      "globalThis.__",
    ]) {
      expect(T4_WORK_PAGE, forbidden).not.toContain(forbidden);
    }
  });

  it("reads delegations, stopAll, headerOrigin, bands, and chips with hit-testing, arming gate, and digest-only free text", () => {
    const root = new El("html", {}, { x: 0, y: 0, width: 1000, height: 800 });
    const openBtn = new El("button", { "data-delegation-open": "del-0001", "data-arm-control": "" }, { x: 100, y: 10, width: 40, height: 20 });
    const stopBtn = new El("button", { "data-delegation-stop": "del-0001", "data-arm-control": "" }, { x: 150, y: 10, width: 40, height: 20 });
    const saidEl = new El("div", { "data-delegation-said": "" }, { x: 10, y: 32, width: 120, height: 14 }, "Arresto richiesto segreto");
    const delRow = new El("div", {
      "data-delegation-row": "del-0001",
      "data-delegation-target": PIN,
      "data-delegation-phase": "working",
      "data-delegation-reach": "reachable",
      "data-delegation-since": "1700000010000",
      "data-delegation-tokens": "1200",
      "data-delegation-cost": "0.04",
      "data-arm": "delegation:del-0001",
    }, { x: 0, y: 0, width: 300, height: 50 }).add(openBtn, stopBtn, saidEl);

    const stopAllBtn = new El("button", { "data-stop-all": "", "data-stop-all-targets": `here,${PIN}`, "data-arm-control": "" }, { x: 200, y: 5, width: 60, height: 20 });
    const stopAllWrap = new El("div", { "data-arm": "stop-all:ask-1" }, { x: 195, y: 0, width: 70, height: 30 }).add(stopAllBtn);
    const stopAllReport = new El("div", { "data-stop-all-report": "" }, { x: 0, y: 55, width: 200, height: 16 }, "Mac mini Ufficio: arresto richiesto");

    const originText = new El("span", { "data-origin-text": "" }, { x: 10, y: 60, width: 180, height: 16 }, "Affidato da MacBook Segreto · Piano");
    const origin = new El("div", {
      "data-job-origin": "",
      "data-origin-pin": PIN,
      "data-origin-chat": "same",
      "data-origin-delegation": "del-0001",
      "data-origin-has-title": "1",
    }, { x: 0, y: 58, width: 200, height: 20 }).add(originText);

    const band = new El("div", { "data-composer-chat": "same", "data-composer-side": "1", "data-slot": "0" }, { x: 0, y: 0, width: 600, height: 400 });
    const chipTitle = new El("span", { "data-chip-title": "" }, { x: 22, y: 82, width: 100, height: 14 }, "Titolo Privato · Mac mini");
    const chip = new El("button", {
      "data-chat-chip": `${PIN}/chat/same`,
      "data-chip-computer": PIN,
      "data-chip-place": "message",
      "data-chip-state": "unreachable",
    }, { x: 20, y: 80, width: 120, height: 18 }).add(chipTitle);

    root.add(band.add(delRow, stopAllWrap, stopAllReport, origin, chip));

    const bodyDataset: Record<string, string> = {
      arming: "1",
      composerFront: "same",
      composerBand: "12",
    };
    const doc = {
      body: { dataset: bodyDataset },
      querySelectorAll: (s: string) => root.querySelectorAll(s),
      querySelector: (s: string) => root.querySelector(s),
      elementFromPoint: hitTest(root),
    };

    const read = () => runInContext(T4_WORK_PAGE, createContext({ document: doc, innerWidth: 1000, innerHeight: 800 }));

    // 1. Unarmed on remote page (`arming = "1"`): open, stop, stopAll.point MUST be null
    const unarmed = read();
    expect(unarmed.delegations[0]).toMatchObject({
      id: "del-0001",
      targetPin: PIN,
      phase: "working",
      reach: "reachable",
      since: 1700000010000,
      stopAsked: false,
      tokens: 1200,
      cost: 0.04,
      open: null,
      stop: null,
    });
    expect(unarmed.delegations[0].notice).toEqual({ length: "Arresto richiesto segreto".length, hash: expect.stringMatching(/^[0-9a-f]{8}$/) });
    expect(unarmed.stopAll).toEqual({
      point: null,
      targets: ["here", PIN],
      report: { length: "Mac mini Ufficio: arresto richiesto".length, hash: expect.stringMatching(/^[0-9a-f]{8}$/) },
    });
    expect(unarmed.headerOrigin).toEqual({
      askingPin: PIN,
      askingChatId: "same",
      delegationId: "del-0001",
      hasTitle: true,
      text: { length: "Affidato da MacBook Segreto · Piano".length, hash: expect.stringMatching(/^[0-9a-f]{8}$/) },
    });
    expect(unarmed.bands).toEqual([{ chat: "same", side: true, keys: true, slot: "0" }]);
    expect(unarmed.bandGeneration).toBe(12);
    expect(unarmed.chips).toEqual([
      {
        key: `${PIN}/chat/same`,
        computerPin: PIN,
        place: "message",
        state: "unreachable",
        label: { length: "Titolo Privato · Mac mini".length, hash: expect.stringMatching(/^[0-9a-f]{8}$/) },
        point: [80, 89],
      },
    ]);

    // 2. Armed: open, stop, stopAll.point return hit-tested centres
    delRow.attrs["data-armed"] = "";
    stopAllWrap.attrs["data-armed"] = "";
    const armed = read();
    expect(armed.delegations[0].open).toEqual([120, 20]);
    expect(armed.delegations[0].stop).toEqual([170, 20]);
    expect(armed.stopAll.point).toEqual([230, 15]);

    // 3. Covered control returns null (hit test fails)
    const cover = new El("div", { "data-cover": "" }, { x: 100, y: 10, width: 40, height: 20 });
    root.add(cover);
    expect(read().delegations[0].open).toBeNull();
    root.children.pop();

    // 4. Local page (no arming gate): returns points even without data-armed
    delete delRow.attrs["data-armed"];
    delete bodyDataset.arming;
    expect(read().delegations[0].open).toEqual([120, 20]);

    // 5. One stderr line, fixed key order, NEVER any clear free text
    const line = t4WorkPageLine({ id: `composer@${PIN}#3`, label: "after", kind: "composer-remote" }, armed)!;
    expect(line.startsWith("t4.work-page ")).toBe(true);
    expect(line.endsWith("\n")).toBe(true);
    expect(line.split("\n")).toHaveLength(2);
    const parsed = JSON.parse(line.slice("t4.work-page ".length));
    expect(Object.keys(parsed)).toEqual(["label", "page", "kind", "bandGeneration", "delegations", "stopAll", "headerOrigin", "bands", "chips", "moved"]);
    for (const secret of ["Affidato", "Segreto", "Privato", "Mac mini", "MacBook", "Arresto"]) {
      expect(line).not.toContain(secret);
    }
  });

  it("pins the helper wiring in shell-host.ts: three gates, one isolated-world read, one stderr write, and no sibling widened", () => {
    const source = readFileSync(new URL("./shell-host.ts", import.meta.url), "utf8");
    expect(source).toContain('if (process.env.CADREGA_SHELL_CHECK === "1" && this.check(value)) return;');
    const check = source.slice(source.indexOf("  private check(value: unknown) {"));
    // Sibling check.p3 regex stays unchanged (never widened to composer:side)
    expect(check).toContain(String.raw`!/^composer(?:@[\w-]{43})?#\d+$/.test(m.id)`);
    const marker = 'if (m?.type === "check.t4-work-page" && t4WorkPageOn(isShielded())) {';
    const start = check.indexOf(marker);
    expect(start).toBeGreaterThan(-1);
    const rest = check.slice(start);
    const end = rest.indexOf("return true;");
    expect(end).toBeGreaterThan(0);
    const branch = rest.slice(0, end);
    expect(branch).toContain("t4WorkPageRequest(value)");
    expect(branch).toContain("executeJavaScriptInIsolatedWorld(WORLD, [{ code: T4_WORK_PAGE }])");
    expect(branch).toContain("t4WorkPageLine(request, seen)");
    expect(branch.match(/process\.stderr\.write\(/g)).toHaveLength(1);
  });
});
