import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("./ModelPicker", () => ({ ProviderMark: () => null }));
import { Cell, type Client } from "@cadrega/client";
import { JOB_REFUSALS, notPairedThereWords, type DelegationRow, type JobRefusalCode } from "@cadrega/contracts";
import {
  createDelegationObserver,
  delegationOpenState,
  delegationReachWhyWords,
  delegationRefusalWords,
  delegationStatus,
  delegationUnreachableSince,
  delegationUsageReceipt,
  formatSince,
  formatStopAllSummary,
  stopAllWorkOut,
  stopDelegation,
  type DelegationObserverSnapshot,
  type DelegationRowView,
} from "./delegations";
import { ActivityDelegations } from "./ActivityDelegations";
import { RemoteWindowProvider } from "./remoteWindow";

const PIN_MINI = "KKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKK";
const PIN_STUDIO = "SSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSS";

const makeRow = (patch: Partial<DelegationRow> = {}): DelegationRow => ({
  delegationId: "00112233-4455-4677-8899-aabbccddeeff",
  targetPin: PIN_MINI,
  targetName: "Mac mini",
  jobChatId: "job-chat-1",
  jobTitle: "Esegui test suite",
  phase: "working",
  since: 1_700_000_000_000,
  reach: "reachable",
  lastHeardAt: 1_700_000_010_000,
  delivered: false,
  createdAt: 1_699_999_990_000,
  stopSubject: {
    kind: "job",
    parent: "ask-1",
    delegationId: "00112233-4455-4677-8899-aabbccddeeff",
    phase: "working",
    since: 1_700_000_000_000,
  },
  ...patch,
});

function fakeClient(handler: (req: Record<string, unknown>) => Promise<unknown>) {
  const requests: Record<string, unknown>[] = [];
  const pushes = new Set<(push: Record<string, unknown>) => void>();
  const client = {
    connected: new Cell(true),
    pushes,
    request: vi.fn(async (req: Record<string, unknown>) => {
      requests.push(req);
      return handler(req);
    }),
  } as unknown as Client;
  return {
    client,
    requests,
    emit: (push: Record<string, unknown>) => {
      for (const fn of pushes) fn(push);
    },
  };
}

