import { EmptyGlyph } from "./EmptyState";
import { useContext, useEffect, useRef, useState } from "react";
import type { Client } from "@cadrega/client";
import type { EnvironmentResource, TerminalOutput } from "@cadrega/contracts";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import "./terminal.css";
import {
  currentTerminal,
  useEnvironment,
  resourceStatus,
  heavyWords,
  usageLabel,
} from "./environment";
import { workspaceStore } from "./workspaceState";
import { useCell } from "./ui";
import { appearanceStore } from "./appearance";
import { TabInFront, TabParked } from "./tabParked";
import { t, useLocale, useT } from "./i18n";

export const TERMINAL_POLL_DELAYS_MS = [120, 250, 500, 1000] as const;

/**
 * Progressive idle backoff for terminal output polling: 120 → 250 → 500 → 1000 ms cap
 * when no new bytes arrive, resetting immediately to 120 ms on user input, resize,
 * visibility return, or incoming output.
 */
export function createTerminalPoller({
  read,
  isPaused,
  onChunk,
  onError,
}: {
  read: () => Promise<TerminalOutput>;
  isPaused: () => boolean;
  onChunk: (chunk: TerminalOutput) => Promise<void> | void;
  onError: (error: unknown) => void;
}) {
  let disposed = false;
  let started = false;
  let polling = false;
  let idleStep = 0;
  let activity = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const schedule = (delay: number) => {
    clearTimeout(timer);
    if (!disposed) timer = setTimeout(() => void step(), delay);
  };

  const step = async () => {
    if (disposed || polling) return;
    polling = true;
    const seenActivity = activity;
    let delay: number = TERMINAL_POLL_DELAYS_MS[0];
    try {
      if (!isPaused()) {
        const chunk = await read();
        if (disposed) return;
        await onChunk(chunk);
        if (disposed) return;
        if (chunk.data.length >= 32000) {
          idleStep = 0;
          delay = 16;
        } else if (chunk.status === "exited") {
          idleStep = 0;
          delay = 1500;
        } else if (
          chunk.data.length > 0 ||
          chunk.reset ||
          activity !== seenActivity
        ) {
          idleStep = 1;
          delay = TERMINAL_POLL_DELAYS_MS[0];
        } else {
          delay =
            TERMINAL_POLL_DELAYS_MS[idleStep] ??
            TERMINAL_POLL_DELAYS_MS[TERMINAL_POLL_DELAYS_MS.length - 1];
          idleStep = Math.min(idleStep + 1, TERMINAL_POLL_DELAYS_MS.length - 1);
        }
      } else {
        delay =
          TERMINAL_POLL_DELAYS_MS[idleStep] ??
          TERMINAL_POLL_DELAYS_MS[TERMINAL_POLL_DELAYS_MS.length - 1];
        idleStep = Math.min(idleStep + 1, TERMINAL_POLL_DELAYS_MS.length - 1);
      }
    } catch (error) {
      idleStep = 0;
      delay = 2000;
      if (!disposed) onError(error);
    } finally {
      polling = false;
    }
    if (!disposed) schedule(delay);
  };

  const wake = () => {
    if (!started || disposed) return;
    activity++;
    idleStep = 0;
    if (!polling) {
      idleStep = 1;
      schedule(TERMINAL_POLL_DELAYS_MS[0]);
    }
  };

  return {
    start() {
      if (started || disposed) return;
      started = true;
      void step();
    },
    wake,
    dispose() {
      disposed = true;
      clearTimeout(timer);
    },
  };
}

