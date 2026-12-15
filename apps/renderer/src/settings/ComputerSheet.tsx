import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "../ui";
import { Button } from "./controls";
import { ComputerDrawing } from "./ComputerDrawing";
import { canSayYes, dotsOf, stepOf, type SheetState } from "./computersPairing";
import type { ComputersStore } from "./computersStore";
import { codeHint, countdown, doneSay, failureSay, showCode, type EndSay } from "./computersWords";
import { useT } from "../i18n";

/**
 * The pairing, a sheet over Settings (the designer's pick A): the same on both machines, one step
 * at a time (code, words, name) with three dots saying where; on the machine that typed the code
 * the four words are confirmed one at a time. Driven only by the bridge's events (computersPairing.ts).
 */
export function PairingSheet({
  sheet,
  store,
  now: fixedNow,
  onBridge,
}: {
  sheet: SheetState;
  store: ComputersStore;
  /** For pictures and tests: the clock the countdown reads. */
  now?: number;
  /** «Imposta il ponte»: the sheet closes and Avanzate opens on the bridge's address. */
  onBridge: () => void;
}) {
  const t = useT();
  const step = stepOf(sheet),
    dots = dotsOf(sheet),
    offer = sheet.side === "offer";
  const counting = offer && (step === "code" || step === "joined") && !!sheet.expiresAt;
  const now = useNow(fixedNow, counting);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!box.current?.contains(document.activeElement)) box.current?.focus({ preventScroll: true });
  }, [step]);

  let title: string,
    body: ReactNode = null,
    actions: ReactNode;
  const cancel = (
    <Button variant="ghost" onClick={() => store.close()}>
      {t("common.cancel")}
    </Button>
  );
  const ended = step === "done" || step === "failed";
  switch (step) {
    case "asking":
      title = t("settings.computer.visitors.offer");
      body = <Wait>{t("settings.computer.sheet.asking")}</Wait>;
      actions = cancel;
      break;
    case "code":
    case "joined":
      if (offer) {
        title = t("settings.computer.visitors.offer");
        body = (
          <>
            <p className="cp-sheet-body">
              {step === "code" ? t("settings.computer.sheet.offerCode") : t("settings.computer.sheet.joined")}
            </p>
            {step === "code" ? <CodeTiles code={sheet.code!} /> : <Wait>{t("settings.computer.sheet.preparing")}</Wait>}
            {sheet.expiresAt && <Timer expiresAt={sheet.expiresAt} now={now} />}
          </>
        );
      } else {
        title = t("settings.computer.sheet.addTitle");
        body = (
          <>
            <p className="cp-sheet-body">{t("settings.computer.sheet.found")}</p>
            <Wait>{t("settings.computer.sheet.preparing")}</Wait>
          </>
        );
      }
      actions = cancel;
      break;
    case "typing":
      title = t("settings.computer.sheet.addTitle");
      body = (
        <>
          <p className="cp-sheet-body">{t("settings.computer.sheet.typing")}</p>
          <input
            className={`st-input cp-code-input${sheet.problem ? " is-bad" : ""}`}
            aria-label={t("settings.computer.sheet.codeField")}
            aria-invalid={!!sheet.problem}
            placeholder="ABCDE-12345"
            autoFocus
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="characters"
            value={sheet.typed}
            onChange={(e) => store.typeCode(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void store.submitCode();
              }
            }}
          />
          <p className={`cp-sheet-hint${sheet.problem ? " is-bad" : ""}`} role={sheet.problem ? "alert" : undefined}>
            {sheet.problem ?? codeHint()}
          </p>
        </>
      );
      actions = (
        <>
          {cancel}
          <Button variant="primary" disabled={!sheet.typed.trim()} onClick={() => void store.submitCode()}>
            {t("settings.computer.sheet.next")}
          </Button>
        </>
      );
      break;
    case "finding":
      title = t("settings.computer.sheet.addTitle");
      body = (
        <>
          <p className="cp-sheet-body">{t("settings.computer.sheet.finding")}</p>
          <input className="st-input cp-code-input" aria-label={t("settings.computer.sheet.codeField")} readOnly value={sheet.typed} />
          <Wait>{t("settings.computer.page.moment")}</Wait>
        </>
      );
      actions = cancel;
      break;
    case "words": {
      title = t("settings.computer.sheet.compare");
      const theirsYes = sheet.theirs === true && sheet.ours === undefined,
        theirsNo = sheet.theirs === false;
      body = (
        <>
          <p className="cp-sheet-body">{t("settings.computer.sheet.sameFour")}</p>
          <Words sheet={sheet} onTick={(i) => store.tick(i)} />
          {!offer && sheet.ours === undefined && !theirsNo && (
            <p className="cp-sheet-hint">
              {t("settings.computer.sheet.tapEach", { ticks: sheet.ticks, total: sheet.words!.length })}
            </p>
          )}
          {offer && sheet.ours === undefined && !theirsNo && <p className="cp-sheet-hint">{t("settings.computer.sheet.tapThere")}</p>}
          {theirsYes && <p className="cp-sheet-said is-yes">{t("settings.computer.sheet.theirYes")}</p>}
          {theirsNo && (
            <p className="cp-sheet-said is-no" role="alert">
              {t("settings.computer.sheet.theirNo")}
            </p>
          )}
          {sheet.ours === true && !theirsNo && <Wait>{t("settings.computer.sheet.ourYes")}</Wait>}
        </>
      );
      actions =
        sheet.ours === undefined && !theirsNo ? (
          <>
            <Button variant="secondary" onClick={() => void store.answer(false)}>
              {t("settings.computer.sheet.noMatch")}
            </Button>
            <Button variant="primary" disabled={!canSayYes(sheet)} onClick={() => void store.answer(true)}>
              {t("settings.computer.sheet.match")}
            </Button>
          </>
        ) : theirsNo ? (
          <Button variant="secondary" onClick={() => store.close()}>
            {t("common.close")}
          </Button>
        ) : (
          cancel
        );
      break;
    }
    case "name":
      title = offer ? t("settings.computer.sheet.whoEnters") : t("settings.computer.sheet.callIt");
      body = (
        <>
          <p className="cp-sheet-body">{nameSay(sheet, t)}</p>
          <NameInput sheet={sheet} store={store} />
          <Wait>{t("settings.computer.sheet.saving")}</Wait>
        </>
      );
      actions = (
        <>
          {cancel}
          <Button variant="primary" disabled>
            {offer ? t("common.done") : t("common.open")}
          </Button>
        </>
      );
      break;
    case "done": {
      const name = sheet.name.trim() || sheet.done!.other.name,
        say = doneSay(sheet.done!.outcome, sheet.side, sheet.done!.other.name);
      title = say.title;
      body = (
        <>
          <End say={say} art={offer ? undefined : <ComputerDrawing look="on" size={36} />} />
          <label className="cp-sheet-field">
            <span>{offer ? t("settings.computer.sheet.inList") : t("settings.computer.sheet.callItLabel")}</span>
            <NameInput sheet={sheet} store={store} />
          </label>
          {sheet.error && (
            <p className="cp-sheet-hint is-bad" role="alert">
              {sheet.error}
            </p>
          )}
        </>
      );
      actions = offer ? (
        <Button variant="primary" disabled={sheet.busy} onClick={() => void store.finish()}>
          {t("common.done")}
        </Button>
      ) : (
        <>
          <Button variant="secondary" disabled={sheet.busy} onClick={() => void store.finish()}>
            {t("common.done")}
          </Button>
          <Button variant="primary" disabled={sheet.busy} onClick={() => void store.finish(true)}>
            {t("settings.computer.sheet.openName", { name })}
          </Button>
        </>
      );
      break;
    }
    default: {
      const failure = sheet.failure!,
        say = failureSay(failure.reason, sheet.side);
      title = say.title;
      body = (
        <>
          {say.mark === "field" && <input className="st-input cp-code-input is-bad" aria-label={t("settings.computer.sheet.typedCode")} aria-invalid readOnly value={sheet.typed} />}
          <End say={say} message={failure.message} />
        </>
      );
      const next = say.next;
      actions = (
        <>
          <Button variant={next ? "ghost" : "secondary"} onClick={() => store.close()}>
            {t("common.close")}
          </Button>
          {next === "bridge" && (
            <Button variant="primary" onClick={onBridge}>
              {t("settings.computer.bridge.set")}
            </Button>
          )}
          {next && next !== "bridge" && (
            <Button variant="primary" onClick={() => void store.again(next)}>
              {next === "new-code" ? t("settings.computer.sheet.newCode") : next === "retype" || next === "retry" ? t("common.retry") : failure.reason === "half" || failure.reason === "unknown" ? t("settings.computer.sheet.repeat") : t("settings.computer.sheet.restart")}
            </Button>
          )}
        </>
      );
    }
  }

  return (
    <div
      className="st-scrim"
      onPointerDown={(e) => {
        // Outside the sheet only an ended pairing closes: one going on is cancelled with «Annulla».
        if (e.target === e.currentTarget && ended && !sheet.busy) store.close();
      }}
    >
      <div
        ref={box}
        className="st-dialog cp-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        data-step={step}
        data-side={sheet.side}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.stopPropagation();
          if (!sheet.busy || !ended) store.close();
        }}
      >
        <div className="cp-sheet-head">
          <h2>{title}</h2>
          <Button variant="ghost" icon="close" aria-label={t("common.close")} disabled={sheet.busy && ended} onClick={() => store.close()} />
        </div>
        <div className="cp-steps" aria-label={t("settings.computer.sheet.step", { step: dots })}>
          {[1, 2, 3].map((k) => (
            <i key={k} className={k <= dots ? "is-on" : undefined} />
          ))}
          <span>{t(["settings.computer.sheet.stepCode", "settings.computer.sheet.stepWords", "settings.computer.sheet.stepName"][dots - 1]!)}</span>
        </div>
        {body}
        <div className="st-dialog-actions">{actions}</div>
      </div>
    </div>
  );
}

