import { expect, it } from "vitest";
import { PEER_CATALOG, peerCatalogRequestSchema, type PeerCatalog, type PeerJobPlanStateAnswer } from "@cadrega/contracts";
import { OrchestraPlanStore } from "../../persistence/src/orchestra-plan-store";
import { chatOn, computers, jobsOn, MACBOOK, MINI, say, until, work, type Side } from "./delegations.harness";
import { composeRemoteTask, preflightRemoteTask, type BoundRequest } from "./delegations-plan";
import { taskOutcome } from "./orchestra-remote";

function owner(side: Side, legacy = false) {
  const table = side.engine.peer.table!;
  if (!legacy) side.engine.jobs.enablePlans(() => false);
  table.register(PEER_CATALOG, {
    schema: peerCatalogRequestSchema,
    handle: async (): Promise<PeerCatalog> => ({
      you: { name: "MacBook" }, me: { name: "Mac mini", wire: 4 }, verbs: table.served(),
      jobs: { accepted: side.jobsOn.value, setOn: "" }, folders: { defaultCwd: null, projects: [] },
      ...await side.engine.peer.offered!(),
    }),
  });
}

function bridge(side: Side) {
  const d = side.engine.delegations;
  d["host"].planReports = new OrchestraPlanStore(side.db["db"]);
  d["host"].planAllowed = () => true;
  d["host"].planDelivery = () => false;
  return d;
}

async function setup(legacy = false) {
  const net = await computers({
    [MACBOOK]: async c => say(c, "a", "received"),
    [MINI]: async c => {
      if (c.text.includes("wait")) await work(c, 150);
      say(c, "answer", c.text.includes("next") ? "42" : "37 sk-" + "X".repeat(32));
    },
  }, { [MACBOOK]: { [MINI]: "Mini" }, [MINI]: { [MACBOOK]: "MacBook" } });
  const a = net.side(MACBOOK), b = net.side(MINI);
  owner(b, legacy);
  const d = bridge(a), chat = (await chatOn(a)).id;
  return { net, a, b, d, chat };
}

async function request(args: Awaited<ReturnType<typeof setup>>, prompt = "37"): Promise<BoundRequest> {
  const target = await args.d.prepareTarget("miNi", undefined, args.chat);
  return { key: "s:t", score: { id: "s", task: "t" }, target, permissionMode: "ask", prompt };
}

it("preflights the exact peer, rejects old versions, unavailable projects and unsupported fields before writing", async () => {
  const ctx = await setup(true);
  await expect(request(ctx)).rejects.toThrow("remote_upgrade_required");
  ctx.b.engine.jobs.enablePlans(() => false);
  await expect(ctx.d.prepareTarget(MINI, "/tmp", ctx.chat)).rejects.toThrow("place");
  const args = await request(ctx);
  expect(args.target.pin).toBe(MINI);
  const max = 32000 - 256 - 640;
  expect(preflightRemoteTask(args.target, { prompt: "a".repeat(max), model: "claude-test", needs: ["x"] })).toMatchObject({ provider: "claude" });
  expect(() => preflightRemoteTask(args.target, { prompt: "a".repeat(max + 1), needs: ["x"] })).toThrow("maximum=" + max);
  expect(() => preflightRemoteTask(args.target, { prompt: "a".repeat(32000), handoff: "required" })).toThrow("remote_prompt_too_large");
  const forbidden = { ...args, budget: 0, detached: true, account: "mine", context: "fork" };
  expect(() => ctx.d.reserveBound(ctx.chat, forbidden)).toThrow("unsupported_remote_options");
  const edge = { ...args, needs: ["x"], results: [{ key: "x", text: "sk-" + "X".repeat(40000), authorized: false }] };
  expect(() => composeRemoteTask(edge)).toThrow("unauthorized_remote_edge");
  edge.results[0]!.authorized = true;
  expect(composeRemoteTask(edge)).toContain("REDACTED");
  expect(ctx.d.inspect(ctx.chat)).toHaveLength(0);
  ctx.net.wire.drop(MACBOOK, MINI);
  await expect(request(ctx)).rejects.toThrow("unreachable");
});

