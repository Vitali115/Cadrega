import type { Activity } from "./activity";

/**
 * A visual block: an HTML page an agent shows in the chat, with show_widget (the
 * page alone) or canvas_show (a board of a canvas).
 *
 * The page is laid out as wide as the chat's text when it is shown (the
 * renderer tells the core; VISUAL_WIDTH until it has). Where the desktop runs, it measures the
 * page's height and takes its stills before the tool returns, with the
 * timeline's own engine and fonts; elsewhere the page tells its height when it
 * loads. The timeline receives only this reference, once, when the tool ends:
 * the page's bytes, its stills and its messages never travel through the
 * journal, the chat's events or React state. They load over HTTP from the core
 * into a sandboxed frame, a renderer process of its own.
 */
/** The chat's text at its widest: the timeline's 1040 px less the reply's
 * 16 px on each side (--timeline-width, .response-block in design.css). */
export const VISUAL_WIDTH = 1008;
/** The widths a page is laid out at, however narrow or wide the chat. */
export const VISUAL_MIN_WIDTH = 320;
export const VISUAL_MAX_WIDTH = 1600;
/**
 * The only network a page reaches, a widget in the chat or a board of a canvas:
 * the CDNs Claude's own visuals allow, for scripts, styles, fonts, images and
 * module imports.
 */
export const VISUAL_CDN = [
  "https://cdnjs.cloudflare.com",
  "https://cdn.jsdelivr.net",
  "https://unpkg.com",
  "https://esm.sh",
] as const;
const CDN = VISUAL_CDN.join(" ");
/**
 * The policy every page runs under, in the chat and in the canvas alike: a
 * sandbox of its own, inline scripts and styles, embedded media, and nothing
 * from the network but the CDNs.
 */
export const VISUAL_POLICY = `sandbox allow-scripts allow-forms allow-modals; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' data: blob: ${CDN}; style-src 'unsafe-inline' data: blob: ${CDN}; img-src data: blob: ${CDN}; font-src data: blob: ${CDN}; media-src data: blob:; connect-src ${CDN}; frame-src blob: data:`;
/**
 * One mode's colours as Settings › Appearance keeps them, after Codex's themes:
 * the surface, the ink written on it, the accent and how far apart the greys
 * between them sit (0–100, 50 as drawn).
 */
export interface VisualPalette {
  surface: string;
  ink: string;
  accent: string;
  contrast?: number;
}
/** Cadrega's own colours: what a page gets until the person picks others. */
export const VISUAL_PALETTES: { dark: VisualPalette; light: VisualPalette } = {
  dark: { surface: "#141414", ink: "#dedede", accent: "#339cff", contrast: 50 },
  light: { surface: "#f9f9f9", ink: "#212121", accent: "#339cff", contrast: 50 },
};
/** Series colours, light and dark, in this order: eight hues validated for
 * colour-blind readers next to each other; the first three hold apart in any
 * chart (the dataviz reference palette). */
const CHART: [string, string][] = [
  ["#2a78d6", "#3987e5"],
  ["#eb6834", "#d95926"],
  ["#1baf7a", "#199e70"],
  ["#eda100", "#c98500"],
  ["#e87ba4", "#d55181"],
  ["#008300", "#008300"],
  ["#6250d6", "#9085e9"],
  ["#e34948", "#e66767"],
];
/** Status hues, never themed and never a series. */
const STATUS = { success: "#0ca30c", warning: "#fab219", danger: "#d03b3b" };

/**
 * The theme every page gets, in the chat and in the canvas: the style
 * variables of MCP Apps, the standard Claude's own visuals use
 * (--color-background-primary, --color-text-secondary, --font-sans,
 * --border-radius-md…), plus --color-chart-1…8 for series. Each colour is
 * light-dark(), so it follows the page's colour scheme: the person's mode in
 * the chat, light on a canvas board that sets none. Colours are registered as
 * <color>, so a script reads them resolved, as rgb(), for a canvas chart.
 * Its values come from the person's palette in Settings › Appearance (Cadrega's
 * own until they pick another, or change one by hand), and its font.
 */
