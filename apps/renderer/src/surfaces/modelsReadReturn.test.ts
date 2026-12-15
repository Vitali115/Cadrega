// The bench's real round on the two Macs (24 Nov): the REAL Return of Composer.tsx on another
// Computer's launcher (the continuity harness: the real arbiter and page modules) with the REAL model
// store whose first read FAILED. Refused on the spot (a Return never waits) with words that say it
// failed and is tried again, the read tried again at once; a Return a moment later goes, once.
import { Cell } from "@cadrega/client";
import { afterEach, expect, it, vi } from "vitest";
import { returnLine } from "../attempt";
import { ModelStore } from "../models";
import { field, helper, page, Studio, until } from "./continuityHarness";

afterEach(() => vi.unstubAllGlobals());
const enter = { key: "Enter", preventDefault() {} };

it("a launcher whose models could not be read: the Return is refused saying so and tries again; the next Return goes, and only once", async () => {
  const at = helper();
  const pg = await page(at.store);
  await pg.memory.loadKeptDrafts();
  const studio = new Studio();
  let fail = true;
  const lists: unknown[] = [];
  const store = new ModelStore({
    error: new Cell(null),
    request: ({ method }: { method: string }) => {
      if (method === "loadout.get") return Promise.resolve(null);
      lists.push(method);
      return fail ? Promise.reject(new Error("relay hiccup")) : Promise.resolve({ models: [], errors: {} });
    },
  } as any);
  await store.load();
  expect(store.readState.get()).toBe("failed");
  const f = field(pg, studio, { key: "new", text: "primo messaggio", cwd: "/Users/mini/cadrega" });
  f.c.store = store;
  await until(() => pg.attempts.attemptsNow().state === "open", "the arbiter read");
  const made: unknown[][] = [];
  f.c.onCreated = async (...args: unknown[]) => void made.push(args);
  // The other Computer answers again before the person presses Return.
  fail = false;
  await f.c.submit(enter);
  expect(f.errors.at(-1)).toBe(returnLine("loadoutFailed", "Studio"));
  expect(studio.requests).toEqual([]);
  expect(f.c.latest.current.text).toBe("primo messaggio");
  // The refused Return asked for the read again, at once (not after the backoff's wait).
  await until(() => store.isLoaded(), "read again");
  expect(lists).toHaveLength(2);
  await f.c.submit(enter);
  await until(() => made.length === 1, "the chat made");
  await new Promise((r) => setTimeout(r, 40));
  expect(studio.requests.filter((r) => r.method === "conversation.create")).toHaveLength(1);
});

it("still reading (never failed): the Return is refused as before, and asks no second read beside the one under way", async () => {
  const at = helper();
  const pg = await page(at.store);
  await pg.memory.loadKeptDrafts();
  const studio = new Studio();
  let answer!: (v: unknown) => void;
  const lists: unknown[] = [];
  const store = new ModelStore({
    error: new Cell(null),
    request: ({ method }: { method: string }) => {
      if (method === "loadout.get") return Promise.resolve(null);
      lists.push(method);
      return new Promise((r) => (answer = r));
    },
  } as any);
  const reading = store.load();
  const f = field(pg, studio, { key: "new", text: "presto", cwd: "/Users/mini/cadrega" });
  f.c.store = store;
  await until(() => pg.attempts.attemptsNow().state === "open", "the arbiter read");
  await f.c.submit(enter);
  expect(f.errors.at(-1)).toBe(returnLine("loadout", "Studio"));
  expect(lists).toHaveLength(1);
  answer({ models: [], errors: {} });
  await reading;
  expect(store.readState.get()).toBe("read");
  expect(studio.requests).toEqual([]);
});
