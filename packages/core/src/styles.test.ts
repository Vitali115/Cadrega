import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyStylePatch,
  BOT_LIGHT,
  CERTIFIED_STYLES,
  EVERY_STYLE_VAR,
  certifiedStyle,
  contrastRatio,
  flatStyle,
  resolveStyle,
  stylePreviewVars,
  styleDifferences,
  styleDocSchema,
  stylePatchSchema,
  styleSheet,
  styleWarnings,
  STYLE_TOOL_NAMES,
  type StylePush,
} from "@cadrega/contracts";
import { StyleStore } from "./styles";
import { STYLE_TOOL_DEFINITIONS, runStyleTool } from "./style-tools";

const person = { kind: "person" } as const;
const agent = { kind: "agent", conversationId: "c1" } as const;
const fume = () => certifiedStyle("fume")!;

describe("what a style draws", () => {
  it("every certified style is valid", () => {
    for (const doc of CERTIFIED_STYLES) expect(styleDocSchema.parse(doc)).toEqual(doc);
  });
  it("Flat defines nothing: the stylesheets keep their own values", () => {
    expect(resolveStyle(flatStyle(), "dark")).toEqual({});
    expect(resolveStyle(flatStyle(), "light")).toEqual({});
    expect(styleSheet(flatStyle())).toBe("");
  });
  it("Fumé draws the sheet it was designed with", () => {
    const vars = resolveStyle(fume(), "dark");
    expect(vars["--s-panel-bg"]).toBe(
      "linear-gradient(180deg,#222222 0%,#1d1d1d 55%,#1a1a1a 100%) padding-box,linear-gradient(180deg,#3d3d3d 0%,#2d2d2d 40%,#252525 100%) border-box",
    );
    expect(vars["--s-panel-border"]).toBe("1px solid transparent");
    expect(vars["--s-composer-shadow"]).toBe("inset 0 1px 0 rgba(255,255,255,0.03),0 12px 30px -16px rgba(0,0,0,0.8),0 2px 6px -3px rgba(0,0,0,0.53)");
    expect(vars["--s-field-shadow"]).toBe("inset 0 1px 2px rgba(0,0,0,0.53),inset 0 -1px 0 rgba(255,255,255,0.027)");
    expect(vars["--s-run"]).toBe("joined");
    expect(vars["--s-views"]).toBe("titles");
    // The light's usual values are the stylesheet's own, and on or off is not in the sheet.
    expect([vars["--s-bot-light"], vars["--s-bot-blur"], vars["--s-bot-colour"]]).toEqual([undefined, undefined, undefined]);
    // What did not change in the sheet's solid colour keeps the tokens other sheets read.
    expect(vars["--tool-fill"]).toBeUndefined();
    expect(vars["--tool-edge"]).toBe("#2d2d2d");
  });
  it("a style from before the Bots' light and the new shapes still reads, with them off", () => {
    const { botLight: _light, ...old } = fume(),
      parsed = styleDocSchema.parse({ ...old, shapes: { run: "joined", corners: "round" } });
    expect(parsed.botLight).toEqual(BOT_LIGHT);
    expect(parsed.shapes).toEqual({ run: "joined", corners: "round", selection: "fill", views: "pill" });
    expect(resolveStyle(parsed, "dark")["--s-bot-light"]).toBeUndefined();
  });
  it("a part of a shape or of the light leaves the rest alone", () => {
    const patch = stylePatchSchema.parse({ shapes: { views: "titles" }, botLight: { blur: 44 } });
    expect(patch).toEqual({ shapes: { views: "titles" }, botLight: { blur: 44 } });
    const next = applyStylePatch(fume(), patch);
    expect(next.shapes).toEqual({ ...fume().shapes, views: "titles" });
    expect(next.botLight).toEqual({ ...fume().botLight, blur: 44 });
  });
  it("a veil is Flat's chosen row, whatever the materials", () => {
    for (const mode of ["dark", "light"] as const) {
      const veiled = resolveStyle(fume(), mode);
      expect(Object.keys(veiled).filter((k) => k.startsWith("--s-selected") || k === "--s-selection")).toEqual([]);
      const filled = resolveStyle(applyStylePatch(fume(), { shapes: { selection: "fill" } }), mode);
      expect(filled["--s-selected-bg"]).toBeDefined();
      expect(resolveStyle(applyStylePatch(fume(), { shapes: { selection: "line" } }), mode)["--s-selection"]).toBe("line");
    }
  });
  it("shapes and the light are the same in the light theme", () => {
    const [dark, light] = styleSheet(applyStylePatch(fume(), { shapes: { selection: "line" }, botLight: { light: 0.3, blur: 44 } })).split("\n") as [string, string];
    expect(light).toContain("--s-selection:line");
    for (const sheet of [dark, light]) {
      expect(sheet).toContain("--s-bot-light:0.3");
      expect(sheet).toContain("--s-bot-blur:44px");
      expect(sheet).not.toContain("--s-bot-colour");
    }
  });
  it("a change to a material reaches every family made of it, and only those", () => {
    const body = { ...flatStyle(), materials: { ...flatStyle().materials, sheet: { ...flatStyle().materials.sheet, fill: { top: "#ff00ff" } } } };
    const vars = resolveStyle(body, "dark");
    for (const family of ["panel", "chip", "card", "tab"]) expect(vars[`--s-${family}-bg`]).toBe("#ff00ff");
    expect(vars["--s-field-bg"]).toBeUndefined();
    expect(vars["--s-primary-bg"]).toBeUndefined();
    expect(vars["--tool-fill"]).toBe("#ff00ff");
  });
  it("an exception leaves its family, and only it", () => {
    const body = { ...flatStyle(), exceptions: { composer: { fill: { top: "#00ff00" } } } };
    const vars = resolveStyle(body, "dark");
    expect(vars["--s-composer-bg"]).toBe("#00ff00");
    expect(vars["--s-panel-bg"]).toBeUndefined();
  });
  it("a property one mode sets is set in the other, so dark values never leak into light", () => {
    const sheet = styleSheet(fume()),
      [dark, light] = sheet.split("\n") as [string, string];
    const names = (block: string) => [...block.matchAll(/(--[a-z-]+):/g)].map((m) => m[1]!);
    for (const name of names(dark)) expect(names(light)).toContain(name);
    expect(light).toContain("#fcfcfc");
  });
  it("a preview clears what the style in use has set", () => {
    const vars = stylePreviewVars(flatStyle(), "dark");
    expect(vars["--s-panel-bg"]).toBe("initial");
    expect(vars["--s-run"]).toBe("initial");
    expect(vars["--tool-fill"]).toBe("#1d1d1d");
    expect(stylePreviewVars(fume(), "dark")["--s-run"]).toBe("joined");
  });
  it("no free CSS: only colours and numbers get through", () => {
    for (const fill of ["red", "url(https://x.y/a.png)", "#123456;}body{display:none", "var(--x)"])
      expect(stylePatchSchema.safeParse({ materials: { sheet: { fill: { top: fill } } } }).success).toBe(false);
    expect(stylePatchSchema.safeParse({ css: ".x{}" }).success).toBe(false);
    expect(stylePatchSchema.safeParse({ materials: { sheet: { fill: { top: "#123456" }, css: "x" } } }).success).toBe(false);
  });
  it("lists the differences, all there is to redo a style", () => {
    const differences = styleDifferences(fume(), flatStyle());
    expect(differences.find((d) => d.level === "material" && d.id === "sheet" && d.field === "fill")?.to).toEqual(fume().materials.sheet.fill);
    expect(differences.find((d) => d.level === "shape" && d.id === "run")).toMatchObject({ from: "separate", to: "joined" });
    expect(differences.find((d) => d.level === "shape" && d.id === "selection")).toMatchObject({ from: "fill", to: "veil" });
    // Fumé's light is the usual one: a difference only where a style has its own.
    expect(differences.some((d) => d.level === "light")).toBe(false);
    const dimmer = styleDifferences(applyStylePatch(fume(), { botLight: { light: 0.3 } }), flatStyle());
    expect(dimmer.filter((d) => d.level === "light")).toEqual([{ level: "light", id: "botLight", field: "light", from: 0.15, to: 0.3 }]);
    expect(differences.filter((d) => d.level === "exception").map((d) => d.id).sort()).toEqual(["code", "composer", "events", "floating", "message", "sidebar", "toolbar", "turn"]);
    expect(styleDifferences(flatStyle(), flatStyle())).toEqual([]);
  });
  it("lists the light theme's own values too", () => {
    const list = styleDifferences(fume(), flatStyle()).filter((d) => d.level === "lightMaterial");
    expect(list.find((d) => d.id === "sheet" && d.field === "fill")?.to).toEqual(fume().light!.sheet!.fill);
  });
  it("an exception changes in part, and a null takes a value away", () => {
    const copy = () => ({ ...fume() });
    const lifted = applyStylePatch(copy(), { exceptions: { turn: { elevation: 3 } } }).exceptions.turn!;
    expect(lifted).toEqual({ ...fume().exceptions.turn, elevation: 3 });
    const plain = applyStylePatch(copy(), { exceptions: { turn: { fill: null, light: { fill: null } } } }).exceptions.turn!;
    expect(plain.fill).toBeUndefined();
    expect(plain.light).toEqual({ edge: fume().exceptions.turn!.light!.edge });
    expect(applyStylePatch(copy(), { exceptions: { composer: { elevation: null } } }).exceptions.composer).toBeUndefined();
    expect(applyStylePatch(copy(), { exceptions: { turn: null } }).exceptions.turn).toBeUndefined();
  });
  it("an exception's light colours stand alone, and mirror the dark ones when it states none", () => {
    const only = { ...flatStyle(), exceptions: { composer: { light: { fill: { top: "#fafafa" } } } } };
    expect(resolveStyle(only, "light")["--s-composer-bg"]).toBe("#fafafa");
    expect(resolveStyle(only, "dark")["--s-composer-bg"]).toBeUndefined();
    const mirrored = { ...flatStyle(), exceptions: { composer: { fill: { top: "#1a1a1a" } } } };
    expect(resolveStyle(mirrored, "light")["--s-composer-bg"]).toBe("#f3f3f3");
  });
  it("no surface says none: stylesheets list these shadows beside others", () => {
    const vars = resolveStyle({ ...fume(), exceptions: { message: { material: "page" } } }, "dark");
    expect(vars["--s-message-shadow"]).toBe("0 0 transparent");
  });
  it("warns about the page and about a component's own colour", () => {
    const pale = { ...flatStyle(), materials: { ...flatStyle().materials, page: { ...flatStyle().materials.page, fill: { top: "#dedede" } } } };
    expect(styleWarnings(pale).some((w) => w.material === "page" && w.mode === "dark")).toBe(true);
    const own = { ...flatStyle(), exceptions: { turn: { fill: { top: "#d8d8d8" } } } };
    expect(styleWarnings(own).find((w) => w.component === "turn" && w.mode === "dark")?.message).toContain("Scheda finale");
  });
  it("warns where text would not read, and the certified styles read", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21);
    for (const doc of CERTIFIED_STYLES) expect(styleWarnings(doc)).toEqual([]);
    const pale = { ...flatStyle(), materials: { ...flatStyle().materials, sheet: { ...flatStyle().materials.sheet, fill: { top: "#d0d0d0" } } } };
    expect(styleWarnings(pale).some((w) => w.material === "sheet" && w.mode === "dark")).toBe(true);
  });
});

