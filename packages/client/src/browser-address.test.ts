import { expect, it } from "vitest";
import type { BrowserVisit } from "../../contracts/src/browser";
import { displayUrl, searchQuery, searchUrl } from "../../../apps/renderer/src/BrowserAddress";
import { historyOf, prepare, suggest } from "../../browser/src/omnibox";
import { zoomStep } from "../../../apps/renderer/src/BrowserMenu";

const at = Date.now();
const visit = (url: string, title: string, i: number): BrowserVisit => ({
  url,
  title,
  visitedAt: at - i * 1000,
});
const history = [
  visit("https://mail.google.com/mail/u/0/", "Posta in arrivo", 0),
  visit("https://www.google.com/search?q=gattini", "gattini - Google", 1),
  visit("https://www.gmail.com/", "Gmail", 2),
  visit("https://www.google.com/", "Google", 3),
  visit("https://www.google.com/search?q=google+doc", "google doc", 4),
  visit("https://outlook.it/", "Outlook", 5),
  visit("https://googlechrome.github.io/samples/", "Samples", 6),
  visit("https://www.google.com/search?q=green+screen", "green screen", 7),
];

it("reads web searches out of the history and writes addresses as the rows do", () => {
  expect(searchQuery("https://www.google.com/search?q=google+doc")).toBe(
    "google doc",
  );
  expect(searchQuery("https://www.google.it/search?q=x&hl=it")).toBe("x");
  expect(searchQuery("https://www.google.com/")).toBeNull();
  expect(searchQuery("https://example.com/search?q=x")).toBeNull();
  expect(searchUrl("a b")).toBe("https://www.google.com/search?q=a%20b");
  expect(displayUrl("https://www.outlook.it/")).toBe("outlook.it");
  expect(displayUrl("http://127.0.0.1:52986/#b07")).toBe("127.0.0.1:52986/#b07");
});

const rowsOf = (typed: string) => {
  const { pages, searches } = historyOf(history);
  return suggest(prepare(pages, searches), typed, { now: at }).rows.map((r) => (r.kind === "page" ? r.url : `?${r.query}${r.past ? "" : " (web)"}`));
};

it("lists the pages most gone to then the searches made, for an empty field", () => {
  expect(rowsOf("")).toEqual([
    "https://mail.google.com/mail/u/0/",
    "https://www.gmail.com/",
    "https://www.google.com/",
    "https://outlook.it/",
    "https://googlechrome.github.io/samples/",
    "?gattini",
    "?google doc",
    "?green screen",
  ]);
});

it("puts the pages that match first, then the past searches, the text as a web search last", () => {
  expect(rowsOf("g")).toEqual([
    "https://www.gmail.com/",
    "https://www.google.com/",
    "https://googlechrome.github.io/samples/",
    "https://mail.google.com/mail/u/0/",
    "?gattini",
    "?google doc",
    "?g (web)",
  ]);
  const long = rowsOf("google");
  expect(long[0]).toBe("https://www.google.com/");
  expect(long).toContain("?google doc");
  expect(long.at(-1)).toBe("?google (web)");
  expect(long.length).toBeLessThanOrEqual(8);
});

it("steps the page zoom through Chrome's levels", () => {
  expect(zoomStep(1, 1)).toBe(1.1);
  expect(zoomStep(1, -1)).toBe(0.9);
  expect(zoomStep(5, 1)).toBe(5);
  expect(zoomStep(0.25, -1)).toBe(0.25);
  expect(zoomStep(1.05, 1)).toBe(1.1);
});
