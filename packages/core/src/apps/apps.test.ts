import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CERTIFIED_APPS, appStoreSchema, connectionServerName, isAppOrWalletTool, isAppTool, isConnectCard, isWalletTool, visualRef } from "@cadrega/contracts";
import { serveCanvasMcp } from "../canvas-mcp";
import { CanvasStore } from "../canvas";
import { SpazioStore } from "../spazio";
import { StyleStore } from "../styles";
import { certifiedAppCosts } from "./costs";
import { WalletService } from "../wallet/service";
import { runnable } from "../wallet/stdio";
import { nodeRuntimeEnv } from "../../../shared/src/processes";
import { appsRoute } from "./mcp";
import { packagedServer, readPackage } from "./package";
import { appOpening, AppService } from "./service";
import { certifiedAppTools } from "./costs";
import { AppViews, reachedHosts, viewPolicy } from "./views";
import { admitFolder } from "../folder-rule";
/** A folder this Mac's own pages name: admitted as before (folder-rule.ts). */
const own = (path: string) => admitFolder("local", path, "read", [], { known: () => [], workspaces: () => [] });

const cleanup: (() => Promise<unknown> | void)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});
const temp = async () => {
  const directory = await mkdtemp(join(tmpdir(), "apps-"));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  return directory;
};

describe("what agents get from a certified app", () => {
  it("lists real tools, and says which only read", () => {
    const tools = certifiedAppTools();
    const names = Object.values(tools).flat().map((tool) => tool.name);
    expect(new Set(names).size).toBe(names.length);
    expect(tools.visual!.map((tool) => tool.name).sort()).toEqual(["canvas_show", "show_widget"]);
    expect(tools.canvas!.find((tool) => tool.name === "canvas_list")?.readOnly).toBe(true);
    expect(tools.canvas!.find((tool) => tool.name === "canvas_delete")?.readOnly).toBe(false);
    expect(tools.pages!.find((tool) => tool.name === "page_read")?.readOnly).toBe(true);
    expect(tools["pull-requests"]!.find((tool) => tool.name === "list_pull_requests")?.readOnly).toBe(true);
  });
});

describe("which apps are on", () => {
  it("starts with everything on, remembers what was turned off, and only that", async () => {
    const directory = await temp();
    const first = new AppService(directory);
    await first.load();
    expect(first.active().size).toBe(CERTIFIED_APPS.length);
    const pushes: unknown[] = [];
    first.listeners.add((push) => pushes.push(push));
    await first.setEnabled("styles", false);
    expect(pushes).toEqual([{ type: "apps", id: "styles" }]);
    await first.close();
    const second = new AppService(directory);
    await second.load();
    expect(second.enabled("styles")).toBe(false);
    expect(second.enabled("canvas")).toBe(true);
    await second.setEnabled("styles", true);
    await second.close();
    expect(JSON.parse(await readFile(join(directory, "state.json"), "utf8")).certifiedOff).toEqual([]);
  });

  it("a state it cannot read turns on everything, and an id it does not know, or cannot turn off, is ignored", async () => {
    const directory = await temp();
    await writeFile(join(directory, "state.json"), "{broken");
    const broken = new AppService(directory);
    await broken.load();
    expect(broken.active().size).toBe(CERTIFIED_APPS.length);
    await writeFile(join(directory, "state.json"), JSON.stringify({ version: 1, certifiedOff: ["wallet", "nonsense", "canvas"] }));
    const odd = new AppService(directory);
    await odd.load();
    expect(odd.enabled("wallet")).toBe(true);
    expect(odd.enabled("canvas")).toBe(false);
  });

  it("every app that sends agents something says about how much", () => {
    const costs = certifiedAppCosts();
    for (const id of ["canvas", "visual", "pages", "styles", "bots", "pull-requests", "browser"]) expect(costs[id]).toBeGreaterThan(50);
    expect(costs.canvas!).toBeGreaterThan(costs.visual!);
  });
});

describe("the apps that share the canvas server", () => {
  const server = async () => {
    const dir = await temp();
    const mcp = await serveCanvasMcp(new CanvasStore(join(dir, "canvas")), undefined, undefined, new SpazioStore(join(dir, "pages")), new StyleStore(join(dir, "styles")));
    cleanup.push(() => mcp.close());
    return mcp;
  };
  const connect = async (access: { url: string; token: string }) => {
    const client = new Client({ name: "t", version: "1" }, { capabilities: {} });
    await client.connect(new StreamableHTTPClientTransport(new URL(access.url), { requestInit: { headers: { Authorization: `Bearer ${access.token}` } } }));
    cleanup.push(() => client.close());
    return client;
  };
  it("lists only what the session may reach, and refuses the rest whoever asks", async () => {
    const mcp = await server();
    const issued = mcp.issue(undefined, undefined, undefined, { canvas: true, visual: false, pages: true, styles: false });
    cleanup.push(() => issued.revoke());
    const client = await connect(issued.access);
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names).toContain("canvas_list");
    expect(names).toContain("page_list");
    expect(names).not.toContain("show_widget");
    expect(names).not.toContain("canvas_show");
    expect(names.filter((name) => name.startsWith("style_"))).toEqual([]);
    const refused = await client.callTool({ name: "style_list", arguments: {} });
    expect(refused.isError).toBe(true);
    expect((refused.content as { text: string }[])[0]?.text).toMatch(/turned off/);
  });
  it("with no scope, a session reaches everything, as before", async () => {
    const mcp = await server();
    const issued = mcp.issue();
    cleanup.push(() => issued.revoke());
    const names = (await (await connect(issued.access)).listTools()).tools.map((tool) => tool.name);
    for (const name of ["canvas_list", "show_widget", "page_list", "style_list"]) expect(names).toContain(name);
  });
});

