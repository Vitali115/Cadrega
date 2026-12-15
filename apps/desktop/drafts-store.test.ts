import { afterEach, expect, it, vi } from "vitest";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
vi.mock("electron", () => ({ app: { commandLine: { hasSwitch: () => false } }, safeStorage: {} }));
import { DRAFTS_FILE, DRAFTS_LIMITS, SET_ASIDE_FILE, draftsStore, type Sealer } from "./drafts-store";

/**
 * P5, «la rete cade» (the conductor's E), as stage 3's arbiter keeps it: the typed drafts of another
 * Computer's chats on this Mac, sealed by the helper, never in clear; a draft
 * there that no longer opens makes the store unavailable, as it is, until the person starts again from
 * empty; no secure store, no file; nothing of a draft in a log. Last save wins, as on the installed
 * line; each save answers the key's clear number. The attempts: arbiter.test.ts.
 */
const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
const folder = () => {
  const made = mkdtempSync(join(tmpdir(), "cadrega-drafts-"));
  folders.push(made);
  return made;
};
/** A seal that hides the text (reversed, with a mark), refusing what it did not seal. */
const sealer = (available = true): Sealer => ({
  available: async () => available,
  seal: async (text) => Buffer.from(`sealed:${[...text].reverse().join("")}`),
  open: async (sealed) => {
    const raw = sealed.toString();
    if (!raw.startsWith("sealed:")) throw new Error("another key");
    return [...raw.slice(7)].reverse().join("");
  },
});
const draft = (text: string) => ({ text, files: [], chats: [], selection: { provider: "codex" } });
const keysOf = (at: string) => JSON.parse(readFileSync(join(at, DRAFTS_FILE), "utf8")).keys;

it("keeps a chat's draft sealed in a 0600 file, opens it at the next start, lets it go when sent", async () => {
  const at = folder(),
    said: string[] = [];
  const store = draftsStore(at, sealer(), (line) => said.push(line));
  expect(await store.load()).toEqual(expect.objectContaining({ state: "open", drafts: {}, clears: {}, setAside: 0 }));
  expect(await store.save("chat-1", draft("da finire domani"), 0)).toEqual({});
  const file = join(at, DRAFTS_FILE);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(readFileSync(file, "utf8"), "never in clear").not.toContain("da finire domani");
  // The app closed and opened again: the draft is there.
  const again = draftsStore(at, sealer(), (line) => said.push(line));
  expect(await again.load()).toEqual(expect.objectContaining({ state: "open", drafts: { "chat-1": draft("da finire domani") }, clears: {}, setAside: 0 }));
  // Sent (or emptied): gone from the file.
  expect(await again.save("chat-1", null, 0)).toEqual({});
  expect(keysOf(at)).toEqual({});
  expect(said.join("\n"), "nothing of a draft in a log").not.toContain("finire");
});

it("last save wins, as on the installed line: two views' saves, the later one is the draft", async () => {
  const at = folder();
  const store = draftsStore(at, sealer(), () => {});
  await store.load();
  expect(await store.save("chat-1", draft("della vista A"), 0)).toEqual({});
  expect(await store.save("chat-1", draft("della vista B"), 0)).toEqual({});
  expect(await draftsStore(at, sealer(), () => {}).load()).toMatchObject({ drafts: { "chat-1": draft("della vista B") } });
});

it("reads a file of the installed line (version 1): its drafts", async () => {
  const at = folder();
  const seal = sealer();
  const sealed = (await seal.seal(JSON.stringify(draft("di prima")))).toString("base64");
  writeFileSync(join(at, DRAFTS_FILE), JSON.stringify({ version: 1, drafts: { "chat-1": { sealed, at: 5 } } }));
  expect(await draftsStore(at, seal, () => {}).load()).toEqual(expect.objectContaining({ state: "open", drafts: { "chat-1": draft("di prima") }, clears: {}, setAside: 0 }));
});

