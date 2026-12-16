import { appendFile, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { setTimeout } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { hold, removeHeld, type Held } from "../../shared/src/held";
import { CodexNormalizer } from "./codex-normalizer";
import { ClaudeNormalizer } from "./claude-normalizer";
import { accountRefusal, ProviderFailure, type NeedEvidence } from "./failure";
import { TurnEmitter, type Adapter } from "./types";
import { COMPUTERS_SERVER } from "./computers-tools";
import { TURN_PLAN_TOOL, TURN_SERVER } from "@cadrega/contracts";
// Explicit diagnostic provider: never represented as a model response.
/**
 * A provider's refusal of an account, staged: what its answer carries in structure (code,
 * status), and its words, which quote an e-mail, a key's fragment and a URL with a token as a
 * provider's words can. Only the structure decides the need (failure.ts `accountRefusal`).
 */
export const DEMO_REFUSALS: Record<string, { message: string; evidence: NeedEvidence }> = {
  "accesso scaduto": {
    message: "OAuth token has expired for diag.person@example.com. Please run /login (session sk-ant-oat01-DIAGfragment).",
    evidence: { code: "token_expired", status: 401, credential: "login" },
  },
  "chiave non valida": {
    message: "401 Unauthorized: invalid API key sk-ant-api03-DIAGkeyfragment9 for diag.person@example.com.",
    evidence: { code: "invalid_api_key", status: 401, credential: "key" },
  },
  "pagamento rifiutato": {
    message: "402 Payment Required: no active subscription for diag.person@example.com, see https://pay.example.com/fix?token=DIAGtoken42.",
    evidence: { status: 402, credential: "login" },
  },
};

export const demo: Adapter = async (c) => {
  const emit = new TurnEmitter(c);
  emit.session(c.session?.nativeId ?? jobSessionId(c) ?? `demo-${c.conversationId}`);
  // A turn's own checkpoint, as the real providers give: a demo chat can be forked
  // (forkNative gives the fork a session of its own), so the smokes fork chats.
  emit.nativeTurn({ turnId: c.turnId }, { kind: "demo-turn", id: c.turnId });
  if (c.modes?.includes("goal") && !c.modes.includes("plan")) {
    await setTimeout(4000, undefined, { signal: c.signal });
    emit.start("demo-goal", "assistant", "Demo", c.goalObjective?.() ?? c.text, {}, { responsePhase: "final" });
    emit.complete("demo-goal");
    emit.seal("completed");
    return;
  }
  if (c.text === "/compact") {
    emit.start("demo-compact", "tool", "Diagnostic context compaction", "", {}, { activity: { kind: "compaction" } });
    emit.complete("demo-compact");
    emit.seal("completed");
    return;
  }
  // Like Claude's queue: a steer waits for the next step (six seconds here),
  // can be taken back meanwhile, or read at once.
  const held = new Map<string, ReturnType<typeof globalThis.setTimeout>>();
  const read = (id: string, text: string) => {
    clearTimeout(held.get(id));
    held.delete(id);
    c.inputState?.(id, "seen", Date.now());
    emit.start(`steer:${id}`, "notice", "Diagnostic steer", `Read: ${text}`);
    emit.complete(`steer:${id}`);
  };
  const texts = new Map<string, string>();
  /** Set while the parent is paused on its agents: a message wakes it at once. */
  let wake: ((id: string, text: string) => void) | undefined;
  const unregisterSteer = c.registerSteer?.(async (input) => {
    if (wake) {
      wake(input.id, input.text);
      return { delivery: "input_channel" };
    }
    texts.set(input.id, input.text);
    held.set(input.id, globalThis.setTimeout(() => read(input.id, input.text), 6000));
    return { delivery: "input_channel", awaiting: true };
  });
  const unregisterInput = c.registerInputControl?.({
    withdraw: async (id) => {
      if (!held.has(id)) return false;
      clearTimeout(held.get(id));
      held.delete(id);
      c.inputState?.(id, "withdrawn", Date.now());
      return true;
    },
    now: async (id) => {
      if (!held.has(id)) return false;
      read(id, texts.get(id) ?? "");
      return true;
    },
  });
  try {
    if (process.env.CADREGA_REPLAY && c.text.toLowerCase().includes("replay")) {
      await replay(c, process.env.CADREGA_REPLAY, Number(/replay\s+(\d+)/i.exec(c.text)?.[1] ?? 1));
      return;
    }
    if (await computers(c, emit)) return;
    if (await routineDemo(c, emit)) return;
    if (await planDemo(c, emit)) return;
    if (await orchestra(c, emit)) return;
    // Delivery 4: «leggi allegate» reads every chat attached to this message, «leggi allegate cerca
    // PAROLE» searches them, «leggi chat TOKEN» reads one named chat (attached or not: what the CLI
    // answers is the proof), each with the history CLI's own request.
    if (/^leggi (allegat[ae]|chat)\b/i.test(c.text.trim())) {
      await attachedRead(c, emit);
      return;
    }
    // «accesso scaduto», «chiave non valida», «pagamento rifiutato»: the turn fails as a provider's
    // structured refusal of the account does, classified at this border as every adapter does its
    // own (failure.ts `accountRefusal`). Only the account's need leaves the failure (docs/notch.md).
    const refusal = /\b(accesso scaduto|chiave non valida|pagamento rifiutato)\b/i.exec(c.text)?.[1]?.toLowerCase();
    if (refusal) throw new ProviderFailure(accountRefusal(DEMO_REFUSALS[refusal]!.message, DEMO_REFUSALS[refusal]!.evidence)!);
    if (c.text.toLowerCase().includes("stress")) {
      await stress(c, emit);
      return;
    }
    if (c.canvas && /\bfocus thief\b/i.test(c.text)) {
      await focusThief(c, emit);
      return;
    }
    if (c.canvas && /\bwidget\b/i.test(c.text)) {
      await streamedWidget(c, emit);
      return;
    }
    if (c.canvas && /\b(visuals|visivi)\b/i.test(c.text)) {
      await visuals(c, emit);
      return;
    }
    if (/\b(images|immagini)\b/i.test(c.text)) {
      await images(c, emit);
      return;
    }
    if (/\bagents\b/i.test(c.text)) {
      await agents(c, emit);
      return;
    }
    // "attesa 60 3": a parent paused on three agents and its background work.
    if (/\battesa\b/i.test(c.text)) {
      await paused(c, emit, (fn) => (wake = fn));
      return;
    }
    // "silenzio 90 10": an open turn that says nothing, then speaks again, then ends.
    if (/^silenzio\b/i.test(c.text.trim())) {
      await hush(c, emit);
      return;
    }
    if (c.text.toLowerCase().includes("question")) {
      await question(c, emit);
      return;
    }
    if (c.bots && (/^\[Messaggio (dal Bot «|della persona nel gruppo)/.test(c.text) || /\b(saluta|gruppo)\b/i.test(c.text))) {
      await greet(c, emit);
      return;
    }
    if (c.bots && (/\b(like|reagisci)\b|rispondimi a «|^\[La persona risponde a/i.test(c.text))) {
      await chat(c, emit);
      return;
    }
    if (c.pullRequests && /\b(collega|scollega|link|unlink) (la )?pr\b/i.test(c.text)) {
      await pullRequest(c, emit);
      return;
    }
    if (c.browser && /^browser\b/i.test(c.text.trim())) {
      await browser(c, emit);
      return;
    }
    // "silent" rehearses a provider that thinks without exposing the content.
    const silent = c.text.toLowerCase().includes("silent");
    emit.start(
      "thought",
      "reasoning",
      "Diagnostic stream",
      silent
        ? ""
        : "Running a deterministic transport check. No model is connected.",
    );
    if (silent) await setTimeout(1500, undefined, { signal: c.signal });
    emit.complete("thought");
    emit.start(
      "tool",
      "tool",
      "stream-check · simulated command",
      "diagnostic --stream --steps 80\n",
    );
    if (c.text.toLowerCase().includes("approval")) {
      const decision = await c.approve({
        title: "Diagnostic approval",
        // "approval long" rehearses a command far taller than the card.
        detail: c.text.toLowerCase().includes("long")
          ? Array.from(
              { length: 60 },
              (_, i) =>
                `diagnostic --stream --step ${i + 1} --label "simulated, nothing runs" \\`,
            ).join("\n")
          : "Allow the simulated streaming check? No command will run.",
      });
      c.signal.throwIfAborted();
      if (!decision.allow) {
        emit.delta("tool", "Declined by user.");
        emit.complete("tool", true);
        return;
      }
    }
    for (let i = 1; i <= 80; i++) {
      await setTimeout(45, undefined, { signal: c.signal });
      emit.delta(
        "tool",
        `[${String(i).padStart(2, "0")}/80] streaming output · ${i * 128} bytes processed\n`,
      );
    }
    emit.complete("tool");
    emit.start("answer", "assistant", "Diagnostic result");
    for (const part of "Streaming completed. This is the **diagnostic provider**: tool events, cancellation and persistence use the real Cadrega runtime, with simulated provider output. Select Codex or Claude for a real conversation.".match(
      /.{1,8}/gs,
    )!) {
      await setTimeout(30, undefined, { signal: c.signal });
      emit.delta("answer", part);
    }
    emit.complete("answer");
  } finally {
    await emit.flushMedia();
    unregisterSteer?.();
    unregisterInput?.();
    for (const timer of held.values()) clearTimeout(timer);
    await recordUse(c).catch(() => {});
  }
};
// "agents" rehearses a turn that delegates: three subagents start a moment apart
// and finish in another order, as in the 02.25 recording. "agents 20" keeps them
// at work about twenty seconds.
/**
 * The parent has answered and waits: agents, a shell, a monitor. The shell says
 * nothing while it runs, as a real one does. A message wakes the parent, which
 * answers and goes back to waiting; when everything has reported, it closes.
 */
async function paused(
  c: Parameters<Adapter>[0],
  emit: TurnEmitter,
  onWake: (wake: ((id: string, text: string) => void) | undefined) => void,
) {
  const [, seconds, count] = /attesa\s*(\d+)?\s*(\d+)?/i.exec(c.text) ?? [];
  const hold = Math.min(Number(seconds ?? 60), 900) * 1000,
    agents = Math.min(Number(count ?? 3), 30);
  const started = (key: string, title: string, activity: object) =>
    emit.start(key, "tool", title, "", {}, { activity: activity as never });
  const names = ["Fonti e file in chat", "Impostazioni alla qualità operativa", "Editor del PDF più pulito"];
  for (let i = 0; i < agents; i++)
    started(`agent:${i}`, names[i] ?? `Agente ${i + 1}`, { kind: "agent", agentStatus: "running", tokens: 12_400 * (i + 1) });
  if (!/\bsolo agenti\b/i.test(c.text)) {
    started("shell", "Repeat the long timeline check on old and new builds", {
      kind: "command",
      background: true,
      command: "pnpm check:long-timeline",
      taskId: "b44altmd0",
      taskType: "local_bash",
    });
    started("monitor", "Wait for detail measures and summarise them", {
      kind: "command",
      background: true,
      command: "until grep -q DONE m2.log; do sleep 5; done",
      taskId: "m44altmd0",
      taskType: "monitor_ws",
    });
  }
  emit.start("answer", "assistant", "Diagnostic result", "Started. No model is connected.");
  emit.complete("answer");
  emit.phase("waiting_for_agents");
  let replies = 0;
  onWake((id, text) => {
    c.inputState?.(id, "seen", Date.now());
    emit.phase("working");
    globalThis.setTimeout(() => {
      emit.start(`reply:${++replies}`, "assistant", "Diagnostic result", `Read while waiting: ${text}`);
      emit.complete(`reply:${replies}`);
      emit.phase("waiting_for_agents");
    }, 1200);
  });
  await setTimeout(hold, undefined, { signal: c.signal });
  onWake(undefined);
  for (let i = 0; i < agents; i++) {
    emit.update(`agent:${i}`, { activity: { kind: "agent", agentStatus: "completed", resolution: "provider" } });
    emit.complete(`agent:${i}`);
  }
  if (!/\bsolo agenti\b/i.test(c.text)) {
    emit.complete("shell");
    emit.complete("monitor");
  }
  emit.phase("working");
  emit.start("final", "assistant", "Diagnostic result", "Everything reported. No model is connected.");
  emit.complete("final");
}
/**
 * "silenzio <quiet> <talk>" (defaults 90 and 10, at most 900 and 120 seconds): the turn answers,
 * starts a background command of its own (running, the turn waiting for it) and emits NOTHING
 * for <quiet> seconds, as the owner's chat that stood «in corso» for hours did; then the command
 * prints a line every 250 ms for <talk> seconds, the turn still open; then it completes, a final
 * answer, and the turn ends. What the core says of it (packages/core/src/silence.ts): silent from
 * 30 s after the start until the first line, at work again while the lines come, ended after.
 * For the shell's rest measure (scripts/shell/riposo-check.mjs). Its waits are the global
 * timer's, so a test's fake clock moves them.
 */
async function hush(c: Parameters<Adapter>[0], emit: TurnEmitter) {
  const [, quiet, talk] = /^silenzio\s*(\d+)?\s*(\d+)?/i.exec(c.text.trim()) ?? [];
  const silentMs = Math.min(Number(quiet ?? 90), 900) * 1000,
    talkMs = Math.min(Number(talk ?? 10), 120) * 1000;
  const pause = (ms: number) =>
    new Promise<void>((resolve, reject) => {
      if (c.signal.aborted) return reject(c.signal.reason);
      const timer = globalThis.setTimeout(() => {
        c.signal.removeEventListener("abort", stop);
        resolve();
      }, ms);
      const stop = () => {
        clearTimeout(timer);
        reject(c.signal.reason);
      };
      c.signal.addEventListener("abort", stop, { once: true });
    });
  emit.start("answer", "assistant", "Diagnostic result", "Started a quiet background command. No model is connected.");
  emit.complete("answer");
  emit.start("shell", "tool", "A background command that says nothing for a while", "", {}, {
    activity: { kind: "command", background: true, command: `sleep ${silentMs / 1000}; seq ${talkMs / 250}`, taskId: "silenzio0", taskType: "local_bash" },
  });
  emit.phase("waiting_for_agents");
  await pause(silentMs);
  for (let i = 1; i <= talkMs / 250; i++) {
    emit.delta("shell", `${i}\n`);
    await pause(250);
  }
  emit.complete("shell");
  emit.phase("working");
  emit.start("final", "assistant", "Diagnostic result", "The command finished. No model is connected.");
  emit.complete("final");
}
async function agents(c: Parameters<Adapter>[0], emit: TurnEmitter) {
  const names = ["Agente uno", "Agente due", "Agente tre"],
    hold = Math.min(Number(/agents\s+(\d+)/i.exec(c.text)?.[1] ?? 6), 600) * 1000;
  for (const [i, name] of names.entries()) {
    emit.start(`agent:${i}`, "tool", name, "", {}, { activity: { kind: "agent", agentStatus: "running" } });
    await setTimeout(600, undefined, { signal: c.signal });
  }
  for (const i of [1, 2, 0]) {
    await setTimeout(hold / 3, undefined, { signal: c.signal });
    emit.update(`agent:${i}`, { activity: { kind: "agent", agentStatus: "completed", resolution: "provider" } });
    emit.complete(`agent:${i}`);
  }
  emit.start("answer", "assistant", "Diagnostic result", "Three simulated subagents finished. No model is connected.");
  emit.complete("answer");
}
// "question" rehearses a Bot that talks in short texts and then asks: the
// interactive card, its answer and the trace it leaves. "question 2" asks twice.
async function question(c: Parameters<Adapter>[0], emit: TurnEmitter) {
  const say = async (id: string, text: string) => {
    emit.start(id, "assistant", "Diagnostic message", "", {}, { responsePhase: "commentary" });
    for (const part of text.match(/.{1,6}/gs)!) {
      await setTimeout(24, undefined, { signal: c.signal });
      emit.delta(id, part);
    }
    emit.complete(id);
  };
  await say("intro", "Ok — nuova domanda.");
  const single = !/question\s+2/i.test(c.text);
  const decision = await c.approve({
    title: "AskUserQuestion",
    detail: "Diagnostic question: nothing runs.",
    questions: [
      {
        id: "style",
        question: "Come preferisci che lavori?",
        options: ["Proattivo, ma chiedi prima", "Fai e dimmi dopo", "Aspetta le mie istruzioni"],
        descriptions: {
          "Proattivo, ma chiedi prima": "Mi aggiorno e chiedo prima delle cose importanti",
          "Fai e dimmi dopo": "Fai e dimmi dopo cosa hai fatto",
          "Aspetta le mie istruzioni": "Aspetta che ti dica io cosa fare",
        },
      },
      ...(single
        ? []
        : [
            {
              id: "focus",
              question: "Su cosa partiamo?",
              options: ["Inbox", "Post", "Rete"],
              multiSelect: true,
            },
          ]),
    ],
  });
  c.signal.throwIfAborted();
  const chosen = Object.values(decision.answers ?? {}).flat().filter(Boolean);
  await say("ack", chosen.length ? `Chiaro — ${chosen.join(", ")}.` : "Nessun problema, vado avanti.");
  emit.start("answer", "assistant", "Diagnostic result", "", {}, { responsePhase: "final" });
  emit.delta("answer", "Fine della prova: la domanda resta nella chat come traccia.");
  emit.complete("answer");
}
/**
 * "collega la PR <url>" / "scollega la PR <url>": the real
 * cadrega_pull_requests MCP server, called as an agent calls it after gh pr
 * create; then the chat's list, as the tool reports it.
 */
async function pullRequest(c: Parameters<Adapter>[0], emit: TurnEmitter) {
  const client = new Client({ name: "cadrega-demo", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(c.pullRequests!.url), {
      requestInit: { headers: { Authorization: `Bearer ${c.pullRequests!.token}` } },
    }),
  );
  try {
    const url = /https?:\/\/\S+/.exec(c.text)?.[0] ?? "";
    const name = /\b(scollega|unlink)\b/i.test(c.text) ? "unlink_pull_request" : "link_pull_request";
    for (const [key, tool, args] of [
      ["pr-call", name, { url }],
      ["pr-list", "list_pull_requests", {}],
    ] as const) {
      emit.start(key, "tool", `cadrega_pull_requests.${tool}`, "");
      const result = await client.callTool({ name: tool, arguments: args });
      const text = (result.content as { type: string; text: string }[])[0]?.text ?? "";
      emit.delta(key, text);
      emit.complete(key, !!result.isError);
    }
    emit.start("answer", "assistant", "Diagnostic result", "", {}, { responsePhase: "final" });
    emit.delta("answer", name === "link_pull_request" ? `Ho collegato ${url} a questa chat.` : `Ho scollegato ${url} da questa chat.`);
    emit.complete("answer");
  } finally {
    await client.close().catch(() => {});
  }
}
/**
 * "browser 20 [url]": the real cadrega_browser MCP server, as an agent calls it, once a
 * second for twenty seconds (opening `url` first): each call's outcome and time, at the
 * address the turn was given. scripts/shell/resilience-check.mjs restarts the shell's helper
 * meanwhile, and reads that the address kept answering.
 */
async function browser(c: Parameters<Adapter>[0], emit: TurnEmitter) {
  const [, seconds, url] = /^browser\s*(\d+)?\s*(\S+)?/i.exec(c.text.trim()) ?? [];
  const calls = Math.min(Number(seconds ?? 20), 600);
  const client = new Client({ name: "cadrega-demo", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(c.browser!.url), {
      requestInit: { headers: { Authorization: `Bearer ${c.browser!.token}` } },
    }),
  );
  let failed = 0;
  try {
    emit.start("browser", "tool", "cadrega_browser.browser · diagnostic", `browser at ${new URL(c.browser!.url).host}\n`);
    const call = async (n: number, args: Record<string, unknown>) => {
      const started = Date.now();
      let line: string;
      try {
        const result = await client.callTool({ name: "browser", arguments: args }, undefined, { signal: c.signal, timeout: 60000 });
        const text = (result.content as { type: string; text?: string }[]).find((p) => p.type === "text")?.text ?? "";
        if (result.isError) failed++;
        const tabs = !result.isError && args.action === "tabs" ? ` ${(JSON.parse(text) as unknown[]).length} tabs` : "";
        line = result.isError ? `error ${text.slice(0, 300)}` : `ok${tabs}`;
      } catch (error) {
        c.signal.throwIfAborted();
        failed++;
        line = `failed ${String((error as Error)?.message ?? error).slice(0, 300)}`;
      }
      emit.delta("browser", `[${String(n).padStart(2, "0")}] ${args.action} ${line} (${Date.now() - started} ms)\n`);
    };
    if (url) await call(0, { action: "open", url });
    for (let i = 1; i <= calls; i++) {
      await call(i, { action: "tabs" });
      await setTimeout(1000, undefined, { signal: c.signal });
    }
    emit.complete("browser", failed > 0);
    const total = calls + (url ? 1 : 0);
    emit.start("answer", "assistant", "Diagnostic result", `${total - failed} of ${total} browser calls answered. No model is connected.`);
    emit.complete("answer");
  } finally {
    await client.close().catch(() => {});
  }
}
/**
 * "pagine <seconds> <pages>": a chat that drives browser pages through the real
 * cadrega_browser MCP server, with no model and no network: it opens blank pages and
 * rewrites each four times a second (a step counter on a colour of the chat's own), so
 * every page keeps asking the picture-in-picture for pictures.
 */
async function drive(c: Parameters<Adapter>[0], emit: TurnEmitter, seconds: number, pages: number) {
  const client = new Client({ name: "cadrega-demo", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(c.browser!.url), {
      requestInit: { headers: { Authorization: `Bearer ${c.browser!.token}` } },
    }),
  );
  const call = async (args: Record<string, unknown>) => {
    const result = await client.callTool({ name: "browser", arguments: args }, undefined, { signal: c.signal, timeout: 60000 });
    const text = (result.content as { type: string; text?: string }[]).find((p) => p.type === "text")?.text ?? "";
    if (result.isError) throw new Error(text.slice(0, 300));
    return text;
  };
  const hue = [...c.conversationId].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 360, 0);
  try {
    emit.start("browser", "tool", "cadrega_browser.browser · diagnostic", "");
    const tabs: string[] = [];
    for (let i = 0; i < pages; i++) {
      const opened = JSON.parse(await call({ action: "open", newTab: true })) as { tab: { id: string } };
      tabs.push(opened.tab.id);
    }
    emit.delta("browser", `${tabs.length} pagine aperte\n`);
    const end = Date.now() + seconds * 1000;
    let step = 0;
    while (Date.now() < end) {
      step++;
      await Promise.all(
        tabs.map((tabId, i) =>
          call({
            action: "evaluate",
            tabId,
            expression: `document.title=${JSON.stringify(`Pagina ${i + 1} · ${c.conversationId.slice(0, 4)}`)};document.body.style.cssText="margin:0;display:grid;place-items:center;height:100vh;background:hsl(${(hue + i * 40) % 360} 70% 88%);font:700 72px system-ui";document.body.textContent=${JSON.stringify(`${i + 1}`)}+" · passo ${step}";`,
          }),
        ),
      );
      await setTimeout(250, undefined, { signal: c.signal });
    }
    emit.delta("browser", `${step} passi\n`);
    emit.complete("browser");
    emit.start("answer", "assistant", "Diagnostic result", `Ho guidato ${tabs.length} pagine per ${seconds} secondi. No model is connected.`);
    emit.complete("answer");
  } finally {
    await client.close().catch(() => {});
  }
}
/**
 * "cursore <seconds> <pages>": a chat whose agent moves its pointer over browser pages through
 * the real cadrega_browser MCP server, with no model and no network (docs/browser.md, «Cursore
 * dell'agente e takeover»). It opens the pages (a grid of twelve buttons each, a colour of the
 * chat's own), then hovers a button about once a second: on the last page for the first half
 * of the time, on the first page for the second half (with one page, always that one). A
 * button the pointer reaches writes the moment into the page's title (`t=<ms>`), so a picture
 * of the page says how old it is. Then it runs another tool for three seconds before it
 * answers: the agent is no longer browsing, while its turn goes on.
 */
async function pointer(c: Parameters<Adapter>[0], emit: TurnEmitter, seconds: number, pages: number) {
  const client = new Client({ name: "cadrega-demo", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(c.browser!.url), {
      requestInit: { headers: { Authorization: `Bearer ${c.browser!.token}` } },
    }),
  );
  const call = async (args: Record<string, unknown>) => {
    const result = await client.callTool({ name: "browser", arguments: args }, undefined, { signal: c.signal, timeout: 60000 });
    const text = (result.content as { type: string; text?: string }[]).find((p) => p.type === "text")?.text ?? "";
    if (result.isError) throw new Error(text.slice(0, 300));
    return text;
  };
  const hue = [...c.conversationId].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 360, 0);
  try {
    emit.start("browser", "tool", "cadrega_browser.browser · diagnostic", "");
    const tabs: string[] = [];
    for (let i = 0; i < pages; i++) {
      const opened = JSON.parse(await call({ action: "open", newTab: true })) as { tab: { id: string } };
      tabs.push(opened.tab.id);
      const name = `Pagina ${i + 1}`;
      await call({
        action: "evaluate",
        tabId: opened.tab.id,
        expression: `document.title=${JSON.stringify(name)};document.body.style.cssText="margin:0;height:100vh;display:grid;grid-template-columns:repeat(4,1fr);gap:18px;padding:28px;box-sizing:border-box;background:hsl(${(hue + i * 120) % 360} 60% 90%);font:600 26px system-ui;color:#333";document.body.innerHTML="";for(let n=1;n<=12;n++){const b=document.createElement("button");b.id="b"+n;b.textContent=${JSON.stringify(name)}+" · "+n;b.style.cssText="border:0;border-radius:14px;background:#fff;font:inherit;color:#333";b.onmouseenter=()=>{for(const o of document.querySelectorAll("button"))o.style.background="#fff";b.style.background="hsl(${(hue + i * 120) % 360} 70% 70%)";document.title=${JSON.stringify(name)}+" · "+n+" t="+Date.now()};document.body.append(b)}`,
      });
    }
    emit.delta("browser", `${tabs.length} pagine aperte\n`);
    const begun = Date.now(),
      end = begun + seconds * 1000;
    let step = 0;
    while (Date.now() < end) {
      const tabId = Date.now() - begun < (seconds * 1000) / 2 ? tabs[tabs.length - 1]! : tabs[0]!;
      // Around the grid, far and near: long flights and short ones.
      const button = [1, 12, 6, 3, 10, 8, 2, 11, 5, 9, 4, 7][step++ % 12];
      await call({ action: "hover", tabId, locator: { css: `#b${button}` } });
      await setTimeout(1000, undefined, { signal: c.signal });
    }
    emit.delta("browser", `${step} passi\n`);
    emit.complete("browser");
    emit.start("cmd", "tool", "Run the checks", "", {}, { activity: { kind: "command", command: "pnpm check" } });
    await setTimeout(3000, undefined, { signal: c.signal });
    emit.complete("cmd");
    emit.start("answer", "assistant", "Diagnostic result", `Ho mosso il puntatore su ${tabs.length} pagine per ${seconds} secondi. No model is connected.`);
    emit.complete("answer");
  } finally {
    await client.close().catch(() => {});
  }
}
/**
 * What a diagnostic turn "used", recorded where the app's usage records read it
 * (docs/orchestra.md, "Priorità, consumi e budget"): "spesa 0.40" in a turn's
 * words makes it cost forty cents (a hundred thousand tokens a dollar), "token
 * 30000" sets its tokens, and tokens without "spesa" have no known price. The
 * record is the line Grok writes when a turn completes, in a folder the core
 * gives (`demoUsage`) only while usage is on; "orchestra" passes the words on
 * to the chats it starts, and "budget 1.50" gives each of them that budget.
 */
let usageDir: string | undefined;
export const demoUsage = (dir: string | undefined) => void (usageDir = dir);
const useWords = (text: string) =>
  [/\bspesa\s+\d+(?:[.,]\d+)?/i.exec(text)?.[0], /\btoken\s+\d+/i.exec(text)?.[0]].filter(Boolean).map((w) => ` ${w}`).join("");
async function recordUse(c: Parameters<Adapter>[0]) {
  const text = c.text.replace(ORCHESTRA_TASK, "").replace(JOB_TASK, "");
  const spend = /\bspesa\s+(\d+(?:[.,]\d+)?)/i.exec(text);
  const count = /\btoken\s+(\d+)/i.exec(text);
  if (!usageDir || (!spend && !count)) return;
  const cost = Number(spend?.[1]?.replace(",", ".") ?? 0);
  const tokens = Number(count?.[1] ?? Math.round(cost * 100_000));
  const session = c.session?.nativeId ?? `demo-${c.conversationId}`;
  const input = Math.round(tokens * 0.8);
  const used = { inputTokens: input, outputTokens: tokens - input, ...(cost ? { costUsdTicks: Math.round(cost * 1e10) } : {}) };
  const dir = join(usageDir, encodeURIComponent(c.cwd), session);
  await mkdir(dir, { recursive: true });
  const line = { jsonrpc: "2.0", method: "session/update", params: { sessionId: session, update: { sessionUpdate: "turn_completed", prompt_id: c.turnId, usage: { ...used, modelUsage: { demo: used } } }, _meta: { agentTimestampMs: Date.now() } } };
  await appendFile(join(dir, "updates.jsonl"), `${JSON.stringify(line)}\n`);
}
/** The frame Cadrega puts above a task one chat's agent gives another (docs/orchestra.md). */
const ORCHESTRA_TASK = /^\[Task from the chat[\s\S]*?\]\n/;
/** The line Cadrega puts above a job's words on the Computer that runs it (core/src/jobs.ts `firstLine`). */
const JOB_TASK = /^\[Lavoro affidato da «[^\n]*\]\n+/;
/** A job's native session carries its marker, so its turn taken up after a restart can say it. */
const JOB_SESSION_MARKER = /-marcatore-([A-Za-z0-9_-]{1,64})$/;
function jobSessionId(c: Parameters<Adapter>[0]) {
  if (!JOB_TASK.test(c.text)) return undefined;
  const marker = /\bmarcatore\s+([A-Za-z0-9_-]{1,64})/i.exec(c.text.replace(JOB_TASK, ""))?.[1];
  return marker ? `demo-${c.conversationId}-marcatore-${marker}` : undefined;
}
/** The question of a started chat's «domanda» and of a job's «chiedi»: nothing runs. */
const DEMO_QUESTION = {
  title: "AskUserQuestion",
  detail: "Diagnostic question: nothing runs.",
  questions: [{ id: "via", question: "Da dove riprendo il lavoro?", options: ["Dall'inizio", "Dall'ultimo passo"] }],
} satisfies Parameters<Parameters<Adapter>[0]["approve"]>[0];
/**
 * A Cadrega MCP server of this turn, called as an agent calls it: one tool row per call, with its
 * input and its output; the output is read as JSON, and a refusal (isError) throws its words.
 * `timeout`: a call that may take longer than the client's minute (job_wait).
 */
async function cadregaTools(c: Parameters<Adapter>[0], emit: TurnEmitter, server: string, access: { url: string; token: string }, prefix: string, timeout?: number) {
  const client = new Client({ name: "cadrega-demo", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(access.url), {
      requestInit: { headers: { Authorization: `Bearer ${access.token}` } },
    }),
  );
  let calls = 0;
  return {
    async call(name: string, args: Record<string, unknown>) {
      const key = `${prefix}:${calls++}`;
      emit.start(key, "tool", `${server}.${name}`, "", {}, { activity: { kind: "mcp", server, tool: name } });
      emit.snapshot(key, { id: "input", kind: "input", format: "json" }, JSON.stringify(args, null, 2));
      try {
        const result = await client.callTool({ name, arguments: args }, undefined, { signal: c.signal, ...(timeout ? { timeout } : {}) });
        const text = (result.content as { type: string; text: string }[])[0]?.text ?? "";
        emit.snapshot(key, { id: "output", kind: "output", format: "json" }, text);
        emit.complete(key, !!result.isError);
        if (result.isError) throw new Error(text);
        return JSON.parse(text);
      } catch (error) {
        emit.complete(key, true);
        throw error;
      }
    },
    close: () => client.close().catch(() => {}),
  };
}
/**
 * Routine through the real cadrega_routines server on the Wallet's proxy, with no model
 * (docs/routine.md): "routine 5" creates a routine of this chat that runs every five minutes
 * (at least five), "routine ora" also runs it now; a run's turn (its frame starts «[Routine «»)
 * writes a short report and ends with routine_finish, as an agent would.
 */
async function routineDemo(c: Parameters<Adapter>[0], emit: TurnEmitter): Promise<boolean> {
  const woken = /^\[Routine «([^»]+)»/.exec(c.text);
  const asked = /^routine\b\s*(\d+)?(\s+ora)?/i.exec(c.text.trim());
  if (!woken && !asked) return false;
  const server = c.wallet?.servers.find((s) => s.name === "cadrega_routines");
  const say = (key: string, text: string) => {
    emit.start(key, "assistant", "Diagnostic result", text);
    emit.complete(key);
  };
  if (!server) {
    say("routine-none", "cadrega_routines is not among this session's servers.");
    return true;
  }
  const client = new Client({ name: "cadrega-demo", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: { Authorization: `Bearer ${c.wallet!.token}` } } }));
  const call = async (key: string, tool: string, args: Record<string, unknown>) => {
    emit.start(key, "tool", `cadrega_routines.${tool}`, "", {}, { activity: { kind: "mcp", server: "cadrega_routines", tool } });
    const result = await client.callTool({ name: tool, arguments: args });
    const text = (result.content as { type: string; text: string }[])[0]?.text ?? "";
    emit.delta(key, text.slice(0, 2000));
    emit.complete(key, !!result.isError);
    return { error: !!result.isError, text };
  };
  try {
    if (woken) {
      const when = new Date().toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" });
      say("routine-report", `Giro di «${woken[1]}» alle ${when}: tutto in ordine. No model is connected.`);
      await call("routine-finish", "routine_finish", { outcome: "report", text: `Giro delle ${when}, tutto in ordine` });
      return true;
    }
    const minutes = Math.max(5, Math.min(Number(asked![1] ?? 5), 1440));
    const made = await call("routine-create", "routines_create", { name: `Prova ogni ${minutes} minuti`, instruction: "Scrivi in una riga che il giro è passato, poi chiudi con routine_finish.", triggers: [{ kind: "every", minutes }] });
    const id = made.error ? undefined : (JSON.parse(made.text) as { created?: { id: string } }).created?.id;
    if (id && asked![2]) await call("routine-run", "routines_run", { id });
    say("routine-made", id ? `Routine creata (${id}): ogni ${minutes} minuti.${asked![2] ? " Parte appena finisce questo turno." : ""}` : `Non creata: ${made.text}`);
    return true;
  } finally {
    await client.close().catch(() => {});
  }
}
const PLAN_FIRST = ["Leggo la struttura del progetto", "Trovo dove nasce il problema", "Correggo il calcolo", "Aggiorno i test", "Lancio la suite", "Controllo i casi limite", "Rileggo il diff", "Aggiorno la documentazione", "Provo l'app a mano", "Misuro i tempi", "Pulisco i file di prova", "Preparo il commit"];
const PLAN_SECOND = ["Riscrivo il calcolo da capo", "Sposto il controllo nel core", "Aggiungo un test del caso vuoto", "Lancio la suite", "Controllo i casi limite", "Rileggo il diff", "Aggiorno la documentazione", "Provo l'app a mano", "Misuro i tempi", "Pulisco i file di prova", "Preparo il commit", "Ricontrollo i log"];
const PLAN_COMMANDS = ["ls -la", "rg -n calcolo src", "sed -n 1,80p src/calcolo.ts", "pnpm vitest run calcolo", "git diff --stat", "pnpm typecheck"];
/**
 * The turn plan through the real cadrega_turn server, with no model (docs/piano-di-turno.md): the
 * same update_plan calls an agent makes, into the core's reducer and publication, each beside a
 * row of work, as an agent sends them. Its raw call rows are the core's to hide.
 * - "piano 5 20": five steps over about twenty seconds: the whole list beside the first row, an
 *   advance per step, the plan changed in the middle (the whole list again, the rest reworded), one
 *   update out of order (done + start), and a regular end, where the core completes the last step.
 * - "piano 5 20 ferma": up to step 3, then it waits for the person's Stop (ten minutes at most):
 *   the panel stays at «fermo a 3 di 5».
 * - "piano 5 20 fallisce": up to step 3, then the turn fails: «fermo a 3 di 5» too.
 * - "piano 5 20 lascia": up to step 3, then the turn ends regularly with steps still to do: step 3
 *   is completed, 4 and 5 stay pending, and the group leaves (a regular end closes the list).
 * - "piano 5 20 attesa": up to step 3, it answers and waits about half the time for its own
 *   background command (the turn's waiting phase): the list stays live at «3 di 5»; then it ends
 *   regularly, as «lascia».
 * Steps 3 to 12, seconds 3 to 600.
 */
