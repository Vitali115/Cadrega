import { test } from "node:test";
import assert from "node:assert/strict";
import { json, Router } from "../src/router.ts";

test("parametri e query", async () => {
  const r = new Router().get("/utenti/:id/ordini/:ordine", (ctx) => json(200, { ...ctx.params, ...ctx.query }));
  const res = await r.handle({ method: "GET", url: "/utenti/7/ordini/a%20b?pagina=2" });
  assert.deepEqual(res.body, { id: "7", ordine: "a b", pagina: "2" });
});

test("la barra finale non cambia la rotta", async () => {
  const r = new Router().get("/note", () => json(200, "ok"));
  assert.equal((await r.handle({ method: "GET", url: "/note/" })).status, 200);
});

test("404 e 405 con l'intestazione allow", async () => {
  const r = new Router().get("/note", () => json(200, "ok")).post("/note", () => json(201, "ok"));
  assert.equal((await r.handle({ method: "GET", url: "/altro" })).status, 404);
  const res = await r.handle({ method: "DELETE", url: "/note" });
  assert.equal(res.status, 405);
  assert.equal(res.headers.allow, "GET, POST");
});

test("i middleware avvolgono il gestore in ordine", async () => {
  const seen: string[] = [];
  const r = new Router()
    .use(async (_ctx, next) => (seen.push("a"), next()))
    .use(async (_ctx, next) => (seen.push("b"), next()))
    .get("/", () => (seen.push("h"), json(200, null)));
  await r.handle({ method: "GET", url: "/" });
  assert.deepEqual(seen, ["a", "b", "h"]);
});

test("un errore nel gestore è un 500", async () => {
  const r = new Router().get("/", () => {
    throw new Error("rotto");
  });
  assert.deepEqual(await r.handle({ method: "GET", url: "/" }), json(500, { error: "rotto" }));
});
