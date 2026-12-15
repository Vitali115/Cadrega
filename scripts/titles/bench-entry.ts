// The bench's entry (scripts/smoke-titles-real.mjs bundles it): the real title code, its own
// generators (titleCleaners) and environment, on this Mac's default Claude and Codex sign-ins,
// with nothing of a core around it. Each generator is the person's explicit choice.
import { query } from "@anthropic-ai/claude-agent-sdk";
import type { ModelCatalog } from "@cadrega/contracts";
import { JsonRpcProcess } from "../../packages/providers/src/json-rpc";
import { Catalog } from "../../packages/providers/src/catalog";
import { AUTO_TITLE_TIMEOUT_MS, chatDigest, chosenGenerator, titleClaudeEnvironment, titleCleaners, titleEnvironment, writeTitle, type TitleOutcome } from "../../packages/core/src/title-writers";

export async function bench(messages: string[], personEnv: NodeJS.ProcessEnv, root: string, timeoutMs = AUTO_TITLE_TIMEOUT_MS) {
  const env = titleEnvironment(personEnv);
  const full = await new Catalog(root, false, undefined, undefined, env).list(true);
  // Only Claude and Codex here. With no account registry, the default Claude profile is entered as
  // what the bench's caller says it is: a Claude.ai sign-in (the bench removes every ANTHROPIC_*).
  const catalog: ModelCatalog = {
    ...full,
    models: full.models.filter((m) => m.provider === "claude" || m.provider === "codex"),
    accounts: [...(full.accounts ?? []), { id: "claude:default", name: "Claude", provider: "claude", kind: "account", managed: false, enabled: true, state: "connected" }],
  };
  const cleaners = titleCleaners(
    {
      env,
      catalog: async () => catalog,
      claudeEnv: (id) => titleClaudeEnvironment({ instanceId: id, key: id }, env),
      codexLaunch: (id) => ({ instanceId: id, key: id }),
      root,
    },
    { claude: (id) => ({ instanceId: id, key: id }) },
  );
  const choices = (["claude", "codex"] as const).map((provider) => ({ provider, chosen: chosenGenerator(catalog, { provider }) }));
  const rows: Array<{ message: number; provider: string; model?: string; outcome: TitleOutcome; ms: number }> = [];
  try {
    for (const [index, message] of messages.entries())
      for (const { provider, chosen } of choices) {
        if (!chosen.ok) {
          rows.push({ message: index, provider, outcome: { ok: false, kind: "unavailable", reason: chosen.reason }, ms: 0 });
          continue;
        }
        const started = performance.now();
        const outcome = await writeTitle({ chat: { provider }, digest: chatDigest({ first: message }), timeoutMs, choice: { provider } }, { cleaners, catalog: async () => catalog });
        rows.push({ message: index, provider, model: chosen.generator.model, outcome, ms: Math.round(performance.now() - started) });
      }
  } finally {
    for (const c of cleaners) c.close?.();
  }
  return { rows, identity: await identityCost(env, root), accounts: choices.map((c) => ({ provider: c.provider, account: c.chosen.ok ? c.chosen.generator.account : undefined, model: c.chosen.ok ? c.chosen.generator.model : undefined })), errors: full.errors };
}

/**
 * What the identity check adds to a title: the process starts anyway; the check is one more
 * question to it before the text goes (Claude's accountInfo(), Codex's account/read). Five reads
 * each, after the process is up, as the title's own call asks them.
 */
async function identityCost(env: NodeJS.ProcessEnv, root: string) {
  const ms = async (work: () => Promise<unknown>) => {
    const started = performance.now();
    await work();
    return Math.round(performance.now() - started);
  };
  const claude: number[] = [];
  const controller = new AbortController();
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const q = query({
    prompt: (async function* () {
      await held;
    })(),
    options: { cwd: root, env: env as Record<string, string>, model: "haiku", tools: [], allowedTools: [], settingSources: [], strictMcpConfig: true, mcpServers: {}, persistSession: false, maxTurns: 1, abortController: controller },
  });
  try {
    await q.initializationResult();
    for (let i = 0; i < 5; i++) claude.push(await ms(() => q.accountInfo()));
  } finally {
    release();
    controller.abort();
  }
  const codex: number[] = [];
  const rpc = new JsonRpcProcess(env.CADREGA_CODEX_BINARY ?? "codex", ["app-server", "-c", "mcp_servers={}", "-c", "notify=[]", "-c", 'model_provider="openai"'], root, env);
  try {
    await rpc.request("initialize", { clientInfo: { name: "cadrega_3_titles_bench", version: "0.1.0" }, capabilities: { experimentalApi: true } });
    rpc.send({ method: "initialized" });
    for (let i = 0; i < 5; i++) codex.push(await ms(() => rpc.request("account/read", { refreshToken: false })));
  } finally {
    await rpc.dispose();
  }
  return { claude, codex };
}