describe("the contract with the stylesheets", () => {
  const sheets = async () => {
    const root = join(__dirname, "../../../apps/renderer/src"),
      names = await readdir(root, { recursive: true });
    return Promise.all(
      names.filter((n) => n.endsWith(".css") && !n.includes("generated")).map(async (n) => [n, await readFile(join(root, n), "utf8")] as const),
    );
  };
  it("every token a stylesheet reads is one a style can set", async () => {
    const known = new Set(EVERY_STYLE_VAR);
    for (const [name, text] of await sheets())
      for (const [token] of text.matchAll(/--s-[a-z]+(-[a-z]+)*/g)) expect(known.has(token), `${name}: ${token}`).toBe(true);
  });
  it("every token a stylesheet reads keeps a value of its own: nothing depends on a style being set", async () => {
    for (const [name, text] of await sheets())
      expect([...text.matchAll(/var\(\s*(--s-[a-z-]+)\s*\)/g)].map((m) => m[0]), `${name} reads a token without a fallback`).toEqual([]);
  });
  it("what the resolver sets, a stylesheet can read", () => {
    const known = new Set(EVERY_STYLE_VAR);
    for (const doc of CERTIFIED_STYLES)
      for (const mode of ["dark", "light"] as const)
        for (const key of Object.keys(resolveStyle(doc, mode))) if (key.startsWith("--s-")) expect(known.has(key), key).toBe(true);
  });
});