describe("Delegation status, refusals, usage receipt, and «Apri» rules", () => {
  const now = 1_700_000_310_000; // 5 min after 1_700_000_010_000

  it("renders human Italian words for all 7 phases and asked permission vs question", () => {
    expect(delegationStatus(makeRow({ phase: "asked" }), now)).toEqual({
      label: "Richiesto",
      detail: "In attesa di conferma",
      tone: "working",
    });
    expect(delegationStatus(makeRow({ phase: "accepted" }), now)).toEqual({ label: "Accettato", tone: "working" });
    expect(delegationStatus(makeRow({ phase: "working" }), now)).toEqual({ label: "Al lavoro", tone: "working" });
    expect(delegationStatus(makeRow({ phase: "waitingForPerson", asked: { permission: true } }), now)).toEqual({
      label: "Chiede un permesso su Mac mini",
      tone: "waiting",
    });
    expect(delegationStatus(makeRow({ phase: "waitingForPerson", asked: {} }), now)).toEqual({
      label: "In attesa di te su Mac mini",
      tone: "waiting",
    });
    expect(delegationStatus(makeRow({ phase: "done", delivered: true, stopSubject: undefined }), now)).toEqual({
      label: "Finito",
      tone: "done",
    });
    expect(delegationStatus(makeRow({ phase: "stopped", delivered: true, stopSubject: undefined }), now)).toEqual({
      label: "Fermato",
      tone: "stopped",
    });
    expect(delegationStatus(makeRow({ phase: "failed", refusal: "jobs-off", delivered: true, stopSubject: undefined }), now)).toEqual({
      label: "Non riuscito",
      detail: "Mac mini non accetta lavori da altri Computer",
      tone: "failed",
    });
  });

  it("renders distinct human Italian words for all JOB_REFUSALS codes", () => {
    const seen = new Set<string>();
    for (const code of JOB_REFUSALS) {
      const words = delegationRefusalWords({ targetName: "Mac mini", refusal: code as JobRefusalCode });
      expect(words.length).toBeGreaterThan(5);
      seen.add(words);
    }
    expect(seen.size).toBe(JOB_REFUSALS.length);
    expect(delegationRefusalWords({ targetName: "Mac mini", refusal: "not-paired-there" })).toBe(
      notPairedThereWords("Mac mini"),
    );
    // Unknown future refusal codes fail closed to generic words.
    expect(
      delegationRefusalWords({ targetName: "Mac mini", refusal: "future-code" as unknown as JobRefusalCode }),
    ).toBe("Rifiutato da Mac mini");
  });

  it("shows unreachable since lastHeardAt or reachSince fallback, and unconfirmed stop for unreachable or unknown reach", () => {
    const r1 = makeRow({ reach: "unreachable", lastHeardAt: 1_700_000_010_000, reachSince: 1_699_999_000_000 });
    expect(delegationUnreachableSince(r1)).toBe(1_700_000_010_000);
    expect(delegationStatus(r1, now)).toEqual({
      label: "Non raggiungibile",
      detail: "Mac mini non raggiungibile da 5 min",
      tone: "unreachable",
    });

    const r2 = makeRow({ reach: "unreachable", lastHeardAt: undefined, reachSince: 1_700_000_010_000 });
    expect(delegationUnreachableSince(r2)).toBe(1_700_000_010_000);
    expect(formatSince(1_700_000_010_000, now)).toBe("da 5 min");

    // stopAskedAt + reachable -> Arresto richiesto
    expect(delegationStatus(makeRow({ stopAskedAt: now - 5000, reach: "reachable" }), now)).toEqual({
      label: "Arresto richiesto",
      detail: "In attesa di conferma",
      tone: "working",
    });
    // stopAskedAt + unreachable OR unknown -> Arresto non confermato
    for (const reach of ["unreachable", "unknown"] as const) {
      const st = delegationStatus(makeRow({ stopAskedAt: now - 5000, reach }), now);
      expect(st.label).toBe("Arresto non confermato");
      expect(st.detail).toContain("Mac mini non raggiungibile · arresto non confermato");
      expect(st.tone).toBe("unreachable");
    }
  });

  it("explains reachWhy=not-paired-there on open, undelivered, and ended rows, and fails closed on unknown values", () => {
    // Open row without reachWhy: ordinary words, no why tooltip
    const plain = makeRow({ reach: "unreachable", lastHeardAt: 1_700_000_010_000 });
    expect(delegationStatus(plain, now)).toEqual({
      label: "Non raggiungibile",
      detail: "Mac mini non raggiungibile da 5 min",
      tone: "unreachable",
    });

    // Open row with reachWhy="not-paired-there": compact detail + full contract sentence & followed-job note in why/title
    const openWhy = makeRow({ reach: "unreachable", reachWhy: "not-paired-there", lastHeardAt: 1_700_000_010_000 });
    const openExpectedWhy = `${notPairedThereWords("Mac mini")} Il lavoro «Esegui test suite» resta seguito: quello che deve ancora arrivare arriva quando lo abbini di nuovo.`;
    expect(delegationStatus(openWhy, now)).toEqual({
      label: "Non raggiungibile",
      detail: "Mac mini non raggiungibile da 5 min · non riconosce questo Mac",
      why: openExpectedWhy,
      tone: "unreachable",
    });

    // Open row without jobTitle omits the guillemet title cleanly
    expect(delegationReachWhyWords(makeRow({ jobTitle: undefined, reach: "unreachable", reachWhy: "not-paired-there" }))).toBe(
      `${notPairedThereWords("Mac mini")} Il lavoro resta seguito: quello che deve ancora arrivare arriva quando lo abbini di nuovo.`,
    );

    // Ended & delivered row with reachWhy="not-paired-there": keeps short detail and uses notPairedThereWords without the open-job tail
    const endedDelivered = makeRow({
      phase: "done",
      delivered: true,
      stopSubject: undefined,
      reach: "unreachable",
      reachWhy: "not-paired-there",
      lastHeardAt: 1_700_000_010_000,
    });
    expect(delegationStatus(endedDelivered, now)).toEqual({
      label: "Finito",
      detail: "Mac mini non raggiungibile da 5 min · non riconosce questo Mac",
      why: notPairedThereWords("Mac mini"),
      tone: "done",
    });

    // Ended row whose report has NOT been delivered yet still keeps the followed-job note
    const endedUndelivered = makeRow({
      phase: "done",
      delivered: false,
      stopSubject: undefined,
      reach: "unreachable",
      reachWhy: "not-paired-there",
      lastHeardAt: 1_700_000_010_000,
    });
    expect(delegationStatus(endedUndelivered, now).why).toBe(openExpectedWhy);

    // Unknown reachWhy value fails closed to the ordinary words
    const unknownWhy = makeRow({
      reach: "unreachable",
      reachWhy: "future-reason" as unknown as DelegationRow["reachWhy"],
      lastHeardAt: 1_700_000_010_000,
    });
    expect(delegationStatus(unknownWhy, now)).toEqual({
      label: "Non raggiungibile",
      detail: "Mac mini non raggiungibile da 5 min",
      tone: "unreachable",
    });

    // Rendered row exposes the short line in the meta element and the full sentence in its title attribute
    const { client } = fakeClient(async () => ({}));
    const htmlWith = renderToStaticMarkup(<ActivityDelegations client={client} owner="ask-1" rows={[openWhy]} standalone />);
    expect(htmlWith).toContain("non riconosce questo Mac");
    expect(htmlWith).toContain(`title="${openExpectedWhy.replaceAll("'", "&#x27;")}"`);
    const htmlPlain = renderToStaticMarkup(<ActivityDelegations client={client} owner="ask-1" rows={[plain]} standalone />);
    expect(htmlPlain).not.toContain("non riconosce questo Mac");
    expect(htmlPlain).toContain('<div class="activity-delegation-meta">');
    const htmlEnded = renderToStaticMarkup(<ActivityDelegations client={client} owner="ask-1" rows={[endedDelivered]} standalone />);
    expect(htmlEnded).toContain("non riconosce questo Mac");
    expect(htmlEnded).toContain(`title="${notPairedThereWords("Mac mini").replaceAll("'", "&#x27;")}"`);
  });

  it("formats usage receipt credited strictly to «account di {targetName}» only for ended turns", () => {
    expect(delegationUsageReceipt(makeRow({ phase: "done", usage: undefined }))).toBeNull();
    expect(delegationUsageReceipt(makeRow({ phase: "done", usage: { tokens: 0, cost: 0 } }))).toBeNull();
    expect(delegationUsageReceipt(makeRow({ phase: "working", usage: { tokens: 4200, cost: 0.12 } }))).toBeNull();
    const receipt = delegationUsageReceipt(makeRow({ phase: "done", usage: { tokens: 4200, cost: 0.12 } }));
    expect(receipt).toContain("account di Mac mini");
    expect(receipt).toContain("token");
  });

  it("gates «Apri» when jobChatId is missing (waiting vs unreachable) and when no panel is available", () => {
    expect(delegationOpenState(makeRow({ jobChatId: undefined, phase: "asked", reach: "reachable" }), true)).toEqual({
      canOpen: false,
      reason: "In attesa di conferma",
    });
    expect(delegationOpenState(makeRow({ jobChatId: undefined, phase: "asked", reach: "unreachable" }), true)).toEqual({
      canOpen: false,
      reason: "Mac mini non raggiungibile",
    });
    expect(delegationOpenState(makeRow({ jobChatId: "job-1" }), false)).toEqual({ canOpen: false, reason: null });
    expect(delegationOpenState(makeRow({ jobChatId: "job-1" }), true)).toEqual({ canOpen: true, reason: null });
  });
});