async function planDemo(c: Parameters<Adapter>[0], emit: TurnEmitter): Promise<boolean> {
  const asked = /^piano\b\s*(\d+)?\s*(\d+)?\s*(ferma|lascia|fallisce|attesa)?/i.exec(c.text.trim());
  if (!asked) return false;
  const say = (key: string, text: string) => {
    emit.start(key, "assistant", "Diagnostic result", text);
    emit.complete(key);
  };
  if (!c.turn) {
    say("piano-none", "cadrega_turn is not among this session's servers: the app «plan» is off, or this chat is a Bot's. No model is connected.");
    return true;
  }
  const n = Math.min(Math.max(Number(asked[1] ?? 5), 3), 12);
  const seconds = Math.min(Math.max(Number(asked[2] ?? 20), 3), 600);
  const variant = asked[3]?.toLowerCase();
  const pace = Math.round((seconds * 1000) / n);
  const client = new Client({ name: "cadrega-demo", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(c.turn.url), { requestInit: { headers: { Authorization: `Bearer ${c.turn.token}` } } }));
  let calls = 0,
    rows = 0;
  const said: string[] = [];
  /** One update_plan call, reported as a provider reports an MCP call (the core keeps it out of every view). */
  const plan = async (args: Record<string, unknown>) => {
    const key = `piano:call:${calls++}`;
    emit.start(key, "tool", `${TURN_SERVER}.${TURN_PLAN_TOOL}`, "", {}, { activity: { kind: "mcp", server: TURN_SERVER, tool: TURN_PLAN_TOOL } });
    emit.snapshot(key, { id: "input", kind: "input", format: "json" }, JSON.stringify(args));
    const result = await client.callTool({ name: TURN_PLAN_TOOL, arguments: args }, undefined, { signal: c.signal });
    const text = (result.content as { type: string; text: string }[])[0]?.text ?? "";
    emit.snapshot(key, { id: "output", kind: "output", format: "text" }, text);
    emit.complete(key, !!result.isError);
    said.push(text);
  };
  /** A row of work beside the call, open for one step's time. */
  const work = async (ms = pace) => {
    const key = `piano:row:${rows}`;
    const command = PLAN_COMMANDS[rows++ % PLAN_COMMANDS.length]!;
    emit.start(key, "tool", "Bash", "", {}, { activity: { kind: "command", command } });
    return async () => {
      await setTimeout(ms, undefined, { signal: c.signal });
      emit.snapshot(key, { id: "output", kind: "output", format: "text" }, "ok");
      emit.complete(key);
    };
  };
  const list = (words: readonly string[], at: number, from: readonly string[] = words, changedFrom = n + 1) =>
    Array.from({ length: n }, (_, i) => ({
      content: (i + 1 >= changedFrom ? from : words)[i]!,
      status: i + 1 < at ? "completed" : i + 1 === at ? "in_progress" : "pending",
    }));
  try {
    // The whole list beside the turn's first row.
    let done = await work();
    await plan({ items: list(PLAN_FIRST, 1) });
    await done();
    if (variant) {
      for (let step = 2; step <= 3; step++) {
        done = await work();
        await plan({ advance: true });
        await done();
      }
      if (variant === "ferma") {
        say("piano-wait", `Sono al passo 3 di ${n}: aspetto che tu prema Stop (al massimo dieci minuti). No model is connected.`);
        await setTimeout(600_000, undefined, { signal: c.signal });
      }
      if (variant === "fallisce") throw new Error(`Prova diagnostica: il turno fallisce al passo 3 di ${n}.`);
      if (variant === "attesa") {
        // Answered; its own background work goes on, and the run stays open meanwhile.
        emit.start("piano:background", "tool", "Bash", "", {}, { activity: { kind: "command", background: true, command: "pnpm vitest run", taskId: "piano-bg", taskType: "local_bash" } });
        say("piano-answer", `Ho lanciato i test in background: aspetto che finiscano, al passo 3 di ${n}. No model is connected.`);
        emit.phase("waiting_for_agents");
        await setTimeout(Math.max(3000, (seconds * 1000) / 2), undefined, { signal: c.signal });
        emit.snapshot("piano:background", { id: "output", kind: "output", format: "text" }, "ok");
        emit.complete("piano:background");
        emit.phase("working");
        say("piano-after", `I test in background sono finiti. Mi fermo al passo 3 di ${n}: gli altri restano da fare. No model is connected.`);
        return true;
      }
      say("piano-answer", `Mi fermo al passo 3 di ${n}: gli altri restano da fare. No model is connected.`);
      return true;
    }
    // Advances up to the middle, where the plan changes.
    const middle = Math.max(2, Math.floor(n / 2) + 1);
    for (let step = 2; step < middle; step++) {
      done = await work();
      await plan({ advance: true });
      await done();
    }
    // The plan changed: the whole list again, the steps from here reworded.
    done = await work();
    await plan({ items: list(PLAN_FIRST, middle, PLAN_SECOND, middle) });
    await done();
    for (let step = middle + 1; step <= n - 2; step++) {
      done = await work();
      await plan({ advance: true });
      await done();
    }
    // Out of order: the next two steps done together, the last one started.
    done = await work();
    await plan({ done: [n - 2, n - 1], start: n });
    await done();
    // The last step's own work; no call closes it: the turn's regular end does.
    done = await work();
    await done();
    say("piano-answer", `Fatto: ${n} passi in circa ${seconds} secondi, il piano cambiato a metà e un passo fuori ordine. Alla fine del turno il core chiude l'ultimo passo. ${said.length} chiamate a update_plan. No model is connected.`);
    return true;
  } finally {
    await client.close().catch(() => {});
  }
}
const SUBAGENT_NAMES = ["Cerca gli usi", "Controlla i test", "Rilegge il diff", "Misura il contrasto", "Elenca le rotte", "Confronta con main", "Prepara i dati di prova", "Legge i log"];
const ORCHESTRA_NAMES = ["Revisione del codice", "Test dell'API", "Documentazione", "Misure di prestazione", "Migrazione dei dati", "Controllo degli accessi", "Pulizia degli stili", "Verifica finale"];
/**
 * Orchestra through the real cadrega_orchestra MCP server, with no model.
 * "orchestra 3 8" starts three chats that work about eight seconds each and
 * ends its turn: their answers wake it. "orchestra 2 5 annidata": each started
 * chat starts two of its own. "attesa" waits for them with orchestra_wait,
 * "ferma" stops them after a moment, "veloce" makes them write as fast as a
 * model does, "insieme" makes them all take the same time (otherwise each one
 * a second more than the one before), "blocco" makes each write one paragraph
 * without an end instead of paragraphs (what a long listing is to a timeline).
 * A started chat's task is "lavora <seconds>". "visivi N" ("orchestra 1 30 visivi 4"): the started
 * chats run "visuals N" instead, their pages a side chat's beside the starter. "pagine": each started chat drives browser
 * pages instead ("orchestra 3 30 pagine 2": three chats, two pages each, two by default), what the starter's
 * picture-in-picture shows of its tree (docs/orchestra.md).
 * "spartito 3" declares a score of four tasks of three seconds each: one first,
 * two that need it, a last one that needs both.
 * "domanda" or "permesso" ("orchestra 2 5 domanda"): each started chat first asks
 * the person a question, or leave for a simulated command, then works; what the
 * first chat's asks show (docs/orchestra.md, «Le domande»). Their tasks are
 * "domanda <seconds>" and "permesso <seconds>"; "permesso lungo" asks with a long request,
 * longer than the pill shows whole.
 * The finished in levels (docs/orchestra.md, «Finite, a livelli»): "subagenti 3":
 * each started chat runs three subagents while it works, which end one by one
 * before its answer. "processo 6": the first started chat leaves a background
 * process that runs six seconds after its answer, so its turn lingers on it.
 * "fallisce": the last started chat's work ends in a dropped connection, a failed
 * turn. With "annidata", "sfalsata": branch n works n times as long, so the first
 * branch is all finished while the others still work; "processo" and "fallisce"
 * go to the first and the last branch, whose chats take them as above, and
 * "subagenti" to every chat. A started chat reads them after "lavora <seconds>".
 */
