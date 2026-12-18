import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type {
  Conversation,
  ExecutionSummary,
  Item,
  Page,
  Transport,
} from "@cadrega/contracts";
import { Cell, Client, LaneWindow } from "./index";
import { laneBlocks } from "./work-log";
import { AgentsView, ComputerAgentsView } from "../../../apps/renderer/src/AgentsView";
import { surfaceContext } from "../../../apps/renderer/src/surfaces/context";
import type { WorkspaceTab } from "../../../apps/renderer/src/workspaceState";

// The unrelated count widget imports CSS that Node cannot load.
vi.mock("@numeric-text/react", () => ({ default: () => null }));
vi.hoisted(() => {
  vi.stubGlobal("window", {
    matchMedia: () => ({ matches: false }),
    addEventListener() {},
  });
});

/** A Subagenti tab of chat "c": on one execution, or on their list. */
const agentsTab = (executionId?: string): WorkspaceTab => ({
  id: "11111111-1111-4111-8111-111111111111",
  owner: "c",
  type: "agents",
  title: "Subagenti",
  ...(executionId ? { agents: { executionId } } : {}),
});

const startedAt = Date.UTC(2026, 8, 28, 1);
const endedAt = startedAt + 10_000;

async function detail({ legacy = false, missing = false } = {}) {
  const execution: ExecutionSummary = {
    id: "meta-child",
    conversationId: "c",
    runId: "r",
    kind: "agent",
    name: "Meta child",
    parentId: null,
    status: "completed",
    startSeq: 1,
    endSeq: 9,
    lastSeq: 9,
    startedAt,
    endedAt,
    items: 1,
    tools: 0,
    pending: 0,
    activations: missing
      ? []
      : [
          {
            id: "spawn-row",
            runId: "r",
            status: "completed",
            startSeq: 1,
            endSeq: 9,
            startedAt,
            endedAt,
            prompt: "Say hello",
          },
        ],
  };
  const reply: Item = {
    id: "reply",
    conversationId: "c",
    runId: "r",
    turnId: "t",
    provider: "meta",
    kind: "assistant",
    title: "Meta Code",
    text: "Hello from the child",
    length: 20,
    order: 3,
    seq: 4,
    status: "completed",
    agent: {
      id: execution.id,
      ...(!legacy && !missing ? { activationId: "spawn-row" } : {}),
    },
    ...(!missing ? { parentItemId: "spawn-row" } : {}),
  };
  const page: Page = { items: [reply], before: null };
  const lane = new LaneWindow(async <T>() => page as T, "c", execution.id);
  await lane.open();
  const client = {
    executions: new Cell([execution]),
    executionsListed: new Cell<string | null>("c"),
    conversations: new Cell<Conversation[]>([
      {
        id: "c",
        title: "Meta",
        provider: "meta",
        model: "muse",
        cwd: "/fixture",
        state: "completed",
        runId: null,
        updatedAt: endedAt,
      },
    ]),
    lane: () => lane,
    // What the workspace store of the view listens on.
    pushes: new Set(),
    transport: {},
  } as unknown as Client;
  return renderToStaticMarkup(
    createElement(AgentsView, { client, tab: agentsTab(execution.id) }),
  );
}

it.each([false, true])(
  "opens a completed Meta child with its answer and activation time (legacy=%s)",
  async (legacy) => {
    const html = await detail({ legacy });
    expect(html).toContain("Hello from the child");
    expect(html).toContain("Say hello");
    expect(html).toContain(`dateTime="${new Date(endedAt).toISOString()}"`);
    expect(html).toContain("Copia risposta");
  },
);

it("keeps a child's reply readable when activation timing is unavailable", async () => {
  const html = await detail({ missing: true });
  expect(html).toContain("Hello from the child");
  expect(html).toContain("Copia risposta");
  expect(html).not.toContain("dateTime=");
  expect(html).not.toContain("Invalid Date");
});

const execution = (
  id: string,
  patch: Partial<ExecutionSummary>,
): ExecutionSummary => ({
  id,
  conversationId: "c",
  runId: "r",
  kind: "agent",
  name: id,
  parentId: null,
  status: "completed",
  startSeq: 1,
  endSeq: 2,
  lastSeq: 2,
  startedAt,
  endedAt,
  items: 0,
  tools: 0,
  pending: 0,
  activations: [],
  ...patch,
});
/** A chat's client as a Subagenti view reads it: its list, read or not yet (`listed`), and its lanes. */
const reading = (executions: ExecutionSummary[], listed = true, lane?: LaneWindow, chats: Conversation[] | null = []) =>
  ({
    connected: new Cell(true),
    executions: new Cell(executions),
    executionsListed: new Cell<string | null>(listed ? "c" : null),
    // The chats as read (null: not yet), with their links to the chat that started them.
    conversations: new Cell<Conversation[]>(chats ?? []),
    bootstrap: new Cell(chats ? {} : null),
    request: async () => ({ parts: [] }),
    lane: () => lane,
    closeLane() {},
    pushes: new Set(),
    transport: {},
  }) as unknown as Client;
