import { useEffect, useState } from "react";
import type { BrowserTab } from "../../../packages/contracts/src/browser";
import { t, useT } from "./i18n";

type Held = NonNullable<BrowserTab["held"]>;

/**
 * What the browser's row says while the person holds a page an agent drives (docs/browser.md,
 * «Cursore dell'agente e takeover»): until when, or that a field of theirs keeps it. The same
 * words as the native shell's row (apps/shell/src/panel/browser.rs `held_notice`).
 */
export function heldNotice(held: Held, now: number) {
  if (held.field) return t("browser.held.field");
  const seconds = Math.ceil((held.until - now) / 1000);
  return seconds >= 1 ? t("browser.held.resumesIn", { seconds }) : t("browser.held.resumesNow");
}

/**
 * The notice, in the address's place for the moment the page is held, with «Tienila» to keep
 * it. A click on its words puts the address back, to be written in.
 */
export function HeldNotice({ held, onKeep, onAddress }: { held: Held; onKeep?: () => void; onAddress: () => void }) {
  const t = useT();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (held.field) return;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [held.field]);
  return (
    <div className="browser-address browser-held" role="status" aria-live="polite">
      <span className="browser-held-text" onClick={onAddress}>
        {heldNotice(held, now)}
      </span>
      {onKeep && (
        <button type="button" className="browser-held-keep" onClick={onKeep}>
          {t("browser.held.keep")}
        </button>
      )}
    </div>
  );
}
