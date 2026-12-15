import { expect, it } from "vitest";
import type { PairedComputer, Road } from "../../../../packages/contracts/src/computers";
import { computerLanes, laneSlots, planLayout } from "./computerPlanModel";

const peer = (id: string, pairedAt: number, road?: Road): PairedComputer => ({
  id,
  name: id,
  pairedAt,
  open: false,
  status: {
    reach: { state: road ? "reachable" : "connecting", road },
    access: { state: "ok" },
    version: { state: "same", here: "3.5" },
  },
});
const first = peer("Z", 1, "direct"),
  second = peer("A", 2, "lan"),
  via = peer("B", 3, "bridge");
const phone = {
  id: "p",
  udid: "u",
  name: "iPhone",
  model: "",
  osVersion: "26",
  platform: "ios",
  kind: "physical",
  connectionType: "usb",
  state: "connected",
} as const;

it("keeps the previous road and pairing order through a check, then accepts a confirmed change", () => {
  const c = [second, via, first];
  const known = computerLanes(c);
  const during = [peer("A", 2), peer("Z", 1), via];
  expect(laneSlots(c, [], true).lan.map((slot) => "item" in slot && slot.item.id)).toEqual(["Z", "A"]);
  expect(computerLanes(during, known)).toEqual(known);
  const changed = [{ ...first, inWindow: { road: "bridge" as const } }, via, second];
  expect(computerLanes(changed, known, true)).toEqual(known);
  expect(computerLanes(changed, known).get("Z")).toBe("bridge");
  expect(laneSlots([...c, peer("C", 4, "lan")], [], true).lan).toEqual([
    { kind: "computer", item: first },
    { kind: "more", count: 2 },
  ]);
});
it("keeps the incoming order on a tie, regardless of the name of the peer", () => {
  const ties = [first, { ...second, pairedAt: first.pairedAt }];
  expect(laneSlots(ties, [], true).lan.map((slot) => "item" in slot && slot.item.id)).toEqual(["Z", "A"]);
});
it("routes around the measured Mac column, plates and bridge address", () => {
  const slots = laneSlots([first, via], [phone], true);
  const measured = { width: 818, macRight: 202.5, plates: { lan: 79, bridge: 93.25, usb: 110 }, label: 108 };
  const plan = planLayout(818, slots, measured);
  expect(plan.plateX).toBe(202.5 + 16 + 14 + 24);
  expect(plan.lanes[1]!.wires[1]!.d).toBe(`M${plan.plateX + 93.25} 142H${plan.gate.left}`);
  expect(plan.gate.left).toBe(plan.plateX + measured.plates.bridge + 12);
  expect(plan.gate.center + plan.gate.labelWidth / 2).toBeLessThanOrEqual(plan.cardLeft - 6);
});
it("offers both directions of pairing and never shows a network phone or a stale disabled device", () => {
  expect(laneSlots([first], [phone], false)).toEqual({
    lan: [{ kind: "computer", item: first }, { kind: "abbina" }],
    bridge: [{ kind: "aggiungi" }],
    usb: [{ kind: "disabled" }],
  });
  expect(laneSlots([], [phone, { ...phone, connectionType: "network" }], true).usb).toEqual([{ kind: "device", item: phone }]);
  expect(planLayout(818, laneSlots([], [], true)).lanes.every((l) => !l.pulse)).toBe(true);
});
it.each([818, 791, 790, 762, 721, 720, 686])("routes three rounded lanes at %i px, with a hollow gate and a sweep to the last peer", (width) => {
  const slots = laneSlots([first, second, via], [phone], true);
  const plan = planLayout(width, slots);
  expect(plan.lanes.map((l) => l.y)).toEqual([62, 142, 222]);
  expect(plan.gate.left).toBeGreaterThan(plan.plateX + (width > 790 ? 92 : 50));
  expect(plan.gate.center + plan.gate.labelWidth / 2).toBeLessThan(plan.cardLeft);
  for (const lane of plan.lanes) {
    expect(lane.pulse?.d).toContain("A12 12");
    expect(lane.pulse?.d.endsWith(`H${plan.cardLeft}`)).toBe(true);
    expect(lane.pulse!.length).toBeGreaterThan(0);
  }
  expect(planLayout(width, slots, undefined, false).lanes.every((l) => !l.pulse && l.wires.every((w) => !w.live))).toBe(true);
  expect(planLayout(width, slots, undefined, true, true).lanes[0]!.pulse!.length).toBeGreaterThan(plan.lanes[0]!.pulse!.length);
});
