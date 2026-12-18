import { intlLocale, t, useT } from "./i18n";
import { menuBounds } from "./menuBounds";
import {
  bindingWindow,
  headroomOf,
  instanceId,
  leftPercent,
  modelMatches,
  sameInstance,
  type UsageLimits,
  type UsageSnapshot,
} from "@cadrega/contracts";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import { inOtherWindow, otherComputer } from "./inWindow";
import { useFrontOnly } from "./composerSession";
import type { Client } from "@cadrega/client";
import type { ModelDescriptor, ModelSelection, ProviderVersion } from "@cadrega/contracts";
import { Icon, useCell } from "./ui";
import { providerUpdates } from "./notch/updates";
import { cliPresent, deviceName, entryName, isBinaryProvider, isRealProvider, newerCopy, providerName } from "./settings/cliParts";
import { catalogModelKey, catalogModelLabel, mistralEffortOrder, opencodeProvider, thinkingLabel } from "./models";
import type { ModelParts } from "./modelFit";
import "./usage.css";
import {
  ANTIGRAVITY_PRESET,
  NATIVE_PRESETS,
  adapterLabel,
  adapterOf,
  tintStyle,
  type ProviderEntry,
  type ProviderPrefs,
  type ProviderPreset,
} from "./providers";
/** Provider marks, 24px boxes filled with the current colour (Antigravity's
 * too: its «A» alone, monochrome like the others, in the sidebar, the closed
 * composer button and wherever a mark reads neutral). Muse's is its handwritten
 * «m» (Meta's Muse mark on the 24 grid), one path in the one colour like the
 * rest: no gradients of its own any more. OpenCode's monolith is two
 * paths in the one colour: its frame, the window a hole, and the recessed block
 * in the window's lower half at .38, the opacity of its sub-agents' blocks.
 * Mistral's pixel «M» is its logo's seven columns and five rows on a 3-unit
 * lattice (21 × 15, centred), one rectangle a run: no holes to fill, so no
 * even-odd rule; whole device pixels at 16 px and at 24 px on a 2× screen.
 * The native shell draws this very string (apps/shell/src/sidebar/marks.rs). */
const PROVIDER_PATHS: Record<string, string> = {
  codex:
    '<path fill="currentColor" d="M9.064 3.344a4.578 4.578 0 012.285-.312c1 .115 1.891.54 2.673 1.275.01.01.024.017.037.021a.09.09 0 00.043 0 4.55 4.55 0 013.046.275l.047.022.116.057a4.581 4.581 0 012.188 2.399c.209.51.313 1.041.315 1.595a4.24 4.24 0 01-.134 1.223.123.123 0 00.03.115c.594.607.988 1.33 1.183 2.17.289 1.425-.007 2.71-.887 3.854l-.136.166a4.548 4.548 0 01-2.201 1.388.123.123 0 00-.081.076c-.191.551-.383 1.023-.74 1.494-.9 1.187-2.222 1.846-3.711 1.838-1.187-.006-2.239-.44-3.157-1.302a.107.107 0 00-.105-.024c-.388.125-.78.143-1.204.138a4.441 4.441 0 01-1.945-.466 4.544 4.544 0 01-1.61-1.335c-.152-.202-.303-.392-.414-.617a5.81 5.81 0 01-.37-.961 4.582 4.582 0 01-.014-2.298.124.124 0 00.006-.056.085.085 0 00-.027-.048 4.467 4.467 0 01-1.034-1.651 3.896 3.896 0 01-.251-1.192 5.189 5.189 0 01.141-1.6c.337-1.112.982-1.985 1.933-2.618.212-.141.413-.251.601-.33.215-.089.43-.164.646-.227a.098.098 0 00.065-.066 4.51 4.51 0 01.829-1.615 4.535 4.535 0 011.837-1.388zm3.482 10.565a.637.637 0 000 1.272h3.636a.637.637 0 100-1.272h-3.636zM8.462 9.23a.637.637 0 00-1.106.631l1.272 2.224-1.266 2.136a.636.636 0 101.095.649l1.454-2.455a.636.636 0 00.005-.64L8.462 9.23z"/>',
  claude:
    '<path fill="currentColor" fill-rule="evenodd" clip-rule="evenodd" d="M20.998 10.949H24v3.102h-3v3.028h-1.487V20H18v-2.921h-1.487V20H15v-2.921H9V20H7.488v-2.921H6V20H4.487v-2.921H3V14.05H0V10.95h3V5h17.998v5.949zM6 10.949h1.488V8.102H6v2.847zm10.51 0H18V8.102h-1.49v2.847z"/>',
  meta: '<path fill="currentColor" d="M5.910168 3.869136C6.77676 3.869136 7.396488 4.545792 7.396488 5.607432C7.39644 6.668832 7.22532 7.62636 6.9414 9.659184C6.737832 11.083512 6.3888 13.258032 6.243168 14.162112C6.522768 13.62756 7.177776 12.378168 7.293936 12.143568C8.665944 9.37464 10.095768 6.901056 10.507824 6.246096C11.054256 5.37168 11.53488 5.021496 12.278328 5.021496C12.66444 5.02152 13.123824 5.216568 13.35156 5.47656C13.660272 5.82948 13.724616 6.398448 13.713864 7.01856C13.697712 7.969752 13.574376 9.486336 13.405272 11.176752C13.329984 11.929368 13.18476 13.465584 13.086912 14.496096C13.965192 12.924768 15.590616 10.034616 16.246104 9.025392C16.817448 8.145648 17.39184 7.579128 18.164064 7.579104C18.83028 7.579104 19.651416 8.049984 19.602528 9.301752C19.530576 11.149344 19.264152 15.173568 19.142568 16.979496C19.959888 15.789912 21.033048 14.029032 21.435552 13.367184C21.842496 12.69792 22.26 12.157008 22.893552 12.138672C23.543688 12.11988 23.97912 12.56184 23.999016 13.244136C24.01872 13.926648 23.61204 14.694144 23.072256 15.56544C22.486488 16.510968 21.830904 17.522952 21.033192 18.467784C20.235552 19.412544 19.502496 20.130768 18.383784 20.130864C17.381832 20.130864 16.676856 19.465032 16.62792 18.246096C16.602432 17.60736 16.723296 16.23372 16.814448 15.160152C16.92 13.917 17.04756 12.716664 17.13672 11.922864C16.256088 13.535496 14.402424 16.912224 13.568352 18.230472C12.752232 19.520136 12.354576 19.974456 11.493168 19.9746C10.631448 19.9746 10.253424 19.353984 10.241208 18.419928C10.227408 17.40684 10.988448 11.323704 11.246088 9.29688C10.828392 10.190784 9.80136 12.385344 9.157224 13.69044C8.534088 14.95332 7.48896 17.135472 6.730464 18.392568C6.184032 19.298256 5.570208 19.974552 4.660152 19.9746C3.750048 19.9746 3.236328 19.362816 3.236328 18.378912C3.236328 17.395056 3.521184 15.755808 3.82716 13.722648C3.980136 12.738744 4.154592 11.667192 4.35156 10.530264C4.495776 9.70752 4.746336 8.260056 4.900392 7.371096C4.20048 8.460936 2.940864 10.422672 2.557608 11.013672C2.1314712 11.670984 1.7489928 12.15024 1.1152344 12.150384C0.415896 12.150384 0.00012789624 11.604528 0 10.970712C0 10.336872 0.3223752 9.848256 0.8457024 8.988288C1.5177672 7.88316 2.725872 6.3768 3.387696 5.585928C4.167744 4.653888 4.947336 3.869256 5.910168 3.869136Z"/>',
  cursor: '<path d="m12 2 10 5v10l-10 5-10-5V7Z" fill="currentColor"/>',
  demo: '<path fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" d="M4 5h16v14H4Zm4 5 3 2.5L8 15m5 0h3"/>',
  grok: '<path fill="currentColor" d="M9.26905 15.284L17.2479 9.36086C17.6391 9.07047 18.1981 9.18374 18.3845 9.63478C19.3655 12.0135 18.9272 14.8721 16.9755 16.8349C15.0238 18.7976 12.3082 19.228 9.8261 18.2477L7.1146 19.5102C11.0037 22.1834 15.7263 21.5223 18.6774 18.5525C21.0182 16.1985 21.7432 12.9897 21.0653 10.0961L21.0714 10.1023C20.0884 5.85143 21.3131 4.15233 23.8218 0.677913C23.8812 0.595532 23.9406 0.513151 24 0.428711L20.6987 3.74866V3.73836L9.267 15.2861"/><path fill="currentColor" d="M7.62249 16.7237C4.83113 14.0422 5.3124 9.89222 7.69417 7.49905C9.45541 5.72786 12.341 5.00497 14.86 6.06768L17.5653 4.81138C17.0779 4.45714 16.4533 4.07613 15.7365 3.80839C12.4966 2.46764 8.6178 3.13492 5.98413 5.78141C3.45081 8.32904 2.65415 12.2463 4.02219 15.5889C5.04412 18.0871 3.36889 19.8541 1.68137 21.6377C1.08337 22.2699 0.483318 22.9022 0 23.5716L7.62045 16.7257"/>',
  antigravity:
    '<path fill="currentColor" d="M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z"/>',
  opencode:
    '<path fill="currentColor" fill-opacity=".38" d="M8 10h8v8H8Z"/><path fill="currentColor" fill-rule="evenodd" clip-rule="evenodd" d="M20 22H4V2h16v20ZM16 6H8v12h8V6Z"/>',
  mistral:
    '<path fill="currentColor" d="M4.5 4.5h3v3h-3Zm12 0h3v3h-3ZM4.5 7.5h6v3h-6Zm9 0h6v3h-6ZM4.5 10.5h15v3h-15ZM4.5 13.5h3v3h-3Zm6 0h3v3h-3Zm6 0h3v3h-3ZM1.5 16.5h9v3h-9Zm12 0h9v3h-9Z"/>',
};
/** The marks a provider draws in its own colours where providers are chosen:
 * the open model picker's provider list and corner, Settings › Provider and
 * the provider menus (`<ProviderMark brand />`). Antigravity's «A» is then
 * its mask over the brand's blurred colours; a provider absent here draws its
 * monochrome mark there too. The mask and the blurs are addressed by id, so
 * every copy numbers its own. Mistral's is its official logo: the same «M» in
 * the five stripes of its spectrum, top to bottom #FFD800, #FFAF00, #FF8205,
 * #FA500F, #E10500, on the monochrome mark's lattice. Each stripe runs on half
 * a cell under the next one wherever a cell lies below it, and the next one is
 * painted over it: where two colours meet no seam lets the ground through. */
