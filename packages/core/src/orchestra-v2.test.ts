import { expect, it } from "vitest";
import { PEER_CATALOG, peerCatalogRequestSchema, type PeerCatalog } from "@cadrega/contracts";
import { OrchestraPlanStore } from "../../persistence/src/orchestra-plan-store";
import { chat, children, held, idle, model, say, setup, until } from "./orchestra.harness";
import { chatOn, computers, jobsOn, MACBOOK, MINI, send, work, type Side } from "./delegations.harness";
import { ANTIGRAVITY_PAGE_BYTES, PAGE_BYTES, resultBytes } from "./orchestra-pages";
import { parseOrchestraCall, type OrchestraToolArgs } from "./orchestra-mcp";
import { budgetWords } from "./orchestra-spent";

const task = (id: string, extra = {}) => ({ id, prompt: "do-" + id, title: id, ...extra });

async function local(response: (text: string) => string = (text) => text) {
  const seen: string[] = [];
  const gates = new Map<string, () => void>();
  const { engine, db, root, orchestra } = await setup(async (c) => {
    if (c.text === "root") return held(c, gates, "root");
    seen.push(c.text);
    if (c.text.includes("do-held")) await held(c, gates, "held");
    say(c, "result", response(c.text));
  });
  const parent = await chat(engine, root);
  const id = parent.id,
    host = engine.orchestra["host"];
  host.answerByRun = async (...args) => db.answerByRun(...args);
  await engine.request({ method: "run.start", conversationId: id, text: "root" });
  await until(() => gates.has("root"));
  const list = (raw: Record<string, unknown>, signal?: AbortSignal) =>
    engine.orchestra.tool(
      { conversationId: id, listVersion: 2 },
      "orchestra_list",
      parseOrchestraCall("orchestra_list", raw).args as OrchestraToolArgs["orchestra_list"],
      signal,
      { raw },
    ) as Promise<{
      page: { remaining: number; next_cursor?: string };
      chats: { key: string; answer?: string; notes_count?: number }[];
    }>;
  return {
    engine,
    id,
    host,
    db,
    list,
    seen,
    gates,
    kids: () => children(engine, id),
    call: (name: Parameters<typeof orchestra.call>[1], args: Record<string, unknown>) =>
      orchestra.call(id, name, args),
  };
}

it("commits just the rendered page, keeps cursors stable as unread shrinks and rechecks abort after lookup", async () => {
  const h = await local(() => "字".repeat(12_000));
  for (const key of ["a", "b", "c"]) await h.call("orchestra_start", { key, ...task(key) });
  await until(() => h.kids().every((c) => c.orchestra?.report));
  const first = await h.list({ answers: true, state: "unread", limit: 1 });
  expect(resultBytes(first)).toBeLessThanOrEqual(PAGE_BYTES);
  expect(first.page.remaining).toBe(3);
  expect(h.kids().some((c) => c.orchestra!.report!.read)).toBe(false);
  await expect(h.list({ cursor: first.page.next_cursor, answers: false })).rejects.toMatchObject({
    code: "cursor_mismatch",
  });
  const second = await h.list({ cursor: first.page.next_cursor });
  expect(second.chats[0]?.key).toBe("a");
  expect(h.kids().filter((c) => c.orchestra!.report!.read)).toHaveLength(1);
  const controller = new AbortController();
  const read = h.host.answerByRun!;
  h.host.answerByRun = async (...args) => {
    controller.abort();
    return read(...args);
  };
  await expect(h.list({ cursor: second.page.next_cursor }, controller.signal)).rejects.toThrow();
  expect(h.kids().filter((c) => c.orchestra!.report!.read)).toHaveLength(1);
  h.host.answerByRun = read;
  const wait = await h.call("orchestra_wait", { until: "all", seconds: 1 });
  expect(resultBytes(wait)).toBeLessThanOrEqual(PAGE_BYTES);
  expect(wait.remaining).toBe(2);
  expect(h.kids().filter((c) => c.orchestra!.report!.read)).toHaveLength(1);
  h.gates.get("root")!();
});

