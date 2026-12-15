/** A fixed observation in the shielded primary composer's isolated world. The log contains
 * a digest of the synthetic draft, lengths and coordinates. It never exports its contents.
 * For the recovery scenes (stage 3, scripts/connect/c3-recovery-scenes.mjs): the held attempt's
 * row (its state, the digests of its words, its actions' points by name), the alert line's digest,
 * the round button's label digest and point, and on this Mac's new chat the «Lavora in» chip and
 * its menu's rows (points and label digests). Digests and points only, as for the field.
 * Delivery 1 (another Computer's page with a chat shown beside its parent, two bands of one page):
 * `chat` and what follows are the chat IN FRONT of the page (`data-composer-in-front`, the parent),
 * whoever has the keys, as every scene reads them; beside it, `keyboard` is the band with the keys
 * (`data-composer-front`, null when none has them: the keys at the shell's root, Media chosen),
 * `bands` each band the person can act in (not inert, in a slot), which has the keys, its field's and
 * its held attempt's digests, its card's button, its presses and clicks, and `bandGeneration` the band
 * generation the page applied (`data-composer-band`). A page from before says no chat in front: the
 * band with the keys stands for it, as it did.
 * The arming rule (renderer surfaces/arming.ts, on a page of another Computer: `data-arming` on the
 * body): a CONSEQUENTIAL control's point (the card's button, the recovery row's «Verifica e completa»
 * and confirm, the round button) is given only while its anchor is armed (`data-armed`), null before,
 * as a press would then be refused; `moved` counts the presses a band refused because it changed under
 * them (`data-arm-moved`), flat for the chat in front and on each band. This Mac's pages: as before.
 * Delivery 2 (the new chat's place the shell tells, renderer launcherPlace.ts; fields in
 * t2-osservazione-pagine.md): `where.items[].id` a «Lavora in» row's
 * Computer by its key ("here" for this Mac; null on a row of no Computer), `off` one not selectable
 * (scenes find a row by `id`, never by its words, which now say the Computer's readiness too); `place` the project chip of a told place, by ids (its draft, the Computer's key or
 * null for this Mac, the folder's path or "projectless" or null, the shell's visit, a request
 * waiting), its line's tone and digest, its list (rows as paths, related and pinned, «Scegli
 * cartella…» or the older Computer's), and the folder browser (where it is, its roots by path and
 * kind, its rows as paths, its path line, «Nuova cartella», the name field, «Crea e scegli», «Scegli»,
 * a refusal's and the foot's digests, the row with the focus). Consequential points (a row of the
 * list, «Crea e scegli», «Scegli») only while armed. */
