import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Cell, type Client } from "@cadrega/client";
import {
  CHAT_REFERENCE_STATUSES,
  MAX_CHAT_ATTACHMENTS,
  shellRequestSchema,
  type ChatReference,
  type ChatReferenceStatus,
  type ModelSelection,
} from "@cadrega/contracts";
import { CHAT_DRAG_TYPE, draggedChat, isChatDrag, startChatDrag } from "./chatDrag";
import {
  attachedChatOf,
  chatMentionLabel,
  chatReferenceKey,
  chatReferenceStatusWords,
  computerNameFor,
  judgeChatDrop,
  matchesChatReferenceResult,
  MAX_CHATS_REACHED,
  mergeDraftChats,
  openChatReference,
  REMOTE_DROP_REFUSED,
  removeDraftChat,
  sameChatReference,
  SELF_CHAT_DROP,
} from "./chatReferences";
import { ChatMention } from "./ChatMention";
import { MessageQueue } from "./queue";
import { surfaceContext } from "./surfaces/context";

const PIN_MINI = "KKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKK";
const PIN_STUDIO = "SSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSS";
const PIN_MINI_NEW = "NNNNNNNNNNNNNNNNNNNNNNNNNNNNNNNNNNNNNNNNNNN";

const localChat = (id = "same", title = "Locale"): ChatReference => ({ id, title });
const miniChat = (id = "same", title = "Piano build"): ChatReference => ({
  id,
  title,
  computer: { pin: PIN_MINI, name: "Mac mini" },
});
const studioChat = (id = "same", title = "Piano build Studio"): ChatReference => ({
  id,
  title,
  computer: { pin: PIN_STUDIO, name: "Mac Studio" },
});

afterEach(() => {
  surfaceContext.set({});
});

describe("Drag & drop of local and remote chats (chatDrag.ts + judgeChatDrop)", () => {
  it("carries { id, title, computer?: { pin, name } } on drag and rejects malformed payloads", () => {
    const bag = new Map<string, string>();
    const dtObj = {
      types: [] as string[],
      effectAllowed: "",
      setData(type: string, val: string) {
        bag.set(type, val);
        dtObj.types = [...bag.keys()];
      },
      getData(type: string) {
        return bag.get(type) ?? "";
      },
    };
    const dt = dtObj as unknown as DataTransfer;

    startChatDrag({ dataTransfer: dt } as never, miniChat("chat-99", "Build Mac mini"));
    expect(isChatDrag(dt)).toBe(true);
    expect(draggedChat(dt)).toEqual({
      id: "chat-99",
      title: "Build Mac mini",
      computer: { pin: PIN_MINI, name: "Mac mini" },
    });

    // Local chat omits computer
    startChatDrag({ dataTransfer: dt } as never, localChat("chat-1", "Locale"));
    expect(draggedChat(dt)).toEqual({ id: "chat-1", title: "Locale" });

    // Malformed payload returns null safely
    bag.set(CHAT_DRAG_TYPE, "{not-json");
    expect(draggedChat(dt)).toBeNull();
    bag.set(CHAT_DRAG_TYPE, JSON.stringify({ id: "x", title: "t", computer: { pin: "bad-pin", name: "X" } }));
    expect(draggedChat(dt)).toBeNull();
  });

  it("accepts drop on this Mac (including composer:side) and refuses drop IN WORDS on another Computer's composer", () => {
    const ok = judgeChatDrop({ chat: miniChat(), current: [], own: "ask-1", remote: false });
    expect(ok).toEqual({ kind: "attach", chats: [miniChat()] });

    const fixture = JSON.parse(
      readFileSync(resolve(import.meta.dirname, "../../../packages/contracts/src/fixtures/chat-drop.json"), "utf8"),
    ) as { remote: { operation: string; words: string } };
    const refused = judgeChatDrop({ chat: miniChat(), current: [], own: "ask-1", remote: true });
    expect(refused).toEqual({ kind: "refuse", words: REMOTE_DROP_REFUSED });
    expect(REMOTE_DROP_REFUSED).toBe(fixture.remote.words);
    expect(fixture.remote.operation).toBe("none");
  });

  it("compares (computer?.pin ?? null, id) for self-check, duplicates, removal, and limit of 8", () => {
    // «Not this same chat» refuses local "same" on local "same"
    expect(judgeChatDrop({ chat: localChat("same"), current: [], own: "same", remote: false })).toEqual({
      kind: "refuse",
      words: SELF_CHAT_DROP,
    });
    // ...but ALLOWS remote Mac mini "same" on local "same"!
    expect(judgeChatDrop({ chat: miniChat("same"), current: [], own: "same", remote: false })).toEqual({
      kind: "attach",
      chats: [miniChat("same")],
    });

    // Same id on two different Computers -> two distinct chips
    const merged = mergeDraftChats([miniChat("same")], [studioChat("same"), localChat("other")], "same");
    expect(merged).toHaveLength(3);
    expect(merged.map(chatReferenceKey)).toEqual([`${PIN_MINI}/chat/same`, `${PIN_STUDIO}/chat/same`, "other"]);

    // Duplicate check compares (pin, id)
    expect(judgeChatDrop({ chat: miniChat("same", "Titolo diverso"), current: merged, own: "same", remote: false })).toEqual({
      kind: "duplicate",
    });

    // Removing one keeps the other with the same id on another Computer
    const afterRemove = removeDraftChat(merged, miniChat("same"));
    expect(afterRemove).toEqual([studioChat("same"), localChat("other")]);
    expect(sameChatReference(miniChat("same"), studioChat("same"))).toBe(false);
    expect(sameChatReference(miniChat("same"), localChat("same"))).toBe(false);

    // Limit of 8 chats enforced
    const eight = Array.from({ length: MAX_CHAT_ATTACHMENTS }, (_, i) => localChat(`c-${i}`, `Chat ${i}`));
    expect(judgeChatDrop({ chat: miniChat("c-9"), current: eight, own: "ask-1", remote: false })).toEqual({
      kind: "refuse",
      words: MAX_CHATS_REACHED,
    });
  });
});

