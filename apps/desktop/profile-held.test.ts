import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

/**
 * `p1a-restart` (2026-11-21): a Computer's new helper started while the one before still held its
 * profile; Electron's lock refused it, and `app.quit()` went through the quit road's guards, which
 * kept it alive, connected and never ready, unseen. In helper mode a refused lock now ends the
 * process at once with its own code, which the shell's watch knows (helper.rs `PROFILE_HELD`) and
 * starts again; the standalone app keeps `app.quit()` (a second instance of an app).
 */
it("a helper whose profile lock is refused ends at once with the code the shell's watch knows", () => {
  const main = readFileSync("apps/desktop/main.ts", "utf8");
  const helper = readFileSync("apps/shell/src/helper.rs", "utf8");
  const ours = /const PROFILE_HELD = (\d+);/.exec(main)?.[1];
  const theirs = /const PROFILE_HELD: i32 = (\d+);/.exec(helper)?.[1];
  expect(ours).toBeDefined();
  expect(ours).toBe(theirs);
  const refused = main.slice(main.indexOf("if (!app.requestSingleInstanceLock()) {"), main.indexOf("} else {", main.indexOf("if (!app.requestSingleInstanceLock()) {")));
  expect(refused).toContain("if (shellSocket) app.exit(PROFILE_HELD);");
  expect(refused.replace("else app.quit();", "")).not.toContain("app.quit()");
  // The watch says it when it starts it again.
  expect(helper).toContain("Some(status) if status.code() == Some(PROFILE_HELD) =>");
});
