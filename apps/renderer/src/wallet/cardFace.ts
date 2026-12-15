import { WALLET_CATALOG, type WalletCatalogEntry, type WalletConnection } from "@cadrega/contracts";
import { MCP_GLYPH_PATH } from "../EventIcons";
import { formatDate, formatNumber, getLocale, t, tPlural } from "../i18n";
import { WALLET_LOGOS } from "./logos";

/**
 * What a card says and how it is finished. Each service has one look, its own: a known one in its colour,
 * anything else in neutral glass. What is printed
 * on it is drawn here, once, and the renderer lays it on a surface it lights (deckGpu.ts).
 */
export type CardFinish = "solid" | "glass" | "metal";
export type CardSpec = {
  key: string;
  label: string;
  sub?: string;
  logo?: string;
  mark: string;
  tint: string;
  finish: CardFinish;
  chips: string[];
  foot: string;
  /** Printed on its back, as a card's number is. */
  address?: string;
  lines?: readonly (readonly [string, string])[];
  /** How lit it is: a card that cannot work yet looks it. */
  dim: number;
  /** Cadrega's own: its mark is the emblem, so it doesn't carry the small one, or the MCP mark, as well. */
  own?: boolean;
};

export const FACE_WIDTH = 1040;
export const FACE_HEIGHT = 656;
export const CARD_RATIO = FACE_WIDTH / FACE_HEIGHT;

const channel = (hex: string, from: number) => parseInt(hex.slice(from, from + 2), 16) / 255;
export const rgbOf = (hex: string): [number, number, number] => {
  const full = hex.length === 4 ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}` : hex;
  return [channel(full, 1), channel(full, 3), channel(full, 5)];
};
const linear = (value: number) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
export const luminance = (hex: string) => {
  const [r, g, b] = rgbOf(hex).map(linear) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const inkOf = (spec: Pick<CardSpec, "tint" | "finish">) => (spec.finish === "solid" && luminance(spec.tint) > 0.42 ? "#141414" : "#ffffff");
const initial = (label: string) => [...label.trim()][0]?.toUpperCase() ?? "?";

export function cardOfEntry(entry: WalletCatalogEntry): CardSpec {
  return {
    key: `entry:${entry.id}`,
    label: entry.label,
    ...(WALLET_LOGOS[entry.id] ? { logo: entry.id } : {}),
    mark: initial(entry.label),
    tint: entry.color,
    finish: "solid",
    chips: [
      entry.access === "signin"
        ? t("wallet.card.access.signin")
        : entry.access === "own-client"
          ? t("wallet.card.access.ownClient")
          : t("wallet.card.access.approvedClients"),
    ],
    foot: "MCP",
    dim: 1,
  };
}

/** A card in the wallet. It wears its service's look when the service is known, and glass when it is not. */
export function cardOfConnection(connection: WalletConnection): CardSpec {
  const known = WALLET_CATALOG.find((entry) => entry.id === connection.catalogId);
  const local = connection.transport.kind === "stdio";
  const address = connection.transport.kind === "http" ? connection.transport.url.replace(/\{\{secret:[^}]+\}\}/g, "•••") : [connection.transport.command, ...connection.transport.args].join(" ").replace(/\{\{secret:[^}]+\}\}/g, "•••");
  const status =
    connection.status === "needs-login"
      ? t("wallet.card.status.needsLogin")
      : connection.status === "needs-secret"
        ? t("wallet.card.status.needsSecret")
        : connection.status === "paused"
          ? t("wallet.card.status.paused")
          : connection.status === "signing-in"
            ? t("wallet.card.status.signingIn")
            : "";
  return {
    key: connection.id,
    label: connection.label,
    ...(connection.identity ? { sub: connection.identity } : {}),
    ...(known && WALLET_LOGOS[known.id] ? { logo: known.id } : {}),
    mark: initial(connection.label),
    tint: connection.color ?? known?.color ?? "#6b6f76",
    finish: known || connection.color ? "solid" : "glass",
    chips: [...(status ? [status] : []), local ? t("wallet.card.location.local") : t("wallet.card.location.remote"), ...(connection.onlyRead ? [t("wallet.card.readOnly")] : [])],
    foot: connection.tools.length ? tPlural("wallet.card.tools", connection.tools.length) : "MCP",
    address,
    lines: [
      [t("wallet.card.meta.added"), formatDate(connection.createdAt, { day: "numeric", month: "short", year: "numeric" })],
      [t("wallet.card.meta.calls"), formatNumber(connection.calls)],
      ...(connection.issuer ? ([[t("wallet.card.meta.signedInWith"), connection.issuer]] as const) : []),
    ],
    dim: connection.status === "ready" ? 1 : connection.status === "paused" ? 0.5 : 0.72,
  };
}

/** One card for everything that comes with Cadrega, with what it includes inside. */
export const CADREGA_CARD: CardSpec = {
  key: "cadrega",
  label: "Cadrega",
  mark: "▙▚",
  tint: "#111111",
  finish: "metal",
  chips: [],
  get foot() {
    return t("wallet.card.cadrega.foot");
  },
  own: true,
  dim: 1,
};

/** The neutral card at the end of the deck, and the first one a wallet ever has. */
export const ADD_CARD: CardSpec = {
  key: "add",
  get label() {
    return t("wallet.card.add.label");
  },
  get sub() {
    return t("wallet.card.add.sub");
  },
  mark: "+",
  tint: "#8a8d93",
  finish: "glass",
  chips: [],
  foot: "MCP",
  dim: 1,
};

let family = "";
const fontFamily = () => (family ||= getComputedStyle(document.body).fontFamily || "system-ui, sans-serif");

function pill(g: CanvasRenderingContext2D, right: number, top: number, text: string) {
  g.font = `500 27px ${fontFamily()}`;
  const width = g.measureText(text).width + 44;
  const height = 54;
  g.beginPath();
  g.roundRect(right - width, top, width, height, height / 2);
  g.fillStyle = "rgba(255, 255, 255, 0.94)";
  g.fill();
  g.fillStyle = "#101010";
  g.textBaseline = "middle";
  g.fillText(text, right - width + 22, top + height / 2 + 1);
  return right - width;
}
function fit(g: CanvasRenderingContext2D, text: string, room: number) {
  if (g.measureText(text).width <= room) return text;
  let cut = text;
  while (cut.length > 1 && g.measureText(`${cut}…`).width > room) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}…`;
}
function glyph(g: CanvasRenderingContext2D, path: string, x: number, y: number, size: number, box = 24) {
  g.save();
  g.translate(x, y);
  g.scale(size / box, size / box);
  g.fill(new Path2D(path));
  g.restore();
}

