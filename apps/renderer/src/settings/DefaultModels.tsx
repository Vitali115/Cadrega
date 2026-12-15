import { Fragment, useEffect, useState, type ReactNode } from "react";
import type { Client } from "@cadrega/client";
import {
  instanceId,
  modelMatches,
  sameInstance,
  type ModelDescriptor,
  type ModelSelection,
} from "@cadrega/contracts";
import { CxMenu, type CxItem } from "../CxMenu";
import { ProviderMark } from "../ModelPicker";
import { catalogModelLabel as rowLabel, thinkingLabel, modelStore, selectionFor } from "../models";
import { tintStyle, type ProviderEntry } from "../providers";
import { useProviders } from "../providerState";
import { Icon, useCell } from "../ui";
import { Button, Group, Keys, Row, SelectButton } from "./controls";
import { t, useT } from "../i18n";

/** What a slot or a catalog model carries while dragged. */
const DRAG = "application/x-cadrega-loadout";

/** A translated sentence with elements in its `{name}` places (the keys of the Loadout's description). */
function withParts(text: string, parts: Record<string, ReactNode>) {
  return text.split(/(\{\w+\})/).map((piece, i) => {
    const name = /^\{(\w+)\}$/.exec(piece)?.[1];
    return name && name in parts ? <Fragment key={i}>{parts[name]}</Fragment> : piece;
  });
}
/** A slot whose model the catalog no longer lists: its name, «Non disponibile». */
const missing = (model: string) => `${model || t("settings.models.default")} · ${t("settings.models.unavailable")}`;

/**
 * A slot's menu: Provider › (Settings' order, with its colours), Model › (Other
 * models › under it), Effort ›, Speed, then the slot's own actions.
 */
function slotItems({
  index,
  selection,
  models,
  entries,
  isDefault,
  onChange,
  onDefault,
  onClear,
  onMove,
  onProviders,
}: {
  index: number;
  selection: ModelSelection | null;
  models: ModelDescriptor[];
  entries: ProviderEntry[];
  isDefault: boolean;
  onChange: (s: ModelSelection) => void;
  onDefault: () => void;
  onClear: () => void;
  onMove: (by: number) => void;
  onProviders: () => void;
}): CxItem[] {
  const model = models.find((m) => selection && modelMatches(m, selection));
  const entry = selection && entries.find((e) => e.id === instanceId(selection));
  const value = (text?: string) =>
    text ? <span className="cx-item-value">{text}</span> : undefined;
  const own = selection ? models.filter((m) => sameInstance(m, selection)) : [];
  const pick = (m: ModelDescriptor): CxItem => ({
    key: m.model,
    label: rowLabel(m),
    checked: !!selection && modelMatches(m, selection),
    radio: true,
    onSelect: () => onChange(selectionFor(m, selection ?? undefined)),
  });
  const main = own.filter((m) => !m.secondary),
    others = own.filter((m) => m.secondary);
  return [
    {
      label: t("settings.models.menu.provider"),
      glyph: entry ? <ProviderMark provider={entry.provider} tint={entry.preset} brand /> : undefined,
      icon: entry ? undefined : "stProviders",
      trailing: value(entry?.name ?? (selection ? undefined : t("settings.models.menu.choose"))),
      submenu: [
        ...entries
          .filter((e) => e.ready && !e.hidden && !e.disabled)
          .map(
            (e): CxItem => ({
              key: e.id,
              label: e.name,
              glyph: <ProviderMark provider={e.provider} tint={e.preset} brand />,
              checked: e.id === entry?.id,
              radio: true,
              onSelect: () => {
                const m =
                  models.find((m) => instanceId(m) === e.id && m.isDefault) ??
                  models.find((m) => instanceId(m) === e.id);
                if (m) onChange(selectionFor(m, selection ?? undefined));
              },
            }),
          ),
        { kind: "separator" },
        { label: t("settings.models.menu.manageProviders"), icon: "stProviders", onSelect: onProviders },
      ],
    },
    {
      label: t("settings.models.menu.model"),
      icon: "stModels",
      disabled: !selection,
      trailing: value(
        model ? rowLabel(model) : selection ? missing(selection.model) : undefined,
      ),
      submenu: [
        ...main.map(pick),
        ...(others.length
          ? [{ kind: "separator" } as CxItem, { label: t("settings.models.menu.otherModels"), submenu: others.map(pick) }]
          : []),
      ],
    },
    {
      label: t("settings.models.menu.reasoning"),
      icon: "stGauge",
      disabled: !model?.efforts.length,
      trailing: value(thinkingLabel(selection?.effort ?? "")),
      submenu: (model?.efforts ?? []).map((e) => ({
        key: e,
        label: thinkingLabel(e),
        checked: e === selection?.effort,
        radio: true,
        onSelect: () => selection && onChange({ ...selection, effort: e }),
      })),
    },
    {
      label: t("settings.models.menu.speed"),
      icon: "stBolt",
      disabled: !model?.fastTier,
      tip: model?.fastTier ? t("settings.models.menu.speedTip") : t("settings.models.menu.speedUnsupported"),
      trailing: <span className={`cx-switch${selection?.fast ? " is-on" : ""}`} />,
      onSelect: () => selection && onChange({ ...selection, fast: !selection.fast }),
    },
    { kind: "separator" },
    isDefault
      ? { label: t("settings.models.menu.isDefault"), icon: "stCheck", disabled: true }
      : { label: t("settings.models.menu.setDefault"), icon: "stCheck", disabled: !model, onSelect: onDefault },
    { label: t("settings.models.menu.moveLeft"), icon: "stMoveLeft", shortcut: "⌥←", disabled: index === 0, onSelect: () => onMove(-1) },
    { label: t("settings.models.menu.moveRight"), icon: "stMoveRight", shortcut: "⌥→", disabled: index === 4, onSelect: () => onMove(1) },
    { kind: "separator" },
    { label: t("settings.models.menu.clear"), icon: "stTrash", disabled: !selection, onSelect: onClear },
  ];
}

