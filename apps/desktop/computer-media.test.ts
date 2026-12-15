import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { emptyWorkspace } from "../../packages/contracts/src/workspace-state";
import {
  doorBrowserRow,
  doorChatCheck,
  doorRead,
  helperPin,
  mediaViewAsked,
  mediaViewRefusal,
  parseRemotePage,
  remotePageAsked,
  remotePageName,
  remotePageQuery,
  remotePageRefusal,
  type ChatCheck,
  type MediaCheck,
} from "./computer-media";

/**
 * The opening of a Media view of another Computer's chat, in that Computer's helper
 * (computer-media.ts, docs/media-studio.md): decided before any window, by the name and the query
 * both ways, the helper's own pin, and one read of that Computer's core.
 */
const openings = JSON.parse(readFileSync(new URL("../../packages/contracts/src/fixtures/computer-media/openings.json", import.meta.url), "utf8")) as {
  helper: string;
  cases: Array<{ about: string; id: string; query: { surface: string; tab?: string; conversation?: string }; check: ChatCheck | null; refused: string | null }>;
};
const PIN = "K".repeat(43),
  OTHER = "L".repeat(43);

describe("the opening of a Media view, before any window", () => {
  for (const c of openings.cases)
    it(`${c.about}: ${c.refused ?? "opens"}`, async () => {
      const asked: string[] = [];
      const check: MediaCheck = async (chat) => {
        asked.push(chat);
        return c.check ?? "listed";
      };
      expect((await mediaViewRefusal(true, check, openings.helper, c.id, c.query)) ?? null).toBe(c.refused);
      // A name, a query or a pin refused asks that Computer nothing.
      if (c.check === null) expect(asked).toEqual([]);
    });

  it("this Mac's own helper: not this decision's, nothing asked", async () => {
    expect(await mediaViewRefusal(false, undefined, undefined, "tab:0b7c6a4e-1d2f-4a3b-9c8d-7e6f5a4b3c2d#1", { surface: "tab", tab: "0b7c6a4e-1d2f-4a3b-9c8d-7e6f5a4b3c2d", conversation: "c1" })).toBeUndefined();
  });

  it("a helper that does not know its own Computer opens no view, and one with no check none either", async () => {
    const id = `tab@${PIN}/c1/media#1`,
      query = { surface: "tab", tab: "media", conversation: "c1" };
    expect(await mediaViewRefusal(true, async () => "listed", undefined, id, query)).toBe("media-view:computer");
    expect(await mediaViewRefusal(true, undefined, PIN, id, query)).toBe("media-view:unreachable");
  });

  it("two Computers with the same raw chat id are kept apart: each helper reads its own Computer, and refuses the other's view", async () => {
    const asked: Array<[string, string]> = [];
    const doors = new Map<string, MediaCheck>([
      [PIN, async (chat) => (asked.push([PIN, chat]), "listed")],
      [OTHER, async (chat) => (asked.push([OTHER, chat]), "unlisted")],
    ]);
    const query = { surface: "tab", tab: "media", conversation: "c1" };
    expect(await mediaViewRefusal(true, doors.get(PIN), PIN, `tab@${PIN}/c1/media#1`, query)).toBeUndefined();
    expect(await mediaViewRefusal(true, doors.get(OTHER), OTHER, `tab@${OTHER}/c1/media#1`, query)).toBe("media-view:chat");
    // Each name routed to the other's helper: refused, nothing asked there.
    expect(await mediaViewRefusal(true, doors.get(PIN), PIN, `tab@${OTHER}/c1/media#2`, query)).toBe("media-view:computer");
    expect(await mediaViewRefusal(true, doors.get(OTHER), OTHER, `tab@${PIN}/c1/media#2`, query)).toBe("media-view:computer");
    expect(asked).toEqual([
      [PIN, "c1"],
      [OTHER, "c1"],
    ]);
  });
});

