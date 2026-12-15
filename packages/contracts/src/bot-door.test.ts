import { expect, it } from "vitest";
import fixtures from "./fixtures/bot-door.json";
import {
  BOT_DOOR_SCHEMAS,
  BOT_HOME_ONLY,
  BOT_REMOTE_SINCE_29_NOV,
  BOT_READS_CHATS_REFUSED,
  BOT_READS_CHATS_SCOPES,
  botReadsChatsConsentWords,
  botHomeOnlyLine,
  botOlderOwnerWords,
  BOT_REMOTE_PROFILE_FIELDS,
  BotRefusal,
  attachedChatSchema,
  attachedChatOf,
  attachedChatKeys,
  chatReferenceKey,
  botCreateSubject,
  botProfileSchema,
  botRefusalSchema,
  catalogFrameSchema,
  catalogRowSchema,
  chatReferenceSchema,
  commandSchema,
  parseRef,
  peerHistoryAnswerSchema,
  peerHistoryReadSchema,
  peerHistoryWords,
  notPairedThereWords,
  remoteChatToken,
  sameChatReference,
  subjectRefusalSchema,
} from "./index";

/** Delivery 4: what crosses for a Bot made or changed on another Computer, a reference that names its Computer, and one chat's read across. */

it("every admitted door command passes its exact schema and the core's command union; every refused one fails its door schema", () => {
  for (const [name, command] of Object.entries(fixtures.door.admitted)) {
    const schema = BOT_DOOR_SCHEMAS[(command as { method: keyof typeof BOT_DOOR_SCHEMAS }).method];
    expect(schema.safeParse(command).success, name).toBe(true);
    expect(commandSchema.safeParse(command).success, name).toBe(true);
  }
  for (const [name, command] of Object.entries(fixtures.door.refused)) {
    const schema = BOT_DOOR_SCHEMAS[(command as { method: keyof typeof BOT_DOOR_SCHEMAS }).method];
    expect(schema.safeParse(command).success, name).toBe(false);
  }
});

it("from afar a profile carries only the remote fields, «Legge le chat» with its consent; every other profile field stays at home and says why", () => {
  const profileFields = Object.keys(botProfileSchema.shape).sort();
  const home = Object.keys(BOT_HOME_ONLY).filter((k) => profileFields.includes(k));
  expect([...BOT_REMOTE_PROFILE_FIELDS, "readsChats", ...home].sort()).toEqual(profileFields);
  for (const line of Object.values(BOT_HOME_ONLY)) expect(line.length).toBeGreaterThan(10);
});

it("a creation's subject decides a replay: the same request is the same subject, any field changed is another", () => {
  const profile = { name: "Marcatore", shape: "cloud", color: "green" };
  const selection = { provider: "demo" as const, model: "", effort: "" };
  const same = botCreateSubject(profile, selection);
  expect(botCreateSubject({ ...profile, name: " Marcatore " }, { ...selection, fast: false })).toBe(same);
  expect(botCreateSubject({ ...profile, description: "x" }, selection)).not.toBe(same);
  expect(botCreateSubject(profile, { ...selection, model: "m" })).not.toBe(same);
  expect(botCreateSubject({ ...profile, color: "red" }, selection)).not.toBe(same);
});

it("a Bot's refusal reads as the subject refusals' shape, so the pages' client keeps its code and its current state", () => {
  const body = new BotRefusal("stale", "Il profilo è cambiato altrove.", { botRevision: 5 }).body();
  expect(botRefusalSchema.parse(body)).toEqual(body);
  expect(body.conflict).toEqual({ code: "stale", current: { botRevision: 5 } });
  // Never taken for a subject refusal: the codes do not overlap.
  expect(subjectRefusalSchema.safeParse(body).success).toBe(false);
});

