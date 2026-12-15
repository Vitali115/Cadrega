import { useT } from "./i18n";
import { armAnchor, armControl } from "./surfaces/arming";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import type { Client } from "@cadrega/client";
import {
  ONCE_OPTIONS,
  type Approval,
  type PermissionOption,
} from "@cadrega/contracts";
import { inOtherWindow, otherComputer, undelivered } from "./inWindow";
import { permissionShortcut } from "./permission-shortcuts";
import "./permissions.css";

/**
 * A command or payload of any length keeps the card, and its buttons, on screen:
 * a few lines first, the whole text one click away in a bounded, scrollable box.
 * What is cut is always announced; nothing is approved unseen by design.
 */
function Clamped({ text, code = false }: { text: string; code?: boolean }) {
  const t = useT();
  const box = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false),
    [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || open) return;
    const measure = () => setCut(el.scrollHeight > el.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text, open]);
  const Tag = code ? "pre" : "p";
  return (
    <div className="permission-clamp" data-cut={cut || open || undefined}>
      <Tag
        ref={box as never}
        className={code ? "permission-code" : "permission-resource"}
        data-open={open || undefined}
        tabIndex={open ? 0 : undefined}
      >
        {text}
      </Tag>
      {(cut || open) && (
        <button
          type="button"
          className="permission-more"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open
            ? t("chat.shared.showLess")
            : t("composer.permissionCard.showAll", { split: text.split("\n").length > 1 ? t("composer.permissionCard.lines", { split: text.split("\n").length }) : t("composer.permissionCard.characters", { toLocaleString: text.length.toLocaleString() }) })}
        </button>
      )}
    </div>
  );
}