it("infers locally, trims roles and binds a clean checkout after the conversation flush", async () => {
  const h = await local(() => "ok");
  h.host.catalog = async () => ({
    models: [model("codex", "gpt", undefined, [], true), model("claude", "opus", undefined, [], true)].map(
      (m) => ({ ...m, fast: false, effort: "" }),
    ),
    errors: {},
  });
  await expect(h.call("orchestra_start", { key: "x", ...task("x"), workspace: "worktree" })).rejects.toThrow(
    "worktree",
  );
  const calls: string[] = [];
  h.host.prepareWorkspace = async ({ id, cwd }) => {
    calls.push(id);
    return {
      operationId: "op",
      branch: "test",
      baseOid: "a".repeat(40),
      cwd,
      projectCwd: cwd,
      worktree: cwd,
    };
  };
  h.host.bindWorkspace = async (id) => {
    expect(h.db.conversation(id)?.orchestra?.key).toBe("x");
    calls.push(id);
  };
  const input = { key: "x", ...task("x"), model: "opus", role: "🌊".repeat(30), workspace: "worktree" };
  const [result] = await Promise.all([h.call("orchestra_start", input), h.call("orchestra_start", input)]);
  expect(result.started[0]).toMatchObject({ provider: "claude", inferred_provider: "claude" });
  expect(result.warnings[0].code).toBe("role_trimmed");
  expect(h.kids()[0]?.orchestra?.role?.length).toBeLessThanOrEqual(40);
  expect(calls).toEqual([result.started[0].id, result.started[0].id]);
  expect(h.kids()).toHaveLength(1);
  h.gates.get("root")!();
});

it("handles an expired absolute patch atomically, and extends only the current logical turn", async () => {
  const h = await local(() => "ok");
  h.engine.orchestra["pace"] = { ...h.engine.orchestra["pace"], minute: 50 };
  await h.call("orchestra_start", { key: "held", ...task("held") });
  await until(() => h.gates.has("held"));
  await h.call("orchestra_start", { key: "done", ...task("done") });
  await until(() => h.kids().some((c) => c.orchestra?.report));
  const kid = () => h.kids().find((c) => c.orchestra!.key === "held")!.orchestra!;
  await until(() => Date.now() > kid().live!.startedAt + 50);
  await expect(
    h.call("orchestra_set", { of: ["done", "held"], priority: "high", minutes: 1 }),
  ).rejects.toThrow("deadline_in_past");
  expect(h.kids().every((c) => !c.orchestra!.priority)).toBe(true);
  const update = await h.call("orchestra_set", { of: ["held", "held"], add_minutes: 100 });
  expect(update.set).toHaveLength(1);
  const deadline = kid().turnLimit?.deadlineAt;
  expect(deadline).toBeGreaterThan(Date.now());
  await h.call("orchestra_set", { of: ["held"], add_minutes: 2 });
  expect(kid().turnLimit?.deadlineAt).toBe(deadline);
  expect(kid().minutes).toBeUndefined();
  h.gates.get("held")!();
  await until(() => kid().report);
  expect(kid().turnLimit).toBeUndefined();
  h.gates.get("root")!();
});

it("redistributes needs, retains the final tail with History off and delivers a 12203-unit answer whole", async () => {
  const h = await local((text) =>
    text.includes("do-check")
      ? "Q".repeat(12203)
      : text.includes("do-first")
        ? "X".repeat(9491) + "TAIL"
        : "Y".repeat(6528),
  );
  h.host.historyOn = () => false;
  await h.call("orchestra_score", {
    key: "s",
    title: "s",
    tasks: [task("first"), task("second"), task("check", { needs: ["first", "second"] })],
  });
  await until(() => h.engine.orchestra.scoresOf(h.id)[0]?.endedAt, "score ended");
  const downstream = h.seen.find((t) => t.includes("do-check"))!;
  expect(downstream.match(/X/g)?.length).toBe(9468);
  expect(downstream).toContain("TAIL");
  expect(downstream).toContain("Y".repeat(6528));
  expect(downstream).not.toMatch(/cadrega-history|history CLI|show --|search --/);
  const note = await h.engine.orchestra.pendingNote(h.id);
  expect(note.text).toContain("Q".repeat(12203));
  expect(note.text.length).toBeLessThanOrEqual(48000);
  h.gates.get("root")!();
  await idle(h.engine);
});

it("blocks on a missing required handoff and revives dependants after explicit recovery", async () => {
  const h = await local((text) =>
    text.includes("retry now")
      ? 'done\n```cadrega-handoff\n{"v":1,"status":"done","summary":"passed"}\n```'
      : "plain",
  );
  await h.call("orchestra_score", {
    key: "s",
    title: "s",
    tasks: [task("first", { handoff: "required" }), task("second", { needs: ["first"] })],
  });
  const score = () => h.engine.orchestra.scoresOf(h.id)[0]!;
  await until(() => score().endedAt);
  expect(h.seen[0]).toContain("cadrega-handoff");
  expect(score().tasks[1]).toMatchObject({ state: "skipped", skippedFor: "first" });
  await h.call("orchestra_send", { to: "s:first", text: "retry now" });
  await until(() => score().tasks[1]?.state === "started");
  expect(h.kids()[0]?.orchestra?.handoffSummary).toContain("passed");
  h.gates.get("root")!();
});

