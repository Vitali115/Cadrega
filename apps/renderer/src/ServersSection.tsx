import { useEffect, useRef, useState } from "react";
import type { Client } from "@cadrega/client";
import type { EnvironmentResource } from "@cadrega/contracts";
import type { BrowserPageState } from "../../../packages/contracts/src/browser-remote";
import { inOtherWindow, otherComputer } from "./inWindow";
import { useAskPanel, type PanelOp } from "./remoteWindow";
import { armAnchor, armControl, onArmRefused } from "./surfaces/arming";
import { LIST_MOVED } from "./orchestraChats";
import { switchOffWords } from "./remoteBrowserWords";
import { t, useT } from "./i18n";

/**
 * Delivery 3, THE CHAT'S SERVERS in the Riepilogo (pinned and popover), on this Mac and on a page of
 * another Computer alike: each server a row with its port(s) as data, who started it (a terminal of
 * the chat or one of its agents) and since when; «Apri» asks the chat's OWN Computer to open
 * `http://localhost:<port>` in a tab of that chat: here a tab of this Mac's browser; there a tab of
 * that Computer's (`browser.openServer`, which it checks against the ports its service reports for
 * that chat NOW), which this window then shows (`remote.panel {op:"browser"}` with the request id).
 * On a page of another Computer «Apri» is a consequential control (surfaces/arming.ts): its row is
 * its anchor.
 */

export interface ServerRow {
  resourceId: string;
  title: string;
  /** Each port it listens on, with since when it was seen listening (ms). */
  ports: Array<{ port: number; since: number }>;
  startedBy: "terminal" | "agent" | null;
  since: number;
}

/**
 * The chat's servers: what listens, newest last; an older Computer's resources by their `ports` alone.
 * ONE ROW PER PORT'S SERVER: `environment.list` gives the terminals and the listening processes, and
 * a terminal's resource repeats its own processes' ports. A port is offered once, on the row of the
 * process that listens (who started it, since when); a terminal keeps a port only when no row of a
 * process of its own offers it (and is no server row when none is left).
 */
export function serversOf(resources: readonly EnvironmentResource[]): ServerRow[] {
  const live = resources.filter((r) => r.status !== "exited");
  const portsOf = (r: EnvironmentResource) => (r.listening?.length ? r.listening.map((l) => ({ port: l.port, since: l.since })) : r.ports.map((port) => ({ port, since: r.startedAt })));
  // The ports each terminal's own processes already offer on their rows.
  const offered = new Map<string, Set<number>>();
  for (const r of live)
    if (r.kind !== "terminal" && r.terminalId) for (const { port } of portsOf(r)) offered.set(r.terminalId, (offered.get(r.terminalId) ?? new Set()).add(port));
  return live
    .map((r) => ({ r, ports: r.kind === "terminal" ? portsOf(r).filter(({ port }) => !offered.get(r.id)?.has(port)) : portsOf(r) }))
    .filter(({ ports }) => ports.length)
    .map(({ r, ports }) => {
      return {
        resourceId: r.id,
        title: r.title,
        ports: [...ports].sort((a, b) => a.port - b.port),
        startedBy: r.startedBy ?? (r.source === "agent" ? "agent" : r.terminalId || r.kind === "terminal" ? "terminal" : null),
        since: Math.min(r.startedAt, ...ports.map((p) => p.since)),
      };
    })
    .sort((a, b) => a.since - b.since);
}

/** Who started it and since when, in the card's words. */
export function serverWords(row: ServerRow, now = Date.now()) {
  const who =
    row.startedBy === "agent"
      ? t("workspace.servers.startedByAgent")
      : row.startedBy === "terminal"
        ? t("workspace.servers.startedByTerminal")
        : t("workspace.servers.listening");
  const minutes = Math.max(0, Math.round((now - row.since) / 60_000));
  const since =
    minutes < 1
      ? t("workspace.servers.sinceNow")
      : minutes < 60
        ? t("workspace.servers.sinceMinutes", { minutes })
        : t("workspace.servers.sinceHours", { hours: Math.floor(minutes / 60) });
  return `${who} · ${since}`;
}

/** The address «Apri» opens: the server's port on the chat's own Computer. */
export const serverAddress = (port: number) => `http://localhost:${port}/`;