export const PROVIDER_BRAND_PATHS: Record<string, string> = {
  antigravity:
    '<mask height="23" id="ag-mask-__UID__" maskUnits="userSpaceOnUse" width="24" x="0" y="1"><path d="M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z" fill="#fff"/></mask><g mask="url(#ag-mask-__UID__)"><g filter="url(#ag1-__UID__)"><path d="M-1.018-3.992c-.408 3.591 2.686 6.89 6.91 7.37 4.225.48 7.98-2.043 8.387-5.633.408-3.59-2.686-6.89-6.91-7.37-4.225-.479-7.98 2.043-8.387 5.633z" fill="#FFE432"/></g><g filter="url(#ag2-__UID__)"><path d="M15.269 7.747c1.058 4.557 5.691 7.374 10.348 6.293 4.657-1.082 7.575-5.653 6.516-10.21-1.058-4.556-5.691-7.374-10.348-6.292-4.657 1.082-7.575 5.653-6.516 10.21z" fill="#FC413D"/></g><g filter="url(#ag3-__UID__)"><path d="M-12.443 10.804c1.338 4.703 7.36 7.11 13.453 5.378 6.092-1.733 9.947-6.95 8.61-11.652C8.282-.173 2.26-2.58-3.833-.848-9.925.884-13.78 6.1-12.443 10.804z" fill="#00B95C"/></g><g filter="url(#ag5-__UID__)"><path d="M-7.608 14.703c3.352 3.424 9.126 3.208 12.896-.483 3.77-3.69 4.108-9.459.756-12.883C2.69-2.087-3.083-1.871-6.853 1.82c-3.77 3.69-4.108 9.458-.755 12.883z" fill="#00B95C"/></g><g filter="url(#ag6-__UID__)"><path d="M9.932 27.617c1.04 4.482 5.384 7.303 9.7 6.3 4.316-1.002 6.971-5.448 5.93-9.93-1.04-4.483-5.384-7.304-9.7-6.301-4.316 1.002-6.971 5.448-5.93 9.93z" fill="#3186FF"/></g><g filter="url(#ag7-__UID__)"><path d="M2.572-8.185C.392-3.329 2.778 2.472 7.9 4.771c5.122 2.3 11.042.227 13.222-4.63 2.18-4.855-.205-10.656-5.327-12.955-5.122-2.3-11.042-.227-13.222 4.63z" fill="#FBBC04"/></g><g filter="url(#ag8-__UID__)"><path d="M-3.267 38.686c-5.277-2.072 3.742-19.117 5.984-24.83 2.243-5.712 8.34-8.664 13.616-6.592 5.278 2.071 11.533 13.482 9.29 19.195-2.242 5.713-23.613 14.298-28.89 12.227z" fill="#3186FF"/></g><g filter="url(#ag9-__UID__)"><path d="M28.71 17.471c-1.413 1.649-5.1.808-8.236-1.878-3.135-2.687-4.531-6.201-3.118-7.85 1.412-1.649 5.1-.808 8.235 1.878s4.532 6.2 3.119 7.85z" fill="#749BFF"/></g><g filter="url(#ag10-__UID__)"><path d="M18.163 9.077c5.81 3.93 12.502 4.19 14.946.577 2.443-3.612-.287-9.727-6.098-13.658-5.81-3.931-12.502-4.19-14.946-.577-2.443 3.612.287 9.727 6.098 13.658z" fill="#FC413D"/></g><g filter="url(#ag11-__UID__)"><path d="M-.915 2.684c-1.44 3.473-.97 6.967 1.05 7.804 2.02.837 4.824-1.3 6.264-4.772 1.44-3.473.97-6.967-1.05-7.804-2.02-.837-4.824 1.3-6.264 4.772z" fill="#FFEE48"/></g></g><defs><filter color-interpolation-filters="sRGB" x="-60%" y="-60%" width="220%" height="220%" id="ag1-__UID__"><feGaussianBlur stdDeviation="1.117"/></filter><filter color-interpolation-filters="sRGB" x="-60%" y="-60%" width="220%" height="220%" id="ag2-__UID__"><feGaussianBlur stdDeviation="5.4"/></filter><filter color-interpolation-filters="sRGB" x="-60%" y="-60%" width="220%" height="220%" id="ag3-__UID__"><feGaussianBlur stdDeviation="4.591"/></filter><filter color-interpolation-filters="sRGB" x="-60%" y="-60%" width="220%" height="220%" id="ag5-__UID__"><feGaussianBlur stdDeviation="4.591"/></filter><filter color-interpolation-filters="sRGB" x="-60%" y="-60%" width="220%" height="220%" id="ag6-__UID__"><feGaussianBlur stdDeviation="4.363"/></filter><filter color-interpolation-filters="sRGB" x="-60%" y="-60%" width="220%" height="220%" id="ag7-__UID__"><feGaussianBlur stdDeviation="3.954"/></filter><filter color-interpolation-filters="sRGB" x="-60%" y="-60%" width="220%" height="220%" id="ag8-__UID__"><feGaussianBlur stdDeviation="3.531"/></filter><filter color-interpolation-filters="sRGB" x="-60%" y="-60%" width="220%" height="220%" id="ag9-__UID__"><feGaussianBlur stdDeviation="3.159"/></filter><filter color-interpolation-filters="sRGB" x="-60%" y="-60%" width="220%" height="220%" id="ag10-__UID__"><feGaussianBlur stdDeviation="2.669"/></filter><filter color-interpolation-filters="sRGB" x="-60%" y="-60%" width="220%" height="220%" id="ag11-__UID__"><feGaussianBlur stdDeviation="3.303"/></filter></defs>',
  mistral:
    '<path fill="#FFD800" d="M4.5 4.5h3V9h-3Zm12 0h3V9h-3Z"/><path fill="#FFAF00" d="M4.5 7.5h6V12h-6Zm9 0h6V12h-6Z"/><path fill="#FF8205" d="M4.5 10.5h15V15h-3v-1.5h-3V15h-3v-1.5h-3V15h-3Z"/><path fill="#FA500F" d="M4.5 13.5h3V18h-3Zm6 0h3v3h-3Zm6 0h3V18h-3Z"/><path fill="#E10500" d="M1.5 16.5h9v3h-9Zm12 0h9v3h-9Z"/>',
};
let markUID = 0;
const dayNames = () => [t("chat.shared.sun"), t("chat.shared.mon"), t("chat.shared.tue"), t("chat.shared.wed"), t("chat.shared.thu"), t("chat.shared.fri"), t("chat.shared.sat")];
/** When a window refills, as the picker says it: «17:12», «ven 17:20», «4 ott». */
function quando(at: number, now = Date.now()) {
  const d = new Date(at);
  const ora = d.toLocaleTimeString(intlLocale(), { hour: "2-digit", minute: "2-digit" });
  if (d.toDateString() === new Date(now).toDateString()) return t("chat.shared.at", { ora });
  if (at - now < 6 * 86_400_000) return `${dayNames()[d.getDay()]} ${ora}`;
  return d.toLocaleDateString(intlLocale(), { day: "numeric", month: "short" });
}
const NOMI: Record<string, string> = { get session() { return t("chat.shared.5Hours"); }, get weekly() { return t("chat.shared.week"); }, get monthly() { return t("chat.shared.month"); }, get other() { return t("chat.shared.credits"); } };
function usageTip(limits?: UsageLimits | null) {
  if (!limits?.windows.length) return t("composer.modelPicker.quotaUnavailable");
  const tip = limits.windows
    .map((w) => {
      const l = leftPercent(w);
      // Mistral Vibe's one window, its plan's budget for the month (`budget`).
      const nome = w.model ? t("composer.modelPicker.week", { model: w.model }) : w.id === "budget" ? t("activity.usageMenu.monthlyBudget") : NOMI[w.kind];
      return `${nome}: ${l === 0 ? t("composer.modelPicker.exhausted") : t("composer.modelPicker.left", { l })}${w.resetsAt ? (l === 0 ? t("composer.modelPicker.back", { quando: quando(w.resetsAt) }) : t("composer.modelPicker.resets", { quando: quando(w.resetsAt) })) : ""}`;
    })
    .join(" — ");
  return limits.stale ? tip + t("composer.modelPicker.lastReadFailed") : tip;
}
function UsageLeft({ limits }: { limits?: UsageLimits | null }) {
  const binding = bindingWindow(limits);
  if (!binding) return null;
  const left = leftPercent(binding);
  return (
    <span className="mp-quota" data-headroom={headroomOf(left)}>
      {left}%
    </span>
  );
}

