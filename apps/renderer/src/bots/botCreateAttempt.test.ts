import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Client } from "@cadrega/client";
import {
  botCreateRequestSchema,
  type BotHomeChoice,
  type BotHomesContext,
  type ModelCatalog,
} from "@cadrega/contracts";
import { modelStore } from "../models";
vi.mock("./BotMark", () => ({ BotMark: () => null }));
import { CreateBotDialog } from "./CreateBotDialog";
import {
  botCreateNotReachableWords,
  botCreateOlderWords,
  botCreateUnknownRetryUntrustedWords,
  botCreateUnknownRetryWords,
  botCreateUnknownWords,
  buildBotCreatePayload,
  carryOverDraft,
  clearVisitAttempt,
  defaultRemoteBotSelection,
  loadVisitAttempt,
  runBotCreateAttempt,
  saveVisitAttempt,
  type BotCreatePayload,
} from "./botCreateAttempt";

const PIN_MINI = "M".repeat(43);
const PIN_STUDIO = "S".repeat(43);
const CREATE_ID = "11111111-2222-4333-8444-555555555555";

const decode = (s: string) => s.replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

function fakeClient(connected = true, catalog?: ModelCatalog) {
  const client = new Client({ request: async () => null, subscribe: () => () => {} } as any);
  client.connected.set(connected);
  if (catalog) {
    modelStore(client).catalog.set(catalog);
    modelStore(client).readState.set("read");
  }
  return client;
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
      provider: "codex",
      model: "gpt-5.4",
      label: "GPT-5.4",
      description: "",
      effort: "medium",
      efforts: ["low", "medium", "high"],
      isDefault: false,
      fast: false,
    },
  ],
};

const DEMO_ONLY_CATALOG: ModelCatalog = {
  errors: {},
  models: [
    {
      provider: "demo",
      model: "demo-1",
      label: "Demo 1",
      description: "",
      effort: "",
      efforts: [],
      isDefault: true,
      fast: false,
    },
  ],
};

function makePayload(over: Partial<Parameters<typeof buildBotCreatePayload>[0]> = {}): BotCreatePayload {
  return buildBotCreatePayload({
    createId: CREATE_ID,
    name: "Ricerca",
    description: "Cerca i documenti",
    shape: "hex",
    color: "blue",
    selection: { provider: "claude", model: "claude-opus-4-6", effort: "high", fast: false },
    ...over,
  });
}

describe("«Nuovo Bot» carry-over, destination catalog and payload contract", () => {
  it("carries over ONLY name, description, shape and color when «Vive su» changes (never provider/model/effort)", () => {
    const draft = carryOverDraft({
      name: "Archivio",
      description: "Legge le note",
      shape: "gem",
      color: "cyan",
    });
    expect(draft).toEqual({
      name: "Archivio",
      description: "Legge le note",
      shape: "gem",
      color: "cyan",
    });
    expect(Object.keys(draft).sort()).toEqual(["color", "description", "name", "shape"]);
  });

  it("picks provider/model/effort freshly from the destination Computer's catalog (keeping demo when offered)", () => {
    // Destination Mac mini offers Claude default: ignores a stale selection from another Computer.
    const sel = defaultRemoteBotSelection(MINI_CATALOG, {
      provider: "grok",
      model: "grok-4",
      effort: "high",
      fast: false,
    });
    expect(sel).toEqual({
      provider: "claude",
      model: "claude-opus-4-6",
      effort: "high",
      fast: false,
    });

    // Destination with only demo preserves demo (never rewrites to codex).
    const demoSel = defaultRemoteBotSelection(DEMO_ONLY_CATALOG);
    expect(demoSel).toEqual({
      provider: "demo",
      model: "demo-1",
      effort: "",
      fast: false,
    });
  });

  it("produces a strict bot.create payload validated by @cadrega/contracts botCreateRequestSchema", () => {
    const payload = makePayload();
    const parsed = botCreateRequestSchema.safeParse(payload);
    expect(parsed.success).toBe(true);
    expect(payload.createId).toBe(CREATE_ID);
    expect(payload.profile).toEqual({
      name: "Ricerca",
      shape: "hex",
      color: "blue",
      description: "Cerca i documenti",
    });
  });
});