describe("StyleStore", () => {
  let root: string, store: StyleStore, pushes: StylePush[];
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "styles-"));
    store = new StyleStore(root);
    pushes = [];
    store.listeners.add((push) => void pushes.push(push));
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it("starts on Fumé, with the certified styles listed", async () => {
    const { active, styles } = await store.list();
    expect(active).toBe("fume");
    expect(styles.map((s) => s.id)).toEqual(CERTIFIED_STYLES.map((s) => s.id));
    expect(styles.every((s) => s.kind === "certified")).toBe(true);
  });
  it("the Bots' light starts off on every style, and the choice outlives a restart", async () => {
    expect((await store.list()).botLight).toBe(false);
    await store.activate("fume", person);
    expect((await store.list()).botLight).toBe(false);
    await store.setBotLight(true, person);
    expect(pushes.at(-1)).toMatchObject({ kind: "botLight", id: "fume" });
    await store.activate("flat", person);
    const fresh = new StyleStore(root);
    expect(await fresh.list()).toMatchObject({ active: "flat", botLight: true });
    // It is the person's, not the style's: nothing certified changed for it.
    expect(await fresh.get("fume")).toEqual(certifiedStyle("fume"));
  });
  it("a choice saved before the switch existed reads as off", async () => {
    await writeFile(join(root, "active.json"), JSON.stringify({ id: "fume" }));
    expect(await new StyleStore(root).list()).toMatchObject({ active: "fume", botLight: false });
  });
  it("deleting the style in use leaves the light as it was", async () => {
    const made = await store.create("fume", "Mia", person);
    await store.activate(made.id, person);
    await store.setBotLight(true, person);
    await store.remove(made.id, person);
    expect(await new StyleStore(root).list()).toMatchObject({ active: "flat", botLight: true });
  });
  it("refuses any change to a certified style, by anyone", async () => {
    for (const by of [person, agent]) {
      await expect(store.update("fume", { name: "Mio" }, by)).rejects.toThrow(/certificato/);
      await expect(store.update("flat", { shapes: { corners: "squircle" } }, by)).rejects.toThrow(/certificato/);
      await expect(store.revert("fume", 0, by)).rejects.toThrow(/certificato/);
      await expect(store.remove("fume", by)).rejects.toThrow(/certificato/);
    }
    await expect(store.name("flat", 0, "x")).rejects.toThrow(/certificato/);
    expect(await store.get("fume")).toEqual(fume());
  });
  it("a file on disk cannot pass itself off as a certified style", async () => {
    await writeFile(join(root, "fume.json"), JSON.stringify({ ...fume(), name: "Finto", kind: "custom" }));
    await writeFile(join(root, "falso.json"), JSON.stringify({ ...fume(), id: "falso", kind: "certified" }));
    const fresh = new StyleStore(root);
    expect((await fresh.get("fume"))?.name).toBe("Fumé");
    expect(await fresh.get("falso")).toBeNull();
  });
  it("makes custom styles by copying, without touching the original", async () => {
    const copy = await store.create("fume", "Il mio Fumé", person);
    expect(copy).toMatchObject({ kind: "custom", basedOn: "fume", name: "Il mio Fumé", id: "custom-il-mio-fume", revision: 1 });
    await store.update(copy.id, { materials: { sheet: { fill: { top: "#112233" } } } }, person);
    expect((await store.get(copy.id))?.materials.sheet.fill.top).toBe("#112233");
    expect((await store.get(copy.id))?.materials.sheet.drop).toBe(fume().materials.sheet.drop);
    expect((await store.get("fume"))?.materials.sheet.fill.top).toBe("#222222");
    expect(pushes.map((p) => p.kind)).toEqual(["created", "updated"]);
  });
  it("keeps every version, by who made it, and going back is itself undoable", async () => {
    const copy = await store.create("flat", "Prova", person);
    await store.update(copy.id, { materials: { sheet: { fill: { top: "#111111" } } } }, agent, "Più scuro");
    await store.update(copy.id, { materials: { sheet: { fill: { top: "#222222" } } } }, person, "A mano");
    let history = await store.history(copy.id);
    expect(history.map((v) => v.note)).toEqual(["A mano", "Più scuro", "Copia di «Flat»"]);
    expect(history[1]!.by).toEqual(agent);
    const back = await store.revert(copy.id, history[1]!.revision, person);
    expect(back.materials.sheet.fill.top).toBe("#111111");
    expect(back.revision).toBe(4);
    history = await store.history(copy.id);
    expect(history[0]!.note).toBe("Ripristino della versione 2");
    const again = await store.revert(copy.id, 3, person);
    expect(again.materials.sheet.fill.top).toBe("#222222");
  });
  it("edits of one hand moments apart are one version, a slider is not a hundred", async () => {
    const copy = await store.create("flat", "Prova", person);
    for (const top of ["#111111", "#121212", "#131313"])
      await store.update(copy.id, { materials: { sheet: { fill: { top } } } }, person);
    const history = await store.history(copy.id);
    expect(history.length).toBe(2);
    await store.name(copy.id, history[0]!.revision, "Quello buono");
    await store.update(copy.id, { materials: { sheet: { fill: { top: "#141414" } } } }, person);
    expect((await store.history(copy.id)).map((v) => v.note)).toEqual(["Modifica", "Quello buono", "Copia di «Flat»"]);
  });
  it("survives a restart, with the style in use", async () => {
    const copy = await store.create("fume", "Resta", person);
    await store.activate(copy.id, person);
    const fresh = new StyleStore(root);
    expect((await fresh.list()).active).toBe(copy.id);
    expect((await fresh.active()).name).toBe("Resta");
    expect((await fresh.history(copy.id)).length).toBe(1);
  });
  it("deleting the style in use falls back on Flat", async () => {
    const copy = await store.create("fume", "Via", person);
    await store.activate(copy.id, person);
    await store.remove(copy.id, person);
    expect((await store.list()).active).toBe("flat");
    expect(await store.get(copy.id)).toBeNull();
    await expect(readFile(join(root, `${copy.id}.json`))).rejects.toThrow();
  });
  it("a name can never land on the choice in use or on what ships later", async () => {
    await store.activate("fume", person);
    for (const name of ["Active", "ACTIVE!", " active ", "Flat", "fume"]) {
      const made = await store.create("flat", name, person);
      expect(made.id.startsWith("custom-")).toBe(true);
    }
    const fresh = new StyleStore(root);
    expect((await fresh.list()).active).toBe("fume");
    expect((await fresh.list()).styles.filter((s) => s.kind === "custom").length).toBe(5);
    for (const doc of CERTIFIED_STYLES) expect(doc.id.startsWith("custom-")).toBe(false);
  });
  it("a copy of a file on disk is not a second style, and a new one does not land on a broken one", async () => {
    const made = await store.create("flat", "Mia", person);
    await writeFile(join(root, "copia.json"), await readFile(join(root, `${made.id}.json`), "utf8"));
    await writeFile(join(root, "custom-rotto.json"), "{ non è json");
    const fresh = new StyleStore(root);
    expect((await fresh.list()).styles.filter((s) => s.kind === "custom").map((s) => s.id)).toEqual([made.id]);
    const other = await fresh.create("flat", "Rotto", person);
    expect(other.id).not.toBe("custom-rotto");
    expect(await readFile(join(root, "custom-rotto.json"), "utf8")).toBe("{ non è json");
  });
  it("a folder that cannot be read fails, and the next call tries again", async () => {
    const blocked = join(root, "occupata");
    await writeFile(blocked, "un file, non una cartella");
    const fresh = new StyleStore(blocked);
    await expect(fresh.active()).rejects.toThrow();
    await rm(blocked);
    expect((await fresh.active()).id).toBe("fume");
  });
  it("a broken history shows what is usable and stays beside the new one", async () => {
    const made = await store.create("flat", "Mia", person);
    const file = join(root, "history", `${made.id}.json`);
    const good = JSON.parse(await readFile(file, "utf8"))[0];
    for (const broken of [[null, good], [{}, good], "non è una lista", [{ ...good, doc: { ...good.doc, id: "altro" } }, good]]) {
      await writeFile(file, JSON.stringify(broken));
      const fresh = new StyleStore(root);
      expect((await fresh.history(made.id)).length).toBe(Array.isArray(broken) ? 1 : 0);
      await expect(readFile(`${file}.broken`, "utf8")).resolves.toBe(JSON.stringify(broken));
    }
  });
  it("going back cannot change what a style is", async () => {
    const made = await store.create("flat", "Mia", person);
    const file = join(root, "history", `${made.id}.json`);
    const list = JSON.parse(await readFile(file, "utf8"));
    list.push({ ...list[0], revision: 9, doc: { ...list[0].doc, id: made.id, kind: "certified" } });
    await writeFile(file, JSON.stringify(list));
    const fresh = new StyleStore(root);
    expect(await fresh.revert(made.id, 9, person)).toMatchObject({ id: made.id, kind: "custom" });
  });
  it("keeps the first, the named and the latest versions, not every one for ever", async () => {
    const made = await store.create("flat", "Lunga", person);
    await store.update(made.id, { description: "da tenere" }, person, "Quella buona");
    const named = (await store.history(made.id))[0]!.revision;
    await store.name(made.id, named, "Quella buona");
    for (let i = 0; i < 205; i++) await store.update(made.id, { description: `giro ${i}` }, agent, `Giro ${i}`);
    const history = await store.history(made.id);
    expect(history.length).toBe(200);
    expect(history.at(-1)!.revision).toBe(1);
    expect(history.some((v) => v.revision === named)).toBe(true);
    expect(history[0]!.note).toBe("Giro 204");
  });
  it("what an edit says about itself is its own version", async () => {
    const made = await store.create("flat", "Mia", person);
    await store.update(made.id, { description: "a" }, agent, "Prima");
    await store.update(made.id, { description: "b" }, agent, "Seconda");
    await store.update(made.id, { description: "c" }, agent);
    expect((await store.history(made.id)).map((v) => v.note)).toEqual(["Seconda", "Prima", "Copia di «Flat»"]);
  });
  it("an active.json naming a style that is gone means Flat", async () => {
    await writeFile(join(root, "active.json"), JSON.stringify({ id: "sparito" }));
    expect((await new StyleStore(root).active()).id).toBe("flat");
  });
});

