import { describe, expect, it } from "vitest";
import type { BrowserVisit } from "../../../packages/contracts/src/browser";
import { cleanTitle, pagePath, shortDay, viewedSites } from "./browserSites";

const page = (url: string, title = "", at = 1, visits?: number): BrowserVisit => ({ url, title, visitedAt: at, ...(visits === undefined ? {} : { visits }) });

describe("viewedSites", () => {
  it("ranks sites by their visits, not by when they were last seen", () => {
    const sites = viewedSites([
      page("https://new.example/", "New", 100, 1),
      page("https://often.example/a", "A", 2, 9),
      page("https://often.example/b", "B", 3, 3),
    ]);
    expect(sites.map((s) => s.host)).toEqual(["often.example", "new.example"]);
    expect(sites[0]!.visits).toBe(12);
    expect(sites[0]!.at).toBe(3);
  });
  it("orders a site's pages by visits, the latest among equals", () => {
    const [site] = viewedSites([page("https://a.example/1", "", 5, 1), page("https://a.example/2", "", 1, 7), page("https://a.example/3", "", 9, 1)]);
    expect(site!.pages.map((p) => p.url)).toEqual(["https://a.example/2", "https://a.example/3", "https://a.example/1"]);
  });
  it("a page from before visits counted is one visit", () => {
    expect(viewedSites([page("https://a.example/1"), page("https://a.example/2")])[0]!.visits).toBe(2);
  });
  it("leaves out searches and what only an agent has seen", () => {
    const sites = viewedSites([
      page("https://www.google.com/search?q=casa", "casa - Cerca con Google"),
      page("https://agent.example/", "Agent", 1, 0),
      page("https://me.example/", "Me", 1, 1),
    ]);
    expect(sites.map((s) => s.host)).toEqual(["me.example"]);
  });
  it("names a site from what its titles share", () => {
    const name = (...titles: string[]) => viewedSites(titles.map((t, i) => page(`https://mail.example/${i}`, t)))[0]!.name;
    expect(name("Posta in arrivo (3) - me@x.it - Gmail", "Bozze - me@x.it - Gmail", "Inviata - me@x.it - Gmail")).toBe("Gmail");
    expect(name("Orione · apertura", "Orione · cantiere", "Orione")).toBe("Orione");
    expect(name("(4) Facebook", "Facebook")).toBe("Facebook");
    expect(name("Primo", "Secondo", "Terzo")).toBe("mail.example");
    expect(name("", "")).toBe("mail.example");
  });
  it("a single page keeps its whole title, because that is what opens", () => {
    expect(viewedSites([page("https://www.x.example/", "(2) Posta - ORIONE - Outlook")])[0]!.name).toBe("Posta - ORIONE - Outlook");
    expect(viewedSites([page("https://www.x.example/")])[0]!.name).toBe("x.example");
  });
  it("tells apart sites with the same name, and only those", () => {
    const sites = viewedSites([page("http://localhost:3000/a", "Orione · a"), page("http://localhost:3000/b", "Orione · b"), page("http://localhost:3100/a", "Orione · a"), page("http://localhost:3100/b", "Orione · b"), page("https://other.example/", "Other")]);
    expect(sites.filter((s) => s.twin).map((s) => s.host).sort()).toEqual(["localhost:3000", "localhost:3100"]);
    expect(sites.find((s) => s.host === "other.example")!.twin).toBeUndefined();
  });
  it("uses the icon of the most seen page that has one", () => {
    const [site] = viewedSites([page("https://a.example/1", "", 1, 5), { ...page("https://a.example/2", "", 1, 2), favicon: "data:x" }]);
    expect(site!.favicon).toBe("data:x");
  });
});

describe("what a card says", () => {
  it("strips what a tab shows for a moment", () => {
    expect(cleanTitle("(4) Facebook")).toBe("Facebook");
    expect(cleanTitle("(3.672) Posta")).toBe("Posta");
    expect(cleanTitle("Posta (4)")).toBe("Posta (4)");
  });
  it("tells pages apart by their address", () => {
    expect(pagePath("https://a.example/")).toBe("a.example");
    expect(pagePath("https://a.example/x?y=1")).toBe("/x?y=1");
  });
  it("says today and yesterday, then the date", () => {
    const now = new Date(2026, 9, 31, 15).getTime();
    expect(shortDay(new Date(2026, 9, 31, 1).getTime(), now)).toBe("Oggi");
    expect(shortDay(new Date(2026, 9, 30, 23).getTime(), now)).toBe("Ieri");
    expect(shortDay(new Date(2026, 9, 20).getTime(), now)).toBe("20 ott");
  });
});
