import { expect, it } from "vitest";
import { TITLE_ACCOUNT_GONE, titleWriterUnavailable } from "@cadrega/contracts";
import { automaticTitles, titleWriterSay } from "./titleWriterSay";

// The sentence is the catalog's now, taken in the language in use (Italian in tests).
const AUTOMATIC_TITLES = automaticTitles();

const engines = {
  generators: [
    { engine: "claude", available: true, accounts: [{ id: "claude:k", name: "K" }], note: "One Claude Haiku turn. On an API key account: billed per token to that key." },
    { engine: "grok", available: false, reason: "Grok is not signed in: run «grok login»." },
  ],
};

it("«Automatico» says what it picks, what it never does, and what goes to the model", () => {
  expect(titleWriterSay(undefined, engines)).toEqual({ say: AUTOMATIC_TITLES, warn: false });
  expect(AUTOMATIC_TITLES).toMatch(/Never an API key, never Grok/);
  expect(AUTOMATIC_TITLES).toMatch(/first message/);
});
it("a chosen generator: how it bills; unavailable: why, and that no title is written meanwhile", () => {
  expect(titleWriterSay({ provider: "claude", account: "claude:k" }, engines)).toEqual({ say: expect.stringContaining("billed per token"), warn: false });
  expect(titleWriterSay({ provider: "grok" }, engines)).toEqual({ say: expect.stringContaining("Grok is not signed in"), warn: true });
  expect(titleWriterSay({ provider: "meta" }, engines).warn).toBe(true);
  expect(titleWriterSay({ provider: "claude" }, null)).toEqual({ say: "Checking who can write titles…", warn: false });
});

it("(5) a saved account that is gone: the core's own words, as a warning", () => {
  expect(titleWriterSay({ provider: "claude", account: "claude:gone" }, engines)).toEqual({ say: titleWriterUnavailable("Claude Haiku", TITLE_ACCOUNT_GONE), warn: true });
});
