import { describe, expect, it } from "vitest";
import type { ComputerStatus, PairedComputer, ThisMac } from "../../../../packages/contracts/src/computers";
import {
  HALF_COMPUTER,
  HALF_WINDOW,
  NOT_KEPT_COMPUTER,
  UNKNOWN_WINDOW,
  BRIDGE_SAY,
  DEFAULT_BRIDGE_ACTION,
  DEFAULT_BRIDGE_LABEL,
  DEFAULT_BRIDGE_SAY,
  DEFAULT_RELAY_URL,
  bridgeKind,
  planSummary,
  planCardWords,
  gateLabel,
  canOffer,
  confirmSay,
  defaultBridgeSay,
  offerSay,
  canOpen,
  countdown,
  detailFacts,
  doneSay,
  failureSay,
  whileOpenSay,
  liveSay,
  lookOf,
  onDay,
  readBridge,
  readCode,
  showCode,
  showLabel,
  thisMacSay,
  tileFacts,
  when,
} from "./computersWords";
import { FAILURES } from "./computersFake";
import { lastSeen } from "../../../../packages/contracts/src/computers";

// Local times, so that the test reads the same in any time zone.
const NOW = new Date(2026, 10, 18, 15, 0).getTime();
const at = (day: number, h: number, m = 0) => new Date(2026, 10, day, h, m).getTime();

const status = (change: Partial<{ reach: ComputerStatus["reach"]; access: ComputerStatus["access"]; version: ComputerStatus["version"] }> = {}): ComputerStatus => ({
  reach: { state: "reachable", road: "bridge", lastContact: NOW, checkedAt: NOW },
  access: { state: "ok" },
  version: { state: "same", here: "3.4.0 (e5f6a7b)", there: "3.4.0 (e5f6a7b)" },
  ...change,
});
const computer = (s: ComputerStatus, open = false): PairedComputer => ({ id: "x", name: "Studio", pairedAt: at(12, 10), open, status: s });
const mac = (change: Partial<ThisMac>): ThisMac => ({ reachable: true, state: "reachable", name: "Portatile", bridge: null, direct: true, ...change } as ThisMac);

describe("a typed code", () => {
  it("is read as the contract reads it: any case, dashes and spaces, O for 0, I and L for 1", () => {
    expect(readCode("4k7q2-9mxa3")).toEqual({ code: "4K7Q29MXA3" });
    expect(readCode(" 4K7Q2 9MXA3 ")).toEqual({ code: "4K7Q29MXA3" });
    expect(readCode("oil0O-12345")).toEqual({ code: "0110012345" });
    expect(showCode("4K7Q29MXA3")).toBe("4K7Q2-9MXA3");
  });
  it("says why it cannot be one before the bridge is asked, and nothing while it may still become one", () => {
    expect(readCode("4k7q2")).toEqual({ problem: null });
    expect(readCode("")).toEqual({ problem: null });
    expect(readCode("4k7q2", true)).toEqual({ problem: "Mancano 5 caratteri: un codice ne ha dieci." });
    expect(readCode("4k7q2-9mxa", true)).toEqual({ problem: "Manca un carattere: un codice ne ha dieci." });
    expect(readCode("", true)).toEqual({ problem: "Scrivi il codice che mostra l'altro computer." });
    expect(readCode("4K7Q2-9MXU3")).toEqual({ problem: "Nei codici la U non c'è: controlla sull'altro schermo." });
    expect(readCode("4K7Q2-9MX#3")).toEqual({ problem: "Un codice ha solo lettere e cifre." });
    expect(readCode("4K7Q2-9MXA3B")).toEqual({ problem: "Sono troppi caratteri: un codice ne ha dieci." });
  });
});

