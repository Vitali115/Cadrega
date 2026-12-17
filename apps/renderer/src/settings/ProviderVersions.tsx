import type { Client } from "@cadrega/client";
import { useEffect } from "react";
import { formatDate, tPlural, useT } from "../i18n";
import { providerUpdates } from "../notch/updates";
import { Icon, useCell } from "../ui";
import { cliUsable, useProviderSetup } from "./cliParts";
import { ProviderVersionRow } from "./ProviderRows";

/**
 * Settings › Provider e modelli › Versioni: the same live versions as the island, in two cards,
 * «CLI installate» and «Non installate», one line per command (ProviderRows.tsx
 * `ProviderVersionRow`): update or install in one press (`provider.cli.update`), and behind «›»
 * where the command runs from, the copies found on this computer (`provider.cli.binary.set`) and
 * the command for the Terminal. What a press does is said on its own row, phase by phase, and a
 * refusal stays there with «Riprova»: the page never waits for a row. The core throttles its checks;
 * «Cerca aggiornamenti», in the tabs' bar (ProviderSettings.tsx), asks now. «Aggiorna tutte»
 * updates every command that can be, one after the other.
 */
export function ProviderVersions({ client }: { client: Client }) {
  const t = useT();
  const store = providerUpdates(client);
  const versions = useCell(store.versions);
  const { setup, doing } = useProviderSetup(client);
  useEffect(() => {
    void store.check();
  }, [store]);

  const all = versions?.versions ?? [];
  const installed = all.filter(cliUsable),
    missing = all.filter((v) => !cliUsable(v));
  const pending = installed.filter((v) => v.newer).length;
  /** What «Aggiorna tutte» can do itself: the rest say how they are updated on their own rows. */
  const updatable = installed.filter((v) => v.newer && v.canUpdate && !v.updating && !doing[v.provider]);
  const checked = versions?.checkedAt ? formatDate(versions.checkedAt, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : null;
  const checking = !!versions?.checking;

  return (
    <div className="pvx-versions" data-setting="provider-versions">
      <div className="pvx-title">
        <h2>{t("settings.providers.versions.installedTitle")}</h2>
        {pending > 1 && updatable.length > 0 ? (
          <button type="button" className="pvx-act" disabled={checking} data-cli-act="update-all" onClick={() => void setup.updateAll(updatable.map((v) => v.provider))}>
            <Icon name="download" />
            <span>{t("settings.providers.versions.updateAll", { count: updatable.length })}</span>
          </button>
        ) : (
          <span className="pvx-hint" data-cli-pending={pending}>
            {checking ? t("settings.providers.versions.checkingNow") : !versions ? "" : pending ? tPlural("settings.providers.versions.updates", pending) : t("settings.providers.versions.allCurrentShort")}
          </span>
        )}
      </div>
      <div className="st-card pvx-surface" data-cli-list="installed">
        {installed.length ? (
          installed.map((v) => <ProviderVersionRow key={v.provider} client={client} v={v} checking={checking} />)
        ) : (
          <p className="pvx-none">{checking ? t("settings.providers.versions.checkingNow") : !versions ? t("settings.providers.versions.unavailable") : t("settings.providers.versions.none")}</p>
        )}
      </div>
      {missing.length > 0 && (
        <>
          <div className="pvx-title">
            <h2>{t("settings.providers.versions.missingTitle")}</h2>
          </div>
          <div className="st-card pvx-surface" data-cli-list="missing">
            {missing.map((v) => (
              <ProviderVersionRow key={v.provider} client={client} v={v} checking={checking} />
            ))}
          </div>
        </>
      )}
      <p className="pvx-note">
        {checked && !checking ? `${t("settings.providers.versions.checkedAt", { date: checked })} ` : ""}
        {t("settings.providers.versions.note")}
      </p>
    </div>
  );
}
