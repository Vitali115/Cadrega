import { describe, expect, it } from "vitest";
import {
  MATCH,
  completed,
  decodePunycode,
  displayUrl,
  edited,
  fold,
  frecency,
  idleField,
  keyed,
  prepare,
  suggest,
  unicodeHost,
  type OmniboxPage,
  type OmniboxRow,
} from "./omnibox";

const NOW = Date.parse("2026-11-17T12:00:00Z");
const DAY = 86_400_000;
const page = (url: string, title: string, visits: number, typed = 0, daysAgo = 1): OmniboxPage => ({ url, title, visits, typed, at: NOW - daysAgo * DAY });
const urls = (rows: OmniboxRow[]) => rows.map((r) => (r.kind === "page" ? r.display : `? ${r.query}${r.past ? "" : " (web)"}`));

describe("folding and addresses", () => {
  it("matches without accents, case or compatibility forms, and maps back", () => {
    const f = fold("Città Ünïcode ﬁne");
    expect(f.text).toBe("citta unicode fine");
    // «à» folded is one unit at index 4 of the original.
    expect(f.map[4]).toBe(4);
    expect(f.map[f.text.length]).toBe("Città Ünïcode ﬁne".length);
  });
  it("decodes Punycode hosts and writes addresses as the rows show them", () => {
    expect(decodePunycode("bcher-kva")).toBe("bücher");
    expect(decodePunycode("mnchen-3ya")).toBe("münchen");
    expect(decodePunycode("fiqs8s")).toBe("中国");
    expect(unicodeHost("www.xn--bcher-kva.de")).toBe("www.bücher.de");
    expect(displayUrl("https://www.xn--bcher-kva.de/")).toBe("bücher.de");
    expect(displayUrl("https://example.com/a%20b?q=%C3%A8")).toBe("example.com/a b?q=è");
    expect(displayUrl("http://localhost:3000/app")).toBe("localhost:3000/app");
  });
});

describe("ranking", () => {
  const history = prepare(
    [
      page("https://www.facebook.com/", "Facebook", 30, 6, 1),
      page("https://www.facebook.com/messages/", "Messenger", 4, 0, 2),
      page("https://www.fastweb.it/", "Fastweb", 2, 0, 3),
      page("https://shop.example/face-cream", "The face shop: crema viso", 1, 0, 10),
      page("https://fa.wikipedia.org/wiki/x", "ویکی‌پدیا", 1, 0, 400),
      // An agent's page: never the person's, never suggested.
      page("https://agent.example/facts", "Facts", 0, 0, 0),
    ],
    [
      { query: "face recognition", count: 3, at: NOW - DAY },
      { query: "fattura elettronica", count: 1, at: NOW - 30 * DAY },
    ],
  );
  it("completes the best host inline and lists pages, then searches, then the web search", () => {
    const { rows, completion } = suggest(history, "fa", { now: NOW });
    expect(completion).toBe("cebook.com");
    expect(rows[0]).toMatchObject({ kind: "page", display: "facebook.com", inline: true });
    // A word start ten days old before a host prefix a year old: the fading wins.
    expect(urls(rows)).toEqual(["facebook.com", "facebook.com/messages/", "fastweb.it", "shop.example/face-cream", "fa.wikipedia.org/wiki/x", "? face recognition", "? fattura elettronica", "? fa (web)"]);
    expect(urls(rows)).not.toContain("agent.example/facts");
    // The matched parts emphasised, title and address.
    const first = rows[0] as Extract<OmniboxRow, { kind: "page" }>;
    expect(first.titleMarks).toEqual([[0, 2]]);
    expect(first.displayMarks).toEqual([[0, 2]]);
  });
  it("ranks host prefixes over word starts over insides, and weighs typed visits", () => {
    expect(MATCH.hostPrefix > MATCH.wordStart && MATCH.wordStart > MATCH.inside).toBe(true);
    const { rows } = suggest(history, "face", { now: NOW });
    expect(urls(rows).slice(0, 3)).toEqual(["facebook.com", "facebook.com/messages/", "shop.example/face-cream"]);
    // Typed counts twice more than a visit; age halves the weight every two weeks.
    expect(frecency({ visits: 1, typed: 1, at: NOW }, NOW)).toBe(4);
    expect(frecency({ visits: 3, typed: 0, at: NOW - 14 * DAY }, NOW)).toBeCloseTo(2);
    expect(frecency({ visits: 3, typed: 0, at: NOW - 3650 * DAY }, NOW)).toBeCloseTo(0.2);
  });
  it("ignores the scheme, «www.» and accents, and reads IDN hosts", () => {
    const h = prepare([page("https://www.xn--bcher-kva.de/", "Bücher", 3, 1), page("https://città.example/città", "Città di prova", 2, 0)], []);
    expect(suggest(h, "www.bü", { now: NOW }).completion).toBe("cher.de");
    expect(suggest(h, "https://bu", { now: NOW }).completion).toBe("cher.de");
    const { rows } = suggest(h, "citta", { now: NOW });
    const row = rows.find((r) => r.kind === "page" && r.title.startsWith("Città")) as Extract<OmniboxRow, { kind: "page" }>;
    expect(row.titleMarks).toEqual([[0, 5]]);
  });
  it("completes only what the person typed or keeps going to, up to the host while only it is typed", () => {
    const h = prepare([page("https://once.example/deep/page", "Once", 1), page("https://docs.example/guide/start", "Guide", 5, 2)], []);
    expect(suggest(h, "on", { now: NOW }).completion).toBe("");
    expect(suggest(h, "do", { now: NOW }).completion).toBe("cs.example");
    expect(suggest(h, "docs.example/g", { now: NOW }).completion).toBe("uide/start");
    // ⌫ took the completion away: none until more is typed.
    expect(suggest(h, "do", { now: NOW, noCompletion: true }).completion).toBe("");
  });
  it("offers an open tab of the chat as «Passa alla scheda», never the field's own", () => {
    const { rows } = suggest(history, "fast", { now: NOW, tabs: [{ id: "t2", url: "https://www.fastweb.it/", title: "Fastweb" }], self: "t1" });
    expect(rows[0]).toMatchObject({ display: "fastweb.it", tabId: "t2" });
    const own = suggest(history, "fast", { now: NOW, tabs: [{ id: "t1", url: "https://www.fastweb.it/", title: "Fastweb" }], self: "t1" });
    expect(own.rows[0]).not.toHaveProperty("tabId");
  });
  it("with nothing typed lists the pages most gone to, then the searches", () => {
    const { rows, completion } = suggest(history, "  ", { now: NOW });
    expect(completion).toBe("");
    expect(urls(rows)[0]).toBe("facebook.com");
    expect(urls(rows)).toContain("? face recognition");
  });
  it("answers a keystroke within a frame on thousands of pages", () => {
    const many: OmniboxPage[] = [];
    const words = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "theta", "kappa", "lambda", "omega"];
    for (let i = 0; i < 5000; i++)
      many.push(page(`https://${words[i % 10]}${i}.example/${words[(i * 7) % 10]}/${i}?q=${i}`, `${words[(i * 3) % 10]} page ${i} — città ${words[i % 10]}`, 1 + (i % 9), i % 5 === 0 ? 1 : 0, i % 300));
    const t0 = performance.now();
    const ready = prepare(many, [{ query: "alpha query", count: 2, at: NOW }]);
    const prepared = performance.now() - t0;
    const times: number[] = [];
    for (const typed of ["a", "al", "alp", "alph", "alpha", "be", "gam", "città", "omega 4", "x"]) {
      const t = performance.now();
      suggest(ready, typed, { now: NOW });
      times.push(performance.now() - t);
    }
    times.sort((a, b) => a - b);
    const worst = times[times.length - 1]!;
    console.log(`omnibox: prepare 5000 pages ${prepared.toFixed(1)} ms; a keystroke median ${times[5]!.toFixed(2)} ms, worst ${worst.toFixed(2)} ms`);
    expect(worst).toBeLessThan(16);
  });
});