describe("times, as said aloud", () => {
  it("says how long ago, the hour today, yesterday, or the day", () => {
    expect(when(NOW - 20_000, NOW)).toBe("adesso");
    expect(when(NOW - 12 * 60_000, NOW)).toBe("12 min fa");
    expect(when(at(18, 9, 5), NOW)).toBe("alle 9:05");
    expect(when(at(17, 18, 40), NOW)).toBe("ieri alle 18:40");
    expect(when(at(3, 10), NOW)).toBe("il 3 nov");
    expect(onDay(at(1, 10), NOW)).toBe("l'1 nov");
    expect(onDay(at(8, 10), NOW)).toBe("l'8 nov");
    expect(onDay(at(11, 10), NOW)).toBe("l'11 nov");
    expect(onDay(new Date(2025, 11, 24).getTime(), NOW)).toBe("il 24 dic 2025");
  });
  it("counts a code's time down to nothing", () => {
    expect(countdown(NOW + 581_000, NOW)).toBe("9:41");
    expect(countdown(NOW + 500, NOW)).toBe("0:01");
    expect(countdown(NOW - 5_000, NOW)).toBe("0:00");
  });
});

describe("what the page promises (GPT-6.2 Astra's sixth reading)", () => {
  it("S1: «non entra nessuno» only once the switch-off is confirmed; until then, what is known", () => {
    expect(offerSay(mac({ reachable: false, state: "off" }))).toBe("Finché «Raggiungibile» è spento non entra nessuno; l'elenco resta.");
    for (const state of ["stopping", "no-answer", "connecting", "error"] as const) {
      const said = offerSay(mac({ reachable: false, state }));
      expect(said, state).not.toContain("non entra nessuno");
      expect(said, state).toBe("Finché Cadrega non conferma lo spegnimento, i computer di questo elenco potrebbero ancora entrare.");
    }
  });
  it("S2: «Pronto» says this Mac is registered at the bridge, never that earlier pairings work; the field and the question say what changing it costs", () => {
    const ready = thisMacSay(mac({ state: "reachable" }));
    expect(ready).toMatchObject({ word: "Pronto", say: "Questo Mac è registrato sul ponte: si può abbinare un altro computer, dalla stessa rete o da un'altra." });
    expect(ready.say).not.toMatch(/abbinato possono entrare/);
    expect(BRIDGE_SAY).toContain("Cambiarlo con un altro indirizzo obbliga ad abbinare di nuovo i computer che possono entrare, anche se poi rimetti quello di prima.");
    expect(confirmSay("bridge")).toEqual({
      title: "Cambiare il ponte?",
      body: "Ogni computer in «Chi può entrare» dovrà essere abbinato di nuovo, anche se poi rimetti l'indirizzo di adesso. Lo stesso se il nuovo ponte non risponde.",
      action: "Cambia ponte",
    });
  });
});

