import { useCallback, useEffect, useRef, useState } from "react";
import type { Client } from "@cadrega/client";
import type {
  MobilePushDevice, MobilePushResults, MobilePushSettingsPatch, NotificationSettings,
} from "@cadrega/contracts";
import { t, useT } from "../i18n";
import { Advanced, Button, Dialog, Group, Row, Switch } from "./controls";
import { CATEGORY_ROWS, PHONE_ROWS, phoneState, type PhoneStatus } from "./notificationRows";
import { computersBridge } from "./computersScene";

interface Phone {
  device: MobilePushDevice;
  name: string;
  status?: PhoneStatus;
}
type Change = MobilePushSettingsPatch | "remove";

export async function readPhones(client: Client): Promise<Phone[]> {
  const result = await client.request<MobilePushResults["mobile.push.devices"]>({ method: "mobile.push.devices" });
  if (!result.ok) throw new Error("unavailable");
  if (!result.devices.length) return [];
  const [{ mobile }, names] = await Promise.all([
    client.request<{ mobile?: Record<number, PhoneStatus> }>({ method: "notifications.settings.read" }),
    computersBridge()?.view().catch(() => undefined),
  ]);
  return result.devices.map((device, index) => ({
    device, status: mobile?.[device.revision],
    name: names?.visitors.find(v => v.id === device.peerPin)?.name || "iPhone " + (index + 1),
  }));
}

export async function changePhone(client: Client, device: MobilePushDevice, change: Change) {
  const target = { installationId: device.installationId, expectedRevision: device.revision };
  return change === "remove"
    ? client.request<MobilePushResults["mobile.push.remove"]>({ method: "mobile.push.remove", ...target })
    : client.request<MobilePushResults["mobile.push.configure"]>({ method: "mobile.push.configure", ...target, patch: change });
}

export function MobileNotificationSettings({ client, settings, now }: { client: Client; settings: NotificationSettings; now: number }) {
  // Drawn again when the language changes; its callbacks read the words when they speak.
  useT();
  const [phones, setPhones] = useState<Phone[]>(), [remove, setRemove] = useState<Phone>();
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const writing = useRef(false), generation = useRef(0);

  const refresh = useCallback(async (message = "") => {
    if (writing.current) return;
    const request = ++generation.current;
    try {
      const current = await readPhones(client);
      if (request === generation.current) {
        setPhones(current);
        setError(message);
      }
    } catch {
      if (request === generation.current) {
        setPhones(undefined);
        setError(t("settings.notifications.phone.error.read"));
      }
    }
  }, [client]);

  useEffect(() => {
    const load = () => { void refresh(); };
    load();
    window.addEventListener("focus", load);
    return () => {
      ++generation.current;
      window.removeEventListener("focus", load);
    };
  }, [refresh, now]);

  async function save(phone: Phone, change: Change) {
    if (writing.current) return;
    writing.current = true;
    ++generation.current;
    setBusy(true);
    let message = "";
    try {
      const result = await changePhone(client, phone.device, change);
      if (!result.ok) message = t(result.code === "stale"
        ? "settings.notifications.phone.error.stale"
        : change === "remove" ? "settings.notifications.phone.error.remove" : "settings.notifications.phone.error.save");
    } catch { message = t("settings.notifications.phone.error.unconfirmed"); }
    writing.current = false;
    setRemove(undefined);
    await refresh(message);
    setBusy(false);
  }

  return (
    <Group title={t("settings.notifications.phone.title")} plain
      description={t("settings.notifications.phone.description")}
      actions={<Button disabled={busy} onClick={() => void refresh()}>{t("settings.notifications.phone.refresh")}</Button>}
    >
      {error && <div role="alert" className="st-notice">{error}</div>}
      {!phones && !error && <div className="st-empty">{t("settings.notifications.phone.loading")}</div>}
      {phones?.length === 0 && <EmptyPhones />}
      {phones?.map(phone => (
        <PhoneRows key={phone.device.installationId} phone={phone} desktop={settings} now={now} busy={busy}
          configure={patch => void save(phone, patch)} remove={() => setRemove(phone)} />
      ))}
      {remove && (
        <Dialog title={t("settings.notifications.phone.remove.title", { name: remove.name })}
          description={t("settings.notifications.phone.remove.description")}
          busy={busy} onCancel={() => setRemove(undefined)} onSubmit={() => void save(remove, "remove")}
          actions={<>
            <Button disabled={busy} onClick={() => setRemove(undefined)}>{t("common.cancel")}</Button>
            <Button variant="danger" type="submit" disabled={busy}>{t("settings.notifications.phone.remove")}</Button>
          </>}
        />
      )}
    </Group>
  );
}

export function EmptyPhones() {
  return (
    <div className="st-card">
      <Row title={t("settings.notifications.phone.empty.title")} description={t("settings.notifications.phone.empty.description")} />
    </div>
  );
}

export function PhoneRows({ phone, desktop, now, busy, configure, remove }: {
  phone: Phone; desktop: NotificationSettings; now: number; busy: boolean;
  configure: (patch: MobilePushSettingsPatch) => void; remove: () => void;
}) {
  const { device, name, status } = phone;
  const { enabled, categories } = device.settings;
  const { verified, state, reason, last } = phoneState(device, desktop, now, status);
  const row = ({ id, title, desktop: category, future }: (typeof PHONE_ROWS)[number]) => {
    const disabled = busy || !verified || !enabled || !!future;
    const description = future ? t("settings.notifications.phone.future") : category && !desktop.categories[category]
      ? t("settings.notifications.phone.suspended", { category: CATEGORY_ROWS.find(r => r.id === category)?.title ?? category })
      : id === "botRing" ? t("settings.notifications.phone.botRing") : undefined;
    return (
      <Row key={id} sub title={title} description={description} disabled={disabled}
        control={<Switch label={t("settings.notifications.phone.switch", { category: title, name })} disabled={disabled} checked={categories[id]}
          onChange={next => configure({ categories: { [id]: next } })} />} />
    );
  };
  return (
    <div className="st-card st-nt-provider">
      <Row title={name} description={[state, reason].filter(Boolean).join(" · ")}
        control={<Switch label={t("settings.notifications.phone.master", { name })} checked={enabled} disabled={busy || (!verified && !enabled)}
          onChange={next => configure({ enabled: next })} />} />
      {PHONE_ROWS.slice(0, 4).map(row)}
      <Advanced title={t("settings.notifications.phone.more.title")} variant="row" hint={t("settings.notifications.phone.more.hint")}>
        {PHONE_ROWS.slice(4).map(row)}
      </Advanced>
      <Row title={t("settings.notifications.phone.lastTitle")} description={last} control={<>
        <Button disabled={!enabled || busy} onClick={() => configure({ enabled: false })}>{t("settings.notifications.phone.disable")}</Button>
        <Button disabled={busy} variant="ghost" onClick={remove}>{t("settings.notifications.phone.remove")}</Button>
      </>} />
    </div>
  );
}
