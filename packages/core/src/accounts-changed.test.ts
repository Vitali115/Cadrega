import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { AntigravityAccounts } from "../../providers/src/antigravity-accounts";
import { followAccounts } from "./accounts-changed";

it("every account service's change makes the catalog anew, then tells every window", () => {
  const said: string[] = [];
  const services = [{} as { onChange?: () => void }, {}, {}];
  followAccounts({ invalidate: () => said.push("invalidate") }, () => said.push("tell"), services);
  for (const s of services) s.onChange!();
  expect(said).toEqual(["invalidate", "tell", "invalidate", "tell", "invalidate", "tell"]);
});

// Sol's review of 6d1db0b3 (review-tests/tint-review.test.ts, «an Antigravity account change must
// issue the same bare accounts notice»): server.ts's own hook, run in node:vm with counters, no
// service or CLI started. Adapted: the hook is the `followAccounts(…)` call (it was one line per
// service), run with the real `followAccounts`; every service is pressed, Antigravity's first.
it("an Antigravity account change must issue the same bare accounts notice", () => {
  const source = readFileSync(new URL("./server.ts", import.meta.url), "utf8");
  const hook = source.match(/followAccounts\(catalog, [^\n]+/)![0];
  // No service is wired anywhere else, to do one without the other.
  expect(source.match(/(antigravityService|antigravityAccounts|accounts|claudeAccounts)\.onChange\s*=/g)).toBeNull();
  let notices = 0,
    invalidated = 0;
  // The Gemini accounts' registry relays every account's service, the first (the server's own) included.
  const antigravityService: { onChange?: () => void; loginEnded?: unknown } = {},
    antigravityAccounts = new AntigravityAccounts({ root: "/nonexistent-gemini-root", first: antigravityService as never, service: () => ({}) as never }),
    accounts: { onChange?: () => void } = {},
    claudeAccounts: { onChange?: () => void } = {};
  runInNewContext(hook, { followAccounts, antigravityAccounts, accounts, claudeAccounts, catalog: { invalidate: () => invalidated++ }, accountsChanged: () => notices++ });
  antigravityService.onChange!();
  expect(invalidated).toBe(1);
  expect(notices).toBe(1);
  accounts.onChange!();
  claudeAccounts.onChange!();
  expect([invalidated, notices]).toEqual([3, 3]);
});