describe("Wire serialization via attachedChatOf (queue.add, queue.edit)", () => {
  it("serializes local chats as bare id and remote chats as { id, title, computer }", async () => {
    expect(attachedChatOf(localChat("c1", "Locale"))).toBe("c1");
    expect(attachedChatOf(miniChat("same", "Piano build"))).toEqual({
      id: "same",
      title: "Piano build",
      computer: { pin: PIN_MINI, name: "Mac mini" },
    });

    const sent: Record<string, unknown>[] = [];
    const client = {
      outbox: new Cell([]),
      error: new Cell<string | null>(null),
      mergeQueued: vi.fn(),
      request: vi.fn(async (req: Record<string, unknown>) => {
        sent.push(req);
        return { id: req.id ?? "q1", conversationId: req.conversationId, revision: 1, state: "queued", text: req.text, attachments: [], selection: req.selection };
      }),
    } as unknown as Client;
    const queue = new MessageQueue(client);
    const selection: ModelSelection = { provider: "codex", model: "gpt-6", effort: "medium", fast: false };
    const chats = [localChat("c1", "Locale"), miniChat("same", "Piano build")];

    await queue.add("ask-1", { text: "Controlla", attachments: [], chats, selection }, "q1");
    await queue.edit({ id: "q1", conversationId: "ask-1", revision: 1 } as never, { text: "Controlla 2", attachments: [], chats, selection });

    expect(sent[0]?.method).toBe("queue.add");
    expect(sent[0]?.chats).toEqual(["c1", { id: "same", title: "Piano build", computer: { pin: PIN_MINI, name: "Mac mini" } }]);
    expect(sent[1]?.method).toBe("queue.edit");
    expect(sent[1]?.chats).toEqual(["c1", { id: "same", title: "Piano build", computer: { pin: PIN_MINI, name: "Mac mini" } }]);
  });
});

