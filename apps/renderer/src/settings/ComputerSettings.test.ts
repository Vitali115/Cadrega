import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { DEFAULT_RELAY_URL, HALF_COMPUTER, HALF_WINDOW, NOT_KEPT_COMPUTER, STOP_UNCONFIRMED, UNKNOWN_WINDOW } from "../../../../packages/contracts/src/computers";
import { Client } from "@cadrega/client";
import { deviceStore } from "../device/deviceStore";
import { ComputerSettingsPanel, UNAVAILABLE } from "./ComputerSettings";
import { FAILURES, FAILURE_MESSAGES, SCREEN_SCENES, computersFake, playScene, sceneNames, sceneSpec, sceneStore, type SceneSpec } from "./computersFake";
import { createComputersStore } from "./computersStore";
import { BRIDGE_SAY, DEFAULT_BRIDGE_ACTION, DEFAULT_BRIDGE_LABEL, DEFAULT_BRIDGE_SAY, HIDDEN_SAY, failureSay } from "./computersWords";
import { SettingsNavContext, useSettingsNav } from "./controls";
import { SEARCH, SECTIONS, modalSection } from "./sections";

const NOW = new Date(2026, 10, 18, 15, 0).getTime();
/** Words the person never reads (docs/connect.md): the page says «ponte», «abbinamento», «abbinare». */
const FORBIDDEN = /\b(relay|pairing|ticket|seat|fingerprint|host)\b/i;
/**
 * The one place the page shows one of them: the ADDRESS of Cadrega's own bridge, which is what it
 * is (`wss://relay.cadrega.app`). An address is not a word of the page: it is left out before the
 * words are checked, and nothing else is.
 */
const words = (text: string) => text.replaceAll(DEFAULT_RELAY_URL, "").replaceAll(new URL(DEFAULT_RELAY_URL).host, "");

const decode = (s: string) =>
  s.replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
