import { expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PermissionCard } from "../../../apps/renderer/src/PermissionCard";
import { permissionShortcut } from "../../../apps/renderer/src/permission-shortcuts";
import type { Client } from "./index";
import { codexPermissionOptions } from "../../providers/src/permissions";
const key = (value: string, extra = {}) => ({
  key: value,
  repeat: false,
  isComposing: false,
  altKey: false,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  ...extra,
});
it("implements the reference keycaps without bare Enter, IME or held-key approvals", () => {
  expect(permissionShortcut(key("1"))).toBe("deny");
  expect(permissionShortcut(key("Escape"))).toBe("deny");
  expect(permissionShortcut(key("2"))).toBe("remember");
  expect(permissionShortcut(key("3"))).toBe("allow");
  expect(permissionShortcut(key("Enter", { metaKey: true }))).toBe("allow");
  expect(
    permissionShortcut(key("Enter", { ctrlKey: true, shiftKey: true })),
  ).toBe("remember");
  for (const extra of [
    { repeat: true },
    { isComposing: true },
    { altKey: true },
    { shiftKey: true },
  ])
    expect(permissionShortcut(key("3", extra))).toBeUndefined();
  expect(permissionShortcut(key("Enter"))).toBeUndefined();
});
it("renders three reference actions, escaped resource/reason and no raw HTML execution", () => {
  const html = renderToStaticMarkup(
    createElement(PermissionCard, {
      client: {} as Client,
      approval: {
        id: "a",
        conversationId: "c",
        runId: "r",
        title: "Read hosts?",
        resource: "/etc/hosts",
        reason: "Outside workspace",
        detail: "<script>bad()</script>",
        options: [
          { id: "deny", label: "Nega", allow: false, scope: "once" },
          {
            id: "remember",
            label: "Consenti sempre",
            allow: true,
            scope: "persistent",
            description: "Read hosts only",
          },
          {
            id: "once",
            label: "Consenti una volta",
            allow: true,
            scope: "once",
          },
        ],
      },
    }),
  );
  expect(html.match(/<button/g)).toHaveLength(3);
  expect(html).toContain("Consenti sempre");
  expect(html).toContain("Consenti una volta");
  expect(html).toContain("permission-resource");
  expect(html).toContain("permission-reason");
  expect(html).toContain("&lt;script&gt;");
  expect(html).not.toContain("<script>");
});
it("discloses the native turn lifetime beside an enabled, accurately labelled primary action", () => {
  const options = codexPermissionOptions("item/permissions/requestApproval", {
    permissions: { network: { enabled: true } },
  });
  const html = renderToStaticMarkup(
    createElement(PermissionCard, {
      client: {} as Client,
      approval: {
        id: "turn-profile",
        conversationId: "c",
        runId: "r",
        title: "Accesso alla rete?",
        detail: "Rete",
        options,
      },
    }),
  );
  expect(html).toContain("Consenti per questo turno");
  expect(html).toContain("Consenti per la sessione");
  expect(html).toContain("anche per le operazioni successive");
  expect(html).not.toContain("Consenti una volta");
  const primary = html.match(
    /<button[^>]*class="permission-primary"[^>]*>/,
  )?.[0];
  expect(primary).toBeDefined();
  expect(primary).not.toContain("disabled");
  expect(primary).toContain('aria-describedby="permission-scope-turn-profile"');
});
