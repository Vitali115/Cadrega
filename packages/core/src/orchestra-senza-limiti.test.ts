/**
 * «Senza limiti», the fifth size (Settings › Orchestra, docs/features/orchestra.md): each of the
 * four numbers the person unlocked is written 0 and holds nothing. The places: every started chat
 * starts at once, none queues for a place of the work (a branch's own `at_once` still holds). The
 * depth: a chat at any level may start chats. The total: a start is never refused for the work's
 * size and the tree is never full. The wakes: answers keep waking their starter. And an agent
 * never reads a 0 for "no limit": the catalogue says "unlimited", the pages are sent 0 as they
 * are for a budget of none.
 */
import { expect, it } from "vitest";
import { ORCHESTRA_SIZES, type Conversation, type OrchestraTreeState } from "@cadrega/contracts";
import type { Engine } from "./engine";
import type { ProviderContext } from "../../providers/src/types";
import { PACE, setup, chat, say, until, idle, children, texts, held, task } from "./orchestra.harness";

const UNLIMITED = { size: "unlimited" as const, ...ORCHESTRA_SIZES.unlimited };
const treeOf = async (engine: Engine, id: string) =>
  ((await engine.request({ method: "orchestra.chats", conversationId: id })) as { tree: OrchestraTreeState }).tree;
/** What waits untold under a chat, as the pages are sent it (derived when the record is published, never stored). */
const heldOf = async (engine: Engine, id: string) =>
  ((await engine.request({ method: "bootstrap" })) as { conversations: Conversation[] }).conversations.find((c) => c.id === id)?.orchestraHeld;
const start = (engine: Engine, id: string, text: string) => engine.request({ method: "run.start", conversationId: id, text });
/** Every answer has reached its starter, and nothing is left to tell. */
const settled = async (engine: Engine) => {
  await idle(engine);
  await new Promise((r) => setTimeout(r, PACE.cohortMax + 60));
  await idle(engine);
};
/** No word an agent could misread, and none JSON cannot carry. */
const honest = (value: unknown) => {
  const text = JSON.stringify(value);
  expect(text).not.toMatch(/"(limit|you_may_start|set_aside_for_you)":\s*(0|null)\b/);
  expect(text).not.toMatch(/Infinity|NaN/);
};

it("starts every chat at once when the places are unlocked: none waits for a place of the work", async () => {
  // More than a hand-set size may have at once (32), and than the 24 chats a tree starts with.
  const N = 34;
  const gates = new Map<string, () => void>();
  let catalog: any, list: any;
  const { engine, root } = await setup(async (c, o) => {
    if (c.text === "delega") {
      for (let i = 0; i < N; i++)
        await o.call(c.conversationId, "orchestra_start", { key: `k${i}`, title: `K${i}`, prompt: `compito k${i}` });
      await until(() => gates.size === N, "every chat at work");
      catalog = await o.call(c.conversationId, "orchestra_catalog", {});
      list = await o.call(c.conversationId, "orchestra_list", {});
      return say(c, "ok", "Avviati.");
    }
    const key = /^compito (\w+)$/.exec(task(c))?.[1];
    if (key) {
      await held(c, gates, key);
      return say(c, "r", `fatto ${key}`);
    }
    say(c, "ok", "Ricevuto.");
  }, UNLIMITED);
  const parent = await chat(engine, root);
  await start(engine, parent.id, "delega");
  await until(() => list, "the list");
  const kids = children(engine, parent.id);
  expect(kids).toHaveLength(N);
  // All of them in a turn, none with words waiting for a place.
  expect(kids.filter((k) => k.orchestra!.live)).toHaveLength(N);
  expect(kids.filter((k) => k.orchestra!.pending)).toHaveLength(0);
  expect(list.chats.map((k: any) => k.state)).toEqual(Array.from({ length: N }, () => "running"));
  expect(catalog.limits.at_once).toMatchObject({ working: N, queued: 0, limit: "unlimited" });
  expect(catalog.limits.at_once.counts).toContain("The person set no limit: every chat starts at once and none waits for a place of the work.");
  honest(catalog.limits);
  // The pages are sent 0 for "no limit", as for a budget of none; nothing is full.
  const tree = await treeOf(engine, parent.id);
  expect(tree).toMatchObject({
    chats: { used: N, limit: 0, more: 0 },
    atOnce: { working: N, queued: 0, limit: 0 },
    depth: { used: 1, limit: 0 },
  });
  expect(tree.full).toBeUndefined();
  expect(JSON.stringify(tree)).not.toMatch(/Infinity|NaN|null/);
  for (const open of gates.values()) open();
  await settled(engine);
  expect(children(engine, parent.id).every((k) => k.orchestra!.report?.status === "completed")).toBe(true);
  expect(engine.conversations.get(parent.id)!.orchestraFull).toBeUndefined();
});

