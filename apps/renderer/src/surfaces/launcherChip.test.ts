// The launcher's «Lavora in» (the single window on): the list is the shell's (its context's
// `launcher`), never another Computer's; each row asks the shell for a new chat there, and on
// another Computer's page the row of this Mac is the way back to this Mac's new chat.
import { describe, expect, it } from "vitest";
import type { CxItem } from "../CxMenu";
import { launcherMenuItems, type Launcher } from "../ContextBar";

const STUDIO = "A".repeat(43);
const CASA = "B".repeat(43);
const list = (on: string | null): Launcher => ({ here: "Portatile", computers: [{ id: STUDIO, name: "Studio" }, { id: CASA, name: "Casa" }], on });
const labelOf = (item: CxItem) => ("label" in item ? item.label : "");
const rows = (items: CxItem[]) => items.map((item) => [item.kind ?? "item", labelOf(item), "checked" in item && !!item.checked]);
const choose = (items: CxItem[], label: string) => {
  const item = items.find((i) => labelOf(i) === label);
  if (!item || !("onSelect" in item) || !item.onSelect) throw new Error(`no row «${label}»`);
  item.onSelect();
};

describe("«Lavora in» from the launcher", () => {
  it("on this Mac's new chat: this Mac checked, then each Computer the shell lists, each a new chat there", () => {
    const asked: (string | undefined)[] = [];
    let closed = 0;
    const items = launcherMenuItems({ launcher: list(null), onLauncher: (computer) => asked.push(computer), close: () => closed++ });
    expect(rows(items)).toEqual([
      ["heading", "Lavora in", false],
      ["item", "Portatile", true],
      ["item", "Studio", false],
      ["item", "Casa", false],
    ]);
    choose(items, "Studio");
    expect(asked).toEqual([STUDIO]);
    expect(closed).toBe(1);
  });

  it("on Studio's new chat in this window: Studio checked, and this Mac's row goes back to a new chat on this Mac (no Computer named)", () => {
    const asked: (string | undefined)[] = [];
    const items = launcherMenuItems({ launcher: list(STUDIO), onLauncher: (computer) => asked.push(computer), close: () => {} });
    expect(rows(items).filter(([, , checked]) => checked)).toEqual([["item", "Studio", true]]);
    choose(items, "Portatile");
    choose(items, "Casa");
    expect(asked).toEqual([undefined, CASA]);
  });
});
