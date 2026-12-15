// The runtime Cadrega's own Node children run on (processes.ts `nodeRuntimeEnv` and its kin): this
// Node is Electron (the bundle, the repository's fallback) and its children need
// ELECTRON_RUN_AS_NODE, or a standalone Node (CADREGA_NODE) and they are never given it. Both
// branches are asked by their flag, so the test holds whichever runtime runs it.
import { describe, expect, it } from "vitest";
import { isElectronNode, NODE_IS_ELECTRON, nodeRuntimeAssignments, nodeRuntimeEnv, nodeShellPrefix, withNodeRuntimeEnv } from "./processes";

describe("the Node runtime of Cadrega's own children", () => {
  it("tells Electron from a standalone Node by its versions", () => {
    expect(isElectronNode({ node: "24.13.0", electron: "44.4.3" })).toBe(true);
    expect(isElectronNode({ node: "24.13.0" })).toBe(false);
    expect(isElectronNode({ node: "24.13.0", electron: "" })).toBe(false);
    expect(isElectronNode({ node: "24.13.0", electron: undefined })).toBe(false);
    expect(NODE_IS_ELECTRON).toBe(typeof process.versions.electron === "string" && process.versions.electron !== "");
    expect(isElectronNode()).toBe(NODE_IS_ELECTRON);
  });

  it("gives ELECTRON_RUN_AS_NODE under Electron and nothing under Node", () => {
    expect(nodeRuntimeEnv(true)).toEqual({ ELECTRON_RUN_AS_NODE: "1" });
    expect(nodeRuntimeEnv(false)).toEqual({});
    expect(nodeRuntimeEnv()).toEqual(NODE_IS_ELECTRON ? { ELECTRON_RUN_AS_NODE: "1" } : {});
    // Shared and frozen: a caller spreads it, never changes it.
    expect(Object.isFrozen(nodeRuntimeEnv(true))).toBe(true);
    expect(Object.isFrozen(nodeRuntimeEnv(false))).toBe(true);
  });

  it("sets it on a copy under Electron, and removes an inherited one under Node", () => {
    const env = { PATH: "/usr/bin", HOME: "/Users/x" };
    const electron = withNodeRuntimeEnv(env, true);
    expect(electron).toEqual({ PATH: "/usr/bin", HOME: "/Users/x", ELECTRON_RUN_AS_NODE: "1" });
    expect(electron).not.toBe(env);
    expect(env).toEqual({ PATH: "/usr/bin", HOME: "/Users/x" });

    const inherited = { PATH: "/usr/bin", ELECTRON_RUN_AS_NODE: "1" };
    const node = withNodeRuntimeEnv(inherited, false);
    expect(node).toEqual({ PATH: "/usr/bin" });
    expect("ELECTRON_RUN_AS_NODE" in node).toBe(false);
    expect(inherited).toEqual({ PATH: "/usr/bin", ELECTRON_RUN_AS_NODE: "1" });

    // Any value the caller had (empty, another one) gives way to the runtime's.
    expect(withNodeRuntimeEnv({ ELECTRON_RUN_AS_NODE: "" }, true)).toEqual({ ELECTRON_RUN_AS_NODE: "1" });
    expect(withNodeRuntimeEnv({ ELECTRON_RUN_AS_NODE: "0" }, false)).toEqual({});
    expect(withNodeRuntimeEnv({ A: "1" })).toEqual(NODE_IS_ELECTRON ? { A: "1", ELECTRON_RUN_AS_NODE: "1" } : { A: "1" });
  });

  it("writes the same as words for env -i and for a shell's command line", () => {
    expect(nodeRuntimeAssignments(true)).toEqual(["ELECTRON_RUN_AS_NODE=1"]);
    expect(nodeRuntimeAssignments(false)).toEqual([]);
    expect(nodeShellPrefix(true)).toBe("ELECTRON_RUN_AS_NODE=1 ");
    expect(nodeShellPrefix(false)).toBe("");
    expect(nodeShellPrefix()).toBe(NODE_IS_ELECTRON ? "ELECTRON_RUN_AS_NODE=1 " : "");
  });
});