/** What «Apri» says when that Computer's switch is off: where it is turned on. */
export { switchOffWords };

/**
 * «Apri» on a page of another Computer: that Computer opens the server's port in a tab of the chat,
 * held by this window; then this window is asked to show that tab, with the request's id (the shell
 * selects it once the answer and that Computer's list agree, whatever their order). What did not
 * happen is said in that Computer's words.
 */
export async function openServerThere(
  client: Pick<Client, "request">,
  ask: ((op: PanelOp) => Promise<unknown>) | null,
  open: { conversationId: string; resourceId: string; port: number },
  requestId: string = crypto.randomUUID(),
): Promise<string | null> {
  try {
    const answer = await client.request<{ state: BrowserPageState }>({ method: "browser.openServer", ...open, requestId } as never);
    if (ask) await ask({ op: "browser", id: answer.state.pageId, requestId });
    return null;
  } catch (error) {
    const said = error instanceof Error ? error.message : String(error);
    // That Computer's switch off: say where it is turned on.
    return /\boff\b|Browser da altri Computer/i.test(said) ? switchOffWords(otherComputer()) : said;
  }
}

/** «Apri» on this Mac: a tab of this Mac's browser for the chat, at the server's port. */
export function openServerHere(client: Pick<Client, "error">, conversationId: string, port: number) {
  const bridge = window.cadregaDesktop?.browser;
  // No app around the page (a page opened in a plain browser): no browser of the chat to open it in.
  if (!bridge) return;
  void bridge.action({ conversationId, cwd: "" }, { action: "open", newTab: true, url: serverAddress(port) }).catch((error) => client.error.set(String(error)));
}

export function ServersSection({ client, conversationId, resources }: { client: Client; conversationId: string; resources: readonly EnvironmentResource[] }) {
  const t = useT();
  const servers = serversOf(resources);
  const other = inOtherWindow();
  const ask = useAskPanel();
  const [said, setSaid] = useState<Record<string, string>>({});
  if (!servers.length) return null;
  const open = async (row: ServerRow, port: number) => {
    if (!other) return openServerHere(client, conversationId, port);
    const words = await openServerThere(client, ask, { conversationId, resourceId: row.resourceId, port });
    setSaid((s) => ({ ...s, [row.resourceId]: words ?? "" }));
  };
  return (
    <div className="activity-group" data-group="servers">
      <div className="activity-rule" />
      <div className="activity-head">
        <span className="activity-head-label">{t("workspace.servers.heading")}</span>
      </div>
      {servers.map((row) => (
        <ServerLine key={row.resourceId} row={row} said={said[row.resourceId] || null} onOpen={(port) => void open(row, port)} onMoved={() => setSaid((s) => ({ ...s, [row.resourceId]: LIST_MOVED }))} />
      ))}
    </div>
  );
}

function ServerLine({ row, said, onOpen, onMoved }: { row: ServerRow; said: string | null; onOpen: (port: number) => void; onMoved: () => void }) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  // The gate's refusal (another Computer's page): the press landed on a row that had just moved.
  useEffect(() => {
    const buttons = [...(box.current?.querySelectorAll("button") ?? [])];
    const stops = buttons.map((button) => onArmRefused(button, onMoved));
    return () => stops.forEach((stop) => stop());
  }, [row.resourceId, row.ports.map((p) => p.port).join(",")]);
  return (
    <div
      ref={box}
      className="activity-row activity-server"
      {...armAnchor(`server:${row.resourceId}:${row.ports.map((p) => p.port).join(",")}`)}
      data-server-id={row.resourceId}
    >
      <div className="activity-server-text">
        <span className="activity-label">{row.title}</span>
        <span className="activity-server-meta">{serverWords(row)}</span>
        {said && (
          <span className="activity-server-said" role="status">
            {said}
          </span>
        )}
      </div>
      <div className="activity-server-ports">
        {row.ports.map(({ port }) => (
          <button
            key={port}
            type="button"
            className="activity-server-port"
            data-server-port={port}
            {...armControl}
            aria-label={t("workspace.servers.openPortAria", { port })}
            title={t("workspace.servers.openPortTitle", { port })}
            onClick={() => onOpen(port)}
          >
            <span className="activity-server-address">:{port}</span>
            <span className="activity-server-open">{t("common.open")}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
