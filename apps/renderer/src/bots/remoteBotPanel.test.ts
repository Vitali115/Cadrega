import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Client } from "@cadrega/client";
import {
  BOT_HOME_ONLY,
  botUpdateRequestSchema,
  type BotHomeOnly,
  type Conversation,
  type ModelCatalog,
} from "@cadrega/contracts";
import { modelStore } from "../models";
import { RemoteBotPanel } from "./RemoteBotPanel";
import {
  REMOTE_BOT_HOME_ONLY_LINES,
  REMOTE_BOT_HOME_ONLY_ORDER,
  buildRemoteBotUpdate,
  classifyRemoteBotUpdateError,
  parseStaleCurrent,
  remoteBotOlderWords,
  snapshotFromConversation,
} from "./remoteBotPanelModel";

vi.mock("./BotMark", () => ({ BotMark: () => null }));

const decode = (s: string) => s.replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

function makeBotConversation(over: Partial<Conversation> = {}): Conversation {
  return {
    id: "bot-mini-1",
    cwd: "/Users/mini/Cadrega/Bots/ada",
    title: "Ada",
    provider: "claude",
    model: "claude-opus-4-6",
    effort: "high",
    fast: false,
    state: "idle",
    runId: null,
    updatedAt: 1000,
    botRevision: 3,
    bot: {
      name: "Ada",
      label: "Ricerca",
      description: "Aiuta nella ricerca tecnica.",
      shape: "hex",
      color: "blue",
      photo: "/Users/mini/ada.png",
      display: "messages",
      readsChats: true,
    },
    ...over,
  };
}

const MINI_CATALOG: ModelCatalog = {
  errors: {},
  models: [
    {
      provider: "claude",
      model: "claude-opus-4-6",
      label: "Claude Opus 4.6",
      description: "",
      effort: "high",
      efforts: ["low", "medium", "high"],
      isDefault: true,
      fast: false,
    },
    {
      provider: "demo",
      model: "demo-1",
      label: "Demo 1",
      description: "",
      effort: "",
      efforts: [],
      isDefault: false,
      fast: false,
    },
  ],
};

function fakeClient(connected = true, catalog: ModelCatalog = MINI_CATALOG) {
  const client = new Client({ request: async () => null, subscribe: () => () => {} } as any);
  client.connected.set(connected);
  modelStore(client).catalog.set(catalog);
  modelStore(client).readState.set("read");
  return client;
}

describe("remote Bot panel patch builder and strict bot.update contract", () => {
  it("extracts baseline snapshot with botRevision (defaulting absent revision to 0)", () => {
    const conv = makeBotConversation({ botRevision: undefined });
    const snap = snapshotFromConversation(conv);
    expect(snap).toEqual({
      revision: 0,
      name: "Ada",
      label: "Ricerca",
      description: "Aiuta nella ricerca tecnica.",
      shape: "hex",
      color: "blue",
      display: "messages",
      photo: "/Users/mini/ada.png",
      readsChats: true,
      selection: {
        provider: "claude",
        model: "claude-opus-4-6",
        effort: "high",
        fast: false,
      },
    });
  });

  it("returns null when nothing changed and sends ONLY changed fields in patch/selection", () => {
    const conv = makeBotConversation({ botRevision: 4 });
    const baseline = snapshotFromConversation(conv);

    // Unchanged draft -> null (no spurious write).
    expect(
      buildRemoteBotUpdate(conv.id, baseline, {
        name: "Ada",
        description: "Aiuta nella ricerca tecnica.",
        shape: "hex",
        color: "blue",
        selection: { ...baseline.selection, fast: baseline.selection.fast ?? false },
      }),
    ).toBeNull();

    // Only name changed -> patch has ONLY `name`, no `selection`.
    const nameOnly = buildRemoteBotUpdate(conv.id, baseline, {
      name: "  Ada 2  ",
      description: baseline.description,
      shape: baseline.shape,
      color: baseline.color,
      selection: { ...baseline.selection, fast: baseline.selection.fast ?? false },
    });
    expect(nameOnly).toEqual({
      method: "bot.update",
      conversationId: "bot-mini-1",
      expectedRevision: 4,
      patch: { name: "Ada 2" },
    });
    expect(botUpdateRequestSchema.safeParse(nameOnly).success).toBe(true);

    // Only shape & color changed -> patch has ONLY `shape` and `color`.
    const lookOnly = buildRemoteBotUpdate(conv.id, baseline, {
      name: baseline.name,
      description: baseline.description,
      shape: "star",
      color: "violet",
      selection: { ...baseline.selection, fast: baseline.selection.fast ?? false },
    });
    expect(lookOnly).toEqual({
      method: "bot.update",
      conversationId: "bot-mini-1",
      expectedRevision: 4,
      patch: { shape: "star", color: "violet" },
    });
    expect(botUpdateRequestSchema.safeParse(lookOnly).success).toBe(true);

    // Only selection changed (including switching to demo provider) -> empty patch + selection.
    const selOnly = buildRemoteBotUpdate(conv.id, baseline, {
      name: baseline.name,
      description: baseline.description,
      shape: baseline.shape,
      color: baseline.color,
      selection: { provider: "demo", model: "demo-1", effort: "", fast: false },
    });
    expect(selOnly).toEqual({
      method: "bot.update",
      conversationId: "bot-mini-1",
      expectedRevision: 4,
      patch: {},
      selection: { provider: "demo", model: "demo-1", effort: "", fast: false },
    });
    expect(botUpdateRequestSchema.safeParse(selOnly).success).toBe(true);
  });
});

