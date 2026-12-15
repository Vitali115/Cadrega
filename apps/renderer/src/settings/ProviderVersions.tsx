import type { Client } from "@cadrega/client";
import type { ProviderVersion } from "@cadrega/contracts";
import { useEffect, useSyncExternalStore } from "react";
import { formatDate, t as translate, useT } from "../i18n";
import { providerUpdates } from "../notch/updates";
import { Button, Group, Row, Status } from "./controls";

function how(v: ProviderVersion, t: typeof translate) {
  if (v.via === "cadrega") return t("settings.providers.versions.viaCadrega");
  if (v.via === "self") return t("settings.providers.versions.viaSelf", { name: v.label });
  return t("settings.providers.versions.viaNone");
}

/** The same live versions as the island. The core throttles checks on open and on demand. */
export function ProviderVersions({ client }: { client: Client }) {
  const t = useT();
  const store = providerUpdates(client);
  const versions = useSyncExternalStore(store.versions.subscribe, store.versions.get, store.versions.get);
  useEffect(() => store.check(), [store]);
  const shown = versions?.versions.filter((v) => v.installed) ?? [];
  const checked = versions?.checkedAt ? formatDate(versions.checkedAt, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : null;
  return (
    <div data-setting="provider-versions">
      <Group
        title={t("settings.providers.versions.title")}
        description={checked ? t("settings.providers.versions.checkedAt", { date: checked }) : t("settings.providers.versions.description")}
        actions={
          <Button variant="ghost" icon="stRefresh" disabled={versions?.checking} onClick={() => store.check()}>
            {versions?.checking ? t("settings.providers.versions.checking") : t("settings.providers.versions.check")}
          </Button>
        }
      >
        {!shown.length && (
          <Row
            title={
              versions?.checking
                ? t("settings.providers.versions.checkingNow")
                : !versions
                  ? t("settings.providers.versions.unavailable")
                  : t("settings.providers.versions.none")
            }
          />
        )}
        {shown.map((v) => (
          <Row
            key={v.provider}
            title={v.label}
            description={
              v.newer
                ? t("settings.providers.versions.newer", { installed: v.installed ?? "", latest: v.latest ?? "", how: how(v, t) })
                : v.error
                  ? t("settings.providers.versions.failed", { installed: v.installed ?? "", error: v.error })
                  : v.installed ?? ""
            }
            control={
              v.newer ? (
                <Status tone="pending">{t("settings.providers.versions.updateAvailable")}</Status>
              ) : v.latest ? (
                <Status tone="on">{t("settings.providers.versions.upToDate")}</Status>
              ) : (
                <Status tone="off">{t("settings.providers.versions.notChecked")}</Status>
              )
            }
          />
        ))}
      </Group>
      <p className="st-foot">{t("settings.providers.versions.foot")}</p>
    </div>
  );
}