function wirePlans(a: Side, b: Side) {
  const table = b.engine.peer.table!;
  b.engine.jobs.enablePlans(() => false);
  table.register(PEER_CATALOG, {
    schema: peerCatalogRequestSchema,
    handle: async (): Promise<PeerCatalog> => ({
      you: { name: "MacBook" },
      me: { name: "Mini", wire: 4 },
      verbs: table.served(),
      jobs: { accepted: true, setOn: "" },
      folders: { defaultCwd: null, projects: [] },
      ...(await b.engine.peer.offered!()),
    }),
  });
  wireAsker(a);
}

function wireAsker(a: Side) {
  const o = a.engine.orchestra;
  const d = a.engine.delegations;
  const db = a.db;
  d["host"].planReports = new OrchestraPlanStore(db["db"]);
  d["host"].planAllowed = () => true;
  d["host"].planDelivery = (id, score) =>
    o.isPlanTask(id, score) &&
    (o.planDelivery(id, score) === "each" || !!o.scoresOf(id).find((s) => s.id === score)?.endedAt);
  o["host"].remote = d;
  o["host"].plans = {
    scores: db.planScores.bind(db),
    save: db.planSave.bind(db),
    putIntent: db.planPutIntent.bind(db),
    intents: db.planIntents.bind(db),
    completeIntent: db.planCompleteIntent.bind(db),
    saveReport: db.planSaveReport.bind(db),
    result: db.planResult.bind(db),
    pruneReports: db.planPruneReports.bind(db),
    deleteParent: db.planDeleteParent.bind(db),
  };
  o.readyForRemote();
}

async function pair() {
  const gates = new Map<string, () => void>();
  const net = await computers(
    {
      [MACBOOK]: async (c) => {
        if (c.text === "root") return held(c, gates, "root");
        say(c, "local", c.text.includes("do-base") ? "number 37" : "verified");
      },
      [MINI]: async (c) => {
        if (c.text.includes("hold-me")) await work(c, 5000);
        say(
          c,
          "result",
          c.text.includes("recover-handoff")
            ? 'number 42\n```cadrega-handoff\n{"v":1,"status":"done","summary":"passed"}\n```'
            : "number 42",
        );
      },
    },
    { [MACBOOK]: { [MINI]: "Mini" }, [MINI]: { [MACBOOK]: "MacBook" } },
  );
  const a = net.side(MACBOOK),
    b = net.side(MINI);
  wirePlans(a, b);
  const { id } = await chatOn(a);
  await send(a, id, "root");
  await until(() => gates.has("root"));
  return { net, a, b, id, gates, o: a.engine.orchestra };
}

it("preflights the whole plan and advances local → bound peer → local without publishing private bindings", async () => {
  const { a, b, o, id, gates } = await pair();
  await expect(
    a.orchestra.call(id, "orchestra_score", {
      key: "bad",
      title: "bad",
      tasks: [task("base"), task("remote", { computer: "Mini", minutes: 2 })],
    }),
  ).rejects.toThrow("unsupported_remote_options");
  expect(children(a.engine, id)).toHaveLength(0);
  await a.orchestra.call(id, "orchestra_score", {
    key: "s",
    title: "s",
    tell: "end",
    tasks: [
      task("base"),
      task("remote", { computer: "Mini", needs: ["base"], model: "claude-test" }),
      task("final", { needs: ["remote"] }),
    ],
  });
  await until(() => o.scoresOf(id)[0]?.endedAt, "mixed score");
  expect(a.engine.conversations.get(id)?.scores ?? []).toHaveLength(0);
  expect(JSON.stringify(o.scoresOf(id))).not.toContain(MINI);
  expect(o.scoresShown(id)[0]?.progress).toEqual({ completed: 3, ended: 3 });
  expect(b.seen[0]?.text).toContain("number 37");
  expect(a.seen.find((c) => c.text.includes("do-final"))?.text).toContain("number 42");
  expect(jobsOn(b)).toHaveLength(1);
  const stored = (await a.db.planScores(id))[0]!.score;
  expect(stored.tasks[1]?.remote?.pin).toBe(MINI);
  expect(stored.tasks[2]?.inputs?.[0]).toMatchObject({
    generation: 1,
    seq: 1,
    delegationId: stored.tasks[1]?.remote?.delegationId,
  });
  expect(await a.db.planIntents(id)).toHaveLength(0);
  const pending = await o.pendingNote(id);
  expect(pending.text).toContain("number 42");
  expect(a.engine.delegations.inspect(id)[0]?.deliveredSeq).toBe(0);
  pending.commit();
  expect(a.engine.delegations.inspect(id)[0]?.deliveredSeq).toBe(1);
  gates.get("root")!();
});