describe("«Nuovo Bot» named attempt state machine against a fake door", () => {
  it("editing → submitting → created returns chatId and createId, clearing visit storage", async () => {
    const storage = memoryStorage();
    const sent: BotCreatePayload[] = [];
    const payload = makePayload();

    const outcome = await runBotCreateAttempt({
      request: async (cmd) => {
        sent.push(cmd);
        // Persisted while in-flight so a mid-flight reload can recover it.
        expect(storage.map.size).toBe(1);
        return { id: "bot-chat-1" };
      },
      payload,
      computer: PIN_MINI,
      computerName: "Mac mini",
      remote: true,
      visit: 7,
      storage,
    });

    expect(sent).toEqual([payload]);
    expect(outcome).toMatchObject({
      state: "created",
      createId: CREATE_ID,
      chatId: "bot-chat-1",
      refusalCode: null,
      pending: null,
    });
    expect(storage.map.size).toBe(0);
  });

  it("answer lost after send (502 / 504 / TimeoutError) enters unknown, keeps frozen payload, and explicit retry sends the EXACT SAME createId", async () => {
    const storage = memoryStorage();
    const sent: BotCreatePayload[] = [];
    const payload = makePayload();

    // 1. Answer lost (504 Gateway Timeout): enters `unknown`, keeps storage entry, never auto-retries.
    const first = await runBotCreateAttempt({
      request: async (cmd) => {
        sent.push(cmd);
        throw Object.assign(new Error("Gateway Timeout"), { status: 504 });
      },
      payload,
      computer: PIN_MINI,
      computerName: "Mac mini",
      remote: true,
      visit: 9,
      storage,
    });

    expect(first.state).toBe("unknown");
    expect(first.createId).toBe(CREATE_ID);
    expect(first.pending).toEqual(payload);
    expect(first.message).toBe(botCreateUnknownWords("Mac mini"));
    expect(sent).toHaveLength(1);
    expect(storage.map.size).toBe(1);

    // 2. Document reloads mid-visit: recovered attempt stays `unknown` with exact same createId and payload.
    const recovered = loadVisitAttempt(9, PIN_MINI, "Mac mini", storage);
    expect(recovered).not.toBeNull();
    expect(recovered!.state).toBe("unknown");
    expect(recovered!.createId).toBe(CREATE_ID);
    expect(recovered!.pending).toEqual(payload);

    // A different visit or different Computer does NOT load this visit's attempt.
    expect(loadVisitAttempt(10, PIN_MINI, "Mac mini", storage)).toBeNull();
    expect(loadVisitAttempt(9, PIN_STUDIO, "Mac Studio", storage)).toBeNull();

    // 3. Explicit retry sends the EXACT SAME createId and payload; door returns idempotent result.
    const retried = await runBotCreateAttempt({
      request: async (cmd) => {
        sent.push(cmd);
        return { id: "bot-chat-idempotent" };
      },
      payload: recovered!.pending!,
      computer: PIN_MINI,
      computerName: "Mac mini",
      remote: true,
      visit: 9,
      storage,
    });

    expect(sent).toHaveLength(2);
    expect(sent[1]!.createId).toBe(sent[0]!.createId);
    expect(sent[1]).toEqual(sent[0]);
    expect(retried).toMatchObject({
      state: "created",
      createId: CREATE_ID,
      chatId: "bot-chat-idempotent",
    });
    expect(storage.map.size).toBe(0);
  });

  it("connection lost before send (503) refuses as unreachable without leaving a stale unknown entry", async () => {
    const storage = memoryStorage();
    const outcome = await runBotCreateAttempt({
      request: async () => {
        throw Object.assign(new Error("Offline"), { status: 503 });
      },
      payload: makePayload(),
      computer: PIN_MINI,
      computerName: "Mac mini",
      remote: true,
      visit: 11,
      storage,
    });
    expect(outcome).toMatchObject({
      state: "refused",
      refusalCode: "unreachable",
      pending: null,
    });
    expect(outcome.message).toContain("Mac mini");
    expect(storage.map.size).toBe(0);
  });

  it("reports door refusals in place: model, create-conflict, unavailable, and older Computer (403)", async () => {
    const storage = memoryStorage();
    const cases = [
      {
        error: Object.assign(new Error("Unsupported model"), {
          status: 409,
          code: "model",
          current: [{ provider: "claude", model: "claude-opus-4-6" }],
        }),
        expectedCode: "model",
        contains: "Mac mini",
      },
      {
        error: Object.assign(new Error("createId already used"), { status: 409, code: "create-conflict" }),
        expectedCode: "create-conflict",
        contains: "già stato usato",
      },
      {
        error: Object.assign(new Error("Bot folder unavailable"), { status: 409, code: "unavailable" }),
        expectedCode: "unavailable",
        contains: "Bot folder unavailable",
      },
      {
        error: Object.assign(new Error("Forbidden"), { status: 403 }),
        expectedCode: "older",
        contains: botCreateOlderWords("Mac mini"),
      },
    ];

    for (const c of cases) {
      const outcome = await runBotCreateAttempt({
        request: async () => {
          throw c.error;
        },
        payload: makePayload(),
        computer: PIN_MINI,
        computerName: "Mac mini",
        remote: true,
        visit: 12,
        storage,
      });
      expect(outcome.state).toBe("refused");
      expect(outcome.refusalCode).toBe(c.expectedCode);
      expect(outcome.message).toContain(c.contains);
      expect(storage.map.size).toBe(0);
    }
  });

  it("retry of an unknown attempt never settles on 403/404/5xx/prose; only structured codes settle it", async () => {
    const storage = memoryStorage();
    const payload = makePayload();
    const first = await runBotCreateAttempt({
      request: async () => {
        throw Object.assign(new Error("lost"), { status: 502 });
      },
      payload,
      computer: PIN_MINI,
      computerName: "Mac mini",
      remote: true,
      visit: 19,
      storage,
    });
    expect(first.state).toBe("unknown");

    for (const error of [
      Object.assign(new Error("This computer is no longer in the other computer's trust list"), { status: 403 }),
      Object.assign(new Error("Not found"), { status: 404 }),
      Object.assign(new Error("refused by proxy"), { status: 500 }),
    ]) {
      const retry = await runBotCreateAttempt({
        request: async () => {
          throw error;
        },
        payload,
        computer: PIN_MINI,
        computerName: "Mac mini",
        remote: true,
        visit: 19,
        storage,
        retryingUnknown: true,
      });
      expect(retry.state).toBe("unknown");
      expect(retry.refusalCode).toBeNull();
      expect(retry.pending).toEqual(payload);
      expect(retry.message).toBe(botCreateUnknownRetryWords("Mac mini"));
      expect(loadVisitAttempt(19, PIN_MINI, "Mac mini", storage)?.createId).toBe(CREATE_ID);
    }

    // Machine-readable untrusted sign uses the specific pairing-removed guidance without parsing English text.
    const untrustedRetry = await runBotCreateAttempt({
      request: async () => {
        throw Object.assign(new Error("forbidden"), { status: 403, connectRefusal: "untrusted" });
      },
      payload,
      computer: PIN_MINI,
      computerName: "Mac mini",
      remote: true,
      visit: 19,
      storage,
      retryingUnknown: true,
    });
    expect(untrustedRetry.state).toBe("unknown");
    expect(untrustedRetry.message).toBe(botCreateUnknownRetryUntrustedWords("Mac mini"));
    expect(loadVisitAttempt(19, PIN_MINI, "Mac mini", storage)?.createId).toBe(CREATE_ID);
  });

  it("clearVisitAttempt drops persisted state when a visit is closed or «Vive su» switches", () => {
    const storage = memoryStorage();
    saveVisitAttempt(4, PIN_MINI, "Mac mini", makePayload(), storage);
    expect(loadVisitAttempt(4, PIN_MINI, "Mac mini", storage)?.state).toBe("unknown");
    clearVisitAttempt(4, storage);
    expect(loadVisitAttempt(4, PIN_MINI, "Mac mini", storage)).toBeNull();
  });
});