it("references old and new: the same object in a draft, a queue and a message; commands take both forms and nothing looser", () => {
  const { old, new: fresh } = fixtures.references;
  const other = fixtures.references["other pin"];
  for (const ref of [old, fresh, other]) expect(chatReferenceSchema.parse(ref)).toEqual(ref);
  // The same id on two Computers is two chats; on the message's own Computer, a third.
  expect(sameChatReference(fresh, other)).toBe(false);
  expect(sameChatReference(old, fresh)).toBe(false);
  expect(sameChatReference(fresh, { ...fresh, computer: { pin: fresh.computer.pin } })).toBe(true);
  for (const chat of fixtures.references["command forms"]) expect(attachedChatSchema.safeParse(chat).success).toBe(true);
  expect(attachedChatOf(old)).toBe(old.id);
  expect(attachedChatOf(fresh)).toEqual(fresh);
  for (const { why, chat } of fixtures.references["refused in a command"]) expect(attachedChatSchema.safeParse(chat).success, why).toBe(false);
  const queued = commandSchema.parse({ method: "queue.add", id: "4f9c1a52-0c1e-4d6b-9b9a-5e8b9c1d2e3f", conversationId: "c", text: "leggi", chats: fixtures.references["command forms"], selection: { provider: "demo" } });
  expect((queued as { chats: unknown[] }).chats).toEqual(fixtures.references["command forms"]);
  expect(commandSchema.safeParse({ method: "run.start", conversationId: "c", text: "x", chats: Array(9).fill("a") }).success).toBe(false);
});

it("the token an agent passes is the chat's canonical text with its Computer, and the history command takes it", () => {
  const { new: fresh, token } = fixtures.references;
  expect(remoteChatToken(fresh)).toBe(token);
  expect(parseRef(token)).toEqual({ kind: "chat", computerId: fresh.computer.pin, chatId: fresh.id });
  expect(commandSchema.safeParse({ method: "history", conversationId: "c", action: "show", chat: token }).success).toBe(true);
  expect(remoteChatToken({ id: "a/b", computer: fresh.computer })).toBeNull();
  // Any id the other Computer's catalog offers (CHAT_ID, up to 128): its token fits the command.
  expect(commandSchema.safeParse({ method: "history", conversationId: "c", action: "show", chat: fixtures.references["long token"] }).success).toBe(true);
});

it("a replay compares references by Computer and id, never by title, a chat's own id never attached", () => {
  const { new: fresh } = fixtures.references;
  expect(attachedChatKeys(["a", "a", "self", fresh, { ...fresh, title: "renamed" }], "self")).toEqual(["a", fixtures.references.token]);
  expect(chatReferenceKey({ id: fresh.id, title: "x", computer: fresh.computer })).toBe(chatReferenceKey(fresh));
  expect(chatReferenceKey(fresh)).not.toBe(chatReferenceKey(fixtures.references["other pin"]));
  expect(chatReferenceKey(fixtures.references.old)).toBe(fresh.id);
});

it("one chat's read across: the CLI's shapes for one chat, nothing that widens it", () => {
  for (const read of fixtures.history.admitted) expect(peerHistoryReadSchema.safeParse(read).success, JSON.stringify(read)).toBe(true);
  for (const { why, read } of fixtures.history.refused) expect(peerHistoryReadSchema.safeParse(read).success, why).toBe(false);
  expect(peerHistoryAnswerSchema.safeParse({ result: [], cut: { limit: 5 } }).success).toBe(true);
  expect(peerHistoryAnswerSchema.safeParse({ result: [], preview: "x" }).success).toBe(false);
  // A one-way pairing: the one sentence the road's users share (peer.ts), then which chat.
  expect(notPairedThereWords("Mac mini")).toBe("Mac mini non riconosce questo Mac: probabilmente lì l'abbinamento con questo Mac è stato rimosso. Abbinalo di nuovo da Impostazioni › Computer su Mac mini.");
  expect(peerHistoryWords("not-paired-there", "Mac mini", "Prova")).toBe(`${notPairedThereWords("Mac mini")} La chat «Prova» non si legge da qui finché non lo fai.`);
  for (const code of ["unreachable", "old", "history-off", "not-found", "timeout", "busy", "too-large", "not-yours", "fields", "not-paired-there"])
    expect(peerHistoryWords(code, "Mac mini", "Prova")).toContain("Mac mini");
});