it("persists one masked proof, holds tell:end, replays a lost start and confirms only a committed prefix", async () => {
  const ctx = await setup();
  const { net, chat, d, b, a } = ctx;
  const args = await request(ctx);
  const ref = d.reserveBound(chat, args);
  expect(d.reserveBound(chat, args)).toEqual(ref);
  const wire = net.asking(MACBOOK), call = wire.call.bind(wire);
  let starts = 0;
  wire.call = async (pin, verb, body) => {
    const reply = await call(pin, verb, body);
    if (verb === "peer.job.plan.start" && ++starts === 1) return { ok: false, refusal: { code: "unknown", words: "lost" } };
    return reply;
  };
  await Promise.all([d.dispatchBound(chat, ref), d.dispatchBound(chat, ref)]);
  const proof = await until(() => d.inspect(chat)[0]?.orchestra?.result, "first proof");
  expect(starts).toBe(1);
  expect(jobsOn(b)).toHaveLength(1);
  expect(d.unread(chat)).toEqual([]);
  const report = await d.result(proof);
  expect(report?.text).toContain("REDACTED");
  expect(taskOutcome({ kind: "remote", ref }, { delegation: d.inspect(chat)[0], report })).toBe("completed");
  expect(d.inspectRemoteViews(chat)[0]).toMatchObject({ key: "s:t", score: "s", lastSeq: 1, deliveredSeq: 0 });
  expect(b.engine.delegations.offered(jobsOn(b)[0]!)).toBe(false);
  await expect(b.engine.delegations.prepareTarget(MACBOOK, undefined, jobsOn(b)[0]!.id)).rejects.toThrow("remote_not_allowed");
  d.told(chat, [ref.delegationId + ":2"]);
  expect(d.inspect(chat)[0]?.deliveredSeq).toBe(0);
  expect(jobsOn(b)[0]?.job?.plan?.ackedThrough).toBe(0);
  d["host"].planDelivery = () => true;
  d.told(chat, d.unread(chat).map(r => r.key));
  await until(() => jobsOn(b)[0]?.job?.plan?.ackedThrough === 1, "prefix ack");
  expect((await d.result(proof))?.text).toBe(report!.text);
  expect(a.db.conversation(chat)?.delegations?.[0]?.deliveredSeq).toBe(1);
  const restarted = bridge(await net.restart(MACBOOK));
  expect((await restarted.result(proof))?.text).toBe(report!.text);
});

it("routes job_send through generation 2 and restores its proof on a refused generation 3", async () => {
  const ctx = await setup();
  const { chat, d, b, a } = ctx;
  const ref = d.reserveBound(chat, await request(ctx, "wait"));
  await d.dispatchBound(chat, ref);
  await until(() => d.inspect(chat)[0]?.jobChatId);
  const states: number[] = [];
  d.onSettled((_parent, binding) => { if (binding.result) states.push(binding.result.generation); });
  await a.computers.call(chat, "job_send", { job: ref.delegationId, text: "next wait" });
  await until(() => d.inspect(chat)[0]?.lastSeq === 1);
  expect(d.inspect(chat)[0]?.orchestra).toMatchObject({ generation: 2 });
  expect(d.inspect(chat)[0]?.orchestra?.result).toBeUndefined();
  const proof = await until(() => d.inspect(chat)[0]?.orchestra?.result, "second proof");
  expect(proof.generation).toBe(2);
  expect((await d.result(proof))?.text).toBe("42");
  expect(states).not.toContain(1);
  expect(jobsOn(b)).toHaveLength(1);
  b.jobsOn.value = false;
  await expect(d.send(chat, ref.delegationId, "third")).rejects.toThrow("send_refused");
  expect(d.inspect(chat)[0]?.orchestra?.result).toEqual(proof);
});

