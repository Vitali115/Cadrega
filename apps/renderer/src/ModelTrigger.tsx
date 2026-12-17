import { useT } from "./i18n";
import type { CSSProperties, MouseEvent, Ref } from "react";
import { instanceId, type ModelDescriptor, type ModelSelection } from "@cadrega/contracts";
import { ProviderMark, modelLabelParts } from "./ModelPicker";
import { Icon } from "./ui";
import { entryName, isRealProvider, providerName } from "./settings/cliParts";
import { NATIVE_PRESETS, cardPreset, presetById, type ProviderEntry } from "./providers";
import type { ModelFit, ModelParts } from "./modelFit";

/**
 * The colour the button's mark takes on hover, focus and while its picker is open:
 * the account's own (Settings › Provider), or its provider's where the person chose
 * none. At rest the mark stays in the label's grey, as every mark in the chrome.
 */
export function triggerHue(selection: ModelSelection, entries?: readonly ProviderEntry[]): CSSProperties {
  const entry = entries?.find((e) => e.id === instanceId(selection));
  const preset = entry ? cardPreset(entry) : presetById(NATIVE_PRESETS[selection.provider]);
  if (!preset) return {};
  return { "--tint-mark": preset.mark, "--tint-mark-light": preset.light.mark } as CSSProperties;
}

/** The button's tooltip: everything a narrowed label leaves out, the account named last. */
export function triggerTip(parts: ModelParts, selection: ModelSelection, entries?: readonly ProviderEntry[]) {
  const entry = entries?.find((e) => e.id === instanceId(selection));
  const account = parts.account ?? (entry ? entryName(entry) : providerName(selection.provider));
  return [parts.name, parts.effort, selection.fast && "Speed", account].filter(Boolean).join(" · ");
}

/**
 * Whether the button has nothing real to name: the catalog was read (it has entries) and lists no
 * model of a real provider, and the selection is not a model it lists. The demo is Cadrega's own
 * stand-in: it never makes a provider «ready», and a chat on its model still reads by that model.
 */
export function nothingReady(entries: readonly ProviderEntry[] | undefined, model: ModelDescriptor | undefined, gone: boolean) {
  return !!entries?.length && !model && !gone && !entries.some((e) => e.ready && isRealProvider(e.provider));
}

/** The shortcut that opens the picker, in the tooltip's chip. */
export const PICKER_KEYS = "⌃⇧M";

/**
 * The composer's model button: the provider's mark, then the model, the effort and
 * the account as parts of their own, which `fit` hides from the end (modelFit.ts).
 * Immagini draws the provider's logo alone.
 */
export function ModelTrigger({
  buttonRef,
  selection,
  model,
  gone = false,
  noProviders = false,
  cliBehind = false,
  entries,
  open,
  fit,
  imagine,
  onClick,
}: {
  buttonRef?: Ref<HTMLButtonElement>;
  selection: ModelSelection;
  model?: ModelDescriptor;
  gone?: boolean;
  noProviders?: boolean;
  /** The provider's command has a newer version (ModelPicker.tsx `cliBehind`): a small amber dot, said in the tooltip. */
  cliBehind?: boolean;
  entries?: readonly ProviderEntry[];
  open: boolean;
  fit: ModelFit;
  /** Immagini: its model's name and provider, the button its logo alone. */
  imagine?: { provider: ModelSelection["provider"]; modelLabel: string };
  onClick: (e: MouseEvent<HTMLButtonElement>) => void;
}) {
  const t = useT();
  if (imagine)
    return (
      <button
        ref={buttonRef}
        type="button"
        className="model-button"
        data-model-control
        aria-label={t("composer.modelTrigger.selectModel", { modelLabel: imagine.modelLabel })}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={t("composer.modelTrigger.model", { modelLabel: imagine.modelLabel })}
        onClick={onClick}
      >
        <ProviderMark provider={imagine.provider} />
        <Icon name="down" className="model-chevron" />
      </button>
    );
  // No real provider ready: «Collega un provider», never a provider's name with nothing behind it.
  const none = noProviders || nothingReady(entries, model, gone);
  const parts = modelLabelParts(selection, model, gone, none);
  const base = none ? t("composer.modelTrigger.noCLIProviderConfiguredOpenSettingsProviders") : triggerTip(parts, selection, entries);
  const tip = cliBehind && !none ? `${base} · ${t("composer.modelTrigger.cliBehind")}` : base;
  return (
    <button
      ref={buttonRef}
      type="button"
      className="model-button"
      data-model-control
      data-fit={fit}
      data-gone={gone || undefined}
      data-none={none || undefined}
      style={triggerHue(selection, entries)}
      aria-label={t("composer.modelTrigger.selectModel", { modelLabel: tip })}
      aria-expanded={open}
      aria-haspopup="dialog"
      data-tip={tip}
      data-tip-keys={PICKER_KEYS}
      data-tip-place="above"
      onClick={onClick}
    >
      {/* The provider's mark in the label's own grey; the account's colour on hover. */}
      <ProviderMark provider={selection.provider} />
      <span className="model-label">
        <span className="model-name">{parts.name}</span>
        <span className="model-effort">{parts.effort}</span>
        {parts.account && <span className="model-account">{parts.account}</span>}
      </span>
      {/* Speed as a filled bolt after the name, in the same grey. */}
      {selection.fast && (
        <svg className="fast-indicator" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M13.9 2.6 5.5 13.3c-.4.5 0 1.3.7 1.3h5.1l-1.4 6.8c-.1.7.8 1.1 1.2.5l8.4-10.7c.4-.5 0-1.3-.7-1.3h-5.1l1.4-6.8c.1-.7-.8-1.1-1.2-.5Z" />
        </svg>
      )}
      {cliBehind && !none && <i className="mp-cli-dot" aria-hidden="true" />}
      <Icon name="down" className="model-chevron" />
    </button>
  );
}
