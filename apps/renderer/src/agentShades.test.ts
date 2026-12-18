import { describe, expect, it } from "vitest";
import { appearanceSchema } from "@cadrega/contracts";
import { DOT, MIN_CONTRAST, PAGE, apart, contrast, dotInk, luminance, shades, type Shade } from "./agentShades";
import { NATIVE_PRESETS, PRESETS, agentPreset, cardPreset, presetById } from "./providers";

describe("the sub-agents' shades of an account's colour", () => {
  for (const preset of PRESETS)
    for (const mode of ["dark", "light"] as const)
      it(`${preset.name}, ${mode}: twelve shades, each at least 3:1 on the page`, () => {
        const base = mode === "dark" ? preset.mark : preset.light.mark;
        const list = shades(base, mode);
        expect(list).toHaveLength(12);
        for (const s of list)
          for (const colour of [s.fill, s.from, s.to]) {
            expect(colour).toMatch(/^#[0-9a-f]{6}$/);
            expect(contrast(colour, PAGE[mode])).toBeGreaterThanOrEqual(MIN_CONTRAST);
          }
        // Apart from one another: the agents of a chat do not share one colour.
        expect(new Set(list.map((s) => s.fill)).size).toBeGreaterThanOrEqual(preset.id === "graphite" ? 6 : 10);
      });

  it("is the same every time: a mark keeps its shade while the colour stays", () => {
    expect(shades("#c6785c", "dark")).toEqual(shades("#c6785c", "dark"));
  });

  it("follows the colour when it changes", () => {
    expect(shades(presetById("violet")!.mark, "dark")[0]!.fill).not.toBe(shades(presetById("amber")!.mark, "dark")[0]!.fill);
  });

  it("measures contrast as WCAG does", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#141414", "#141414")).toBeCloseTo(1, 5);
  });

  it("keeps a shape's centre readable: white where it reads, dark where the shade is too light", () => {
    for (const preset of PRESETS)
      for (const [base, mode] of [[preset.mark, "dark"], [preset.light.mark, "light"]] as const)
        for (const shade of shades(base, mode)) {
          const middle = (luminance(shade.from) + luminance(shade.to)) / 2;
          const ink = dotInk(shade);
          const white = 1.05 / (middle + 0.05);
          if (ink === DOT.light) expect(white).toBeGreaterThanOrEqual(DOT.contrast);
          else expect((middle + 0.05) / (luminance(DOT.dark) + 0.05)).toBeGreaterThanOrEqual(DOT.contrast);
        }
    // Graphite in the dark theme, the case white could not be seen on: dark throughout.
    expect(shades(presetById("graphite")!.mark, "dark").map(dotInk)).toEqual(Array(12).fill(DOT.dark));
    // Violet in the light theme: white, as before the switch.
    expect(new Set(shades(presetById("violet")!.light.mark, "light").map(dotInk))).toEqual(new Set([DOT.light]));
  });

  it("gives every provider a colour, chosen or its own (Grok graphite, Meta blue)", () => {
    expect(cardPreset({ provider: "grok" })?.id).toBe("graphite");
    expect(cardPreset({ provider: "meta" })?.id).toBe("blue");
    expect(cardPreset({ provider: "codex", preset: presetById("aqua") })?.id).toBe("aqua");
    for (const id of Object.values(NATIVE_PRESETS)) expect(presetById(id)).toBeDefined();
  });

  it("keeps OpenCode's sub-agents in their own graphite until the person chooses its account a colour", () => {
    // Its card and its picker wear Graphite, its monochrome mark's.
    expect(cardPreset({ provider: "opencode" })?.id).toBe("graphite");
    // Its sub-agents take no provider preset: Graphite's shades would flatten their twelve into greys.
    expect(agentPreset({ provider: "opencode" })).toBeUndefined();
    expect(agentPreset({ provider: "opencode", preset: presetById("coral") })?.id).toBe("coral");
    // Every other provider's sub-agents take what its card wears, as before.
    for (const provider of ["codex", "claude", "grok", "meta", "antigravity", "demo"]) expect(agentPreset({ provider })).toEqual(cardPreset({ provider }));
  });

  it("keeps Mistral's cats in their own coats until the person chooses its account a colour", () => {
    // Its card and its picker wear Mistral, its logo's orange; its cats no preset's shades.
    expect(cardPreset({ provider: "mistral" })?.id).toBe("mistral");
    expect(agentPreset({ provider: "mistral" })).toBeUndefined();
    expect(agentPreset({ provider: "mistral", preset: presetById("aqua") })?.id).toBe("aqua");
    expect(agentPreset({ provider: "mistral", preset: presetById("mistral") })?.id).toBe("mistral");
  });

  it("measures how far apart two colours look in OKLab", () => {
    expect(apart("#ffc800", "#ffc800")).toBe(0);
    expect(apart("#000000", "#ffffff")).toBeCloseTo(1, 6);
    expect(apart("#ffd800", "#ffc800")).toBeCloseTo(apart("#ffc800", "#ffd800"), 12);
    // Mistral's yellow and the gold of its cats' bell look alike; its white cat and the gold do not.
    expect(apart("#FFD800", "#FFC800")).toBeLessThan(0.05);
    expect(apart("#F5F4EF", "#FFC800")).toBeGreaterThan(0.15);
  });
});

