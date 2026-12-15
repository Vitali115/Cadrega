/**
 * The Riepilogo's layout (prefs.rs on the web): its reading and writing, the drop and the keyboard's
 * move, its keeping in `localStorage` (and its calm when storage refuses), the dragged band's corners
 * (top only first in the card, 0 between blocks, bottom only last) and the drop line's ink (white on
 * the dark card, #262626 on the light one, never the accent).
 */
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  allHidden,
  BAND_RADIUS,
  bandCorners,
  bandRadius,
  DEFAULT_PREFS,
  dropAt,
  isDefaultPrefs,
  layoutCell,
  loadPrefs,
  moveBy,
  prefsFromJson,
  prefsToJson,
  resetLayoutForTests,
  savePrefs,
  sectionFromKey,
  SECTIONS,
  SECTION_TITLES,
  setLayout,
  slotAt,
  STORAGE_KEY,
  toggleSection,
  visibleSections,
  type SectionKey,
  type SectionPrefs,
} from "./prefs";
import { SectionBlock } from "./Section";

const prefs = (order: SectionKey[], hidden: SectionKey[] = []): SectionPrefs => ({ order, hidden: new Set(hidden) });
const memory = () => {
  const kept = new Map<string, string>();
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), kept };
};

afterEach(() => {
  resetLayoutForTests();
  vi.unstubAllGlobals();
});

describe("the sections", () => {
  it("come in the native card's own order, with its titles", () => {
    expect([...SECTIONS]).toEqual(["work", "plan", "orchestra", "agents", "pullRequests", "servers", "processes", "routines", "artifacts", "apps"]);
    expect(SECTIONS.map((s) => SECTION_TITLES[s])).toEqual(["Obiettivo", "Piano", "Orchestra", "Subagenti", "Pull request", "Server", "Processi in background", "Routine", "Artefatti", "App"]);
  });
  it("read the old «Media» and «Widget» as «Artefatti», and pass over a name no section has", () => {
    expect(sectionFromKey("media")).toBe("artifacts");
    expect(sectionFromKey("widgets")).toBe("artifacts");
    expect(sectionFromKey("nothing")).toBeNull();
    expect(sectionFromKey(3)).toBeNull();
  });
});

describe("a saved layout", () => {
  it("is the card's own order with nothing hidden when missing, unreadable or of another shape", () => {
    for (const text of [null, "", "{", "[]", "42", '"x"', '{"order": "work"}']) expect(prefsFromJson(text)).toEqual({ order: [...SECTIONS], hidden: new Set() });
  });
  it("keeps the person's order, each once, a section it does not name after the one before it", () => {
    const read = prefsFromJson(JSON.stringify({ version: 1, order: ["servers", "work", "media", "widgets", "work", "ghost"], hidden: ["plan", "ghost"] }));
    // Each missing one right after its predecessor in the card's own order (prefs.rs `from_json`):
    // «processes» after «servers», «plan» after «work» … «apps» after «artifacts».
    expect(read.order).toEqual(["servers", "processes", "routines", "work", "plan", "orchestra", "agents", "pullRequests", "artifacts", "apps"]);
    expect([...read.hidden]).toEqual(["plan"]);
    expect(new Set(read.order).size).toBe(SECTIONS.length);
  });
  it("is written whole, the hidden in the person's order, and read back the same", () => {
    const p = prefs(["apps", ...SECTIONS.filter((s) => s !== "apps")], ["servers", "apps"]);
    const text = prefsToJson(p);
    expect(JSON.parse(text)).toEqual({ version: 1, order: p.order, hidden: ["apps", "servers"] });
    expect(prefsFromJson(text)).toEqual(p);
    expect(isDefaultPrefs(DEFAULT_PREFS)).toBe(true);
    expect(isDefaultPrefs(p)).toBe(false);
  });
  it("shows and hides a section, and knows when every one is hidden", () => {
    let p: SectionPrefs = DEFAULT_PREFS;
    p = toggleSection(p, "servers");
    expect(visibleSections(p)).not.toContain("servers");
    p = toggleSection(p, "servers");
    expect(visibleSections(p)).toEqual([...SECTIONS]);
    expect(allHidden(prefs([...SECTIONS], [...SECTIONS]))).toBe(true);
    expect(allHidden(DEFAULT_PREFS)).toBe(false);
  });
});

