import { readFileSync } from "node:fs";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Client } from "@cadrega/client";
import { flatStyle, type Conversation } from "@cadrega/contracts";

/**
 * Settings › Bot: a page of plain settings. Its head says how many Bots there are; three groups
 * under it, with no scene and no tabs: Conversazioni, Luce dei bot (one card: the switch, how
 * strong, what it is made of folded in its own line, the style it belongs to), Bot eliminati.
 */
vi.hoisted(() => {
  const media = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  (globalThis as any).matchMedia = media;
  (globalThis as any).window ??= globalThis;
});
// The faces touch the page; what the list says does not depend on them.
vi.mock("./BotMark", () => ({ BotMark: () => createElement("i", { "data-face": "bot" }), lookOf: (b: unknown) => b, BotLive: () => null, boxFor: (n: number) => n }));
vi.mock("./GroupAvatar", () => ({ GroupAvatar: () => createElement("i", { "data-face": "group" }), ChatFace: () => null }));

import { styleStore } from "../styles/store";
import { BotsSettingsPanel } from "./BotsSettings";
import { DeletedBotsSettingsPanel } from "./DeletedBotsSettings";

const decode = (s: string) => s.replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
const bot = (id: string, name: string, more: Partial<Conversation> = {}): Conversation => ({
  id, cwd: `/Users/me/Cadrega/Bots/${id}`, title: name, provider: "codex", model: "", state: "idle", runId: null, updatedAt: 1,
  bot: { name, label: "", description: "", shape: "hex", color: "violet", photo: "", display: "messages" },
  ...more,
});
const DELETED_AT = new Date(2026, 11, 9, 12).getTime();
const client = (conversations: Conversation[]) => {
  const c = new Client({ request: async () => null, subscribe: () => () => {} } as any);
  c.conversations.set(conversations);
  return c;
};
const page = (c: Client) => decode(renderToStaticMarkup(createElement(Fragment, null, createElement(BotsSettingsPanel, { client: c }), createElement(DeletedBotsSettingsPanel, { client: c }))));
const all = [bot("a", "Renty"), bot("b", "Release"), bot("g", "Squadra", { group: { members: ["a", "b"], createdBy: "a", budget: 10 } }), bot("d", "Cleaner", { botDeletedAt: DELETED_AT })];

it("opens with its name and how many Bots there are, with no hero and no scene", () => {
  const html = page(client(all));
  expect(html).toMatch(/^<header class="st-page-head" data-st-title=""><div class="st-page-copy"><h1>Bot<\/h1><p>Come le chat parlano ai Bot, la luce che fanno e quelli eliminati\.<\/p><\/div><div class="st-page-actions"><span class="st-bt-count" aria-live="polite"><b>3<\/b> Bot<\/span><\/div><\/header>/);
  expect(html).not.toContain("st-mhero");
  expect(html).not.toContain("st-bt-art");
  expect(html).not.toContain("st-tabs");
  // The deleted are not counted; with none at all the head says so.
  expect(page(client([all[3]!]))).toContain('<span class="st-bt-count" aria-live="polite">Nessun Bot</span>');
});

