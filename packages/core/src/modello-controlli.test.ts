/**
 * GPT-6 Astra's positive controls on `a2e19a1a` (17 November 2026): what must keep working.
 * Adapted (D) in C1 only: the explicit choice is `conversation.configure`, not a message
 * with `chosen: true`.
 */
import { expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { ProviderContext } from '../../providers/src/types';
import { account, accounts, chat, children, idle, model, page, say, setup } from './orchestra.harness';

it('C1: queued old selection cannot change model, effort or account; chosen can', async () => {
  const profiles = [account('claude:a', 'A'), account('claude:b', 'B')];
  const seen: ProviderContext[] = [];
  const { engine, root } = await setup(async c => { seen.push(c); say(c, 'a', 'done'); }, {}, {
    ...accounts(profiles), catalog: async () => ({ errors: {}, accounts: profiles, models: profiles.flatMap(p => [model('claude', 'fable', p.id), model('claude', 'opus', p.id)]) }),
  });
  const c = await chat(engine, root, 'claude');
  const old = { provider: 'claude', providerInstanceId: 'claude:a', model: 'fable', effort: 'low' };
  const newer = { ...old, providerInstanceId: 'claude:b', model: 'opus', effort: 'high' };
  await engine.request({ method: 'conversation.configure', conversationId: c.id, ...old });
  await engine.request({ method: 'run.start', conversationId: c.id, text: 'first' }); await idle(engine);
  const queued = await engine.request({ method: 'queue.add', id: randomUUID(), conversationId: c.id, text: 'queued before choice', selection: old }) as { id: string; revision: number };
  await engine.request({ method: 'conversation.configure', conversationId: c.id, ...newer });
  await engine.request({ method: 'queue.send', conversationId: c.id, id: queued.id, revision: queued.revision, mode: 'next_turn' }); await idle(engine);
  expect(seen.at(-1)).toMatchObject({ model: 'opus', effort: 'high', claudeLaunch: { instanceId: 'claude:b' } });
  // Adapted (D): the person's explicit choice is its own command, then the message.
  await engine.request({ method: 'conversation.configure', conversationId: c.id, ...old });
  await engine.request({ method: 'run.start', conversationId: c.id, text: 'explicit choice' }); await idle(engine);
  expect(seen.at(-1)).toMatchObject({ model: 'fable', effort: 'low', claudeLaunch: { instanceId: 'claude:a' } });
  expect((await page(engine, c.id)).filter(i => i.title === 'Modello')).toHaveLength(2);
});

it('C2: Orchestra send without model keeps the child choice, explicit model and effort change it', async () => {
  const seen: ProviderContext[] = [];
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === 'delegate') await o.call(c.conversationId, 'orchestra_start', { key: 'worker', title: 'Worker', prompt: 'work', model: 'fable', effort: 'high' });
    if (c.text.includes('REVIEW_CHANGE_TARGET')) await o.call(c.conversationId, 'orchestra_send', { to: 'worker', text: 'next', model: 'opus', effort: 'low' });
    if (c.text.includes('REVIEW_KEEP_TARGET')) await o.call(c.conversationId, 'orchestra_send', { to: 'worker', text: 'again' });
    say(c, 'a', 'done');
  }, {}, { catalog: async () => ({ errors: {}, models: [model('claude', 'fable'), model('claude', 'opus')] }) });
  const parent = await chat(engine, root, 'claude');
  await engine.request({ method: 'run.start', conversationId: parent.id, text: 'delegate', selection: { provider: 'claude', model: 'fable', effort: 'high' } }); await idle(engine);
  const child = children(engine, parent.id)[0]!;
  await engine.request({ method: 'run.start', conversationId: parent.id, text: 'REVIEW_CHANGE_TARGET' }); await idle(engine);
  await engine.request({ method: 'run.start', conversationId: parent.id, text: 'REVIEW_KEEP_TARGET' }); await idle(engine);
  expect((await page(engine, parent.id)).filter(i => i.status === 'failed')).toEqual([]);
  expect(seen.filter(c => c.conversationId === child.id).map(c => [c.model, c.effort])).toEqual([['fable', 'high'], ['opus', 'low'], ['opus', 'low']]);
});
