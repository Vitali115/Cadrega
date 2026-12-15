import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  REMOTE_BOT_CHAT_TAB,
  REMOTE_BOT_TAB,
  botCreateQuery,
  botCreateSurface,
  parseBotCreateSurface,
  parseRemoteBotChatTabSurface,
  parseRemoteBotTabSurface,
  remoteBotChatTabQuery,
  remoteBotChatTabSurface,
  remoteBotTabQuery,
  remoteBotTabSurface,
  shellRequestSchema,
  shellToHelperSchema,
  surfaceContextSchema,
  surfaceQuerySchema,
} from "./shell";

// Delivery 4 (Bot pages, T4 §2 & §3): «Vive su» modal visit and remote Bot panel contract.
describe("delivery 4 (Bot pages, T4 §2 & §3): «Vive su» modal visit and remote Bot panel", () => {
  const fixture = JSON.parse(
    readFileSync(new URL("./fixtures/bot-pages/shell-contract.json", import.meta.url), "utf8"),
  ) as {
    pins: { mini: string; studio: string };
    botHomes: { valid: Array<{ about: string; value: unknown }>; invalid: Array<{ about: string; value: unknown }> };
    requests: { valid: unknown[]; invalid: unknown[] };
    queries: { valid: unknown[]; invalid: unknown[] };
    surfaces: {
      botTab: { valid: Array<{ name: string; pin: string; chat: string; generation?: number }>; invalid: string[] };
      botCreate: { valid: Array<{ name: string; pin: string; visit: number; generation?: number }>; invalid: string[] };
    };
  };

  it("parses botHomes contexts (valid and null) and refuses malformed ones", () => {
    for (const item of fixture.botHomes.valid) {
      expect(surfaceContextSchema.parse({ botHomes: item.value }).botHomes, item.about).toEqual(item.value);
    }
    expect(surfaceContextSchema.parse({ botHomes: null }).botHomes).toBeNull();
    // An older shell omits botHomes: context parses as before.
    expect("botHomes" in surfaceContextSchema.parse({ visible: true })).toBe(false);
    for (const item of fixture.botHomes.invalid) {
      expect(surfaceContextSchema.safeParse({ botHomes: item.value }).success, item.about).toBe(false);
    }
  });

  it("parses bot.home.select, bot.home.close and bot.created requests and refuses malformed ones", () => {
    for (const req of fixture.requests.valid) {
      expect(shellRequestSchema.parse(req), JSON.stringify(req)).toEqual(req);
    }
    for (const req of fixture.requests.invalid) {
      expect(shellRequestSchema.safeParse(req).success, JSON.stringify(req)).toBe(false);
    }
  });

  it("parses bot-create and remote Bot tab surface queries and openings", () => {
    for (const query of fixture.queries.valid) {
      expect(surfaceQuerySchema.parse(query), JSON.stringify(query)).toEqual(query);
      expect(
        shellToHelperSchema.safeParse({ type: "surface.open", id: "x#1", query, width: 520, height: 640 }).success,
        JSON.stringify(query),
      ).toBe(true);
    }
    for (const query of fixture.queries.invalid) {
      expect(surfaceQuerySchema.safeParse(query).success, JSON.stringify(query)).toBe(false);
    }
  });

  it("round-trips remote Bot tab and bot-create surface names and rejects malformed ones", () => {
    expect(REMOTE_BOT_TAB).toBe("bot");
    for (const item of fixture.surfaces.botTab.valid) {
      const parsed = parseRemoteBotTabSurface(item.name);
      expect(parsed, item.name).toEqual({
        pin: item.pin,
        chat: item.chat,
        ...(item.generation !== undefined ? { generation: item.generation } : {}),
      });
      expect(remoteBotTabSurface({ pin: item.pin, chat: item.chat })).toBe(`tab@${item.pin}/${item.chat}/bot`);
      expect(surfaceQuerySchema.parse(remoteBotTabQuery(item.chat))).toEqual({
        surface: "tab",
        tab: "bot",
        conversation: item.chat,
      });
    }
    for (const bad of fixture.surfaces.botTab.invalid) {
      expect(parseRemoteBotTabSurface(bad), bad).toBeNull();
    }

    for (const item of fixture.surfaces.botCreate.valid) {
      const parsed = parseBotCreateSurface(item.name);
      expect(parsed, item.name).toEqual({
        pin: item.pin,
        visit: item.visit,
        ...(item.generation !== undefined ? { generation: item.generation } : {}),
      });
      expect(botCreateSurface({ pin: item.pin, visit: item.visit })).toBe(`bot-create@${item.pin}/${item.visit}`);
      expect(surfaceQuerySchema.parse(botCreateQuery(item.visit))).toEqual({
        surface: "bot-create",
        visit: String(item.visit),
      });
    }
    for (const bad of fixture.surfaces.botCreate.invalid) {
      expect(parseBotCreateSurface(bad), bad).toBeNull();
    }
    expect(botCreateSurface({ pin: fixture.pins.mini, visit: 0 })).toBeNull();
    expect(botCreateSurface({ pin: fixture.pins.mini, visit: Number.MAX_SAFE_INTEGER + 1 })).toBeNull();
  });
});

