/**
 * Delivery 2, the aimed reading of the folder rule from afar (
 * t2-lettura-cartelle.md, A1–A8), its reproducers turned around: each now proves the FIXED behaviour.
 * Every request goes first through the door's own check (connect/helper-table.ts `helperCommand`),
 * then to a real Engine as the remote actor; a refusal is shown as the server answers it (a
 * FolderRefusal 403 with its code, any other error 400 with its message). A synthetic home in a
 * temporary folder; no real folder of the person is read.
 */
import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { helperCommand } from "../../connect/src/helper-table";
import { Engine } from "./engine";
import { admitAddedRoot, admitRemotePlace, cadregaProjectsRoot, checkFolderName, folderNameWords, type AddedRoot, type ReservedFolder } from "./folder-rule";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function world() {
  const home = await realpath(await mkdtemp(join(tmpdir(), "lettura-")));
  cleanup.push(() => rm(home, { recursive: true, force: true }));
  const p = (...parts: string[]) => join(home, ...parts);
  const data = p("Library", "Application Support", "Cadrega");
  for (const dir of [
    join(data, "connect"), join(data, "chats"), p(".cadrega", "codex-accounts"),
    p("progetti", "app", "src"), p("Library", "Preferences", "sotto"), p("Library", "Mail", "V10"),
    p(".ssh", "chiavi"), p(".password-store"), p("Documents", "lavori"),
  ]) mkdirSync(dir, { recursive: true });
  writeFileSync(p(".ssh", "id_ed25519"), "not a real key");
  const reserved: ReservedFolder[] = [{ path: data, except: [join(data, "chats")] }, { path: join(data, "connect") }, { path: p(".cadrega", "codex-accounts") }];
  return { home, data, p, reserved };
}

async function engineIn(w: Awaited<ReturnType<typeof world>>, extra: { cadrega: string | null; added: AddedRoot[] }, opts: { home?: string; projects?: string[] } = {}) {
  const db = new Database(join(w.home, `test-${randomUUID()}.sqlite`));
  const storage = new Proxy({}, { get: (_, m) => (typeof (db as any)[m] === "function" ? async (...a: unknown[]) => (db as any)[m](...a) : undefined) }) as AsyncPersistence;
  const engine = new Engine(storage, {}, {
    defaultCwd: w.p("progetti", "app"),
    chatsRoot: join(w.data, "chats"),
    remoteReserved: w.reserved,
    remoteFolders: async () => ({ ...extra, name: "Mac mini" }),
    home: opts.home ?? w.home,
    history: () => ({ instruction: "", env: {}, revoke() {} }),
  });
  await engine.init();
  cleanup.push(async () => {
    await engine.close();
    db.close();
  });
  // The mini's own chats (this Mac's own pages, the local actor).
  for (const cwd of opts.projects ?? [w.p("progetti", "app")]) await engine.request({ method: "conversation.create", provider: "codex", cwd, title: "Locale" });
  /** A request as the paired window sends it: the door first, then the core as the remote actor; the answer as the server gives it. */
  const door = async (command: Record<string, unknown>): Promise<{ status: number; body: any }> => {
    const verdict = helperCommand(Buffer.from(JSON.stringify(command)));
    if (!verdict.ok) return { status: 0, body: `door refused: ${verdict.why}` };
    return direct(command);
  };
  /** The core as the remote actor, for reads the test asks directly. */
  const direct = async (command: Record<string, unknown>): Promise<{ status: number; body: any }> => {
    try {
      return { status: 200, body: await engine.request(command, undefined, undefined, undefined, "user", "remote") };
    } catch (e: any) {
      if (e?.name === "FolderRefusal") return { status: 403, body: { error: e.message, folder: { code: e.code } } };
      return { status: 400, body: { error: e instanceof Error ? e.message : String(e) } };
    }
  };
  const short = (r: { status: number; body: any }) => (r.status === 403 ? `403 ${r.body.folder.code}` : r.status === 400 ? `400 ${r.body.error}` : r.status === 200 ? "200" : r.body);
  const chatFrom = (cwd: string) => ({ method: "conversation.create", launchId: randomUUID(), cwd, provider: "codex", title: "Da lontano" });
  return { engine, door, direct, short, chatFrom };
}