export function PermissionCard({
  approval,
  client,
  first = false,
}: {
  approval: Approval;
  client: Client;
  first?: boolean;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);
  const locked = useRef(false),
    root = useRef<HTMLElement>(null);
  const options = approval.options ?? ONCE_OPTIONS;
  const deny = options.find((o) => !o.allow);
  const primary = options.find(
    (o) => o.allow && (o.scope === "once" || o.scope === "turn"),
  );
  const remember = options.find(
    (o) => o.allow && (o.scope === "session" || o.scope === "persistent"),
  );
  const mac =
    typeof navigator === "undefined" ||
    /Mac|iPhone|iPad/.test(navigator.platform);
  const commandKey = mac ? "⌘" : "Ctrl";
  // Another Computer's page inside this Mac's window (inWindow.ts): the KEYBOARD never decides its
  // permission (the conductor's rule 8). A click or an accessibility press on one of its buttons
  // does; Return and Space on those buttons do nothing there, even with the focus put there with
  // Tab, and the card says so. The card never takes the focus by itself, and no shortcut decides
  // it (1, 2, 3, Esc, ↵, ⌘↵): a Return admitted for the reply's field activates nothing of it,
  // whatever has the focus when it comes. Until keyboard commands carry the control they were
  // made for (wire 4), keyboard-only use decides that Computer's permissions from its own window
  // («Apri»). Its own window and this Mac's chats keep everything as it is.
  const deliberate = inOtherWindow();
  // A key that would activate a button of the card (Return on keydown, Space on keyup): stopped.
  const keyboardActivation = (e: KeyboardEvent<HTMLElement>) => {
    if (!deliberate || (e.key !== "Enter" && e.key !== " ")) return;
    if (!(e.target as HTMLElement).closest?.("button")) return;
    e.preventDefault();
    e.stopPropagation();
  };
  useEffect(() => {
    if (deliberate) return;
    // Do not steal focus from a draft, a questionnaire or another conversation:
    // a key typed for a message must never answer a permission. An empty
    // composer holds nothing to protect, so the card takes the keyboard.
    const active = document.activeElement;
    if (
      first &&
      (active === document.body ||
        (active instanceof HTMLTextAreaElement && !active.value))
    )
      root.current?.focus({ preventScroll: true });
  }, [first]);
  const resolve = async (option?: PermissionOption) => {
    if (!option || locked.current) return;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      await client.request({
        method: "approval.resolve",
        conversationId: approval.conversationId,
        runId: approval.runId,
        id: approval.id,
        allow: option.allow,
        optionId: option.id,
      });
    } catch (e) {
      // Another Computer's page whose link dropped (P5): «not sent» or «da verificare», said here,
      // beside the gesture; never answered again by itself.
      setError(undelivered(e, otherComputer(), { resent: false, gesture: t("composer.permissionCard.permissionResponse") }) ?? (e instanceof Error ? e.message : String(e)));
      locked.current = false;
      setBusy(false);
    }
  };
  return (
    <section
      className="permission-card"
      // Every button of a permission's card answers it: on another Computer's page they act only on a
      // card that has been still for a moment (surfaces/arming.ts), its subject this request.
      {...armAnchor(`card:${approval.conversationId}:${approval.id}`)}
      {...armControl}
      ref={root}
      tabIndex={0}
      aria-labelledby={`permission-title-${approval.id}`}
      aria-busy={busy}
      onKeyDownCapture={keyboardActivation}
      onKeyUpCapture={keyboardActivation}
      onKeyDown={(e) => {
        if (deliberate) return;
        if (
          (e.target as HTMLElement).closest(
            "input,textarea,select,[contenteditable=true]",
          )
        )
          return;
        const action = permissionShortcut(e.nativeEvent);
        if (!action) return;
        e.preventDefault();
        e.stopPropagation();
        // A second deliberate click is required to persist a rule. A held key
        // cannot approve subsequent requests or confirm a remembered grant.
        if (action === "remember") {
          if (remember && !busy) setConfirm(true);
        } else if (confirm && action === "deny") setConfirm(false);
        else void resolve(action === "deny" ? deny : primary);
      }}
    >
      <h3 id={`permission-title-${approval.id}`}>{approval.title}</h3>
      {deliberate && <p className="permission-scope">{t("composer.permissionCard.clickToDecideYouCantUseThe")}</p>}
      {approval.resource && <Clamped text={approval.resource} />}
      {approval.reason && (
        <p className="permission-reason">{approval.reason}</p>
      )}
      <Clamped text={approval.detail} code />
      {primary?.scope === "turn" && (
        <p className="permission-scope" id={`permission-scope-${approval.id}`}>
          {primary.description}
        </p>
      )}
      {confirm && remember && (
        <div
          className="permission-confirmation"
          role="group"
          aria-label={t("composer.permissionCard.confirmPermissionScope")}
        >
          <p>
            {remember.description ??
              t("composer.permissionCard.thisPermissionAlsoAppliesToFutureMatching")}
          </p>
          <div>
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirm(false)}
            >
              {t("chat.shared.back")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void resolve(remember)}
            >
              {t("chat.shared.confirm")} {remember.scope === "persistent" ? t("composer.permissionCard.rule") : t("composer.permissionCard.session")}
            </button>
          </div>
        </div>
      )}
      {error && (
        <p className="permission-error" role="alert">
          {error}
        </p>
      )}
      <footer className="permission-actions">
        <button
          type="button"
          disabled={busy || !deny}
          onClick={() => void resolve(deny)}
          aria-keyshortcuts={deliberate ? undefined : "1 Escape"}
          className="permission-deny"
        >
          {t("composer.permissionCard.deny")}
          {!deliberate && (
            <>
              {" "}
              <kbd>1</kbd>
              <kbd>Esc</kbd>
            </>
          )}
        </button>
        <div className="permission-allow-actions">
          <button
            type="button"
            disabled={busy || !remember}
            onClick={() => setConfirm(true)}
            title={
              remember?.description ??
              t("composer.permissionCard.theProviderHasNoRuleToRemember")
            }
            aria-keyshortcuts={deliberate ? undefined : "2 Meta+Shift+Enter Control+Shift+Enter"}
          >
            {remember?.label ?? t("composer.permissionCard.alwaysAllow")}
            {!deliberate && (
              <>
                {" "}
                <kbd>2</kbd>
                <span className="permission-chord" aria-hidden="true">
                  <kbd>⇧</kbd>
                  <kbd>{commandKey}</kbd>
                  <kbd>↵</kbd>
                </span>
              </>
            )}
          </button>
          <button
            type="button"
            className="permission-primary"
            disabled={busy || !primary}
            onClick={() => void resolve(primary)}
            aria-keyshortcuts={deliberate ? undefined : "3 Meta+Enter Control+Enter"}
            aria-describedby={
              primary?.scope === "turn"
                ? `permission-scope-${approval.id}`
                : undefined
            }
          >
            {primary?.label ?? t("composer.permissionCard.allowOnce")}
            {!deliberate && (
              <>
                {" "}
                <kbd>3</kbd>
                <span className="permission-chord" aria-hidden="true">
                  <kbd>{commandKey}</kbd>
                  <kbd>↵</kbd>
                </span>
              </>
            )}
          </button>
        </div>
      </footer>
    </section>
  );
}