describe("the check through that Computer's door", () => {
  const answering = (status: number | "throw", error = "x") => {
    const seen: Array<{ url: string; init: RequestInit }> = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      if (status === "throw") throw new TypeError("fetch failed");
      return new Response(status === 200 ? "[]" : JSON.stringify({ error }), { status });
    }) as unknown as typeof fetch;
    return { fetcher, seen };
  };

  it("asks the view's own read, media.list of that chat, with the door's token", async () => {
    const { fetcher, seen } = answering(200);
    expect(await doorChatCheck("http://127.0.0.1:4100", "secret", fetcher)("c1")).toBe("listed");
    expect(seen[0]!.url).toBe("http://127.0.0.1:4100/rpc");
    expect(JSON.parse(String(seen[0]!.init.body))).toEqual({ method: "media.list", conversationId: "c1" });
    expect((seen[0]!.init.headers as Record<string, string>).authorization).toBe("Bearer secret");
  });

  it("reads the answers by the one rule: only the core's «no such chat» is unlisted; another refusal failed; 503, 502, 504 or no answer unreachable", async () => {
    for (const [status, error, said] of [
      [400, "Conversation not found", "unlisted"],
      [400, "x", "failed"],
      [422, "Cadrega non riesce a leggere il record richiesto: x.", "failed"],
      [403, "Conversation not found", "failed"],
      [503, "x", "unreachable"],
      [502, "x", "unreachable"],
      [504, "x", "unreachable"],
      ["throw", "x", "unreachable"],
    ] as const)
      expect(await doorChatCheck("http://127.0.0.1:1", "t", answering(status, error).fetcher)("c1"), `${status} ${error}`).toBe(said);
  });

  it("knows its own Computer by its pairing's file name", () => {
    expect(helperPin(`/x/connect/computers/${PIN}.json`)).toBe(PIN);
    expect(helperPin("/x/pairing.json")).toBeUndefined();
    expect(helperPin(undefined)).toBeUndefined();
  });

  it("is asked only for a tab, by its query or its name, in another Computer's helper", () => {
    const tab = { surface: "tab", tab: "media", conversation: "c1" };
    expect(mediaViewAsked(true, `tab@${PIN}/c1/media#1`, tab)).toBe(true);
    expect(mediaViewAsked(true, "x#1", tab)).toBe(true);
    expect(mediaViewAsked(true, `tab@${PIN}/c1/media#1`, { surface: "composer" })).toBe(true);
    // That Computer's composer, and every page of this Mac's helper: not asked, opened at once.
    expect(mediaViewAsked(true, "composer#2", { surface: "composer" })).toBe(false);
    expect(mediaViewAsked(false, `tab@${PIN}/c1/media#1`, tab)).toBe(false);
    expect(mediaViewAsked(false, "overlay#9", { surface: "overlay" })).toBe(false);
  });

  it("the second helper decides a tab's page with the registry's function, before it makes any window", () => {
    const source = readFileSync(new URL("./shell-host.ts", import.meta.url), "utf8");
    const open = source.slice(source.indexOf("private async openPage("));
    const decision = open.indexOf("await remotePageRefusal(inWindowHelper(), this.remoteChecks, helperPin(), m.id, m.query)");
    expect(decision).toBeGreaterThan(0);
    // Only an opening that is the decision's waits for it: every other reaches `replace` as before.
    const asked = open.indexOf("if (remotePageAsked(inWindowHelper(), m.id, m.query)) {");
    expect(asked).toBeGreaterThan(0);
    expect(asked).toBeLessThan(decision);
    expect(decision).toBeLessThan(open.indexOf("await this.replace(m.id)"));
    expect(decision).toBeLessThan(open.indexOf("createWindow("));
    expect(open.slice(decision, open.indexOf("await this.replace(m.id)"))).toContain('this.say({ type: "surface.gone", id: m.id, reason: refused })');
  });
});

/**
 * The registry of the pages another Computer's helper makes (contract T1): Media exactly as before,
 * the Subagenti tab and the Riepilogo's popover checked by `executions.list`, nothing else. Its
 * names and openings are apps/desktop/fixtures/remote-pages/, replayed here through the real decision.
 */
const remote = JSON.parse(readFileSync(new URL("./fixtures/remote-pages/openings.json", import.meta.url), "utf8")) as {
  helper: string;
  cases: Array<{
    about: string;
    id: string;
    query: { surface: string; tab?: string; conversation?: string };
    check: ChatCheck | null;
    row?: "listed" | "unlisted" | "unreachable" | null;
    refused: string | null;
    asked?: boolean;
  }>;
};
const pageNames = JSON.parse(readFileSync(new URL("./fixtures/remote-pages/names.json", import.meta.url), "utf8")) as {
  valid: Array<{ name: string; kind: "agents" | "activity" | "browser" | "bot" | "bot-chat"; pin: string; owner: string; row?: string; generation?: number }>;
  invalid: string[];
};