/** What a person reads of the markup: its text, and the names and tips the controls carry. */
const readable = (html: string) =>
  decode(
    [...html.matchAll(/\s(?:aria-label|title|placeholder)="([^"]*)"/g)].map((m) => m[1]).join(" | ") +
      " | " +
      html.replace(/<style[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, " "),
  ).replace(/\s+/g, " ");

async function render(name: string) {
  const spec = sceneSpec(name, NOW)!;
  if (spec.absent) return renderToStaticMarkup(createElement(ComputerSettingsPanel, { bridge: null, now: NOW }));
  const { store } = await sceneStore(name, NOW);
  return renderToStaticMarkup(createElement(ComputerSettingsPanel, { store, now: NOW }));
}
/** The page on the fake played to a spec of its own. */
async function renderSpec(spec: SceneSpec) {
  const fake = computersFake({ now: NOW, scene: spec });
  const store = createComputersStore(fake);
  await playScene(store, spec);
  return renderToStaticMarkup(createElement(ComputerSettingsPanel, { store, now: NOW }));
}

describe("Settings › Computer renders every state of the fake", () => {
  const names = sceneNames(NOW);
  it("has a scene for every state of this Mac, every tile, every step and every failure on both sides", () => {
    expect(names).toEqual(expect.arrayContaining(["off", "starting", "connecting", "reachable", "no-bridge", "error", "unavailable"]));
    for (const reason of FAILURES) expect(names).toEqual(expect.arrayContaining([`offer-fail-${reason}`, `accept-fail-${reason}`]));
    for (const name of names) expect(sceneSpec(name, NOW), name).toBeDefined();
  });
  for (const name of names)
    it(`${name}: draws, with no word the person must not read`, async () => {
      const html = await render(name);
      const text = readable(html);
      expect(text).toContain("Computer");
      expect(words(text).match(FORBIDDEN)?.[0]).toBeUndefined();
      if (name !== "unavailable") expect(text).toContain("Questo Mac");
    });
});

describe("Computer e dispositivi in the modal", () => {
  async function tab(scene: string, activeTab: string, subView: string | null = null, client?: Client) {
    const { store } = await sceneStore(scene, NOW);
    function Panel() {
      const value = { ...useSettingsNav(), section: "computer", tabs: modalSection("computer").tabs, activeTab, subView };
      return createElement(SettingsNavContext.Provider, { value }, createElement(ComputerSettingsPanel, { store, now: NOW, client }));
    }
    return renderToStaticMarkup(createElement(Panel));
  }

  it("only transmits pulses on a live bridge, with this Mac's controls on its own tab", async () => {
    const here = await tab("reachable", "questo-mac");
    expect(here).toContain("is-banner cp-hero cp-plan");
    expect(here).toContain("--st-hero-h:348px");
    expect(here).toContain('class="cp-pulse is-halo"');
    expect(here).toContain('class="cp-pulse"');
    expect(here).toContain('class="cp-sum" aria-live="polite"');
    expect(here).toContain('stroke-width="1.7"');
    expect(here).toContain('data-setting="computer-reachable"');
    expect(here).not.toContain('data-setting="computer-detail"');
    const off = await tab("off", "questo-mac");
    expect(off).toContain('class="cp-wire is-double is-quiet"');
    expect(off).not.toContain("cp-pulse");
    expect(off).toContain(">chiuso<");
    expect(await tab("no-bridge", "questo-mac")).toContain(">nessun ponte<");
  });

  it("shares the USB phone and simulator with the device tab, even before opening it", async () => {
    const client = new Client({ request: async () => null, subscribe: () => () => {} } as any);
    const ds = deviceStore(client);
    const phone = {
      id: "p",
      udid: "u",
      kind: "physical",
      platform: "ios",
      name: "iPhone USB",
      state: "connected",
      osVersion: "26.2",
      model: "iPhone",
      connectionType: "usb",
    } as const;
    const simulator = { ...phone, id: "sim", udid: "sim", kind: "simulator", state: "booted", name: "iPhone 17", connectionType: undefined } as const;
    const status = {
      settings: { enabled: true, agentAccess: true },
      toolchain: { platformSupported: true, xcodeAvailable: true, hubInstalled: true, hubRunning: true, agentDeviceInstalled: true },
      openDeviceId: null,
      stream: null,
    };
    ds.state.set({
      ...ds.state.get(),
      status,
      listed: true,
      devices: [phone, { ...phone, id: "net", connectionType: "network", name: "Telefono rete" }, simulator],
    });
    const here = await tab("reachable", "questo-mac", null, client);
    expect(here).toContain('data-card="p"');
    expect(here).toContain('data-card="sim"');
    expect(here).not.toContain("Telefono rete");
    expect(here).not.toContain('data-setting="device-connected"');
    const device = () => tab("reachable", "dispositivo", null, client);
    const html = await device();
    expect(html).toContain('data-setting="device-connected"');
    expect(html.indexOf("Collegati a questo Mac")).toBeGreaterThan(html.indexOf('data-setting="device-agents"'));
    expect(html.indexOf("Collegati a questo Mac")).toBeLessThan(html.indexOf('data-setting="device-tools"'));
    expect(html).toContain("iOS 26.2 · USB");
    expect(html).toContain("Spegni");
    ds.state.set({ ...ds.state.get(), devices: [{ ...simulator, state: "shutdown" }] });
    expect(await device()).toContain("Accendi");
    ds.state.set({ ...ds.state.get(), status: { ...status, settings: { enabled: false, agentAccess: false } } });
    const disabled = await device();
    expect(disabled).toContain("Non letti");
    expect(disabled).toContain("Dispositivo spento");
    expect(disabled).not.toContain('data-card="sim"');
  });

  it("keeps the paired list and the selected computer's detail in separate views", async () => {
    const list = await tab("tile-studio", "altri-computer");
    expect(list).toContain('data-setting="computer-detail"');
    expect(list).not.toContain('data-setting="computer-reachable"');
    expect(list).not.toContain("cp-detail-actions");
    const detail = await tab("tile-studio", "altri-computer", "computer/studio");
    expect(detail).toContain("cp-detail-actions");
    expect(detail).toContain("Studio in una finestra sua");
    expect(detail).not.toContain('data-setting="computer-detail"');
    expect(detail).not.toContain("cp-plan");
  });
});

describe("the screen's states, Studio on both sides (docs/connect.md, «Lo schermo di un Computer»)", () => {
  const says: Record<string, string[]> = {
    "screen-switch": ["Studio può controllare lo schermo", "Casa può controllare lo schermo"],
    "screen-confirm": [
      "Lasciare che Casa controlli lo schermo?",
      "Casa potrà vedere e controllare lo schermo di questo Mac con Condivisione schermo di macOS, ogni volta che lo apre, finché non spegni questo permesso. Chi controlla lo schermo agisce come l'utente collegato a questo Mac, e Condivisione schermo può passare appunti e file. L'autenticazione è di macOS: Cadrega non vede e non tiene nome utente e password.",
    ],
    "screen-watching-opening": ["Studio sta aprendo lo schermo", "Interrompi"],
    "screen-watching": ["Collegamento schermo aperto per Studio", "Interrompi"],
    "screen-watching-waiting": ["Schermo in attesa per Studio", "Interrompi"],
    "screen-stop-unconfirmed": [STOP_UNCONFIRMED, "Interrompi"],
    "screen-tile": ["Schermo", "L'autenticazione su Studio è di macOS: Cadrega non vede e non tiene nome utente e password. Solo Condivisione schermo standard (non «Alte prestazioni»)."],
    "screen-starting": ["Schermo: si apre…", "Chiudi lo schermo"],
    "screen-ready": ["Schermo: visore avviato", "Chiudi lo schermo"],
    "screen-active": ["Schermo: collegamento attivo", "Chiudi lo schermo"],
    "screen-waiting": ["Schermo: in attesa di Condivisione schermo", "Chiudi lo schermo"],
    "screen-end-no-service": ["Servizio schermo non raggiungibile su Studio. Su Studio accendilo in Impostazioni di Sistema › Generali › Condivisione › Condivisione schermo."],
    "screen-end-not-viewer": ["Un'altra app ha provato a collegarsi al posto di Condivisione schermo ed è stata rifiutata. Accesso schermo tramite Cadrega chiuso."],
    "screen-end-viewer-unverified": ["Non si è potuto verificare chi ha aperto il collegamento allo schermo di Studio: non è passato nulla. Accesso schermo tramite Cadrega chiuso."],
    "screen-end-closed": ["Accesso schermo tramite Cadrega chiuso."],
    "screen-end-stopped": ["Studio ha chiuso l'accesso al suo schermo. Accesso schermo tramite Cadrega chiuso."],
    "screen-end-not-reconnected": ["Condivisione schermo non si è ricollegata. Accesso schermo tramite Cadrega chiuso."],
    "screen-end-later": ["Lo schermo di Studio si potrà riaprire tra 6 secondi."],
  };
  it("an unconfirmed stop shows a live Interrompi button on the affected row with consent off", async () => {
    const html = await render("screen-stop-unconfirmed");
    const studio = html.slice(html.indexOf('data-visitor="v-studio"'), html.indexOf('data-visitor="v-casa"'));
    expect(studio).toMatch(/role="switch"[^>]*aria-checked="false"/);
    expect(studio).toMatch(/<button\b(?![^>]*disabled)[^>]*>Interrompi<\/button>/);
    expect(html.match(/>Interrompi<\/button>/g)).toHaveLength(1);
  });
  it("has a scene for each, and only those", () => expect(Object.keys(says).sort()).toEqual([...SCREEN_SCENES].sort()));
  for (const [name, words] of Object.entries(says))
    it(`${name}: says ${words.map((w) => `«${w}»`).join(", ")}`, async () => {
      const text = readable(await render(name));
      for (const word of words) expect(text).toContain(word);
    });
});

describe("the page's states", () => {
  it("without the window's helper says where the page is, and shows nothing else", async () => {
    const text = readable(await render("unavailable"));
    expect(text).toContain(UNAVAILABLE);
    expect(text).not.toContain("Questo Mac");
    expect(text).not.toContain("Altri computer");
    expect(text).not.toContain("Raggiungibile");
  });
  it("this Mac: the switch, what is true now, and what closing and quitting do", async () => {
    const reachable = readable(await render("reachable"));
    expect(reachable).toContain("Raggiungibile");
    expect(reachable).toContain("Pronto");
    // Reachable while Cadrega is open, and not after: nothing to stop for good, nothing to restart.
    expect(reachable).toContain("Raggiungibile finché Cadrega è aperto su questo Mac");
    expect(reachable).toContain("Chiudere la finestra di Cadrega chiude Cadrega");
    expect(reachable).not.toContain("Ferma e chiudi");
    expect(reachable).not.toContain("Riavvia");
    const off = await render("off");
    expect(off).toMatch(/role="switch"[^>]*aria-checked="false"/);
    expect(readable(off)).toContain("Spento");
    expect(readable(off)).not.toContain("Raggiungibile finché");
    expect(off).toMatch(/<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*Abbina un computer/);
    expect(readable(await render("no-bridge"))).toContain("Nessuno può entrare");
    expect(readable(await render("error"))).toContain("si è chiuso (codice 1)");
  });
  it("who may come in: name, paired on, last seen, rename and remove", async () => {
    const text = readable(await render("reachable"));
    expect(text).toContain("Studio abbinato il 12 nov · l'ultima volta adesso");
    expect(text).toContain("Casa abbinato il 3 nov · l'ultima volta ieri alle 18:40");
    expect(text).toContain("Ufficio abbinato il 16 nov · non è ancora entrato");
    expect(text.match(/Rinomina/g)!.length).toBeGreaterThanOrEqual(3);
    expect(text.match(/Rimuovi/g)!.length).toBe(3);
    expect(readable(await render("empty"))).toContain("Nessun computer può entrare in questo Mac.");
  });
  it("other computers: a tile each, drawn and said as each stands, «Aggiungi» last", async () => {
    const html = await render("reachable"),
      text = readable(html);
    expect(html.match(/class="cp-tile[ "]/g)!.length).toBe(9);
    expect(text).toContain("raggiungibile, tramite il ponte");
    expect(text).toContain("raggiungibile, sulla stessa rete");
    expect(text).toContain("si collega…");
    expect(text).toContain("non raggiungibile · visto oggi alle 13:00");
    expect(text).toContain("un altro protocollo");
    expect(text).toContain("ti ha rimosso");
    expect(text).toContain("non è stato possibile confermare l'accesso");
    expect(text).toContain("non ancora controllato");
    expect(text).toContain("Aggiungi con il codice dell'altro");
  });
  it("a Computer the sidebar hides says so on its tile, with «Mostra» beside the tile's own button; no other tile has either", async () => {
    const html = await renderSpec({ hidden: ["nuvola"] });
    const nuvola = html.slice(html.indexOf('data-hidden="nuvola"'), html.indexOf('data-computer="soffitta"'));
    expect(readable(nuvola)).toContain(HIDDEN_SAY);
    expect(nuvola).toMatch(/<button[^>]*class="cp-tile[^"]*is-hidden[^"]*"[^>]*>(?:(?!<\/button>).)*Nascosto dalla barra laterale<\/span><\/button>/);
    expect(nuvola).toMatch(/<\/button><button[^>]*aria-label="Mostra Nuvola nella barra laterale"[^>]*>Mostra<\/button><\/div>/);
    expect(html.match(/>Mostra<\/button>/g)).toHaveLength(1);
    expect(html.match(/class="cp-tile[ "]/g)!.length).toBe(9);
    // Not hidden: neither the words nor the button.
    const plain = await render("reachable");
    expect(plain).not.toContain(HIDDEN_SAY);
    expect(plain).not.toMatch(/>Mostra<\/button>/);
    expect(plain).not.toContain("data-hidden");
  });
  it("tile-hidden (the picture's scene): Nuvola's tile says it is hidden, with «Mostra», and when it was last seen", async () => {
    const html = await render("tile-hidden");
    const nuvola = readable(html.slice(html.indexOf('data-hidden="nuvola"'), html.indexOf('data-computer="soffitta"')));
    expect(nuvola).toContain("Nuvola non raggiungibile · visto oggi alle 13:00 Nascosto dalla barra laterale Mostra");
  });
  it("the chosen tile's detail keeps the four facts apart, with its actions", async () => {
    const soffitta = readable(await render("tile-soffitta"));
    expect(soffitta).toContain("un altro protocollo: là 3.2.1 (a1b2c3d), qui 3.4.0 (e5f6a7b)");
    expect(soffitta).toMatch(/Raggiungibile raggiungibile, sulla stessa rete .*Accesso ti fa entrare .*Versione un altro protocollo: là/);
    const ufficio = readable(await render("tile-ufficio"));
    expect(ufficio).toContain("Abbina di nuovo");
    const nuvola = await render("tile-nuvola");
    expect(readable(nuvola)).toContain("Riprova");
    expect(nuvola).toMatch(/<button[^>]*disabled=""[^>]*title="Nuvola ora non è raggiungibile\."[^>]*>Apri/);
    const studio = await render("tile-studio");
    expect(studio).toMatch(/<button(?![^>]*disabled)[^>]*title="Studio in una finestra sua"[^>]*>Apri/);
    expect(readable(studio)).toContain("una sua finestra è aperta");
  });
  it("asks first, naming what goes", async () => {
    expect(readable(await render("confirm-forget"))).toContain("Dimenticare Nuvola?");
    expect(readable(await render("confirm-forget"))).toContain("i permessi che gli hai dato e i dati della sua finestra");
    expect(readable(await render("confirm-remove"))).toContain("Se è dentro adesso, la sua sessione viene chiusa entro pochi secondi.");
  });
  it("Avanzate holds the bridge's address, and no «Cambia stanza» (not in the app: «Rimuovi» ends a pairing)", async () => {
    const text = readable(await render("reachable"));
    expect(text).toContain("Vuoto, i computer di un'altra rete non possono abbinarsi né entrare.");
    expect(await render("reachable")).toContain('value="wss://ponte.example.net"');
    expect(text).not.toContain("Cambia stanza");
  });
  it("a new installation: off, with Cadrega's own bridge already in the field, said for what it is, and nothing to put back", async () => {
    const html = await render("fresh"),
      text = readable(html);
    expect(text).toContain("Spento");
    expect(html).toContain('value="wss://relay.cadrega.app"');
    expect(text).toContain(BRIDGE_SAY);
    // The line about Cadrega's own bridge: its address, that it is the one set, and what it is.
    expect(html).toContain('data-setting="computer-bridge-default"');
    expect(html).toContain('data-bridge-default="cadrega"');
    expect(text).toContain(DEFAULT_BRIDGE_LABEL);
    expect(text).toContain(`È il ponte impostato su questo Mac. ${DEFAULT_BRIDGE_SAY}`);
    expect(text).not.toContain(DEFAULT_BRIDGE_ACTION);
    // The same once reachable through it.
    const through = await render("bridge-cadrega");
    expect(through).toContain('value="wss://relay.cadrega.app"');
    expect(readable(through)).toContain("Pronto");
    expect(readable(through)).not.toContain(DEFAULT_BRIDGE_ACTION);
  });
  it("with another bridge, or none, the page still says what Cadrega's own is and offers «Usa il ponte di Cadrega»", async () => {
    const own = await render("reachable"),
      ownText = readable(own);
    expect(own).toContain('value="wss://ponte.example.net"');
    expect(own).toContain('data-bridge-default="own"');
    expect(ownText).toContain(`Questo Mac usa un altro ponte, scelto da te: da quello di Cadrega non passa niente. ${DEFAULT_BRIDGE_SAY}`);
    expect(ownText).toContain(DEFAULT_BRIDGE_ACTION);
    // Its address is shown as text beside the action, never put in the field before it is saved.
    expect(own).not.toContain('value="wss://relay.cadrega.app"');
    expect(ownText).toContain("wss://relay.cadrega.app");
    const none = await render("no-bridge"),
      noneText = readable(none);
    expect(none).toContain('data-bridge-default="none"');
    expect(none).toContain('value=""');
    expect(noneText).toContain("Nessuno può entrare");
    expect(noneText).toContain(`Questo Mac non ha un ponte: puoi usare questo. ${DEFAULT_BRIDGE_SAY}`);
    expect(noneText).toContain(DEFAULT_BRIDGE_ACTION);
  });
});