describe("ChatMention display, rename, VoiceOver, OpenChatReference, and 6 result statuses", () => {
  it("keeps local chips 100% unchanged when no Computer is paired, and formats remote chips as «Titolo · Mac mini» (never <pin>/chat/<id>)", () => {
    const localHtml = renderToStaticMarkup(<ChatMention chat={localChat("c1", "Analisi")} onOpen={() => {}} />);
    expect(localHtml).toContain("Analisi");
    expect(localHtml).toContain('aria-label="Apri la chat Analisi"');
    expect(localHtml).not.toContain("·");

    const remoteHtml = renderToStaticMarkup(
      <ChatMention chat={miniChat("same", "Piano build")} source="ask-1" place="message" onOpen={() => {}} />,
    );
    expect(remoteHtml).toContain("Piano build · Mac mini");
    expect(remoteHtml).toContain('aria-label="Apri la chat Piano build · Mac mini"');
    expect(remoteHtml).toContain('data-chip-place="message"');
    expect(remoteHtml).toContain('data-chip-state="ready"');
    // Visible label never exposes `<pin>/chat/<id>`
    expect(chatMentionLabel(miniChat("same", "Piano build"))).toBe("Piano build · Mac mini");
    expect(chatMentionLabel(miniChat("same", "Piano build"))).not.toContain(PIN_MINI);
  });

  it("reflects Computer rename from surface.context.chatReferences.computers by pin (never by name) and falls back when unpaired", () => {
    const ref = miniChat("same", "Piano build");
    surfaceContext.set({
      chatReferences: {
        computers: [{ pin: PIN_MINI, name: "Mac mini Ufficio" }],
        exposure: 2,
      },
    });
    expect(computerNameFor(ref, surfaceContext.get())).toBe("Mac mini Ufficio");
    const html = renderToStaticMarkup(<ChatMention chat={ref} source="ask-1" place="queue" onOpen={() => {}} />);
    expect(html).toContain("Piano build · Mac mini Ufficio");
    expect(html).toContain('aria-label="Apri la chat Piano build · Mac mini Ufficio"');

    // A DIFFERENT Computer with the same name "Mac mini" does NOT match PIN_MINI
    surfaceContext.set({
      chatReferences: {
        computers: [{ pin: PIN_MINI_NEW, name: "Mac mini" }],
        exposure: 3,
      },
    });
    expect(computerNameFor(ref, surfaceContext.get())).toBe("Mac mini");
  });

  it("sends OpenChatReference with { ref, source, exposure, requestId } and matches result strictly to that gesture", () => {
    const sent: unknown[] = [];
    const ref = miniChat("same", "Piano build");
    const context = {
      chatReferences: {
        computers: [{ pin: PIN_MINI, name: "Mac mini" }],
        exposure: 7,
      },
    };
    const outcome = openChatReference({
      ref,
      source: "ask-1",
      context,
      shellPresent: true,
      send: async (r) => void sent.push(r),
    });
    expect(outcome.kind).toBe("requested");
    if (outcome.kind !== "requested") throw new Error("expected requested");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({
      action: "OpenChatReference",
      ref,
      source: "ask-1",
      exposure: 7,
      requestId: outcome.pending.requestId,
    });
    expect(shellRequestSchema.safeParse(sent[0]).success).toBe(true);

    // Matches ONLY the same requestId + source + (pin, id)
    expect(
      matchesChatReferenceResult(
        { requestId: outcome.pending.requestId, source: "ask-1", ref, status: "unreachable" },
        outcome.pending,
      ),
    ).toBe(true);
    expect(
      matchesChatReferenceResult(
        { requestId: outcome.pending.requestId + 1, source: "ask-1", ref, status: "unreachable" },
        outcome.pending,
      ),
    ).toBe(false);
    expect(
      matchesChatReferenceResult(
        { requestId: outcome.pending.requestId, source: "ask-1", ref: studioChat("same"), status: "unreachable" },
        outcome.pending,
      ),
    ).toBe(false);
    expect(matchesChatReferenceResult(null, outcome.pending)).toBe(false);
  });

  it("provides clear Italian words for all 6 chatReferenceResult statuses, including exact «Mac mini non raggiungibile ora» and unpaired", () => {
    expect(chatReferenceStatusWords("opened", "Mac mini")).toBe("");
    expect(chatReferenceStatusWords("unreachable", "Mac mini")).toBe("Mac mini non raggiungibile ora");
    expect(chatReferenceStatusWords("withdrawn", "Mac mini")).toBe("Chat non più disponibile");
    expect(chatReferenceStatusWords("unpaired", "Mac mini")).toBe("Mac mini non è più abbinato");
    expect(chatReferenceStatusWords("unconfirmed", "Mac mini")).toBe("Abbinamento con Mac mini da confermare");
    expect(chatReferenceStatusWords("pending", "Mac mini")).toBe("Verifica su Mac mini in corso…");
    for (const st of CHAT_REFERENCE_STATUSES) {
      const words = chatReferenceStatusWords(st as ChatReferenceStatus, "Mac mini");
      if (st === "opened") expect(words).toBe("");
      else expect(words.length).toBeGreaterThan(5);
    }
  });
});
