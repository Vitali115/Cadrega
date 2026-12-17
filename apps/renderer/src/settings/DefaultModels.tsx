import { useEffect, useState } from "react";
import type { Client } from "@cadrega/client";
import {
  instanceId,
  modelMatches,
  sameInstance,
  type Loadout,
  type ModelDescriptor,
  type ModelSelection,
} from "@cadrega/contracts";
import { CxMenu, type CxItem } from "../CxMenu";
import { ProviderRelief } from "../ProviderRelief";
import { catalogModelLabel as rowLabel, thinkingLabel, modelStore, selectionFor } from "../models";
import type { ProviderEntry } from "../providers";
import { useProviders } from "../providerState";
import { Icon, useCell } from "../ui";
import { entryName } from "./cliParts";
import { t, useT } from "../i18n";

/** What a slot or a catalog model carries while dragged. */
const DRAG = "application/x-cadrega-loadout";

/** A slot whose model the catalog no longer lists: its name, «Non disponibile». */
const missing = (model: string) => `${model || t("settings.models.default")} · ${t("settings.models.unavailable")}`;
/** «⌥ 1»: a slot's shortcut in the composer. */
const shortcut = (index: number) => `⌥ ${index + 1}`;

/** The five shortcuts as a file, as «Esporta» in the tabs' bar saves them (ProviderSettings.tsx). */
export function exportLoadout(loadout: Loadout) {
  const url = URL.createObjectURL(new Blob([JSON.stringify({ version: 1, ...loadout }, null, 2)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "cadrega-loadout.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * A slot's menu: Provider › (Settings' order), Model › (Other models › under it), Effort ›,
 * Speed, then the slot's own actions.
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
  onUse,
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
  /** «Usa in questa chat»: where Settings was opened from a chat. */
  onUse?: () => void;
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
      glyph: entry ? <ProviderRelief provider={entry.provider} size={18} /> : undefined,
      icon: entry ? undefined : "stProviders",
      trailing: value(entry ? entryName(entry) : selection ? undefined : t("settings.models.menu.choose")),
      submenu: [
        ...entries
          .filter((e) => e.ready && !e.hidden && !e.disabled)
          .map(
            (e): CxItem => ({
              key: e.id,
              label: entryName(e),
              glyph: <ProviderRelief provider={e.provider} size={18} />,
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
      ? { label: t("settings.models.menu.isDefault"), icon: "star", disabled: true }
      : { label: t("settings.models.menu.setDefault"), icon: "star", disabled: !model, onSelect: onDefault },
    ...(onUse ? [{ label: t("settings.models.useHere"), icon: "stCheck", disabled: !model, onSelect: onUse } as CxItem] : []),
    { label: t("settings.models.menu.moveLeft"), icon: "stMoveLeft", shortcut: "⌥←", disabled: index === 0, onSelect: () => onMove(-1) },
    { label: t("settings.models.menu.moveRight"), icon: "stMoveRight", shortcut: "⌥→", disabled: index === 4, onSelect: () => onMove(1) },
    { kind: "separator" },
    { label: t("settings.models.menu.clear"), icon: "stTrash", disabled: !selection, onSelect: onClear },
  ];
}

/**
 * The model every new chat starts on, as the section's head says it: «Nuove chat con [badge]
 * GPT-6.3 Astra ⌄». The menu is the five shortcuts: choosing one makes it the default
 * (`loadout.save`). With no shortcut yet it is a way to the models, where one is chosen.
 */
export function DefaultModelSelect({ client, onModels }: { client: Client; onModels?: () => void }) {
  const t = useT();
  const store = modelStore(client);
  const loadout = useCell(store.loadout);
  const { catalog, entries } = useProviders(client);
  const [defaultMenu, setDefaultMenu] = useState<HTMLElement | null>(null);
  const entryOf = (slot: ModelSelection) => entries.find((entry) => entry.id === instanceId(slot));
  const modelOf = (slot: ModelSelection) => catalog.models.find((m) => modelMatches(m, slot));
  const defaultSlot = loadout.slots[loadout.defaultSlot];
  const defaultModel = defaultSlot && modelOf(defaultSlot);
  if (!defaultSlot)
    return (
      <button type="button" className="pvx-default-pick" data-default-model="none" disabled={!onModels} onClick={onModels}>
        <span>{t("settings.providers.chooseDefault")}</span>
        <Icon name="right" />
      </button>
    );
  const account = entryOf(defaultSlot);
  return (
    <>
      <button
        type="button"
        className="pvx-default-pick"
        data-default-model={loadout.defaultSlot}
        aria-label={t("settings.models.defaultModel")}
        aria-haspopup="menu"
        aria-expanded={!!defaultMenu}
        title={`${t("settings.models.defaultModel")}${account ? ` · ${entryName(account)}` : ""} · ${thinkingLabel(defaultSlot.effort)}`}
        onClick={(e) => {
          const anchor = e.currentTarget;
          setDefaultMenu((a) => (a ? null : anchor));
        }}
      >
        <ProviderRelief provider={defaultSlot.provider} size={18} />
        <span>{defaultModel ? rowLabel(defaultModel) : defaultSlot.model || t("settings.models.default")}</span>
        <Icon name="down" />
      </button>
      {!defaultModel && <span className="pvx-default-off">{t("settings.models.unavailable")}</span>}
      {defaultMenu && (
        <CxMenu
          anchor={defaultMenu}
          align="start"
          offset={6}
          width={320}
          label={t("settings.models.defaultModel")}
          items={[
            { kind: "heading", label: t("settings.providers.defaultHeading") },
            ...loadout.slots.flatMap((slot, index): CxItem[] => {
              if (!slot) return [];
              const e = entryOf(slot);
              const m = modelOf(slot);
              return [
                {
                  key: String(index),
                  label: m ? rowLabel(m) : missing(slot.model),
                  disabled: !m,
                  glyph: <ProviderRelief provider={slot.provider} size={18} />,
                  trailing: (
                    <span className="cx-item-value">
                      {[e ? entryName(e) : slot.provider, thinkingLabel(slot.effort)].filter(Boolean).join(" · ")}
                    </span>
                  ),
                  checked: index === loadout.defaultSlot,
                  radio: true,
                  onSelect: () => store.save({ ...loadout, defaultSlot: index }),
                },
              ];
            }),
            ...(onModels ? [{ kind: "separator" } as CxItem, { label: t("settings.providers.manageModels"), icon: "stModels", onSelect: onModels } as CxItem] : []),
          ]}
          onClose={() => setDefaultMenu(null)}
        />
      )}
    </>
  );
}

/**
 * Settings › Provider e modelli › Modelli: the five shortcuts of the composer (⌥ 1 to ⌥ 5), each a
 * card with its provider's badge, and under them the catalog, a card for every account that lists
 * models. A model goes into a shortcut by a drag or by its «+»; a shortcut pressed opens its menu
 * (model, reasoning, speed, default, place); «⌥ N» beside a catalog model takes it out again.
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
  const q = filter.trim().toLowerCase();

  // Nothing lists a model: no shortcut to fill, no catalog to show.
  if (!columns.length && !loadout.slots.some(Boolean))
    return (
      <section className="pvx-vacant" data-setting="loadout">
        <Icon name="stModels" />
        <h2>{t("settings.models.empty.title")}</h2>
        <p>{t("settings.models.empty.say")}</p>
        <button type="button" className="st-button is-primary pvx-pearl" onClick={onProviders}>
          {t("settings.models.empty.go")}
        </button>
      </section>
    );

  const groups = columns.map((entry) => {
    const own = catalog.models.filter((m) => instanceId(m) === entry.id && `${m.label} ${m.model} ${entry.name} ${entryName(entry)}`.toLowerCase().includes(q));
    if (!own.length) return null;
    const main = own.filter((m) => !m.secondary),
      others = own.filter((m) => m.secondary),
      showOthers = expanded[entry.id] || (!!q && others.length > 0);
    const item = (m: ModelDescriptor) => {
      const used = loadout.slots.findIndex((s) => s && modelMatches(m, s));
      return (
        <div className={`pvx-model${used >= 0 ? " is-in" : ""}`} key={m.model} data-model={m.model}>
          <button
            type="button"
            className="pvx-model-main"
            draggable
            aria-label={used >= 0 ? t("settings.models.catalog.edit", { model: rowLabel(m), key: shortcut(used) }) : t("settings.models.catalog.add", { model: rowLabel(m), account: entryName(entry) })}
            title={m.description || (used >= 0 ? t("settings.models.catalog.editTip") : t("settings.models.catalog.addTip"))}
            onClick={() => add(m)}
            onDragStart={(e) => e.dataTransfer.setData(DRAG, JSON.stringify(m))}
          >
            <span>{rowLabel(m)}</span>
          </button>
          {used >= 0 ? (
            <button type="button" className="pvx-model-key" aria-label={t("settings.models.catalog.remove", { model: rowLabel(m), key: shortcut(used) })} title={t("settings.models.catalog.removeTip")} data-model-act="remove" onClick={() => assign(used, null)}>
              <kbd>{shortcut(used)}</kbd>
            </button>
          ) : (
            <button type="button" className="pvx-model-key" aria-label={t("settings.models.catalog.add", { model: rowLabel(m), account: entryName(entry) })} title={t("settings.models.catalog.addTip")} data-model-act="add" onClick={() => add(m)}>
              <Icon name="plus" />
            </button>
          )}
        </div>
      );
    };
    return (
      <section key={entry.id} className="st-card pvx-surface pvx-catalog-group" data-catalog={entry.id}>
        <h3>
          <ProviderRelief provider={entry.provider} size={25} />
          <span>{entryName(entry)}</span>
        </h3>
        {main.map(item)}
        {others.length > 0 && (
          <button type="button" className="pvx-model-more" aria-expanded={showOthers} onClick={() => setExpanded((x) => ({ ...x, [entry.id]: !x[entry.id] }))}>
            <Icon name="right" />
            {t("settings.models.catalog.more", { count: others.length })}
          </button>
        )}
        {showOthers && others.map(item)}
      </section>
    );
  });

  return (
    <section className="pvx-models">
      <div className="pvx-title">
        <h2>{t("settings.models.shortcuts.title")}</h2>
        <span className="pvx-hint">⌥ 1 – ⌥ 5</span>
      </div>
      <div className="pvx-slots" data-setting="loadout" role="list" aria-label={t("settings.models.loadout.label")}>
        {loadout.slots.map((slot, index) => {
          const m = modelOf(slot);
          const entry = slot ? entryOf(slot) : undefined;
          const open = menu?.index === index;
          const isDefault = !!slot && index === loadout.defaultSlot;
          const name = m ? rowLabel(m) : slot ? slot.model || t("settings.models.default") : "";
          return (
            <button
              key={index}
              type="button"
              role="listitem"
              className={`pvx-slot${slot ? " is-set" : ""}${isDefault ? " is-default" : ""}${open ? " is-open" : ""}`}
              data-slot={index}
              draggable={!!slot}
              aria-label={`${t("settings.models.slot.label", { number: index + 1, model: m ? rowLabel(m) : slot ? missing(slot.model) : t("settings.models.slot.empty") })}${isDefault ? `, ${t("settings.models.default").toLowerCase()}` : ""}`}
              title={slot ? `${name}${isDefault ? ` · ${t("settings.models.default")}` : ""}` : t("settings.models.slot.addModel")}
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
              <span className="pvx-slot-head">
                <kbd>{shortcut(index)}</kbd>
                {slot && <Icon name={isDefault ? "star" : "more"} />}
              </span>
              {slot ? (
                <>
                  <ProviderRelief provider={slot.provider} size={40} />
                  <b>{name}</b>
                  <small>
                    {m
                      ? [entry ? entryName(entry) : slot.provider, thinkingLabel(slot.effort), slot.fast ? t("settings.models.slot.fast") : ""].filter(Boolean).join(" · ")
                      : t("settings.models.unavailable")}
                  </small>
                </>
              ) : (
                <>
                  <Icon name="plus" className="pvx-slot-plus" />
                  <span>{t("settings.models.slot.add")}</span>
                </>
              )}
            </button>
          );
        })}
      </div>
      <p className="pvx-note" role={message ? "status" : undefined}>
        {message || t("settings.models.shortcuts.help")}
      </p>
      <div className="pvx-title is-next">
        <h2>{t("settings.models.catalog.title")}</h2>
        <label className="pvx-find">
          <Icon name="stSearch" />
          <input type="search" aria-label={t("settings.models.catalog.filter")} placeholder={t("settings.models.catalog.filter")} value={filter} spellCheck={false} onChange={(e) => setFilter(e.target.value)} />
        </label>
      </div>
      <div className="pvx-catalog">{groups.some(Boolean) ? groups : <p className="pvx-none">{t("settings.models.catalog.none")}</p>}</div>
      {unavailable.length > 0 && (
        <div className="st-notice pvx-unavailable" role="status">
          <Icon name="stInfo" />
          <span>{t("settings.models.unavailableFor", { accounts: unavailable.map(entryName).join(", ") })}</span>
          <button type="button" className="st-button is-ghost" onClick={onProviders}>
            {t("settings.models.openAccounts")}
          </button>
          <button type="button" className="st-button is-ghost" disabled={loading} onClick={() => void store.load(true)}>
            {t("common.retry")}
          </button>
        </div>
      )}
      {menu && (
        <CxMenu
          anchor={menu.anchor}
          align="start"
          offset={6}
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
            onUse:
              onChoose && loadout.slots[menu.index]
                ? () => {
                    onChoose(loadout.slots[menu.index]!);
                    onClose();
                  }
                : undefined,
          })}
          onClose={() => setMenu(null)}
        />
      )}
    </section>
  );
}