it("A1: a chat at an added root (the home) is admitted, and makes nothing hidden or under ~/Library reachable: not as a chat, a listing, a creation or a read", async () => {
  const w = await world();
  const { door, direct, short, chatFrom } = await engineIn(w, { cadrega: null, added: [admitAddedRoot(w.home, w.reserved, w.home)] });
  const atHome = await door(chatFrom(w.home));
  expect([short(atHome), atHome.body.cwd]).toEqual(["200", w.home]);
  expect(short(await door(chatFrom(w.p(".ssh"))))).toBe("403 hidden");
  expect(short(await door(chatFrom(w.p("Library", "Mail"))))).toBe("403 reserved");
  expect(short(await door(chatFrom(w.p("Library", "Preferences", "sotto"))))).toBe("403 reserved");
  expect(short(await door({ method: "folders.list", path: w.p(".ssh") }))).toBe("403 hidden");
  expect(short(await door({ method: "folders.list", path: w.p("Library", "Mail") }))).toBe("403 reserved");
  expect(short(await door({ method: "folders.create", parent: w.p("Library", "Mail"), name: "fatta-da-lontano" }))).toBe("403 reserved");
  expect(existsSync(w.p("Library", "Mail", "fatta-da-lontano"))).toBe(false);
  // A read through the older rule: the same answer for a hidden folder that exists and one that does not.
  const there = await door({ method: "git.branches", cwd: w.p(".password-store") });
  const absent = await door({ method: "git.branches", cwd: w.p(".manca") });
  expect(there.status).toBe(400);
  expect(there).toEqual(absent);
  for (const method of ["git.summary", "git.branches"]) expect(await direct({ method, cwd: w.p("Library", "Mail") })).toEqual(await direct({ method, cwd: w.p("Library", "Manca") }));
  const watch = (cwd: string) => direct({ method: "workspace.watch", clientId: "w1", cwd });
  expect(await watch(w.p(".ssh"))).toEqual(await watch(w.p(".manca")));
});

it("A1 (F1b): no folder added; one of the mini's own chats works at the home: nothing under ~/Library or hidden is reachable from afar through it", async () => {
  const w = await world();
  const { door, short, chatFrom } = await engineIn(w, { cadrega: null, added: [] }, { projects: [w.p("progetti", "app"), w.home] });
  expect(short(await door(chatFrom(w.p("Library", "Mail"))))).toBe("403 reserved");
  expect(short(await door(chatFrom(w.p(".ssh"))))).toBe("403 hidden");
  expect(short(await door({ method: "folders.list", path: w.p("Library", "Mail") }))).toBe("403 reserved");
  expect(short(await door({ method: "folders.create", parent: w.p("Library", "Mail"), name: "x" }))).toBe("403 reserved");
  expect(existsSync(w.p("Library", "Mail", "x"))).toBe(false);
  // The chat at the home itself still opens from afar (exactly its folder).
  expect(short(await door(chatFrom(w.home)))).toBe("200");
});

