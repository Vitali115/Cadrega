import { afterEach, expect, it } from "vitest";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { AntigravityService } from "./antigravity";

const dispose: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const clean of dispose.splice(0)) await clean();
});
/** The page agy acp 1.5 opens through `open`, which the runtime's shim writes to the capture file. */
const authUrl =
  "https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=fixture&code_challenge_method=S256&redirect_uri=http%3A%2F%2Flocalhost%3A60954%2Fauth%2Fcallback&response_type=code&state=owned-state";
async function fixture(behavior = "complete") {
  const root = await mkdtemp(join(tmpdir(), "cadrega-antigravity-login-"));
  const home = join(root, "profile");
  await mkdir(join(home, "antigravity-acp"), { recursive: true });
  const binary = join(root, "agy");
  await writeFile(binary, "fixture");
  await chmod(binary, 0o700);
  const script = join(root, "rpc.cjs");
  await writeFile(
    script,
    `
    const fs = require('node:fs');
    const path = require('node:path');
    const readline = require('node:readline');
    const reply = (id, result) => process.stdout.write(JSON.stringify({jsonrpc:'2.0', id, result})+'\\n');
    readline.createInterface({input:process.stdin}).on('line',line=>{
      const m=JSON.parse(line);
      if(m.method==='initialize') reply(m.id,{protocolVersion:2,authMethods:[{id:'oauth-personal'}]});
      if(m.method==='authenticate') {
        const behavior=process.env.FIXTURE_BEHAVIOR;
        const url=behavior==='invalid'?'https://evil.invalid/login':${JSON.stringify(authUrl)};
        fs.writeFileSync(process.env.CADREGA_ANTIGRAVITY_AUTH_URL_FILE,url);
        if(behavior==='error') process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,error:{code:-32603,message:'SUBSCRIPTION_REQUIRED private-token-should-not-escape https://accounts.google.com/secret'}})+'\\n');
        else if(behavior==='complete') setTimeout(()=>{
          fs.writeFileSync(path.join(process.env.GEMINI_HOME,'antigravity-acp/antigravity-oauth-token'),'{}');
          reply(m.id,{});
        },300);
        else if(behavior==='retired') setTimeout(()=>{
          // Signed in, but only where the retired runtime kept it: Cadrega would never read it.
          fs.writeFileSync(path.join(process.env.GEMINI_HOME,'antigravity-acp/acp_token.json'),'{}');
          reply(m.id,{});
        },50);
      }
      if(m.method==='session/new') {
        const id='125f3282-9a81-42bd-b99f-1af214f884be';
        const conversations=path.join(process.env.GEMINI_HOME,'antigravity-acp/conversations');
        fs.mkdirSync(conversations,{recursive:true});
        fs.writeFileSync(path.join(conversations,id+'.meta'),JSON.stringify({cwd:m.params.cwd}));
        fs.writeFileSync(path.join(conversations,id+'.db'),'owned empty probe');
        fs.writeFileSync(path.join(conversations,'unrelated.db'),'untouched');
        fs.writeFileSync(path.join(process.env.GEMINI_HOME,'probe-cwd.txt'),m.params.cwd);
        reply(m.id,{sessionId:id,configOptions:[{id:'model',type:'select',category:'model',options:[{value:'fixture-model'}]}]});
      }
    });
  `,
  );
  let launches = 0,
    releases = 0;
  const service = new AntigravityService({
    root,
    cwd: root,
    env: {
      ...process.env,
      CADREGA_ANTIGRAVITY_PROFILE_DIR: undefined,
      CADREGA_ANTIGRAVITY_BINARY: binary,
    },
    launch: async (env) => {
      launches++;
      return {
        binary: process.execPath,
        args: [script],
        env: { ...env, GEMINI_HOME: home, FIXTURE_BEHAVIOR: behavior },
        release: async () => {
          releases++;
        },
      };
    },
    probe: async () => ({
      models: [
        {
          provider: "antigravity",
          model: "fixture-model",
          label: "Fixture",
          description: "Protocol fixture",
          efforts: [],
          effort: "",
          fast: false,
          isDefault: true,
        },
      ],
      permissionModes: ["ask"],
    }),
  });
  dispose.push(async () => {
    await service.close();
    await rm(root, { recursive: true, force: true });
  });
  return { service, root, counts: () => ({ launches, releases }) };
}
async function finished(service: AntigravityService, id: string) {
  for (let n = 0; n < 300; n++) {
    const state = service.loginStatus(id);
    if (state.status !== "pending") return state;
    await delay(10);
  }
  throw new Error("Sign-in fixture did not finish");
}

