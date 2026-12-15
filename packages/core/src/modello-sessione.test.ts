/**
 * GPT-6 Astra's third reading of fd9b97a2 (17 November 2026), copied as written: only the
 * import paths changed for this folder.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { ClaudeSession } from '../../providers/src/claude-session';
afterEach(() => vi.useRealTimers());
it('T4: a late explicit refusal must not make every future live model choice a silent no-op', async () => {
  vi.useFakeTimers(); let refuse!: (e: Error) => void;
  const q = { setModel: vi.fn().mockImplementationOnce(() => new Promise<void>((_, reject) => { refuse = reject; })).mockResolvedValue(undefined), applyFlagSettings: vi.fn(async () => {}) };
  const live = Object.assign(Object.create(ClaudeSession.prototype), { closed: false, options: { model: 'claude-fable-5-2', effort: 'low' }, q }) as ClaudeSession;
  const first = live.setModel({ model: 'claude-opus-5-5', effort: 'low' });
  await vi.advanceTimersByTimeAsync(15_001); expect(await first).toBeUndefined();
  refuse(new Error('model rejected')); await Promise.resolve(); await Promise.resolve();
  const second = await live.setModel({ model: 'claude-fable-5-2', effort: 'high' });
  expect(second).toEqual({ model: 'claude-fable-5-2', effort: 'high' });
  expect(q.applyFlagSettings).toHaveBeenCalledWith({ effortLevel: 'high' });
});