it("freezes an unavailable prefix without treating page position as an ack", async () => {
  const ctx = await setup();
  const { chat, d, net } = ctx;
  const ref = d.reserveBound(chat, await request(ctx));
  const wire = net.asking(MACBOOK), call = wire.call.bind(wire);
  wire.call = async (pin, verb, body) => {
    const reply = await call(pin, verb, body);
    if (reply.ok && verb === "peer.job.plan.state") {
      const state = reply.body as PeerJobPlanStateAnswer;
      if (state.lastSeq) return { ok: true, body: { ...state, firstAvailableSeq: 2, reports: [] } };
    }
    return reply;
  };
  await d.dispatchBound(chat, ref);
  await until(() => d.inspectRemoteViews(chat)[0]?.gap, "gap");
  expect(d.inspect(chat)[0]?.orchestra?.gap).toEqual({ from: 1, to: 1 });
  expect(d.inspect(chat)[0]?.deliveredSeq).toBe(0);
  expect(d.inspect(chat)[0]?.orchestra?.result).toBeUndefined();
});

it("keeps a disconnected Stop pending, including when a result arrives before reconnection", async () => {
  const ctx = await setup();
  const { chat, d, net, b } = ctx;
  const ref = d.reserveBound(chat, await request(ctx, "wait"));
  await d.dispatchBound(chat, ref);
  net.wire.drop(MACBOOK, MINI);
  await d.stopBound(chat, ref);
  expect(d.inspectRemoteViews(chat)[0]?.stopPending).toBe(true);
  await until(() => jobsOn(b)[0]?.job?.plan?.settledGeneration === 1);
  net.wire.restore(MACBOOK, MINI);
  await until(() => d.inspect(chat)[0]?.phase === "stopped");
  await until(() => jobsOn(b)[0]?.job?.plan?.ackedThrough === 1);
  expect(d.inspectRemoteViews(chat)[0]?.stopPending).toBe(false);
  expect(d.unread(chat)).toHaveLength(0);
  expect(taskOutcome({ kind: "remote", ref }, { delegation: d.inspect(chat)[0] })).toBe("failed");
});

it("recovers a lost send reply from state without a second input or a legacy retry", async () => {
  const ctx = await setup();
  const { chat, d, net, b } = ctx;
  const ref = d.reserveBound(chat, await request(ctx));
  await d.dispatchBound(chat, ref);
  await until(() => d.inspect(chat)[0]?.orchestra?.result);
  const wire = net.asking(MACBOOK), call = wire.call.bind(wire);
  const sends: string[] = [];
  wire.call = async (pin, verb, body) => {
    const reply = await call(pin, verb, body);
    if (verb.endsWith(".send")) {
      sends.push(verb);
      return { ok: false, refusal: { code: "unknown", words: "lost reply" } };
    }
    return reply;
  };
  await d.sendBound(chat, ref, "next");
  await until(() => d.inspect(chat)[0]?.orchestra?.result?.generation === 2 && !d.inspect(chat)[0]?.sends?.length);
  expect(sends).toEqual(["peer.job.plan.send"]);
  expect(jobsOn(b)[0]?.job?.plan?.inputs).toHaveLength(2);
  expect(d.inspect(chat)[0]?.deliveredSeq).toBe(0);
  d["host"].planDelivery = () => true;
  d.told(chat, [ref.delegationId + ":2"]);
  expect(d.inspect(chat)[0]?.deliveredSeq).toBe(0);
  d.told(chat, d.unread(chat).map(r => r.key));
  await until(() => jobsOn(b)[0]?.job?.plan?.ackedThrough === 2);
});

it("does not dial a reserved task after pause or redirect a disappeared pin to a namesake", async () => {
  const ctx = await setup();
  const { chat, d, b } = ctx;
  const ref = d.reserveBound(chat, await request(ctx));
  await d.dispatchBound(chat, ref, () => false);
  expect(jobsOn(b)).toHaveLength(0);
  d["host"].computers = async () => [{ pin: "X".repeat(43), name: "Mini" }];
  await d.dispatchBound(chat, ref);
  expect(d.inspect(chat)[0]?.phase).toBe("failed");
  expect(jobsOn(b)).toHaveLength(0);
});
