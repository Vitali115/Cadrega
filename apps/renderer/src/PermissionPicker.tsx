import { useT } from "./i18n";
import { useRef, useState } from "react";
import type { Client } from "@cadrega/client";
import { permissionModeFor, permissionModes, type Conversation, type Provider,
  type PermissionMode, type PermissionPreferences } from "@cadrega/contracts";
import { Popover } from "./Popover";
import { PermissionIcon } from "./PermissionIcon";
import { Icon, providerLabel } from "./ui";
import { modelStore, pickerPermissionModes } from "./models";
import { otherComputer, undelivered } from "./inWindow";
import { useCell } from "./ui";
import "./permissions.css";

export function PermissionPicker({ client, conversation, provider, draftPermissions,
  onDraftChange, disabled = false, onOpen }: {
  client: Client; conversation?: Conversation; provider: Provider;
  draftPermissions?: PermissionPreferences;
  onDraftChange?: (value: PermissionPreferences) => void;
  disabled?: boolean; onOpen?: () => void;
}) {
  const t = useT();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const locked = useRef(false);
  const preferences = conversation?.permissions ?? draftPermissions;
  const catalog = useCell(modelStore(client).catalog);
  const mode = permissionModeFor(preferences, provider);
  const rows = pickerPermissionModes(provider, catalog);
  const selected = rows.find((row) => row.id === mode);
  const running = !!conversation?.runId;
  const runningProvider = conversation?.runningProvider ?? provider;
  const active = conversation?.runningPermissionMode;
  const activeLabel = active ? permissionModes(runningProvider).find((row) => row.id === active)?.label : undefined;
  const pending = running && (runningProvider !== provider || active !== mode);
  const close = () => { setAnchor(null); setConfirm(false); };
  const choose = async (next: PermissionMode) => {
    if (locked.current || disabled) return;
    locked.current = true; setBusy(true); setError("");
    try {
      if (conversation) await client.request({ method: "permissions.configure",
        conversationId: conversation.id, provider, mode: next });
      else onDraftChange?.({ ...preferences, [provider]: next });
      close(); anchor?.focus();
    } catch (e) {
      // Another Computer's chat: not received (503), or not known whether that Computer changed it
      // (502): said so. The button keeps the level that Computer last said, never the one chosen.
      setError(undelivered(e, otherComputer(), { resent: false, gesture: t("composer.permissionPicker.permissionChange") }) ?? (e instanceof Error ? e.message : String(e)));
    }
    finally { locked.current = false; setBusy(false); }
  };
  if (provider === "demo" || !rows.length) return null;
  return <div className="permission-picker">
    <button type="button" className="permission-mode-button" data-mode={mode}
      data-pending={pending || undefined}
      disabled={disabled || busy} aria-haspopup="menu" aria-expanded={!!anchor}
      aria-label={t("composer.permissionPicker.permissions", { providerLabel: providerLabel(provider), detail: selected?.label ?? t("chat.shared.unavailable") })}
      title={pending ? t("composer.permissionPicker.selectedForTheNextTurnActive", { value: activeLabel ?? t("composer.permissionPicker.starting") }) : selected?.description ?? t("composer.permissionPicker.chooseAModeSupportedByTheProvider")}
      onClick={(e) => { if (anchor) close(); else { onOpen?.(); setError(""); setAnchor(e.currentTarget); } }}>
      <PermissionIcon mode={mode} /><span>{busy ? t("composer.permissionPicker.updating") : selected?.label ?? t("chat.shared.unavailable")}</span>
      <Icon name="down" className="permission-chevron" />
    </button>
    {pending && <span className="permission-pending" role="status">
      {t("composer.permissionPicker.nextTurnActive")} {providerLabel(runningProvider)} {activeLabel ?? t("composer.permissionPicker.starting")}
    </span>}
    {/* From the labelled button the menu starts at its left edge; from the icon
        on a one-line composer it is centred over it. */}
    {/* The question is a narrower sheet than the menu: a column of words, not a row of them
        (permissions.css, the confirmations' grammar). */}
    {anchor && <Popover anchor={anchor} onClose={close} width={confirm ? 440 : 600}
      align={anchor.closest(".chat-composer.is-compact") ? undefined : "start"}
      className={`permission-menu ${confirm ? "is-confirm" : ""}`} label={t("composer.permissionPicker.permissionsWithValue", { provider })} role={confirm ? "dialog" : "menu"}>
      {confirm ? <div className="permission-warning">
        <span className="permission-warning-signal" aria-hidden="true"><PermissionIcon mode="fullAccess" /></span>
        <strong>{t("composer.permissionPicker.enable")} {rows.find(row => row.id === "fullAccess")?.label}?</strong>
        <p>{t("composer.permissionPicker.theProviderWillBeAbleToAccess")}</p>
        {running && <>
          <span className="permission-warning-mark" aria-hidden="true"><Icon name="clock" /></span>
          <p className="permission-warning-note">{t("composer.permissionPicker.ifTheProcessCantApplyItNow")}</p>
        </>}
        {/* «Annulla» holds the focus: Return alone never lifts the approvals. The arrows move between the two. */}
        <div className="permission-warning-actions" onKeyDown={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
          const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
          if (at < 0) return;
          e.preventDefault(); e.stopPropagation();
          buttons[(at + (e.key === "ArrowLeft" ? buttons.length - 1 : 1)) % buttons.length]?.focus();
        }}>
          <button type="button" autoFocus disabled={busy} onClick={() => setConfirm(false)}>{t("chat.shared.cancel")}</button>
          <button type="button" className="permission-warning-ok" disabled={busy} onClick={() => void choose("fullAccess")}>{t("composer.permissionPicker.enableFullAccess")}</button>
        </div>
      </div> : <div onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
        const row = /^[1-4]$/.test(e.key) ? rows[Number(e.key) - 1] : undefined;
        if (!row) return;
        e.preventDefault(); e.stopPropagation();
        if (row.id === "fullAccess" && mode !== "fullAccess") setConfirm(true);
        else void choose(row.id);
      }}>
        <div className="permission-menu-heading">
          {t("composer.permissionPicker.howToApproveActionsBy")} {providerLabel(provider)}?
        </div>
        {/* Digits 1–4 still pick a row; the reference shows no numbers. */}
        {rows.map((row, i) => <button type="button" key={row.id}
          className="permission-menu-row" data-mode={row.id} role="menuitemradio"
          aria-checked={mode === row.id} aria-keyshortcuts={String(i + 1)} disabled={busy}
          onClick={() => row.id === "fullAccess" && mode !== "fullAccess" ? setConfirm(true) : void choose(row.id)}>
          <PermissionIcon mode={row.id} />
          <span className="permission-menu-copy"><span>{row.label}</span><small>{row.description}</small></span>
          <span className="permission-check" aria-hidden="true">{mode === row.id ? "✓" : ""}</span>
        </button>)}
        {running && <p className="permission-menu-note">{provider !== "claude"
          ? t("composer.permissionPicker.changesApplyFromTheNextTurnCommands", { providerLabel: providerLabel(provider) })
          : t("composer.permissionPicker.claudeAppliesSupportedChangesToTheActive")}</p>}
      </div>}
      {error && <p className="permission-error" role="alert">{error}</p>}
    </Popover>}
  </div>;
}
