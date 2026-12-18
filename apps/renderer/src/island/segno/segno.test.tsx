import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ProviderMark } from "../../ModelPicker";
import { ORCHESTRA_PATHS } from "../../OrchestraMark";
import { SegnoCapsule, SegnoCardBody, SegnoClose, SegnoCount, SegnoRest, SegnoSegments, SegnoText, SegnoTextAction, SegnoTicks } from "./Segno";
import { OPENCODE_BLOCK, OPENCODE_LOGO, ORCHESTRA_CIRCLE, PROVIDER_LOGOS, SegnoMark, SegnoRing, SenderGlyph } from "./marks";
import type { SegnoNotice, SegnoSender, SegnoSeverity } from "./types";
import { badgeOf, resetLabel, ringOffset, senderOf, spoken, ticks, usageDetail, usageWords, windowLabel } from "./words";

/** 6 December 2026, 15:00 local. */
const NOW = new Date(2026, 11, 6, 15, 0, 0).getTime();
const AT_1840 = new Date(2026, 11, 6, 18, 40).getTime();
const IN_2H = NOW + 2 * 3_600_000;

const SEVERITIES: SegnoSeverity[] = ["ok", "info", "warn", "error", "block"];
const SENDERS: SegnoSender[] = [
  ...["claude", "codex", "grok", "antigravity", "meta", "mistral", "cursor", "demo", "something-new"].map((provider): SegnoSender => ({ kind: "provider", provider })),
  { kind: "orchestra" },
  { kind: "cadrega" },
  { kind: "reminder" },
  { kind: "usage" },
  { kind: "connect" },
];

// The approved simulator's own states (/tmp/notifiche-r1/simulatore.html, «Proposta A · Segno»).
const failed: SegnoNotice = { sender: { kind: "orchestra", root: "t1" }, severity: "error", subject: "Refactor del core", word: "Non riuscita", text: "«Test e2e»: connessione interrotta", actions: [{ id: "open", label: "Apri", compact: true }] };
const held: SegnoNotice = { sender: { kind: "orchestra" }, severity: "warn", subject: "Refactor del core", text: "2 risposte in attesa di consegna", actions: [{ id: "deliver", label: "Consegna ora", compact: true }] };
const budget: SegnoNotice = {
  sender: { kind: "orchestra" },
  severity: "block",
  subject: "Refactor del core",
  text: "budget di $40 finito",
  detail: "L'albero ha usato $40,12. Le chat sono ferme finché non concedi altro budget.",
  actions: [
    { id: "grant", label: "Concedi $15", compact: true },
    { id: "open", label: "Apri" },
  ],
};
const approve: SegnoNotice = {
  sender: { kind: "provider", provider: "claude" },
  severity: "block",
  subject: "Claude · Refactor del core",
  text: "vuole eseguire un comando",
  code: "pnpm test --filter core",
  count: 2,
  actions: [
    { id: "allow", label: "Consenti", compact: true },
    { id: "open", label: "Apri" },
  ],
};
const near: SegnoNotice = {
  sender: { kind: "provider", provider: "claude", account: "claude:default", accountLabel: "Claudio" },
  severity: "warn",
  subject: "Claudio",
  text: "",
  usage: [{ provider: "claude", account: "claude:default", label: "Claudio", pct: 92, window: "five_hour", resetsAt: AT_1840 }],
  actions: [{ id: "mute", label: "Silenzia", compact: true }],
};
const multi: SegnoNotice = {
  sender: { kind: "cadrega" },
  severity: "warn",
  subject: "2 account",
  usage: [
    { provider: "claude", label: "Claudio", pct: 95, window: "session", resetsAt: AT_1840 },
    { provider: "codex", label: "Codex 2", pct: 100, window: "weekly", resetsAt: IN_2H, note: "3 chat ferme" },
  ],
  actions: [{ id: "mute", label: "Silenzia", compact: true }],
};
const done: SegnoNotice = { sender: { kind: "cadrega" }, severity: "ok", subject: "Fork riuscito", text: "Refactor del core (copia)" };