const overview = (executions: ExecutionSummary[], selected?: string, listed = true, lane?: LaneWindow) =>
  renderToStaticMarkup(createElement(AgentsView, { client: reading(executions, listed, lane), tab: agentsTab(selected) }));

it("tells subagents from background processes, what runs first", () => {
  const html = overview([
    execution("Ricerca", { tools: 12, taskType: "local_agent" }),
    execution("Regressione", {
      kind: "background-command",
      taskType: "local_bash",
      command: "cd /repo/worktree && pnpm test --run",
      cwd: "/repo/worktree",
    }),
    // An orphan shell from before its id was read: kind "agent", id "b…".
    execution("Agent", {
      status: "stopped",
      taskId: "bes1n3rer",
      lastProgress: "Background shell command didn't finish",
    }),
    execution("Vivo", {
      status: "running",
      endedAt: null,
      lastProgress: "Reading",
    }),
    execution("Server", {
      kind: "background-command",
      status: "running",
      endedAt: null,
      command: "pnpm dev",
    }),
  ]);
  const sections = [...html.matchAll(/data-section="(\w+)"/g)].map((m) => m[1]);
  expect(sections).toEqual(["live", "agents", "processes"]);
  const live = html.slice(
    html.indexOf('data-section="live"'),
    html.indexOf('data-section="agents"'),
  );
  // The running subagent leads the running process.
  expect(live.indexOf("Vivo")).toBeLessThan(live.indexOf("Server"));
  expect(live).toContain('data-nature="shell"');
  const agents = html.slice(
    html.indexOf('data-section="agents"'),
    html.indexOf('data-section="processes"'),
  );
  expect(agents).toContain("Ricerca");
  expect(agents).toContain("12 strumenti");
  expect(agents).not.toContain("bes1n3rer");
  const processes = html.slice(html.indexOf('data-section="processes"'));
  expect(processes).toContain("Regressione");
  // The row drops the cd its folder already says.
  expect(processes).toContain(">pnpm test --run</code>");
  expect(processes).toContain("Fermato");
  expect(processes).toContain("Background shell command didn&#x27;t finish");
  expect(html).not.toContain("Nessun subagente");
});

it("opens a background process on its command, not on an empty lane", () => {
  const html = overview(
    [
      execution("Regressione", {
        kind: "background-command",
        command: "cd /repo && pnpm test --run",
        cwd: "/Users/someone/repo",
      }),
    ],
    "Regressione",
  );
  expect(html).toContain("Processo in background");
  expect(html).toContain("cd /repo &amp;&amp; pnpm test --run");
  expect(html).toContain("in ~/repo");
  expect(html).not.toContain("Nessuna attività registrata");
});

it("draws a Claude subagent as a creature, any other as a shape, work as a tile", async () => {
  const { executionNature } = await import("./work-log");
  const html = overview([
    execution("Claude", { provider: "claude", taskType: "local_agent" }),
    execution("Codex", { provider: "codex" }),
    execution("Vivo", { provider: "claude", status: "running", endedAt: null }),
    execution("Shell", { kind: "background-command", command: "ls" }),
  ]);
  const mark = (name: string) => {
    const row = html.slice(0, html.indexOf(`>${name}<`));
    return row.slice(row.lastIndexOf('class="sa-avatar"'));
  };
  expect(mark("Claude")).toContain("agent-mark is-pixel");
  expect(mark("Codex")).toContain("agent-mark is-shape");
  expect(mark("Vivo")).toContain("is-pixel is-live");
  expect(mark("Vivo")).toContain("agent-step-b");
  expect(mark("Shell")).toContain("process-mark");
  // Working, what moves is an element of its own (the compositor's), never a part of an SVG.
  expect(mark("Vivo")).toContain("agent-layers");
  expect(mark("Vivo")).not.toMatch(/<path class="agent-step-b"/);
  // A mark is its id's for ever.
  expect(overview([execution("Claude", { provider: "claude" })])).toBe(
    overview([execution("Claude", { provider: "claude" })]),
  );
  expect(
    [
      execution("t", { taskType: "local_workflow" }),
      execution("m", { kind: "background-command", tool: "Monitor" }),
      execution("k", { taskId: "kq1w2e3r4" }),
      execution("w", { taskId: "w12345678" }),
      execution("uuid", { taskId: "b2c4e32b-36c4-4782-8de2-34427bc8fd9a" }),
    ].map(executionNature),
  ).toEqual(["workflow", "monitor", "mcp", "workflow", "agent"]);
});

