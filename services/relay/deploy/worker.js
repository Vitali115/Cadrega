var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// src/worker.ts
import { DurableObject } from "cloudflare:workers";

// src/protocol.ts
var PARAMS = {
  /** A Computer's room: 32 random bytes it chose, base64url. */
  room: /^[A-Za-z0-9_-]{43}$/,
  /** One window's connection in a room, chosen by the relay: 16 random bytes, base64url. */
  conn: /^[A-Za-z0-9_-]{22}$/,
  /** A pairing: SHA-256 of its code, base64url. The code itself never reaches the relay. */
  pairing: /^[A-Za-z0-9_-]{43}$/
};
var ROUTES = [
  { id: "health", path: "/v1/health", socket: false, why: "is the relay up (DEPLOY.md)" },
  { id: "room.host", path: "/v1/rooms/:room/host", socket: true, why: "a Computer's control socket: proves the room key, hears that a window came" },
  { id: "room.connect", path: "/v1/rooms/:room/connect", socket: true, why: "a window's carrier: enters with its ticket, then sealed bytes" },
  { id: "room.accept", path: "/v1/rooms/:room/accept/:conn", socket: true, why: "the Computer's end of one window's carrier" },
  { id: "pairing.host", path: "/v1/pairings/:pairing/host", socket: true, why: "the Computer that shows a code" },
  { id: "pairing.client", path: "/v1/pairings/:pairing/client", socket: true, why: "the window where the code is typed" }
];
function routeOf(method, url) {
  if (method !== "GET" || typeof url !== "string") return void 0;
  let parsed;
  try {
    parsed = new URL(url, "http://relay.invalid");
  } catch {
    return void 0;
  }
  if (parsed.search || parsed.hash || url.includes("?")) return void 0;
  const parts = parsed.pathname.split("/");
  for (const route of ROUTES) {
    const want = route.path.split("/");
    if (want.length !== parts.length) continue;
    const params = {};
    const fits = want.every((piece, at) => {
      const part = parts[at];
      if (!piece.startsWith(":")) return piece === part;
      const name = piece.slice(1);
      if (!PARAMS[name].test(part)) return false;
      params[name] = part;
      return true;
    });
    if (!fits) continue;
    const place = params.room ? { kind: "room", id: params.room } : params.pairing ? { kind: "pairing", id: params.pairing } : void 0;
    const path = route.path.replace(/:(\w+)/g, (_, name) => params[name]);
    return { route: route.id, path, socket: route.socket, ...place ? { place } : {}, ...params.conn ? { conn: params.conn } : {} };
  }
  return void 0;
}
__name(routeOf, "routeOf");
var ATTACHMENT = {
  id: "random, tells this socket from the others of its room",
  role: "what the socket is",
  room: "the room the socket's URL named",
  nonce: "what the Computer must sign, until it has",
  authed: "the Computer proved the room key",
  conn: "the connection a window's two ends share",
  seat: "the window's seat, from its ticket",
  stage: "where a window is in entering",
  until: "until when a waiting socket may wait, or a pairing code be used",
  gone: "the relay closed it: it is no longer found"
};
var ROLES = /* @__PURE__ */ new Set(["host", "window", "accept", "pair-host", "pair-window"]);
var STAGES = /* @__PURE__ */ new Set(["entering", "dialing", "joined"]);
function attachment(value) {
  for (const [key, field] of Object.entries(value)) {
    if (!(key in ATTACHMENT)) throw new Error(`A socket's state has no field "${key}" (ATTACHMENT)`);
    const fits = key === "role" ? ROLES.has(field) : key === "stage" ? STAGES.has(field) : key === "authed" || key === "gone" ? typeof field === "boolean" : key === "until" ? Number.isSafeInteger(field) : key === "id" || key === "nonce" || key === "seat" ? typeof field === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(field) : key === "room" ? PARAMS.room.test(field) : key === "conn" ? PARAMS.conn.test(field) : false;
    if (!fits) throw new Error(`A socket's state has "${key}" in a form it may not take`);
  }
  if (!ROLES.has(value.role) || typeof value.id !== "string") throw new Error("A socket's state needs its id and role");
  return value;
}
__name(attachment, "attachment");
var LIMITS = {
  frame: { value: 1 << 20, what: "bytes in one message; a larger one closes its socket" },
  sockets: { value: 64, what: "sockets open in one room or pairing at once; the next is refused (503)" },
  waiting: { value: 8, what: "sockets of one room still waiting (a window not joined, a Computer not proved); the next is refused (503)" },
  waitMs: { value: 15e3, what: "how long a socket may wait in a room before it is closed" },
  queue: { value: 8 << 20, what: "bytes the Node relay holds for one socket, either way: frames sent and not yet taken by its reader, frames received and not yet handled; past it the socket is closed" },
  pairingMs: { value: 10 * 6e4, what: "how long a pairing lasts, from when the Computer offers its code: past it the code is refused and both ends are closed, whatever they are doing" },
  roomIdleMs: { value: 90 * 24 * 36e5, what: "how long a room is kept after its last Computer went" },
  pairingInput: { value: 64 * 1024, what: "bytes of one line of a pairing (its newline included), at either computer" },
  hello: { value: 64 * 1024, what: "bytes of a Computer's hello read by a window" },
  head: { value: 16 * 1024, what: "bytes of a WebSocket upgrade's head (its blank line included) read through the channel, either way" },
  proof: { value: 4 * 1024, what: "bytes of the local core's proof answer read by the host" }
};
var exceeds = /* @__PURE__ */ __name((limit, held, size) => held + size > LIMITS[limit].value, "exceeds");
var sizeOf = /* @__PURE__ */ __name((data) => typeof data === "string" ? new TextEncoder().encode(data).byteLength : data.byteLength, "sizeOf");
var PAIRING_TTL = LIMITS.pairingMs.value;
var MAX_FRAME = LIMITS.frame.value;
var ROOM_IDLE = LIMITS.roomIdleMs.value;
var PING = '{"t":"ping"}';
var PONG = '{"t":"pong"}';
var authMessage = /* @__PURE__ */ __name((room, nonce) => `cadrega-relay-host
${room}
${nonce}`, "authMessage");
var ticketMessage = /* @__PURE__ */ __name((room, seat, until) => `cadrega-relay-ticket
${room}
${seat}
${until}`, "ticketMessage");
var SEAT = /^[A-Za-z0-9_-]{22}$/;
var TICKET = /^(\d{13})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{86})$/;
var KEY = /^[A-Za-z0-9_-]{59}$/;
var SIGNATURE = /^[A-Za-z0-9_-]{86}$/;
var NONCE = /^[A-Za-z0-9_-]{43}$/;
function parseControl(text2) {
  if (text2.length > 1024) return void 0;
  let value;
  try {
    value = JSON.parse(text2);
  } catch {
    return void 0;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return void 0;
  const fields = /* @__PURE__ */ __name((...names) => Object.keys(value).length === names.length + 1 && names.every((n) => typeof value[n] === "string"), "fields");
  switch (value.t) {
    case "challenge":
      return fields("nonce") && NONCE.test(value.nonce) ? value : void 0;
    case "auth":
      return fields("key", "sig") && KEY.test(value.key) && SIGNATURE.test(value.sig) ? value : void 0;
    case "dial":
      return fields("conn", "seat") && PARAMS.conn.test(value.conn) && SEAT.test(value.seat) ? value : void 0;
    case "refuse":
      return fields("conn") && PARAMS.conn.test(value.conn) ? value : void 0;
    case "enter":
      return fields("ticket") && TICKET.test(value.ticket) ? value : void 0;
    case "ready":
    case "forget":
    case "open":
      return fields() ? value : void 0;
    default:
      return void 0;
  }
}
__name(parseControl, "parseControl");
function base64url(bytes) {
  let text2 = "";
  for (const byte of bytes) text2 += String.fromCharCode(byte);
  return btoa(text2).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
__name(base64url, "base64url");
function fromBase64url(text2) {
  if (!/^[A-Za-z0-9_-]*$/.test(text2)) return void 0;
  try {
    const binary = atob(text2.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - text2.length % 4) % 4));
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
  } catch {
    return void 0;
  }
}
__name(fromBase64url, "fromBase64url");
function randomId(bytes) {
  return base64url(crypto.getRandomValues(new Uint8Array(bytes)));
}
__name(randomId, "randomId");
async function verifySignature(key, signature, message2) {
  const spki = fromBase64url(key);
  const sig = fromBase64url(signature);
  if (!spki || spki.length !== 44 || !sig || sig.length !== 64) return false;
  try {
    const publicKey = await crypto.subtle.importKey("spki", spki, { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, publicKey, sig, new TextEncoder().encode(message2));
  } catch {
    return false;
  }
}
__name(verifySignature, "verifySignature");
async function ticketSeat(key, room, ticket, now) {
  const match = TICKET.exec(ticket);
  if (!match) return void 0;
  const until = Number(match[1]);
  if (!Number.isSafeInteger(until) || until <= now) return void 0;
  return await verifySignature(key, match[3], ticketMessage(room, match[2], until)) ? match[2] : void 0;
}
__name(ticketSeat, "ticketSeat");

// src/push-protocol.ts
var PUSH_ENVS = ["development", "production"];
var codes = [
  "pending",
  "verified",
  "accepted",
  "duplicate",
  "unavailable",
  "disabled",
  "throttled",
  "invalid-registration",
  "temporary",
  "configuration"
];
var integer = /* @__PURE__ */ __name((n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0, "integer");
var canonical = /* @__PURE__ */ __name((value, min, max = min) => {
  if (typeof value !== "string" || value.length > Math.ceil(max * 4 / 3)) return false;
  const bytes = fromBase64url(value);
  return !!bytes && bytes.length >= min && bytes.length <= max && base64url(bytes) === value;
}, "canonical");
var isToken = /* @__PURE__ */ __name((value) => typeof value === "string" && /^(?:[0-9a-f]{2}){32,256}$/.test(value), "isToken");
function isPushCommand(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const x = input;
  const exact = /* @__PURE__ */ __name((...fields) => {
    const keys = ["t", "v", "id", "env", "link", "revision", ...fields];
    return Object.keys(x).length === keys.length && keys.every((k) => Object.hasOwn(x, k));
  }, "exact");
  if (x.v !== 1 || !PUSH_ENVS.includes(x.env) || !integer(x.revision) || !canonical(x.id, 16) || !canonical(x.link, 16)) return false;
  switch (x.t) {
    case "push.drop":
      return exact();
    case "push.begin":
      return exact("tokenHex") && isToken(x.tokenHex);
    case "push.confirm":
      return exact("tokenHex", "nonce") && isToken(x.tokenHex) && canonical(x.nonce, 16);
    case "push.send":
      return exact("tokenHex", "eid", "box", "ttl") && isToken(x.tokenHex) && canonical(x.eid, 16) && canonical(x.box, 29, 2907) && integer(x.ttl) && x.ttl <= 600;
    default:
      return false;
  }
}
__name(isPushCommand, "isPushCommand");
function parsePush(text2) {
  if (typeof text2 !== "string" || text2.length > 8192 || sizeOf(text2) > 8192) return;
  try {
    const value = JSON.parse(text2);
    if (isPushCommand(value) && text2.split(":").length === Object.keys(value).length + 1) return value;
  } catch {
  }
}
__name(parsePush, "parsePush");
function pushResult(command, outcome) {
  const { code, retryAfterMs, validUntilMs } = outcome;
  return {
    t: "push.result",
    v: 1,
    id: command.id,
    code: codes.includes(code) ? code : "temporary",
    revision: command.revision,
    ...integer(retryAfterMs) ? { retryAfterMs } : {},
    ...integer(validUntilMs) ? { validUntilMs } : {}
  };
}
__name(pushResult, "pushResult");

// src/hub.ts
var REPLACED = 4001;
var BROKEN = 4002;
var REFUSED = 4003;
var OFFLINE = 4004;
var LATE = 4008;
function tagsOf(attachment2) {
  return attachment2.conn ? [attachment2.role, `conn:${attachment2.conn}`] : [attachment2.role];
}
__name(tagsOf, "tagsOf");
var expired = /* @__PURE__ */ __name((until, now) => until !== void 0 && now >= until, "expired");
var alive = /* @__PURE__ */ __name((a, now) => !a.gone && !expired(a.until, now), "alive");
function present(place) {
  return place.peers();
}
__name(present, "present");
function living(place, tag, now = place.now()) {
  return place.peers(tag).filter((p) => alive(p.attachment, now));
}
__name(living, "living");
function end(peer, code, reason) {
  if (!peer.attachment.gone) peer.setAttachment({ ...peer.attachment, gone: true });
  peer.close(code, reason);
}
__name(end, "end");
var say = /* @__PURE__ */ __name((peer, control2) => peer.send(JSON.stringify(control2)), "say");
var withRole = /* @__PURE__ */ __name((place, role, now) => living(place, role, now).filter((p) => p.attachment.role === role), "withRole");
var computer = /* @__PURE__ */ __name((place, now) => withRole(place, "host", now).find((p) => p.attachment.authed), "computer");
var waits = /* @__PURE__ */ __name((a) => a.role === "window" && a.stage !== "joined" || a.role === "host" && !a.authed, "waits");
function otherOf(place, a) {
  if (a.role === "pair-host" || a.role === "pair-window") return withRole(place, a.role === "pair-host" ? "pair-window" : "pair-host")[0];
  const role = a.role === "window" ? "accept" : "window";
  return living(place, `conn:${a.conn}`).find((p) => p.attachment.role === role);
}
__name(otherOf, "otherOf");
async function settle(place) {
  const now = place.now();
  for (const p of present(place)) if (!p.attachment.gone && expired(p.attachment.until, now)) end(p, LATE, "Waited too long");
  let wake = Number(await place.get("wake")) || void 0;
  if (wake !== void 0 && expired(wake, now)) {
    if (computer(place, now)) await place.put("wake", String(wake = now + ROOM_IDLE));
    else {
      await place.forget();
      wake = void 0;
    }
  }
  const deadlines = present(place).flatMap((p) => p.attachment.gone || p.attachment.until === void 0 ? [] : [p.attachment.until]);
  if (wake !== void 0) deadlines.push(wake);
  const next = deadlines.length ? Math.min(...deadlines) : void 0;
  await place.alarm(next);
  if (next === void 0 && !await place.get("key")) await place.forget();
}
__name(settle, "settle");
async function upgrade(place, match) {
  try {
    return admission(place, match);
  } finally {
    await settle(place);
  }
}
__name(upgrade, "upgrade");
function admission(place, match) {
  const id = randomId(8);
  if (match.route === "health") return { status: 400, reason: "Not a socket" };
  const now = place.now();
  if (exceeds("sockets", present(place).length, 1)) return { status: 503, reason: "Too many sockets here" };
  const waiting = /* @__PURE__ */ __name(() => exceeds("waiting", living(place, void 0, now).filter((p) => waits(p.attachment)).length, 1), "waiting");
  const until = now + LIMITS.waitMs.value;
  switch (match.route) {
    case "room.host":
      if (waiting()) return { status: 503, reason: "Too many sockets waiting here" };
      return { attachment: { id, role: "host", room: match.place.id, authed: false, nonce: randomId(32), until } };
    case "room.connect":
      if (waiting()) return { status: 503, reason: "Too many sockets waiting here" };
      return { attachment: { id, role: "window", room: match.place.id, conn: randomId(16), stage: "entering", until } };
    case "room.accept": {
      const window = living(place, `conn:${match.conn}`).find((p) => p.attachment.role === "window" && p.attachment.stage === "dialing");
      if (!window || !computer(place)) return { status: 404, reason: "No such connection" };
      return { attachment: { id, role: "accept", conn: match.conn } };
    }
    case "pairing.host":
      if (withRole(place, "pair-host").length) return { status: 409, reason: "This code is in use" };
      return { attachment: { id, role: "pair-host", until: now + PAIRING_TTL } };
    case "pairing.client": {
      const host = withRole(place, "pair-host")[0];
      if (!host) return { status: 404, reason: "No such code" };
      if (withRole(place, "pair-window").length) return { status: 409, reason: "This code is in use" };
      return { attachment: { id, role: "pair-window", until: host.attachment.until } };
    }
  }
}
__name(admission, "admission");
async function opened(place, peer) {
  const a = peer.attachment;
  switch (a.role) {
    case "host":
      say(peer, { t: "challenge", nonce: a.nonce });
      break;
    case "window":
      break;
    // it speaks first
    case "accept": {
      const window = otherOf(place, a);
      if (!window || window.attachment.stage !== "dialing") {
        end(peer, BROKEN, "The window went");
        break;
      }
      const { until: _, ...joined } = window.attachment;
      window.setAttachment({ ...joined, stage: "joined" });
      say(window, { t: "open" });
      break;
    }
    case "pair-host":
      break;
    case "pair-window": {
      const host = otherOf(place, a);
      if (!host) {
        end(peer, BROKEN, "The Computer went");
        break;
      }
      say(host, { t: "open" });
      say(peer, { t: "open" });
      break;
    }
  }
  await settle(place);
}
__name(opened, "opened");
async function message(place, peer, data) {
  if (exceeds("frame", 0, sizeOf(data))) {
    end(peer, BROKEN, "Too large");
    return settle(place);
  }
  if (data === PING) return peer.send(PONG);
  const a = peer.attachment;
  if (!alive(a, place.now())) return settle(place);
  switch (a.role) {
    case "window":
      if (a.stage === "entering") {
        await enter(place, peer, a, data);
        return settle(place);
      }
      return pass(place, peer, a, data, a.stage === "joined");
    case "accept":
    case "pair-window":
    case "pair-host":
      return pass(place, peer, a, data, true);
    case "host":
      await control(place, peer, a, data);
      return settle(place);
  }
}
__name(message, "message");
async function pass(place, peer, a, data, joined) {
  const to = joined && typeof data !== "string" ? otherOf(place, a) : void 0;
  if (to) return to.send(data);
  end(peer, BROKEN, typeof data === "string" ? "Only bytes pass here" : "Not joined");
  return settle(place);
}
__name(pass, "pass");
async function enter(place, peer, a, data) {
  const said = typeof data === "string" ? parseControl(data) : void 0;
  if (said?.t !== "enter") return end(peer, REFUSED, "No entry");
  const key = await place.get("key");
  const seat = key ? await ticketSeat(key, a.room, said.ticket, place.now()) : void 0;
  if (!seat) return end(peer, REFUSED, "No entry");
  const host = computer(place);
  if (!host) return end(peer, OFFLINE, "The Computer is not connected");
  if (!alive(peer.attachment, place.now())) return;
  peer.setAttachment({ ...peer.attachment, seat, stage: "dialing" });
  say(host, { t: "dial", conn: a.conn, seat });
}
__name(enter, "enter");
var current = /* @__PURE__ */ __name((place, peer) => computer(place)?.attachment.id === peer.attachment.id && alive(peer.attachment, place.now()), "current");
async function pushCommand(place, peer, adapter, command) {
  let outcome;
  try {
    const hostKey = await place.get("key");
    if (!hostKey || !current(place, peer)) return;
    if (command.t !== "push.drop" && !adapter.envs().includes(command.env)) outcome = { code: "disabled" };
    else outcome = await adapter.command({ room: peer.attachment.room, hostKey }, command);
  } catch {
    outcome = { code: "temporary" };
  }
  if (current(place, peer)) peer.send(JSON.stringify(pushResult(command, outcome)));
}
__name(pushCommand, "pushCommand");
async function control(place, peer, a, data) {
  if (typeof data !== "string") return end(peer, BROKEN, "Text only");
  const said = parseControl(data);
  if (!a.authed) {
    if (said?.t !== "auth") return end(peer, REFUSED, "Prove the key first");
    const known = await place.get("key");
    if (known && known !== said.key) return end(peer, REFUSED, "Not this room's key");
    if (!await verifySignature(said.key, said.sig, authMessage(a.room, a.nonce))) return end(peer, REFUSED, "Bad signature");
    const now = await place.get("key");
    if (now && now !== said.key) return end(peer, REFUSED, "Not this room's key");
    if (!alive(peer.attachment, place.now())) return;
    if (!now) await place.put("key", said.key);
    for (const old of withRole(place, "host")) if (old.attachment.id !== a.id) end(old, REPLACED, "Another connection of the Computer");
    peer.setAttachment({ id: a.id, role: "host", room: a.room, authed: true });
    await place.put("wake", String(place.now() + ROOM_IDLE));
    say(peer, { t: "ready" });
    if (place.push && current(place, peer)) {
      try {
        const envs = place.push.envs();
        if (envs.length) peer.send(JSON.stringify({ t: "push.cap", v: 1, envs }));
      } catch {
      }
    }
    return;
  }
  switch (said?.t) {
    case "refuse": {
      const window = living(place, `conn:${said.conn}`).find((p) => p.attachment.role === "window" && p.attachment.stage === "dialing");
      return window && end(window, REFUSED, "No entry");
    }
    case "forget":
      if (place.push) {
        try {
          const hostKey = await place.get("key");
          if (!current(place, peer)) return;
          if (hostKey) place.push.defer(place.push.invalidateRoom({ room: a.room, hostKey }).catch(() => {
          }));
        } catch {
        }
      }
      await place.forget();
      for (const each of living(place)) end(each, REFUSED, "The room is forgotten");
      return;
    default:
      if (!said && place.push && current(place, peer)) {
        const command = parsePush(data);
        if (command) {
          place.push.defer(pushCommand(place, peer, place.push, command).catch(() => {
          }));
          return;
        }
      }
      return end(peer, BROKEN, "Not a control frame");
  }
}
__name(control, "control");
async function closed(place, peer) {
  const a = peer.attachment;
  if (!a.gone) {
    end(peer, 1e3, "");
    switch (a.role) {
      case "window":
      case "accept": {
        const other = otherOf(place, a);
        if (other) end(other, 1e3, "The other side went");
        break;
      }
      case "pair-host":
      case "pair-window":
        for (const each of living(place)) end(each, 1e3, "The pairing is over");
        break;
      case "host":
        if (!a.authed || computer(place)) break;
        for (const each of withRole(place, "window")) if (each.attachment.stage !== "joined") end(each, OFFLINE, "The Computer is not connected");
        if (await place.get("key")) await place.put("wake", String(place.now() + ROOM_IDLE));
        break;
    }
  }
  await settle(place);
}
__name(closed, "closed");
var woken = settle;

// src/apns.ts
var utf8 = new TextEncoder();
var encode = /* @__PURE__ */ __name((part) => base64url(utf8.encode(JSON.stringify(part))), "encode");
var isTopic = /* @__PURE__ */ __name((value) => typeof value === "string" && value.length <= 255 && /^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/.test(value), "isTopic");
var configured = /* @__PURE__ */ __name(({ env, topic, pem, kid, team }) => (env === "development" || env === "production") && isTopic(topic) && /^[A-Z0-9]{10}$/.test(kid) && /^[A-Z0-9]{10}$/.test(team) && /^\s*-----BEGIN PRIVATE KEY-----[\s\w+/=]+-----END PRIVATE KEY-----\s*$/.test(pem), "configured");
async function signJWT(credential2, nowMs) {
  try {
    if (!configured(credential2)) throw new Error();
    const { kid, pem, team } = credential2;
    const raw = atob(pem.replace(/-----(BEGIN|END) PRIVATE KEY-----|\s/g, ""));
    const der = Uint8Array.from(raw, (c) => c.charCodeAt(0));
    const key = await crypto.subtle.importKey("pkcs8", der, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    const data = encode({ alg: "ES256", kid }) + "." + encode({ iss: team, iat: Math.floor(nowMs / 1e3) });
    const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, utf8.encode(data));
    if (signature.byteLength !== 64) throw new Error();
    return data + "." + base64url(new Uint8Array(signature));
  } catch {
    throw new Error("APNs signing failed");
  }
}
__name(signJWT, "signJWT");
function payload(alert) {
  const { link } = alert;
  const body = JSON.stringify("nonce" in alert ? {
    aps: { alert: { title: "Cadrega", body: "Verifica notifiche." }, category: "CADREGA_VERIFY_V1" },
    c: { v: 1, verify: true, link, nonce: alert.nonce }
  } : {
    aps: { alert: { title: "Cadrega", body: "C\u2019\xE8 un aggiornamento. Tocca per aprire." }, category: "CADREGA_OPEN_V1", sound: "default" },
    c: { v: 1, link, eid: alert.eid, box: alert.box }
  });
  return utf8.encode(body).byteLength <= 4096 ? body : void 0;
}
__name(payload, "payload");
function delay(header, now, provider) {
  const parsed = header && /^\d+$/.test(header) ? Number(header) * 1e3 : Date.parse(header ?? "") - now;
  const floor = provider ? 20 * 6e4 : 1e3;
  const wait = Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 3e4 + Math.floor(Math.random() * 5e3);
  return Math.max(floor, wait);
}
__name(delay, "delay");
async function classify(response, now) {
  const { status } = response;
  if (status === 200) return { code: "accepted" };
  if (status >= 300 && status < 400) return { code: "configuration" };
  if (status >= 500) return { code: "temporary" };
  const error = await response.json().catch(() => void 0);
  const reason = error?.reason;
  if (status === 410 && reason === "Unregistered") {
    const timestamp = error?.timestamp;
    return typeof timestamp === "number" && Number.isSafeInteger(timestamp) && timestamp >= 0 ? { code: "invalid-registration", timestamp } : { code: "temporary" };
  }
  if (status === 400 && (reason === "BadDeviceToken" || reason === "DeviceTokenNotForTopic")) return { code: "invalid-registration" };
  if (status === 403 && reason === "ExpiredProviderToken") return { code: "expired" };
  if (status === 429) {
    const provider = reason === "TooManyProviderTokenUpdates";
    return { code: "throttled", provider, retryAfterMs: delay(response.headers.get("Retry-After"), now(), provider) };
  }
  return { code: "configuration" };
}
__name(classify, "classify");
function noRedirect(origin) {
  try {
    if (new Request(origin, { redirect: "error" }).redirect === "error") return "error";
  } catch {
  }
  return "manual";
}
__name(noRedirect, "noRedirect");
async function sendApns({ env, topic }, jwt, { alert, tokenHex, expiresMs, id }, now = Date.now, transport) {
  const body = payload(alert);
  const collapse = "nonce" in alert ? "verify-" + alert.link : alert.eid;
  if (!body || !isToken(tokenHex) || !isTopic(topic) || !/^[A-Za-z0-9_-]{1,64}$/.test(collapse)) return { code: "configuration" };
  const origin = env === "production" ? "https://api.push.apple.com" : env === "development" ? "https://api.sandbox.push.apple.com" : void 0;
  if (!origin) return { code: "configuration" };
  const expiration = Math.floor(expiresMs / 1e3);
  if (expiresMs && expiration * 1e3 <= now()) return { code: "temporary" };
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      resolve({ code: "temporary" });
      controller.abort();
    }, 4e3);
  });
  try {
    const init = {
      method: "POST",
      redirect: noRedirect(origin),
      signal: controller.signal,
      body,
      headers: {
        authorization: "bearer " + jwt,
        "apns-topic": topic,
        "apns-push-type": "alert",
        "apns-priority": "10",
        "apns-id": id,
        "apns-collapse-id": collapse,
        "apns-expiration": String(expiration),
        "content-type": "application/json"
      }
    };
    const url = `${origin}/3/device/${tokenHex}`;
    const attempt = /* @__PURE__ */ __name(async () => {
      const response = transport ? await transport(url, init) : await fetch(url, init);
      return classify(response, now);
    }, "attempt");
    return await Promise.race([attempt(), timeout]);
  } catch {
    return { code: "temporary" };
  } finally {
    if (timer !== void 0) clearTimeout(timer);
  }
}
__name(sendApns, "sendApns");