it("A1: a project whose own folder is hidden or under ~/Library keeps working from afar EXACTLY, and is no root: not listed, not browsable, not created in", async () => {
  const w = await world();
  mkdirSync(w.p(".config", "strumento", "sotto"), { recursive: true });
  mkdirSync(w.p("Library", "Progetto", "sotto"), { recursive: true });
  const projects = [w.p("progetti", "app"), w.p(".config", "strumento"), w.p("Library", "Progetto")];
  const { door, direct, short, chatFrom } = await engineIn(w, { cadrega: null, added: [] }, { projects });
  for (const project of projects.slice(1)) {
    const chat = await door(chatFrom(project));
    expect([short(chat), chat.body.cwd]).toEqual(["200", project]);
    // A read of exactly that folder is admitted (it reaches the file service, absent in this test).
    expect((await direct({ method: "git.summary", cwd: project })).status).toBe(200);
    expect(short(await door(chatFrom(join(project, "sotto"))))).toMatch(/^403 (outside|hidden|reserved)$/);
    expect(short(await door({ method: "folders.list", path: project }))).toMatch(/^403 (outside|hidden|reserved)$/);
    expect(short(await door({ method: "folders.create", parent: project, name: "nuova" }))).toMatch(/^403 (outside|hidden|reserved)$/);
    expect(existsSync(join(project, "nuova"))).toBe(false);
  }
  const roots = await door({ method: "folders.roots" });
  expect(roots.body.roots.map((r: { path: string }) => r.path)).toEqual([w.p("progetti", "app")]);
  // A project's own subfolder that is hidden: refused, read or chat.
  mkdirSync(w.p("progetti", "app", ".git"));
  expect(short(await door(chatFrom(w.p("progetti", "app", ".git"))))).toBe("403 hidden");
  expect((await direct({ method: "git.summary", cwd: w.p("progetti", "app", ".git") })).status).toBe(400);
  // A project's ordinary subfolder: admitted, read and chat.
  expect((await direct({ method: "git.summary", cwd: w.p("progetti", "app", "src") })).status).toBe(200);
});

it("A2: conversation.create from afar decides by the rule first: one refusal outside the places whether anything is there; missing only inside one (a chosen folder moved away)", async () => {
  const w = await world();
  const outside = await mkdtemp(join(tmpdir(), "lettura-fuori-"));
  cleanup.push(() => rm(outside, { recursive: true, force: true }));
  mkdirSync(join(outside, "esiste", ".nascosta"), { recursive: true });
  writeFileSync(join(outside, "file.txt"), "x");
  mkdirSync(w.p("Lavoro", "scelta"), { recursive: true });
  const { door, direct, short, chatFrom } = await engineIn(w, { cadrega: null, added: [admitAddedRoot(w.p("Lavoro"), w.reserved, w.home)] });
  for (const path of [join(outside, "esiste"), join(outside, "esiste", ".nascosta"), join(outside, "manca"), join(outside, "file.txt")]) {
    expect(short(await door(chatFrom(path))), path).toBe("403 outside");
    // The other form (no launchId; the door lets it through no more, the core still serves it): the same.
    expect(short(await direct({ method: "conversation.create", cwd: path, provider: "codex" }))).toBe("403 outside");
  }
  for (const path of [join(w.data, "connect"), join(w.data, "manca")]) expect(short(await door(chatFrom(path))), path).toBe("403 reserved");
  // Inside an added folder: the chosen folder moved away, then Return: 403 missing (the bench's gesture).
  renameSync(w.p("Lavoro", "scelta"), w.p("Lavoro", "spostata"));
  expect(short(await door(chatFrom(w.p("Lavoro", "scelta"))))).toBe("403 missing");
  expect(short(await door(chatFrom(w.p("Lavoro", "spostata"))))).toBe("200");
});

it("A3: one listing of 4,000 subfolders with 201 project roots answers 1,000 names, cut, quickly, never holding the core", async () => {
  const w = await world();
  const big = w.p("Lavoro", "grande");
  mkdirSync(big, { recursive: true });
  for (let i = 0; i < 4000; i++) mkdirSync(join(big, `d${String(i).padStart(5, "0")}`));
  const projects = [w.p("progetti", "app")];
  for (let i = 0; i < 200; i++) {
    mkdirSync(w.p("progetti", `p${i}`), { recursive: true });
    projects.push(w.p("progetti", `p${i}`));
  }
  const added = [admitAddedRoot(w.p("Lavoro"), w.reserved, w.home)];
  const few = await engineIn(w, { cadrega: null, added });
  let t = performance.now();
  const small = await few.door({ method: "folders.list", path: big });
  const fewMs = performance.now() - t;
  const many = await engineIn(w, { cadrega: null, added }, { projects });
  let last = performance.now();
  let stall = 0;
  const tick = setInterval(() => {
    const now = performance.now();
    stall = Math.max(stall, now - last);
    last = now;
  }, 5);
  t = performance.now();
  const r = await many.door({ method: "folders.list", path: big });
  const manyMs = performance.now() - t;
  await new Promise((resolve) => setTimeout(resolve, 30));
  clearInterval(tick);
  console.log(`A3: 4,000 subfolders: 2 roots ${fewMs.toFixed(0)} ms; 201 roots ${manyMs.toFixed(0)} ms, longest event-loop stall ${stall.toFixed(0)} ms`);
  for (const answer of [small, r]) expect([answer.body.folders.length, answer.body.cut]).toEqual([1000, true]);
  expect(manyMs).toBeLessThan(1500);
  expect(stall).toBeLessThan(250);
}, 120_000);