it("draws three groups, the light's in one card", () => {
  const html = page(client(all));
  expect([...html.matchAll(/<h2>([^<]+)<\/h2>/g)].map((m) => m[1])).toEqual(["Conversazioni", "Luce dei bot", "Bot eliminati"]);
  // The rows the search goes to, in the page's order.
  expect([...html.matchAll(/data-setting="([^"]+)"/g)].map((m) => m[1])).toEqual(["chat-messages", "bot-color", "bot-light", "bot-light-level", "bot-light-look", "bot-light-blur", "bot-light-colour", "bot-light-style", "deleted-bots"]);
  const light = html.slice(html.indexOf("<h2>Luce dei bot</h2>"), html.indexOf("<h2>Bot eliminati</h2>"));
  // One card: the switch, its child, the fold as a line of the card with its two children, the row that goes to the style.
  expect(light.match(/class="st-card"/g)).toHaveLength(1);
  expect(light).toContain(">Luce nella sidebar<");
  expect(light).toMatch(/class="st-row is-disabled is-sub" data-setting="bot-light-level"/);
  expect(light).toMatch(/<section class="st-advanced is-row is-disabled st-bt-adv" data-setting="bot-light-look">/);
  expect(light).toMatch(/class="st-row is-disabled is-sub" data-setting="bot-light-blur"/);
  expect(light).toMatch(/class="st-row is-disabled is-sub" data-setting="bot-light-colour"/);
  expect(light).toMatch(/class="st-row is-link st-bt-style" data-setting="bot-light-style" role="button"/);
  // The fold's summary: the style's own values, the colour as a share.
  const { blur, colour } = flatStyle().botLight;
  expect(light).toContain(`<span class="st-advanced-hint">Sfocatura ${blur} px · colore ${Math.round(((colour - 1) / 1.6) * 100)}%</span>`);
  expect(light).toContain("Stile in uso: Fumé");
  expect(light).toContain("È certificato: intensità, sfocatura e colore si cambiano in una sua copia, da Aspetto › Stile.");
});

it("unlocks the light's sliders with the light on and a style of the person's", () => {
  const c = client(all);
  const store = styleStore(c);
  store.botLight.set(true);
  // A certified style: the light is on, its look is the style's.
  let html = page(c);
  expect(html).toMatch(/<section class="st-advanced is-row st-bt-adv" data-setting="bot-light-look">/);
  expect(html).toMatch(/class="st-row is-disabled is-sub" data-setting="bot-light-level"/);
  store.active.set({ ...flatStyle(), id: "mine", kind: "custom", name: "Notte" } as ReturnType<typeof flatStyle>);
  html = page(c);
  for (const id of ["bot-light-level", "bot-light-blur", "bot-light-colour"]) expect(html, id).toContain(`class="st-row is-sub" data-setting="${id}"`);
  expect(html).not.toContain("is-disabled");
  expect(html).toContain("Stile in uso: Notte");
  expect(html).toContain("È tuo: intensità, sfocatura e colore della luce cambiano qui e in Aspetto › Stile.");
});

it("lists the deleted with «Ripristina», and says so in two lines when there are none", () => {
  const html = page(client(all));
  const deleted = html.slice(html.indexOf("<h2>Bot eliminati</h2>"));
  expect(deleted).toContain('<div data-setting="deleted-bots" class="st-bt-deleted">');
  expect(deleted).toContain(">Cleaner<");
  expect(deleted).toContain(`Bot · eliminato il ${new Date(DELETED_AT).toLocaleDateString("it-IT", { day: "numeric", month: "short", year: "numeric" })}`);
  expect(deleted).toMatch(/<button type="button" aria-label="Ripristina Cleaner" class="st-button is-secondary ">Ripristina<\/button>/);
  expect(deleted).not.toContain("st-bt-empty");
  const none = page(client(all.slice(0, 3)));
  expect(none).toContain('<div class="st-bt-empty"><b>Nessun Bot eliminato</b><span>Quando ne elimini uno, resta qui con la sua chat finché non lo ripristini.</span></div>');
  expect(none).not.toContain("st-empty\"");
});

it("says a Bot is back once it is restored", async () => {
  const source = readFileSync(new URL("./DeletedBotsSettings.tsx", import.meta.url), "utf8");
  // After the core restored it and the list was read again: never before, never on a failure.
  expect(source).toMatch(/await client\.request\(\{ method: "bot\.restore", conversationId: c\.id \}\);[\s\S]*await client\.refresh\(\);\s+toast\(t\("bots\.deleted\.restoredToast", \{ name: c\.bot!\.name \|\| c\.title \}\)\);\s+\} catch/);
});

it("keeps only the rules the page still draws", () => {
  const sheet = readFileSync(new URL("../settings/bots-settings.css", import.meta.url), "utf8");
  for (const gone of [".st-bt-art", ".st-bt-switch", ".st-bt-fold", ".st-bt-strip", ".st-bt-chat", ".st-bt-none"]) expect(sheet, gone).not.toContain(gone);
  for (const kept of [".st-bt-count", ".st-bt-slider", ".st-bt-deleted.is-found", ".st-bt-empty", ".st-bt-adv"]) expect(sheet, kept).toContain(kept);
});
