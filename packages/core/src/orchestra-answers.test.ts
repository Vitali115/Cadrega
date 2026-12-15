import { describe, expect, it } from "vitest";
import { scrubSecrets } from "../../shared/src/secrets";
import {
  NEEDS_BUDGET,
  WAKE_BUDGET,
  allocateQuotas,
  codePointsBefore,
  findAnswer,
  omissionLine,
  pickAnswerItem,
  planAnswers,
  sliceAnswer,
  wholeItem,
  type AnswerItem,
} from "./orchestra-answers";

/** What `cadrega-history show <item> --offset o` pages, as P/database.ts does: masked whole, then code points. */
const show = (full: string, offset: number) => Array.from(scrubSecrets(full)).slice(offset, offset + 16_384).join("");
/** The omitted middle read back with the CLI, following nextOffset up to `to`. */
const readBack = (full: string, from: number, to: number) => {
  let out = "";
  for (let o = from; o < to; o += 16_384) out += show(full, o);
  return Array.from(out).slice(0, to - from).join("");
};
const SENTINEL = "trasparenza nativa da verificare su hardware";
/** ASCII prose of `length` units, with no newline, ending on the sentinel. */
const ascii = (length: number, seed = "Il core usa vetro nativo. ") => {
  const body = seed.repeat(Math.ceil(length / seed.length)).slice(0, length - SENTINEL.length);
  return body + SENTINEL;
};

describe("allocateQuotas: water-filling", () => {
  it("gives the four cases of §6.1 exactly", () => {
    expect(allocateQuotas(16_000, [9_495, 6_528])).toEqual([9_472, 6_528]);
    expect(allocateQuotas(36_000, [12_203])).toEqual([12_203]);
    const twelve = allocateQuotas(16_000, Array(12).fill(3_000));
    expect(twelve).toEqual([...Array(4).fill(1_334), ...Array(8).fill(1_333)]);
    expect(twelve.reduce((a, b) => a + b, 0)).toBe(16_000);
    expect(allocateQuotas(36_000, [2_000, 6_000, 50_000])).toEqual([2_000, 6_000, 28_000]);
  });
  it("holds its properties on random sets of 0–12 needs and 1–200 reports", () => {
    let seed = 20261213;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % n;
    };
    for (let trial = 0; trial < 2_000; trial++) {
      const count = trial % 2 ? rand(13) : 1 + rand(200);
      const lengths = Array.from({ length: count }, () => (rand(10) === 0 ? 0 : rand(60_000)));
      const budget = rand(4) === 0 ? rand(100) : rand(80_000);
      const q = allocateQuotas(budget, lengths);
      const sum = q.reduce((a, b) => a + b, 0);
      const total = lengths.reduce((a, b) => a + b, 0);
      expect(q).toHaveLength(count);
      q.forEach((v, i) => {
        expect(Number.isInteger(v)).toBe(true);
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(lengths[i]!);
      });
      if (total <= budget) expect(q).toEqual(lengths);
      else {
        // The whole budget is used, never more.
        expect(sum).toBe(budget);
        const open = q.filter((v, i) => v < lengths[i]!);
        // Unsaturated quotas differ by one at most, and no saturated text has more than they do.
        if (open.length) {
          expect(Math.max(...open) - Math.min(...open)).toBeLessThanOrEqual(1);
          q.forEach((v, i) => {
            if (v === lengths[i]) expect(v).toBeLessThanOrEqual(Math.max(...open));
          });
        }
      }
    }
  });
  it("is deterministic in its order: the extra units go to the first unsaturated texts", () => {
    expect(allocateQuotas(10, [5, 5, 5])).toEqual([4, 3, 3]);
    expect(allocateQuotas(0, [5, 5])).toEqual([0, 0]);
    expect(allocateQuotas(7, [])).toEqual([]);
  });
});

