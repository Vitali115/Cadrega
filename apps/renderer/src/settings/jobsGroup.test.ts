import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { ComputerSettingsPanel, JOBS_OPTIONS, JOBS_SAY, jobsOn } from "./ComputerSettings";
import { computersFake } from "./computersFake";
import { createComputersStore } from "./computersStore";

/**
 * Delivery 4 (A4), Settings › Computer «Lavori da altri Computer» on this Mac's own page:
 * two states only («Disattivato» initial, «Avvia automaticamente dai miei Computer abbinati»)
 * backed by the existing boolean `jobsFromOthers` / `setJobsFromOthers`, with ONE true line
 * under the control and VoiceOver `aria-describedby`; in a window on another Computer, a
 * read-only notice and no control.
 */
const NOW = new Date(2026, 10, 28, 12, 0).getTime();
const decode = (s: string) => s.replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
const original = (globalThis as { window?: unknown }).window;
afterEach(() => {
  (globalThis as { window?: unknown }).window = original;
});

function withJobs(served = true) {
  const fake = computersFake({ now: NOW });
  let on = false;
  const calls: boolean[] = [];
  const view = fake.view.bind(fake);
  fake.view = async () => ({ ...(await view()), jobsFromOthers: on });
  if (served)
    fake.setJobsFromOthers = async (next: boolean) => {
      calls.push(next);
      on = next;
    };
  else delete fake.setJobsFromOthers;
  return { store: createComputersStore(fake), calls };
}
const page = (store: ReturnType<typeof createComputersStore>) =>
  decode(renderToStaticMarkup(createElement(ComputerSettingsPanel, { store, now: NOW })));

const EXPECTED_DESCRIPTION =
  "Un lavoro affidato dai tuoi altri Computer lavora su questo Mac come una sua chat: con i suoi account, le sue impostazioni e le sue regole, nei progetti che questo Mac offre, e con i permessi della chat che lo affida. La sua risposta torna al Computer che ha chiesto, con le chiavi mascherate.";

describe("«Lavori da altri Computer» (A4 two-state control on boolean jobsFromOthers)", () => {
  it("renders ONLY the two exact states (off initial, auto) with the exact one-line description and VoiceOver aria-describedby", async () => {
    const { store, calls } = withJobs();
    await store.load();
    const html = page(store);

    expect(JOBS_OPTIONS.map((o) => o.label)).toEqual([
      "Disattivato",
      "Avvia automaticamente dai miei Computer abbinati",
    ]);
    expect(html).toContain(JOBS_SAY.title);
    expect(html).toContain(EXPECTED_DESCRIPTION);
    expect(html).not.toContain("Chiedimi prima di avviare ogni lavoro");
    expect(html).not.toContain("modalità «Chiedi»");
    expect(html).not.toContain("Può leggere i file di questo Mac");

    expect(html).toContain('role="radiogroup"');
    expect(html).toContain('aria-describedby="computer-jobs-description"');
    expect(html).toContain('id="computer-jobs-description"');

    // Initial state is false («Disattivato»)
    expect(store.state.get().view?.jobsFromOthers).toBe(false);
    const offBtn = html.match(/<button\b[^>]*data-jobs-option="off"[^>]*>/)?.[0] ?? "";
    const autoBtn = html.match(/<button\b[^>]*data-jobs-option="auto"[^>]*>/)?.[0] ?? "";
    expect(offBtn).toContain('role="radio"');
    expect(offBtn).toContain('aria-checked="true"');
    expect(offBtn).toContain('aria-describedby="computer-jobs-description"');
    expect(autoBtn).toContain('role="radio"');
    expect(autoBtn).toContain('aria-checked="false"');
    expect(autoBtn).toContain('aria-describedby="computer-jobs-description"');

    // Toggling via boolean setJobsFromOthers updates the view
    await store.setJobsFromOthers(true);
    expect(calls).toEqual([true]);
    expect(store.state.get().view?.jobsFromOthers).toBe(true);
    const htmlOn = page(store);
    expect(htmlOn.match(/<button\b[^>]*data-jobs-option="auto"[^>]*>/)?.[0]).toContain('aria-checked="true"');
    expect(htmlOn.match(/<button\b[^>]*data-jobs-option="off"[^>]*>/)?.[0]).toContain('aria-checked="false"');

    await store.setJobsFromOthers(false);
    expect(calls).toEqual([true, false]);
    expect(store.state.get().view?.jobsFromOthers).toBe(false);
  });

  it("a helper that does not keep it: the control is disabled and explains why", async () => {
    const { store } = withJobs(false);
    await store.load();
    const html = page(store);
    expect(html).toContain(JOBS_SAY.older);
    for (const id of ["off", "auto"]) {
      const btn = html.match(new RegExp(`<button\\b[^>]*data-jobs-option="${id}"[^>]*>`))?.[0] ?? "";
      expect(btn).toMatch(/\bdisabled(?:=""|\s|>)/);
    }
  });

  it("in a window on another Computer: a notice of where it is turned on, no control", () => {
    (globalThis as { window?: unknown }).window = { cadregaDesktop: { computer: "Mac mini" } };
    const html = decode(renderToStaticMarkup(createElement(ComputerSettingsPanel, { bridge: null, now: NOW })));
    expect(html).toContain(jobsOn("Mac mini"));
    expect(html).not.toContain('role="radiogroup"');
    expect(html).not.toContain("Avvia automaticamente dai miei Computer abbinati");
  });
});