// bot-remoto (rule 4): the page that draws a paired Computer's Bot chat, `tab@<pin>/<chat>/bot-chat`.
describe("bot-remoto: the Bot chat page of a paired Computer (tab@<pin>/<chat>/bot-chat)", () => {
  const chatFixture = JSON.parse(readFileSync(new URL("./fixtures/bot-pages/bot-chat.json", import.meta.url), "utf8")) as {
    pin: string;
    valid: Array<{ name: string; pin: string; chat: string; generation?: number }>;
    invalid: string[];
    query: unknown;
    presented: { valid: unknown[]; invalid: unknown[] };
  };

  it("round-trips its names by the panel's rules, and keeps them apart from the panel's", () => {
    expect(REMOTE_BOT_CHAT_TAB).toBe("bot-chat");
    for (const item of chatFixture.valid) {
      expect(parseRemoteBotChatTabSurface(item.name), item.name).toEqual({
        pin: item.pin,
        chat: item.chat,
        ...(item.generation !== undefined ? { generation: item.generation } : {}),
      });
      // Never read as the panel's page, and the panel's never as this one.
      expect(parseRemoteBotTabSurface(item.name), item.name).toBeNull();
      expect(remoteBotChatTabSurface({ pin: item.pin, chat: item.chat })).toBe(`tab@${item.pin}/${item.chat}/bot-chat`);
    }
    for (const bad of chatFixture.invalid) expect(parseRemoteBotChatTabSurface(bad), bad).toBeNull();
    expect(parseRemoteBotChatTabSurface(remoteBotTabSurface({ pin: chatFixture.pin, chat: "bot-mini-1" })!)).toBeNull();
    expect(remoteBotChatTabSurface({ pin: "short", chat: "bot-mini-1" })).toBeNull();
    expect(remoteBotChatTabSurface({ pin: chatFixture.pin, chat: "a/b" })).toBeNull();
  });

  it("says it has drawn its chat (chat.presented), by an id of that Computer and a whole outcome", () => {
    for (const req of chatFixture.presented.valid) expect(shellRequestSchema.parse(req), JSON.stringify(req)).toEqual(req);
    for (const req of chatFixture.presented.invalid) expect(shellRequestSchema.safeParse(req).success, JSON.stringify(req)).toBe(false);
  });

  it("opens with its query, which the shell's surface.open carries", () => {
    expect(remoteBotChatTabQuery("bot-mini-1")).toEqual(chatFixture.query);
    expect(surfaceQuerySchema.parse(chatFixture.query)).toEqual(chatFixture.query);
    expect(
      shellToHelperSchema.safeParse({ type: "surface.open", id: `${chatFixture.valid[1]!.name}`, query: chatFixture.query, width: 720, height: 640 }).success,
    ).toBe(true);
  });
});