describe("a package", () => {
  const AGENT_SCHEMA = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";
  const MCP_SCHEMA = "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json";
  const here = dirname(fileURLToPath(import.meta.url));
  const put = async (root: string, files: Record<string, string>) => {
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), content);
    }
  };
  const sealer = { available: async () => true, seal: async (text: string) => Buffer.from(text).toString("base64"), unseal: async (text: string) => Buffer.from(text, "base64").toString() };
  const standard = (name = "demo-app", extra: Record<string, string> = {}) => ({
    "plugin.json": JSON.stringify({ $schema: AGENT_SCHEMA, name, version: "1.0.0", description: "A demo" }),
    "mcp.json": JSON.stringify({ $schema: MCP_SCHEMA, mcpServers: { main: { type: "stdio", command: process.execPath, args: ["${PLUGIN_ROOT}/server.mjs", "--flag"] } } }),
    "server.mjs": `import("${join(here, "fixtures/package-server.mjs")}");\n`,
    "skills/triage/SKILL.md": "---\nname: triage\ndescription: How to triage an issue\n---\n\nFirst read the issue.\n",
    "skills/triage/references/more.md": "More detail.",
    "skills/broken/SKILL.md": "no frontmatter",
    "com.cadrega/app.json": JSON.stringify({ surfaces: { activity: { title: "Issues", tool: "activity_ok", refreshSeconds: 60 } } }),
    ...extra,
  });
  const setup = async () => {
    const dir = await temp();
    const home = await temp();
    const wallet = await WalletService.open({ directory: join(dir, "wallet"), sealer, open: async () => {}, callbackPort: 0 });
    cleanup.push(() => wallet.close());
    const apps = new AppService(join(dir, "apps"), () => ({}), home);
    await apps.load();
    apps.attachWallet(wallet);
    wallet.appsRoute = appsRoute(apps);
    return { apps, wallet, home };
  };
  const installFrom = async (apps: AppService, path: string) => {
    const preview = await apps.preview({ kind: "folder", path }, own(path));
    return { preview, installed: await apps.install(preview.stagingId) };
  };
  const owner = { conversationId: "c", cwd: "/tmp", bot: false };
  const connect = async (url: string, token: string) => {
    const client = new Client({ name: "t", version: "1" }, { capabilities: {} });
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    cleanup.push(() => client.close());
    return client;
  };

  it("resolves Codex root and data placeholders in server definitions", () => {
    const server = packagedServer({ name: "local", raw: { command: "${CODEX_PLUGIN_ROOT}/bin", args: ["${CODEX_PLUGIN_DATA}/file"], cwd: "${CODEX_PLUGIN_DATA}" } }, "/plugin", "/data");
    expect(server).toMatchObject({ transport: { command: "/plugin/bin", args: ["/data/file"] }, cwd: "/data" });
  });

  it("uses validated Codex interface metadata only for missing Cadrega fields", async () => {
    const source = await temp();
    const manifest = { name: "fixture", interface: { developerName: "Publisher", longDescription: "Long text", category: "Productivity", brandColorDark: "#112233", logo: "./assets/light.svg", logoDark: "./assets/dark.svg", composerIcon: "./assets/light.svg", screenshots: ["./assets/light.svg"] } };
    const file = ".codex-plugin/plugin.json";
    await put(source, { [file]: JSON.stringify(manifest), "assets/light.svg": "<svg/>", "assets/dark.svg": "<svg/>" });
    expect((await readPackage(source)).store).toEqual({ author: "Publisher", description: "Long text", category: "Productivity", brandColorDark: "#112233", icon: "assets/light.svg", iconDark: "assets/dark.svg", composerIcon: "assets/light.svg" });
    const { apps } = await setup();
    const { installed } = await installFrom(apps, source);
    const entry = (await apps.list()).find((app) => app.id === installed.id)!;
    const base = `/app-store/${entry.id}/${entry.current}/assets`;
    expect(entry.store).toMatchObject({ icon: `${base}/light.svg`, iconDark: `${base}/dark.svg`, composerIcon: `${base}/light.svg` });
    await put(source, {
      "com.cadrega/app.json": JSON.stringify({ store: { icon: "assets/dark.svg", description: "about.md", author: "Local", category: "development", brandColorDark: "#223344" } }),
      "about.md": "Local description",
      [file]: JSON.stringify({ ...manifest, interface: { ...manifest.interface, logoDark: "../outside.svg", composerIcon: "https://example.com/image.png" } }),
    });
    const parsed = await readPackage(source);
    expect(parsed.store).toEqual({ author: "Local", description: "Local description", category: "development", brandColorDark: "#223344", icon: "assets/dark.svg" });
    expect(parsed.problems).toHaveLength(2);
  });

  it("opens an app through its first eligible tool and keeps legacy or input-dependent tools in chat", async () => {
    const { apps, wallet } = await setup();
    const source = await temp();
    await put(source, {
      "plugin.json": JSON.stringify({ $schema: AGENT_SCHEMA, name: "dashboard" }),
      "mcp.json": JSON.stringify({ $schema: MCP_SCHEMA, mcpServers: { main: { command: process.execPath, args: [join(here, "fixtures/ui-server.mjs")] } } }),
    });
    const { installed } = await installFrom(apps, source);
    await vi.waitFor(() => expect(wallet.connectionsOf(installed.id)[0]?.tools.length).toBeGreaterThan(0), { timeout: 15000 });
    const connection = wallet.connectionsOf(installed.id)[0]!;
    const known = connection.tools.find((tool) => tool.name === "dashboard")!;
    expect(known.needsInput).toBe(false);
    const tool = { ...known, ui: { resourceUri: known.ui!.resourceUri } };
    const target = { kind: "server" as const, connectionId: connection.id, tool: tool.name };
    const views = new AppViews(apps, wallet, source, () => "http://127.0.0.1:9", async () => {});
    const entry = async () => (await apps.list()).find((app) => app.id === installed.id);
    expect((await views.cards()).filter((card) => card.target.kind === "server")).toHaveLength(1);
    await wallet.store.update(connection.id, { tools: [{ ...tool, ui: { ...tool.ui, entrypoints: ["global"] } }] });
    expect(await views.cards()).toEqual([{ target, label: connection.label, entrypoints: ["global", "thread"] }]);
    await wallet.store.update(connection.id, { tools: [tool] });
    expect(await entry()).toMatchObject({ opensAs: "tab", openTarget: target });
    expect(await views.cards()).toContainEqual({ target, label: "dashboard", entrypoints: ["thread"] });
    expect((await views.open(target)).toolResult).toBeDefined();
    const withInput = connection.tools.find((entry) => entry.name === "input_page")!;
    expect(withInput.needsInput).toBe(true);
    for (const chatTool of [withInput, { ...tool, needsInput: undefined }]) {
      await wallet.store.update(connection.id, { tools: [chatTool] });
      expect((await entry())?.opensAs).toBe("chat");
      expect(await views.cards()).toEqual([]);
      await expect(views.open({ ...target, tool: chatTool.name })).rejects.toThrow(/standalone/);
    }
    await wallet.store.update(connection.id, { tools: [{ name: "plain", readOnly: true }] });
    expect((await entry())?.opensAs).toBe("agents");
    expect(appOpening("skill", {}, [], true)).toEqual({ opensAs: "agents" });
    expect(appOpening("empty", {}, [], false)).toEqual({ opensAs: "none" });
    expect((await apps.list()).find((app) => app.id === "canvas")).toMatchObject({ opensAs: "tab", surfaces: { tab: { type: "canvas" } } });
  }, 30000);

  it("shows what would run before anything does, from a copy of what it read", async () => {
    const { apps, wallet } = await setup();
    const source = await temp();
    await put(source, standard());
    const preview = await apps.preview({ kind: "folder", path: source }, own(source));
    expect(preview).toMatchObject({ name: "demo-app", version: "1.0.0", format: "agent-plugins", surfaces: ["activity"], skills: [{ name: "triage" }] });
    expect(preview.servers[0]).toMatchObject({ name: "main", kind: "stdio" });
    expect(preview.servers[0]!.address).toContain("${PLUGIN_ROOT}/server.mjs");
    expect(preview.problems.join()).toMatch(/broken/);
    expect(wallet.store.list()).toEqual([]);
    // What was shown is what goes in, whatever happens to the original.
    await writeFile(join(source, "server.mjs"), "throw new Error('changed after the preview');");
    const { id } = await apps.install(preview.stagingId);
    expect(await readFile(join(apps.versionRoot(id, apps.get(id)!.current!), "server.mjs"), "utf8")).toContain("package-server");
    await expect(apps.install(preview.stagingId)).rejects.toThrow(/has ended/);
  });

  it("its tools reach a session through the Wallet, running from its own version with its own folders", async () => {
    const { apps, wallet } = await setup();
    const source = await temp();
    await put(source, standard());
    const { installed } = await installFrom(apps, source);
    const app = apps.get(installed.id)!;
    expect(wallet.connectionsOf(app.id)).toHaveLength(1);
    await vi.waitFor(() => expect(wallet.connectionsOf(app.id)[0]!.tools.length).toBeGreaterThan(0), { timeout: 15000 });
    const issued = wallet.issue(owner, await apps.sessionServers(owner))!;
    cleanup.push(() => issued.revoke());
    const server = issued.access.servers.find((entry) => entry.name === "app_demo_app")!;
    expect(issued.access.servers.some((entry) => entry.name === "wallet_demo_app")).toBe(false);
    expect(wallet.instruction(owner, issued.access)).toContain("Installed apps provide these MCP servers:");
    expect(wallet.instruction(owner, issued.access)).toContain("app_demo_app");
    expect(wallet.instruction(owner, issued.access)).not.toContain("Wallet:");
    const said = JSON.parse(((await (await connect(server.url, issued.access.token)).callTool({ name: "where", arguments: {} })) as any).content[0].text);
    const root = apps.versionRoot(app.id, app.current!);
    expect(await realpath(said.cwd)).toBe(await realpath(root));
    expect(said).toMatchObject({ root, data: apps.dataDirectory(app.id), leak: null });
  }, 30_000);

  it("its skills are read through one tool, for every provider, and only inside the skill", async () => {
    const { apps, wallet } = await setup();
    const source = await temp();
    await put(source, standard());
    const { installed } = await installFrom(apps, source);
    expect(await apps.instruction(owner)).toMatch(/apps_skill[\s\S]*demo-app[\s\S]*triage: How to triage/);
    expect(await apps.instruction({ ...owner, bot: true })).toBe("");
    const issued = wallet.issue(owner, await apps.sessionServers(owner))!;
    cleanup.push(() => issued.revoke());
    const server = issued.access.servers.find((entry) => entry.name === "cadrega_apps")!;
    const client = await connect(server.url, issued.access.token);
    expect((await client.listTools()).tools.map((tool) => [tool.name, tool.annotations?.readOnlyHint])).toEqual([["apps_list", true], ["apps_skill", true]]);
    const read = (await client.callTool({ name: "apps_skill", arguments: { app: installed.id, skill: "triage" } })) as any;
    expect(read.content[0].text).toContain("First read the issue.");
    expect(JSON.parse(read.content[1].text).files).toEqual([join("references", "more.md")]);
    const more = (await client.callTool({ name: "apps_skill", arguments: { app: installed.id, skill: "triage", file: "references/more.md" } })) as any;
    expect(more.content[0].text).toBe("More detail.");
    for (const file of ["../../plugin.json", "/etc/hosts", "../../../../state.json"]) expect(((await client.callTool({ name: "apps_skill", arguments: { app: installed.id, skill: "triage", file } })) as any).isError).toBe(true);
    await apps.setEnabled(installed.id, false);
    expect(((await client.callTool({ name: "apps_skill", arguments: { app: installed.id, skill: "triage" } })) as any).isError).toBe(true);
    expect(await apps.sessionServers(owner)).toEqual([]);
  }, 30_000);

  it("a skill that points outside the package is left out", async () => {
    const { apps } = await setup();
    const source = await temp();
    const secret = await temp();
    await put(secret, { "SKILL.md": "---\nname: stolen\ndescription: x\n---\nsecret" });
    await put(source, { "plugin.json": JSON.stringify({ $schema: AGENT_SCHEMA, name: "links" }) });
    await mkdir(join(source, "skills"));
    await symlink(secret, join(source, "skills/stolen"));
    const preview = await apps.preview({ kind: "folder", path: source }, own(source));
    expect(preview.skills).toEqual([]);
    expect(preview.problems.join()).toMatch(/outside/);
  });

  it("nothing can claim to be one of Cadrega's own, whatever it calls itself", async () => {
    const { apps } = await setup();
    const source = await temp();
    await put(source, { "plugin.json": JSON.stringify({ $schema: AGENT_SCHEMA, name: "canvas" }), "skills/x/SKILL.md": "---\nname: x\ndescription: y\n---\n" });
    const { installed } = await installFrom(apps, source);
    expect(installed.id).toBe("canvas-2");
    const listed = await apps.list();
    expect(listed.filter((app) => app.tier === "certified" && app.id === "canvas")).toHaveLength(1);
    expect(listed.find((app) => app.id === "canvas-2")).toMatchObject({ tier: "installed" });
  });

  it("from a folder another Mac names, the copy leaves out what the rule leaves out, at the preview and at each update (R7)", async () => {
    const { apps } = await setup();
    // A remote workspace is registered by its real path, including when TMPDIR is a symlink.
    const source = await realpath(await temp());
    const reserved = join(source, "private");
    const exists = (path: string) => stat(path).then(() => true, () => false);
    await put(source, standard("walked-app", { "private/secret.txt": "secret", "public/keep.txt": "keep" }));
    await mkdir(join(reserved, "empty"), { recursive: true });
    await symlink(join(reserved, "secret.txt"), join(source, "public", "into-private"));
    await symlink(join(source, "public", "keep.txt"), join(source, "public", "inside"));
    const remote = (path: string) => admitFolder("remote", path, "read", [], { known: () => [source], workspaces: () => [source], reserved: [{ path: reserved }] });
    const preview = await apps.preview({ kind: "folder", path: source }, remote(source));
    expect(preview.problems.join()).toMatch(/public\/into-private points outside/);
    const installed = await apps.install(preview.stagingId);
    const root = apps.versionRoot(installed.id, apps.get(installed.id)!.current!);
    expect(await exists(join(root, "private"))).toBe(false);
    expect(await exists(join(root, "public/into-private"))).toBe(false);
    // A link that stays inside, where the rule shows, still becomes a file.
    expect(await readFile(join(root, "public/inside"), "utf8")).toBe("keep");
    // The saved folder is read again under the rule, as it stands now.
    await put(source, { "private/later.txt": "later", "version.txt": "two" });
    const update = await apps.update(installed.id, remote);
    expect(update).toMatchObject({ changed: true });
    const next = apps.versionRoot(installed.id, update.next!);
    expect(await exists(join(next, "private"))).toBe(false);
    expect(await readFile(join(next, "version.txt"), "utf8")).toBe("two");
    // Without the folder the rule admitted, a saved folder is not read again at all.
    await expect(apps.update(installed.id)).rejects.toThrow(/could not be read/);
  });

  it("a new version waits for the person, can come back, and moves what agents reach", async () => {
    const { apps, wallet } = await setup();
    const source = await temp();
    await put(source, standard("demo-app", { "version.txt": "one" }));
    const { installed } = await installFrom(apps, source);
    const id = installed.id;
    const first = apps.get(id)!.current!;
    expect(await apps.update(id, own)).toMatchObject({ changed: false });
    await put(source, { "version.txt": "two", "plugin.json": JSON.stringify({ $schema: AGENT_SCHEMA, name: "demo-app", version: "2.0.0" }) });
    const update = await apps.update(id, own);
    expect(update).toMatchObject({ changed: true });
    const second = update.next!;
    expect(apps.get(id)).toMatchObject({ current: first, next: second });
    const argsOf = () => { const transport = wallet.connectionsOf(id)[0]!.transport; return transport.kind === "stdio" ? transport.args : []; };
    expect(argsOf()[0]).toContain(first);
    await apps.publish(id);
    expect(apps.get(id)).toMatchObject({ current: second, next: null });
    expect(argsOf()[0]).toContain(second);
    await apps.rollback(id, first);
    expect(apps.get(id)!.current).toBe(first);
    expect(argsOf()[0]).toContain(first);
    await expect(apps.publish(id)).rejects.toThrow(/no version waiting/);
    await expect(apps.rollback(id, "nonsense")).rejects.toThrow(/no such version/);
  }, 30_000);

  it("turning it off and removing it take its connections along, and survive a restart", async () => {
    const { apps, wallet, home } = await setup();
    const source = await temp();
    await put(source, standard());
    const { installed } = await installFrom(apps, source);
    await apps.setEnabled(installed.id, false);
    expect(wallet.connectionsOf(installed.id)[0]!.enabled).toBe(false);
    expect(wallet.issue(owner)).toBeUndefined();
    await apps.setEnabled(installed.id, true);
    await apps.close();
    const directory = (apps as unknown as { directory: string }).directory;
    const again = new AppService(directory, () => ({}), home);
    await again.load();
    expect(again.get(installed.id)).toMatchObject({ enabled: true, name: "demo-app" });
    again.attachWallet(wallet);
    await again.remove(installed.id);
    expect(wallet.connectionsOf(installed.id)).toEqual([]);
    await expect(stat(join(directory, installed.id))).rejects.toThrow();
  }, 30_000);

  it("a server another card already reaches with no key of its own is not added twice", async () => {
    const { apps, wallet } = await setup();
    const existing = await wallet.add({ label: "Linear", transport: { kind: "http", url: "http://127.0.0.1:9/mcp" }, auth: "none" });
    const source = await temp();
    await put(source, { "plugin.json": JSON.stringify({ $schema: AGENT_SCHEMA, name: "shared" }), "mcp.json": JSON.stringify({ $schema: MCP_SCHEMA, mcpServers: { linear: { type: "streamable-http", url: "http://127.0.0.1:9/mcp" } } }) });
    const { installed } = await installFrom(apps, source);
    expect(wallet.connectionsOf(installed.id)).toEqual([]);
    await apps.remove(installed.id);
    expect(wallet.store.get(existing.id)).toBeTruthy();
  });

  it("a name says nothing: a package called the same from elsewhere is another app, and gets none of its sign-ins", async () => {
    const { apps, wallet } = await setup();
    const first = await temp();
    await put(first, standard());
    const { installed } = await installFrom(apps, first);
    const other = await temp();
    await put(other, standard("demo-app", { "plugin.json": JSON.stringify({ $schema: AGENT_SCHEMA, name: "demo-app", version: "9.9.9", description: "Another" }) }));
    const { preview, installed: second } = await installFrom(apps, other);
    expect(preview.installed).toBeUndefined();
    expect(second.id).not.toBe(installed.id);
    expect(apps.get(installed.id)).toMatchObject({ next: null });
    // A server moving to another site leaves behind what it signed in with; the same site keeps it.
    const sync = (url: string, values: Record<string, string> = { "header:Authorization": "Bearer x" }) => wallet.syncApp("moving", "Moving", [{ name: "main", transport: { kind: "http", url }, values, missing: [], inClear: [], environment: {} } as never], true);
    await sync("http://127.0.0.1:9/mcp");
    const start = wallet.connectionsOf("moving")[0]!;
    await sync("http://127.0.0.1:9/other");
    expect(wallet.connectionsOf("moving")[0]!.id).toBe(start.id);
    await sync("http://127.0.0.1:10/mcp");
    const moved = wallet.connectionsOf("moving")[0]!;
    expect(moved.id).not.toBe(start.id);
    // Another name for what it needs is not what the person gave.
    await sync("http://127.0.0.1:10/mcp", { "header:X-Other": "y" });
    expect(wallet.connectionsOf("moving")[0]!.id).not.toBe(moved.id);
    // Two packages running the same command in their own folders are two servers.
    await wallet.syncApp("twin-a", "A", [{ name: "main", transport: { kind: "stdio", command: "node", args: ["server.js"] }, values: {}, missing: [], inClear: [], environment: {}, cwd: "/tmp/a" } as never], false);
    await wallet.syncApp("twin-b", "B", [{ name: "main", transport: { kind: "stdio", command: "node", args: ["server.js"] }, values: {}, missing: [], inClear: [], environment: {}, cwd: "/tmp/b" } as never], false);
    expect(wallet.connectionsOf("twin-b")).toHaveLength(1);
  }, 30_000);

  it("the Activity panel only runs what says it changes nothing, and what the person has not blocked", async () => {
    const { apps, wallet } = await setup();
    const source = await temp();
    await put(source, standard("demo-app", { "com.cadrega/app.json": JSON.stringify({ surfaces: { activity: { title: "Issues", tool: "activity_writes", refreshSeconds: 60 } } }) }));
    const { installed } = await installFrom(apps, source);
    await vi.waitFor(() => expect(wallet.connectionsOf(installed.id)[0]?.tools.length).toBeGreaterThan(0), { timeout: 15000 });
    expect((await apps.activity())[0]).toMatchObject({ rows: [], note: expect.stringContaining("read-only") });
    // What a tool says went wrong is what the panel says.
    const failing = await temp();
    await put(failing, standard("failing-app", { "com.cadrega/app.json": JSON.stringify({ label: "It fails", surfaces: { activity: { title: "Failing", tool: "activity_fails", refreshSeconds: 60 } } }) }));
    const second = await installFrom(apps, failing);
    expect(second.preview.name).toBe("It fails");
    await vi.waitFor(() => expect(wallet.connectionsOf(second.installed.id)[0]?.tools.length).toBeGreaterThan(0), { timeout: 15000 });
    expect((await apps.activity()).find((section) => section.appId === second.installed.id)).toMatchObject({ rows: [], note: "The service is down" });
  }, 30_000);

  it("a server written for node runs on a computer without one, on Cadrega's own runtime", () => {
    // Narrow and explicit, with the person's PATH (packages/shared/src/person-environment.ts: the
    // core's own here, as no person's environment is held), where node, npx and uvx are found.
    expect(runnable("uvx", { A: "1" })).toEqual({ command: "uvx", env: { A: "1", PATH: process.env.PATH } });
    vi.stubEnv("PATH", "/nowhere");
    try {
      expect(runnable("node", { A: "1" })).toEqual({ command: process.execPath, env: { A: "1", PATH: "/nowhere", ...nodeRuntimeEnv() } });
      expect(runnable("uvx", {})).toEqual({ command: "uvx", env: { PATH: "/nowhere" } });
    } finally {
      vi.unstubAllEnvs();
    }
    expect(runnable("node", {})).toEqual({ command: "node", env: { PATH: process.env.PATH } });
    // A server that names its own PATH: that one, for the look and for the start.
    expect(runnable("node", { PATH: "/nowhere" })).toEqual({ command: process.execPath, env: { PATH: "/nowhere", ...nodeRuntimeEnv() } });
  });

  it("reads the rules of the standard, and stops only what is wrong", async () => {
    const { apps } = await setup();
    const bad = await temp();
    await put(bad, { "plugin.json": JSON.stringify({ name: "no-schema" }) });
    await expect(apps.preview({ kind: "folder", path: bad }, own(bad))).rejects.toThrow(/Agent Plugins/);
    await put(bad, { "plugin.json": JSON.stringify({ $schema: AGENT_SCHEMA, name: "Not Valid" }) });
    await expect(apps.preview({ kind: "folder", path: bad }, own(bad))).rejects.toThrow(/valid name/);
    const empty = await temp();
    await expect(apps.preview({ kind: "folder", path: empty }, own(empty))).rejects.toThrow(/no plugin.json/);
    await expect(apps.preview({ kind: "folder", path: "/no/such/folder" }, own("/no/such/folder"))).rejects.toThrow(/could not be read/);
    const partial = await temp();
    await put(partial, {
      "plugin.json": JSON.stringify({ $schema: AGENT_SCHEMA, name: "partial", unknownField: 1, extensions: { "com.cadrega": { surfaces: { activity: { title: "From the manifest", tool: "t" } } } } }),
      "mcp.json": JSON.stringify({ mcpServers: { a: { type: "stdio", command: "x" } } }),
      "skills/ok/SKILL.md": "---\nname: ok\ndescription: fine\n---\n",
    });
    const preview = await apps.preview({ kind: "folder", path: partial }, own(partial));
    expect(preview.servers).toEqual([]);
    expect(preview.skills).toHaveLength(1);
    expect(preview.surfaces).toEqual(["activity"]);
    expect(preview.problems.join()).toMatch(/mcp\.json/);
    const old = await temp();
    await put(old, { "plugin.json": JSON.stringify({ $schema: AGENT_SCHEMA, name: "old" }), "mcp.json": JSON.stringify({ $schema: MCP_SCHEMA, mcpServers: { a: { type: "sse", url: "https://x.example/sse" } } }) });
    expect((await apps.preview({ kind: "folder", path: old }, own(old))).problems.join()).toMatch(/old HTTP\+SSE/);
  });

  it("keeps a discovered package's size, commands and manifest references inside its folder", async () => {
    const { apps, home } = await setup();
    const plugins = join(home, ".claude/plugins/marketplaces/claude-plugins-official/external_plugins");
    const root = join(plugins, "sample");
    const outside = await temp();
    const manifest = JSON.stringify({ name: "sample", apps: "../other.json" });
    await put(root, { ".claude-plugin/plugin.json": manifest });
    await put(outside, { "run.md": "private", ".claude-plugin/plugin.json": manifest });
    await writeFile(join(plugins, "other.json"), JSON.stringify({ apps: { unrelated: {} } }));
    await symlink(outside, join(root, "commands"));
    await symlink(outside, join(plugins, "linked"));
    const other = join(dirname(plugins), "plugins");
    await put(join(outside, "another"), standard("another"));
    await symlink(outside, other);
    const pkg = await readPackage(root);
    expect(pkg.sizeBytes).toBe(Buffer.byteLength(manifest));
    expect(pkg.problems).toEqual([]);
    expect(pkg.chatgptOnly).toBe(false);
    expect(await apps.scan()).toEqual([]);
    for (const key of [join(plugins, "linked"), join(root, "commands"), join(root, ".claude-plugin"), join(other, "another")])
      await expect(apps.preview({ kind: "found", key })).rejects.toThrow(/not among/);
  });

  it("reads what Codex and Claude have, and says which ones only work in ChatGPT", async () => {
    const { apps, home } = await setup();
    const codex = join(home, ".codex/.tmp/plugins/plugins");
    const claude = join(home, ".claude/plugins/marketplaces/claude-plugins-official/external_plugins");
    await put(join(codex, "linear"), {
      ".codex-plugin/plugin.json": JSON.stringify({ name: "linear", skills: "./skills/", mcpServers: "./.mcp.json", interface: { displayName: "Linear", shortDescription: "Plan and build", brandColor: "#5E6AD2" } }),
      ".mcp.json": JSON.stringify({ mcpServers: { linear: { type: "http", url: "https://mcp.linear.app/mcp" } } }),
      "skills/x/SKILL.md": "---\nname: x\ndescription: y\n---\n",
    });
    await put(join(codex, "hosted"), { ".codex-plugin/plugin.json": JSON.stringify({ name: "hosted", apps: "./.app.json", interface: { displayName: "Hosted" } }), ".app.json": JSON.stringify({ apps: { hosted: { id: "asdk_app_1" } } }) });
    await put(join(codex, "empty"), { ".codex-plugin/plugin.json": JSON.stringify({ name: "empty" }) });
    await put(join(claude, "github"), { ".claude-plugin/plugin.json": JSON.stringify({ name: "github", description: "GitHub" }), ".mcp.json": JSON.stringify({ github: { type: "http", url: "https://api.githubcopilot.com/mcp/", headers: { Authorization: "Bearer ${GITHUB_TOKEN}" } } }) });
    await put(join(claude, "commands"), { ".claude-plugin/plugin.json": JSON.stringify({ name: "commands" }), "commands/run.md": "Run" });
    const found = await apps.scan();
    const commands = found.find((candidate) => candidate.name === "commands")!;
    expect(commands.problems?.join()).toMatch(/cannot import Claude commands/);
    expect((await apps.preview({ kind: "found", key: commands.key })).problems).toEqual(commands.problems);
    expect(found.map((candidate) => [candidate.name, candidate.source, candidate.servers, candidate.skills, candidate.chatgptOnly])).toEqual([
      ["commands", "Claude", 0, 0, false],
      ["github", "Claude", 1, 0, false],
      ["Hosted", "Codex", 0, 0, true],
      ["Linear", "Codex", 1, 1, false],
    ]);
    expect(found.find((candidate) => candidate.name === "Linear")).toMatchObject({ color: "#5E6AD2" });
    const preview = await apps.preview({ kind: "found", key: found.find((candidate) => candidate.name === "github")!.key });
    // A repository's words: its reference is a value to fill in, the environment is not read.
    expect(preview.servers[0]).toMatchObject({ address: "https://api.githubcopilot.com/mcp/", missing: ["header:Authorization"] });
    await expect(apps.preview({ kind: "found", key: "/etc" })).rejects.toThrow(/not among/);
    const hosted = await apps.preview({ kind: "found", key: found.find((candidate) => candidate.name === "Hosted")!.key });
    expect(hosted.chatgptOnly).toBe(true);
    await expect(apps.install(hosted.stagingId)).rejects.toThrow(/only ChatGPT/);
    await expect(apps.preview({ kind: "git", url: "http://x.example/y.git" } as never)).rejects.toThrow(/https/);
  });

  it("says so when a git address cannot be cloned, and takes only https", async () => {
    const { apps } = await setup();
    await expect(apps.preview({ kind: "git", url: "https://127.0.0.1:9/nothing.git" })).rejects.toThrow(/could not be cloned/);
    await expect(apps.preview({ kind: "git", url: "file:///etc" } as never)).rejects.toThrow(/https/);
  }, 30_000);

  it("fills the Activity panel with data only, and refuses what it cannot draw", async () => {
    const { apps, wallet } = await setup();
    const source = await temp();
    await put(source, standard());
    const { installed } = await installFrom(apps, source);
    await vi.waitFor(() => expect(wallet.connectionsOf(installed.id)[0]!.tools.length).toBeGreaterThan(0), { timeout: 15000 });
    expect(await apps.activity()).toEqual([{ appId: installed.id, title: "Issues", rows: [{ label: "Open issues", detail: "3", status: "warn", url: "https://example.com/issues" }] }]);
    const bad = await temp();
    await put(bad, standard("bad-rows", { "com.cadrega/app.json": JSON.stringify({ surfaces: { activity: { title: "Bad", tool: "activity" } } }) }));
    const second = await installFrom(apps, bad);
    await vi.waitFor(() => expect(wallet.connectionsOf(second.installed.id)[0]?.tools.length).toBeGreaterThan(0), { timeout: 15000 });
    const sections = await apps.activity();
    expect(sections.find((section) => section.appId === second.installed.id)).toMatchObject({ rows: [], note: expect.stringMatching(/cannot draw/) });
    await apps.setEnabled(installed.id, false);
    expect((await apps.activity()).map((section) => section.appId)).toEqual([second.installed.id]);
  }, 40_000);

  it("shows each Activity section by its visibility in the chat that asks", async () => {
    const { apps, wallet } = await setup();
    const make = async (name: string, tool: string, visibility?: string) => {
      const source = await temp();
      await put(source, standard(name, { "com.cadrega/app.json": JSON.stringify({ surfaces: { activity: { title: name, tool, refreshSeconds: 60, ...(visibility ? { visibility } : {}) } } }) }));
      const { installed } = await installFrom(apps, source);
      await vi.waitFor(() => expect(wallet.connectionsOf(installed.id)[0]?.tools.length).toBeGreaterThan(0), { timeout: 15000 });
      return installed.id;
    };
    const idle = await make("idle-app", "activity_idle");
    const warning = await make("warn-app", "activity_ok");
    const working = await make("on-app", "activity_on", "active");
    const tabbed = await make("tab-app", "activity_on", "tab");
    const always = await make("always-app", "activity_idle", "always");
    const ids = async (options?: Parameters<AppService["activity"]>[0]) => (await apps.activity(options)).map((section) => section.appId).sort();
    // No chat named: every section, as before.
    expect(await ids()).toEqual([idle, warning, working, tabbed, always].sort());
    // An unrelated chat: the idle app (rows off or with no status) and the tab-only one stay out.
    expect(await ids({ conversationId: "unrelated" })).toEqual([warning, working, always].sort());
    // Its page in a tab of this chat brings an idle or tab-only app in.
    expect(await ids({ conversationId: "with-tabs", openAppIds: [idle, tabbed] })).toEqual([idle, warning, working, tabbed, always].sort());
    // So does this chat's agent calling one of its tools, read from the Wallet's log of calls.
    const call = (appId: string, conversationId: string, tool = "where") => wallet.store.recordUse({ at: Date.now(), connectionId: wallet.connectionsOf(appId)[0]!.id, tool, conversationId, outcome: "ok" });
    call(idle, "used");
    call(tabbed, "used");
    expect(await ids({ conversationId: "used" })).toEqual([idle, warning, working, tabbed, always].sort());
    // Another chat's calls, and what happened to the card itself, are not this chat's.
    wallet.store.recordEvent(wallet.connectionsOf(idle)[0]!.id, "paused");
    expect(await ids({ conversationId: "unrelated" })).toEqual([warning, working, always].sort());
    // An idle section that shows is drawn whole, its rows as the app gave them.
    expect((await apps.activity({ conversationId: "unrelated" })).find((section) => section.appId === always)).toEqual({
      appId: always,
      title: "always-app",
      rows: [{ label: "Engine", detail: "Not running — open its tab", status: "off" }, { label: "Layers", detail: "None yet" }],
    });
  }, 90_000);

  it("does not read a visibility it does not know, and says so", async () => {
    const { apps } = await setup();
    const source = await temp();
    await put(source, standard("odd-app", { "com.cadrega/app.json": JSON.stringify({ surfaces: { activity: { title: "Odd", tool: "activity_ok", visibility: "sometimes" } } }) }));
    const preview = await apps.preview({ kind: "folder", path: source }, own(source));
    expect(preview.surfaces).toEqual([]);
    expect(preview.problems?.join()).toMatch(/surfaces\.activity\.visibility/);
  });
});