export function ProviderMark({
  provider,
  on,
  tint,
  brand,
}: {
  provider: string;
  /** In a stack of marks, whether this one is the one showing. */
  on?: boolean;
  /** An account's colour, in place of the provider's own. */
  tint?: ProviderPreset;
  /** Where providers are chosen (the open picker, Settings › Provider, the
   * provider menus): the provider's brand mark when it has one. Elsewhere the
   * mark stays monochrome, in the colour round it. */
  brand?: boolean;
}) {
  const [uid] = useState(() => String(++markUID));
  const branded = brand ? PROVIDER_BRAND_PATHS[provider] : undefined;
  return (
    <span
      className={`provider-mark ${provider}${tint ? " is-tinted" : ""}${branded ? " is-brand" : ""}`}
      aria-hidden="true"
      data-on={on === undefined ? undefined : String(on)}
      style={tint ? tintStyle(tint) : undefined}
    >
      <svg
        viewBox="0 0 24 24"
        dangerouslySetInnerHTML={{
          __html: (
            branded ??
            PROVIDER_PATHS[provider] ??
            '<path d="M4 2h16v19H4Z" fill="currentColor"/>'
          ).replace(/__UID__/g, uid),
        }}
      />
    </span>
  );
}
/**
 * The closed button's label in its parts, the order they give way in when the
 * composer narrows (modelFit.ts): the account, then the effort, then the name.
 */
export function modelLabelParts(
  selection: ModelSelection,
  model?: ModelDescriptor,
  /** The catalog no longer lists the chat's model for its account: said, never swapped. */
  gone = false,
  /** The catalog finished loading with zero available CLI providers/models on a new local chat. */
  noProviders = false,
): ModelParts {
  if (gone) return { name: selection.model, effort: t("composer.modelPicker.unavailable") };
  // Nothing to choose a model of: said as what there is to do, never as a provider that is not there.
  if (noProviders) return { name: t("composer.modelPicker.connectProvider"), effort: "" };
  // The model's name as its row reads it: "GPT-6 Astra", "Opus 5.5".
  const name = (model && closedLabel(model)) || providerName(selection.provider);
  return { name, effort: thinkingLabel(selection.effort), account: model?.accountName || undefined };
}
export function compactLabel(
  selection: ModelSelection,
  model?: ModelDescriptor,
  /** The catalog no longer lists the chat's model for its account: said, never swapped. */
  gone = false,
) {
  const { name, effort, account } = modelLabelParts(selection, model, gone);
  return gone ? `${name} · ${effort}` : `${name} ${effort}${account ? ` · ${account}` : ""}`;
}


/** Vetro · Lista. Visual.provider is an instance id. */
type Model = ModelDescriptor;
interface Visual {
  provider: string;
  model: string;
  effort: string;
  fast: boolean;
}
const keyOf = instanceId;
const PROVIDERS = ["claude", "codex", "antigravity", "grok", "meta", "opencode", "mistral", "demo"];
const CONTEXT_SUFFIX = /\s*(?:with\s+(\S+)\s+context|\((\S+)\s+context\))$/i;
const LEVEL_SUFFIX = /\s*\((low|medium|high)\)$/i;
const LEVEL_ORDER = ["low", "medium", "high"];
const effortText = (e: string) => e === "auto" ? t("composer.modelPicker.automatic") : thinkingLabel(e);
const baseLabel = catalogModelLabel;
const rowKey = (m: Model) => m.provider + ":" + catalogModelKey(m);
const nativeNames = (m: Model) => m.provider === "antigravity" || m.provider === "opencode" || m.provider === "mistral";
const closedLabel = (m: Model) => nativeNames(m) ? baseLabel(m) : baseLabel(m).replace(/\s+Contributor$/, "");
const levelOf = (m: Model) => nativeNames(m) ? undefined : m.label.match(LEVEL_SUFFIX)?.[1]?.toLowerCase();
const contextOf = (m: Model) => {
  const match = !nativeNames(m) && m.label.match(CONTEXT_SUFFIX);
  return match && (match[1] || match[2]) || "Standard";
};

/** Some adapters encode the effort in the model id. Others supply it separately.
 * Keep just the advertised stops, including a fixed level or no level at all. */
function scaleOf(models: Model[], model: Model) {
  const kin = levelOf(model) ? models.filter((m) =>
    sameInstance(m, model) && levelOf(m) && baseLabel(m) === baseLabel(model),
  ) : [];
  const levels = kin.length
    ? LEVEL_ORDER.filter((level) => kin.some((m) => levelOf(m) === level))
    : model.provider === "mistral"
      ? mistralEffortOrder(model.efforts)
      : model.efforts;
  return { levels, kin };
}
function defaultEffort(model: Model, preferred?: string) {
  return levelOf(model) ?? (preferred && model.efforts.includes(preferred) ? preferred : model.effort);
}
const catalogSelection = (m: Model, v: Visual): ModelSelection => ({
  provider: m.provider,
  providerInstanceId: m.providerInstanceId,
  model: m.model,
  effort: m.efforts.includes(v.effort) ? v.effort : m.effort,
  fast: v.fast && !!m.fastTier,
});
const sameSelection = (a: ModelSelection, b: ModelSelection) =>
  sameInstance(a, b) &&
  a.model === b.model &&
  a.effort === b.effort &&
  a.fast === b.fast;
/** A selection the catalogue does not list yet, or while it loads. */
export function placeholder(models: Model[], s: ModelSelection, loaded = false): Model {
  return {
    provider: s.provider,
    providerInstanceId: s.providerInstanceId,
    model: s.model,
    label: models.length
      ? s.model || providerName(s.provider)
      : loaded
        ? t("composer.modelPicker.noProviderReady")
        : t("composer.modelPicker.loadingCatalog"),
    description: "",
    efforts: s.effort ? [s.effort] : [],
    effort: s.effort,
    fast: false,
    fastTier: s.fast ? "fast" : undefined,
    isDefault: false,
  };
}
/** Remember the last model and level of each account and the shared Speed preference. */
const STORAGE_KEY = "cadrega-model-picker:v1";
const session: {
  memory: Record<string, { model: string; effort: string }>;
  preferred: Record<string, string>;
  recent: string[];
  speed: boolean;
} = (() => {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || "{}") || {};
    const object = (v: unknown) => (v && typeof v === "object" ? v : {});
    return {
      memory: object(saved.memory) as Record<
        string,
        { model: string; effort: string }
      >,
      preferred: object(saved.preferred) as Record<string, string>,
      recent: Array.isArray(saved.recent) ? saved.recent.slice(0, 32) : [],
      speed: saved.speed === true,
    };
  } catch (_) {
    // Navigazione privata o storage corrotto: si resta in memoria.
    return { memory: {}, preferred: {}, recent: [], speed: false };
  }
})();
let saveTimer = 0;
function saveSession() {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  } catch (_) {
    /* Stato sempre conservato in memoria. */
  }
}
function storeSoon() {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(saveSession, 120);
}