it("keeps a branch to the at_once its starter gave it, though the work has no limit at once", async () => {
  const gates = new Map<string, () => void>();
  const order: string[] = [];
  const B = ["b1", "b2", "b3", "b4", "b5", "b6"];
  let most = 0;
  let listed: any;
  const { engine, root } = await setup(async (c, o) => {
    const t = task(c);
    const a = [...engine.conversations.values()].find((x) => x.orchestra?.key === "A");
    // At every turn that opens: how many of A's branch are at work.
    if (a)
      most = Math.max(
        most,
        [...engine.conversations.values()].filter((x) => x.orchestra?.live && (x.id === a.id || x.orchestra.parent === a.id)).length,
      );
    if (c.text === "delega") {
      const started = await o.call(c.conversationId, "orchestra_start", { key: "A", title: "A", prompt: "ramo A", at_once: 1 });
      expect(started.started[0].at_once).toBe(1);
      await o.call(c.conversationId, "orchestra_start", { key: "B", title: "B", prompt: "ramo B" });
      await until(() => gates.has("a1") && B.every((key) => gates.has(key)), "a1 and all of B's at work");
      listed = await o.call(c.conversationId, "orchestra_list", {});
      return say(c, "ok", "Avviati.");
    }
    if (t === "ramo A") {
      // A works itself: its branch holds its one place, so its own chats wait for A to end.
      for (const key of ["a1", "a2", "a3"]) await o.call(c.conversationId, "orchestra_start", { key, title: key, prompt: `compito ${key}` });
      return say(c, "r", "Avviati.");
    }
    if (t === "ramo B") {
      for (const key of B) await o.call(c.conversationId, "orchestra_start", { key, title: key, prompt: `compito ${key}` });
      return say(c, "r", "Avviati.");
    }
    const key = /^compito (\w+)$/.exec(t)?.[1];
    if (key) {
      order.push(key);
      await held(c, gates, key);
      return say(c, "r", `fatto ${key}`);
    }
    say(c, "ok", "Ricevuto.");
  }, UNLIMITED);
  const parent = await chat(engine, root);
  await start(engine, parent.id, "delega");
  await until(() => listed, "the list");
  // B's six work together, more than the four places a tree starts with; of A's, one.
  expect(order.filter((key) => key.startsWith("b")).sort()).toEqual(B);
  expect(order.filter((key) => key.startsWith("a"))).toEqual(["a1"]);
  const all: any[] = [];
  const flat = (list: any[]) => list.forEach((x) => (all.push(x), flat(x.chats ?? [])));
  flat(listed.chats);
  const a2 = all.find((x) => x.key === "a2");
  expect(a2.state).toBe("queued");
  expect(a2.note).toBe(
    'The person set no limit on chats at work at once, so it waits for no place of the work. The branch of "A" may have 1 chat at work at once (at_once), and has: it starts when one of them is done.',
  );
  honest(listed);
  gates.get("a1")!();
  await until(() => order.includes("a2"), "a2 at work");
  expect(order).not.toContain("a3");
  gates.get("a2")!();
  await until(() => order.includes("a3"), "a3 at work");
  for (const key of ["a3", ...B]) gates.get(key)!();
  await settled(engine);
  expect(most).toBe(1);
});

