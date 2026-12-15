/**
 * The Riepilogo's sections drawn as the native card draws them («Raffinata»): «Server» on one line with
 * its port standing on the card, «Processi» without a dot, one «Artefatti» for pictures and widgets,
 * «Obiettivo» calm at rest, «Orchestra» in its accounts' colours with no pill at rest and a stop
 * with the pointer, «Subagenti» with its counts in the tooltip, the fork with the timeline's glyph.
 */
import { readFileSync } from "node:fs";
import { renderToStaticMarkup as render } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ChatMedia, EnvironmentResource, ExecutionSummary, WidgetEntry } from "@cadrega/contracts";

// They touch the page on import; what is checked is the account's colour handed to the mark.
vi.mock("../ModelPicker", () => ({
  ProviderMark: ({ provider, tint }: { provider: string; tint?: { id: string } }) => <i className={`provider-mark ${provider}`} data-tint={tint?.id} />,
}));
vi.mock("../AgentAvatar", () => ({ AgentAvatar: ({ id, provider, live }: { id: string; provider?: string; live?: boolean }) => <i className={`agent-avatar ${provider} ${id}${live ? " is-live" : ""}`} /> }));

const { AgentsBlock, AppsBlock, ArtifactsBlock, ForkRow, ProcessBlock, ServerBlock, WorkBlock } = await import("./sections");
const { StartedRows } = await import("./StartedRows");
const { artifactsOf, workOf } = await import("./data");

const resource = (patch: Partial<EnvironmentResource>): EnvironmentResource => ({ id: "r", conversationId: "c", kind: "terminal", source: "user", title: "t", pid: 1, status: "running", startedAt: 0, ports: [], ...patch });
const noop = () => {};
/** The markup, without React's text separators. */
const renderToStaticMarkup = (node: Parameters<typeof render>[0]) => render(node).replaceAll("<!-- -->", "");

describe("«Server»", () => {
  const servers = [{ resourceId: "vite", title: "vite", ports: [{ port: 5173, since: 0 }, { port: 24678, since: 0 }], startedBy: "agent" as const, since: Date.now() - 12 * 60_000 }];
  it("is one line per port: its globe, its title, the port on a raised chip, no second line and no «Apri»", () => {
    const html = renderToStaticMarkup(<ServerBlock servers={servers} said={{}} stopping={new Set()} readOnly={false} onOpen={noop} onStop={noop} />);
    expect(html.match(/class="activity-row is-action act-server"/g)).toHaveLength(2);
    expect(html.match(/data-glyph="globe"/g)).toHaveLength(2);
    expect(html).toContain('<span class="act-chip" data-port-chip="">:5173</span>');
    expect(html).toContain(":24678</span>");
    expect(html).not.toContain(">Apri<");
    expect(html).not.toContain("activity-server-meta");
    // Who started it and since when: the tooltip's.
    expect(html).toContain('title="localhost:5173\nAvviato da un agente · da 12 min"');
    expect(html.match(/class="act-stop"/g)).toHaveLength(2);
  });
  it("keeps no stop on another Computer's page or while stopping, and says in amber what it was told", () => {
    expect(renderToStaticMarkup(<ServerBlock servers={servers} said={{}} stopping={new Set()} readOnly onOpen={noop} onStop={noop} />)).not.toContain("act-stop");
    expect(renderToStaticMarkup(<ServerBlock servers={servers} said={{}} stopping={new Set(["vite"])} readOnly={false} onOpen={noop} onStop={noop} />)).not.toContain("act-stop");
    const told = renderToStaticMarkup(<ServerBlock servers={servers} said={{ vite: "Spento" }} stopping={new Set()} readOnly={false} onOpen={noop} onStop={noop} />);
    expect(told).toContain("data-said");
    expect(told).toContain("Spento");
  });
});

