// GPT-6.2 Astra's controls of step A at 9831d712 (review-tests/gate.controls.test.ts), as she wrote them (paths only).
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect,it } from "vitest";
import { need, actor, setComputer } from "./computer";
import { normalizeTypedCode,CODE_ALPHABET } from "../../packages/contracts/src/computers";

it("G1 admitted local app main frame, rejected subframe, unrelated contents and remote main frame",async()=>{
  const main=readFileSync(new URL("./main.ts", import.meta.url),"utf8");
  const src=main.slice(main.indexOf("const allowed = async (event:"),main.indexOf("const text =",main.indexOf("const allowed = async (event:"))).replace("event: Electron.IpcMainInvokeEvent","event");
  const local={mainFrame:{}},other={mainFrame:{}};
  const allowed=runInNewContext(src+"\nallowed",{actor,need,isApp:(x:unknown)=>x===local});
  await expect(allowed({sender:local,senderFrame:local.mainFrame})).resolves.toBeUndefined();
  await expect(allowed({sender:local,senderFrame:{}})).rejects.toThrow();
  await expect(allowed({sender:other,senderFrame:other.mainFrame})).rejects.toThrow();
  setComputer("Mac di prova");
  await expect(allowed({sender:local,senderFrame:local.mainFrame})).rejects.toThrow();
});

it("G2 all 32 generated symbols keep their value and common transcription variants agree",()=>{
  const canonical=[...CODE_ALPHABET].map(c=>normalizeTypedCode(c.repeat(10)));
  expect(canonical).toEqual([...CODE_ALPHABET].map(c=>c.repeat(10)));
  expect(new Set(canonical).size).toBe(32);
  expect(normalizeTypedCode("Oo1Ii-1Ll00")).toBe("0011111100");
});