describe("this Mac", () => {
  it("says what is true now for every state, apart from the switch", () => {
    expect(thisMacSay(mac({ reachable: false, state: "off" })).word).toBe("Spento");
    expect(thisMacSay(mac({ state: "starting" })).tone).toBe("pending");
    expect(thisMacSay(mac({ state: "connecting" })).word).toBe("Si collega");
    expect(thisMacSay(mac({ state: "reachable" })).tone).toBe("on");
    const noBridge = thisMacSay(mac({ state: "no-bridge" }));
    expect(noBridge.action).toBe("bridge");
    // No bridge, no host: nobody can come in (GPT-6.2 Astra's A17), never «only on the same network».
    expect(noBridge.word).toBe("Nessuno può entrare");
    expect(noBridge.say).toContain("nessun altro computer può entrare");
    expect(thisMacSay(mac({ state: "error", error: "si è chiuso" })).say).toBe("si è chiuso");
    // Off asked, the core's word not come yet, or not come at all: never «Spento» (GPT-6.2 Astra's T1).
    const stopping = thisMacSay(mac({ reachable: false, state: "stopping" }));
    expect(stopping).toMatchObject({ tone: "pending", word: "Si spegne" });
    expect(stopping.say).toContain("potrebbero ancora entrare");
    const unconfirmedOff = thisMacSay(mac({ reachable: false, state: "no-answer" }));
    expect(unconfirmedOff).toMatchObject({ tone: "warn", word: "Non confermato" });
    expect(unconfirmedOff.say).toContain("potrebbero ancora entrare");
    expect(thisMacSay(mac({ reachable: true, state: "no-answer" })).say).toContain("non essere ancora raggiungibile");
  });
  it("says it is reachable while Cadrega is open, and what closing the window and hiding it do, while the switch is on", () => {
    expect(whileOpenSay(mac({}))).toContain("finché Cadrega è aperto su questo Mac");
    expect(whileOpenSay(mac({}))).toContain("Chiudere la finestra di Cadrega chiude Cadrega");
    expect(whileOpenSay(mac({}))).toContain("⌘H");
    expect(whileOpenSay(mac({ reachable: false, state: "off" }))).toBeNull();
    // Reachable not confirmed: Cadrega stays running, nothing more promised (seventh reading).
    for (const state of ["starting", "connecting", "no-answer", "no-bridge", "error"] as const) {
      const said = whileOpenSay(mac({ state }))!;
      expect(said, state).not.toContain("raggiungibile");
      expect(said, state).toContain("lascia Cadrega in esecuzione");
    }
  });
  it("pairs another only when reachable", () => {
    expect(canOffer(mac({}))).toBe(true);
    for (const state of ["off", "starting", "stopping", "no-answer", "connecting", "no-bridge", "error"] as const) expect(canOffer(mac({ state }))).toBe(false);
  });
  it("Cadrega's own bridge is said for what it is, in the page's voice, with every fact a person needs and none we do not have", () => {
    expect(DEFAULT_RELAY_URL).toBe("wss://relay.cadrega.app");
    expect(DEFAULT_BRIDGE_LABEL).toBe("Ponte di Cadrega");
    expect(DEFAULT_BRIDGE_ACTION).toBe("Usa il ponte di Cadrega");
    // What it is: public, early access, no promise of service.
    expect(DEFAULT_BRIDGE_SAY).toContain("Il ponte pubblico di Cadrega, in accesso anticipato e senza garanzie di servizio.");
    // Where it runs, and what it asks and keeps.
    expect(DEFAULT_BRIDGE_SAY).toContain("Sta su Cloudflare, nella giurisdizione dell'Unione Europea: non chiede account e non tiene log.");
    // What it carries and what it cannot read.
    expect(DEFAULT_BRIDGE_SAY).toContain("Inoltra solo byte che i tuoi computer hanno già cifrato tra loro, da un capo all'altro (TLS 1.3): non può leggere chat, file né credenziali.");
    // Its code, and its hash.
    expect(DEFAULT_BRIDGE_SAY).toContain("Il codice è aperto, nel repository di Cadrega, con l'impronta SHA-256 di ciò che è in funzione.");
    // Local first: when Cadrega goes to it at all.
    expect(DEFAULT_BRIDGE_SAY).toContain("Cadrega lo contatta solo dopo che hai acceso «Raggiungibile» o abbinato un computer.");
    // Nothing we did not build: no plan, no price, no quota, no sign-up.
    expect(DEFAULT_BRIDGE_SAY).not.toMatch(/piano|prezzo|pagament|quota|abbonament|iscri|registrat/i);
    // The page's words, never the protocol's: the address alone carries «relay».
    for (const said of [BRIDGE_SAY, DEFAULT_BRIDGE_SAY, DEFAULT_BRIDGE_LABEL, DEFAULT_BRIDGE_ACTION]) expect(said).not.toMatch(/\b(relay|pairing|ticket|seat|fingerprint|host)\b/i);
  });
  it("the field says the bridge can be Cadrega's or one's own, replaced at any time, at the price of pairing again", () => {
    expect(BRIDGE_SAY).toContain("quello di Cadrega, o uno che gestisci tu");
    expect(BRIDGE_SAY).toContain("Puoi sostituirlo quando vuoi.");
    expect(BRIDGE_SAY).toContain("Cambiarlo con un altro indirizzo obbliga ad abbinare di nuovo i computer che possono entrare, anche se poi rimetti quello di prima.");
    expect(BRIDGE_SAY).toContain("Vuoto, i computer di un'altra rete non possono abbinarsi né entrare.");
  });
  it("says which bridge is set, and offers Cadrega's own back only when it is not the one set", () => {
    expect(bridgeKind(DEFAULT_RELAY_URL)).toBe("cadrega");
    expect(bridgeKind("wss://my-relay.workers.dev")).toBe("own");
    expect(bridgeKind("ws://127.0.0.1:8787")).toBe("own");
    expect(bridgeKind(null)).toBe("none");
    expect(defaultBridgeSay(mac({ bridge: DEFAULT_RELAY_URL }))).toEqual({ kind: "cadrega", now: "È il ponte impostato su questo Mac.", restore: false });
    // Off and never turned on (a new installation): still the one set, still nothing to put back.
    expect(defaultBridgeSay(mac({ reachable: false, state: "off", bridge: DEFAULT_RELAY_URL })).restore).toBe(false);
    expect(defaultBridgeSay(mac({ bridge: "wss://my-relay.workers.dev" }))).toEqual({ kind: "own", now: "Questo Mac usa un altro ponte, scelto da te: da quello di Cadrega non passa niente.", restore: true });
    expect(defaultBridgeSay(mac({ state: "no-bridge", bridge: null }))).toEqual({ kind: "none", now: "Questo Mac non ha un ponte: puoi usare questo.", restore: true });
  });
  it("takes a bridge's address only as wss://, or none", () => {
    expect(readBridge("")).toEqual({ url: null });
    expect(readBridge(" wss://ponte.example.net ")).toEqual({ url: "wss://ponte.example.net" });
    // The rule itself is the helper's (relayOrigin): the page passes what was typed.
    expect(readBridge("https://ponte.example.net")).toEqual({ url: "https://ponte.example.net" });
  });
});

