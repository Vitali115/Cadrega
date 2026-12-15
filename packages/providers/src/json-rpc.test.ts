import { expect, it } from "vitest";
import { JsonRpcProcess } from "./json-rpc";
it("fails pending requests and disposes without hanging when the provider binary is missing", async () => {
  const rpc = new JsonRpcProcess(
    "/cadrega-test/nonexistent-binary",
    [],
    "/tmp",
    process.env,
  );
  await expect(rpc.request("initialize", {})).rejects.toThrow();
  await rpc.dispose();
});
it("rejects malformed provider output without crashing the core", async () => {
  const rpc = new JsonRpcProcess(
    process.execPath,
    ["-e", 'console.log("invalid JSON");setTimeout(()=>{},10000)'],
    "/tmp",
    process.env,
  );
  await expect(rpc.request("initialize", {})).rejects.toThrow();
  await rpc.dispose();
});

it("rejects valid JSON with an invalid RPC envelope", async () => {
  const rpc = new JsonRpcProcess(process.execPath, ["-e", 'console.log(JSON.stringify({id: {}, result: 1}));setTimeout(()=>{},10000)'], "/tmp", process.env);
  try { await expect(rpc.request("initialize", {})).rejects.toThrow(); }
  finally { await rpc.dispose(); }
});
it("waits for drain and never delivers requests that expired while queued", async () => {
  const { vi } = await import("vitest");
  const rpc = new JsonRpcProcess(process.execPath, ["-e", 'setTimeout(()=>{},10000)'], "/tmp", process.env);
  const write = vi.spyOn(rpc.child.stdin, "write").mockReturnValue(false);
  try {
    rpc.send({ method: "first" });
    await expect(rpc.request("expired", {}, 10)).rejects.toThrow("timed out");
    rpc.send({ method: "last" });
    expect(write).toHaveBeenCalledTimes(1);
    write.mockReturnValue(true);
    rpc.child.stdin.emit("drain");
    expect(write).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(write.mock.calls[1]![0]))).toMatchObject({ method: "last" });
  } finally { write.mockRestore(); await rpc.dispose(); }
});

it("preserves a native error code and data while keeping its original message", async () => {
  const script = `require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);console.log(JSON.stringify({id:m.id,error:{code:-32000,message:'native failure',data:{reason:'UNAUTHENTICATED'}}}));})`;
  const rpc = new JsonRpcProcess(process.execPath, ["-e", script], "/tmp", process.env, "acp");
  try { await expect(rpc.request("authenticate", {})).rejects.toMatchObject({ message: "native failure", code: -32000, data: { reason: "UNAUTHENTICATED" } }); }
  finally { await rpc.dispose(); }
});

it("accepts a diagnostic line only when the caller explicitly handles that exact prefix", async () => {
  const seen: string[] = [];
  const script = `console.log('owned diagnostic');require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);console.log(JSON.stringify({id:m.id,result:{ready:true}}));})`;
  const rpc = new JsonRpcProcess(process.execPath, ["-e", script], "/tmp", process.env, "acp", { diagnosticLine: line => { if (line !== "owned diagnostic") return false; seen.push(line); return true; } });
  try { expect(await rpc.request("initialize", {})).toEqual({ ready: true }); expect(seen).toEqual(["owned diagnostic"]); }
  finally { await rpc.dispose(); }
});

it.skipIf(process.platform === "win32")("closes only its owned process group, including a harness, while another provider still responds", async () => {
  const script = `const {spawn}=require('node:child_process');const child=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],{stdio:'ignore'});require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);console.log(JSON.stringify({id:m.id,result:{childPid:child.pid}}));});`;
  const sentinel = new JsonRpcProcess(process.execPath, ["-e", `require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);console.log(JSON.stringify({id:m.id,result:'still working'}));})`], "/tmp", process.env, "acp");
  const owned = new JsonRpcProcess(process.execPath, ["-e", script], "/tmp", process.env, "acp", { processGroup: true });
  try {
    const { childPid } = await owned.request("initialize", {});
    await owned.dispose();
    await owned.dispose();
    expect(await sentinel.request("ping", {})).toBe("still working");
    const { setTimeout: wait } = await import("node:timers/promises");
    let live = true;
    for (let n = 0; n < 100 && live; n++) {
      try { process.kill(childPid, 0); await wait(10); } catch { live = false; }
    }
    expect(live).toBe(false);
  } finally { await owned.dispose(); await sentinel.dispose(); }
});
