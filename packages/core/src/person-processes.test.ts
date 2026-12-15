// Sol's fifth reading (c2d7acd1), as written (imports adjusted to this folder): the person's
// processes and Cadrega's own calls on their behalf take the person's environment through the one
// door (packages/shared/src/person-environment.ts `personEnv`); a check is offline by its own rule.
import { chmodSync, mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { checkoutTop } from "./checkouts";
import { listBranches } from "./git-branch";
import { ProviderVersionService } from "./provider-versions";
import { githubStatus } from "./github-status";
import { processRunner } from "./pull-requests/github";
import { runnable } from "./wallet/stdio";
import { claudeEnvironment } from "../../providers/src/claude-instance";
import { codexEnvironment } from "../../providers/src/codex-instance";
import { holdPersonEnvironment } from "../../shared/src/person-environment";
import { nodeRuntimeEnv } from "../../shared/src/processes";

const root = mkdtempSync(join(tmpdir(), "cadrega-person-fifth-"));
const personalBin = join(root, "my-bin");
const walletBin = join(root, "wallet-bin");
const systemBin = join(root, "empty-system-path");
const personal = {
  PATH: personalBin,
  HOME: root,
  LANG: "it_IT.UTF-8",
  HTTPS_PROXY: "http://127.0.0.1:1",
  SSL_CERT_FILE: join(root, "test-ca.pem"),
  GH_CONFIG_DIR: join(root, "gh-config"),
};
beforeAll(() => {
  for (const dir of [personalBin, walletBin, systemBin]) mkdirSync(dir);
  const git = join(personalBin, "git");
  writeFileSync(git, '#!/bin/sh\ncase "$3" in\nbranch|for-each-ref) printf "fixture-branch\\n" ;;\nrev-parse) printf "%s\\n" "$2" ;;\nesac\n');
  chmodSync(git, 0o755);
  for (const file of [join(walletBin, "node"), join(personalBin, "node"), join(personalBin, "gh")]) {
    writeFileSync(file, "#!/bin/sh\nexit 0\n");
    chmodSync(file, 0o755);
  }
  vi.stubEnv("HOME", root);
  vi.stubEnv("PATH", systemBin);
  for (const key of ["LANG", "HTTPS_PROXY", "SSL_CERT_FILE", "GH_CONFIG_DIR"]) vi.stubEnv(key, undefined);
  holdPersonEnvironment(personal);
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("the daily launcher's login environment", () => {
  it("finds the login Git for branch switching and listing", async () => {
    expect(await listBranches(root)).toEqual({ current: "fixture-branch", branches: ["fixture-branch"] });
  });
  it("finds the login Git for checkout discovery", async () => {
    expect(await checkoutTop({ cwd: root } as Parameters<typeof checkoutTop>[0])).toBe(root);
  });
  it("finds the same login Git for resolving pull requests", async () => {
    expect(await processRunner().git(root, ["branch", "--show-current"])).toEqual({ ok: true, stdout: "fixture-branch\n" });
  });
  it("gives the GitHub status command the person's search path, config, proxy and CA", async () => {
    const checks = vi.fn(async (_file: string, _args: string[], env: NodeJS.ProcessEnv) => ({
      code: 0, missing: !env.PATH?.split(":").includes(personalBin),
    }));
    expect(await githubStatus(checks)).toBe("ready");
    expect(checks.mock.calls[0]?.[2]).toMatchObject({ GH_CONFIG_DIR: personal.GH_CONFIG_DIR, HTTPS_PROXY: personal.HTTPS_PROXY, SSL_CERT_FILE: personal.SSL_CERT_FILE });
  });
  it("preserves PATH, locale, proxy and CA for Codex and Claude commands", () => {
    expect(codexEnvironment()).toMatchObject(personal);
    expect(claudeEnvironment()).toMatchObject(personal);
  });
  it("finds node in the person's PATH for Wallet stdio", () => {
    expect(runnable("node", {})).toEqual({ command: "node", env: { PATH: personalBin } });
  });
  it("chooses a Node executable using the same connector PATH it passes to spawn", () => {
    expect(runnable("node", { PATH: systemBin })).toEqual({
      command: process.execPath, env: { PATH: systemBin, ...nodeRuntimeEnv() },
    });
  });
});

it("keeps a direct bundled check offline even without LaunchServices' demo mark", async () => {
  const shell = readFileSync(join(__dirname, "../../../apps/shell/src/core.rs"), "utf8");
  const policy = shell.match(/\/\/ A check asks no provider anything[^\n]*\n\s*if crate::installation::layout\(\)\.check \{([^{}]+)\}/)?.[1];
  expect(policy).toBeDefined();
  const childEnv = Object.fromEntries(
    Array.from(policy!.matchAll(/\.env\("([A-Z_]+)", "([^"]+)"\)/g), ([, key, value]) => [key, value]),
  );
  // Mirror the core's documented offline check, which is independent of usage and PR toggles.
  const offline = childEnv.CADREGA_DEMO === "1" || childEnv.CADREGA_PROVIDER_VERSIONS === "0";
  const fakeFetch = vi.fn(async () => new Response("1.2.3"));
  const service = new ProviderVersionService({
    dataDir: root, offline, fetch: fakeFetch as unknown as typeof fetch, sources: [{
      provider: "codex", label: "Fixture", via: "cli",
      installed: async () => null,
      latest: { url: "https://example.invalid/fixture", read: (body) => body },
    }],
  });
  try {
    await service.check();
    expect(fakeFetch).not.toHaveBeenCalled();
  } finally {
    service.close();
    await service.settled();
  }
});