describe("the agents' tools", () => {
  let root: string, store: StyleStore;
  const run = (name: Parameters<typeof runStyleTool>[1], input: unknown) => runStyleTool(store, name, input, { conversationId: "c1" });
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "style-tools-"));
    store = new StyleStore(root);
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it("turns the Bots' light on and off without touching a style", async () => {
    await store.activate("fume", agent);
    expect(await run("style_bot_light", { on: true })).toEqual({ botLight: true });
    expect((await store.list()).botLight).toBe(true);
    expect(await store.get("fume")).toEqual(certifiedStyle("fume"));
    await run("style_bot_light", { on: false });
    expect((await store.list()).botLight).toBe(false);
  });

  it("the contract and the server name the same tools", () => {
    expect(STYLE_TOOL_DEFINITIONS.map((t) => t.name).sort()).toEqual([...STYLE_TOOL_NAMES].sort());
  });
  it("an agent can read a certified style, not write it, and copy it", async () => {
    const read = (await run("style_read", { styleId: "fume" })) as { differences: unknown[]; differsFrom: string; warnings: unknown[] };
    expect(read.differsFrom).toBe("flat");
    expect(read.differences.length).toBeGreaterThan(5);
    expect(read.warnings).toEqual([]);
    await expect(run("style_update", { styleId: "fume", patch: { shapes: { corners: "squircle" } } })).rejects.toThrow(/certificato/);
    const made = (await run("style_create", { from: "fume", name: "Agente" })) as { id: string };
    const updated = (await run("style_update", { styleId: made.id, patch: { shapes: { corners: "squircle" } }, note: "Angoli" })) as { revision: number };
    expect(updated.revision).toBe(2);
    expect((await store.history(made.id))[0]).toMatchObject({ note: "Angoli", by: { kind: "agent", conversationId: "c1" } });
    expect((await run("style_read", { styleId: made.id }) as { differsFrom: string }).differsFrom).toBe("fume");
  });
  it("an agent cannot write CSS or delete, and is told what is wrong", async () => {
    const made = (await run("style_create", { from: "flat", name: "A" })) as { id: string };
    await expect(run("style_update", { styleId: made.id, patch: { materials: { sheet: { fill: { top: "url(x)" } } } } })).rejects.toThrow();
    expect(STYLE_TOOL_NAMES as readonly string[]).not.toContain("style_delete");
  });
  it("warns the agent when its change would not read", async () => {
    const made = (await run("style_create", { from: "flat", name: "Pallido" })) as { id: string };
    const answer = (await run("style_update", { styleId: made.id, patch: { materials: { sheet: { fill: { top: "#d0d0d0" } } } } })) as { warnings: unknown[] };
    expect(answer.warnings.length).toBeGreaterThan(0);
  });
  it("an agent changing one value of an exception keeps the others", async () => {
    const made = (await run("style_create", { from: "fume", name: "Agente" })) as { id: string };
    await run("style_update", { styleId: made.id, patch: { exceptions: { message: { elevation: 2 } } } });
    const message = (await store.get(made.id))!.exceptions.message!;
    expect(message.elevation).toBe(2);
    expect(message.fill).toEqual(fume().exceptions.message!.fill);
    expect(message.light).toEqual(fume().exceptions.message!.light);
  });
});