it("returns the bound remote identity on direct retries and keeps further sends on that job", async () => {
  const { a, b, id, gates } = await pair();
  const start = () => a.orchestra.call(id, "orchestra_start", { key: "r", ...task("r"), computer: "Mini" });
  const [first, retry] = await Promise.all([start(), start()]);
  const key = first.started[0].job;
  expect(retry.started[0].job).toBe(key);
  await until(() => a.engine.delegations.inspect(id)[0]?.lastSeq === 1);
  await a.orchestra.call(id, "orchestra_send", { to: "r", text: "next" });
  await until(() => a.engine.delegations.inspect(id)[0]?.lastSeq === 2);
  expect(jobsOn(b)).toHaveLength(1);
  expect(children(a.engine, id)).toHaveLength(0);
  await expect(a.orchestra.call(id, "orchestra_set", { of: ["r"], minutes: 1 })).rejects.toThrow(
    "unsupported_remote_options",
  );
  gates.get("root")!();
});

it("limits dispatch to four jobs per peer, releases a FIFO slot on stop and leaves autonomous jobs alone", async () => {
  const { a, b, o, id, gates } = await pair();
  await a.computers.call(id, "job_start", { computer: "Mini", task: "hold-me alone", title: "alone" });
  await a.orchestra.call(id, "orchestra_score", {
    key: "s",
    title: "s",
    tasks: [1, 2, 3, 4, 5].map((i) => task("t" + i, { computer: "Mini", prompt: "hold-me " + i })),
  });
  const own = () => a.engine.delegations.inspect(id);
  await until(() => jobsOn(b).length === 4, "four simultaneous jobs");
  expect(own().map((d) => d.orchestra?.key)).toEqual([undefined, "s:t1", "s:t2", "s:t3"]);
  expect(o.scoresOf(id)[0]?.tasks[3]?.state).toBe("blocked");
  await a.orchestra.call(id, "orchestra_send", { to: "s:t4", text: "extra" });
  await a.orchestra.call(id, "orchestra_stop", { of: ["s:t1"] });
  await until(() => own().some((d) => d.orchestra?.key === "s:t4" && d.start.task.includes("extra")), "FIFO");
  expect(own().some((d) => d.orchestra?.key === "s:t5")).toBe(false);
  await a.orchestra.call(id, "orchestra_stop", { of: ["all"] });
  expect(own()[0]?.stopAskedAt).toBeUndefined();
  expect(own()[0]?.phase).not.toBe("stopped");
  expect(o.scoresOf(id)[0]?.tasks[4]?.state).toBe("skipped");
  await a.computers.call(id, "job_stop", { job: own()[0]!.id });
  gates.get("root")!();
});

it("paginates the model inventory and keeps secondary identifiers available to selection", async () => {
  const h = await local(() => "ok");
  const descriptors = Array.from({ length: 41 }, (_, i) => ({
    ...model("claude", "m" + i, undefined, [], i === 0),
    fast: false,
    effort: "",
    secondary: i === 40,
  }));
  h.host.catalog = async () => ({ models: [descriptors[0]!, ...descriptors], errors: {} });
  const catalog = (args: OrchestraToolArgs["orchestra_catalog"]) =>
    h.engine.orchestra.tool({ conversationId: h.id, listVersion: 2 }, "orchestra_catalog", args) as Promise<{
      providers: { provider: string; models: { model: string }[]; more_count: number }[];
      page: { next_cursor: string };
    }>;
  const overview = await catalog({});
  const claude = overview.providers.find((p) => p.provider === "claude")!;
  expect(claude.models).toHaveLength(8);
  expect(claude.more_count).toBe(33);
  const a = await catalog({ query: "claude" });
  expect(a.providers[0]?.models).toHaveLength(30);
  const b = await catalog({ cursor: a.page.next_cursor });
  expect(b.providers[0]?.models).toHaveLength(11);
  expect(b.providers[0]?.models.at(-1)?.model).toBe("m40");
  const start = await h.call("orchestra_start", { key: "x", ...task("x"), model: "m40" });
  expect(start.started[0].inferred_provider).toBe("claude");
  h.gates.get("root")!();
});

