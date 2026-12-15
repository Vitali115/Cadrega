import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Client } from "@cadrega/client";
import type { DeviceInfo, DeviceStatus, DeviceUsbDeployResult } from "@cadrega/contracts";
import { CxMenu, useCxMenu, type CxItem } from "../CxMenu";
import { useT } from "../i18n";
import { Icon, useCell } from "../ui";
import { settingsOpener } from "../settings/settingsOpener";
import { DeviceStreamView } from "./DeviceStreamView";
import { readDeviceView, writeDeviceView, type DeviceView } from "./deviceView";
import { checkDeployForm, checkDeviceUrl, screenshotName } from "./deviceForms";
import {
  deviceErrorText,
  deviceStore,
  devicePhase,
  deviceSubtitle,
  iphones,
  networkIphones,
  preferredSimulator,
  simulators,
  usbIphones,
  type DeviceStore,
  type DeviceStoreState,
} from "./deviceStore";
import "./device.css";

/**
 * The Dispositivo tab: this Mac's iOS Simulators, live, beside the chat (docs: Fase A). First the
 * consent and the install of its one tool, then a simulator to open, its screen to touch and type
 * on, the controls of its rail, and «Installa sul mio iPhone» for a USB iPhone. What an agent
 * opens or closes shows here too (the `device` push). `active` false (the tab parked) stops the
 * stream; the simulator stays as it is.
 */
export default function DevicePanel({ client, active = true }: { client: Client; active?: boolean }) {
  const store = deviceStore(client);
  const state = useCell(store.state);
  // Follows the core's pushes while the tab exists; reads the status at once.
  useEffect(() => store.watch(), [store]);
  const phase = devicePhase(state);
  return (
    <div className="dv-panel" data-phase={phase}>
      {phase === "ready" ? (
        <DeviceWorkbench store={store} state={state} status={state.status!} active={active} />
      ) : (
        <div className="dv-scroll">
          <DeviceGate store={store} state={state} phase={phase} />
        </div>
      )}
    </div>
  );
}