// With the places unlocked too, and with one place only: the walks up a deep tree (who is under
// whom, the branches' turns for the place, who is told a chat settled) reach past eight levels.
it.each([
  ["every limit unlocked", UNLIMITED],
  ["one place at once", { depth: 0, parallel: 1 }],
] as const)("lets a tree go as deep as its chats take it when the depth is unlocked, past six levels (%s)", async (_name, limits) => {
  // Past the nine chats a walk up the tree used to stop at.
  const DEEP = 12;
  const seen: ProviderContext[] = [];
  let bottom: any;
  const { engine, root, orchestra } = await setup(async (c, o) => {
    seen.push(c);
    const level = c.text === "delega" ? 0 : Number(/^livello (\d+)$/.exec(task(c))?.[1] ?? Number.NaN);
    // A wake with the answer of the chat below: it reports, one level up.
    if (Number.isNaN(level)) return say(c, "r", "Ricevuto.");
    if (level < DEEP) {
      await o.call(c.conversationId, "orchestra_start", { key: `l${level + 1}`, title: `L${level + 1}`, prompt: `livello ${level + 1}` });
      return say(c, "r", `avviato ${level + 1}`);
    }
    bottom = await o.call(c.conversationId, "orchestra_catalog", {});
    say(c, "r", "fondo");
  }, limits);
  const parent = await chat(engine, root);
  await start(engine, parent.id, "delega");
  await until(() => bottom, "the last level", 10_000);
  await settled(engine);
  await until(async () => (await settled(engine), texts(seen, parent.id).length > 1), "the answer of the first level", 15_000);
  // One chat per level, each under the one above, all of the person's tree.
  const chain: string[] = [];
  for (let at = parent.id, level = 1; level <= DEEP; level++) {
    const kids = children(engine, at);
    expect(kids).toHaveLength(1);
    expect(kids[0]!.orchestra).toMatchObject({ parent: at, root: parent.id, depth: level, key: `l${level}` });
    at = kids[0]!.id;
    chain.push(at);
  }
  // The last is offered the tools as the first is: no level is the deepest.
  expect(orchestra.offered(chain[DEEP - 1]!)).toContain("orchestra_start");
  expect(orchestra.offered(chain[DEEP - 1]!)).toContain("orchestra_note");
  expect(bottom.limits.depth).toMatchObject({ you: DEEP, limit: "unlimited" });
  expect(bottom.limits.depth.counts).toContain("The person set no limit on depth");
  honest(bottom.limits);
  // Each answer went one level up, from the last to the person's chat.
  for (let level = DEEP - 1; level >= 1; level--)
    expect(texts(seen, chain[level - 1]!).some((t) => t.includes("[Orchestra:") && t.includes(`"L${level + 1}"`)), `level ${level}`).toBe(true);
  expect(texts(seen, parent.id).some((t) => t.includes("[Orchestra:") && t.includes('"L1"'))).toBe(true);
  expect(chain.every((id) => engine.conversations.get(id)!.orchestra!.report?.status === "completed")).toBe(true);
  expect(await treeOf(engine, parent.id)).toMatchObject({
    chats: { used: DEEP },
    depth: { used: DEEP, limit: 0 },
    work: { chats: DEEP, atWork: 0 },
  });
}, 40_000);

