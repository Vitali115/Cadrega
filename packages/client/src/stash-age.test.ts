import { afterEach, expect, it } from "vitest";
import { setLocale } from "@cadrega/i18n";
import { stashAge } from "../../../apps/renderer/src/stashAge";

afterEach(() => setLocale("it"));

const now = Date.UTC(2026, 8, 21, 12);
const ago = (ms: number) => stashAge(now - ms, now);
const second = 1000,
  minute = 60 * second,
  hour = 60 * minute,
  day = 24 * hour;

it("labels a stashed prompt's age on Cadrega-2's six thresholds, in English and Italian", () => {
  setLocale("en");
  expect(ago(0)).toBe("now");
  expect(ago(59 * second)).toBe("now");
  expect(ago(minute)).toBe("1m ago");
  expect(ago(59 * minute)).toBe("59m ago");
  expect(ago(hour)).toBe("1h ago");
  expect(ago(23 * hour)).toBe("23h ago");
  expect(ago(4 * day)).toBe("4d ago");
  expect(ago(19 * day)).toBe("19d ago");
  expect(ago(29 * day)).toBe("29d ago");
  expect(ago(30 * day)).toBe("last mo.");
  expect(ago(359 * day)).toBe("11mo ago");
  expect(ago(360 * day)).toBe("last yr.");
  expect(ago(3 * 360 * day)).toBe("3y ago");

  setLocale("it");
  expect(ago(0)).toBe("ora");
  expect(ago(19 * day)).toBe("19 gg fa");
});

it("reads a clock that runs ahead as now and an unreadable time as nothing", () => {
  setLocale("en");
  expect(stashAge(now + hour, now)).toBe("now");
  setLocale("it");
  expect(stashAge(now + hour, now)).toBe("ora");
  expect(stashAge(Number.NaN, now)).toBe("");
  expect(stashAge(Number.POSITIVE_INFINITY, now)).toBe("");
  expect(stashAge(now, Number.NaN)).toBe("");
});