/**
 * An account the picker can send back to its sign-in: one of Cadrega's own (managed), turned on,
 * whose session ended. Never the system's default of a command that is not installed or never
 * signed in, and never a provider with no account at all: those are set up in Settings and in the
 * welcome, and the picker lists nothing for them.
 */
export const needsReconnect = (entry: Pick<ProviderEntry, "account">) => !!entry.account?.managed && entry.account.enabled && entry.account.state === "signedOut";

/** Settings' order, hidden and disabled flags apply to browsing and search alike. */
function catalogOf(models: Model[], entries?: ProviderEntry[], colors?: ProviderPrefs["colors"]) {
  const byAccount = new Map<string, Model[]>();
  for (const model of models) {
    const id = keyOf(model);
    if (!byAccount.has(id)) byAccount.set(id, []);
    byAccount.get(id)!.push(model);
  }
  // An account with no models is listed only when it is a real one of Cadrega's own whose sign-in
  // ended (`needsReconnect`): a provider that is not installed or was never set up is no row here.
  const visible = entries
    ? entries.filter((e) => !e.hidden && !e.disabled && (byAccount.has(e.id) || needsReconnect(e))).map((e) => ({ id: e.id, name: entryName(e), preset: e.preset }))
    : [...byAccount.keys()].sort((a, b) => PROVIDERS.indexOf(adapterOf(a)) - PROVIDERS.indexOf(adapterOf(b)))
        .map((id) => ({ id, name: byAccount.get(id)![0]!.accountName ?? providerName(adapterOf(id)), preset: undefined }));
  const labels = new Map<string, string>();
  const tints = new Map<string, ProviderPreset | undefined>();
  const rows = new Map<string, CatalogRow>();
  const titleCounts = new Map<string, number>();
  for (const { id, name, preset } of visible) {
    const adapter = adapterOf(id);
    labels.set(id, name);
    // providerEntries supplies amber even for an untouched Antigravity account.
    const implicitAmber = adapter === "antigravity" && preset?.id === ANTIGRAVITY_PRESET && colors?.[id] !== preset.id;
    tints.set(id, implicitAmber ? undefined : preset);
    const all = byAccount.get(id) ?? [];
    // An account whose sign-in ended has its own «Ricollega» row. Never invent
    // account/model pairs: two accounts can advertise different models.
    for (const model of all.length ? all : [undefined]) {
      const key = model ? rowKey(model) : "signin:" + id;
      const title = model ? baseLabel(model) : name;
      let row = rows.get(key);
      if (!row) {
        row = { key, title, secondary: !!model?.secondary, multi: false, items: [] };
        rows.set(key, row);
        const label = adapter + ":" + title;
        titleCounts.set(label, (titleCounts.get(label) ?? 0) + 1);
      }
      if (!model?.secondary) row.secondary = false;
      if (row.items.length && row.items[0].id !== id) row.multi = true;
      const fields = [name, providerName(adapter), adapterLabel(adapter), adapter, title, model?.label, model?.model, ...(model?.aliases ?? [])];
      row.items.push({ id, model, fields: [...new Set(fields.filter((s): s is string => !!s).map(fold))] });
    }
  }
  for (const row of rows.values()) {
    const { model } = row.items[0];
    if (model && titleCounts.get(model.provider + ":" + row.title)! > 1)
      row.note = model.provider === "opencode" ? opencodeProvider(model.model) : model.model;
  }
  // A catalogue consisting entirely of secondary models still opens on a usable list.
  if (![...rows.values()].some((row) => row.items[0].model && !row.secondary))
    for (const row of rows.values()) row.secondary = false;
  return { labels, tints, rows, byAccount };
}
type Catalog = ReturnType<typeof catalogOf>;
type Candidate = { id: string; model?: Model; fields: string[] };
type CatalogRow = { key: string; title: string; note?: string; secondary: boolean; multi: boolean; items: Candidate[] };
type Scope = { key: string; id: string; model: string; previous: string };
type Result = Candidate & { row: CatalogRow; rank: number; bias: number; order: number };
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

function score(field: string, term: string) {
  if (field === term) return 16;
  if (field.split(" ").includes(term)) return 11;
  if (field.startsWith(term)) return 9;
  if (field.includes(term) || field.replaceAll(" ", "").includes(term)) return 6;
  if (term.length < 3 || /\d/.test(term)) return 0;
  let at = 0;
  for (const ch of term) {
    at = field.indexOf(ch, at) + 1;
    if (!at) return 0;
  }
  return 1;
}

/** One result per model, or one per eligible account in account scope.
 * Match each term against the SAME candidate before grouping. An explicit
 * account, alias, context or embedded level wins over remembered choices. */
function choices(cat: Catalog, query: string, current: Model, scope: Scope | null, others: boolean) {
  const q = fold(query), terms = q ? q.split(" ") : [];
  const recent = [rowKey(current), ...session.recent];
  const best = new Map<string, Result>();
  for (const row of cat.rows.values()) {
    if (scope && row.key !== scope.key) continue;
    if (!scope && !q && (others ? !row.secondary : row.secondary && row.key !== recent[0])) continue;
    const title = fold(row.title);
    const index = recent.indexOf(row.key);
    const order = index < 0 ? recent.length : index;
    for (const item of row.items) {
      const { id, model, fields } = item;
      const account = fields[0];
      const searchIn = scope ? [account] : fields;
      let rank = 0;
      for (const term of terms) {
        const grade = Math.max(...searchIn.map((field) => score(field, term)));
        if (!grade) { rank = -1; break; }
        rank += grade;
      }
      if (rank < 0) continue;
      if (q && searchIn.includes(q)) rank += 24;
      // 'Claude 5 Opus' names Claude 5 even if every account offers Opus 5.5.
      if (account.includes(" ") && (" " + q + " ").includes(" " + account + " ")) rank += 18;
      if (!scope && title && (" " + q + " ").includes(" " + title + " ")) rank += 10 + title.length / 10;
      const active = id === keyOf(current);
      const held = active ? current : session.memory[id];
      const preferred = session.preferred[adapterOf(id)];
      const accountBias = id === scope?.id ? 3 : active ? 2 : id === preferred ? 1 : 0;
      const variant = !model ? 0 : model.model === (scope?.model ?? held?.model) ? 3
        : levelOf(model) && levelOf(model) === held?.effort ? 2 : model.isDefault ? 1 : 0;
      const bias = accountBias * 4 + variant;
      const key = scope ? id : row.key;
      const prior = best.get(key);
      if (!prior || rank > prior.rank || (rank === prior.rank && bias > prior.bias))
        best.set(key, { ...item, row, rank, bias, order });
    }
  }
  return [...best.values()].sort((a, b) => b.rank - a.rank ||
    (scope ? b.bias - a.bias : Number(!a.model) - Number(!b.model) || a.order - b.order));
}

const nativeTrails: Record<string, string[]> = {
  claude: ["#b95636", "#e47851", "#ef996b", "#ffca90"],
  codex: ["#646ce9", "#8983f1", "#ae8cf6", "#dba8ff"],
  antigravity: ["#3389fc", "#27bb86", "#f8ca45", "#ff6260"],
  grok: ["#696f78", "#8c929b", "#a8aeb9", "#dae0e6"],
  meta: ["#175cd3", "#2281ed", "#49acff", "#8ed8ff"],
  opencode: ["#727378", "#94949b", "#aeaeb7", "#dad9de"],
  // Mistral's spectrum, deep to light: its logo's red, orange and amber stripes up to its yellow.
  mistral: ["#e10500", "#fa500f", "#ff8205", "#ffd800"],
  demo: ["#546260", "#879c93", "#b2c7b9", "#def5e5"],
};
function trail(provider: string, preset?: ProviderPreset): CSSProperties {
  const tint = provider !== "antigravity" && preset?.id === NATIVE_PRESETS[provider] ? undefined : preset?.mark;
  const [a,b,c,d] = tint
    ? [`color-mix(in srgb,${tint} 68%,#4253b3)`, tint, tint, `color-mix(in srgb,${tint} 46%,#f4f4ff)`]
    : nativeTrails[provider] ?? nativeTrails.opencode!;
  return { "--mp-a": a, "--mp-b": b, "--mp-c": c, "--mp-d": d, "--mp-glow": tint ?? (provider === "antigravity" ? "#8fc8ff" : c) } as CSSProperties;
}