describe("remote Bot panel conflict, refusal, older Computer and failure classification", () => {
  it("classifies stale (409) into conflict with parsed current revision, never overwriting silently", () => {
    const staleErr = Object.assign(new Error("Stale revision"), {
      status: 409,
      code: "stale",
      current: {
        botRevision: 5,
        profile: {
          name: "Ada nuova",
          shape: "gem",
          color: "cyan",
          description: "Modificata su Mac mini",
        },
        selection: {
          provider: "claude",
          model: "claude-opus-4-6",
          effort: "medium",
          fast: false,
        },
      },
    });
    const outcome = classifyRemoteBotUpdateError(staleErr, "Mac mini");
    expect(outcome.state).toBe("conflict");
    expect(outcome.code).toBe("stale");
    expect(outcome.message).toContain("Mac mini");
    expect(outcome.message).toContain("Rileggilo");
    expect(outcome.current).toEqual({
      botRevision: 5,
      profile: {
        name: "Ada nuova",
        shape: "gem",
        color: "cyan",
        description: "Modificata su Mac mini",
      },
      selection: {
        provider: "claude",
        model: "claude-opus-4-6",
        effort: "medium",
        fast: false,
      },
    });
    // Rejects malformed current payloads gracefully.
    expect(parseStaleCurrent({ botRevision: -1 })).toBeNull();
    expect(parseStaleCurrent(null)).toBeNull();
  });

  it("classifies model, home-only, not-bot, unavailable, older Computer (403), unreachable (503), and unknown (504)", () => {
    // model
    const modelRes = classifyRemoteBotUpdateError(
      Object.assign(new Error("Bad model"), { status: 409, code: "model", current: [] }),
      "Mac mini",
    );
    expect(modelRes).toMatchObject({ state: "refused", code: "model" });
    expect(modelRes.message).toContain("Mac mini");

    // home-only for every BOT_HOME_ONLY key
    for (const key of Object.keys(BOT_HOME_ONLY) as BotHomeOnly[]) {
      const res = classifyRemoteBotUpdateError(
        Object.assign(new Error("Home only"), { status: 409, code: "home-only", current: key }),
        "Mac mini",
      );
      expect(res).toMatchObject({ state: "refused", code: "home-only", message: BOT_HOME_ONLY[key] });
    }

    // not-bot & unavailable
    expect(
      classifyRemoteBotUpdateError(Object.assign(new Error("Not a bot"), { status: 409, code: "not-bot" }), "Mac mini"),
    ).toMatchObject({ state: "refused", code: "not-bot" });
    expect(
      classifyRemoteBotUpdateError(Object.assign(new Error("Busy"), { status: 409, code: "unavailable" }), "Mac mini"),
    ).toMatchObject({ state: "refused", code: "unavailable", message: "Busy" });

    // Older Computer (403 from helper-table before Delivery 4)
    const older = classifyRemoteBotUpdateError(Object.assign(new Error("Forbidden"), { status: 403 }), "Mac mini");
    expect(older).toMatchObject({
      state: "refused",
      code: "older",
      message: remoteBotOlderWords("Mac mini"),
    });

    // Unreachable (503)
    const offline = classifyRemoteBotUpdateError(Object.assign(new Error("Away"), { status: 503 }), "Mac mini");
    expect(offline).toMatchObject({ state: "refused", code: "unreachable" });
    expect(offline.message).toContain("Mac mini");

    // Answer lost (504 / TimeoutError)
    const lost = classifyRemoteBotUpdateError(Object.assign(new Error("Timeout"), { status: 504 }), "Mac mini");
    expect(lost).toMatchObject({ state: "unknown", code: null });
    expect(lost.message).toContain("Salvataggio da verificare su Mac mini");
  });
});

