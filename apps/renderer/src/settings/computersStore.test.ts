import { describe, expect, it } from "vitest";
import { STOP_UNCONFIRMED, stoppedSay, type ComputersBridge } from "../../../../packages/contracts/src/computers";
import { FAKE_CODE, computersFake, sceneSpec, type FakeOptions } from "./computersFake";
import { stepOf } from "./computersPairing";
import { createComputersStore } from "./computersStore";
import { DEFAULT_RELAY_URL, confirmSay, readName } from "./computersWords";

const NOW = new Date(2026, 10, 18, 15, 0).getTime();
async function setup(options: FakeOptions = {}) {
  const fake = computersFake({ now: NOW, ...options });
  const store = createComputersStore(fake);
  const stop = store.start();
  await store.load();
  return { fake, store, stop, ui: () => store.state.get() };
}

it.each([true, false])("the screen switch reports the stop outcome even without a viewing indicator (confirmed: %s)", async (confirmed) => {
  const { fake, store, ui, stop } = await setup({ failures: confirmed ? {} : { setScreen: STOP_UNCONFIRMED } });
  try {
    expect(ui().view?.visitors.find((v) => v.id === "v-studio")?.watching).toBeUndefined();
    await store.setScreen("v-studio", false);
    expect(fake.calls).toContain("setScreen:v-studio:false");
    expect(ui().notice).toMatchObject(confirmed
      ? { tone: "ok", text: stoppedSay("Studio") }
      : { tone: "warn", text: STOP_UNCONFIRMED });
  } finally {
    stop();
  }
});

it.each(["confirmed retry", "known idle", "removed pairing"] as const)("keeps the unconfirmed stop on its row until %s", async (clearedBy) => {
  const { fake, store, ui, stop } = await setup({ scene: sceneSpec("screen-stop-unconfirmed", NOW) });
  try {
    // Electron reports this IPC refusal with the method and Error prefixes.
    const off = fake.setScreen.bind(fake);
    fake.setScreen = async (id, on) => {
      try {
        await off(id, on);
      } catch {
        throw new Error(`Error invoking remote method 'computers.setScreen': Error: ${STOP_UNCONFIRMED}`);
      }
    };
    await store.setScreen("v-studio", false);
    expect(ui().view?.visitors.find((v) => v.id === "v-studio")).toMatchObject({ screen: false });
    expect(ui().screenStops).toEqual({ "v-studio": expect.any(Number) });
    expect(ui().notice?.text).toBe(STOP_UNCONFIRMED);
    await store.load();
    expect(ui().screenStops).toEqual({ "v-studio": expect.any(Number) });
    if (clearedBy === "confirmed retry") {
      await store.stopScreen("v-studio");
      expect(fake.calls).toEqual(expect.arrayContaining(["setScreen:v-studio:false", "stopScreen:v-studio"]));
      expect(ui().notice?.text).toBe(stoppedSay("Studio"));
    } else {
      if (clearedBy === "known idle") fake.state.screenWatchingKnown = true;
      else await fake.removeVisitor("v-studio");
      await store.load();
      expect(ui().notice).toBeNull();
    }
    expect(ui().screenStops).toEqual({});
  } finally {
    stop();
  }
});