it("A3: past the bound of entries looked at (20,000; here 100), or of time (1.5 s; here none left), the listing is cut, whatever they are", async () => {
  const w = await world();
  const files = w.p("Lavoro", "file");
  mkdirSync(files, { recursive: true });
  for (let i = 0; i < 150; i++) writeFileSync(join(files, `f${i}`), "");
  for (const listBounds of [{ look: 100, ms: 60_000 }, { look: 1_000_000, ms: -1 }]) {
    const db = new Database(join(w.home, `bounds-${randomUUID()}.sqlite`));
    const storage = new Proxy({}, { get: (_, m) => (typeof (db as any)[m] === "function" ? async (...a: unknown[]) => (db as any)[m](...a) : undefined) }) as AsyncPersistence;
    const engine = new Engine(storage, {}, {
      defaultCwd: w.p("progetti", "app"),
      remoteReserved: w.reserved,
      remoteFolders: async () => ({ cadrega: null, added: [admitAddedRoot(w.p("Lavoro"), w.reserved, w.home)], name: "Mac mini" }),
      home: w.home,
      listBounds,
      history: () => ({ instruction: "", env: {}, revoke() {} }),
    });
    await engine.init();
    cleanup.push(async () => {
      await engine.close();
      db.close();
    });
    const r = (await engine.request({ method: "folders.list", path: files }, undefined, undefined, undefined, "user", "remote")) as { folders: string[]; cut: boolean };
    expect([r.folders, r.cut]).toEqual([[], true]);
  }
});

it("A4: the home named through a link: ~/Library is compared in its real form, and stays refused from above", async () => {
  const w = await world();
  const homeLink = `${w.home}-link`;
  symlinkSync(w.home, homeLink);
  cleanup.push(() => rm(homeLink, { force: true }));
  const added = admitAddedRoot(w.home, w.reserved, homeLink);
  expect(() => admitRemotePlace(w.p("Library", "Preferences"), "list", { projects: [], cadrega: null, added: [added], reserved: w.reserved, home: homeLink })).toThrow(/Libreria/);
  const { door, short } = await engineIn(w, { cadrega: null, added: [added] }, { home: homeLink });
  expect(short(await door({ method: "folders.list", path: w.p("Library", "Preferences") }))).toBe("403 reserved");
  expect(short(await door({ method: "folders.create", parent: w.p("Library", "Preferences"), name: "fatta" }))).toBe("403 reserved");
  expect(existsSync(w.p("Library", "Preferences", "fatta"))).toBe(false);
});

it("A5: through a link inside a root the answer is «link» at the link, whatever lies beyond it, there or not", async () => {
  const w = await world();
  mkdirSync(w.p("Lavoro", "clienti"), { recursive: true });
  symlinkSync(w.home, w.p("Lavoro", "casa"));
  const { door, short } = await engineIn(w, { cadrega: null, added: [admitAddedRoot(w.p("Lavoro"), w.reserved, w.home)] });
  for (const rel of ["Library/Mail/V10", "Library/Mail/V99", "Library/Application Support/Cadrega/connect", "Library/Application Support/Cadrega/nope", "progetti/app/src", "progetti/app/manca", "casa-non-c-e"])
    expect(short(await door({ method: "folders.list", path: w.p("Lavoro", "casa", ...rel.split("/")) })), rel).toBe("403 link");
  expect(short(await door({ method: "folders.list", path: w.p("Lavoro", "manca", "oltre") }))).toBe("403 missing");
});