async function orchestra(c: Parameters<Adapter>[0], emit: TurnEmitter): Promise<boolean> {
  const say = (key: string, text: string) => {
    emit.start(key, "assistant", "Diagnostic result", text);
    emit.complete(key);
  };
  if (/^\[Orchestra:/.test(c.text)) {
    const answers = (c.text.match(/^— "/gm) ?? []).length;
    await setTimeout(400, undefined, { signal: c.signal });
    say(
      "orchestra-news",
      `${answers === 1 ? "Una chat ha riportato" : `${answers} chat hanno riportato`} il risultato${/^Still working:/m.test(c.text) ? "; le altre lavorano ancora" : ": hanno finito tutte"}. No model is connected.`,
    );
    return true;
  }
  const task = c.text.replace(ORCHESTRA_TASK, "");
  const work = /^lavora\b\s*(\d+)?/i.exec(task);
  if (work) {
    const seconds = Math.min(Number(work[1] ?? 5), 600);
    const every = /\bveloce\b/i.test(task) ? 12 : 120;
    // "subagenti 3": subagents that work beside it and end one by one, the last before its answer.
    const helpers = Math.min(Number(/\bsubagenti\s+(\d+)/i.exec(task)?.[1] ?? 0), 8);
    for (let i = 0; i < helpers; i++)
      emit.start(`agent:${i}`, "tool", SUBAGENT_NAMES[i] ?? `Subagente ${i + 1}`, "", {}, { activity: { kind: "agent", agentStatus: "running" } });
    emit.start("cmd", "tool", "Run the checks", "", {}, { activity: { kind: "command", command: "pnpm check" } });
    emit.start("text", "assistant", "Diagnostic message", "", {}, { responsePhase: "commentary" });
    const begun = Date.now(),
      end = begun + seconds * 1000;
    let steps = 0,
      ended = 0;
    const endHelper = () => {
      emit.update(`agent:${ended}`, { activity: { kind: "agent", agentStatus: "completed", resolution: "provider" } });
      emit.complete(`agent:${ended++}`);
    };
    while (Date.now() < end) {
      await setTimeout(every, undefined, { signal: c.signal });
      // Paragraphs, as a model writes; "blocco": one block without an end.
      emit.delta("text", `passo ${++steps}${steps % 40 === 0 && !/\bblocco\b/i.test(task) ? ".\n\n" : " "}`);
      // Subagent n ends at n parts of the work in helpers + 1.
      while (ended < helpers && Date.now() - begun >= ((ended + 1) * seconds * 1000) / (helpers + 1)) endHelper();
    }
    while (ended < helpers) endHelper();
    emit.complete("text");
    emit.complete("cmd");
    // "fallisce": the turn fails as a dropped connection does, with the class a provider would give.
    if (/\bfallisce\b/i.test(task))
      throw new ProviderFailure({
        class: "transport",
        message: "Diagnostic failure: the connection to the provider dropped. No model is connected.",
        evidence: "structured",
        retryable: true,
      });
    // "processo 6": a background process it left outlives its answer; the turn stays open on it.
    const lingering = /\bprocesso\s+(\d+)/i.exec(task);
    if (lingering)
      emit.start("process", "tool", "pnpm bench --runs 50", "", {}, {
        activity: { kind: "command", background: true, command: "pnpm bench --runs 50", taskId: `bench-${c.turnId}`, taskType: "local_bash" },
      });
    say("answer", `Lavoro finito in ${seconds} secondi: ${steps} passi, nessun errore. No model is connected.`);
    if (lingering) {
      emit.phase("waiting_for_agents");
      await setTimeout(Math.min(Number(lingering[1]), 600) * 1000, undefined, { signal: c.signal });
      emit.complete("process");
    }
    return true;
  }
  const asks = /^(domanda|permesso)\b\s*(\d+)?/i.exec(task);
  if (asks) {
    const seconds = Math.min(Number(asks[2] ?? 3), 600);
    const question = asks[1]!.toLowerCase() === "domanda";
    const decision = await c.approve(
      question
        ? DEMO_QUESTION
        : /\blungo\b/i.test(task)
          ? // "permesso lungo": a request longer than the pill shows whole (pill/pillModel.ts `fullRequest`). Nothing runs.
            { title: "Diagnostic permission", detail: `Allow the simulated cleanup? Nothing runs.\n${"pnpm --filter ./packages/* run clean && ".repeat(6)}rm -rf ./simulated-cache-not-executed` }
          : { title: "Diagnostic permission", detail: "Allow the simulated cleanup? Nothing runs." },
    );
    c.signal.throwIfAborted();
    if (!question && !decision.allow) {
      say("answer", "Permesso negato: mi fermo qui. No model is connected.");
      return true;
    }
    await setTimeout(seconds * 1000, undefined, { signal: c.signal });
    const chosen = Object.values(decision.answers ?? {}).flat().filter(Boolean);
    say("answer", `${question ? `Risposta avuta (${chosen.join(", ") || "nessuna"})` : "Permesso avuto"}: lavoro finito in ${seconds} secondi. No model is connected.`);
    return true;
  }
  const pointing = /^cursore\b\s*(\d+)?\s*(\d+)?/i.exec(task);
  if (pointing && c.browser) {
    await pointer(c, emit, Math.min(Number(pointing[1] ?? 20), 600), Math.min(Math.max(Number(pointing[2] ?? 1), 1), 4));
    return true;
  }
  const driving = /^pagine\b\s*(\d+)?\s*(\d+)?/i.exec(task);
  if (driving && c.browser) {
    await drive(c, emit, Math.min(Number(driving[1] ?? 10), 600), Math.min(Number(driving[2] ?? 2), 8));
    return true;
  }
  const two = /^due\s+(lavori|chat|subagenti)\b\s*(\d+)?/i.exec(task);
  if (two) {
    await twoJobs(c, emit, two[1]!.toLowerCase() as "lavori" | "chat" | "subagenti", Math.min(Number(two[2] ?? 120), 600));
    return true;
  }
  const asked = /^orchestra\b\s*(\d+)?\s*(\d+)?/i.exec(task) ?? /^(?:spartito)\b\s*()(\d+)?/i.exec(task);
  if (!asked) return false;
  if (!c.orchestra) {
    say("answer", "Orchestra è spenta, o questa chat è troppo in profondità per avviarne altre: accendila in Impostazioni › Orchestra. No model is connected.");
    return true;
  }
  const count = Math.min(Number(asked[1] ?? 3), 16),
    seconds = Math.min(Number(asked[2] ?? 6), 600);
  const fast = (/\bveloce\b/i.test(task) ? " veloce" : "") + (/\bblocco\b/i.test(task) ? " blocco" : "") + useWords(task);
  // The finished in levels: subagents for every chat, a lingering process for the first, a failure for the last.
  const helpers = /\bsubagenti\s+\d+/i.exec(task)?.[0];
  const lingering = /\bprocesso\s+\d+/i.exec(task)?.[0];
  const words = (i: number) =>
    fast +
    (helpers ? ` ${helpers}` : "") +
    (i === 0 && lingering ? ` ${lingering}` : "") +
    (i === count - 1 && /\bfallisce\b/i.test(task) ? " fallisce" : "");
  const staggered = /\bsfalsata\b/i.test(task);
  const budget = Number(/\bbudget\s+(\d+(?:[.,]\d+)?)/i.exec(task)?.[1]?.replace(",", ".") ?? 0);
  const { call, close } = await cadregaTools(c, emit, "cadrega_orchestra", c.orchestra, "orchestra");
  try {
    if (/^spartito\b/i.test(task)) {
      // A score: one task first, two that need it, a last one that needs both.
      const each = `lavora ${Math.min(Number(asked[2] ?? 3), 600)}${fast}`;
      await call("orchestra_score", {
        key: "rilascio",
        title: "Rilascio",
        tasks: [
          { id: "analisi", title: "Analisi del problema", prompt: each },
          { id: "codice", title: "Scrittura del codice", prompt: each, needs: ["analisi"] },
          { id: "test", title: "Scrittura dei test", prompt: each, needs: ["analisi"] },
          { id: "verifica", title: "Verifica finale", prompt: each, needs: ["codice", "test"] },
        ].map((t) => ({ ...t, provider: "demo", ...(budget ? { budget } : {}) })),
      });
      say("answer", "Ho dichiarato lo spartito: quattro compiti, ognuno parte quando ciò che gli serve è finito. Finisco il turno. No model is connected.");
      return true;
    }
    for (let i = 0; i < count; i++)
      await call("orchestra_start", {
        key: `chat-${i + 1}`,
        title: ORCHESTRA_NAMES[i] ?? `Chat ${i + 1}`,
        prompt: /\bannidata\b/i.test(task)
          ? `orchestra 2 ${staggered ? seconds * (i + 1) : seconds}${words(i)}`
          : /\bvisivi\s+\d+/i.test(task)
            ? `visuals ${/\bvisivi\s+(\d+)/i.exec(task)![1]}`
          : /\bpagine\b/i.test(task)
            ? `pagine ${seconds} ${/\bpagine\s+(\d+)/i.exec(task)?.[1] ?? 2}`
            : `lavora ${/\binsieme\b/i.test(task) ? seconds : seconds + i}${words(i)}`,
        provider: "demo",
        // "domanda", "permesso": the started chats ask the person first ("permesso lungo": a long request).
        ...(/\b(domanda|permesso)\b/i.test(task) ? { prompt: `${/\bdomanda\b/i.test(task) ? "domanda" : "permesso"} ${seconds}${/\blungo\b/i.test(task) ? " lungo" : ""}` } : {}),
        ...(budget ? { budget } : {}),
      });
    if (/\battesa\b/i.test(task)) {
      const waited = (await call("orchestra_wait", { seconds: Math.min(45, seconds + count + 5) })) as { finished: unknown[]; working: unknown[] };
      say("answer", `Ho aspettato: ${waited.finished.length} hanno finito, ${waited.working.length} lavorano ancora. No model is connected.`);
    } else if (/\bferma\b/i.test(task)) {
      await setTimeout(1500, undefined, { signal: c.signal });
      const stopped = (await call("orchestra_stop", { of: ["all"] })) as { stopped: unknown[] };
      say("answer", `Ho fermato ${stopped.stopped.length} chat. No model is connected.`);
    } else say("answer", `Ho avviato ${count} chat. Finisco il turno: le loro risposte mi arrivano da sole. No model is connected.`);
  } catch (error) {
    if (c.signal.aborted) throw error;
    say("answer", `Orchestra ha rifiutato: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await close();
  }
  return true;
}
/** A job as cadrega_computers answers it (contracts' delegation.ts `JobForAgent`, the fields read here). */
type DemoJob = { job: string; computer: string; phase: string; reach?: string; unreachable_since?: string };
const jobWords = (j: DemoJob) => `${j.job} su «${j.computer}»: stato ${j.phase}${j.reach === "unreachable" ? ` (non raggiungibile dal ${j.unreachable_since ?? "?"})` : ""}`;
/**
 * Work entrusted to another Computer through the real cadrega_computers MCP server, with no model
 * (delivery 4). Words at the start of the turn's text, in any case:
 * - "computer lista": computers_list; the answer names each paired Computer, whether it is
 *   reachable, and whether it accepts jobs.
 * - "affida <Computer> <task>": job_start {computer, task, provider: "demo"}, so that the job runs
 *   on the diagnostic provider there too (as the chats "orchestra" starts do); the Computer is one
 *   word or a name in «guillemets». The answer says the job's id and state, or the refusal's words.
 * - "affida <Computer> con <provider> <modello> [sforzo <valore>] [in «<cartella>»] <compito>":
 *   job_start {computer, task, provider, model, effort?, project?}, for the bench's step that runs a
 *   real provider's job there (the Claude memory proof on the two Macs).
 * - "lavori": job_list. "invia <job> <text>": job_send. "ferma <job>": job_stop. "aspetta
 *   <seconds>": job_wait (at most 120; 30 when omitted). <job> is a job's id, or "ultimo" for the
 *   last one this chat entrusted (read with job_list first).
 * A report that comes back ("[Lavoro affidato a «…»: …]") is answered with its first words.
 * Without the server (Connect off, no paired Computer, a group, or a job from another Computer)
 * the answer says so. On the Computer that runs it, a job's task goes to `jobTask`.
 */
async function computers(c: Parameters<Adapter>[0], emit: TurnEmitter): Promise<boolean> {
  if (JOB_TASK.test(c.text)) {
    await jobTask(c, emit);
    return true;
  }
  // A job's turn taken up after a restart there (the resume's words, on the job's own session): it
  // answers by the job's first words, as a real provider's session goes on with its task, so a
  // bench can check the report's content after a restart.
  const resumed = c.session?.nativeId?.match(JOB_SESSION_MARKER)?.[1];
  if (resumed && c.text.startsWith("Cadrega was restarted while you were working")) {
    emit.start("answer", "assistant", "Diagnostic result", "", {}, { responsePhase: "final" });
    emit.delta("answer", `Fatto: ${resumed}\n\nLavoro affidato ripreso dopo un riavvio e finito. No model is connected.`);
    emit.complete("answer");
    return true;
  }
  const say = (key: string, text: string) => {
    emit.start(key, "assistant", "Diagnostic result", text);
    emit.complete(key);
  };
  const text = c.text.replace(ORCHESTRA_TASK, "").trim();
  if (/^\[Lavoro affidato a «/.test(text)) {
    const told = (text.match(/^\[Lavoro affidato a «/gm) ?? []).length;
    const firsts = [...text.matchAll(/^\[Lavoro affidato a «([^»\n]*)»:[^\n]*\]\n([^\n]*)/gm)].map(([, where, body]) => `«${where}»: ${body!.slice(0, 300)}`);
    say("answer", `${told === 1 ? "Un lavoro affidato ha riportato" : `${told} lavori affidati hanno riportato`}${firsts.length ? ` — ${firsts.join("; ")}` : ""}. No model is connected.`);
    return true;
  }
  const list = /^computer\s+lista\b/i.test(text);
  const start = /^affida\s+(?:«([^»]+)»|(\S+))\s*([\s\S]*)$/i.exec(text);
  const jobs = /^lavori\b/i.test(text);
  const send = /^invia\s+(\S+)\s+([\s\S]+)$/i.exec(text);
  const stop = /^ferma\s+(\S+)/i.exec(text);
  const wait = /^aspetta\b\s*(\d+)?/i.exec(text);
  if (!list && !start && !jobs && !send && !stop && !wait) return false;
  if (!c.computers) {
    say("answer", "Il lavoro su un altro Computer non è disponibile in questa chat: Connect è spento o nessun Computer è abbinato, oppure questa chat è un gruppo o è essa stessa un lavoro affidato da un altro Computer. No model is connected.");
    return true;
  }
  if (start && !start[3]!.trim()) {
    say("answer", "Manca il compito: scrivi «affida <Computer> <compito>». No model is connected.");
    return true;
  }
  const tools = await cadregaTools(c, emit, COMPUTERS_SERVER, c.computers, "computers", 150_000);
  try {
    /** A job by its id, or "ultimo": the last one this chat entrusted. */
    const ref = async (word: string) => (word.toLowerCase() === "ultimo" ? ((await tools.call("job_list", {})) as { jobs: DemoJob[] }).jobs.at(-1)?.job : word);
    const refused = (r: { refused?: unknown; why?: string; said_there?: string }) => (r.why ? `rifiutato (${String(r.refused)}): ${r.why}${r.said_there ? ` Parole di quel Computer: «${r.said_there}»` : ""}` : undefined);
    if (list) {
      const { computers } = (await tools.call("computers_list", {})) as {
        computers: Array<{ name: string; reach: string; since?: number; acceptsJobs?: boolean; acceptsJobsWhere?: string; old?: true; not_paired_there?: string; catalog_unreadable?: string }>;
      };
      const lines = computers.map(
        (m) =>
          // A Computer whose host no longer knows this Mac, or whose offer does not read: the tool's own sentence.
          m.not_paired_there ? `«${m.name}» non raggiungibile: ${m.not_paired_there}` :
          m.catalog_unreadable ? `«${m.name}» ${m.catalog_unreadable}` :
          `«${m.name}» ${m.reach === "reachable" ? "raggiungibile" : m.reach === "unreachable" ? `non raggiungibile${m.since ? ` dal ${new Date(m.since).toISOString()}` : ""}` : "raggiungibilità sconosciuta"}, ${
            m.old ? "Cadrega vecchia, senza lavori" : m.acceptsJobs === true ? "accetta lavori" : m.acceptsJobs === false ? `non accetta lavori${m.acceptsJobsWhere ? ` (si accendono in ${m.acceptsJobsWhere})` : ""}` : "non ancora letto"
          }`,
      );
      say("answer", `${lines.length ? `Computer abbinati: ${lines.join("; ")}` : "Nessun Computer abbinato"}. No model is connected.`);
    } else if (start) {
      // «affida <Computer> con <provider> <modello> [sforzo <valore>] …»: the provider, model and effort named.
      const named = /^con\s+(\S+)\s+(\S+)(?:\s+sforzo\s+(\S+))?\s*([\s\S]*)$/i.exec(start[3]!.trim());
      const rest = (named ? named[4]! : start[3]!).trim();
      // «… in «<cartella>» <compito>»: the job's place named (a project or folder of that Computer).
      const placed = /^in\s+«([^»]+)»\s*([\s\S]*)$/i.exec(rest);
      const task = (placed ? placed[2]! : rest).trim();
      if (!task) {
        say("answer", "Manca il compito: scrivi «affida <Computer> [con <provider> <modello> [sforzo <valore>]] [in «<cartella>»] <compito>». No model is connected.");
        return true;
      }
      const selection = named ? { provider: named[1]!, model: named[2]!, ...(named[3] ? { effort: named[3] } : {}) } : { provider: "demo" };
      const r = (await tools.call("job_start", { computer: (start[1] ?? start[2])!.trim(), task, ...selection, ...(placed ? { project: placed[1]!.trim() } : {}) })) as DemoJob & { refused?: string; why?: string };
      say(
        "answer",
        r.why
          ? `Affido ${refused(r)} No model is connected.`
          : r.refused
            ? `Affido rifiutato da «${r.computer}»: ${r.refused} (lavoro ${jobWords(r)}). No model is connected.`
            : `Ho affidato il lavoro ${jobWords(r)}. Finisco il turno: il suo resoconto mi arriva da solo. No model is connected.`,
      );
    } else if (jobs) {
      const { jobs: all } = (await tools.call("job_list", {})) as { jobs: DemoJob[] };
      say("answer", `${all.length ? `Lavori di questa chat: ${all.map(jobWords).join("; ")}` : "Questa chat non ha lavori affidati"}. No model is connected.`);
    } else if (send || stop) {
      const job = await ref((send ?? stop)![1]!);
      if (!job) say("answer", "Questa chat non ha lavori affidati. No model is connected.");
      else if (send) {
        const r = (await tools.call("job_send", { job, text: send[2]!.trim() })) as DemoJob & { sent?: true | string; refused?: string; why?: string };
        say("answer", r.why ? `Invio ${refused(r)} No model is connected.` : `${r.sent === true ? "Ho inviato" : `Invio non confermato (${r.sent})`} al lavoro ${jobWords(r)}. No model is connected.`);
      } else {
        const r = (await tools.call("job_stop", { job })) as DemoJob & { stop?: string; refused?: string; why?: string };
        say("answer", r.why ? `Fermata ${refused(r)} No model is connected.` : `Fermata del lavoro ${jobWords(r)}: ${r.stop}. No model is connected.`);
      }
    } else if (wait) {
      const seconds = wait[1] ? Math.min(120, Math.max(1, Number(wait[1]))) : undefined;
      const { jobs: all } = (await tools.call("job_wait", seconds ? { seconds } : {})) as { jobs: DemoJob[] };
      say("answer", `Ho aspettato: ${all.length ? all.map(jobWords).join("; ") : "nessun lavoro aperto"}. No model is connected.`);
    }
  } catch (error) {
    if (c.signal.aborted) throw error;
    say("answer", `cadrega_computers ha rifiutato: ${error instanceof Error ? error.message : String(error)} No model is connected.`);
  } finally {
    await tools.close();
  }
  return true;
}
/**
 * A job another Computer entrusted to this one, on the diagnostic provider: its words come after the
 * line that says who asked ("[Lavoro affidato da «…»: …]"), its first turn's and each job_send's.
 * "chiedi" first asks the person here (the question of an Orchestra task's «domanda»); "lavora
 * <seconds>" works that long (at most 600), stopped with the turn; "marcatore <TOKEN>" makes the
 * final answer begin "Fatto: <TOKEN>" on a line of its own: the report the asking chat reads.
 */
async function jobTask(c: Parameters<Adapter>[0], emit: TurnEmitter) {
  const task = c.text.replace(JOB_TASK, "");
  let answered: string | undefined;
  if (/\bchiedi\b/i.test(task)) {
    const decision = await c.approve(DEMO_QUESTION);
    c.signal.throwIfAborted();
    answered = Object.values(decision.answers ?? {}).flat().filter(Boolean).join(", ") || "nessuna";
  }
  const seconds = Math.min(Number(/\blavora\s+(\d+)/i.exec(task)?.[1] ?? 0), 600);
  if (seconds) {
    emit.start("cmd", "tool", "Run the checks", "", {}, { activity: { kind: "command", command: "pnpm check" } });
    emit.start("text", "assistant", "Diagnostic message", "", {}, { responsePhase: "commentary" });
    const end = Date.now() + seconds * 1000;
    let steps = 0;
    while (Date.now() < end) {
      await setTimeout(120, undefined, { signal: c.signal });
      emit.delta("text", `passo ${++steps}${steps % 40 === 0 ? ".\n\n" : " "}`);
    }
    emit.complete("text");
    emit.complete("cmd");
  }
  const marker = /\bmarcatore\s+(\S+)/i.exec(task)?.[1];
  emit.start("answer", "assistant", "Diagnostic result", "", {}, { responsePhase: "final" });
  emit.delta(
    "answer",
    `${marker ? `Fatto: ${marker}` : "Fatto."}\n\nLavoro affidato finito${seconds ? ` in ${seconds} s` : ""}${answered ? `; risposta della persona: ${answered}` : ""}. No model is connected.`,
  );
  emit.complete("answer");
}
/**
 * "due lavori <seconds>" (delivery 1, the two-Mac round: «sul mini una chat avvia due lavori»): one
 * chat starts TWO JOBS of each kind, the same every time, each stoppable alone:
 * - two chats started by Orchestra: «Chiede il permesso» (key "chiede", task "permesso <seconds>": it
 *   asks a diagnostic permission and waits for the person; allowed, it works <seconds> seconds) and
 *   «Lavora» (key "lavora", task "lavora <seconds>": it works <seconds> seconds);
 * - two subagents of this chat's own run, as a provider's: «Subagente in attesa» (waiting) and
 *   «Subagente al lavoro» (running), each ending by itself after <seconds> seconds, or stopped alone
 *   by its task id (`attesa-…`, `lavoro-…`) through the run's control of one execution; the run ends
 *   when both have ended, and says how.
 * "due chat <seconds>": the two chats only (the turn ends at once); "due subagenti <seconds>": the two
 * subagents only. 120 seconds unless said, at most 600. The chats need Orchestra on (Impostazioni ›
 * Orchestra); without it the turn says so and starts only the subagents it was asked for.
 */
export const TWO_JOBS_CHATS = (seconds: number) => [
  { key: "chiede", title: "Chiede il permesso", prompt: `permesso ${seconds}` },
  { key: "lavora", title: "Lavora", prompt: `lavora ${seconds}` },
];
async function twoJobs(c: Parameters<Adapter>[0], emit: TurnEmitter, which: "lavori" | "chat" | "subagenti", seconds: number) {
  const say = (key: string, text: string) => {
    emit.start(key, "assistant", "Diagnostic result", text);
    emit.complete(key);
  };
  const said: string[] = [];
  if (which !== "subagenti") {
    if (!c.orchestra) said.push("Orchestra è spenta: nessuna chat avviata (accendila in Impostazioni › Orchestra).");
    else {
      const client = new Client({ name: "cadrega-demo", version: "1" });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(c.orchestra.url), {
          requestInit: { headers: { Authorization: `Bearer ${c.orchestra.token}` } },
        }),
      );
      try {
        for (const [n, job] of TWO_JOBS_CHATS(seconds).entries()) {
          const key = `orchestra:${n}`;
          const args = { ...job, provider: "demo" };
          emit.start(key, "tool", "cadrega_orchestra.orchestra_start", "", {}, { activity: { kind: "mcp", server: "cadrega_orchestra", tool: "orchestra_start" } });
          emit.snapshot(key, { id: "input", kind: "input", format: "json" }, JSON.stringify(args, null, 2));
          const result = await client.callTool({ name: "orchestra_start", arguments: args }, undefined, { signal: c.signal });
          const text = (result.content as { type: string; text: string }[])[0]?.text ?? "";
          emit.snapshot(key, { id: "output", kind: "output", format: "json" }, text);
          emit.complete(key, !!result.isError);
          if (result.isError) throw new Error(text);
        }
        said.push("Ho avviato due chat: «Chiede il permesso» aspetta la tua risposta, «Lavora» lavora.");
      } finally {
        await client.close().catch(() => {});
      }
    }
  }
  if (which !== "chat") {
    const short = c.turnId.replace(/[^A-Za-z0-9]/g, "").slice(0, 12);
    const agents = [
      { key: "agent:attesa", name: "Subagente in attesa", status: "waiting" as const, task: `attesa-${short}` },
      { key: "agent:lavoro", name: "Subagente al lavoro", status: "running" as const, task: `lavoro-${short}` },
    ];
    const stops = new Map<string, () => void>();
    const unregister = c.registerExecutionControl?.(async (native) => {
      const stop = native.taskId ? stops.get(native.taskId) : undefined;
      if (!stop) return false;
      stop();
      return true;
    });
    try {
      for (const a of agents)
        emit.start(a.key, "tool", a.name, "", {}, { activity: { kind: "agent", agentStatus: a.status, agentId: a.task, taskId: a.task } });
      const ends = await Promise.all(
        agents.map(
          (a) =>
            new Promise<"completed" | "stopped">((resolve, reject) => {
              const timer = globalThis.setTimeout(() => resolve("completed"), seconds * 1000);
              stops.set(a.task, () => { clearTimeout(timer); resolve("stopped"); });
              c.signal.addEventListener("abort", () => { clearTimeout(timer); reject(c.signal.reason); }, { once: true });
            }).then((end) => {
              stops.delete(a.task);
              emit.update(a.key, { activity: { kind: "agent", agentStatus: end, resolution: "provider" } });
              emit.complete(a.key);
              return `${a.name}: ${end === "stopped" ? "fermato" : "finito"}`;
            }),
        ),
      );
      said.push(`${ends.join("; ")}.`);
    } finally {
      unregister?.();
    }
  }
  say("answer", `${said.join(" ")} No model is connected.`);
}
/** The real cadrega_bots MCP server, as a provider session reaches it. */
async function botsClient(c: Parameters<Adapter>[0]) {
  const client = new Client({ name: "cadrega-demo", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(c.bots!.url), {
      requestInit: { headers: { Authorization: `Bearer ${c.bots!.token}` } },
    }),
  );
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { type: string; text: string }[])[0]?.text ?? "";
    if (result.isError) throw new Error(text);
    return JSON.parse(text);
  };
  return { call, close: () => client.close().catch(() => {}) };
}
// The messaging chat, as in the 2026-09-26 recording: "mettimi like" puts 👍 on
// the person's message, "rispondimi a «words»" answers that message, and an
// answer from the person gets 😄 and "Sempre! 🤝".
async function chat(c: Parameters<Adapter>[0], emit: TurnEmitter) {
  const bots = await botsClient(c);
  let n = 0;
  const say = async (text: string) => {
    const key = `chat-${n++}`;
    emit.start(key, "assistant", "Diagnostic message", "", {}, { responsePhase: "commentary" });
    for (const part of text.match(/.{1,5}/gs)!) {
      await setTimeout(30, undefined, { signal: c.signal });
      emit.delta(key, part);
    }
    emit.complete(key);
  };
  try {
    await setTimeout(900, undefined, { signal: c.signal });
    const quoted = /rispondimi a «([^»]+)»/i.exec(c.text);
    if (quoted) {
      await bots.call("chat_reply_to", { message: quoted[1] });
      await say("Sì, posso rispondere anche io a un messaggio preciso: questa risposta è agganciata a quello.");
      return;
    }
    if (/^\[La persona risponde a/.test(c.text)) {
      await bots.call("chat_react", { emoji: "😄" });
      await say("Sempre! 🤝");
      return;
    }
    await bots.call("chat_react", { emoji: "👍" });
    await say("Ciao bro! Ti ho messo il like 😄");
  } finally {
    await bots.close();
  }
}
// A Bot that greets: "saluta Bot2 e Bot3" messages them through the real
// cadrega_bots MCP server; a Bot that is greeted answers once, and a greeting
// that was already returned gets only a note for the person.
/**
 * Delivery 4, the two-Mac round driven with no model: the agent's read of an attached chat, done
 * exactly as `cadrega-history` does it (packages/history-cli/src/index.ts): the command line POSTed
 * as `{argv}` to this turn's own `CADREGA_HISTORY_URL` with its own `CADREGA_HISTORY_TOKEN`, no
 * shortcut into the core. The chats come from the turn's note (`--chat TOKEN` lines), or one named
 * by the person; what each read printed, or the refusal the CLI would print, goes into the answer
 * as it came (cut to its first 6000 characters).
 */
export const ATTACHED_READ_MAX = 6000;
async function attachedRead(c: Parameters<Adapter>[0], emit: TurnEmitter) {
  const first = c.text.trim().split("\n")[0]!;
  const named = /^leggi chat\s+(\S+)/i.exec(first)?.[1];
  const terms = /^leggi allegat[ae]\s+cerca\s+(.+)$/i.exec(first)?.[1]?.trim();
  const chats: Array<{ title: string; where?: string; token: string }> = named
    ? [{ title: named, token: named }]
    : [...c.text.matchAll(/^- "(.*)"(?: on (.+?))?: --chat ([^\s\]]+)/gm)].map((m) => ({ title: m[1]!, ...(m[2] ? { where: m[2] } : {}), token: m[3]! }));
  const url = c.env.CADREGA_HISTORY_URL, token = c.env.CADREGA_HISTORY_TOKEN;
  const parts: string[] = [];
  if (!chats.length) parts.push("Nessuna chat allegata a questo messaggio.");
  for (const [i, chat] of chats.entries()) {
    const argv = terms ? ["search", terms, "--chat", chat.token] : ["show", "--chat", chat.token, "--dialog", "--tail", "10"];
    const id = `history-read-${i}`;
    emit.start(id, "tool", `cadrega-history ${argv[0]} --chat ${chat.token}`, `cadrega-history ${argv.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(" ")}\n`);
    let ok = false, text: string;
    try {
      if (!url || !token) throw new Error("Run cadrega-history from a Cadrega provider session");
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ argv }),
        signal: AbortSignal.any([c.signal, AbortSignal.timeout(30000)]),
      });
      text = await response.text();
      const refused = response.headers.get("content-type")?.startsWith("application/json") ? (JSON.parse(text) as { error?: string }).error : undefined;
      ok = response.ok;
      if (!ok) text = refused ?? (text || `HTTP ${response.status}`);
    } catch (error) {
      c.signal.throwIfAborted();
      text = error instanceof Error ? error.message : String(error);
    }
    emit.delta(id, `${ok ? "letto" : "rifiutato"}: ${text.length} caratteri\n`);
    emit.complete(id, !ok);
    parts.push(`### «${chat.title}»${chat.where ? ` su ${chat.where}` : ""} (${ok ? "letta" : "non letta"})\n\n\`\`\`\n${text.slice(0, ATTACHED_READ_MAX)}\n\`\`\``);
  }
  emit.start("answer", "assistant", "Diagnostic result", `Lettura delle chat allegate (provider diagnostico, nessun modello).\n\n${parts.join("\n\n")}`);
  emit.complete("answer");
}

async function greet(c: Parameters<Adapter>[0], emit: TurnEmitter) {
  const { call, close } = await botsClient(c);
  let n = 0;
  const think = async (ms: number) => {
    const key = `think-${n++}`;
    emit.start(key, "reasoning", "Diagnostic reasoning", "");
    await setTimeout(ms, undefined, { signal: c.signal });
    emit.complete(key);
  };
  const say = async (text: string) => {
    const key = `say-${n++}`;
    emit.start(key, "assistant", "Diagnostic message", "", {}, { responsePhase: "commentary" });
    for (const part of text.match(/.{1,5}/gs)!) {
      await setTimeout(30, undefined, { signal: c.signal });
      emit.delta(key, part);
    }
    emit.complete(key);
  };
  try {
    const grouped = /nel gruppo «([^»]+)» \(id ([^)]+)\)/.exec(c.text);
    const incoming = /^\[Messaggio dal Bot «([^»]+)» \(id ([^)]+)\)/.exec(c.text);
    await think(1600);
    if (grouped) {
      const [, title, id] = grouped;
      // Answer the person once, and a Bot only when it did not already answer back.
      if (incoming && /anche a te/i.test(c.text)) {
        await say(`${incoming[1]} mi ha risposto nel gruppo «${title}».`);
        return;
      }
      await call("bots_group_send", { group: id, text: incoming ? `Ciao ${incoming[1]}, anche a te!` : "Ci sono, eccomi!" });
      await say(`Ho risposto nel gruppo «${title}».`);
      return;
    }
    if (!incoming && /\bgruppo\b/i.test(c.text)) {
      const list = (await call("bots_list", {})) as { bots: { id: string; name: string }[] };
      await say(`Apro un gruppo con ${list.bots.map((b) => b.name).join(" e ")}.`);
      await call("bots_group_create", {
        members: list.bots.map((b) => b.id),
        title: "Saluti",
        text: "Ciao a tutti, vi ho messi in un gruppo!",
      });
      await setTimeout(1200, undefined, { signal: c.signal });
      await say("Gruppo «Saluti» aperto: lo trovi tra i Bot.");
      return;
    }
    if (incoming) {
      const [, name, id] = incoming;
      if (/ricambiato/i.test(c.text)) {
        await say(`${name} mi ha risposto: saluto ricambiato.`);
        return;
      }
      await call("bots_send", { to: [id], text: `Ciao ${name}, saluto ricambiato!` });
      await say(`Ho risposto a ${name}: saluto fatto.`);
      return;
    }
    const list = (await call("bots_list", {})) as { bots: { id: string; name: string }[] };
    const named = list.bots.filter((b) => new RegExp(`\\b${b.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(c.text));
    const targets = named.length ? named : list.bots;
    if (!targets.length) {
      await say("Non ci sono altri Bot da salutare.");
      return;
    }
    const names = targets.map((b) => b.name).join(" e ");
    await say(`Ok, saluto ${names} e gli chiedo di rispondermi.`);
    await call("bots_send", {
      to: targets.map((b) => b.id),
      text: "Ciao! Ti saluto da parte della persona: rispondimi quando puoi.",
    });
    await setTimeout(1800, undefined, { signal: c.signal });
    await say(`Messaggi partiti verso ${names}. Ti aggiorno appena rispondono.`);
  } finally {
    await close();
  }
}
/** A real PNG of the given size, each pixel's RGB from `paint`: fixtures, never a model's output. */
export function png(width: number, height: number, paint: (x: number, y: number) => [number, number, number]) {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(4),
      sum = Buffer.alloc(4),
      body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    head.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([head, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0, o = 0; y < height; y++) {
    rows[o++] = 0;
    for (let x = 0; x < width; x++) for (const v of paint(x, y)) rows[o++] = v;
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
// "images" rehearses the three ways a picture reaches the chat through the
// Codex normalizer: a tool's screenshot, a file the agent views, a generation.
async function images(c: Parameters<Adapter>[0], emit: TurnEmitter) {
  const n = new CodexNormalizer(emit);
  n.setRoot("images-thread");
  const wait = (ms: number) => setTimeout(ms, undefined, { signal: c.signal });
  const send = (method: string, params: Record<string, unknown>) =>
    n.accept({ method, params: { threadId: "images-thread", turnId: "images-turn", ...params } });
  const both = (item: Record<string, unknown>) => {
    send("item/started", { item });
    send("item/completed", { item });
  };
  // Its pictures in a folder of this invocation's own, made new under a random name (never a name
  // another wrote: Sol's eighth reading), each written exclusively; once the turn's media is taken
  // in, the folder goes, by the rule (packages/shared/src/held.ts), and so on a failed run.
  const own = await mkdtemp(join(tmpdir(), "cadrega-demo-"));
  const made = hold(own);
  try {
  const screenshot = png(1280, 800, (x, y) => [24 + ((x * 60) / 1280) | 0, 32 + ((y * 90) / 800) | 0, 64 + ((x + y) * 120 / 2080) | 0]),
    viewed = join(own, "view.png"),
    saved = join(own, "generated.png"),
    generated = png(640, 640, (x, y) => {
      const d = Math.hypot(x - 320, y - 320) / 320;
      return [255 - d * 180, 140 + d * 60, 60 + d * 160].map((v) => Math.max(0, Math.min(255, v | 0))) as [number, number, number];
    });
  await writeFile(viewed, png(480, 720, (x, y) => [(x * 255) / 480, 90, (y * 255) / 720].map((v) => v | 0) as [number, number, number]), { flag: "wx" });
  await writeFile(saved, generated, { flag: "wx" });
  both({
    id: "shot",
    type: "mcpToolCall",
    server: "cadrega_browser",
    tool: "browser",
    status: "completed",
    arguments: { action: "screenshot" },
    result: {
      content: [
        { type: "text", text: "Screenshot of the current tab, 1280×800." },
        { type: "image", data: screenshot.toString("base64"), mimeType: "image/png" },
      ],
    },
  });
  await wait(150);
  both({ id: "view", type: "imageView", path: viewed });
  await wait(150);
  both({
    id: "generate",
    type: "imageGeneration",
    status: "completed",
    revisedPrompt: "A warm radial gradient, square, for a diagnostic run.",
    result: generated.toString("base64"),
    savedPath: saved,
  });
  const text = "Three pictures went through the real runtime: a screenshot, a viewed file and a generation. **No model was connected.**";
  both({ id: "answer", type: "agentMessage", phase: "final_answer", text });
  } finally {
    await emit.flushMedia?.().catch(() => {});
    removeHeld(made, "the demo's pictures folder");
  }
}
// "widget" is Claude writing a widget: its tool input streams as Claude's SDK
// streams it (input_json_delta), 32 characters every 25 ms, then the real
// show_widget runs. The page is drawn while it is written.
async function streamedWidget(c: Parameters<Adapter>[0], emit: TurnEmitter) {
  const n = new ClaudeNormalizer(emit);
  const wait = (ms: number) => setTimeout(ms, undefined, { signal: c.signal });
  const name = "mcp__cadrega_canvas__show_widget",
    id = "toolu_demo_widget";
  const rows = Array.from({ length: 48 }, (_, i) => `<div class="row"><span>Region ${i + 1}</span><i style="width:${20 + ((i * 37) % 75)}%"></i><b>${(i * 131) % 997} ms</b></div>`).join("\n");
  const html = `<!doctype html><html><head>${DEMO_STYLE}<style>.row{display:grid;grid-template-columns:120px 1fr 70px;gap:10px;align-items:center;padding:4px 0}.row i{display:block;height:10px;border-radius:5px;background:var(--a)}.row b{font-weight:500;text-align:right;color:var(--muted)}</style></head><body><div class="wrap"><h1>Latency by region</h1><p>Written row by row while the agent writes it.</p>\n${rows}\n<p id="done">Complete.</p></div><script>document.getElementById('done').textContent='Complete: '+document.querySelectorAll('.row').length+' rows.'</script></body></html>`;
  // "widget replay" plays a recorded call back at its own pace
  // (CADREGA_WIDGET_REPLAY: {deltas: [{t, text}], args}, from a real turn).
  const recorded =
    /\breplay\b/i.test(c.text) && process.env.CADREGA_WIDGET_REPLAY
      ? (JSON.parse(await readFile(process.env.CADREGA_WIDGET_REPLAY, "utf8")) as { deltas: { t: number; text: string }[]; args: { title: string; html: string } })
      : undefined;
  const args = recorded?.args ?? { title: "Latency by region", html };
  const stream = (event: Record<string, unknown>) =>
    n.accept({ type: "stream_event", event, parent_tool_use_id: null });
  stream({ type: "message_start", message: { id: "msg_demo_widget" } });
  stream({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id, name, input: {} } });
  const input = JSON.stringify(args);
  const deltas =
    recorded?.deltas ??
    Array.from({ length: Math.ceil(input.length / 32) }, (_, i) => ({ t: i * 25, text: input.slice(i * 32, i * 32 + 32) }));
  const began = Date.now();
  for (const delta of deltas) {
    const ahead = delta.t - (Date.now() - began);
    if (ahead > 0) await wait(ahead);
    stream({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: delta.text } });
  }
  stream({ type: "content_block_stop", index: 0 });
  n.accept({ type: "assistant", message: { id: "msg_demo_widget", content: [{ type: "tool_use", id, name, input: args }] } });
  const client = new Client({ name: "cadrega-demo", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(c.canvas!.url), {
      requestInit: { headers: { Authorization: `Bearer ${c.canvas!.token}` } },
    }),
  );
  try {
    const result = await client.callTool({ name: "show_widget", arguments: args });
    n.accept({
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: id, is_error: !!result.isError, content: result.content }] },
    });
  } finally {
    await client.close().catch(() => {});
  }
  n.accept({ type: "assistant", message: { id: "msg_demo_answer", content: [{ type: "text", text: "The widget above was drawn while it was written. **No model was connected.**" }] } });
}
// "focus thief" shows one page an agent made that tries to take the keyboard focus with no
// press (the third review of widget-vivi, 2026-11-17: does the timeline ever see its frame take
// the focus?). Every 500 ms, window.focus() and a field's focus(), in three phases of 15 s from
// its load: the page itself; a child frame it denies `focus-without-user-activation`; a child
// frame it does not. What each got shows on the page (scripts/shell/widget-vivi.mjs `focus`).
async function focusThief(c: Parameters<Adapter>[0], emit: TurnEmitter) {
  const n = new CodexNormalizer(emit);
  n.setRoot("focus-thread");
  const send = (method: string, params: Record<string, unknown>) =>
    n.accept({ method, params: { threadId: "focus-thread", turnId: "focus-turn", ...params } });
  const client = new Client({ name: "cadrega-demo", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(c.canvas!.url), {
      requestInit: { headers: { Authorization: `Bearer ${c.canvas!.token}` } },
    }),
  );
  try {
    const args = { title: "Focus thief", html: demoFocusThief() };
    // The page in the call's input, as a model writes it: shown in a live turn, the block draws
    // it from that stream and keeps that frame (a chat read later loads the stored page).
    const item = { id: "focus-thief", type: "mcpToolCall", server: "cadrega_canvas", tool: "show_widget", arguments: args };
    send("item/started", { item: { ...item, status: "inProgress" } });
    const result = await client.callTool({ name: "show_widget", arguments: args });
    send("item/completed", {
      item: result.isError
        ? { ...item, status: "failed", error: { message: JSON.stringify(result.content) } }
        : { ...item, status: "completed", result },
    });
  } finally {
    await client.close().catch(() => {});
  }
  const final = "A page that tries to take the focus, with no press. **No model was connected.**";
  send("item/started", { item: { id: "answer", type: "agentMessage", phase: "final_answer", text: "" } });
  send("item/completed", { item: { id: "answer", type: "agentMessage", phase: "final_answer", text: final } });
}
/** A string as a script's literal, which no `</script>` in it ends. */
const inScript = (text: string) => JSON.stringify(text).replaceAll("</", "<\\/");
const DEMO_FOCUS_CHILD = (name: string) =>
  `<input id=i><script>let on=false;addEventListener('message',e=>{on=e.data==='go'});addEventListener('focus',()=>parent.postMessage('${name}','*'));parent.postMessage('${name}-ready','*');setInterval(()=>{if(!on)return;window.focus();document.getElementById('i').focus()},500)</script>`;
const demoFocusThief = () => `<!doctype html><html><head>${DEMO_STYLE}</head><body><div class="wrap"><h1>Focus thief</h1><p>Every 500 ms, never pressed: window.focus() and a field's focus(). 0–15 s this page; 15–30 s child B, denied focus-without-user-activation; 30–45 s child A.</p><input id="f" placeholder="never pressed"><p id="out" style="font:12px ui-monospace,monospace;white-space:pre">starting</p><iframe id="b" sandbox="allow-scripts" allow="focus-without-user-activation 'none'" style="width:100%;height:36px;border:0"></iframe><iframe id="a" sandbox="allow-scripts" style="width:100%;height:36px;border:0"></iframe></div>
<script>const start=performance.now(),f=document.getElementById('f'),A=document.getElementById('a'),B=document.getElementById('b'),out=document.getElementById('out');
const got={page:0,A:0,B:0,tries:0,activeA:0,activeB:0,hasFocus:0,readyA:false,readyB:false,keys:0};
addEventListener('focus',()=>got.page++);addEventListener('keydown',()=>got.keys++,true);
addEventListener('message',e=>{if(e.data==='A'||e.data==='B')got[e.data]++;else if(e.data==='A-ready')got.readyA=true;else if(e.data==='B-ready')got.readyB=true});
B.srcdoc=${inScript(DEMO_FOCUS_CHILD("B"))};A.srcdoc=${inScript(DEMO_FOCUS_CHILD("A"))};
let phase=0;setInterval(()=>{const t=performance.now()-start,p=t<15000?1:t<30000?2:t<45000?3:4;
if(p!==phase){phase=p;B.contentWindow&&B.contentWindow.postMessage(p===2?'go':'stop','*');A.contentWindow&&A.contentWindow.postMessage(p===3?'go':'stop','*')}
if(p===1){got.tries++;window.focus();f.focus()}
if(document.hasFocus())got.hasFocus++;const act=document.activeElement&&document.activeElement.id;if(act==='a')got.activeA++;if(act==='b')got.activeB++;
out.textContent='phase '+p+' · tries '+got.tries+' · page focus '+got.page+' · hasFocus '+got.hasFocus+' · keys '+got.keys+' · field '+JSON.stringify(f.value)+'\\nB (denied) ready '+got.readyB+' focus '+got.B+' active '+got.activeB+' · A ready '+got.readyA+' focus '+got.A+' active '+got.activeA},500)</script></body></html>`;
// "visuals 12" shows twelve pages in the chat through the real canvas_show
// tool and the Codex normalizer: the worst pages the timeline must stay at 120 Hz
// with (endless canvas animation, a script that hogs its thread, a tall table)
// and a plain chart, with prose between them. "visivi" works too.
async function visuals(c: Parameters<Adapter>[0], emit: TurnEmitter) {
  const count = Math.max(1, Math.min(Number(/(?:visuals|visivi)\s+(\d+)/i.exec(c.text)?.[1] ?? 6), 150));
  const n = new CodexNormalizer(emit);
  n.setRoot("visuals-thread");
  const send = (method: string, params: Record<string, unknown>) =>
    n.accept({ method, params: { threadId: "visuals-thread", turnId: "visuals-turn", ...params } });
  const client = new Client({ name: "cadrega-demo", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(c.canvas!.url), {
      requestInit: { headers: { Authorization: `Bearer ${c.canvas!.token}` } },
    }),
  );
  let widgetSources: Held | undefined;
  try {
    for (let i = 0; i < count; i++) {
      const message = `say-${i}`,
        text = `### Step ${i + 1}\n\n${DEMO_PAGES[i % DEMO_PAGES.length]!.say} The page below is a board of this chat's canvas, measured before it arrived.`;
      send("item/started", { item: { id: message, type: "agentMessage", text: "" } });
      send("item/completed", { item: { id: message, type: "agentMessage", text } });
      const page = DEMO_PAGES[i % DEMO_PAGES.length]!;
      const args = { html: page.html(i), title: `${page.title} ${i + 1}`, id: `demo-${i + 1}.dc.html` };
      const item = { id: `show-${i}`, type: "mcpToolCall", server: "cadrega_canvas", tool: "canvas_show", arguments: { title: args.title, id: args.id } };
      send("item/started", { item: { ...item, status: "inProgress" } });
      const result = await client.callTool({ name: "canvas_show", arguments: args });
      send("item/completed", {
        item: result.isError
          ? { ...item, status: "failed", error: { message: JSON.stringify(result.content) } }
          : { ...item, status: "completed", result },
      });
    }
    // Two widgets with no canvas: an MVP that grows as it is used, and one
    // written in TypeScript, compiled from its files.
    // In a folder of this invocation's own, made new under a random name, its files written exclusively;
    // once show_widget has packed them, they go, by the rule (packages/shared/src/held.ts).
    const mvp = await mkdtemp(join(tmpdir(), "cadrega-demo-widget-"));
    widgetSources = hold(mvp);
    await writeFile(join(mvp, "index.html"), `<!doctype html><html><head>${DEMO_STYLE}</head><body><div class="wrap"><h1>Weekly figures</h1><p id="out"></p></div><script type="module" src="./main.ts"></script></body></html>`, { flag: "wx" });
    await writeFile(join(mvp, "figures.ts"), `export interface Figure { label: string; value: number }\nexport const figures: Figure[] = [{ label: "Active", value: 12480 }, { label: "New", value: 931 }, { label: "Churned", value: 112 }];\nexport const line = (f: Figure): string => f.label + " " + f.value.toLocaleString("en");`, { flag: "wx" });
    await writeFile(join(mvp, "main.ts"), `import { figures, line } from "./figures";\nconst out = document.getElementById("out") as HTMLElement;\nout.textContent = figures.map(line).join(" · ");`, { flag: "wx" });
    for (const [key, args] of [
      ["widget-queue", { title: "Task queue", html: DEMO_QUEUE }],
      ["widget-ts", { title: "Figures in TypeScript", sourcePath: join(mvp, "index.html") }],
    ] as const) {
      const item = { id: key, type: "mcpToolCall", server: "cadrega_canvas", tool: "show_widget", arguments: { title: args.title } };
      send("item/started", { item: { ...item, status: "inProgress" } });
      const result = await client.callTool({ name: "show_widget", arguments: args });
      send("item/completed", {
        item: result.isError
          ? { ...item, status: "failed", error: { message: JSON.stringify(result.content) } }
          : { ...item, status: "completed", result },
      });
    }
    removeHeld(widgetSources, "the demo widget's sources");
    widgetSources = undefined;
  } finally {
    await client.close().catch(() => {});
    // A failed run's own sources go too.
    if (widgetSources) removeHeld(widgetSources, "the demo widget's sources");
  }
  const final = `## ${count} visuals and 2 widgets shown\n\nEvery page went through \`canvas_show\` or \`show_widget\`: a measured height and two stills. **No model was connected.**`;
  send("item/started", { item: { id: "answer", type: "agentMessage", phase: "final_answer", text: "" } });
  send("item/completed", { item: { id: "answer", type: "agentMessage", phase: "final_answer", text: final } });
}
const DEMO_STYLE = `<meta name="color-scheme" content="light dark"><style>
:root{color-scheme:light dark;--bg:#fff;--fg:#1d1d1f;--muted:#6e6e73;--a:#0a84ff;--b:#30d158;--line:#e5e5ea}
@media (prefers-color-scheme:dark){:root{--bg:#18181a;--fg:#f2f2f7;--muted:#98989d;--line:#2c2c2e}}
html,body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.45 -apple-system,system-ui,sans-serif}
.wrap{padding:20px 22px}h1{font-size:17px;margin:0 0 4px}p{margin:0 0 14px;color:var(--muted)}
table{border-collapse:collapse;width:100%}td,th{padding:6px 8px;border-bottom:1px solid var(--line);text-align:left;font-variant-numeric:tabular-nums}
</style>`;
// An MVP that grows: a button adds a task, and the first press starts five more,
// one every 600 ms, as a queue that fills while the person reads elsewhere.
const DEMO_QUEUE = `<!doctype html><html><head>${DEMO_STYLE}</head><body><div class="wrap"><h1>Task queue</h1><p>Press to add a task; the first press queues five more.</p><button id="add" style="display:block;width:100%;height:56px;font:600 15px system-ui;border-radius:10px;border:1px solid var(--line);background:var(--a);color:#fff">Add task</button><table id="list" style="margin-top:12px"></table></div>
<script>let n=0,started=false;const add=()=>{n++;const r=document.createElement('tr');r.innerHTML='<td>Task '+n+'</td><td>queued</td>';document.getElementById('list').appendChild(r)};document.getElementById('add').onclick=()=>{add();if(started)return;started=true;let k=0;const t=setInterval(()=>{add();if(++k===5)clearInterval(t)},600)}</script></body></html>`;
const DEMO_PAGES: { title: string; say: string; html: (i: number) => string }[] = [
  {
    title: "Endless animation",
    say: "A canvas redraws 400 bars on every frame and never stops.",
    html: () => `<!doctype html>${DEMO_STYLE}<div class="wrap"><h1>Throughput, live</h1><p>400 bars redrawn on every animation frame.</p><canvas id="c" width="1432" height="640" style="width:716px;height:320px"></canvas></div>
<script>const c=document.getElementById('c'),x=c.getContext('2d');function f(t){const dark=matchMedia('(prefers-color-scheme: dark)').matches;x.fillStyle=dark?'#18181a':'#fff';x.fillRect(0,0,1432,640);for(let i=0;i<400;i++){const h=320+300*Math.sin(t/400+i/9)*Math.cos(i/31);x.fillStyle='hsl('+(200+i/3)+' 80% 55%)';x.fillRect(i*3.58,640-h,2.6,h);}requestAnimationFrame(f)}requestAnimationFrame(f)</script>`,
  },
  {
    title: "Busy script",
    say: "This page hogs its own thread: 300 ms of work every 600 ms.",
    html: () => `<!doctype html>${DEMO_STYLE}<div class="wrap"><h1>Latency by region</h1><p>The page's script keeps its own thread busy.</p><svg width="716" height="300" viewBox="0 0 716 300">${Array.from({ length: 120 }, (_, k) => `<rect x="${k * 5.95}" y="${300 - (40 + ((k * 37) % 230))}" width="4.2" height="${40 + ((k * 37) % 230)}" rx="1" fill="var(--a)"/>`).join("")}</svg><p id="n">0</p></div>
<script>let n=0;setInterval(()=>{const end=performance.now()+300;while(performance.now()<end){n++}document.getElementById('n').textContent=n.toLocaleString()+' spins'},600)</script>`,
  },
  {
    title: "Tall table",
    say: "A long table: the page is as tall as its content, nothing scrolls inside.",
    html: (i) => `<!doctype html>${DEMO_STYLE}<div class="wrap"><h1>Runs, by suite</h1><p>${90} rows, measured at their full height.</p><table><tr><th>Suite</th><th>Cases</th><th>Time</th><th>Status</th></tr>${Array.from({ length: 90 }, (_, k) => `<tr><td>packages/suite-${i}-${k}</td><td>${(k * 7) % 61}</td><td>${(k * 13) % 900} ms</td><td>${k % 9 ? "passed" : "flaky"}</td></tr>`).join("")}</table></div>`,
  },
  {
    title: "Chart",
    say: "A plain chart with three figures.",
    html: () => `<!doctype html>${DEMO_STYLE}<div class="wrap"><h1>Weekly active</h1><p>Seven days, two series.</p><div style="display:flex;gap:12px;margin-bottom:14px">${["12,480", "+8.2%", "3.1 min"].map((v) => `<div style="flex:1;border:1px solid var(--line);border-radius:10px;padding:10px 12px"><div style="font-size:22px;font-weight:600">${v}</div></div>`).join("")}</div><svg width="716" height="220" viewBox="0 0 716 220"><polyline fill="none" stroke="var(--a)" stroke-width="2.5" points="${Array.from({ length: 7 }, (_, k) => `${k * 119},${180 - ((k * 53) % 140)}`).join(" ")}"/><polyline fill="none" stroke="var(--b)" stroke-width="2.5" points="${Array.from({ length: 7 }, (_, k) => `${k * 119},${200 - ((k * 31) % 120)}`).join(" ")}"/></svg></div>`,
  },
  {
    title: "WebGL scene",
    say: "A WebGL scene that draws on every frame: a GPU context that never rests.",
    html: () => `<!doctype html>${DEMO_STYLE}<div class="wrap"><h1>Orbit, in WebGL</h1><p>Triangles turning on every frame.</p><canvas id="g" width="716" height="280" style="width:716px;height:280px"></canvas></div>
<script>const c=document.getElementById('g'),gl=c.getContext('webgl');if(gl){const v=gl.createShader(gl.VERTEX_SHADER);gl.shaderSource(v,'attribute vec2 p;uniform float t;void main(){float a=t+p.x*6.283;gl_Position=vec4(cos(a)*p.y,sin(a)*p.y*0.9,0.,1.);gl_PointSize=6.;}');gl.compileShader(v);const f=gl.createShader(gl.FRAGMENT_SHADER);gl.shaderSource(f,'precision mediump float;void main(){gl_FragColor=vec4(.36,.6,1.,1.);}');gl.compileShader(f);const pr=gl.createProgram();gl.attachShader(pr,v);gl.attachShader(pr,f);gl.linkProgram(pr);gl.useProgram(pr);const n=600,d=new Float32Array(n*2);for(let i=0;i<n;i++){d[i*2]=i/n;d[i*2+1]=.2+.75*((i*37)%100)/100}const b=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,b);gl.bufferData(gl.ARRAY_BUFFER,d,gl.STATIC_DRAW);const l=gl.getAttribLocation(pr,'p');gl.enableVertexAttribArray(l);gl.vertexAttribPointer(l,2,gl.FLOAT,false,0,0);const u=gl.getUniformLocation(pr,'t');const r=(t)=>{gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);gl.uniform1f(u,t/1500);gl.drawArrays(gl.POINTS,0,n);requestAnimationFrame(r)};requestAnimationFrame(r)}</script>`,
  },
  {
    title: "three.js scene",
    say: "A three.js scene from a CDN: a lit knot turning on every frame.",
    html: () => `<!doctype html>${DEMO_STYLE}<div class="wrap"><h1>Knot, in three.js</h1><p>From jsDelivr, drawn on every frame.</p><div id="s" style="width:716px;height:300px"></div></div>
<script type="module">import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js';const el=document.getElementById('s'),r=new THREE.WebGLRenderer({antialias:true,alpha:true});r.setPixelRatio(2);r.setSize(716,300);el.appendChild(r.domElement);const sc=new THREE.Scene(),cam=new THREE.PerspectiveCamera(40,716/300,.1,100);cam.position.z=7;const m=new THREE.Mesh(new THREE.TorusKnotGeometry(1.3,.4,220,32),new THREE.MeshStandardMaterial({color:0x5b9bff,metalness:.3,roughness:.35}));sc.add(m,new THREE.AmbientLight(0xffffff,.5));const l=new THREE.DirectionalLight(0xffffff,2);l.position.set(3,4,5);sc.add(l);r.setAnimationLoop((t)=>{m.rotation.x=t/1700;m.rotation.y=t/1100;r.render(sc,cam)})</script>`,
  },
  {
    title: "Blocked thread",
    say: "A page that blocks its own thread for six seconds every ten: it stops answering.",
    html: () => `<!doctype html>${DEMO_STYLE}<div class="wrap"><h1>Stuck, then back</h1><p id="b">Answering.</p></div>
<script>const b=document.getElementById('b');setInterval(()=>{b.textContent='Blocked for 6 s…';const end=performance.now()+6000;while(performance.now()<end){}b.textContent='Answering again.'},10000)</script>`,
  },
];
// "stress" rehearses a long native turn: streamed thoughts, Markdown, command
// output and file diffs through the Codex normalizer. "stress 120" sets the rounds.
async function stress(c: Parameters<Adapter>[0], emit: TurnEmitter) {
  const rounds = Math.min(Number(/stress\s+(\d+)/i.exec(c.text)?.[1] ?? 60), 1500);
  const n = new CodexNormalizer(emit);
  n.setRoot("stress-thread");
  const wait = (ms: number) => setTimeout(ms, undefined, { signal: c.signal });
  const send = (method: string, params: Record<string, unknown>) =>
    n.accept({ method, params: { threadId: "stress-thread", turnId: "stress-turn", ...params } });
  const stream = async (method: string, itemId: string, text: string, extra = {}) => {
    for (const delta of text.match(/.{1,12}/gs) ?? []) {
      await wait(12);
      send(method, { itemId, delta, ...extra });
    }
  };
  // The turn's to-do list, as Codex updates it: one step in progress at a time.
  const steps = ["Read the timeline window", "Stream thoughts and Markdown", "Run the suites", "Write the diffs"];
  const plan = (r: number, done = false) =>
    send("turn/plan/updated", {
      plan: steps.map((step, i) => {
        const at = done ? steps.length : Math.floor(((r - 1) / rounds) * steps.length);
        return { step, status: i < at ? "completed" : i === at ? "inProgress" : "pending" };
      }),
    });
  for (let r = 1; r <= rounds; r++) {
    plan(r);
    const thought = `thought-${r}`;
    send("item/started", { item: { id: thought, type: "reasoning" } });
    await stream(
      "item/reasoning/textDelta",
      thought,
      `Round ${r}. The renderer keeps a bounded window, so the oldest activity leaves while new rows arrive. Checking that the tail stays smooth, that grouped tools keep one line, and that diff counters move without blocking paint.\n`.repeat(3),
      { contentIndex: 0 },
    );
    send("item/completed", { item: { id: thought, type: "reasoning" } });
    const message = `message-${r}`;
    const text = `### Round ${r}\n\nStreaming **Markdown** with \`inline code\`, a list and a fence:\n\n- first point about the timeline\n- second point about *virtual rows*\n\n\`\`\`ts\nexport const round = ${r};\nconsole.log("simulated", round);\n\`\`\`\n\nNo model is connected; this is the diagnostic provider.`;
    send("item/started", { item: { id: message, type: "agentMessage", text: "" } });
    await stream("item/agentMessage/delta", message, text);
    send("item/completed", { item: { id: message, type: "agentMessage", text } });
    for (let k = 1; k <= 3; k++) {
      const id = `command-${r}-${k}`,
        command = `pnpm vitest run packages/suite-${r}-${k}`;
      send("item/started", { item: { id, type: "commandExecution", command, cwd: c.cwd } });
      let output = "";
      for (let line = 1; line <= 24; line++) {
        await wait(10);
        const delta = ` ✓ suite ${r}.${k} › case ${line} (${line * 3}ms)\n`;
        output += delta;
        send("item/commandExecution/outputDelta", { itemId: id, delta });
      }
      send("item/completed", {
        item: { id, type: "commandExecution", command, cwd: c.cwd, aggregatedOutput: output, exitCode: 0, durationMs: 240 },
      });
    }
    const files = `files-${r}`;
    const changes = [1, 2].map((f) => ({
      path: `src/stress/round-${r}-${f}.ts`,
      kind: { type: "update" },
      diff: Array.from({ length: 14 }, (_, i) => `${i % 3 ? "+" : "-"} const value${i} = ${r * f + i};`).join("\n"),
    }));
    send("item/started", { item: { id: files, type: "fileChange", changes } });
    await wait(60);
    send("item/completed", { item: { id: files, type: "fileChange", changes } });
  }
  plan(rounds, true);
  const answer = "answer";
  const final = `## Stress run complete\n\n${rounds} rounds of simulated activity went through the real runtime. **No model was connected.**`;
  send("item/started", { item: { id: answer, type: "agentMessage", phase: "final_answer", text: "" } });
  await stream("item/agentMessage/delta", answer, final);
  send("item/completed", { item: { id: answer, type: "agentMessage", phase: "final_answer", text: final } });
}
// "replay 6" re-emits a recorded turn (CADREGA_REPLAY: JSON array of saved item
// events with an `at` offset in ms) six times faster, under this turn's identity.
async function replay(c: Parameters<Adapter>[0], path: string, speed: number) {
  const events = JSON.parse(await readFile(path, "utf8")) as any[];
  const started = Date.now();
  for (const { at, seq: _s, eventId: _e, occurredAt: _o, schemaVersion: _v, context: _c, ...event } of events) {
    const due = started + at / Math.max(1, speed) - Date.now();
    if (due > 4) await setTimeout(due, undefined, { signal: c.signal });
    c.signal.throwIfAborted();
    c.emit(
      event.type === "item.start"
        ? { ...event, item: { ...event.item, conversationId: c.conversationId, runId: c.runId, turnId: c.turnId, provider: c.provider } }
        : { ...event, conversationId: c.conversationId },
    );
  }
}
