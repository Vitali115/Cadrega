// The caller owns an authenticated shell socket. Its lifetime, never a request
// field, owns the document token and therefore every grant made through it.
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { draftsStore, Finish } from "./drafts-store";

const key = z.string().min(1).max(256);
const grant = z.string().uuid();
const count = z.number().int().safe().nonnegative();
const operations = z.discriminatedUnion("op", [
  z.object({ op: z.literal("load"), key: key.optional() }),
  z.object({ op: z.literal("read") }),
  z.object({
    op: z.literal("save"),
    key,
    draft: z.unknown(),
    clears: count,
    seq: count.positive(),
  }),
  z.object({
    op: z.literal("begin"),
    key,
    grant,
    content: z.unknown(),
    clears: count,
  }),
  z.object({ op: z.literal("claim"), key, grant, attemptId: grant }),
  z.object({
    op: z.literal("finish"),
    grant,
    outcome: z.object({ kind: z.string() }).passthrough(),
  }),
  z.object({
    op: z.literal("forget"),
    key,
    attemptId: grant,
    to: z.enum(["draft", "nothing"]),
  }),
]);

export function nativeDrafts(
  pin: string,
  store: () => ReturnType<typeof draftsStore>,
  emit: (line: unknown) => void,
  legacy?: (
    key: string,
  ) => Promise<{ draft: unknown; consumed(): Promise<unknown> } | undefined>,
) {
  const doc = randomUUID();
  let end: (() => void) | undefined;
  let closed = false;
  async function request(value: unknown) {
    const frame = z
      .object({ pin: z.literal(pin), requestId: grant, command: operations })
      .safeParse(value);
    if (closed) return;
    if (!frame.success) {
      const header = z
        .object({ pin: z.literal(pin), requestId: grant })
        .safeParse(value);
      if (header.success)
        emit({
          type: "composer.drafts.answer",
          ...header.data,
          answer: { refused: "command" },
        });
      return;
    }
    const { requestId, command: c } = frame.data;
    const arbiter = store();
    end ??= arbiter.subscribe((snapshot) =>
      emit({ type: "composer.drafts.changed", pin, snapshot }),
    );
    const apply = () => {
      switch (c.op) {
        case "load":
          return (async () => {
            const loaded = await arbiter.load(doc, true, c.key);
            if (
              !legacy ||
              pin !== "local" ||
              loaded.state !== "open" ||
              !c.key ||
              loaded.drafts[c.key] ||
              loaded.attempts[c.key] ||
              loaded.clears[c.key]
            )
              return loaded;
            const offered = await legacy(c.key).catch(() => undefined);
            if (!offered || closed) return loaded;
            const saved = await arbiter.save(
              c.key,
              offered.draft,
              0,
              doc,
              undefined,
              true,
            );
            if (
              !saved.failed &&
              !saved.stale &&
              !saved.tooLong &&
              !saved.notHolder &&
              !saved.reading
            )
              await offered.consumed().catch(() => {});
            return arbiter.load(doc, true, c.key);
          })();
        case "read":
          return arbiter.read();
        case "save":
          return arbiter.save(c.key, c.draft, c.clears, doc, c.seq);
        case "begin":
          return arbiter.begin(c.key, c.grant, doc, c.content, c.clears);
        case "claim":
          return arbiter.claim(c.key, c.grant, doc, c.attemptId);
        case "finish":
          return arbiter.finish(c.grant, c.outcome as Finish, doc);
        case "forget":
          return arbiter.forget(c.key, c.attemptId, c.to, doc);
      }
    };
    let answer: unknown;
    try {
      answer = await apply();
    } catch {
      answer = { refused: "ipc" };
    }
    if (!closed)
      emit({ type: "composer.drafts.answer", pin, requestId, answer });
  }
  return {
    request,
    close() {
      closed = true;
      if (end) {
        end();
        store().pageGone(doc);
      }
    },
  };
}

/** Bound the bytes retained for one authenticated socket frame, including a
 * line split across many chunks. A full push of 200 attempts fits in 64 MiB. */
export function nativeFrameReader(receive: (line: string) => void, limit = 64 * 1024 * 1024) {
  let parts: Buffer[] = [];
  let length = 0;
  return (chunk: Buffer): boolean => {
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const end = newline < 0 ? chunk.length : newline;
      length += end - start;
      if (length > limit) return false;
      parts.push(chunk.subarray(start, end));
      if (newline < 0) break;
      receive(Buffer.concat(parts, length).toString("utf8"));
      parts = [];
      length = 0;
      start = end + 1;
    }
    return true;
  };
}
