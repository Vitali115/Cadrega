import { DurableObject } from "cloudflare:workers";
import { closed, message, opened, tagsOf, upgrade, woken, type Peer, type Place as HubPlace } from "./hub";
import { attachment, PING, PONG, routeOf, type Attachment, type Match } from "./protocol";
import { configured, isTopic, type Credential } from "./apns";
import { Gateway } from "./push-gateway";
import { PUSH_ENVS, type PushCommand, type PushEnv, type PushHost, type PushOutcome } from "./push-protocol";

/**
 * The relay on Cloudflare (docs/connect.md, «Il relay»; DEPLOY.md): a Worker that only routes, and
 * one Place per room or pairing and a private PushGateway per APNs environment/topic. The objects
 * are made in the jurisdiction `JURISDICTION` names ("eu"): they run and keep their storage there.
 * Sockets use the Hibernation API: an object with nobody talking sleeps, its sockets stay open,
 * and the Computers' keep-alive is answered without waking it.
 *
 * Every request is read by `routeOf` and nothing else; the request's other headers, its client's
 * address and its `cf` facts are never read, and never passed on: an object gets a request rebuilt
 * from the matched route alone. Nothing is logged: no console call in the relay.
 */
interface Env {
  PLACES: DurableObjectNamespace<Place>;
  PUSH?: DurableObjectNamespace<PushGateway>;
  PUSH_ENABLED?: string;
  APNS_TOPIC?: string;
  APNS_PRIVATE_KEY?: string;
  APNS_KEY_ID?: string;
  APNS_TEAM_ID?: string;
  APNS_SANDBOX_PRIVATE_KEY?: string;
  APNS_SANDBOX_KEY_ID?: string;
  APNS_SANDBOX_TEAM_ID?: string;
  /** "eu". Without it no object is made: the relay does not run unrestricted. */
  JURISDICTION?: string;
}

const text = (status: number, body: string) => new Response(body + "\n", { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const match = routeOf(request.method, request.url);
    if (!match) return text(404, "Not found");
    if (!env.JURISDICTION) return text(500, "No jurisdiction: the relay makes no object without one");
    if (match.socket && request.headers.get("upgrade")?.toLowerCase() !== "websocket") return text(426, "WebSocket only");
    // Health is answered by an object, which says the jurisdiction it was made in: the deploy's proof.
    const name = match.place ? `${match.place.kind}:${match.place.id}` : "health";
    const inner = new Request(`https://relay.invalid${match.path}`, match.socket ? { headers: { upgrade: "websocket" } } : {});
    return object(env, env.JURISDICTION, name).fetch(inner);
  },
};

/** The object of this name, made in the jurisdiction given. */
function object(env: Env, jurisdiction: string, name: string) {
  const namespace = env.PLACES.jurisdiction(jurisdiction as DurableObjectJurisdiction);
  return namespace.get(namespace.idFromName(name));
}

function credential(env: Env, target: PushEnv): Credential {
  const sandbox = target === "development";
  return {
    env: target, topic: env.APNS_TOPIC ?? "",
    pem: (sandbox ? env.APNS_SANDBOX_PRIVATE_KEY : env.APNS_PRIVATE_KEY) ?? "",
    kid: (sandbox ? env.APNS_SANDBOX_KEY_ID : env.APNS_KEY_ID) ?? "",
    team: (sandbox ? env.APNS_SANDBOX_TEAM_ID : env.APNS_TEAM_ID) ?? "",
  };
}

function namespace(env: Env) {
  if (env.JURISDICTION !== "eu" || !env.PUSH || !isTopic(env.APNS_TOPIC)) return;
  return env.PUSH.jurisdiction("eu");
}

const gatewayName = (env: Env, target: PushEnv) => `apns:${target}:${env.APNS_TOPIC}`;

function gateway(env: Env, target: PushEnv) {
  const ns = namespace(env);
  return ns?.get(ns.idFromName(gatewayName(env, target)));
}

/** RPC only. Never routed by the public fetch handler. */
export class PushGateway extends DurableObject<Env> {
  private readonly service = new Gateway(this.ctx.storage, {
    equal: (a, b) => crypto.subtle.timingSafeEqual(a, b),
    serial: work => this.ctx.blockConcurrencyWhile(work),
  });