it("never refuses a start for the work's size when the total is unlocked: no full tree, no share, a reserve given whole", async () => {
  const TASKS = 24;
  let first: any, rootCatalog: any, childCatalog: any, score: any;
  const { engine, root } = await setup(
    async (c, o) => {
      if (c.text === "delega") {
        rootCatalog = await o.call(c.conversationId, "orchestra_catalog", {});
        first = await o.call(c.conversationId, "orchestra_start", { key: "capo", title: "Capo", prompt: "ramo", reserve: 400 });
        for (let i = 0; i < 30; i++) await o.call(c.conversationId, "orchestra_start", { key: `k${i}`, title: `K${i}`, prompt: "compito" });
        score = await o.call(c.conversationId, "orchestra_score", {
          key: "s",
          title: "Partitura",
          tasks: Array.from({ length: TASKS }, (_, i) => ({ id: `t${i}`, title: `T${i}`, prompt: "compito" })),
        });
        return say(c, "ok", "Avviati.");
      }
      if (task(c) === "ramo") {
        childCatalog = await o.call(c.conversationId, "orchestra_catalog", {});
        return say(c, "r", "visto");
      }
      if (task(c).startsWith("compito")) return say(c, "r", "fatto");
      say(c, "ok", "Ricevuto.");
    },
    // Only the total: four places, two levels and 24 wakes as the app starts with.
    { total: 0 },
  );
  const parent = await chat(engine, root);
  await start(engine, parent.id, "delega");
  await until(() => score, "the score", 15_000);
  await until(async () => (await settled(engine), children(engine, parent.id).every((k) => k.orchestra!.report)), "every chat to end", 20_000);
  // 1 + 30 + 24 chats, more than twice the 24 a tree starts with: none refused, the tree never full.
  expect(children(engine, parent.id)).toHaveLength(1 + 30 + TASKS);
  expect(engine.conversations.get(parent.id)!.state).not.toBe("failed");
  expect(engine.conversations.get(parent.id)!.orchestraFull).toBeUndefined();
  // The reserve is the whole of what was asked: nothing to cut it to.
  expect(first.started[0].reserve).toEqual({ asked: 400, granted: 400 });
  expect(rootCatalog.limits.in_all).toMatchObject({ used: 0, limit: "unlimited", you_may_start: "unlimited" });
  expect(rootCatalog.limits.in_all.counts).toContain("The person set no limit on the chats of a work");
  // The limits still set are numbers as ever.
  expect(rootCatalog.limits.at_once.limit).toBe(4);
  expect(rootCatalog.limits.depth.limit).toBe(2);
  expect(childCatalog.limits.in_all).toMatchObject({ limit: "unlimited", you_may_start: "unlimited", set_aside_for_you: "unlimited" });
  honest([rootCatalog.limits, childCatalog.limits]);
  const tree = await treeOf(engine, parent.id);
  expect(tree.chats).toEqual({ used: 1 + 30 + TASKS, limit: 0, more: 0 });
  expect(tree.atOnce.limit).toBe(4);
  expect(tree.full).toBeUndefined();
  // «Concedi altre chat» has nothing to add to no limit: it answers 0, and breaks nothing.
  expect(await engine.request({ method: "orchestra.more", conversationId: parent.id, chats: 2 })).toEqual({ limit: 0 });
  expect((await treeOf(engine, parent.id)).chats).toEqual({ used: 1 + 30 + TASKS, limit: 0, more: 2 });
}, 60_000);

it("wakes a starter as often as answers come when the wakes are unlocked", async () => {
  // Past the 24 wakes a tree starts with.
  const WAKES = 27;
  const seen: ProviderContext[] = [];
  let n = 0;
  const { engine, root } = await setup(
    async (c, o) => {
      seen.push(c);
      if (c.text.includes("compito")) return say(c, "r", "fatto");
      // Every turn of the starter, woken or not, starts one more chat, until it has enough.
      if (n < WAKES) await o.call(c.conversationId, "orchestra_start", { key: `k${n++}`, title: `K${n}`, prompt: "compito" });
    },
    { wakes: 0, total: 0 },
  );
  const parent = await chat(engine, root);
  await start(engine, parent.id, "via");
  await until(() => children(engine, parent.id).length === WAKES && !engine.runs.size, "every chat", 40_000);
  await until(async () => (await settled(engine), texts(seen, parent.id).length === WAKES + 1), "the last wake", 20_000);
  // Its first turn, then one wake per answer: none was left waiting for the person.
  expect(texts(seen, parent.id)).toHaveLength(WAKES + 1);
  expect(texts(seen, parent.id).slice(1).every((t) => t.startsWith("[Orchestra:"))).toBe(true);
  expect(engine.conversations.get(parent.id)!.orchestraWakes).toBe(WAKES);
  expect(await heldOf(engine, parent.id)).toBeUndefined();
  expect(children(engine, parent.id).filter((c) => c.orchestra!.report && !c.orchestra!.report.read)).toHaveLength(0);
}, 90_000);