function nameSay(sheet: SheetState, t: ReturnType<typeof useT>) {
  if (sheet.side === "offer") return t("settings.computer.sheet.nameOffer");
  return sheet.theirName ? t("settings.computer.sheet.nameAcceptAs", { name: sheet.theirName }) : t("settings.computer.sheet.nameAccept");
}

function NameInput({ sheet, store }: { sheet: SheetState; store: ComputersStore }) {
  const t = useT();
  return (
    <input
      className="st-input cp-name-input"
      aria-label={sheet.side === "offer" ? t("settings.computer.sheet.nameFieldOffer") : t("settings.computer.sheet.nameFieldAccept")}
      spellCheck={false}
      value={sheet.name}
      disabled={sheet.busy}
      onChange={(e) => store.editName(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter" && sheet.done) {
          e.preventDefault();
          void store.finish(sheet.side === "accept");
        }
      }}
    />
  );
}

/** The code as the other screen must type it: one tile per character, a dash in the middle. */
export function CodeTiles({ code }: { code: string }) {
  const t = useT();
  const shown = showCode(code);
  return (
    <div className="cp-code" role="img" aria-label={t("settings.computer.sheet.code", { code: shown.split("").join(" ") })}>
      {[...shown].map((ch, i) =>
        ch === "-" ? (
          <span key={i} className="cp-code-dash" aria-hidden="true">
            –
          </span>
        ) : (
          <span key={i} className="cp-code-char" aria-hidden="true">
            {ch}
          </span>
        ),
      )}
    </div>
  );
}

