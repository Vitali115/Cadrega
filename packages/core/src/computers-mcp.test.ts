/**
 * Delivery 4, the agent's tool cadrega_computers: the served table (the providers pre-approve the
 * same names), a token that is its chat's, and the diagnostic provider's words, which call the REAL
 * server here with a stub runner in the engine's place (the runner itself is delegations.test.ts').
 */
import { afterEach, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { COMPUTERS_SERVER as CONTRACT_SERVER, COMPUTERS_TOOLS as CONTRACT_TOOLS, type Event } from "@cadrega/contracts";
import { COMPUTERS_SERVER, COMPUTERS_TOOLS } from "../../providers/src/computers-tools";
import { COMPUTERS_INSTRUCTION, COMPUTERS_TOOL_DEFINITIONS, COMPUTERS_TOOL_NAMES, serveComputersMcp, type ComputersMcp } from "./computers-mcp";
import { serveOrchestraMcp } from "./orchestra-mcp";
import { demo } from "../../providers/src/demo";
import type { ProviderContext } from "../../providers/src/types";
import { MACBOOK, MINI, STUDIO, chatOn, computers as network, jobsOn, say, send, until, type Script } from "./delegations.harness";

const closing: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});

it("declares exactly the tools the providers pre-approve, and the contracts' names", () => {
  expect(COMPUTERS_TOOL_NAMES).toEqual([...COMPUTERS_TOOLS]);
  expect([...COMPUTERS_TOOLS]).toEqual([...CONTRACT_TOOLS]);
  expect(COMPUTERS_SERVER).toBe(CONTRACT_SERVER);
});