it("says nothing of a list it has not read: neither «none» before it arrives, nor the list in place of a lane asked for", () => {
  // The list not read yet: no word. Read and empty: «none».
  expect(overview([], undefined, false)).not.toContain("Ancora nessun subagente");
  expect(overview([], undefined, true)).toContain("Qui puoi seguire anche le chat di Orchestra e i processi in background.");
  // A lane asked for before the list is read: its frame and its way back, and no word of the list.
  const waiting = overview([], "Ricerca", false);
  expect(waiting).toContain('data-lane="Ricerca"');
  expect(waiting).toContain("data-lane-wait");
  expect(waiting).toContain("Torna all&#x27;elenco");
  expect(waiting).not.toContain("Ancora nessun subagente");
  // The list read without it: the list, as before.
  const gone = overview([execution("Altro", {})], "Ricerca", true);
  expect(gone).not.toContain("data-lane=");
  expect(gone).toContain("Altro");
});

it("says nothing of a lane whose first page it has not read: neither «waiting for the first activity» nor «none»", async () => {
  const empty: Page = { items: [], before: null };
  const unread = new LaneWindow(async <T>() => empty as T, "c", "Ricerca");
  const running = execution("Ricerca", { status: "running", endedAt: null });
  const before = overview([running], "Ricerca", true, unread);
  expect(before).toContain('data-lane="Ricerca"');
  expect(before).not.toContain("In attesa della prima attività");
  expect(before).not.toContain("Nessuna attività registrata");
  // Read, and empty: what it is waiting for, or that there was none.
  await unread.open();
  expect(unread.read.get()).toBe(true);
  expect(overview([running], "Ricerca", true, unread)).toContain("In attesa della prima attività…");
  expect(overview([execution("Ricerca", {})], "Ricerca", true, unread)).toContain("Nessuna attività registrata.");
});

it("the Subagenti page of another Computer keeps its list under the lane in front, and the lane's box under the list", async () => {
  const lane = new LaneWindow(async <T>() => ({ items: [], before: null }) as T, "c", "Ricerca");
  await lane.open();
  const page = (executionId: string | null, executions: ExecutionSummary[], listed = true) => {
    surfaceContext.set({ remotePanel: { owner: "c", exposure: 1, executionId } } as never);
    try {
      return renderToStaticMarkup(createElement(ComputerAgentsView, { client: reading(executions, listed, lane) }));
    } finally {
      surfaceContext.set({});
    }
  };
  const boxes = (html: string) => [...html.matchAll(/<div class="sa-kept" data-kept="([^"]*)"( hidden="")?>/g)].map((m) => [m[1], m[2] ? "kept" : "shown"]);
  const rows = [execution("Ricerca", { status: "running", endedAt: null }), execution("Server", { kind: "background-command", status: "running", endedAt: null, command: "pnpm dev" })];
  // On its list: the list in sight, no lane mounted.
  const list = page(null, rows);
  expect(boxes(list)).toEqual([["list", "shown"]]);
  expect(list).toContain("Ricerca");
  // On a lane: the lane in sight, the list still mounted under it (coming back to it reads nothing again).
  const shown = page("Ricerca", rows);
  expect(boxes(shown)).toEqual([["list", "kept"], ["Ricerca", "shown"]]);
  expect(shown).toContain('data-lane="Ricerca"');
  expect(shown).toContain('data-section="live"');
  // A lane asked for before the list is read: its frame in sight, and no word of «none» from the list under it.
  const early = page("Ricerca", [], false);
  expect(boxes(early)).toEqual([["list", "kept"], ["Ricerca", "shown"]]);
  expect(early).toContain("data-lane-wait");
  expect(early).not.toContain("Nessun subagente");
  // A process of that Computer is listed, not opened: its lane shows the list, in sight.
  const process = page("Server", rows);
  expect(boxes(process)).toEqual([["list", "shown"], ["Server", "kept"]]);
  expect(process).not.toContain('data-lane="Server"');
});

