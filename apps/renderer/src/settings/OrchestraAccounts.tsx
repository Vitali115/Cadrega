import { isApiKeyAccount, orchestraAllowsAccount, planLabel, type OrchestraSettings, type OrchestraSettingsPatch, type ProviderAccount } from "@cadrega/contracts";
import { Line, Segmented, Slider } from "./controls";
import type { SizeStore } from "./OrchestraSize";
import { formatNumber, t, tPlural } from "../i18n";

/**
 * Which accounts Orchestra may run started chats on, and which one it takes when an agent
 * names none (docs/orchestra.md). Born of first real use: a person with several Claude
 * accounts, one of them an API key, did not want started chats billed per use, nor all of
 * them drawn from the same subscription. An API key is off until the person turns it on.
 */

/** Why an account runs nothing whatever this page says: switched off or signed out in Providers. */
export function accountUnusable(account: ProviderAccount) {
  if (!account.enabled || account.state === "disabled") return t("settings.orchestra.account.off");
  if (account.state === "signedOut") return t("settings.orchestra.account.signedOut");
  if (account.state === "unavailable") return t("settings.orchestra.account.unavailable");
  return "";
}

/**
 * The quiet line under an account's name: why it cannot run, else that it is paid per use
 * (an API key), else its plan when known. `plan` is the usage's plan, for a sign-in that
 * does not say its own.
 */
export function accountDetail(account: ProviderAccount, plan?: string) {
  const key = isApiKeyAccount(account);
  const unusable = accountUnusable(account);
  if (unusable) return { text: key ? t("settings.orchestra.account.apiKeyReason", { reason: unusable }) : unusable, attention: false };
  if (key) return { text: t("settings.orchestra.account.apiKeyPaid"), attention: true };
  return { text: planLabel(account.plan?.trim() || plan), attention: false };
}

/** The change a switch makes: what the person said for this account, and only that; the core keeps the others. */
export function allowAccount(id: string, on: boolean): OrchestraSettingsPatch {
  return { accountsAllowed: { [id]: on } };
}

/**
 * The accounts of a provider, as chips in its tile, in the order of Providers: each a switch
 * («Orchestra può usare …»), its plan or why it cannot run beside the name. A chip that
 * cannot change anything (an account off in Providers, signed out) reads off and cannot be
 * pressed, so the page never claims Orchestra may use what nothing can run. An API key turned
 * on says, under the chips, that the chats started on it are paid per use.
 */
export function AccountChips({
  store,
  settings,
  accounts,
  disabled,
  plan,
}: {
  store: Pick<SizeStore, "update">;
  settings: OrchestraSettings;
  accounts: ProviderAccount[];
  /** Orchestra is off, or this provider is. */
  disabled: boolean;
  plan?: (id: string) => string | undefined;
}) {
  if (!accounts.length) return null;
  const paid: string[] = [];
  const chips = accounts.map((account) => {
    const unusable = !!accountUnusable(account);
    const on = !unusable && orchestraAllowsAccount(settings, account);
    const detail = accountDetail(account, plan?.(account.id));
    if (on && isApiKeyAccount(account)) paid.push(account.name);
    return (
      <button
        key={account.id}
        type="button"
        role="switch"
        className="oc-account"
        aria-checked={on}
        aria-label={
          detail.text ? t("settings.orchestra.account.allowDetail", { name: account.name, detail: detail.text }) : t("settings.orchestra.account.allow", { name: account.name })
        }
        data-setting={`orchestra-account-${account.id}`}
        data-attention={detail.attention || undefined}
        disabled={disabled || unusable}
        onClick={() => store.update(allowAccount(account.id, !on))}
      >
        <i className="oc-account-dot" aria-hidden="true" />
        <span className="oc-account-name">{account.name}</span>
        {detail.text && <span className="oc-account-detail">{detail.text}</span>}
      </button>
    );
  });
  return (
    <>
      <div className="oc-accounts">{chips}</div>
      {paid.length > 0 && (
        <div className="oc-paid">
          {t("settings.orchestra.account.paid", { accounts: paid.join(", ") })}
        </div>
      )}
    </>
  );
}

/** The two ways, as the segmented control names them, in the language in force. */
export const accountChoices = () =>
  [
    ["spread", t("settings.orchestra.accounts.spread")],
    ["starter", t("settings.orchestra.accounts.starter")],
  ] as const satisfies ReadonlyArray<readonly [OrchestraSettings["accounts"], string]>;

/** Each choice in a sentence, said beside it for the one chosen. */
export const accountChoiceLine = (choice: OrchestraSettings["accounts"]) => t(`settings.orchestra.accounts.${choice}Line`);

/** Which account a started chat runs on when its agent names none. */
export function AccountChoiceLine({ store, settings, off }: { store: Pick<SizeStore, "update">; settings: OrchestraSettings; off: boolean }) {
  return (
    <Line id="orchestra-accounts" label={t("settings.orchestra.accounts.label")} say={accountChoiceLine(settings.accounts)} wide>
      <Segmented
        label={t("settings.orchestra.accounts.choice")}
        value={settings.accounts}
        options={accountChoices()}
        disabled={off}
        onChange={(accounts) => store.update({ accounts })}
      />
    </Line>
  );
}

/** The slider's bound: past an hour, a chat that shows nothing is no longer news. */
export const STALL_MAX = 60;
export const stallLabel = (minutes: number) => (minutes === 0 ? t("settings.orchestra.stall.never") : t("settings.orchestra.stall.minutes", { minutes: formatNumber(minutes) }));
/** What the stall warning does, for the value in force. */
export const stallSay = (minutes: number) =>
  minutes === 0 ? t("settings.orchestra.stall.sayNever") : tPlural("settings.orchestra.stall.say", minutes, { count: formatNumber(minutes) });

/**
 * After how long without a step a started chat's starter is told it may be stuck. A value
 * saved past the slider's end (the setting allows four hours) shows as it is, the knob at the end.
 */
export function StallLine({ store, settings, off }: { store: Pick<SizeStore, "update">; settings: OrchestraSettings; off: boolean }) {
  return (
    <Line id="orchestra-stall" label={t("settings.orchestra.stall.label")} say={stallSay(settings.stallMinutes)} wide>
      <div className="st-orchestra-slider is-minutes">
        <Slider
          label={t("settings.orchestra.stall.slider")}
          value={Math.min(settings.stallMinutes, STALL_MAX)}
          min={0}
          max={STALL_MAX}
          disabled={off}
          format={() => stallLabel(settings.stallMinutes)}
          onChange={(stallMinutes) => store.update({ stallMinutes }, true)}
        />
      </div>
    </Line>
  );
}
