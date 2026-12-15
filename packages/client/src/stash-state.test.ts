import { expect, it, vi } from "vitest";
import { Client } from "./index";
import {
  MAX_ATTACHMENTS,
  MAX_STASH_CHARS,
  stashSchema,
  type Command,
  type Stash,
  type StashEntry,
  type Transport,
} from "@cadrega/contracts";
import { StashStore, fitStash } from "../../../apps/renderer/src/stashState";

const entry = (text: string, extra: Partial<StashEntry> = {}): StashEntry => ({
  id: crypto.randomUUID(),
  text,
  attachments: [],
  savedAt: 1_758_456_000_000,
  conversationId: null,
  ...extra,
});
const stash = (
  entries: StashEntry[],
  archived: Stash["archived"] = [],
): Stash => ({
  version: 1,
  entries,
  archived,
});
function setup(saved: Stash | null | Promise<Stash | null> = null) {
  const writes: Stash[] = [];
  const save = vi.fn(async (value: Stash) => {
    writes.push(structuredClone(value));
    return { saved: true };
  });
  const request = vi.fn(async (command: Command) => {
    if (command.method === "stash.get") return saved;
    if (command.method === "stash.save") return save(command.stash);
    throw new Error(`Unexpected ${command.method}`);
  });
  const client = new Client({
    request: request as Transport["request"],
    subscribe: () => () => {},
  });
  return { client, store: new StashStore(client), request, save, writes };
}
const settle = () => new Promise((resolve) => setTimeout(resolve));

it("pops an entry once: a second take of the same ID finds nothing", async () => {
  const a = entry("first"),
    b = entry("second");
  const { store, writes } = setup(stash([a, b]));
  await store.load();
  expect(store.take(a.id)).toEqual(a);
  expect(store.take(a.id)).toBeNull();
  expect(store.entries.get()).toEqual([b]);
  await settle();
  expect(writes.at(-1)?.entries).toEqual([b]);
});

it("moves within bounds, clamps indices out of range and ignores the rest", async () => {
  const [a, b, c] = [entry("a"), entry("b"), entry("c")];
  const { store, writes } = setup(stash([a, b, c]));
  await store.load();
  const order = () =>
    store.entries
      .get()
      .map((e) => e.text)
      .join("");
  store.move(a.id, 1);
  expect(order()).toBe("bac");
  store.move(a.id, 99);
  expect(order()).toBe("bca");
  store.move(a.id, -5);
  expect(order()).toBe("abc");
  store.move(c.id, 1.7);
  expect(order()).toBe("acb");
  await settle();
  const saved = writes.length;
  store.move(a.id, 0);
  store.move(a.id, Number.NaN);
  store.move(crypto.randomUUID(), 0);
  expect(order()).toBe("acb");
  await settle();
  expect(writes.length).toBe(saved);
  expect(
    writes
      .at(-1)
      ?.entries.map((e) => e.text)
      .join(""),
  ).toBe("acb");
});

it("round-trips the document and rejects what the core would not accept", () => {
  const document = stash(
    [
      entry("with a file", {
        conversationId: crypto.randomUUID(),
        attachments: [
          {
            id: crypto.randomUUID(),
            name: "shot.png",
            size: 1234,
            type: "image/png",
          },
        ],
      }),
      entry(""),
    ],
    [{ ...entry("archived"), archivedAt: 1_758_456_100_000 }],
  );
  expect(stashSchema.parse(JSON.parse(JSON.stringify(document)))).toEqual(
    document,
  );
  expect(stashSchema.safeParse({ ...document, version: 2 }).success).toBe(
    false,
  );
  expect(
    stashSchema.safeParse(stash([{ ...entry("x"), id: "not-a-uuid" }])).success,
  ).toBe(false);
  const file = {
    id: crypto.randomUUID(),
    name: "a",
    size: 1,
    type: "text/plain",
  };
  expect(
    stashSchema.safeParse(
      stash([entry("x", { attachments: Array(MAX_ATTACHMENTS + 1).fill(file) })]),
    ).success,
  ).toBe(false);
  expect(
    stashSchema.safeParse(stash(Array.from({ length: 201 }, () => entry("x"))))
      .success,
  ).toBe(false);
});

it("never writes before the saved stash is in: an early stash lands on top of it", async () => {
  let release!: (value: Stash) => void;
  const older = entry("older");
  const { store, request, writes } = setup(
    new Promise<Stash>((resolve) => (release = resolve)),
  );
  void store.load();
  const adding = store.add(entry("new"));
  await settle();
  expect(writes).toEqual([]);
  release(stash([older]));
  await adding;
  expect(writes[0]!.entries.map((e) => e.text)).toEqual(["new", "older"]);
  expect(
    request.mock.calls.filter(([c]) => c.method === "stash.get").length,
  ).toBe(1);
});

