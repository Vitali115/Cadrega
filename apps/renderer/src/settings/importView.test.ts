import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Client } from "@cadrega/client";
import type { Conversation, ImportJob, ImportPlan, ImportThread } from "@cadrega/contracts";
import {
  agoLabel,
  dateLabel,
  durationLabel,
  JOB_ACTION,
  JOB_TITLE,
  jobTitle,
  leftOutSays,
  takenByAll,
  failure,
  folderLabel,
  folderParts,
  groupByFolder,
  groupCount,
  halfwaySays,
  jobLine,
  jobSays,
  jobShare,
  listParams,
  mergeRows,
  planSummary,
  readSays,
  refSays,
  selectionFor,
  sizeLabel,
  stateFilters,
  threadFacts,
  withMade,
} from "./importView";
import { ImportSettingsPanel, PlanDialog, ThreadRow } from "./ImportSettings";
import { SettingsNavContext, type SettingsNav } from "./controls";
import { CHANGED_OWN, ImportedBanner, freshRefusal, importPlaceholder, isImportedTurn, plainError } from "../ImportedBanner";

// How a page brings a chat in front lives beside the model picker, which needs a window at load.
vi.mock("../orchestraChats", () => ({ openChat: () => {} }));

const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min).getTime();
const thread = (id: string, extra: Partial<ImportThread> = {}): ImportThread => ({
  source: "codex",
  id,
  title: `Thread ${id}`,
  folder: "/Users/x/Cadrega-3",
  folderExists: true,
  createdAt: at(2026, 11, 1),
  updatedAt: at(2026, 11, 10),
  bytes: 120_000,
  origin: "App Codex",
  home: { path: "/Users/x/.codex", label: "Codex" },
  archived: false,
  state: "new",
  ...extra,
});
const job = (extra: Partial<ImportJob> = {}): ImportJob => ({
  id: "j",
  state: "running",
  total: 340,
  done: 120,
  failed: 2,
  skipped: 5,
  chats: [],
  errors: [],
  startedAt: at(2026, 11, 15, 10),
  updatedAt: at(2026, 11, 15, 10, 5),
  ...extra,
});

describe("words and numbers", () => {
  it("says sizes, durations and dates in Italian", () => {
    expect(sizeLabel(400)).toBe("1 KB");
    expect(sizeLabel(120_000)).toBe("120 KB");
    expect(sizeLabel(1_250_000)).toBe("1,3 MB");
    expect(sizeLabel(34_400_000)).toBe("34 MB");
    expect(sizeLabel(1_120_000_000)).toBe("1,1 GB");
    expect(durationLabel(20_000)).toBe("meno di un minuto");
    expect(durationLabel(70_000)).toBe("circa un minuto");
    expect(durationLabel(4 * 60_000)).toBe("circa 4 minuti");
    expect(durationLabel(150 * 60_000)).toBe("circa 2,5 ore");
    const now = at(2026, 11, 15, 16);
    expect(dateLabel(at(2026, 11, 15, 9, 5), now)).toBe("oggi, 09:05");
    expect(dateLabel(at(2026, 11, 14, 22, 30), now)).toBe("ieri, 22:30");
    expect(dateLabel(at(2026, 11, 12), now)).toBe("3 giorni fa");
    expect(dateLabel(at(2026, 10, 12), now)).toBe("12 ott");
    expect(dateLabel(at(2024, 10, 12), now)).toBe("12 ott 2024");
    expect(agoLabel(now - 20_000, now)).toBe("ora");
    expect(agoLabel(now - 60_000, now)).toBe("1 minuto fa");
    expect(agoLabel(now - 3 * 3_600_000, now)).toBe("3 ore fa");
    expect(agoLabel(at(2026, 11, 14, 9, 5), now)).toBe("ieri alle 09:05");
    expect(agoLabel(at(2026, 10, 12), now)).toBe("il 12 ott");
    expect(folderLabel("/Users/x/Documents/Orione")).toBe("~/Documents/Orione");
    expect(folderLabel(null)).toBe("Nessuna cartella");
  });

  it("offers the rarer states only when there are some, and counts them all", () => {
    const counts = { new: 2400, imported: 200, behind: 0, cadrega: 3, unavailable: 95 };
    expect(stateFilters(counts, "all").map((f) => `${f.label} ${f.count}`)).toEqual([
      "Tutte 2698",
      "Da importare 2400",
      "Già importate 200",
      "Già in Cadrega 3",
      "Non importabili 95",
    ]);
    // The one chosen stays, even at zero.
    expect(stateFilters(counts, "behind").map((f) => f.id)).toContain("behind");
  });
});