/** Shared by the hero and the model settings. Both always edit the same saved slot. */
export function DefaultModelSelect({ client, hero = false }: { client: Client; hero?: boolean }) {
  const t = useT();
  const store = modelStore(client);
  const loadout = useCell(store.loadout);
  const { catalog, entries } = useProviders(client);
  const [defaultMenu, setDefaultMenu] = useState<HTMLElement | null>(null);
  const entryOf = (slot: ModelSelection) => entries.find((entry) => entry.id === instanceId(slot));
  const modelOf = (slot: ModelSelection) => catalog.models.find((m) => modelMatches(m, slot));
  const defaultSlot = loadout.slots[loadout.defaultSlot];
  const defaultModel = defaultSlot && modelOf(defaultSlot);
  return (
    <div className={hero ? "pvx-default" : undefined}>
      {hero && <span>{t("settings.models.defaultModel")} {defaultSlot && <Keys keys={["⌥", String(loadout.defaultSlot + 1)]} />}</span>}
      <SelectButton
        label={t("settings.models.defaultModel")}
        className="st-model-select"
        open={!!defaultMenu}
        disabled={!loadout.slots.some(Boolean)}
        glyph={
          defaultSlot ? (
            <ProviderMark provider={defaultSlot.provider} tint={entryOf(defaultSlot)?.preset} />
          ) : undefined
        }
        onOpen={(el) => setDefaultMenu((a) => (a ? null : el))}
      >
        {defaultSlot
          ? `${defaultModel ? rowLabel(defaultModel) : defaultSlot.model || t("settings.models.default")} · ${thinkingLabel(defaultSlot.effort)}`
          : t("settings.models.none")}
      </SelectButton>
      {defaultMenu && (
        <CxMenu
          anchor={defaultMenu}
          align="end"
          offset={4}
          width={320}
          label={t("settings.models.defaultModel")}
          items={loadout.slots.flatMap((slot, index): CxItem[] => {
            if (!slot) return [];
            const e = entryOf(slot);
            const m = modelOf(slot);
            return [
              {
                key: String(index),
                label: m ? rowLabel(m) : missing(slot.model),
                disabled: !m,
                glyph: <ProviderMark provider={slot.provider} tint={e?.preset} brand />,
                trailing: (
                  <span className="cx-item-value">
                    {[e?.name ?? slot.provider, thinkingLabel(slot.effort)].filter(Boolean).join(" · ")}
                  </span>
                ),
                checked: index === loadout.defaultSlot,
                radio: true,
                onSelect: () => store.save({ ...loadout, defaultSlot: index }),
              },
            ];
          })}
          onClose={() => setDefaultMenu(null)}
        />
      )}
    </div>
  );
}