it("a draft that no longer opens makes the store unavailable: nothing set aside by itself, the file as it was", async () => {
  const at = folder(),
    said: string[] = [];
  const store = draftsStore(at, sealer(), () => {});
  await store.load();
  await store.save("chat-ok", draft("buona"), 0);
  // One sealed with another key (another Mac's, a key changed).
  const raw = JSON.parse(readFileSync(join(at, DRAFTS_FILE), "utf8"));
  raw.keys["chat-bad"] = { draft: { sealed: Buffer.from("other-key:segreto").toString("base64"), at: 1 } };
  writeFileSync(join(at, DRAFTS_FILE), JSON.stringify(raw));
  const before = readFileSync(join(at, DRAFTS_FILE), "utf8");
  const again = draftsStore(at, sealer(), (line) => said.push(line));
  expect(await again.load()).toEqual(expect.objectContaining({ state: "unavailable", reason: "unopenable" }));
  expect(await again.save("chat-ok", draft("altro"), 0)).toEqual({ failed: true });
  expect(readFileSync(join(at, DRAFTS_FILE), "utf8"), "never written over").toBe(before);
  expect(existsSync(join(at, SET_ASIDE_FILE)), "nothing set aside by itself").toBe(false);
  expect(said.join("\n")).not.toContain("segreto");
});

it("«Ricomincia da vuoto…», the person's gesture: the file set aside as it is, the store open and empty", async () => {
  const at = folder();
  writeFileSync(join(at, DRAFTS_FILE), "{ not json");
  const store = draftsStore(at, sealer(), () => {});
  expect(await store.load()).toEqual(expect.objectContaining({ state: "unavailable", reason: "unopenable" }));
  const seen = store.read();
  expect(seen).toMatchObject({ state: "unavailable", reason: "unopenable", incarnation: expect.any(Number) });
  expect(await store.reset({ reason: "unopenable", incarnation: seen.incarnation! + 1 }), "another incarnation than the one seen").toEqual({ refused: "changed" });
  expect(await store.reset({ reason: "unreadable", incarnation: seen.incarnation }), "another reason").toEqual({ refused: "changed" });
  expect(await store.reset(), "nothing seen").toEqual({ refused: "changed" });
  expect(await store.reset({ reason: seen.reason, incarnation: seen.incarnation })).toEqual({ ok: true });
  expect(existsSync(join(at, DRAFTS_FILE))).toBe(false);
  const kept = readdirSync(at).filter((name) => name.startsWith("bozze-messe-da-parte-"));
  expect(kept).toHaveLength(1);
  expect(readFileSync(join(at, kept[0]!), "utf8"), "set aside as it was").toBe("{ not json");
  expect(store.read()).toMatchObject({ state: "open", attempts: {} });
  expect(await store.save("chat-1", draft("da capo"), 0)).toEqual({});
  // A second reset naming the same unavailability, once the store opened, does nothing.
  expect(await store.reset({ reason: seen.reason, incarnation: seen.incarnation })).toEqual({ refused: "notUnavailable" });
  expect(await draftsStore(at, sealer(), () => {}).load()).toMatchObject({ drafts: { "chat-1": draft("da capo") } });
  // Only a file that cannot be read or does not open: nothing else is reset.
  const other = draftsStore(folder(), sealer(false), () => {});
  await other.load();
  expect(await other.reset({ reason: "noSecureStore", incarnation: other.read().incarnation })).toEqual({ refused: "noSecureStore" });
});

it("«Ricomincia da vuoto…» moves the file aside under a name never used before", async () => {
  const at = folder();
  writeFileSync(join(at, "bozze-messe-da-parte-7.json"), "una volta");
  writeFileSync(join(at, "bozze-messe-da-parte-7-2.json"), "due volte");
  writeFileSync(join(at, DRAFTS_FILE), "{ not json");
  const store = draftsStore(at, sealer(), () => {}, () => false, { now: () => 7 });
  await store.load();
  const seen = store.read();
  expect(await store.reset({ reason: seen.reason, incarnation: seen.incarnation })).toEqual({ ok: true });
  expect(readFileSync(join(at, "bozze-messe-da-parte-7.json"), "utf8")).toBe("una volta");
  expect(readFileSync(join(at, "bozze-messe-da-parte-7-2.json"), "utf8")).toBe("due volte");
  expect(readFileSync(join(at, "bozze-messe-da-parte-7-3.json"), "utf8")).toBe("{ not json");
});

it("two resets of one unavailability at once: one moves the file, the other does nothing; taken in order with the transitions", async () => {
  const at = folder();
  writeFileSync(join(at, DRAFTS_FILE), "{ not json");
  const store = draftsStore(at, sealer(), () => {});
  await store.load();
  const seen = store.read();
  const [first, second] = await Promise.all([
    store.reset({ reason: seen.reason, incarnation: seen.incarnation }),
    store.reset({ reason: seen.reason, incarnation: seen.incarnation }),
  ]);
  expect([first, second]).toEqual([{ ok: true }, { refused: "notUnavailable" }]);
  expect(readdirSync(at).filter((name) => name.startsWith("bozze-messe-da-parte-"))).toHaveLength(1);
});

