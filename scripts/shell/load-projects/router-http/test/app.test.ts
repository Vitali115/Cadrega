import { test } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.ts";

const at = () => new Date("2026-11-03T09:00:00Z");

test("crea, legge, filtra e cancella una nota", async () => {
  const { router, log } = createApp(at);
  const created = await router.handle({ method: "POST", url: "/note", body: { title: " Spesa ", tags: ["casa"] } });
  assert.equal(created.status, 201);
  assert.deepEqual(created.body, { id: 1, title: "Spesa", text: "", tags: ["casa"], createdAt: "2026-11-03T09:00:00.000Z" });
  assert.equal((await router.handle({ method: "GET", url: "/note?tag=lavoro" })).body.totale, 0);
  assert.equal((await router.handle({ method: "DELETE", url: "/note/1" })).status, 204);
  assert.equal((await router.handle({ method: "GET", url: "/note/1" })).status, 404);
  assert.equal(log.length, 4);
});

test("il titolo è obbligatorio", async () => {
  const { router } = createApp(at);
  assert.equal((await router.handle({ method: "POST", url: "/note", body: { text: "x" } })).status, 400);
});
