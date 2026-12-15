import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserHistory, HISTORY_MAX } from "./browser-history";
import { historyOf, prepare, suggest } from "../../packages/browser/src/omnibox";
const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    roots.splice(0).map((p) => rm(p, { recursive: true, force: true })),
  );
});
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "history-regression-"));
  roots.push(root);
  return { root, history: new BrowserHistory(root) };
}
it("counts the person's visits, not what only refreshes a page", async () => {
  const { history } = await setup();
  history.record("one", "https://example.com/a", "A");
  history.record("one", "https://example.com/a", "A");
  history.record("one", "https://example.com/a", "A again", undefined, false);
  const [page] = await history.list("one");
  expect(page).toMatchObject({ title: "A again", visits: 2 });
});
it("a page only an agent has seen is at no visits, and counts from the person's first", async () => {
  const { history } = await setup();
  history.record("one", "https://example.com/a", "A", undefined, false);
  expect((await history.list("one"))[0]!.visits).toBe(0);
  history.record("one", "https://example.com/a", "A");
  expect((await history.list("one"))[0]!.visits).toBe(1);
});
it("a page recorded before visits counted reads as one", async () => {
  const { root, history } = await setup();
  await writeFile(join(root, "one.json"), JSON.stringify([{ url: "https://example.com/a", title: "A", visitedAt: 1 }]));
  expect((await history.list("one"))[0]!.visits).toBeUndefined();
  history.record("one", "https://example.com/a", "A");
  expect((await history.list("one"))[0]!.visits).toBe(2);
});
it("over the limit a page seen once goes before one the person keeps coming back to", async () => {
  const { root, history } = await setup();
  const old = { url: "https://example.com/often", title: "Often", visitedAt: 1, visits: 40 };
  const pages = Array.from({ length: HISTORY_MAX - 1 }, (_, i) => ({ url: `https://example.com/${i}`, title: "", visitedAt: 2 + i, visits: 1 }));
  await writeFile(join(root, "one.json"), JSON.stringify([...pages.reverse(), old]));
  history.record("one", "https://example.com/new", "New");
  const list = await history.list("one");
  expect(list).toHaveLength(HISTORY_MAX);
  expect(list.some((v) => v.url === old.url)).toBe(true);
  expect(list.some((v) => v.url === "https://example.com/0")).toBe(false);
});
it("does not let an oversized URL invalidate previous history", async () => {
  const { root, history } = await setup();
  history.record("one", "https://example.com/valid", "valid");
  history.record("one", "https://example.com/" + "a".repeat(9000), "too long");
  expect(await history.list("one")).toHaveLength(1);
  expect(await new BrowserHistory(root).list("one")).toHaveLength(1);
});
it("preserves corrupt history instead of overwriting it on the next visit", async () => {
  const { root, history } = await setup();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  await writeFile(join(root, "one.json"), "{corrupt");
  history.record("one", "https://example.com/", "example");
  await expect(history.list("one")).rejects.toThrow();
  expect(log).toHaveBeenCalled();
  expect(await readFile(join(root, "one.json"), "utf8")).toBe("{corrupt");
});
it("rejects a failed explicit clear instead of acknowledging it", async () => {
  const { root } = await setup();
  vi.spyOn(console, "error").mockImplementation(() => {});
  const file = join(root, "not-a-directory");
  await writeFile(file, "keep");
  await expect(new BrowserHistory(file).clear("one")).rejects.toThrow();
  expect(await readFile(file, "utf8")).toBe("keep");
});
it("counts what the person typed, apart from the visits", async () => {
  const { history } = await setup();
  history.record("one", "https://example.com/a", "A", undefined, true, true);
  history.record("one", "https://example.com/a", "A");
  history.record("one", "https://example.com/a", "A", undefined, false);
  expect((await history.list("one"))[0]).toMatchObject({ visits: 2, typed: 1 });
  // A page an agent opened gains neither.
  history.record("one", "https://example.com/b", "B", undefined, false);
  expect((await history.list("one"))[0]).toMatchObject({ url: "https://example.com/b", visits: 0 });
  expect((await history.list("one"))[0]!.typed).toBeUndefined();
});
it("keeps a site's icon once, beside its pages, and reads the older list with each page's own", async () => {
  const { root, history } = await setup();
  const icon = "data:image/png;base64," + "A".repeat(3000);
  await writeFile(join(root, "one.json"), JSON.stringify([
    { url: "https://example.com/a", title: "A", visitedAt: 2, favicon: icon },
    { url: "https://example.com/b", title: "B", visitedAt: 1, favicon: "data:image/png;base64,old" },
  ]));
  expect((await history.list("one")).map((v) => v.favicon)).toEqual([icon, icon]);
  history.record("one", "https://example.com/c", "C");
  await history.list("one");
  const file = JSON.parse(await readFile(join(root, "one.json"), "utf8"));
  expect(file.version).toBe(2);
  expect(file.icons).toEqual({ "https://example.com": icon });
  expect(file.visits.every((v: object) => !("favicon" in v))).toBe(true);
  // A site no page is left of takes its icon with it.
  await history.forget("one", "https://example.com/a");
  await history.forget("one", "https://example.com/b");
  await history.forget("one", "https://example.com/c");
  expect(JSON.parse(await readFile(join(root, "one.json"), "utf8")).icons).toEqual({});
});
it("forgets a search, every page of the engine's for it", async () => {
  const { history } = await setup();
  history.record("one", "https://www.google.com/search?q=Caff%C3%A8+milano", "caffè milano - Google", undefined, true, true);
  history.record("one", "https://www.google.com/search?q=caff%C3%A8%20milano&start=10", "caffè milano - Google");
  history.record("one", "https://www.google.com/search?q=altro", "altro - Google");
  await history.forgetSearch("one", "caffe milano");
  expect((await history.list("one")).map((v) => v.url)).toEqual(["https://www.google.com/search?q=altro"]);
});
it("feeds the field's suggestions with the person's pages and searches, never an agent's", async () => {
  const { history } = await setup();
  history.record("one", "https://www.facebook.com/", "Facebook", undefined, true, true);
  history.record("one", "https://www.facebook.com/", "Facebook");
  history.record("one", "https://fake-agent.example/", "Agent's", undefined, false);
  history.record("one", "https://www.google.com/search?q=face+recognition", "face recognition - Google", undefined, true, true);
  const { pages, searches } = historyOf((await history.list("one")).map((v) => ({ ...v })));
  expect(searches).toMatchObject([{ query: "face recognition", count: 1 }]);
  const { rows, completion } = suggest(prepare(pages, searches), "fa", { now: Date.now() });
  expect(completion).toBe("cebook.com");
  expect(rows.map((r) => (r.kind === "page" ? r.display : r.query))).toEqual(["facebook.com", "face recognition", "fa"]);
});
it("bounds the file at its limit and writes it whole, so a reader never sees half", async () => {
  const { root, history } = await setup();
  const pages = Array.from({ length: HISTORY_MAX }, (_, i) => ({ url: `https://s${i}.example/`, title: `S${i}`, visitedAt: HISTORY_MAX - i, visits: 1 }));
  await writeFile(join(root, "one.json"), JSON.stringify({ version: 2, visits: pages, icons: {} }));
  history.record("one", "https://new.example/", "New");
  await history.list("one");
  const file = JSON.parse(await readFile(join(root, "one.json"), "utf8"));
  expect(file.visits).toHaveLength(HISTORY_MAX);
  expect(file.visits[0].url).toBe("https://new.example/");
  expect(await new BrowserHistory(root).list("one")).toHaveLength(HISTORY_MAX);
});