// src/push-gateway.ts
var MIN = 6e4;
var HOUR = 60 * MIN;
var DAY = 24 * HOUR;
var VALID = 90 * DAY;
var PROOF = 5 * MIN;
var CACHE = 50 * MIN;
var utf82 = new TextEncoder();
var digest = /* @__PURE__ */ __name(async (...parts) => base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", utf82.encode(JSON.stringify(parts))))), "digest");
var hostOf = /* @__PURE__ */ __name(({ room, hostKey }) => digest("host", room, hostKey), "hostOf");
var invalid = { code: "invalid-registration" };
var temporary = { code: "temporary" };
var throttle = /* @__PURE__ */ __name((retryAfterMs) => ({ code: "throttled", retryAfterMs }), "throttle");
var Gateway = class {
  static {
    __name(this, "Gateway");
  }
  flight;
  store;
  equal;
  now;
  transport;
  serial;
  constructor(store, options) {
    this.store = store;
    this.equal = options.equal;
    this.now = options.now ?? Date.now;
    this.transport = options.transport;
    this.serial = options.serial ?? ((work) => work());
    this.sql(`CREATE TABLE IF NOT EXISTS registrations (
      generation TEXT PRIMARY KEY, host TEXT NOT NULL, token TEXT NOT NULL, proof TEXT, since INTEGER, until INTEGER)`);
    this.sql("CREATE INDEX IF NOT EXISTS by_host ON registrations(host, proof)");
    this.sql(`CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY, generation TEXT REFERENCES registrations(generation) ON DELETE CASCADE, until INTEGER)`);
    this.sql("CREATE INDEX IF NOT EXISTS by_generation ON events(generation)");
    this.sql("CREATE TABLE IF NOT EXISTS quota (kind TEXT, room TEXT, token TEXT, at INTEGER, until INTEGER)");
    this.sql("CREATE INDEX IF NOT EXISTS by_kind ON quota(kind, at)");
    this.sql("CREATE INDEX IF NOT EXISTS by_room ON quota(kind, room, at)");
    this.sql("CREATE INDEX IF NOT EXISTS by_token ON quota(kind, token, at)");
    this.sql("CREATE TABLE IF NOT EXISTS pauses (scope TEXT PRIMARY KEY, until INTEGER)");
    this.sql(`CREATE TABLE IF NOT EXISTS provider (
      slot INTEGER PRIMARY KEY, credential TEXT, iv TEXT, sealed TEXT, renewed INTEGER, until INTEGER)`);
    for (const table of tables) this.sql(`CREATE INDEX IF NOT EXISTS expiry_${table} ON ${table}(until)`);
  }
  sql(query, ...args) {
    return this.store.sql.exec(query, ...args).toArray()[0];
  }
  clean(now) {
    for (const table of tables) this.sql(`DELETE FROM ${table} WHERE until <= ?`, now);
  }
  async arm() {
    const set = await this.store.getAlarm();
    const next = this.sql(nearest)?.at;
    if (next != null && (set === null || next < set)) await this.store.setAlarm(next);
  }
  async alarm() {
    this.store.transactionSync(() => this.clean(this.now()));
    await this.arm();
  }
  async invalidateRoom(host) {
    await this.serial(async () => {
      const owner = await hostOf(host);
      this.store.transactionSync(() => {
        this.clean(this.now());
        this.sql("DELETE FROM registrations WHERE host = ?", owner);
      });
    });
  }
  async command(host, request, credential2, enabled) {
    try {
      if (!isPushCommand(request)) return { code: "configuration" };
      if (request.t !== "push.drop") {
        if (!enabled()) return { code: "disabled" };
        if (!configured(credential2) || credential2.env !== request.env) return { code: "unavailable" };
      }
      const arrived = this.now();
      const result = await this.serial(async () => {
        const owner = await hostOf(host);
        const generation = await digest("registration", owner, request.env, credential2.topic, request.link, request.revision);
        const token = request.t === "push.drop" ? "" : await digest("token", request.tokenHex);
        const room = await digest("room", host.room);
        const nonce = request.t === "push.begin" ? randomId(16) : request.t === "push.confirm" ? request.nonce : "";
        const proof = nonce ? await digest("proof", generation, token, nonce) : "";
        const event = request.t === "push.send" ? await digest("event", generation, request.eid) : "";
        const outcome2 = this.store.transactionSync(() => {
          const now = this.now();
          this.clean(now);
          return this.reserve(request, { owner, generation, token, room, proof, nonce, event, arrived }, now);
        });
        if ("delivery" in outcome2 || outcome2.code === "verified") await this.arm();
        return outcome2;
      });
      if ("code" in result) return result;
      const response = await this.deliver(credential2, result, enabled);
      const outcome = this.store.transactionSync(() => this.finish(result, response, this.now()));
      await this.arm();
      return outcome;
    } catch {
      return temporary;
    }
  }
  registration(generation) {
    return this.sql("SELECT token, proof, since, until FROM registrations WHERE generation = ?", generation);
  }
  reserve(request, { owner, generation, token, room, proof, nonce, event, arrived }, now) {
    if (request.t === "push.drop") {
      this.sql("DELETE FROM registrations WHERE generation = ?", generation);
      return { code: "accepted" };
    }
    const row = this.registration(generation);
    if (row && token !== row.token) return invalid;
    if (request.t === "push.confirm") {
      if (!row?.proof || !this.equal(fromBase64url(row.proof), fromBase64url(proof))) return invalid;
      const validUntilMs = now + VALID;
      this.sql("UPDATE registrations SET proof = NULL, since = ?, until = ? WHERE generation = ?", now, validUntilMs, generation);
      return { code: "verified", validUntilMs };
    }
    const begin = request.t === "push.begin";
    if (begin && row?.proof === null) return { code: "verified", validUntilMs: row.until };
    if (!begin) {
      if (!row || row.proof !== null) return invalid;
      if (this.sql("SELECT 1 FROM events WHERE id = ?", event)) return { code: "duplicate" };
    }
    const wait = this.blocked(token, now) || this.limited(begin, room, token, owner, now);
    if (wait) return throttle(wait);
    const expiresMs = begin ? arrived + PROOF : request.ttl ? arrived + request.ttl * 1e3 : 0;
    const deadline = expiresMs || arrived + 4e3;
    if (deadline <= now) return temporary;
    this.sql("INSERT INTO quota VALUES (?, ?, ?, ?, ?)", begin ? "proof" : "send", room, token, now, now + (begin ? DAY : HOUR));
    if (begin) {
      this.sql("INSERT INTO registrations VALUES (?, ?, ?, ?, ?, ?)", generation, owner, token, proof, now, expiresMs);
    } else {
      this.sql("INSERT INTO events VALUES (?, ?, ?)", event, generation, now + 15 * MIN);
    }
    return {
      generation,
      token,
      deadline,
      since: row?.since ?? now,
      delivery: {
        alert: begin ? { link: request.link, nonce } : { link: request.link, eid: request.eid, box: request.box },
        tokenHex: request.tokenHex,
        expiresMs,
        id: crypto.randomUUID()
      }
    };
  }
  /** Exact sliding windows: at the boundary the oldest debit has just expired. */
  limited(begin, room, token, owner, now) {
    const kind = begin ? "proof" : "send";
    const window = /* @__PURE__ */ __name((span, limit, scope) => {
      const clause = scope ? ` AND ${scope} = ?` : "";
      const args = scope ? [scope === "room" ? room : token] : [];
      const row = this.sql(
        `SELECT at FROM quota WHERE kind = ? AND at > ?${clause} ORDER BY at DESC LIMIT 1 OFFSET ?`,
        kind,
        now - span,
        ...args,
        limit - 1
      );
      return row ? row.at + span - now : 0;
    }, "window");
    if (begin) {
      const wait = window(MIN, 60) || window(DAY, 1e3) || window(10 * MIN, 1, "token") || window(DAY, 3, "token") || window(HOUR, 5, "room");
      if (wait) return wait;
      const pending = this.sql(
        "SELECT until FROM registrations WHERE host = ? AND proof IS NOT NULL ORDER BY until DESC LIMIT 1 OFFSET 1",
        owner
      );
      return pending ? pending.until - now : 0;
    }
    const bucket = /* @__PURE__ */ __name((scope) => {
      const wait = window(MIN, 10, scope) || window(HOUR, 100, scope);
      if (wait) return wait;
      const debt = this.sql(
        `SELECT MAX(at + (n - 2) * 6000) AS due FROM (
           SELECT at, ROW_NUMBER() OVER (ORDER BY at DESC) AS n FROM quota
           WHERE kind = 'send' AND ${scope} = ? AND at > ?
         )`,
        scope === "room" ? room : token,
        now - HOUR
      );
      return Math.max(0, (debt?.due ?? now) - now);
    }, "bucket");
    return window(MIN, 600) || bucket("room") || bucket("token");
  }
  blocked(token, now) {
    const end2 = this.sql("SELECT MAX(until) AS until FROM pauses WHERE scope IN ('provider', ?)", token)?.until;
    return end2 && end2 > now ? end2 - now : 0;
  }
  pause(scope, until) {
    this.sql("INSERT INTO pauses VALUES (?, ?) ON CONFLICT(scope) DO UPDATE SET until = MAX(until, excluded.until)", scope, until);
  }
  current({ generation, token, since }, now) {
    const row = this.registration(generation);
    return row && row.token === token && row.since === since && row.until > now ? row : void 0;
  }
  async deliver(credential2, reservation, enabled) {
    const { delivery, token, deadline } = reservation;
    let rejected;
    for (; ; ) {
      if (!enabled()) return { code: "disabled" };
      if (rejected && (!this.current(reservation, this.now()) || this.blocked(token, this.now()))) return temporary;
      let lease;
      try {
        lease = await this.provider(credential2, rejected);
      } catch {
        return { code: "configuration" };
      }
      const now = this.now();
      if (!enabled()) return { code: "disabled" };
      if (!this.current(reservation, now) || now >= deadline || now >= lease.until || this.blocked(token, now)) return temporary;
      const response = await sendApns(credential2, lease.jwt, delivery, this.now, this.transport);
      if (response.code !== "expired") return response;
      if (rejected || !delivery.expiresMs || this.now() >= deadline) return { code: "configuration" };
      rejected = lease.jwt;
    }
  }
  finish(reservation, result, now) {
    const { generation, token, since, delivery } = reservation;
    const begin = "nonce" in delivery.alert;
    const row = this.current(reservation, now);
    if (result.code === "throttled") this.pause(result.provider ? "provider" : token, now + result.retryAfterMs);
    if (!row) return temporary;
    if (result.code === "accepted") return begin ? { code: "pending", validUntilMs: row.until } : { code: "accepted" };
    if (begin) this.sql("DELETE FROM registrations WHERE generation = ? AND proof IS NOT NULL", generation);
    if (result.code === "invalid-registration") {
      if (result.timestamp !== void 0 && result.timestamp < since) return temporary;
      if (result.timestamp === void 0) {
        this.sql("INSERT INTO quota VALUES ('bad', NULL, NULL, ?, ?)", now, now + MIN);
        if (this.sql("SELECT 1 FROM quota WHERE kind = 'bad' AND until > ? LIMIT 1 OFFSET 4", now)) {
          this.pause("provider", now + 15 * MIN);
          return { code: "configuration" };
        }
      }
      this.sql("DELETE FROM registrations WHERE generation = ? AND token = ? AND since = ?", generation, token, since);
      return invalid;
    }
    if (result.code === "throttled") return throttle(result.retryAfterMs);
    if (result.code === "expired") return { code: "configuration" };
    return { code: result.code };
  }
  /** Normal requests and a concurrent wave of expired-token responses share one
   * read/sign/write. A late rejection cannot evict a newer lease. */
  async provider(credential2, rejected) {
    const fingerprint = await digest("credential", credential2.env, credential2.topic, credential2.team, credential2.kid, credential2.pem);
    while (this.flight) {
      const lease = await this.flight;
      if (lease.credential === fingerprint && lease.jwt !== rejected) return lease;
    }
    this.flight = this.load(credential2, fingerprint, rejected);
    try {
      return await this.flight;
    } catch {
      this.pause("provider", this.now() + MIN);
      throw new Error("APNs unavailable");
    } finally {
      this.flight = void 0;
    }
  }
  async load(credential2, fingerprint, rejected) {
    const now = this.now();
    const secret = await crypto.subtle.importKey("raw", utf82.encode(credential2.pem), "HKDF", false, ["deriveKey"]);
    const key = await crypto.subtle.deriveKey({
      name: "HKDF",
      hash: "SHA-256",
      salt: utf82.encode(fingerprint),
      info: utf82.encode("cadrega.push.provider.v1")
    }, secret, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const aad = /* @__PURE__ */ __name((until2, renewed2) => utf82.encode(JSON.stringify([fingerprint, until2, renewed2])), "aad");
    const row = this.sql("SELECT * FROM provider WHERE slot = 1");
    if (row && row.credential === fingerprint && now < row.until && row.until <= now + CACHE) {
      const clear = await crypto.subtle.decrypt({
        name: "AES-GCM",
        iv: fromBase64url(row.iv),
        additionalData: aad(row.until, row.renewed)
      }, key, fromBase64url(row.sealed));
      const jwt2 = new TextDecoder().decode(clear);
      if (jwt2 !== rejected) return { jwt: jwt2, until: row.until, credential: fingerprint };
      if (row.renewed && now < row.until - CACHE + 20 * MIN) throw new Error("Refresh limited");
    }
    const jwt = await signJWT(credential2, now);
    const until = Math.floor(now / 1e3) * 1e3 + CACHE;
    const renewed = rejected ? 1 : 0;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(until, renewed) }, key, utf82.encode(jwt));
    this.sql("INSERT OR REPLACE INTO provider VALUES (1, ?, ?, ?, ?, ?)", fingerprint, base64url(iv), base64url(new Uint8Array(sealed)), renewed, until);
    return { jwt, until, credential: fingerprint };
  }
};
var tables = ["events", "registrations", "quota", "pauses", "provider"];
var nearest = "SELECT MIN(expiry) AS at FROM (" + tables.map((t) => `SELECT MIN(until) AS expiry FROM ${t}`).join(" UNION ALL ") + ")";

