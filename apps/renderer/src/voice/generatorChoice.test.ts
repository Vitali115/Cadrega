import { expect, it } from "vitest";
import { modelsOf, pick, shownAccount } from "./generatorChoice";

const codex = {
  engine: "codex",
  available: true,
  accounts: [{ id: "codex:x", name: "X" }, { id: "codex:y", name: "Y" }],
  models: [{ id: "mini", label: "Mini" }, { id: "nano", label: "Nano" }],
  modelsByAccount: { "codex:x": [{ id: "mini", label: "Mini" }], "codex:y": [{ id: "nano", label: "Nano" }] },
};

it("(c) titles: a pick stores what the lines then show, the account and that account's model", () => {
  expect(pick(codex, "codex", true)).toEqual({ provider: "codex", account: "codex:x", model: "mini" });
  expect(pick(codex, "codex", true, "codex:y")).toEqual({ provider: "codex", account: "codex:y", model: "nano" });
  expect(modelsOf(codex, "codex:y")).toEqual([{ id: "nano", label: "Nano" }]);
  // Grok has no accounts: its model alone.
  expect(pick({ engine: "grok", available: true, models: [{ id: "g", label: "G" }] }, "grok", true)).toEqual({ provider: "grok", model: "g" });
});
it("the dictation's cleanup stores what it stored before: the provider alone", () => {
  expect(pick(codex, "codex", false)).toEqual({ provider: "codex" });
  expect(modelsOf(codex)).toEqual(codex.models);
});

it("(5) a saved account that is gone is shown as gone, never another account in its place", () => {
  expect(shownAccount(codex, { provider: "codex", account: "codex:gone" })).toEqual({ id: "codex:gone", gone: true });
  expect(shownAccount(codex, { provider: "codex", account: "codex:y" })).toEqual({ id: "codex:y", gone: false });
  expect(shownAccount(codex, { provider: "codex" })).toEqual({ id: "codex:x", gone: false });
});