describe("sliceAnswer: the middle cut, in code points of what show pages", () => {
  it("takes 23 units from the middle of 9,495 to fit 9,472, the hardware tail kept, the range exact", () => {
    const text = ascii(9_495);
    const slice = sliceAnswer({
      text,
      quota: 9_472,
      pointer: { kind: "local", chatId: "chat-1", itemId: "item-7", history: true, verified: true },
    });
    expect(slice.cut).toBe(true);
    expect(slice.omitted).toEqual({ from: 5_683, to: 5_706 });
    expect(slice.head).toHaveLength(5_683);
    expect(slice.kept).toBe(9_472);
    expect(slice.tail.endsWith(SENTINEL)).toBe(true);
    expect(slice.pointer).toBe(
      "[Omitted [5683,5706) · cadrega-history --chat chat-1 show item-7 --offset 5683 · follow nextOffset up to 5706]",
    );
    expect(slice.head + readBack(text, 5_683, 5_706) + slice.tail).toBe(text);
  });
  it("keeps the whole answer with no second copy of its tail when it fits", () => {
    const text = ascii(12_203);
    const slice = sliceAnswer({ text, quota: 36_000 });
    expect(slice).toMatchObject({ cut: false, head: text, tail: "", kept: 12_203 });
    expect(slice.text).toBe(text);
    expect(slice.pointer).toBeUndefined();
  });
  it("counts the leading spaces the trim left out, and cuts multibyte text on graphemes", () => {
    const lines = Array.from({ length: 400 }, (_, i) => `Riga ${i}: 漢字と絵文字 👨‍👩‍👧‍👦🇮🇹 «é» — ok`).join(" ");
    const text = `\n\n   ${lines}\n  `;
    const slice = sliceAnswer({
      text,
      quota: 4_000,
      pointer: { kind: "local", chatId: "c", itemId: "i", history: true, verified: true },
    });
    const { from, to } = slice.omitted!;
    const trimmed = text.trim();
    // The head starts after five code points of spaces: offsets count them.
    expect(from).toBe(5 + codePointsBefore(trimmed, slice.head.length));
    expect(slice.head + readBack(text, from, to) + slice.tail).toBe(trimmed);
    // No grapheme is split: neither end falls inside the family emoji or the flag.
    expect(slice.head.endsWith("‍")).toBe(false);
    expect(/^[‍\uDC00-\uDFFF]/.test(slice.tail)).toBe(false);
    expect(slice.kept).toBeLessThanOrEqual(4_000);
  });
  it("masks before cutting: the reader never sees a key, the offsets are of the masked text", () => {
    const key = `sk-ant-${"A".repeat(40)}`;
    const text = `token iniziale ${key}\n${"x".repeat(3_000)}\nfine ${key}`;
    const slice = sliceAnswer({ text, quota: 1_000, pointer: { kind: "local", chatId: "c", itemId: "i", history: true, verified: true } });
    expect(slice.text).not.toContain(key);
    expect(slice.head).toContain("[REDACTED_ANTHROPIC_KEY]");
    expect(slice.head + readBack(text, slice.omitted!.from, slice.omitted!.to) + slice.tail).toBe(scrubSecrets(text));
  });
  it("prefers a newline within 80 units, the omission no wider", () => {
    const before = "a".repeat(5_640) + "\n" + "b".repeat(3_854);
    const slice = sliceAnswer({ text: before, quota: 9_472 });
    expect(slice.head).toBe("a".repeat(5_640));
    expect(slice.omitted!.to - slice.omitted!.from).toBe(before.length - 9_472);
    expect(slice.kept).toBe(9_472);
  });
  it("suggests no command with History off, and only show from 0 when the projection is unproven", () => {
    const text = ascii(5_000);
    const off = sliceAnswer({ text, quota: 1_000, pointer: { kind: "local", chatId: "c", itemId: "i", history: false, verified: true } });
    expect(off.pointer).not.toContain("cadrega-history");
    expect(off.pointer).toContain("History off");
    const unsure = sliceAnswer({ text, quota: 1_000, pointer: { kind: "local", chatId: "c", itemId: "i", history: true, verified: false } });
    expect(unsure.pointer).toContain("--offset 0");
    expect(unsure.pointer).toContain("uncertain");
    const remote = sliceAnswer({ text, quota: 1_000, pointer: { kind: "remote", job: "job-1", seq: 4, forwarded: true } });
    expect(remote.pointer).toContain("report 4 of job job-1");
    expect(remote.pointer).toContain("Ask your starter");
    expect(remote.pointer).not.toContain("cadrega-history");
  });
  it("quotes for the shell an id that is not plainly safe, and uses the launcher given", () => {
    const line = omissionLine(
      { from: 1, to: 2 },
      { kind: "local", chatId: "a b'c", itemId: "item;rm", history: true, verified: true, launcher: "/usr/bin/env -i H=1 '/x/cadrega-history'" },
    );
    expect(line).toContain(`--chat 'a b'\\''c' show 'item;rm' --offset 1`);
    expect(line.startsWith("[Omitted [1,2) · /usr/bin/env -i H=1 '/x/cadrega-history'")).toBe(true);
  });
});