describe("createDelegationObserver: push-before-read, read-before-push, revision jump, chat switch, older core", () => {
  it("handles push arriving while initial read is in flight (push-before-read) and triggers follow-up read", async () => {
    let releaseFirst!: (v: unknown) => void;
    let calls = 0;
    const { client, emit } = fakeClient(async () => {
      calls += 1;
      if (calls === 1) return new Promise((r) => (releaseFirst = r));
      return { conversationId: "ask-1", revision: 2, rows: [makeRow({ phase: "working" })] };
    });
    const snapshots: DelegationObserverSnapshot[] = [];
    const obs = createDelegationObserver(client, "ask-1", (s) => snapshots.push(s));

    // Push arrives BEFORE first read resolves
    emit({ type: "delegation.changed", conversationId: "ask-1", revision: 2 });
    releaseFirst({ conversationId: "ask-1", revision: 1, rows: [makeRow({ phase: "asked" })] });
    await new Promise((r) => setTimeout(r, 15));

    expect(calls).toBe(2);
    expect(snapshots.at(-1)?.revision).toBe(2);
    expect(snapshots.at(-1)?.rows[0]?.phase).toBe("working");
    obs.dispose();
  });

  it("handles read-before-push, revision jump, ignores stale revisions, and drops state on chat switch (dispose)", async () => {
    let rev = 1;
    const { client, emit, requests } = fakeClient(async () => ({
      conversationId: "ask-1",
      revision: rev,
      rows: [makeRow({ phase: rev === 1 ? "accepted" : "done", delivered: rev > 1 })],
    }));
    const snapshots: DelegationObserverSnapshot[] = [];
    const obs = createDelegationObserver(client, "ask-1", (s) => snapshots.push(s));
    await new Promise((r) => setTimeout(r, 10));
    expect(snapshots.at(-1)?.revision).toBe(1);

    // Stale revision push ignored
    emit({ type: "delegation.changed", conversationId: "ask-1", revision: 1 });
    await new Promise((r) => setTimeout(r, 10));
    expect(requests).toHaveLength(1);

    // Revision jump 1 -> 5 re-reads
    rev = 5;
    emit({ type: "delegation.changed", conversationId: "ask-1", revision: 5 });
    await new Promise((r) => setTimeout(r, 10));
    expect(requests).toHaveLength(2);
    expect(snapshots.at(-1)?.revision).toBe(5);

    // Chat switch disposes observer; further pushes are ignored
    obs.dispose();
    rev = 6;
    emit({ type: "delegation.changed", conversationId: "ask-1", revision: 6 });
    await new Promise((r) => setTimeout(r, 10));
    expect(requests).toHaveLength(2);
  });

  it("treats older core unknown-method refusal gracefully as empty without retrying", async () => {
    const { client, emit, requests } = fakeClient(async () => {
      throw new Error("unknown method: delegation.list");
    });
    const snapshots: DelegationObserverSnapshot[] = [];
    const obs = createDelegationObserver(client, "ask-1", (s) => snapshots.push(s));
    await new Promise((r) => setTimeout(r, 10));
    expect(snapshots.at(-1)).toEqual({ owner: "ask-1", rows: [], revision: 0, loaded: true });
    obs.refresh();
    emit({ type: "delegation.changed", conversationId: "ask-1", revision: 9 });
    await new Promise((r) => setTimeout(r, 10));
    expect(requests).toHaveLength(1);
    obs.dispose();
  });
});

