/**
 * A «Voce» tab a workspace saved before calls left the panel (VoiceCallTab.tsx): nothing
 * opens one any more; one that is still there shows a saved call's transcript read-only, or
 * says where calls went and that it can be closed. No call starts or is controlled from it.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { WorkspaceTab } from "@cadrega/contracts";
import { VoiceCallTab } from "./VoiceCallTab";
import { keepCallRecord } from "./callRecords";
import { clientWith, decode, liveCall, savedCall } from "./callFixtures";

const tab = (voice: WorkspaceTab["voice"], owner = "chat-1"): WorkspaceTab => ({ id: "11111111-1111-4111-8111-111111111111", owner, type: "voice", title: "Voce", voice }) as WorkspaceTab;
const draw = (client: ReturnType<typeof clientWith>, voice: WorkspaceTab["voice"]) => decode(renderToStaticMarkup(createElement(VoiceCallTab, { client, tab: tab(voice), onClose() {} })));

describe("an old «Voce» tab", () => {
  it("a saved call: its title and length, and its transcript as bubbles", () => {
    const client = clientWith({});
    keepCallRecord(client, savedCall({ title: "Saluti del mattino" }));
    const html = draw(client, { mode: "transcript", callId: "call-0" });
    expect(html).toContain('data-voice-tab="transcript"');
    expect(html).toContain("Saluti del mattino");
    expect(html).toContain("· 00:18");
    expect([...html.matchAll(/class="vc-bubble" data-role="(\w+)"/g)].map((m) => m[1])).toEqual(["assistant", "user", "assistant"]);
    expect(html).toContain('aria-label="Chiudi scheda"');
  });
  it("a live tab, or a call not read: where calls went, and nothing to start or control", () => {
    const live = draw(clientWith({ phase: "live", conversationId: "chat-1", call: liveCall() }), { mode: "live" });
    expect(live).toContain('data-voice-tab="empty"');
    expect(live).toContain("Le chiamate ora vivono nella pillola");
    for (const gone of ["Avvia chiamata", "Riaggancia", "Richiama", "Stacca pillola", "vct-start", "vct-bar", "Videochiamata"]) expect(live).not.toContain(gone);
    expect(draw(clientWith({}), { mode: "transcript", callId: "nope" })).toContain("Carico trascrizione…");
  });
});
