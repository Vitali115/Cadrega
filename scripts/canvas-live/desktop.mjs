import { requireElectronEntry } from "../electron-entry.cjs";
requireElectronEntry("This check is disabled until it has a shielded launcher");
import { app, BrowserWindow } from "electron";
import { BrowserHost } from "../../apps/desktop/browser-host.ts";
import { WindowHost } from "../../apps/desktop/app-host.ts";
import { connectBrowserProcess } from "../../apps/desktop/browser-process.ts";
import { fork } from "node:child_process";
import { mkdir, readFile, writeFile, readdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import {
  CanvasRenderer,
  connectCanvasRenderer,
} from "../../apps/desktop/canvas-renderer.ts";
import {
  fixture,
  creationPrompt,
  resumePrompt,
  reviewPrompt,
} from "./fixture.mjs";
import {
  experienceFixture,
  experiencePrompt,
  experienceOracle,
} from "./experience.mjs";
import {
  concurrencyFixture,
  concurrencyPrompt,
  concurrencyOracle,
} from "./concurrency.mjs";
const concurrency = process.env.CADREGA_CANVAS_SUITE === "concurrency";
const experience = process.env.CADREGA_CANVAS_SUITE === "experience";
const root = process.env.CADREGA_CANVAS_LIVE_DIR;
const active = new Set();
let core, ready, host, hostWindow, rendererMeter;
const renderer = new CanvasRenderer();
const report = {
  startedAt: new Date().toISOString(),
  root,
  matrix: [],
  events: [],
  oracles: [],
};
const log = (event) => {
  report.events.push({ at: new Date().toISOString(), ...event });
  console.log(JSON.stringify(event));
};
let writes = Promise.resolve();
const persist = () => {
  const data = JSON.stringify(report, null, 2),
    state = JSON.stringify({
      active: [...active],
      at: new Date().toISOString(),
    });
  return (writes = writes
    .catch(() => {})
    .then(async () => {
      await writeFile(join(root, "report.json"), data);
      await writeFile(join(root, "state.json"), state);
    }));
};
const phase = async (name, on) => {
  on ? active.add(name) : active.delete(name);
  await persist();
};
const rpc = async (command) => {
  const response = await fetch(ready.url + "/rpc", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${ready.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
    signal: AbortSignal.timeout(
      command.method === "canvas.check" ? 90000 : 30000,
    ),
  });
  const data = await response.json();
  if (data.error) throw Error(data.error);
  return data.result;
};
async function timeline(id) {
  let before;
  const all = [];
  for (let p = 0; p < 30; p++) {
    const page = await rpc({
      method: "timeline.page",
      conversationId: id,
      limit: 100,
      ...(before ? { before } : {}),
    });
    all.push(...page.items);
    if (!page.before) break;
    before = page.before;
  }
  return all.sort((a, b) => a.order - b.order);
}
async function turn(row, stage, text, timeoutMs = 600000) {
  const label = `${stage}:${row.key ?? row.provider}`;
  await phase(label, true);
  const started = Date.now();
  await writeFile(join(row.cwd, `${stage}-prompt.md`), text);
  log({ event: "turn-start", provider: row.provider, key: row.key, stage });
  let runId;
  try {
    ({ runId } = await rpc({
      method: "run.start",
      conversationId: row.conversationId,
      text,
    }));
    let last = "",
      settledSince = 0,
      state;
    while (Date.now() - started < timeoutMs) {
      const boot = await rpc({ method: "bootstrap" });
      const c = boot.conversations.find((c) => c.id === row.conversationId);
      if (concurrency)
        report.peakRunningConversations = Math.max(
          report.peakRunningConversations ?? 0,
          boot.conversations.filter((c) => c.runId && c.state === "running")
            .length,
        );
      state = c.state;
      for (const a of boot.approvals.filter(
        (a) => a.conversationId === row.conversationId,
      )) {
        log({
          event: "unexpected-approval",
          provider: row.provider,
          key: row.key,
          title: a.title,
        });
        await rpc({ method: "approval.resolve", id: a.id, allow: false });
      }
      const executions = await rpc({
        method: "executions.list",
        conversationId: row.conversationId,
      });
      const pending = executions.filter((e) =>
        ["running", "queued", "waiting", "pending"].includes(e.status),
      );
      if (!c.runId && !pending.length) {
        if (!settledSince) settledSince = Date.now();
        if (Date.now() - settledSince > 3500) break;
      } else settledSince = 0;
      const page = await rpc({
        method: "timeline.page",
        conversationId: row.conversationId,
        limit: 12,
      });
      const latest = page.items.at(-1);
      const key = latest?.id + ":" + latest?.status;
      if (key !== last) {
        last = key;
        log({
          event: "activity",
          provider: row.provider,
          key: row.key,
          stage,
          state,
          title: latest?.title,
          kind: latest?.kind,
          status: latest?.status,
          agents: executions.length,
        });
      }
      await delay(1500);
    }
    const boot = await rpc({ method: "bootstrap" });
    const c = boot.conversations.find((c) => c.id === row.conversationId);
    if (c.runId) {
      await rpc({ method: "run.cancel", conversationId: row.conversationId });
      state = "timeout";
      await delay(1000);
    }
    const items = await timeline(row.conversationId);
    await writeFile(
      join(root, `${row.key ?? row.provider}-${stage}-timeline.json`),
      JSON.stringify(items, null, 2),
    );
    const turns = await rpc({
      method: "turns.list",
      conversationId: row.conversationId,
    });
    const native = turns.find((t) => t.runId === runId);
    const result = {
      stage,
      runId,
      state,
      durationMs: Date.now() - started,
      effectiveModel: native?.effectiveModel,
      native: native?.native,
      sessionBindingId: native?.sessionBindingId,
      answer: items
        .filter((i) => i.runId === runId && i.kind === "assistant" && !i.agent)
        .map((i) => i.text)
        .join("\n"),
      errors: items
        .filter(
          (i) =>
            i.runId === runId && (i.status === "failed" || i.kind === "notice"),
        )
        .map((i) => ({ title: i.title, text: i.text?.slice(-3000) })),
      executions: await rpc({
        method: "executions.list",
        conversationId: row.conversationId,
      }),
    };
    row.turns.push(result);
    log({
      event: "turn-end",
      provider: row.provider,
      key: row.key,
      stage,
      state,
      durationMs: result.durationMs,
      agents: result.executions.length,
    });
    return result;
  } catch (e) {
    const result = {
      stage,
      runId,
      error: String(e),
      durationMs: Date.now() - started,
    };
    row.turns.push(result);
    log({
      event: "turn-error",
      provider: row.provider,
      key: row.key,
      stage,
      error: String(e),
    });
    return result;
  } finally {
    await phase(label, false);
  }
}
async function oracle(row, stage) {
  const label = `oracle:${row.provider}`;
  await phase(label, true);
  try {
    const a = await rpc({ method: "canvas.get", id: row.artifactId });
    const access = await rpc({ method: "canvas.access" });
    await writeFile(
      join(root, `${row.provider}-${stage}-artifact.json`),
      JSON.stringify(a, null, 2),
    );
    const entry = {
      provider: row.provider,
      key: row.key,
      stage,
      version: `${a.revision}:${a.assetRevision}`,
      boardCount: Object.keys(a.config.boards).length,
      noteCount: Object.keys(a.config.notes).length,
      ghostAbsent: !a.config.notes["rollback-ghost"],
      staleTitleAbsent: !JSON.stringify(a.config).includes(
        "STALE_SHOULD_NOT_APPEAR",
      ),
      distinctVariant:
        !!a.assets["planner.html"] &&
        !!a.assets["alternativa.html"] &&
        a.assets["planner.html"].sha256 !== a.assets["alternativa.html"].sha256,
      notesPresent: Array.from({ length: 6 }, (_, i) => `brief-${i + 1}`).every(
        (id) => !!a.config.notes[id],
      ),
      resumed: a.config.notes["brief-1"]?.text.includes("Ripresa verificata"),
      coordination: a.config.coordination,
      renderings: [],
    };
    for (const [label, options] of [
      ["page", { page: "main", viewport: { width: 1440, height: 1000 } }],
      [
        "desktop",
        {
          boardId: "planner.html",
          viewport: { width: 1200, height: 800 },
          steps: [
            { action: "click", selector: "#filter-deliveries" },
            {
              action: "assert",
              selector: "#status",
              text: "Consegne: 2",
              visible: true,
            },
            { action: "click", selector: "#filter-all" },
            {
              action: "type",
              selector: "#job-title",
              text: "Matrix objective",
            },
            { action: "press", key: "Enter" },
            {
              action: "assert",
              selector: "#confirmation",
              text: "Creato: Matrix objective",
              visible: true,
            },
          ],
        },
      ],
      [
        "mobile",
        { boardId: "planner.html", viewport: { width: 390, height: 844 } },
      ],
      [
        "variant",
        {
          boardId: "alternativa.html",
          viewport: { width: 1200, height: 800 },
          steps: [
            { action: "click", selector: "#filter-deliveries" },
            {
              action: "assert",
              selector: "#status",
              text: "Consegne: 2",
              visible: true,
            },
          ],
        },
      ],
    ])
      try {
        const result = await renderer.render(randomUUID(), {
          artifact: a,
          options: {
            artifactId: a.id,
            theme: "dark",
            settleMs: 100,
            screenshot: true,
            ...options,
          },
          origin: ready.url,
          assetKey:
            typeof access === "string"
              ? access
              : (access.key ?? access.assetKey),
        });
        const { image, ...facts } = result;
        const path = join(root, `${row.provider}-${stage}-${label}.png`);
        if (image) await writeFile(path, Buffer.from(image, "base64"));
        entry.renderings.push({ label, ...facts, screenshot: path });
      } catch (e) {
        entry.renderings.push({ label, error: String(e) });
      }
    report.oracles.push(entry);
    log({
      event: "oracle",
      provider: row.provider,
      key: row.key,
      stage,
      boards: entry.boardCount,
      notes: entry.noteCount,
      distinctVariant: entry.distinctVariant,
      results: entry.renderings.map((r) => ({
        label: r.label,
        passed: r.passed,
        error: r.error,
        overlaps: r.overlaps?.length,
      })),
    });
  } finally {
    await phase(label, false);
  }
}
async function disk(path) {
  let bytes = 0,
    files = 0;
  for (const e of await readdir(path, { withFileTypes: true })) {
    const p = join(path, e.name);
    if (e.isDirectory()) {
      const r = await disk(p);
      bytes += r.bytes;
      files += r.files;
    } else if (e.isFile()) {
      bytes += (await stat(p)).size;
      files++;
    }
  }
  return { bytes, files };
}
async function main() {
  app.setPath("userData", join(root, "electron"));
  app.setName("Cadrega Canvas live matrix");
  app.on("window-all-closed", () => {});
  await app.whenReady();
  hostWindow = new BrowserWindow({
    show: false,
    webPreferences: {
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
    },
  });
  host = new BrowserHost(new WindowHost(hostWindow), join(root, "electron"));
  try {
    core = fork(resolve("dist/core/canvas-live-core.mjs"), [], {
      execPath: process.execPath,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
        CADREGA_DESKTOP_BROWSER: "1",
        CADREGA_DATA_DIR: join(root, "data"),
        CADREGA_WORKSPACE: root,
        CADREGA_BOTS_DIR: join(root, "bots"),
        CADREGA_PORT: "0",
        CADREGA_DEMO: "0",
      },
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    });
    let errors = "";
    core.stderr.on("data", (c) => (errors = (errors + c).slice(-6000)));
    connectCanvasRenderer(core, renderer);
    connectBrowserProcess(core, () => host);
    ready = await new Promise((ok, fail) => {
      core.on("message", (m) => {
        if (m.type === "ready") ok(m);
      });
      core.once("error", fail);
      core.once("exit", (code) =>
        fail(Error(`core exited ${code}: ${errors}`)),
      );
    });
    await writeFile(join(root, "ready.json"), JSON.stringify(ready), {
      mode: 0o600,
    });
    const catalog = await rpc({ method: "models.list" });
    report.catalog = catalog;
    await writeFile(
      join(root, "catalog.json"),
      JSON.stringify(catalog, null, 2),
    );
    log({
      event: "catalog",
      models: catalog.models
        .filter((m) => m.isDefault)
        .map((m) => ({
          provider: m.provider,
          model: m.model,
          effort: m.effort,
        })),
      errors: catalog.errors,
    });
    report.renderer = {
      peakActive: 0,
      peakQueued: 0,
      peakJobs: 0,
      capacity: renderer.diagnostics().capacity,
    };
    rendererMeter = setInterval(() => {
      const d = renderer.diagnostics();
      report.renderer.peakActive = Math.max(
        report.renderer.peakActive,
        d.active,
      );
      report.renderer.peakQueued = Math.max(
        report.renderer.peakQueued,
        d.queued,
      );
      report.renderer.peakJobs = Math.max(report.renderer.peakJobs, d.jobs);
    }, 50);
    await phase("idle-before", true);
    await delay(12000);
    await phase("idle-before", false);
    const loadout = JSON.parse(
      await readFile(resolve(".cadrega/loadout.json"), "utf8").catch(
        () => "{}",
      ),
    );
    let sharedArtifact;
    const providers = concurrency
      ? Array.from({ length: 10 }, (_, i) => ["codex", "claude", "grok"][i % 3])
      : (process.env.CADREGA_CANVAS_PROVIDERS ?? "codex,claude,grok").split(
          ",",
        );
    for (const [index, provider] of providers.entries()) {
      const preferred = concurrency
        ? {
            model: provider === "codex" ? "gpt-6-luna" : "default",
            effort: "medium",
          }
        : loadout.slots?.find((s) => s?.provider === provider);
      const model =
        catalog.models.find(
          (m) =>
            m.provider === provider &&
            (m.model === preferred?.model ||
              (preferred?.model === "default" && m.isDefault)),
        ) ??
        catalog.models.find((m) => m.provider === provider && m.isDefault) ??
        catalog.models.find((m) => m.provider === provider);
      if (!model) {
        report.matrix.push({
          provider,
          unavailable: catalog.errors[provider] ?? "not in native catalog",
          turns: [],
        });
        continue;
      }
      const key = concurrency ? `${provider}-${index + 1}` : provider;
      const row = {
        key,
        index,
        shared: concurrency && index >= 7,
        provider,
        model: model.model,
        effort: preferred?.effort ?? model.effort ?? "",
        cwd: join(root, key),
        turns: [],
      };
      await fixture(row.cwd);
      if (experience) await experienceFixture(row.cwd);
      if (concurrency) await concurrencyFixture(row);
      const a =
        (row.shared && sharedArtifact) ||
        (await rpc({
          method: "canvas.create",
          title: `Canvas live ${key}`,
          config: {
            v: 3,
            title: `Canvas live ${key}`,
            pages: [{ id: "main", name: "Agenda operativa" }],
          },
        }));
      row.artifactId = a.id;
      if (row.shared) sharedArtifact = a;
      if (experience) {
        row.humanObservedVersion = `${a.revision}:${a.assetRevision}`;
        await rpc({
          method: "canvas.context",
          input: {
            artifactId: a.id,
            baseVersion: row.humanObservedVersion,
            patch: {
              tokenSets: [
                { id: "studio", values: { accent: "#315c41", space: 16 } },
              ],
              assignments: [
                {
                  target: { kind: "page", id: "main" },
                  value: {
                    owner: "Tu",
                    brief:
                      "Confrontare proposte leggibili e azioni raggiungibili su desktop e mobile.",
                    tokenSet: "studio",
                  },
                },
              ],
              feedback: [
                {
                  id: "human-request",
                  value: {
                    target: { kind: "page", id: "main" },
                    text: "Controlla anche il pulsante dopo lo scorrimento.",
                    author: "Tu",
                    observedVersion: row.humanObservedVersion,
                    status: "open",
                  },
                },
              ],
            },
          },
        });
      }
      const c = await rpc({
        method: "conversation.create",
        cwd: row.cwd,
        provider,
        title: `Canvas live matrix · ${key}`,
        permissions: { [provider]: "fullAccess" },
      });
      row.conversationId = c.id;
      await rpc({
        method: "conversation.configure",
        conversationId: c.id,
        provider,
        model: row.model,
        effort: row.effort,
      });
      report.matrix.push(row);
    }
    await persist();
    if (concurrency) {
      report.suite = "concurrency";
      report.revision = process.env.CADREGA_CANVAS_REVISION;
      await Promise.all(
        report.matrix
          .filter((r) => r.conversationId)
          .map((row) =>
            turn(row, "concurrency", concurrencyPrompt(row), 480000),
          ),
      );
      await phase("oracle-burst", true);
      // All ten checks start together: 40 actual render jobs through the shared pool.
      report.burst = await Promise.all(
        report.matrix
          .filter((r) => r.conversationId)
          .map(async (row) => {
            try {
              return await concurrencyOracle(row, rpc, true);
            } catch (error) {
              return { key: row.key, error: String(error) };
            }
          }),
      );
      await phase("oracle-burst", false);
      // Independent completion check, outside artificial saturation, keeps queue failures separate.
      await phase("oracle-steady", true);
      for (const row of report.matrix.filter((r) => r.conversationId)) {
        try {
          report.oracles.push(await concurrencyOracle(row, rpc));
        } catch (error) {
          report.oracles.push({ key: row.key, error: String(error) });
        }
      }
      await phase("oracle-steady", false);
      report.passed =
        report.matrix.length === 10 &&
        report.matrix.every((r) => r.turns[0]?.state === "completed") &&
        [report.burst, report.oracles].every(
          (rows) =>
            rows.length === 10 &&
            rows.every(
              (r) =>
                r.ownBoardsPresent &&
                r.ownNotePresent &&
                r.distinctSources &&
                r.checks?.passed,
            ),
        );
      if (!report.passed) process.exitCode = 1;
      await persist();
      await Promise.all(
        report.matrix
          .filter((r) => r.turns[0]?.state === "completed")
          .map((row) =>
            turn(
              row,
              "concurrency-review",
              reviewPrompt(
                JSON.stringify({
                  steady: report.oracles.find((r) => r.key === row.key),
                  burst: report.burst.find((r) => r.key === row.key),
                }),
              ),
              180000,
            ),
          ),
      );
      report.diskFinal = await disk(join(root, "data"));
      return;
    }
    if (experience) {
      report.suite = "experience";
      await Promise.all(
        report.matrix
          .filter((r) => r.conversationId)
          .map(async (row) => {
            await turn(row, "experience", experiencePrompt(row), 480000);
            try {
              report.oracles.push(await experienceOracle(row, rpc));
            } catch (error) {
              report.oracles.push({
                provider: row.provider,
                key: row.key,
                stage: "experience",
                error: String(error),
              });
            }
            await persist();
          }),
      );
      // Advice is requested only after the observed work, using the same native session.
      await Promise.all(
        report.matrix
          .filter((r) => r.turns[0]?.state === "completed")
          .map((row) =>
            turn(
              row,
              "experience-review",
              reviewPrompt(
                JSON.stringify(
                  report.oracles.find((r) => r.provider === row.provider),
                ),
              ),
              180000,
            ),
          ),
      );
      report.diskFinal = await disk(join(root, "data"));
      return;
    }
    await Promise.all(
      report.matrix
        .filter((r) => r.conversationId)
        .map(async (row) => {
          await turn(row, "creation", creationPrompt(row));
          await oracle(row, "creation");
        }),
    );
    // Resume is still execution round one; no retrospective recommendations yet.
    await Promise.all(
      report.matrix
        .filter((r) => r.conversationId && r.turns[0]?.state === "completed")
        .map(async (row) => {
          await turn(row, "resume", resumePrompt(row), 360000);
          await oracle(row, "resume");
        }),
    );
    await phase("idle-after-round1", true);
    report.diskAfterRound1 = await disk(join(root, "data"));
    await persist();
    log({ event: "round1-complete", report: join(root, "report.json") });
    const seen = new Set();
    let shutdown = false;
    const until = Date.now() + 30 * 60 * 1000;
    while (!shutdown && Date.now() < until) {
      const command = await readFile(join(root, "control.json"), "utf8")
        .then(JSON.parse)
        .catch(() => null);
      if (command?.id && !seen.has(command.id)) {
        seen.add(command.id);
        await phase("idle-after-round1", false);
        if (command.action === "stop") shutdown = true;
        else if (command.action === "review")
          await Promise.all(
            report.matrix
              .filter(
                (r) =>
                  r.conversationId &&
                  (
                    command.providers ?? report.matrix.map((r) => r.provider)
                  ).includes(r.provider),
              )
              .map((row) =>
                turn(
                  row,
                  `review-${command.id}`,
                  reviewPrompt(
                    command.summary ??
                      "Usa gli esiti effettivi della tua sessione.",
                  ),
                  240000,
                ),
              ),
          );
        else if (command.action === "retry") {
          const row = report.matrix.find(
            (r) => r.provider === command.provider,
          );
          if (row) {
            await turn(row, `retry-${command.id}`, command.text, 600000);
            await oracle(row, `retry-${command.id}`);
          }
        }
        log({ event: "control-complete", id: command.id });
        await persist();
        if (!shutdown) await phase("idle-after-round1", true);
      }
      if (!shutdown) await delay(1500);
    }
    await phase("idle-after-round1", false);
    report.diskFinal = await disk(join(root, "data"));
  } catch (error) {
    report.error = String(error);
    log({ event: "fatal", error: String(error) });
    process.exitCode = 1;
  } finally {
    clearInterval(rendererMeter);
    renderer.close();
    await host?.close();
    if (hostWindow && !hostWindow.isDestroyed()) hostWindow.destroy();
    if (core && core.exitCode === null) {
      const closed = new Promise((r) => core.once("exit", r));
      core.kill("SIGTERM");
      const force = setTimeout(() => core.kill("SIGKILL"), 10000);
      await closed;
      clearTimeout(force);
    }
    await phase("after-core-close", true);
    await delay(10000);
    await phase("after-core-close", false);
    report.endedAt = new Date().toISOString();
    await persist();
    app.exit(process.exitCode ?? 0);
  }
}
void main().catch((error) => {
  console.error(error);
  app.exit(1);
});