it("says unlimited in the catalogue where the person set no limit, at the first chat and at a started one", async () => {
  let rootCatalog: any, childCatalog: any, started: any;
  const { engine, root } = await setup(async (c, o) => {
    if (c.text === "delega") {
      rootCatalog = await o.call(c.conversationId, "orchestra_catalog", {});
      started = await o.call(c.conversationId, "orchestra_start", { key: "a", title: "A", prompt: "ramo", reserve: 5 });
      return say(c, "ok", "Avviato.");
    }
    if (task(c) === "ramo") {
      childCatalog = await o.call(c.conversationId, "orchestra_catalog", {});
      return say(c, "r", "visto");
    }
    say(c, "ok", "Ricevuto.");
  }, UNLIMITED);
  const parent = await chat(engine, root);
  await start(engine, parent.id, "delega");
  await until(() => childCatalog, "the started chat's catalogue");
  await settled(engine);
  expect(rootCatalog.limits.at_once).toMatchObject({ working: 0, queued: 0, limit: "unlimited" });
  expect(rootCatalog.limits.in_all).toMatchObject({ used: 0, limit: "unlimited", you_may_start: "unlimited" });
  expect(rootCatalog.limits.in_all).not.toHaveProperty("set_aside_for_you");
  expect(rootCatalog.limits.depth).toMatchObject({ you: 0, limit: "unlimited" });
  expect(childCatalog.limits.at_once.limit).toBe("unlimited");
  expect(childCatalog.limits.in_all).toMatchObject({ used: 1, limit: "unlimited", you_may_start: "unlimited", set_aside_for_you: "unlimited" });
  expect(childCatalog.limits.depth).toMatchObject({ you: 1, limit: "unlimited" });
  expect(childCatalog.limits.depth.counts).toBe(
    "The person's chat is at 0. The person set no limit on depth: the chats you start may start chats of their own, and so may theirs.",
  );
  // What each limit counts is still said, and says there is none.
  for (const limits of [rootCatalog.limits, childCatalog.limits])
    for (const key of ["at_once", "in_all", "depth"] as const) expect(limits[key].counts).toMatch(/no limit/);
  expect(started.started[0].reserve).toEqual({ asked: 5, granted: 5 });
  honest([rootCatalog.limits, childCatalog.limits, started]);
});

it("counts in whole numbers when only the places are unlocked: the total still holds, and is said full", async () => {
  const gates = new Map<string, () => void>();
  let refused = "";
  let rootCatalog: any, childCatalog: any;
  const { engine, root } = await setup(
    async (c, o) => {
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", { key: "capo", title: "Capo", prompt: "ramo" });
        for (const key of ["a", "b", "c", "d", "e"]) await o.call(c.conversationId, "orchestra_start", { key, title: key, prompt: `compito ${key}` });
        await until(() => gates.size === 5 && childCatalog, "all six at work");
        rootCatalog = await o.call(c.conversationId, "orchestra_catalog", {});
        refused = await o.call(c.conversationId, "orchestra_start", { key: "f", title: "f", prompt: "compito f" }).then(
          () => "started",
          (e: Error) => e.message,
        );
        return say(c, "ok", "Avviati.");
      }
      if (task(c) === "ramo") {
        childCatalog = await o.call(c.conversationId, "orchestra_catalog", {});
        return say(c, "r", "visto");
      }
      const key = /^compito (\w+)$/.exec(task(c))?.[1];
      if (key) {
        await held(c, gates, key);
        return say(c, "r", `fatto ${key}`);
      }
      say(c, "ok", "Ricevuto.");
    },
    { parallel: 0, total: 6 },
  );
  const parent = await chat(engine, root);
  await start(engine, parent.id, "delega");
  await until(() => refused, "the seventh start");
  // Six at once, past the four places a tree starts with; the seventh is one too many in all.
  expect(refused).toContain("This work has started 6 chats, the most the person allows (6).");
  expect(rootCatalog.limits.at_once).toMatchObject({ queued: 0, limit: "unlimited" });
  expect(rootCatalog.limits.in_all).toMatchObject({ used: 6, limit: 6, you_may_start: 0 });
  // A share is a whole number, never a sum of infinities.
  for (const value of [childCatalog.limits.in_all.limit, childCatalog.limits.in_all.you_may_start, childCatalog.limits.in_all.set_aside_for_you]) {
    expect(Number.isInteger(value), String(value)).toBe(true);
    expect(value).toBeGreaterThanOrEqual(0);
  }
  expect(JSON.stringify([rootCatalog.limits, childCatalog.limits])).not.toMatch(/Infinity|NaN|null/);
  expect(await treeOf(engine, parent.id)).toMatchObject({ chats: { used: 6, limit: 6, more: 0 }, atOnce: { limit: 0 }, full: { at: expect.any(Number) } });
  for (const open of gates.values()) open();
  await settled(engine);
});