/** The portal lives in the body. In the helper only one slot of that body
 * is visible. Keep the fog, stack and pointer targets inside that slot. */
class Engine {
  dragging = false;
  reduced = false;
  onExited = () => {};
  onSpace = (_height: number) => {};
  private timer = 0;
  private closing = false;
  private previous = "";
  private reducedQuery?: MediaQueryList;
  syncMotionPreference = () => {
    this.reduced = !!this.reducedQuery?.matches;
    if (this.closing) this.setOpen(false);
  };
  setOpen(open: boolean) {
    this.closing = !open;
    clearTimeout(this.timer);
    if (!open) this.timer = window.setTimeout(() => this.onExited(), this.reduced ? 0 : 210);
  }
  dispose() {
    clearTimeout(this.timer);
  }
  bind(anchor: HTMLElement, layer: HTMLElement, below: boolean, cancel: () => void, gone: () => void) {
    const controller = new AbortController();
    const listen = (target: EventTarget, name: string, handler: EventListener, capture = false) => {
      target.addEventListener(name, handler, { capture, signal: controller.signal });
    };
    const reducedQuery = this.reducedQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    listen(reducedQuery, "change", this.syncMotionPreference);
    this.syncMotionPreference();
    const composer = anchor.closest(".chat-composer") ?? anchor;
    const pane = anchor.closest("[data-menu-bounds],.leaf");
    let reserve = 174;
    const place = () => {
      if (!anchor.isConnected) return gone();
      const bounds = menuBounds(anchor), rect = composer.getBoundingClientRect();
      const paneRect = pane?.getBoundingClientRect();
      const left = Math.max(bounds.left, paneRect?.left ?? 0);
      const right = Math.min(bounds.right, paneRect?.right ?? bounds.right);
      const top = Math.max(bounds.top, paneRect?.top ?? 0);
      const bottom = Math.min(bounds.bottom, paneRect?.bottom ?? bounds.bottom);
      const width = Math.max(0, right - left), height = Math.max(0, bottom - top);
      const above = rect.top - top, under = bottom - rect.bottom;
      const down = below ? under >= 280 || under > above : above < 300 && under > above;
      // A centred new chat or a tall draft can leave too little room even
      // on its better side. Borrow space from the draft before clipping controls.
      // Collapsing search on pointer-down mustn't move the range mid-drag.
      if (!this.dragging) reserve = layer.dataset.expanded === "true" ? 408 : 174;
      const offset = Math.max(8, Math.min(height - reserve, (down ? above + rect.height : bottom - rect.top) + 10));
      const half = Math.min(570, width / 2);
      const x = Math.max(half, Math.min(width - half, rect.left + rect.width / 2 - left));
      const key = [left, top, width, height, down, offset, x].join();
      if (key === this.previous) return;
      this.previous = key;
      if (this.dragging) cancel();
      layer.dataset.placement = down ? "below" : "above";
      this.onSpace(Math.floor(height - offset - 12));
      for (const [property, value] of Object.entries({ left, top, width, height, "--mp-x": x, "--mp-edge": offset }))
        layer.style.setProperty(property, Math.round(value) + "px");
    };
    this.previous = "";
    this.follow = place;
    const resize = new ResizeObserver(place);
    for (const node of [anchor, composer, pane]) if (node) resize.observe(node);
    // Outside the front-only rule: geometry and drag cancellation only.
    listen(window, "resize", place);
    listen(document, "scroll", place, true);
    listen(window, "blur", cancel);
    // Outside the front-only rule: hidden or moving under the software keyboard.
    listen(document, "visibilitychange", () => { if (document.hidden) cancel(); });
    if (window.visualViewport) {
      // Outside the front-only rule: position of the portalled stack.
      listen(window.visualViewport, "resize", place);
      listen(window.visualViewport, "scroll", place);
    }
    place();
    return () => {
      this.follow = () => {};
      resize.disconnect();
      controller.abort();
    };
  }
  follow = () => {};
}

function AccountMark({ id, catalog }: { id: string; catalog: Catalog }) {
  const tint = catalog.tints.get(id);
  return <ProviderMark provider={adapterOf(id)} tint={tint} brand={!tint} />;
}

/**
 * A provider's command that is behind, said in one line where the models are chosen (the Fable 5.2
 * design, «Primo avvio e CLI», view 3): what the picker can do about it at once (update it, switch
 * to a newer copy found on this computer), else where it is done (Settings › Provider › Versioni).
 */
export type CliHintKind = "busy" | "update" | "copy" | "manual" | "done";
export interface CliHint {
  kind: CliHintKind;
  version: ProviderVersion;
  /** `copy`: the newer copy's path. */
  path?: string;
}
/** The commands updated from a picker of this page: their rows say so until the page ends. */
const refreshedHere = new Set<string>();
/** The rows the picker shows, in the core's order: installed commands only, and never «demo». */
export function cliHints(versions: readonly ProviderVersion[], refreshed: ReadonlySet<string> = refreshedHere): CliHint[] {
  const hints: CliHint[] = [];
  for (const version of versions) {
    if (!cliPresent(version)) continue;
    const copy = isBinaryProvider(version.provider) ? newerCopy(version) : undefined;
    if (version.updating) hints.push({ kind: "busy", version });
    else if (version.newer && version.canUpdate) hints.push({ kind: "update", version });
    else if (version.newer && copy) hints.push({ kind: "copy", version, path: copy.path });
    else if (version.newer) hints.push({ kind: "manual", version });
    else if (refreshed.has(version.provider)) hints.push({ kind: "done", version });
  }
  return hints;
}
/** Whether the command behind a provider's models has a newer version: the amber dot on the model button. */
export function cliBehind(versions: readonly ProviderVersion[] | undefined, provider: string) {
  return !!versions?.some((v) => v.provider === provider && cliPresent(v) && v.newer && !v.updating);
}
/** «0.158.0» → «0.158»: a version as the row says it. */
const shortVersion = (version: string | null | undefined) => (version ?? "").replace(/\.0$/, "");

export function CliHintRows({ hints, error, onAct }: { hints: readonly CliHint[]; error?: string; onAct: (hint: CliHint) => void }) {
  const t = useT();
  return (
    <>
      {hints.map((hint) => {
        const v = hint.version,
          installed = shortVersion(v.installed);
        if (hint.kind === "busy")
          return (
            <div key={v.provider} className="mp-cli is-busy" role="status" data-cli={v.provider} data-kind="busy">
              <span className="mp-cli-spin" />
              <span className="mp-cli-text">{t("composer.modelPicker.cli.updating", { name: v.label })}</span>
              <span className="mp-cli-bar">
                <b />
              </span>
            </div>
          );
        if (hint.kind === "done")
          return (
            <div key={v.provider} className="mp-cli is-done" role="status" data-cli={v.provider} data-kind="done">
              <Icon name="checkCircle" />
              <span className="mp-cli-text">
                {v.label} <span className="mp-cli-v">{v.installed}</span> · {t("composer.modelPicker.cli.done")}
              </span>
            </div>
          );
        return (
          <button key={v.provider} type="button" className="mp-cli" data-cli={v.provider} data-kind={hint.kind} onClick={() => onAct(hint)}>
            <Icon name="download" />
            <span className="mp-cli-text">
              {v.label}{" "}
              <span className="mp-cli-v">{hint.kind === "copy" || !v.latest ? installed : `${installed} → ${v.latest}`}</span> ·{" "}
              {hint.kind === "update" ? t("composer.modelPicker.cli.update") : hint.kind === "copy" ? t("composer.modelPicker.cli.copy", { device: deviceName(t) }) : t("composer.modelPicker.cli.manual")}
            </span>
          </button>
        );
      })}
      {error && (
        <div className="mp-cli is-failed" role="alert">
          <span className="mp-cli-text">{error}</span>
        </div>
      )}
    </>
  );
}
/** The rows over the core's own versions: an update or a switch is done from here, the catalog read again by the store. */
export function CliHintsLive({ client, onVersions }: { client: Client; onVersions: () => void }) {
  const store = providerUpdates(client);
  const versions = useCell(store.versions);
  useEffect(() => store.load(), [store]);
  const [error, setError] = useState("");
  const [, redraw] = useState(0);
  const act = (hint: CliHint) => {
    const provider = hint.version.provider;
    if (hint.kind === "manual") return onVersions();
    const work = hint.kind === "copy" && hint.path && isBinaryProvider(provider) ? store.setBinary(provider, hint.path) : store.updateCli(provider, "update");
    setError("");
    void work
      .then((after) => {
        const failed = after.versions.find((v) => v.provider === provider)?.updateError;
        if (failed) return setError(failed);
        refreshedHere.add(provider);
        redraw((n) => n + 1);
      })
      .catch((failure) => setError(failure instanceof Error ? failure.message : String(failure)));
  };
  return <CliHintRows hints={cliHints(versions?.versions ?? [])} error={error} onAct={act} />;
}