  async command(host: PushHost, request: PushCommand): Promise<PushOutcome> {
    try {
      const expected = namespace(this.env)?.idFromName(gatewayName(this.env, request.env));
      if (!expected || !this.ctx.id.equals(expected)) return { code: "configuration" };
      return await this.service.command(host, request, credential(this.env, request.env), () => this.env.PUSH_ENABLED === "1");
    } catch {
      return { code: "temporary" };
    }
  }

  async invalidateRoom(host: PushHost) {
    await this.service.invalidateRoom(host);
  }

  async alarm() {
    await this.service.alarm();
  }
}

export class Place extends DurableObject<Env> {
  private pending = 0;
  private readonly cache = new WeakMap<WebSocket, Peer>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Answered by the runtime, even while the object sleeps: a keep-alive wakes nothing.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
  }

  /** A socket of this object, as the hub sees it. */
  private peer(ws: WebSocket): Peer {
    let peer = this.cache.get(ws);
    if (!peer)
      this.cache.set(
        ws,
        (peer = {
          get attachment() {
            return ws.deserializeAttachment() as Attachment;
          },
          setAttachment: (state) => ws.serializeAttachment(attachment(state)),
          send: (data) => {
            try {
              ws.send(data);
            } catch {}
          },
          close: (code, reason) => {
            try {
              ws.close(code, reason);
            } catch {}
          },
        }),
      );
    return peer;
  }

  private place(): HubPlace {
    const storage = this.ctx.storage;
    return {
      push: {
        envs: () => this.env.PUSH_ENABLED === "1" && namespace(this.env)
          ? PUSH_ENVS.filter(target => configured(credential(this.env, target))) : [],
        defer: work => this.ctx.waitUntil(work),
        command: async (host, command) => {
          if (this.pending >= (command.t === "push.drop" ? 10 : 8)) return { code: "throttled", retryAfterMs: 1000 };
          const stub = gateway(this.env, command.env);
          if (!stub) return { code: "unavailable" };
          this.pending++;
          try {
            return await stub.command(host, command);
          } finally {
            this.pending--;
          }
        },
        invalidateRoom: async host => {
          await Promise.allSettled(PUSH_ENVS.map(async target => gateway(this.env, target)?.invalidateRoom(host)));
        },
      },
      peers: (tag) => this.ctx.getWebSockets(tag).map((ws) => this.peer(ws)),
      get: async (field) => (await storage.get<string>(field)) ?? undefined,
      put: (field, value) => storage.put(field, value),
      // Everything, the alarm included (compatibility date 2026-11-01: deleteAll deletes the alarm):
      // an object whose storage is empty ceases to exist.
      forget: () => storage.deleteAll(),
      // Written only when it changes: `settle` works it out at every entry point.
      alarm: async (at) => {
        const set = await storage.getAlarm();
        if (at === undefined) {
          if (set !== null) await storage.deleteAlarm();
        } else if (set !== at) await storage.setAlarm(at);
      },
      now: () => Date.now(),
    };
  }

  async fetch(request: Request): Promise<Response> {
    const match: Match | undefined = routeOf(request.method, request.url);
    if (match?.route === "health") return text(200, `ok ${this.ctx.id.jurisdiction ?? "nowhere in particular"}`);
    if (!match?.socket) return text(404, "Not found");
    const place = this.place();
    const answer = await upgrade(place, match);
    if ("status" in answer) return text(answer.status, answer.reason);
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.ctx.acceptWebSocket(server, tagsOf(answer.attachment));
    server.serializeAttachment(attachment(answer.attachment));
    await opened(place, this.peer(server));
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer) {
    await message(this.place(), this.peer(ws), data);
  }

  // The hub answers the close (hub.ts, `closed`: its `end` closes this side too).
  async webSocketClose(ws: WebSocket) {
    await closed(this.place(), this.peer(ws));
  }

  async webSocketError(ws: WebSocket) {
    await closed(this.place(), this.peer(ws));
  }

  async alarm() {
    await woken(this.place());
  }
}
