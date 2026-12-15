import { useEffect, useState } from "react";
import type { Client } from "@cadrega/client";
import type { Push, VoiceCallRecord, VoiceCallState } from "@cadrega/contracts";
import { callIsOver } from "./callFormat";

/**
 * The calls the core keeps (`voice.call.get`, `voice.call.list`), read when a page shows
 * them and again when the core says one of them changed (its end, its summary written):
 * never on a clock.
 */
export interface CallRecordRead {
  record: VoiceCallRecord | null;
  loading: boolean;
  error: string | null;
}
/** The calls this page has read, so a transcript opened again shows at once (and is read anew all the same). */
const kept = new WeakMap<Client, Map<string, VoiceCallRecord>>();
const cached = (client: Client, callId: string | undefined) => (callId ? (kept.get(client)?.get(callId) ?? null) : null);
/** Keeps a record this page was given (a call just ended here, a test's fixture). */
export function keepCallRecord(client: Client, record: VoiceCallRecord) {
  let records = kept.get(client);
  if (!records) kept.set(client, (records = new Map()));
  records.set(record.id, record);
  // The latest calls only: a page does not keep every transcript it ever showed.
  if (records.size > 24) records.delete(records.keys().next().value!);
}

export function useCallRecord(client: Client, callId: string | undefined, enabled = true): CallRecordRead {
  const [read, setRead] = useState<CallRecordRead>(() => {
    const record = enabled ? cached(client, callId) : null;
    return { record, loading: !!callId && enabled && !record, error: null };
  });
  useEffect(() => {
    if (!callId || !enabled) return setRead({ record: null, loading: false, error: null });
    let stale = false;
    const load = () =>
      client.request<VoiceCallRecord>({ method: "voice.call.get", callId }).then(
        (record) => {
          keepCallRecord(client, record);
          if (!stale) setRead({ record, loading: false, error: null });
        },
        (error) => !stale && setRead((was) => ({ record: was.record, loading: false, error: String(error instanceof Error ? error.message : error).replace(/^Error: /, "") })),
      );
    setRead((was) => {
      const record = was.record?.id === callId ? was.record : cached(client, callId);
      return { record, loading: !record, error: null };
    });
    void load();
    const onPush = (push: Push) => {
      if (push.type === "voice.call.state" && push.call.id === callId && callIsOver(push.call.status)) void load();
    };
    client.pushes.add(onPush);
    return () => {
      stale = true;
      client.pushes.delete(onPush);
    };
  }, [client, callId, enabled]);
  return read;
}

/** A chat's saved calls, the latest first; `null` while they are read. */
export function useCallList(client: Client, conversationId: string | undefined, limit = 5, enabled = true): VoiceCallState[] | null {
  const [calls, setCalls] = useState<VoiceCallState[] | null>(null);
  useEffect(() => {
    if (!conversationId || !enabled) return setCalls(conversationId ? null : []);
    let stale = false;
    const load = () =>
      client.request<VoiceCallState[]>({ method: "voice.call.list", conversationId, limit }).then(
        (list) => !stale && setCalls(list.filter((c) => callIsOver(c.status))),
        () => !stale && setCalls((was) => was ?? []),
      );
    void load();
    const onPush = (push: Push) => {
      if (push.type === "voice.call.state" && push.call.conversationId === conversationId && callIsOver(push.call.status)) void load();
    };
    client.pushes.add(onPush);
    return () => {
      stale = true;
      client.pushes.delete(onPush);
    };
  }, [client, conversationId, limit, enabled]);
  return calls;
}
