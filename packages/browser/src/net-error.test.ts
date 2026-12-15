import { describe, expect, it } from "vitest";
import { FUME, agentNote, describeFailure, errorAction, errorPage, errorTheme, failureKind } from "./net-error";

describe("a failed load's kind, from Chromium's code", () => {
  it("files each code where the page says it", () => {
    const cases: [number, string, string][] = [
      [-105, "ERR_NAME_NOT_RESOLVED", "not-found"],
      [-137, "ERR_NAME_RESOLUTION_FAILED", "not-found"],
      [-106, "ERR_INTERNET_DISCONNECTED", "offline"],
      [-102, "ERR_CONNECTION_REFUSED", "refused"],
      [-101, "ERR_CONNECTION_RESET", "refused"],
      [-324, "ERR_EMPTY_RESPONSE", "refused"],
      [-118, "ERR_CONNECTION_TIMED_OUT", "timeout"],
      [-7, "ERR_TIMED_OUT", "timeout"],
      [-202, "ERR_CERT_AUTHORITY_INVALID", "certificate"],
      [-201, "ERR_CERT_DATE_INVALID", "certificate"],
      [-200, "ERR_CERT_COMMON_NAME_INVALID", "certificate"],
      [-213, "ERR_CERT_VALIDITY_TOO_LONG", "certificate"],
      [-107, "ERR_SSL_PROTOCOL_ERROR", "certificate"],
      [-310, "ERR_TOO_MANY_REDIRECTS", "redirects"],
      [-300, "ERR_INVALID_URL", "invalid"],
      [-302, "ERR_UNKNOWN_URL_SCHEME", "invalid"],
      [-20, "ERR_BLOCKED_BY_CLIENT", "blocked"],
      [-312, "ERR_UNSAFE_PORT", "blocked"],
      [-3, "ERR_ABORTED", "aborted"],
      [-2, "ERR_FAILED", "other"],
    ];
    for (const [code, name, kind] of cases) expect([code, failureKind(code, name)]).toEqual([code, kind]);
    // A code this list does not know is read from its name.
    expect(failureKind(-299, "ERR_CERT_SOMETHING_NEW")).toBe("certificate");
    expect(failureKind(-999, "ERR_SSL_NEW")).toBe("certificate");
  });
  it("says it in Italian, with the host and one line of what to do", () => {
    const f = describeFailure(-105, "ERR_NAME_NOT_RESOLVED", "https://www.facebok.com/", "facebok.com");
    expect([f.title, f.retry, f.search]).toEqual(["Sito non trovato", true, true]);
    expect(f.line).toContain("facebok.com");
    expect(describeFailure(-106, "ERR_INTERNET_DISCONNECTED", "https://a.example/").title).toBe("Nessuna connessione");
    expect(describeFailure(-102, "ERR_CONNECTION_REFUSED", "http://localhost:3000/").title).toBe("Il sito non risponde");
    const cert = describeFailure(-202, "ERR_CERT_AUTHORITY_INVALID", "https://self.example/");
    expect(cert.title).toBe("Certificato non valido");
    // No «proceed anyway» in this version, and the page says so.
    expect(cert.line).toContain("non si può proseguire comunque");
    expect(describeFailure(-310, "ERR_TOO_MANY_REDIRECTS", "https://loop.example/").title).toBe("Troppi reindirizzamenti");
    expect(describeFailure(-300, "ERR_INVALID_URL", "https://exa mple/").retry).toBe(false);
    expect(describeFailure(-102, "ERR_CONNECTION_REFUSED", "http://localhost:3000/").search).toBe(false);
  });
  it("tells an agent the page is Cadrega's, not the site's", () => {
    const f = describeFailure(-105, "ERR_NAME_NOT_RESOLVED", "https://nope.invalid/");
    expect(agentNote(f, "https://nope.invalid/")).toMatch(/^This is Cadrega's own error page, not the site: the navigation to https:\/\/nope\.invalid\/ failed \(Sito non trovato, ERR_NAME_NOT_RESOLVED\)/);
  });
});

describe("the page", () => {
  const failure = describeFailure(-105, "net::ERR_NAME_NOT_RESOLVED", "https://facebok.com/", "facebok");
  it("is inert: no script, nothing fetched, its actions Cadrega's own links", () => {
    const html = errorPage({ failure, url: "https://facebok.com/", typed: "facebok", theme: FUME.dark, words: "page" });
    expect(html).not.toMatch(/<script|\son[a-z]+=|javascript:|\ssrc=|url\((?!#)/i);
    expect(html).toContain(`content="default-src 'none'; style-src 'unsafe-inline'"`);
    expect(html).toContain('href="cadrega-error:retry"');
    expect(html).toContain('href="cadrega-error:search?q=facebok"');
    expect(html).toContain("<title>Sito non trovato</title>");
    expect(html).toContain('data-cadrega-error="not-found"');
  });
  it("draws the mark pressed in, in the theme's well, and only the mark with the words in the row", () => {
    const dark = errorPage({ failure, url: "https://facebok.com/", theme: FUME.dark, words: "page" });
    const light = errorPage({ failure, url: "https://facebok.com/", theme: FUME.light, words: "page" });
    expect(dark).toContain('stop-color="#181818"');
    expect(dark).toContain("background:#141414");
    expect(light).toContain('stop-color="#e6e6e6"');
    const markOnly = errorPage({ failure, url: "https://facebok.com/", theme: FUME.dark, words: "row" });
    expect(markOnly).toContain('class="mark"');
    expect(markOnly).not.toContain("<h1>");
  });
  it("escapes what the address and the typed text bring", () => {
    const bad = describeFailure(-105, "ERR_NAME_NOT_RESOLVED", "https://x.example/", '<img src=x onerror=alert(1)>');
    const html = errorPage({ failure: bad, url: "https://x.example/", typed: '<img src=x onerror=alert(1)>', theme: FUME.light, words: "page" });
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });
  it("is drawn whatever the typed text ends with: half an emoji at the cut, a lone surrogate", () => {
    for (const typed of ["a".repeat(199) + "😀", "ciao \uD83D", "\uDE00 ciao"]) {
      const failure = describeFailure(-105, "ERR_NAME_NOT_RESOLVED", "https://not-found.invalid/", typed);
      const html = errorPage({ failure, url: "https://not-found.invalid/", typed, theme: FUME.dark, words: "page" });
      expect(html).toContain("cadrega-error:search?q=");
      expect(html).not.toMatch(/[\uD800-\uDFFF](?![\uDC00-\uDFFF])/u);
    }
  });
  it("reads its own action links, and nothing else", () => {
    expect(errorAction("cadrega-error:retry")).toEqual({ kind: "retry" });
    expect(errorAction("cadrega-error:search?q=due%20parole")).toEqual({ kind: "search", query: "due parole" });
    expect(errorAction("https://cadrega-error/retry")).toBeNull();
    expect(errorAction("cadrega-error:search?q=%E0%A4%A")).toBeNull();
  });
});

describe("the page's colours", () => {
  it("come from the style in use, in its mode, and Fumé's where it says nothing usable", () => {
    const m = (top: string, bottom?: string) => ({ fill: { top, ...(bottom ? { bottom } : {}) }, light: 0.2, shade: 0.4, drop: 0.6 });
    const t = errorTheme({ dark: true, page: m("#101820"), well: m("#0a1018", "#121a22"), raised: { ...m("#2a3440"), edge: { top: "#334455" } } });
    expect([t.page, t.well.top, t.well.bottom, t.raised.top, t.raised.bottom, t.raised.edge]).toEqual(["#101820", "#0a1018", "#121a22", "#2a3440", "#2a3440", "#334455"]);
    expect([t.well.shade, t.raised.drop, t.text]).toEqual([0.4, 0.6, FUME.dark.text]);
    const odd = errorTheme({ dark: false, page: m("red"), well: { ...m("#e0e0e0"), light: 9, shade: Number.NaN }, raised: m("#ffffff") });
    expect([odd.page, odd.well.light, odd.well.shade, odd.text]).toEqual([FUME.light.page, 0.5, 0, FUME.light.text]);
    // Nothing the style says reaches the page but colours and numbers.
    expect(errorPage({ failure: describeFailure(-105, "ERR_NAME_NOT_RESOLVED", "https://a.example/"), url: "https://a.example/", theme: t, words: "page" })).toContain("background:#101820");
  });
});