function TerminalSurface({
  client,
  conversationId,
  id,
  onError,
}: {
  client: Client;
  conversationId: string;
  id: string;
  onError: (error: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  useLocale();
  const theme = useCell(appearanceStore(client).theme);
  const parkedNow = useRef(false);
  parkedNow.current = useContext(TabParked);
  // In front it takes the keyboard, whether it has just mounted or was there already,
  // parked or as a window of the Panoramica.
  const front = useContext(TabInFront),
    shown = useRef<Terminal | null>(null),
    wakePoll = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (front) {
      shown.current?.focus();
      wakePoll.current?.();
    }
  }, [front]);
  useEffect(() => {
    const terminal = new Terminal({
      cursorBlink: false,
      scrollback: 2000,
      fontSize: 13,
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
      allowProposedApi: false,
      // No fill of its own: the panel behind it, glass and blur included, as the canvas.
      allowTransparency: true,
      theme:
        theme === "light"
          ? { background: "#00000000", foreground: "#242424", cursor: "#242424" }
          : { background: "#00000000", foreground: "#dddddd", cursor: "#dddddd" },
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(host.current!);
    shown.current = terminal;
    let disposed = false,
      offset = 0,
      input = "",
      inputPending = false;
    let resizeTimer: ReturnType<typeof setTimeout>,
      inputTimer: ReturnType<typeof setTimeout>;
    const poller = createTerminalPoller({
      read: () =>
        client.request<TerminalOutput>({
          method: "terminal.read",
          conversationId,
          id,
          offset,
        }),
      isPaused: () => document.hidden || parkedNow.current,
      onChunk: async (chunk) => {
        if (chunk.reset) {
          terminal.reset();
          if (chunk.dropped)
            terminal.writeln(`${t("workspace.terminal.truncatedLog")}\r`);
        }
        offset = chunk.offset;
        // Drain xterm before requesting more: even a noisy server cannot queue unbounded writes.
        if (chunk.data)
          await new Promise<void>((resolve) =>
            terminal.write(chunk.data, resolve),
          );
      },
      onError: (error) => onError(String(error)),
    });
    wakePoll.current = poller.wake;
    const request = (
      method: "terminal.write" | "terminal.resize",
      extra: object,
    ) =>
      client.request({ method, conversationId, id, ...extra } as Parameters<
        Client["request"]
      >[0]);
    const flushInput = async () => {
      if (disposed || inputPending || !input) return;
      inputPending = true;
      const data = input.slice(0, 16000);
      input = input.slice(data.length);
      try {
        await request("terminal.write", { data });
        if (!disposed) poller.wake();
      } catch (error) {
        input = "";
        if (!disposed) onError(String(error));
      } finally {
        inputPending = false;
        if (input && !disposed) void flushInput();
      }
    };
    const data = terminal.onData((value) => {
      if (input.length + value.length > 65536) {
        onError(t("workspace.terminal.inputTooLong"));
        return;
      }
      input += value;
      poller.wake();
      clearTimeout(inputTimer);
      inputTimer = setTimeout(() => void flushInput(), 8);
    });
    const resize = () => {
      poller.wake();
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (
          disposed ||
          !host.current?.clientWidth ||
          !host.current.clientHeight
        )
          return;
        fit.fit();
        poller.wake();
        void request("terminal.resize", {
          cols: Math.max(20, Math.min(400, terminal.cols)),
          rows: Math.max(5, Math.min(200, terminal.rows)),
        }).catch((error) => {
          if (!disposed) onError(String(error));
        });
      }, 100);
    };
    const onVisibility = () => {
      if (!document.hidden && !parkedNow.current) poller.wake();
    };
    document.addEventListener("visibilitychange", onVisibility);
    const observer = new ResizeObserver(resize);
    observer.observe(host.current!);
    resize();
    poller.start();
    terminal.focus();
    return () => {
      disposed = true;
      wakePoll.current = null;
      poller.dispose();
      clearTimeout(resizeTimer);
      clearTimeout(inputTimer);
      document.removeEventListener("visibilitychange", onVisibility);
      observer.disconnect();
      data.dispose();
      terminal.dispose();
    };
  }, [client, conversationId, id, theme, onError]);
  return (
    <div
      className="terminal-surface"
      ref={host}
      aria-label={t("workspace.terminal.surfaceAria")}
    />
  );
}

/**
 * The end of a terminal's output as the lines it shows, for the tab preview:
 * one bounded read, parsed by an xterm that is never drawn, so colours, cursor
 * moves and carriage returns land as they would on screen.
 */