describe("keys", () => {
  it("brings a completion with typing, takes it away with ⌫ until more is typed", () => {
    let s = completed(edited(idleField(), "fa", true), "cebook.com");
    expect(s.completion).toBe("cebook.com");
    // ⌫: the completion goes, the typed text stays.
    s = keyed(s, "Backspace", 3)!.state;
    expect([s.typed, s.completion, s.held]).toEqual(["fa", "", true]);
    // A second ⌫ is the field's own; the deletion keeps the completion away.
    expect(keyed(s, "Backspace", 3)).toBeNull();
    s = completed(edited(s, "f", false), "acebook.com");
    expect(s.completion).toBe("");
    // Typing again brings it back.
    s = completed(edited(s, "fac", true), "ebook.com");
    expect(s.completion).toBe("ebook.com");
  });
  it("accepts the completion with → or End", () => {
    for (const key of ["ArrowRight", "End"] as const) {
      const s = keyed(completed(edited(idleField(), "fa", true), "cebook.com"), key, 3)!.state;
      expect([s.typed, s.completion]).toEqual(["facebook.com", ""]);
    }
    expect(keyed(edited(idleField(), "fa", true), "ArrowRight", 3)).toBeNull();
  });
  it("closes with Esc and restores what was typed, and leaves with a second Esc", () => {
    const s = completed(edited(idleField(), "fa", true), "cebook.com");
    const first = keyed(s, "Escape", 3)!;
    expect([first.state.typed, first.state.completion, first.state.open, first.effect]).toEqual(["fa", "", false, null]);
    expect(keyed(first.state, "Escape", 3)!.effect).toEqual({ kind: "leave" });
  });
  it("moves with ↑ and ↓, opens with Enter, forgets with ⇧⌦", () => {
    let s = edited(idleField(), "fa", true);
    s = keyed(s, "ArrowDown", 3)!.state;
    s = keyed(s, "ArrowDown", 3)!.state;
    expect(s.highlight).toBe(1);
    expect(keyed(s, "ShiftDelete", 3)!.effect).toEqual({ kind: "forget", row: 1 });
    expect(keyed(s, "Enter", 3)!.effect).toEqual({ kind: "open", row: 1 });
    s = keyed(keyed(s, "ArrowUp", 3)!.state, "ArrowUp", 3)!.state;
    expect(s.highlight).toBe(-1);
    // No row chosen: the text and its completion.
    expect(keyed(completed(s, "cebook.com"), "Enter", 3)!.effect).toEqual({ kind: "go", text: "facebook.com" });
  });
});
