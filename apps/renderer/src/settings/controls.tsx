import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from "react";
import { CxMenu, type CxItem } from "../CxMenu";
import { useT } from "../i18n";
import { Icon } from "../ui";

/**
 * Settings' building blocks, in Codex's shape: a page title, groups of rows in a
 * card, and on the right of each row a control (switch, segmented, select,
 * button). Every page is made of these, so they read and behave alike.
 */

export function Page({
  title,
  description,
  actions,
  children,
}: {
  /** Text, or a mark and text (Orchestra's). */
  title: ReactNode;
  description?: ReactNode;
  /** Beside the title: the page's own action (refresh, add). */
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="st-page">
      <PageHead title={title} description={description} actions={actions} />
      {children}
    </div>
  );
}

/**
 * The head of a page that has no hero: its name, one line about it, and at the right its state or
 * its action. `Page` opens with it; a section of the modal that draws its own tabs uses it alone,
 * with `<SectionTabs/>` right under it (Gesti e Panoramica, Voce) or its groups (Bot).
 */
export function PageHead({
  title,
  description,
  actions,
}: {
  /** Text, or a mark and text. */
  title: ReactNode;
  description?: ReactNode;
  /** At the right, on the title's line: the page's state (a count, what is in use) or its action. */
  actions?: ReactNode;
}) {
  return (
    // The page's name, where the modal's tabs look for it: once it is out of sight they say it.
    <header className="st-page-head" data-st-title="">
      <div className="st-page-copy">
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {actions && <div className="st-page-actions">{actions}</div>}
    </header>
  );
}

export function Group({
  title,
  description,
  actions,
  children,
  plain = false,
}: {
  title?: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  /** Rows of their own (a list that draws its own card). */
  plain?: boolean;
}) {
  return (
    <section className="st-group">
      {(title || actions) && (
        <div className="st-group-head">
          <div className="st-group-copy">
            {title && <h2>{title}</h2>}
            {description && <p>{description}</p>}
          </div>
          {actions && <div className="st-group-actions">{actions}</div>}
        </div>
      )}
      {plain ? children : <div className="st-card">{children}</div>}
    </section>
  );
}

export function Row({
  id,
  title,
  description,
  control,
  children,
  disabled = false,
  sub = false,
  leading,
  className,
  onClick,
}: {
  /** The search's anchor: Settings scrolls to it and lights it. */
  id?: string;
  title: ReactNode;
  description?: ReactNode;
  control?: ReactNode;
  /** Under the title and description, across the row (a slider, a text box). */
  children?: ReactNode;
  disabled?: boolean;
  /** A row that belongs to the one over it (what a switch turns on): indented under it. */
  sub?: boolean;
  leading?: ReactNode;
  /** A page's own kind of row (Orchestra's accounts, indented under their provider). */
  className?: string;
  /** The row pressed whole: it goes somewhere (a view, the Wallet). A control in it keeps its own press. */
  onClick?: () => void;
}) {
  // A press on a control of the row is the control's.
  const own = (target: EventTarget, row: HTMLElement) => (target as HTMLElement).closest?.("button,a,input,select,textarea,[role='switch'],[role='radio']") === null || target === row;
  return (
    <div
      className={`st-row${disabled ? " is-disabled" : ""}${sub ? " is-sub" : ""}${onClick ? " is-link" : ""}${className ? ` ${className}` : ""}`}
      data-setting={id}
      {...(onClick && !disabled
        ? {
            role: "button",
            tabIndex: 0,
            onClick: (e: React.MouseEvent<HTMLDivElement>) => own(e.target, e.currentTarget) && onClick(),
            onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => {
              if ((e.key !== "Enter" && e.key !== " ") || e.target !== e.currentTarget) return;
              e.preventDefault();
              onClick();
            },
          }
        : {})}
    >
      <div className="st-row-main">
        {leading && <div className="st-row-leading">{leading}</div>}
        <div className="st-row-copy">
          <div className="st-row-title">{title}</div>
          {description && <div className="st-row-description">{description}</div>}
        </div>
        {control && <div className="st-row-control">{control}</div>}
      </div>
      {children && <div className="st-row-extra">{children}</div>}
    </div>
  );
}