/** The four words; on the side that typed the code, a button each, confirmed in order. */
function Words({ sheet, onTick }: { sheet: SheetState; onTick: (index: number) => void }) {
  const t = useT();
  const tapping = sheet.side === "accept" && sheet.ours === undefined && sheet.theirs !== false;
  return (
    <div className="cp-words">
      {sheet.words!.map((word, i) => {
        const ticked = sheet.side === "accept" && i < sheet.ticks,
          next = tapping && i === sheet.ticks;
        const inner = (
          <>
            <small>{i + 1}</small>
            {word}
            {ticked && <Icon name="check" className="cp-word-tick" />}
          </>
        );
        return tapping ? (
          <button
            key={i}
            type="button"
            className={`cp-word${ticked ? " is-ticked" : ""}${next ? " is-next" : ""}`}
            aria-pressed={ticked}
            aria-label={t(ticked ? "settings.computer.sheet.wordSeen" : "settings.computer.sheet.word", { n: i + 1, word })}
            aria-disabled={!ticked && !next}
            onClick={() => onTick(i)}
          >
            {inner}
          </button>
        ) : (
          <span key={i} className={`cp-word${ticked ? " is-ticked" : ""}`}>
            {inner}
          </span>
        );
      })}
    </div>
  );
}

function End({ say, message, art }: { say: EndSay; message?: string; art?: ReactNode }) {
  return (
    <div className="cp-end">
      {art ?? (say.mark !== "field" && (
        <span className={`cp-end-mark is-${say.mark}`} aria-hidden="true">
          <Icon name={say.mark === "ok" ? "check" : say.mark === "again" ? "refresh" : "close"} />
        </span>
      ))}
      <div className="cp-end-copy">
        {say.body && <p className={say.mark === "field" ? "cp-sheet-body is-bad" : "cp-sheet-body"}>{say.body}</p>}
        {say.exact && <p className="cp-sheet-body cp-exact">{say.exact}</p>}
        {message && message !== say.body && <p className="cp-sheet-hint">{message}</p>}
        {say.hint && <p className="cp-sheet-hint">{say.hint}</p>}
      </div>
    </div>
  );
}

function Wait({ children }: { children: ReactNode }) {
  return (
    <div className="cp-wait" role="status">
      <span className="cp-spin" aria-hidden="true" />
      {children}
    </div>
  );
}

function Timer({ expiresAt, now }: { expiresAt: number; now: number }) {
  const t = useT();
  // The bar's whole is the most time this code was seen to have left.
  const most = useRef(0);
  const left = Math.max(0, expiresAt - now);
  most.current = Math.max(most.current, left);
  return (
    <div className="cp-timer">
      <span className="cp-timer-bar">
        <b style={{ width: `${most.current ? (left / most.current) * 100 : 0}%` }} />
      </span>
      <span>{t("settings.computer.sheet.expires", { time: countdown(expiresAt, now) })}</span>
    </div>
  );
}

/** The clock, once a second while `running`; a fixed one for pictures and tests. */
function useNow(fixed: number | undefined, running: boolean) {
  const [now, setNow] = useState(() => fixed ?? Date.now());
  useEffect(() => {
    if (fixed !== undefined || !running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [fixed, running]);
  return fixed ?? now;
}