describe("a paired Computer's state", () => {
  it("keeps reachability, access, version and when it was found apart", () => {
    const facts = detailFacts(computer(status({ reach: { state: "unreachable", lastContact: at(18, 13), checkedAt: at(18, 14, 58), why: "nessuna risposta" } })), NOW);
    expect(facts.map((f) => f.key)).toEqual(["reach", "access", "version", "checked"]);
    expect(facts[0]!.text).toBe("non raggiungibile · visto oggi alle 13:00 (nessuna risposta)");
    expect(facts[1]!.text).toBe("ti fa entrare");
    expect(facts[2]!.text).toBe("lo stesso protocollo, 3.4.0 (e5f6a7b)");
    expect(facts[3]!.text).toBe("controllato 2 min fa");
    expect(detailFacts(computer(status(), true), NOW).at(-1)!.text).toBe("una sua finestra è aperta");
  });
  it("says «ti ha rimosso» only when that Computer said so, and an unconfirmed access as unconfirmed", () => {
    const removed = tileFacts(computer(status({ access: { state: "removed" } })), NOW);
    expect(removed.find((f) => f.key === "access")).toMatchObject({ text: "ti ha rimosso", tone: "bad" });
    const unconfirmed = tileFacts(computer(status({ reach: { state: "unreachable" }, access: { state: "unconfirmed" } })), NOW);
    expect(unconfirmed.map((f) => f.text)).toEqual(["non raggiungibile · mai visto", "non è stato possibile confermare l'accesso"]);
    expect(unconfirmed.some((f) => f.text.includes("rimosso"))).toBe(false);
    expect(tileFacts(computer(status()), NOW).map((f) => f.text)).toEqual(["raggiungibile, tramite il ponte"]);
  });
  it("says a Computer hidden from the sidebar on its tile, last, and only then", () => {
    const hidden = { ...computer(status()), hidden: true };
    expect(tileFacts(hidden, NOW).map((f) => [f.key, f.text])).toEqual([
      ["reach", "raggiungibile, tramite il ponte"],
      ["hidden", "Nascosto dalla barra laterale"],
    ]);
    expect(tileFacts(computer(status()), NOW).some((f) => f.key === "hidden")).toBe(false);
    expect(showLabel("Nuvola")).toBe("Mostra Nuvola nella barra laterale");
  });
  it("says when one out of reach was last seen by the shared rule (contracts' lastSeen, the sidebar's too), and no other words for it", () => {
    const seen = (lastContact?: number) => tileFacts(computer(status({ reach: { state: "unreachable", ...(lastContact === undefined ? {} : { lastContact }) } })), NOW)[0]!.text;
    for (const t of [at(18, 9, 40), at(17, 18, 40), at(16, 8), at(3, 10), at(1, 10), new Date(2025, 11, 24, 10).getTime(), undefined])
      expect(seen(t)).toBe(`non raggiungibile · ${lastSeen(t, NOW)}`);
    expect([at(18, 9, 40), at(17, 18, 40), at(16, 8), at(3, 10), undefined].map(seen)).toEqual([
      "non raggiungibile · visto oggi alle 9:40",
      "non raggiungibile · visto ieri alle 18:40",
      "non raggiungibile · visto lunedì",
      "non raggiungibile · visto il 3 novembre",
      "non raggiungibile · mai visto",
    ]);
  });
  it("says another version with both versions", () => {
    const s = status({ version: { state: "other", here: "3.4.0 (e5f6a7b)", there: "3.2.1 (a1b2c3d)" } });
    expect(detailFacts(computer(s), NOW)[2]!.text).toBe("un altro protocollo: là 3.2.1 (a1b2c3d), qui 3.4.0 (e5f6a7b)");
    expect(lookOf(s)).toBe("version");
    expect(canOpen(computer(s))).toBe(false);
  });
  it("its chats in this Mac's single window are said apart from a window of its own, each with its own road", () => {
    // Only the single window's helper: no «una sua finestra è aperta».
    const helperOnly = { ...computer(status()), inWindow: { road: "lan" as const, since: NOW } };
    const facts = detailFacts(helperOnly, NOW);
    expect(facts.some((f) => f.key === "open")).toBe(false);
    expect(facts.at(-1)).toEqual({ key: "inWindow", label: "Chat", text: "le sue chat sono in questa finestra · Rete locale" });
    // A window by the bridge and its chats here by the house's network: both said, never in turn.
    const both = { ...computer(status(), true), live: { road: "bridge" as const }, inWindow: { road: "lan" as const } };
    expect(detailFacts(both, NOW).slice(-2).map((f) => f.text)).toEqual(["una sua finestra è aperta · Tramite ponte", "le sue chat sono in questa finestra · Rete locale"]);
    expect(detailFacts({ ...computer(status()), inWindow: { road: null } }, NOW).at(-1)!.text).toBe("le sue chat sono in questa finestra");
  });
  it("says an open window's own road: «Rete locale» only for a session there, «Tramite ponte» otherwise", () => {
    const open = (live: PairedComputer["live"]) => ({ ...computer(status(), true), live });
    expect(detailFacts(open({ road: "lan", since: NOW }), NOW).at(-1)!.text).toBe("una sua finestra è aperta · Rete locale");
    expect(detailFacts(open({ road: "bridge", since: NOW }), NOW).at(-1)!.text).toBe("una sua finestra è aperta · Tramite ponte");
    // Between two sessions, no road is said: neither the house's network nor the bridge.
    expect(detailFacts(open({ road: null }), NOW).at(-1)!.text).toBe("una sua finestra è aperta");
    expect(detailFacts(open({ road: "direct" }), NOW).at(-1)!.text).toBe("una sua finestra è aperta · indirizzo impostato a mano");
    expect(liveSay({ road: "lan" })).toBe("Rete locale");
    // A look that went by the house's network says so too.
    expect(tileFacts(computer(status({ reach: { state: "reachable", road: "lan", lastContact: NOW, checkedAt: NOW } })), NOW)[0]!.text).toBe("raggiungibile, in rete locale");
  });
  it("draws each state", () => {
    expect(lookOf(status())).toBe("on");
    expect(lookOf(status({ reach: { state: "connecting" } }))).toBe("wait");
    expect(lookOf(status({ reach: { state: "unreachable" } }))).toBe("off");
    expect(lookOf(status({ reach: { state: "unknown" } }))).toBe("unknown");
    expect(lookOf(status({ access: { state: "removed" } }))).toBe("removed");
  });
});