it("A6: a link at the «Cadrega projects» place is never followed: named, and listing or creating in it says it cannot be used", async () => {
  const w = await world();
  symlinkSync(w.p("Library"), w.p("Cadrega Progetti"));
  const place = cadregaProjectsRoot({ destination: null, destinationId: null }, { path: w.p("Cadrega Progetti"), within: null }, w.reserved);
  expect(place).toBe(w.p("Cadrega Progetti"));
  const { door, short } = await engineIn(w, { cadrega: place, added: [] });
  const roots = await door({ method: "folders.roots" });
  expect(roots.body.roots.find((r: { kind: string }) => r.kind === "cadrega")).toEqual({ path: w.p("Cadrega Progetti"), name: "Cadrega Progetti", kind: "cadrega", made: true });
  const list = await door({ method: "folders.list", path: w.p("Cadrega Progetti") });
  expect(short(list)).toBe("403 link");
  expect(list.body.error).toMatch(/«Progetti» di Cadrega/);
  expect(short(await door({ method: "folders.list", path: w.p("Cadrega Progetti", "Mail") }))).toBe("403 link");
  expect(short(await door({ method: "folders.create", parent: w.p("Cadrega Progetti", "Preferences"), name: "fatta" }))).toBe("403 link");
  expect(existsSync(w.p("Library", "Preferences", "fatta"))).toBe(false);
  // A dangling link there: the same, and its target is never made.
  await rm(w.p("Cadrega Progetti"));
  symlinkSync(w.p("Altrove", "Cadrega Progetti"), w.p("Cadrega Progetti"));
  expect(short(await door({ method: "folders.create", parent: w.p("Cadrega Progetti"), name: "x" }))).toBe("403 link");
  expect([existsSync(w.p("Altrove")), lstatSync(w.p("Cadrega Progetti")).isSymbolicLink()]).toEqual([false, true]);
});