describe("the registry of another Computer's pages, before any window", () => {
  for (const c of remote.cases)
    it(`${c.about}: ${c.refused ?? "opens"}`, async () => {
      const reads: string[] = [];
      const read = (method: string): MediaCheck => async (chat) => {
        reads.push(`${method} ${chat}`);
        return c.check ?? "listed";
      };
      const browserRow = async (owner: string, row: string) => (reads.push(`workspace.get ${owner} ${row}`), c.row ?? "listed");
      const checks = { media: read("media.list"), executions: read("executions.list"), browserRow, bot: read("bootstrap") };
      expect(remotePageAsked(true, c.id, c.query)).toBe(c.asked ?? true);
      expect((await remotePageRefusal(true, checks, remote.helper, c.id, c.query)) ?? null).toBe(c.refused);
      // Refused by its name, kind, query or pin: that Computer is asked nothing.
      if (c.check === null) expect(reads).toEqual([]);
      // Asked: by the kind's own read, of the chat the name and the query agree on; a viewer's row
      // only once its chat is served there.
      else
        expect(reads).toEqual([
          `${c.id.includes("/media") ? "media.list" : /\/bot(-chat)?(#|$)/.test(c.id) ? "bootstrap" : "executions.list"} m-studio-1`,
          ...(c.row ? [`workspace.get m-studio-1 ${c.id.split("/browser/")[1]!.split("#")[0]}`] : []),
        ]);
    });

  it("Media's own openings give through the registry exactly what they gave before", async () => {
    for (const c of openings.cases) {
      const check: MediaCheck = async () => c.check ?? "listed";
      const before = (await mediaViewRefusal(true, check, openings.helper, c.id, c.query)) ?? null;
      const now = (await remotePageRefusal(true, { media: check, executions: async () => "listed" }, openings.helper, c.id, c.query)) ?? null;
      expect(now, c.about).toBe(before);
    }
  });

  it("reads the names of its kinds by Media's grammar, and makes them; a chat beside its mother is never one", () => {
    for (const { name, ...parts } of pageNames.valid) {
      expect(parseRemotePage(name), name).toEqual(parts);
      if (parts.generation === undefined) expect(remotePageName(parts as Parameters<typeof remotePageName>[0])).toBe(name);
    }
    for (const name of pageNames.invalid) expect(parseRemotePage(name), name).toBeNull();
    expect(remotePageQuery({ kind: "agents", owner: "m1" })).toEqual({ surface: "tab", tab: "agents", conversation: "m1" });
    expect(remotePageQuery({ kind: "activity", owner: "m1" })).toEqual({ surface: "activity", conversation: "m1" });
    expect(remotePageName({ kind: "agents", pin: "short", owner: "m1" })).toBeNull();
    expect(remotePageQuery({ kind: "browser", owner: "m1", row: "3f2c1e9a-0b4d-4c8e-9f7a-1d2e3c4b5a69" })).toEqual({
      surface: "tab",
      tab: "browser/3f2c1e9a-0b4d-4c8e-9f7a-1d2e3c4b5a69",
      conversation: "m1",
    });
  });

  it("checks a viewer's row in THAT chat's panel of that Computer's workspace, with the door's token", async () => {
    const row = "3f2c1e9a-0b4d-4c8e-9f7a-1d2e3c4b5a69";
    const tab = (id: string, owner: string, type = "browser") => ({
      id,
      type,
      title: "x",
      owner,
      pinned: false,
      ...(type === "browser" ? { browser: { tabId: "t", conversationId: owner, url: null } } : {}),
    });
    const answer = (tabs: unknown[], status = 200) =>
      (async () => new Response(JSON.stringify({ result: { workspace: { ...emptyWorkspace(), tabs } } }), { status })) as unknown as typeof fetch;
    let sent: RequestInit | undefined;
    const spy = (async (_url: string, init: RequestInit) => ((sent = init), new Response(JSON.stringify({ result: { workspace: { ...emptyWorkspace(), tabs: [tab(row, "m1")] } } })))) as unknown as typeof fetch;
    expect(await doorBrowserRow("http://127.0.0.1:4100", "secret", spy)("m1", row)).toBe("listed");
    expect(JSON.parse(String(sent!.body))).toEqual({ method: "workspace.get" });
    expect((sent!.headers as Record<string, string>).authorization).toBe("Bearer secret");
    // Another chat's row, a row of another type, no row: not this chat's browser tab.
    expect(await doorBrowserRow("u", "t", answer([tab(row, "m2")]))("m1", row)).toBe("unlisted");
    expect(await doorBrowserRow("u", "t", answer([tab(row, "m1", "terminal")]))("m1", row)).toBe("unlisted");
    expect(await doorBrowserRow("u", "t", answer([]))("m1", row)).toBe("unlisted");
    expect(await doorBrowserRow("u", "t", answer([], 503))("m1", row)).toBe("unreachable");
    expect(await doorBrowserRow("u", "t", (async () => Promise.reject(new Error("down"))) as unknown as typeof fetch)("m1", row)).toBe("unreachable");
  });

  it("this Mac's helper, and that Computer's composer: not the registry's, nothing asked", async () => {
    let asked = 0;
    const checks = { media: async () => (asked++, "listed" as const), executions: async () => (asked++, "listed" as const) };
    expect(await remotePageRefusal(false, checks, undefined, "activity", { surface: "activity" })).toBeUndefined();
    expect(await remotePageRefusal(false, checks, undefined, `tab@${PIN}/m1/agents#1`, { surface: "tab", tab: "agents", conversation: "m1" })).toBeUndefined();
    expect(await remotePageRefusal(true, checks, PIN, `composer@${PIN}#2`, { surface: "composer" })).toBeUndefined();
    expect(asked).toBe(0);
  });

  it("a helper with no read of its core opens none of its kinds: unreachable, said for a retry", async () => {
    const id = `tab@${PIN}/m1/agents#1`,
      query = { surface: "tab", tab: "agents", conversation: "m1" };
    expect(await remotePageRefusal(true, {}, PIN, id, query)).toBe("remote-tab:unreachable");
    expect(await remotePageRefusal(true, { executions: async () => "listed" }, undefined, id, query)).toBe("remote-tab:refused");
  });

  it("checks the Subagenti and the popover by executions.list of the chat, with the door's token", async () => {
    const seen: Array<{ url: string; init: RequestInit }> = [];
    const fetcher = (async (url: string, init: RequestInit) => (seen.push({ url, init }), new Response("[]", { status: 200 }))) as unknown as typeof fetch;
    expect(await doorRead("http://127.0.0.1:4100", "secret", "executions.list", fetcher)("m1")).toBe("listed");
    expect(JSON.parse(String(seen[0]!.init.body))).toEqual({ method: "executions.list", conversationId: "m1" });
    expect((seen[0]!.init.headers as Record<string, string>).authorization).toBe("Bearer secret");
  });
});


