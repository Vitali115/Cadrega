// Sol's fourth reading (9a5cb92f), adapted: the person's environment is one value the core takes
// out of its own environment and holds; nothing of it becomes the core's own, so the core's TLS
// keeps verifying whatever the person's NODE_TLS_REJECT_UNAUTHORIZED says.
import { mkdtempSync, rmSync } from "node:fs";
import { pipeHolding } from "../../shared/src/fixtures/person-pipe";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Duplex } from "node:stream";
import { connect } from "node:tls";
import { describe, expect, it } from "vitest";
import { personEnvironment } from "../../shared/src/person-environment";

describe("the person's environment in the core", () => {
  it("cannot disable the core's TLS verification, and is the person's processes' alone", async () => {
    const name = "NODE_TLS_REJECT_UNAUTHORIZED";
    const old = process.env[name];
    delete process.env[name];
    // The shell hands it on a private descriptor: a pipe.
    const dir = mkdtempSync(join(tmpdir(), "cadrega-person-"));
    process.env.CADREGA_PERSON_ENVIRONMENT_FD = String(pipeHolding(JSON.stringify({ [name]: "0", NODE_OPTIONS: "--require /x.cjs", PATH: "/opt/homebrew/bin:/usr/bin" })));
    let socket: ReturnType<typeof connect> | undefined;
    const pipe = new Duplex({ read() {}, write(_chunk, _encoding, done) { done(); } });
    try {
      // The real module the core imports first.
      await import("./person-environment");
      expect(process.env.CADREGA_PERSON_ENVIRONMENT_FD).toBeUndefined();
      expect(process.env[name]).toBeUndefined();
      expect(process.env.NODE_OPTIONS).not.toBe("--require /x.cjs");
      socket = connect({ socket: pipe });
      expect((socket as unknown as { _rejectUnauthorized: boolean })._rejectUnauthorized).toBe(true);
      // The person's processes get it.
      expect(personEnvironment()).toMatchObject({ [name]: "0", PATH: "/opt/homebrew/bin:/usr/bin" });
    } finally {
      socket?.destroy();
      pipe.destroy();
      rmSync(dir, { recursive: true, force: true });
      if (old === undefined) delete process.env[name];
      else process.env[name] = old;
    }
  });
});

it("keeps headless CLI controls out of the environment inherited by the person's tools", async () => {
  const { prepareHeadlessEnvironment } = await import("./person-environment");
  const controls = {
    CADREGA_DATA_DIR: "/private/archive",
    CADREGA_PORT: "4321",
    CADREGA_CORE_RESIDENT: "1",
    CADREGA_TEST_WIRE: "9",
    CADREGA_RELAY_URL: "wss://relay.example",
  };
  const tools = { PATH: "/my/bin", NODE_OPTIONS: "--no-warnings" };
  const core = { ...controls, ...tools };
  prepareHeadlessEnvironment(core);
  expect(personEnvironment()).toEqual(tools);
  expect(core).toEqual({ ...controls, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" });
});
