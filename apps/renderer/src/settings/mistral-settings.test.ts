// Settings › Provider e modelli and the welcome with Mistral Vibe: its card once `vibe-acp` lists
// models (its plan, its monthly budget, its own Mistral colour giving its cats back their own coats), its row of
// «Altri provider» until then (Mistral's installer, `vibe-acp --setup`, an API key), and its place
// among the providers the welcome and the versions know. The page's real handlers on stubbed hooks,
// as opencode-settings.test.ts drives them.
import { beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => {
  const media = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  (globalThis as any).matchMedia = media;
  (globalThis as any).window = { matchMedia: media, addEventListener() {}, removeEventListener() {} };
  (globalThis as any).localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  (globalThis as any).sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  (globalThis as any).location = { search: "", hash: "" };
  return { slots: [] as any[], at: 0, appearance: null as any };
});
vi.mock("./controls", async (original) => ({
  ...await original<typeof import("./controls")>(),
  useSettingsNav: () => ({ activeTab: "", setSubView: vi.fn(), setActiveTab: vi.fn(), closeSettings: vi.fn() }),
  useSettingsToast: () => () => {},
}));
vi.mock("react", async () => ({
  ...(await vi.importActual<any>("react")),
  useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(),
  useEffect: () => {},
  useMemo: (fn: any) => fn(),
  useState: (init: any) => {
    const i = h.at++;
    if (!h.slots[i]) h.slots[i] = { value: typeof init === "function" ? init() : init };
    return [h.slots[i].value, (v: any) => (h.slots[i].value = typeof v === "function" ? v(h.slots[i].value) : v)];
  },
  useRef: (init: any) => {
    const i = h.at++;
    return h.slots[i] ?? (h.slots[i] = { current: init });
  },
}));
vi.mock("../ui", () => ({ Icon: () => null, useCell: (c: any) => c.get() }));
vi.mock("../appearance", () => ({ appearanceStore: () => h.appearance }));
vi.mock("../ModelPicker", () => ({ ProviderMark: () => null }));
vi.mock("../CxMenu", () => ({ CxMenu: () => null }));
vi.mock("../AgentAvatar", () => ({ AgentAvatar: () => null }));
vi.mock("./ProviderVersions", () => ({ ProviderVersions: () => null }));
vi.mock("@numeric-text/react", () => ({ default: () => null }));
import { Cell, Client } from "../../../../packages/client/src/index";
import { appearanceSchema, permissionModes, type ProviderVersions, type UsageSnapshot } from "../../../../packages/contracts/src/index";
import { ProviderSettings } from "../ProviderSettings";
import { providerRelief } from "../ProviderRelief";
import { modelStore } from "../models";
import { providerUpdates } from "../notch/updates";
import { OTHERS, ORDER, vendorName } from "../onboarding/providerSteps";
import { permissionsAt } from "../onboarding/defaultPermissions";
import { version, versions } from "../test/onboardingFixtures";
import { BINARY_PROVIDERS, MISTRAL_SETUP, PLAN_NAMES, REAL_PROVIDERS, cliCommand, installCommandOf, isBinaryProvider, loginCommandOf, providerName } from "./cliParts";
import { limitLines } from "./providerCards";

