import { it, expect } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserHistory, HISTORY_MAX } from "../../../apps/desktop/browser-history";
it("persists a bounded deduplicated recent list without cross-profile or OAuth visits", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-history-test-"));
  try {
    // One browser's worth (the shared profile), seeded: the bound, then the oldest go.
    const seeded = Array.from({ length: HISTORY_MAX }, (_, i) => ({ url: `https://example.test/${i}`, title: `Page ${i}`, visitedAt: 1 + i, visits: 1 })).reverse();
    await writeFile(join(dir, "a.json"), JSON.stringify({ version: 2, visits: seeded, icons: {} }));
    const history = new BrowserHistory(dir);
    for (let i = HISTORY_MAX; i < HISTORY_MAX + 5; i++)
      history.record("a", `https://example.test/${i}`, `Page ${i}`);
    history.record("a", `https://example.test/${HISTORY_MAX + 4}`, "Latest title");
    history.record(
      "a",
      "https://example.test/callback?code=secret&state=state",
      "Callback",
    );
    history.record("a", "https://user:secret@example.test/", "Secret");
    history.record("b", "https://other.test/", "Other");
    const recent = await history.list("a");
    expect(recent).toHaveLength(HISTORY_MAX);
    expect(recent[0]?.title).toBe("Latest title");
    expect(recent.some((v) => v.url === "https://example.test/0")).toBe(false);
    expect(JSON.stringify(recent)).not.toMatch(/secret|Other/);
    expect(await new BrowserHistory(dir).list("a")).toEqual(recent);
    expect(await history.list("b")).toHaveLength(1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
it("forgets one address and clears a profile without touching the others", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-history-test-"));
  try {
    const history = new BrowserHistory(dir);
    history.record("a", "https://one.test/", "One");
    history.record("a", "https://two.test/", "Two");
    history.record("b", "https://other.test/", "Other");
    await history.forget("a", "https://one.test/");
    expect((await history.list("a")).map((v) => v.url)).toEqual([
      "https://two.test/",
    ]);
    await history.clear("a");
    expect(await history.list("a")).toEqual([]);
    expect(await history.list("b")).toHaveLength(1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