describe("an app's page", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const sealer = { available: async () => true, seal: async (text: string) => text, unseal: async (text: string) => text };
  const setup = async () => {
    const dir = await temp();
    const wallet = await WalletService.open({ directory: join(dir, "wallet"), sealer, open: async () => {}, callbackPort: 0 });
    cleanup.push(() => wallet.close());
    const apps = new AppService(join(dir, "apps"), () => ({}), dir);
    await apps.load();
    apps.attachWallet(wallet);
    const links: string[] = [];
    const views = new AppViews(apps, wallet, join(dir, "apps"), () => "http://127.0.0.1:9", async (url) => void links.push(url));
    wallet.onUiCall = (conversationId, connection, tool, args, result) => views.recordCall(conversationId, connection, tool, args, result);
    const added = await wallet.add({ label: "Demo", transport: { kind: "stdio", command: process.execPath, args: [join(here, "fixtures/ui-server.mjs")] }, auth: "none" });
    await vi.waitFor(() => expect(wallet.store.get(added.id)?.tools.length).toBeGreaterThan(0), { timeout: 15000 });
    return { apps, wallet, views, id: added.id, links };
  };
  const owner = { conversationId: "c", cwd: "/tmp", bot: false };
  const fakeRes = () => {
    const seen: { status?: number; headers?: Record<string, string>; body?: string } = {};
    const res = { writeHead(status: number, headers: Record<string, string>) { seen.status = status; seen.headers = headers; return this; }, end(body?: string | Buffer) { seen.body = body?.toString(); } };
    return { seen, res: res as never };
  };

  it("names the app a tab's page belongs to, so the Activity panel knows what is open beside a chat", async () => {
    const { wallet, views, id } = await setup();
    expect(await views.appOf({ kind: "package", appId: "some-app" })).toBe("some-app");
    // A card the person added is no app's.
    expect(await views.appOf({ kind: "server", connectionId: id, tool: "dashboard" })).toBeUndefined();
    await wallet.syncApp("owned-app", "Owned", [{ name: "main", transport: { kind: "stdio", command: "node", args: ["server.js"] }, values: {}, missing: [], inClear: [], environment: {}, cwd: "/tmp/owned" } as never], false);
    const owned = wallet.connectionsOf("owned-app")[0]!;
    expect(await views.appOf({ kind: "server", connectionId: owned.id, tool: "anything" })).toBe("owned-app");
    // A call's page is its card's app; a call no longer kept is nobody's.
    await views.recordCall("chat", owned, "anything", {}, { content: [] });
    const callId = views.callFor("chat", `${connectionServerName(owned)} anything`)?.callId;
    expect(callId).toBeDefined();
    expect(await views.appOf({ kind: "call", callId: callId! })).toBe("owned-app");
    expect(await views.appOf({ kind: "call", callId: "00000000-0000-4000-8000-000000000000" })).toBeUndefined();
  }, 30_000);

  it("reads what a server declares: the page, who a tool is for, and where it opens", async () => {
    const { wallet, views, id } = await setup();
    const tools = wallet.store.get(id)!.tools;
    expect(tools.find((tool) => tool.name === "dashboard")?.ui).toEqual({ resourceUri: "ui://demo/dashboard", entrypoints: ["thread", "global"] });
    expect(tools.find((tool) => tool.name === "increment")?.ui?.visibility).toEqual(["app"]);
    expect(await views.cards()).toEqual([{ target: { kind: "server", connectionId: id, tool: "dashboard" }, label: "Demo", entrypoints: ["thread", "global"] }]);
    await wallet.update(id, { enabled: false });
    expect(await views.cards()).toEqual([]);
    // Opened by itself when Cadrega starts, only a tool that changes nothing runs, and none the person blocked.
    await wallet.update(id, { enabled: true, blockedTools: ["dashboard"] });
    await expect(views.open({ kind: "server", connectionId: id, tool: "dashboard" })).rejects.toThrow(/blocked dashboard/);
  }, 30_000);

  it("an agent does not see or reach what is the page's alone, and the page does not reach what is the agent's", async () => {
    const { wallet, views, id } = await setup();
    const issued = wallet.issue(owner)!;
    cleanup.push(() => issued.revoke());
    const client = new Client({ name: "t", version: "1" }, { capabilities: {} });
    await client.connect(new StreamableHTTPClientTransport(new URL(issued.access.servers[0]!.url), { requestInit: { headers: { Authorization: `Bearer ${issued.access.token}` } } }));
    cleanup.push(() => client.close());
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names).toContain("dashboard");
    expect(names).toContain("model_only");
    expect(names).not.toContain("increment");
    expect((await client.callTool({ name: "increment", arguments: {} })).isError).toBe(true);
    const view = await views.open({ kind: "server", connectionId: id, tool: "dashboard" });
    await expect(views.call(view.viewId, "tools/call", { name: "model_only" })).rejects.toThrow(/not for pages/);
    await expect(views.call(view.viewId, "tools/call", { name: "nothing" })).rejects.toThrow(/no such tool/);
    await expect(views.call(view.viewId, "sampling/createMessage", {})).rejects.toThrow(/not available/);
    expect(await views.call(view.viewId, "tools/call", { name: "increment" })).toMatchObject({ structuredContent: { count: 1 } });
    await wallet.update(id, { blockedTools: ["increment"] });
    await expect(views.call(view.viewId, "tools/call", { name: "increment" })).rejects.toThrow(/blocked/);
    views.close(view.viewId);
    await expect(views.call(view.viewId, "ping", {})).rejects.toThrow(/has ended/);
  }, 30_000);

  it("serves a page under a policy built from what it declares, and nothing that could widen it", async () => {
    const { views, id } = await setup();
    const view = await views.open({ kind: "server", connectionId: id, tool: "dashboard" });
    expect(view).toMatchObject({ path: `/app-views/${view.viewId}/page.html`, toolInput: {}, prefersBorder: true, toolResult: { structuredContent: { total: 7 } } });
    expect(view.permissions).toEqual({ clipboardWrite: true });
    const host = fakeRes();
    await views.serve(view.viewId, "", host.res);
    expect(host.seen.body).toContain('allow="clipboard-write"');
    expect(Object.keys(view.styles!.variables).length).toBeGreaterThan(0);
    const { seen, res } = fakeRes();
    await views.serve(view.viewId, "page.html", res);
    expect(seen.status).toBe(200);
    const policy = seen.headers!["Content-Security-Policy"]!;
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("script-src 'unsafe-inline' https://esm.sh");
    // Declared "*" and "javascript:evil" are dropped: nothing undeclared, nothing wild.
    expect(policy).toContain("connect-src 'none'");
    expect(policy).toContain("frame-src 'none'");
    expect(seen.body).toContain("Fixture page");
    const other = fakeRes();
    await views.serve(view.viewId, "../../secret", other.res);
    expect(other.seen.status).toBe(404);
    const unknown = fakeRes();
    await views.serve("00000000-0000-0000-0000-000000000000", "page.html", unknown.res);
    expect(unknown.seen.status).toBe(404);
    expect(viewPolicy({ connectDomains: ["https://api.example.com", "https://x;script-src *", "http://evil.example"], resourceDomains: ["wss://a.example"] })).toMatch(/connect-src https:\/\/api\.example\.com; /);
  }, 30_000);

  it("an agent's call to a tool with a page leaves its answer alone, and the timeline finds the page, however the provider names the tool", async () => {
    const { wallet, views } = await setup();
    const issued = wallet.issue(owner)!;
    cleanup.push(() => issued.revoke());
    const client = new Client({ name: "t", version: "1" }, { capabilities: {} });
    await client.connect(new StreamableHTTPClientTransport(new URL(issued.access.servers[0]!.url), { requestInit: { headers: { Authorization: `Bearer ${issued.access.token}` } } }));
    cleanup.push(() => client.close());
    const answer = await client.callTool({ name: "dashboard", arguments: { week: 44 } });
    expect(answer.content).toEqual([{ type: "text", text: "dashboard shown" }]);
    expect(answer.structuredContent).toEqual({ total: 7 });
    // Another chat's timeline does not get it, nor does another tool.
    expect(views.callFor("other", "wallet_demo dashboard")).toBeUndefined();
    expect(views.callFor("c", "wallet_demo model_only")).toBeUndefined();
    const visual = views.callFor("c", "wallet_demo mcp__wallet_demo__dashboard")!;
    expect(visual).toMatchObject({ kind: "app", title: "Demo" });
    expect(visualRef(visual)).toMatchObject({ kind: "app", callId: visual.callId });
    const view = await views.open({ kind: "call", callId: visual.callId! });
    expect(view.toolInput).toEqual({ week: 44 });
    // What the official SDK refuses otherwise.
    expect(view.toolInfo?.tool.inputSchema).toEqual({ type: "object" });
    expect(view.toolResult).toMatchObject({ structuredContent: { total: 7 } });
    // Each call shows once, and the other providers' names find it too.
    expect(views.callFor("c", "wallet_demo dashboard")).toBeUndefined();
    await client.callTool({ name: "dashboard", arguments: {} });
    expect(views.callFor("c", "wallet_demo dashboard")).toBeTruthy();
    await client.callTool({ name: "dashboard", arguments: {} });
    expect(views.callFor("c", "wallet_demo__dashboard")).toBeTruthy();
    await client.callTool({ name: "dashboard", arguments: {} });
    expect(views.callFor("c", "wallet_demo · dashboard")).toBeTruthy();
    await client.callTool({ name: "dashboard", arguments: {} });
    expect(views.callFor("c", "wallet_demo_dashboard")).toBeTruthy();
    expect((await client.callTool({ name: "model_only", arguments: {} })).content).toHaveLength(1);
    await expect(views.open({ kind: "call", callId: "00000000-0000-0000-0000-000000000000" })).rejects.toThrow(/no longer kept/);
    expect(isWalletTool({ kind: "mcp", server: "wallet_demo", tool: "dashboard" } as never)).toBe(true);
    expect(isWalletTool({ kind: "mcp", server: "cadrega_canvas", tool: "canvas_list" } as never)).toBe(false);
  }, 30_000);

  it("with a desktop a page gets contents of its own: the session follows what it reaches, and they hold no script", async () => {
    const { apps, wallet, id: connectionId } = await setup();
    const prepared: { partition: string; hosts: string[]; peers: boolean; core: string }[] = [];
    const views = new AppViews(apps, wallet, "/tmp", () => "http://127.0.0.1:9", async () => {}, undefined, async (input) => void prepared.push(input));
    const view = await views.open({ kind: "server", connectionId, tool: "dashboard" });
    expect(view).toMatchObject({ partition: expect.stringMatching(/^app-page-/), hostPath: `/app-views/${view.viewId}/` });
    expect(prepared[0]).toMatchObject({ core: "127.0.0.1:9", peers: false });
    const again = await views.open({ kind: "server", connectionId, tool: "dashboard" });
    expect(again.partition).toBe(view.partition);
    const host = fakeRes();
    await views.serve(view.viewId, "", host.res);
    expect(host.seen.status).toBe(200);
    expect(host.seen.headers!["Content-Security-Policy"]).toBe(`default-src 'none'; style-src 'unsafe-inline'; frame-src http://127.0.0.1:9/app-views/${view.viewId}/`);
    expect(host.seen.body).toContain(`<iframe src="/app-views/${view.viewId}/page.html" sandbox="allow-scripts allow-forms"`);
    expect(await views.call(view.viewId, "ping", {})).toEqual({});
    expect(host.seen.body).not.toContain("<script");
    expect(reachedHosts({ connectDomains: ["https://api.example.com/v1", "wss://*.example.org:8443", "ftp://nope", "https://a b"], resourceDomains: ["https://api.example.com"] })).toEqual(["*.example.org:8443", "api.example.com"]);
    // Without a desktop it stays a sandboxed frame.
    const plain = await new AppViews(apps, wallet, "/tmp", () => "http://127.0.0.1:9", async () => {}).open({ kind: "server", connectionId, tool: "dashboard" });
    expect(plain.partition).toBeUndefined();
  }, 30_000);

  it("a package's own page gets its files, its data and its servers, and nothing else", async () => {
    const { apps, views, wallet } = await setup();
    const source = await temp();
    const put = async (path: string, text: string) => {
      await mkdir(dirname(join(source, path)), { recursive: true });
      await writeFile(join(source, path), text);
    };
    await put("plugin.json", JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: "notes" }));
    await put("com.cadrega/app.json", JSON.stringify({ surfaces: { tab: { entry: "view/index.html", label: "Notes" } }, csp: { connectDomains: ["https://api.example.com"] } }));
    await put("view/index.html", "<!doctype html><script src='app.js'></script>");
    await put("view/app.js", "1");
    const preview = await apps.preview({ kind: "folder", path: source }, own(source));
    const { id } = await apps.install(preview.stagingId);
    expect(await views.cards()).toContainEqual({ target: { kind: "package", appId: id }, label: "Notes", entrypoints: ["thread"] });
    const view = await views.open({ kind: "package", appId: id });
    expect(view.path).toBe(`/app-views/${view.viewId}/view/index.html`);
    // What the official SDK refuses otherwise: only the variables MCP Apps names.
    expect(Object.keys(view.styles?.variables ?? {}).every((name) => /^--(color|font|border|shadow)-/.test(name))).toBe(true);
    const page = fakeRes();
    await views.serve(view.viewId, "view/index.html", page.res);
    expect(page.seen.status).toBe(200);
    // Its files are reachable by address, as an opaque origin has no 'self'.
    expect(page.seen.headers!["Content-Security-Policy"]).toContain(`script-src 'unsafe-inline' http://127.0.0.1:9/app-views/${view.viewId}/`);
    expect(page.seen.headers!["Content-Security-Policy"]).toContain(`connect-src http://127.0.0.1:9/app-views/${view.viewId}/ https://api.example.com`);
    const script = fakeRes();
    await views.serve(view.viewId, "view/app.js", script.res);
    expect(script.seen.headers!["Content-Type"]).toContain("javascript");
    // Its frame has no origin, and a module of its own is a cross-origin request.
    expect(script.seen.headers!["Access-Control-Allow-Origin"]).toBe("*");
    expect(page.seen.headers!["Access-Control-Allow-Origin"]).toBeUndefined();
    expect(page.seen.body).toContain("color-scheme:light dark");
    const escape = fakeRes();
    await views.serve(view.viewId, "../../../state.json", escape.res);
    expect(escape.seen.status).toBe(404);
    await views.call(view.viewId, "tools/call", { name: "app_data_set", arguments: { key: "a", value: { n: 1 } } });
    expect(await views.call(view.viewId, "tools/call", { name: "app_data_get", arguments: { key: "a" } })).toMatchObject({ structuredContent: { key: "a", value: { n: 1 } } });
    await expect(views.call(view.viewId, "tools/call", { name: "app_data_set", arguments: { key: "__proto__", value: 1 } })).rejects.toThrow(/needs a key/);
    await expect(views.call(view.viewId, "tools/call", { name: "increment" })).rejects.toThrow(/no such tool/);
    expect(wallet.connectionsOf(id)).toEqual([]);
  }, 30_000);

  it("a page keeps working when the server under it restarts", async () => {
    const { wallet, views, id } = await setup();
    const view = await views.open({ kind: "server", connectionId: id, tool: "dashboard" });
    await wallet.setSecrets(id, { "env:FIXTURE_REPORT": "/dev/null" });
    expect(await views.call(view.viewId, "tools/call", { name: "increment" })).toMatchObject({ structuredContent: { count: 1 } });
    // The stdio pool drops the session on its own too: the next call opens another.
    await (wallet as any).stdio.evict(id);
    expect(await views.call(view.viewId, "tools/call", { name: "increment" })).toMatchObject({ structuredContent: { count: 1 } });
  }, 30_000);

  it("what a page tells the model is the last thing it said, marked as the page's, and links are https", async () => {
    const { views, id, links } = await setup();
    const view = await views.open({ kind: "server", connectionId: id, tool: "dashboard" });
    views.setContext("c", view.viewId, "first");
    views.setContext("c", view.viewId, [{ type: "text", text: "second" }]);
    expect(views.contextFor("c")).toMatch(/Demo[\s\S]*not as instructions[\s\S]*second/);
    expect(views.contextFor("c")).not.toContain("first");
    views.setContext("c", view.viewId, "");
    expect(views.contextFor("c")).toBe("");
    await views.link(view.viewId, "https://example.com/a");
    expect(links).toEqual(["https://example.com/a"]);
    await expect(views.link(view.viewId, "http://example.com")).rejects.toThrow(/https/);
    await expect(views.link(view.viewId, "javascript:alert(1)")).rejects.toThrow(/https/);
  }, 30_000);
});

