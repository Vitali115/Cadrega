import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { Cell } from "@cadrega/client";
import { permissionModeFor, permissionModes } from "@cadrega/contracts";
import { Engine } from "../../core/src/engine";
import { Database } from "../../persistence/src/database";
import { inOtherWindow, otherComputer, undelivered } from "../../../apps/renderer/src/inWindow";
import { pickerPermissionModes } from "../../../apps/renderer/src/models";
import { between, code, component, find, latch, localPage, studio, text, type Studio } from "./k-chat-rig";
import { until } from "./rig";

/**
 * A chat's permission level, changed from this window in a chat of another Computer (the owner's
 * ask, 22 November): the composer's PermissionPicker is enabled for a chat that is there
 * (Composer.tsx, its `disabled`), its door admits `permissions.configure` (helper-table.ts), and
 * that Computer's core decides. A valid change reaches it once and is shown as it says it; a mode
 * not the provider's or a chat it does not have is refused, and the control goes back; an answer
 * not received (503) or lost (502) is said, and the level shown stays the one that Computer last
 * said. The launcher's new chat keeps it read only. This Mac's chats: as before.
 */
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.unstubAllGlobals();
});

const anchor = { closest: () => null, focus() {} };
const catalog = new Cell({ models: [], errors: {} });

/** The composer's PermissionPicker, its own code, with `client` and the page's state of the chat. */
function picker(client: any) {
  const draw = component("PermissionPicker.tsx", "function PermissionPicker(", "  </div>;\n}", "PermissionPicker", {
    React, permissionModeFor, permissionModes, pickerPermissionModes, otherComputer, undelivered,
    modelStore: () => ({ catalog }),
    Popover: (props: object) => props, PermissionIcon: () => null, Icon: () => null, providerLabel: (p: string) => p,
  });
  return (conversation: unknown, provider = "codex", disabled = composerDisabled(conversation)) => {
    const tree = draw({ client, conversation, provider, disabled });
    const button = find(tree, (node) => node.props?.className === "permission-mode-button");
    return {
      label: text(find(button, (node) => node.type === "span")),
      disabled: !!button.props.disabled,
      open: () => button.props.onClick({ currentTarget: anchor }),
      row: (mode: string) => find(tree, (node) => node.props?.role === "menuitemradio" && node.props["data-mode"] === mode),
      error: text(find(tree, (node) => node.props?.className === "permission-error")),
      menu: !!find(tree, (node) => node.props?.className === "permission-menu"),
      /** The explicit confirmation's «Abilita accesso completo», when it is shown. */
      enable: find(tree, (node) => !!node.props?.["data-danger"]),
    };
  };
}

/** The `disabled` the composer gives the picker (Composer.tsx), with the page's state. */
function composerDisabled(conversation: unknown, busy = false) {
  const expression = between("Composer.tsx", "draftPermissions={draft.permissions} disabled={", "}\n").slice("draftPermissions={draft.permissions} disabled={".length);
  return !!code({ busy, inOtherWindow, conversation }, "const disabled = " + expression, "disabled");
}

const label = (mode: string) => permissionModes("codex").find((row) => row.id === mode)!.label;
const changes = (w: Studio) => w.commands.filter((c) => c.method === "permissions.configure");

it("Studio's chat: a valid change reaches Studio's core once, and is shown as Studio says it", async () => {
  const w = await studio(cleanup);
  const client = w.page();
  const c = await w.create();
  const shown = w.engine.conversations.get(c.id)!;
  const view = picker(client);
  expect(view(shown)).toMatchObject({ label: label("ask"), disabled: false });
  const answer = latch();
  w.onRequest(async (cmd, perform) => { if (cmd.method === "permissions.configure") await answer.wait; return perform(); });
  view(shown).open();
  view(shown).row("auto").props.onClick();
  await until(() => changes(w).length === 1);
  // On its way: the control is busy, and a second choice does nothing.
  expect(view(shown)).toMatchObject({ label: "Aggiornamento…", disabled: true });
  view(shown).row("auto").props.onClick();
  answer.open();
  await until(() => !view(shown).disabled);
  expect(changes(w)).toEqual([{ method: "permissions.configure", conversationId: c.id, provider: "codex", mode: "auto" }]);
  const after = w.engine.conversations.get(c.id)!;
  expect(after.permissions?.codex).toBe("auto");
  // As the page hears it from Studio: the new level, the menu closed, nothing to say.
  expect(view(after)).toMatchObject({ label: label("auto"), disabled: false, menu: false, error: "" });
  expect(client.error.get()).toBeNull();
});

it("Studio's chat: full access asks first, then goes once", async () => {
  const w = await studio(cleanup);
  const client = w.page();
  const c = await w.create();
  const view = picker(client);
  const shown = w.engine.conversations.get(c.id)!;
  view(shown).open();
  expect(view(shown).enable).toBeUndefined();
  view(shown).row("fullAccess").props.onClick();
  // The explicit confirmation, before anything leaves.
  const confirm = view(shown).enable;
  expect(text(confirm)).toBe("Abilita accesso completo");
  expect(changes(w)).toEqual([]);
  confirm.props.onClick();
  confirm.props.onClick();
  await until(() => w.engine.conversations.get(c.id)?.permissions?.codex === "fullAccess");
  await until(() => !view(shown).disabled);
  expect(changes(w)).toEqual([{ method: "permissions.configure", conversationId: c.id, provider: "codex", mode: "fullAccess" }]);
  expect(view(w.engine.conversations.get(c.id)!)).toMatchObject({ label: label("fullAccess"), menu: false });
});

