import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Client } from "@cadrega/client";
import {
  BOT_HOME_ONLY,
  BOT_PHOTO_WORDS,
  BOT_READS_CHATS_REFUSED,
  botOlderOwnerWords,
  botReadsChatsConsentWords,
  botUpdateRequestSchema,
  type Conversation,
  type ModelCatalog,
} from "@cadrega/contracts";
import { modelStore } from "../models";
import { RemoteBotPanel } from "./RemoteBotPanel";
import { BotDetails } from "./BotDetails";
import {
  buildReadsChatsUpdate,
  buildRemoteBotUpdate,
  classifyRemoteBotUpdateError,
  parseStaleCurrent,
  snapshotFromConversation,
} from "./remoteBotPanelModel";

vi.hoisted(() => {
  (globalThis as any).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
});
vi.mock("./BotPanel", () => ({ Confirm: () => null }));
vi.mock("./BotAvatar3d", () => ({ BotAvatar3d: () => createElement("span", { "data-bot-avatar-3d": "1" }) }));

const decode = (s: string) => s.replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
const PIN = "M".repeat(43);

function makeBot(over: Partial<Conversation> = {}): Conversation {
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
    botRevision: 4,
    bot: {
      name: "Ada",
      label: "Ricerca",
      description: "Aiuta nella ricerca tecnica.",
      shape: "hex",
      color: "blue",
      photo: "att-photo-1",
      display: "messages",
      readsChats: false,
    },
    ...over,
  };
}

const CATALOG: ModelCatalog = {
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
  ],
};

function fakeClient(withAttachmentUrl = true): Client {
  const transport: any = {
    request: async () => null,
    subscribe: () => () => {},
    upload: async () => ({ id: "att-uploaded-256" }),
    ...(withAttachmentUrl ? { attachmentURL: (id: string) => `https://remote.test/attachments/${id}` } : {}),
  };
  const client = new Client(transport);
  client.connected.set(true);
  modelStore(client).catalog.set(CATALOG);
  return client;
}

describe("D1: label and display in remoteBotPanelModel and older-owner home-only handling", () => {
  it("extracts label, display, photo, and readsChats in snapshotFromConversation and builds delta patch for label and display", () => {
    const conv = makeBot();
    const snap = snapshotFromConversation(conv);
    expect(snap.label).toBe("Ricerca");
    expect(snap.display).toBe("messages");
    expect(snap.photo).toBe("att-photo-1");
    expect(snap.readsChats).toBe(false);

    const payload = buildRemoteBotUpdate(conv.id, snap, {
      ...snap,
      label: "  Architettura  ",
      display: "full",
    });
    expect(payload).toEqual({
      method: "bot.update",
      conversationId: "bot-mini-1",
      expectedRevision: 4,
      patch: { label: "Architettura", display: "full" },
    });
    expect(botUpdateRequestSchema.safeParse(payload).success).toBe(true);
  });

  it("preserves label, display, photo, readsChats in parseStaleCurrent", () => {
    const parsed = parseStaleCurrent({
      botRevision: 9,
      profile: {
        name: "Ada",
        label: "Analisi",
        description: "Nuova",
        shape: "gem",
        color: "cyan",
        display: "final",
        photo: "att-2",
        readsChats: true,
      },
      selection: { provider: "claude", model: "claude-opus-4-6", effort: "high", fast: false },
    });
    expect(parsed?.profile).toMatchObject({
      label: "Analisi",
      display: "final",
      photo: "att-2",
      readsChats: true,
    });
  });

  it("shows botOlderOwnerWords when an older owning Computer refuses label/display/photo/readsChats as home-only", () => {
    for (const field of ["label", "display", "photo", "readsChats"] as const) {
      const res = classifyRemoteBotUpdateError(
        Object.assign(new Error("Home only"), { status: 409, code: "home-only", current: field }),
        "Mac mini",
      );
      expect(res).toMatchObject({
        state: "refused",
        code: "home-only",
        message: botOlderOwnerWords(field, "Mac mini"),
      });
    }
  });
});

