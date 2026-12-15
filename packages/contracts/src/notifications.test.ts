import { describe, expect, it } from "vitest";
import {
  NOTIFICATION_DEFAULTS,
  applyNotificationPatch,
  mergeNotificationPatches,
  notificationDndActive,
  notificationDndUntil,
  notificationMuteKey,
  notificationSettingsPatchSchema,
  notificationSettingsSchema,
} from "./notifications";

const mute = (window: string, resetsAt: number | null = 1_000) => ({ provider: "claude", account: "claude:claudio", window, resetsAt });

describe("notification settings", () => {
  it("defaults: master off, categories on, 90 %, normal durations, no do-not-disturb", () => {
    expect(NOTIFICATION_DEFAULTS.enabled).toBe(false);
    expect(Object.values(NOTIFICATION_DEFAULTS.categories).every(Boolean)).toBe(true);
    expect(NOTIFICATION_DEFAULTS.categories).toHaveProperty("providers", true);
    expect(NOTIFICATION_DEFAULTS.limitThreshold).toBe(90);
    expect(NOTIFICATION_DEFAULTS.orchestraFinished).toBe("end");
    expect(NOTIFICATION_DEFAULTS.duration).toBe("normal");
    expect(NOTIFICATION_DEFAULTS.dnd).toBe("off");
    expect(NOTIFICATION_DEFAULTS.dndPassBlocking).toBe(true);
  });

  it("a patch carries no defaults", () => {
    expect(notificationSettingsPatchSchema.parse({})).toEqual({});
    expect(notificationSettingsPatchSchema.parse({ categories: { limits: false } })).toEqual({ categories: { limits: false } });
  });

  it("thresholds keep their bounds and step", () => {
    expect(() => notificationSettingsSchema.parse({ limitThreshold: 97 })).toThrow();
    expect(() => notificationSettingsSchema.parse({ limitThreshold: 42 })).toThrow();
    expect(notificationSettingsSchema.parse({ limitThreshold: 80 }).limitThreshold).toBe(80);
  });

  it("applies categories key by key and mutes by key", () => {
    let s = applyNotificationPatch(NOTIFICATION_DEFAULTS, { categories: { orchestra: false } });
    expect(s.categories.orchestra).toBe(false);
    expect(s.categories.limits).toBe(true);
    s = applyNotificationPatch(s, { mute: { add: [mute("five_hour"), mute("seven_day")], remove: [] } });
    expect(s.muted).toHaveLength(2);
    s = applyNotificationPatch(s, { mute: { add: [mute("five_hour", 2_000)], remove: [notificationMuteKey(mute("seven_day"))] } });
    expect(s.muted).toEqual([mute("five_hour", 2_000)]);
  });

  it("merges two patches, the later winning", () => {
    const a = { categories: { ask: false }, mute: { add: [mute("five_hour")], remove: [] } };
    const b = { categories: { ask: true, errors: false }, mute: { add: [], remove: [notificationMuteKey(mute("five_hour"))] } };
    const m = mergeNotificationPatches(a, b);
    expect(m.categories).toEqual({ ask: true, errors: false });
    expect(m.mute?.add).toEqual([]);
    expect(m.mute?.remove).toEqual([notificationMuteKey(mute("five_hour"))]);
  });

  it("do-not-disturb: until, active, and cleared when turned off", () => {
    const now = new Date(2026, 11, 6, 22, 30).getTime();
    expect(notificationDndUntil("hour", now)).toBe(now + 3_600_000);
    expect(new Date(notificationDndUntil("morning", now)!).getHours()).toBe(8);
    expect(notificationDndUntil("morning", now)! > now).toBe(true);
    const on = applyNotificationPatch(NOTIFICATION_DEFAULTS, { dnd: "hour", dndUntil: now + 3_600_000 });
    expect(notificationDndActive(on, now)).toBe(true);
    expect(notificationDndActive(on, now + 3_600_001)).toBe(false);
    expect(applyNotificationPatch(on, { dnd: "off" }).dndUntil).toBeNull();
  });
});
