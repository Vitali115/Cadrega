// Settings › Providers with OpenCode (Wave 9): its card, its models, its colour chosen and given back.
// The page's real handlers on stubbed hooks, as providers-ui.review.test.ts drives them.
import { beforeEach, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ slots: [] as any[], at: 0, appearance: null as any, model: null as any }));
vi.mock("./controls", async (original) => ({
  ...await original<typeof import("./controls")>(),
  useSettingsNav: () => ({ activeTab: "", setSubView: vi.fn() }),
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
vi.mock("../models", () => ({ modelStore: () => h.model }));
vi.mock("../appearance", () => ({ appearanceStore: () => h.appearance }));
vi.mock("../ModelPicker", () => ({ ProviderMark: () => null }));
vi.mock("../CxMenu", () => ({ CxMenu: () => null }));
vi.mock("../AgentAvatar", () => ({ AgentAvatar: () => null }));
vi.mock("../AntigravitySetup", () => ({ AntigravitySetup: () => null }));
vi.mock("./ProviderVersions", () => ({ ProviderVersions: () => null }));
import { Cell } from "../../../../packages/client/src/index";
import { appearanceSchema } from "../../../../packages/contracts/src/index";
import { ProviderSettings } from "../ProviderSettings";

const model = (id: string, label: string) => ({ provider: "opencode", model: id, label, description: "", efforts: [], effort: "", fast: false, isDefault: id === "opencode/big-pickle" });
const all = (n: any): any[] => {
  if (!n || typeof n !== "object") return [];
  if (Array.isArray(n)) return n.flatMap(all);
  return [n, ...all(n.props?.children), ...all(n.props?.actions), ...all(n.props?.state)];
};
function setup(catalog: Record<string, unknown>, colors: Record<string, string> = {}) {
  const client: any = { usage: new Cell({ accounts: [] }), accountNeeds: new Cell({}), request: async (r: any) => (r.method === "accounts.list" ? [] : {}) };
  h.model = { catalog: new Cell({ models: [], errors: {}, accounts: [], ...catalog }), load: vi.fn(async () => {}) };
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
beforeEach(() => {
  h.slots = [];
  h.at = 0;
  vi.stubGlobal("window", { cadregaDesktop: {} });
});

const ready = { models: [model("opencode/big-pickle", "Big Pickle"), model("anthropic/claude-sonnet-4-5", "Claude Sonnet 4.5")] };

it("shows OpenCode as its CLI's provider, with the models of the providers it is signed in to", () => {
  const d = details(render(setup(ready)));
  expect(d.props.entry).toMatchObject({ id: "opencode:default", name: "OpenCode", ready: true });
  expect(d.props.entry.preset).toBeUndefined();
  expect(d.props.meta).toBe("OpenCode CLI · accessi dei suoi provider");
  expect(d.props.models).toBe(2);
  expect(d.props.state.props.children).toBe("Collegato");
});

it("keeps a colour chosen for it, and its own Graphite is no colour written down", () => {
  const client = setup(ready, { "claude:default": "terracotta" });
  details(render(client)).props.onColor("coral");
  expect(h.appearance.state.get().providers.colors).toMatchObject({ "opencode:default": "coral" });
  const d = details(render(client));
  expect(d.props.entry.preset?.id).toBe("coral");
  // Back to its own: its sub-agents go back to their graphite, the other accounts keep theirs.
  d.props.onColor("graphite");
  expect(h.appearance.state.get().providers.colors).not.toHaveProperty("opencode:default");
  expect(details(render(client)).props.entry.preset).toBeUndefined();
});

it("says how to install and sign in when its CLI does not answer", () => {
  const tree = render(setup({ errors: { opencode: "opencode non trovato" } }));
  const card = all(tree).find((n) => n.props?.title === "opencode non trovato" && n.props?.className === "pvx-card is-plain is-off");
  expect(card).toBeTruthy();
  const say = all(card).find((n) => n.props?.className === "pvx-card-say");
  expect(say.props.children).toBe("Installa la CLI di OpenCode da opencode.ai, accedi con «opencode providers login» e riprova.");
});