describe("a pairing's end", () => {
  it("shows the half-state exactly as the contract writes it", () => {
    expect(failureSay("half", "accept").exact).toBe(HALF_WINDOW);
    expect(failureSay("unknown", "accept").exact).toBe(UNKNOWN_WINDOW);
    expect(doneSay("trusted-unconfirmed", "offer", "Officina").exact).toBe(HALF_COMPUTER);
    expect(doneSay("trusted-not-kept", "offer", "Officina").exact).toBe(NOT_KEPT_COMPUTER);
    expect(doneSay("paired", "offer", "Officina").exact).toBeUndefined();
  });
  it("has words for every failure on both sides, telling «they said no» from a lost connection", () => {
    for (const reason of FAILURES)
      for (const side of ["offer", "accept"] as const) {
        const say = failureSay(reason, side);
        expect(say.title.length).toBeGreaterThan(0);
        expect(say.body ?? say.exact).toBeTruthy();
      }
    expect(failureSay("no-there", "offer").body).toContain("Di là hanno detto che le parole non coincidono");
    expect(failureSay("lost", "offer").body).toContain("si è interrotto");
    expect(failureSay("no-there", "offer").body).not.toBe(failureSay("lost", "offer").body);
  });
});

describe("the network plan in words", () => {
  const phone = {
    id: "p",
    udid: "u",
    name: "iPhone",
    model: "",
    osVersion: "iOS 26.2",
    platform: "ios",
    kind: "physical",
    connectionType: "usb",
    state: "connected",
  } as const;
  const sim = { ...phone, id: "s", kind: "simulator", state: "booted" } as const;
  const c = computer(status());
  it("uses the current channel, actual times and device types", () => {
    expect(planCardWords(c, NOW)).toEqual({ look: "on", road: "Tramite ponte", when: "adesso" });
    expect(planCardWords({ ...c, live: { road: "direct" } }, NOW + 120000)).toMatchObject({ road: "Rete locale", when: "2 min fa" });
    expect(planCardWords(c, NOW, true)).toMatchObject({ look: "wait", road: "Si collega…" });
    expect(planCardWords(computer(status({ reach: { state: "unreachable", lastContact: at(17, 18, 40) } })), NOW)).toMatchObject({
      road: "Non raggiungibile",
      when: "ieri alle 18:40",
    });
    expect(planCardWords(computer(status({ access: { state: "removed" } })), NOW).road).toBe("Ti ha rimosso");
    expect(planCardWords(computer(status({ version: { state: "other", here: "v1" } })), NOW).road).toBe("Altra versione");
    expect(planCardWords(computer(status({ reach: { state: "unknown" } })), NOW).road).toBe("Da controllare");
    expect(planCardWords(phone, NOW)).toEqual({ look: "on", road: "USB", when: "collegato · iOS 26.2" });
    expect(planCardWords(sim, NOW)).toEqual({ look: "on", road: "Simulatore", when: "acceso · iOS 26.2" });
  });
  it("counts online devices and declines both nouns, even during a check", () => {
    const m = mac({ bridge: DEFAULT_RELAY_URL });
    expect(planSummary(m, [c], [phone], true)).toEqual({ title: "Ponte di Cadrega", detail: "1 su 1", adjective: "raggiungibile", tail: "1 dispositivo" });
    expect(planSummary(m, [c, c], [phone, sim], true)).toMatchObject({ adjective: "raggiungibili", tail: "2 dispositivi" });
    expect(planSummary(m, [c], [phone, { ...sim, state: "shutdown" }], true).tail).toBe("1 dispositivo");
    expect(planSummary(m, [c], [phone], true, true)).toMatchObject({ title: "Controllo", detail: "1 computer e 1 dispositivo…" });
    expect(planSummary(mac({ bridge: null }), [], [], false)).toMatchObject({ title: "Nessun ponte", tail: "Dispositivo spento" });
    expect(planSummary(mac({ bridge: "wss://mine.local" }), [], [], true).title).toBe("Ponte personale");
    expect(gateLabel(mac({ bridge: null }))).toBe("nessun ponte");
    const off = mac({ bridge: DEFAULT_RELAY_URL, state: "off", reachable: false });
    expect(gateLabel(off)).toBe("chiuso");
    expect(planSummary(off, [], [], false).title).toBe("Spento");
    expect(gateLabel({ ...off, state: "stopping" })).not.toBe("chiuso");
  });
});