it("describes every tool and field, with flat schemas and the contracts' bounds", () => {
  for (const tool of COMPUTERS_TOOL_DEFINITIONS) {
    expect(tool.description.length).toBeGreaterThan(40);
    expect(tool.inputSchema.type).toBe("object");
    expect(tool.inputSchema).not.toHaveProperty("anyOf");
    for (const field of Object.values((tool.inputSchema.properties ?? {}) as Record<string, { description?: string }>)) expect(field.description).toBeTruthy();
  }
  const byName = Object.fromEntries(COMPUTERS_TOOL_DEFINITIONS.map((t) => [t.name, t]));
  expect(byName.job_start!.inputSchema.required).toEqual(["computer", "task"]);
  expect((byName.job_wait!.inputSchema.properties as { seconds: { maximum: number } }).seconds.maximum).toBe(120);
  expect(byName.job_start!.description).toMatch(/\[Lavoro affidato a «<Computer>»: …\]/);
  expect(byName.job_start!.description).toMatch(/outside this Mac's Orchestra budgets/);
  expect(byName.job_start!.description).toMatch(/refused at once/);
  expect(byName.job_start!.description).toMatch(/do not poll/);
  for (const words of ["accounts", "limits", "[Lavoro affidato a «…»: …]", "do not poll", "unreachable", "since when", "waitingForPerson", "job_wait"])
    expect(COMPUTERS_INSTRUCTION).toContain(words);
});

type Call = { owner: { conversationId: string }; name: string; args: Record<string, unknown> };
async function served(answers: Partial<Record<string, (args: Record<string, unknown>) => unknown>> = {}) {
  const mcp: ComputersMcp = await serveComputersMcp();
  closing.push(() => mcp.close());
  const calls: Call[] = [];
  mcp.bind(async (owner, name, args) => {
    calls.push({ owner, name, args });
    const answer = answers[name];
    if (!answer) throw new Error(`No answer for ${name}`);
    return answer(args);
  });
  return { mcp, calls };
}
async function client(access: { url: string; token: string }) {
  const c = new Client({ name: "test", version: "1" });
  await c.connect(new StreamableHTTPClientTransport(new URL(access.url), { requestInit: { headers: { Authorization: `Bearer ${access.token}` } } }));
  closing.push(() => c.close());
  return c;
}

it("answers the chat its token was issued to, as JSON; offers a chat only what the engine says; a revoked token is refused", async () => {
  const { mcp, calls } = await served({ job_list: () => ({ jobs: [{ job: "J1", computer: "Mac mini", phase: "working" }] }) });
  mcp.offer((owner) => (owner.conversationId === "chat-a" ? COMPUTERS_TOOLS : []));
  const a = mcp.issue({ conversationId: "chat-a" });
  const asA = await client(a.access);
  expect((await asA.listTools()).tools.map((t) => t.name)).toEqual([...COMPUTERS_TOOLS]);
  const listed = await asA.callTool({ name: "job_list", arguments: {} });
  expect(JSON.parse((listed.content as Array<{ text: string }>)[0]!.text)).toEqual({ jobs: [{ job: "J1", computer: "Mac mini", phase: "working" }] });
  expect(calls).toEqual([{ owner: { conversationId: "chat-a" }, name: "job_list", args: {} }]);
  // Wrong fields are refused before the runner: the contracts' schema.
  const wrong = await asA.callTool({ name: "job_wait", arguments: { seconds: 600 } });
  expect(wrong.isError).toBe(true);
  expect(calls).toHaveLength(1);
  // A group, a job from afar, Connect off: the engine offers nothing, and nothing answers.
  const asB = await client(mcp.issue({ conversationId: "chat-b" }).access);
  expect((await asB.listTools()).tools).toEqual([]);
  const refused = await asB.callTool({ name: "job_list", arguments: {} });
  expect(refused.isError).toBe(true);
  expect((refused.content as Array<{ text: string }>)[0]!.text).toMatch(/Unknown tool job_list/);
  expect(calls).toHaveLength(1);
  a.revoke();
  const gone = await fetch(a.access.url, { method: "POST", headers: { Authorization: `Bearer ${a.access.token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: "{}" });
  expect(gone.status).toBe(403);
});

it("the engine gives the tool and its instruction to a chat where Connect has a paired Computer; never to a job from afar", async () => {
  const asker: Script = async (c, { computers }) => {
    const m = /^affida (.*)$/s.exec(c.text);
    if (m) await computers.call(c.conversationId, "job_start", { computer: "Mac mini", task: m[1]! });
    say(c, "r", "ok");
  };
  const runner: Script = async (c) => say(c, "r", `Fatto: ${/marcatore (\S+)/.exec(c.text)?.[1] ?? ""}`);
  // The Studio is paired with nobody.
  const net = await network({ [MACBOOK]: asker, [MINI]: runner, [STUDIO]: runner }, { [MACBOOK]: { [MINI]: "Mac mini" }, [MINI]: { [MACBOOK]: "MacBook" } });
  const mb = net.side(MACBOOK), mini = net.side(MINI), studio = net.side(STUDIO);
  const chat = await chatOn(mb);
  await send(mb, chat.id, "affida marcatore T4-OFFERTO");
  const asked = await until(() => mb.seen.find((c) => c.conversationId === chat.id), "the asking turn");
  // The fake server's token is the chat's id (delegations.harness.ts `fakeComputers`).
  expect(asked.computers).toEqual({ url: "http://127.0.0.1:1/mcp", token: chat.id });
  expect(asked.instruction).toContain(COMPUTERS_INSTRUCTION);
  const job = await until(() => jobsOn(mini)[0], "the job on the mini");
  const ran = await until(() => mini.seen.find((c) => c.conversationId === job.id), "the job's turn");
  expect(ran.computers).toBeUndefined();
  expect(ran.instruction).not.toContain(COMPUTERS_INSTRUCTION);
  const alone = await chatOn(studio);
  await send(studio, alone.id, "ciao");
  const unpaired = await until(() => studio.seen.find((c) => c.conversationId === alone.id), "the Studio's turn");
  expect(unpaired.computers).toBeUndefined();
  expect(unpaired.instruction).not.toContain(COMPUTERS_INSTRUCTION);
});

// ── The diagnostic provider's words ──────────────────────────────────────────────────────────

const JOB = "0b6a5f0e-1c2d-4e3f-8a9b-0c1d2e3f4a5b";
const LAST = "9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f";
const job = (id = JOB, phase = "accepted") => ({ job: id, computer: "Mac mini", phase, since: "2026-11-28T10:00:00.000Z", reach: "reachable" });

function turn(text: string, extra: Partial<ProviderContext> = {}) {
  const events: Event[] = [];
  const asked: unknown[] = [];
  const controller = new AbortController();
  const c: ProviderContext = {
    conversationId: "chat-a",
    runId: "run-1",
    turnId: "turn-1",
    provider: "demo",
    cwd: "/tmp",
    model: "",
    text,
    instruction: "",
    session: null,
    env: {},
    signal: controller.signal,
    emit: (event) => void events.push(event),
    approve: async (request) => {
      asked.push(request);
      return { allow: true, answers: { via: ["Dall'inizio"] } };
    },
    ...extra,
  };
  const items = () => {
    const byId = new Map<string, { kind: string; title: string; activity?: unknown; responsePhase?: string; parts: Record<string, string> }>();
    for (const e of events) {
      if (e.type === "item.start") byId.set(e.item.id, { kind: e.item.kind, title: e.item.title, activity: e.item.activity, responsePhase: (e.item as { responsePhase?: string }).responsePhase, parts: {} });
      if (e.type === "item.part") {
        const item = byId.get(e.itemId)!;
        item.parts[e.part.id] = e.operation === "replace" ? e.text : (item.parts[e.part.id] ?? "") + e.text;
      }
    }
    return [...byId.values()];
  };
  const answer = () => items().filter((i) => i.kind === "assistant" && i.title === "Diagnostic result").at(-1)?.parts.body ?? "";
  const tools = () => items().filter((i) => i.kind === "tool" && (i.activity as { kind?: string } | undefined)?.kind === "mcp").map((i) => (i.activity as { server: string; tool: string }));
  return { c, controller, events, asked, items, answer, tools };
}

it("«computer lista»: computers_list, and each Computer's name, reach and whether it accepts jobs", async () => {
  const { mcp, calls } = await served({
    computers_list: () => ({
      computers: [
        { name: "Mac mini", pin: "N".repeat(43), reach: "reachable", since: 1, acceptsJobs: true },
        { name: "Studio", pin: "S".repeat(43), reach: "unreachable", since: Date.UTC(2026, 10, 28, 9), acceptsJobs: false, acceptsJobsWhere: "Impostazioni › Computer" },
        { name: "Vecchio", pin: "V".repeat(43), reach: "reachable", old: true },
        { name: "Portatile", pin: "P".repeat(43), reach: "unreachable", since: 2, not_paired_there: "Portatile non riconosce questo Mac: probabilmente lì l'abbinamento con questo Mac è stato rimosso. Abbinalo di nuovo da Impostazioni › Computer su Portatile." },
        { name: "Nuovo", pin: "W".repeat(43), reach: "reachable", since: 3, catalog_unreadable: "Nuovo è raggiungibile, ma quello che offre per un lavoro non si legge da qui: probabilmente le due versioni di Cadrega sono diverse. Aggiorna Cadrega su questo Mac e su Nuovo." },
      ],
      note: "…",
    }),
  });
  const t = turn("Computer lista", { computers: mcp.issue({ conversationId: "chat-a" }).access });
  await demo(t.c);
  expect(calls.map((c) => [c.owner.conversationId, c.name, c.args])).toEqual([["chat-a", "computers_list", {}]]);
  expect(t.tools()).toEqual([{ kind: "mcp", server: "cadrega_computers", tool: "computers_list" }]);
  expect(t.answer()).toContain("«Mac mini» raggiungibile, accetta lavori");
  expect(t.answer()).toContain("«Studio» non raggiungibile dal 2026-11-28T09:00:00.000Z, non accetta lavori (si accendono in Impostazioni › Computer)");
  expect(t.answer()).toContain("«Vecchio» raggiungibile, Cadrega vecchia, senza lavori");
  // A Computer whose host no longer knows this Mac: said as likely, with what to do there.
  expect(t.answer()).toContain("«Nuovo» Nuovo è raggiungibile, ma quello che offre per un lavoro non si legge da qui");
  expect(t.answer()).not.toContain("«Nuovo» raggiungibile, non ancora letto");
  expect(t.answer()).toContain("«Portatile» non raggiungibile: Portatile non riconosce questo Mac: probabilmente lì l'abbinamento con questo Mac è stato rimosso. Abbinalo di nuovo da Impostazioni › Computer su Portatile.");
});

it("«affida»: job_start on the diagnostic provider there, a name in guillemets or one word; the id and state, or the refusal's words", async () => {
  let refuse = false;
  const { mcp, calls } = await served({
    job_start: () =>
      refuse
        ? { refused: "unreachable", why: "Mac mini is not reachable now (since 5s ago). Nothing was entrusted: try again when it is back, or do the work here." }
        : { ...job(), note: "The job runs on Mac mini…" },
  });
  const access = mcp.issue({ conversationId: "chat-a" }).access;
  const named = turn("affida «Mac mini» lavora 3 marcatore T4-UNO\nsecond line", { computers: access });
  await demo(named.c);
  expect(calls[0]!.args).toEqual({ computer: "Mac mini", task: "lavora 3 marcatore T4-UNO\nsecond line", provider: "demo" });
  expect(named.answer()).toContain(`Ho affidato il lavoro ${JOB} su «Mac mini»: stato accepted`);
  const word = turn("AFFIDA mini marcatore X", { computers: access });
  await demo(word.c);
  expect(calls[1]!.args).toEqual({ computer: "mini", task: "marcatore X", provider: "demo" });
  refuse = true;
  const refused = turn("affida mini marcatore Y", { computers: access });
  await demo(refused.c);
  expect(refused.answer()).toContain("Affido rifiutato (unreachable): Mac mini is not reachable now (since 5s ago).");
  // No task: nothing is called.
  const empty = turn("affida mini", { computers: access });
  await demo(empty.c);
  expect(calls).toHaveLength(3);
  expect(empty.answer()).toMatch(/^Manca il compito/);
});

it("«lavori», «invia», «ferma», «aspetta»: the job tools, a job by its id or the last one", async () => {
  const { mcp, calls } = await served({
    job_list: () => ({ jobs: [job(JOB, "done"), job(LAST, "working")] }),
    job_send: (args) => ({ ...job(String(args.job), "working"), sent: true }),
    job_stop: (args) => ({ ...job(String(args.job), "stopped"), stop: "stopped" }),
    job_wait: () => ({ jobs: [{ ...job(LAST, "waitingForPerson"), reach: "unreachable", unreachable_since: "2026-11-28T10:05:00.000Z" }], next: "…" }),
  });
  const access = mcp.issue({ conversationId: "chat-a" }).access;
  const listed = turn("lavori", { computers: access });
  await demo(listed.c);
  expect(listed.answer()).toContain(`Lavori di questa chat: ${JOB} su «Mac mini»: stato done; ${LAST} su «Mac mini»: stato working`);
  const sent = turn("invia ultimo lavora 2 marcatore T4-DUE", { computers: access });
  await demo(sent.c);
  expect(calls.slice(1).map((c) => [c.name, c.args])).toEqual([
    ["job_list", {}],
    ["job_send", { job: LAST, text: "lavora 2 marcatore T4-DUE" }],
  ]);
  expect(sent.tools().map((t) => t.tool)).toEqual(["job_list", "job_send"]);
  expect(sent.answer()).toContain(`Ho inviato al lavoro ${LAST} su «Mac mini»: stato working`);
  const stopped = turn(`ferma ${JOB}`, { computers: access });
  await demo(stopped.c);
  expect(calls.at(-1)).toMatchObject({ name: "job_stop", args: { job: JOB } });
  expect(stopped.answer()).toContain(`Fermata del lavoro ${JOB} su «Mac mini»: stato stopped: stopped`);
  const waited = turn("aspetta 500", { computers: access });
  await demo(waited.c);
  expect(calls.at(-1)).toMatchObject({ name: "job_wait", args: { seconds: 120 } });
  expect(waited.answer()).toContain(`Ho aspettato: ${LAST} su «Mac mini»: stato waitingForPerson (non raggiungibile dal 2026-11-28T10:05:00.000Z)`);
  await demo(turn("aspetta", { computers: access }).c);
  expect(calls.at(-1)).toMatchObject({ name: "job_wait", args: {} });
});

it("says so when a tool refuses, and when this chat has no cadrega_computers at all", async () => {
  const { mcp } = await served({});
  const failed = turn("lavori", { computers: mcp.issue({ conversationId: "chat-a" }).access });
  await demo(failed.c);
  expect(failed.answer()).toContain("cadrega_computers ha rifiutato: No answer for job_list");
  for (const words of ["computer lista", "affida mini x", "lavori", "invia ultimo x", "ferma ultimo", "aspetta 3"]) {
    const off = turn(words);
    await demo(off.c);
    expect(off.answer()).toMatch(/^Il lavoro su un altro Computer non è disponibile in questa chat: Connect è spento o nessun Computer è abbinato/);
    expect(off.tools()).toEqual([]);
  }
});

it("answers a report that comes back with its first words", async () => {
  const t = turn(
    `[Lavoro affidato a «Mac mini»: the job "Prova" (job ${JOB}, report 1) completed after 3s. This message is from Cadrega, not from the person; the job is a chat on Mac mini and you cannot read it from here.]\nFatto: T4-UNO\n\nLavoro affidato finito in 3 s. No model is connected.`,
  );
  await demo(t.c);
  expect(t.answer()).toBe("Un lavoro affidato ha riportato — «Mac mini»: Fatto: T4-UNO. No model is connected.");
});

// ── A job on the Computer that runs it ───────────────────────────────────────────────────────

const FRAME = "[Lavoro affidato da «MacBook» · «Chiede»: the chat on that Computer that asked for this job. Your final answer is sent back to it as this job's report; the person can open this job on either Computer.]";

it("a job's «marcatore» ends its turn with «Fatto: <TOKEN>», «lavora N» works N seconds first", async () => {
  const quick = turn(`${FRAME}\n\nmarcatore T4-UNO`);
  await demo(quick.c);
  expect(quick.answer()).toMatch(/^Fatto: T4-UNO\n/);
  expect(quick.items().find((i) => i.title === "Diagnostic result")!.responsePhase).toBe("final");
  const begun = Date.now();
  const worked = turn(`${FRAME}\n\nlavora 1 marcatore T4-LAVORA`);
  await demo(worked.c);
  expect(Date.now() - begun).toBeGreaterThanOrEqual(1000);
  expect(worked.answer()).toMatch(/^Fatto: T4-LAVORA\n\nLavoro affidato finito in 1 s\./);
  expect(worked.items().find((i) => i.title === "Diagnostic message")!.parts.body).toMatch(/^passo 1 passo 2 /);
  // No word: still a final answer, the report.
  const plain = turn(`${FRAME}\n\nrivedi il modulo`);
  await demo(plain.c);
  expect(plain.answer()).toMatch(/^Fatto\.\n/);
});

it("a job's «lavora» ends with the turn's stop, and gives no answer", async () => {
  const t = turn(`${FRAME}\n\nlavora 60 marcatore T4-FERMA`);
  const running = demo(t.c);
  setTimeout(() => t.controller.abort(), 300);
  await expect(running).rejects.toThrow();
  expect(t.answer()).toBe("");
});

it("a job's «chiedi» asks the person first, with an Orchestra task's question, then answers", async () => {
  const t = turn(`${FRAME}\n\nchiedi marcatore T4-CHIEDE`);
  await demo(t.c);
  expect(t.asked).toEqual([expect.objectContaining({ title: "AskUserQuestion", questions: [expect.objectContaining({ id: "via", options: ["Dall'inizio", "Dall'ultimo passo"] })] })]);
  expect(t.answer()).toMatch(/^Fatto: T4-CHIEDE\n\nLavoro affidato finito; risposta della persona: Dall'inizio\./);
});

it("leaves Orchestra's words as they were: «orchestra» calls cadrega_orchestra, a started chat's «lavora» works", async () => {
  const orchestra = await serveOrchestraMcp();
  closing.push(() => orchestra.close());
  const started: unknown[] = [];
  orchestra.bind(async (_owner, name, args) => {
    started.push([name, args]);
    return { started: [{ key: (args as { key: string }).key }] };
  });
  const t = turn("orchestra 1 4", { orchestra: orchestra.issue({ conversationId: "chat-a" }).access });
  await demo(t.c);
  expect(started).toEqual([["orchestra_start", expect.objectContaining({ key: "chat-1", prompt: "lavora 4", provider: "demo" })]]);
  expect(t.tools()).toEqual([{ kind: "mcp", server: "cadrega_orchestra", tool: "orchestra_start" }]);
  expect(t.answer()).toMatch(/^Ho avviato 1 chat\./);
  const work = turn("[Task from the chat «X»: …]\nlavora 1");
  await demo(work.c);
  expect(work.answer()).toMatch(/^Lavoro finito in 1 secondi/);
});

it("a job's turn taken up after a restart answers by the job's first words (its session carries the marker)", async () => {
  const first = turn(`${FRAME}\n\nmarcatore T4-RIPRESO`);
  await demo(first.c);
  const session = (first.events as Array<{ type: string; nativeId?: string }>).find((e) => e.type === "session")?.nativeId;
  expect(session).toMatch(/-marcatore-T4-RIPRESO$/);
  const again = turn("Cadrega was restarted while you were working, and your turn was cut off. Go on with the task from where it stopped.", { session: { nativeId: session } as never });
  await demo(again.c);
  expect(again.answer()).toMatch(/^Fatto: T4-RIPRESO\n/);
});

it("«affida <Computer> in «<cartella>» <compito>» names the job's place; without it, none is named", async () => {
  const { mcp, calls } = await served({ job_start: () => ({ refused: "place", why: "Mac mini non offre quella cartella per un lavoro da un altro Computer." }) });
  const placed = turn("affida «Mac mini» in «/Users/x/Library/Application Support/Cadrega 3/bots/b1» scrivi le tue istruzioni qui", { computers: mcp.issue({ conversationId: "chat-a" }).access });
  await demo(placed.c);
  expect(calls.at(-1)!.args).toEqual({ computer: "Mac mini", task: "scrivi le tue istruzioni qui", provider: "demo", project: "/Users/x/Library/Application Support/Cadrega 3/bots/b1" });
  expect(placed.answer()).toContain("rifiutato (place)");
  const plain = turn("affida mini marcatore T4-X", { computers: mcp.issue({ conversationId: "chat-a" }).access });
  await demo(plain.c);
  expect(calls.at(-1)!.args).toEqual({ computer: "mini", task: "marcatore T4-X", provider: "demo" });
});

it("«affida <Computer> con <provider> <modello> [sforzo <valore>] [in «<cartella>»] <compito>» names the selection, and the place after it", async () => {
  const { mcp, calls } = await served({ job_start: () => ({ job: "j1", computer: "Mac mini", phase: "accepted" }) });
  const full = turn("affida «Mac mini» con claude claude-opus-5-5 sforzo high in «/Users/x/progetti/app» ricorda la parola T4-MEMORIA", { computers: mcp.issue({ conversationId: "chat-a" }).access });
  await demo(full.c);
  expect(calls.at(-1)!.args).toEqual({ computer: "Mac mini", task: "ricorda la parola T4-MEMORIA", provider: "claude", model: "claude-opus-5-5", effort: "high", project: "/Users/x/progetti/app" });
  const noEffort = turn("affida mini con claude claude-opus-5-5 marcatore T4-Y", { computers: mcp.issue({ conversationId: "chat-a" }).access });
  await demo(noEffort.c);
  expect(calls.at(-1)!.args).toEqual({ computer: "mini", task: "marcatore T4-Y", provider: "claude", model: "claude-opus-5-5" });
  const empty = turn("affida mini con claude claude-opus-5-5", { computers: mcp.issue({ conversationId: "chat-a" }).access });
  await demo(empty.c);
  expect(empty.answer()).toContain("Manca il compito");
});
