import { IMAGINE_DEFAULT_MODEL, type ImagineModel, type ModelDescriptor, type ModelSelection } from "@cadrega/contracts";
import { t } from "../i18n";
import type { ProviderEntry } from "../providers";

/** The image models our model picker lists on the Immagini page: Grok Imagine for
 * the Grok account, GPT Image 2 for every Codex account (it needs ChatGPT's login). */
export function imageModels(entries: ProviderEntry[]): ModelDescriptor[] {
  const grok = entries.filter((e) => e.provider === "grok" && !e.hidden && !e.disabled);
  const codex = entries.filter((e) => e.provider === "codex" && !e.hidden && !e.disabled);
  const base = { effort: "", fast: false, efforts: [], isDefault: true };
  return [
    ...(grok.length ? grok : [{ id: "grok:default", name: "Grok" }]).map((e) => ({
      ...base,
      provider: "grok" as const,
      providerInstanceId: e.id,
      model: "grok-imagine",
      label: "Grok Imagine",
      description: t("imagine.models.imagesAndVideo"),
      accountName: e.name,
    })),
    // ChatGPT answers 403 to a Free plan (measured 2026-10-28 on codex:default).
    ...codex.map((e) => ({
      ...base,
      provider: "codex" as const,
      providerInstanceId: e.id,
      model: "gpt-image-2",
      label: "GPT Image 2",
      description: e.account?.plan === "free" ? t("imagine.models.freePlan") : t("imagine.models.imagesWithChatGPT"),
      accountName: e.name,
      unverified: e.account?.plan === "free",
    })),
  ];
}

export const selectionOf = (m: ImagineModel): ModelSelection => ({
  provider: m.provider,
  providerInstanceId: m.providerInstanceId ?? `${m.provider}:default`,
  model: m.model,
  effort: "",
  fast: false,
});

export function imagineModelOf(s: ModelSelection): ImagineModel {
  if (s.provider !== "grok" && s.provider !== "codex") return IMAGINE_DEFAULT_MODEL;
  return { provider: s.provider, providerInstanceId: s.providerInstanceId, model: s.model || (s.provider === "codex" ? "gpt-image-2" : "grok-imagine") };
}

export const imageModelLabel = (m: ImagineModel) => (m.provider === "codex" ? "GPT Image 2" : "Grok Imagine");
