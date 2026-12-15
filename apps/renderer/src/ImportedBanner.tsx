import { intlLocale, subscribeLocale, t, useT } from "./i18n";
import { useState } from "react";
import type { Client } from "@cadrega/client";
import type { Conversation, ImportResult, Turn } from "@cadrega/contracts";

/**
 * A turn the import wrote: the core derives their ids as 64 hex characters without
 * dashes (`importedTurnId` in packages/core/src/import/importer.ts); a turn of the
 * person's own has a uuid.
 */
export const isImportedTurn = (id: string) => id.length === 64 && !id.includes("-");

/**
 * Why importing the thread again from scratch would be refused now, as the core refuses
 * it (`replaceable` in importer.ts): the chat went on here with turns of the person's own,
 * which the new chat would not have (for good), or a turn of it is at work (until it ends).
 * `native` is written when the person's first turn starts; the turns loaded say it too.
 */
export function freshRefusal(conversation: Conversation, turns: Iterable<Pick<Turn, "id" | "status">> = []): "own" | "busy" | null {
  const list = [...turns];
  if (conversation.imported?.native || list.some((t) => !isImportedTurn(t.id))) return "own";
  if (conversation.runId || list.some((t) => t.status === "running")) return "busy";
  return null;
}

/**
 * The way out of a chat whose thread changed, after what happened (`imported.missing`, which
 * names none): the button where «da capo» works, or why not. The core's own words for its rows.
 */
export let CHANGED_OWN = t("chat.importedBanner.youveAddedTurnsHereContinueHereOr");
const changedBusyLabel = () => t("chat.importedBanner.theChatIsRunningOnceTheTurn");
const changedFreshLabel = () => t("chat.importedBanner.reimportFromScratchReplacesThisChatWith");
/** What happened to a changed chat's thread, for a chat imported before the core said it apart. */
const changedLabel = () => t("chat.importedBanner.theCodexThreadChangedInAWay");

/**
 * The composer's hint while the chat cannot take a turn yet (docs/import.md, «Mentre si
 * importa»): short, as a one-line box holds it at the narrowest window; the banner above
 * the history says the rest.
 */
export function importPlaceholder(conversation: Conversation | undefined) {
  return conversation?.imported?.state === "importing" && !conversation.imported.replacedBy
    ? t("chat.importedBanner.importingFromCodex")
    : undefined;
}

/** A sentence that ends as one. */
const sentence = (text: string) => (/[.!?…]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);

/** A request's error as a person reads it: without the «Error: » JavaScript puts before it. */
export const plainError = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/^Error: /, "");

/** «Importa di nuovo da capo»: the thread into a new chat that takes this one's place. */
export function useFresh(client: Client, threadId: string | undefined, onDone: (conversationId: string) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = async () => {
    if (!threadId || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await client.request<ImportResult>({ method: "import.thread", ref: threadId, fresh: true });
      if (result.conversationId) onDone(result.conversationId);
    } catch (e) {
      setError(plainError(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

/**
 * What an imported chat says above its history (docs/import.md): that it is still
 * being written (no message can start a turn until it is whole), that its import
 * stopped, what of the thread it could not bring, or that the thread changed in Codex
 * so that it must be imported again from scratch (and the button that does it, only
 * where the core would do it).
 */
export function ImportedBanner({
  client,
  conversation,
  onOpen,
  turns = [...client.turns.values()].map((cell) => cell.get()),
}: {
  client: Client;
  conversation: Conversation;
  onOpen: (id: string) => void;
  /** The chat's turns loaded; the client's by default. */
  turns?: Pick<Turn, "id" | "status">[];
}) {
  const t = useT();
  const imp = conversation.imported;
  const fresh = useFresh(client, imp?.threadId, onOpen);
  if (!imp) return null;
  const refusal = imp.changed && !imp.replacedBy ? freshRefusal(conversation, turns) : null;
  const lines: { text: string; title?: string }[] = [];
  const say = (text: string, title?: string) => lines.push({ text, ...(title ? { title } : {}) });
  if (imp.replacedBy) say(t("chat.importedBanner.thisThreadWasReimportedFromScratchThis"));
  else if (imp.state === "importing")
    say(
      t("chat.importedBanner.importingThisChatFromCodexSoFar", { toLocaleString: imp.turns.toLocaleString(intlLocale()), detail: imp.turns === 1 ? t("chat.importedBanner.turnImported") : t("chat.importedBanner.turnsImported") }),
    );
  else if (imp.state === "failed")
    // The error is the import's own sentence; the technical message only on hover.
    say(
      t("chat.importedBanner.theCodexImportStoppedRetryInSettings", { sentence: sentence(imp.error ?? t("chat.importedBanner.anUnexpectedErrorInterruptedTheImport")) }),
      imp.errorDetail,
    );
  // What happened (the core's), then the way out: the button below, or why there is none.
  if (imp.missing && !imp.replacedBy) say(imp.missing);
  else if (imp.changed && !imp.replacedBy) say(changedLabel());
  if (refusal === "own") say(CHANGED_OWN);
  else if (refusal === "busy") say(changedBusyLabel());
  else if (imp.changed && !imp.replacedBy) say(changedFreshLabel());
  if (imp.diverged)
    say(t("chat.importedBanner.inTheCodexThread", { value: imp.diverged.turns === 1 ? t("chat.importedBanner.oneTurnWasUndoneAndRemainsHere") : t("chat.importedBanner.turnsWereUndoneAndRemainHere", { turns: imp.diverged.turns }) }));
  if (!lines.length) return null;
  return (
    <div className="workspace-fork-recovery" role="status">
      {lines.map((line, i) => (
        <p key={i} title={line.title}>
          {line.text}
        </p>
      ))}
      {fresh.error && <p>{fresh.error}</p>}
      {imp.replacedBy ? (
        <button onClick={() => onOpen(imp.replacedBy!)}>{t("chat.importedBanner.openNewChat")}</button>
      ) : imp.changed && !refusal ? (
        <button disabled={fresh.busy} onClick={() => void fresh.run()}>
          {fresh.busy ? t("chat.importedBanner.importing") : t("chat.importedBanner.reimportFromScratch")}
        </button>
      ) : null}
    </div>
  );
}

// Keep the public string bindings in sync for existing importers.
subscribeLocale(() => {
  CHANGED_OWN = t("chat.importedBanner.youveAddedTurnsHereContinueHereOr");
});
