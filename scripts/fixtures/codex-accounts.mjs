#!/usr/bin/env node
// Local protocol fixture. No network calls, OAuth credentials or model usage.
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, basename } from "node:path";
const home = process.env.CODEX_HOME;
if (
  !home ||
  !process.env.CADREGA_ACCOUNTS_FIXTURE_ROOT ||
  !home.startsWith(process.env.CADREGA_ACCOUNTS_FIXTURE_ROOT + "/")
)
  throw new Error("Fixture requires an isolated home");
const statePath = join(home, "fixture-state.json");
const state = existsSync(statePath)
  ? JSON.parse(readFileSync(statePath, "utf8"))
  : { connected: basename(home) === "default", threads: {} };
const save = () =>
  writeFileSync(statePath, JSON.stringify(state), { mode: 0o600 });
const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
const notify = (method, params) => send({ method, params });
const account = () =>
  state.connected
    ? {
        type: "chatgpt",
        email: `${basename(home)}@example.test`,
        planType: "plus",
      }
    : null;
let loginTimer;
for await (const line of createInterface({ input: process.stdin })) {
  const m = JSON.parse(line);
  if (m.id === undefined || !m.method) continue;
  const p = m.params ?? {};
  let result = {};
  try {
    switch (m.method) {
      case "account/read":
        result = { account: account(), requiresOpenaiAuth: true };
        break;
      case "account/login/start": {
        const loginId = randomUUID();
        result = {
          type: "chatgpt",
          loginId,
          authUrl: "https://auth.openai.com/authorize?cadrega_fixture=1",
        };
        loginTimer = setTimeout(() => {
          state.connected = true;
          save();
          notify("account/login/completed", { loginId, success: true });
        }, 800);
        break;
      }
      case "account/login/cancel":
        clearTimeout(loginTimer);
        result = { status: "canceled" };
        break;
      case "account/logout":
        state.connected = false;
        save();
        break;
      case "model/list":
        result = {
          data: [
            {
              model: "fixture-codex",
              displayName: "Codex fixture",
              description: "Protocol fixture only",
              isDefault: true,
              supportedReasoningEfforts: [{ reasoningEffort: "high" }],
              defaultReasoningEffort: "high",
            },
          ],
          nextCursor: null,
        };
        break;
      case "thread/start": {
        const id = randomUUID();
        state.threads[id] = [];
        save();
        result = { thread: { id }, model: "fixture-codex" };
        break;
      }
      case "thread/resume": {
        if (!state.threads[p.threadId])
          throw new Error("Thread does not belong to this fixture account");
        result = { thread: { id: p.threadId }, model: "fixture-codex" };
        break;
      }
      case "thread/fork": {
        const source = state.threads[p.threadId];
        if (!source?.includes(p.lastTurnId))
          throw new Error("Wrong account or fork boundary");
        const id = randomUUID();
        state.threads[id] = source.slice(0, source.indexOf(p.lastTurnId) + 1);
        save();
        result = {
          thread: { id, turns: state.threads[id].map((id) => ({ id })) },
        };
        break;
      }
      case "turn/start": {
        if (!state.connected || !state.threads[p.threadId])
          throw new Error("Wrong account");
        const id = randomUUID();
        state.threads[p.threadId].push(id);
        save();
        result = { turn: { id, status: "inProgress" } };
        setTimeout(() => {
          const item = {
            id: randomUUID(),
            type: "agentMessage",
            text: `Risposta fixture da ${basename(home)}`,
          };
          notify("item/started", { threadId: p.threadId, turnId: id, item });
          notify("item/completed", { threadId: p.threadId, turnId: id, item });
          notify("turn/completed", {
            threadId: p.threadId,
            turn: { id, status: "completed" },
          });
        }, 70);
        break;
      }
    }
    send({ id: m.id, result });
  } catch (e) {
    send({ id: m.id, error: { code: -32000, message: e.message } });
  }
}
