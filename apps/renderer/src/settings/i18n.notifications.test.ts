import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mobilePushDeviceSchema, notificationSettingsSchema, type UsageSnapshot } from "@cadrega/contracts";
import { resetI18nForTests, setLocale } from "@cadrega/i18n";
import { CATEGORY_ROWS, PHONE_ROWS, dndOptions, dndWords, limitRows, phoneState, windowWords } from "./notificationRows";

vi.mock("../ModelPicker", () => ({ ProviderMark: ({ provider }: { provider: string }) => createElement("i", { "data-mark": provider }) }));

const { NotificationPage, capsulePlan, sampleOf } = await import("./NotificationSettings");
const { EmptyPhones } = await import("./MobileNotificationSettings");

const NOW = new Date(2026, 11, 6, 15, 0, 0).getTime();
const settings = (change = {}) => notificationSettingsSchema.parse({ enabled: true, ...change });
const usage: UsageSnapshot = {
  scannedAt: NOW,
  scanning: false,
  timeZone: "Europe/Rome",
  accounts: [
    {
      instanceId: "claude:default",
      provider: "claude",
      tokens: null,
      limits: { checkedAt: NOW, source: "live", windows: [{ id: "five_hour", kind: "session", usedPercent: 92.4, resetsAt: new Date(2026, 11, 6, 18, 40).getTime() }] },
    },
  ],
};
const names = new Map([["claude:default", "Claudio"]]);
const draw = (tab?: "categorie" | "limiti" | "quiete") =>
  renderToStaticMarkup(createElement(NotificationPage, { store: { update: () => {} }, settings: settings(), rows: limitRows(usage, names, settings(), NOW), now: NOW, phones: createElement(EmptyPhones), ...(tab ? { tab } : {}) }));

afterEach(() => resetI18nForTests());

describe("Settings › Notifications in English", () => {
  it("reads the categories, the phone rows and the quiet modes in the language in use", () => {
    expect(CATEGORY_ROWS.find((c) => c.id === "ask")!.title).toBe("Domande e approvazioni");
    setLocale("en");
    expect(CATEGORY_ROWS.map((c) => c.title)).toContain("Questions and approvals");
    expect(CATEGORY_ROWS.find((c) => c.id === "limits")!.description).toBe("Once per account and reset window, never in a loop.");
    expect(PHONE_ROWS.find((r) => r.id === "approval")!.title).toBe("Approvals");
    expect(dndOptions().map(([, name]) => name)).toEqual(["Off", "1 hour", "Until tomorrow morning", "Until I turn it off"]);
    expect(dndWords(settings({ dnd: "on" }), NOW)).toBe("Nothing comes in animated until you turn it off.");
    expect(windowWords({ kind: "weekly", model: "Fable" })).toBe("weekly · Fable");
    expect(limitRows(usage, names, settings(), NOW)[0]!.detail).toMatch(/^5 hours · 92% · resets /);
  });

  it("draws the page and the capsule's words in English", () => {
    setLocale("en");
    const out = draw();
    for (const words of ["<h1>Notifications</h1>", "Show notifications", "What comes in", "Mute until reset", "Do Not Disturb", "Duration", "No iPhone registered"])
      expect(out).toContain(words);
    expect(out).not.toContain("Notifiche");
    const done = capsulePlan("background", settings(), limitRows(usage, names, settings(), NOW), NOW);
    expect(renderToStaticMarkup(createElement("p", null, done.caption as never))).toBe("<p><b>Background completions</b> · stays 5 s</p>");
    expect(sampleOf("limits", settings(), limitRows(usage, names, settings(), NOW))!.notice.usage![0]!.window).toBe("5 h");
  });

  it("says an iPhone's state in English", () => {
    setLocale("en");
    const device = mobilePushDeviceSchema.parse({
      installationId: Buffer.alloc(16, 1).toString("base64url"), peerPin: Buffer.alloc(32, 2).toString("base64url"), revision: 1, state: "pending", env: "development", settings: {},
    });
    expect(phoneState(device, settings(), NOW)).toMatchObject({ state: "Waiting for verification", reason: "Finish verifying on the iPhone", last: "Nothing sent yet" });
  });
});