it("returns a question once from wait, cancels competing forwards and refuses stale request ids", async () => {
  const h = await local(() => "ok");
  await h.call("orchestra_start", { key: "held", ...task("held") });
  await until(() => h.gates.has("held"));
  const c = h.kids()[0]!;
  const o = h.engine.orchestra;
  h.host.settings = async () => ({ ...o["limits"], answers: "starter" });
  h.host.approvalOpen = () => true;
  const told: string[] = [];
  h.host.tell = async (_parent, _said, text) => {
    told.push(text);
    return "steered";
  };
  const question = { id: "request-1", questions: [{ id: "q", question: "Which?", options: ["a", "b"] }] };
  o.asked(c, question);
  const answer = await h.call("orchestra_wait", { of: ["held"], seconds: 1 });
  expect(answer.asking[0].request_id).toBe(question.id);
  o.canSteerChanged(h.id);
  expect(told).toEqual([]);
  o.questionClosed(c.id, question.id);
  await expect(
    h.call("orchestra_answer", { to: "held", request_id: question.id, answers: ["a"] }),
  ).rejects.toThrow("closed");
  h.gates.get("held")!();
  h.gates.get("root")!();
});

it("restores settled proofs and keeps acknowledged remote results silent after an asker restart", async () => {
  const { net, a, b, o, id, gates } = await pair();
  await a.orchestra.call(id, "orchestra_score", {
    key: "s",
    title: "s",
    tell: "end",
    tasks: [task("r", { computer: "Mini" })],
  });
  await until(() => o.scoresOf(id)[0]?.endedAt, "ended");
  const pending = await o.pendingNote(id);
  expect(pending.text).toContain("number 42");
  pending.commit();
  await until(() => o["mixed"].get(id)?.get("s")?.score.notifiedVersion, "saved end notice");
  await o["host"].flush();
  gates.get("root")!();
  await idle(a.engine);
  const restarted = await net.restart(MACBOOK);
  wireAsker(restarted);
  const after = restarted.engine.orchestra;
  await until(() => after.scoresShown(id)[0]?.progress?.completed === 1, "verified proof after boot");
  expect((await after.pendingNote(id)).text).toBe("");
  expect(restarted.engine.delegations.inspect(id)).toHaveLength(1);
  expect(jobsOn(b)).toHaveLength(1);
});

it("requires a remote handoff and revives skipped dependants only on a valid new generation", async () => {
  const { a, b, o, id, gates } = await pair();
  await a.orchestra.call(id, "orchestra_score", {
    key: "s",
    title: "s",
    tasks: [task("r", { computer: "Mini", handoff: "required" }), task("final", { needs: ["r"] })],
  });
  const score = () => o.scoresOf(id)[0]!;
  await until(() => score()?.endedAt);
  expect(score().tasks[1]).toMatchObject({ state: "skipped", skippedFor: "r" });
  expect(b.seen[0]?.text).toContain("cadrega-handoff");
  await a.orchestra.call(id, "orchestra_send", { to: "s:r", text: "recover-handoff" });
  await until(() => o.scoresShown(id)[0]?.progress?.completed === 2, "recovery");
  const current = a.engine.delegations.inspect(id)[0]!;
  expect(current.orchestra?.generation).toBe(2);
  await o.onRemoteSettled(id, current.orchestra!, true);
  expect(children(a.engine, id)).toHaveLength(1);
  expect(jobsOn(b)).toHaveLength(1);
  gates.get("root")!();
});

it("shares the wake budget across local and remote answers, retaining both tails", async () => {
  const h = await local(() => "a".repeat(38_000) + "localTail");
  await h.call("orchestra_start", { key: "a", ...task("a") });
  await until(() => h.kids()[0]?.orchestra?.report);
  const told: string[] = [];
  const text = "b".repeat(30_000) + "remoteTail";
  h.engine.orchestra.setOutside({
    out: () => false,
    pending: () => false,
    unread: () => [{ key: "job:1", text, block: "job header\n" + text, from: { id: "job:j", title: "job" } }],
    told: (_id, keys) => told.push(...keys),
  });
  const note = await h.engine.orchestra.pendingNote(h.id);
  expect(note.text.length).toBeLessThanOrEqual(48000);
  expect(note.said.map((s) => s.cut)).toEqual([true, true]);
  expect(note.said[0]?.text).toContain("localTail");
  expect(note.said[1]?.text).toContain("remoteTail");
  expect(told).toEqual([]);
  note.commit();
  expect(told).toEqual(["job:1"]);
  h.gates.get("root")!();
});

