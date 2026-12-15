/**
 * GPT-6 Astra's second reading (17 November 2026), Claude's live `setModel`: R3, R4. Adapted
 * to the conductor's 4, which changed its contract from true/false to what the session is on
 * after the attempt, or undefined when not known: R3 expects the model taken and the effort
 * refused, said as they are; R4 expects «not known» after a timeout, and the late answer to
 * be told by the next attempt.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { ClaudeSession } from '../../providers/src/claude-session';

afterEach(() => vi.useRealTimers());
// No constructor/query/process: exercise the real setModel method over a fake SDK query.
function session(q: object) {
  return Object.assign(Object.create(ClaudeSession.prototype), { closed: false, options: { model: 'claude-fable-5-2', effort: 'low', fastTier: undefined }, q }) as ClaudeSession;
}

it('R3: a refused effort change must not report false while leaving the live query on the new model', async () => {
  let actual = 'claude-fable-5-2';
  const q = { setModel: vi.fn(async (m: string) => { actual = m; }), applyFlagSettings: vi.fn(async () => { throw new Error('effort refused'); }) };
  const live = session(q);
  // Adapted (4): no false while the query moved: the model taken, the effort refused, said.
  expect(await live.setModel({ model: 'claude-opus-5-5', effort: 'high' })).toEqual({ model: 'claude-opus-5-5', effort: 'low' });
  expect(actual).toBe('claude-opus-5-5');
});

it('R4: a timed-out setModel must not silently change the live query after false was returned', async () => {
  vi.useFakeTimers();
  let actual = 'claude-fable-5-2', complete!: () => void;
  const q = { setModel: vi.fn((m: string) => new Promise<void>(resolve => { complete = () => { actual = m; resolve(); }; })), applyFlagSettings: vi.fn(async () => {}) };
  const live = session(q);
  const result = live.setModel({ model: 'claude-opus-5-5', effort: 'low' });
  await vi.advanceTimersByTimeAsync(15_001);
  // Adapted (4): unanswered is «not known», never a presumed false.
  expect(await result).toBeUndefined();
  complete();
  await Promise.resolve();
  await Promise.resolve();
  // The late acknowledgement is told: the next attempt knows the query is on Opus.
  expect(actual).toBe('claude-opus-5-5');
  expect(await live.setModel({ model: 'claude-opus-5-5', effort: 'low' })).toEqual({ model: 'claude-opus-5-5', effort: 'low' });
  expect(q.setModel).toHaveBeenCalledTimes(1);
});
