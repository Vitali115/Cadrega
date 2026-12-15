import { useEffect, useState } from "react";
import type { Client } from "@cadrega/client";
import type { OrchestraSettings, ProviderAccount } from "@cadrega/contracts";
import { useCell } from "../ui";
import { modelStore } from "../models";
import { adapterLabel } from "../providers";
import { appearanceStore } from "../appearance";
import { ChatMark } from "../orchestraChats";
import { Group, Line, SectionTabs, Sheet, Slider, Switch, useSettingsNav } from "./controls";
import { OrchestraHero, OrchestraNumbers, OrchestraSizes, type SizeStore } from "./OrchestraSize";
import { AccountChips, AccountChoiceLine, StallLine } from "./OrchestraAccounts";
import { BudgetLine, DeliverLine, ForkChatsLine } from "./OrchestraBudget";
import { knownProviders, providerAllowed, providerLocked, toggleProvider } from "./orchestraChanges";
import { orchestraSettingsStore } from "./orchestraSettingsStore";
import { useT } from "../i18n";
import "./orchestra-settings.css";

export { orchestraSettingsStore };

/** The section's tabs (sections.ts `MODAL_SECTIONS`): the panel draws the one in front. */
type OrchestraTab = "grandezza" | "lavoro" | "account";
const TABS: readonly OrchestraTab[] = ["grandezza", "lavoro", "account"];

/**
 * Settings › Orchestra (docs/orchestra.md), a panel of the modal: its banner (OrchestraSize.tsx
 * `OrchestraHero`: the Costellazione of the size in force, or «Risonanza», with the switch and the
 * size's scale over it), then its three tabs, stuck to the top as the panel scrolls: «Grandezza»
 * (what the size allows and costs, the numbers by hand folded), «Mentre lavorano» (what holds while the chats work), «Account» (the
 * providers and accounts they may run on, their count on the tab). Drawn alone, outside the modal
 * (a test), it shows the three one under the other. Every setting of `orchestraSettingsSchema` has
 * its control here; a search for one opens its tab (sections.ts `ROW_TABS`) and lights its row.
 */