it("checks a score worktree before starting siblings and retries a failed binding without another checkout", async () => {
  const h = await local(() => "ok");
  let prepared = 0,
    binds = 0;
  h.host.prepareWorkspace = async ({ cwd }) => {
    prepared++;
    return {
      operationId: "op",
      branch: "test",
      baseOid: "a".repeat(40),
      cwd,
      projectCwd: cwd,
      worktree: cwd,
    };
  };
  h.host.preflightWorkspace = async () => {
    throw new Error("no_commit");
  };
  await expect(
    h.call("orchestra_score", {
      key: "s",
      title: "s",
      tasks: [task("a"), task("b", { workspace: "worktree" })],
    }),
  ).rejects.toThrow("no_commit");
  expect(h.kids()).toHaveLength(0);
  h.host.bindWorkspace = async () => {
    if (!binds++) throw new Error("bind_failed");
  };
  const input = { key: "w", ...task("w"), workspace: "worktree" };
  await expect(h.call("orchestra_start", input)).rejects.toThrow("bind_failed");
  expect(h.seen).toHaveLength(0);
  await h.call("orchestra_start", input);
  await until(() => h.kids()[0]?.orchestra?.report);
  expect(prepared).toBe(1);
  expect(binds).toBe(2);
  expect(h.seen).toHaveLength(1);
  h.gates.get("root")!();
});

it("points to the actual answer item in code points, including leading spaces and astral text", async () => {
  const h = await local(() => "response");
  const raw = "  \n" + "🙂".repeat(9000) + "ZZ";
  h.host.answerByRun = async () => ({
    kind: "assistant",
    itemId: "exact-final",
    text: raw,
    revision: 1,
    rawLength: Array.from(raw).length,
    leadingTrimCodePoints: 3,
  });
  await h.call("orchestra_start", { key: "a", ...task("a") });
  await until(() => h.kids()[0]?.orchestra?.report);
  async function answer() {
    let page = await h.list({ of: ["a"], answers: true });
    let text = page.chats[0]!.answer!;
    while (page.page.next_cursor) {
      page = await h.list({ cursor: page.page.next_cursor });
      text += page.chats[0]!.answer!;
    }
    return text;
  }
  const a = await answer();
  const [head, marker, tail] = a.split("\n");
  const from = Array.from(head!).length + 3;
  const to = Array.from(raw).length - Array.from(tail!).length;
  expect(marker).toContain(`[${from},${to})`);
  expect(marker).toContain(`--chat ${h.kids()[0]!.id} show exact-final --offset ${from}`);
  h.host.historyOn = () => false;
  const off = await answer();
  expect(off).toContain("ZZ");
  expect(off).not.toMatch(/history CLI|cadrega-history|show |search |--offset/);
  h.gates.get("root")!();
});

it("refuses a peer without plan verbs before starting any local or remote task", async () => {
  const { a, b, o, id, gates } = await pair();
  const remote = o["host"].remote!;
  const prepare = remote.prepareTarget.bind(remote);
  remote.prepareTarget = async (...args) => {
    const target = await prepare(...args);
    return { ...target, catalog: { ...target.catalog, verbs: [] } };
  };
  await expect(
    a.orchestra.call(id, "orchestra_score", {
      key: "old",
      title: "s",
      tasks: [task("local"), task("r", { computer: "Mini" })],
    }),
  ).rejects.toThrow("remote_upgrade_required");
  expect(o.scoresOf(id)).toHaveLength(0);
  expect(children(a.engine, id)).toHaveLength(0);
  expect(jobsOn(b)).toHaveLength(0);
  gates.get("root")!();
});