describe("D2: photo error handling and display from remote attachmentURL with shape fallback", () => {
  it("classifies code === 'photo' with BOT_PHOTO_WORDS", () => {
    const res = classifyRemoteBotUpdateError(
      Object.assign(new Error("Bad photo"), { status: 409, code: "photo" }),
      "Mac mini",
    );
    expect(res).toMatchObject({
      state: "refused",
      code: "photo",
      message: BOT_PHOTO_WORDS,
    });
  });

  it("renders Bot photo from that Computer's attachmentURL when available, and falls back to 3D shape otherwise", () => {
    const conv = makeBot();
    const withPhoto = renderToStaticMarkup(
      createElement(RemoteBotPanel, {
        client: fakeClient(true),
        conversation: conv,
        computerName: "Mac mini",
        computerPin: PIN,
      }),
    );
    expect(withPhoto).toContain("https://remote.test/attachments/att-photo-1");
    expect(withPhoto).toContain('data-bot-field="label"');
    expect(withPhoto).toContain('data-bot-field="display"');
    expect(withPhoto).toContain('data-bot-photo-upload=""');

    const fallback = renderToStaticMarkup(
      createElement(RemoteBotPanel, {
        client: fakeClient(false),
        conversation: conv,
        computerName: "Mac mini",
        computerPin: PIN,
      }),
    );
    expect(fallback).not.toContain("https://remote.test/attachments/");
    expect(fallback).toContain('data-bot-avatar-3d="1"');
  });
});

describe("D3: «Legge le chat» consent builder, refusal, and no plain checkbox on any page of another Computer", () => {
  it("builds valid bot.update with consent for ON, without consent for OFF, and refuses missing pin", () => {
    const onPayload = buildReadsChatsUpdate("bot-mini-1", 4, true, PIN);
    expect(onPayload).toEqual({
      method: "bot.update",
      conversationId: "bot-mini-1",
      expectedRevision: 4,
      patch: { readsChats: true },
      consent: { computerPin: PIN, scope: "all-chats" },
    });
    expect(botUpdateRequestSchema.safeParse(onPayload).success).toBe(true);

    const offPayload = buildReadsChatsUpdate("bot-mini-1", 4, false, PIN);
    expect(offPayload).toEqual({
      method: "bot.update",
      conversationId: "bot-mini-1",
      expectedRevision: 4,
      patch: { readsChats: false },
    });
    expect(botUpdateRequestSchema.safeParse(offPayload).success).toBe(true);

    expect(buildReadsChatsUpdate("bot-mini-1", 4, true, null)).toBeNull();
    expect(buildReadsChatsUpdate("bot-mini-1", 4, true, "not-a-pin")).toBeNull();
  });

  it("classifies home-only with current 'readsChats-consent' using BOT_READS_CHATS_REFUSED", () => {
    const res = classifyRemoteBotUpdateError(
      Object.assign(new Error("Consent refused"), { status: 409, code: "home-only", current: "readsChats-consent" }),
      "Mac mini",
    );
    expect(res).toMatchObject({
      state: "refused",
      code: "home-only",
      message: BOT_READS_CHATS_REFUSED,
    });
  });

  it("never renders a plain checkbox for readsChats in RemoteBotPanel and never leaks computerPin to DOM", () => {
    const html = decode(
      renderToStaticMarkup(
        createElement(RemoteBotPanel, {
          client: fakeClient(true),
          conversation: makeBot(),
          computerName: "Mac mini",
          computerPin: PIN,
        }),
      ),
    );
    expect(html).not.toContain('type="checkbox"');
    expect(html).toContain("data-bot-panel-reads-chats");
    expect(html).toContain("data-bot-reads-chats-enable");
    expect(html).not.toContain(PIN);
  });

  it("never renders a plain checkbox or Elimina Bot in BotDetails when shown in «Apri» window of another Computer", () => {
    const prevWin = (globalThis as any).window;
    (globalThis as any).window = { cadregaDesktop: { computer: "Mac mini", computerPin: PIN, inWindow: false } };
    try {
      const html = decode(
        renderToStaticMarkup(
          createElement(BotDetails, {
            client: fakeClient(true),
            conversation: makeBot(),
          }),
        ),
      );
      expect(html).not.toContain("Può leggere tutte le tue chat");
      expect(html).toContain("data-bot-panel-reads-chats");
      expect(html).toContain("data-bot-reads-chats-enable");
      expect(html).not.toContain("Elimina Bot");
      expect(html).toContain(BOT_HOME_ONLY.delete);
      expect(html).not.toContain(PIN);
      // Sanity check the fixed consent words helper matches the contract
      const words = botReadsChatsConsentWords("Ada", "Mac mini");
      expect(words.title).toContain("tutte le chat di Mac mini");
    } finally {
      (globalThis as any).window = prevWin;
    }
  });
});