describe("stopDelegation and stopAllWorkOut: exact drawn subjects, partial outcomes, no resend of unreachable stop", () => {
  it("sends exact drawn stopSubject and handles asked, asked-unreachable, already, gone, and 409 state refusal", async () => {
    const row = makeRow();
    const { client, requests } = fakeClient(async () => ({ stop: "asked", row: { ...row, stopAskedAt: 123 } }));
    const r1 = await stopDelegation(client, "ask-1", row);
    expect(r1).toEqual({ kind: "asked", words: "Arresto richiesto" });
    expect(requests[0]).toEqual({ method: "delegation.stop", conversationId: "ask-1", subject: row.stopSubject });

    // Unreachable ask
    const { client: c2 } = fakeClient(async () => ({ stop: "asked", row: { ...row, reach: "unreachable", stopAskedAt: 123 } }));
    const r2 = await stopDelegation(c2, "ask-1", row);
    expect(r2.kind).toBe("asked-unreachable");
    expect(r2.words).toContain("Mac mini non raggiungibile · arresto non confermato");

    // Does NOT re-send when stopAskedAt is already set and reach !== "reachable"
    const { client: c3, requests: req3 } = fakeClient(async () => ({ stop: "asked" }));
    const r3 = await stopDelegation(c3, "ask-1", makeRow({ reach: "unreachable", stopAskedAt: 123 }));
    expect(r3.kind).toBe("asked-unreachable");
    expect(req3).toHaveLength(0);

    // already, gone, and 409 state refusal
    const { client: c4 } = fakeClient(async () => ({ stop: "already" }));
    expect((await stopDelegation(c4, "ask-1", row)).kind).toBe("already");
    const { client: c5 } = fakeClient(async () => ({ stop: "gone" }));
    expect((await stopDelegation(c5, "ask-1", row)).kind).toBe("gone");
    const { client: c6 } = fakeClient(async () => {
      throw new Error("state: la delega è cambiata");
    });
    expect(await stopDelegation(c6, "ask-1", row)).toEqual({ kind: "refused", words: "state: la delega è cambiata" });
  });

  it("stopAllWorkOut sends per-item commands only for snapshot at gesture time, names Computers, reports partial outcomes, and never resends unreachable stop", async () => {
    const miniRow = makeRow({ delegationId: "del-mini-0001", targetPin: PIN_MINI, targetName: "Mac mini", reach: "reachable", stopSubject: { kind: "job", parent: "ask-1", delegationId: "del-mini-0001", phase: "working", since: 9 } });
    const studioRow = makeRow({
      delegationId: "del-studio-01",
      targetPin: PIN_STUDIO,
      targetName: "Mac Studio",
      reach: "unreachable",
      stopSubject: { kind: "job", parent: "ask-1", delegationId: "del-studio-01", phase: "working", since: 10 },
    });
    const alreadyUnconfirmed = makeRow({
      delegationId: "del-studio-02",
      targetPin: PIN_STUDIO,
      targetName: "Mac Studio",
      reach: "unreachable",
      stopAskedAt: 99,
      stopSubject: { kind: "job", parent: "ask-1", delegationId: "del-studio-02", phase: "working", since: 11 },
    });
    // Live list grows AFTER gesture snapshot is captured — born-later job must NOT be stopped
    const liveRows = [miniRow, studioRow, alreadyUnconfirmed];
    const snapshot = {
      startedChats: [{ id: "child-1", stop: { kind: "run" as const, parent: "ask-1", runId: "r1" } }],
      delegations: liveRows.map((r) => ({ ...r })),
    };
    liveRows.push(makeRow({ delegationId: "del-born-later", targetName: "MacBook Air" }));

    const { client, requests } = fakeClient(async (req) => {
      if (req.method === "orchestra.stop") return { stop: "requested" };
      const subj = req.subject as { delegationId?: string };
      if (subj.delegationId === "del-mini-0001") return { stop: "asked", row: { ...miniRow, reach: "reachable" } };
      return { stop: "asked", row: { ...studioRow, reach: "unreachable" } };
    });

    const report = await stopAllWorkOut(client, "ask-1", snapshot);
    // Per-item commands: 1 orchestra.stop + 2 delegation.stop (del-studio-02 was already unconfirmed so NOT re-sent; del-born-later excluded)
    expect(requests.map((r) => r.method)).toEqual(["orchestra.stop", "delegation.stop", "delegation.stop"]);
    expect(requests.map((r) => (r.subject as { delegationId?: string; runId?: string })?.delegationId ?? (r.subject as { runId?: string })?.runId)).toEqual([
      "r1",
      "del-mini-0001",
      "del-studio-01",
    ]);
    expect(report.computers).toEqual(["questo Mac", "Mac mini", "Mac Studio"]);
    expect(report.summary).toContain("questo Mac: arresto richiesto");
    expect(report.summary).toContain("Mac mini: arresto richiesto");
    expect(report.summary).toContain("Mac Studio: non raggiungibile (arresto non confermato)");
    expect(report.summary).not.toContain("MacBook Air");
    expect(formatStopAllSummary([])).toBe("Nessun lavoro aperto da fermare.");
  });
});

