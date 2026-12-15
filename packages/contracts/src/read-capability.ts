/**
 * Read capabilities: how a window on another Computer reads that Computer's boards and widgets
 * (the GETs of the registry's `token-or-asset-key` routes, which a sandboxed frame makes with no
 * bearer), the core's asset key never leaving its Mac (docs/connect.md, «Leggere una tavola o un
 * widget»; GPT-6.2 Astra's shape, the owner's choice of 18 Nov).
 *
 * A capability opens the GET of ONE resource, as ONE description names it (`describeResource`):
 * - the element: a board of a canvas (`board`, its canvas and its id), a widget's page (`widget`,
 *   its sha256), or a widget still being written (`stream`, its item);
 * - the route (`canvas.assets`, `canvas.previews`, `canvas.posters`, `widgets.page`,
 *   `widgets.poster`, `widgets.stream`) and the parameters of its path, as the route decodes them;
 * - every parameter of the query that chooses what the route serves (SELECTORS): the revision
 *   explicit (`hash`, a sha256) or the word `current`, and whether the page comes with its bridge.
 * It is `r2.<the element's name, base64url>.<HMAC-SHA256 of the description, hex>`. The signer and
 * the verifier write the description with the same function: the verifier rebuilds it from the
 * whole request as it arrived, and a selector given twice or out of its form refuses it; what is
 * forwarded to the core is the description's own query, nothing else of the URL. The issuer holds
 * the HMAC's key; whoever holds a capability reads that one resource, at that revision, and makes no
 * other (the HMAC is one way). Today the issuer is a window's Connect client, the key its secret
 * of this start (the page's token): the page signs the URL of each resource it shows, the client
 * checks it, and every capability ends with the client. A later «share this widget» would describe
 * the same element and resources the same way, signed in a format of its own with its issuer, its
 * recipient and its end.
 *
 * Synchronous (the transport's URL builders are), and the same bytes in a page, in Node and in the
 * shell (apps/shell/src/timeline/capability.rs): a small SHA-256, checked against Node's own.
 */

export type ReadElement =
  | { kind: "board"; canvas: string; board: string }
  | { kind: "widget"; sha256: string }
  | { kind: "stream"; item: string };

/** The routes a capability may open, and the element kinds each takes. */
export const CAPABILITY_ROUTES = {
  "canvas.assets": "board",
  "canvas.previews": "board",
  "canvas.posters": "board",
  "widgets.page": "widget",
  "widgets.poster": "widget",
  "widgets.stream": "stream",
} as const satisfies Record<string, ReadElement["kind"]>;
export type CapabilityRoute = keyof typeof CAPABILITY_ROUTES;

/**
 * The parameters of the query that choose what each route serves: the ones the core reads for it
 * (server.ts; ingress.test.ts fails when a route reads one that is not here).
 * - `hash`: which revision of a board's source (canvas.ts `serveAsset`); absent, the current one;
 * - `bridge`: the page served with the bridge to its frame's host (`1`), or bare.
 */
export const SELECTORS = {
  "canvas.assets": ["bridge", "hash"],
  "canvas.previews": [],
  "canvas.posters": [],
  "widgets.page": ["bridge"],
  "widgets.poster": [],
  "widgets.stream": [],
} as const satisfies Record<CapabilityRoute, readonly string[]>;

/** One resource, as a capability names it: what the signer signs and the verifier rebuilds. */
export interface ResourceDescription {
  element: ReadElement;
  route: CapabilityRoute;
  /** The path's parameters, as the route decodes them. */
  params: Readonly<Record<string, string>>;
  /** Every selector of the route with its value as served: `hash` a sha256 or `current`; `bridge` `1` or `0`. */
  selectors: Readonly<Record<string, string>>;
}

const FORMAT = "r2";
const LABEL = "cadrega-read-capability";

