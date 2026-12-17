// Settings › Provider e modelli with OpenCode (Wave 9): its row, its models, its colour chosen and
// given back, and what the page says when its CLI is not there. The page's real handlers on stubbed
// hooks, as providers-ui.review.test.ts drives them: the page's state is React's (stubbed by slot),
// the catalog, the versions and the engine are the real stores' over a real Client.
import { beforeEach, expect, it, vi } from "vitest";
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
  // The modal's toast is a context of React's: outside one, saying something does nothing.
  useSettingsToast: () => () => {},
}));
vi.mock("react", async () => ({
  ...(await vi.importActual<any>("react")),
  // The language of the moment (i18n.ts `useT`), read once: no store to subscribe to here.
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
import { appearanceSchema, type ProviderVersions } from "../../../../packages/contracts/src/index";
import { ProviderSettings, providerRows } from "../ProviderSettings";
import { providerEntries } from "../providers";
import { modelStore } from "../models";
import { providerUpdates } from "../notch/updates";
import { version, versions } from "../test/onboardingFixtures";

const model = (id: string, label: string) => ({ provider: "opencode", model: id, label, description: "", efforts: [], effort: "", fast: false, isDefault: id === "opencode/big-pickle" });
const all = (n: any): any[] => {
  if (!n || typeof n !== "object") return [];
  if (Array.isArray(n)) return n.flatMap(all);
  return [n, ...all(n.props?.children), ...all(n.props?.actions)];
};
/** The words a drawn part says, in order. */
const words = (n: any): string => (n == null || typeof n === "boolean" ? "" : typeof n !== "object" ? String(n) : Array.isArray(n) ? n.map(words).join("") : words(n.props?.children));
function setup(catalog: Record<string, unknown>, colors: Record<string, string> = {}, known: ProviderVersions = versions([])) {
  const client = new Client({ request: async (r: any) => (r.method === "accounts.list" ? [] : null), subscribe: () => () => {} } as never);
  const store = modelStore(client);
  store.catalog.set({ models: [], errors: {}, accounts: [], ...catalog } as never);
  store.readState.set("read");
  providerUpdates(client).versions.set(known);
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
  return ProviderSettings({ client, initialAccount: "opencode:default" });
};
const details = (tree: any) => all(tree).find((n) => n.type?.name === "Details");
const rows = (tree: any) => all(tree).filter((n) => n.props?.["data-card"] !== undefined);
/** OpenCode's row of «Altri provider», drawn: what the page says of a provider that is not there. */
const unconfigured = (tree: any) => {
  const line = all(tree).find((n) => n.type?.name === "ProviderSetupRow" && n.props.provider === "opencode");
  return line && { props: line.props, drawn: line.type(line.props) };
};
beforeEach(() => {
  h.slots = [];
  h.at = 0;
  (window as any).cadregaDesktop = { platform: "darwin" };
});

const ready = { models: [model("opencode/big-pickle", "Big Pickle"), model("anthropic/claude-sonnet-4-5", "Claude Sonnet 4.5")] };

it("shows OpenCode as its CLI's provider, with the models of the providers it is signed in to", () => {
  const tree = render(setup(ready));
  const d = details(tree);
  expect(d.props.entry).toMatchObject({ id: "opencode:default", name: "OpenCode", ready: true });
  expect(d.props.entry.preset).toBeUndefined();
  // No account of Cadrega's behind it: its sign-in is its CLI's, said by the provider's one name.
  expect(d.props.entry.account).toBeUndefined();
  expect(d.props.identity).toBe("CLI del Mac");
  expect(d.props.caption).toBe("CLI del Mac");
  expect(d.props.models).toBe(2);
  expect(d.props.state).toEqual({ word: "Pronto", tone: "on", ok: true });
  // Its card of the list, said as the Mac's own CLI; nothing of it waits under «Altri provider».
  const row = rows(tree).find((r) => r.props["data-account"] === "opencode:default");
  expect(row.props["data-state"]).toBe("ready");
  expect(words(all(row).find((n) => n.props?.className === "pvx-copy"))).toBe("OpenCodeCLI del Mac");
  expect(unconfigured(tree)).toBeUndefined();
});

it("keeps a colour chosen for it, and its own Graphite is no colour written down", () => {
  // Claude's own sign-in beside it, in a colour the person chose.
  const claude = { id: "claude:default", name: "Claude", provider: "claude", kind: "account", managed: false, enabled: true, state: "connected" };
  const client = setup({ models: [...ready.models, { ...model("fable", "Fable"), provider: "claude" }], accounts: [claude] }, { "claude:default": "aqua" });
  expect(details(render(client)).props.entry.id).toBe("opencode:default");
  details(render(client)).props.onColor("coral");
  expect(h.appearance.state.get().providers.colors).toEqual({ "claude:default": "aqua", "opencode:default": "coral" });
  const d = details(render(client));
  expect(d.props.entry.preset?.id).toBe("coral");
  // Back to its own: its sub-agents go back to their graphite, the other accounts keep theirs.
  d.props.onColor("graphite");
  expect(h.appearance.state.get().providers.colors).toEqual({ "claude:default": "aqua" });
  expect(details(render(client)).props.entry.preset).toBeUndefined();
});

it("says how to install and sign in when its CLI does not answer", () => {
  // The card that said «Installa la CLI di OpenCode…» is gone: a provider that is not there is no card
  // of the list, it is a row of «Altri provider» that says where it stands and the command to run.
  const errors = { opencode: "opencode non trovato" };
  // Not on this computer, and not Cadrega's to install: its install command, to copy.
  let client = setup({ errors }, {}, versions([version("opencode", "OpenCode", { installCommand: "npm install -g opencode-ai@latest", loginCommand: "opencode providers login" })]));
  let tree = render(client);
  expect(providerRows(providerEntries(modelStore(client).catalog.get(), h.appearance.state.get().providers)).unconfigured).toContain("opencode");
  expect(rows(tree)).toHaveLength(0);
  expect(details(tree)).toBeUndefined();
  let line = unconfigured(tree)!;
  expect(line.props).toMatchObject({ provider: "opencode" });
  expect(line.drawn.props).toMatchObject({ "data-cli-row": "opencode", "data-state": "missing", className: "pvx-prow" });
  expect(words(all(line.drawn).find((n) => n.type === "b"))).toBe("OpenCode");
  expect(words(all(line.drawn).find((n) => n.props?.className === "pvx-prow-say"))).toBe("Installazione dal Terminale");
  expect(words(all(line.drawn).find((n) => n.props?.className === "pvx-byhand")?.props.children[0])).toBe("Installa OpenCode dal Terminale con questo comando. Poi torna qui e premi «Ricontrolla».");
  expect(all(line.drawn).filter((n) => n.type?.name === "CommandPill").map((n) => n.props.command)).toEqual(["npm install -g opencode-ai@latest"]);
  expect(all(line.drawn).some((n) => n.props?.["data-cli-act"] === "install" || n.props?.["data-cli-act"] === "signin")).toBe(false);

  // Installed, but it lists no model: signed in from its own CLI, with the command for it and
  // what the catalog said of it on the state's own tip.
  h.slots = [];
  client = setup({ errors }, {}, versions([version("opencode", "OpenCode", { installed: "1.4.23", binaryPath: "/usr/local/bin/opencode", installCommand: "npm install -g opencode-ai@latest", loginCommand: "opencode providers login" })]));
  tree = render(client);
  expect(rows(tree)).toHaveLength(0);
  line = unconfigured(tree)!;
  expect(line.drawn.props).toMatchObject({ "data-cli-row": "opencode", "data-state": "auth", className: "pvx-prow" });
  const say = all(line.drawn).find((n) => n.props?.className === "pvx-prow-say");
  expect(words(say)).toBe("Accesso dal Terminale");
  expect(say.props.title).toBe("opencode non trovato");
  expect(all(line.drawn).filter((n) => n.type?.name === "CommandPill").map((n) => n.props.command)).toEqual(["opencode providers login"]);
  // «Configura» opens what there is to do; under it «Ricontrolla», once the command was run in a terminal,
  // and the command's copies, for when Cadrega is running another copy than the one signed in.
  expect(all(line.drawn).filter((n) => n.props?.["data-cli-act"]).map((n) => n.props["data-cli-act"])).toEqual(["configure", "retry"]);
  expect(all(line.drawn).filter((n) => n.type?.name === "CliAdvanced").map((n) => [n.props.v.provider, n.props.withCommand])).toEqual([["opencode", false]]);
});