describe("the list", () => {
  it("groups the rows read by folder, in the order they come, with the totals of the whole filter", () => {
    const rows = [
      thread("a"),
      thread("b", { folder: "/Users/x/Gone", folderExists: false }),
      thread("c", { folder: null, folderExists: false }),
      thread("d"),
    ];
    const groups = groupByFolder(rows, [
      { folder: "/Users/x/Cadrega-3", exists: true, total: 340, ready: 300 },
      { folder: "/Users/x/Gone", exists: false, total: 1, ready: 1 },
    ]);
    expect(groups.map((g) => [g.key, g.rows.map((r) => r.id), g.total, g.exists])).toEqual([
      ["/Users/x/Cadrega-3", ["a", "d"], 340, true],
      ["/Users/x/Gone", ["b"], 1, false],
      // A folder the core did not count still says what it shows.
      ["", ["c"], 1, false],
    ]);
  });

  it("joins a page without showing a thread twice", () => {
    expect(mergeRows([thread("a"), thread("b")], [thread("b"), thread("c")]).map((t) => t.id)).toEqual(["a", "b", "c"]);
  });

  it("reads a thread the batch imported as imported, with its chat", () => {
    const made = new Map([["a", "chat-a"]]);
    expect(withMade(thread("a"), made)).toMatchObject({ state: "imported", conversationId: "chat-a" });
    const gone = thread("b", { state: "unavailable", reason: "È vuota: nessun messaggio." });
    expect(withMade(gone, new Map([["b", "x"]]))).toBe(gone);
    const untouched = thread("c");
    expect(withMade(untouched, made)).toBe(untouched);
  });

  it("asks for the listed threads, or for all the importable ones the search and folder keep", () => {
    expect(selectionFor({ all: false, ids: new Set(["a", "b"]), search: "x", folder: "/f" })).toEqual({ threads: ["a", "b"] });
    expect(selectionFor({ all: true, ids: [], search: "orione", folder: "" })).toEqual({ all: true, search: "orione", folder: "" });
    expect(selectionFor({ all: true, ids: [] })).toEqual({ all: true });
    expect(listParams({ search: "", state: "new" })).toEqual({ state: "new" });
    expect(listParams({ search: "x", state: "all", folder: "" })).toEqual({ state: "all", search: "x", folder: "" });
  });

  it("says where it was read from", () => {
    const now = at(2026, 11, 15, 16);
    expect(readSays({ homes: [], readAt: now }, now)).toBe("Nessuna cartella di Codex su questo computer.");
    expect(readSays({ homes: [{ path: "/a", label: "Personale", threads: 9 }, { path: "/b", label: "Lavoro", threads: 2 }, { path: "/c", label: "CLI", threads: 1 }], readAt: now - 120_000 }, now)).toBe(
      "Da Personale, Lavoro e CLI, letti 2 minuti fa.",
    );
  });
});