it("A7: the unmade «Cadrega projects» folder is named in the real form of its parent; a request in another spelling is refused and makes nothing; a refused name makes nothing", async () => {
  const w = await world();
  // The same place written through /tmp (a link to /private/tmp on macOS), as a layout might give it.
  const alias = w.p("Cadrega Progetti").replace(/^\/private\/tmp\//, "/tmp/");
  const { door, short } = await engineIn(w, { cadrega: alias, added: [] });
  const named = (await door({ method: "folders.roots" })).body.roots.find((r: { kind: string }) => r.kind === "cadrega");
  expect(named).toEqual({ path: w.p("Cadrega Progetti"), name: "Cadrega Progetti", kind: "cadrega", made: false });
  if (alias !== named.path) {
    expect(short(await door({ method: "folders.create", parent: alias, name: "nuovo" }))).toBe("403 outside");
    expect(existsSync(w.p("Cadrega Progetti"))).toBe(false);
  }
  expect(short(await door({ method: "folders.create", parent: named.path, name: "a:b" }))).toBe("403 name");
  expect(existsSync(w.p("Cadrega Progetti"))).toBe(false);
  const made = await door({ method: "folders.create", parent: named.path, name: "nuovo" });
  expect([short(made), made.body.path]).toEqual(["200", w.p("Cadrega Progetti", "nuovo")]);
  expect(readdirSync(w.p("Cadrega Progetti"))).toEqual(["nuovo"]);
});

it("A8: a chat from afar starts in its folder's real, checked path, in both forms of the request; a link to a folder that is no chat's is refused", async () => {
  const w = await world();
  symlinkSync(w.p("progetti", "app", "src"), w.p("progetti", "app", "alias"));
  symlinkSync(w.p("progetti", "app"), w.p("alias-di-app"));
  const { door, direct, short, chatFrom } = await engineIn(w, { cadrega: null, added: [] });
  // Exactly a chat's folder, in another spelling (dots, slashes, letter case): its real path.
  for (const sent of [w.p("progetti", "app") + "/./", w.p("PROGETTI", "APP")]) {
    const a = await door(chatFrom(sent));
    expect([short(a), a.body.cwd], sent).toEqual(["200", w.p("progetti", "app")]);
    const b = await direct({ method: "conversation.create", cwd: sent, provider: "codex" });
    expect([short(b), b.body.cwd], sent).toEqual(["200", w.p("progetti", "app")]);
  }
  // A link elsewhere that leads to a chat's folder is not that folder (second look): refused, as anything outside.
  expect(short(await door(chatFrom(w.p("alias-di-app"))))).toBe("403 outside");
  // A subfolder in another spelling: the places' rule, its real path.
  const c = await door(chatFrom(w.p("progetti", "app", "src", "..", "src") + "//"));
  expect([short(c), c.body.cwd]).toEqual(["200", w.p("progetti", "app", "src")]);
  // A link inside the project to a folder that is no chat's: refused, in both forms.
  await rm(w.p("progetti", "app", "alias"));
  mkdirSync(w.p("progetti", "app", "altra"));
  symlinkSync(w.p("progetti", "app", "altra"), w.p("progetti", "app", "alias"));
  expect(short(await door(chatFrom(w.p("progetti", "app", "alias"))))).toBe("403 link");
  expect(short(await direct({ method: "conversation.create", cwd: w.p("progetti", "app", "alias"), provider: "codex" }))).toBe("403 link");
});

it("N1: another letter case or normalisation below a root: the Library and the reserved places decided on folded names before anything is looked at; one answer whether the folder is there", async () => {
  const w = await world();
  mkdirSync(join(w.data, "connect", "identity"), { recursive: true });
  mkdirSync(w.p("Lavoro", "clienti"), { recursive: true });
  // (a) The home added as a root.
  {
    const { door, short } = await engineIn(w, { cadrega: null, added: [admitAddedRoot(w.home, w.reserved, w.home)] });
    for (const rel of ["Library/Mail/V10", "LIBRARY/Mail/V10", "LIBRARY/Mail/V99", "library/mail", "LiBrArY"])
      expect(short(await door({ method: "folders.list", path: w.p(...rel.split("/")) })), rel).toBe("403 reserved");
    expect(short(await door({ method: "folders.create", parent: w.home, name: "LIBRARY" }))).toBe("403 reserved");
    // A listable folder in another case: «link» at that name, nothing beyond it looked at.
    for (const rel of ["LAVORO", "LAVORO/clienti", "LAVORO/manca", "Lavoro/CLIENTI"])
      expect(short(await door({ method: "folders.list", path: w.p(...rel.split("/")) })), rel).toBe("403 link");
    expect(short(await door({ method: "folders.list", path: w.p("Lavoro", "manca") }))).toBe("403 missing");
  }
  // (b) An added folder that holds Cadrega's data (allowed: it may hold a reserved place).
  {
    const { door, short } = await engineIn(w, { cadrega: null, added: [admitAddedRoot(w.p("Library", "Application Support"), w.reserved, w.home)] });
    for (const rel of ["Cadrega/connect/identity", "CADREGA/connect/identity", "CADREGA/connect/nope", "cadrega", "CADREGA/CONNECT"])
      expect(short(await door({ method: "folders.list", path: w.p("Library", "Application Support", ...rel.split("/")) })), rel).toBe("403 reserved");
    expect(short(await door({ method: "folders.create", parent: w.p("Library", "Application Support"), name: "CADREGA" }))).toBe("403 reserved");
  }
  // (c) No folder added: one of the mini's own chats works at the home; reads and a chat from afar.
  {
    const { door, short, chatFrom } = await engineIn(w, { cadrega: null, added: [] }, { projects: [w.p("progetti", "app"), w.home] });
    const branches = await Promise.all(["V10", "V99"].map((v) => door({ method: "git.branches", cwd: w.p("LIBRARY", "Mail", v) })));
    expect(branches[0]!.status).toBe(400);
    expect(branches[0]).toEqual(branches[1]);
    for (const v of ["V10", "V99"]) expect(short(await door(chatFrom(w.p("LIBRARY", "Mail", v)))), v).toBe("403 reserved");
  }
});

it("N2: the name rule refuses by Unicode property (Default_Ignorable_Code_Point, Cc, Cf, Zl, Zp), and a name that shows nothing; a refused name makes nothing", async () => {
  const refused = (name: string) => {
    try {
      checkFolderName(name);
      return "accepted";
    } catch (e: any) {
      return e.code;
    }
  };
  for (const name of ["a\u{E0100}b", "a\u{E0041}b", "a\u034fb", "a\u180bb", "a\u2028b", "a\u2029b", "\u2800", "\u2800\u2800", "a\u3164b", "a\u200bb", "\u0301", "\u3000", "a\u{1D173}b", "a\ufe0fb"])
    expect(refused(name), JSON.stringify(name)).toBe("name");
  for (const name of ["a\u2800b", "Caffe\u0301", "\u00e9t\u00e9", "emoji \u{1F680}", "\u65e5\u672c"]) expect(refused(name), JSON.stringify(name)).toBe("accepted");
  const w = await world();
  mkdirSync(w.p("Lavoro", "clienti"), { recursive: true });
  const { door, short } = await engineIn(w, { cadrega: null, added: [admitAddedRoot(w.p("Lavoro"), w.reserved, w.home)] });
  const made = await door({ method: "folders.create", parent: w.p("Lavoro"), name: "clienti\u{E0100}" });
  expect([short(made), made.body.error]).toEqual(["403 name", folderNameWords()]);
  expect(readdirSync(w.p("Lavoro"))).toEqual(["clienti"]);
});

it("a chat's folder later replaced on the mini by a link is never followed from afar: not the link's target, not the link itself, the same answer as a folder never there", async () => {
  const w = await world();
  const icloud = w.p("Library", "Mobile Documents", "proj");
  const ordinary = w.p("Documents", "lavori");
  mkdirSync(icloud, { recursive: true });
  const { door, direct, short, chatFrom } = await engineIn(w, { cadrega: null, added: [] }, { projects: [w.p("progetti", "app"), icloud, ordinary] });
  expect(short(await door(chatFrom(ordinary)))).toBe("200");
  // Turned into links to ~/.ssh by something on the mini.
  for (const folder of [icloud, ordinary]) {
    await rm(folder, { recursive: true });
    symlinkSync(w.p(".ssh"), folder);
  }
  const never = await direct({ method: "git.branches", cwd: w.p(".config", "mai") });
  for (const cwd of [w.p(".ssh"), icloud, ordinary]) {
    const read = await direct({ method: "git.branches", cwd });
    expect(read.status, cwd).toBe(400);
    expect(short(await door(chatFrom(cwd))), cwd).toMatch(/^403 (outside|hidden|reserved|link)$/);
  }
  expect(await direct({ method: "git.branches", cwd: w.p(".ssh") })).toEqual(never);
  expect(short(await door({ method: "folders.list", path: ordinary }))).toMatch(/^403 (outside|link)$/);
});

it("a chat's folder inside a reserved place is refused from afar even exactly; one of the workspaces the core makes there is not", async () => {
  const w = await world();
  const { door, short, chatFrom } = await engineIn(w, { cadrega: null, added: [] }, { projects: [w.p("progetti", "app"), join(w.data, "connect"), join(w.data, "chats")] });
  expect(short(await door(chatFrom(join(w.data, "connect"))))).toBe("403 reserved");
  expect(short(await door(chatFrom(join(w.data, "chats"))))).toBe("200");
});

it("a new folder's own path is checked before it is made: a reserved place that does not exist yet is not creatable", async () => {
  const w = await world();
  mkdirSync(w.p("Lavoro"), { recursive: true });
  const reserved: ReservedFolder[] = [...w.reserved, { path: w.p("Lavoro", "casa-del-provider") }];
  const db = new Database(join(w.home, "riservata.sqlite"));
  const storage = new Proxy({}, { get: (_, m) => (typeof (db as any)[m] === "function" ? async (...a: unknown[]) => (db as any)[m](...a) : undefined) }) as AsyncPersistence;
  const engine = new Engine(storage, {}, {
    defaultCwd: w.p("progetti", "app"),
    remoteReserved: reserved,
    remoteFolders: async () => ({ cadrega: null, added: [admitAddedRoot(w.p("Lavoro"), reserved, w.home)], name: "Mac mini" }),
    home: w.home,
    history: () => ({ instruction: "", env: {}, revoke() {} }),
  });
  await engine.init();
  cleanup.push(async () => {
    await engine.close();
    db.close();
  });
  const refused = await engine.request({ method: "folders.create", parent: w.p("Lavoro"), name: "casa-del-provider" }, undefined, undefined, undefined, "user", "remote").then(
    () => "admitted",
    (e: { code?: string }) => e.code,
  );
  expect(refused).toBe("reserved");
  expect(existsSync(w.p("Lavoro", "casa-del-provider"))).toBe(false);
});

it("the name rule for folders.create, said in its words: no separator or colon, no control, invisible or text-turning character, no dot or space at either end", () => {
  const refused = (name: string) => {
    try {
      checkFolderName(name);
      return "accepted";
    } catch (e: any) {
      return e.code;
    }
  };
  for (const name of [
    "a/b", "a\\b", "a:b", "a\nb", "a\u0000b", "a\u007fb", "a\u0085b",
    "​nascosto", "a‌b", "a‍b", "a⁠b", "﻿a", "a­b",
    "‮gnp.txt", "a⁦b⁩", "a‎b", "a‏b", "a؜b",
    ".nascosta", "fine.", " inizio", "fine ", " nbsp", ".", "..", "", "é".repeat(128),
  ])
    expect(refused(name), JSON.stringify(name)).toBe("name");
  for (const name of ["Cliente 2026", "progetto-è", "a.b", "x".repeat(255), "日本語", "emoji 🚀", "Ünïcödé"]) expect(refused(name), name).toBe("accepted");
  expect(folderNameWords()).toMatch(/«:»/);
});

it("holds: case and normalisation in a path, the replay of a launchId after its folder moved", async () => {
  const w = await world();
  mkdirSync(w.p("Lavoro", "clienti"), { recursive: true });
  const nfd = "Caffé";
  mkdirSync(w.p("Lavoro", nfd));
  const { door, short, chatFrom } = await engineIn(w, { cadrega: null, added: [admitAddedRoot(w.home, w.reserved, w.home)] });
  // Another case or another normalisation than the disk's: not the folder named.
  expect(short(await door({ method: "folders.list", path: w.p("lavoro") }))).toBe("403 link");
  // The home's Library in another case: refused as the Library, before anything is looked at (N1).
  expect(short(await door({ method: "folders.list", path: w.p("LIBRARY", "Preferences") }))).toBe("403 reserved");
  expect(short(await door({ method: "folders.list", path: w.p("Lavoro", nfd.normalize("NFC")) }))).toBe("403 link");
  expect(short(await door({ method: "folders.list", path: w.p("Lavoro", nfd) }))).toBe("200");
  expect(short(await door({ method: "folders.create", parent: w.p("Lavoro"), name: "CLIENTI" }))).toBe("403 exists");
  // Wire 4: the same launchId again after its folder moved away: the chat it made, nothing new; another cwd: a conflict.
  mkdirSync(w.p("Lavoro", "per-chat"));
  const launch = chatFrom(w.p("Lavoro", "per-chat"));
  const first = await door(launch);
  renameSync(w.p("Lavoro", "per-chat"), w.p("Lavoro", "per-chat-spostata"));
  const replay = await door(launch);
  expect([short(first), short(replay), replay.body.id]).toEqual(["200", "200", first.body.id]);
  expect((await door({ ...launch, cwd: w.p("Lavoro", "per-chat-spostata") })).status).toBe(400);
});
