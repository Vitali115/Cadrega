/**
 * Delivery 2: a Computer's folders for a paired Computer (folder-rule.ts `admitRemotePlace`;
 * `folders.roots`, `folders.list`, `folders.create`, and `conversation.create` from afar), decided
 * on the Computer at each use. Every refusal with its reason (outside, reserved, a link, hidden, a
 * replaced root, a name that exists), «never ~/Library» both ways, the «Cadrega projects» folder
 * named before it exists and made only by a creation, never by a read. A synthetic home in a
 * temporary folder; no real folder of the person is read.
 */
import { lstatSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm, rmdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { foldersListAnswerSchema, foldersRootsAnswerSchema, type Conversation } from "@cadrega/contracts";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { Engine } from "./engine";
import { projectsPlace } from "./chat-workspace";
import { admitAddedRoot, admitRemotePlace, cadregaProjectsRoot, FolderRefused, type AddedRoot, type ReservedFolder } from "./folder-rule";
import { serveConnectOnLink } from "./connect-host";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

/** A synthetic home: data (reserved), a provider's home (reserved), a project with subfolders, a parent to add, the Library. */
async function world() {
  const home = await mkdtemp(join(realpathSync(tmpdir()), "remote-folders-"));
  cleanup.push(() => rm(home, { recursive: true, force: true }));
  const data = join(home, "Library", "Application Support", "Cadrega");
  const p = (...parts: string[]) => join(home, ...parts);
  for (const dir of [
    join(data, "connect"), join(data, "chats"), p(".cadrega", "codex-accounts"),
    p("progetti", "app", "src"), p("progetti", "app", ".git"), p("progetti", "app", "node_modules"),
    p("Lavoro", "clienti", "acme"), p("Lavoro", ".nascosta"), p("Library", "Preferences"), p("Altrove", "segreto"),
  ]) await mkdir(dir, { recursive: true });
  await writeFile(p("Lavoro", "nota.txt"), "un file");
  await symlink(p("Altrove"), p("Lavoro", "scorciatoia"));
  const reserved: ReservedFolder[] = [{ path: data, except: [join(data, "chats")] }, { path: join(data, "connect") }, { path: p(".cadrega", "codex-accounts") }];
  return { home, data, p, reserved };
}

async function engineIn(w: Awaited<ReturnType<typeof world>>, extra: { cadrega: string | null; added: AddedRoot[] }, defaultCwd = w.p("progetti", "app")) {
  const db = new Database(join(w.home, "test.sqlite"));
  // Every method the database has, asynchronous as the client's.
  const storage = new Proxy({}, { get: (_, m) => (typeof (db as any)[m] === "function" ? async (...a: unknown[]) => (db as any)[m](...a) : undefined) }) as AsyncPersistence;
  const engine = new Engine(storage, {}, {
    defaultCwd,
    chatsRoot: join(w.data, "chats"),
    remoteReserved: w.reserved,
    remoteFolders: async () => ({ ...extra, name: "Mac mini" }),
    home: w.home,
    history: () => ({ instruction: "", env: {}, revoke() {} }),
  });
  await engine.init();
  cleanup.push(async () => {
    await engine.close();
    db.close();
  });
  await engine.request({ method: "conversation.create", provider: "codex", cwd: w.p("progetti", "app"), title: "App" });
  const remote = (command: unknown) => engine.request(command, undefined, undefined, undefined, "user", "remote");
  const refusal = (p: Promise<unknown>) => p.then(() => "admitted", (e: { name?: string; code?: string }) => (e?.name === "FolderRefusal" ? e.code : `other: ${String(e)}`));
  return { engine, remote, refusal };
}

it("lists the roots: the projects, the «Cadrega projects» folder named before it exists, the parents added and still the same", async () => {
  const w = await world();
  const lavoro = admitAddedRoot(w.p("Lavoro"), w.reserved);
  const { remote } = await engineIn(w, { cadrega: w.p("Cadrega Progetti"), added: [lavoro, { path: w.p("Altrove"), dev: 1, ino: 1 }] });
  const roots = foldersRootsAnswerSchema.parse(await remote({ method: "folders.roots" }));
  expect(roots.roots).toEqual([
    { path: w.p("progetti", "app"), name: "app", kind: "project" },
    { path: w.p("Cadrega Progetti"), name: "Cadrega Progetti", kind: "cadrega", made: false },
    { path: w.p("Lavoro"), name: "Lavoro", kind: "added" },
  ]);
  expect(roots.addedOn).toBe("Su Mac mini: Impostazioni › Computer › Cartelle per gli altri computer");
  // A read made nothing.
  expect(() => lstatSync(w.p("Cadrega Progetti"))).toThrow();
});

it("lists one folder's subfolders: names only, sorted, never a file, a link, a hidden or reserved folder; its parent inside the root", async () => {
  const w = await world();
  const { remote } = await engineIn(w, { cadrega: null, added: [admitAddedRoot(w.p("Lavoro"), w.reserved), admitAddedRoot(w.home, w.reserved)] });
  const lavoro = foldersListAnswerSchema.parse(await remote({ method: "folders.list", path: w.p("Lavoro") }));
  expect(lavoro).toEqual({ path: w.p("Lavoro"), root: w.p("Lavoro"), parent: null, folders: ["clienti"], cut: false });
  const deeper = foldersListAnswerSchema.parse(await remote({ method: "folders.list", path: w.p("Lavoro", "clienti") }));
  expect([deeper.parent, deeper.folders]).toEqual([w.p("Lavoro"), ["acme"]]);
  // The home added as a root: never its Library, its hidden folders or Cadrega's data below.
  const top = foldersListAnswerSchema.parse(await remote({ method: "folders.list", path: w.home }));
  expect(top.folders).toEqual(["Altrove", "Lavoro", "progetti"]);
  const app = foldersListAnswerSchema.parse(await remote({ method: "folders.list", path: w.p("progetti", "app") }));
  expect(app.folders).toEqual(["node_modules", "src"]);
});

it("refuses with its reason and does nothing: outside, reserved, a link, hidden, the Library from above, a replaced root", async () => {
  const w = await world();
  const lavoro = admitAddedRoot(w.p("Lavoro"), w.reserved);
  const added = admitAddedRoot(w.home, w.reserved);
  const { remote, refusal } = await engineIn(w, { cadrega: null, added: [lavoro, { path: w.p("Altrove"), dev: lavoro.dev, ino: lavoro.ino + 1 }] });
  const list = (path: string) => refusal(remote({ method: "folders.list", path }));
  expect(await list("/")).toBe("outside");
  expect(await list(w.p("Altrove", "segreto"))).toBe("replaced");
  expect(await list(w.p("Lavoro", "scorciatoia"))).toBe("link");
  expect(await list(w.p("Lavoro", ".nascosta"))).toBe("hidden");
  expect(await list(w.p("Lavoro", "nota.txt"))).toBe("missing");
  expect(await list(w.p("Lavoro", "manca"))).toBe("missing");
  expect(await list(w.p("Lavoro", ".."))).toBe("outside");
  expect(await list(w.p("Lavoro", "..", "Altrove"))).toBe("replaced");
  // With the home added: the Library is not descended into, and the reserved places stay refused under it.
  const { remote: r2, refusal: f2 } = await engineIn(w, { cadrega: null, added: [added] });
  expect(await f2(r2({ method: "folders.list", path: w.p("Library", "Preferences") }))).toBe("reserved");
  expect(await f2(r2({ method: "folders.list", path: w.data }))).toBe("reserved");
  expect(await f2(r2({ method: "folders.list", path: join(w.data, "connect") }))).toBe("reserved");
  expect(await f2(r2({ method: "folders.list", path: w.p(".cadrega", "codex-accounts") }))).toBe("hidden");
});

it("a root that IS under ~/Library is listed and created in like any other; the reserved data beside it stays refused", async () => {
  const w = await world();
  const collaudo = w.p("Library", "Application Support", "Cadrega Collaudo");
  await mkdir(join(collaudo, "workspace"), { recursive: true });
  await mkdir(join(collaudo, "data", "chats"), { recursive: true });
  // The Collaudo's layout (installation.rs `collaudo_layout`): its chats inside its data, so its
  // «Cadrega projects» folder in its own root, beside its workspace (also for an older one whose
  // workspace is data/workspace): from its layout alone.
  const layout = { chatsRoot: join(collaudo, "data", "chats"), dataDir: join(collaudo, "data") };
  const place = projectsPlace(layout);
  expect(place).toEqual({ path: join(collaudo, "progetti"), within: collaudo });
  const cadrega = place.path!;
  const places = { projects: [], cadrega, added: [], reserved: [{ path: join(collaudo, "data") }], home: w.home };
  // Named, not made: a read refuses it as missing; the first creation into it makes it.
  expect(() => admitRemotePlace(cadrega, "list", places)).toThrow(/non c'è/);
  expect(admitRemotePlace(cadrega, "create", places)).toMatchObject({ unmade: true });
  await mkdir(cadrega);
  expect(admitRemotePlace(cadrega, "list", places)).toMatchObject({ path: cadrega, kind: "cadrega" });
  expect(() => admitRemotePlace(join(collaudo, "data", "chats"), "list", places)).toThrow();
  // A destination chosen in the Collaudo's Settings counts only inside its root.
  const id = lstatSync(w.p("Lavoro"));
  const collaudoReserved = [{ path: join(collaudo, "data") }];
  expect(cadregaProjectsRoot({ destination: w.p("Lavoro"), destinationId: { dev: id.dev, ino: id.ino } }, place, collaudoReserved)).toBe(cadrega);
  await mkdir(join(collaudo, "scelta"));
  const inside = lstatSync(join(collaudo, "scelta"));
  expect(cadregaProjectsRoot({ destination: join(collaudo, "scelta"), destinationId: { dev: inside.dev, ino: inside.ino } }, place, collaudoReserved)).toBe(join(collaudo, "scelta"));
  // A scene (prova-check.mjs `installation`): its chats in its own folder, so the place beside them, in that folder.
  const scene = w.p("scena");
  expect(projectsPlace({ chatsRoot: join(scene, "chats"), dataDir: join(scene, "data") })).toEqual({ path: join(scene, "chats Progetti"), within: null });
  // The app's and a repository's installation: beside the chats' folder in Documents; never inside the data.
  expect(projectsPlace({ chatsRoot: w.p("Documents", "Cadrega Chat"), dataDir: w.data }).path).toBe(w.p("Documents", "Cadrega Progetti"));
  expect(projectsPlace({ chatsRoot: w.p("Documents", "Cadrega 3"), dataDir: w.data }).path).toBe(w.p("Documents", "Cadrega 3 Progetti"));
  // Outside a contained installation a chosen destination wins while it is that directory; replaced, the layout's place again.
  const open = { path: w.p("Documents", "Cadrega Progetti"), within: null };
  expect(cadregaProjectsRoot({ destination: w.p("Lavoro"), destinationId: { dev: id.dev, ino: id.ino } }, open, w.reserved)).toBe(w.p("Lavoro"));
  expect(cadregaProjectsRoot({ destination: w.p("Lavoro"), destinationId: { dev: id.dev, ino: id.ino + 1 } }, open, w.reserved)).toBe(open.path);
});

it("creates ONE folder in an allowed place: a checked name, never over what exists; the «Cadrega projects» folder made by the first; then a chat is born there from afar", async () => {
  const w = await world();
  const cadrega = w.p("Cadrega Progetti");
  const { remote, refusal, engine } = await engineIn(w, { cadrega, added: [admitAddedRoot(w.p("Lavoro"), w.reserved)] });
  const create = (parent: string, name: string) => remote({ method: "folders.create", parent, name });
  expect(await create(cadrega, "nuovo")).toEqual({ path: join(cadrega, "nuovo") });
  expect(lstatSync(join(cadrega, "nuovo")).isDirectory()).toBe(true);
  expect(await refusal(create(cadrega, "nuovo"))).toBe("exists");
  for (const name of ["a/b", "..", ".", ".nascosta", " spazi ", "a\u0000b", "é".repeat(130)]) expect(await refusal(create(cadrega, name)), name).toBe("name");
  // Longer than any name can be: the command's own field check refuses it before the rule.
  expect(await refusal(create(cadrega, "x".repeat(256)))).toMatch(/^other: .*too_big/s);
  expect(await refusal(create(w.p("Lavoro", "scorciatoia"), "dentro"))).toBe("link");
  expect(await refusal(create(w.data, "dentro"))).toBe("reserved");
  expect(await refusal(create("/", "radice"))).toBe("outside");
  // A parent gone at the moment of making: said, nothing made.
  await mkdir(w.p("Lavoro", "temporanea"));
  await rmdir(w.p("Lavoro", "temporanea"));
  expect(await refusal(create(w.p("Lavoro", "temporanea"), "x"))).toBe("missing");
  // A chat from afar in the new folder, and in a folder under an added root no chat uses: born there.
  const launch = (cwd: string) => remote({ method: "conversation.create", launchId: crypto.randomUUID(), cwd, provider: "codex", selection: { provider: "codex", model: "m", effort: "high", fast: false } });
  expect(((await launch(join(cadrega, "nuovo"))) as Conversation).cwd).toBe(join(cadrega, "nuovo"));
  expect(((await launch(w.p("Lavoro", "clienti", "acme"))) as Conversation).cwd).toBe(w.p("Lavoro", "clienti", "acme"));
  // Outside every place, or in a hidden folder of one: refused with this Computer's words.
  expect(await refusal(launch(w.p("Altrove")))).toBe("outside");
  expect(await refusal(launch(w.p("Lavoro", ".nascosta")))).toBe("hidden");
  // A project's hidden subfolder: refused from afar (A1 of the aimed reading), like any hidden folder.
  expect(await refusal(launch(w.p("progetti", "app", ".git")))).toBe("hidden");
  void engine;
});

it("publishes `folders: 1` and the default folder only where the rule admits it from afar", async () => {
  const w = await world();
  const { engine } = await engineIn(w, { cadrega: null, added: [] });
  engine.refreshIdentities();
  const deadline = Date.now() + 3000;
  while (engine.projectsNow().projects.defaultCwd === null && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
  expect(engine.projectsNow().projects).toMatchObject({ defaultCwd: w.p("progetti", "app"), folders: 1 });
});

it("the owner adds or removes a folder on this Mac's page: the default folder from afar is checked again at once, not at the next refresh", async () => {
  const w = await world();
  const added: AddedRoot[] = [];
  const { engine } = await engineIn(w, { cadrega: null, added }, w.p("Lavoro", "clienti"));
  await engine.placesChanged();
  expect(engine.projectsNow().projects.defaultCwd).toBeNull();
  added.push(admitAddedRoot(w.p("Lavoro"), w.reserved));
  await engine.placesChanged();
  expect(engine.projectsNow().projects.defaultCwd).toBe(w.p("Lavoro", "clienti"));
  added.pop();
  await engine.placesChanged();
  expect(engine.projectsNow().projects.defaultCwd).toBeNull();
});

it("over the desktop link: the «Cadrega projects» folder as the core decides it, and the owner's change read again before the answer", async () => {
  const posted: Record<string, unknown>[] = [];
  let hear: (message: unknown) => void = () => {};
  const link = { post: (m: Record<string, unknown>) => void posted.push(m), onMessage: (l: (m: unknown) => void) => void (hear = l) };
  const host = { onState: () => () => {}, onScreen: () => () => {} };
  const order: string[] = [];
  serveConnectOnLink(link as never, host as never, {
    cadrega: async () => (order.push("cadrega"), { path: "/Collaudo/progetti", made: false }),
    changed: async () => void order.push("changed"),
  });
  hear({ type: "connect.places.get", id: "a" });
  hear({ type: "connect.places", id: "b" });
  await new Promise((r) => setTimeout(r, 10));
  expect(posted).toEqual([
    { type: "connect.places", id: "a", cadrega: { path: "/Collaudo/progetti", made: false } },
    { type: "connect.places", id: "b", cadrega: { path: "/Collaudo/progetti", made: false } },
  ]);
  expect(order).toEqual(["cadrega", "changed", "cadrega"]);
  // A core with no places to say answers null, never silence.
  const bare: Record<string, unknown>[] = [];
  let hearBare: (message: unknown) => void = () => {};
  serveConnectOnLink({ post: (m: Record<string, unknown>) => void bare.push(m), onMessage: (l: (m: unknown) => void) => void (hearBare = l) } as never, host as never);
  hearBare({ type: "connect.places", id: "c" });
  await new Promise((r) => setTimeout(r, 10));
  expect(bare).toEqual([{ type: "connect.places", id: "c", cadrega: null }]);
});

it("an added folder: no hidden folder in its path, never the disk's root nor a folder holding the home folder; the home itself may be added", async () => {
  const w = await world();
  await mkdir(w.p("Lavoro", ".config", "app"), { recursive: true });
  const refused = (path: string, home = w.home) => {
    try {
      admitAddedRoot(path, w.reserved, home);
      return "admitted";
    } catch (error) {
      return error instanceof FolderRefused ? error.message : String(error);
    }
  };
  expect(refused(w.p("Lavoro", ".config", "app"))).toMatch(/nascosta/);
  expect(refused("/")).toMatch(/disco intero/);
  expect(refused(w.p(".."), w.home)).toMatch(/disco intero|cartella Inizio/);
  expect(refused(w.home)).toBe("admitted");
  expect(refused(w.p("Lavoro"))).toBe("admitted");
  expect(refused(w.data)).toMatch(/dati di Cadrega/);
  // A root under ~/Library is the owner's choice.
  expect(refused(w.p("Library", "Preferences"))).toBe("admitted");
});