describe("what cuts something off asks first", () => {
  for (const [kind, id, call] of [
    ["forget", "nuvola", "forget:nuvola"],
    ["remove", "v-studio", "removeVisitor:v-studio"],
  ] as const) {
    it(`${kind}: nothing happens until the person confirms`, async () => {
      const { fake, store, ui } = await setup();
      store.ask(kind, id);
      expect(ui().confirm).toMatchObject({ kind, busy: false });
      expect(fake.calls).not.toContain(call);
      store.cancelConfirm();
      expect(ui().confirm).toBeNull();
      expect(fake.calls).not.toContain(call);
      store.ask(kind, id);
      await store.confirmNow();
      expect(fake.calls).toContain(call);
      expect(ui().confirm).toBeNull();
    });
  }
  it("a Mac paired both ways (one key in the two lists, two names): each question names the entry it is about and says the other stays", async () => {
    const { fake, store, ui } = await setup();
    // «Nuvola» is also in «Chi può entrare», under another name (the pilot's «this computer»).
    const view = fake.view.bind(fake);
    fake.view = async () => {
      const v = await view();
      return { ...v, visitors: [...v.visitors, { id: "nuvola", name: "this computer", pairedAt: NOW }] };
    };
    await store.load();
    store.ask("forget", "nuvola");
    expect(ui().confirm).toMatchObject({ kind: "forget", name: "Nuvola", both: true });
    expect(confirmSay("forget", "Nuvola", true).body).toContain("Resta in «Chi può entrare»: l'autorizzazione a entrare in questo Mac resta.");
    store.cancelConfirm();
    store.ask("remove", "nuvola");
    expect(ui().confirm).toMatchObject({ kind: "remove", name: "this computer", both: true });
    expect(confirmSay("remove", "this computer", true).body).toContain("Resta in «Altri computer»: da qui lo apri ancora.");
    store.cancelConfirm();
    // A Mac on one side only: the question says nothing of the other.
    store.ask("remove", "v-studio");
    expect(ui().confirm).toMatchObject({ name: "Studio", both: false });
    expect(confirmSay("remove", "Studio").body).not.toContain("Resta in");
  });
  it("«Dimentica» of a Mac paired both ways, with this Mac off, promises no access now: it says the authorisation stays (GPT-6.2 Astra's eighth reading)", async () => {
    const { fake, store, ui } = await setup();
    const view = fake.view.bind(fake);
    fake.view = async () => {
      const v = await view();
      return { ...v, thisMac: { ...v.thisMac, reachable: false, state: "off" }, visitors: [{ id: "nuvola", name: "this computer", pairedAt: NOW }] };
    };
    await store.load();
    store.ask("forget", "nuvola");
    const box = ui().confirm!;
    expect(box.both).toBe(true);
    const body = confirmSay(box.kind, box.name, box.both).body;
    expect(body).not.toContain("può ancora entrare");
    expect(body).toContain("l'autorizzazione a entrare in questo Mac resta");
  });
  it("a typed name takes the one rule: one line, no direction mark, at most 64 characters", () => {
    expect(readName("  Sala   Nord ")).toEqual({ name: "Sala Nord" });
    expect(readName("Sala\u202eNord")).toEqual({ problem: expect.stringMatching(/una riga/) });
    expect(readName("x".repeat(65))).toEqual({ problem: "Al massimo 64 caratteri." });
    expect(readName("x".repeat(64))).toEqual({ name: "x".repeat(64) });
  });
  it("names what it is about, and keeps the dialog open with the message when the helper refuses", async () => {
    const { store, ui } = await setup({ failures: { forget: "Il file dell'abbinamento non si cancella." } });
    store.ask("forget", "nuvola");
    expect(ui().confirm!.name).toBe("Nuvola");
    await store.confirmNow();
    expect(ui().confirm).toMatchObject({ kind: "forget", busy: false, error: "Il file dell'abbinamento non si cancella." });
    expect(ui().view!.computers.some((c) => c.id === "nuvola")).toBe(true);
  });
});