/** An element's name: its kind and its ids, each part encoded so that no part can pass for two. */
export function elementName(element: ReadElement): string {
  const e = encodeURIComponent;
  return element.kind === "board" ? `board:${e(element.canvas)}:${e(element.board)}` : element.kind === "widget" ? `widget:${e(element.sha256)}` : `stream:${e(element.item)}`;
}
/** The element a name names, or nothing. */
export function elementOf(name: string): ReadElement | undefined {
  const parts = name.split(":");
  try {
    const d = (part: string | undefined) => (part !== undefined && part.length > 0 && part.length <= 400 ? decodeURIComponent(part) : undefined);
    if (parts[0] === "board" && parts.length === 3) {
      const canvas = d(parts[1]),
        board = d(parts[2]);
      return canvas && board ? { kind: "board", canvas, board } : undefined;
    }
    if (parts[0] === "widget" && parts.length === 2) {
      const sha256 = d(parts[1]);
      return sha256 && /^[a-f0-9]{64}$/.test(sha256) ? { kind: "widget", sha256 } : undefined;
    }
    if (parts[0] === "stream" && parts.length === 2) {
      const item = d(parts[1]);
      return item ? { kind: "stream", item } : undefined;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/**
 * The one description of a resource, from its element, route, path parameters and the selectors
 * asked (a selector not asked: `hash` current, `bridge` 0). Nothing for a selector out of its form.
 */
export function describeResource(
  element: ReadElement,
  route: CapabilityRoute,
  params: Readonly<Record<string, string>>,
  asked: Readonly<Record<string, string | undefined>> = {},
): ResourceDescription | undefined {
  const selectors: Record<string, string> = {};
  for (const name of SELECTORS[route] as readonly string[]) {
    const value = asked[name];
    if (name === "hash") {
      if (value === undefined || value === "current") selectors.hash = "current";
      else if (/^[a-f0-9]{64}$/.test(value)) selectors.hash = value;
      else return undefined;
    } else if (name === "bridge") {
      if (value === undefined || value === "0") selectors.bridge = "0";
      else if (value === "1") selectors.bridge = "1";
      else return undefined;
    }
  }
  return { element, route, params, selectors };
}

/**
 * The description of a request as it arrived: the selectors of its query, each given at most once
 * and in its form; the capability itself (`key`) is not part of it. Anything else of the query does
 * not choose what is served and is not forwarded (`describedQuery` is). Nothing for a selector given
 * twice or out of its form.
 */
export function describeRequest(element: ReadElement, route: CapabilityRoute, params: Readonly<Record<string, string>>, query: URLSearchParams): ResourceDescription | undefined {
  const asked: Record<string, string> = {};
  for (const name of SELECTORS[route] as readonly string[]) {
    const all = query.getAll(name);
    if (all.length > 1) return undefined;
    if (all.length === 1) asked[name] = all[0]!;
  }
  return describeResource(element, route, params, asked);
}

/** The query that asks for exactly the described resource: `hash` when not current, `bridge=1` when with it. */
export function describedQuery(description: ResourceDescription): string {
  const parts: string[] = [];
  const { selectors } = description;
  if (selectors.bridge === "1") parts.push("bridge=1");
  if (selectors.hash !== undefined && selectors.hash !== "current") parts.push(`hash=${selectors.hash}`);
  return parts.join("&");
}

/** What is signed: the format, GET, the element, the route, its path parameters and its selectors (each sorted). */
export function capabilityText(description: ResourceDescription): string {
  const lines = (values: Readonly<Record<string, string>>, mark: string) =>
    Object.keys(values)
      .sort()
      .map((key) => `${mark}${key}=${encodeURIComponent(values[key]!)}`);
  return [LABEL, FORMAT, "GET", elementName(description.element), description.route, ...lines(description.params, ""), ...lines(description.selectors, "?")].join("\n");
}

/** A capability for the described resource, signed with `secret`. */
export function readCapability(secret: string, description: ResourceDescription): string {
  return `${FORMAT}.${base64url(elementName(description.element))}.${hmacSha256Hex(secret, capabilityText(description))}`;
}

/** A capability as written, read: its element and its signature; nothing for anything else. */
export function parseCapability(text: string | null | undefined): { element: ReadElement; signature: string } | undefined {
  const m = typeof text === "string" && text.length <= 2048 ? /^r2\.([A-Za-z0-9_-]{1,1600})\.([0-9a-f]{64})$/.exec(text) : null;
  if (!m) return undefined;
  const name = unbase64url(m[1]!);
  const element = name === undefined ? undefined : elementOf(name);
  return element && elementName(element) === name ? { element, signature: m[2]! } : undefined;
}

/**
 * Whether an element is the one a route's resource belongs to, as far as its parameters say: the
 * board's canvas (and, for its source, the board itself), the widget's page by its sha256 and its
 * stills by their name's prefix (canvas-show.ts names them `<sha256's first 20>-…`), the stream by
 * its item. The signature binds the rest.
 */
export function elementFits(element: ReadElement, route: CapabilityRoute, params: Readonly<Record<string, string>>): boolean {
  if (CAPABILITY_ROUTES[route] !== element.kind) return false;
  switch (element.kind) {
    case "board":
      return params.id === element.canvas && (route !== "canvas.assets" || params.name === element.board);
    case "widget":
      return route === "widgets.page" ? params.name === `${element.sha256}.html` : !!params.name?.startsWith(`${element.sha256.slice(0, 20)}-`);
    case "stream":
      return params.name === element.item;
  }
}

// ── SHA-256 and HMAC, synchronous ───────────────────────────────────────────

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** SHA-256 of bytes. */
export function sha256(data: Uint8Array): Uint8Array {
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const length = data.length;
  const blocks = Math.ceil((length + 9) / 64);
  const padded = new Uint8Array(blocks * 64);
  padded.set(data);
  padded[length] = 0x80;
  const bits = length * 8;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bits / 0x100000000));
  view.setUint32(padded.length - 4, bits >>> 0);
  const w = new Uint32Array(64);
  for (let block = 0; block < blocks; block++) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(block * 64 + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15]!,
        b = w[i - 2]!;
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h as unknown as number[];
    for (let i = 0; i < 64; i++) {
      const S1 = ((e! >>> 6) | (e! << 26)) ^ ((e! >>> 11) | (e! << 21)) ^ ((e! >>> 25) | (e! << 7));
      const ch = (e! & f!) ^ (~e! & g!);
      const t1 = (hh! + S1 + ch + K[i]! + w[i]!) >>> 0;
      const S0 = ((a! >>> 2) | (a! << 30)) ^ ((a! >>> 13) | (a! << 19)) ^ ((a! >>> 22) | (a! << 10));
      const maj = (a! & b!) ^ (a! & c!) ^ (b! & c!);
      const t2 = (S0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d! + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0]! + a!) >>> 0;
    h[1] = (h[1]! + b!) >>> 0;
    h[2] = (h[2]! + c!) >>> 0;
    h[3] = (h[3]! + d!) >>> 0;
    h[4] = (h[4]! + e!) >>> 0;
    h[5] = (h[5]! + f!) >>> 0;
    h[6] = (h[6]! + g!) >>> 0;
    h[7] = (h[7]! + hh!) >>> 0;
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) outView.setUint32(i * 4, h[i]!);
  return out;
}

/** HMAC-SHA256 of text with a text key (both UTF-8), in hex: the same as Node's createHmac. */
export function hmacSha256Hex(key: string, text: string): string {
  const encoder = new TextEncoder();
  let k: Uint8Array = encoder.encode(key);
  if (k.length > 64) k = sha256(k);
  const block = new Uint8Array(64);
  block.set(k);
  const inner = new Uint8Array(64),
    outer = new Uint8Array(64);
  for (let i = 0; i < 64; i++) {
    inner[i] = block[i]! ^ 0x36;
    outer[i] = block[i]! ^ 0x5c;
  }
  const message = encoder.encode(text);
  const first = new Uint8Array(64 + message.length);
  first.set(inner);
  first.set(message, 64);
  const innerHash = sha256(first);
  const second = new Uint8Array(64 + 32);
  second.set(outer);
  second.set(innerHash, 64);
  return Array.from(sha256(second), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function base64url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function unbase64url(text: string): string | undefined {
  try {
    const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4));
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
  } catch {
    return undefined;
  }
}
