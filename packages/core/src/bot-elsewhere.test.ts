import { afterEach, expect, it } from "vitest";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Engine } from "./engine";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { BOT_HOME_ONLY, BOT_READS_CHATS_REFUSED, catalogRow, type BotRefusal, type Conversation, type ModelCatalog, type ModelDescriptor } from "@cadrega/contracts";
import type { Adapter } from "../../providers/src/types";
import { AttachmentStore } from "./attachments";

/**
 * Delivery 4, part A: a Bot made and changed from a window of ANOTHER Computer (the remote actor,
 * its pin stamped by this Computer's host), on THIS Computer's core: the creation bound to its
 * asker and attempt, durably; the change limited to the remote fields, on the revision read, with
 * a model of this Computer's own catalog; nothing else crosses.
 */
const MINI = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQ";
const BOOK = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJ0123-_x";
const model = (provider: "claude" | "codex", id: string, efforts = ["low", "medium", "high"], isDefault = false): ModelDescriptor =>
  ({ provider, providerInstanceId: `${provider}:default`, model: id, label: id, description: "", efforts, isDefault, effort: "", fast: false }) as ModelDescriptor;
const CATALOG: ModelCatalog = { errors: {}, models: [model("claude", "claude-opus-5-5", ["low", "high"], true), model("codex", "gpt-6.2-sol")] };

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
const STORAGE = ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions", "launchIndexed"];
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "cadrega-bot-elsewhere-"));
  let db = new Database(join(root, "test.sqlite"));
  const storageOf = (d: Database) => Object.fromEntries(STORAGE.map((m) => [m, async (...args: any[]) => (d as any)[m]?.(...args)])) as AsyncPersistence;
  const adapters = { codex: {} as Adapter, claude: {} as Adapter, demo: {} as Adapter };
  let catalog = CATALOG;
  // This Computer's attachment store, as server.ts gives it: where a window's upload lands (attachments.upload).
  const store = new AttachmentStore(join(root, "attachments"));
  const options = { botsRoot: join(root, "bots"), defaultCwd: root, maxRuns: 6, catalog: async () => catalog, history: () => ({ instruction: "", env: {}, revoke() {} }), attachments: (ids: string[]) => store.resolve(ids) };
  let engine = new Engine(storageOf(db), adapters, options);
  await engine.init();
  const t = {
    root,
    /** A file uploaded to this Computer (as a window's attachments.upload leaves it): its attachment id. */
    async upload(name: string, bytes: Buffer) {
      const path = join(root, `upload-${name}`);
      await writeFile(path, bytes);
      return (await store.importPath(path)).id;
    },
    /** What this Computer's providers offer now (a model withdrawn, an account signed out). */
    offer(next: ModelCatalog) {
      catalog = next;
    },
    get engine() {
      return engine;
    },
    async restart() {
      await engine.close();
      db.close();
      db = new Database(join(root, "test.sqlite"));
      engine = new Engine(storageOf(db), adapters, options);
      await engine.init();
    },
  };
  cleanup.push(async () => {
    await engine.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  return t;
}
/** As server.ts calls it for a request of the remote credential, its pin stamped by the host. */
const fromAfar = (e: Engine, command: object, pin = MINI, self?: string) => e.request(command, undefined, undefined, undefined, "user", "remote", pin, self);
const refusal = async (p: Promise<unknown>) => {
  const e = (await p.then(() => undefined, (e) => e)) as BotRefusal | Error | undefined;
  return e && "code" in e ? { code: e.code, current: e.current, message: e.message } : { code: undefined, message: e?.message };
};
const CREATE = { method: "bot.create", createId: "3b0b7f2e-6a0e-4c41-9d6c-5d4b0e1c2a10", profile: { name: "Marcatore", shape: "cloud", color: "green" }, selection: { provider: "demo", model: "", effort: "" } };

it("a creation asked twice, its answer lost, or after a restart, makes ONE Bot; another payload under the same attempt is refused", async () => {
  const t = await setup();
  const first = (await fromAfar(t.engine, CREATE)) as Conversation;
  expect(first.bot?.name).toBe("Marcatore");
  expect(first.botCreate).toMatchObject({ by: MINI, id: CREATE.createId });
  // The same request again (the answer was lost): the same Bot, nothing new on disk.
  const again = (await fromAfar(t.engine, CREATE)) as Conversation;
  expect(again.id).toBe(first.id);
  // Two at once: still one.
  const both = (await Promise.all([fromAfar(t.engine, CREATE), fromAfar(t.engine, CREATE)])) as Conversation[];
  expect(new Set(both.map((c) => c.id))).toEqual(new Set([first.id]));
  // After a restart of this Computer's core: the record was written with the creation.
  await t.restart();
  expect(((await fromAfar(t.engine, CREATE)) as Conversation).id).toBe(first.id);
  expect(await readdir(join(t.root, "bots"))).toEqual([first.id]);
  // Another payload under the same attempt: refused, nothing made.
  const changed = await refusal(fromAfar(t.engine, { ...CREATE, profile: { ...CREATE.profile, name: "Altro" } }));
  expect(changed.code).toBe("create-conflict");
  expect([...t.engine.conversations.values()].filter((c) => c.bot)).toHaveLength(1);
  // The same attempt id from ANOTHER Computer is another attempt: its own Bot, never the first's.
  const other = (await fromAfar(t.engine, CREATE, BOOK)) as Conversation;
  expect(other.id).not.toBe(first.id);
  expect(other.botCreate?.by).toBe(BOOK);
});

it("a Bot made from afar is born here with this Computer's own rule and defaults; no permission or folder crosses", async () => {
  const t = await setup();
  const made = (await fromAfar(t.engine, { ...CREATE, profile: { ...CREATE.profile, description: "Rispondi breve" } })) as Conversation;
  expect(made.cwd).toBe(join(t.root, "bots", made.id));
  expect(made.permissions).toMatchObject({ codex: "fullAccess", claude: "fullAccess" });
  expect(made.bot).toMatchObject({ label: "", photo: "", display: "messages", description: "Rispondi breve" });
  expect(made.bot?.readsChats).toBeUndefined();
  for (const [extra, home] of [
    [{ permissions: { codex: "readOnly" } }, "permissions"],
    [{ cwd: "/tmp" }, "folder"],
  ] as const) {
    const r = await refusal(fromAfar(t.engine, { ...CREATE, createId: crypto.randomUUID(), ...extra }));
    expect(r.code, home).toBe("home-only");
    expect(r.current, home).toBe(home);
    expect(r.message, home).toBe(BOT_HOME_ONLY[home]);
  }
  // «Legge le chat» at its creation: no consent is ever taken there.
  const reads = await refusal(fromAfar(t.engine, { ...CREATE, createId: crypto.randomUUID(), profile: { ...CREATE.profile, readsChats: true } }));
  expect([reads.code, reads.current]).toEqual(["home-only", "readsChats-consent"]);
  // Without its attempt: refused from afar (this Mac's own dialog may still make one without).
  expect((await refusal(fromAfar(t.engine, { ...CREATE, createId: undefined }))).message).toMatch(/soltanto i suoi campi/);
  expect([...t.engine.conversations.values()].filter((c) => c.bot)).toHaveLength(1);
  // This Mac's own pages are served as before.
  const local = (await t.engine.request({ method: "bot.create", profile: { name: "Locale", photo: "", label: "x" }, selection: { provider: "codex" } })) as Conversation;
  expect(local.bot?.label).toBe("x");
  expect(local.botCreate).toBeUndefined();
});

it("a model this Computer does not have is refused with what it has; one it has is taken", async () => {
  const t = await setup();
  const ask = (selection: object) => refusal(fromAfar(t.engine, { ...CREATE, createId: crypto.randomUUID(), selection }));
  const none = await ask({ provider: "grok", model: "", effort: "" });
  expect(none.code).toBe("model");
  expect(none.current).toMatchObject({ providers: expect.arrayContaining(["claude", "codex", "demo"]) });
  const wrong = await ask({ provider: "claude", model: "claude-ghost-9", effort: "" });
  expect(wrong.code).toBe("model");
  expect((wrong.current as { models: { id: string }[] }).models.map((m) => m.id)).toEqual(["claude-opus-5-5"]);
  expect((await ask({ provider: "claude", model: "claude-opus-5-5", effort: "medium" })).code).toBe("model");
  expect((await ask({ provider: "claude", providerInstanceId: "claude:other", model: "claude-opus-5-5", effort: "high" })).code).toBe("model");
  const ok = (await fromAfar(t.engine, { ...CREATE, createId: crypto.randomUUID(), selection: { provider: "claude", model: "claude-opus-5-5", effort: "high" } })) as Conversation;
  expect(ok).toMatchObject({ provider: "claude", model: "claude-opus-5-5", effort: "high" });
});

it("a change from afar: each admitted field, each refused one, a stale revision, a model it lacks; the rest kept", async () => {
  const t = await setup();
  const bot = (await fromAfar(t.engine, { ...CREATE, profile: { ...CREATE.profile, description: "Prima" } })) as Conversation;
  // This Computer's own window sets what stays home.
  await t.engine.request({ method: "bot.update", conversationId: bot.id, patch: { label: "Casa", readsChats: true, display: "full" } });
  expect(t.engine.conversations.get(bot.id)?.botRevision).toBe(1);
  const update = (rev: number, patch: object, selection?: object) =>
    fromAfar(t.engine, { method: "bot.update", conversationId: bot.id, expectedRevision: rev, patch, ...(selection ? { selection } : {}) });
  for (const [rev, patch] of [
    [1, { name: "Nuovo" }],
    [2, { shape: "pumpkin" }],
    [3, { color: "orange" }],
    [4, { description: "Dopo" }],
  ] as const)
    await update(rev, patch);
  await update(5, {}, { provider: "claude", model: "claude-opus-5-5", effort: "low" });
  const now = t.engine.conversations.get(bot.id)!;
  expect(now.botRevision).toBe(6);
  expect(now.title).toBe("Nuovo");
  expect(now.bot).toMatchObject({ name: "Nuovo", shape: "pumpkin", color: "orange", description: "Dopo", label: "Casa", readsChats: true, display: "full", photo: "" });
  expect(now).toMatchObject({ provider: "claude", model: "claude-opus-5-5", effort: "low" });
  // A second writer: the change made on the old revision is stale, with the profile now.
  const stale = await refusal(update(5, { name: "Vecchio" }));
  expect(stale.code).toBe("stale");
  expect(stale.current).toMatchObject({ botRevision: 6, profile: { name: "Nuovo" }, selection: { provider: "claude", model: "claude-opus-5-5" } });
  // A model it lacks: refused, the Bot unchanged.
  expect((await refusal(update(6, {}, { provider: "claude", model: "claude-ghost-9", effort: "" }))).code).toBe("model");
  expect(t.engine.conversations.get(bot.id)!).toMatchObject({ botRevision: 6, model: "claude-opus-5-5" });
  // Not a Bot of this Computer: a chat, a deleted Bot.
  const chat = (await t.engine.request({ method: "conversation.create", title: "Chat", cwd: t.root, provider: "codex" })) as Conversation;
  expect((await refusal(fromAfar(t.engine, { method: "bot.update", conversationId: chat.id, expectedRevision: 0, patch: { name: "x" } }))).code).toBe("not-bot");
  await t.engine.request({ method: "bot.delete", conversationId: bot.id });
  expect((await refusal(update(6, { name: "x" }))).code).toBe("not-bot");
  // The revision survives a restart.
  await t.restart();
  expect(t.engine.conversations.get(bot.id)?.botRevision).toBe(6);
});

it("the catalog a Computer serves draws a Bot at rest with its face, and withdraws a deleted one", async () => {
  const t = await setup();
  const bot = (await fromAfar(t.engine, CREATE)) as Conversation;
  const row = catalogRow(t.engine.conversations.get(bot.id)!, { waiting: false, archived: false, pinned: false, hidden: false });
  // bot-remoto (rule 5): with its response view, the default one of a Bot made from afar.
  expect(row?.bot).toEqual({ name: "Marcatore", label: "", shape: "cloud", color: "green", display: "messages" });
  // The creation's record and the revision never leave in a row.
  expect(Object.keys(row!)).not.toContain("botCreate");
  expect(Object.keys(row!)).not.toContain("botRevision");
  await t.engine.request({ method: "bot.delete", conversationId: bot.id });
  expect(catalogRow(t.engine.conversations.get(bot.id)!, { waiting: false, archived: false, pinned: false, hidden: false })).toBeNull();
});

it("a creation that committed is answered as created when asked again, whatever happened to its model since; a new attempt with that model is refused", async () => {
  const t = await setup();
  const create = { ...CREATE, createId: "6d7e8f90-1a2b-4c3d-8e4f-5a6b7c8d9e0f", selection: { provider: "claude", model: "claude-opus-5-5", effort: "high" } };
  const first = (await fromAfar(t.engine, create)) as Conversation;
  // Its first answer lost on the way; meanwhile that Computer no longer offers the model.
  t.offer({ errors: {}, models: [model("codex", "gpt-6.2-sol")] });
  const again = await fromAfar(t.engine, create).then((c) => c as Conversation, (e: Error & { code?: string }) => e);
  expect(again).not.toBeInstanceOf(Error);
  expect((again as Conversation).id).toBe(first.id);
  expect([...t.engine.conversations.values()].filter((c) => c.bot)).toHaveLength(1);
  // The same attempt with another subject is still another request, refused before any model is judged.
  expect((await refusal(fromAfar(t.engine, { ...create, profile: { ...create.profile, name: "Altro" } }))).code).toBe("create-conflict");
  // The control: a NEW attempt with that model is judged, and refused.
  expect((await refusal(fromAfar(t.engine, { ...create, createId: "7e8f901a-2b3c-4d4e-9f50-6b7c8d9e0f1a" }))).code).toBe("model");
  expect([...t.engine.conversations.values()].filter((c) => c.bot)).toHaveLength(1);
});

it("D1: label and response view from afar, in the same save, the same revision and conflict rule, read back at home identical", async () => {
  const t = await setup();
  const bot = (await fromAfar(t.engine, { ...CREATE, profile: { ...CREATE.profile, label: "Dal MacBook", display: "final" } })) as Conversation;
  expect(bot.bot).toMatchObject({ label: "Dal MacBook", display: "final" });
  const update = (rev: number, patch: object) => fromAfar(t.engine, { method: "bot.update", conversationId: bot.id, expectedRevision: rev, patch });
  // One save: the name, the label and the view together, one revision.
  await update(0, { name: "Insieme", label: "  Ricerca  ", display: "full" });
  const there = t.engine.conversations.get(bot.id)!;
  expect(there.botRevision).toBe(1);
  expect(there.bot).toMatchObject({ name: "Insieme", label: "Ricerca", display: "full" });
  // The same validation as at home: a label past its bound, a view of another kind.
  const fails = (p: Promise<unknown>) => p.then(() => false, () => true);
  expect(await fails(update(1, { label: "x".repeat(161) }))).toBe(true);
  expect(await fails(update(1, { display: "everything" }))).toBe(true);
  expect(t.engine.conversations.get(bot.id)!).toMatchObject({ botRevision: 1, bot: { label: "Ricerca", display: "full" } });
  // A second writer: a label changed on an older revision is stale, with the profile now, as for the name.
  const stale = await refusal(update(0, { label: "Vecchia" }));
  expect(stale.code).toBe("stale");
  expect(stale.current).toMatchObject({ botRevision: 1, profile: { label: "Ricerca", display: "full" } });
  // Read back at home, after a restart: the very profile saved from afar.
  const saved = t.engine.conversations.get(bot.id)!.bot;
  await t.restart();
  expect(t.engine.conversations.get(bot.id)!.bot).toEqual(saved);
  expect(t.engine.conversations.get(bot.id)!.botRevision).toBe(1);
});

/** A PNG's first bytes (signature, IHDR) at a size, padded to `bytes`: what the core reads of it. */
const png = (width: number, height: number, bytes = 64) => {
  const b = Buffer.alloc(bytes);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(b, 0);
  b.write("IHDR", 12, "latin1");
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
};

it("D2: a Bot's photo from afar rides the window's upload; this Computer binds it only to a 256 × 256 PNG of its own store, at most 1 MiB", async () => {
  const t = await setup();
  const bot = (await fromAfar(t.engine, CREATE)) as Conversation;
  const update = (rev: number, patch: object) => fromAfar(t.engine, { method: "bot.update", conversationId: bot.id, expectedRevision: rev, patch });
  const good = await t.upload("avatar.png", png(256, 256));
  await update(0, { photo: good });
  expect(t.engine.conversations.get(bot.id)!).toMatchObject({ botRevision: 1, bot: { photo: good } });
  // Refused by its bytes, whatever its name says, and nothing changed.
  for (const [why, id] of [
    ["another size", await t.upload("big.png", png(512, 512))],
    ["no PNG", await t.upload("finta.png", Buffer.from("\xff\xd8\xff\xe0 a JPEG", "latin1"))],
    ["past 1 MiB", await t.upload("pesante.png", png(256, 256, 1024 * 1024 + 1))],
    ["not in this store", "00000000-0000-4000-8000-000000000000"],
  ] as const) {
    const r = await refusal(update(1, { photo: id }));
    expect(r.code, why).toBe("photo");
    expect(r.message, why).toBe("La foto del Bot deve essere un'immagine PNG di 256 × 256 pixel, al massimo 1 MB, caricata su questo Computer.");
  }
  expect(t.engine.conversations.get(bot.id)!).toMatchObject({ botRevision: 1, bot: { photo: good } });
  // Back to the character: no file to check.
  await update(1, { photo: "" });
  expect(t.engine.conversations.get(bot.id)!).toMatchObject({ botRevision: 2, bot: { photo: "" } });
  // At its creation too, by the same rule.
  const made = (await fromAfar(t.engine, { ...CREATE, createId: "8f901a2b-3c4d-4e5f-8a60-7c8d9e0f1a2b", profile: { ...CREATE.profile, photo: good } })) as Conversation;
  expect(made.bot?.photo).toBe(good);
  expect((await refusal(fromAfar(t.engine, { ...CREATE, createId: "901a2b3c-4d5e-4f60-9b71-8d9e0f1a2b3c", profile: { ...CREATE.profile, photo: "not-an-id" } }))).code).not.toBe(undefined);
});

it("D3: «Legge le chat» from afar: off with no consent; on only with a consent naming THIS Computer and a scope it knows; fail closed when it cannot tell its own pin", async () => {
  const t = await setup();
  // This Computer is BOOK here; the window asking is on MINI.
  const bot = (await fromAfar(t.engine, CREATE)) as Conversation;
  const update = (rev: number, patch: object, extra: object = {}, self: string | null = BOOK) =>
    fromAfar(t.engine, { method: "bot.update", conversationId: bot.id, expectedRevision: rev, patch, ...extra }, MINI, self ?? undefined);
  const consent = { computerPin: BOOK, scope: "all-chats" };
  // On without consent, with a consent of another Computer, of an unknown scope, or with no own pin to check against: refused, nothing changed.
  for (const [why, extra, self] of [
    ["no consent", {}, BOOK],
    ["another Computer's pin", { consent: { ...consent, computerPin: MINI } }, BOOK],
    ["an unknown scope", { consent: { ...consent, scope: "some-chats" } }, BOOK],
    ["its own pin not known here", { consent }, null],
  ] as const) {
    const r = await refusal(update(0, { readsChats: true }, extra, self));
    expect([r.code, r.current], why).toEqual(["home-only", "readsChats-consent"]);
    expect(r.message, why).toBe(BOT_READS_CHATS_REFUSED);
  }
  expect(t.engine.conversations.get(bot.id)!.botRevision ?? 0).toBe(0);
  expect(t.engine.conversations.get(bot.id)!.bot?.readsChats).toBeUndefined();
  // On, with the consent the page built from its confirmation: saved, one revision.
  await update(0, { readsChats: true }, { consent });
  expect(t.engine.conversations.get(bot.id)!).toMatchObject({ botRevision: 1, bot: { readsChats: true } });
  // Off needs no consent.
  await update(1, { readsChats: false }, {}, null);
  expect(t.engine.conversations.get(bot.id)!).toMatchObject({ botRevision: 2, bot: { readsChats: false } });
  // What this Computer's own Bot panel sends today, shown in a window of the other by «Apri»: no revision, no consent: refused.
  const apri = await refusal(fromAfar(t.engine, { method: "bot.update", conversationId: bot.id, patch: { readsChats: true } }, MINI, BOOK));
  expect([apri.code, apri.current, apri.message]).toEqual(["home-only", "readsChats-consent", BOT_READS_CHATS_REFUSED]);
  // Its OFF carries no revision either: refused in words until that page sends what the door names.
  const apriOff = await refusal(fromAfar(t.engine, { method: "bot.update", conversationId: bot.id, patch: { readsChats: false } }, MINI, BOOK));
  expect(apriOff.message).toMatch(/«Legge le chat» con la sua conferma, e la revisione letta/);
  expect(t.engine.conversations.get(bot.id)!.bot?.readsChats).toBe(false);
  // This Mac's own pages are served as before.
  await t.engine.request({ method: "bot.update", conversationId: bot.id, patch: { readsChats: true } });
  expect(t.engine.conversations.get(bot.id)!.bot?.readsChats).toBe(true);
});

it("D4: the folder, the permissions, delete and restore stay at the Bot's Computer, from every window of another (the «Apri» one too)", async () => {
  const t = await setup();
  const bot = (await fromAfar(t.engine, CREATE)) as Conversation;
  const home = async (command: object, field: string) => {
    const r = await refusal(fromAfar(t.engine, command));
    expect([r.code, r.current, r.message], field).toEqual(["home-only", field, BOT_HOME_ONLY[field as keyof typeof BOT_HOME_ONLY]]);
  };
  await home({ method: "bot.update", conversationId: bot.id, expectedRevision: 0, patch: { name: "x" }, cwd: "/tmp" }, "folder");
  await home({ method: "bot.update", conversationId: bot.id, expectedRevision: 0, patch: { name: "x" }, permissions: { codex: "readOnly" } }, "permissions");
  await home({ method: "permissions.configure", conversationId: bot.id, provider: "demo", mode: "ask" }, "permissions");
  await home({ method: "bot.delete", conversationId: bot.id }, "delete");
  const now = t.engine.conversations.get(bot.id)!;
  expect(now.botDeletedAt).toBeUndefined();
  expect(now.cwd).toBe(join(t.root, "bots", bot.id));
  expect(now.permissions).toMatchObject({ codex: "fullAccess", claude: "fullAccess" });
  // At home, as before; and restore stays there too.
  await t.engine.request({ method: "bot.delete", conversationId: bot.id });
  await home({ method: "bot.restore", conversationId: bot.id }, "restore");
  expect(t.engine.conversations.get(bot.id)!.botDeletedAt).toBeTypeOf("number");
  await t.engine.request({ method: "bot.restore", conversationId: bot.id });
  expect(t.engine.conversations.get(bot.id)!.botDeletedAt).toBeUndefined();
});
