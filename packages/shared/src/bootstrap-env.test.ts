import { closeSync, fstatSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { pipeHolding } from "./fixtures/person-pipe";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isBootstrap, ownChildEnvironment } from "./bootstrap-env";
import { heldPersonEnvironment, holdPersonEnvironment, personEnv, personEnvironment, takePersonEnvironment } from "./person-environment";

describe("Cadrega's own children and the person's environment", () => {
  it("leaves every Node, Electron, dyld and OpenSSL start option out of an own child", () => {
    const env = { PATH: "/usr/bin", NODE_OPTIONS: "--require x", NODE_EXTRA_CA_CERTS: "/x.pem", NODE_TLS_REJECT_UNAUTHORIZED: "0", ELECTRON_RUN_AS_NODE: "1", DYLD_INSERT_LIBRARIES: "/x.dylib", SSL_CERT_FILE: "/x.pem" };
    expect(ownChildEnvironment(env, { ELECTRON_RUN_AS_NODE: "1" })).toEqual({ PATH: "/usr/bin", ELECTRON_RUN_AS_NODE: "1" });
    for (const name of ["NODE_REDIRECT_WARNINGS", "OPENSSL_CONF", "SSL_CERT_DIR"]) expect(isBootstrap(name)).toBe(true);
    expect(isBootstrap("PATH") || isBootstrap("HOME") || isBootstrap("CADREGA_DATA_DIR")).toBe(false);
  });

  it("reads the person's environment from its descriptor, never the core's environment, and gives copies only on asking", () => {
    // Only its own pipe: a regular file's descriptor is neither read nor closed.
    const dir = mkdtempSync(join(tmpdir(), "cadrega-person-"));
    writeFileSync(join(dir, "regular"), JSON.stringify({ FIXTURE: "a regular file" }));
    const file = openSync(join(dir, "regular"), "r");
    takePersonEnvironment({ CADREGA_PERSON_ENVIRONMENT_FD: String(file) });
    expect(heldPersonEnvironment()).toBeUndefined();
    expect(fstatSync(file).isFile()).toBe(true);
    closeSync(file);
    // More than the bound: nothing taken.
    takePersonEnvironment({ CADREGA_PERSON_ENVIRONMENT_FD: String(pipeHolding(JSON.stringify({ PATH: "x".repeat(64) }))) }, 32);
    expect(heldPersonEnvironment()).toBeUndefined();
    const fd = pipeHolding(JSON.stringify({ PATH: "/opt/homebrew/bin:/usr/bin", NODE_TLS_REJECT_UNAUTHORIZED: "0", BAD: 1 }));
    const env: NodeJS.ProcessEnv = { PATH: "/usr/bin", CADREGA_PERSON_ENVIRONMENT_FD: String(fd) };
    takePersonEnvironment(env);
    expect(env).toEqual({ PATH: "/usr/bin" });
    // Its descriptor is closed once read.
    expect(() => fstatSync(fd)).toThrow();
    rmSync(dir, { recursive: true, force: true });
    const person = personEnvironment();
    expect(person).toEqual({ PATH: "/opt/homebrew/bin:/usr/bin", NODE_TLS_REJECT_UNAUTHORIZED: "0" });
    person.PATH = "changed";
    expect(personEnvironment().PATH).toBe("/opt/homebrew/bin:/usr/bin");
    expect(heldPersonEnvironment()).toEqual({ PATH: "/opt/homebrew/bin:/usr/bin", NODE_TLS_REJECT_UNAUTHORIZED: "0" });
    // The door: the person's, without what is left out, with what the call adds.
    expect(personEnv({ GIT_TERMINAL_PROMPT: "0" }, (name) => name.startsWith("NODE_"))).toEqual({ PATH: "/opt/homebrew/bin:/usr/bin", GIT_TERMINAL_PROMPT: "0" });
    // A worker holds what it is handed.
    holdPersonEnvironment({ PATH: "/worker" });
    expect(personEnvironment()).toEqual({ PATH: "/worker" });
  });
});