it("caps Antigravity catalog and list pages at 9,216 bytes with page metadata first, keeping 24 KiB for other providers", async () => {
  const h = await local(() => "x".repeat(5_000));
  const providers = ["codex", "claude"] as const;
  const descriptors = providers.flatMap((p) =>
    Array.from({ length: 8 }, (_, i) => ({
      ...model(p, `${p}-model-${i}`, undefined, ["low", "medium", "high"], i === 0),
      label: `${p.toUpperCase()} Model ${i} ${"·".repeat(160)}`,
      fast: false,
      effort: "high",
    })),
  );
  h.host.catalog = async () => ({ models: descriptors, errors: {} });

  const catalogAs = (args: OrchestraToolArgs["orchestra_catalog"]) =>
    h.engine.orchestra.tool({ conversationId: h.id, listVersion: 2 }, "orchestra_catalog", args) as Promise<{
      page?: { matched: number; returned: number; remaining: number; next_cursor?: string };
      providers: { provider: string; models: { model: string }[] }[];
    }>;

  // Codex keeps the full 24 KiB budget so a ~10-12 KB overview fits in one unpaginated page.
  const codexOverview = await catalogAs({});
  expect(resultBytes(codexOverview)).toBeGreaterThan(ANTIGRAVITY_PAGE_BYTES);
  expect(resultBytes(codexOverview)).toBeLessThanOrEqual(PAGE_BYTES);
  expect(codexOverview.page).toBeUndefined();

  // Antigravity caps each page at 9,216 bytes and hoists `page` ahead of `providers`.
  const parent = h.engine.conversations.get(h.id)!;
  parent.provider = "antigravity";
  const agPage1 = await catalogAs({});
  expect(resultBytes(agPage1)).toBeLessThanOrEqual(ANTIGRAVITY_PAGE_BYTES);
  expect(agPage1.page?.next_cursor).toBeTruthy();
  expect(Object.keys(agPage1)[0]).toBe("page");
  const agPage2 = await catalogAs({ cursor: agPage1.page!.next_cursor });
  expect(resultBytes(agPage2)).toBeLessThanOrEqual(ANTIGRAVITY_PAGE_BYTES);
  expect(Object.keys(agPage2)[0]).toBe("page");
  const allModels = [...agPage1.providers, ...agPage2.providers].flatMap((p) => p.models.map((m) => m.model));
  expect(new Set(allModels).size).toBe(16);

  // Antigravity `orchestra_list` also stays within 9,216 bytes with `page` first.
  for (const key of ["a", "b", "c"]) await h.call("orchestra_start", { key, provider: "codex", ...task(key) });
  await until(() => h.kids().every((c) => c.orchestra?.report));
  const listPage = await h.list({ answers: true });
  expect(resultBytes(listPage)).toBeLessThanOrEqual(ANTIGRAVITY_PAGE_BYTES);
  expect(Object.keys(listPage)[0]).toBe("page");
  expect(listPage.page.next_cursor).toBeTruthy();
  h.gates.get("root")!();
});

it("formats budgetWords honestly when models lack pricing while keeping priced-only formatting unchanged", () => {
  expect(budgetWords(5, undefined)).toBe("$5.00: what was used is not known");
  // Priced only (unpriced absent or 0): 100% unchanged format.
  expect(budgetWords(5, { tokens: 0, cost: 0 })).toBe("$5.00: $0.00 used, $5.00 left");
  expect(budgetWords(5, { tokens: 410_000, cost: 4.1 })).toBe("$5.00: $4.10 used, $0.90 left");
  expect(budgetWords(5, { tokens: 410_000, cost: 4.1, unpriced: 0 })).toBe("$5.00: $4.10 used, $0.90 left");
  expect(budgetWords(5, { tokens: 500_000, cost: 5 })).toBe("$5.00: $5.00 used, past it");
  expect(budgetWords(5, { tokens: 620_000, cost: 6.2 })).toBe("$5.00: $6.20 used, past it");
  // Unpriced only (cost === 0, unpriced > 0): never pretends "$0.00 used, $5.00 left".
  expect(budgetWords(5, { tokens: 14_000_000, cost: 0, unpriced: 14_000_000 })).toBe(
    "$5.00: $0.00 priced (+ 14M tokens without a known price)",
  );
  expect(budgetWords(5, { tokens: 32_000, cost: 0, unpriced: 32_000 })).toBe(
    "$5.00: $0.00 priced (+ 32k tokens without a known price)",
  );
  // Mixed branch/tree under budget.
  expect(budgetWords(5, { tokens: 2_500_000, cost: 1.2, unpriced: 2_100_000 })).toBe(
    "$5.00: $1.20 used, $3.80 left (+ 2.1M tokens without a known price)",
  );
  // Mixed branch/tree at or over budget.
  expect(budgetWords(5, { tokens: 7_100_000, cost: 5, unpriced: 2_100_000 })).toBe(
    "$5.00: $5.00 used, past it (+ 2.1M tokens without a known price)",
  );
  expect(budgetWords(5, { tokens: 7_500_000, cost: 5.4, unpriced: 2_100_000 })).toBe(
    "$5.00: $5.40 used, past it (+ 2.1M tokens without a known price)",
  );
});