describe("delivery 4 (Bot pages): remote Bot tab and bot-create visit in the helper registry", () => {
  const OTHER_PIN = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

  it("matches the shell's window.json fixture for tab@<pin>/<botChat>/bot and refuses invalid names", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { doorBotCheck, parseRemotePage, remotePageAsked, remotePageName, remotePageQuery, remotePageRefusal } = await import("./computer-media");
    const fixture = JSON.parse(readFileSync(join(__dirname, "../../packages/contracts/src/fixtures/computer-jobs/window.json"), "utf8")) as {
      pairedPin: string;
      tabs: Array<{ key: string; name: string; query: { surface: string; tab?: string; conversation?: string } | null }>;
      invalidNames: string[];
    };
    const botTab = fixture.tabs.find((x) => x.key === "bot")!;
    expect(botTab).toBeTruthy();
    expect(parseRemotePage(botTab.name)).toEqual({ kind: "bot", pin: fixture.pairedPin, owner: "same" });
    expect(remotePageName({ kind: "bot", pin: fixture.pairedPin, owner: "same" })).toBe(botTab.name);
    expect(remotePageQuery({ kind: "bot", owner: "same" })).toEqual(botTab.query);
    expect(remotePageAsked(true, `${botTab.name}#3`, botTab.query!)).toBe(true);
    for (const bad of fixture.invalidNames) expect(parseRemotePage(bad), bad).toBeNull();

    // Opening decision for tab@<pin>/<botChat>/bot: checks live individual Bot via checks.bot.
    expect(await remotePageRefusal(true, { bot: async () => "listed" }, fixture.pairedPin, `${botTab.name}#1`, botTab.query!)).toBeUndefined();
    expect(await remotePageRefusal(true, { bot: async () => "unlisted" }, fixture.pairedPin, `${botTab.name}#1`, botTab.query!)).toBe("remote-tab:gone");
    expect(await remotePageRefusal(true, { bot: async () => "unreachable" }, fixture.pairedPin, `${botTab.name}#1`, botTab.query!)).toBe("remote-tab:unreachable");
    expect(await remotePageRefusal(true, { bot: async () => "failed" }, fixture.pairedPin, `${botTab.name}#1`, botTab.query!)).toBe("remote-tab:refused");
    expect(await remotePageRefusal(true, {}, fixture.pairedPin, `${botTab.name}#1`, botTab.query!)).toBe("remote-tab:unreachable");
    expect(await remotePageRefusal(true, { bot: async () => "listed" }, OTHER_PIN, `${botTab.name}#1`, botTab.query!)).toBe("remote-tab:refused");
    expect(
      await remotePageRefusal(true, { bot: async () => "listed" }, fixture.pairedPin, `${botTab.name}#1`, { surface: "tab", tab: "bot", conversation: "other" }),
    ).toBe("remote-tab:refused");

    // doorBotCheck verifies via bootstrap that the conversation is a live individual Bot.
    const respond = (conversations: unknown[], status = 200) =>
      (async () => new Response(JSON.stringify({ result: { conversations } }), { status })) as unknown as typeof fetch;
    expect(await doorBotCheck("http://127.0.0.1:4100", "tok", respond([{ id: "b1", bot: { name: "Ada" } }]))("b1")).toBe("listed");
    expect(await doorBotCheck("u", "t", respond([{ id: "b1" }]))("b1")).toBe("unlisted");
    // bot-remoto (rule 6): a group of Bots has its pill, its page and its panel, as this Mac's own groups.
    expect(await doorBotCheck("u", "t", respond([{ id: "b1", bot: { name: "G" }, group: { members: ["x"] } }]))("b1")).toBe("listed");
    expect(await doorBotCheck("u", "t", respond([{ id: "b1", bot: { name: "Ada" }, botDeletedAt: 123 }]))("b1")).toBe("unlisted");
    expect(await doorBotCheck("u", "t", respond([], 503))("b1")).toBe("unreachable");
    expect(await doorBotCheck("u", "t", respond([], 403))("b1")).toBe("failed");
    expect(await doorBotCheck("u", "t", (async () => Promise.reject(new Error("down"))) as unknown as typeof fetch)("b1")).toBe("unreachable");
  });

  it("admits bot-create@<pin>/<visit> when pin, visit and query match, and refuses mismatches", async () => {
    const { parseRemotePage, remotePageAsked, remotePageName, remotePageQuery, remotePageRefusal } = await import("./computer-media");
    const id = `bot-create@${PIN}/7#2`;
    const query = { surface: "bot-create", visit: "7" };
    expect(parseRemotePage(id)).toEqual({ kind: "bot-create", pin: PIN, visit: 7, generation: 2 });
    expect(remotePageName({ kind: "bot-create", pin: PIN, visit: 7 })).toBe(`bot-create@${PIN}/7`);
    expect(remotePageQuery({ kind: "bot-create", visit: 7 })).toEqual(query);
    expect(remotePageAsked(true, id, query)).toBe(true);
    expect(remotePageAsked(false, id, query)).toBe(false);
    // Opens immediately without needing a chat check.
    expect(await remotePageRefusal(true, {}, PIN, id, query)).toBeUndefined();
    // Mismatched pin, visit, query, or stray fields: refused.
    expect(await remotePageRefusal(true, {}, OTHER_PIN, id, query)).toBe("remote-tab:refused");
    expect(await remotePageRefusal(true, {}, undefined, id, query)).toBe("remote-tab:refused");
    expect(await remotePageRefusal(true, {}, PIN, id, { surface: "bot-create", visit: "8" })).toBe("remote-tab:refused");
    expect(await remotePageRefusal(true, {}, PIN, id, { surface: "bot-create", visit: "7", conversation: "c1" })).toBe("remote-tab:refused");
    expect(await remotePageRefusal(true, {}, PIN, `bot-create@${PIN}/0#1`, { surface: "bot-create", visit: "0" })).toBe("remote-tab:refused");
    // Unparsed extra keys passed directly to remotePageRefusal are also refused.
    expect(
      await remotePageRefusal(true, {}, PIN, id, { surface: "bot-create", visit: "7", extra: "unexpected" } as never),
    ).toBe("remote-tab:refused");
  });
});