const model = (id: string, label: string) => ({ provider: "mistral", model: id, label, description: "", efforts: ["off", "low", "medium", "high", "max"], effort: "medium", fast: false, isDefault: id === "devstral-2" });
const all = (n: any): any[] => {
  if (!n || typeof n !== "object") return [];
  if (Array.isArray(n)) return n.flatMap(all);
  return [n, ...all(n.props?.children), ...all(n.props?.actions)];
};
const words = (n: any): string => (n == null || typeof n === "boolean" ? "" : typeof n !== "object" ? String(n) : Array.isArray(n) ? n.map(words).join("") : words(n.props?.children));
/** Mistral Vibe's monthly allowance as its adapter reports it (`_account/read`, mistral-protocol.ts). */
const budget = (plan: string | undefined, usedPercent = 37): UsageSnapshot => ({
  accounts: [
    {
      instanceId: "mistral:default",
      provider: "mistral",
      limits: { checkedAt: Date.UTC(2026, 11, 18, 9), source: "probe", windows: [{ id: "budget", kind: "monthly", usedPercent, windowMinutes: 30 * 24 * 60, resetsAt: Date.UTC(2027, 0, 1) }], ...(plan ? { plan } : {}) },
      tokens: null,
    },
  ],
  scannedAt: null,
  scanning: false,
  timeZone: "Europe/Rome",
});
function setup(catalog: Record<string, unknown>, colors: Record<string, string> = {}, known: ProviderVersions = versions([]), usage?: UsageSnapshot) {
  const client = new Client({ request: async (r: any) => (r.method === "accounts.list" ? [] : null), subscribe: () => () => {} } as never);
  const store = modelStore(client);
  store.catalog.set({ models: [], errors: {}, accounts: [], ...catalog } as never);
  store.readState.set("read");
  providerUpdates(client).versions.set(known);
  if (usage) client.usage.set(usage);
  h.appearance = {
    state: new Cell(appearanceSchema.parse({ providers: { order: [], colors, hidden: [], subagentTint: true } })),
    update(change: any) {
      this.state.set({ ...this.state.get(), ...change });
    },
  };
  return client;
}
const render = (client: any) => {
  h.at = 0;
  return ProviderSettings({ client, initialAccount: "mistral:default" });
};
const details = (tree: any) => all(tree).find((n) => n.type?.name === "Details");
const rows = (tree: any) => all(tree).filter((n) => n.props?.["data-card"] !== undefined);
/** Mistral's row of «Altri provider», drawn. */
const unconfigured = (tree: any) => {
  const line = all(tree).find((n) => n.type?.name === "ProviderSetupRow" && n.props.provider === "mistral");
  return line && { props: line.props, drawn: line.type(line.props) };
};
const ready = { models: [model("devstral-2", "Devstral 2"), model("mistral-medium-3.5", "Mistral Medium 3.5")] };
beforeEach(() => {
  h.slots = [];
  h.at = 0;
  (window as any).cadregaDesktop = { platform: "darwin" };
});