it("is full no more once the person unlocks the total, and holds the tree again when they choose a size", async () => {
  const outcome: Record<string, string> = {};
  const { engine, root, settings } = await setup(
    async (c, o) => {
      const tried = async (key: string) =>
        (outcome[key] = await o.call(c.conversationId, "orchestra_start", { key, title: key, prompt: `compito ${key}` }).then(
          () => "started",
          (e: Error) => e.message,
        ));
      if (c.text === "delega") {
        for (const key of ["a", "b", "c", "d"]) await tried(key);
        return say(c, "ok", "Tre avviati.");
      }
      if (c.text === "ancora") {
        for (const key of ["d", "e", "f", "g", "h"]) await tried(key);
        return say(c, "ok", "Altri cinque.");
      }
      if (c.text === "ultima") {
        await tried("z");
        return say(c, "ok", "Visto.");
      }
      if (task(c).startsWith("compito")) return say(c, "r", "fatto");
      say(c, "ok", "Ricevuto.");
    },
    { total: 3 },
  );
  const parent = await chat(engine, root);
  await start(engine, parent.id, "delega");
  await until(() => outcome.d, "the fourth start");
  await settled(engine);
  expect(outcome.d).toContain("This work has started 3 chats, the most the person allows (3).");
  expect(engine.conversations.get(parent.id)!.orchestraFull?.at).toBeGreaterThan(0);
  // The person chooses «Senza limiti»: the same tree has room, and is not said full any more.
  Object.assign(settings, UNLIMITED);
  await start(engine, parent.id, "ancora");
  await until(() => outcome.h, "the starts after the change");
  await settled(engine);
  expect(["d", "e", "f", "g", "h"].map((key) => outcome[key])).toEqual(Array.from({ length: 5 }, () => "started"));
  expect(engine.conversations.get(parent.id)!.orchestraFull).toBeUndefined();
  const open = await treeOf(engine, parent.id);
  expect(open.chats).toEqual({ used: 8, limit: 0, more: 0 });
  expect(open.full).toBeUndefined();
  // Back to a size: Leggero holds eight chats, and the tree has them.
  Object.assign(settings, { size: "light" as const, ...ORCHESTRA_SIZES.light });
  await start(engine, parent.id, "ultima");
  await until(() => outcome.z, "the start after the size");
  await settled(engine);
  expect(outcome.z).toContain("This work has started 8 chats, the most the person allows (8).");
  expect((await treeOf(engine, parent.id)).chats).toEqual({ used: 8, limit: 8, more: 0 });
}, 40_000);

it("starts the chats that waited for a place as soon as the person unlocks the places", async () => {
  const KEYS = ["a", "b", "c", "d", "e", "f"];
  const gates = new Map<string, () => void>();
  const { engine, root, settings } = await setup(
    async (c, o) => {
      if (c.text === "delega") {
        for (const key of KEYS) await o.call(c.conversationId, "orchestra_start", { key, title: key, prompt: `compito ${key}` });
        return say(c, "ok", "Avviati.");
      }
      const key = /^compito (\w+)$/.exec(task(c))?.[1];
      if (key) {
        await held(c, gates, key);
        return say(c, "r", `fatto ${key}`);
      }
      say(c, "ok", "Ricevuto.");
    },
    { parallel: 2 },
  );
  const parent = await chat(engine, root);
  await start(engine, parent.id, "delega");
  await until(() => gates.size === 2 && !engine.runs.has(parent.id), "two at work, the starter's turn over");
  const waiting = () => children(engine, parent.id).filter((k) => k.orchestra!.pending && !k.orchestra!.live).length;
  expect(waiting()).toBe(4);
  expect((await treeOf(engine, parent.id)).atOnce).toEqual({ working: 2, queued: 4, limit: 2 });
  // No chat ends: the four start because the limit they waited under is gone.
  await engine.request({ method: "orchestra.settings.save", settings: { ...settings, ...UNLIMITED } });
  await until(() => gates.size === KEYS.length, "all six at work");
  expect(waiting()).toBe(0);
  expect((await treeOf(engine, parent.id)).atOnce).toEqual({ working: 6, queued: 0, limit: 0 });
  for (const open of gates.values()) open();
  await settled(engine);
});