describe("«Processi in background»", () => {
  const list = [resource({ id: "dev", title: "npm run dev", command: "npm run dev", terminalId: "t1", usage: { memoryMb: 4300, cpu: 12, heavy: "memory" } }), resource({ id: "w", title: "watch", command: "watch", terminalId: "t2", usage: { memoryMb: 300, cpu: 1 } })];
  it("draws rows with no dot: what it costs at the right, amber past its bounds", () => {
    const html = renderToStaticMarkup(<ProcessBlock processes={list} folded={false} onToggleFold={noop} all={false} onToggleAll={noop} stopping={new Set()} readOnly={false} onOpen={noop} onStop={noop} />);
    expect(html).toContain('<span class="act-usage is-heavy">4,2 GB · 12 %</span>');
    expect(html).toContain('<span class="act-usage">300 MB · 1 %</span>');
    expect(html).not.toContain("activity-usage");
    expect(html.match(/data-glyph="terminal"/g)).toHaveLength(2);
    const css = readFileSync(new URL("../activity-panel.css", import.meta.url), "utf8");
    expect(css).not.toMatch(/\.act-usage[^{]*::before/);
  });
  it("shows six, then «Mostra altri N»; folded, only its title", () => {
    const many = Array.from({ length: 8 }, (_, i) => resource({ id: `p${i}`, title: `p${i}`, command: "x", terminalId: `t${i}` }));
    const html = renderToStaticMarkup(<ProcessBlock processes={many} folded={false} onToggleFold={noop} all={false} onToggleAll={noop} stopping={new Set()} readOnly={false} onOpen={noop} onStop={noop} />);
    expect(html.match(/act-process"/g)).toHaveLength(6);
    expect(html).toContain("Mostra altri 2");
    const folded = renderToStaticMarkup(<ProcessBlock processes={many} folded onToggleFold={noop} all={false} onToggleAll={noop} stopping={new Set()} readOnly={false} onOpen={noop} onStop={noop} />);
    expect(folded).not.toContain("act-process");
    expect(folded).toContain('aria-expanded="false"');
  });
});

describe("«Artefatti»", () => {
  const media = [{ id: "p1", name: "uno.png", type: "image/png", createdAt: 50 }, { id: "p2", name: "due.png", type: "image/png", createdAt: 30 }, { id: "p3", name: "tre.png", type: "image/png", createdAt: 10 }] as ChatMedia[];
  const widgets = [{ itemId: "w1", conversationId: "c", seq: 1, createdAt: 40, visual: { title: "Grafico" } }, { itemId: "w2", conversationId: "c", seq: 2, createdAt: 20, visual: { title: "Tabella" } }] as unknown as WidgetEntry[];
  it("is one section for pictures and widgets, newest first, the fourth counting the rest, the gallery on its title", () => {
    const html = renderToStaticMarkup(<ArtifactsBlock view={artifactsOf(media, widgets)!} attachmentURL={(id) => `att://${id}`} folded={false} onToggleFold={noop} readOnly={false} onGallery={noop} onPicture={noop} onWidget={noop} />);
    expect(html).toContain('data-group="artifacts"');
    expect(html).toContain(">Artefatti<");
    expect(html.match(/class="act-tile"/g)).toHaveLength(4);
    expect([...html.matchAll(/data-kind="(\w+)"/g)].map((m) => m[1])).toEqual(["picture", "widget", "picture", "widget"]);
    expect(html).toContain('src="att://p1"');
    expect(html).toContain('title="Grafico"');
    expect(html).toContain('<span class="act-tile-more">+2</span>');
    expect(html).toContain('aria-label="Galleria"');
    expect(html).not.toContain("Visualizza tutto");
    expect(html).not.toMatch(/>(Media|Widget)</);
  });
  it("keeps its four places with fewer, and on another Computer's page is shown, not opened", () => {
    const html = renderToStaticMarkup(<ArtifactsBlock view={artifactsOf(media.slice(0, 1), [])!} folded={false} onToggleFold={noop} readOnly onGallery={noop} onPicture={noop} onWidget={noop} />);
    expect(html.match(/act-tile is-empty/g)).toHaveLength(3);
    expect(html).toContain("disabled");
    expect(html).not.toContain("Galleria");
  });
});

describe("«Obiettivo»", () => {
  const work = workOf({ id: "c", work: { goal: "Portare il Riepilogo sul web", rev: 2, decisions: ["Niente push"], milestones: [{ id: "m1", title: "Leggere", status: "completed" }, { id: "m2", title: "Scrivere", status: "in_progress", note: "Con i test" }] } } as never, [])!;
  it("is calm at rest: its milestones a line each, the goal and the decisions behind its «i», a note behind its chevron", () => {
    const html = renderToStaticMarkup(<WorkBlock work={work} folded={false} onToggleFold={noop} />);
    expect(html).toContain('<span class="activity-count">· 1 di 2</span>');
    expect(html).not.toContain("Portare il Riepilogo sul web</div>");
    expect(html).not.toContain("data-work-goal");
    expect(html).not.toContain("Niente push");
    expect(html).not.toContain("Con i test");
    expect(html).toMatch(/<button type="button" class="act-title-button" aria-label="Obiettivo e decisioni" aria-pressed="false"[^>]*data-work-info="">/);
    expect(html.match(/<li class="act-line"/g)).toHaveLength(2);
    // Only the milestone with something to open has its chevron and a press.
    expect(html).toMatch(/<li class="act-line" data-state="running" data-milestone="m2"><button type="button" class="act-line-body" title="Scrivere\nin corso" aria-expanded="false">/);
    expect(html).toMatch(/<li class="act-line" data-state="completed" data-milestone="m1"><span class="act-line-body"/);
    expect(html.match(/act-line-chev/g)).toHaveLength(1);
  });
  it("folded, is its title alone, without its «i»", () => {
    const html = renderToStaticMarkup(<WorkBlock work={work} folded onToggleFold={noop} />);
    expect(html).not.toContain("act-line");
    expect(html).not.toContain("data-work-info");
    expect(html).toContain("data-folded");
  });
});

describe("«Orchestra»", () => {
  const rows = [
    { id: "a", title: "Revisione", provider: "codex", word: "Al lavoro", depth: 0, amber: false, red: false, working: true, done: false, stop: { kind: "run" as const, parent: "c", runId: "r1" } },
    { id: "b", title: "Docs", provider: "opencode", word: "Finita", depth: 1, amber: false, red: false, working: false, done: true, stop: null },
    { id: "d", title: "Rotta", provider: "claude", word: "Non riuscita", depth: 0, amber: false, red: true, working: false, done: false, stop: null },
  ];
  const presetOf = (id: string, provider: string | undefined) => ({ id: provider === "opencode" ? "graphite" : id === "a" ? "aqua" : "terracotta" }) as never;
  it("wears each account's colour, OpenCode's graphite, no pill and no word at rest; a stop only for one at work", () => {
    const html = renderToStaticMarkup(<StartedRows client={{ request: vi.fn(), error: { set: vi.fn() } } as never} rows={rows} presetOf={presetOf} onOpen={noop} />);
    expect(html).toContain('<i class="provider-mark codex" data-tint="aqua"></i>');
    expect(html).toContain('<i class="provider-mark opencode" data-tint="graphite"></i>');
    expect(html).toContain('<i class="provider-mark claude" data-tint="terracotta"></i>');
    expect(html.match(/class="act-stop"/g)).toHaveLength(1);
    expect(html).toContain('aria-label="Ferma Revisione"');
    expect(html).not.toMatch(/od-word|od-figure|badge|pill/);
    // Its words are its tooltip; where it stands is its mark and its title's ink.
    expect(html).toContain('title="Al lavoro"');
    expect(html).toContain("data-breathing");
    expect(html).toContain('data-tone="done"');
    expect(html).toContain('data-tone="failed"');
    expect(html).toContain('style="padding-left:16px"');
  });
  it("stands still while the chat rests", () => {
    expect(renderToStaticMarkup(<StartedRows client={{} as never} rows={rows} presetOf={presetOf} rests onOpen={noop} />)).not.toContain("data-breathing");
  });
});

describe("«Subagenti», the fork, the apps", () => {
  it("«Subagenti»: the marks, «N in esecuzione», how many ended only in the tooltip", () => {
    const faces = [{ id: "a1", provider: "claude", status: "running", conversationId: "c" }, { id: "a2", provider: "codex", status: "completed", conversationId: "c" }] as ExecutionSummary[];
    const html = renderToStaticMarkup(<AgentsBlock agents={{ faces, running: 1, finished: 3 }} rests={false} disabled={false} onOpen={noop} />);
    expect(html).toContain('<span class="activity-label">1 in esecuzione</span>');
    expect(html).toContain('title="1 in esecuzione · 3 completati"');
    expect(html).not.toContain(">3 completati<");
    expect(html).toContain("agent-avatar claude a1 is-live");
    expect(renderToStaticMarkup(<AgentsBlock agents={{ faces, running: 1, finished: 0 }} rests disabled={false} onOpen={noop} />)).toContain("run-rest");
  });
  it("the fork: the timeline's glyph, the source's title that opens it, «Fork di «…»» in the tooltip", () => {
    const html = renderToStaticMarkup(<ForkRow fork={{ of: true, parent: { id: "s", title: "Origine" }, forks: 2 }} onOpen={noop} />);
    expect(html).toContain('data-glyph="forkChat"');
    expect(html).toContain('title="Fork di «Origine»\n2 fork"');
    expect(html).toContain('<span class="activity-label">Origine</span>');
    const gone = renderToStaticMarkup(<ForkRow fork={{ of: true, parent: null, forks: 0 }} />);
    expect(gone).toContain(">Fork<");
    expect(gone).not.toContain("<button");
    expect(renderToStaticMarkup(<ForkRow fork={{ of: false, parent: null, forks: 1 }} />)).toContain("Chat d&#x27;origine");
  });
  it("an app: its title, its note, its rows with details at the right, a link underlined", () => {
    const html = renderToStaticMarkup(<AppsBlock sections={[{ appId: "x", title: "Deploy", note: "Ultimo rilascio", rows: [{ label: "prod", detail: "ok", url: "https://x.test" }, { label: "staging", detail: "lento", status: "warn" }] }] as never} />);
    expect(html).toContain(">Deploy<");
    expect(html).toContain('<div class="act-sub is-quiet">Ultimo rilascio</div>');
    expect(html).toContain('<a class="act-sub is-link" href="https://x.test" target="_blank" rel="noreferrer noopener">');
    expect(html).toContain('<span class="act-sub-detail is-warn">lento</span>');
  });
});