describe("a drop", () => {
  const shown: SectionKey[] = ["work", "plan", "orchestra", "servers"];
  const all = prefs(["work", "plan", "orchestra", "agents", "servers"]);
  it("places the section before the one at its slot, or right after the last", () => {
    expect(dropAt(all, "servers", shown, 0).order).toEqual(["servers", "work", "plan", "orchestra", "agents"]);
    expect(dropAt(all, "work", shown, 4).order).toEqual(["plan", "orchestra", "agents", "servers", "work"]);
    expect(dropAt(all, "work", shown, 3).order).toEqual(["plan", "orchestra", "agents", "work", "servers"]);
  });
  it("where it stands changes nothing (the same layout comes back)", () => {
    expect(dropAt(all, "plan", shown, 1)).toBe(all);
    expect(dropAt(all, "plan", shown, 2)).toBe(all);
    expect(dropAt(all, "plan", shown, 9)).toBe(all);
  });
  it("by the keyboard moves one place among those drawn, nothing past either end", () => {
    expect(moveBy(all, "plan", shown, -1).order).toEqual(["plan", "work", "orchestra", "agents", "servers"]);
    // Down one: before the section two below among those drawn («agents» is not drawn).
    expect(moveBy(all, "plan", shown, 1).order).toEqual(["work", "orchestra", "agents", "plan", "servers"]);
    expect(visibleSections(moveBy(all, "plan", shown, 1)).filter((s) => shown.includes(s))).toEqual(["work", "orchestra", "plan", "servers"]);
    expect(moveBy(all, "work", shown, -1)).toBe(all);
    expect(moveBy(all, "servers", shown, 1)).toBe(all);
    expect(moveBy(all, "agents", shown, 1)).toBe(all);
  });
  it("follows the pointer: how many drawn sections' middles are above it", () => {
    const blocks = [[0, 40], [40, 100], [100, 120]] as const;
    expect(slotAt(-5, blocks)).toBe(0);
    expect(slotAt(25, blocks)).toBe(1);
    expect(slotAt(71, blocks)).toBe(2);
    expect(slotAt(500, blocks)).toBe(3);
  });
});

describe("the page's copy", () => {
  it("is read from and written to a namespaced key, the same for every chat", () => {
    const storage = memory();
    expect(STORAGE_KEY).toBe("cadrega.riepilogo.layout.v1");
    expect(loadPrefs(storage)).toEqual(DEFAULT_PREFS);
    const moved = moveBy(DEFAULT_PREFS, "apps", SECTIONS, -1);
    expect(savePrefs(moved, storage)).toBe(true);
    expect(JSON.parse(storage.kept.get(STORAGE_KEY)!).order.at(-2)).toBe("apps");
    expect(loadPrefs(storage)).toEqual(moved);
  });
  it("stays calm where storage is missing or refuses", () => {
    const refusing = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    expect(loadPrefs(refusing)).toEqual(DEFAULT_PREFS);
    expect(savePrefs(DEFAULT_PREFS, refusing)).toBe(false);
    expect(loadPrefs(null)).toEqual(DEFAULT_PREFS);
    expect(savePrefs(DEFAULT_PREFS, null)).toBe(false);
  });
  it("is one cell for every card: a change is drawn by all and kept in localStorage", () => {
    const storage = memory();
    vi.stubGlobal("localStorage", storage);
    storage.setItem(STORAGE_KEY, prefsToJson(prefs([...SECTIONS], ["apps"])));
    resetLayoutForTests();
    const cell = layoutCell();
    expect(cell.get().hidden.has("apps")).toBe(true);
    let heard = 0;
    const off = cell.subscribe(() => heard++);
    setLayout(toggleSection(cell.get(), "apps"));
    off();
    expect(heard).toBe(1);
    expect(layoutCell()).toBe(cell);
    expect(JSON.parse(storage.kept.get(STORAGE_KEY)!).hidden).toEqual([]);
  });
});