/** Everything before a simulator can show: the reasons it cannot, the consent, the install. */
export function DeviceGate({ store, state, phase }: { store: DeviceStore; state: DeviceStoreState; phase: ReturnType<typeof devicePhase> }) {
  const t = useT();
  const [agents, setAgents] = useState(false);
  const toolchain = state.status?.toolchain;
  if (phase === "loading")
    return (
      <div className="dv-card is-quiet" role="status">
        <span className="dv-spinner" aria-hidden="true" />
        <p>{t("device.gate.loading")}</p>
      </div>
    );
  if (phase === "unavailable")
    return (
      <DeviceNotice icon="alert" title={t("device.gate.unavailableTitle")} actions={<button type="button" className="dv-button" onClick={() => void store.refresh({ list: true })}>{t("common.retry")}</button>}>
        <p>{state.error}</p>
      </DeviceNotice>
    );
  if (phase === "unsupported")
    return (
      <DeviceNotice icon="codexDevice" title={t("device.gate.unsupportedTitle")}>
        <p>{t("device.gate.unsupportedBody")}</p>
      </DeviceNotice>
    );
  if (phase === "noXcode")
    return (
      <DeviceNotice
        icon="codexDevice"
        title={t("device.gate.noXcodeTitle")}
        actions={<button type="button" className="dv-button" onClick={() => void store.refresh({ list: true })}><Icon name="refresh" />{t("device.gate.recheck")}</button>}
      >
        <p>{t("device.gate.noXcodeIntro")}</p>
        <ol className="dv-steps">
          <li>{t("device.gate.noXcodeStep1")}</li>
          <li>{t("device.gate.noXcodeStep2")} (<code>simctl</code>, <code>devicectl</code>).</li>
          <li>{t("device.gate.noXcodeStep3")}</li>
        </ol>
      </DeviceNotice>
    );
  if (phase === "installing")
    return (
      <div className="dv-card" role="status" aria-live="polite">
        <div className="dv-card-head">
          <span className="dv-spinner" aria-hidden="true" />
          <h2>{t("device.gate.installingTitle")}</h2>
        </div>
        <p className="dv-muted">
          {t("device.gate.installingPrefix")} <code>expo-device-hub</code>
          {state.status?.settings.agentAccess ? <> {t("device.gate.and")} <code>agent-device</code></> : null} {t("device.gate.installingSuffix")}
        </p>
      </div>
    );
  // The consent: off, or on without its tool.
  const enabled = !!state.status?.settings.enabled;
  const busy = state.busy === "settings" || state.busy === "setup";
  return (
    <div className="dv-card dv-consent">
      <div className="dv-consent-mark" aria-hidden="true">
        <Icon name="codexDevice" />
      </div>
      <h2>{t("device.consent.title")}</h2>
      <p className="dv-lead">{t("device.consent.lead")}</p>
      <div className="dv-facts">
        <div className="dv-fact">
          <Icon name="download" />
          <div>
            <strong>{t("device.consent.pinnedTitle")}</strong>
            <span>
              {t("device.consent.pinnedPrefix")} <code>expo-device-hub</code>{toolchain?.hubVersion ? ` ${toolchain.hubVersion}` : ""} {t("device.consent.pinnedSuffix")}
            </span>
          </div>
        </div>
        <div className="dv-fact">
          <Icon name="lock" />
          <div>
            <strong>{t("device.consent.localTitle")}</strong>
            <span>{t("device.consent.localPrefix")} <code>127.0.0.1</code>{t("device.consent.localSuffix")}</span>
          </div>
        </div>
        <div className="dv-fact">
          <Icon name="shield" />
          <div>
            <strong>{t("device.consent.noShellTitle")}</strong>
            <span>{t("device.consent.noShellBody")}</span>
          </div>
        </div>
      </div>
      <label className="dv-optin">
        <input type="checkbox" checked={agents} disabled={busy} onChange={(event) => setAgents(event.target.checked)} />
        <span>
          <strong>{t("device.consent.agentsTitlePrefix")} (MCP <code>cadrega_devices</code>)</strong>
          <span>{t("device.consent.agentsBodyPrefix")} <code>agent-device</code>{t("device.consent.agentsBodySuffix")}</span>
        </span>
      </label>
      {(state.error || toolchain?.lastError) && (
        <p className="dv-error" role="alert">
          {state.error ?? toolchain?.lastError}
        </p>
      )}
      <div className="dv-actions">
        <button
          type="button"
          className="dv-button is-primary"
          disabled={busy}
          onClick={() => void store.enableAndSetup(agents ? { agentAccess: true } : {})}
        >
          {busy ? <span className="dv-spinner is-small" aria-hidden="true" /> : <Icon name="codexDevice" />}
          {enabled ? t("device.consent.installButton") : t("device.consent.enableAndInstallButton")}
        </button>
      </div>
    </div>
  );
}

function DeviceNotice({ icon, title, children, actions }: { icon: string; title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="dv-card dv-notice">
      <div className="dv-card-head">
        <Icon name={icon} />
        <h2>{title}</h2>
      </div>
      <div className="dv-muted">{children}</div>
      {actions && <div className="dv-actions">{actions}</div>}
    </div>
  );
}

type Shot = { url: string; name: string; blob: Blob };
type OpenDevice = Pick<DeviceInfo, "udid" | "name"> & { model?: string };