/**
 * One line of a hero's settings: a label and its control, as macOS lays them.
 * `say` is the line's state in one sentence, beside the control («On. …», why it
 * cannot work here); `wide` puts a long one on its own row, `tone` warns.
 */
export function Line({
  id,
  label,
  children,
  say,
  tone,
  wide = false,
}: {
  id?: string;
  label: string;
  children?: ReactNode;
  say?: ReactNode;
  tone?: "warn" | "faint";
  wide?: boolean;
}) {
  return (
    <div className="st-hero-line" data-setting={id}>
      <span className="st-hero-label">{label}</span>
      <div className="st-hero-control">
        {children}
        {say && <span className={`st-say${tone ? ` is-${tone}` : ""}${wide ? " is-wide" : ""}`}>{say}</span>}
      </div>
    </div>
  );
}

/**
 * A page's scene, as Appearance and Stili open: a stage on top (the thing the
 * page sets, live), a pill under it that says what it is and how it stands, and
 * the page's lines below, in one sheet. The stage is the style's frame and the
 * sheet its card (`--s-frame-*`, `--s-card-*`); in Flat, which sets neither,
 * Settings' own grounds. `glow` tints the stage from the top (a colour).
 */
export function Scene({
  id,
  head,
  stage,
  pill,
  glow,
  compact = false,
  children,
}: {
  id?: string;
  /** A line over the stage, in the sheet: what turns the whole scene on (Orchestra's switch). */
  head?: ReactNode;
  stage: ReactNode;
  pill?: ReactNode;
  glow?: string;
  /** A short stage: a drawing, not the page's subject (the pill on Voice). */
  compact?: boolean;
  children?: ReactNode;
}) {
  return (
    <section className={`st-scene${compact ? " is-compact" : ""}`} data-setting={id}>
      {head && <div className="st-scene-head">{head}</div>}
      <div className="st-scene-stage" style={glow ? ({ "--st-glow": glow } as CSSProperties) : undefined}>
        {stage}
        {pill}
      </div>
      {children}
    </section>
  );
}

/** A short heading over a sheet's lines, where one sheet holds several kinds of them (Account, Colour…). */
export function SheetTitle({ children }: { children: ReactNode }) {
  return <div className="st-sheet-title">{children}</div>;
}

/** Lines in the style's card material, without a stage (a group's body). */
export function Sheet({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`st-sheet ${className}`.trim()}>{children}</div>;
}

/** The pill on a scene's stage: what it shows, its state, its look, between thin rules. */
export function StatePill({ parts }: { parts: ReactNode[] }) {
  return (
    <div className="st-state-pill">
      {parts.filter(Boolean).map((part, i) => (
        <span key={i} className="st-state-pill-part">
          {part}
        </span>
      ))}
    </div>
  );
}

export interface TileOption<T extends string> {
  value: T;
  /** The choice drawn: a small orb, a mark. */
  art?: ReactNode;
  /** Its name, under the art (tiles) or beside it (chips); a dot shows none. */
  label?: string;
  /** A quiet second line under the label (tiles only): what the choice holds. */
  hint?: string;
  title?: string;
  disabled?: boolean;
}

/**
 * Choices drawn as what they are, not a menu: `tile` (art over a name, as
 * Appearance's themes), `dot` (art alone, as the accent colours; a dot with a
 * label is a small pill) and `chip` (art beside a name, in a row that scrolls
 * sideways when it is long). One radio group: the arrows move through it and
 * choose, Home and End go to the first and the last, as macOS's do. The chosen one is raised (`--s-button-*`).
 */