it("takes a failed stash back out, so the composer can keep its draft", async () => {
  const kept = entry("kept");
  const { store, save } = setup(stash([kept]));
  save.mockRejectedValueOnce(new Error("disk full"));
  await expect(store.add(entry("lost"))).rejects.toThrow("disk full");
  expect(store.entries.get()).toEqual([kept]);
});

it("reports a failed load, refuses to write over it, and tries again later", async () => {
  const { client, store, request, writes } = setup();
  request.mockRejectedValueOnce(new Error("stash.json is corrupt"));
  await store.load();
  expect(client.error.get()).toContain("stash.json is corrupt");
  request.mockRejectedValueOnce(new Error("stash.json is corrupt"));
  await expect(store.add(entry("x"))).rejects.toThrow("corrupt");
  expect(writes).toEqual([]);
  await store.add(entry("after the fix"));
  expect(writes[0]!.entries.map((e) => e.text)).toEqual(["after the fix"]);
});

it("archives out of the list and into the document", async () => {
  const a = entry("a");
  const { store, writes } = setup(stash([a, entry("b")]));
  await store.load();
  store.archive(a.id);
  store.archive(a.id);
  expect(store.entries.get().map((e) => e.text)).toEqual(["b"]);
  await settle();
  const saved = writes.at(-1)!;
  expect(saved.archived).toMatchObject([{ id: a.id, text: "a" }]);
  expect(saved.archived[0]!.archivedAt).toBeGreaterThan(0);
  expect(stashSchema.safeParse(saved).success).toBe(true);
});

it("writes one at a time, each with the state it finds when its turn comes", async () => {
  const [a, b] = [entry("a"), entry("b")];
  const { store, save, writes } = setup(stash([a, b]));
  await store.load();
  let finish!: () => void;
  save.mockImplementationOnce(async (value) => {
    await new Promise<void>((resolve) => (finish = resolve));
    writes.push(structuredClone(value));
    return { saved: true };
  });
  store.take(a.id);
  await settle();
  store.take(b.id);
  await settle();
  expect(save).toHaveBeenCalledTimes(1);
  finish();
  await settle();
  expect(save).toHaveBeenCalledTimes(2);
  expect(writes.map((w) => w.entries.length)).toEqual([1, 0]);
});

it("refuses a stash past the count or size the document can carry", async () => {
  const full = Array.from({ length: 200 }, (_, i) => entry(`prompt ${i}`));
  const { store, writes } = setup(stash(full));
  await store.load();
  await expect(store.add(entry("one more"))).rejects.toThrow("200 prompt");
  await expect(setup().store.add(entry("x".repeat(100_001)))).rejects.toThrow(
    "100.000",
  );
  expect(writes).toEqual([]);
});

it("lets archived entries give way, oldest first, to fit one command", () => {
  const big = (text: string, archivedAt: number) => ({
    ...entry(text.repeat(90_000)),
    archivedAt,
  });
  const fitted = fitStash(
    stash([entry("live")], [big("n", 3), big("m", 2), big("o", 1)]),
  );
  expect(fitted?.archived.map((e) => e.archivedAt)).toEqual([3, 2]);
  expect(JSON.stringify(fitted).length).toBeLessThanOrEqual(MAX_STASH_CHARS);
  const live = Array.from({ length: 3 }, () => entry("x".repeat(90_000)));
  expect(fitStash(stash(live))).toBeNull();
});

it("keeps a failed concurrent add in its composer and reloads before the retry", async () => {
  let saved = { ...stash([]), revision: 0 };
  const transport: Transport = {
    async request<T>(command: Command): Promise<T> {
      if (command.method === "stash.get") return structuredClone(saved) as T;
      if (command.method !== "stash.save") throw new Error("unexpected");
      if (command.expectedRevision !== saved.revision) throw Object.assign(new Error("conflict"), { code: "stash_conflict" });
      saved = { ...structuredClone(command.stash), revision: saved.revision + 1 };
      return { saved: true, revision: saved.revision } as T;
    }, subscribe: () => () => {},
  };
  const a = new StashStore(new Client(transport)), b = new StashStore(new Client(transport));
  await Promise.all([a.load(), b.load()]);
  const first = entry("first"), second = entry("second");
  await a.add(first);
  await expect(b.add(second)).rejects.toThrow("conflict");
  expect(saved.entries).toEqual([first]);
  expect(b.entries.get()).not.toContainEqual(second);
  await b.add(second);
  expect(saved.entries).toEqual([second, first]);
  expect(saved.revision).toBe(2);
});
