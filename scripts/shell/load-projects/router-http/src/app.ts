// L'API delle note, in memoria: elenco, lettura, creazione, cancellazione, con un registro
// delle richieste e un controllo del corpo.
import { json, Router, type Middleware } from "./router.ts";

export type Note = { id: number; title: string; text: string; tags: string[]; createdAt: string };

export function createApp(clock: () => Date = () => new Date()) {
  const notes = new Map<number, Note>();
  let nextId = 1;
  const log: string[] = [];

  const logger: Middleware = async (ctx, next) => {
    const started = Date.now();
    const res = await next();
    log.push(`${ctx.method} ${ctx.path} ${res.status} ${Date.now() - started}ms`);
    return res;
  };

  const router = new Router().use(logger);
  router.get("/note", (ctx) => {
    const tag = ctx.query.tag;
    const list = [...notes.values()].filter((n) => !tag || n.tags.includes(tag));
    return json(200, { note: list, totale: list.length });
  });
  router.get("/note/:id", (ctx) => {
    const note = notes.get(Number(ctx.params.id));
    return note ? json(200, note) : json(404, { error: `Nota ${ctx.params.id} non trovata` });
  });
  router.post("/note", (ctx) => {
    const body = ctx.body as Partial<Note> | undefined;
    if (!body || typeof body.title !== "string" || !body.title.trim()) return json(400, { error: "Il titolo è obbligatorio" });
    const note: Note = { id: nextId++, title: body.title.trim(), text: String(body.text ?? ""), tags: Array.isArray(body.tags) ? body.tags.map(String) : [], createdAt: clock().toISOString() };
    notes.set(note.id, note);
    return json(201, note);
  });
  router.delete("/note/:id", (ctx) => (notes.delete(Number(ctx.params.id)) ? json(204, null) : json(404, { error: "Nota non trovata" })));
  router.get("/salute", () => json(200, { ok: true, note: notes.size }));

  return { router, notes, log };
}
