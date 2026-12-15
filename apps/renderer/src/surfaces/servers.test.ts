import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { EnvironmentResource } from "@cadrega/contracts";

/**
 * Delivery 3, the chat's servers in the Riepilogo (ServersSection.tsx), on this Mac and on a page of
 * another Computer: each server a row with its ports as data, who started it and since when; «Apri»
 * asks the chat's own Computer for `http://localhost:<port>`.
 */
const page = vi.hoisted(() => ({ other: false, sent: [] as unknown[] }));
vi.mock("../inWindow", () => ({ inOtherWindow: () => page.other, otherComputer: () => "Mac mini" }));
vi.mock("./bridge", () => ({ shell: { request: async (r: unknown) => void page.sent.push(r) } }));
vi.mock("../ui", () => ({ useCell: (cell: { get(): unknown }) => cell.get(), Icon: () => null }));
vi.mock("../orchestraChats", () => ({ LIST_MOVED: "La riga si è spostata: riprova." }));

const { serversOf, serverWords, openServerThere, openServerHere, switchOffWords, ServersSection } = await import("../ServersSection");

const resource = (over: Partial<EnvironmentResource>): EnvironmentResource =>
  ({ id: "process:1:2", conversationId: "m1", kind: "server", source: "user", title: "vite", pid: 1, status: "running", startedAt: 1_000, ports: [], ...over }) as EnvironmentResource;

beforeEach(() => {
  page.other = false;
  page.sent.length = 0;
});

describe("the chat's servers as rows", () => {
  it("each server with its ports as data, who started it and since when; what does not listen is no server", () => {
    const rows = serversOf([
      resource({ id: "a", ports: [5173], listening: [{ port: 5173, since: 2_000 }, { port: 24678, since: 2_500 }], startedBy: "agent" }),
      resource({ id: "b", kind: "terminal", terminalId: "t1", ports: [3000], startedAt: 500 }),
      resource({ id: "c", ports: [] }),
      resource({ id: "d", ports: [8080], status: "exited" }),
    ]);
    expect(rows.map((r) => [r.resourceId, r.ports.map((p) => p.port), r.startedBy])).toEqual([
      // An older Computer's resource: its ports alone, since it started.
      ["b", [3000], "terminal"],
      ["a", [5173, 24678], "agent"],
    ]);
    expect(serverWords(rows[1]!, 2_000 + 5 * 60_000)).toBe("Avviato da un agente · da 5 min");
    expect(serverWords(rows[0]!, 600)).toBe("Avviato da un terminale · ora");
  });

  it("drawn the same on this Mac and on another Computer's page: ports as data with «Apri», the row its anchor", () => {
    for (const other of [false, true]) {
      page.other = other;
      const html = renderToStaticMarkup(
        createElement(ServersSection, { client: {} as never, conversationId: "m1", resources: [resource({ id: "a", listening: [{ port: 5173, since: 1 }], startedBy: "terminal" })] }),
      );
      expect(html).toContain('data-group="servers"');
      expect(html).toContain('data-server-id="a"');
      expect(html).toMatch(/data-server-port="5173" data-arm-control=""/);
      expect(html).toContain('data-arm="server:a:5173"');
      expect(html).toContain(":5173");
      expect(html).toContain("Avviato da un terminale");
    }
    expect(renderToStaticMarkup(createElement(ServersSection, { client: {} as never, conversationId: "m1", resources: [] }))).toBe("");
  });
});