describe("the sheet, step by step", () => {
  it("shows the code with its time, then who typed it", async () => {
    const code = readable(await render("offer-code"));
    expect(code).toContain("Il codice: 4 K 7 Q 2 - 9 M X A 3");
    expect(code).toContain("scade tra 9:41");
    expect(readable(await render("offer-asking"))).not.toContain("4K7Q2");
    expect(readable(await render("offer-joined"))).toContain("Un computer ha scritto il codice.");
  });
  it("on the typing side confirms the words one at a time", async () => {
    const ticks = await render("accept-ticks");
    expect(readable(ticks)).toContain("2 di 4");
    expect(ticks).toMatch(/<button[^>]*disabled=""[^>]*>Coincidono/);
    expect(await render("accept-ticked")).not.toMatch(/<button[^>]*disabled=""[^>]*>Coincidono/);
    expect(await render("offer-words")).not.toMatch(/<button[^>]*disabled=""[^>]*>Coincidono/);
  });
  it("tells the other side's answer as its own message", async () => {
    expect(readable(await render("offer-their-yes"))).toContain("Di là hanno detto che coincidono. Ora guarda qui.");
    expect(readable(await render("accept-their-no"))).toContain("Di là hanno detto che non coincidono.");
    expect(readable(await render("offer-answered"))).toContain("Hai detto che coincidono. Aspetto l'altro schermo…");
  });
  it("offers the proposed name, editable, then «Apri» on the typing side", async () => {
    const name = await render("accept-name");
    expect(name).toContain('value="Studio"');
    expect(readable(name)).toContain("Si presenta come «Studio».");
    const done = readable(await render("accept-done"));
    expect(done).toContain("Studio è abbinato");
    expect(done).toContain("Apri Studio");
    expect(await render("offer-done")).toContain('value="Officina"');
  });
  it("says a typed code that cannot be one before asking", async () => {
    expect(readable(await render("accept-bad-code"))).toContain("Nei codici la U non c'è");
    expect(readable(await render("accept-short-code"))).toContain("Mancano 5 caratteri");
  });
  it("shows the half-state sentences exactly as the contract writes them", async () => {
    expect(readable(await render("offer-half"))).toContain(HALF_COMPUTER);
    expect(readable(await render("offer-not-kept"))).toContain(NOT_KEPT_COMPUTER);
    const half = readable(await render("accept-fail-half"));
    expect(half).toContain(HALF_WINDOW);
    expect(half).toContain(FAILURE_MESSAGES.half);
    expect(readable(await render("accept-fail-unknown"))).toContain(UNKNOWN_WINDOW);
  });
  for (const side of ["offer", "accept"] as const)
    it(`draws every failure on the ${side} side, with its message`, async () => {
      for (const reason of FAILURES) {
        const text = readable(await render(`${side}-fail-${reason}`));
        const say = failureSay(reason, side);
        expect(text, reason).toContain(say.title);
        if (FAILURE_MESSAGES[reason]) expect(text, reason).toContain(FAILURE_MESSAGES[reason]);
      }
    });
});