it("tells the answers that waited at the wakes' limit once the person unlocks the wakes", async () => {
  const CHATS = 5;
  const seen: ProviderContext[] = [];
  let n = 0;
  const { engine, root, settings } = await setup(
    async (c, o) => {
      seen.push(c);
      if (c.text.includes("compito")) return say(c, "r", "fatto");
      if (n < CHATS) await o.call(c.conversationId, "orchestra_start", { key: `k${n++}`, title: `K${n}`, prompt: "compito" });
    },
    { wakes: 1 },
  );
  const parent = await chat(engine, root);
  await start(engine, parent.id, "via");
  await until(() => children(engine, parent.id).length === 2 && !engine.runs.size, "two chats");
  await settled(engine);
  // One wake, then the second answer waits for the person.
  expect(texts(seen, parent.id)).toHaveLength(2);
  expect(await heldOf(engine, parent.id)).toMatchObject({ count: 1, reason: "wakes" });
  await engine.request({ method: "orchestra.settings.save", settings: { ...settings, ...UNLIMITED } });
  await until(async () => (await settled(engine), texts(seen, parent.id).length === CHATS + 1), "every answer told", 20_000);
  expect(children(engine, parent.id)).toHaveLength(CHATS);
  expect(await heldOf(engine, parent.id)).toBeUndefined();
  expect(children(engine, parent.id).filter((c) => c.orchestra!.report && !c.orchestra!.report.read)).toHaveLength(0);
}, 40_000);

it("holds a branch to its at_once however deep its chats are", async () => {
  // The two that would work together are twelve levels down: further than a walk up the tree
  // once went, which then never met the chat whose branch has one place.
  const DEEP = 11;
  const gates = new Map<string, () => void>();
  const { engine, root } = await setup(async (c, o) => {
    const t = task(c);
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "l1", title: "L1", prompt: "livello 1", at_once: 1 });
      return say(c, "ok", "Avviato.");
    }
    const level = Number(/^livello (\d+)$/.exec(t)?.[1] ?? Number.NaN);
    if (level < DEEP) {
      await o.call(c.conversationId, "orchestra_start", { key: `l${level + 1}`, title: `L${level + 1}`, prompt: `livello ${level + 1}` });
      return say(c, "r", "avviato");
    }
    if (level === DEEP) {
      for (const key of ["x", "y"]) await o.call(c.conversationId, "orchestra_start", { key, title: key, prompt: `foglia ${key}` });
      return say(c, "r", "avviate");
    }
    const leaf = /^foglia (\w)$/.exec(t)?.[1];
    if (leaf) {
      await held(c, gates, leaf);
      return say(c, "r", `fatto ${leaf}`);
    }
    say(c, "r", "Ricevuto.");
  }, UNLIMITED);
  const parent = await chat(engine, root);
  await start(engine, parent.id, "delega");
  await until(() => gates.size > 0, "a leaf at work", 10_000);
  const leaves = () => [...engine.conversations.values()].filter((c) => c.orchestra?.depth === DEEP + 1);
  await until(() => leaves().length === 2, "both leaves");
  // The time both would have needed to start, were nothing holding the second.
  await new Promise((r) => setTimeout(r, 150));
  expect(gates.size).toBe(1);
  expect(leaves().filter((c) => c.orchestra!.live)).toHaveLength(1);
  expect(leaves().filter((c) => c.orchestra!.pending && !c.orchestra!.live)).toHaveLength(1);
  const [first] = [...gates.keys()];
  gates.get(first!)!();
  await until(() => gates.size === 2, "the other leaf, once the first is done");
  for (const [key, open] of gates) if (key !== first) open();
  await until(async () => (await settled(engine), leaves().every((c) => c.orchestra!.report?.status === "completed")), "both leaves done", 15_000);
}, 40_000);