describe("«Apri» on a page of another Computer", () => {
  it("asks that Computer to open the port for the chat, then this window to show that tab, with the same request id", async () => {
    const asked: unknown[] = [];
    const shown: unknown[] = [];
    const client = { request: async (r: unknown) => (asked.push(r), { state: { pageId: "p9" } }) };
    expect(await openServerThere(client as never, async (op) => void shown.push(op), { conversationId: "m1", resourceId: "a", port: 5173 }, "r1")).toBeNull();
    expect(asked).toEqual([{ method: "browser.openServer", conversationId: "m1", resourceId: "a", port: 5173, requestId: "r1" }]);
    expect(shown).toEqual([{ op: "browser", id: "p9", requestId: "r1" }]);
  });

  it("what did not happen is said: the switch off with where it is turned on, a port no longer the server's in that Computer's words", async () => {
    const refusing = (message: string) => ({ request: async () => { throw Object.assign(new Error(message), { status: 403 }); } });
    expect(await openServerThere(refusing("Browser da altri Computer è spento su questo Computer.") as never, null, { conversationId: "m1", resourceId: "a", port: 5173 })).toBe(
      switchOffWords("Mac mini"),
    );
    expect(switchOffWords("Mac mini")).toBe("Per vedere e usare il browser di «Mac mini» da qui, accendilo su «Mac mini»: Impostazioni › Computer › Browser da altri Computer.");
    expect(await openServerThere(refusing("Quel server non ascolta più su quella porta.") as never, null, { conversationId: "m1", resourceId: "a", port: 5173 })).toBe(
      "Quel server non ascolta più su quella porta.",
    );
  });
});

describe("«Apri» on this Mac", () => {
  it("a tab of this Mac's browser for the chat, at the server's port; nothing asked of any other Computer", async () => {
    const actions: unknown[] = [];
    vi.stubGlobal("window", { cadregaDesktop: { browser: { action: async (...a: unknown[]) => void actions.push(a) } } });
    openServerHere({ error: { set() {} } } as never, "l1", 3000);
    await new Promise((r) => setTimeout(r, 0));
    expect(actions).toEqual([[{ conversationId: "l1", cwd: "" }, { action: "open", newTab: true, url: "http://localhost:3000/" }]]);
    expect(page.sent).toEqual([]);
    vi.unstubAllGlobals();
  });
});

describe("one row per server: a port is offered once, on the row of the process that listens", () => {
  const terminal = (over: Partial<EnvironmentResource>) => resource({ kind: "terminal", source: "user", title: "zsh", ...over });

  it("a terminal and its process on one port: the process's row offers it, started by a terminal; the terminal does not repeat it", () => {
    const rows = serversOf([
      terminal({ id: "db73811e-0000-4000-8000-000000000000", ports: [52883], listening: [{ port: 52883, since: 2_000 }] }),
      resource({ id: "process:46513:1", terminalId: "db73811e-0000-4000-8000-000000000000", title: "node server.js", ports: [52883], listening: [{ port: 52883, since: 2_000 }] }),
    ]);
    expect(rows).toEqual([{ resourceId: "process:46513:1", title: "node server.js", ports: [{ port: 52883, since: 2_000 }], startedBy: "terminal", since: 1_000 }]);
  });

  it("an agent's process alone: its own row, started by an agent", () => {
    const rows = serversOf([resource({ id: "process:9:1", source: "agent", title: "vite", ports: [5173], listening: [{ port: 5173, since: 3_000 }] })]);
    expect(rows).toMatchObject([{ resourceId: "process:9:1", startedBy: "agent", ports: [{ port: 5173 }] }]);
  });

  it("a terminal with a port and no row of its process keeps it; a port its process does not offer stays the terminal's", () => {
    expect(serversOf([terminal({ id: "t-1", ports: [8080] })])).toMatchObject([{ resourceId: "t-1", startedBy: "terminal", ports: [{ port: 8080 }] }]);
    const rows = serversOf([
      terminal({ id: "t-2", ports: [3000, 9229] }),
      resource({ id: "process:7:1", terminalId: "t-2", ports: [3000] }),
    ]);
    expect(rows.map((r) => [r.resourceId, r.ports.map((p) => p.port)]).sort()).toEqual([
      ["process:7:1", [3000]],
      ["t-2", [9229]],
    ]);
    // Each port once in all.
    const ports = rows.flatMap((r) => r.ports.map((p) => p.port));
    expect(new Set(ports).size).toBe(ports.length);
  });
});
