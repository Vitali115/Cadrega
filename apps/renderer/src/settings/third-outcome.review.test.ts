import { expect, it } from "vitest";
import { computersFake } from "./computersFake";
import { computersStore } from "./computersStore";

/**
 * GPT-6.2 Astra's third reading of e2f53adc (review-tests/third-app.review.test.ts, T5), copied as
 * she wrote it, only the import paths moved here: leaving Settings while «the Computer trusts, the
 * save here failed» arrives must not lose it at the next opening.
 */
it("T5 returning to Settings recovers the pairing outcome that arrived while the page was closed", async () => {
  const fake = computersFake();
  const store = computersStore(fake);
  const stop = store.start();
  await store.load();
  await store.offer();
  stop();
  store.leave();
  fake.emit({ kind: "failed", id: "p1", reason: "half" } as never);
  const again = computersStore(fake),
    stopAgain = again.start();
  try {
    await again.load();
    expect(again.state.get().notice?.tone).toBe("warn");
  } finally {
    stopAgain();
  }
});