// src/worker.ts
var text = /* @__PURE__ */ __name((status, body) => new Response(body + "\n", { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } }), "text");
var worker_default = {
  async fetch(request, env) {
    const match = routeOf(request.method, request.url);
    if (!match) return text(404, "Not found");
    if (!env.JURISDICTION) return text(500, "No jurisdiction: the relay makes no object without one");
    if (match.socket && request.headers.get("upgrade")?.toLowerCase() !== "websocket") return text(426, "WebSocket only");
    const name = match.place ? `${match.place.kind}:${match.place.id}` : "health";
    const inner = new Request(`https://relay.invalid${match.path}`, match.socket ? { headers: { upgrade: "websocket" } } : {});
    return object(env, env.JURISDICTION, name).fetch(inner);
  }
};
function object(env, jurisdiction, name) {
  const namespace2 = env.PLACES.jurisdiction(jurisdiction);
  return namespace2.get(namespace2.idFromName(name));
}
__name(object, "object");
function credential(env, target) {
  const sandbox = target === "development";
  return {
    env: target,
    topic: env.APNS_TOPIC ?? "",
    pem: (sandbox ? env.APNS_SANDBOX_PRIVATE_KEY : env.APNS_PRIVATE_KEY) ?? "",
    kid: (sandbox ? env.APNS_SANDBOX_KEY_ID : env.APNS_KEY_ID) ?? "",
    team: (sandbox ? env.APNS_SANDBOX_TEAM_ID : env.APNS_TEAM_ID) ?? ""
  };
}
__name(credential, "credential");
function namespace(env) {
  if (env.JURISDICTION !== "eu" || !env.PUSH || !isTopic(env.APNS_TOPIC)) return;
  return env.PUSH.jurisdiction("eu");
}
__name(namespace, "namespace");
var gatewayName = /* @__PURE__ */ __name((env, target) => `apns:${target}:${env.APNS_TOPIC}`, "gatewayName");
function gateway(env, target) {
  const ns = namespace(env);
  return ns?.get(ns.idFromName(gatewayName(env, target)));
}
__name(gateway, "gateway");
var PushGateway = class extends DurableObject {
  static {
    __name(this, "PushGateway");
  }
  service = new Gateway(this.ctx.storage, {
    equal: /* @__PURE__ */ __name((a, b) => crypto.subtle.timingSafeEqual(a, b), "equal"),
    serial: /* @__PURE__ */ __name((work) => this.ctx.blockConcurrencyWhile(work), "serial")
  });
  async command(host, request) {
    try {
      const expected = namespace(this.env)?.idFromName(gatewayName(this.env, request.env));
      if (!expected || !this.ctx.id.equals(expected)) return { code: "configuration" };
      return await this.service.command(host, request, credential(this.env, request.env), () => this.env.PUSH_ENABLED === "1");
    } catch {
      return { code: "temporary" };
    }
  }
  async invalidateRoom(host) {
    await this.service.invalidateRoom(host);
  }
  async alarm() {
    await this.service.alarm();
  }
};
var Place = class extends DurableObject {
  static {
    __name(this, "Place");
  }
  pending = 0;
  cache = /* @__PURE__ */ new WeakMap();
  constructor(ctx, env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
  }
  /** A socket of this object, as the hub sees it. */
  peer(ws) {
    let peer = this.cache.get(ws);
    if (!peer)
      this.cache.set(
        ws,
        peer = {
          get attachment() {
            return ws.deserializeAttachment();
          },
          setAttachment: /* @__PURE__ */ __name((state) => ws.serializeAttachment(attachment(state)), "setAttachment"),
          send: /* @__PURE__ */ __name((data) => {
            try {
              ws.send(data);
            } catch {
            }
          }, "send"),
          close: /* @__PURE__ */ __name((code, reason) => {
            try {
              ws.close(code, reason);
            } catch {
            }
          }, "close")
        }
      );
    return peer;
  }
  place() {
    const storage = this.ctx.storage;
    return {
      push: {
        envs: /* @__PURE__ */ __name(() => this.env.PUSH_ENABLED === "1" && namespace(this.env) ? PUSH_ENVS.filter((target) => configured(credential(this.env, target))) : [], "envs"),
        defer: /* @__PURE__ */ __name((work) => this.ctx.waitUntil(work), "defer"),
        command: /* @__PURE__ */ __name(async (host, command) => {
          if (this.pending >= (command.t === "push.drop" ? 10 : 8)) return { code: "throttled", retryAfterMs: 1e3 };
          const stub = gateway(this.env, command.env);
          if (!stub) return { code: "unavailable" };
          this.pending++;
          try {
            return await stub.command(host, command);
          } finally {
            this.pending--;
          }
        }, "command"),
        invalidateRoom: /* @__PURE__ */ __name(async (host) => {
          await Promise.allSettled(PUSH_ENVS.map(async (target) => gateway(this.env, target)?.invalidateRoom(host)));
        }, "invalidateRoom")
      },
      peers: /* @__PURE__ */ __name((tag) => this.ctx.getWebSockets(tag).map((ws) => this.peer(ws)), "peers"),
      get: /* @__PURE__ */ __name(async (field) => await storage.get(field) ?? void 0, "get"),
      put: /* @__PURE__ */ __name((field, value) => storage.put(field, value), "put"),
      // Everything, the alarm included (compatibility date 2026-11-01: deleteAll deletes the alarm):
      // an object whose storage is empty ceases to exist.
      forget: /* @__PURE__ */ __name(() => storage.deleteAll(), "forget"),
      // Written only when it changes: `settle` works it out at every entry point.
      alarm: /* @__PURE__ */ __name(async (at) => {
        const set = await storage.getAlarm();
        if (at === void 0) {
          if (set !== null) await storage.deleteAlarm();
        } else if (set !== at) await storage.setAlarm(at);
      }, "alarm"),
      now: /* @__PURE__ */ __name(() => Date.now(), "now")
    };
  }
  async fetch(request) {
    const match = routeOf(request.method, request.url);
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
  async webSocketMessage(ws, data) {
    await message(this.place(), this.peer(ws), data);
  }
  // The hub answers the close (hub.ts, `closed`: its `end` closes this side too).
  async webSocketClose(ws) {
    await closed(this.place(), this.peer(ws));
  }
  async webSocketError(ws) {
    await closed(this.place(), this.peer(ws));
  }
  async alarm() {
    await woken(this.place());
  }
};
export {
  Place,
  PushGateway,
  worker_default as default
};
//# sourceMappingURL=worker.js.map