it("with no secure store writes no file, and says so", async () => {
  const at = folder(),
    said: string[] = [];
  const store = draftsStore(at, sealer(false), (line) => said.push(line));
  expect(await store.load()).toEqual(expect.objectContaining({ state: "unavailable", reason: "noSecureStore" }));
  expect(await store.save("chat-1", draft("in chiaro mai"), 0)).toEqual({ failed: true });
  expect(existsSync(join(at, DRAFTS_FILE))).toBe(false);
  expect(said).toHaveLength(1);
});

it("keeps only chats' ids and «new», and within its limits", async () => {
  const at = folder();
  const store = draftsStore(at, sealer(), () => {});
  await store.load();
  expect(await store.save("../escape", draft("x"), 0)).toEqual({ failed: true });
  expect(await store.save("PIN/chat/c", draft("x"), 0)).toEqual({ failed: true });
  expect(existsSync(join(at, DRAFTS_FILE))).toBe(false);
  expect(await store.save("big", draft("x".repeat(DRAFTS_LIMITS.entryBytes)), 0)).toEqual({ tooLong: true });
  expect(existsSync(join(at, DRAFTS_FILE)), "past the size kept on disk").toBe(false);
  expect(await store.save("new", draft("il launcher"), 0)).toEqual({});
});

it("at the limit of drafts kept, sets aside the one saved longest ago and says so", async () => {
  let clock = 1_000;
  const at = folder(),
    said: string[] = [];
  const store = draftsStore(at, sealer(), (line) => said.push(line), () => false, { now: () => clock });
  await store.load();
  for (let i = 0; i < DRAFTS_LIMITS.entries; i++) {
    clock = 1_000 + i;
    expect(await store.save(`chat-${i}`, draft(`bozza ${i}`), 0)).toEqual({});
  }
  clock = 5_000;
  await store.save("chat-0", draft("bozza 0 ancora"), 0);
  clock = 6_000;
  expect(await store.save("chat-new", draft("una in più"), 0)).toEqual({ setAside: 1 });
  const kept = keysOf(at);
  expect(Object.keys(kept)).toHaveLength(DRAFTS_LIMITS.entries);
  expect(kept["chat-1"], "set aside, not in the drafts").toBeUndefined();
  const aside = JSON.parse(readFileSync(join(at, SET_ASIDE_FILE), "utf8"));
  expect(aside.entries.map((e: { chat: string }) => e.chat)).toEqual(["chat-1"]);
  expect(said.join("\n")).not.toContain("bozza");
});

it("in a test installation in the background opens nothing and writes nothing; opened once the person has it", async () => {
  const at = folder();
  let background = true;
  const store = draftsStore(at, sealer(), () => {}, () => background);
  expect(await store.load()).toEqual(expect.objectContaining({ state: "unavailable", reason: "background" }));
  expect(await store.save("chat-1", draft("niente"), 0)).toEqual({ failed: true });
  expect(existsSync(join(at, DRAFTS_FILE))).toBe(false);
  background = false;
  expect(await store.load()).toMatchObject({ state: "open" });
  background = true;
  expect(await store.save("chat-1", draft("niente"), 0)).toEqual({ failed: true });
  expect(existsSync(join(at, DRAFTS_FILE))).toBe(false);
});

/** Stage 3, R4: what the store could not read is never «empty», and never written over. */
it("a drafts' file that cannot be read makes the store unavailable, and nothing is written over it", async () => {
  const at = folder();
  const store = draftsStore(at, sealer(), () => {});
  await store.load();
  await store.save("new", draft("da non perdere"), 0);
  const file = join(at, DRAFTS_FILE);
  const before = readFileSync(file, "utf8");
  chmodSync(file, 0);
  try {
    const said: string[] = [];
    const again = draftsStore(at, sealer(), (line) => said.push(line));
    expect(await again.load()).toEqual(expect.objectContaining({ state: "unavailable", reason: "unreadable" }));
    expect(await again.save("new", draft("altro"), 0)).toEqual({ failed: true });
    expect(said.join("\n")).toContain("could not be read");
  } finally {
    chmodSync(file, 0o600);
  }
  expect(readFileSync(file, "utf8"), "the file as it was").toBe(before);
  expect(existsSync(join(at, SET_ASIDE_FILE))).toBe(false);
});

