// Isolated renderer fixture. No provider, network API, or user database is used.
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Client } from "../packages/client/src/index";
import type {
  Item,
  Turn,
  Push,
  Transport,
  Conversation,
  QueuedMessage,
  Bootstrap,
} from "../packages/contracts/src/index";
import { Transcript } from "../apps/renderer/src/Transcript";
import { Approvals } from "../apps/renderer/src/Approvals";
import { Composer } from "../apps/renderer/src/Composer";
import { messageQueue } from "../apps/renderer/src/queue";
import { useCell } from "../apps/renderer/src/ui";
import "../apps/renderer/src/design.css";
import "../apps/renderer/src/runtime.css";

let listener = (_p: Push) => {};
let report = (_text: string) => {};
let seq = 1000;
const turn = (id: string, live = false): Turn => ({
  id: `turn-${id}`,
  runId: id,
  conversationId: id,
  selection: { provider: "demo", model: "", effort: "", fast: false },
  effectiveModel: null,
  workspace: "/fixture",
  providerInstanceId: "demo:default",
  sessionBindingId: null,
  sessionGeneration: null,
  status: live ? "running" : "completed",
  startedAt: Date.now() - (live ? 0 : 30000),
  endedAt: live ? null : Date.now(),
  startSeq: 1,
  endSeq: live ? null : 999,
  native: {},
  checkpoint: null,
  legacy: false,
});
const turns = new Map(
  ["long", "icons", "live", "queue"].map((id) => [id, turn(id, id === "live")]),
);
function item(
  cid: string,
  index: number,
  kind: Item["kind"],
  title: string,
  activity?: Item["activity"],
): Item {
  return {
    id: `${cid}-${index}`,
    conversationId: cid,
    runId: cid,
    turnId: `turn-${cid}`,
    kind,
    title,
    text:
      kind === "assistant"
        ? title
        : kind === "user"
          ? "Synthetic parity fixture"
          : "Output preserved",
    length: title.length,
    activity,
    status: "completed",
    provider: "demo",
    order: index + 2,
    seq: index + 2,
  };
}
const long = [
  item("long", 0, "user", "User"),
  ...Array.from({ length: 300 }, (_, i) =>
    item("long", i + 1, "tool", `command ${i + 1}`, {
      kind: "command",
      command: `echo ${i + 1}`,
    }),
  ),
];
const plan = item("long", 301, "tool", "Proposed plan", {
  kind: "plan",
  planActionable: true,
});
plan.parts = [
  {
    id: "plan",
    kind: "plan",
    format: "text",
    text: "## Visible proposal\n\n1. Preserve native data.\n2. Verify replay and UI.",
    length: 74,
    revision: 1,
    order: 304,
    seq: 304,
  },
];
plan.parts[0]!.length = Array.from(plan.parts[0]!.text).length;
long.push(
  plan,
  item(
    "long",
    302,
    "assistant",
    "Final answer — the proposed plan remains above this message.",
  ),
);
const icons = [
  item("icons", 0, "user", "User"),
  ...(
    [
      { kind: "command", command: "pnpm test" },
      { kind: "file.read", files: [{ path: "README.md" }] },
      {
        kind: "file.change",
        files: [{ path: "edit.ts", operation: "update" }],
      },
      {
        kind: "file.change",
        files: [{ path: "removed.ts", operation: "delete" }],
      },
      { kind: "image" },
      { kind: "mcp" },
      { kind: "unknown" },
      { kind: "web", queries: ["docs"] },
    ] as Item["activity"][]
  ).flatMap((activity, i) => [
    item("icons", i * 2 + 1, "tool", `Fixture ${activity?.kind}`, activity),
    item("icons", i * 2 + 2, "assistant", "Next event"),
  ]),
];
turns.set("icons", {
  ...turns.get("icons")!,
  endedAt: turns.get("icons")!.startedAt + 3000,
});
const data = new Map<string, Item[]>([
  ["long", long],
  ["icons", icons],
  ["live", []],
  ["queue", []],
]);
const conversations: Conversation[] = [...data.keys()].map((id) => ({
  id,
  title: id,
  cwd: "/fixture",
  provider: "demo" as const,
  model: "",
  state: "completed" as const,
  runId: null,
  updatedAt: 1,
}));
const fixtureMedia = {
  id: crypto.randomUUID(),
  name: "steer-fixture.png",
  size: 68,
  type: "image/png",
};
const fixtureOutbox = new Map<string, QueuedMessage>();
const fixtureImage =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
const transport: Transport = {
  attachmentURL: () => fixtureImage,
  subscribe: (fn) => {
    listener = fn;
    return () => {};
  },
  async request<T>(command): Promise<T> {
    if (command.method === "models.list")
      return { models: [], errors: {} } as T;
    if (command.method === "loadout.get") return null as T;
    if (command.method === "run.cancel" || command.method === "run.resume") {
      const running = command.method === "run.resume";
      client.conversations.set(
        client.conversations.get().map((c) =>
          c.id === "queue"
            ? {
                ...c,
                state: running ? "running" : "interrupted",
                runId: running ? "queue" : null,
                canSteer: running,
                runningProvider: running ? "demo" : undefined,
                resume: running
                  ? undefined
                  : { turnId: "turn-queue", provider: "demo" },
              }
            : c,
        ),
      );
      report(command.method);
      return {} as T;
    }
    if (command.method.startsWith("queue.")) {
      const c = command as any;
      const old = fixtureOutbox.get(c.id);
      const saved = {
        ...old,
        ...c,
        method: undefined,
        attachments: c.attachments
          ? c.attachments.map(() => fixtureMedia)
          : (old?.attachments ?? []),
        state:
          c.method === "queue.remove"
            ? "removed"
            : c.method === "queue.send"
              ? "sent"
              : "queued",
        revision: (old?.revision ?? 0) + 1,
        updatedAt: Date.now(),
      } as QueuedMessage;
      fixtureOutbox.set(saved.id, saved);
      report(
        JSON.stringify({
          method: c.method,
          text: saved.text,
          attachmentIds: saved.attachments.map((a) => a.id),
        }),
      );
      return saved as T;
    }
    if (command.method === "timeline.page" && command.after !== undefined) {
      const rest = data
        .get(command.conversationId)!
        .filter((i) => i.order > command.after!);
      const items = rest.slice(0, 60);
      return {
        items,
        before: items[0]?.order ?? null,
        after: rest.length > items.length ? items.at(-1)!.order : null,
        turns: [turns.get(command.conversationId)!],
      } as T;
    }
    if (command.method === "timeline.page") {
      const all = data
        .get(command.conversationId)!
        .filter((i) => i.order < (command.before ?? Infinity));
      const items = all.slice(-60);
      return {
        items,
        before: all.length > items.length ? items[0]!.order : null,
        turns: [turns.get(command.conversationId)!],
      } as T;
    }
    if (command.method === "bootstrap")
      return {
        conversations,
        approvals: [],
        defaultCwd: "/fixture",
        providers: [],
      } as unknown as T;
    if (command.method === "approval.resolve") {
      report(JSON.stringify(command));
      const approval = client.approvals.get().find((a) => a.id === command.id)!;
      const response = item(approval.conversationId, ++seq, "user", "Answers");
      response.questionnaire = {
        requestId: approval.id,
        questions: approval.questions!,
        answers: command.answers ?? {},
        skipped: command.skipped ?? [],
        details: command.details,
        state: approval.questions!.every((q) => command.skipped?.includes(q.id))
          ? "skipped"
          : "answered",
      };
      data.get(approval.conversationId)!.push(response);
      listener({
        type: "events",
        events: [
          {
            type: "item.start",
            item: response,
            seq: ++seq,
            schemaVersion: 2,
            eventId: `fixture-${seq}`,
            occurredAt: Date.now(),
          },
        ],
      });
      listener({ type: "approvals", approvals: [] });
      return { resolved: true } as T;
    }
    throw new Error(`Unsupported fixture command ${command.method}`);
  },
};
const client = new Client(transport);
client.conversations.set(conversations);
client.bootstrap.set({
  conversations,
  approvals: [],
  defaultCwd: "/fixture",
  providers: [],
} as unknown as Bootstrap);
void client.select("long");
function Fixture() {
  const [active, setActive] = useState("long"),
    [result, setResult] = useState("");
  report = setResult;
  const ids = useCell(client.ids);
  const currentConversations = useCell(client.conversations);
  const pendingQuestions = useCell(client.approvals).some(
    (a) => a.conversationId === active && a.questions?.length,
  );
  useEffect(() => messageQueue(client).start(), []);
  const send = (payload: any) =>
    listener({
      type: "events",
      events: [
        {
          ...payload,
          seq: ++seq,
          schemaVersion: 2,
          eventId: `fixture-${seq}`,
          occurredAt: Date.now(),
        },
      ],
    });
  const select = (id: string) => {
    setActive(id);
    void client.select(id);
  };
  return (
    <main
      className="leaf"
      style={{
        height: "100vh",
        display: "flex",
        flexDirection: "column",
        background: "#141414",
        color: "#ddd",
      }}
    >
      <nav
        style={{
          display: "flex",
          gap: 14,
          padding: 12,
          flexWrap: "wrap",
          flexShrink: 0,
        }}
        aria-label="Fixture controls"
      >
        <button onClick={() => select("long")}>Long timeline</button>
        <button onClick={() => select("icons")}>Event icons</button>
        <button
          onClick={() => {
            client.conversations.set(
              client.conversations.get().map((c) =>
                c.id === "queue"
                  ? {
                      ...c,
                      runId: "queue",
                      state: "running",
                      canSteer: true,
                      runningProvider: "demo",
                      resume: undefined,
                    }
                  : c,
              ),
            );
            fixtureOutbox.clear();
            for (const [i, text] of [
              "Primo messaggio da conservare",
              "Secondo messaggio con allegato",
              "Terzo messaggio in coda",
            ].entries()) {
              const message: QueuedMessage = {
                id: crypto.randomUUID(),
                conversationId: "queue",
                text,
                attachments: i === 1 ? [fixtureMedia] : [],
                selection: turn("queue").selection,
                state: "queued",
                revision: 1,
                updatedAt: Date.now(),
              };
              fixtureOutbox.set(message.id, message);
            }
            client.outbox.set([...fixtureOutbox.values()]);
            select("queue");
          }}
        >
          Steering UI
        </button>
        <button
          onClick={() =>
            client.conversations.set(
              client.conversations.get().map((c) =>
                c.id === "queue"
                  ? {
                      ...c,
                      state: "completed",
                      runId: null,
                      canSteer: false,
                      runningProvider: undefined,
                      // Deliberately stale metadata: the UI must still hide Play after success.
                      resume: { turnId: "turn-queue", provider: "demo" },
                    }
                  : c,
              ),
            )
          }
        >
          Complete queue turn
        </button>
        <button
          onClick={() => {
            turns.set("live", turn("live", true));
            data.set("live", [
              item("live", 0, "user", "User"),
              item(
                "live",
                1,
                "assistant",
                "Live narration stays inside the work log",
              ),
            ]);
            select("live");
          }}
        >
          Fresh live turn
        </button>
        <button
          onClick={() =>
            send({
              type: "turn.phase",
              conversationId: "live",
              turnId: "turn-live",
              phase: "waiting_for_agents",
            })
          }
        >
          Wait for agents
        </button>
        <button
          onClick={() =>
            send({
              type: "item.start",
              item: item("live", ++seq, "tool", "echo next", {
                kind: "command",
                command: "echo next",
              }),
            })
          }
        >
          Append tool
        </button>
        <button
          onClick={() =>
            send({
              type: "turn.completed",
              conversationId: "live",
              turnId: "turn-live",
              status: "completed",
              endedAt: Date.now(),
            })
          }
        >
          Complete turn
        </button>
        <button
          onClick={() =>
            client.approvals.set([
              {
                id: "fixture-question",
                conversationId: active,
                runId: active,
                title: "Claude question fixture",
                detail: "",
                questions: [
                  {
                    id: "q1",
                    question: "Cosa sistemiamo per primo su OFF-2026-0150?",
                    options: [
                      "Il prezzo del trasporto (ancora vuoto)",
                      "Capire quale voce è stata tolta",
                      "Prepararlo per l’invio",
                    ],
                  },
                  {
                    id: "q2",
                    question: "Come vuoi il risultato?",
                    options: ["Ancora domande native dopo", "Riepilogo finale"],
                  },
                ],
              },
            ])
          }
        >
          Question
        </button>
        <button
          onClick={() =>
            client.approvals.set([
              {
                id: "fixture-multi-question",
                conversationId: active,
                runId: active,
                title: "Multiple choices",
                detail: "",
                questions: [
                  {
                    id: "multi",
                    question: "Quali verifiche eseguiamo?",
                    options: ["UI", "Persistenza", "Provider"],
                    multiSelect: true,
                  },
                ],
              },
            ])
          }
        >
          Multi-select question
        </button>
        <output>
          Loaded: {ids.length} / {data.get(active)?.length}
        </output>
      </nav>
      <div
        style={{
          minHeight: 0,
          flex: 1,
          display: "flex",
          flexDirection: "column",
        }}
      >
        <Transcript client={client} />
      </div>
      <div
        style={{
          maxHeight: "75vh",
          overflow: "auto",
          width: "calc(100% - 40px)",
          maxWidth: 950,
          margin: "0 auto 12px",
        }}
      >
        <Approvals client={client} conversationId={active} />
      </div>
      <output
        aria-label="Submitted answers"
        style={{ padding: 8, fontSize: 12 }}
      >
        {result}
      </output>
      {active === "queue" ? (
        <div
          style={{
            width: "calc(100% - 40px)",
            maxWidth: 950,
            margin: "0 auto 20px",
          }}
        >
          <Composer
            key={active}
            client={client}
            conversation={currentConversations.find((c) => c.id === active)}
            cwd="/fixture"
            onCreated={async () => {}}
          />
        </div>
      ) : pendingQuestions ? null : (
        <textarea
          aria-label="Fixture composer"
          placeholder="Type while inspecting activity"
          style={{
            flexShrink: 0,
            padding: 12,
            background: "#222",
            color: "white",
          }}
        />
      )}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