describe("RemoteBotPanel rendering: «Vive su», editable fields, armed «Salva», read-only folder, and zero dead controls for home-only items", () => {
  it("renders «Vive su Mac mini», editable fields, read-only folder, armed Salva, and all BOT_HOME_ONLY lines with NO dead controls", () => {
    const conv = makeBotConversation({ botRevision: 7 });
    const html = decode(
      renderToStaticMarkup(
        createElement(RemoteBotPanel, {
          client: fakeClient(true),
          conversation: conv,
          computerName: "Mac mini",
        }),
      ),
    );

    expect(html).toContain("Vive su");
    expect(html).toContain("Mac mini");
    expect(html).toContain('data-bot-panel-chat="bot-mini-1"');
    expect(html).toContain('data-bot-panel-revision="7"');
    expect(html).toContain('data-bot-panel-dirty="0"');
    expect(html).toContain('data-bot-panel-state="idle"');
    expect(html).toContain('data-bot-panel-away="0"');
    expect(html).toContain('data-bot-panel-shape="hex"');
    expect(html).toContain('data-bot-panel-color="blue"');

    // Editable fields present
    expect(html).toContain('data-bot-field="name"');
    expect(html).toContain('data-bot-field="description"');
    expect(html).toContain('data-bot-field="provider"');
    expect(html).toContain('data-bot-field="model"');
    expect(html).toContain('data-bot-field="effort"');
    expect(html).toContain("Claude Opus 4.6");

    // Read-only folder section shows path on that Computer with NO buttons or inputs
    const folderStart = html.indexOf("data-bot-panel-folder");
    const folderEnd = html.indexOf("</section>", folderStart);
    const folderHtml = html.slice(folderStart, folderEnd);
    expect(folderHtml).toContain("/Users/mini/Cadrega/Bots/ada");
    expect(folderHtml).not.toContain("<input");
    expect(folderHtml).not.toContain("<button");

    // Armed «Salva» control (disabled while clean)
    expect(html).toContain('data-arm="bot-panel:bot-mini-1:7"');
    expect(html).toContain("data-arm-control");
    const saveIdx = html.indexOf("data-bot-panel-save");
    expect(saveIdx).toBeGreaterThan(-1);
    expect(html.slice(saveIdx, saveIdx + 80)).toContain("disabled");

    // All BOT_HOME_ONLY lines rendered inside data-bot-panel-home-only with ZERO dead controls
    const homeStart = html.indexOf("data-bot-panel-home-only");
    const homeEnd = html.indexOf("</section>", homeStart);
    const homeHtml = html.slice(homeStart, homeEnd);
    expect(REMOTE_BOT_HOME_ONLY_LINES).toHaveLength(REMOTE_BOT_HOME_ONLY_ORDER.length);
    for (const key of REMOTE_BOT_HOME_ONLY_ORDER) {
      expect(homeHtml).toContain(`data-bot-home-only="${key}"`);
      expect(homeHtml).toContain(BOT_HOME_ONLY[key]);
    }
    expect(homeHtml).not.toContain("<button");
    expect(homeHtml).not.toContain("<input");
    expect(homeHtml).not.toContain("<select");
    expect(homeHtml).not.toContain("<textarea");
    // Photo upload / avatar file input is NEVER offered on the remote panel.
    expect(html).toContain('data-bot-field="label"');
    expect(html).toContain('data-bot-field="display"');
    expect(html).toContain('data-bot-photo-upload=""');
    expect(html).not.toContain('type="checkbox"');
    expect(html).not.toContain("Può leggere tutte le tue chat");
    expect(html).not.toContain("Elimina Bot");
  });

  it("shows away notice and disables selectors when the Bot's Computer is unreachable", () => {
    const html = decode(
      renderToStaticMarkup(
        createElement(RemoteBotPanel, {
          client: fakeClient(false),
          conversation: makeBotConversation(),
          computerName: "Mac mini",
        }),
      ),
    );
    expect(html).toContain('data-bot-panel-away="1"');
    expect(html).toContain("data-bot-panel-away-notice");
    expect(html).toContain("Mac mini non è raggiungibile ora");
  });
});