it("a first read that meets a record it cannot open leaves the store unavailable: no later write lands", async () => {
  const at = folder();
  const store = draftsStore(at, sealer(), () => {});
  await store.load();
  await store.save("chat-1", draft("prima"), 0);
  const raw = JSON.parse(readFileSync(join(at, DRAFTS_FILE), "utf8"));
  raw.keys["chat-bad"] = { draft: { sealed: Buffer.from("other-key:x").toString("base64"), at: 1 } };
  writeFileSync(join(at, DRAFTS_FILE), JSON.stringify(raw));
  const again = draftsStore(at, sealer(), () => {});
  expect(await again.load()).toMatchObject({ state: "unavailable" });
  expect(await again.save("chat-1", draft("dopo"), 0)).toEqual({ failed: true });
});

it("binds a native grant to the authenticated connection and loses it across restart", async () => {
  const { nativeDrafts } = await import("./native-drafts");
  const { randomUUID } = await import("node:crypto");
  const at = folder();
  const pin = "A".repeat(43);
  const connect = (store: ReturnType<typeof draftsStore>) => {
    const lines: Array<{type: string; answer?: unknown}> = [];
    const socket = nativeDrafts(pin, () => store, line => lines.push(line as typeof lines[number]));
    return {
      async call(command: unknown, computer = pin) {
        const before = lines.length;
        await socket.request({pin: computer, requestId: randomUUID(), command});
        return lines.slice(before).find(frame => frame.type === "composer.drafts.answer")?.answer;
      },
      close: socket.close,
    };
  };
  const old = connect(draftsStore(at,sealer(),()=>{}));
  expect(await old.call({op:"load"}, "B".repeat(43))).toBeUndefined();
  expect(await old.call({op:"load"})).toMatchObject({state:"open"});
  expect(await old.call({op:"save", key:"chat", draft:draft("prima"), clears:0, seq:1})).toEqual({});
  const grant = randomUUID();
  expect(await old.call({op:"begin",key:"chat",grant,clears:0,content:{conversationId:"chat",text:"prima"}})).toMatchObject({yours:true,clears:1});
  old.close();
  expect(await old.call({op:"finish",grant,outcome:{kind:"done"}})).toBeUndefined();
  const fresh = connect(draftsStore(at,sealer(),()=>{}));
  expect(await fresh.call({op:"load"})).toMatchObject({drafts:{}, attempts:{chat:{sending:false,attempt:{content:{text:"prima"}}}}});
  expect(await fresh.call({op:"finish",grant,outcome:{kind:"done"}})).toMatchObject({refused:"notSender"});
  fresh.close();
});

it("imports an old local slot only while the slot and its attempt are still empty", async () => {
  const store = draftsStore(folder(), sealer(), () => {});
  await store.load("native", true);
  expect(await store.save("chat", draft("migrata"), 0, "native", undefined, true)).toEqual({});
  await store.save("chat", draft("scritta dopo"), 0, "native", 1);
  expect(await store.save("chat", draft("migrata"), 0, "native", undefined, true)).toMatchObject({stale:true});
  expect(await store.load("native", true)).toMatchObject({drafts:{chat:draft("scritta dopo")}});
});

it("reads only the requested native draft and attempt at one clear number", async () => {
  const store = draftsStore(folder(), sealer(), () => {});
  await store.load("native");
  await store.save("first", draft("one"), 0, "native", 1);
  await store.begin("second", crypto.randomUUID(), "native", {text:"two"}, 0);
  expect(await store.load("native", true, "first")).toMatchObject({
    drafts: {first:draft("one")}, clears: {first:0}, attempts: {},
  });
  const result = await store.load("native", true, "second");
  expect(result.state).toBe("open");
  if (result.state === "open") {
    expect(result.drafts).toEqual({});
    expect(result.clears).toEqual({second:1});
    expect(Object.keys(result.attempts)).toEqual(["second"]);
  }
});

it("keeps concurrent embedded and standalone writers in separate archives for the same Computer", async () => {
  const at = folder();
  const embedded = draftsStore(at, sealer(), () => {});
  const mirror = draftsStore(at, sealer(), () => {}, () => false, { mirror: true });
  await Promise.all([embedded.load("embedded"), mirror.load("mirror")]);
  await Promise.all([embedded.save("chat", draft("embedded"), 0, "embedded"), mirror.save("chat", draft("mirror"), 0, "mirror")]);
  for (const [mode, words] of [[false, "embedded"], [true, "mirror"]] as const) {
    const reopened = draftsStore(at, sealer(), () => {}, () => false, { mirror: mode });
    expect(await reopened.load(undefined, true, "chat")).toMatchObject({drafts:{chat:draft(words)}});
  }
});