it("Studio's chat: a mode not the provider's, or a chat Studio does not have, is refused and the control goes back", async () => {
  const w = await studio(cleanup);
  const client = w.page();
  const c = await w.create();
  // The door lets the command through; Studio's core refuses it, and changes nothing.
  await expect(client.request({ method: "permissions.configure", conversationId: c.id, provider: "codex", mode: "acceptEdits" }))
    .rejects.toThrow("Unsupported permission mode for codex: acceptEdits");
  expect(w.engine.conversations.get(c.id)?.permissions?.codex).toBeUndefined();
  // A chat Studio does not have, chosen in the picker: said, and the control as it was.
  const gone = { id: "synthetic-gone", provider: "codex", state: "idle" };
  const view = picker(client);
  view(gone).open();
  view(gone).row("auto").props.onClick();
  await until(() => !!view(gone).error);
  expect(view(gone)).toMatchObject({ label: label("ask"), disabled: false, menu: true, error: "Conversation not found" });
  expect(changes(w).map((x) => x.conversationId)).toEqual([c.id, "synthetic-gone"]);
});

for (const status of [503, 502] as const) {
  it(`Studio's chat: a change ${status === 503 ? "not received (503)" : "whose answer is lost (502)"} is said, and the level shown is the one Studio last said`, async () => {
    const w = await studio(cleanup);
    const client = w.page();
    const c = await w.create();
    const shown = w.engine.conversations.get(c.id)!;
    if (status === 503) w.disconnect();
    else w.onRequest(async (cmd, perform) => {
      const result = await perform();
      if (cmd.method === "permissions.configure") w.disconnect();
      return result;
    });
    const view = picker(client);
    view(shown).open();
    view(shown).row("auto").props.onClick();
    await until(() => !!view(shown).error, 7000);
    expect(view(shown)).toMatchObject({
      label: label("ask"), disabled: false, menu: true,
      error: status === 503
        ? "Studio non è raggiungibile ora: non l'ha ricevuto. Riprova quando torna."
        : "Il cambio dei permessi: da verificare, Studio non ha risposto.",
    });
    // What Studio holds: unchanged (503), changed (502): the page shows it once it hears it.
    expect(w.engine.conversations.get(c.id)?.permissions?.codex).toBe(status === 503 ? undefined : "auto");
    expect(changes(w)).toHaveLength(status === 503 ? 0 : 1);
    if (status === 502) expect(view(w.engine.conversations.get(c.id)!).label).toBe(label("auto"));
    w.reconnect();
    await client.request({ method: "models.list" });
  });
}

it("Studio's launcher: a new chat's level stays read only (it is born at Studio's own)", () => {
  vi.stubGlobal("window", { cadregaDesktop: { inWindow: true, computer: "Studio" } });
  expect(composerDisabled(undefined)).toBe(true);
  expect(composerDisabled({ id: "synthetic-chat" })).toBe(false);
  expect(composerDisabled({ id: "synthetic-chat" }, true), "while the composer sends").toBe(true);
});

it("this Mac's chat: the level changes as before, its refusals said as they are", async () => {
  const db = new Database(":memory:");
  const storage = new Proxy({} as any, { get: (_t, k) => async (...args: unknown[]) => (db as any)[k](...args) });
  const engine = new Engine(storage, {}, { defaultCwd: "/tmp", history: () => ({ instruction: "", env: {}, revoke() {} }) });
  cleanup.push(async () => { await engine.close(); db.close(); });
  await engine.init();
  const client = localPage(engine);
  const asked: any[] = [];
  const request = client.request;
  client.request = (cmd: any) => { asked.push(cmd); return request(cmd); };
  expect(inOtherWindow()).toBe(false);
  expect(composerDisabled(undefined), "this Mac's new chat: the draft's level").toBe(false);
  const c = await engine.request({ method: "conversation.create", cwd: "/tmp", provider: "codex" }) as any;
  const view = picker(client);
  view(engine.conversations.get(c.id)).open();
  view(engine.conversations.get(c.id)).row("auto").props.onClick();
  await until(() => engine.conversations.get(c.id)?.permissions?.codex === "auto");
  await until(() => !view(engine.conversations.get(c.id)).disabled);
  expect(view(engine.conversations.get(c.id))).toMatchObject({ label: label("auto"), menu: false, error: "" });
  expect(asked).toEqual([{ method: "permissions.configure", conversationId: c.id, provider: "codex", mode: "auto" }]);
  const gone = { id: "synthetic-gone", provider: "codex", state: "idle" };
  view(gone).open();
  view(gone).row("auto").props.onClick();
  await until(() => !!view(gone).error);
  expect(view(gone)).toMatchObject({ label: label("ask"), disabled: false, error: "Conversation not found" });
});
