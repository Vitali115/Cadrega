import { useEffect } from "react";
import type { Client } from "@cadrega/client";
import { useCell } from "../ui";
import {
  deviceStore,
  deviceSubtitle,
  preferredSimulator,
  simulators,
  usbIphones,
  toolchainRows,
  type DeviceStore,
  type DeviceStoreState,
} from "../device/deviceStore";
import { Button, Group, Row, Status, Switch } from "./controls";
import { useT } from "../i18n";

/**
 * Settings › Dispositivo: the tab on or off, the agents' access to the simulators (their own
 * consent), and the tools: what is installed, its versions, the last error, and «Installa /
 * Ripara strumenti». The same store as the tab (device/deviceStore.ts): a change here shows
 * there, and what an agent changes shows here.
 */
export function DeviceSettingsPanel({ client }: { client: Client }) {
  const store = deviceStore(client);
  const state = useCell(store.state);
  useEffect(() => store.watch(), [store]);
  return <DeviceSettingsView store={store} state={state} />;
}

/** Cable-connected phones, then the open/running simulators. Offer one to turn on when all are off. */
export function connectedDevices({ devices, status }: DeviceStoreState) {
  if (!status?.settings.enabled) return [];
  const sims = simulators(devices).filter((d) => d.state === "booted");
  const preferred = preferredSimulator(devices, status.openDeviceId);
  if (preferred && !sims.includes(preferred)) sims.unshift(preferred);
  return [...usbIphones(devices), ...sims];
}

export function DeviceSettingsView({ store, state }: { store: DeviceStore; state: DeviceStoreState }) {
  const t = useT();
  const status = state.status;
  const devices = connectedDevices(state);
  const enabled = !!status?.settings.enabled,
    agents = !!status?.settings.agentAccess,
    toolchain = status?.toolchain;
  const busy = state.busy === "settings" || state.busy === "setup";
  const supported = !!toolchain?.platformSupported;
  // One sentence around the tool's name, which stays as it is.
  const agentsTitle = t("settings.device.agents.title").split("{tool}");
  const setAgents = async (next: boolean) => {
    const done = await store.setSettings({ agentAccess: next });
    // The person just agreed to it: agent-device is installed now, not at an agent's first call.
    if (done && next && toolchain?.hubInstalled && !toolchain.agentDeviceInstalled) await store.setup();
  };
  return (
    <>
      {!status && state.error && (
        <Group>
          <Row
            title={t("settings.device.unreachable")}
            description={state.error}
            control={
              <Button onClick={() => void store.refresh({ list: true })} icon="stRefresh">
                {t("common.retry")}
              </Button>
            }
          />
        </Group>
      )}
      <Group title={t("settings.device.title")} description={t("settings.device.description")}>
        <Row
          id="device-enabled"
          title={t("settings.device.enable")}
          description={enabled ? t("settings.device.enableOn") : t("settings.device.enableOff")}
          disabled={!status || !supported}
          control={
            <Switch
              checked={enabled}
              label={t("settings.device.enable")}
              disabled={!status || !supported || busy}
              onChange={(next) =>
                void store.setSettings({ enabled: next }).then((done) => {
                  if (next && done) void store.refresh({ list: true });
                })
              }
            />
          }
        />
        <Row
          id="device-agents"
          title={
            // One piece of text: the row's title lays out its children side by side.
            <span>
              {agentsTitle[0]}
              <code className="st-device-code">cadrega_devices</code>
              {agentsTitle[1]}
            </span>
          }
          description={enabled ? t("settings.device.agents.on") : t("settings.device.enableFirst")}
          disabled={!enabled}
          control={<Switch checked={agents} label={t("settings.device.agents.label")} disabled={!enabled || busy} onChange={(next) => void setAgents(next)} />}
        />
      </Group>
      <Group title={t("settings.device.connected")}>
        <div id="device-connected" data-setting="device-connected" className="st-found-target">
          {devices.length ? (
            devices.map((device) => {
              const on = device.state === "booted";
              const simulator = device.kind === "simulator";
              return (
                <Row
                  key={device.id}
                  title={device.name}
                  description={simulator ? t("settings.device.simulator", { detail: deviceSubtitle(device) }) : deviceSubtitle(device)}
                  control={
                    simulator ? (
                      <Button
                        disabled={!!state.busy || device.state === "unavailable"}
                        onClick={() => (on ? void store.close(device.udid, true) : void store.open(device.udid))}
                      >
                        {on ? t("settings.device.turnOff") : t("settings.device.turnOn")}
                      </Button>
                    ) : (
                      <Status tone="on">{t("settings.device.plugged")}</Status>
                    )
                  }
                />
              );
            })
          ) : (
            <Row title={!enabled ? t("settings.device.notRead") : state.busy === "list" ? t("settings.device.reading") : t("settings.device.none")} />
          )}
        </div>
      </Group>
      <Group
        title={t("settings.device.tools")}
        description={t("settings.device.toolsSay")}
        actions={
          <Button
            variant="ghost"
            icon="stRefresh"
            aria-label={t("settings.device.recheck")}
            title={t("settings.device.recheck")}
            disabled={state.busy === "list"}
            onClick={() => void store.refresh({ list: true })}
          />
        }
      >
        {status ? (
          toolchainRows(status).map((row) => (
            <Row
              key={row.key}
              id={row.key === "hub" ? "device-tools" : undefined}
              title={row.title}
              description={row.detail}
              control={<Status tone={row.tone}>{row.value}</Status>}
            />
          ))
        ) : (
          <Row title={t("settings.device.tools")} description={state.error ? t("settings.device.notReadSay") : t("settings.device.reading")} />
        )}
        {(toolchain?.lastError || (state.error && status)) && (
          <Row title={t("settings.device.lastError")} description={<span className="st-device-error">{state.error ?? toolchain?.lastError}</span>} />
        )}
        <Row
          title={t("settings.device.setup")}
          description={!supported ? t("settings.device.setupUnsupported") : !enabled ? t("settings.device.enableFirst") : agents ? t("settings.device.setupSayAgents") : t("settings.device.setupSay")}
          control={
            <Button variant="primary" disabled={!enabled || !supported || busy} onClick={() => void store.setup()}>
              {state.busy === "setup" ? t("settings.device.installing") : t("settings.device.setup")}
            </Button>
          }
        />
      </Group>
    </>
  );
}