describe("ActivityDelegations markup: Riepilogo row, arming marks, zero DOM when empty, no focus stealing", () => {
  it("a row's since attribute is the phase's own, the one its stop subject carries, also while its Computer is away", () => {
    const { client } = fakeClient(async () => ({}));
    const away = makeRow({ reach: "unreachable", reachSince: 1_700_000_020_000, lastHeardAt: 1_700_000_010_000 });
    expect(away.stopSubject?.since).toBe(away.since);
    const html = renderToStaticMarkup(<ActivityDelegations client={client} owner="ask-1" rows={[away]} standalone />);
    expect(html).toContain(`data-delegation-since="${away.since}"`);
    expect(html).not.toContain(`data-delegation-since="${away.lastHeardAt}"`);
    expect(html).not.toContain(`data-delegation-since="${away.reachSince}"`);
  });

  it("renders nothing when there are no delegations (zero DOM change when no Computer is paired)", () => {
    const { client } = fakeClient(async () => ({}));
    const html = renderToStaticMarkup(<ActivityDelegations client={client} owner="ask-1" rows={[]} standalone />);
    expect(html).toBe("");
  });

  it("renders «Affidato a Mac mini», usage receipt on ended turn, «Apri», «Ferma», «Ferma tutte (Mac mini)», arming marks, and no autoFocus", () => {
    const { client } = fakeClient(async () => ({}));
    const workingRow = makeRow({ usage: { tokens: 1200, cost: 0.04 } });
    const doneRow = makeRow({
      delegationId: "11112233-4455-4677-8899-aabbccddeeff",
      phase: "done",
      delivered: true,
      stopSubject: undefined,
      usage: { tokens: 1200, cost: 0.04 },
    });
    const html = renderToStaticMarkup(
      <RemoteWindowProvider value={{ panel: { owner: "ask-1", exposure: 3, executionId: null }, summaryPinned: () => true, source: "ask-1" }}>
        <ActivityDelegations client={client} owner="ask-1" rows={[workingRow, doneRow]} standalone />
      </RemoteWindowProvider>,
    );
    expect(html).toContain("Affidato a Mac mini");
    expect(html).toContain("Al lavoro");
    expect(html).toContain("account di Mac mini");
    expect(html).toContain("Apri");
    expect(html).toContain("Ferma");
    expect(html).toContain("Ferma tutte (Mac mini)");
    // Arming attributes present for consequential controls on remote pages
    expect(html).toContain("data-arm=");
    expect(html).toContain("data-arm-control=");
    // Check reader data attributes
    expect(html).toContain('data-delegation-row="00112233-4455-4677-8899-aabbccddeeff"');
    expect(html).toContain('data-delegation-open="00112233-4455-4677-8899-aabbccddeeff"');
    expect(html).toContain('data-delegation-stop="00112233-4455-4677-8899-aabbccddeeff"');
    expect(html).toContain('data-stop-all=""');
    expect(html).toContain(`data-stop-all-targets="${PIN_MINI}"`);
    // Updating rows never steals focus from the asking chat's composer
    expect(html).not.toMatch(/autofocus/i);
  });
});