describe("before and while importing", () => {
  it("says the plan in one sentence", () => {
    const plan: ImportPlan = {
      threads: 120,
      projects: [
        { folder: "/Users/x/a", chats: 60 },
        { folder: "/Users/x/b", chats: 38 },
      ],
      projectless: 14,
      updates: 8,
      skipped: [
        { reason: "Già importate.", threads: 12 },
        { reason: "È vuota: nessun messaggio.", threads: 3 },
      ],
      bytes: 340_000_000,
      ms: 4 * 60_000,
      archived: 0,
    };
    expect(planSummary(plan)).toBe("120 chat, in 2 progetti, 14 senza progetto, 8 aggiornate; circa 340 MB nel database, circa 4 minuti; escluse: 15.");
    expect(planSummary({ ...plan, threads: 1, projects: [{ folder: "/a", chats: 1 }], projectless: 0, updates: 0, skipped: [], bytes: 2_000_000, ms: 1000 })).toBe(
      "1 chat, in 1 progetto; circa 2 MB nel database, meno di un minuto.",
    );
  });

  it("says how far a batch is and what its button does", () => {
    expect(jobLine(job({ etaMs: 4 * 60_000 }))).toBe("120 di 340 · 2 non riuscite · circa 4 minuti alla fine");
    expect(jobLine(job({ state: "stopped", etaMs: 1000, failed: 1 }))).toBe("120 di 340 · 1 non riuscita");
    expect(jobShare(job())).toBeCloseTo(122 / 340);
    expect(jobShare(job({ total: 0, done: 0, failed: 0 }))).toBe(1);
    expect(jobSays(job({ state: "stopped" }))).toBe("Fermata con 218 chat ancora da importare, e resta ferma anche dopo un riavvio: «Riprendi» la fa continuare da dove era arrivata, e riprova quelle non riuscite.");
    expect(jobSays(job({ state: "failed" }))).toBe("Finita, ma 2 chat non sono riuscite: il motivo di ognuna è qui sotto, e «Riprova» le importa di nuovo.");
    expect(jobSays(job({ state: "done", done: 338 }), at(2026, 11, 15, 10, 7))).toBe("Finita 2 minuti fa: 338 chat importate o aggiornate, 5 escluse.");
  });

  it("says the core's refusal in Italian, and any other error as it came", () => {
    expect(failure(new Error("Importing chats is unavailable"))).toBe("L'importazione delle chat non è disponibile in questa Cadrega.");
    expect(failure(new Error("Il thread non c'è più."))).toBe("Il thread non c'è più.");
  });

  it("says how importing one thread went", () => {
    const base = { conversationId: "c", turns: 34, items: 200, title: "Orione" };
    expect(refSays({ ...base, outcome: "created" })).toBe("«Orione» è ora una chat di Cadrega: 34 turni.");
    expect(refSays({ ...base, outcome: "updated", turns: 1 })).toBe("«Orione» è aggiornata: ora ha 1 turno.");
    expect(refSays({ ...base, outcome: "unchanged" })).toBe("«Orione» era già aggiornata: niente da aggiungere.");
    expect(refSays({ ...base, outcome: "created", state: "importing" })).toBe("«Orione» si sta importando.");
  });
});

it("the page says what importing does before anything is read, the fork's sentence as written", () => {
  const client = new Client({ request: async () => null, subscribe: () => () => {} } as any);
  const html = renderToStaticMarkup(createElement(ImportSettingsPanel, { client }));
  expect(html).toContain("Importa chat");
  expect(html).toContain("senza modificarli");
  expect(html).toContain(
    "Continuare una chat importata con Codex, con lo stesso account, crea un fork del thread: il thread originale non riceve nuovi turni, ma se era compresso Codex lo riscrive decompresso, con lo stesso contenuto, come fa quando lo riapri nell&#x27;app.",
  );
  expect(html).toContain("codex://threads/…");
  expect(html).toContain("Leggo i thread di Codex…");
});