it("a catalog row's Bot face: read when known, dropped alone when not, absent on an older Computer", () => {
  const row = { id: "b", title: "B", cwd: "/w", provider: "demo", state: "idle", updatedAt: 1, waiting: false };
  expect(catalogRowSchema.parse({ ...row, bot: { name: "B", label: "", shape: "cloud", color: "green" } }).bot).toEqual({ name: "B", label: "", shape: "cloud", color: "green" });
  const newer = catalogRowSchema.parse({ ...row, bot: { name: "B", label: "", shape: "a-shape-of-2027", color: "ultraviolet" } });
  expect(newer.bot?.name).toBe("B");
  expect(newer.bot?.shape).toBeUndefined();
  expect(newer.bot?.color).toBeUndefined();
  expect(catalogRowSchema.parse({ ...row, bot: { name: "B", label: "" } }).bot).toEqual({ name: "B", label: "" });
  expect(catalogFrameSchema.safeParse({ type: "catalog", rows: [], pulses: {}, total: 0, bots: { total: 3 } }).success).toBe(true);
  expect(catalogFrameSchema.safeParse({ type: "catalog.rows", upsert: [], remove: [], total: 0, bots: { total: -1 } }).success).toBe(false);
});

it("D1: label and view cross now; an OLDER owner still refuses them home-only, and the page's line says to update that Computer", () => {
  for (const field of BOT_REMOTE_SINCE_29_NOV) expect(Object.keys(BOT_HOME_ONLY)).not.toContain(field);
  // What a core before 29 November answers (its own line for the field), read as a Bot's refusal.
  const older = { error: "L'etichetta si cambia sul Computer dove vive il Bot.", conflict: { code: "home-only", current: "label" } };
  expect(botRefusalSchema.parse(older)).toEqual(older);
  expect(botHomeOnlyLine(older.conflict.current, "Mac mini", older.error)).toBe("Mac mini non ha ancora questa funzione: aggiornalo per cambiare da qui l'etichetta del Bot.");
  expect(botOlderOwnerWords("display", "Mac «mini»\u202e")).toBe("Mac ‹mini› non ha ancora questa funzione: aggiornalo per cambiare da qui la vista della risposta del Bot.");
  // A field that stays at home keeps this contract's line; one this side does not know, the owner's words shaped.
  expect(botHomeOnlyLine("permissions", "Mac mini", "x")).toBe(BOT_HOME_ONLY.permissions);
  expect(botHomeOnlyLine("photo", "Mac mini", "x")).toBe("Mac mini non ha ancora questa funzione: aggiornalo per cambiare da qui la foto del Bot.");
  expect(botHomeOnlyLine("futuro", "Mac mini", "Non da qui.\nAltro")).toBe("Non da qui. Altro");
});

it("D3: the consent and its words: the Bot, «tutte le chat di <Computer>», that Computer, working there without asking permissions; names shaped", () => {
  const w = botReadsChatsConsentWords("Archivista", "Mac mini");
  expect(w).toEqual({
    title: "Dare a «Archivista» accesso a tutte le chat di Mac mini?",
    body: "«Archivista» potrà leggere con la Cronologia di Cadrega tutte le chat di Mac mini, anche quelle create dopo. Su Mac mini questo Bot lavora senza chiedere permessi. Puoi togliere l'accesso quando vuoi.",
    confirm: "Dai accesso a tutte le chat di Mac mini",
    cancel: "Annulla",
  });
  expect(botReadsChatsConsentWords("«Finto» Bot\u202e", "Mac\nmini").title).toBe("Dare a «‹Finto› Bot» accesso a tutte le chat di Mac mini?");
  const pin = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQ";
  const on = { method: "bot.update", conversationId: "c1", expectedRevision: 3, patch: { readsChats: true }, consent: { computerPin: pin, scope: "all-chats" } };
  expect(BOT_DOOR_SCHEMAS["bot.update"].safeParse(on).success).toBe(true);
  expect(BOT_DOOR_SCHEMAS["bot.update"].safeParse({ ...on, consent: { ...on.consent, who: "x" } }).success).toBe(false);
  expect(BOT_DOOR_SCHEMAS["bot.update"].safeParse({ ...on, consent: { ...on.consent, computerPin: "mini" } }).success).toBe(false);
  expect(BOT_DOOR_SCHEMAS["bot.update"].safeParse({ ...on, patch: { readsChats: false }, consent: undefined }).success).toBe(true);
  expect(BOT_READS_CHATS_SCOPES).toEqual(["all-chats"]);
  expect(botHomeOnlyLine("readsChats-consent", "Mac mini", "x")).toBe(BOT_READS_CHATS_REFUSED);
  expect(botHomeOnlyLine("readsChats", "Mac mini", "x")).toBe("Mac mini non ha ancora questa funzione: aggiornalo per cambiare da qui quali chat legge il Bot.");
});