describe("Mistral Vibe among the providers", () => {
  it("is a real provider of its own command, named Mistral Vibe, after OpenCode", () => {
    expect(REAL_PROVIDERS).toEqual(["claude", "codex", "antigravity", "opencode", "mistral", "grok", "meta"]);
    expect(providerName("mistral")).toBe("Mistral Vibe");
    expect(PLAN_NAMES.mistral).toBe("Mistral");
    // Its command is `vibe-acp`, found on disk and chosen like OpenCode's (contracts BinaryProvider).
    expect(BINARY_PROVIDERS).toContain("mistral");
    expect(isBinaryProvider("mistral")).toBe(true);
  });

  it("is in the welcome's other providers, signed in from its own command, by Mistral AI", () => {
    expect(OTHERS).toEqual(["opencode", "mistral", "grok", "meta"]);
    expect(ORDER).toContain("mistral");
    expect(vendorName("mistral")).toBe("Mistral AI");
    // Its satin «M» in relief, the welcome's and Settings' badge (assets/providers/mistral.png).
    expect(providerRelief("mistral")).toMatch(/mistral(\.[\w-]+)?\.png/);
  });

  it("starts new chats at the level asked in the welcome, in Vibe's own three modes", () => {
    expect(permissionModes("mistral").map((m) => m.id)).toEqual(["ask", "acceptEdits", "fullAccess"]);
    expect(permissionsAt("acceptEdits")?.mistral).toBe("acceptEdits");
    expect(permissionsAt("fullAccess")?.mistral).toBe("fullAccess");
    expect(permissionsAt("ask")).toBeUndefined();
  });

  it("has Mistral's own installer and `vibe-acp --setup` where the core names no command, and the core's first", () => {
    expect(MISTRAL_SETUP).toEqual({ install: "curl -LsSf https://mistral.ai/vibe/install.sh | bash", signIn: "vibe-acp --setup", apiKey: "MISTRAL_API_KEY" });
    const bare = version("mistral", "Mistral Vibe");
    expect(installCommandOf("mistral", bare)).toBe(MISTRAL_SETUP.install);
    expect(installCommandOf("mistral", undefined)).toBe(MISTRAL_SETUP.install);
    expect(loginCommandOf("mistral", bare)).toBe(MISTRAL_SETUP.signIn);
    expect(cliCommand(bare)).toBe(MISTRAL_SETUP.install);
    const core = version("mistral", "Mistral Vibe", { installCommand: "uv tool install mistral-vibe", loginCommand: "vibe-acp --setup" });
    expect(installCommandOf("mistral", core)).toBe("uv tool install mistral-vibe");
    expect(cliCommand(core)).toBe("uv tool install mistral-vibe");
    // Nobody else borrows Mistral's commands.
    expect(installCommandOf("opencode", version("opencode", "OpenCode"))).toBeUndefined();
    expect(loginCommandOf("grok", version("grok", "Grok"))).toBeUndefined();
  });

  it("calls its one window its monthly budget, whatever its kind", () => {
    const [line] = limitLines(budget("Pro").accounts[0]!.limits);
    expect(line).toMatchObject({ label: "Budget", used: 37 });
    expect(limitLines({ ...budget("Pro").accounts[0]!.limits!, windows: [{ id: "budget", kind: "other", usedPercent: 12 }] })[0]!.label).toBe("Budget");
    // The others keep their names.
    expect(limitLines({ checkedAt: 0, source: "probe", windows: [{ id: "credits", kind: "other", usedPercent: 3 }] })[0]!.label).toBe("Credits");
  });
});