it("as a view of «Chat e memoria» is named by the bar over it, never twice", () => {
  const client = new Client({ request: async () => null, subscribe: () => () => {} } as any);
  const nav = (subView: string | null): SettingsNav => ({
    section: "history",
    sectionLabel: "Chat e memoria",
    tabs: [],
    activeTab: "archivio",
    setActiveTab: () => {},
    subView,
    setSubView: () => {},
    navigate: () => {},
    openWalletScreen: () => {},
    closeSettings: () => {},
    scroller: () => null,
    claimTabs: () => () => {},
  });
  const page = (subView: string | null, header = false) => renderToStaticMarkup(createElement(SettingsNavContext.Provider, { value: nav(subView) }, createElement(ImportSettingsPanel, { client, header })));
  // A page of its own: its title, «Rileggi» beside it.
  expect(page(null)).toContain("<h1>Importa chat</h1>");
  // Under the bar Settings draws over a view: no title again, what importing is and «Rileggi» stay.
  const under = page("import");
  expect(under).not.toContain("<h1>");
  expect(under).not.toContain("st-sub-head");
  expect(under).toContain("senza modificarli");
  expect(under.match(/>Rileggi</g)).toHaveLength(1);
  // With its own bar: «‹ Chat e memoria / Importa chat», «Rileggi» in the bar and nowhere else.
  const own = page("import", true);
  expect(own).not.toContain("<h1>");
  expect(own).toContain('<h2 class="st-sub-title">Importa chat</h2>');
  expect(own).toContain(">Chat e memoria</span>");
  expect(own.match(/>Rileggi</g)).toHaveLength(1);
  expect(own.indexOf("Rileggi")).toBeLessThan(own.indexOf("senza modificarli"));
  expect(own).toContain('data-setting="import"');
  expect(own).toContain('data-setting="import-link"');
});

describe("what the review on a real core found", () => {
  it("names a folder by its own name first: a long path cut at its end hid which project it was", () => {
    expect(folderParts("/var/folders/23/qz/T/cadrega-importa-x/spariti/cliente-acme")).toEqual({ name: "cliente-acme", parent: "/var/folders/23/qz/T/cadrega-importa-x/spariti" });
    expect(folderParts("/Users/x/Documents/Orione/")).toEqual({ name: "Orione", parent: "~/Documents" });
    expect(folderParts("/Users/x")).toEqual({ name: "~", parent: "" });
    expect(folderParts("/progetto")).toEqual({ name: "progetto", parent: "/" });
    expect(folderParts(null)).toEqual({ name: "Nessuna cartella", parent: "" });
  });

  it("counts a folder's importable threads in the right number", () => {
    expect(groupCount({ total: 1, ready: 1 })).toBe("1 chat · 1 importabile");
    expect(groupCount({ total: 12, ready: 6 })).toBe("12 chat · 6 importabili");
    expect(groupCount({ total: 3, ready: 0 })).toBe("3 chat");
  });

  it("gives no size to a thread whose files are gone («1 KB» was made up)", () => {
    const now = at(2026, 11, 15, 16);
    expect(threadFacts(thread("a", { bytes: 0, archived: true }), now, false)).toEqual(["5 giorni fa", "App Codex", "archiviata"]);
    expect(threadFacts(thread("a"), now, true)).toEqual(["5 giorni fa", "App Codex", "120 KB", "Codex"]);
  });

  it("says that «Ferma» stops after the turn it is writing, and names the chat it leaves halfway", () => {
    expect(jobSays(job({ state: "stopping" }))).toBe("Finisce il turno che sta scrivendo, poi si ferma.");
    const stopped = job({ state: "stopped", current: { threadId: "t", title: "Portare il gestionale su Postgres", turns: 1429 } });
    expect(halfwaySays(stopped)).toBe("«Portare il gestionale su Postgres» è a metà, con 1429 turni: non prende messaggi finché non è arrivata tutta, e «Riprendi» la fa continuare da lì.");
    expect(halfwaySays(job({ state: "running", current: { threadId: "t", title: "x", turns: 3 } }))).toBeUndefined();
    expect(halfwaySays(job({ state: "stopped" }))).toBeUndefined();
    // A `current` left from before a restart that names a chat already made is no chat halfway.
    expect(halfwaySays({ ...stopped, chats: [{ threadId: "t", conversationId: "c", title: "Portare il gestionale su Postgres" }] })).toBeUndefined();
  });

  it("calls a batch that ended with failures finished, and its button «Riprova»", () => {
    expect(JOB_TITLE.failed).toBe("Importazione finita con errori");
    expect(JOB_ACTION.failed).toBe("Riprova");
    expect(JOB_ACTION.stopped).toBe("Riprendi");
    expect(jobSays(job({ state: "failed", failed: 1 }))).toBe("Finita, ma 1 chat non è riuscita: il motivo di ognuna è qui sotto, e «Riprova» la importa di nuovo.");
  });

  it("does not call «già aggiornata» a link whose chat the core left alone for a reason", () => {
    const base = { conversationId: "c", turns: 3, items: 0, title: "Rinominare le rotte" };
    expect(refSays({ ...base, outcome: "unchanged", note: "Il thread è cambiato in Codex." })).toBe("«Rinominare le rotte»: Il thread è cambiato in Codex.");
    expect(refSays({ ...base, outcome: "created", note: "La cartella non c'è." })).toBe("«Rinominare le rotte» è ora una chat di Cadrega: 3 turni. La cartella non c'è.");
  });

  it("says where it looked when no Codex home is found (the core's `searched`)", () => {
    const now = at(2026, 11, 15, 16);
    expect(readSays({ homes: [], searched: ["/Users/x/.codex"], readAt: now }, now)).toBe("Nessuna cartella di Codex: cercata in ~/.codex.");
    expect(readSays({ homes: [], searched: ["/Users/x/.codex", "/Users/x/Library/Cadrega/accounts/lavoro"], readAt: now }, now)).toBe(
      "Nessuna cartella di Codex: cercata in ~/.codex e ~/Library/Cadrega/accounts/lavoro.",
    );
    expect(readSays({ homes: [{ path: "/Users/x/.codex", label: "Codex", threads: 4 }], searched: ["/Users/x/.codex"], readAt: now }, now)).toBe("Da Codex, letti ora.");
  });
});