export interface VisualAppearance {
  font?: string;
  themes?: { dark?: Partial<VisualPalette>; light?: Partial<VisualPalette> };
}
/**
 * The person's palettes, each colour checked, Cadrega's own where unset. It
 * takes the saved appearance as it is: a core or renderer older than the
 * palettes in Settings has none, and gets Cadrega's.
 */
export function visualPalettes(saved?: object | null) {
  const appearance = (saved ?? undefined) as VisualAppearance | undefined;
  const palette = (mode: "dark" | "light"): Required<VisualPalette> => {
    const own = appearance?.themes?.[mode] ?? {},
      base = VISUAL_PALETTES[mode];
    const colour = (key: "surface" | "ink" | "accent") =>
      HEX.test(own[key] ?? "") ? own[key]!.toLowerCase() : base[key];
    const contrast = Number(own.contrast);
    return {
      surface: colour("surface"),
      ink: colour("ink"),
      accent: colour("accent"),
      contrast: Number.isFinite(contrast)
        ? Math.max(0, Math.min(100, contrast))
        : 50,
    };
  };
  return { light: palette("light"), dark: palette("dark") };
}
export function visualStyleSheet(saved?: object | null) {
  const appearance = (saved ?? undefined) as VisualAppearance | undefined;
  const { light, dark } = visualPalettes(appearance);
  /** A colour per mode, as light-dark(). */
  const both = (pick: (p: Required<VisualPalette>) => string) =>
    `light-dark(${pick(light)}, ${pick(dark)})`;
  /** A grey `share` % of the way from surface to ink, scaled by the contrast. */
  const grey = (share: number) => (p: Required<VisualPalette>) =>
    mix(p.ink, p.surface, Math.min(1, (share / 100) * (0.5 + p.contrast / 100)));
  /** `share` (0–1) of a hue over the surface, or of a status hue toward the ink. */
  const tint = (hue: (p: Required<VisualPalette>) => string, share: number) =>
    (p: Required<VisualPalette>) => mix(hue(p), p.surface, share);
  const toward = (hue: string, share: number) => (p: Required<VisualPalette>) =>
    mix(hue, p.ink, share);
  const accent = (p: Required<VisualPalette>) => p.accent;
  const colours: Record<string, string> = {
    "background-primary": both(grey(7)),
    "background-secondary": both(grey(3.5)),
    "background-tertiary": both((p) => p.surface),
    "background-inverse": both((p) => p.ink),
    "background-ghost": "transparent",
    "background-info": both(tint(accent, 0.16)),
    "background-danger": both(tint(() => STATUS.danger, 0.16)),
    "background-success": both(tint(() => STATUS.success, 0.16)),
    "background-warning": both(tint(() => STATUS.warning, 0.18)),
    "background-disabled": both(grey(5)),
    "text-primary": both((p) => p.ink),
    "text-secondary": both(grey(72)),
    "text-tertiary": both(grey(52)),
    "text-inverse": both((p) => p.surface),
    "text-ghost": both(grey(38)),
    "text-info": both((p) => mix(p.accent, p.ink, 0.85)),
    "text-danger": both(toward(STATUS.danger, 0.8)),
    "text-success": both(toward(STATUS.success, 0.75)),
    "text-warning": both(toward(STATUS.warning, 0.7)),
    "text-disabled": both(grey(35)),
    "border-primary": both(grey(30)),
    "border-secondary": both(grey(20)),
    "border-tertiary": both(grey(11)),
    "border-inverse": both((p) => p.ink),
    "border-ghost": "transparent",
    "border-info": both(tint(accent, 0.55)),
    "border-danger": both(tint(() => STATUS.danger, 0.55)),
    "border-success": both(tint(() => STATUS.success, 0.55)),
    "border-warning": both(tint(() => STATUS.warning, 0.55)),
    "border-disabled": both(grey(8)),
    "ring-primary": both(accent),
    "ring-secondary": both(grey(40)),
    "ring-inverse": both((p) => p.surface),
    "ring-info": both(accent),
    "ring-danger": both(() => STATUS.danger),
    "ring-success": both(() => STATUS.success),
    "ring-warning": both(() => STATUS.warning),
  };
  CHART.forEach(([l, d], i) => (colours[`chart-${i + 1}`] = `light-dark(${l}, ${d})`));
  const sans =
    appearance?.font === "inter"
      ? '"Inter", -apple-system, BlinkMacSystemFont, system-ui, sans-serif'
      : '-apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif';
  const sizes: [string, number, number][] = [
    ["text-xs", 11, 16],
    ["text-sm", 12, 17],
    ["text-md", 13, 19],
    ["text-lg", 15, 22],
    ["heading-xs", 12, 16],
    ["heading-sm", 13, 18],
    ["heading-md", 15, 20],
    ["heading-lg", 17, 22],
    ["heading-xl", 20, 26],
    ["heading-2xl", 24, 30],
    ["heading-3xl", 30, 36],
  ];
  const rest: Record<string, string> = {
    "font-sans": sans,
    "font-mono": 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
    "font-weight-normal": "400",
    "font-weight-medium": "500",
    "font-weight-semibold": "600",
    "font-weight-bold": "700",
    ...Object.fromEntries(
      sizes.flatMap(([name, size, line]) => [
        [`font-${name}-size`, `${size}px`],
        [`font-${name}-line-height`, `${line}px`],
      ]),
    ),
    "border-radius-xs": "3px",
    "border-radius-sm": "5px",
    "border-radius-md": "8px",
    "border-radius-lg": "12px",
    "border-radius-xl": "16px",
    "border-radius-full": "9999px",
    "border-width-regular": "1px",
    "shadow-hairline": "0 0 0 1px var(--color-border-tertiary)",
    "shadow-sm": "0 1px 2px rgb(0 0 0 / 0.12)",
    "shadow-md": "0 4px 12px rgb(0 0 0 / 0.16)",
    "shadow-lg": "0 12px 32px rgb(0 0 0 / 0.22)",
  };
  const names = Object.keys(colours);
  return (
    names
      .map((n) => `@property --color-${n}{syntax:"<color>";inherits:true;initial-value:transparent}`)
      .join("") +
    `:root{${names.map((n) => `--color-${n}:${colours[n]}`).join(";")};${Object.entries(rest)
      .map(([n, v]) => `--${n}:${v}`)
      .join(";")}}`
  );
}
/** A short name for a style sheet's version: pages cached by it change with it. */
export function visualThemeKey(sheet: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < sheet.length; i++)
    h = Math.imul(h ^ sheet.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, "0");
}
const HEX = /^#[0-9a-f]{6}$/i;
/** `share` of `a` and the rest of `b`, mixed in OKLab, as #rrggbb. */
function mix(a: string, b: string, share: number) {
  const x = oklab(a),
    y = oklab(b);
  return hex(x.map((v, i) => v * share + y[i]! * (1 - share)) as Lab);
}
type Lab = [number, number, number];
const linear = (c: number) =>
  c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
