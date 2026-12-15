import { describe, expect, it, vi } from "vitest";
import { executionProviders, openSession, semanticEp, semanticProviders } from "./execution-providers";

describe("the embedding models' execution providers", () => {
  it("is the CPU unless the person opts in", () => {
    expect(semanticEp(undefined)).toBe("cpu");
    expect(semanticEp("")).toBe("cpu");
    expect(semanticEp("rocm")).toBe("cpu");
    expect(semanticEp(" DML ")).toBe("dml");
    expect(semanticEp("DirectML")).toBe("dml");
    expect(semanticEp("cuda")).toBe("cuda");
    expect(semanticEp("auto")).toBe("auto");
    expect(semanticEp("gpu")).toBe("auto");
    for (const platform of ["darwin", "linux", "win32"] as const) expect(semanticProviders({}, platform, "x64")).toEqual(["cpu"]);
  });

  it("puts the GPU first where the platform has it, and always the CPU behind it", () => {
    expect(executionProviders("dml", "win32", "x64")).toEqual(["dml", "cpu"]);
    expect(executionProviders("dml", "win32", "arm64")).toEqual(["dml", "cpu"]);
    expect(executionProviders("dml", "linux", "x64")).toEqual(["cpu"]);
    expect(executionProviders("dml", "darwin", "arm64")).toEqual(["cpu"]);
    expect(executionProviders("cuda", "win32", "x64")).toEqual(["cuda", "cpu"]);
    expect(executionProviders("cuda", "linux", "x64")).toEqual(["cuda", "cpu"]);
    expect(executionProviders("cuda", "linux", "arm64")).toEqual(["cpu"]);
    expect(executionProviders("cuda", "darwin", "arm64")).toEqual(["cpu"]);
    expect(executionProviders("auto", "win32", "x64")).toEqual(["dml", "cpu"]);
    expect(executionProviders("auto", "linux", "x64")).toEqual(["cuda", "cpu"]);
    expect(executionProviders("auto", "darwin", "arm64")).toEqual(["cpu"]);
    expect(executionProviders("cpu", "win32", "x64")).toEqual(["cpu"]);
    expect(semanticProviders({ CADREGA_SEMANTIC_EP: "auto" }, "win32", "x64")).toEqual(["dml", "cpu"]);
  });

  it("makes the session again on the CPU when the GPU cannot start, and says so", async () => {
    const say = vi.fn();
    const create = vi.fn(async (providers: string[]) => {
      if (providers[0] !== "cpu") throw new Error("Failed to create DML provider: no DirectX 12 device\nstack");
      return { providers };
    });
    const opened = await openSession(create, ["dml", "cpu"], say);
    expect(opened.providers).toEqual(["cpu"]);
    expect(opened.session).toEqual({ providers: ["cpu"] });
    expect(create.mock.calls).toEqual([[["dml", "cpu"]], [["cpu"]]]);
    expect(say).toHaveBeenCalledWith(expect.stringContaining("could not start on dml (Failed to create DML provider: no DirectX 12 device)"));
  });

  it("keeps the GPU when it starts, and tries the CPU once only", async () => {
    const create = vi.fn(async (providers: string[]) => ({ providers }));
    expect((await openSession(create, ["cuda", "cpu"])).providers).toEqual(["cuda", "cpu"]);
    expect(create).toHaveBeenCalledTimes(1);
    const cpu = vi.fn(async () => {
      throw new Error("model is broken");
    });
    await expect(openSession(cpu, ["cpu"])).rejects.toThrow("model is broken");
    expect(cpu).toHaveBeenCalledTimes(1);
    const both = vi.fn(async () => {
      throw new Error("model is broken");
    });
    await expect(openSession(both, ["dml", "cpu"])).rejects.toThrow("model is broken");
    expect(both).toHaveBeenCalledTimes(2);
  });
});