describe("the page's words", () => {
  const files = ["ComputerSettings.tsx", "ComputerPlan.tsx", "computerPlanModel.ts", "ComputerSheet.tsx", "ComputerDrawing.tsx", "computersWords.ts", "computersPairing.ts", "computersStore.ts", "computersFake.ts"];
  it("never say a word the person must not read, in any string of the page's sources", () => {
    const found: string[] = [];
    for (const file of files) {
      const source = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
      const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
      const visit = (node: ts.Node) => {
        const module = (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier;
        if (module) return;
        if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) || ts.isJsxText(node)) {
          const text = node.text;
          if (FORBIDDEN.test(text)) found.push(`${file}: ${text.trim()}`);
        }
        ts.forEachChild(node, visit);
      };
      visit(tree);
    }
    expect(found).toEqual([]);
  });
  it("the section is «Computer», in General, with its search words finding a row of the page", () => {
    expect(SECTIONS.find((s) => s.id === "computer")).toMatchObject({ label: "Computer", group: "General" });
    const page = files.map((f) => readFileSync(new URL(`./${f}`, import.meta.url), "utf8")).join("\n");
    const entries = SEARCH.filter((e) => e.section === "computer");
    expect(entries.length).toBeGreaterThanOrEqual(6);
    for (const entry of entries) {
      expect(page.includes(`id="${entry.id}"`) || page.includes(`data-setting="${entry.id}"`), entry.id).toBe(true);
      expect(entry.title).not.toMatch(FORBIDDEN);
    }
  });
});