it("surfaces unpriced tokens in orchestra_list budgets, orchestra_catalog limits and nearBudget notices", async () => {
  const h = await local(() => "ok");
  const spentById = new Map<string, { tokens: number; cost: number; unpriced?: number }>();
  h.host.spent = async (chats) =>
    Object.fromEntries(
      chats.flatMap((c) => {
        const s = spentById.get(c.id);
        return s ? [[c.id, s]] : [];
      }),
    );

  // Set a $5.00 work budget and start one unpriced-only child (with $5.00 branch budget) and one priced child.
  await h.engine.request({ method: "orchestra.budget", conversationId: h.id, budget: 5 });
  await h.call("orchestra_start", { key: "unpriced", ...task("unpriced"), budget: 5 });
  await until(() => h.kids().some((c) => c.orchestra?.key === "unpriced" && c.orchestra?.report));
  const unpricedKid = h.kids().find((c) => c.orchestra!.key === "unpriced")!;
  spentById.set(unpricedKid.id, { tokens: 14_000_000, cost: 0, unpriced: 14_000_000 });
  await h.engine.request({ method: "orchestra.budget", conversationId: h.id, budget: 5 });

  const unpricedList = (await h.list({ view: "full" })) as unknown as {
    budget?: string;
    chats: Array<{ key: string; budget?: string }>;
  };
  expect(unpricedList.chats.find((c) => c.key === "unpriced")?.budget).toBe(
    "$5.00: $0.00 priced (+ 14M tokens without a known price), for its branch",
  );
  expect(unpricedList.budget).toBe(
    "$5.00: $0.00 priced (+ 14M tokens without a known price), for the whole work (the person's)",
  );

  // Add a priced sibling so the tree becomes mixed under budget (near >= 75%).
  await h.call("orchestra_start", { key: "priced", ...task("priced"), budget: 5 });
  await until(() => h.kids().some((c) => c.orchestra?.key === "priced" && c.orchestra?.report));
  const pricedKid = h.kids().find((c) => c.orchestra!.key === "priced")!;
  spentById.set(pricedKid.id, { tokens: 400_000, cost: 4 });
  await h.engine.request({ method: "orchestra.budget", conversationId: h.id, budget: 5 });

  const mixedUnder = (await h.list({})) as unknown as { budget?: string };
  expect(mixedUnder.budget).toBe(
    "$5.00: $4.00 used, $1.00 left (+ 14M tokens without a known price), for the whole work (the person's)",
  );
  const rootConv = h.engine.conversations.get(h.id)!;
  expect((h.engine.orchestra as unknown as { nearBudget(c: typeof rootConv): string }).nearBudget(rootConv)).toBe(
    "This work's chats have used $4.00 of its $5.00 budget: $1.00 left (+ 14M tokens without a known price).",
  );
  const catalogUnder = (await h.engine.orchestra.tool(
    { conversationId: h.id, listVersion: 2 },
    "orchestra_catalog",
    {},
  )) as { limits: { budget?: { spent: number; left: number; tokens: number; unpriced_tokens?: number } } };
  expect(catalogUnder.limits.budget).toMatchObject({
    spent: 4,
    left: 1,
    tokens: 14_400_000,
    unpriced_tokens: 14_000_000,
  });

  // Push mixed tree over budget ($5.40 priced + 14M unpriced).
  spentById.set(pricedKid.id, { tokens: 540_000, cost: 5.4 });
  await h.engine.request({ method: "orchestra.budget", conversationId: h.id, budget: 5 });
  const mixedOver = (await h.list({})) as unknown as { budget?: string };
  expect(mixedOver.budget).toBe(
    "$5.00: $5.40 used, past it (+ 14M tokens without a known price), for the whole work (the person's): no chat starts and no started chat opens a new turn until the person allows more",
  );
  expect((h.engine.orchestra as unknown as { nearBudget(c: typeof rootConv): string }).nearBudget(rootConv)).toBe(
    "This work's chats have used $5.40 (+ 14M tokens without a known price), past its $5.00 budget: no chat starts and no started chat opens a new turn until the person allows more.",
  );

  // Mixed branch budgetFrame (child itself has priced + unpriced tokens near/over its branch budget).
  spentById.set(unpricedKid.id, { tokens: 14_400_000, cost: 4.2, unpriced: 14_000_000 });
  await h.engine.request({ method: "orchestra.budget", conversationId: h.id, budget: 10 });
  expect(h.engine.orchestra.budgetFrame(h.engine.conversations.get(unpricedKid.id)!)).toContain(
    "It has used $4.20 (+ 14M tokens without a known price) of it.",
  );

  h.gates.get("root")!();
  await idle(h.engine);
});