export function TerminalTail({
  client,
  conversationId,
  id,
  lines = 12,
}: {
  client: Client;
  conversationId: string;
  id: string;
  lines?: number;
}) {
  const [shown, setShown] = useState<string[] | null>(null);
  useEffect(() => {
    let disposed = false,
      terminal: Terminal | undefined;
    void client
      .request<TerminalOutput>({
        method: "terminal.read",
        conversationId,
        id,
        tail: 8192,
      })
      .then((chunk) => {
        if (disposed) return;
        // The shell wraps and redraws its lines for its own width: parsed at
        // another one, a long prompt would overwrite itself.
        terminal = new Terminal({
          cols: chunk.cols ?? 80,
          rows: chunk.rows ?? 24,
          scrollback: 400,
        });
        const parser = terminal;
        return new Promise<Terminal>((resolve) =>
          parser.write(chunk.data, () => resolve(parser)),
        );
      })
      .then((terminal) => {
        if (disposed || !terminal) return;
        const buffer = terminal.buffer.active,
          out: string[] = [];
        for (let i = 0; i < buffer.length; i++)
          out.push(buffer.getLine(i)?.translateToString(true) ?? "");
        while (out.length && !out.at(-1)!.trim()) out.pop();
        setShown(out.slice(-lines));
      })
      .catch(() => {
        if (!disposed) setShown([]);
      });
    return () => {
      disposed = true;
      terminal?.dispose();
    };
  }, [client, conversationId, id, lines]);
  if (!shown) return null;
  return (
    <div className="tab-preview-code is-terminal">
      {shown.map((line, i) => (
        <div key={i}>{line || " "}</div>
      ))}
    </div>
  );
}

export default function TerminalPanel({
  client,
  conversationId,
}: {
  client: Client;
  conversationId: string;
}) {
  const t = useT();
  const state = useEnvironment(client, conversationId);
  const store = workspaceStore(client);
  const selected = useCell(store.terminalSelection(conversationId));
  const sessions = state.resources.filter((r) => r.kind === "terminal");
  const current = currentTerminal(state.resources, selected);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [epoch, setEpoch] = useState(0);
  async function act(action: "new" | "stop" | "clear" | "remove") {
    setBusy(true);
    setError("");
    try {
      if (action === "new") {
        const terminal = await client.request<EnvironmentResource>({
          method: "terminal.open",
          conversationId,
        });
        store.selectTerminal(conversationId, terminal.id);
      } else if (current) {
        await client.request({
          method:
            action === "stop"
              ? "environment.stop"
              : action === "clear"
                ? "terminal.clear"
                : "terminal.remove",
          conversationId,
          id: current.id,
        });
        if (action === "clear") setEpoch((n) => n + 1);
      }
      state.refresh();
    } catch (error) {
      setError(String(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      className="terminal-panel"
      aria-label={t("workspace.terminal.panelAria")}
    >
      <header className="terminal-toolbar">
        <select
          aria-label={t("workspace.terminal.activeAria")}
          value={current?.id ?? ""}
          onChange={(event) =>
            store.selectTerminal(conversationId, event.target.value)
          }
        >
          {!sessions.length && <option value="">{t("workspace.terminal.none")}</option>}
          {sessions.map((s) => (
            <option key={s.id} value={s.id}>
              {s.title} · {s.status === "exited" ? t("workspace.terminal.exitedLower") : `PID ${s.pid}`}
              {s.usage ? ` · ${usageLabel(s)}${s.usage.heavy ? " ⚠︎" : ""}` : ""}
            </option>
          ))}
        </select>
        {current?.usage && (
          // What it costs now; amber past 4 GB or a CPU high for a minute (nothing is stopped for it).
          <span className={`terminal-usage${current.usage.heavy ? " is-heavy" : ""}`} title={heavyWords(current) || undefined}>
            {usageLabel(current)}
          </span>
        )}
        <button disabled={busy} onClick={() => void act("new")}>
          {t("workspace.terminal.new")}
        </button>
        {current && (
          <button disabled={busy} onClick={() => void act("clear")}>
            {t("workspace.terminal.clear")}
          </button>
        )}
        {current && (
          <button
            disabled={busy}
            onClick={() =>
              void act(current.status === "exited" ? "remove" : "stop")
            }
          >
            {current.status === "exited" ? t("workspace.terminal.remove") : t("workspace.terminal.stop")}
          </button>
        )}
      </header>
      {(error || state.error) && (
        <div className="terminal-error" role="alert">
          {error || state.error}
        </div>
      )}
      {current ? (
        <>
          <div className="terminal-status">
            {resourceStatus(current)} · {current.cwd}
          </div>
          <TerminalSurface
            key={`${current.id}:${epoch}`}
            client={client}
            conversationId={conversationId}
            id={current.id}
            onError={setError}
          />
        </>
      ) : (
        <div className="tool-view-empty tool-empty-state">
          <EmptyGlyph kind="terminal" size={44} />
          <strong>{t("workspace.terminal.none")}</strong>
          <span>{t("workspace.terminal.empty")}</span>
        </div>
      )}
    </section>
  );
}
