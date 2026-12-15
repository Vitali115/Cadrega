/**
 * GPT-6 Astra's check of fd5aaf02 (17 November 2026): V1, V2, V3, copied as written; only the
 * import paths changed for this folder.
 */
import { expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { shownStopTarget, voiceSettingsSchema } from '@cadrega/contracts';
import { type ProviderContext } from '../../providers/src/types';
import { account, accounts, chat, cleanup, idle, model, page, say, setup, until } from './orchestra.harness';

const fable = 'claude-fable-5-2', opus = 'claude-opus-5-5';
const profiles = [account('claude:a', 'A'), account('claude:b', 'B')];
const catalogValue = { errors: {}, accounts: profiles, models: profiles.flatMap(p => [model('claude', fable, p.id), model('claude', opus, p.id)]) };
const pickA = { provider: 'claude', providerInstanceId: 'claude:a', model: fable, effort: 'low' };
const pickB = { provider: 'claude', providerInstanceId: 'claude:b', model: opus, effort: 'high' };
function gate() { let release!: () => void; const promise = new Promise<void>(r => { release = r; }); return { promise, release }; }

it.each(['before selection', 'after selection'] as const)('V1 (wire 4): a Stop during a new chat\'s first admission %s names nothing: the message goes through once, its choice whole', async phase => {
  // Before wire 4 a Stop of the chat cancelled whatever was being admitted. Wire 4: an admission
  // without an Outbox row is never stopped by resemblance; the Stop is armed when an identified
  // run appears (the stage 3 design, «Contratto 4», run.cancel).
  const wait = gate(); let entered = false, block = false;
  const seen: ProviderContext[] = [];
  const pause = async () => { if (block) { block = false; entered = true; await wait.promise; } };
  const { engine, root } = await setup(async c => { seen.push(c); say(c, 'a', 'done'); }, {}, {
    ...accounts(profiles),
    catalog: async () => { if (phase === 'before selection') await pause(); return catalogValue; },
    historySettings: { get: async () => { if (phase === 'after selection') await pause(); return {}; }, save: async () => {} },
  });
  const c = await chat(engine, root);
  block = true;
  const starting = engine.request({ method: 'run.start', conversationId: c.id, text: 'CANCEL_THIS_DRAFT', selection: pickA })
    .then(value => ({ value, error: '' }), error => ({ value: undefined, error: String(error) }));
  await until(() => entered);
  // Nothing identified yet: no Stop is armed; one naming another admission stops nothing.
  expect(shownStopTarget(engine.conversations.get(c.id)!)).toBeUndefined();
  expect(await engine.request({ method: 'run.cancel', conversationId: c.id, target: { kind: 'admission', queueId: randomUUID(), sendingRevision: 2 } })).toEqual({ cancelled: false, stop: 'gone' });
  wait.release();
  const result = await starting; await idle(engine);
  expect(result.error).toBe('');
  expect(seen).toHaveLength(1);
  expect(seen[0]).toMatchObject({ provider: pickA.provider, model: pickA.model, effort: pickA.effort, text: 'CANCEL_THIS_DRAFT', claudeLaunch: { instanceId: pickA.providerInstanceId } });
  expect((engine as any).admitting.size).toBe(0);
});

it('V2: simultaneous voice.start calls must not both establish a voice chat', async () => {
  const chatsRoot = await mkdtemp(join(tmpdir(), 'cadrega-model-double-voice-'));
  cleanup.push(() => rm(chatsRoot, { recursive: true, force: true }));
  const preferences = gate(), provider = gate(); let reads = 0;
  const seen: string[] = [];
  const { engine } = await setup(async c => {
    seen.push(c.conversationId);
    c.voiceEvent?.({ type: 'sdp', sdp: 'v=0 fake answer' });
    await provider.promise;
    say(c, 'a', 'done');
  }, {}, {
    chatsRoot,
    catalog: async () => ({ errors: {}, models: [model('codex', 'gpt-6-sol')] }),
    voiceSettings: { get: async () => { reads++; await preferences.promise; return voiceSettingsSchema.parse({}); }, save: async () => {} },
  });
  const command = { method: 'voice.start', selection: { provider: 'codex', model: 'gpt-6-sol' }, sdp: 'v=0 fake offer' };
  const settled: { ok: boolean }[] = [];
  const outcomes = [engine.request(command), engine.request(command)]
    .map(p => p.then(value => ({ ok: true, value }), error => ({ ok: false, error: String(error) }))
      .then(result => { settled.push(result); return result; }));
  let both: Awaited<typeof outcomes[number]>[] = [], active = 0;
  try {
    await until(() => reads === 2 || (reads === 1 && settled.some(x => !x.ok)));
    preferences.release();
    both = await Promise.all(outcomes);
    active = [...engine.conversations.values()].filter(c => c.voice === 'active').length;
  } finally {
    preferences.release(); provider.release(); await Promise.all(outcomes); await idle(engine);
  }
  expect.soft(both.filter(x => x.ok)).toHaveLength(1);
  expect.soft(active).toBe(1);
  expect(seen).toHaveLength(1);
});

it('V3: an admission exception on a new chat releases the lock and does not open a phantom turn', async () => {
  const seen: ProviderContext[] = []; let fail = false;
  const { engine, root } = await setup(async c => { seen.push(c); say(c, 'a', 'done'); }, {}, {
    ...accounts(profiles), catalog: async () => catalogValue,
    historySettings: { get: async () => { if (fail) throw new Error('fake unreadable history settings'); return {}; }, save: async () => {} },
  });
  const c = await chat(engine, root); fail = true;
  await expect(engine.request({ method: 'run.start', conversationId: c.id, text: 'NOT_SENT', selection: pickA })).rejects.toThrow('fake unreadable history settings');
  expect((engine as any).admitting.size).toBe(0);
  expect(engine.runs.size).toBe(0);
  expect(await page(engine, c.id)).toEqual([]);
  expect(seen).toEqual([]);
  await engine.request({ method: 'conversation.configure', conversationId: c.id, ...pickB });
  fail = false;
  await engine.request({ method: 'run.start', conversationId: c.id, text: 'RETRY' }); await idle(engine);
  expect(seen).toHaveLength(1);
  expect(seen[0]).toMatchObject({ provider: pickB.provider, model: pickB.model, effort: pickB.effort, claudeLaunch: { instanceId: pickB.providerInstanceId } });
});