describe("this Mac", () => {
  it("switches the direct road off and on, taking the answer as what is true now", async () => {
    const { store, ui, fake } = await setup({});
    await store.setDirect(false);
    expect(fake.calls).toContain("setDirect:false");
    expect(ui().view!.thisMac.direct).toBe(false);
    await store.setDirect(true);
    expect(ui().view!.thisMac.direct).toBe(true);
  });
  it("takes the switch's answer as what is true now", async () => {
    const { store, ui, fake } = await setup({ scene: { mac: { reachable: false, state: "off" } } });
    await store.setReachable(true);
    expect(fake.calls).toContain("setReachable:true");
    // No restart: the core started the host, which now connects.
    expect(ui().view!.thisMac).toMatchObject({ reachable: true, state: "connecting" });
  });
  it("says the helper's refusal of a bridge's address under the field, and saves an empty one as none", async () => {
    const { store, ui, fake } = await setup();
    store.typeBridge("https://ponte.example.net");
    await store.saveBridge();
    // The rule is the helper's (relayOrigin): the page asked, and says its answer.
    expect(fake.calls).toContain("setBridge:https://ponte.example.net");
    expect(ui().bridgeProblem).toMatch(/wss:\/\//);
    store.typeBridge("  ");
    await store.saveBridge();
    expect(fake.calls).toContain("setBridge:");
    expect(ui().view!.thisMac).toMatchObject({ bridge: null, state: "no-bridge" });
  });
  it("asks first before a bridge that replaces the one this Mac's room is on, when someone may come in (GPT-6.2 Astra's S2)", async () => {
    const { store, ui, fake } = await setup();
    store.typeBridge("wss://altro-ponte.example.net");
    await store.saveBridge();
    expect(ui().confirm).toMatchObject({ kind: "bridge", bridge: "wss://altro-ponte.example.net", busy: false });
    expect(fake.calls.some((c) => c.startsWith("setBridge"))).toBe(false);
    // Cancelled: nothing saved, the address still typed.
    store.cancelConfirm();
    expect(fake.calls.some((c) => c.startsWith("setBridge"))).toBe(false);
    expect(ui().bridgeDraft).toBe("wss://altro-ponte.example.net");
    await store.saveBridge();
    await store.confirmNow();
    expect(fake.calls).toContain("setBridge:wss://altro-ponte.example.net");
    expect(ui().confirm).toBeNull();
    expect(ui().view!.thisMac.bridge).toBe("wss://altro-ponte.example.net");
  });
  it("saves at once the bridge of the room itself (as an origin), an empty one, or any while this Mac has no room yet; asks whatever the list says when it has one (seventh reading)", async () => {
    const same = await setup();
    same.store.typeBridge("wss://ponte.example.net/");
    await same.store.saveBridge();
    expect(same.ui().confirm).toBeNull();
    expect(same.fake.calls).toContain("setBridge:wss://ponte.example.net/");
    const noRoom = await setup({ scene: { mac: { room: null } } });
    noRoom.store.typeBridge("wss://altro-ponte.example.net");
    await noRoom.store.saveBridge();
    expect(noRoom.ui().confirm).toBeNull();
    expect(noRoom.fake.calls).toContain("setBridge:wss://altro-ponte.example.net");
    // An empty list may be older than a pairing made from the command line: the room decides.
    const nobody = await setup({ scene: { visitors: false } });
    nobody.store.typeBridge("wss://altro-ponte.example.net");
    await nobody.store.saveBridge();
    expect(nobody.ui().confirm).toMatchObject({ kind: "bridge" });
    expect(nobody.fake.calls.some((c) => c.startsWith("setBridge"))).toBe(false);
  });
  it("«Usa il ponte di Cadrega» saves Cadrega's own address at once when nothing is cut off: no bridge, or no room yet", async () => {
    // No bridge (cleared), switch on: the address is saved and this Mac goes to it.
    const none = await setup({ scene: { mac: { state: "no-bridge", bridge: null, room: null } } });
    await none.store.restoreDefaultBridge();
    expect(none.ui().confirm).toBeNull();
    expect(none.fake.calls).toContain("setBridge:wss://relay.cadrega.app");
    expect(none.ui().view!.thisMac).toMatchObject({ bridge: DEFAULT_RELAY_URL, state: "connecting" });
    expect(none.ui()).toMatchObject({ bridgeDraft: null, bridgeProblem: null });
    // Another bridge saved, and no room made yet (never reachable): nobody would have to pair again.
    const noRoom = await setup({ scene: { mac: { reachable: false, state: "off", room: null } } });
    await noRoom.store.restoreDefaultBridge();
    expect(noRoom.ui().confirm).toBeNull();
    expect(noRoom.fake.calls).toContain("setBridge:wss://relay.cadrega.app");
    expect(noRoom.ui().view!.thisMac).toMatchObject({ reachable: false, state: "off", bridge: DEFAULT_RELAY_URL });
    // This Mac's room already at Cadrega's (the field was emptied meanwhile): the same bridge again, nothing asked.
    const back = await setup({ scene: { mac: { state: "no-bridge", bridge: null, room: DEFAULT_RELAY_URL } } });
    await back.store.restoreDefaultBridge();
    expect(back.ui().confirm).toBeNull();
    expect(back.fake.calls).toContain("setBridge:wss://relay.cadrega.app");
  });
  it("«Usa il ponte di Cadrega» asks first, as a typed address does, when this Mac's room is on another bridge", async () => {
    const { store, ui, fake } = await setup();
    expect(ui().view!.thisMac).toMatchObject({ bridge: "wss://ponte.example.net", room: "wss://ponte.example.net" });
    await store.restoreDefaultBridge();
    expect(ui().confirm).toMatchObject({ kind: "bridge", bridge: "wss://relay.cadrega.app", busy: false });
    expect(confirmSay("bridge").body).toContain("dovrà essere abbinato di nuovo");
    expect(fake.calls.some((c) => c.startsWith("setBridge"))).toBe(false);
    // «Annulla»: nothing saved; the address stays in the field, as a typed one does.
    store.cancelConfirm();
    expect(fake.calls.some((c) => c.startsWith("setBridge"))).toBe(false);
    expect(ui().view!.thisMac.bridge).toBe("wss://ponte.example.net");
    expect(ui().bridgeDraft).toBe("wss://relay.cadrega.app");
    // Again, and confirmed: saved.
    await store.restoreDefaultBridge();
    await store.confirmNow();
    expect(fake.calls).toContain("setBridge:wss://relay.cadrega.app");
    expect(ui().view!.thisMac.bridge).toBe(DEFAULT_RELAY_URL);
    expect(ui()).toMatchObject({ confirm: null, bridgeDraft: null });
  });
  it("«Usa il ponte di Cadrega» says the helper's refusal under the field, like any save", async () => {
    const { store, ui } = await setup({ scene: { mac: { state: "no-bridge", bridge: null, room: null } }, failures: { setBridge: "Il core di questo Mac non risponde" } });
    await store.restoreDefaultBridge();
    expect(ui().bridgeProblem).toBe("Il core di questo Mac non risponde");
    expect(ui().view!.thisMac.bridge).toBeNull();
  });
  it("an older reading answered late never replaces a newer one already shown (GPT-6.2 Astra's eighth reading, finding 4)", async () => {
    const fake = computersFake();
    const snapshot = await fake.view();
    let release!: () => void;
    const late = new Promise<void>((resolve) => (release = resolve));
    let calls = 0;
    const store = createComputersStore({
      ...fake,
      view: async () => {
        if (++calls === 1) {
          await late;
          return snapshot;
        }
        return { ...snapshot, computers: [] };
      },
    });
    const first = store.load();
    await store.load();
    expect(store.state.get().view!.computers).toHaveLength(0);
    release();
    await first;
    expect(store.state.get().view!.computers).toHaveLength(0);
  });
  it("«Mostra» asks the helper for that Computer only, and the tile says it is shown once the view does", async () => {
    const { fake, store, ui } = await setup({ scene: { hidden: ["nuvola"] } });
    expect(ui().view!.computers.filter((c) => c.hidden).map((c) => c.id)).toEqual(["nuvola"]);
    await store.show("nuvola");
    expect(fake.calls).toEqual(["show:nuvola"]);
    await new Promise((r) => setTimeout(r, 0));
    expect(ui().view!.computers.some((c) => c.hidden)).toBe(false);
    expect(ui().busy).toEqual([]);
  });
  it("a «Mostra» the helper refuses is said, and the tile stays as the view says", async () => {
    const { store, ui } = await setup({ scene: { hidden: ["nuvola"] }, failures: { show: "Questo computer non è più abbinato qui" } });
    await store.show("nuvola");
    expect(ui().notice).toEqual({ tone: "warn", text: "Questo computer non è più abbinato qui" });
    expect(ui().view!.computers.find((c) => c.id === "nuvola")!.hidden).toBe(true);
  });
  it("reads the view again when the helper says it changed", async () => {
    const { fake, ui } = await setup();
    fake.state.visitors = [];
    fake.emit({ kind: "view" });
    await new Promise((r) => setTimeout(r, 0));
    expect(ui().view!.visitors).toEqual([]);
  });
});

describe("the sheet", () => {
  it("keeps the events that came before offer() answered, and shows the code", async () => {
    const { store, ui } = await setup();
    await store.offer();
    expect(ui().sheet!.id).toBe("p1");
    expect(stepOf(ui().sheet!)).toBe("code");
    expect(ui().sheet!.code).toBe(FAKE_CODE);
  });
  it("never asks the bridge for a code that cannot be one", async () => {
    const { store, ui, fake } = await setup();
    store.startAccept();
    store.typeCode("4K7Q2-9MXU3");
    expect(ui().sheet!.problem).toContain("la U");
    await store.submitCode();
    store.typeCode("4k7q2");
    await store.submitCode();
    expect(fake.calls.some((c) => c.startsWith("accept"))).toBe(false);
    store.typeCode("4k7q2-9mxa3");
    await store.submitCode();
    expect(fake.calls).toContain(`accept:${FAKE_CODE}`);
    expect(stepOf(ui().sheet!)).toBe("words");
  });
  it("cancels a pairing still going when the sheet closes, and not one that ended", async () => {
    const { store, fake } = await setup();
    await store.offer();
    store.close();
    expect(fake.calls).toContain("cancel:p1");
    const ended = await setup({ scene: sceneSpec("offer-done", NOW) });
    await ended.store.offer();
    await ended.store.answer(true);
    expect(stepOf(ended.ui().sheet!)).toBe("done");
    ended.store.close();
    expect(ended.fake.calls.some((c) => c.startsWith("cancel"))).toBe(false);
  });
  // GPT-6.2 Astra's R12 and T5, on the page's side: past the point of no return the protocol's
  // outcome outranks the closed sheet, and the helper keeps it until the person has seen it.
  it("still says a pairing left half done after its sheet was closed, until the person closes the sentence; nothing for one cancelled", async () => {
    const { HALF_WINDOW } = await import("../../../../packages/contracts/src/computers");
    const settle = () => new Promise((r) => setTimeout(r, 0));
    const { store, fake, ui } = await setup();
    await store.offer();
    store.close();
    expect(ui().sheet).toBeNull();
    fake.emit({ kind: "failed", id: "p1", reason: "half" } as never);
    await settle();
    expect(ui().notice).toEqual({ tone: "warn", text: `Non finito: ${HALF_WINDOW}`, outcome: "p1" });
    // Read again (another view, the page opened again): still there, once.
    await store.load();
    expect(ui().notice?.outcome).toBe("p1");
    store.dismissNotice();
    await settle();
    expect(fake.calls).toContain("seen:p1");
    expect(ui().notice).toBeNull();
    await store.load();
    expect(ui().notice).toBeNull();
    const other = await setup();
    await other.store.offer();
    other.store.close();
    other.fake.emit({ kind: "failed", id: "p1", reason: "cancelled" } as never);
    await settle();
    expect(other.ui().notice).toBeNull();
  });
  it("an end shown in its own sheet is not said again, and is seen when the person closes the sheet", async () => {
    const settle = () => new Promise((r) => setTimeout(r, 0));
    const { store, fake, ui } = await setup();
    await store.offer();
    fake.emit({ kind: "failed", id: "p1", reason: "unknown" } as never);
    await settle();
    expect(ui().notice).toBeNull();
    store.close();
    await settle();
    expect(fake.calls).toContain("seen:p1");
    expect(ui().notice).toBeNull();
  });
  it("cancels as soon as the id comes a pairing closed before offer() answered", async () => {
    let answer!: (v: { id: string }) => void;
    const fake = computersFake({ now: NOW });
    const slow: ComputersBridge = { ...fake, offer: () => new Promise((r) => (answer = r)) };
    const cancelled: string[] = [];
    slow.cancel = async (id) => void cancelled.push(id);
    const store = createComputersStore(slow);
    await store.load();
    const going = store.offer();
    store.close();
    answer({ id: "late" });
    await going;
    expect(cancelled).toEqual(["late"]);
    expect(store.state.get().sheet).toBeNull();
  });
  it("renames after the end only when the person changed the name, then opens on «Apri»", async () => {
    const { store, fake, ui } = await setup({ scene: sceneSpec("accept-done", NOW) });
    store.startAccept("4k7q2-9mxa3");
    await store.submitCode();
    for (let i = 0; i < 4; i++) store.tick(i);
    await store.answer(true);
    expect(stepOf(ui().sheet!)).toBe("done");
    store.editName("Studio grande");
    await store.finish(true);
    expect(fake.calls.slice(-2)).toEqual(["rename:c-studio-2:Studio grande", "open:c-studio-2"]);
    expect(ui().sheet).toBeNull();
    expect(ui().view!.computers.find((c) => c.id === "c-studio-2")!.name).toBe("Studio grande");
  });
  it("on the side that shows the code, a changed name renames the visitor", async () => {
    const { store, fake } = await setup({ scene: sceneSpec("offer-done", NOW) });
    await store.offer();
    await store.answer(true);
    store.editName("Officina nuova");
    await store.finish();
    expect(fake.calls.at(-1)).toBe("renameVisitor:v-officina:Officina nuova");
  });
  it("a failed call becomes the sheet's failure, with the helper's message", async () => {
    const { store, ui } = await setup({ failures: { offer: "Il processo non risponde." } });
    await store.offer();
    expect(ui().sheet!.failure).toEqual({ reason: "error", message: "Il processo non risponde." });
  });
});