it("admits concurrent sign-in clicks once, verifies native model access, and restores the saved login", async () => {
  const { service, root, counts } = await fixture();
  expect(await service.status()).toMatchObject({
    installed: true,
    state: "signedOut",
  });
  const [a, b] = await Promise.all([service.login(), service.login()]);
  expect(a.id).toBe(b.id);
  expect(await finished(service, a.id)).toEqual({
    id: a.id,
    status: "completed",
  });
  expect(await service.status()).toMatchObject({ state: "connected" });
  expect(await service.refresh()).toMatchObject({ state: "connected" });
  await service.close();
  expect(counts()).toEqual({ launches: 1, releases: 1 });
  expect(
    JSON.parse(
      await readFile(
        join(root, "profile/antigravity-acp/antigravity-oauth-token"),
        "utf8",
      ),
    ),
  ).toEqual({});
  const { readdir } = await import("node:fs/promises");
  expect(await readFile(join(root, "profile/probe-cwd.txt"), "utf8")).toMatch(
    new RegExp(`^${root}/logins/attempt-`),
  );
  expect(
    await readdir(join(root, "profile/antigravity-acp/conversations")),
  ).toEqual(["unrelated.db"]);
});

it("publishes only a validated URL, cancels only the matching owned process, and rejects an old login id", async () => {
  const { service, root, counts } = await fixture("wait");
  const login = await service.login();
  for (let n = 0; n < 200 && !service.loginStatus(login.id).authUrl; n++)
    await delay(10);
  expect(service.loginStatus(login.id).authUrl).toBe(authUrl);
  expect(await service.status()).toMatchObject({ state: "connecting" });
  await expect(service.cancelLogin("someone-elses-login")).rejects.toThrow(
    "current",
  );
  expect(await service.cancelLogin(login.id)).toEqual({
    id: login.id,
    status: "cancelled",
  });
  expect(counts()).toEqual({ launches: 1, releases: 1 });
  const next = await service.login();
  expect(next.id).not.toBe(login.id);
  expect(() => service.loginStatus(login.id)).toThrow("current");
  await service.close();
  expect(await readFile(join(root, "agy"), "utf8")).toBe("fixture");
});

it("fails closed on an external login page and removes its owned login files", async () => {
  const { service, root } = await fixture("invalid");
  const login = await service.login();
  expect(await finished(service, login.id)).toMatchObject({
    status: "failed",
    error: expect.stringContaining("invalid sign-in URL"),
  });
  await service.close();
  const { readdir } = await import("node:fs/promises");
  expect(await readdir(join(root, "logins"))).toEqual([]);
});

it("returns only a classified setup error without exposing a native token or URL", async () => {
  const { service } = await fixture("error");
  const login = await service.login();
  const result = await finished(service, login.id);
  expect(result).toMatchObject({
    status: "failed",
    error: expect.stringContaining("eligible Antigravity subscription"),
  });
  expect(JSON.stringify(result)).not.toMatch(/private-token|accounts\.google/);
});

it("fails a sign-in whose token is not where Cadrega reads it, instead of reporting connected", async () => {
  const { service, root } = await fixture("retired");
  const login = await service.login();
  expect(await finished(service, login.id)).toMatchObject({
    status: "failed",
    error: expect.stringContaining("could not confirm account access"),
  });
  expect(await service.status()).toMatchObject({ state: "signedOut" });
  // A stale acp_token.json is no saved sign-in: refresh does not even launch a probe.
  expect(await service.refresh()).toMatchObject({ state: "signedOut" });
  await service.close();
  const { readdir } = await import("node:fs/promises");
  expect(await readdir(join(root, "logins"))).toEqual([]);
});