export function Tiles<T extends string>({
  label,
  value,
  options,
  onChange,
  kind = "tile",
  scroll = false,
}: {
  label: string;
  value: T | null;
  options: TileOption<T>[];
  onChange: (value: T) => void;
  kind?: "tile" | "dot" | "chip";
  scroll?: boolean;
}) {
  const row = useRef<HTMLDivElement>(null);
  // A long row fades on the sides it can scroll to, and shows its chosen one.
  const [edges, setEdges] = useState("");
  const measure = () => {
    const el = row.current;
    if (!el) return;
    const start = el.scrollLeft > 1,
      end = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setEdges(`${start ? " can-back" : ""}${end ? " can-forth" : ""}`);
  };
  useEffect(() => {
    const el = row.current;
    if (!scroll || !el) return;
    const on = el.querySelector<HTMLElement>('[aria-checked="true"]');
    if (on && (on.offsetLeft < el.scrollLeft || on.offsetLeft + on.offsetWidth > el.scrollLeft + el.clientWidth))
      el.scrollTo({ left: Math.max(0, on.offsetLeft - el.clientWidth / 2 + on.offsetWidth / 2), behavior: "smooth" });
    measure();
  }, [scroll, value, options.length]);
  const index = options.findIndex((o) => o.value === value);
  return (
    <div
      ref={row}
      className={`st-tiles is-${kind}${scroll ? ` is-scroll${edges}` : ""}`}
      role="radiogroup"
      aria-label={label}
      onScroll={scroll ? measure : undefined}
    >
      {options.map((o, i) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          aria-label={o.label ? undefined : (o.title ?? o.value)}
          title={o.title}
          disabled={o.disabled}
          tabIndex={(index < 0 ? i === 0 : o.value === value) ? 0 : -1}
          className={`st-tile${o.label && kind === "dot" ? " has-label" : ""}`}
          onClick={() => onChange(o.value)}
          onKeyDown={(e) => {
            const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
            // Home and End: the first and the last that can be chosen, as a radio group's do.
            const edge = e.key === "Home" ? 1 : e.key === "End" ? -1 : 0;
            if (!step && !edge) return;
            e.preventDefault();
            let next = i;
            if (edge) {
              next = edge > 0 ? 0 : options.length - 1;
              while (options[next]!.disabled && next !== i) next += edge;
            } else {
              do next = (next + step + options.length) % options.length;
              while (options[next]!.disabled && next !== i);
            }
            onChange(options[next]!.value);
            (e.currentTarget.parentElement?.children[next] as HTMLElement | undefined)?.focus();
          }}
        >
          {o.art && <span className="st-tile-art">{o.art}</span>}
          {o.label && <span className="st-tile-label">{o.label}</span>}
          {o.hint && kind === "tile" && <span className="st-tile-hint">{o.hint}</span>}
        </button>
      ))}
    </div>
  );
}