// The review of 17 November 2026.
it("leaves an unreadable shared history as it is when older histories are merged into it", async () => {
  const { root, history } = await setup();
  vi.spyOn(console, "error").mockImplementation(() => {});
  await writeFile(join(root, "shared.json"), "{unreadable");
  await writeFile(join(root, "legacy.json"), JSON.stringify([{ url: "https://legacy.invalid/", title: "legacy", visitedAt: 1 }]));
  await history.merge("shared", ["legacy"]);
  expect(await readFile(join(root, "shared.json"), "utf8")).toBe("{unreadable");
});
it("merges past a source it cannot read", async () => {
  const { root, history } = await setup();
  await writeFile(join(root, "broken.json"), "{unreadable");
  await writeFile(join(root, "legacy.json"), JSON.stringify([{ url: "https://legacy.invalid/", title: "legacy", visitedAt: 1 }]));
  await history.merge("shared", ["broken", "legacy"]);
  expect((await history.list("shared")).map((v) => v.url)).toEqual(["https://legacy.invalid/"]);
});
it("keeps no address that carries a secret, however its name is written", async () => {
  const { history } = await setup();
  for (const url of [
    "https://private.invalid/callback?%61ccess_token=secret",
    "https://private.invalid/callback?a=1&PASSWORD=secret",
    "https://private.invalid/callback#id%5Ftoken=secret",
    "https://private.invalid/callback?%63ode=secret",
  ])
    history.record("shared", url, "Private");
  history.record("shared", "https://public.invalid/page?tokenizer=1&encode=2", "Public");
  expect((await history.list("shared")).map((v) => v.url)).toEqual(["https://public.invalid/page?tokenizer=1&encode=2"]);
});