describe("the dragged band", () => {
  it("rounds only its top corners first in the card, none between blocks, only its bottom ones last", () => {
    expect(BAND_RADIUS).toBe(6.5);
    expect(bandCorners(0, 4, false)).toEqual({ top: 6.5, bottom: 0 });
    expect(bandCorners(1, 4, false)).toEqual({ top: 0, bottom: 0 });
    expect(bandCorners(2, 4, false)).toEqual({ top: 0, bottom: 0 });
    expect(bandCorners(3, 4, false)).toEqual({ top: 0, bottom: 6.5 });
    // The project above the first block: it meets no edge of the card there.
    expect(bandCorners(0, 4, true)).toEqual({ top: 0, bottom: 0 });
    expect(bandCorners(0, 1, false)).toEqual({ top: 6.5, bottom: 6.5 });
    expect(bandRadius({ top: 6.5, bottom: 0 })).toBe("6.5px 6.5px 0px 0px");
    expect(bandRadius({ top: 0, bottom: 0 })).toBe("0px 0px 0px 0px");
    expect(bandRadius({ top: 0, bottom: 6.5 })).toBe("0px 0px 6.5px 6.5px");
  });
  it("draws that rule on the block lifted, its ring alike, and the drop line where it would go", () => {
    const block = (index: number, count: number, above: boolean, drag: { section: SectionKey; slot: number } | null, section: SectionKey = "work") =>
      renderToStaticMarkup(
        <SectionBlock section={section} index={index} count={count} above={above} drag={drag}>
          <div className="activity-group" />
        </SectionBlock>,
      );
    const first = block(0, 3, false, { section: "work", slot: 2 });
    expect(first).toContain('data-band="top"');
    expect(first).toContain("data-dragging");
    expect(first.match(/border-radius:6.5px 6.5px 0px 0px/g)).toHaveLength(2);
    const middle = block(1, 3, false, { section: "work", slot: 0 });
    expect(middle).toContain('data-band="middle"');
    expect(middle.match(/border-radius:0px 0px 0px 0px/g)).toHaveLength(2);
    const last = block(2, 3, true, { section: "work", slot: 0 });
    expect(last).toContain('data-band="bottom"');
    expect(last.match(/border-radius:0px 0px 6.5px 6.5px/g)).toHaveLength(2);
    // Another block: the line at its top for its slot, after the last for the slot past it; never on the dragged.
    expect(block(1, 3, true, { section: "plan", slot: 1 })).toContain('class="act-drop" data-drop="top"');
    expect(block(2, 3, true, { section: "plan", slot: 3 })).toContain('class="act-drop" data-drop="bottom"');
    expect(block(1, 3, true, { section: "work", slot: 1 })).not.toContain("act-drop");
    expect(block(1, 3, true, null)).not.toContain("data-dragging");
    // Its grip, for the pointer and the keyboard.
    expect(block(0, 3, true, null)).toMatch(/<button type="button" class="act-grip" aria-label="Sposta «Obiettivo»"[^>]*aria-keyshortcuts="ArrowUp ArrowDown"/);
  });
});

describe("the drop line's ink", () => {
  const css = readFileSync(new URL("../activity-panel.css", import.meta.url), "utf8");
  const block = (selector: string) => {
    const at = css.indexOf(`\n${selector} {`);
    expect(at, selector).toBeGreaterThanOrEqual(0);
    return css.slice(at, css.indexOf("}", at));
  };
  it("is #ffffff on the dark card and #262626 on the light one", () => {
    expect(block(".activity-card")).toMatch(/--act-drop: #ffffff;/);
    expect(block("body.synara-light .activity-card")).toMatch(/--act-drop: #262626;/);
  });
  it("is the line's, its dot's and its ring's colour, never the accent", () => {
    const line = block(".act-drop");
    expect(line).toMatch(/background: var\(--act-drop\);/);
    expect(line).not.toMatch(/accent|#7ab0ff|blue/i);
    expect(block(".act-drop::before")).toMatch(/background: var\(--act-drop\);/);
    expect(block(".act-band-ring")).toMatch(/var\(--act-drop\)/);
  });
  it("leaves the band square in the middle", () => {
    expect(block(".act-block[data-dragging]")).toMatch(/border-radius: 0;/);
    expect(block('.act-block[data-dragging][data-band="middle"]')).toMatch(/border-radius: 0;/);
  });
});