describe("a chat whose thread changed in Codex", () => {
  const client = () => new Client({ request: async () => null, subscribe: () => () => {} } as any);
  const IMPORTED = "a".repeat(64);
  // What happened, and nothing more: the way out is the page's to give (the core's `missing`).
  const MISSING = "Il thread è cambiato in Codex in un modo che non si può riconciliare (1 record già importato ha un contenuto diverso): questa chat resta com'è e non ne prende più niente.";
  const chat = (extra: Partial<Conversation> = {}, imported: Partial<NonNullable<Conversation["imported"]>> = {}): Conversation =>
    ({
      id: "chat-1",
      title: "Pulire il CSS",
      runId: null,
      imported: { source: "codex", threadId: "t-1", home: "/h", at: 1, updatedAt: 1, folder: "/p", lastTurn: "x", turns: 2, state: "ready", changed: true, missing: MISSING, ...imported },
      ...extra,
    }) as Conversation;
  const banner = (c: Conversation, turns: { id: string; status: string }[] = [{ id: IMPORTED, status: "completed" }]) =>
    renderToStaticMarkup(createElement(ImportedBanner, { client: client(), conversation: c, onOpen: () => {}, turns: turns as any }));
  const esc = (text: string) => text.replace(/'/g, "&#x27;");

  it("knows the turns the import wrote from the person's own", () => {
    expect(isImportedTurn(IMPORTED)).toBe(true);
    expect(isImportedTurn("1c6379ee-1c2f-4a85-a2cf-530f5eb94bef")).toBe(false);
    expect(freshRefusal(chat(), [{ id: IMPORTED, status: "completed" }])).toBeNull();
    expect(freshRefusal(chat(), [{ id: IMPORTED, status: "completed" }, { id: "1c6379ee-1c2f-4a85-a2cf-530f5eb94bef", status: "failed" }])).toBe("own");
    expect(freshRefusal(chat({}, { native: { mode: "history", at: 1 } }))).toBe("own");
    expect(freshRefusal(chat({ runId: "r" }))).toBe("busy");
  });

  it("says what happened, then gives the way out: the button where «da capo» works", () => {
    const html = banner(chat());
    expect(html).toContain(esc(MISSING));
    expect(html).toContain("ne fa una chat nuova, com&#x27;è ora");
    expect(html).toContain(">Importa di nuovo da capo</button>");
  });

  it("does not offer it on a chat with turns of the person's own, and says it goes on here", () => {
    for (const html of [banner(chat({}, { native: { mode: "history", at: 1 } })), banner(chat(), [{ id: IMPORTED, status: "completed" }, { id: "1c6379ee-1c2f-4a85-a2cf-530f5eb94bef", status: "completed" }])]) {
      expect(html).not.toContain("<button");
      expect(html).toContain(esc(MISSING));
      expect(html).toContain(esc(CHANGED_OWN));
    }
  });

  it("waits for a turn at work instead of offering what would be refused", () => {
    const html = banner(chat({ runId: "r" }));
    expect(html).not.toContain("<button");
    expect(html).toContain("quando il turno è finito");
  });

  it("says why an import stopped in its own sentence, without parentheses, the technical message on hover", () => {
    const html = banner(
      chat({}, { changed: undefined, missing: undefined, state: "failed", error: "Il file compresso del thread è rovinato o incompleto: Cadrega non riesce a leggerlo. In Codex il thread è rimasto com'era.", errorDetail: "Unknown frame descriptor" }),
    );
    expect(html).toContain('title="Unknown frame descriptor"');
    expect(html).toContain(esc("L'importazione da Codex si è fermata. Il file compresso del thread è rovinato o incompleto"));
    expect(html).not.toContain("(Il file");
    expect(html).not.toContain(">Unknown frame descriptor");
  });

  it("reads the row as the core gives it: the label, the core's reason, the button only where `fresh`", () => {
    const row = (extra: Partial<ImportThread>) =>
      renderToStaticMarkup(
        createElement(ThreadRow, {
          client: client(),
          thread: thread("t-1", { state: "imported", conversationId: "chat-1", ...extra }),
          picked: false,
          locked: false,
          showHome: false,
          now: at(2026, 11, 15),
          onPick: () => {},
          onOpen: () => {},
          onFresh: () => {},
        }),
      );
    const fresh = row({ changed: true, fresh: true, reason: "Il thread è cambiato in Codex in un modo che la sua chat non può seguire: la chat resta com'è. «Importa di nuovo da capo» ne fa una chat nuova." });
    expect(fresh).toContain("già importata, il thread è cambiato");
    expect(fresh).toContain(">Importa di nuovo da capo</button>");
    expect(fresh).toContain("ne fa una chat nuova.");
    expect(fresh).not.toContain('type="checkbox"');
    const own = row({ changed: true, fresh: false, reason: "Il thread è cambiato in Codex. La chat è andata avanti qui con turni tuoi: continua qui; il thread com'è ora è nell'app di Codex." });
    expect(own).not.toContain("Importa di nuovo da capo</button>");
    expect(own).toContain("continua qui; il thread com");
    expect(own).toContain("Apri la chat");
    // A thread gone on keeps its pick box; its reason says no more than its label does.
    const behind = row({ state: "behind", reason: "Già importata; il thread è andato avanti da allora: importandola di nuovo arrivano i turni nuovi." });
    expect(behind).toContain('type="checkbox"');
    expect(behind).not.toContain('im-reason">Già importata');
    // One whose import stopped, under the same state, says why.
    expect(row({ state: "behind", reason: "L'importazione si è fermata: il disco è pieno. Importandola di nuovo riprende da dove era arrivata." })).toContain("il disco è pieno");
  });
});

describe("what the core counts and says since its own review", () => {
  it("ticks with «tutte» what it takes, Cadrega's own threads left out", () => {
    expect(takenByAll(thread("a"))).toBe(true);
    expect(takenByAll(thread("b", { state: "behind", reason: "Già importata; il thread è andato avanti da allora." }))).toBe(true);
    expect(takenByAll(thread("c", { reason: "Fatta da Cadrega, ma di nessuna sua chat di oggi: «Importa tutte» la lascia fuori; si importa scegliendola." }))).toBe(false);
    expect(takenByAll(thread("d", { state: "imported" }))).toBe(false);
  });

  it("says what «tutte» leaves out, with why", () => {
    expect(leftOutSays([{ reason: "Nate in Cadrega: si importano scegliendole una per una.", threads: 1 }])).toBe("«Tutte» ne lascia fuori 1. Nate in Cadrega: si importano scegliendole una per una.");
    expect(leftOutSays([])).toBe("");
    expect(leftOutSays(undefined)).toBe("");
  });

  it("says a batch a quit cut resumes soon, not that it is at work", () => {
    const waiting = job({ resumesAt: at(2026, 11, 15, 10, 6), etaMs: 60_000 });
    expect(jobTitle(waiting)).toBe("Importazione: riprende tra poco");
    expect(jobSays(waiting)).toContain("riprende da sola tra poco");
    expect(jobSays(waiting)).toContain("«Ferma» la ferma subito");
    expect(jobLine(waiting)).toBe("120 di 340 · 2 non riuscite");
    expect(jobTitle(job())).toBe("Importazione in corso");
  });

  it("shows the plan's estimate, and a failed thread's sentence with its detail on hover", () => {
    const plan: ImportPlan = { threads: 2, projects: [], projectless: 2, updates: 0, skipped: [], bytes: 30_000, ms: 1000, archived: 0, estimate: "Spazio e tempo sono stime: dipendono da quanti messaggi, comandi e immagini ha ogni chat." };
    const html = renderToStaticMarkup(createElement(PlanDialog, { plan, busy: false, replaces: 0, onCancel: () => {}, onStart: () => {} }));
    expect(html).toContain("Spazio e tempo sono stime");
  });
});

describe("the composer and the errors of an imported chat", () => {
  it("says in the composer that a chat still importing takes no message yet", () => {
    const c = { imported: { state: "importing" } } as Conversation;
    // Short: the composer's box is one line, 271 px wide at the narrowest window.
    expect(importPlaceholder(c)).toBe("Si sta importando da Codex…");
    expect(importPlaceholder({ imported: { state: "ready" } } as Conversation)).toBeUndefined();
    expect(importPlaceholder(undefined)).toBeUndefined();
  });

  it("shows a refusal without the «Error: » JavaScript puts before it", () => {
    expect(plainError(new Error("Questa chat si sta ancora importando da Codex"))).toBe("Questa chat si sta ancora importando da Codex");
    expect(plainError("Error: La chat sta lavorando")).toBe("La chat sta lavorando");
  });
});

describe("the plan's dialog", () => {
  it("has its own scrolling body, every project by name then path, all of them on request", () => {
    const plan: ImportPlan = {
      threads: 90,
      projects: Array.from({ length: 8 }, (_, i) => ({ folder: `/var/folders/23/qz/T/cadrega-importa-x/grande/progetto-${i + 1}`, chats: 10 - i })),
      projectless: 10,
      updates: 0,
      skipped: [{ reason: "Codex la elenca ancora, ma i suoi file non sono più su questo computer.", threads: 2 }],
      bytes: 1_000_000,
      ms: 1000,
      archived: 21,
    };
    const html = renderToStaticMarkup(createElement(PlanDialog, { plan, busy: false, replaces: 0, onCancel: () => {}, onStart: () => {} }));
    expect(html).toContain('class="st-dialog im-plan-dialog"');
    expect(html).toContain('<div class="im-plan">');
    // Six first, the rest a press away: «Mostra tutti (8)».
    expect(html.match(/class="im-folder-name"/g)).toHaveLength(6);
    expect(html).toContain("Mostra tutti (8)");
    expect(html).toContain('<span class="im-folder-name">progetto-1</span><span class="im-folder-parent"><bdi>/var/folders/23/qz/T/cadrega-importa-x/grande</bdi></span>');
    expect(html).toContain("Codex la elenca ancora, ma i suoi file non sono più su questo computer.");
  });
});
