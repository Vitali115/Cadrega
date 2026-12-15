// Delivery 2, the REAL Return of Composer.tsx on a new chat whose place the shell tells (launcherPlace.ts):
// held and said on the spot (the cut: a Return never waits) while a request of the page has no answer
// yet or no folder is chosen, nothing sent and the text kept; once the shell confirmed the folder, the
// chat is made there and `onCreated` carries the shell's visit as it stood at the send. On another
// Computer's page (the continuity harness: the real arbiter and page modules) and on this Mac's.
import { readFileSync } from "node:fs";
import { leftAfterSend } from "../artifactReferences";
import { clearWorktreeDraft, worktreeCreateFields, worktreeDraftOf } from "../ContextBarWorktree";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { launcherUndelivered } from "../inWindow";
import { placeHeldLine, type ComposerPlace } from "../launcherPlace";
import { field, helper, page, Studio, until } from "./continuityHarness";

afterEach(() => vi.unstubAllGlobals());
const enter = { key: "Enter", preventDefault() {} };
const told = (held: ReturnType<ComposerPlace["held"]>, visit = 4): ComposerPlace => ({ held: () => held, visit: () => visit });

describe("another Computer's launcher with a told place", () => {
  async function launcher() {
    const at = helper();
    const pg = await page(at.store);
    await pg.memory.loadKeptDrafts();
    const studio = new Studio();
    const f = field(pg, studio, { key: "new", text: "primo messaggio", cwd: "/Users/mini/cadrega" });
    await until(() => pg.attempts.attemptsNow().state === "open", "the arbiter read");
    const made: unknown[][] = [];
    f.c.onCreated = async (...args: unknown[]) => void made.push(args);
    return { studio, f, made };
  }
  const creates = (studio: Studio) => studio.requests.filter((r) => r.method === "conversation.create");

  for (const reason of ["placeWaiting", "placeNone"] as const)
    it(`${reason}: the Return is held and said, nothing leaves, no attempt is made, the text stays`, async () => {
      const { studio, f } = await launcher();
      f.c.place = told(reason);
      if (reason === "placeNone") f.c.cwd = "";
      await f.c.submit(enter);
      await new Promise((r) => setTimeout(r, 20));
      expect(studio.requests).toEqual([]);
      expect(f.row()).toBeUndefined();
      expect(f.errors.at(-1)).toBe(placeHeldLine(reason, "Studio"));
      expect(f.c.latest.current.text).toBe("primo messaggio");
    });

  it("confirmed: the chat is made in the folder shown, and `onCreated` carries the shell's visit at the send", async () => {
    const { studio, f, made } = await launcher();
    f.c.place = told(null, 9);
    await f.c.submit(enter);
    await until(() => made.length === 1, "the chat made");
    expect(creates(studio)).toEqual([expect.objectContaining({ cwd: "/Users/mini/cadrega" })]);
    expect(made[0]).toEqual(["chat-1", 0, 9]);
  });
});