import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { dumpDom, headless } from "../test/headless-chromium";

const interactivePage = `
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Client } from "@cadrega/client";
import { RemoteBotPanel } from "./apps/renderer/src/bots/RemoteBotPanel";
import { BotDetails } from "./apps/renderer/src/bots/BotDetails";
import { useArming } from "./apps/renderer/src/surfaces/arming";

const PIN = "M".repeat(43);
window.cadregaDesktop = { inWindow: true, computer: "Mac mini", computerPin: PIN };
const $ = (s) => document.querySelector(s);
const after = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const setInput = (el, value) => {
  const proto = el.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
  el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
};
const clickArmed = (el) => {
  el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
  el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
};

const botConv = (over = {}) => ({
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
  botRevision: 4,
  bot: {
    name: "Ada",
    label: "Ricerca",
    description: "Aiuta.",
    shape: "hex",
    color: "blue",
    photo: "",
    display: "messages",
    readsChats: false,
  },
  ...over,
});

function makeClient(handler) {
  const sent = [];
  const client = new Client({
    request: async (cmd) => {
      sent.push(cmd);
      if (cmd.method === "models.list") return { errors: {}, models: [] };
      if (cmd.method === "bootstrap") return { conversations: [botConv()], executions: [], approvals: [], unread: {}, activeId: null };
      return handler(cmd, sent);
    },
    subscribe: () => () => {},
    upload: async () => ({ id: "att-photo-256" }),
    attachmentURL: (id) => "https://remote.test/att/" + id,
  });
  client.connected.set(true);
  return { client, sent };
}

function PanelHost({ client, conv }) {
  useArming(true);
  return React.createElement(RemoteBotPanel, {
    client,
    conversation: conv,
    computerName: "Mac mini",
    computerPin: PIN,
  });
}

function ApriHost({ client, conv }) {
  return React.createElement(BotDetails, {
    client,
    conversation: conv,
    computerPin: PIN,
  });
}

const finish = (obj) => {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  document.getElementById("result").textContent = btoa(bin);
};

(async () => {
  const results = {};
  const mount = document.createElement("div");
  document.body.appendChild(mount);
  const root = createRoot(mount);

  // 1. RemoteBotPanel: D1 label + display saved with expectedRevision, and older owner home-only
  {
    let failOlder = true;
    const { client, sent } = makeClient(async (cmd) => {
      if (cmd.method === "bot.update" && failOlder) {
        throw Object.assign(new Error("Home only"), { status: 409, code: "home-only", current: "label" });
      }
      if (cmd.method === "bot.update") {
        return botConv({
          botRevision: 5,
          bot: { ...botConv().bot, label: cmd.patch.label ?? "Ricerca", display: cmd.patch.display ?? "messages" },
        });
      }
      return null;
    });
    flushSync(() => root.render(React.createElement(PanelHost, { key: "panel-1", client, conv: botConv() })));
    setInput($('[data-bot-field="label"]'), "Architettura");
    setInput($('[data-bot-field="display"]'), "full");
    await after(500);
    clickArmed($('[data-bot-panel-save]'));
    await after(60);
    results.d1OlderError = $('[data-bot-panel-error]')?.textContent ?? "";

    failOlder = false;
    await after(500);
    clickArmed($('[data-bot-panel-save]'));
    await after(60);
    const updates = sent.filter((c) => c.method === "bot.update");
    results.d1Update = updates[updates.length - 1];
    results.d1Saved = $('[data-bot-panel-saved]')?.textContent ?? "";
  }

  // 2. RemoteBotPanel: D3 readsChats ON (cancel, unarmed refusal, armed confirm with consent, OFF without consent, refusal readsChats-consent)
  {
    let mode = "ok";
    const { client, sent } = makeClient(async (cmd) => {
      if (cmd.method === "bot.update") {
        if (mode === "consent-refused") {
          throw Object.assign(new Error("Consent refused"), { status: 409, code: "home-only", current: "readsChats-consent" });
        }
        return botConv({
          botRevision: cmd.expectedRevision + 1,
          bot: { ...botConv().bot, readsChats: cmd.patch.readsChats },
        });
      }
      return null;
    });
    flushSync(() => root.render(React.createElement(PanelHost, { key: "panel-2", client, conv: botConv() })));
    results.d3HasCheckbox = !!mount.querySelector('input[type="checkbox"]');
    $('[data-bot-reads-chats-enable]').click();
    await after(20);
    const dlg = $('[data-bot-reads-chats-dialog]');
    results.d3DialogTitle = dlg?.querySelector(".bp-reads-chats-dialog-title")?.textContent ?? "";
    results.d3DialogBody = dlg?.querySelector(".bp-reads-chats-dialog-body")?.textContent ?? "";
    results.d3PinInDom = mount.innerHTML.includes(PIN);
    // Cancel sends nothing
    $('[data-bot-reads-chats-cancel]').click();
    await after(20);
    results.d3AfterCancelCount = sent.filter((c) => c.method === "bot.update").length;

    // Reopen and click BEFORE armed -> refused
    $('[data-bot-reads-chats-enable]').click();
    await after(20);
    clickArmed($('[data-bot-reads-chats-confirm]'));
    await after(20);
    results.d3UnarmedCount = sent.filter((c) => c.method === "bot.update").length;

    // Wait ARM_MS and confirm -> sends consent
    await after(500);
    clickArmed($('[data-bot-reads-chats-confirm]'));
    await after(60);
    const updates1 = sent.filter((c) => c.method === "bot.update");
    results.d3OnPayload = updates1[0];

    // Turn OFF -> armed single press, NO consent
    await after(500);
    clickArmed($('[data-bot-reads-chats-disable]'));
    await after(60);
    const updates2 = sent.filter((c) => c.method === "bot.update");
    results.d3OffPayload = updates2[1];

    // Consent refused -> shows BOT_READS_CHATS_REFUSED
    mode = "consent-refused";
    $('[data-bot-reads-chats-enable]').click();
    await after(500);
    clickArmed($('[data-bot-reads-chats-confirm]'));
    await after(60);
    results.d3ConsentRefused = $('[data-bot-panel-error]')?.textContent ?? "";
  }

  // 3. BotDetails in «Apri» window (inWindow: false, computer: "Mac mini")
  {
    window.cadregaDesktop = { inWindow: false, computer: "Mac mini", computerPin: PIN };
    const { client, sent } = makeClient(async (cmd) => {
      if (cmd.method === "bot.update") {
        return botConv({ botRevision: cmd.expectedRevision + 1, bot: { ...botConv().bot, readsChats: cmd.patch.readsChats } });
      }
      return null;
    });
    flushSync(() => root.render(React.createElement(ApriHost, { key: "apri-3", client, conv: botConv() })));
    results.apriHasCheckbox = !!mount.querySelector('input[type="checkbox"]');
    $('[data-bot-reads-chats-enable]').click();
    await after(500);
    clickArmed($('[data-bot-reads-chats-confirm]'));
    await after(60);
    results.apriOnPayload = sent.find((c) => c.method === "bot.update");
    results.apriPinInDom = mount.innerHTML.includes(PIN);
  }

  finish(results);
})().catch((e) => {
  finish({ error: String(e?.stack || e) });
});
`;