/** A ready Dispositivo: the picker and its buttons, the screen and its rail. */
function DeviceWorkbench({ store, state, status, active }: { store: DeviceStore; state: DeviceStoreState; status: DeviceStatus; active: boolean }) {
  const t = useT();
  const sims = simulators(state.devices),
    phones = iphones(state.devices);
  const [chosen, setChosen] = useState<string | null>(null);
  // An agent (or another window) opened another simulator: the picker follows it.
  useEffect(() => {
    if (status.openDeviceId) setChosen(status.openDeviceId);
  }, [status.openDeviceId]);
  const selected = sims.find((d) => d.udid === chosen) ?? preferredSimulator(state.devices, status.openDeviceId);
  const openId = status.openDeviceId && status.stream ? status.openDeviceId : null;
  // The open simulator, shown at once even before the list says its name.
  const open: OpenDevice | null = openId ? (sims.find((d) => d.udid === openId) ?? { udid: openId, name: t("device.simulatorFallback") }) : null;
  const isOpen = !!selected && openId === selected.udid;
  const picker = useCxMenu();
  const [installing, setInstalling] = useState<{ udid?: string } | null>(null);
  const [shot, setShot] = useState<Shot | null>(null);
  // 2D or 3D, as it was last chosen in any Dispositivo tab of this Mac's Cadrega.
  const [view, setView] = useState<DeviceView>(readDeviceView);
  const choose = (next: DeviceView) => {
    setView(next);
    writeDeviceView(next);
  };
  // Why 3D is not shown though chosen (MJPEG frames, no GPU): said on the switch.
  const [no3d, setNo3d] = useState<string | null>(null);
  // A screenshot's object URL lives as long as its toast.
  useEffect(() => () => {
    if (shot) URL.revokeObjectURL(shot.url);
  }, [shot]);

  const items: CxItem[] = [
    { kind: "heading", key: "h-sim", label: t("device.menu.simulatorsHeading") },
    ...(sims.length
      ? sims.map((d): CxItem => ({
          key: d.udid,
          label: d.name,
          icon: "codexDevice",
          trailing: <span className="dv-menu-sub">{deviceSubtitle(d)}</span>,
          checked: d.udid === selected?.udid,
          disabled: d.state === "unavailable",
          onSelect: () => setChosen(d.udid),
        }))
      : [{ key: "none", label: t("device.menu.noSimulators"), disabled: true } satisfies CxItem]),
    { kind: "separator", key: "s" },
    { kind: "heading", key: "h-usb", label: t("device.menu.iphonesHeading") },
    ...(phones.length
      ? phones.map((d): CxItem => ({
          key: d.udid,
          label: d.name,
          icon: "deviceUsb",
          trailing: <span className="dv-menu-sub">{deviceSubtitle(d)}</span>,
          onSelect: () => setInstalling({ udid: d.udid }),
        }))
      : [{ key: "no-usb", label: t("device.menu.noUsbIphones"), disabled: true } satisfies CxItem]),
  ];

  const busy = state.busy;
  const openSettings = settingsOpener();
  return (
    <>
      <header className="dv-head">
        <button
          type="button"
          className={`dv-picker${picker.anchor ? " is-open" : ""}`}
          aria-haspopup="menu"
          aria-expanded={!!picker.anchor}
          onClick={(event) => picker.toggle(event.currentTarget)}
          disabled={!state.listed && busy === "list"}
        >
          <Icon name="codexDevice" />
          <span className="dv-picker-copy">
            <span className="dv-picker-name">{selected?.name ?? (state.listed ? t("device.picker.none") : t("device.picker.loading"))}</span>
            {selected && <span className="dv-picker-sub">{deviceSubtitle(selected)}</span>}
          </span>
          <Icon name="stChevronDown" />
        </button>
        {picker.anchor && <CxMenu anchor={picker.anchor} items={items} label={t("device.menu.label")} onClose={picker.close} width={300} />}
        <span className="dv-head-space" />
        <button
          type="button"
          className="dv-icon-button"
          aria-label={t("device.action.refreshList")}
          data-tip={t("device.action.refreshList")}
          disabled={busy === "list"}
          onClick={() => void store.list()}
        >
          <Icon name="refresh" />
        </button>
        {selected &&
          (isOpen ? (
            <>
              <button type="button" className="dv-button" disabled={!!busy} onClick={() => void store.close(selected.udid)} data-tip={t("device.action.closeStreamTip")}>
                {t("common.close")}
              </button>
              <button type="button" className="dv-button is-danger" disabled={!!busy} onClick={() => void store.close(selected.udid, true)} data-tip={t("device.action.shutdownTip")}>
                <Icon name="power" />
                {t("device.action.shutdown")}
              </button>
            </>
          ) : (
            <>
              {selected.state === "booted" && (
                <button type="button" className="dv-icon-button" aria-label={t("device.action.shutdown")} data-tip={t("device.action.shutdownTip")} disabled={!!busy} onClick={() => void store.close(selected.udid, true)}>
                  <Icon name="power" />
                </button>
              )}
              <button type="button" className="dv-button is-primary" disabled={!!busy || selected.state === "unavailable"} onClick={() => void store.open(selected.udid)}>
                {busy === "open" ? <span className="dv-spinner is-small" aria-hidden="true" /> : <Icon name="play" />}
                {selected.state === "booted" ? t("common.open") : t("device.action.bootAndOpen")}
              </button>
            </>
          ))}
        {open && status.stream && (
          <div className="dv-seg" role="radiogroup" aria-label={t("device.view.groupAria")} data-tip={view === "3d" && no3d ? no3d : undefined}>
            {(["2d", "3d"] as const).map((option) => (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={view === option}
                className={`dv-seg-button${view === option ? " is-on" : ""}${option === "3d" && view === "3d" && no3d ? " is-held" : ""}`}
                onClick={() => choose(option)}
              >
                {option === "2d" ? "2D" : "3D"}
              </button>
            ))}
          </div>
        )}
        {openSettings && (
          <button type="button" className="dv-icon-button" aria-label={t("device.action.settings")} data-tip={t("device.action.settings")} onClick={() => openSettings("device")}>
            <Icon name="settings" />
          </button>
        )}
      </header>
      {state.error && (
        <div className="dv-banner" role="alert">
          <Icon name="alert" />
          <span>{state.error}</span>
          <button type="button" className="dv-icon-button" aria-label={t("device.action.dismissAlert")} onClick={() => store.clearError()}>
            <Icon name="close" />
          </button>
        </div>
      )}
      {!!state.warnings.length && (
        <div className="dv-warnings">
          {state.warnings.map((warning) => (
            <p key={warning}>{warning}</p>
          ))}
        </div>
      )}
      <div className="dv-body">
        {open && status.stream ? (
          <>
            <DeviceStreamView
              key={open.udid}
              deviceId={open.udid}
              deviceName={open.name}
              stream={status.stream}
              renewTicket={(deviceId) => store.rpc.ticket(deviceId)}
              active={active}
              view={view}
              model={open.model}
              on3dState={setNo3d}
            />
            <DeviceRail store={store} device={open} busy={busy === "action"} onShot={setShot} onInstall={() => setInstalling({})} />
          </>
        ) : (
          <div className="dv-empty">
            <div className="dv-empty-mark" aria-hidden="true">
              <Icon name="codexDevice" />
            </div>
            {busy === "open" ? (
              <p role="status">{selected ? t("device.empty.booting", { name: selected.name }) : t("device.empty.bootingGeneric")}</p>
            ) : selected ? (
              <>
                <p>
                  {selected.state === "booted" ? t("device.empty.statusBooted", { name: selected.name }) : t("device.empty.statusShutdown", { name: selected.name })}
                </p>
                <button type="button" className="dv-button is-primary" disabled={!!busy || selected.state === "unavailable"} onClick={() => void store.open(selected.udid)}>
                  <Icon name="play" />
                  {selected.state === "booted" ? t("device.empty.openNamed", { name: selected.name }) : t("device.empty.bootAndOpenNamed", { name: selected.name })}
                </button>
              </>
            ) : state.listed ? (
              <p>{t("device.empty.noSimulators")}</p>
            ) : (
              <p role="status">{t("device.empty.loading")}</p>
            )}
            <button type="button" className="dv-link" onClick={() => setInstalling({})}>
              <Icon name="deviceUsb" />
              {t("device.action.installOnIphoneEllipsis")}
            </button>
          </div>
        )}
      </div>
      {shot && <ShotToast shot={shot} onClose={() => setShot(null)} />}
      {installing && (
        <InstallSheet
          store={store}
          phones={phones}
          initial={installing.udid}
          onRefresh={() => void store.list()}
          listing={busy === "list"}
          onClose={() => setInstalling(null)}
        />
      )}
    </>
  );
}