it("the Subagenti page of another Computer draws a lane of a chat its mother started only while that chat is still hers", () => {
  const chat = (id: string, parent?: string) => ({ id, title: id, ...(parent ? { orchestra: { parent, root: "c", depth: 1 } } : {}) }) as unknown as Conversation;
  const page = (executionId: string | null, chats: Conversation[] | null) => {
    surfaceContext.set({ remotePanel: { owner: "c", exposure: 1, executionId } } as never);
    try {
      return renderToStaticMarkup(createElement(ComputerAgentsView, { client: reading([execution("Ricerca", {})], true, undefined, chats) }));
    } finally {
      surfaceContext.set({});
    }
  };
  const boxes = (html: string) => [...html.matchAll(/<div class="sa-kept" data-kept="([^"]*)"( hidden="")?>/g)].map((m) => [m[1], m[2] ? "kept" : "shown"]);
  // Hers: the child's lane is in sight (followed on a connection of its own once mounted).
  const hers = page("child@e9", [chat("c"), chat("child", "c")]);
  expect(boxes(hers)).toEqual([["list", "kept"], ["child@e9", "shown"]]);
  expect(hers).toContain('data-lane="child@e9"');
  expect(hers).not.toContain("data-lane-wait");
  // Let go («Scollega»: the child's link is gone): no box for the lane at all, so nothing of it
  // is mounted and nothing follows that chat; the list is in sight.
  const letGo = page("child@e9", [chat("c"), chat("child")]);
  expect(boxes(letGo)).toEqual([["list", "shown"]]);
  expect(letGo).not.toContain("child@e9");
  // A chat of another tree, or one the chats do not hold: the same.
  for (const chats of [[chat("c"), chat("other"), chat("child", "other")], [chat("c")]])
    expect(boxes(page("child@e9", chats))).toEqual([["list", "shown"]]);
  // A grandchild is hers through the child, and goes with it.
  expect(boxes(page("grand@e2", [chat("c"), chat("child", "c"), chat("grand", "child")]))).toEqual([["list", "kept"], ["grand@e2", "shown"]]);
  expect(boxes(page("grand@e2", [chat("c"), chat("child"), chat("grand", "child")]))).toEqual([["list", "shown"]]);
  // Before the chats are read: the lane's frame, with no word, and no lane of that chat mounted.
  const early = page("child@e9", null);
  expect(boxes(early)).toEqual([["list", "kept"], ["child@e9", "shown"]]);
  expect(early).toContain("data-lane-wait");
  expect(early).not.toContain("Leggo la sua attività");
});