/** Each choice drawn as it looks: the art, its name, a line on what it does. */
export function Choices<T extends string>({
  label,
  value,
  options,
  onChange,
  style,
  className = "",
}: {
  label: string;
  value: T;
  options: { id: T; label: string; hint?: string; art: ReactNode }[];
  onChange: (value: T) => void;
  style?: CSSProperties;
  className?: string;
}) {
  return (
    <div className={`st-choices ${className}`} role="radiogroup" aria-label={label} style={style}>
      {options.map((o) => (
        <div
          key={o.id}
          role="radio"
          aria-checked={value === o.id}
          tabIndex={value === o.id ? 0 : -1}
          className="st-choice"
          onClick={() => onChange(o.id)}
          onKeyDown={(e) => {
            const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
            if (step) {
              e.preventDefault();
              const i = options.findIndex((x) => x.id === o.id),
                next = options[(i + step + options.length) % options.length]!;
              onChange(next.id);
              (e.currentTarget.parentElement?.children[options.indexOf(next)] as HTMLElement | undefined)?.focus();
            } else if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onChange(o.id);
            }
          }}
        >
          <div className="st-choice-art">{o.art}</div>
          <div className="st-choice-copy">
            <span className="st-choice-label">{o.label}</span>
            {o.hint && <span className="st-choice-hint">{o.hint}</span>}
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * What most people never open, folded: a search result inside opens it. `card` is a fold of its
 * own, between groups; `row` is one line of a card (inside a `Group`, between its rows), indented
 * as the rows that belong to the one over it, with its hint at the right: no border of its own.
 */
export function Advanced({
  title,
  hint,
  children,
  lazy = false,
  variant = "card",
  id,
  disabled = false,
  className = "",
}: {
  title: string;
  hint?: ReactNode;
  children: ReactNode;
  /** Its content exists only from when it is first opened. */
  lazy?: boolean;
  variant?: "card" | "row";
  /** The search's anchor (`data-setting`). */
  id?: string;
  /** What it folds is off: the line reads fainter, and still opens (its values can be read). */
  disabled?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false),
    [opened, setOpened] = useState(!lazy),
    body = useRef<HTMLDivElement>(null);
  if (open && !opened) setOpened(true);
  useEffect(() => {
    const el = body.current;
    if (!el) return;
    const reveal = (e: Event) => {
      setOpen(true);
      const row = e.target as HTMLElement;
      // Once the fold has opened, centre the row again.
      setTimeout(() => row.scrollIntoView({ block: "center" }), 260);
    };
    el.addEventListener("st-reveal", reveal);
    return () => el.removeEventListener("st-reveal", reveal);
  }, []);
  return (
    <section className={`st-advanced${variant === "row" ? " is-row" : ""}${open ? " is-open" : ""}${disabled ? " is-disabled" : ""}${className ? ` ${className}` : ""}`} data-setting={id}>
      <button type="button" className="st-advanced-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span>{title}</span>
        <span className="st-advanced-hint">{hint}</span>
        <Icon name="stChevronDown" className="st-advanced-chevron" />
      </button>
      <div className="st-advanced-fold" ref={body} inert={!open}>
        <div className="st-advanced-body">{opened && children}</div>
      </div>
    </section>
  );
}

export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      className="st-switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="st-switch-knob" />
    </button>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  wide = false,
  disabled,
}: {
  value: T;
  /** Value, name, an icon's name or any glyph (a provider's mark), and whether it is off. */
  options: ReadonlyArray<readonly [T, string, (string | ReactNode)?, boolean?]>;
  onChange: (value: T) => void;
  label: string;
  /** Fills its container (a dialog's field). */
  wide?: boolean;
  disabled?: boolean;
}) {
  return (
    <div
      className={`st-segmented${wide ? " is-wide" : ""}`}
      role="radiogroup"
      aria-label={label}
    >
      {options.map(([v, name, icon, off]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          disabled={disabled || off}
          onClick={() => onChange(v)}
        >
          {typeof icon === "string" ? <Icon name={icon} /> : icon}
          {name}
        </button>
      ))}
    </div>
  );
}

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  /** Grey text after the label, in the menu only. */
  hint?: string;
  glyph?: ReactNode;
  disabled?: boolean;
}

/** A button that reads the current value and opens a menu of the others. */
export function Select<T extends string>({
  value,
  options,
  onChange,
  label,
  width = 260,
  disabled,
  placeholder,
}: {
  value: T | null;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  label: string;
  width?: number;
  disabled?: boolean;
  placeholder?: string;
}) {
  const t = useT();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const current = options.find((o) => o.value === value);
  return (
    <>
      <SelectButton
        label={label}
        open={!!anchor}
        disabled={disabled}
        glyph={current?.glyph}
        onOpen={(el) => setAnchor((a) => (a ? null : el))}
      >
        {current?.label ?? placeholder ?? t("settings.controls.choose")}
      </SelectButton>
      {anchor && (
        <CxMenu
          anchor={anchor}
          label={label}
          align="end"
          offset={4}
          width={width}
          onClose={() => setAnchor(null)}
          items={options.map(
            (o): CxItem => ({
              key: o.value,
              label: o.label,
              glyph: o.glyph,
              disabled: o.disabled,
              trailing: o.hint ? <span className="cx-item-value">{o.hint}</span> : undefined,
              checked: o.value === value,
              radio: true,
              onSelect: () => onChange(o.value),
            }),
          )}
        />
      )}
    </>
  );
}

/** The select's face, for menus a page builds itself (a loadout slot). */
export function SelectButton({
  label,
  open,
  disabled,
  glyph,
  children,
  onOpen,
  className = "",
}: {
  label: string;
  open: boolean;
  disabled?: boolean;
  glyph?: ReactNode;
  children: ReactNode;
  onOpen: (anchor: HTMLElement) => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={`st-select ${className}`}
      aria-label={label}
      aria-haspopup="menu"
      aria-expanded={open}
      disabled={disabled}
      onClick={(e) => onOpen(e.currentTarget)}
    >
      {glyph}
      <span className="st-select-value">{children}</span>
      <Icon name="stChevronDown" className="st-select-chevron" />
    </button>
  );
}

export function Button({
  variant = "secondary",
  icon,
  children,
  className = "",
  ...props
}: {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  icon?: string;
  children?: ReactNode;
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...props}
      className={`st-button is-${variant}${children ? "" : " is-icon"} ${className}`}
    >
      {icon && <Icon name={icon} />}
      {children}
    </button>
  );
}