describe("Mistral Vibe in Settings › Provider e modelli", () => {
  it("shows its card with its plan, its budget and its models once vibe-acp lists them", () => {
    const tree = render(setup(ready, {}, versions([]), budget("Pro")));
    const d = details(tree);
    expect(d.props.entry).toMatchObject({ id: "mistral:default", provider: "mistral", name: "Mistral Vibe", ready: true });
    // No colour written down: its card wears its own Mistral colour, its cats their own coats.
    expect(d.props.entry.preset).toBeUndefined();
    expect(d.props.identity).toBe("CLI del Mac");
    // Its plan, read from its `_account/read`: «Mistral Pro».
    expect(d.props.caption).toBe("Mistral Pro");
    expect(d.props.models).toBe(2);
    expect(d.props.limits).toEqual([{ label: "Budget", used: 37, resetsAt: Date.UTC(2027, 0, 1) }]);
    const row = rows(tree).find((r) => r.props["data-account"] === "mistral:default");
    expect(row.props["data-state"]).toBe("ready");
    expect(words(all(row).find((n) => n.props?.className === "pvx-copy"))).toBe("Mistral VibeMistral Pro");
    // Its budget's ticks on its card, named in the page's language.
    const meters = all(row).filter((n) => n.type?.name === "Meter");
    expect(meters.map((n) => n.props.line.label)).toEqual(["Budget"]);
    expect(words(meters[0].type(meters[0].props))).toContain("Budget mensile");
    expect(unconfigured(tree)).toBeUndefined();
  });

  it("says an API key where Vibe runs on one, never a plan", () => {
    const d = details(render(setup(ready, {}, versions([]), budget("api_key"))));
    expect(d.props.caption).toBe("Chiave API · Mistral");
    expect(d.props.identity).toBe("Chiave API di Mistral");
  });

  it("gives its cats back their own coats when its own Mistral colour is chosen again", () => {
    const client = setup(ready);
    details(render(client)).props.onColor("aqua");
    expect(h.appearance.state.get().providers.colors).toEqual({ "mistral:default": "aqua" });
    expect(details(render(client)).props.entry.preset?.id).toBe("aqua");
    // Coral is now a colour like any other, written down.
    details(render(client)).props.onColor("coral");
    expect(h.appearance.state.get().providers.colors).toEqual({ "mistral:default": "coral" });
    expect(details(render(client)).props.entry.preset?.id).toBe("coral");
    // Its own swatch, Mistral, writes nothing down: the card's orange, the cats' coats.
    details(render(client)).props.onColor("mistral");
    expect(h.appearance.state.get().providers.colors).toEqual({});
    expect(details(render(client)).props.entry.preset).toBeUndefined();
  });

  it("names Mistral its own colour among the swatches, and says its cats keep their coats", () => {
    const tree = render(setup(ready));
    const d = details(tree);
    const swatches = all(d.type(d.props)).find((n) => n.type?.name === "Swatches");
    expect(swatches.props).toMatchObject({ value: "mistral", original: "mistral", provider: "Mistral Vibe" });
    const drawn = all(swatches.type(swatches.props)).filter((n) => n.props?.role === "radio");
    expect(drawn.map((n) => n.props["data-swatch"])).toEqual(["violet", "blue", "aqua", "green", "sage", "amber", "mistral", "terracotta", "coral", "pink", "graphite"]);
    const own = drawn.find((n) => n.props["data-swatch"] === "mistral");
    expect(own.props).toMatchObject({ "aria-checked": true, "aria-label": "Mistral, originale di Mistral Vibe" });
    expect(own.props.style.background).toBe("linear-gradient(135deg,#fa500f 0%,#ff8205 62%,#ffd800 100%)");
    const line = all(d.type(d.props)).find((n) => n.props?.["data-detail-line"] === "color");
    expect(words(line)).toContain("Mistral è il colore originale di Mistral Vibe. I subagenti mantengono i loro mantelli: nero, bianco, giallo, arancione e altri.");
    expect(words(line)).not.toContain("grafite");
  });

  it("says how to install it with Mistral's installer, then how to sign in, with an API key as the other way", () => {
    // Not on this computer, and the core names no command for it: Mistral's own installer.
    let tree = render(setup({ errors: { mistral: "vibe-acp non trovato" } }, {}, versions([version("mistral", "Mistral Vibe")])));
    expect(rows(tree)).toHaveLength(0);
    let line = unconfigured(tree)!;
    expect(line.drawn.props).toMatchObject({ "data-cli-row": "mistral", "data-state": "missing", className: "pvx-prow" });
    expect(words(all(line.drawn).find((n) => n.type === "b"))).toBe("Mistral Vibe");
    expect(all(line.drawn).filter((n) => n.type?.name === "CommandPill").map((n) => n.props.command)).toEqual([MISTRAL_SETUP.install]);
    expect(all(line.drawn).some((n) => n.props?.["data-cli-key-way"])).toBe(false);

    // Installed, signed in to nothing yet: `vibe-acp --setup`, and the API key's way beside it.
    h.slots = [];
    tree = render(setup({ errors: { mistral: "Not signed in" } }, {}, versions([version("mistral", "Mistral Vibe", { installed: "2.1.0", latest: "2.1.0", binaryPath: "/Users/me/.local/bin/vibe-acp" })])));
    line = unconfigured(tree)!;
    expect(line.drawn.props).toMatchObject({ "data-cli-row": "mistral", "data-state": "auth" });
    expect(all(line.drawn).filter((n) => n.type?.name === "CommandPill").map((n) => n.props.command)).toEqual([MISTRAL_SETUP.signIn]);
    const key = all(line.drawn).find((n) => n.props?.["data-cli-key-way"] === "mistral");
    expect(words(key)).toContain("MISTRAL_API_KEY");
    expect(words(key)).toContain("vibe-acp --setup");
    // Its command's copies can be chosen, as OpenCode's: `vibe-acp` is a binary provider.
    expect(all(line.drawn).filter((n) => n.type?.name === "CliAdvanced").map((n) => n.props.v.provider)).toEqual(["mistral"]);
  });
});
