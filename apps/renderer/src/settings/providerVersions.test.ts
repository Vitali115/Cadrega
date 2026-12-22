import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Client } from "@cadrega/client";
import type { ProviderVersions as Versions } from "@cadrega/contracts";
import { EMPTY, OUTDATED, PACKAGED, version, versions } from "../test/onboardingFixtures";

vi.hoisted(() => {
  const media = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  (globalThis as any).matchMedia = media;
  (globalThis as any).window = { matchMedia: media, addEventListener() {}, removeEventListener() {} };
  (globalThis as any).localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  (globalThis as any).sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  (globalThis as any).location = { search: "", hash: "" };
});
vi.mock("@numeric-text/react", () => ({ default: () => null }));

const { ProviderVersions } = await import("./ProviderVersions");
const { cliCommand, cliPresent, cliUsable, isBinaryProvider, methodLabel, newerCopy, providerSetup, sourceLabel } = await import("./cliParts");
const { providerUpdates } = await import("../notch/updates");
const { modelStore } = await import("../models");

function panel(known: Versions | null, before?: (client: Client) => void) {
  const client = new Client({ request: async () => null, subscribe: () => () => {} } as never);
  if (known) providerUpdates(client).versions.set(known);
  before?.(client);
  return renderToStaticMarkup(createElement(ProviderVersions, { client }));
}
const row = (html: string, id: string) => html.match(new RegExp(`<div class="pvx-vrow" data-cli-row="${id}"[\\s\\S]*?(?=<div class="pvx-vrow" data-cli-row=|<div class="pvx-title"|<p class="pvx-note"|$)`))?.[0] ?? "";
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("what a provider's command says of itself", () => {
  const codex = OUTDATED.versions[0]!;
  it("names how the copy in use was installed", () => {
    expect(methodLabel(codex)).toBe("brew");
    expect(methodLabel(version("claude", "Claude Code", { via: "cadrega" }))).toBe("integrato in Cadrega");
    expect(methodLabel(version("grok", "Grok", { via: "self", installMethod: "self" }))).toBe("si aggiorna da sé");
    expect(methodLabel(version("codex", "Codex", { installMethod: "app" }))).toBe("app");
    expect(methodLabel(version("codex", "Codex", { installMethod: "standalone" }))).toBe("standalone");
    // A path given by hand wins over whatever it was installed with.
    expect(methodLabel(version("codex", "Codex", { installMethod: "npm", binaryPath: "/x/codex", customBinaryPath: "/x/codex" }))).toBe("manuale");
    // Nothing known: no tag, never «unknown».
    expect(methodLabel(version("codex", "Codex", { installMethod: "unknown" }))).toBeNull();
  });

  it("names where another copy was found, and falls back to the PATH", () => {
    expect(sourceLabel("homebrew")).toBe("Homebrew");
    expect(sourceLabel("codex-app")).toBe("Codex.app");
    expect(sourceLabel("npm")).toBe("npm globale");
    expect(sourceLabel("local-bin")).toBe("~/.local/bin");
    expect(sourceLabel("something-new")).toBe("nel PATH");
  });

  it("knows the copy worth switching to, the command to copy, and which commands can be pointed elsewhere", () => {
    expect(newerCopy(codex)?.path).toBe("/Applications/Codex.app/Contents/Resources/codex");
    // A copy with no version to read is not offered as «newer».
    expect(newerCopy({ ...codex, alternateBinaries: [{ path: "/x", version: null, source: "path", newer: true }] })).toBeUndefined();
    expect(cliCommand(codex)).toBe("brew upgrade codex");
    expect(cliCommand(EMPTY.versions[0]!)).toBe("brew install codex");
    expect(cliCommand(version("claude", "Claude Code", { installed: "2.4.1" }))).toBeNull();
    // Present with no version to read is still present.
    expect(cliPresent(version("codex", "Codex", { binaryPath: "/usr/local/bin/codex" }))).toBe(true);
    expect(cliPresent(version("codex", "Codex"))).toBe(false);
    // What runs a provider is there when the core says so, whatever was read of its command: a packaged
    // Cadrega has no Claude runtime until it is installed, and one installed on demand may have no path.
    expect(cliUsable(version("claude", "Claude Code", { installed: "2.4.1", via: "cadrega", runtimeAvailable: false }))).toBe(false);
    expect(cliUsable(version("claude", "Claude Code", { runtimeAvailable: true }))).toBe(true);
    expect(cliUsable(version("codex", "Codex", { binaryPath: "/usr/local/bin/codex" }))).toBe(true);
    // Not there: the command that installs it is the one to copy.
    expect(cliCommand(PACKAGED.versions[1]!)).toBe("npm install -g @anthropic-ai/claude-agent-sdk");
    expect((["codex", "claude", "grok", "meta", "antigravity", "opencode"] as const).filter(isBinaryProvider)).toEqual(["codex", "grok", "meta", "opencode"]);
  });
});

