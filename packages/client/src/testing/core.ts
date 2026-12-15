import { Cell, type Client } from "@cadrega/client";
import {
  commandSchema,
  sidebarStateSchema,
  workspaceStateSchema,
  type Push,
  type SidebarState,
  type WorkspaceState,
} from "@cadrega/contracts";
import {
  sidebarDocument,
  workspaceDocument,
  type DocumentFile,
} from "../../../core/src/shared-documents";

/** A data directory's file, in memory, read and written as JSON as server.ts does. */
function memoryFile<T>(schema: { parse(value: unknown): T }, saved: unknown) {
  const file = {
    value: saved === null ? null : (JSON.parse(JSON.stringify(saved)) as unknown),
    async get() {
      return file.value === null ? null : schema.parse(file.value);
    },
    async save(value: T) {
      file.value = JSON.parse(JSON.stringify(value));
    },
  };
  return file satisfies DocumentFile<T>;
}

/**
 * The core's workspace and sidebar, as server.ts builds them, with pages that
 * talk to them as the HTTP transport does: every request checked against the
 * commands' schema, every answer and push copied as JSON. Pushes reach the
 * pages at once, or wait in `held` until `deliver()` while `holding` is set.
 */
export function fakeCore(saved: { workspace?: unknown; sidebar?: unknown } = {}) {
  const files = {
    workspace: memoryFile<WorkspaceState>(workspaceStateSchema, saved.workspace ?? null),
    sidebar: memoryFile<SidebarState>(sidebarStateSchema, saved.sidebar ?? null),
  };
  const workspace = workspaceDocument(files.workspace),
    sidebar = sidebarDocument(files.sidebar);
  const pages = new Set<Client>(),
    held: [Client, Push][] = [],
    copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)),
    send = (push: Push) => {
      for (const page of pages) {
        if (core.holding) held.push([page, copy(push)]);
        else for (const fn of page.pushes) fn(copy(push));
      }
    };
  workspace.listeners.add(({ doc, revision, clientId }) =>
    send({ type: "workspace", workspace: doc, revision, ...(clientId ? { clientId } : {}) }),
  );
  sidebar.listeners.add(({ doc, revision, clientId }) =>
    send({ type: "sidebar", sidebar: doc, revision, ...(clientId ? { clientId } : {}) }),
  );
  const requests: { method: string }[] = [];
  async function request(input: unknown) {
    const command = commandSchema.parse(copy(input));
    requests.push(command);
    switch (command.method) {
      case "workspace.get": {
        const current = await workspace.get();
        return copy({ workspace: current.doc, revision: current.revision });
      }
      case "workspace.apply":
        return copy(await workspace.apply(command));
      case "sidebar.get": {
        const current = await sidebar.get();
        return copy({ sidebar: current.doc, revision: current.revision });
      }
      case "sidebar.apply":
        return copy(await sidebar.apply(command));
      default:
        return null;
    }
  }
  const core = {
    files,
    workspace,
    sidebar,
    requests,
    /** Pushes wait while this is set. */
    holding: false,
    /** The pushes held back, now. */
    deliver() {
      for (const [page, push] of held.splice(0))
        for (const fn of page.pushes) fn(push);
    },
    /** The pushes held back never arrive: the pages' connections dropped. */
    discard() {
      held.length = 0;
    },
    /** A page of the window: what a store needs of a Client, and `extra`. */
    page(extra: Record<string, unknown> = {}) {
      const page = {
        request,
        pushes: new Set<(push: Push) => void>(),
        transport: { clientId: crypto.randomUUID() },
        error: new Cell<string | null>(null),
        executions: new Cell([]),
        ...extra,
      } as unknown as Client;
      pages.add(page);
      return page;
    },
  };
  return core;
}