describe("the switch in the appearance file", () => {
  it("is off in a file from before it, and the rest of the providers' choices stay", () => {
    const old = appearanceSchema.parse({ theme: "light", providers: { order: ["codex:default", "claude:default"], colors: { "codex:default": "aqua" }, hidden: ["meta:default"] } });
    expect(old.providers).toEqual({ order: ["codex:default", "claude:default"], colors: { "codex:default": "aqua" }, hidden: ["meta:default"], subagentTint: false });
    expect(appearanceSchema.parse({}).providers.subagentTint).toBe(false);
  });
  it("keeps it on once chosen", () => {
    expect(appearanceSchema.parse({ providers: { subagentTint: true } }).providers.subagentTint).toBe(true);
  });
});

// The native shell's port (apps/shell/src/timeline/worklog/tint.rs) is held to this function and
// to the colours agentTintWatch.ts gives accounts, through one fixture written from here
// (`CADREGA_WRITE_FIXTURES=1`, or when it is missing) and read by its Rust tests.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { providerEntries, type ProviderPrefs } from "./providers";
import type { ModelCatalog } from "@cadrega/contracts";

const FIXTURE = new URL("../../shell/src/timeline/worklog/agent-shades.json", import.meta.url);

/** The preset agentTintWatch.ts tints a chat's sub-agents with: none for OpenCode's and Mistral's own palettes. */
function presetFor(catalog: ModelCatalog, prefs: ProviderPrefs, chat: { provider: string; providerInstanceId?: string } | undefined, provider: string) {
  const colours = new Map<string, string>();
  for (const e of providerEntries(catalog, prefs)) {
    const preset = agentPreset(e);
    if (preset) colours.set(e.id, preset.id);
  }
  const kind = chat?.provider ?? provider;
  const id = chat ? (chat.providerInstanceId ?? `${chat.provider}:default`) : `${kind}:default`;
  return (presetById(colours.get(id)) ?? agentPreset({ provider: kind }))?.id ?? null;
}

// Sol's review of 6d1db0b3 (review-tests/tint-review.test.ts, «exports extra web/native parity
// cases»): 160 more colours, and accounts past the ten colours, of an unknown provider, coloured
// outside the palette or removed. Adapted: written into the fixture's `review` rather than a file
// of its own; the generator is Sol's.
function reviewCases() {
  const values: { base: string; mode: "dark" | "light"; shades: Shade[]; inks: string[] }[] = [];
  let seed = 7919;
  for (let i = 0; i < 80; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const base = "#" + (seed & 0xffffff).toString(16).padStart(6, "0");
    for (const mode of ["dark", "light"] as const) values.push({ base, mode, shades: shades(base, mode), inks: shades(base, mode).map(dotInk) });
  }
  const catalogs = [
    { models: [], errors: { mystery: "unknown" }, accounts: [] },
    { models: [], errors: {}, accounts: [...Array.from({ length: 15 }, (_, i) => ({ id: `codex:work${i}`, provider: "codex", name: "synthetic" })), { id: "mystery:work", provider: "mystery", name: "unknown" }] },
  ];
  const accounts = catalogs.map((catalog) => {
    const prefs = { order: [], hidden: [], colors: { "codex:work1": "outside-palette", "codex:work2": "green" }, subagentTint: true };
    const entries = providerEntries(catalog as unknown as ModelCatalog, prefs as ProviderPrefs);
    const kinds = ["codex", "claude", "grok", "meta", "antigravity", "demo", "mystery"];
    const checks = [...entries.map((e) => ({ id: e.id, provider: e.provider as string })), ...kinds.map((provider) => ({ id: provider + ":removed", provider }))].map((c) => {
      const entry = entries.find((e) => e.id === c.id);
      return { ...c, preset: (entry ? cardPreset(entry) : cardPreset({ provider: c.provider } as Parameters<typeof cardPreset>[0]))?.id ?? null };
    });
    return { catalog, prefs, checks };
  });
  return { shades: values, accounts };
}