export function OrchestraSettingsPanel({ client }: { client: Client }) {
  const t = useT();
  const store = orchestraSettingsStore(client),
    settings = useCell(store.state),
    catalog = useCell(modelStore(client).catalog),
    order = useCell(appearanceStore(client).state).providers.order,
    usage = useCell(client.usage),
    nav = useSettingsNav();
  // The accounts as Settings › Providers knows them: the catalogue's, else asked once (a core
  // whose catalogue does not list them).
  const [listed, setListed] = useState<ProviderAccount[] | null>(null);
  useEffect(() => {
    void store.load();
    void modelStore(client).load();
  }, [store, client]);
  const needList = !catalog.accounts;
  useEffect(() => {
    if (!needList) return;
    let cancelled = false;
    client
      .request<ProviderAccount[]>({ method: "accounts.list" })
      .then((rows) => !cancelled && setListed(rows))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [client, needList]);
  // In the person's order of Settings › Providers, the registry's after it.
  const rank = (id: string) => order.indexOf(id) + 1 || 999;
  const accountsOf = (provider: string) =>
    (catalog.accounts ?? listed ?? []).filter((a) => (a.provider ?? "codex") === provider).sort((a, b) => rank(a.id) - rank(b.id));
  const usagePlan = (id: string) => usage?.accounts.find((a) => a.instanceId === id)?.limits?.plan;
  const known = knownProviders(
    settings,
    catalog.models.map((m) => m.provider as string),
  );
  const off = !settings.enabled;
  const accounts = known.reduce((n, provider) => n + accountsOf(provider).length, 0);
  // In the modal, the tab in front; drawn alone, all three.
  const tab = (TABS as readonly string[]).includes(nav.activeTab) ? (nav.activeTab as OrchestraTab) : null;
  const shows = (id: OrchestraTab) => tab === null || tab === id;
  return (
    <div className="oc-page">
      <OrchestraHero store={store} settings={settings} />
      <SectionTabs counts={accounts > 0 ? { account: accounts } : undefined} />
      {shows("grandezza") && (
        <div key="grandezza" className="oc-pane" data-tab="grandezza">
          <OrchestraSizes settings={settings} />
          <OrchestraNumbers store={store} settings={settings} />
        </div>
      )}
      {shows("lavoro") && (
        <div key="lavoro" className="oc-pane" data-tab="lavoro">
          <Group title={t("settings.orchestra.work.title")} description={t("settings.orchestra.work.description")} plain>
            <WorkLines store={store} settings={settings} />
          </Group>
        </div>
      )}
      {shows("account") && (
        <div key="account" className="oc-pane" data-tab="account">
          <Group
            title={t("settings.orchestra.providers.title")}
            description={t("settings.orchestra.providers.description")}
            plain
          >
            <div className="oc-providers">
              {known.map((provider) => {
                const allowed = providerAllowed(settings, provider);
                return (
                  <div key={provider} className="oc-provider" data-setting={`orchestra-provider-${provider}`} data-off={off || !allowed || undefined}>
                    <div className="oc-provider-head">
                      <ChatMark provider={provider} size={20} />
                      <span className="oc-provider-name">{adapterLabel(provider)}</span>
                      <Switch
                        label={t("settings.orchestra.providers.switch", { provider: adapterLabel(provider) })}
                        checked={allowed}
                        // The last one allowed stays: an empty list would mean every provider.
                        disabled={off || providerLocked(settings, known, provider)}
                        onChange={(on) => store.update(toggleProvider(known, provider, on))}
                      />
                    </div>
                    <AccountChips store={store} settings={settings} accounts={accountsOf(provider)} disabled={off || !allowed} plan={usagePlan} />
                  </div>
                );
              })}
            </div>
            <Sheet className="oc-account-choice">
              <AccountChoiceLine store={store} settings={settings} off={off} />
            </Sheet>
          </Group>
        </div>
      )}
    </div>
  );
}

/** While the chats work: the budget, the stall warning, the questions, a fork, the sidebar, a restart. */
export function WorkLines({ store, settings }: { store: SizeStore; settings: OrchestraSettings }) {
  const t = useT();
  const off = !settings.enabled;
  const starter = settings.answers === "starter";
  return (
    <Sheet>
      <BudgetLine store={store} settings={settings} off={off} />
      <DeliverLine store={store} settings={settings} off={off} />
      <StallLine store={store} settings={settings} off={off} />
      <Line
        id="orchestra-answers"
        label={t("settings.orchestra.answers.label")}
        say={t(starter ? "settings.orchestra.answers.starter" : "settings.orchestra.answers.person")}
      >
        <Switch
          label={t("settings.orchestra.answers.switch")}
          checked={starter}
          disabled={off}
          onChange={(on) => store.update({ answers: on ? "starter" : "person" })}
        />
      </Line>
      <Line
        id="orchestra-answers-per-turn"
        label={t("settings.orchestra.answersPerTurn.label")}
        say={t(starter ? "settings.orchestra.answersPerTurn.starter" : "settings.orchestra.answersPerTurn.person")}
        tone={starter ? undefined : "faint"}
        wide
      >
        <div className="st-orchestra-slider">
          <Slider
            label={t("settings.orchestra.answersPerTurn.label")}
            value={settings.answersPerTurn}
            min={1}
            max={20}
            unit=""
            disabled={off || !starter}
            onChange={(answersPerTurn) => store.update({ answersPerTurn }, true)}
          />
        </div>
      </Line>
      {/* Not tied to the switch: chats started before it was turned off can still be forked. */}
      <ForkChatsLine store={store} settings={settings} />
      <Line
        id="orchestra-shown"
        label={t("settings.orchestra.shown.label")}
        say={t(settings.shown ? "settings.orchestra.shown.on" : "settings.orchestra.shown.off")}
      >
        <Switch label={t("settings.orchestra.shown.switch")} checked={settings.shown} disabled={off} onChange={(shown) => store.update({ shown })} />
      </Line>
      <Line
        id="orchestra-resume"
        label={t("settings.orchestra.resume.label")}
        say={t(settings.resume ? "settings.orchestra.resume.on" : "settings.orchestra.resume.off")}
      >
        <Switch label={t("settings.orchestra.resume.switch")} checked={settings.resume} disabled={off} onChange={(resume) => store.update({ resume })} />
      </Line>
    </Sheet>
  );
}