it("bounds fragmented native frames in bytes before decoding any JSON", async () => {
  const { nativeFrameReader } = await import("./native-drafts");
  const lines: string[] = [];
  const accept = nativeFrameReader(line => lines.push(line), 4);
  const bytes = Buffer.from("éé\nx\n");
  expect(accept(bytes.subarray(0, 1))).toBe(true);
  expect(accept(bytes.subarray(1))).toBe(true);
  expect(lines).toEqual(["éé", "x"]);
  expect(accept(Buffer.from("abcd"))).toBe(true);
  expect(accept(Buffer.from("e\n"))).toBe(false);
  expect(lines).toEqual(["éé", "x"]);
});

it.each([false, true])("a native archive fences legacy mutations while preserving reads (mirror %s)", async mirror => {
  const at = folder();
  const store = draftsStore(at, sealer(), () => {}, undefined, {mirror});
  await store.load();
  await store.save("chat", draft("before"), 0);
  const prefix = mirror ? "finestra-" : "";
  writeFileSync(join(at, prefix + "bozze-native-v1.enc"), "owned");
  const file = join(at, prefix + DRAFTS_FILE);
  const original = readFileSync(file);
  expect(await store.save("chat", draft("after"), 0)).toEqual({failed: true, refused: "migrated"});
  expect(await store.begin("chat", "grant", "doc", {})).toEqual({refused: "migrated"});
  expect(await store.load()).toMatchObject({state: "open", drafts: {chat: draft("before")}});
  expect(readFileSync(file)).toEqual(original);
});

it("keeps paired bubble Bot web drafts in bot-bozze.json even after bozze-native-v1.enc exists", async () => {
  const at = folder();
  const legacy = draftsStore(at, sealer(), () => {});
  await legacy.load();
  await legacy.save("chat", draft("legacy"), 0);
  const nativeArchive = join(at, "bozze-native-v1.enc");
  writeFileSync(nativeArchive, "owned");
  const legacyFile = join(at, DRAFTS_FILE);
  const legacyBefore = readFileSync(legacyFile);

  const bot = draftsStore(at, sealer(), () => {}, undefined, { bot: true });
  expect(await bot.load("bot-doc")).toMatchObject({ state: "open", drafts: {} });
  expect(await bot.save("bot-1", draft("ciaoo"), 0, "bot-doc", 1)).toEqual({});
  const grant = "11111111-1111-4111-8111-111111111111";
  const taken = await bot.begin("bot-1", grant, "bot-doc", { conversationId: "bot-1", text: "ciaoo" }, 0);
  expect(taken).toMatchObject({ yours: true, clears: 1, attempt: { content: { conversationId: "bot-1", text: "ciaoo" } } });
  expect(await bot.finish(grant, { kind: "done" }, "bot-doc")).toEqual({ ok: true });

  // Legacy bozze.json and native archive stay untouched and legacy mutations stay fenced.
  expect(readFileSync(legacyFile)).toEqual(legacyBefore);
  expect(readFileSync(nativeArchive, "utf8")).toBe("owned");
  expect(await legacy.save("chat", draft("blocked"), 0)).toEqual({ failed: true, refused: "migrated" });

  // Unreadable bot-bozze.json resets to bot-bozze-messe-da-parte-*, never touching legacy backups.
  writeFileSync(join(at, "bot-" + DRAFTS_FILE), "{ broken");
  const broken = draftsStore(at, sealer(), () => {}, undefined, { bot: true, now: () => 99 });
  const loaded = await broken.load("bot-doc-2");
  expect(loaded).toMatchObject({ state: "unavailable", reason: "unopenable" });
  const inc = (loaded as { incarnation?: number }).incarnation;
  expect(await broken.reset({ reason: "unopenable", incarnation: inc }, "bot-doc-2")).toEqual({ ok: true });
  expect(readFileSync(join(at, "bot-bozze-messe-da-parte-99.json"), "utf8")).toBe("{ broken");
  expect(readFileSync(legacyFile)).toEqual(legacyBefore);
});