const gamma = (c: number) =>
  c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
function oklab(colour: string): Lab {
  const [r, g, b] = [1, 3, 5].map((i) =>
    linear(parseInt(colour.slice(i, i + 2), 16) / 255),
  ) as Lab;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b),
    m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b),
    s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
function hex([L, A, B]: Lab) {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3,
    m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3,
    s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return (
    "#" +
    [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ]
      .map((c) =>
        Math.round(Math.min(1, Math.max(0, gamma(c))) * 255)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
}
export const VISUAL_MIN_HEIGHT = 24;
export const VISUAL_MAX_HEIGHT = 4000;

export interface VisualRef {
  /** A page of the chat alone (show_widget), a board of a canvas (canvas_show), or an app's page for a tool it was called with. */
  kind: "widget" | "board" | "app";
  /** The call an app's page shows, for kind "app". */
  callId?: string;
  /** The board's canvas and id, for kind "board". */
  artifactId?: string;
  board?: string;
  /** The source shown: its sha256, so the page loads from an immutable URL. */
  sha256: string;
  /** The width the page is laid out at, in CSS pixels. */
  width: number;
  /** Its height as measured before it arrived; absent when nothing could
   * measure it, and the page then tells its own. */
  height?: number;
  /** Stills of the page at 2×, one per theme, served by the core. */
  posters: { dark?: string; light?: string };
  title?: string;
  /** It threw errors and drew nothing: the chat does not show it, the agent
   * was told and usually shows a fixed page next. */
  empty?: boolean;
}

const SHA256 = /^[a-f0-9]{64}$/;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POSTER = /^[a-z0-9.-]{1,120}\.jpg$/;

/** show_widget or canvas_show of Cadrega's own canvas server, however a provider names them. */
export function isVisualTool(activity: Activity | undefined) {
  if (activity?.kind !== "mcp") return false;
  const tool = activity.tool ?? "";
  return (
    // mcp__cadrega_canvas__show_widget (Claude), show_widget of server
    // cadrega_canvas (Codex), cadrega_canvas_show_widget (Antigravity, OpenCode),
    // mcp_cadrega_canvas.show_widget (Mistral Vibe).
    /(^|__|\.|^cadrega_canvas_)(canvas_show|show_widget)$/.test(tool) &&
    `${activity.server ?? ""} ${tool}`.includes("cadrega_canvas")
  );
}

/** A tool of a Connect Wallet server (`wallet_<slug>`, Mistral Vibe's `mcp_wallet_<slug>.<tool>` too): its result may carry the reference of a page. */
export function isWalletTool(activity: Activity | undefined) {
  if (activity?.kind !== "mcp") return false;
  const server = activity.server ?? "";
  if (server) return server.startsWith("wallet_");
  const tool = activity.tool ?? "";
  return /(^|__|\.|^mcp_)wallet_[a-z0-9_-]+/.test(tool);
}

/** A tool of an installed or agent-built App MCP server (`app_<slug>`). */
export function isAppTool(activity: Activity | undefined) {
  if (activity?.kind !== "mcp") return false;
  const server = activity.server ?? "";
  if (server) return server.startsWith("app_");
  const tool = activity.tool ?? "";
  // mcp__app_<slug>__<tool> (Claude), app_<slug>_<tool> (Antigravity, OpenCode),
  // mcp_app_<slug>.<tool> (Mistral Vibe).
  return /(^|__)app_[a-z0-9_]+__/.test(tool) || /^app_[a-z0-9]+_/.test(tool) || /^mcp_app_[a-z0-9_]+\./.test(tool);
}

/** A tool of either a Connect Wallet server or an App MCP server: its result may carry an app page reference. */
export function isAppOrWalletTool(activity: Activity | undefined) {
  return isWalletTool(activity) || isAppTool(activity);
}

/**
 * The gate to the MCP servers a provider is not given directly
 * (packages/providers/src/antigravity-mcp-gate.ts): one more server, whose
 * `list`, `schema` and `call` reach them with the same access. A call through
 * it is the call it makes: in the timeline, in an approval, and for the page it
 * shows (show_widget, canvas_show, the page of an app's or a Wallet's tool).
 */
export const TOOLS_GATE = "cadrega_tools";
/**
 * The gate's `call` however a provider names the tool: mcp__cadrega_tools__call
 * (Claude), mcp_cadrega_tools_call (the agy CLI), cadrega_tools_call (OpenCode),
 * cadrega_tools__call (Grok), mcp_cadrega_tools.call.
 */
const GATE_CALL = /^(?:mcp(?:__|_|\.))?cadrega_tools(?:__|_|\.)call$/;
/** A server's or a tool's name as MCP writes them. */
const MCP_NAME = /^[A-Za-z0-9_.-]{1,160}$/;

/**
 * A call of the gate's `call`, however a provider names it: tool `call` of
 * server cadrega_tools (Codex, agy's own record of an MCP call) or one of the
 * names above. Never a tool of another server, nor the gate's `list` or `schema`.
 */
export function isToolsGateCall(activity: Activity | undefined) {
  if (activity?.kind !== "mcp" && activity?.kind !== "tool") return false;
  const server = activity.server ?? "",
    tool = activity.tool ?? "";
  if (server && server !== TOOLS_GATE) return false;
  return (server === TOOLS_GATE && tool === "call") || GATE_CALL.test(tool);
}

/** The call a call through the gate makes. */
export interface ToolsGateCall {
  server: string;
  tool: string;
  /** The tool's input: an object, read out of its JSON text when a model sent it so; otherwise as given. */
  arguments?: unknown;
}

/**
 * The call the input of the gate's `call` makes, as a provider recorded it, as
 * a value or as its JSON text: `{server, tool, arguments}` (the arguments an
 * object or its JSON text: a model may send them so), inside agy's own record
 * of an MCP call (`{ServerName: "cadrega_tools", ToolName: "call", Arguments}`)
 * or Grok's use_tool of the gate's call (`tool_input`). Only names MCP writes,
 * and never the gate itself; anything else is no call.
 */
export function toolsGateCall(input: unknown): ToolsGateCall | undefined {
  let value = given(input);
  for (let depth = 0; depth < 2; depth++) {
    const v = plain(value);
    if (!v) return undefined;
    const server = own(v, "server"),
      tool = own(v, "tool");
    if (typeof server === "string" || typeof tool === "string") {
      if (
        typeof server !== "string" ||
        typeof tool !== "string" ||
        server === TOOLS_GATE ||
        !MCP_NAME.test(server) ||
        !MCP_NAME.test(tool)
      )
        return undefined;
      const rawArgs = own(v, "arguments");
      const args =
        typeof rawArgs === "string"
          ? (plain(json(rawArgs)) ?? rawArgs)
          : rawArgs;
      return { server, tool, ...(args !== undefined ? { arguments: args } : {}) };
    }
    if (depth > 0) return undefined;
    // agy's own record of an MCP call: it names the gate's call itself (PascalCase or camelCase).
    const record = mcpRecord(v);
    if (record) {
      if (record.server !== TOOLS_GATE || record.tool !== "call") return undefined;
      value = given(record.arguments);
      continue;
    }
    // Grok's use_tool of the gate's call.
    const toolName = own(v, "tool_name");
    if (typeof toolName === "string" && GATE_CALL.test(toolName)) {
      value = given(own(v, "tool_input"));
      continue;
    }
    return undefined;
  }
  return undefined;
}

/** show_widget or canvas_show of cadrega_canvas, by their own names. */
export function isVisualCall(server: unknown, tool: unknown) {
  return (
    server === "cadrega_canvas" &&
    (tool === "show_widget" || tool === "canvas_show")
  );
}

/**
 * A call through the gate's activity, read as the call it makes; undefined for
 * a page by any other name than show_widget or canvas_show of cadrega_canvas
 * (a model writes the call: `x__show_widget` of it shows nothing).
 */
export function toolsGateActivity(
  activity: Activity | undefined,
  call: { server: string; tool: string },
): Activity | undefined {
  const read: Activity = {
    ...activity,
    kind: "mcp",
    server: call.server.slice(0, 160),
    tool: call.tool.slice(0, 160),
  };
  return isVisualTool(read) && !isVisualCall(call.server, call.tool)
    ? undefined
    : read;
}

/**
 * The arguments a show_widget or canvas_show call was given, from its input as
 * a provider recorded it (canvas-show.ts `recall`): the arguments themselves,
 * or wrapped: in "arguments" (Antigravity's registry runtime), "tool_input"
 * (Grok's use_tool), "Arguments" (agy's own record of an MCP call), or a call
 * through the gate (`toolsGateCall`) that runs show_widget or canvas_show of
 * cadrega_canvas, its arguments perhaps JSON text. A call through the gate of
 * any other tool gives none.
 */
const VISUAL_TOOL_NAME =
  /^(?:mcp(?:__|_|\.))?cadrega_canvas(?:__|_|\.)(?:show_widget|canvas_show)$/;

export function visualCallArguments(
  input: string,
): Record<string, unknown> | undefined {
  const v = plain(json(input));
  if (!v) return undefined;
  const record = mcpRecord(v);
  if (record)
    return isVisualCall(record.server, record.tool)
      ? plain(given(record.arguments))
      : gatedVisual(v);
  const toolName = own(v, "tool_name");
  if (typeof toolName === "string") {
    if (GATE_CALL.test(toolName)) return gatedVisual(v);
    return VISUAL_TOOL_NAME.test(toolName)
      ? plain(given(own(v, "tool_input")))
      : undefined;
  }
  if (
    typeof own(v, "server") === "string" ||
    typeof own(v, "tool") === "string"
  )
    return gatedVisual(v);
  if (has(v, "arguments") || has(v, "tool_input"))
    return plain(given(has(v, "arguments") ? v.arguments : v.tool_input));
  return v;
}
function gatedVisual(input: unknown) {
  const call = toolsGateCall(input);
  return call && isVisualCall(call.server, call.tool)
    ? plain(call.arguments)
    : undefined;
}

/**
 * The input of the gate's `call` as it is written, given whole each time: the
 * call it makes once the strings of its "server" and "tool" are whole at its
 * top level, and the text of its arguments so far, which only grows: the
 * object as written, or a string's content decoded (a model may send the
 * arguments as JSON text). The core draws a page from that text while the
 * agent writes it (packages/core/src/widget-stream.ts). Each character is read
 * once; a text that does not extend the last one is read again from its start.
 * A record around the call (agy's, Grok's) is read once it is whole.
 */
export class ToolsGateInput {
  private text = "";
  private at = 0;
  private state: "open" | "key" | "colon" | "value" | "nested" | "next" | "end" | "invalid" = "open";
  private depth = 0;
  private quoted = false;
  private escaped = false;
  /** Where the top-level string being read starts. */
  private token = 0;
  private key = "";
  private server?: string;
  private tool?: string;
  /** The top-level "arguments": where its value starts, where it ends (-1 while open), and whether it is a string. */
  private args?: { start: number; end: number; string: boolean };
  /** A string's content decoded so far, and where its decoding stopped. */
  private decoded = { at: 0, text: "" };
  /** The call of a record read whole; null when it makes none. */
  private whole?: { call: ToolsGateCall; arguments?: string } | null;

  read(text: string): { server?: string; tool?: string; arguments?: string } {
    const known = this.text.length,
      from = Math.max(0, known - 32),
      head = Math.min(32, known);
    if (
      text.length < known ||
      text.slice(0, head) !== this.text.slice(0, head) ||
      text.slice(from, known) !== this.text.slice(from)
    )
      this.restart();
    this.text = text;
    this.scan();
    if (this.server !== undefined && this.tool !== undefined) {
      if (
        this.server === TOOLS_GATE ||
        !MCP_NAME.test(this.server) ||
        !MCP_NAME.test(this.tool)
      )
        return {};
      const args = this.argumentsText();
      return {
        server: this.server,
        tool: this.tool,
        ...(args !== undefined ? { arguments: args } : {}),
      };
    }
    if (this.state !== "end") return {};
    if (this.whole === undefined) {
      const call = toolsGateCall(text);
      this.whole = call
        ? {
            call,
            ...(call.arguments === undefined
              ? {}
              : {
                  arguments:
                    typeof call.arguments === "string"
                      ? call.arguments
                      : JSON.stringify(call.arguments),
                }),
          }
        : null;
    }
    if (!this.whole) return {};
    return {
      server: this.whole.call.server,
      tool: this.whole.call.tool,
      ...(this.whole.arguments !== undefined
        ? { arguments: this.whole.arguments }
        : {}),
    };
  }
  private restart() {
    this.at = 0;
    this.state = "open";
    this.depth = 0;
    this.quoted = this.escaped = false;
    this.token = 0;
    this.key = "";
    this.server = this.tool = this.args = this.whole = undefined;
    this.decoded = { at: 0, text: "" };
  }
  private scan() {
    const t = this.text;
    for (; this.at < t.length; this.at++) {
      if (this.state === "end" || this.state === "invalid") return;
      const c = t.charCodeAt(this.at);
      if (this.quoted) {
        if (this.escaped) this.escaped = false;
        else if (c === 0x5c) this.escaped = true;
        else if (c === 0x22) {
          this.quoted = false;
          if (this.depth === 0) this.closed();
        }
        continue;
      }
      if (c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09) continue;
      switch (this.state) {
        case "open":
          this.state = c === 0x7b ? "key" : "invalid";
          break;
        case "key":
          if (c === 0x22) {
            this.quoted = true;
            this.token = this.at;
          } else this.state = c === 0x7d ? "end" : "invalid";
          break;
        case "colon":
          this.state = c === 0x3a ? "value" : "invalid";
          break;
        case "value":
          if (this.key === "server" && c !== 0x22) this.server = undefined;
          if (this.key === "tool" && c !== 0x22) this.tool = undefined;
          if (this.key === "arguments")
            this.args =
              c === 0x7b || c === 0x22
                ? { start: this.at, end: -1, string: c === 0x22 }
                : undefined;
          if (c === 0x22) {
            this.quoted = true;
            this.token = this.at;
          } else if (c === 0x7b || c === 0x5b) {
            this.depth = 1;
            this.state = "nested";
          }
          // A number, true, false or null: its characters until "," or "}".
          else this.state = "next";
          break;
        case "nested":
          if (c === 0x22) this.quoted = true;
          else if (c === 0x7b || c === 0x5b) this.depth++;
          else if ((c === 0x7d || c === 0x5d) && --this.depth === 0) {
            if (this.key === "arguments" && this.args) this.args.end = this.at + 1;
            this.state = "next";
          }
          break;
        case "next":
          if (c === 0x2c) this.state = "key";
          else if (c === 0x7d) this.state = "end";
          break;
      }
    }
  }
  /** A top-level string ended: a key, or a member's value. */
  private closed() {
    if (this.state === "key") {
      this.key = this.string(this.token, this.at + 1) ?? "";
      this.state = "colon";
    } else if (this.state === "value") {
      if (this.key === "server") this.server = this.string(this.token, this.at + 1);
      else if (this.key === "tool") this.tool = this.string(this.token, this.at + 1);
      else if (this.key === "arguments" && this.args) this.args.end = this.at + 1;
      this.state = "next";
    }
  }
  private string(from: number, to: number) {
    if (to - from > 512) return undefined;
    const value = json(this.text.slice(from, to));
    return typeof value === "string" ? value : undefined;
  }
  private argumentsText() {
    const a = this.args;
    if (!a) return undefined;
    if (!a.string)
      return this.text.slice(a.start, a.end < 0 ? this.text.length : a.end);
    if (this.decoded.at <= a.start) this.decoded = { at: a.start + 1, text: "" };
    const more = unescapeJson(
      this.text,
      this.decoded.at,
      a.end < 0 ? this.text.length : a.end - 1,
    );
    this.decoded.at = more.at;
    this.decoded.text += more.text;
    return this.decoded.text;
  }
}
const ESCAPED: Record<string, string> = {
  '"': '"',
  "\\": "\\",
  "/": "/",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
};
/** A JSON string's content from `from` to `to`, decoded as far as its escapes are whole. */
function unescapeJson(text: string, from: number, to: number) {
  let out = "",
    at = from;
  while (at < to) {
    const slash = text.indexOf("\\", at);
    if (slash < 0 || slash >= to) {
      out += text.slice(at, to);
      at = to;
      break;
    }
    out += text.slice(at, slash);
    at = slash;
    if (at + 1 >= to) break;
    const escape = text[at + 1]!;
    if (escape === "u") {
      if (at + 6 > to) break;
      const hex = text.slice(at + 2, at + 6);
      if (/^[0-9a-fA-F]{4}$/.test(hex))
        out += String.fromCharCode(Number.parseInt(hex, 16));
      at += 6;
    } else {
      out += ESCAPED[escape] ?? escape;
      at += 2;
    }
  }
  return { at, text: out };
}
const has = (v: Record<string, unknown>, key: string) =>
  Object.prototype.hasOwnProperty.call(v, key);
const own = (v: Record<string, unknown>, key: string) =>
  has(v, key) ? v[key] : undefined;
/** agy's own record of an MCP call (`{ServerName, ToolName, Arguments}` or lowercase camelCase). */
function mcpRecord(v: Record<string, unknown>) {
  if (
    !has(v, "ServerName") &&
    !has(v, "ToolName") &&
    !has(v, "serverName") &&
    !has(v, "toolName")
  )
    return undefined;
  return {
    server: has(v, "ServerName") ? v.ServerName : v.serverName,
    tool: has(v, "ToolName") ? v.ToolName : v.toolName,
    arguments: has(v, "Arguments") ? v.Arguments : own(v, "arguments"),
  };
}
const plain = (value: unknown): Record<string, unknown> | undefined => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null
    ? (value as Record<string, unknown>)
    : undefined;
};
function json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
/** A value, or the JSON text of one. */
const given = (value: unknown) =>
  typeof value === "string" ? json(value) : value;

/** A reference as canvas_show returned it, checked field by field. */
export function visualRef(value: unknown): VisualRef | undefined {
  const v = value as Partial<VisualRef> | null;
  if (!v || typeof v !== "object") return undefined;
  if (v.kind === "app") {
    if (typeof v.callId !== "string" || !UUID.test(v.callId) || typeof v.sha256 !== "string" || !SHA256.test(v.sha256)) return undefined;
    return { kind: "app", callId: v.callId, sha256: v.sha256, width: 1, posters: {}, ...(typeof v.title === "string" && v.title ? { title: v.title.slice(0, 200) } : {}) };
  }
  const size = (n: unknown, min: number, max: number) =>
    typeof n === "number" && Number.isFinite(n) && n >= min && n <= max;
  // References written before widgets existed are boards.
  const kind = v.kind === "widget" ? "widget" : "board";
  if (
    (kind === "board" &&
      (typeof v.artifactId !== "string" ||
        !UUID.test(v.artifactId) ||
        typeof v.board !== "string" ||
        !v.board ||
        v.board.length > 200)) ||
    typeof v.sha256 !== "string" ||
    !SHA256.test(v.sha256) ||
    !size(v.width, 1, 4096) ||
    (v.height !== undefined &&
      !size(v.height, VISUAL_MIN_HEIGHT, VISUAL_MAX_HEIGHT))
  )
    return undefined;
  const posters: VisualRef["posters"] = {};
  for (const theme of ["dark", "light"] as const) {
    const file = v.posters?.[theme];
    if (typeof file === "string" && POSTER.test(file)) posters[theme] = file;
  }
  return {
    kind,
    ...(kind === "board" ? { artifactId: v.artifactId, board: v.board } : {}),
    sha256: v.sha256,
    width: Math.round(v.width!),
    ...(v.height !== undefined ? { height: Math.round(v.height) } : {}),
    posters,
    ...(typeof v.title === "string" && v.title
      ? { title: v.title.slice(0, 200) }
      : {}),
    ...(v.empty === true ? { empty: true } : {}),
  };
}

/**
 * The reference inside a canvas_show result as a provider recorded it: the
 * tool's JSON text, the MCP result around it ({content:[{type:"text"}]}), the
 * content blocks alone, or Grok's record of an MCP call
 * ({type:"MCP", output:{OkayOutput:"<the tool's text>"}}).
 */
export function visualOfResult(text: string): VisualRef | undefined {
  const walk = (value: unknown, depth: number): VisualRef | undefined => {
    if (depth > 4 || !value || typeof value !== "object") return undefined;
    if (Array.isArray(value)) {
      for (const block of value) {
        const found = walk(block, depth + 1);
        if (found) return found;
      }
      return undefined;
    }
    const v = value as Record<string, unknown>;
    if (v.visual) return visualRef(v.visual);
    // What wraps the tool's own result: MCP's structured content, Grok's
    // output and the text it holds when the call went well.
    for (const inner of [v.structuredContent, v.output, v.OkayOutput]) {
      const found = walk(typeof inner === "string" ? parse(inner) : inner, depth + 1);
      if (found) return found;
    }
    if (v.content) return walk(v.content, depth + 1);
    if (v.type === "text" && typeof v.text === "string")
      return walk(parse(v.text), depth + 1);
    return undefined;
  };
  return walk(parse(text), 0);
}
function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // Not one JSON value: a result's blocks joined by line, as Grok hands
    // them (the tool's JSON, then a note of its own). The JSON among them.
    const lines = text
      .split("\n", 16)
      .filter((line) => line.startsWith("{"))
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as unknown];
        } catch {
          return [];
        }
      });
    return lines.length ? lines : undefined;
  }
}