function fixture() {
  const review = reviewCases();
  const bases = [...PRESETS.flatMap((p) => [{ base: p.mark, mode: "dark" as const }, { base: p.light.mark, mode: "light" as const }])];
  for (const base of ["#141414", "#ffffff", "#808080", "#ff0000", "#0a0a0a", "#f5f5f5", "#7fffd4"])
    for (const mode of ["dark", "light"] as const) bases.push({ base, mode });
  const prefs = (colors: Record<string, string> = {}): ProviderPrefs => ({ ...appearanceSchema.parse({}).providers, colors, subagentTint: true });
  const catalog = (accounts: { id: string; provider: string; name: string }[] = [], errors: Record<string, string> = {}): ModelCatalog =>
    ({ models: [], errors, accounts, accountErrors: {} }) as unknown as ModelCatalog;
  const cases = [
    { catalog: catalog(), prefs: prefs(), chats: [
      { provider: "claude", chat: { provider: "claude" } },
      { provider: "codex", chat: { provider: "codex" } },
      { provider: "demo", chat: { provider: "demo" } },
      { provider: "grok", chat: null },
      { provider: "meta", chat: null },
    ] },
    { catalog: catalog([
        { id: "codex:default", provider: "codex", name: "Codex" },
        { id: "codex:work", provider: "codex", name: "Work" },
        { id: "codex:home", provider: "codex", name: "Home" },
        { id: "claude:default", provider: "claude", name: "Claude" },
        { id: "claude:team", provider: "claude", name: "Team" },
        { id: "antigravity:default", provider: "antigravity", name: "Antigravity" },
      ], { grok: "not signed in" }),
      prefs: prefs({ "codex:work": "green", "antigravity:default": "coral" }),
      chats: [
        { provider: "codex", chat: { provider: "codex", providerInstanceId: "codex:home" } },
        { provider: "codex", chat: { provider: "codex", providerInstanceId: "codex:work" } },
        { provider: "codex", chat: { provider: "codex" } },
        { provider: "claude", chat: { provider: "claude", providerInstanceId: "claude:team" } },
        { provider: "claude", chat: { provider: "claude" } },
        { provider: "antigravity", chat: { provider: "antigravity" } },
        { provider: "grok", chat: { provider: "grok" } },
        { provider: "codex", chat: null },
      ] },
    // Mistral Vibe and OpenCode with no colour chosen: no shades, their own palettes (`null`).
    { catalog: catalog([], { mistral: "not signed in", opencode: "not signed in" }), prefs: prefs(), chats: [
      { provider: "mistral", chat: { provider: "mistral" } },
      { provider: "mistral", chat: null },
      { provider: "opencode", chat: { provider: "opencode" } },
      { provider: "claude", chat: { provider: "claude" } },
    ] },
    // A colour chosen for Mistral Vibe's account: its cats take that colour's shades.
    { catalog: catalog([], { mistral: "not signed in" }), prefs: prefs({ "mistral:default": "pink" }), chats: [
      { provider: "mistral", chat: { provider: "mistral" } },
      { provider: "mistral", chat: { provider: "mistral", providerInstanceId: "mistral:default" } },
      { provider: "mistral", chat: null },
    ] },
  ];
  return {
    // The centre's rule, and the centre each shade wears by it (avatar.rs reads both).
    dot: DOT,
    // The presets as tint.rs lists them, Mistral's own among them.
    presets: PRESETS.map((p) => ({ id: p.id, mark: p.mark, light: p.light.mark })),
    // How far apart colours look (tint.rs `apart`): every base against the gold of Mistral's
    // bell, and the review's colours two by two.
    apart: [
      ...bases.map(({ base }) => [base, "#ffc800"] as const),
      ...review.shades.filter((_, i) => i % 2 === 0).map((c, i, all) => [c.base, all[(i + 1) % all.length]!.base] as const),
    ].map(([a, b]) => ({ a, b, d: apart(a, b) })),
    review,
    shades: bases.map(({ base, mode }) => ({ base, mode, shades: shades(base, mode), inks: shades(base, mode).map(dotInk) })),
    accounts: cases.map(({ catalog, prefs, chats }) => ({
      catalog,
      prefs,
      chats: chats.map((c) => ({ ...c, preset: presetFor(catalog, prefs, c.chat ?? undefined, c.provider) })),
    })),
  };
}

it("the native shell's fixture is these shades and these accounts' colours", () => {
  const made = JSON.parse(JSON.stringify(fixture()));
  if (process.env.CADREGA_WRITE_FIXTURES === "1" || !existsSync(FIXTURE)) writeFileSync(FIXTURE, JSON.stringify(made, null, 1) + "\n");
  expect(JSON.parse(readFileSync(FIXTURE, "utf8"))).toEqual(made);
  // Two accounts of one provider wear two colours; an account the person coloured keeps it.
  const second = made.accounts[1].chats;
  expect(second.map((c: { preset: string }) => c.preset)).toEqual(["aqua", "green", "violet", "pink", "terracotta", "coral", "graphite", "violet"]);
  // Mistral's and OpenCode's sub-agents keep their own palettes until a colour is chosen.
  expect(made.accounts[2].chats.map((c: { preset: string | null }) => c.preset)).toEqual([null, null, null, "terracotta"]);
  expect(made.accounts[3].chats.map((c: { preset: string | null }) => c.preset)).toEqual(["pink", "pink", "pink"]);
  expect(made.presets.map((p: { id: string }) => p.id)).toContain("mistral");
});