function drawFront(g: CanvasRenderingContext2D, spec: CardSpec) {
  const ink = inkOf(spec);
  const pad = 58;
  g.fillStyle = ink;
  g.textBaseline = "top";

  // On the right the status and where it runs, and what is left of the width for its name.
  let chipsLeft = FACE_WIDTH - pad;
  for (const chip of [...spec.chips].reverse()) chipsLeft = pill(g, chipsLeft, pad - 4, chip) - 12;
  g.fillStyle = ink;
  g.textBaseline = "top";
  g.font = `560 50px ${fontFamily()}`;
  g.fillText(fit(g, spec.label, chipsLeft - pad - 20), pad, pad);
  if (spec.sub) {
    g.globalAlpha = 0.68;
    g.font = `400 30px ${fontFamily()}`;
    g.fillText(fit(g, spec.sub, chipsLeft - pad - 20), pad, pad + 62);
    g.globalAlpha = 1;
  }

  // The service, in the middle, as a card carries its emblem.
  const logo = spec.logo ? WALLET_LOGOS[spec.logo] : undefined;
  const size = 186;
  const cx = FACE_WIDTH / 2;
  const cy = FACE_HEIGHT / 2 + 18;
  if (logo) {
    const [, , w, h] = logo.viewBox.split(/\s+/).map(Number) as [number, number, number, number];
    const [ox, oy] = logo.viewBox.split(/\s+/).map(Number) as [number, number];
    const scale = size / Math.max(w, h);
    g.save();
    g.translate(cx - (w * scale) / 2 - ox * scale, cy - (h * scale) / 2 - oy * scale);
    g.scale(scale, scale);
    for (const path of logo.paths) g.fill(new Path2D(path));
    g.restore();
  } else {
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.font = `500 176px ${fontFamily()}`;
    g.globalAlpha = 0.92;
    g.fillText(spec.mark, cx, cy + 6);
    g.globalAlpha = 1;
    g.textAlign = "left";
  }

  // Below, as on a card: its number on the left, the network on the right. Here the MCP mark and Cadrega's.
  const baseline = FACE_HEIGHT - pad - 2;
  if (!spec.own) glyph(g, MCP_GLYPH_PATH, pad - 3, baseline - 37, 42);
  g.textBaseline = "alphabetic";
  g.font = `500 32px ${fontFamily()}`;
  g.globalAlpha = 0.86;
  g.fillText(spec.foot, spec.own ? pad : pad + 50, baseline - 5);
  g.globalAlpha = 1;
  if (spec.own) return;
  g.textAlign = "right";
  g.font = `600 38px ${fontFamily()}`;
  g.fillText("▙▚", FACE_WIDTH - pad, baseline - 3);
  g.textAlign = "left";
}

