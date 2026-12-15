import { useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { DeviceInfo } from "@cadrega/contracts";
import type { ComputersView, ThisMac } from "../../../../packages/contracts/src/computers";
import { Icon } from "../ui";
import { Button, Switch, useSettingsNav } from "./controls";
import { ComputerDrawing, RoadMark } from "./ComputerDrawing";
import { LANES, computerLanes, laneSlots, planCardWords, planLayout, type Lane, type PlanMeasurements, type PlanSlot } from "./computerPlanModel";
import { canOffer, gateLabel, offerSay, planSummary, thisMacSay, type Look } from "./computersWords";
import { useT } from "../i18n";

/** How this Mac is drawn: lit when it can be reached, breathing while it gets there, amber in trouble, dark when off. */
function macLook(mac: ThisMac): Look | "warn" {
  switch (mac.state) {
    case "reachable":
      return "on";
    case "starting":
    case "connecting":
      return mac.reachable ? "wait" : "off";
    // Off asked, not yet confirmed by the core: never drawn dark before it is.
    case "stopping":
      return "wait";
    case "no-bridge":
    case "error":
    case "no-answer":
      return "warn";
    default:
      return "off";
  }
}

function Laptop({ look }: { look: ReturnType<typeof macLook> }) {
  const gradient = useId();
  return (
    <svg className="cp-laptop" viewBox="0 0 172 105" aria-hidden="true">
      <defs>
        <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
          <stop className="g1" offset="0" />
          <stop className="g2" offset="1" />
        </linearGradient>
      </defs>
      <rect className={`cp-scr is-${look}`} style={look === "on" ? { fill: `url(#${gradient})` } : undefined} x="24" y="7.5" width="124" height="80" rx="2.5" />
      {look === "on" && (
        <>
          <rect className="u1" x="28.5" y="12" width="25" height="71" rx="2.5" />
          <rect className="u2" x="32.5" y="17.5" width="15" height="2.4" rx="1.2" />
          <rect className="u4" x="32.5" y="24" width="12" height="2.4" rx="1.2" />
          <rect className="u3" x="31" y="29.5" width="20" height="6" rx="2" />
          <rect className="u4" x="32.5" y="39" width="16" height="2.4" rx="1.2" />
          <rect className="u4" x="32.5" y="45.5" width="11" height="2.4" rx="1.2" />
          <rect className="u2" x="61" y="16.5" width="46" height="3.2" rx="1.6" />
          <rect className="u4" x="61" y="25" width="76" height="2.4" rx="1.2" />
          <rect className="u4" x="61" y="31" width="68" height="2.4" rx="1.2" />
          <rect className="u4" x="61" y="37" width="40" height="2.4" rx="1.2" />
          <rect className="u1" x="101" y="47" width="40" height="9" rx="4.5" />
          <rect className="u5" x="61" y="69" width="81" height="12" rx="6" />
          <circle className="u6" cx="136" cy="75" r="3" />
        </>
      )}
      {look === "off" && (
        <>
          <text className="cp-zz" x="80" y="57" fontSize="19">
            z
          </text>
          <text className="cp-zz" x="92" y="45" fontSize="13">
            z
          </text>
        </>
      )}
      <rect className="cp-o" x="18" y="1.5" width="136" height="92" rx="7" />
      <circle className="cp-cam" cx="86" cy="4.6" r="1" />
      <path className="cp-o" d="M1.5 95.5H170.5V97.5Q170.5 102.5 164.5 103.5H7.5Q1.5 102.5 1.5 97.5Z" />
      <path className="cp-o is-thin" d="M72 95.5v1.4q0 1.6 1.6 1.6h24.8q1.6 0 1.6-1.6V95.5" />
    </svg>
  );
}

function DeviceDrawing({ simulator, on }: { simulator?: boolean; on?: boolean }) {
  const screen = `cp-mach-scr${on ? " is-on" : ""}`;
  return (
    <svg className="cp-mach" viewBox="0 0 24 24" aria-hidden="true">
      {simulator ? (
        <>
          <rect className="cp-mach-o" x="2.2" y="3.2" width="19.6" height="17.6" rx="2.4" />
          <path className="cp-mach-o" d="M2.2 7h19.6M4.6 5.1h.01M6.6 5.1h.01" />
          <rect className={screen} x="9.9" y="9.9" width="4.2" height="7.6" rx=".7" />
          <rect className="cp-mach-o" x="9" y="8.9" width="6" height="9.8" rx="1.5" />
          {!on && (
            <text className="cp-mach-z is-small" x="11" y="14.6">
              z
            </text>
          )}
        </>
      ) : (
        <>
          <rect className={screen} x="8.3" y="4.4" width="7.4" height="15.2" rx="1.3" />
          <rect className="cp-mach-o" x="6.8" y="2.5" width="10.4" height="19" rx="2.7" />
          <path className="cp-mach-o" d="M10.9 3.9h2.2" />
        </>
      )}
    </svg>
  );
}

/** Measure in the stage's own space even during the modal's opening transform. */
function usePlanSize() {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<PlanMeasurements>();
  useLayoutEffect(() => {
    const stage = ref.current!;
    const one = (selector: string) => stage.querySelector<HTMLElement>(selector)!;
    const measure = () => {
      const width = stage.offsetWidth;
      if (!width || stopped) return;
      const rect = stage.getBoundingClientRect();
      const k = rect.width / width || 1;
      const read = (selector: string) => one(selector).getBoundingClientRect().width / k;
      const plate = (lane: Lane) => read(`.cp-plate[data-lane="${lane}"]`);
      setSize({
        width,
        macRight: (one(".cp-mac").getBoundingClientRect().right - rect.left) / k,
        plates: { lan: plate("lan"), bridge: plate("bridge"), usb: plate("usb") },
        label: read(".cp-gate-label span"),
      });
    };
    let stopped = false,
      inView = true;
    const observer = new ResizeObserver(measure);
    const visibility = () => {
      stopped = document.hidden || !inView;
      stage.toggleAttribute("data-paused", stopped);
      observer.disconnect();
      if (stopped) return;
      measure();
      observer.observe(stage);
      stage.querySelectorAll(".cp-mac, .cp-plate, .cp-gate-label span").forEach((el) => observer.observe(el));
    };
    const seen = new IntersectionObserver(([entry]) => {
      inView = !!entry?.isIntersecting;
      visibility();
    });
    seen.observe(stage);
    document.addEventListener("visibilitychange", visibility);
    visibility();
    void document.fonts.ready.then(measure);
    return () => {
      stopped = true;
      observer.disconnect();
      seen.disconnect();
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);
  return { ref, size };
}

/** A mounted path keeps its animation timeline through every hover, resize and store update. */
function Pulse({ pulse, row, sweep }: { pulse: { d: string; length: number }; row: number; sweep: boolean }) {
  const duration = sweep ? 1.15 : 2.8,
    dash = sweep ? 64 : 26;
  const [epoch] = useState(() => (typeof window === "undefined" ? 0 : (performance.now() / 1000) % duration));
  const style = {
    "--d": `${dash}px`,
    "--g": `${pulse.length + dash + 4}px`,
    "--from": `${dash}px`,
    "--to": `-${pulse.length + 2}px`,
    animationDelay: `-${epoch + row * (sweep ? 0.16 : 0.93)}s`,
  } as CSSProperties;
  const extra = sweep ? " is-sweep" : "";
  return (
    <>
      <path d={pulse.d} className={`cp-pulse is-halo${extra}`} style={style} />
      <path d={pulse.d} className={`cp-pulse${extra}`} style={style} />
    </>
  );
}

const STYLE = { lan: "solid", bridge: "double", usb: "dots" };
const DESTINATION = {
  lan: "computer/questo-mac/computer-direct",
  bridge: "computer/questo-mac/computer-bridge-default",
  usb: "computer/dispositivo/device-connected",
};
interface PlanProps {
  view: ComputersView;
  devices: readonly DeviceInfo[];
  enabled: boolean;
  checking: boolean;
  onOffer(): void;
}
export function ComputerPlan({
  view,
  devices,
  enabled,
  checking,
  onOffer,
  now,
  switching,
  onSwitch,
  onOpen,
  onAccept,
  onBridge,
}: PlanProps & {
  now: number;
  switching: boolean;
  onSwitch(on: boolean): void;
  onOpen(id: string): void;
  onAccept(): void;
  onBridge(): void;
}) {
  const t = useT();
  const { thisMac: mac, computers, visitors } = view;
  const { navigate } = useSettingsNav();
  const mask = useId();
  const { ref, size } = usePlanSize();
  const previous = useRef<ReturnType<typeof computerLanes>>(new Map());
  const roads = computerLanes(computers, previous.current, checking);
  useLayoutEffect(() => {
    previous.current = roads;
  });
  const slots = laneSlots(computers, devices, enabled, roads);
  const live = mac.state === "reachable";
  const { lanes, gate, plateX } = planLayout(size?.width ?? 818, slots, size, live, checking);
  const say = thisMacSay(mac);
  const [hover, setHover] = useState<Lane | null>(null);
  const [focus, setFocus] = useState<Lane | null>(null);
  const hot = hover ?? focus;
  const active = (lane: Lane) => (hot === lane ? " is-hot" : "");
  const events = (lane: Lane) => ({
    "data-lane": lane,
    onPointerEnter: () => setHover(lane),
    onPointerLeave: () => setHover(null),
    onFocus: () => setFocus(lane),
    onBlur: () => setFocus(null),
  });
  const openSlot = (slot: PlanSlot, lane: Lane) => {
    switch (slot.kind) {
      case "computer":
        return onOpen(slot.item.id);
      case "device":
        return navigate(DESTINATION.usb);
      case "disabled":
        return navigate("computer/dispositivo/device-enabled");
      case "more":
        return navigate(lane === "usb" ? DESTINATION.usb : "computer/altri-computer/computer-detail");
      case "abbina":
        return onOffer();
      case "aggiungi":
        return onAccept();
    }
  };
  return (
    <div ref={ref} className={`cp-stage${hot ? " is-focus" : ""}${mac.state === "off" ? " is-off" : ""}`}>
      <svg className={`cp-wires${hot ? " is-focus" : ""}`} aria-hidden="true">
        <defs>
          <mask id={mask} maskUnits="userSpaceOnUse" x="0" y="0" width="100%" height="100%">
            <rect width="100%" height="100%" fill="white" />
            {lanes[1]!.wires.map(({ d }, j) => (
              <path key={j} d={d} stroke="black" strokeWidth="1.7" fill="none" />
            ))}
          </mask>
        </defs>
        {lanes.map(({ lane, wires, pulse }, row) => (
          <g key={lane} className={`cp-lane${active(lane)}`} data-lane={lane}>
            {wires.map(({ d, live }, j) => (
              <path key={j} d={d} className={`cp-wire is-${STYLE[lane]}${live ? "" : " is-quiet"}`} mask={lane === "bridge" ? `url(#${mask})` : undefined} />
            ))}
            {pulse && <Pulse key={checking ? "sweep" : "normal"} pulse={pulse} row={row} sweep={checking} />}
          </g>
        ))}
      </svg>
      <div className="cp-mac">
        <button
          type="button"
          className="cp-mac-hit"
          aria-label={t("settings.computer.plan.macLabel", { name: mac.name || t("settings.computer.mac.title"), state: say.word })}
          onClick={() => navigate("computer/questo-mac/computer-state")}
        >
          <span className="cp-mac-art">
            <Laptop look={macLook(mac)} />
          </span>
          <span className="cp-mac-name" title={mac.name}>
            {mac.name || t("settings.computer.mac.title")}
          </span>
          <span className="cp-mac-sub">
            {t("settings.computer.plan.thisMac")} <i className={`cp-dot is-${say.tone === "pending" ? "wait" : say.tone}`} />
            <b>{say.word}</b>
          </span>
        </button>
        <label className="st-glass cp-reach">
          {t("settings.computer.reachable")} <Switch label={t("settings.computer.reachable")} checked={mac.reachable} disabled={switching} onChange={onSwitch} />
        </label>
      </div>
      {lanes.map(({ lane, y }) => (
        <button
          key={lane}
          type="button"
          {...events(lane)}
          className={`cp-plate${live ? "" : " is-quiet"}${active(lane)}`}
          style={{ left: plateX, top: y - 11 }}
          onClick={() => navigate(DESTINATION[lane])}
        >
          {lane === "lan" ? (
            t("settings.computer.direct.label")
          ) : lane === "usb" ? (
            t("settings.computer.plan.usb")
          ) : (
            <>
              {t("settings.computer.bridge.label")}
              <span className="cp-long">&nbsp;{t("settings.computer.plan.encrypted")}</span>
            </>
          )}
        </button>
      ))}
      <button
        type="button"
        {...events("bridge")}
        className={`cp-gate ${!mac.bridge ? "is-warn" : live ? "is-live" : "is-quiet"}${active("bridge")}`}
        style={{ left: gate.left, top: gate.top }}
        onClick={onBridge}
        aria-label={t("settings.computer.plan.gate", { gate: gateLabel(mac) })}
        title={mac.bridge ?? undefined}
      >
        <Icon name="lock" />
      </button>
      <span
        data-lane="bridge"
        className={`cp-gate-label${mac.bridge ? "" : " is-warn"}${active("bridge")}`}
        style={{ left: gate.center, top: gate.labelTop, maxWidth: gate.labelWidth }}
      >
        <span>{gateLabel(mac)}</span>
      </span>
      <div className="cp-cards">
        {LANES.flatMap((lane, row) =>
          slots[lane].map((slot, col) => {
            const card = "item" in slot ? slot.item.id : slot.kind;
            const words = "item" in slot ? planCardWords(slot.item, now, checking) : null;
            const screen = slot.kind === "computer" && visitors.some((v) => v.id === slot.item.id && v.screen);
            const viewing = slot.kind === "computer" && slot.item.screen;
            const add = slot.kind === "abbina" || slot.kind === "aggiungi";
            const kind = add ? " is-add" : !words ? " is-more" : words.look === "off" || words.look === "unknown" || words.look === "removed" ? " is-dim" : "";
            const name =
              "item" in slot
                ? slot.item.name
                : slot.kind === "more"
                  ? t("settings.computer.plan.more", { count: slot.count })
                  : slot.kind === "disabled"
                    ? t("settings.computer.summary.deviceOff")
                    : slot.kind === "abbina"
                      ? t("settings.computer.plan.pair")
                      : t("settings.computer.tile.add");
            const hint =
              words?.when ??
              (slot.kind === "disabled"
                ? t("settings.computer.plan.enableTab")
                : slot.kind === "more"
                  ? lane === "usb"
                    ? t("settings.computer.plan.inDevice")
                    : t("settings.computer.plan.inOthers")
                  : slot.kind === "abbina"
                    ? t("settings.computer.plan.anotherComputer")
                    : t("settings.computer.plan.withCode"));
            const label = words
              ? [
                  t("settings.computer.plan.cardLabel", { name, state: hint ? `${words.road}, ${hint}` : words.road }),
                  screen ? t("settings.computer.plan.canScreen") : "",
                  slot.kind === "device" ? t("settings.computer.plan.openDevice") : t("settings.computer.plan.openDetails"),
                ]
                  .filter(Boolean)
                  .join(" ")
              : `${name}, ${hint}`;
            return (
              <button
                type="button"
                key={`${lane}-${card}`}
                data-card={card}
                {...events(lane)}
                style={{ gridRow: row + 1, gridColumn: col + 1 }}
                className={`cp-card${kind}${hot === lane ? " is-lane-hot" : ""}`}
                disabled={slot.kind === "abbina" && !canOffer(mac)}
                onClick={() => openSlot(slot, lane)}
                aria-label={label}
                title={name}
              >
                <span className="cp-card-art">
                  {slot.kind === "computer" ? (
                    <ComputerDrawing look={words!.look} />
                  ) : slot.kind === "device" || slot.kind === "disabled" ? (
                    <DeviceDrawing simulator={slot.kind === "device" && slot.item.kind === "simulator"} on={words?.look === "on"} />
                  ) : (
                    <Icon name={add ? "plus" : "more"} />
                  )}
                </span>
                <span className="cp-card-copy">
                  <span className="cp-card-name">{name}</span>
                  {words && (
                    <span className="cp-card-state">
                      <i className={`cp-dot is-${words.look === "version" ? "warn" : words.look === "removed" ? "bad" : words.look}`} />
                      {words.road}
                    </span>
                  )}
                  <span className="cp-card-when">{hint}</span>
                </span>
                {(screen || viewing) && (
                  <span
                    className={`cp-card-screen${viewing ? " is-live" : ""}`}
                    data-tip={viewing ? t("settings.computer.plan.watching", { name }) : t("settings.computer.plan.mayScreen", { name })}
                  >
                    <svg
                      width="14"
                      height="14"
                      viewBox="0 0 24 24"
                      aria-hidden="true"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <rect x="2.5" y="3.5" width="16" height="11.5" rx="2" />
                      <path d="M7.5 19h6" />
                      <path d="M14.2 11.2l7.3 2.9-3.1 1.2-1.3 3.2z" fill="currentColor" strokeWidth="1.2" />
                    </svg>
                  </span>
                )}
              </button>
            );
          }),
        )}
      </div>
    </div>
  );
}

const numbers = (s: string) => s.split(/(\d+)/).map((part, i) => (i % 2 ? <b key={i}>{part}</b> : part));
export function PlanDock({ view, devices, enabled, checking, onCheck, onOffer }: PlanProps & { onCheck(): void }) {
  const t = useT();
  const mac = view.thisMac;
  const summary = planSummary(mac, view.computers, devices, enabled, checking);
  return (
    <>
      <RoadMark road="bridge" size={17} />
      <span className="cp-sum" aria-live="polite" aria-atomic="true">
        <b>{summary.title}</b> <span className="cp-sep">·</span> {numbers(summary.detail)}
        {summary.adjective && <span className="cp-long"> {summary.adjective}</span>}
        {summary.tail && (
          <>
            {" "}
            <span className="cp-sep">·</span> {numbers(summary.tail)}
          </>
        )}
      </span>
      <span className="st-dock-space" />
      <Button className={checking ? "is-busy" : ""} icon="refresh" disabled={checking} onClick={onCheck}>
        {checking ? t("settings.computer.plan.checking") : t("settings.computer.fix.check")}
      </Button>
      <Button variant="primary" icon="plus" disabled={!canOffer(mac)} title={!canOffer(mac) ? offerSay(mac) : undefined} onClick={onOffer}>
        {t("settings.computer.plan.pair")}
      </Button>
    </>
  );
}