it("a Mistral lane already open and parked while its agent ran again shows the whole transcript once its tab is back, never «none» (Ciao Brother, ciao-3)", async () => {
  const id = "467cca4c-bc30-4063-ab51-a65e711818fb",
    first = "spawn-ciao-3",
    second = "21c25e01-cb56-4ccf-8f86-1a87d8307824",
    file = "/Users/designev/Desktop/demo-subagent/pagina.html";
  const ciao3 = (status: ExecutionSummary["status"], activations: ExecutionSummary["activations"]): ExecutionSummary =>
    execution(id, { name: "ciao-3", provider: "mistral", status, resolution: "provider", activations, items: 8, tools: 3, tokens: 90_000 });
  // Its first activation: Vibe's run of it was never read (no item of it).
  const spawned = { id: first, runId: "r", status: "unobserved" as const, startSeq: 1, endSeq: 2, startedAt, endedAt, prompt: "Saluta" };
  const sent = {
    id: second,
    runId: "r",
    status: "completed" as const,
    startSeq: 10,
    endSeq: 30,
    startedAt,
    endedAt,
    prompt: "Crea pagina.html sul Desktop in demo-subagent",
  };
  let order = 10;
  const child = (kind: Item["kind"], title: string, text: string, detail: Partial<Item> = {}): Item => ({
    id: `item-${order}`,
    conversationId: "c",
    runId: "r",
    turnId: "t6",
    provider: "mistral",
    kind,
    title,
    text,
    length: text.length,
    order: ++order,
    seq: order,
    status: "completed",
    agent: { id, activationId: second, name: "ciao-3", nativeThreadId: "child-0032d3115f8ec709c654bb8b" },
    parentItemId: second,
    ...detail,
  });
  const transcript: Item[] = [
    child("reasoning", "Reasoning", "I need perform file system task. Should create dir if not exists."),
    child("tool", "file_system.bash", '{ "command": "mkdir -p /Users/designev/Desktop/demo-subagent" }', {
      activity: { kind: "command", tool: "bash", command: "mkdir -p /Users/designev/Desktop/demo-subagent", nativeType: "tool", exitCode: 0 },
    }),
    child("reasoning", "Reasoning", "Now write file."),
    child("tool", "file_system.write_file", `{ "path": "${file}" }`, {
      activity: { kind: "file.change", tool: "write_file", files: [{ path: file, operation: "write_file" }], nativeType: "tool" },
      parts: [
        {
          id: "diff",
          kind: "diff",
          format: "diff",
          text: `--- ${file}\n+++ ${file}\n+<h1>Ciao dal subagent ciao-3</h1>\n`,
          length: 60,
          revision: 1,
          order: 1,
          seq: 1,
        },
      ],
    }),
    child("reasoning", "Reasoning", "Verify read_file."),
    child("tool", "file_system.read_file", `{ "path": "${file}" }`, {
      activity: { kind: "file.read", tool: "read_file", files: [{ path: file, operation: "read" }], nativeType: "tool" },
    }),
    child("reasoning", "Reasoning", "Respond brief path and confirmation. Italian."),
    child("assistant", "Mistral Vibe", `\`${file}\` — file HTML creato con il saluto di ciao-3.`, { responsePhase: "final" } as Partial<Item>),
  ];
  // What the core holds of the lane, and of the chat's agents, as each moment reads them.
  let held: Item[] = [];
  let listed = [ciao3("running", [spawned])];
  const commands: Array<Record<string, any>> = [];
  const client = new Client(
    {
      clientId: "tab-agents",
      watch: async () => {},
      request: async <T>(command: Record<string, any>) => {
        commands.push(command);
        if (command.method === "timeline.page")
          return { items: command.scope === id ? held : [], before: null } as T;
        if (command.method === "executions.list") return listed as T;
        return { parts: [] } as T;
      },
      subscribe: () => () => {},
    } as Transport,
    () => {},
  );
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const draw = () => renderToStaticMarkup(createElement(AgentsView, { client, tab: agentsTab(id) }));
  await client.select("c");
  // The tab on ciao-3 from an earlier turn: its lane open, read, and with nothing yet.
  const lane = client.lane(id);
  await tick();
  await tick();
  expect([lane.read.get(), lane.ids.get()]).toEqual([true, []]);
  // Parked while Turn 6 runs: its stream follows no chat, ciao-3 runs its second activation unheard.
  held = transcript;
  listed = [ciao3("completed", [{ ...spawned }, sent])];
  // Back on screen: the same chat selected again (useFollowedChat).
  await client.select("c");
  await tick();
  await tick();
  expect(client.executions.get()[0]?.status).toBe("completed");
  expect(commands.filter((c) => c.method === "timeline.page" && c.scope === id)).toHaveLength(2);
  expect(lane.ids.get()).toEqual(transcript.map((i) => i.id));
  const html = draw();
  expect(html).not.toContain("Nessuna attività registrata");
  expect(html).toContain(`data-lane="${id}"`);
  // Its prompt, its work (the command, the file written and read) and its final answer.
  expect(html).toContain("Crea pagina.html sul Desktop in demo-subagent");
  expect(html).toContain("Ha lavorato per");
  expect(html).toContain("file HTML creato con il saluto di ciao-3");
  expect(html).toContain("Copia risposta");
  // One block, the second activation's (the first has no record and draws nothing): its work
  // (thoughts, the command, the file written with its diff, the file read) folded above the answer.
  const blocks = laneBlocks(lane.ids.get().map((i) => lane.items.get(i)!.get()));
  expect(blocks.map((b) => b.activationId)).toEqual([second]);
  const ids = (rows: (typeof blocks)[number]["rows"]) => rows.flatMap((r) => (r.type === "entry" ? r.entry.ids : []));
  expect(ids(blocks[0]!.rows)).toEqual(transcript.slice(0, -1).map((i) => i.id));
  expect(ids(blocks[0]!.tail)).toEqual([transcript.at(-1)!.id]);
  const shown = blocks[0]!.rows.flatMap((r) => (r.type === "entry" ? r.entry.ids : [])).map((i) => lane.items.get(i)!.get());
  expect(shown.filter((i) => i.kind === "tool").map((i) => i.title)).toEqual(["file_system.bash", "file_system.write_file", "file_system.read_file"]);
  expect(shown.find((i) => i.title === "file_system.write_file")!.parts?.[0]?.text).toContain("+<h1>Ciao dal subagent ciao-3</h1>");
  client.closeLane(id);
});