const checkDom = it.skipIf(!headless.binary);

describe("D1-D3 interactive DOM (headless Chromium): arming, consent, cancellation, older owner, and «Apri»", () => {
  checkDom("verifies label/display, armed readsChats consent ON/OFF, refusal, and «Apri» BotDetails in real React + DOM", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cadrega-d1d4-"));
    try {
      const bundle = await build({
        stdin: { contents: interactivePage, resolveDir: process.cwd(), loader: "tsx" },
        bundle: true,
        platform: "browser",
        format: "iife",
        write: false,
        jsx: "automatic",
        loader: { ".css": "empty", ".svg": "text", ".png": "empty", ".woff2": "empty" },
        alias: {
          react: join(process.cwd(), "node_modules/react"),
          "react-dom": join(process.cwd(), "node_modules/react-dom"),
          "@cadrega/contracts": join(process.cwd(), "packages/contracts/src/index.ts"),
          "@cadrega/client": join(process.cwd(), "packages/client/src/index.ts"),
        },
      });
      await writeFile(join(dir, "page.js"), bundle.outputFiles[0]!.text);
      const html = join(dir, "page.html");
      await writeFile(html, `<!doctype html><html><meta charset="utf-8"><body><pre id="result"></pre><script src="page.js"></script></body></html>`);
      const out = await dumpDom(html, { virtualTimeMs: 12_000, limitMs: 30_000 });
      const encoded = /<pre id="result">([^<]*)<\/pre>/.exec(out.stdout)?.[1];
      expect(encoded, out.stderr.slice(-800)).toBeTruthy();
      const data = JSON.parse(Buffer.from(encoded!, "base64").toString("utf8"));
      expect(data.error, out.stderr.slice(-800)).toBeUndefined();

      expect(data.d1OlderError).toContain(botOlderOwnerWords("label", "Mac mini"));
      expect(data.d1Update).toEqual({
        method: "bot.update",
        conversationId: "bot-mini-1",
        expectedRevision: 4,
        patch: { label: "Architettura", display: "full" },
      });
      expect(data.d1Saved).toBe("Modifiche salvate.");

      const expectedWords = botReadsChatsConsentWords("Ada", "Mac mini");
      expect(data.d3HasCheckbox).toBe(false);
      expect(data.d3DialogTitle).toBe(expectedWords.title);
      expect(data.d3DialogBody).toBe(expectedWords.body);
      expect(data.d3PinInDom).toBe(false);
      expect(data.d3AfterCancelCount).toBe(0);
      expect(data.d3UnarmedCount).toBe(0);
      expect(data.d3OnPayload).toEqual({
        method: "bot.update",
        conversationId: "bot-mini-1",
        expectedRevision: 4,
        patch: { readsChats: true },
        consent: { computerPin: PIN, scope: "all-chats" },
      });
      expect(data.d3OffPayload).toEqual({
        method: "bot.update",
        conversationId: "bot-mini-1",
        expectedRevision: 5,
        patch: { readsChats: false },
      });
      expect(data.d3ConsentRefused).toContain(BOT_READS_CHATS_REFUSED);

      expect(data.apriHasCheckbox).toBe(false);
      expect(data.apriPinInDom).toBe(false);
      expect(data.apriOnPayload).toEqual({
        method: "bot.update",
        conversationId: "bot-mini-1",
        expectedRevision: 4,
        patch: { readsChats: true },
        consent: { computerPin: PIN, scope: "all-chats" },
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
