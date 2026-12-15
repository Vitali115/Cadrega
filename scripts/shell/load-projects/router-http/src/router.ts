// Un router HTTP senza socket: una richiesta entra, una risposta esce. I parametri nel
// percorso (`/note/:id`), la query, e i middleware attorno a ogni gestore.
export type Request = { method: string; url: string; headers?: Record<string, string>; body?: unknown };
export type Context = Request & { path: string; params: Record<string, string>; query: Record<string, string>; state: Record<string, unknown> };
export type Response = { status: number; headers: Record<string, string>; body: unknown };
export type Handler = (ctx: Context) => Response | Promise<Response>;
export type Middleware = (ctx: Context, next: () => Promise<Response>) => Promise<Response>;

type Route = { method: string; parts: string[]; handler: Handler };

export const json = (status: number, body: unknown): Response => ({ status, headers: { "content-type": "application/json" }, body });

export function splitPath(path: string): string[] {
  return path.split("/").filter((p, i) => i > 0 || p);
}

export class Router {
  routes: Route[] = [];
  middleware: Middleware[] = [];

  use(fn: Middleware): this {
    this.middleware.push(fn);
    return this;
  }

  add(method: string, pattern: string, handler: Handler): this {
    this.routes.push({ method: method.toUpperCase(), parts: splitPath(pattern), handler });
    return this;
  }

  get(pattern: string, handler: Handler): this {
    return this.add("GET", pattern, handler);
  }

  post(pattern: string, handler: Handler): this {
    return this.add("POST", pattern, handler);
  }

  delete(pattern: string, handler: Handler): this {
    return this.add("DELETE", pattern, handler);
  }

  match(method: string, path: string): { route: Route; params: Record<string, string> } | { allowed: string[] } | null {
    const parts = splitPath(path);
    const allowed: string[] = [];
    for (const route of this.routes) {
      if (route.parts.length !== parts.length) continue;
      const params: Record<string, string> = {};
      const fits = route.parts.every((p, i) => {
        if (p.startsWith(":")) {
          params[p.slice(1)] = decodeURIComponent(parts[i]!);
          return true;
        }
        return p === parts[i];
      });
      if (!fits) continue;
      if (route.method === method.toUpperCase()) return { route, params };
      allowed.push(route.method);
    }
    return allowed.length ? { allowed } : null;
  }

  async handle(req: Request): Promise<Response> {
    const url = new URL(req.url, "http://localhost");
    const ctx: Context = { ...req, path: url.pathname, params: {}, query: Object.fromEntries(url.searchParams), state: {} };
    const found = this.match(req.method, ctx.path);
    const handler: Handler = !found
      ? () => json(404, { error: `Nessuna rotta per ${ctx.path}` })
      : "allowed" in found
        ? () => ({ ...json(405, { error: "Metodo non permesso" }), headers: { allow: found.allowed.join(", ") } })
        : (Object.assign(ctx.params, found.params), found.route.handler);
    const chain = this.middleware.reduceRight<() => Promise<Response>>(
      (next, fn) => () => fn(ctx, next),
      async () => handler(ctx),
    );
    try {
      return await chain();
    } catch (error) {
      return json(500, { error: error instanceof Error ? error.message : String(error) });
    }
  }
}
