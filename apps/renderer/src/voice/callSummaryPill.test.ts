/**
 * A call in the timeline (CallSummaryPill.tsx), as Grok Bot draws it: closed, one discreet
 * centred line — the waveform, what the call was about, its length — and, opened in place,
 * a card with «···», the same line as its head and «×», and the call's transcript as
 * bubbles (the person on the right in the Bot's colour, the voice on the left), read with
 * `voice.call.get`. Nothing opens beside the chat. And where it stands among a Bot's messages.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { Cell } from "@cadrega/client";
import type { Item } from "@cadrega/contracts";
import { transcriptRows } from "../../../../packages/client/src/work-log";
import { Entry, WorkLog } from "../WorkLog";
import { CARD_FOLD_MS, CallSummaryPill, transcriptText } from "./CallSummaryPill";
import { callCardTitle, callDuration, callHasLength, callLength } from "./callFormat";
import { card, clientWith, decode, entries, savedCall } from "./callFixtures";
import { keepCallRecord } from "./callRecords";
import { withCallCards } from "./callTimeline";

vi.mock("@numeric-text/react", () => ({ default: ({ value }: { value: string }) => value }));

const draw = (patch = {}, props: { defaultOpen?: boolean; speaker?: string; kept?: boolean } = {}) => {
  const client = clientWith({});
  if (props.kept) keepCallRecord(client, savedCall({ id: "call-0" }));
  return decode(renderToStaticMarkup(createElement(CallSummaryPill, { client, call: card(patch), defaultOpen: props.defaultOpen, speaker: props.speaker })));
};
const labels = (html: string) => [...html.matchAll(/<button[^>]*aria-label="([^"]+)"/g)].map((m) => m[1]);
const source = readFileSync(new URL("./CallSummaryPill.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("./call-pill.css", import.meta.url), "utf8");

describe("closed: one centred line", () => {
  it("the waveform, the call's title and its length: «Created ciao.txt & conferma.txt on Desktop · 01:17»", () => {
    const html = draw({ title: "Created ciao.txt & conferma.txt on Desktop", durationMs: 77_000 });
    expect(html).toContain('data-call-card="call-0"');
    expect(html).toContain('data-fold="closed"');
    expect(html).toMatch(/<button[^>]*class="call-line"[^>]*aria-expanded="false"/);
    expect(html).toContain('data-icon="wave"');
    expect(html).toMatch(/class="call-line-title">Created ciao\.txt & conferma\.txt on Desktop</);
    expect(html).toMatch(/class="call-line-time"><span aria-hidden="true">·<\/span> 01:17</);
    expect(labels(html)).toEqual(["Created ciao.txt & conferma.txt on Desktop, 01:17. Mostra la trascrizione"]);
    // Closed, nothing of the transcript is drawn or read.
    expect(html).not.toContain("vc-bubble");
    expect(html).not.toContain("call-card-head");
  });
  it("without a title, the summary's first line; without either, «Chat vocale»", () => {
    expect(draw()).toMatch(/class="call-line-title">Hai scambiato qualche battuta informale con la voce\.</);
    expect(draw({ summary: undefined, summaryStatus: "none" })).toMatch(/class="call-line-title">Chat vocale</);
    expect(callCardTitle(card({ title: "  ", summary: "Prima riga.\nSeconda riga." }))).toBe("Prima riga.");
    expect(callCardTitle(card({ title: "x".repeat(200) }))).toHaveLength(120);
  });
  it("pulses lightly while the core writes the summary, and not after", () => {
    expect(draw({ summaryStatus: "pending", summary: undefined })).toMatch(/class="call-line-title" data-pending="">Chat vocale</);
    expect(draw()).not.toContain("data-pending");
    const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduced).toContain(".call-line-title[data-pending],");
  });
  it("a call refused, one never answered, one cut off: how it went, and a length only if it was answered", () => {
    const declined = draw({ status: "declined", durationMs: 0, direction: "incoming", summaryStatus: "unavailable", summary: undefined });
    expect(declined).toMatch(/class="call-line-title">Chiamata rifiutata</);
    expect(declined).toContain('data-status="declined"');
    expect(declined).not.toContain("call-line-time");
    expect(draw({ status: "missed", durationMs: 0, direction: "incoming" })).toMatch(/class="call-line-title">Chiamata persa</);
    expect(draw({ status: "missed", durationMs: 0, direction: "outgoing" })).toMatch(/class="call-line-title">Chiamata senza risposta</);
    const failed = draw({ status: "failed", durationMs: 4000, summary: undefined, summaryStatus: "none" });
    expect(failed).toMatch(/class="call-line-title">Chiamata interrotta</);
    expect(failed).toContain("00:04");
    expect(callHasLength({ status: "ended" })).toBe(true);
    expect(callHasLength({ status: "missed" })).toBe(false);
  });
});

describe("opened in place", () => {
  it("a card: «···», the line as its head, «×», and the transcript as bubbles", () => {
    const html = draw({ title: "Saluti", durationMs: 34_000 }, { defaultOpen: true, kept: true });
    expect(html).toContain('data-fold="open"');
    expect(labels(html)).toEqual(["Altro", "Saluti, 00:34. Chiudi la trascrizione", "Chiudi la trascrizione"]);
    expect(html).toMatch(/<button[^>]*class="call-line is-head"[^>]*aria-expanded="true"/);
    expect(html).toMatch(/aria-label="Altro"[^>]*aria-haspopup="menu"[^>]*aria-expanded="false"/);
    // The person on the right, the voice on the left: the roles the styles place.
    expect([...html.matchAll(/class="vc-bubble" data-role="(\w+)"/g)].map((m) => m[1])).toEqual(["assistant", "user", "assistant"]);
    expect(html).toContain("Ehi, dai, come andiamo?");
    expect(html).toContain('data-fade="none"');
    expect(html).not.toContain("Carico trascrizione");
  });
  it("«Carico trascrizione…» until `voice.call.get` answers", () => {
    const html = draw({}, { defaultOpen: true });
    expect(html).toMatch(/class="call-card-note"[^>]*data-pending="">Carico trascrizione…</);
    expect(source).toContain("useCallRecord(client, call.callId, open)");
  });
  it("the transcript scrolls inside 320 px and fades at its edges; the person's bubbles take the Bot's colour", () => {
    const rule = (selector: string) => css.slice(css.indexOf(`\n${selector} {`)).split("}")[0]!;
    expect(rule(".call-card-log")).toContain("max-height: 320px");
    expect(rule(".vc-bubbles[data-fade]")).toContain("mask-image: linear-gradient(to bottom, transparent 0");
    expect(rule(".call-card")).toContain("--vc-own: var(--bot-bubble-own,");
    expect(rule('.call-card-log .vc-bubble[data-role="user"]')).toContain("background: var(--vc-own)");
    expect(rule('.vc-bubble[data-role="user"]')).toContain("align-self: flex-end");
    // It opens and folds with a motion, and with reduced motion it does not.
    expect(rule(".call-card-fold")).toContain("animation: call-unfold");
    expect(CARD_FOLD_MS).toBe(180);
    expect(css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"))).toContain(".call-card-fold,");
  });
  it("never opens a panel or a tab beside the chat", () => {
    for (const gone of ["callNav", "openPanel", "voice.open", "openVoice"]) expect(source).not.toContain(gone);
  });
  it("«Copia trascrizione»: one sentence per line, each with who said it", () => {
    expect(transcriptText(entries, { user: "Tu", assistant: "Ada" })).toBe(
      ["Ada: Ciao Vitali, buongiorno.", "Tu: Ehi, dai, come andiamo?", "Ada: Bene! Tranquillo qui, pronto a darti una mano."].join("\n"),
    );
    expect(transcriptText([{ id: "s", role: "system", text: "Chiamata avviata", at: 1 }, { id: "e", role: "user", text: "  ", at: 2 }])).toBe("");
  });
});

describe("its words", () => {
  it("a call's length, as the pill's timer says it", () => {
    expect(callLength(77_000)).toBe("01:17");
    expect(callLength(18_400)).toBe("00:18");
    expect(callLength(3_725_000)).toBe("1:02:05");
    expect(callLength(-5)).toBe("00:00");
    expect(callDuration(252_000)).toBe("4:12");
  });
});

it("WorkLog omits a legacy call row and its standalone entry in ordinary chats", () => {
  const client = clientWith({});
  const item: Item = {
    id: "legacy", conversationId: "chat-1", runId: "r", kind: "notice", status: "completed", provider: "claude",
    title: "Chiamata", text: "Chiamata vocale", order: 1, seq: 1, length: 15, call: card(),
  };
  client.items.set(item.id, new Cell(item));
  const row = transcriptRows([item], new Map()).find(row => row.type === "work");
  if (!row) throw new Error("Missing legacy call row");
  for (const view of ["compact", "reasoning", "detailed"] as const) {
    const props = { client, disclosures: new Map<string, boolean>(), view };
    expect(renderToStaticMarkup(createElement(WorkLog, { ...props, row, lastSegment: true, onFork: () => {} }))).toBe("");
    expect(renderToStaticMarkup(createElement(Entry, { ...props, entry: row.tail[0]!, live: false }))).toBe("");
  }
});

describe("among a Bot's messages", () => {
  const item = (id: string, extra: object = {}) => ({ id, ...extra });
  it("a finished call stays where it happened, though it is neither a message nor an answer", () => {
    const all = [item("u1"), item("tool"), item("a1"), item("call", { call: card() }), item("u2")];
    const shown = [all[0]!, all[2]!, all[4]!];
    expect(withCallCards(all, shown).map((i) => i.id)).toEqual(["u1", "a1", "call", "u2"]);
  });
  it("a sub-agent's call is not the chat's; with no call nothing changes", () => {
    const all = [item("u1"), item("call", { call: card(), agent: { id: "x" } })];
    expect(withCallCards(all, [all[0]!]).map((i) => i.id)).toEqual(["u1"]);
    const plain = [item("u1"), item("a1")];
    const shown = [plain[0]!];
    expect(withCallCards(plain, shown)).toBe(shown);
  });
});