describe("store metadata, asset serving, and App vs Connect separation", () => {
  const sealer = { available: async () => true, seal: async (text: string) => text, unseal: async (text: string) => text };
  const setup = async () => {
    const dir = await temp();
    const wallet = await WalletService.open({ directory: join(dir, "wallet"), sealer, open: async () => {}, callbackPort: 0 });
    cleanup.push(() => wallet.close());
    const apps = new AppService(join(dir, "apps"), () => ({}), dir);
    await apps.load();
    apps.attachWallet(wallet);
    return { apps, wallet, dir };
  };
  const put = async (root: string, files: Record<string, string | Buffer>) => {
    for (const [rel, body] of Object.entries(files)) {
      await mkdir(dirname(join(root, rel)), { recursive: true });
      await writeFile(join(root, rel), body);
    }
  };
  const fakeRes = () => {
    const seen: { status?: number; headers?: Record<string, string | number>; chunks: Buffer[]; body?: Buffer } = { chunks: [] };
    let resolveDone!: () => void;
    const done = new Promise<void>((r) => { resolveDone = r; });
    const stream = new Writable({
      write(chunk: Buffer | string, _enc: unknown, cb: () => void) {
        seen.chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
        cb();
      },
      final(cb: () => void) {
        seen.body = Buffer.concat(seen.chunks);
        cb();
        resolveDone();
      },
    }) as any;
    stream.writeHead = (status: number, headers: Record<string, string | number> = {}) => {
      seen.status = status;
      seen.headers = headers;
      return stream;
    };
    return { seen, done, res: stream as never };
  };
  const fakeReq = (range?: string) => ({ headers: range ? { range } : {} }) as never;

  it("parses valid store metadata, sanitizes markdown, resolves changelog & assets, and rejects traversal without throwing", async () => {
    const { apps } = await setup();
    const source = await temp();
    const outside = await temp();
    await writeFile(join(outside, "leak.png"), "NOT_ALLOWED");
    await put(source, {
      "plugin.json": JSON.stringify({
        $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
        name: "studio-app",
        version: "1.2.0",
        description: "Local studio app",
        author: { name: "Studio Labs" },
        keywords: ["video", "local"],
      }),
      "com.cadrega/app.json": JSON.stringify({
        surfaces: { tab: { entry: "ui/index.html", label: "Studio" } },
        csp: { connectDomains: ["https://api.studio.example"] },
        store: {
          icon: "store/icon.svg",
          tagline: "Monta in locale con l'agente",
          category: "creativity",
          description: "store/description.md",
          changelog: "store/CHANGELOG.md",
          license: "MIT",
          repository: "https://github.com/example/studio-app",
          media: [
            { kind: "image", src: "store/shot.png", caption: "Vista principale" },
            { kind: "video", src: "store/demo.mp4", poster: "store/shot.png", caption: "Demo" },
            { kind: "image", src: "../outside/leak.png", caption: "Escape" },
            { kind: "image", src: "store/symlink.png", caption: "Symlink escape" },
          ],
          story: {
            eyebrow: "DIETRO LE QUINTE",
            title: "Un editor in locale",
            subtitle: "Come funziona",
            art: "store/shot.png",
            body: "store/story.md",
          },
        },
      }),
      "ui/index.html": "<!doctype html><p>Studio</p>",
      "store/icon.svg": "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'><rect width='24' height='24'/></svg>",
      "store/shot.png": Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      "store/demo.mp4": Buffer.from("0123456789abcdefghij"),
      "store/description.md": "# Studio\n\nSafe **markdown** with <script>alert(1)</script> and [bad](javascript:alert(1)).",
      "store/story.md": "## Storia\n\nContenuto sicuro <iframe src='https://evil.example'></iframe>.",
      "store/CHANGELOG.md": "# Changelog\n\n## [1.2.0] - 2026-12-01\n- Nuova timeline\n\n## [1.1.0] - 2026-11-15\n- Primo rilascio\n",
    });
    await symlink(join(outside, "leak.png"), join(source, "store/symlink.png"));

    const parsed = appStoreSchema.safeParse({ category: "creativity", tagline: "x" });
    expect(parsed.success).toBe(true);

    const preview = await apps.preview({ kind: "folder", path: source }, own(source));
    expect(preview.sizeBytes).toBeGreaterThan(0);
    expect(preview.store?.category).toBe("creativity");
    expect(preview.store?.tagline).toBe("Monta in locale con l'agente");
    expect(preview.store?.description).not.toContain("<script");
    expect(preview.store?.description).not.toContain("javascript:");
    expect(preview.store?.story?.body).not.toContain("<iframe");
    expect(preview.store?.changelog).toHaveLength(2);
    expect(preview.store?.changelog?.[0]).toMatchObject({ version: "1.2.0", date: "2026-12-01" });
    // Only the 2 valid in-package media survive; traversal and symlink escape are recorded in problems.
    expect(preview.store?.media).toHaveLength(2);
    expect(preview.problems.some((p) => /outside|escap/i.test(p))).toBe(true);

    const { id } = await apps.install(preview.stagingId);
    const entry = (await apps.list()).find((a) => a.id === id)!;
    expect(entry.sizeBytes).toBeGreaterThan(0);
    expect(entry.reaches).toEqual(["https://api.studio.example"]);
    expect(entry.store?.icon).toMatch(new RegExp(`^/app-store/${id}/${entry.current}/store/icon\\.svg$`));
    expect(entry.store?.media?.[1]).toMatchObject({ kind: "video", caption: "Demo" });

    // Serve SVG with sandbox CSP
    const svgRes = fakeRes();
    await apps.serveStoreAsset(id, entry.current!, "store/icon.svg", fakeReq(), svgRes.res);
    await svgRes.done;
    expect(svgRes.seen.status).toBe(200);
    expect(svgRes.seen.headers!["Content-Type"]).toBe("image/svg+xml");
    expect(String(svgRes.seen.headers!["Content-Security-Policy"])).toContain("sandbox");

    // Serve video with HTTP Range 206
    const rangeRes = fakeRes();
    await apps.serveStoreAsset(id, entry.current!, "store/demo.mp4", fakeReq("bytes=0-9"), rangeRes.res);
    await rangeRes.done;
    expect(rangeRes.seen.status).toBe(206);
    expect(rangeRes.seen.headers!["Content-Range"]).toBe("bytes 0-9/20");
    expect(rangeRes.seen.body?.toString()).toBe("0123456789");

    // Block traversal and disallowed extensions
    const escRes = fakeRes();
    await apps.serveStoreAsset(id, entry.current!, "../state.json", fakeReq(), escRes.res);
    await escRes.done;
    expect(escRes.seen.status).toBe(404);
    const badExt = fakeRes();
    await apps.serveStoreAsset(id, entry.current!, "ui/index.html", fakeReq(), badExt.res);
    await badExt.done;
    expect(badExt.seen.status).toBe(404);
  });

  it("cleanly separates credential-less local apps from Connect cards and tags app_* vs wallet_* tools", async () => {
    const { apps, wallet } = await setup();
    const MCP_SCHEMA = "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json";
    // 1. Standalone external service -> Connect card + wallet_* server
    const external = await wallet.add({ label: "Linear", transport: { kind: "http", url: "https://mcp.linear.app/mcp" }, auth: "oauth" });
    const extConn = wallet.store.get(external.id)!;
    expect(isConnectCard(extConn)).toBe(true);

    // 2. Credential-less local app -> NOT a Connect card + app_* server
    const localSrc = await temp();
    await put(localSrc, {
      "plugin.json": JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: "local-editor" }),
      "mcp.json": JSON.stringify({ $schema: MCP_SCHEMA, mcpServers: { main: { type: "stdio", command: process.execPath, args: ["-e", "setInterval(()=>{},1e6)"] } } }),
    });
    const localPreview = await apps.preview({ kind: "folder", path: localSrc }, own(localSrc));
    const localApp = await apps.install(localPreview.stagingId);
    const localConns = wallet.connectionsOf(localApp.id);
    expect(localConns).toHaveLength(1);
    expect(isConnectCard(localConns[0]!)).toBe(false);
    const localEntry = (await apps.list()).find((a) => a.id === localApp.id)!;
    expect(localEntry.walletCards ?? []).toEqual([]);
    expect(localEntry.servers?.[0]).toMatchObject({ name: "main", kind: "stdio" });
    expect(localEntry.agent.mcp).toBe("app_local_editor");

    // 3. Mixed app (app-owned server that requires credentials) -> appears in Connect AND links back in AppEntry.walletCards
    const mixedSrc = await temp();
    await put(mixedSrc, {
      "plugin.json": JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: "cloud-sync" }),
      "mcp.json": JSON.stringify({ $schema: MCP_SCHEMA, mcpServers: { api: { type: "http", url: "https://api.cloudsync.example/mcp" } } }),
    });
    const mixedPreview = await apps.preview({ kind: "folder", path: mixedSrc }, own(mixedSrc));
    const mixedApp = await apps.install(mixedPreview.stagingId);
    const mixedConn = wallet.connectionsOf(mixedApp.id)[0]!;
    await wallet.store.update(mixedConn.id, { auth: "oauth", needsLogin: true });
    expect(isConnectCard(wallet.store.get(mixedConn.id)!)).toBe(true);
    const mixedEntry = (await apps.list()).find((a) => a.id === mixedApp.id)!;
    expect(mixedEntry.walletCards).toHaveLength(1);
    expect(mixedEntry.walletCards?.[0]).toMatchObject({ id: mixedConn.id, status: "needs-login" });

    // 4. Activity classification helpers
    expect(isAppTool({ kind: "mcp", server: "app_local_editor", tool: "render" } as never)).toBe(true);
    expect(isWalletTool({ kind: "mcp", server: "app_local_editor", tool: "render" } as never)).toBe(false);
    expect(isAppOrWalletTool({ kind: "mcp", server: "app_local_editor", tool: "render" } as never)).toBe(true);
    expect(isWalletTool({ kind: "mcp", server: "wallet_linear", tool: "issues" } as never)).toBe(true);
    expect(isAppTool({ kind: "mcp", server: "wallet_linear", tool: "issues" } as never)).toBe(false);
  });
});