export function Slider({
  value,
  onChange,
  label,
  disabled,
  min = 0,
  max = 100,
  step = 1,
  unit = "%",
  format,
}: {
  value: number;
  onChange: (value: number) => void;
  label: string;
  disabled?: boolean;
  min?: number;
  max?: number;
  /** The distance between two values the thumb stops on (Notifiche's threshold moves by 5). */
  step?: number;
  unit?: string;
  /** The number in words, where a bare figure would mislead (Orchestra's 0 minutes is «mai»). */
  format?: (value: number) => ReactNode;
}) {
  const fill = ((value - min) / (max - min)) * 100;
  return (
    <div className={`st-slider${disabled ? " is-disabled" : ""}`}>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        aria-label={label}
        disabled={disabled}
        value={value}
        style={{ "--fill": `${fill}%` } as React.CSSProperties}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <output>
        {format ? (
          format(value)
        ) : (
          <>
            {value}
            {unit}
          </>
        )}
      </output>
    </div>
  );
}

/** Keys as a Mac writes them, one cap each. */
export function Keys({ keys }: { keys: string[] }) {
  return (
    <span className="st-keys">
      {keys.map((k, i) => (
        <kbd key={i}>{k}</kbd>
      ))}
    </span>
  );
}

/** A status with its dot: connected, signing in, off. */
export function Status({
  tone,
  children,
  title,
}: {
  tone: "on" | "pending" | "off" | "warn";
  children: ReactNode;
  title?: string;
}) {
  return (
    <span className={`st-status is-${tone}`} title={title}>
      <i />
      {children}
    </span>
  );
}

/** A sheet over Settings: adding an account, an API key. */
export function Dialog({
  title,
  description,
  children,
  busy = false,
  onCancel,
  onSubmit,
  actions,
  className = "",
}: {
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  busy?: boolean;
  onCancel: () => void;
  onSubmit: () => void;
  actions: ReactNode;
  /** A dialog's own layout (one whose body scrolls between a fixed title and fixed buttons). */
  className?: string;
}) {
  return (
    <div
      className="st-scrim"
      onPointerDown={(e) => {
        if (!busy && e.target === e.currentTarget) onCancel();
      }}
    >
      <form
        className={`st-dialog ${className}`.trim()}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.stopPropagation();
          if (!busy) onCancel();
        }}
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit();
        }}
      >
        <h2>{title}</h2>
        {description && <div className="st-dialog-description">{description}</div>}
        {children}
        <div className="st-dialog-actions">{actions}</div>
      </form>
    </div>
  );
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="st-field">
      <div className="st-field-label">{label}</div>
      {children}
      {hint && <div className="st-field-hint">{hint}</div>}
    </div>
  );
}