function drawBack(g: CanvasRenderingContext2D, spec: CardSpec) {
  const ink = inkOf(spec);
  const pad = 58;
  g.fillStyle = "rgba(0, 0, 0, 0.72)";
  g.fillRect(0, 74, FACE_WIDTH, 112);
  g.fillStyle = ink;
  g.textBaseline = "top";
  g.font = `500 30px ui-monospace, SFMono-Regular, Menlo, monospace`;
  g.fillText(fit(g, spec.address ?? spec.label, FACE_WIDTH - pad * 2), pad, 232);
  let y = 312;
  for (const [name, value] of spec.lines ?? []) {
    g.globalAlpha = 0.62;
    g.font = `400 28px ${fontFamily()}`;
    g.fillText(name, pad, y);
    g.globalAlpha = 1;
    g.font = `500 28px ${fontFamily()}`;
    g.fillText(fit(g, value, 620), 300, y);
    y += 50;
  }
  g.globalAlpha = 0.62;
  g.font = `400 26px ${fontFamily()}`;
  const baseline = FACE_HEIGHT - pad - 2;
  g.textBaseline = "alphabetic";
  g.fillText(fit(g, t("wallet.card.backNote"), FACE_WIDTH - pad * 2), pad, baseline - 3);
  g.globalAlpha = 1;
}

/** Everything a card prints, so a card is only redrawn when it changes. */
export const signatureOf = (spec: CardSpec) => JSON.stringify([getLocale(), spec.label, spec.sub, spec.logo, spec.mark, spec.tint, spec.finish, spec.chips, spec.foot, spec.address, spec.lines]);

const painted = new Map<string, { signature: string; front: HTMLCanvasElement; back: HTMLCanvasElement }>();
export function facesOf(spec: CardSpec) {
  const signature = signatureOf(spec);
  const kept = painted.get(spec.key);
  if (kept?.signature === signature) return kept;
  const make = (draw: (g: CanvasRenderingContext2D, card: CardSpec) => void) => {
    const canvas = document.createElement("canvas");
    canvas.width = FACE_WIDTH;
    canvas.height = FACE_HEIGHT;
    draw(canvas.getContext("2d")!, spec);
    return canvas;
  };
  const faces = { signature, front: make(drawFront), back: make(drawBack) };
  painted.set(spec.key, faces);
  return faces;
}

/** The look of a card without a GPU, and of the small ones in a catalog: its colour under the same print. */
export function surfaceOf(spec: Pick<CardSpec, "tint" | "finish">) {
  if (spec.finish === "glass") return "linear-gradient(160deg, #4a4b4e, #2a2b2d 55%, #36373a)";
  if (spec.finish === "metal") return "linear-gradient(150deg, #3a3a3d, #101012 45%, #2a2a2d)";
  return `linear-gradient(160deg, color-mix(in srgb, ${spec.tint} 88%, #fff), ${spec.tint} 46%, color-mix(in srgb, ${spec.tint} 82%, #000))`;
}