describe("selection refusal detail on the row (frozen point 3)", () => {
  it("says Cadrega's why, shaped said_there, offered providers, and where to look when offered supports it", () => {
    const row: DelegationRowView = {
      ...makeRow({
        phase: "failed",
        stopSubject: undefined,
        refusal: "selection",
      }),
      refusalDetail: {
        why: "Codex non è collegato su Mac mini",
        said_there: "Effettua l'accesso a Codex",
        offered: {
          providers: [
            {
              provider: "claude",
              label: "Claude",
              models: [{ model: "claude-opus-4", label: "Opus 4", efforts: ["high"] }],
            },
            {
              provider: "gemini",
              label: "Gemini",
              models: [],
            },
          ],
          defaultSelection: null,
        },
      },
    };
    expect(delegationStatus(row)).toEqual({
      label: "Non riuscito",
      detail:
        "Codex non è collegato su Mac mini. Da Mac mini: «Effettua l'accesso a Codex». Per i lavori offre: Claude (Opus 4), Gemini. Scegli un altro provider nel messaggio, o collegalo su Mac mini.",
      tone: "failed",
    });
  });

  it("says only the reason (and optional said_there) when detail does not support the provider-choice hint", () => {
    const onlyWhy: DelegationRowView = {
      ...makeRow({
        phase: "failed",
        stopSubject: undefined,
        refusal: "selection",
      }),
      refusalDetail: {
        why: "Il modello richiesto non è più disponibile su Mac mini",
      },
    };
    expect(delegationStatus(onlyWhy)).toEqual({
      label: "Non riuscito",
      detail: "Il modello richiesto non è più disponibile su Mac mini.",
      tone: "failed",
    });

    const whyAndSaid: DelegationRowView = {
      ...makeRow({
        phase: "failed",
        stopSubject: undefined,
        refusal: "selection",
      }),
      refusalDetail: {
        why: "Il provider richiesto non è disponibile su Mac mini",
        said_there: "Account disconnesso",
      },
    };
    expect(delegationStatus(whyAndSaid)).toEqual({
      label: "Non riuscito",
      detail: "Il provider richiesto non è disponibile su Mac mini. Da Mac mini: «Account disconnesso».",
      tone: "failed",
    });

    const emptyOffered: DelegationRowView = {
      ...makeRow({
        phase: "failed",
        stopSubject: undefined,
        refusal: "selection",
      }),
      refusalDetail: {
        why: "Nessun provider collegato su Mac mini",
        offered: { providers: [], defaultSelection: null },
      },
    };
    expect(delegationStatus(emptyOffered)).toEqual({
      label: "Non riuscito",
      detail: "Nessun provider collegato su Mac mini. Su Mac mini nessun provider è disponibile per lavori ora.",
      tone: "failed",
    });
  });

  it("keeps the plain fallback when refusalDetail is absent or empty, and renders shaped words strictly as plain text", () => {
    const bare = makeRow({ phase: "failed", stopSubject: undefined, refusal: "selection" });
    expect(delegationStatus(bare)).toEqual({
      label: "Non riuscito",
      detail: "Mac mini non offre il modello scelto",
      tone: "failed",
    });

    const emptyDetail: DelegationRowView = {
      ...makeRow({ phase: "failed", stopSubject: undefined, refusal: "selection" }),
      refusalDetail: {},
    };
    expect(delegationStatus(emptyDetail)).toEqual({
      label: "Non riuscito",
      detail: "Mac mini non offre il modello scelto",
      tone: "failed",
    });

    const { client } = fakeClient(async () => ({}));
    const shaped: DelegationRowView = {
      ...makeRow({ phase: "failed", stopSubject: undefined, refusal: "selection" }),
      refusalDetail: {
        why: "<b>Codex</b> non collegato",
        said_there: "<script>alert(1)</script>",
        offered: {
          providers: [{ provider: "claude", label: "<Claude>", models: [] }],
          defaultSelection: null,
        },
      },
    };
    const html = renderToStaticMarkup(<ActivityDelegations client={client} owner="ask-1" rows={[shaped]} standalone />);
    expect(html).toContain("&lt;b&gt;Codex&lt;/b&gt; non collegato.");
    expect(html).toContain("Da Mac mini: «&lt;script&gt;alert(1)&lt;/script&gt;».");
    expect(html).toContain("Per i lavori offre: &lt;Claude&gt;.");
    expect(html).toContain("Scegli un altro provider nel messaggio, o collegalo su Mac mini.");
    expect(html).not.toContain("<b>Codex</b>");
    expect(html).not.toContain("<script>");
  });
});