function updateFades(list: HTMLElement) {
  list.classList.toggle("above", list.scrollTop > 2);
  list.classList.toggle("below", list.scrollTop + list.clientHeight < list.scrollHeight - 2);
}

export function ModelPicker({
  open,
  anchor,
  selection,
  models,
  entries,
  accountColors,
  onChange,
  onClose,
  onExited,
  onCatalog,
  placement,
  usage,
  loaded = false,
  client,
}: {
  open: boolean;
  anchor: HTMLElement;
  selection: ModelSelection;
  models: ModelDescriptor[];
  /** Settings' providers, in their order and colours. */
  entries?: ProviderEntry[];
  /** A saved amber is distinct from the default Antigravity card colour. */
  accountColors?: ProviderPrefs["colors"];
  onChange: (s: ModelSelection) => void;
  onClose: () => void;
  /** The closing fade has ended: the picker can leave the page. */
  onExited: () => void;
  /** Opens Settings: Default models, Providers to sign an account in, or the commands' versions. */
  onCatalog: (section?: "models" | "providers" | "versions") => void;
  /** An anchor at the top of the pane opens it downwards. */
  placement?: "below";
  /** Limits per provider account (docs/usage.md): what is left shows on its row. */
  usage?: UsageSnapshot | null;
  /** Whether the initial catalog read has completed (distinguishes loading from 0 providers). */
  loaded?: boolean;
  /** The core the picker asks of a command that is behind (its versions, its update); absent, no such row. */
  client?: Client;
}) {
  const t = useT();
  const cat = useMemo(() => catalogOf(models, entries, accountColors), [models, entries, accountColors]);
  const limitsOf = useMemo(
    () => new Map((usage?.accounts ?? []).map((a) => [a.instanceId, a.limits] as const)),
    [usage],
  );

  const front = useFrontOnly(onClose);
  const uid = useId();
  const layer = useRef<HTMLDivElement>(null), root = useRef<HTMLDivElement>(null),
    headBtn = useRef<HTMLButtonElement>(null), slider = useRef<HTMLDivElement>(null),
    range = useRef<HTMLInputElement>(null), channel = useRef<HTMLDivElement>(null),
    queryInput = useRef<HTMLInputElement>(null), viewport = useRef<HTMLDivElement>(null),
    pointerID = useRef<number | null>(null), dragRect = useRef<DOMRect | null>(null),
    dragPick = useRef<{ effort: string; model: string } | null>(null);
  const [e] = useState(() => new Engine());
  const [others, setOthers] = useState(false);
  const [query, setQuery] = useState<string | null>(null);
  const [scope, setScope] = useState<Scope | null>(null);
  const [highlight, setHighlight] = useState<{ key: string; pointer?: boolean } | null>(null);
  const [space, setSpace] = useState(500);
  const [drag, setDragState] = useState<{ effort: string; model: string } | null>(null);
  const expanded = query !== null;
  const committed = models.find((m) => modelMatches(m, selection));
  const selected = committed ?? placeholder(models, selection, loaded);
  const model = drag && models.find((m) => sameInstance(m, selection) && m.model === drag.model) || selected;
  const current = keyOf(model);
  const visual: Visual = {
    provider: current,
    model: model.model,
    effort: drag?.effort ?? defaultEffort(model, selection.effort),
    fast: model.fastTier ? selection.fast : session.speed,
  };
  const { levels, kin } = scaleOf(models, model);
  const index = Math.max(0, levels.indexOf(visual.effort));
  const available = !!committed && cat.labels.has(current);
  const showRange = available && levels.length > 1;
  const speed = available && !!model.fastTier && visual.fast;
  const variants = !nativeNames(model) && !kin.length && available
    ? (cat.byAccount.get(current) ?? []).filter((m) => !levelOf(m) && baseLabel(m) === baseLabel(model))
    : [];
  const heading = closedLabel(model);
  const effort = available ? effortText(visual.effort) : models.length ? t("chat.shared.unavailable") : "";
  const summary = [cat.labels.get(current), heading, effort, speed && "Speed"].filter(Boolean).join(" · ");
  const currentRow = available ? cat.rows.get(rowKey(model)) : undefined;
  const more = [...cat.rows.values()].some((row) => row.secondary && row !== currentRow);
  const remoteSignIn = inOtherWindow() ? t("composer.modelPicker.connectOn", { otherComputer: otherComputer() }) : undefined;
  const results = useMemo(() => query === null ? [] : choices(cat, query, { ...selected, effort: visual.effort }, scope, others),
    [cat, query, selected, visual.effort, scope, others]);
  const resultKey = (hit: Result) => scope ? hit.id : hit.row.key;
  const cursor = highlight ? Math.max(0, results.findIndex((hit) => resultKey(hit) === highlight.key)) : 0;
  const active = results[cursor];
  const compact = space < 370;
  const live = useRef({ visual, model });
  live.current = { visual, model };

  function commit(next: Visual, nextModel: Model) {
    if (!open || !front) return;
    session.memory[next.provider] = { model: next.model, effort: next.effort };
    session.preferred[nextModel.provider] = next.provider;
    session.recent = [...new Set([rowKey(nextModel), ...session.recent])].slice(0, 32);
    session.speed = next.fast;
    storeSoon();
    live.current = { visual: next, model: nextModel };
    const out = catalogSelection(nextModel, next);
    if (!sameSelection(out, selection)) onChange(out);
  }
  function setDrag(value: { effort: string; model: string } | null) {
    dragPick.current = value;
    setDragState(value);
  }

  function setEffort(value: number, preview = false) {
    const effort = levels[value];
    if (!showRange || effort === undefined || effort === live.current.visual.effort) return;
    const next = kin.find((m) => levelOf(m) === effort) ?? model;
    const state = { ...visual, model: next.model, effort };
    if (preview) {
      setDrag({ effort, model: next.model });
      live.current = { visual: state, model: next };
    } else commit(state, next);
  }
  function toggleSpeed() {
    if (available && model.fastTier && !e.dragging) commit({ ...visual, fast: !visual.fast }, model);
  }
  function search(value: string) {
    setHighlight(null);
    setQuery(value);
    queryInput.current?.focus({ preventScroll: true });
  }
  function closeSearch() {
    setScope(null);
    setOthers(false);
    setHighlight(null);
    setQuery(null);
  }
  function accounts(option: Model) {
    setScope({ key: rowKey(option), id: keyOf(option), model: option.model, previous: query ?? "" });
    search("");
  }
  function back() {
    if (scope) {
      search(scope.previous);
      setHighlight({ key: scope.key });
      setScope(null);
    } else if (others) {
      setOthers(false);
      search("");
    } else closeSearch();
  }
  function choose(next: Model, stay = false) {
    const id = keyOf(next);
    if (!cat.labels.has(id)) return;
    const previous = id === current ? visual.effort : session.memory[id]?.effort;
    if (id !== current && available) {
      session.memory[current] = { model: visual.model, effort: visual.effort };
      session.preferred[model.provider] = current;
    }
    if (available) session.recent.unshift(rowKey(model));
    commit({ provider: id, model: next.model, effort: defaultEffort(next, previous), fast: visual.fast }, next);
    if (!stay) closeSearch();
  }
  function selectHit(hit?: Result) {
    if (hit?.model) choose(hit.model);
    else if (hit && !remoteSignIn) onCatalog("providers");
  }
  function scrollList(list: HTMLElement) {
    updateFades(list);
    // Follow native scrolling when the cursor leaves the viewport, without
    // moving the list under the pointer or fighting trackpad momentum.
    const item = list.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!item || !item.offsetHeight) return;
    const mid = item.offsetTop + item.offsetHeight / 2;
    const top = list.scrollTop, bottom = top + list.clientHeight;
    if (mid >= top && mid <= bottom) return;
    const next = mid < top ? Math.ceil(top / item.offsetHeight) : Math.floor(bottom / item.offsetHeight) - 1;
    const visible = results[Math.max(0, Math.min(next, results.length - 1))];
    if (visible && visible !== active) setHighlight({ key: resultKey(visible), pointer: true });
  }
  function readPointer(ev: { clientX: number }) {
    const rect = dragRect.current;
    if (!rect?.width) return;
    const fraction = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
    slider.current?.style.setProperty("--mp-drag", fraction * 100 + "%");
    setEffort(Math.round(fraction * (levels.length - 1)), true);
  }
  /**
   * A drag of the effort ends. Only a release (`release`, the pointer let go over the slider) of
   * the drag still under way, with the picker open and its footer in front, chooses what was
   * dragged to; a drag cancelled (the pointer cancelled or its capture lost, the window's focus
   * gone, the page hidden, the picker closed for any reason) leaves the choice as it was (GPT-6.2
   * Sol's R2 and G4: a cancelled drag, or a release after the picker closed, sent
   * `conversation.configure` for that chat).
   */
  function stopDrag(ev?: { pointerId?: number }, release = false) {
    if (
      !e.dragging ||
      (ev && ev.pointerId !== undefined && ev.pointerId !== pointerID.current)
    )
      return;
    e.dragging = false;
    slider.current?.classList.remove("is-dragging");
    if (
      pointerID.current !== null &&
      range.current?.hasPointerCapture(pointerID.current)
    )
      range.current.releasePointerCapture(pointerID.current);
    pointerID.current = null;
    dragRect.current = null;
    if (dragPick.current) {
      const { visual: now, model: current } = live.current;
      setDrag(null);
      if (release && open && front) commit(now, current);
    }
    if (release) e.follow();
  }

  function onKey(ev: KeyboardEvent) {
    if (!front || !open || ev.isComposing || ev.metaKey || ev.ctrlKey) return;
    const target = ev.target;
    const dialog = root.current;
    if (!dialog || !(target instanceof HTMLElement) || (!dialog.contains(target) && target !== document.body)) return;
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      if (e.dragging) stopDrag();
      if (expanded) back();
      else {
        onClose();
        anchor.focus({ preventScroll: true });
      }
      return;
    }
    if (ev.key === "Tab") {
      const items = [...dialog.querySelectorAll<HTMLElement>("button:not(:disabled),input:not(:disabled)")]
        .filter((item) => item.tabIndex >= 0 && !item.closest("[inert]") && item.getClientRects().length);
      if (!items.includes(target) || target === (ev.shiftKey ? items[0] : items.at(-1))) {
        ev.preventDefault();
        (ev.shiftKey ? items.at(-1) : items[0])?.focus();
      }
      return;
    }
    if (e.dragging) return;
    const key = ev.key;
    // Keep ordinary horizontal arrows for text editing. Alt also works with a query.
    if (expanded && (ev.altKey || (!query && target === queryInput.current))) {
      if (key === "ArrowRight" && !scope && active?.row.multi && active.model) {
        ev.preventDefault();
        accounts(active.model);
        return;
      }
      if (key === "ArrowLeft" && (scope || others)) {
        ev.preventDefault();
        back();
        return;
      }
    }
    if (ev.altKey) return;
    if (target !== queryInput.current && key.length === 1 && key !== " ") {
      ev.preventDefault();
      search(!expanded && key === "/" ? "" : (query ?? "") + key);
      return;
    }
    if (target === range.current) return; // Native range steps, Home and End.
    const context = target.closest(".mp-context");
    if (context && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(key)) {
      ev.preventDefault();
      const buttons = [...context.querySelectorAll("button")];
      const at = buttons.indexOf(target as HTMLButtonElement);
      const next = key === "Home" ? 0 : key === "End" ? buttons.length - 1
        : (at + (key === "ArrowDown" || key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next]?.focus({ preventScroll: true });
      buttons[next]?.scrollIntoView({ block: "nearest" });
      buttons[next]?.click();
      return;
    }
    if (!expanded) {
      if (key === "ArrowLeft" || key === "ArrowRight") {
        ev.preventDefault();
        setEffort(index + (key === "ArrowLeft" ? -1 : 1));
      } else if (key === "ArrowDown" || key === "ArrowUp") {
        ev.preventDefault();
        search("");
      }
      return;
    }
    if (["ArrowDown", "ArrowUp", "PageUp", "PageDown"].includes(key)) {
      ev.preventDefault();
      const by = (key.endsWith("Up") ? -1 : 1) * (key.startsWith("Page") ? 4 : 1);
      const next = cursor + by;
      const hit = results[next < 0 ? results.length - 1 : next >= results.length ? 0 : next];
      if (hit) setHighlight({ key: resultKey(hit) });
      queryInput.current?.focus({ preventScroll: true });
    } else if (key === "Enter" && target === queryInput.current) {
      ev.preventDefault();
      selectHit(active);
    }
  }
  function onOutside(ev: PointerEvent) {
    const target = ev.target as Node;
    if (open && front && !root.current?.contains(target) && !anchor.contains(target)) onClose();
  }
  const handlers = useRef({ onKey, onOutside, stopDrag, onClose });
  handlers.current = { onKey, onOutside, stopDrag, onClose };
  e.onExited = onExited;
  e.onSpace = setSpace;
  useLayoutEffect(() => () => e.dispose(), [e]);

  useLayoutEffect(() => {
    if (!front || !layer.current) return;
    const release = e.bind(anchor, layer.current, placement === "below",
      () => handlers.current.stopDrag(), () => handlers.current.onClose());
    const key = (ev: KeyboardEvent) => handlers.current.onKey(ev);
    const outside = (ev: PointerEvent) => handlers.current.onOutside(ev);
    document.addEventListener("keydown", key, true);
    document.addEventListener("pointerdown", outside, true);
    return () => {
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("pointerdown", outside, true);
      release();
    };
  }, [e, front, anchor, placement]);
  useLayoutEffect(() => {
    if (open) closeSearch();
    e.setOpen(open);
    if (!open) handlers.current.stopDrag();
  }, [open]);
  useLayoutEffect(() => {
    // A parked footer drops its portal immediately (it would occlude the foreground chat).
    if (!front) {
      handlers.current.stopDrag();
      if (!open) {
        e.dispose();
        e.onExited();
      }
    }
  }, [e, front, open]);
  useLayoutEffect(() => { e.follow(); });
  useLayoutEffect(() => {
    if (!open || !front || (!expanded && document.activeElement === range.current)) return;
    (expanded ? queryInput : headBtn).current?.focus({ preventScroll: true });
  }, [front, open, expanded]);

  // The background follows the stack in CSS. Only scroll fades need measurements.
  useLayoutEffect(() => {
    const list = viewport.current;
    if (!front || !list) return;
    const observer = new ResizeObserver(() => updateFades(list));
    observer.observe(list);
    updateFades(list);
    return () => observer.disconnect();
  }, [front, expanded]);

  useLayoutEffect(() => {
    const list = viewport.current;
    if (!list || highlight?.pointer) return;
    const item = list.querySelector<HTMLElement>('[aria-selected="true"]');
    // Keep the keyboard cursor out of both fades without scrolling the chat.
    if (item) {
      const pad = Math.min(34, Math.max(0, (list.clientHeight - item.offsetHeight) / 2));
      const end = item.offsetTop + item.offsetHeight;
      if (item.offsetTop < list.scrollTop + pad) list.scrollTop = item.offsetTop - pad;
      else if (end > list.scrollTop + list.clientHeight - pad) list.scrollTop = end - list.clientHeight + pad;
    } else list.scrollTop = 0;
    updateFades(list);
  }, [front, cursor, highlight, query, scope, others, space, results.length]);

  if (!front) return null;
  const scopeTitle = scope && cat.rows.get(scope.key)?.title;
  const toggleLabel = expanded ? t("chat.shared.closeSearch") : t("composer.modelPicker.searchModels");
  return createPortal(
    <div className="model-picker-layer" ref={layer} data-open={open} data-expanded={expanded} data-compact={compact}>
      <div
        ref={root}
        className="model-picker"
        role="dialog"
        aria-modal="false"
        aria-label={t("composer.modelPicker.selectModelEffortAndSpeed")}
        aria-hidden={!open}
        inert={!open}
        data-provider={model.provider}
        data-speed={speed}
        data-expanded={expanded}
        style={trail(model.provider, cat.tints.get(current))}
      >
        <div className="mp-base">
          <div className="mp-heading-row">
            {query ? (
              <button type="button" className="mp-mark mp-clear" aria-label={t("composer.modelPicker.clearSearch")}
                data-tip={t("composer.modelPicker.clearSearch")} onClick={() => search("")}>
                <Icon name="modelReset" />
              </button>
            ) : (
              <button type="button" className="mp-mark"
                aria-label={expanded ? t("composer.modelPicker.activateSearch") : currentRow?.multi ? t("composer.modelPicker.switchAccountFor") + heading : t("composer.modelPicker.searchModels")}
                data-tip={expanded ? undefined : summary}
                onClick={() => expanded ? queryInput.current?.focus() : currentRow?.multi ? accounts(model) : search("")}>
                {expanded ? <Icon name="search" /> : <AccountMark id={current} catalog={cat} />}
              </button>
            )}
            {expanded ? (
              <label className="mp-field">
                <input type="text" role="combobox" aria-expanded="true" aria-autocomplete="list" aria-controls={uid}
                  aria-activedescendant={active ? uid + "-hit-" + cursor : undefined}
                  aria-label={scopeTitle ? t("composer.modelPicker.searchAccountsFor") + scopeTitle : t("composer.modelPicker.searchModelsProvidersOrAccounts")}
                  aria-description={active?.row.multi && !scope ? t("composer.modelPicker.pressRightArrowInAnEmptyField") : undefined}
                  autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} enterKeyHint="go"
                  maxLength={160} ref={queryInput} placeholder={scope ? t("composer.modelPicker.searchAccounts") : t("composer.modelPicker.searchModels")}
                  value={query} onChange={(ev) => search(ev.currentTarget.value)} />
              </label>
            ) : (
              <button type="button" className="mp-heading" ref={headBtn}
                aria-label={summary + t("composer.modelPicker.chooseAccountAndModel")} aria-expanded="false" aria-haspopup="listbox"
                data-tip={summary} onClick={() => search("")}>
                <span className="mp-name">{heading}</span>
                {effort && <span className="mp-degree" key={effort}>{effort}</span>}
              </button>
            )}
            <button type="button" className="mp-toggle" aria-label={toggleLabel} data-tip={toggleLabel}
              aria-expanded={expanded} aria-controls={expanded ? uid : undefined}
              onClick={() => expanded ? closeSearch() : search("")}>
              <Icon name={expanded ? "close" : "up"} />
            </button>
            {available && !!model.fastTier && (
              <button type="button" className="mp-fast" role="switch" aria-label="Speed"
                aria-checked={speed} aria-keyshortcuts="Meta+Shift+E Control+Shift+E"
                onClick={() => { toggleSpeed(); queryInput.current?.focus({ preventScroll: true }); }}
                data-tip={`Speed ${speed ? t("composer.modelPicker.on") : t("composer.modelPicker.off")}`}>
                <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                  <path d="m14 2-10 12h7l-1 8 10-12h-7z" />
                </svg>
              </button>
            )}
          </div>
          {showRange && (
            <div className="mp-slider" ref={slider} data-max={index === levels.length - 1}
              style={{ "--mp-stop": `${100*index / (levels.length-1)}%` } as CSSProperties}>
              <div className="mp-channel" ref={channel} aria-hidden="true">
                <div className="mp-energy" />
                <div className="mp-scale">{levels.map((level, i) => <i key={level} style={{ left: `${100*i / (levels.length-1)}%` }} />)}</div>
                <div className="mp-pearl" />
              </div>
              <input ref={range} className="mp-range" type="range" min="0" max={levels.length - 1}
                step="1" value={index} aria-label={t("composer.modelPicker.thinkingEffort")} aria-valuetext={effort}
                onChange={(ev) => { if (!e.dragging) setEffort(ev.currentTarget.valueAsNumber); }}
                onPointerDown={(ev) => {
                  if (ev.button !== 0 || e.dragging) return;
                  ev.preventDefault();
                  if (expanded) closeSearch();
                  ev.currentTarget.focus({ preventScroll: true });
                  pointerID.current = ev.pointerId;
                  dragRect.current = channel.current!.getBoundingClientRect();
                  e.dragging = true;
                  slider.current!.classList.add("is-dragging");
                  ev.currentTarget.setPointerCapture(ev.pointerId);
                  readPointer(ev);
                }}
                onPointerMove={(ev) => {
                  if (e.dragging && ev.pointerId === pointerID.current) readPointer(ev);
                }}
                onPointerUp={(ev) => stopDrag(ev, true)}
                onPointerCancel={(ev) => stopDrag(ev)}
                onLostPointerCapture={(ev) => stopDrag(ev)}
              />
            </div>
          )}
          {variants.length > 1 && (
            <div className="mp-context" role="radiogroup" aria-label={t("composer.modelPicker.contextWindow")}>
              {variants.map((m) => (
                <button key={m.model} type="button" role="radio" aria-checked={m.model === model.model}
                  data-variant={m.model} tabIndex={m.model === model.model ? 0 : -1} onClick={() => choose(m, true)}>{contextOf(m)}</button>
              ))}
            </div>
          )}
        </div>

        {expanded && (
          <div className="mp-catalog" data-scope={!!scope}>
            {(scope || others) && (
              <button type="button" className="mp-back" aria-label={t("composer.modelPicker.backToModels")} onClick={back}>
                <Icon name="left" /><span className="mp-name">{scopeTitle ?? t("composer.modelPicker.models")}</span>
              </button>
            )}
            <div className="mp-viewport" ref={viewport} onScroll={(ev) => scrollList(ev.currentTarget)}>
              <div id={uid} role="listbox" aria-label={scope ? t("composer.modelPicker.availableAccounts") : others ? t("composer.modelPicker.moreModels") : t("composer.modelPicker.availableModels")}
                onPointerDown={(ev) => { if (ev.pointerType === "mouse" && ev.button === 0) ev.preventDefault(); }}>
                {results.map((hit, i) => {
                  const { id, row, model: option } = hit;
                  const name = cat.labels.get(id)!;
                  const out = !option;
                  const disabled = out && !!remoteSignIn;
                  const drill = !scope && row.multi;
                  const chosen = id === current && row === currentRow;
                  const limits = limitsOf.get(id);
                  const detail = out ? remoteSignIn ?? t("composer.modelPicker.reconnect") : usageTip(limits);
                  const description = [option && row.title, row.note, name, detail].filter(Boolean).join(" · ");
                  return (
                    <div key={resultKey(hit)} id={uid + "-hit-" + i} className="mp-hit" role="option"
                      aria-selected={cursor === i} aria-current={chosen || undefined} aria-disabled={disabled || undefined}
                      aria-label={description} data-tip={description} data-model={option?.model} data-account={id}
                      onPointerMove={(ev) => {
                        if (cursor !== i && ev.pointerType === "mouse" && (ev.movementX || ev.movementY))
                          setHighlight({ key: resultKey(hit), pointer: true });
                      }}
                      onClick={(ev) => {
                        if (option && drill && (ev.target as Element).closest("[data-accounts]")) accounts(option);
                        else selectHit(hit);
                      }}>
                      <span className="mp-pointer" aria-hidden="true">{chosen ? <Icon name="check" /> : "↵"}</span>
                      {(scope || out) && <AccountMark id={id} catalog={cat} />}
                      <span className="mp-name mp-caption">
                        {scope || out ? name : row.title}
                        {!scope && row.note && <small> · {row.note}</small>}
                      </span>
                      <span className="mp-meta" data-accounts={drill || undefined}
                        data-tip={drill ? t("composer.modelPicker.switchAccountFor") + row.title + " · " + detail : undefined}>
                        {!scope && !out && <span className="mp-name">{name}</span>}
                        {out ? <span className="mp-name">{detail}</span> : <UsageLeft limits={limits} />}
                        {drill && <Icon name="right" />}
                      </span>
                    </div>
                  );
                })}
              </div>
              {!results.length && (
                <div className="mp-empty">
                  {query.trim() ? t("composer.modelPicker.noResultsFor", { trim: query.trim().slice(0, 40) }) : loaded ? t("composer.modelPicker.noProviderReady") : t("composer.modelPicker.loadingCatalog")}
                </div>
              )}
              {!scope && !query.trim() && (
                <div className="mp-settings">
                  {client && !remoteSignIn && <CliHintsLive client={client} onVersions={() => onCatalog("versions")} />}
                  {!others && more && (
                    <button type="button" data-action="others" onClick={() => { setOthers(true); search(""); }}>
                      {t("composer.modelPicker.moreModelsPending")} <Icon name="right" />
                    </button>
                  )}
                  {!remoteSignIn && (
                    <>
                      <button type="button" data-action="providers" onClick={() => onCatalog("providers")}>{loaded && !models.some((m) => isRealProvider(m.provider)) ? t("composer.modelPicker.setUpProviders") : t("composer.modelPicker.manageProviders")}</button>
                      <button type="button" data-action="defaults" onClick={() => onCatalog("models")}>{t("composer.modelPicker.defaultModel")}</button>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
        <span className="mp-sr" role="status" aria-live="polite" aria-atomic="true">
          {expanded ? results.length + (scope ? results.length === 1 ? t("composer.modelPicker.account") : t("composer.modelPicker.accounts") : results.length === 1 ? t("composer.modelPicker.model") : t("composer.modelPicker.modelsLabel")) : summary}
        </span>
      </div>
    </div>,
    document.body,
  );
}