describe("this Mac's launcher with a told place (the shell tells Here's while Connect is on)", () => {
  const source = readFileSync("apps/renderer/src/Composer.tsx", "utf8");
  const real = (ctx: unknown, start: string, end: string, name: string) => {
    const text = source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
    const js = ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    return new Function("ctx", `with(ctx){${js}; return ${name};}`)(ctx);
  };
  function fixture(place: ComposerPlace | undefined) {
    vi.stubGlobal("window", { cadregaDesktop: { inWindow: false } });
    const requests: any[] = [],
      errors: unknown[] = [],
      made: unknown[][] = [];
    const c: any = {
      sending: { current: false }, sendHeld: () => false, sendToOther: async () => false, otherPage: null,
      launcherUndelivered, otherComputer: () => "", inOtherWindow: () => false, place, placeHeldLine,
      latest: { current: { text: "ciao", files: [], chats: [], selection: { provider: "codex" }, permissions: {} } },
      configuring: { current: null }, conversation: undefined, inCall: false, call: {}, voice: { busy: false },
      editing: null, busy: false, loading: false, hasContent: true, cwd: "/qui/progetto", imagine: null, running: false, reply: null, simple: false, edit: null, key: "new",
      inChatQuestions: false, dispatch: { current: null }, footerData: {}, isNoProject: () => false, messageSelection: () => ({}), leftAfterSend, clearWorktreeDraft, worktreeCreateFields, worktreeDraftOf, crypto: { randomUUID: () => "id" }, botReply: () => ({ set() {} }),
      setBusy(x: boolean) { c.busy = x; }, update(change: any) { c.latest.current = { ...c.latest.current, ...change }; },
      client: { error: { set: (x: unknown) => errors.push(x) }, request: async (m: any) => (requests.push(m), m.method === "conversation.create" ? { id: "fatta" } : {}) },
      queuedMessages: [], approvals: [], queue: { through: new Set() },
      onCreated: async (...args: unknown[]) => void made.push(args), SURFACE: false, draftChannel: null, keepDraft() {}, drafts: new Map(),
    };
    c.submit = real(c, "  async function submit(", "  const closeStash =", "submit");
    return { c, requests, errors, made };
  }

  it("held while the shell has not answered, and with no folder: said, nothing sent", async () => {
    for (const reason of ["placeWaiting", "placeNone"] as const) {
      const t = fixture(told(reason));
      await t.c.submit();
      expect(t.requests).toEqual([]);
      expect(t.errors).toEqual([placeHeldLine(reason, null)]);
    }
  });

  it("confirmed: made as before (its permission level too), `onCreated` with the shell's visit", async () => {
    const t = fixture(told(null, 6));
    await t.c.submit();
    expect(t.requests.map((r) => r.method)).toEqual(["conversation.create", "run.start"]);
    expect(t.requests[0]).toMatchObject({ cwd: "/qui/progetto", permissions: {} });
    expect(t.made).toEqual([["fatta", undefined, 6]]);
  });

  it("no place told: exactly as before (no hold, `onCreated` with no visit)", async () => {
    const t = fixture(undefined);
    await t.c.submit();
    expect(t.requests.map((r) => r.method)).toEqual(["conversation.create", "run.start"]);
    expect(t.errors).toEqual([]);
    expect(t.made).toEqual([["fatta", undefined, undefined]]);
  });
});

// Delivery 2: `conversation.create` from afar refused by that Computer's folder rule (HTTP 403 with its
// code, the folder moved away meanwhile): a CERTAIN refusal, nothing born; the row says it in place with
// «Scegli un'altra cartella», the folder still named, never as a send to verify. The polish pass before
// delivery 4 (the owner saw it twice): what the row shows is said there alone, so the chip's line no
// longer repeats it (AttemptRow.tsx, the one rule of the duplicate).
describe("a send refused by that Computer's folder rule", () => {
  it("the row says the words and «Scegli un'altra cartella», nothing is born, and the chip's line does not say it again", async () => {
    const { rowLine, OTHER_FOLDER } = await import("../attempt");
    const { placeLine, toldPlace } = await import("../launcherPlace");
    const at = helper();
    const pg = await page(at.store);
    await pg.memory.loadKeptDrafts();
    const studio = new Studio();
    studio.faults.push({ method: "conversation.create", kind: "refused", message: "Questa cartella non c'è più su Studio", folder: "missing" });
    const f = field(pg, studio, { key: "new", text: "primo messaggio", cwd: "/Users/mini/spostata" });
    await until(() => pg.attempts.attemptsNow().state === "open", "the arbiter read");
    f.c.place = told(null, 3);
    await f.c.submit(enter);
    await until(() => f.row()?.attempt.state?.kind === "refused", "the refusal recorded");
    const row = f.row()!;
    expect(row.attempt.state).toEqual({ kind: "refused", reason: "Questa cartella non c'è più su Studio", folder: "missing" });
    expect(studio.chats, "nothing was born").toEqual([]);
    expect(studio.requests.map((r) => r.method)).toEqual(["conversation.create"]);
    expect(rowLine("Studio", row.attempt.state as never, false)).toBe(`Studio non l'ha accettato: Questa cartella non c'è più su Studio. ${OTHER_FOLDER}`);
    const launcher = { here: "Portatile", computers: [{ id: "S".repeat(43), name: "Studio" }], on: "S".repeat(43), draft: "new", visit: 3 };
    // The folder still the one chosen: the chip's line says nothing of it (the row does), nor once another is chosen.
    const place = toldPlace({ ...launcher, folder: { cwd: "/Users/mini/spostata" } }, "new")!;
    expect(placeLine(place)).toBeNull();
    expect(placeLine(toldPlace({ ...launcher, folder: { cwd: "/Users/mini/altra" } }, "new")!)).toBeNull();
    expect(f.errors, "nor the page's one line").toEqual([]);
    // Any other refusal: as before, no «Scegli un'altra cartella».
    expect(rowLine("Studio", { kind: "refused", reason: "No" }, false)).toBe("Studio non l'ha accettato: No.");
  });
});
