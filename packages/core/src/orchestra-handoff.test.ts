import { describe, expect, it } from "vitest";
import {
  HANDOFF_LIMITS,
  handoffInstruction,
  handoffSynthesis,
  handoffVerdict,
  parseHandoff,
  type Handoff,
} from "./orchestra-handoff";

const block = (value: unknown, fence = "```") => `${fence}cadrega-handoff\n${typeof value === "string" ? value : JSON.stringify(value)}\n${fence}`;
const done: Handoff = { v: 1, status: "done", summary: "Pagine MCP entro 24 KiB, test verdi.", commits: ["1fb49fd91"], tests: ["vitest orchestra-pages"] };

describe("parseHandoff", () => {
  it("reads the last cadrega-handoff block of an answer", () => {
    const text = `Ho finito il lavoro.\n\n${block(done)}\n`;
    const parsed = parseHandoff(text);
    expect(parsed).toMatchObject({ ok: true, handoff: done, warnings: [] });
  });
  it("reads the last of several blocks, and says there were several or words after it", () => {
    const first = { ...done, status: "partial" };
    const parsed = parseHandoff(`${block(first)}\naltro\n${block(done, "~~~~")}\nGrazie!`);
    expect(parsed.ok && parsed.handoff.status).toBe("done");
    expect(parsed.ok && parsed.warnings).toEqual(["several_blocks", "not_last"]);
  });
  it("ignores other fenced blocks, and a handoff fence inside another block", () => {
    const text = "```json\n{\"v\":1}\n```\n````md\n```cadrega-handoff\n{}\n```\n````\nfine";
    expect(parseHandoff(text)).toMatchObject({ ok: false, problem: "missing" });
  });
  it("tells a missing, unclosed, too large, non-JSON or off-schema block apart", () => {
    expect(parseHandoff("Nessun blocco.")).toMatchObject({ ok: false, problem: "missing" });
    expect(parseHandoff("```cadrega-handoff\n{\"v\":1}")).toMatchObject({ ok: false, problem: "unclosed" });
    const big = { ...done, summary: "x".repeat(5_000) };
    expect(parseHandoff(block(big))).toMatchObject({ ok: false, problem: "too_large" });
    expect(parseHandoff(block("{v:1, status: done}"))).toMatchObject({ ok: false, problem: "invalid_json" });
    for (const wrong of [
      { ...done, v: 2 },
      { ...done, status: "ok" },
      { ...done, summary: "" },
      { ...done, summary: "x".repeat(HANDOFF_LIMITS.summary + 1) },
      { ...done, commits: ["zzzzzzz"] },
      { ...done, commits: ["abc12"] },
      { ...done, commits: Array(7).fill("1234567") },
      { ...done, tests: Array(7).fill("t") },
      { ...done, blockers: Array(5).fill("b") },
      { ...done, blockers: ["x".repeat(161)] },
      { ...done, extra: true },
      [done],
    ])
      expect(parseHandoff(block(wrong))).toMatchObject({ ok: false, problem: "invalid_schema" });
  });
  it("counts the 4,096 bytes in UTF-8", () => {
    // 150 emoji: 300 units of the summary's 320, 600 bytes. Six tests and four blockers of 160 three-byte characters: past 4,096.
    const ok = { ...done, summary: "🎉".repeat(150) };
    expect(parseHandoff(block(ok)).ok).toBe(true);
    const heavy = { ...done, tests: Array(6).fill("漢".repeat(160)), blockers: Array(4).fill("字".repeat(160)) };
    expect(parseHandoff(block(heavy))).toMatchObject({ ok: false, problem: "too_large" });
  });
  it("masks what it forwards", () => {
    const key = `sk-ant-${"B".repeat(40)}`;
    const parsed = parseHandoff(block({ ...done, summary: `chiave ${key}`, blockers: [`token ${key}`] }));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.handoff.summary).not.toContain(key);
    expect(parsed.handoff.blockers![0]).not.toContain(key);
  });
});

describe("handoffVerdict", () => {
  const answer = (h: unknown) => `Risposta.\n${block(h)}`;
  it("adds nothing when off", () => {
    expect(handoffVerdict({ mode: "off", status: "completed", text: "x" })).toEqual({ outcome: "ok", advance: true });
    expect(handoffVerdict({ mode: undefined, status: "failed", text: "x" })).toEqual({ outcome: "failed", advance: false });
  });
  it("in prefer, an invalid block is a short diagnostic beside an ordinary answer", () => {
    const v = handoffVerdict({ mode: "prefer", status: "completed", text: "Solo testo." });
    expect(v).toMatchObject({ outcome: "ok", advance: true });
    expect(v.diagnostic).toMatch(/^\[handoff missing/);
    expect(handoffVerdict({ mode: "prefer", status: "completed", text: answer(done) })).toMatchObject({ outcome: "ok", handoff: done });
  });
  it("in required, moves on only with a real success, a valid block, done and no blocker", () => {
    expect(handoffVerdict({ mode: "required", status: "completed", text: answer(done) })).toMatchObject({ outcome: "ok", advance: true });
    expect(handoffVerdict({ mode: "required", status: "completed", text: "niente" })).toMatchObject({ outcome: "handoff_invalid", advance: false });
    expect(handoffVerdict({ mode: "required", status: "completed", text: answer({ ...done, status: "partial" }) })).toMatchObject({
      outcome: "handoff_blocked",
      advance: false,
    });
    expect(handoffVerdict({ mode: "required", status: "completed", text: answer({ ...done, blockers: ["serve una chiave"] }) })).toMatchObject({
      outcome: "handoff_blocked",
      advance: false,
    });
    expect(handoffVerdict({ mode: "required", status: "completed", provisional: true, text: answer(done) })).toMatchObject({
      outcome: "handoff_invalid",
      advance: false,
    });
  });
  it("lets a real failure prevail over any block", () => {
    for (const mode of ["prefer", "required"] as const)
      expect(handoffVerdict({ mode, status: "failed", text: answer(done) })).toMatchObject({ outcome: "failed", advance: false });
    expect(handoffVerdict({ mode: "required", status: "interrupted", text: answer(done) }).outcome).toBe("failed");
  });
});

describe("handoff words", () => {
  it("asks for the block only in prefer and required, compactly", () => {
    expect(handoffInstruction("off")).toBe("");
    expect(handoffInstruction(undefined)).toBe("");
    const prefer = handoffInstruction("prefer");
    const required = handoffInstruction("required");
    expect(prefer).toContain("```cadrega-handoff");
    expect(required).toContain("only with a valid block whose status is done");
    expect(prefer).not.toBe(required);
    expect(required.length).toBeLessThan(700);
  });
  it("says a handoff in at most 768 units, its first risk first, masked", () => {
    const h: Handoff = {
      v: 1,
      status: "blocked",
      summary: "s".repeat(320),
      blockers: ["manca l'accesso al Mac-mini", "b".repeat(160), "c".repeat(160), "d".repeat(160)],
      commits: ["a".repeat(40)],
      tests: ["t".repeat(160)],
    };
    const text = handoffSynthesis(h);
    expect(text.length).toBeLessThanOrEqual(768);
    expect(text.startsWith("handoff blocked · blocker: manca l'accesso al Mac-mini")).toBe(true);
    expect(text.endsWith("…")).toBe(true);
    expect(handoffSynthesis({ ...done, summary: `x sk-ant-${"C".repeat(40)}` })).not.toContain("sk-ant-");
  });
});
