import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { askActivity, askFromApproval } from "./kinds/ask";
import { pushDone } from "./kinds/done";
import { updateActivity, type UpdateData } from "./kinds/update";
import { IslandQueue } from "./queue";
import { PRIORITY, type ActivityContext, type ActivityInput, type IslandMode } from "./types";

function draw<D>(input: ActivityInput<D>, mode: IslandMode, part: "leading" | "trailing" | "minimal" | "expanded" = "expanded") {
  const activity = { ...input, createdAt: 0, updatedAt: 0, expiresAt: null, alertedAt: null, alertSeq: null, seq: 1, seenAt: null };
  const ctx: ActivityContext<D> = { activity, data: input.data, mode, act: () => {}, press: () => {}, dismiss: () => {}, expand: () => {}, collapse: () => {}, reducedMotion: true };
  const render = input.render[part];
  return render ? renderToStaticMarkup(<>{render(ctx)}</>) : "";
}

const chat = { id: "c1", title: "Isola", provider: "Codex" };
const allow = [{ id: "once", label: "Consenti", allow: true, scope: "once" as const }];

describe("the agent needs you", () => {
  it("offers «Consenti» only when the whole request is plainly visible (the pill's rule)", () => {
    const h = { onOpen: vi.fn(), onAllow: vi.fn(), onDeny: vi.fn() };
    const short = askFromApproval({ id: "a1", title: "Vuole eseguire un comando", detail: "pnpm test", options: allow }, chat);
    expect(short.request.fits).toBe(true);
    const html = draw(askActivity(short, h), "expanded");
    expect(html).toContain("Consenti");
    expect(html).toContain("Rifiuta");
    expect(html).toContain("pnpm test");
    expect(html).toContain("data-arming");

    const long = askFromApproval({ id: "a2", title: "Comando", detail: "x".repeat(241), options: allow }, chat);
    expect(long.request.whole).toBe(false);
    const longHtml = draw(askActivity(long, h), "expanded");
    expect(longHtml).not.toContain("Consenti");
    expect(longHtml).toContain("Apri");
    expect(longHtml).toContain("Lunga");

    const hidden = askFromApproval({ id: "a3", title: "Comando", detail: "rm -rf ./build‮", options: allow }, chat);
    expect(hidden.request.whole).toBe(true);
    expect(hidden.request.fits).toBe(false);
    expect(draw(askActivity(hidden, h), "expanded")).not.toContain("Consenti");
  });

  it("a question is only opened, and it says so", () => {
    const q = askFromApproval({ id: "q1", title: "Domanda", detail: "Quale ramo?", questions: [{ id: "x", question: "Quale ramo?", options: [] }] as never }, chat);
    expect(q.ask).toBe("question");
    const html = draw(askActivity(q, { onOpen: () => {} }), "expanded");
    expect(html).toContain("Apri e rispondi");
    expect(html).not.toContain("Consenti");
  });

  it("blocks, stays until answered, cannot be dismissed, peeks for six seconds, and is keyed by its approval", () => {
    const a = askActivity(askFromApproval({ id: "a1", title: "t", detail: "ls" }, chat), { onOpen: () => {} });
    expect(a.id).toBe("ask:a1");
    expect(a.priority).toBe(PRIORITY.blocking);
    expect(a.persistent).toBe(true);
    expect(a.dismissible).toBe(false);
    expect(a.alert).toEqual({ ms: 6000, mode: "peek" });
    expect(draw(a, "compact", "trailing")).toContain("Apri");
  });
});

describe("confirmations", () => {
  it("peek, go soon, and count the same words", () => {
    const q = new IslandQueue();
    pushDone(q, { text: "Copiato", icon: "copy" });
    const second = pushDone(q, { text: "Copiato", icon: "copy" });
    expect((second.data as { count: number }).count).toBe(2);
    expect(second.priority).toBe(PRIORITY.quiet);
    expect(second.ttlMs).toBeLessThan(3000);
    expect(second.alert).toMatchObject({ mode: "peek" });
    expect(q.snapshot().activities).toHaveLength(1);
  });
});

describe("provider updates", () => {
  const d = (patch: Partial<UpdateData> = {}): UpdateData => ({ phase: "available", providerId: "codex", provider: "Codex", installed: "0.169.1", latest: "0.170.0", via: "cli", ...patch });

  it("offer «Aggiorna» only when the host can run it", () => {
    expect(updateActivity(d()).actions!.map((a) => a.id)).not.toContain("update");
    expect(updateActivity(d(), { onUpdate: () => {} }).actions!.map((a) => a.id)).toContain("update");
    // Claude Code comes inside Cadrega: never «Aggiorna».
    expect(updateActivity(d({ via: "cadrega" }), { onUpdate: () => {} }).actions!.map((a) => a.id)).not.toContain("update");
  });

  it("say the way back once updated, and what stays when it fails", () => {
    const done = updateActivity(d({ phase: "updated" }), { onRollback: () => {} });
    expect(done.actions!.map((a) => a.label)).toContain("Torna alla 0.169.1");
    expect(draw(updateActivity(d({ phase: "failed", error: "Rete assente." })), "expanded")).toContain("Resta la 0.169.1");
    const busy = updateActivity(d({ phase: "updating", progress: 0.4 }));
    expect(busy.persistent).toBe(true);
    expect(busy.dismissible).toBe(false);
    // «Segno»: no badge on the pill's right any more; the share is in the line's own words.
    expect(draw(busy, "compact", "leading")).toContain("aggiorno alla 0.170.0 · 40%");
    expect(draw(busy, "expanded")).toContain('role="progressbar"');
    // A failure among news: its word in red, though the update's own severity is «info».
    expect(draw(updateActivity(d({ phase: "failed" })), "compact", "leading")).toContain('<span class="sg-word" data-tone="danger">Non aggiornato</span>');
  });
});