/* ── The modal's own language ──────────────────────────────────────────────────────────────
   Settings is a sheet over the app (Settings.tsx): ten sections, each with a hero, its tabs as
   pills under it, and views that take the panel's place. These are the parts every section is
   made of, and what a panel knows of the modal it is in. */

export interface SettingsNavTab {
  id: string;
  label: string;
}

/** What a panel knows of the modal around it, and what it may ask of it. */
export interface SettingsNav {
  /** The section in front (sections.ts `ModalSection`), and its name. */
  section: string;
  sectionLabel: string;
  /** The section's tabs; none for a section that is one page. */
  tabs: readonly SettingsNavTab[];
  /** The tab in front: its id, or "" in a section without tabs. */
  activeTab: string;
  setActiveTab: (tab: string) => void;
  /** The inner view in the panel's place («import»), or none. */
  subView: string | null;
  /** Enters a view (the place left is found again on the way back), or leaves it with null. */
  setSubView: (view: string | null) => void;
  /** Goes somewhere else in Settings: «bots», «appearance/stile», «history/archivio/import», a row («voice/pill»). */
  navigate: (target: string) => void;
  /** The Wallet, a view of «Connect e App» in the panel's place: on its cards, or on a card or a service if one is named. */
  openWalletScreen: (to?: { connectionId?: string; catalogId?: string }) => void;
  closeSettings: () => void;
  /** The panel's scroller, for what sticks to its top. */
  scroller: () => HTMLElement | null;
  /**
   * A panel that draws its own tabs says so, and Settings stops drawing them over it. Returns how
   * to give them back. `SectionTabs` calls it: a panel does not.
   */
  claimTabs: () => () => void;
}

const NO_NAV: SettingsNav = {
  section: "",
  sectionLabel: "",
  tabs: [],
  activeTab: "",
  setActiveTab: () => {},
  subView: null,
  setSubView: () => {},
  navigate: () => {},
  openWalletScreen: () => {},
  closeSettings: () => {},
  scroller: () => null,
  claimTabs: () => () => {},
};
/** The modal a panel is in. Outside one (a panel drawn alone, a test) every ask does nothing. */
export const SettingsNavContext = createContext<SettingsNav>(NO_NAV);
export const useSettingsNav = () => useContext(SettingsNavContext);

/**
 * A word that something was done («Renty è tornato nella sidebar»): a pill at the foot of the
 * modal, gone by itself after a moment; a second one takes the first's place. Settings.tsx draws
 * it. Outside the modal (a panel drawn alone, a test) saying it does nothing.
 */
export const SettingsToastContext = createContext<(text: string) => void>(() => {});
export const useSettingsToast = () => useContext(SettingsToastContext);

/**
 * A section's hero: a window on the thing the section sets, live. Two shapes.
 *
 * - Two columns (as it always was): the name and a line about it on the left, with the section's
 *   main control under them; the scene on the right. 228 px tall, up to 260 where it holds a picker
 *   (`height`, its least height). `fullBleed` gives the scene the whole card, the words over it.
 *   `pills` are short states over the scene's lower edge.
 * - `banner`: the scene has the whole card, `height` px tall exactly. The name and one line at the
 *   top left, `tools` in glass at the top right, `dock` in glass along the bottom. In the DOM the
 *   scene comes first, so a rule can go from it to the words (`.st-mhero-stage:has(…) ~ .st-mhero-copy`).
 *
 * `tools` and `dock` are the banner's; `controls` and `pills` the two columns'. `.st-glass` is the
 * glass of anything else laid over a scene (a pill in `tools`, a tag on the stage).
 */