const still = (notice: SegnoNotice, more: Partial<Parameters<typeof SegnoCapsule>[0]> = {}) => renderToStaticMarkup(<SegnoCapsule notice={notice} now={NOW} animate={false} {...more} />);
const paths = (html: string) => [...html.matchAll(/ d="([^"]+)"/g)].map((m) => m[1]!);
const css = readFileSync("apps/renderer/src/island/segno/segno.css", "utf8");
/** A rule's declarations, by its exact selector. */
const rule = (selector: string) => {
  const at = css.indexOf(`\n${selector} {`);
  expect(at, selector).toBeGreaterThan(-1);
  return css.slice(at, css.indexOf("}", at));
};

describe("Segno: who speaks", () => {
  it("draws the providers' own logos, the same paths as the picker's marks", () => {
    for (const provider of ["claude", "codex", "grok", "antigravity", "meta", "mistral", "cursor"]) {
      const theirs = paths(renderToStaticMarkup(<ProviderMark provider={provider} />)).join("");
      expect(theirs.length, provider).toBeGreaterThan(20);
      expect(PROVIDER_LOGOS[provider], provider).toBe(theirs);
      expect(paths(renderToStaticMarkup(<SenderGlyph sender={{ kind: "provider", provider }} />))).toEqual([theirs]);
    }
  });

  it("draws OpenCode's monolith in two paths, the picker's, its block at .38 of the current colour", () => {
    const theirs = renderToStaticMarkup(<ProviderMark provider="opencode" />);
    const ours = renderToStaticMarkup(<SenderGlyph sender={{ kind: "provider", provider: "opencode" }} />);
    expect(paths(ours)).toEqual(paths(theirs));
    expect(paths(ours)).toEqual([OPENCODE_LOGO.block, OPENCODE_LOGO.frame]);
    expect(theirs).toContain(`fill-opacity=".38"`);
    expect(OPENCODE_BLOCK).toBe(0.38);
    expect(ours).toContain(`<path d="${OPENCODE_LOGO.block}" fill="currentColor" fill-opacity="0.38"></path>`);
    expect(ours).toContain(`<path d="${OPENCODE_LOGO.frame}" fill="currentColor" fill-rule="evenodd" clip-rule="evenodd"></path>`);
    expect(ours).not.toMatch(/#[0-9a-f]{3,8}\b|url\(/i);
  });

  it("draws Meta as Muse's handwritten «m», the picker's one filled path, under either name", () => {
    const theirs = renderToStaticMarkup(<ProviderMark provider="meta" />);
    // One filled path in the colour round it: no fixed blues, no gradients, no ribbon drawn as a line.
    expect(theirs).toContain('fill="currentColor"');
    expect(theirs).not.toMatch(/#0082FB|url\(#/);
    const ours = renderToStaticMarkup(<SenderGlyph sender={{ kind: "provider", provider: "meta" }} />);
    expect(paths(ours)).toEqual([PROVIDER_LOGOS.meta]);
    expect(paths(ours)).toEqual(paths(theirs));
    expect(ours).toContain(`<path d="${PROVIDER_LOGOS.meta}" fill="currentColor"></path>`);
    expect(ours).not.toMatch(/stroke=|#[0-9a-f]{3,8}|url\(|gradient/i);
    // «muse» is the same provider: the same mark.
    expect(paths(renderToStaticMarkup(<SenderGlyph sender={{ kind: "provider", provider: "muse" }} />))).toEqual([PROVIDER_LOGOS.meta]);
  });

  it("draws Mistral Vibe as its pixel «M», the picker's one path, under every name it goes by", () => {
    const ours = renderToStaticMarkup(<SenderGlyph sender={{ kind: "provider", provider: "mistral" }} />);
    // The logo's seven columns and five rows on a 3-unit lattice: a rectangle a run, no even-odd rule.
    expect(PROVIDER_LOGOS.mistral).toBe("M4.5 4.5h3v3h-3Zm12 0h3v3h-3ZM4.5 7.5h6v3h-6Zm9 0h6v3h-6ZM4.5 10.5h15v3h-15ZM4.5 13.5h3v3h-3Zm6 0h3v3h-3Zm6 0h3v3h-3ZM1.5 16.5h9v3h-9Zm12 0h9v3h-9Z");
    expect(ours).toContain(`<path d="${PROVIDER_LOGOS.mistral}" fill="currentColor"></path>`);
    expect(ours).not.toMatch(/fill-rule|#[0-9a-f]{3,8}\b|url\(/i);
    for (const name of ["vibe", "mistralai"]) expect(paths(renderToStaticMarkup(<SenderGlyph sender={{ kind: "provider", provider: name }} />)), name).toEqual([PROVIDER_LOGOS.mistral]);
  });

  it("draws every sender in the current colour alone, and an unknown provider as Cadrega", () => {
    for (const sender of SENDERS) {
      const html = renderToStaticMarkup(<SenderGlyph sender={sender} />);
      expect(html, JSON.stringify(sender)).toMatch(/currentColor/);
      expect(html, JSON.stringify(sender)).not.toMatch(/#[0-9a-f]{3,8}\b|url\(|gradient|rgb\(/i);
    }
    const cadrega = renderToStaticMarkup(<SenderGlyph sender={{ kind: "cadrega" }} />).replace(/data-sender="[^"]*"/, "");
    expect(renderToStaticMarkup(<SenderGlyph sender={{ kind: "provider", provider: "something-new" }} />).replace(/data-sender="[^"]*"/, "")).toBe(cadrega);
    expect(paths(renderToStaticMarkup(<SenderGlyph sender={{ kind: "provider", provider: "gemini" }} />))).toEqual([PROVIDER_LOGOS.antigravity]);
  });

  it("Orchestra is always its circle: one path, whatever happened", () => {
    expect(ORCHESTRA_CIRCLE).toBe(ORCHESTRA_PATHS.circle);
    const glyphs = SEVERITIES.map((severity) => renderToStaticMarkup(<SegnoMark sender={{ kind: "orchestra", root: "t" }} severity={severity} />).match(/<svg class="sg-glyph".*?<\/svg>/)![0]);
    expect(new Set(glyphs).size).toBe(1);
    expect(paths(glyphs[0]!)).toEqual([ORCHESTRA_PATHS.circle]);
    expect(glyphs[0]).not.toContain(ORCHESTRA_PATHS.squircle);
    for (const notice of [failed, held, budget]) expect(paths(still(notice).match(/<svg class="sg-glyph".*?<\/svg>/)![0])).toEqual([ORCHESTRA_PATHS.circle]);
  });

  it("several accounts at once speak as the usage gauge, whoever sent them", () => {
    expect(senderOf(multi)).toEqual({ kind: "usage" });
    expect(senderOf(near)).toBe(near.sender);
    expect(still(multi)).toContain('<svg class="sg-glyph" data-sender="usage"');
    expect(still(near)).toContain('<svg class="sg-glyph" data-sender="claude"');
  });
});

describe("Segno: the badge and the ring", () => {
  it("puts a badge only on what failed (×) and on what waits for an answer (?)", () => {
    expect(SEVERITIES.map(badgeOf)).toEqual([null, null, null, "error", "ask"]);
    for (const severity of ["ok", "info", "warn"] as const) expect(renderToStaticMarkup(<SegnoMark sender={{ kind: "cadrega" }} severity={severity} />)).not.toContain("sg-badge");
    expect(still(failed)).toContain('class="sg-badge" data-badge="error"');
    expect(still(budget)).toContain('class="sg-badge" data-badge="ask"');
    expect(still(approve)).toContain('class="sg-badge" data-badge="ask"');
    // Nothing else is added to the mark: no check on a confirmation, no «!» on a warning.
    for (const notice of [done, held, near, multi]) {
      const mark = still(notice).match(/<span class="sg-mark">.*?<\/span>(?=<span class="sg-fold")/)![0];
      expect(mark.match(/<svg/g), notice.subject).toHaveLength(1);
    }
    expect(rule(".sg-badge[data-badge=\"error\"]")).toContain("var(--sg-danger)");
    expect(rule(".sg-badge[data-badge=\"ask\"]")).toContain("var(--sg-warn)");
  });

  it("draws the ring only for what has a time to leave by, where that time stands", () => {
    expect(still(done)).not.toContain("sg-ring");
    expect(still(budget)).not.toContain("sg-ring");
    const running = still(done, { life: { totalMs: 2400, leftMs: 1800, running: true } });
    expect(running).toMatch(/<svg class="sg-ring"[^>]*><circle cx="14" cy="14" r="12.75" pathLength="100" style="animation-duration:2400ms;animation-timing-function:steps\(24, end\);animation-delay:-600ms;animation-play-state:running;stroke-dashoffset:25"/);
    const paused = renderToStaticMarkup(<SegnoRing life={{ totalMs: 5000, leftMs: 5000, running: false }} />);
    expect(paused).toContain("animation-delay:0ms;animation-play-state:paused;stroke-dashoffset:0");
    expect(ringOffset(0, 5000)).toBe(100);
    expect(ringOffset(9000, 5000)).toBe(0);
    expect(ringOffset(100, 0)).toBe(100);
    // Under the pointer it stands still, whatever the host said.
    expect(rule(".sg:hover .sg-ring circle")).toContain("animation-play-state: paused !important");
  });
});

describe("Segno: the words", () => {
  it("writes the subject in bold, the state's word tinted, then what happened", () => {
    expect(renderToStaticMarkup(<SegnoText notice={failed} />)).toBe(
      '<span class="sg-text"><b>Refactor del core</b><span class="sg-what"> <span class="sg-word" data-tone="danger">Non riuscita</span> · <span class="sg-said">«Test e2e»: connessione interrotta</span></span></span>',
    );
    // A warning: its sentence in amber. Anything else: no tint at all.
    expect(renderToStaticMarkup(<SegnoText notice={held} />)).toContain('<span class="sg-said" data-tone="warn">2 risposte in attesa di consegna</span>');
    for (const notice of [done, budget, approve]) expect(renderToStaticMarkup(<SegnoText notice={notice} />)).not.toContain("data-tone");
    expect(renderToStaticMarkup(<SegnoText notice={{ subject: "Fork riuscito", severity: "ok" }} />)).toBe('<span class="sg-text"><b>Fork riuscito</b></span>');
    expect(rule('.sg-word[data-tone="danger"]')).toContain("var(--sg-danger)");
    expect(spoken(failed, NOW)).toBe("Refactor del core: Non riuscita, «Test e2e»: connessione interrotta");
    expect(still(failed)).toContain('role="group" aria-label="Refactor del core: Non riuscita, «Test e2e»: connessione interrotta"');
  });

  it("draws a limit as its account's five ticks and share, the last tick amber from the threshold and red at the limit", () => {
    expect(ticks(92)).toEqual(["on", "on", "on", "on", "warn"]);
    expect(ticks(100)).toEqual(["on", "on", "on", "on", "danger"]);
    expect(ticks(61)).toEqual(["on", "on", "on", "off", "off"]);
    expect(ticks(61, 60)).toEqual(["on", "on", "warn", "off", "off"]);
    expect(ticks(4)).toEqual(["off", "off", "off", "off", "off"]);
    expect(ticks(140)).toEqual(ticks(100));
    expect(renderToStaticMarkup(<SegnoTicks pct={92} />)).toBe('<span class="sg-ticks" role="img" aria-label="92%"><i data-tick="on"></i><i data-tick="on"></i><i data-tick="on"></i><i data-tick="on"></i><i data-tick="warn"></i></span>');

    // One account: its name, ticks, share in amber, window and reset; no logo beside the name (the mark is it).
    const one = renderToStaticMarkup(<SegnoSegments usage={near.usage!} now={NOW} />);
    expect(one).toContain('<b>Claudio</b><span class="sg-ticks"');
    expect(one).toContain('<span class="sg-what sg-num"><span data-level="near">92%</span> · 5 h · reset 18:40</span>');
    expect(one).not.toContain("sg-glyph");
    // Under the person's own threshold nothing is tinted.
    expect(renderToStaticMarkup(<SegnoSegments usage={near.usage!} now={NOW} threshold={95} />)).toContain('<span data-level="under">92%</span>');

    // Several: each with its provider's logo; the share, or at the limit when it comes back.
    const two = still(multi);
    expect(two.match(/class="sg-seg"/g)).toHaveLength(2);
    expect(two).toContain('data-sender="claude" viewBox="0 0 24 24" width="13"');
    expect(two).toContain('<span class="sg-what sg-num"><span data-level="near">95%</span></span>');
    expect(two).toContain('<i data-tick="danger"></i></span><span class="sg-what sg-num">reset fra 2 h</span>');
    expect(two).not.toContain("sg-text");
    expect(spoken(multi, NOW)).toBe("Claudio 95% · 5 h · reset 18:40, Codex 2 100% · settimana · reset fra 2 h · 3 chat ferme");
  });

  it("says a window and its reset in few words", () => {
    expect(["session", "five_hour", "weekly", "seven_day", "monthly", "credits", "model:Fable", "5 h", undefined].map(windowLabel)).toEqual(["5 h", "5 h", "settimana", "settimana", "mese", "crediti", "settimana Fable", "5 h", ""]);
    expect(resetLabel(NOW + 20 * 60_000, NOW)).toBe("reset fra 20 min");
    expect(resetLabel(IN_2H, NOW)).toBe("reset fra 2 h");
    expect(resetLabel(AT_1840, NOW)).toBe("reset 18:40");
    expect(resetLabel(new Date(2026, 11, 7, 9, 0).getTime(), NOW)).toBe("reset lun 09:00");
    expect(resetLabel(new Date(2027, 0, 4, 9, 0).getTime(), NOW)).toMatch(/^reset 4 gen/);
    expect(resetLabel(null, NOW)).toBe("");
    expect(resetLabel(NOW - 1, NOW)).toBe("");
    // A limit reached with no reset known still says its share.
    expect(usageWords({ provider: "grok", label: "Grok", pct: 100 }, NOW, true)).toEqual({ pct: "100%", rest: "" });
    expect(usageDetail({ provider: "grok", label: "Grok", pct: 37.6, window: "credits" }, NOW)).toBe("38% · crediti");
  });
});

describe("Segno: what can be done", () => {
  it("in the capsule is text, never a pill: the one action, the count, the close", () => {
    const html = still(approve, { onClose: () => {} });
    const row = html.slice(0, html.indexOf('<div class="sg-more"'));
    expect(row).toContain('<button type="button" class="sg-act" data-action="allow">Consenti</button>');
    expect(row).not.toContain("Apri");
    expect(row).toContain('class="sg-count sg-num" title="Passa alla successiva" aria-label="Altre 2: passa alla successiva">+2</button>');
    expect(row).toContain('class="sg-close" aria-label="Chiudi"');
    expect(row).not.toContain("sg-button");
    // No ground, no outline, no radius of their own: coloured text and a plain number.
    for (const selector of [".sg .sg-act", ".sg .sg-count"]) expect(rule(selector)).not.toMatch(/background|border|box-shadow/);
    expect(rule(".sg .sg-act")).toContain("color: var(--sg-info)");
    // No count when nothing waits, no × unless the host can close it, no action unless one is compact.
    const bare = still(done);
    expect(bare).not.toMatch(/sg-count|sg-close|sg-act/);
    expect(still({ ...budget, actions: [{ id: "open", label: "Apri" }] })).not.toContain("sg-act");
  });

  it("in the card the buttons are full ones: the first filled, the others with a hairline", () => {
    const card = renderToStaticMarkup(<SegnoCardBody notice={budget} now={NOW} />);
    expect(card).toBe(
      '<p class="sg-detail">L&#x27;albero ha usato $40,12. Le chat sono ferme finché non concedi altro budget.</p>' +
        '<div class="sg-buttons"><button type="button" class="sg-button" data-face="primary" data-action="grant">Concedi $15</button><button type="button" class="sg-button" data-face="secondary" data-action="open">Apri</button></div>',
    );
    expect(rule('.sg .sg-button[data-face="primary"]')).toMatch(/background: var\(--s-primary-bg, var\(--sg-on\)\)/);
    expect(rule(".sg .sg-button")).toContain("border: 1px solid var(--sg-edge)");
    expect(renderToStaticMarkup(<SegnoCardBody notice={approve} now={NOW} />)).toContain('<code class="sg-code">pnpm test --filter core</code>');
    const meters = renderToStaticMarkup(<SegnoCardBody notice={multi} now={NOW} />);
    expect(meters).toContain('<i data-level="near" style="width:95%"></i>');
    expect(meters).toContain('<i data-level="reached" style="width:100%"></i>');
    expect(meters).toContain('<span class="sg-use-said sg-num">100% · settimana · reset fra 2 h · 3 chat ferme</span>');
    expect(renderToStaticMarkup(<SegnoCardBody notice={done} now={NOW} />)).toBe("");
    // Open: the capsule's own text action gives way to the card's buttons; closed, the card is out of reach.
    expect(still(budget, { card: true })).toMatch(/data-card="true"/);
    expect(rule(".sg[data-card] .sg-act")).toContain("display: none");
    expect(still(budget)).toContain('<div class="sg-more" inert="">');
    expect(still(budget, { card: true })).toContain('<div class="sg-more">');
  });

  it("a press is the control's own: it acts, and does not also open the card", () => {
    const stop = vi.fn(),
      onAction = vi.fn(),
      onNext = vi.fn(),
      onClose = vi.fn();
    const press = (el: unknown) => (el as { props: { onClick: (e: unknown) => void } }).props.onClick({ stopPropagation: stop });
    const allow = approve.actions![0]!;
    press(SegnoTextAction({ action: allow, onAction }));
    expect(onAction).toHaveBeenCalledWith(allow);
    press(SegnoCount({ count: 2, onNext }));
    press(SegnoClose({ onClose }));
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(3);
    expect(SegnoCount({ count: 0 })).toBeNull();
  });
});

describe("Segno: at rest, and the way in and out", () => {
  it("a waiting request rests as its mark alone, with how many when more than one", () => {
    const one = renderToStaticMarkup(<SegnoRest notice={approve} />);
    expect(one).toContain('class="sg-rest" title="In attesa di te" aria-label="Una richiesta in attesa di te"');
    expect(one).toContain('data-badge="ask"');
    expect(one).not.toMatch(/sg-ring|<b[ >]/);
    const three = renderToStaticMarkup(<SegnoRest notice={approve} count={3} />);
    expect(three).toContain('aria-label="3 richieste in attesa di te"');
    expect(three).toContain('<b class="sg-num">3</b>');
  });

  it("arrives closed on its mark and opens from it; without motion it is simply there", () => {
    const arriving = renderToStaticMarkup(<SegnoCapsule notice={held} now={NOW} />);
    expect(arriving).not.toMatch(/data-open|data-settled|data-gone/);
    // The words are in the page from the start, so their width can be measured.
    expect(arriving).toContain("2 risposte in attesa di consegna");
    expect(still(held)).toMatch(/data-severity="warn" data-open="true" data-settled="true"/);
    expect(renderToStaticMarkup(<SegnoCapsule notice={held} now={NOW} animate={false} open={false} />)).toContain('data-gone="true"');
    expect(still(held, { reducedMotion: true })).toContain('data-reduced="true"');
  });

  it("moves by opacity, transform and width alone: no blur, no bounce, no coloured edge; reduced motion only fades", () => {
    expect(css).not.toMatch(/blur\(|backdrop-filter|filter:/);
    // No curve leaves 0–1 (an overshoot), and the only keyframes are the ring, the pulse and the rest's way in.
    for (const m of css.matchAll(/cubic-bezier\(([^)]+)\)/g)) for (const n of m[1]!.split(",").map(Number)) expect(n >= 0 && n <= 1, m[0]).toBe(true);
    expect([...css.matchAll(/@keyframes ([\w-]+)/g)].map((m) => m[1]).sort()).toEqual(["sg-bump", "sg-rest-fade", "sg-rest-in", "sg-ring"]);
    expect(rule(".sg-fold")).toMatch(/transition:\s*max-width 0\.28s var\(--sg-ease\),\s*opacity 0\.18s ease 0\.04s/);
    // Severity tints text, ticks and the badge: never the capsule's edge or ground.
    expect(css).not.toMatch(/\.sg\[data-severity/);
    expect(css).not.toMatch(/inset 0 0 0 1/);
    expect(rule(".sg")).not.toMatch(/--sg-(warn|danger|info)\)/);
    const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduced).toMatch(/\.sg \.sg-fold \{\s*transition: opacity 0\.18s ease;/);
    expect(reduced).toMatch(/\.sg \.sg-mark\[data-bump\] \{\s*animation: none;/);
    expect(rule(".sg[data-reduced] .sg-fold")).toMatch(/transition: opacity 0\.18s ease;/);
  });
});