describe("Settings › Provider › Versioni", () => {
  const html = panel(OUTDATED);

  it("keeps what is installed and what is not in two cards, each command one line", () => {
    expect(html).toContain('<div class="pvx-versions" data-setting="provider-versions">');
    const installed = html.slice(html.indexOf('data-cli-list="installed"'), html.indexOf('data-cli-list="missing"'));
    const missing = html.slice(html.indexOf('data-cli-list="missing"'));
    expect([...installed.matchAll(/data-cli-row="([a-z]+)"/g)].map((m) => m[1])).toEqual(["codex", "claude", "opencode"]);
    expect([...missing.matchAll(/data-cli-row="([a-z]+)"/g)].map((m) => m[1])).toEqual(["antigravity", "grok", "meta"]);
    expect([...html.matchAll(/<h2>([^<]+)<\/h2>/g)].map((m) => m[1])).toEqual(["CLI installate", "Non installate"]);
    // What is waiting, counted beside the heading.
    expect(html).toContain('<span class="pvx-hint" data-cli-pending="1">1 aggiornamento</span>');
    // Each by its one name, its badge in relief: never «Claude Code» or «Antigravity».
    expect([...html.matchAll(/class="pvx-vrow-copy"><b>([^<]+)</g)].map((m) => m[1])).toEqual(["Codex", "Claude", "OpenCode", "Gemini", "Grok", "Muse"]);
    expect([...html.matchAll(/<img class="provider-relief" data-relief="([a-z]+)" src="[^"]*\/([a-z]+)\.png" width="31" height="31"/g)].map((m) => [m[1], m[2]])).toEqual([["codex", "codex"], ["claude", "claude"], ["opencode", "opencode"], ["antigravity", "gemini"], ["grok", "grok"], ["meta", "muse"]]);
    expect(html).toContain("La versione della CLI vale per tutti gli account dello stesso provider.");
    // «Cerca aggiornamenti» is the tab's own action, in the tabs' bar (ProviderSettings.tsx): not drawn twice here.
    expect(html).not.toContain('data-cli-act="check"');
  });

  it("updates Codex in one press, with where it runs from and its copies one fold away", () => {
    const codex = row(html, "codex");
    expect(codex).toContain('data-state="old"');
    // One line: its name over the version in use, then what is waiting.
    expect(text(codex.slice(0, codex.indexOf('class="pvx-vrow-tools"')))).toContain("Codex v0.158.0 v0.178.0 disponibile");
    expect(codex).toMatch(/<button type="button" class="pvx-act" title="0\.158\.0 → 0\.178\.0" aria-label="Aggiorna Codex" data-cli-act="update"><span>Aggiorna<\/span>/);
    expect(codex).toMatch(/class="pvx-vrow-more" aria-expanded="false" aria-label="Binari e comando di Codex"/);
    // The fold, closed and out of the tab order until «›»: where it runs from and how it was installed…
    const fold = codex.slice(codex.indexOf('data-cli-details="codex"'));
    expect(codex).toMatch(/<div class="cli-fold pvx-fold" inert=""><div><div class="pvx-vmore" data-cli-details="codex">/);
    expect(fold).toContain('<span class="cli-mono cli-row-path">/opt/homebrew/bin/codex</span><span class="st-tag">brew</span>');
    // …the copy in use, the newer one, a path by hand, the Terminal's command.
    expect(fold).toMatch(/aria-checked="true" data-cli-bin="active"[\s\S]*?in uso/);
    expect(fold).toMatch(/aria-checked="false" data-cli-bin="\/Applications\/Codex.app\/Contents\/Resources\/codex"[\s\S]*?più recente/);
    expect(fold).toContain("Percorso manuale, es. ~/bin/codex");
    expect(fold).toMatch(/Dal Terminale<\/span><span class="cli-cmd"><code>brew upgrade codex<\/code>/);
    expect(fold).toContain('data-cli-copy="brew upgrade codex"');
    expect(fold).toContain('aria-label="Copia comando: brew upgrade codex"');
    // Nothing set by hand: nothing to give back.
    expect(codex).not.toContain("data-cli-reset");
  });

  it("gives a path set by hand back to Cadrega, and leaves Cadrega's own command alone", () => {
    const opencode = row(html, "opencode");
    expect(opencode).toContain('data-state="ready"');
    expect(text(opencode.slice(0, opencode.indexOf('class="pvx-vrow-tools"')))).toContain("OpenCode v1.4.23 Aggiornata");
    // Up to date: a check where the button would be.
    expect(opencode).toMatch(/class="pvx-vrow-tools"><svg data-icon="check" class="icon pvx-ok"/);
    expect(opencode).toContain('<span class="st-tag">manuale</span>');
    expect(opencode).toMatch(/data-cli-reset="opencode"[^>]*>Ripristina automatico/);
    const claude = row(html, "claude");
    expect(text(claude.slice(0, claude.indexOf('class="pvx-vrow-tools"')))).toContain("Claude v2.4.1 Aggiornata");
    expect(claude).toContain('<span class="st-tag">integrato in Cadrega</span>');
    // Claude's runtime is Cadrega's: no copy to choose, no command to run, nothing to press but «›».
    expect(claude).not.toContain("data-cli-bin");
    expect(claude).not.toContain("data-cli-copy");
    expect([...claude.matchAll(/data-cli-act="([a-z-]+)"/g)].map((m) => m[1])).toEqual(["expand"]);
  });

  it("installs in one press what the core can, and gives the command for what it cannot", () => {
    const gemini = row(html, "antigravity");
    expect(gemini).toContain('data-state="missing"');
    expect(text(gemini.slice(0, gemini.indexOf('class="pvx-vrow-tools"')))).toContain("Gemini Non installata");
    expect(gemini).toMatch(/aria-label="Installa Gemini" data-cli-act="install"><span>Installa<\/span>/);
    expect(gemini).not.toContain("data-cli-copy");
    const grok = row(html, "grok");
    expect(grok).toMatch(/data-cli-act="install"/);
    expect(grok).toContain('data-cli-copy="curl -fsSL https://x.ai/cli/install.sh | bash"');
    // Muse only by hand: «Configura» opens its command.
    const muse = row(html, "meta");
    expect(muse).not.toContain('data-cli-act="install"');
    expect(text(muse.slice(0, muse.indexOf('class="pvx-vrow-tools"')))).toContain("Muse Dal Terminale");
    expect(muse).toMatch(/aria-expanded="false" aria-label="Configura Muse" data-cli-act="configure"><span>Configura<\/span>/);
    expect(muse).toContain('data-cli-copy="curl -fsSL https://meta.ai/muse/install.sh | bash"');
    // A command that is not there has no tag for how it was installed, and no path.
    expect(muse).not.toContain("st-tag");
    expect(muse).not.toContain("cli-row-path");
  });

  it("never says Claude is built in where its runtime is not inside the app", () => {
    const packaged = panel(PACKAGED);
    const missing = packaged.slice(packaged.indexOf('data-cli-list="missing"'));
    // It is among what is not installed, with the press that installs it and the command to copy.
    expect([...missing.matchAll(/data-cli-row="([a-z]+)"/g)].map((m) => m[1])).toContain("claude");
    const claude = row(packaged, "claude");
    expect(claude).toContain('data-state="missing"');
    expect(claude).not.toContain("integrato in Cadrega");
    expect(text(claude.slice(0, claude.indexOf('class="pvx-vrow-tools"')))).toContain("Claude Non installata");
    expect(claude).toMatch(/data-cli-act="install"><span>Installa<\/span>/);
    expect(claude).toContain('data-cli-copy="npm install -g @anthropic-ai/claude-agent-sdk"');
  });

  it("offers «Aggiorna tutte» in the heading once more than one command is behind, and counts what it can do", () => {
    // One behind: its own «Aggiorna» is the press, and the heading only counts it.
    expect(html).not.toContain("update-all");
    const two = panel(versions([OUTDATED.versions[0]!, version("opencode", "OpenCode", { installed: "1.4.0", latest: "1.4.23", newer: true, canUpdate: true, binaryPath: "/usr/local/bin/opencode" }), version("grok", "Grok", { installed: "0.9.1", latest: "0.9.6", newer: true, via: "self", binaryPath: "/x/grok" })]));
    // Grok updates itself: it is behind, but not something the press can do.
    expect(two).toMatch(/<div class="pvx-title"><h2>CLI installate<\/h2><button type="button" class="pvx-act" data-cli-act="update-all">[\s\S]*?Aggiorna tutte \(2\)/);
    // Nothing behind, or nothing the press can do: no button.
    const current = panel(versions(OUTDATED.versions.map((v) => ({ ...v, newer: false }))));
    expect(current).not.toContain("update-all");
    expect(current).toContain('<span class="pvx-hint" data-cli-pending="0">Tutto aggiornato</span>');
    const selfOnly = panel(versions([version("grok", "Grok", { installed: "0.9.1", latest: "0.9.6", newer: true, via: "self", binaryPath: "/x/grok" }), version("meta", "Muse", { installed: "1.0.0", latest: "1.2.0", newer: true, via: "self", binaryPath: "/x/muse" })]));
    expect(selfOnly).not.toContain("update-all");
    expect(selfOnly).toContain('data-cli-pending="2">2 aggiornamenti</span>');
    // Why nobody here can press it is said behind «›».
    expect(row(selfOnly, "grok")).toContain("Grok si aggiornerà al prossimo avvio.");
  });

  it("updates every command that can be, one after the other, each row busy from the press", async () => {
    const answer = versions([{ ...OUTDATED.versions[0]!, newer: false, installed: "0.178.0" }]);
    const calls: Record<string, unknown>[] = [];
    let held: (() => void) | undefined;
    const client = new Client({
      request: async (command: Record<string, unknown>) => {
        calls.push(command);
        if (command.method === "models.list") return { models: [], errors: {} };
        if (command.method === "provider.cli.update" && command.provider === "codex") await new Promise<void>((done) => (held = done));
        return String(command.method).startsWith("provider.") ? answer : null;
      },
      subscribe: () => () => {},
    } as never);
    const setup = providerSetup(client);
    const all = setup.updateAll(["codex", "opencode"]);
    // Both rows say they are working at once, though only the first has been asked of the core.
    expect(setup.state.get().doing).toMatchObject({ codex: "update", opencode: "update" });
    await vi.waitFor(() => expect(held).toBeDefined());
    expect(calls.filter((c) => c.method === "provider.cli.update")).toEqual([{ method: "provider.cli.update", provider: "codex", action: "update" }]);
    held!();
    await all;
    expect(calls.filter((c) => c.method === "provider.cli.update")).toEqual([
      { method: "provider.cli.update", provider: "codex", action: "update" },
      { method: "provider.cli.update", provider: "opencode", action: "update" },
    ]);
    expect(setup.state.get().doing).toMatchObject({ codex: undefined, opencode: undefined });
    // «Aggiornato» is said on each row for a moment.
    expect(setup.state.get().done.codex).toEqual({ added: 0 });
  });

  it("shows an update under way, a failure, and a check in progress as what they are", () => {
    const codex = OUTDATED.versions[0]!;
    const busy = row(panel(versions([{ ...codex, updating: true, updatePhase: "updating" }])), "codex");
    expect(busy).toContain('data-state="updating"');
    expect(busy).toContain("cli-spin");
    expect(busy).toContain("cli-prog");
    expect(text(busy)).toContain("Aggiorno…");
    // Nothing to press twice while it runs.
    expect(busy).not.toContain('data-cli-act="update"');
    // The core's own phase is the word, with its short detail.
    const phase = (updatePhase: NonNullable<typeof codex.updatePhase>, more: object = {}) => text(row(panel(versions([{ ...codex, updating: true, updatePhase, ...more }])), "codex"));
    expect(phase("checking")).toContain("Controllo…");
    expect(phase("downloading", { updateDetail: "12 MB di 48" })).toContain("Scarico… 12 MB di 48");
    expect(phase("installing")).toContain("Installo…");
    expect(phase("verifying")).toContain("Verifico…");
    expect(phase("refreshing")).toContain("Aggiorno modelli…");
    // Busy from the press, before the core has told anything: the row alone, never the page.
    const pressed = panel(OUTDATED, (client) => {
      const setup = providerSetup(client);
      setup.state.set({ ...setup.state.get(), doing: { codex: "update" } });
    });
    expect(row(pressed, "codex")).toContain('data-state="updating"');
    expect(row(pressed, "codex")).toContain("cli-prog");
    expect(row(pressed, "grok")).toMatch(/data-cli-act="install"/);
    // Done: said on the row for a moment, with what it brought.
    const done = panel(versions([{ ...codex, newer: false, installed: "0.178.0" }]), (client) => {
      const setup = providerSetup(client);
      setup.state.set({ ...setup.state.get(), done: { codex: { added: 2 } } });
    });
    expect(row(done, "codex")).toContain('<span class="st-tag is-ok">Aggiornato</span><span class="st-tag is-ok">+2 modelli</span>');

    // A failure stays on its row: the reason, the command that does it by hand, another try. No banner over the page.
    const failedPanel = panel(versions([{ ...codex, updatePhase: "error", updateError: "brew: permesso negato" }]));
    const failed = row(failedPanel, "codex");
    expect(failed).toMatch(/class="cli-fold is-open pvx-fold"><div><div class="ob-failed" role="alert"><p class="cli-error">Aggiornamento non riuscito\. brew: permesso negato<\/p>/);
    expect(failed).toContain('data-line-act="retry"');
    expect(failedPanel).not.toContain("st-alert");
    // It can be tried again from its button too, and the command is still there to copy.
    expect(failed).toMatch(/data-cli-act="update"/);
    expect(failed).toContain('data-cli-copy="brew upgrade codex"');

    const checking = panel({ ...OUTDATED, checking: true });
    expect(checking).toContain("Controllo in corso…");
    expect(text(row(checking, "codex"))).toContain("Controllo…");
    expect(row(checking, "codex")).not.toContain('data-cli-act="update"');
  });

  it("holds before the core has answered, and with nothing installed", () => {
    expect(panel(null)).toContain("Versioni non disponibili");
    const none = panel(versions([version("grok", "Grok", { via: "self" })]));
    expect(none).toContain("Nessuna CLI installata");
    expect(none).toContain('data-cli-list="missing"');
    // Nothing to press and no command known: said behind «›», honestly.
    expect(row(none, "grok")).toContain("Cadrega lo riconosce appena c’è");
  });
});

describe("the versions' store", () => {
  function recorded(answer: Versions) {
    const calls: Record<string, unknown>[] = [];
    const client = new Client({
      request: async (command: Record<string, unknown>) => {
        calls.push(command);
        if (command.method === "models.list") return { models: [], errors: {} };
        return String(command.method).startsWith("provider.") ? answer : null;
      },
      subscribe: () => () => {},
    } as never);
    return { client, calls, store: providerUpdates(client) };
  }

  it("asks now only when the person asked", async () => {
    const { calls, store } = recorded(OUTDATED);
    await store.check();
    await store.check(true);
    expect(calls).toEqual([
      { method: "provider.versions", check: true },
      { method: "provider.versions", check: true, force: true },
    ]);
    expect(store.versions.get()).toBe(OUTDATED);
  });

  it("updates, installs and points a command elsewhere, then reads the models again", async () => {
    const after = versions([version("codex", "Codex", { installed: "0.178.0", latest: "0.178.0" })]);
    const { client, calls, store } = recorded(after);
    const load = vi.spyOn(modelStore(client), "load");
    expect(await store.updateCli("codex")).toBe(after);
    expect(calls).toContainEqual({ method: "provider.cli.update", provider: "codex", action: "update" });
    expect(store.versions.get()).toBe(after);
    await store.updateCli("grok", "install");
    expect(calls).toContainEqual({ method: "provider.cli.update", provider: "grok", action: "install" });
    await store.setBinary("codex", "/Applications/Codex.app/Contents/Resources/codex");
    await store.setBinary("codex", null);
    expect(calls).toContainEqual({ method: "provider.cli.binary.set", provider: "codex", path: "/Applications/Codex.app/Contents/Resources/codex" });
    expect(calls).toContainEqual({ method: "provider.cli.binary.set", provider: "codex", path: null });
    // Each change of a command reads the catalog again, forced: its models may have changed.
    expect(load.mock.calls).toEqual([[true], [true], [true], [true]]);
  });

  it("keeps the versions it had when the core refuses, and says why", async () => {
    const client = new Client({
      request: async (command: Record<string, unknown>) => {
        if (command.method === "provider.cli.binary.set") throw Error("Non è un eseguibile: /tmp/x");
        return OUTDATED;
      },
      subscribe: () => () => {},
    } as never);
    const store = providerUpdates(client);
    await store.check();
    await expect(store.setBinary("codex", "/tmp/x")).rejects.toThrow("Non è un eseguibile");
    expect(store.versions.get()).toBe(OUTDATED);
  });

  it("retryInstall rechecks first and skips updateCli when the CLI was already installed from Terminal", async () => {
    const installedClaude = versions([
      version("claude", "Claude Code", { via: "cli", runtimeAvailable: true, installed: "0.3.354", latest: "0.3.354", binaryPath: "/npm/claude-agent-sdk" }),
    ]);
    const calls: Record<string, unknown>[] = [];
    const client = new Client({
      request: async (command: Record<string, unknown>) => {
        calls.push(command);
        if (command.method === "provider.versions") return installedClaude;
        if (command.method === "models.list") return { models: [], errors: {} };
        if (command.method === "accounts.list") return [];
        return null;
      },
      subscribe: () => () => {},
    } as never);
    const setup = providerSetup(client);
    await setup.retryInstall("claude", "claude", false);
    expect(calls.some((c) => c.method === "provider.versions" && c.force === true)).toBe(true);
    expect(calls.some((c) => c.method === "provider.cli.update")).toBe(false);

    // When still missing after recheck, retryInstall proceeds with provider.cli.update install.
    const missingClaude = versions([
      version("claude", "Claude Code", { via: "cli", runtimeAvailable: false, canInstall: true, updatePhase: "error", updateError: "CLI update failed" }),
    ]);
    const retryCalls: Record<string, unknown>[] = [];
    const retryClient = new Client({
      request: async (command: Record<string, unknown>) => {
        retryCalls.push(command);
        if (command.method === "provider.versions") return missingClaude;
        if (command.method === "provider.cli.update") return installedClaude;
        if (command.method === "models.list") return { models: [], errors: {} };
        return null;
      },
      subscribe: () => () => {},
    } as never);
    await providerSetup(retryClient).retryInstall("claude", "claude", false);
    expect(retryCalls).toContainEqual({ method: "provider.cli.update", provider: "claude", action: "install" });
  });
});