describe("planAnswers: several answers in one budget", () => {
  const pointer = (i: number) => ({ kind: "local" as const, chatId: `chat-${i}`, itemId: `item-${i}`, history: true, verified: true });
  it("gives 9,472 + 6,528 for the needs of §6.1, in either order, the sentinel in both", () => {
    const first = ascii(9_495);
    const second = ascii(6_528, "Seconda risposta, intera. ");
    for (const order of [
      [first, second],
      [second, first],
    ]) {
      const plan = planAnswers(
        order.map((text, i) => ({ key: `k${i}`, header: `### ${i}`, text, pointer: pointer(i) })),
        NEEDS_BUDGET,
      );
      const expected = order[0] === first ? [9_472, 6_528] : [6_528, 9_472];
      expect(plan.quotas).toEqual(expected);
      expect(plan.slices.map((s) => s.kept)).toEqual(expected);
      for (const s of plan.slices) expect(s.text.endsWith(SENTINEL)).toBe(true);
      expect(plan.total).toBeLessThanOrEqual(NEEDS_BUDGET.total);
      const cut = plan.slices.find((s) => s.cut)!;
      expect(cut.omitted!.to - cut.omitted!.from).toBe(23);
    }
  });
  it("never gives 12 answers of 3,000 more than 16,000 between them", () => {
    const plan = planAnswers(
      Array.from({ length: 12 }, (_, i) => ({ key: `k${i}`, text: ascii(3_000), pointer: pointer(i) })),
      NEEDS_BUDGET,
    );
    expect(plan.quotas).toEqual([...Array(4).fill(1_334), ...Array(8).fill(1_333)]);
    expect(plan.slices.reduce((s, x) => s + x.kept, 0)).toBeLessThanOrEqual(16_000);
    expect(plan.total).toBeLessThanOrEqual(NEEDS_BUDGET.total);
  });
  it("wakes with 12,203 whole, and with 2,000 + 6,000 + 28,000", () => {
    expect(planAnswers([{ key: "voce", text: ascii(12_203) }], WAKE_BUDGET).slices[0]!.cut).toBe(false);
    const plan = planAnswers(
      [ascii(2_000), ascii(6_000), ascii(50_000)].map((text, i) => ({ key: `k${i}`, text, pointer: pointer(i) })),
      WAKE_BUDGET,
    );
    expect(plan.quotas).toEqual([2_000, 6_000, 28_000]);
    expect(plan.total).toBeLessThanOrEqual(WAKE_BUDGET.total);
  });
  it("takes the omission lines out of the bodies when the whole message is tight", () => {
    const plan = planAnswers(
      [ascii(10_000), ascii(10_000)].map((text, i) => ({ key: `k${i}`, header: "x".repeat(100), text, pointer: pointer(i) })),
      { bodies: 16_000, total: 16_100, fixed: 300 },
    );
    expect(plan.total).toBeLessThanOrEqual(16_100);
    expect(plan.bodies).toBeLessThan(16_000);
  });
  it("refuses before sending when even the fixed words do not fit", () => {
    expect(() => planAnswers([{ key: "a", header: "h".repeat(500), text: "x" }], { bodies: 100, total: 400 })).toThrow(/framing_too_large/);
  });
});

describe("the exact answer of a run", () => {
  const item = (id: string, runId: string, text: string, extra: Partial<AnswerItem> = {}): AnswerItem => ({
    id,
    runId,
    kind: "assistant",
    text,
    ...extra,
  });
  it("prefers the run's last final root answer, then its last words, then a failure's notice", () => {
    const items = [
      item("1", "r1", "risposta di un altro turno", { responsePhase: "final" }),
      item("2", "r2", "commento", { responsePhase: "commentary" }),
      item("3", "r2", "finale", { responsePhase: "final" }),
      item("4", "r2", "dopo il finale", { responsePhase: "commentary" }),
      item("5", "r2", "sotto-agente", { parentItemId: "x", responsePhase: "final" }),
    ];
    expect(pickAnswerItem(items, "r2")?.id).toBe("3");
    expect(pickAnswerItem(items.filter((i) => i.id !== "3"), "r2")?.id).toBe("4");
    const failed = [item("6", "r3", "   "), { id: "7", runId: "r3", kind: "notice", text: "Errore del provider", status: "failed" }];
    expect(pickAnswerItem(failed, "r3")).toBeUndefined();
    expect(pickAnswerItem(failed, "r3", true)?.id).toBe("7");
    expect(pickAnswerItem(items, "r9")).toBeUndefined();
  });
  it("reads back past the latest 60 records until the run is read, never another run's", async () => {
    // 300 records, newest last; the run r-old sits at 100–129.
    const all = Array.from({ length: 300 }, (_, i) =>
      item(`i${i}`, i >= 100 && i < 130 ? "r-old" : `r${Math.floor(i / 10)}`, `testo ${i}`, i === 120 ? { responsePhase: "final" } : {}),
    );
    const asked: Array<number | undefined> = [];
    const page = async (before: number | undefined) => {
      asked.push(before);
      const end = before ?? all.length;
      const start = Math.max(0, end - 60);
      return { items: all.slice(start, end), before: start > 0 ? start : null };
    };
    const found = await findAnswer({ runId: "r-old", page });
    expect(found.item?.id).toBe("i120");
    expect(found.whole).toBe(true);
    // Four pages: 240–299, 180–239, 120–179 (its end), 60–119 (its start, after an older run): no more.
    expect(asked).toEqual([undefined, 240, 180, 120]);
    const none = await findAnswer({ runId: "r-missing", page, maxPages: 3 });
    expect(none.item).toBeUndefined();
    expect(none.pages).toBe(3);
  });
  it("knows a record read only by its end", () => {
    expect(wholeItem(item("a", "r", "fine", { length: 4 }))).toBe(true);
    expect(wholeItem(item("a", "r", "fine", { length: 40_000 }))).toBe(false);
  });
});