export function ModalHero({
  id,
  title,
  description,
  eyebrow,
  controls,
  stage,
  pills,
  fullBleed = false,
  banner = false,
  tools,
  dock,
  dockFit = false,
  height,
  className = "",
}: {
  /** The search's anchor (`data-setting`), when the hero itself is a result. */
  id?: string;
  /** Text, or a mark and text. */
  title: ReactNode;
  description?: ReactNode;
  /** A quiet line over the title. */
  eyebrow?: ReactNode;
  /** Under the words: the switch that turns the section on, its main choice. */
  controls?: ReactNode;
  /** The scene. */
  stage?: ReactNode;
  pills?: ReactNode;
  fullBleed?: boolean;
  /** The scene has the whole card: the words at the top left, `tools` at the top right, `dock` along the bottom. */
  banner?: boolean;
  /** At the top right, in glass: the switch that turns the section on, its first choice. */
  tools?: ReactNode;
  /** Along the bottom, in glass: what acts on the scene itself. */
  dock?: ReactNode;
  /** The dock as wide as what it holds, centred (Aspetto's bar of parts). */
  dockFit?: boolean;
  /** The hero's least height in px, 228 if not said; a banner's exact height, 320 if not said. */
  height?: number;
  className?: string;
}) {
  const scene = stage && <div className="st-mhero-stage">{stage}</div>;
  return (
    <header
      className={`st-mhero${fullBleed ? " is-full-bleed" : ""}${banner ? " is-banner" : ""}${stage ? "" : " is-plain"} ${className}`.trim()}
      data-setting={id}
      data-st-title=""
      // A banner says its height itself: the modal's own (`--st-hero-h`, the two columns' least) is not a banner's.
      style={height || banner ? ({ "--st-hero-h": `${height ?? 320}px` } as CSSProperties) : undefined}
    >
      {banner && scene}
      <div className="st-mhero-copy">
        {eyebrow && <div className="st-mhero-eyebrow">{eyebrow}</div>}
        <h1>{title}</h1>
        {description && <p>{description}</p>}
        {controls && <div className="st-mhero-controls">{controls}</div>}
      </div>
      {!banner && scene}
      {pills && <div className="st-mhero-pills">{pills}</div>}
      {tools && <div className="st-mhero-tools">{tools}</div>}
      {dock && <div className={`st-mhero-dock${dockFit ? " is-fit" : ""}`}>{dock}</div>}
    </header>
  );
}