describe("CreateBotDialog rendering: one «Nuovo Bot» for this Mac and paired Computers, remote arming, away state", () => {
  const choices: BotHomeChoice[] = [
    { computer: null, name: "Questo Mac", available: true },
    { computer: PIN_MINI, name: "Mac mini", available: true },
    { computer: PIN_STUDIO, name: "Mac Studio", available: false, reason: "Non è connesso ora" },
  ];

  it("renders «Vive su» choices with unreachable Computer disabled and its reason visible", () => {
    const botHomes: BotHomesContext = { visit: 5, on: null, choices };
    const html = decode(
      renderToStaticMarkup(
        createElement(CreateBotDialog, {
          client: fakeClient(true),
          botHomes,
          onSelectHome: vi.fn(),
          onCreated: vi.fn(),
          onClose: vi.fn(),
        }),
      ),
    );
    expect(html).toContain("Vive su");
    expect(html).toContain("Questo Mac");
    expect(html).toContain("Mac mini");
    expect(html).toContain("Mac Studio");
    expect(html).toContain("Non è connesso ora");
    expect(html).toContain(`data-bot-home="${PIN_STUDIO}"`);
    expect(html).toContain('data-bot-home-available="0"');
    expect(html).toContain('data-bot-home-reason="1"');
    // The same form as afar: composer and inline model fields, but never the arming marks.
    expect(html).toContain("data-bot-model-fields");
    expect(html).toContain('data-bot-field="description"');
    expect(html).not.toContain("data-arm-control");
  });

  it("renders this Mac's standalone dialog in the same form: «Questo Mac» badge, composer, model and voice", () => {
    const html = decode(
      renderToStaticMarkup(
        createElement(CreateBotDialog, {
          client: fakeClient(true),
          onCreated: vi.fn(),
          onClose: vi.fn(),
        }),
      ),
    );
    expect(html).toContain("Vive su");
    expect(html).toContain("Questo Mac");
    expect(html).toContain('data-bot-create-computer="here"');
    expect(html).toMatch(/<span class="cb-device is-static"[^>]*data-bot-home="here"/);
    expect(html).toContain('data-bot-field="description"');
    expect(html).toContain("data-bot-model-fields");
    expect(html).toContain('data-bot-field="model"');
    // This Mac's voice is chosen here; nothing is armed on this Mac.
    expect(html).toContain('data-bot-create-voice="settings"');
    expect(html).not.toContain("data-arm-control");
  });

  it("on this Mac, offers its own catalog's providers and models with reasoning inline", () => {
    const html = decode(
      renderToStaticMarkup(
        createElement(CreateBotDialog, {
          client: fakeClient(true, MINI_CATALOG),
          onCreated: vi.fn(),
          onClose: vi.fn(),
        }),
      ),
    );
    expect(html).toContain('<optgroup label="Claude">');
    expect(html).toContain('<optgroup label="Codex">');
    expect(html).toContain("Claude Opus 4.6");
    expect(html).toContain("GPT-5.4");
    expect(html).toContain('data-bot-field="effort"');
    expect(html).not.toContain("data-arm-control");
  });

  it("this Mac's voice goes into the local payload only, never to another Computer's door", () => {
    const local = buildBotCreatePayload({
      createId: CREATE_ID,
      name: "Ada",
      shape: "star",
      color: "cyan",
      selection: { provider: "codex", model: "gpt-5.4", effort: "medium", fast: false },
      voice: { engine: "codex", voice: "juniper" },
    });
    expect(local.profile.voice).toEqual({ engine: "codex", voice: "juniper" });
    const afar = buildBotCreatePayload({
      createId: CREATE_ID,
      name: "Ada",
      shape: "star",
      color: "cyan",
      selection: { provider: "codex", model: "gpt-5.4", effort: "medium", fast: false },
    });
    expect(afar.profile).not.toHaveProperty("voice");
    expect(botCreateRequestSchema.safeParse(afar).success).toBe(true);
    // The door refuses a voice: the dialog never puts one in a remote payload.
    expect(botCreateRequestSchema.safeParse(local).success).toBe(false);
  });

  it("on a remote Computer page, shows that Computer's provider/model/effort selectors and arms «Crea»", () => {
    const botHomes: BotHomesContext = {
      visit: 8,
      on: PIN_MINI,
      choices,
      draft: { name: "Analista", description: "Analizza", shape: "star", color: "violet" },
    };
    const html = decode(
      renderToStaticMarkup(
        createElement(CreateBotDialog, {
          client: fakeClient(true, MINI_CATALOG),
          botHomes,
          remote: true,
          computerName: "Mac mini",
          onSelectHome: vi.fn(),
          onCreated: vi.fn(),
          onClose: vi.fn(),
        }),
      ),
    );
    expect(html).toContain(`data-bot-create-computer="${PIN_MINI}"`);
    expect(html).toContain('data-bot-create-visit="8"');
    expect(html).toContain("data-bot-model-fields");
    expect(html).toContain("Claude Opus 4.6");
    expect(html).toContain("Analista");
    expect(html).toContain("Analizza");
    // Consequential control «Crea» is gated by delivery 1's arming anchor + control.
    expect(html).toContain(`data-arm="bot-create:8:${PIN_MINI}:editing"`);
    expect(html).toContain("data-arm-control");
    expect(html).toContain("data-bot-create-submit");
    // The voice stays that Computer's to set (BOT_HOME_ONLY.voice): said, not chosen.
    expect(html).toContain('data-bot-create-voice="remote"');
    expect(html).not.toContain('aria-haspopup="listbox"');
  });

  it("when the remote Computer is away before send, keeps typed data, names the Computer, and disables «Crea»", () => {
    const botHomes: BotHomesContext = {
      visit: 8,
      on: PIN_MINI,
      choices,
      draft: { name: "Analista", description: "Resta qui", shape: "hex", color: "blue" },
    };
    const html = decode(
      renderToStaticMarkup(
        createElement(CreateBotDialog, {
          client: fakeClient(false, MINI_CATALOG),
          botHomes,
          remote: true,
          computerName: "Mac mini",
          onSelectHome: vi.fn(),
          onCreated: vi.fn(),
          onClose: vi.fn(),
        }),
      ),
    );
    expect(html).toContain('data-bot-create-away="1"');
    expect(html).toContain(botCreateNotReachableWords("Mac mini"));
    expect(html).toContain("Analista");
    expect(html).toContain("Resta qui");
    // Submit button is disabled.
    const idx = html.indexOf("data-bot-create-submit");
    expect(idx).toBeGreaterThan(-1);
    expect(html.slice(idx, idx + 80)).toContain("disabled");
  });
});