/** The controls beside the screen, each an action the core runs on that simulator. */
function DeviceRail({
  store,
  device,
  busy,
  onShot,
  onInstall,
}: {
  store: DeviceStore;
  device: OpenDevice;
  busy: boolean;
  onShot: (shot: Shot) => void;
  onInstall: () => void;
}) {
  const t = useT();
  // What the simulator was last set to from here (simctl does not say it).
  const [dark, setDark] = useState(false);
  const [asking, setAsking] = useState(false);
  const [url, setUrl] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);
  const urlBox = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (asking) urlBox.current?.focus();
  }, [asking]);
  const run = (action: Parameters<DeviceStore["action"]>[1]) => store.action(device.udid, action);
  const screenshot = async () => {
    const result = await run({ type: "screenshot" });
    if (!result?.screenshotBase64) return;
    const bytes = Uint8Array.from(atob(result.screenshotBase64), (c) => c.charCodeAt(0));
    const blob = new Blob([bytes], { type: "image/png" });
    onShot({ url: URL.createObjectURL(blob), name: screenshotName(device.name, new Date()), blob });
  };
  const openUrl = async () => {
    const checked = checkDeviceUrl(url);
    if (!checked.ok) {
      setUrlError(checked.error);
      return;
    }
    setUrlError(null);
    const result = await run({ type: "openUrl", url: checked.url });
    if (result) {
      setAsking(false);
      setUrl("");
    }
  };
  const tools: { key: string; icon: string; label: string; act: () => void; pressed?: boolean }[] = [
    { key: "home", icon: "deviceHome", label: t("device.rail.home"), act: () => void run({ type: "home" }) },
    { key: "rotate", icon: "deviceRotate", label: t("device.rail.rotate"), act: () => void run({ type: "rotate" }) },
    {
      key: "appearance",
      icon: dark ? "sun" : "moon",
      label: dark ? t("device.rail.lightTheme") : t("device.rail.darkTheme"),
      pressed: dark,
      act: () => {
        const next = !dark;
        void run({ type: "appearance", mode: next ? "dark" : "light" }).then((result) => {
          if (result) setDark(next);
        });
      },
    },
    { key: "shake", icon: "deviceShake", label: t("device.rail.shake"), act: () => void run({ type: "shake" }) },
    { key: "screenshot", icon: "deviceCamera", label: t("device.rail.screenshot"), act: () => void screenshot() },
    { key: "url", icon: "link", label: t("device.rail.openUrl"), pressed: asking, act: () => setAsking((a) => !a) },
  ];
  return (
    <div className="dv-rail-wrap">
      <nav className="dv-rail" aria-label={t("device.rail.controlsAria", { device: device.name })}>
        {tools.map((tool) => (
          <button
            key={tool.key}
            type="button"
            className="dv-rail-button"
            aria-label={tool.label}
            data-tip={tool.label}
            data-tip-place="left"
            aria-pressed={tool.pressed}
            disabled={busy && tool.key !== "url"}
            onClick={tool.act}
          >
            <Icon name={tool.icon} />
          </button>
        ))}
        <span className="dv-rail-rule" aria-hidden="true" />
        <button type="button" className="dv-rail-button" aria-label={t("device.action.installOnIphone")} data-tip={t("device.action.installOnIphone")} data-tip-place="left" onClick={onInstall}>
          <Icon name="deviceUsb" />
        </button>
      </nav>
      {asking && (
        <form
          className="dv-pop"
          role="dialog"
          aria-label={t("device.urlDialog.aria")}
          onSubmit={(event) => {
            event.preventDefault();
            void openUrl();
          }}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            setAsking(false);
          }}
        >
          <label className="dv-field-label" htmlFor="dv-url">
            {t("device.urlDialog.label")}
          </label>
          <input
            id="dv-url"
            ref={urlBox}
            className="dv-input"
            value={url}
            placeholder={t("device.urlDialog.placeholder")}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            onChange={(event) => setUrl(event.target.value)}
          />
          {urlError && <p className="dv-error">{urlError}</p>}
          <div className="dv-actions">
            <button type="button" className="dv-button" onClick={() => setAsking(false)}>
              {t("common.cancel")}
            </button>
            <button type="submit" className="dv-button is-primary" disabled={busy}>
              {t("common.open")}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

function ShotToast({ shot, onClose }: { shot: Shot; onClose: () => void }) {
  const t = useT();
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": shot.blob })]);
      setCopied("yes");
    } catch {
      setCopied("no");
    }
  };
  return (
    <div className="dv-toast" role="dialog" aria-label={t("device.shot.aria")}>
      <img src={shot.url} alt={t("device.shot.aria")} className="dv-toast-image" />
      <div className="dv-toast-copy">
        <strong>{t("device.rail.screenshot")}</strong>
        <span className="dv-muted">{copied === "yes" ? t("device.shot.copied") : copied === "no" ? t("device.shot.copyFailed") : shot.name}</span>
        <div className="dv-actions">
          <button type="button" className="dv-button" onClick={() => void copy()}>
            <Icon name="copy" />
            {t("common.copy")}
          </button>
          <a className="dv-button" href={shot.url} download={shot.name}>
            <Icon name="download" />
            {t("device.shot.savePng")}
          </a>
        </div>
      </div>
      <button type="button" className="dv-icon-button dv-toast-close" aria-label={t("common.close")} onClick={onClose}>
        <Icon name="close" />
      </button>
    </div>
  );
}

