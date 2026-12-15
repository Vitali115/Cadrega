import type { DeviceInfo } from "@cadrega/contracts";
import type { PairedComputer } from "../../../../packages/contracts/src/computers";
import { lookOf, planRoad } from "./computersWords";
export { planCardWords } from "./computersWords";

export const LANES = ["lan", "bridge", "usb"] as const;
export type Lane = (typeof LANES)[number];
type RoadLane = Exclude<Lane, "usb">;
export type PlanSlot =
  | { kind: "computer"; item: PairedComputer }
  | { kind: "device"; item: DeviceInfo }
  | { kind: "more"; count: number }
  | { kind: "abbina" | "aggiungi" | "disabled" };
type Slots = Record<Lane, PlanSlot[]>;

/** Remember every pairing, including those folded into «Altri». A check can temporarily clear its road. */
export function computerLanes(computers: readonly PairedComputer[], previous?: ReadonlyMap<string, RoadLane>, checking = false) {
  const current = new Map<string, RoadLane>();
  for (const c of computers) {
    const road = planRoad(c);
    const old = previous?.get(c.id);
    current.set(c.id, old && (checking || c.status.reach.state === "connecting" || !road) ? old : road === "direct" || road === "lan" ? "lan" : "bridge");
  }
  return current;
}

export function laneSlots(computers: readonly PairedComputer[], devices: readonly DeviceInfo[], enabled: boolean, lanes = computerLanes(computers)): Slots {
  const slots: Slots = { lan: [], bridge: [], usb: [] };
  // Stable sort preserves the incoming order for simultaneous or undated pairings.
  const sorted = [...computers].sort((a, b) => (a.pairedAt ?? Infinity) - (b.pairedAt ?? Infinity));
  for (const item of sorted) slots[lanes.get(item.id)!].push({ kind: "computer", item });
  if (!enabled) slots.usb.push({ kind: "disabled" });
  else
    for (const item of devices) {
      if (item.kind === "simulator" || (item.connectionType === "usb" && item.state === "connected")) slots.usb.push({ kind: "device", item });
    }
  for (const lane of LANES) {
    const row = slots[lane];
    if (row.length > 2) row.splice(1, row.length - 1, { kind: "more", count: row.length - 1 });
  }
  if (slots.lan.length < 2) slots.lan.push({ kind: "abbina" });
  if (!slots.bridge.length) slots.bridge.push({ kind: "aggiungi" });
  return slots;
}

export interface PlanMeasurements {
  width: number;
  macRight: number;
  plates: Record<Lane, number>;
  label: number;
}
const px = (value: number) => Math.round(value * 100) / 100;

/** All coordinates are local CSS pixels. Two quarter circles replace four straight radii. */
function route(x: number, y: number, turn: number, destY: number, end: number) {
  const sign = destY > y ? 1 : -1;
  const r = 12;
  const d = `M${px(x)} ${px(y)}H${px(turn - r)}A12 12 0 0 ${sign > 0 ? 1 : 0} ${px(turn)} ${px(y + sign * r)}V${destY - sign * r}A12 12 0 0 ${sign > 0 ? 0 : 1} ${px(turn + r)} ${destY}H${px(end)}`;
  return { d, length: px(end - x + Math.abs(destY - y) + (Math.PI - 4) * r) };
}

/** Before fonts or a DOM exist, use the same breakpoints as the stage, with estimated text widths. */
export function planLayout(width: number, slots: Slots, measured?: PlanMeasurements, live = true, checking = false) {
  const narrow = width <= 720,
    wide = width > 790;
  const laptop = narrow ? 136 : wide ? 172 : 150;
  const left = narrow ? 18 : 20;
  const port = { x: left + (152.5 * laptop) / 172, y: (narrow ? 62 : 60) + (47.5 * laptop) / 172 };
  const cardWidth = narrow ? 160 : wide ? 180 : 174;
  const gap = narrow ? 8 : 10;
  const cardLeft = width - 12 - 2 * cardWidth - gap;
  const xAC = Math.max(port.x + 20, (measured?.macRight ?? left + laptop) + 16);
  const xB = xAC + (narrow ? 12 : 14);
  const plateX = xB + 12 + (narrow ? 10 : 12);
  const plates = measured?.plates ?? { lan: 82, bridge: wide ? 92 : 50, usb: 114 };
  const gateSize = narrow ? 34 : 40;
  const start = plateX + plates.bridge;
  const label = Math.min(measured?.label ?? 98, 116);
  const center = Math.max(start + 12 + gateSize / 2, Math.min((start + cardLeft) / 2, cardLeft - 10 - label / 2, cardLeft - 14 - gateSize / 2));
  const gate = {
    left: center - gateSize / 2,
    top: 142 - gateSize / 2,
    center,
    labelTop: 148 + gateSize / 2,
    labelWidth: Math.min(116, 2 * (cardLeft - center - 6)),
  };
  const lanes = LANES.map((lane, i) => {
    const row = slots[lane],
      y = 62 + i * 80;
    const lit = row.map((slot) => {
      if (slot.kind === "device") return slot.item.state === "connected" || slot.item.state === "booted";
      if (slot.kind !== "computer") return false;
      const look = lookOf(slot.item.status);
      return look === "on" || look === "wait";
    });
    const real = row.findLastIndex((slot) => "item" in slot);
    const target = checking ? real : lit.indexOf(true);
    const active = live && (checking ? real >= 0 : lit.some(Boolean));
    const road = (to: number) => route(port.x, port.y + (i - 1) * (narrow ? 8 : 10), lane === "bridge" ? xB : xAC, y, to);
    const segment = (x1: number, x2: number) => `M${px(x1)} ${y}H${px(x2)}`;
    const wires = [{ d: road(plateX).d, live: active }];
    let x = plateX + plates[lane];
    if (lane === "bridge") {
      wires.push({ d: segment(x, gate.left), live: active });
      x = gate.left + gateSize;
    }
    if (row.length) wires.push({ d: segment(x, cardLeft), live: active });
    if (row.length > 1) wires.push({ d: segment(cardLeft + cardWidth, cardLeft + cardWidth + gap), live: active && (checking ? real === 1 : lit[1]!) });
    const pulse = active && target >= 0 ? road(cardLeft + target * (cardWidth + gap)) : null;
    return { lane, y, wires, pulse };
  });
  return { port, plateX, gate, lanes, cardLeft };
}