/** A short state on a hero: «8 insieme · 3 livelli». */
export function HeroPill({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <span className={`st-mhero-pill ${className}`.trim()}>{children}</span>;
}

/**
 * A section's tabs: pills in a bar that stays at the top of the panel as it scrolls, with the
 * section's name beside them once its hero (or its page's title) is out of sight. With no props it
 * is the section's own tabs, from the modal; a panel that draws it takes the place of the bar
 * Settings would draw (`claimTabs`). ← → move through the tabs (Settings.tsx hears them).
 */
export function SectionTabs({
  tabs,
  value,
  onChange,
  title,
  counts,
  actions,
  provisional = false,
}: {
  tabs?: readonly SettingsNavTab[];
  value?: string;
  onChange?: (tab: string) => void;
  /** Beside the pills once the hero is gone: the section's name if not said. */
  title?: ReactNode;
  /** A small figure after a tab's name («Account 12»), by the tab's id. */
  counts?: Readonly<Record<string, ReactNode>>;
  /** At the bar's right: the section's own action. */
  actions?: ReactNode;
  /** Settings' own bar over a panel that has none yet: it claims nothing. */
  provisional?: boolean;
}) {
  const nav = useSettingsNav();
  const t = useT();
  const list = tabs ?? nav.tabs,
    current = value ?? nav.activeTab,
    choose = onChange ?? nav.setActiveTab;
  const bar = useRef<HTMLDivElement>(null),
    mark = useRef<HTMLSpanElement>(null),
    shown = useRef(current);
  const [stuck, setStuck] = useState(false),
    [named, setNamed] = useState(false);
  const { claimTabs } = nav;
  useLayoutEffect(() => (provisional ? undefined : claimTabs()), [provisional, claimTabs]);
  // Another tab under a bar stuck to the top: its pane from its beginning, not from where the
  // one before it was left. (Under Settings' own bar the tabs are places of one page: Settings.tsx.)
  useLayoutEffect(() => {
    const changed = shown.current !== current;
    shown.current = current;
    const scroller = nav.scroller() ?? bar.current?.closest<HTMLElement>(".st-scroll");
    if (!changed || provisional || !scroller || !mark.current) return;
    const natural = mark.current.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    if (scroller.scrollTop > natural) scroller.scrollTop = natural;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current]);
  useEffect(() => {
    const el = bar.current,
      scroller = nav.scroller() ?? el?.closest<HTMLElement>(".st-scroll");
    if (!el || !scroller) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const top = scroller.getBoundingClientRect().top,
        box = el.getBoundingClientRect();
      const now = scroller.scrollTop > 0 && box.top <= top + 0.5;
      // The name the bar would repeat: the hero's, or the page's title under a bar of Settings' own.
      const head = el.closest(".st-panel")?.querySelector<HTMLElement>("[data-st-title]");
      setStuck(now);
      setNamed(now && (!head || head.getBoundingClientRect().bottom <= box.bottom + 4));
    };
    const ask = () => {
      frame ||= requestAnimationFrame(measure);
    };
    measure();
    scroller.addEventListener("scroll", ask, { passive: true });
    const sizes = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(ask);
    sizes?.observe(scroller);
    return () => {
      scroller.removeEventListener("scroll", ask);
      sizes?.disconnect();
      cancelAnimationFrame(frame);
    };
    // The tab in front changes what is under the bar: measured again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, nav.subView]);
  if (!list.length && !actions) return null;
  return (
    <>
      {/* Where the bar is when it is not stuck. */}
      <span ref={mark} className="st-tabs-mark" aria-hidden="true" />
      <div ref={bar} className={`st-tabs${stuck ? " is-stuck" : ""}${named ? " is-named" : ""}`}>
      <span className="st-tabs-title" aria-hidden={!named}>
        {title ?? nav.sectionLabel}
      </span>
      <div className="st-tabs-list" role="tablist" aria-label={typeof title === "string" ? title : nav.sectionLabel || t("settings.controls.tabs")}>
        {list.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            data-tab={tab.id}
            aria-selected={tab.id === current}
            tabIndex={tab.id === current ? 0 : -1}
            className="st-tab"
            onClick={() => choose(tab.id)}
          >
            {tab.label}
            {counts?.[tab.id] !== undefined && <small>{counts[tab.id]}</small>}
          </button>
        ))}
        </div>
        {actions && <div className="st-tabs-actions">{actions}</div>}
      </div>
    </>
  );
}

/**
 * Over a view that took the panel's place: «‹ Sezione / Titolo», stuck to the top, the view's own
 * action at the right. «‹» goes back to the section (`onBack`, else the modal's `setSubView(null)`),
 * where the place left is found again.
 */
export function SubViewHeader({
  title,
  section,
  onBack,
  actions,
}: {
  title: ReactNode;
  /** The section's name on «‹»: the modal's own if not said. */
  section?: ReactNode;
  onBack?: () => void;
  actions?: ReactNode;
}) {
  const nav = useSettingsNav();
  return (
    <div className="st-sub-head">
      <button type="button" className="st-sub-back" onClick={onBack ?? (() => nav.setSubView(null))}>
        <Icon name="left" />
        <span>{section ?? nav.sectionLabel}</span>
      </button>
      <h2 className="st-sub-title">{title}</h2>
      {actions && <div className="st-sub-actions">{actions}</div>}
    </div>
  );
}