/**
 * Settings › Default models: the model every new chat starts on, and the five
 * of the loadout, a shortcut away in the composer (⌥1 to ⌥5).
 */
export function DefaultModels({
  client,
  onChoose,
  onClose,
  onProviders,
}: {
  client: Client;
  onChoose?: (s: ModelSelection) => void;
  onClose: () => void;
  onProviders: () => void;
}) {
  const t = useT();
  const store = modelStore(client),
    catalog = useCell(store.catalog),
    loadout = useCell(store.loadout),
    loading = useCell(store.loading),
    { entries } = useProviders(client);
  const [menu, setMenu] = useState<{ anchor: HTMLElement; index: number } | null>(null),
    [filter, setFilter] = useState(""),
    [expanded, setExpanded] = useState<Record<string, boolean>>({}),
    [message, setMessage] = useState("");
  useEffect(() => void store.load(), [store]);

  const save = (slots: (ModelSelection | null)[], defaultSlot = loadout.defaultSlot) =>
    store.save({ ...loadout, slots, defaultSlot });
  const assign = (index: number, value: ModelSelection | null) => {
    const slots = [...loadout.slots];
    slots[index] = value;
    save(slots);
    setMessage("");
  };
  /** A catalog model: into the slot that has it, or the first free one, with its menu open. */
  const add = (model: ModelDescriptor) => {
    const existing = loadout.slots.findIndex((s) => s && modelMatches(model, s)),
      index = existing >= 0 ? existing : loadout.slots.indexOf(null);
    if (index < 0) {
      setMessage(t("settings.models.full"));
      return;
    }
    if (existing < 0) assign(index, selectionFor(model));
    const anchor = document.querySelector<HTMLElement>(`[data-slot="${index}"]`);
    if (anchor) {
      anchor.focus();
      setMenu({ anchor, index });
    }
  };
  /** A drop on a slot: another slot (they swap) or a catalog model. */
  const drop = (index: number, data: string) => {
    try {
      const value = JSON.parse(data);
      if (Number.isInteger(value.slot) && value.slot >= 0 && value.slot < 5) {
        if (value.slot !== index) move(value.slot, index - value.slot);
      } else {
        const m = catalog.models.find((m) => modelMatches(m, value));
        if (m) assign(index, selectionFor(m));
      }
    } catch {
      /* Not ours. */
    }
  };
  /** Swaps a slot with the one `by` places away; the default follows its model. */
  const move = (index: number, by: number) => {
    const to = index + by;
    if (to < 0 || to > 4 || !by) return;
    const slots = [...loadout.slots];
    [slots[index], slots[to]] = [slots[to]!, slots[index]!];
    const d = loadout.defaultSlot;
    save(slots, d === index ? to : d === to ? index : d);
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`[data-slot="${to}"]`)?.focus(),
    );
  };
  const entryOf = (s: { provider: string; providerInstanceId?: string }) =>
    entries.find((e) => e.id === instanceId(s));
  const modelOf = (s: ModelSelection | null) =>
    s ? catalog.models.find((m) => modelMatches(m, s)) : undefined;
  const unavailable = entries.filter((e) => !e.ready && !e.disabled && e.error);
  const columns = entries.filter((e) => e.ready && !e.hidden && !e.disabled);
  const defaultSlot = loadout.slots[loadout.defaultSlot];
  const defaultModel = modelOf(defaultSlot ?? null);

  return (
    <>
      <Group
        title={t("settings.models.newChats")}
        actions={
          <Button variant="ghost" icon="stRefresh" disabled={loading} onClick={() => void store.load(true)}>
            {loading ? t("settings.models.refreshing") : t("settings.models.refreshCatalog")}
          </Button>
        }
      >
        <Row
          id="default-model"
          title={t("settings.models.defaultModel")}
          description={t("settings.models.defaultModelSay")}
          control={
            <>
              {onChoose && defaultSlot && (
                <Button
                  disabled={!defaultModel}
                  onClick={() => {
                    onChoose(defaultSlot);
                    onClose();
                  }}
                >
                  {t("settings.models.useHere")}
                </Button>
              )}
              <DefaultModelSelect client={client} />
            </>
          }
        />
      </Group>
      <Group
        plain
        title="Loadout"
        description={<>{withParts(t("settings.models.loadout.description"), { from: <Keys keys={["⌥", "1"]} />, to: <Keys keys={["⌥", "5"]} /> })}</>}
        actions={
          <Button
            variant="ghost"
            icon="stDownload"
            onClick={() => {
              const url = URL.createObjectURL(
                new Blob([JSON.stringify({ version: 1, ...loadout }, null, 2)], {
                  type: "application/json",
                }),
              );
              const a = document.createElement("a");
              a.href = url;
              a.download = "cadrega-loadout.json";
              a.click();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
            }}
          >
            {t("settings.models.loadout.export")}
          </Button>
        }
      >
        <div className="st-loadout" data-setting="loadout" role="list" aria-label={t("settings.models.loadout.label")}>
          {loadout.slots.map((slot, index) => {
            const m = modelOf(slot);
            const entry = slot ? entryOf(slot) : undefined;
            const open = menu?.index === index;
            const firstFree = index === loadout.slots.indexOf(null);
            return (
              <button
                key={index}
                type="button"
                role="listitem"
                className={`st-slot${slot ? "" : " is-empty"}${open ? " is-open" : ""}`}
                style={tintStyle(entry?.preset)}
                data-slot={index}
                draggable={!!slot}
                aria-label={t("settings.models.slot.label", { number: index + 1, model: m ? rowLabel(m) : slot ? missing(slot.model) : t("settings.models.slot.empty") })}
                aria-haspopup="menu"
                aria-expanded={open}
                aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight Delete"
                onClick={(e) => {
                  const anchor = e.currentTarget;
                  setMenu((current) => (current?.index === index ? null : { anchor, index }));
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({ anchor: e.currentTarget, index });
                }}
                onKeyDown={(e) => {
                  if (e.key === "Delete" || e.key === "Backspace") {
                    e.preventDefault();
                    assign(index, null);
                  }
                  if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
                    e.preventDefault();
                    move(index, e.key === "ArrowLeft" ? -1 : 1);
                  }
                }}
                onDragStart={(e) => {
                  e.dataTransfer.setData(DRAG, JSON.stringify({ slot: index }));
                  e.currentTarget.classList.add("is-dragging");
                }}
                onDragEnd={(e) => e.currentTarget.classList.remove("is-dragging")}
                onDragOver={(e) => {
                  if (!e.dataTransfer.types.includes(DRAG)) return;
                  e.preventDefault();
                  e.currentTarget.classList.add("is-over");
                }}
                onDragLeave={(e) => e.currentTarget.classList.remove("is-over")}
                onDrop={(e) => {
                  e.preventDefault();
                  e.currentTarget.classList.remove("is-over");
                  drop(index, e.dataTransfer.getData(DRAG));
                }}
              >
                {slot ? (
                  <>
                    {index === loadout.defaultSlot && <span className="st-slot-badge">{t("settings.models.default")}</span>}
                    <span className="st-slot-mark">
                      <ProviderMark provider={slot.provider} tint={entry?.preset} brand />
                    </span>
                    <span className="st-slot-name">{m ? rowLabel(m) : slot.model || t("settings.models.default")}</span>
                    <span className="st-slot-meta">
                      {[!m ? t("settings.models.unavailable") : thinkingLabel(slot.effort), slot.fast ? t("settings.models.menu.speed") : ""]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                    <span className="st-slot-provider">{entry?.name ?? slot.provider}</span>
                  </>
                ) : (
                  <span className="st-slot-empty">{firstFree ? t("settings.models.slot.dropHere") : t("settings.models.slot.empty")}</span>
                )}
                <span className="st-slot-key" aria-hidden="true">
                  <Keys keys={["⌥", String(index + 1)]} />
                </span>
              </button>
            );
          })}
        </div>
        {message && (
          <p className="st-foot" role="status">
            {message}
          </p>
        )}
      </Group>
      <Group
        title={t("settings.models.catalog.title")}
        description={t("settings.models.catalog.description")}
        actions={
          <label className="st-filter">
            <Icon name="stSearch" />
            <input
              aria-label={t("settings.models.catalog.filter")}
              placeholder={t("settings.models.catalog.filter")}
              value={filter}
              spellCheck={false}
              onChange={(e) => setFilter(e.target.value)}
            />
          </label>
        }
        plain
      >
        <div className="st-catalog">
          {columns.map((entry) => {
            const q = filter.trim().toLowerCase();
            const own = catalog.models.filter(
              (m) =>
                instanceId(m) === entry.id &&
                `${m.label} ${m.model} ${entry.name}`.toLowerCase().includes(q),
            );
            if (!own.length) return null;
            const main = own.filter((m) => !m.secondary),
              others = own.filter((m) => m.secondary),
              showOthers = expanded[entry.id] || (!!q && others.length > 0);
            const item = (m: ModelDescriptor) => {
              const inLoadout = loadout.slots.some((s) => s && modelMatches(m, s));
              return (
                <button
                  type="button"
                  className={`st-model${inLoadout ? " is-in" : ""}`}
                  key={m.model}
                  draggable
                  aria-label={t("settings.models.catalog.add", { model: rowLabel(m), account: entry.name })}
                  title={m.description}
                  onClick={() => add(m)}
                  onDragStart={(e) => e.dataTransfer.setData(DRAG, JSON.stringify(m))}
                >
                  <span className="st-model-name">{rowLabel(m)}</span>
                  {inLoadout && <Icon name="stCheck" className="st-model-check" />}
                  <Icon name="stGrip" className="st-model-grip" />
                </button>
              );
            };
            return (
              <section key={entry.id} className="st-catalog-column" style={tintStyle(entry.preset)}>
                <div className="st-catalog-title">
                  <ProviderMark provider={entry.provider} tint={entry.preset} brand />
                  <span>{entry.name}</span>
                </div>
                {main.map(item)}
                {others.length > 0 && (
                  <button
                    type="button"
                    className="st-more"
                    aria-expanded={showOthers}
                    onClick={() => setExpanded((x) => ({ ...x, [entry.id]: !x[entry.id] }))}
                  >
                    <Icon name="stChevronRight" />
                    {t("settings.models.catalog.more", { count: others.length })}
                  </button>
                )}
                {showOthers && others.map(item)}
              </section>
            );
          })}
        </div>
      </Group>
      {unavailable.length > 0 && (
        <div className="st-notice" role="status">
          <Icon name="stInfo" />
          <span>
            {t("settings.models.unavailableFor", { accounts: unavailable.map((e) => e.name).join(", ") })}
          </span>
          <Button variant="ghost" onClick={onProviders}>
            {t("settings.models.openAccounts")}
          </Button>
          <Button variant="ghost" disabled={loading} onClick={() => void store.load(true)}>
            {t("common.retry")}
          </Button>
        </div>
      )}
      {menu && (
        <CxMenu
          anchor={menu.anchor}
          align="end"
          offset={4}
          width={300}
          label={t("settings.models.slot.name", { number: menu.index + 1 })}
          items={slotItems({
            index: menu.index,
            selection: loadout.slots[menu.index] ?? null,
            models: catalog.models,
            entries,
            isDefault: menu.index === loadout.defaultSlot,
            onChange: (s) => assign(menu.index, s),
            onDefault: () => store.save({ ...loadout, defaultSlot: menu.index }),
            onClear: () => assign(menu.index, null),
            onMove: (by) => move(menu.index, by),
            onProviders,
          })}
          onClose={() => setMenu(null)}
        />
      )}
    </>
  );
}