export const P3_PAGE = `(() => {
  const doc = document, keys = doc.body.dataset.composerFront, chat = doc.body.dataset.composerInFront ?? keys;
  const box = [...doc.querySelectorAll("[data-composer-chat]")].find(b => b.dataset.composerChat === chat && !b.inert && b.dataset.slot !== "none");
  const field = box && [...box.querySelectorAll("textarea.composer-input")].find(f => f.dataset.fieldChat === chat);
  const button = box?.querySelector("button.permission-primary");
  const other = box?.querySelector(".question-other input");
  const center = el => {
    const r = el?.getBoundingClientRect?.();
    return r?.width > 0 && r.height > 0 ? [r.x+r.width/2,r.y+r.height/2] : null;
  };
  const gated = doc.body.dataset.arming === "1";
  // A consequential control's point only while its anchor is armed (a press then acts).
  const aim = el => !gated || !el?.closest?.("[data-arm-control]") || !!el.closest("[data-arm]")?.hasAttribute("data-armed") ? center(el) : null;
  // Delivery 2, every point of the place, the folder browser and «Lavora in»'s rows: the centre of the
  // control's VISIBLE part (its box cut by the viewport and by every ancestor that clips, a scrolled
  // list's included), taken only if the page's own hit test lands on it; else null. A row scrolled
  // out of its list's view gives none: a scene scrolls the list, or moves to it with the keys.
  const clips = s => !!s && (s.overflowX !== "visible" || s.overflowY !== "visible");
  const hittable = el => {
    const r = el?.getBoundingClientRect?.();
    if (!(r?.width > 0 && r.height > 0)) return null;
    const view = globalThis.innerWidth > 0 ? [globalThis.innerWidth, globalThis.innerHeight] : [Infinity, Infinity];
    let left = Math.max(r.left ?? r.x, 0), top = Math.max(r.top ?? r.y, 0), right = Math.min(r.right ?? r.x + r.width, view[0]), bottom = Math.min(r.bottom ?? r.y + r.height, view[1]);
    for (let p = el.parentElement; p && p !== doc.body; p = p.parentElement) {
      if (!clips(typeof getComputedStyle === "function" ? getComputedStyle(p) : null)) continue;
      const c = p.getBoundingClientRect();
      left = Math.max(left, c.left ?? c.x); top = Math.max(top, c.top ?? c.y);
      right = Math.min(right, c.right ?? c.x + c.width); bottom = Math.min(bottom, c.bottom ?? c.y + c.height);
    }
    if (right - left < 1 || bottom - top < 1) return null;
    const x = (left + right) / 2, y = (top + bottom) / 2;
    if (typeof doc.elementFromPoint !== "function") return [x, y];
    const hit = doc.elementFromPoint(x, y);
    return hit && (hit === el || el.contains?.(hit)) ? [x, y] : null;
  };
  const aimSeen = el => !gated || !el?.closest?.("[data-arm-control]") || !!el.closest("[data-arm]")?.hasAttribute("data-armed") ? hittable(el) : null;
  const movedIn = b => Number(b?.getAttribute?.("data-arm-moved") || 0);
  if (!globalThis.__p3ButtonClicks) {
    const clicks = globalThis.__p3ButtonClicks = new Map();
    doc.addEventListener("click", event => {
      const el = event.target?.closest?.("button.permission-primary");
      const target = el?.closest("[data-composer-chat]")?.dataset.composerChat;
      if (event.isTrusted && target) clicks.set(target, (clicks.get(target) ?? 0) + 1);
    }, true);
  }
  if (!globalThis.__p3Presses) {
    const state = globalThis.__p3Presses = { byChat:new Map(), down:null };
    const counters = id => {
      if (!state.byChat.has(id)) state.byChat.set(id, {down:0,up:0});
      return state.byChat.get(id);
    };
    doc.addEventListener("mousedown", event => {
      if (!event.isTrusted || event.button !== 0) return;
      state.down = event.target?.closest?.("[data-composer-chat]")?.dataset.composerChat ?? null;
      if (state.down) counters(state.down).down++;
    },true);
    doc.addEventListener("mouseup", event => {
      if (!event.isTrusted || event.button !== 0 || !state.down) return;
      counters(state.down).up++;
      state.down=null;
    },true);
  }
  const digest = el => {
    let hash=2166136261;
    for (let i=0;i<(el?.value.length ?? 0);i++) hash=Math.imul(hash ^ el.value.charCodeAt(i),16777619);
    return hash >>> 0;
  };
  const words = el => {
    const value = (el?.textContent ?? "").replace(/\\s+/g, " ").trim();
    let hash=2166136261;
    for (let i=0;i<value.length;i++) hash=Math.imul(hash ^ value.charCodeAt(i),16777619);
    return {length:value.length,hash:hash >>> 0};
  };
  const attemptIn = b => {
    const row = b?.querySelector(".composer-attempt");
    return row ? {state:row.dataset.attemptState ?? null, where:words(row.querySelector(".composer-attempt-where")),
      text:words(row.querySelector(".composer-attempt-text")), line:words(row.querySelector(".composer-attempt-line")),
      actions:Object.fromEntries([...row.querySelectorAll("button[data-attempt-action]")].map(b => [b.dataset.attemptAction, b.disabled ? false : aim(b)]))} : null;
  };
  const attempt = attemptIn(box);
  const bands = [...doc.querySelectorAll("[data-composer-chat]")].filter(b => !b.inert && b.dataset.slot !== "none").map(b => {
    const id = b.dataset.composerChat;
    const f = [...b.querySelectorAll("textarea.composer-input")].find(f => f.dataset.fieldChat === id);
    const primary = b.querySelector("button.permission-primary");
    return {chat:id, keys:id === keys, slot:b.dataset.slot ?? null, focused:!!f && doc.activeElement === f, length:f?.value.length ?? null, hash:digest(f),
      fieldPoint:center(f), attempt:attemptIn(b), button: primary && !primary.disabled ? aim(primary) : null,
      press:globalThis.__p3Presses.byChat.get(id) ?? {down:0,up:0}, clicks:globalThis.__p3ButtonClicks.get(id) ?? 0, moved:movedIn(b)};
  });
  const banner = box?.querySelector('.error-banner[role="alert"] span');
  const round = box?.querySelector("button.submit-button");
  const bar = box?.querySelector(".cb-bar");
  const chips = bar ? [...bar.querySelectorAll(":scope > .cb-chip")] : [];
  const where = bar ? {chip:center(chips[1]), items:[...doc.querySelectorAll('.ctx-where-menu [role^="menuitem"]')].map(i => ({id:i.dataset?.whereComputer ?? null, at:hittable(i), ...words(i), off:i.disabled === true}))} : null;
  const one = (root, selector, read) => { const el = root?.querySelector?.(selector); return el ? read(el) : null; };
  const all = (root, selector) => [...(root?.querySelectorAll?.(selector) ?? [])];
  const placeChip = one(bar, "[data-place-chip]", el => el);
  const placeList = one(doc, "[data-place-list]", el => el);
  const browser = one(doc, "[data-folder-browser]", el => el);
  // The browser's control with the focus: a row by its path (a root, a subfolder, a list row), or
  // "new" («Nuova cartella»), "name" (the name field), "create" («Crea e scegli»), "choose" («Scegli»).
  const focusedPath = () => {
    const a = doc.activeElement, d = a?.dataset ?? {};
    return d.folderRow ?? d.folderRoot ?? d.placeRow ?? (d.folderNew !== undefined ? "new" : d.folderCreate !== undefined ? "create" : d.folderChoose !== undefined ? "choose"
      : a?.tagName === "INPUT" && a.closest?.(".folder-create") ? "name" : null);
  };
  const place = placeChip ? {draft:placeChip.dataset.placeChip, computer:placeChip.dataset.placeComputer || null, folder:placeChip.dataset.placeFolder || null,
    visit:Number(placeChip.dataset.placeVisit), asking:placeChip.hasAttribute("data-place-asking"), chip:hittable(placeChip),
    line:one(box, "[data-place-line]", l => ({tone:l.dataset.placeLine, ...words(l)})),
    list:placeList ? {rows:all(doc, "[data-place-row]").map(r => ({path:r.dataset.placeRow, related:r.hasAttribute("data-related"), pinned:r.hasAttribute("data-pinned"), at:aimSeen(r)})),
      browse:one(doc, "[data-place-browse]", b => ({older:b.dataset.placeBrowse === "older", at:b.disabled ? null : hittable(b)}))} : null,
    browser:browser ? {path:browser.dataset.path || null, root:browser.dataset.root || null, parent:browser.dataset.parent || null, cut:browser.dataset.cut === "1",
      roots:all(browser, "[data-folder-root]").map(r => ({path:r.dataset.folderRoot, kind:r.dataset.kind, at:hittable(r)})),
      rows:all(browser, "[data-folder-row]").map(r => ({path:r.dataset.folderRow, at:hittable(r)})),
      up:one(browser, '[role="menuitem"][data-folder-up]', u => ({path:u.dataset.folderUp || null, at:hittable(u)})),
      crumbs:all(browser, "button.folder-crumb[data-folder-up]").map(c => ({path:c.dataset.folderUp || null, at:c.disabled ? null : hittable(c)})),
      newFolder:one(browser, "[data-folder-new]", n => hittable(n)),
      name:one(browser, ".folder-create input", i => ({focused:doc.activeElement === i, length:i.value.length})),
      create:one(browser, "[data-folder-create]", c => ({path:c.dataset.folderCreate, at:c.disabled ? null : aimSeen(c)})),
      choose:one(browser, "[data-folder-choose]", c => ({path:c.dataset.folderChoose, at:c.disabled ? null : aimSeen(c)})),
      line:one(browser, ".folder-line", words), foot:one(browser, ".folder-foot", words), focused:focusedPath()} : null} : null;
  return {chat: chat ?? null, shown: !!field && !doc.body.dataset.composerHidden && field.getClientRects().length > 0,
    focused: !!field && doc.activeElement === field, length: field?.value.length ?? null, hash:digest(field), fieldPoint:center(field),
    question:other ? {focused:doc.activeElement === other,length:other.value.length,hash:digest(other)} : null,
    press:globalThis.__p3Presses.byChat.get(chat) ?? {down:0,up:0},
    selection: field ? [field.selectionStart, field.selectionEnd] : null,
    button: button && !button.disabled ? aim(button) : null,
    cardFocused: !!button?.closest(".permission-card")?.contains(doc.activeElement),
    clicks: globalThis.__p3ButtonClicks.get(chat) ?? 0,
    attempt, alert: banner ? words(banner) : null,
    round: round ? {label:words({textContent:round.getAttribute("aria-label") ?? ""}), at:round.disabled ? null : aim(round)} : null,
    where, place, keyboard: keys || null, bands, bandGeneration: doc.body.dataset.composerBand ? Number(doc.body.dataset.composerBand) : null, moved:movedIn(box),
    // The first read of the page's models (models.ts): "reading", "read" or "failed" (tried again by itself).
    models: doc.body.dataset.models || null};
})()`;
