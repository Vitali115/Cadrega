import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { fork } from "node:child_process";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
await mkdir(".test-data/reports", { recursive: true });
const native = process.env.CADREGA_NATIVE_SMOKE === "1";
const dir = await mkdtemp(join(tmpdir(), "cadrega-composer-")),
  cwd = join(dir, "workspace");
await mkdir(cwd);
let child, ready;
async function start() {
  child = fork(resolve("dist/core/core.mjs"), [], {
    stdio: ["ignore", "ignore", "pipe", "ipc"],
    env: {
      ...process.env,
      CADREGA_DATA_DIR: join(dir, "data"),
      CADREGA_WORKSPACE: cwd,
      CADREGA_PORT: "0",
      CADREGA_DEMO: "1",
    },
  });
  let diagnostic = "";
  child.stderr.on("data", (c) => (diagnostic = (diagnostic + c).slice(-8000)));
  ready = await new Promise((r, j) => {
    child.once("message", r);
    child.once("error", j);
    child.once("exit", (code) =>
      j(new Error(`Core exited ${code}: ${diagnostic}`)),
    );
  });
}
async function rpc(command) {
  const r = await fetch(ready.url + "/rpc", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${ready.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
  });
  const d = await r.json();
  if (d.error) throw new Error(d.error);
  return d.result;
}
async function stop() {
  const ended = new Promise((r) => child.once("exit", r));
  child.kill("SIGTERM");
  await ended;
}
const report = { date: new Date().toISOString(), checks: [], native: [] };
try {
  await start();
  const content = "CADREGA_ATTACHMENT_73\n",
    upload = await fetch(ready.url + "/attachments?name=context.txt", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ready.token}`,
        "Content-Type": "text/plain",
      },
      body: content,
    }),
    file = (await upload.json()).result;
  assert.ok(file.id);
  assert.equal(
    (await fetch(ready.url + "/attachments/" + file.id)).status,
    401,
  );
  const c = await rpc({ method: "conversation.create", provider: "demo", cwd });
  await rpc({
    method: "run.start",
    conversationId: c.id,
    text: "",
    attachments: [file.id],
  });
  await rpc({ method: "run.cancel", conversationId: c.id });
  for (let i = 0; i < 50; i++) {
    if (
      !(await rpc({ method: "bootstrap" })).conversations.find(
        (x) => x.id === c.id,
      ).runId
    )
      break;
    await delay(50);
  }
  const loadout = {
    slots: [
      { provider: "codex", model: "test-model", effort: "high", fast: true },
      null,
      null,
      null,
      null,
    ],
    defaultSlot: 0,
  };
  await rpc({ method: "loadout.save", loadout });
  await stop();
  await start();
  const page = await rpc({ method: "timeline.page", conversationId: c.id });
  assert.equal(page.items[0].attachments[0].id, file.id);
  assert.deepEqual(await rpc({ method: "loadout.get" }), loadout);
  const downloaded = await fetch(ready.url + "/attachments/" + file.id, {
    headers: { Authorization: `Bearer ${ready.token}` },
  });
  assert.equal(await downloaded.text(), content);
  const history = await rpc({
    method: "history",
    conversationId: c.id,
    action: "show",
    itemId: page.items[0].id,
  });
  assert.ok(history.attachments[0].path.endsWith("/content/context.txt"));
  report.checks.push(
    "Uploads require authentication; attachment-only messages, file bytes and model presets survive restart; scoped history exposes attachment paths.",
  );
  if (native) {
    const catalog = await rpc({ method: "models.list" });
    assert.ok(catalog.models.some((m) => m.provider === "codex"));
    assert.ok(catalog.models.some((m) => m.provider === "claude"));
    for (const provider of ["codex", "claude"]) {
      const m = catalog.models.find(
          (m) => m.provider === provider && m.isDefault,
        ),
        conversation = await rpc({
          method: "conversation.create",
          provider,
          cwd,
        });
      const crc32 = (bytes) => {
        let c = 0xffffffff;
        for (const b of bytes) {
          c ^= b;
          for (let k = 0; k < 8; k++)
            c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
        }
        return (c ^ 0xffffffff) >>> 0;
      };
      const chunk = (name, data) => {
        const body = Buffer.concat([Buffer.from(name), data]),
          length = Buffer.alloc(4),
          crc = Buffer.alloc(4);
        length.writeUInt32BE(data.length);
        crc.writeUInt32BE(crc32(body));
        return Buffer.concat([length, body, crc]);
      };
      const header = Buffer.alloc(13);
      header.writeUInt32BE(32, 0);
      header.writeUInt32BE(32, 4);
      header[8] = 8;
      header[9] = 2;
      const pixels = Buffer.alloc(32 * (1 + 32 * 3));
      for (let y = 0; y < 32; y++)
        for (let x = 0; x < 32; x++) {
          const p = y * 97 + 1 + x * 3;
          pixels[p] = 40;
          pixels[p + 1] = 180;
          pixels[p + 2] = 60;
        }
      const svgColor = Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk("IHDR", header),
        chunk("IDAT", deflateSync(pixels)),
        chunk("IEND", Buffer.alloc(0)),
      ]);
      const imageUpload = await fetch(
          ready.url + "/attachments?name=image.png",
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${ready.token}`,
              "Content-Type": "image/png",
            },
            body: svgColor,
          },
        ),
        image = (await imageUpload.json()).result;
      const selection = {
        provider,
        model: m.model,
        effort: m.efforts.includes("low") ? "low" : m.effort,
        fast: provider === "codex" && !!m.fastTier,
      };
      const { runId } = await rpc({
        method: "run.start",
        conversationId: conversation.id,
        text: "This is a Cadrega image input integration test. Inspect the attached image and state its solid color as COLOR_RED, COLOR_GREEN, COLOR_BLUE or COLOR_WHITE. Do not use tools, modify files or access other services.",
        attachments: [image.id],
        selection,
      });
      let state = "running";
      for (let i = 0; i < 180; i++) {
        await delay(500);
        const b = await rpc({ method: "bootstrap" }),
          c = b.conversations.find((x) => x.id === conversation.id);
        for (const approval of b.approvals)
          await rpc({
            method: "approval.resolve",
            id: approval.id,
            allow: false,
          });
        state = c.state;
        if (!c.runId) break;
      }
      const items = (
          await rpc({
            method: "timeline.page",
            conversationId: conversation.id,
            limit: 100,
          })
        ).items.filter((i) => i.runId === runId),
        answer = items
          .filter((i) => i.kind === "assistant")
          .map((i) => i.text)
          .join("\n");
      const result = {
        tools: items.filter((i) => i.kind === "tool").length,
        provider,
        selection,
        state,
        answer,
        errors: items.filter((i) => i.status === "failed").map((i) => i.text),
      };
      report.native.push(result);
      console.log(JSON.stringify(result));
      assert.equal(state, "completed");
      assert.equal(result.tools, 0);
      assert.match(answer, /COLOR_GREEN/);
      assert.doesNotMatch(answer, /API Error|could not be processed|removed/i);
    }
  }
  console.log(JSON.stringify({ checks: report.checks }));
} finally {
  await writeFile(
    ".test-data/reports/composer-smoke.json",
    JSON.stringify(report, null, 2) + "\n",
  );
  if (child?.exitCode === null) await stop();
}
