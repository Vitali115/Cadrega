import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { Item, Transport, Turn, WorkspaceDiff } from "@cadrega/contracts";
import { Cell, Client } from "./index";
import {
  DiffFileRow,
  WorkspaceDiffCard,
} from "../../../apps/renderer/src/WorkspaceDiffCard";
import { LiveDiffPill } from "../../../apps/renderer/src/LiveDiffPill";
import {
  TurnActions,
  turnTime,
} from "../../../apps/renderer/src/TurnActions";
vi.mock("@numeric-text/react", () => ({
  default: ({ value }: { value: string }) => createElement("span", null, value),
}));
const turn: Turn = {
  id: "t",
  conversationId: "c",
  runId: "r",
  status: "running",
  selection: { provider: "codex", model: "", effort: "", fast: false },
  effectiveModel: null,
  workspace: "/tmp",
  providerInstanceId: "codex:default",
  sessionBindingId: null,
  sessionGeneration: null,
  startedAt: 1,
  endedAt: null,
  startSeq: 1,
  endSeq: null,
  native: {},
  checkpoint: null,
  legacy: false,
};
const diff: WorkspaceDiff = {
  conversationId: "c",
  runId: "r",
  turnId: "t",
  revision: 1,
  state: "live",
  attribution: "workspace-observed",
  files: 1,
  additions: 3,
  deletions: 1,
  binaryFiles: 0,
  updatedAt: 2,
};
it("keeps live/finalization counts in the current-turn pill and renders a card only after the turn ends", () => {
  const client = new Client({
    request: async () => null,
    subscribe: () => () => {},
  } as Transport);
  try {
    const card = (status: Turn["status"]) =>
      renderToStaticMarkup(
        createElement(WorkspaceDiffCard, {
          client,
          turn: { ...turn, status },
        }),
      );
    const pill = (runId: string) =>
      renderToStaticMarkup(
        createElement(LiveDiffPill, { client, conversationId: "c", runId }),
      );
    client.diffCell("r").set({ ...diff, files: 0 });
    expect(card("running")).toBe("");
    expect(pill("r")).toBe("");
    client.diffCell("r").set(diff);
    expect(card("running")).toBe("");
    expect(pill("r")).toContain("1 file modificato");
    // The reference's words and counts, without the pencil it never had.
    expect(pill("r")).not.toContain("<svg");
    client.diffCell("r").set({ ...diff, state: "complete" });
    // The workspace finishes just before turn.completed: no early card in that interval.
    expect(card("running")).toBe("");
    expect(card("completed")).toContain("diff-card");
    expect(card("interrupted")).toContain("diff-card");
    // A new run cannot borrow the previous run's files, even before its first diff event.
    expect(pill("next-run")).toBe("");
    client.diffCell("r").set({ ...diff, files: 0 });
    expect(pill("r")).toBe("");
  } finally {
    client.dispose();
  }
});

it("labels the finished card in Italian, without service text, and splits folder from name", () => {
  const client = new Client({
    request: async () => null,
    subscribe: () => () => {},
  } as Transport);
  try {
    client
      .diffCell("r")
      .set({ ...diff, state: "complete", files: 5, additions: 94, deletions: 3 });
    const html = renderToStaticMarkup(
      createElement(WorkspaceDiffCard, {
        client,
        turn: { ...turn, status: "completed" },
      }),
    );
    expect(html).toContain("5 file modificati");
    expect(html).toContain(">Controllo</button>");
    expect(html).toContain("Mostra altri 2 file");
    expect(html).toContain("+94");
    for (const slop of ["Modified", "Review", "Workspace changes", "Fork"])
      expect(html).not.toContain(slop);
    const row = renderToStaticMarkup(
      createElement(DiffFileRow, {
        file: {
          path: "apps/renderer/src/WorkLog.tsx",
          kind: "modify",
          binary: false,
          additions: 18,
          deletions: 1,
        },
      }),
    );
    expect(row).toContain('class="diff-card__dir">apps/renderer/src/</span>');
    expect(row).toContain('class="diff-card__name">WorkLog.tsx</span>');
    expect(row).toContain('title="apps/renderer/src/WorkLog.tsx"');
    expect(row).toContain("+18");
  } finally {
    client.dispose();
  }
});

it("puts copy, fork and the end time under a finished reply", () => {
  const client = new Client({
    request: async () => null,
    subscribe: () => () => {},
  } as Transport);
  try {
    client.items.set(
      "a",
      new Cell({
        id: "a",
        conversationId: "c",
        runId: "r",
        kind: "assistant",
        title: "",
        text: "Fatto.",
        status: "completed",
        provider: "codex",
        order: 1,
        seq: 1,
        length: 6,
      } as Item),
    );
    const ended = new Date(2026, 8, 21, 18, 58).getTime();
    const actions = (checkpoint: Turn["checkpoint"], answer: string[]) =>
      renderToStaticMarkup(
        createElement(TurnActions, {
          client,
          turn: { ...turn, status: "completed", endedAt: ended, checkpoint },
          answer,
          latest: true,
          onFork() {},
        }),
      );
    const ready = actions({ kind: "codex-turn", id: "n" }, ["a"]);
    expect(ready).toContain('aria-label="Copia risposta"');
    expect(ready).toContain('aria-label="Prosegui in una nuova chat"');
    expect(ready).toContain(">18:58</time>");
    expect(ready).toContain('data-latest="true"');
    expect(ready).not.toContain("Fork da questo turno");
    // No session checkpoint: the fork is off and says why; no reply, no copy.
    const off = actions(null, []);
    expect(off).not.toContain("Copia risposta");
    expect(off).toMatch(/<button[^>]*disabled=""[^>]*aria-label="Il fork richiede/);
    expect(turnTime(new Date(2026, 8, 21, 9, 5).getTime())).toBe("09:05");
  } finally {
    client.dispose();
  }
});
