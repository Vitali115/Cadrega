import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { OnboardingService } from "./onboarding";

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "onboarding-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });
const file = () => join(root, "onboarding.json");
const fresh = { completed: false, dismissed: false, completedAt: null, shouldShow: true };

it("shows only on first run, recording completion once", async () => {
  const onboarding = new OnboardingService(root, {});
  expect(await onboarding.status(false)).toEqual(fresh);
  const completed = await onboarding.complete();
  expect(completed).toEqual({ completed: true, dismissed: false, completedAt: expect.any(Number), shouldShow: false });
  expect(await new OnboardingService(root, {}).status(false)).toEqual(completed);
  expect(await onboarding.complete(true)).toEqual(completed);
  expect(JSON.parse(await readFile(file(), "utf8"))).toEqual({ version: 1, completedAt: completed.completedAt, dismissedAt: null });
});

it("persists dismissal independently of completion", async () => {
  const onboarding = new OnboardingService(root, {});
  const dismissed = await onboarding.complete(true);
  expect(dismissed).toEqual({ ...fresh, dismissed: true, shouldShow: false });
  expect(await new OnboardingService(root, {}).status(true)).toEqual(dismissed);
  expect(JSON.parse(await readFile(file(), "utf8"))).toEqual({ version: 1, completedAt: null, dismissedAt: expect.any(Number) });
  expect(await onboarding.complete()).toMatchObject({ completed: true, dismissed: false });
});

it("remembers a returning user even after the last conversation is removed", async () => {
  const status = await new OnboardingService(root, {}).status(true);
  expect(status).toMatchObject({ shouldShow: false, completed: true });
  expect(await new OnboardingService(root, {}).status(false)).toEqual(status);
});

it.each(["CADREGA_DEMO", "CADREGA_CHECK_CORE"])("skips %s without modifying real onboarding state", async key => {
  const onboarding = new OnboardingService(root, { [key]: "1" });
  expect(await onboarding.status(false)).toEqual({ ...fresh, shouldShow: false });
  expect(await onboarding.status(true)).toEqual({ ...fresh, shouldShow: false });
  expect(await new OnboardingService(root, {}).status(false)).toEqual(fresh);
});

it("recognizes an explicit empty v1 state", async () => {
  await writeFile(file(), JSON.stringify({ version: 1, completedAt: null, dismissedAt: null }));
  const onboarding = new OnboardingService(root, {});
  expect(await onboarding.status(false)).toEqual(fresh);
  expect(await onboarding.status(true)).toMatchObject({ completed: true, shouldShow: false });
});
