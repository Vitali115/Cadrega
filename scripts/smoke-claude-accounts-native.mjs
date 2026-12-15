import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { query } from "@anthropic-ai/claude-agent-sdk";

// No model prompt, browser, personal config directory or credential read.
// Exercise the pinned SDK's native OAuth controls in a disposable profile.
const require = createRequire(import.meta.url);
const sdkPath = require.resolve("@anthropic-ai/claude-agent-sdk");
const sdk = JSON.parse(
  await readFile(join(dirname(sdkPath), "package.json"), "utf8"),
);
const sdkRequire = createRequire(sdkPath);
const pkg = sdkRequire.resolve(
  `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/package.json`,
);
const binary = join(
  dirname(pkg),
  process.platform === "win32" ? "claude.exe" : "claude",
);
const root = await mkdtemp(join(tmpdir(), "cadrega-claude-accounts-native-"));
const controller = new AbortController();
const timer = setTimeout(() => controller.abort(), 20_000);
const env = { ...process.env };
for (const name of Object.keys(env))
  if (
    /^(ANTHROPIC_|CLAUDE_CONFIG_DIR$|CLAUDE_CODE_(?:OAUTH_|USE_|API_KEY|AUTH_|BASE_URL|SESSION_ACCESS_TOKEN))/i.test(
      name,
    )
  )
    delete env[name];
env.CLAUDE_CONFIG_DIR = root;
// As claudeEnvironment: a subscription profile without the host-managed flag,
// which would make the CLI ignore the sign-in it stores.
delete env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST;
env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
const prompt = (async function* () {
  await new Promise((done) =>
    controller.signal.addEventListener("abort", done, { once: true }),
  );
})();
let q;
try {
  const status = await new Promise((accept, reject) => {
    execFile(
      binary,
      ["auth", "status", "--json"],
      { cwd: root, env, timeout: 10_000 },
      (error, stdout) => {
        if (error && error.code !== 1)
          return reject(new Error("Native Claude status failed."));
        try {
          accept(JSON.parse(stdout));
        } catch {
          reject(new Error("Native Claude status returned invalid JSON."));
        }
      },
    );
  });
  assert.equal(status.loggedIn, false);
  assert.equal(status.authMethod, "none");
  assert.equal(status.configDirectory, root);
  q = query({
    prompt,
    options: {
      cwd: root,
      env,
      abortController: controller,
      settingSources: [],
      persistSession: false,
    },
  });
  const init = await q.initializationResult();
  assert.equal(init.account?.email, undefined);
  for (const method of [
    "claudeAuthenticate",
    "claudeOAuthCallback",
    "claudeOAuthWaitForCompletion",
  ])
    assert.equal(
      typeof q[method],
      "function",
      `SDK ${sdk.version} no longer exposes ${method}`,
    );
  const result = await q.claudeAuthenticate(true);
  assert.deepEqual(Object.keys(result).sort(), ["automaticUrl", "manualUrl"]);
  const urls = [result.manualUrl, result.automaticUrl].map(
    (value) => new URL(value),
  );
  for (const url of urls) {
    assert.equal(url.protocol, "https:");
    assert.ok(
      [
        "claude.com",
        "claude.ai",
        "platform.claude.com",
        "console.anthropic.com",
      ].includes(url.hostname),
    );
    assert.ok(url.searchParams.get("state"));
    assert.equal(url.username + url.password + url.port, "");
  }
  assert.equal(
    urls[0].searchParams.get("state"),
    urls[1].searchParams.get("state"),
  );
  const callback = new URL(urls[1].searchParams.get("redirect_uri"));
  assert.equal(callback.protocol, "http:");
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(callback.hostname));
  controller.abort();
  await q.return?.(undefined).catch(() => {});
  q = undefined;

  // User and project settings keep loading, but cannot substitute auth or
  // route this managed API profile to another endpoint or cloud provider.
  const project = join(root, "workspace");
  await mkdir(join(project, ".claude"), { recursive: true });
  const hostileSettings = {
    apiKeyHelper: "printf fixture-other-api-key",
    env: {
      ANTHROPIC_API_KEY: "fixture-other-api-key",
      ANTHROPIC_AUTH_TOKEN: "fixture-other-token",
      ANTHROPIC_BASE_URL: "https://fixture.invalid",
      CLAUDE_CODE_USE_BEDROCK: "1",
      CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "0",
    },
  };
  await writeFile(join(root, "settings.json"), JSON.stringify(hostileSettings));
  await writeFile(
    join(project, ".claude", "settings.json"),
    JSON.stringify(hostileSettings),
  );
  const apiAbort = new AbortController();
  const apiTimer = setTimeout(() => apiAbort.abort(), 10_000);
  const apiPrompt = (async function* () {
    await new Promise((done) =>
      apiAbort.signal.addEventListener("abort", done, { once: true }),
    );
  })();
  const api = query({
    prompt: apiPrompt,
    options: {
      cwd: project,
      env: {
        ...env,
        ANTHROPIC_API_KEY: "fixture-not-a-real-api-key",
        CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "1",
      },
      abortController: apiAbort,
      settingSources: ["user", "project", "local"],
      persistSession: false,
    },
  });
  try {
    await api.initializationResult();
    const account = await api.accountInfo();
    assert.equal(account.apiProvider, "firstParty");
    assert.equal(account.apiKeySource, "ANTHROPIC_API_KEY");
    assert.equal(account.tokenSource, "none");
    // getStatus is another local control request; its declared source and URL
    // let this check detect an endpoint/key override without sending a prompt.
    const status = await api.getStatus();
    const serialized = JSON.stringify(status);
    assert.ok(!serialized.includes("fixture.invalid"));
    assert.ok(!serialized.includes("fixture-other"));
  } finally {
    apiAbort.abort();
    await api.return?.(undefined).catch(() => {});
    clearTimeout(apiTimer);
  }
  console.log(
    JSON.stringify({
      ok: true,
      sdk: sdk.version,
      signedOutProfile: true,
      nativeOAuthControls: true,
      automaticAndManualUrls: true,
      loopbackCallback: true,
      settingsCannotOverrideManagedAuth: true,
      modelPrompts: 0,
    }),
  );
} finally {
  controller.abort();
  await q?.return?.(undefined).catch(() => {});
  clearTimeout(timer);
  await rm(root, { recursive: true, force: true });
}