/**
 * «Installa sul mio iPhone»: a build (.app or .ipa) onto an iPhone plugged in by USB, launched
 * after when asked. Only those are offered: one devicectl reaches over the network is said, with
 * the cable to plug in (the core refuses it too).
 */
export function InstallSheet({
  store,
  phones,
  initial,
  listing,
  onRefresh,
  onClose,
}: {
  store: DeviceStore;
  phones: readonly DeviceInfo[];
  initial?: string;
  listing: boolean;
  onRefresh: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const usable = useMemo(() => usbIphones(phones), [phones]);
  const wireless = useMemo(() => networkIphones(phones), [phones]);
  // A phone named from the menu is taken only when it can be installed on.
  const [udid, setUdid] = useState(() => (initial && usable.some((p) => p.udid === initial) ? initial : (usable[0]?.udid ?? "")));
  useEffect(() => {
    if (!usable.some((p) => p.udid === udid) && usable[0]) setUdid(usable[0].udid);
  }, [udid, usable]);
  const [appPath, setAppPath] = useState("");
  const [bundleId, setBundleId] = useState("");
  const [launch, setLaunch] = useState(true);
  const [problem, setProblem] = useState<{ field?: string; text: string } | null>(null);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState<DeviceUsbDeployResult | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const pathOf = (file: File | undefined) => (file ? window.cadregaDesktop?.pathForFile?.(file) || "" : "");
  const canPick = typeof window !== "undefined" && !!window.cadregaDesktop?.pathForFile && !window.cadregaDesktop?.computer;

  const submit = async () => {
    const checked = checkDeployForm({ udid, appPath, bundleId, launch });
    if (!checked.ok) {
      setProblem({ field: checked.field, text: checked.error });
      return;
    }
    setProblem(null);
    setDone(null);
    setRunning(true);
    try {
      setDone(await store.deployUsb(checked.request));
    } catch (error) {
      setProblem({ text: deviceErrorText(error) });
    } finally {
      setRunning(false);
    }
  };

  return (
    <div
      className="dv-scrim"
      onPointerDown={(event) => {
        if (!running && event.target === event.currentTarget) onClose();
      }}
    >
      <form
        className="dv-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={t("device.action.installOnIphone")}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.stopPropagation();
          if (!running) onClose();
        }}
      >
        <h2>{t("device.action.installOnIphone")}</h2>
        {!usable.length ? (
          <div className="dv-sheet-help">
            {wireless.length ? (
              <p className="dv-note" role="note">
                {wireless.length === 1 ? t("device.install.wirelessSingle", { name: wireless[0]!.name }) : t("device.install.wirelessMultiple")}
              </p>
            ) : null}
            <p>{t("device.install.noUsbIntro")}</p>
            <ol className="dv-steps">
              <li>{t("device.install.step1")}</li>
              <li>{t("device.install.step2")}</li>
              <li>{t("device.install.step3")}</li>
            </ol>
            <button type="button" className="dv-button" disabled={listing} onClick={onRefresh}>
              {listing ? <span className="dv-spinner is-small" aria-hidden="true" /> : <Icon name="refresh" />}
              {t("device.install.searchAgain")}
            </button>
          </div>
        ) : (
          <>
            <label className="dv-field">
              <span className="dv-field-label">iPhone</span>
              <select className="dv-input" value={udid} onChange={(event) => setUdid(event.target.value)} aria-invalid={problem?.field === "udid"}>
                {usable.map((phone) => (
                  <option key={phone.udid} value={phone.udid}>
                    {phone.name} — {deviceSubtitle(phone)}
                  </option>
                ))}
              </select>
              {wireless.length ? <span className="dv-field-hint">{t("device.install.wirelessHint")}</span> : null}
            </label>
            <div className="dv-field">
              <label className="dv-field-label" htmlFor="dv-app-path">
                {t("device.install.buildLabel")}
              </label>
              <div
                className="dv-path"
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault();
                  const path = pathOf(event.dataTransfer.files[0]);
                  if (path) setAppPath(path);
                }}
              >
                <input
                  id="dv-app-path"
                  className="dv-input"
                  value={appPath}
                  placeholder="/Users/…/Build/Products/Debug-iphoneos/App.app"
                  spellCheck={false}
                  aria-invalid={problem?.field === "appPath"}
                  onChange={(event) => setAppPath(event.target.value)}
                />
                {canPick && (
                  <>
                    <button type="button" className="dv-button" onClick={() => picker.current?.click()}>
                      {t("device.install.chooseFile")}
                    </button>
                    <input
                      ref={picker}
                      type="file"
                      accept=".ipa,.app"
                      hidden
                      onChange={(event) => {
                        const path = pathOf(event.target.files?.[0]);
                        if (path) setAppPath(path);
                        event.target.value = "";
                      }}
                    />
                  </>
                )}
              </div>
              <span className="dv-field-hint">{t("device.install.buildHint")}</span>
            </div>
            <label className="dv-field">
              <span className="dv-field-label">{t("device.install.bundleIdLabel")}</span>
              <input
                className="dv-input"
                value={bundleId}
                placeholder={t("device.install.bundleIdPlaceholder")}
                spellCheck={false}
                autoCapitalize="off"
                aria-invalid={problem?.field === "bundleId"}
                onChange={(event) => setBundleId(event.target.value)}
              />
            </label>
            <label className={`dv-check${bundleId.trim() ? "" : " is-disabled"}`}>
              <input type="checkbox" checked={launch && !!bundleId.trim()} disabled={!bundleId.trim()} onChange={(event) => setLaunch(event.target.checked)} />
              <span>{bundleId.trim() ? t("device.install.launchAfter") : t("device.install.launchAfterNeedsBundleId")}</span>
            </label>
          </>
        )}
        {running && (
          <p className="dv-progress" role="status">
            <span className="dv-spinner is-small" aria-hidden="true" />
            {t("device.install.progress")}
          </p>
        )}
        {problem && (
          <p className="dv-error" role="alert">
            {problem.text}
          </p>
        )}
        {done && (
          <div className="dv-success" role="status">
            <Icon name="checkCircle" />
            <span>
              {done.launched
                ? done.bundleId
                  ? t("device.install.doneLaunchedBundle", { bundleId: done.bundleId })
                  : t("device.install.doneLaunched")
                : done.bundleId
                  ? t("device.install.doneBundle", { bundleId: done.bundleId })
                  : t("device.install.done")}
            </span>
            {done.output && <pre className="dv-output">{done.output}</pre>}
          </div>
        )}
        <div className="dv-actions">
          <button type="button" className="dv-button" disabled={running} onClick={onClose}>
            {done ? t("common.done") : t("common.cancel")}
          </button>
          {!!usable.length && (
            <button type="submit" className="dv-button is-primary" disabled={running}>
              <Icon name="deviceUsb" />
              {t("device.install.submit")}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
