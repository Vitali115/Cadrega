import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Client } from "@cadrega/client";
import type { Conversation } from "@cadrega/contracts";

/**
 * bot-remoto (rule 2): a paired Computer's Bot has THE panel of this Mac's Bots (BotPanelBody), in
 * its paired mode: the same top row, face, name, label, Attività · Libreria, the Computer «<that
 * Computer> · Il Bot lavora qui»; no inline field (every change goes through the remote editor of
 * its settings page, armed and revision-checked); a group shows its members' tab and no settings
 * (they stay at home).
 */
vi.hoisted(() => {
  const media = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  (globalThis as any).matchMedia = media;
  (globalThis as any).window = {
    cadregaDesktop: { inWindow: true, computer: "Mac mini" },
    matchMedia: media,
    addEventListener() {},
    removeEventListener() {},
  };
  (globalThis as any).localStorage = { getItem: () => null, setItem() {} };
  (globalThis as any).location = { search: "", hash: "" };
});
vi.mock("../surfaces/bridge", () => ({ shell: { request: async () => ({}), present: false }, FILL_CHANNEL: "fills", surfaceContext: { get: () => ({}) } }));
vi.mock("./BotMark", () => ({ BotMark: () => null, lookOf: (b: unknown) => b, BotLive: () => null, boxFor: (n: number) => n }));
vi.mock("./GroupAvatar", () => ({ GroupAvatar: () => null, ChatFace: () => null }));

import { BotPanelBody, GROUP_HOME_ONLY } from "./BotPanel";

const decode = (s: string) => s.replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
const ada: Conversation = {
  id: "bot-mini-1", cwd: "/Users/mini/Cadrega/Bots/ada", title: "Ada", provider: "codex", model: "", state: "idle", runId: null, updatedAt: 1, botRevision: 2,
  bot: { name: "Ada", label: "Ricerca", description: "", shape: "hex", color: "violet", photo: "", display: "messages" },
};
const team: Conversation = {
  id: "group-mini-1", cwd: "/Users/mini/Cadrega/Bots/team", title: "Squadra", provider: "codex", model: "", state: "idle", runId: null, updatedAt: 1,
  bot: { name: "Squadra", label: "", description: "", shape: "hex", color: "blue", photo: "", display: "messages" },
  group: { members: ["bot-mini-1"], createdBy: "bot-mini-1", budget: 10 },
};
const client = () => {
  const c = new Client({ request: async () => null, subscribe: () => () => {} } as any);
  c.conversations.set([ada, team]);
  return c;
};

it("draws a paired Bot's panel as this Mac's, its edits behind the settings page", () => {
  const html = decode(renderToStaticMarkup(createElement(BotPanelBody, { client: client(), conversation: ada, onClose() {}, onSelect() {} })));
  for (const label of ["Condividi", "Impostazioni del Bot", "Chiudi", "Modifica l'avatar del Bot"]) expect(html, label).toContain(`aria-label="${label}"`);
  expect(html).toMatch(/<button[^>]*class="bp-name"[^>]*data-bot-panel-name=""[^>]*>Ada<\/button>/);
  expect(html).toMatch(/<button[^>]*class="bp-label "[^>]*>Ricerca<\/button>/);
  expect(html).toContain(">Attività<");
  expect(html).toContain(">Libreria<");
  expect(html).toContain("Mac mini");
  expect(html).toContain("Il Bot lavora qui");
  // No field that would save on its own, no voice of that Computer.
  expect(html).not.toContain("<input");
  expect(html).not.toContain("Chat vocale");
});

it("a paired group of Bots: its members' tab, no settings, its name not a control", () => {
  const html = decode(renderToStaticMarkup(createElement(BotPanelBody, { client: client(), conversation: team, onClose() {}, onSelect() {} })));
  expect(html).toContain(">Membri<");
  expect(html).not.toContain('aria-label="Impostazioni del gruppo"');
  expect(html).toMatch(/<button[^>]*class="bp-name"[^>]*disabled=""[^>]*>Squadra<\/button>/);
  expect(GROUP_HOME_ONLY).toContain("Computer dove vive");
});
