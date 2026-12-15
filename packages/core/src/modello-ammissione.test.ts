/**
 * GPT-6 Astra's third reading of fd9b97a2 (17 November 2026), copied as written: only the
 * import paths changed for this folder.
 */
import { expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { shownStopTarget, voiceSettingsSchema } from '@cadrega/contracts';
import { TurnEmitter, type ProviderContext } from '../../providers/src/types';
import { account, accounts, chat, cleanup, idle, model, page, say, setup, until } from './orchestra.harness';

const fable = 'claude-fable-5-2', opus = 'claude-opus-5-5';
const profiles = [account('claude:a', 'A'), account('claude:b', 'B')];
const catalog = async () => ({ errors: {}, accounts: profiles, models: profiles.flatMap(p => [model('claude', fable, p.id), model('claude', opus, p.id)]) });
const pick = (id: string, profile = 'claude:a', m = fable, effort = 'low') => ({ method: 'conversation.configure', conversationId: id, provider: 'claude', providerInstanceId: profile, model: m, effort });
function gate() { let release!: () => void; const promise = new Promise<void>(r => { release = r; }); return { promise, release }; }

it('T1: unknown model-switch state must not become an acknowledged selection that suppresses effort retries and warnings', async () => {
  const actual = { model: fable, effort: 'low' };
  const runtime = { key: '', liveTasks: () => 1, close: vi.fn(async () => {}), stopTask: async () => {}, setModel: vi.fn(async () => undefined) };
  const seen: { turnId: string; actual: object; requested: object }[] = [];
  const { engine, root } = await setup(async c => {
    seen.push({ turnId: c.turnId, actual: { ...actual }, requested: { model: c.model, effort: c.effort } });
    const out = new TurnEmitter(c); out.session('root', actual.model);
    out.start('spawn', 'tool', 'Worker', '', { itemId: 'spawn' }, { activity: { kind: 'agent', agentStatus: 'running', taskId: 'task', background: true } });
    out.seal('completed', () => true); c.keepRuntime?.(runtime);
  }, {}, { ...accounts(profiles), catalog });
  const c = await chat(engine, root, 'claude');
  await engine.request(pick(c.id));
  await engine.request({ method: 'run.start', conversationId: c.id, text: 'spawn' }); await idle(engine);
  await engine.request(pick(c.id, 'claude:a', opus, 'high'));
  await engine.request({ method: 'run.start', conversationId: c.id, text: 'timed out switch' }); await idle(engine);
  // The model acknowledgement lands late; effort was never applied, exactly like real ClaudeSession R4.
  actual.model = opus;
  await engine.request({ method: 'run.start', conversationId: c.id, text: 'after late acknowledgement' }); await idle(engine);
  expect(seen.at(-1)?.actual).toEqual({ model: opus, effort: 'low' });
  expect(engine.conversations.get(c.id)).toMatchObject({ model: opus, effort: 'high' });
  const notice = (await page(engine, c.id)).filter(i => i.turnId === seen.at(-1)!.turnId && i.title === 'Modello').map(i => i.text).join(' ');
  // A successful retry or an explicit effort/unknown-state warning is required; neither happens.
  expect(runtime.setModel.mock.calls.length > 1 || /sforzo|non noto|non confermat|sconosciut/i.test(notice)).toBe(true);
});

it('T2 (wire 4): a Stop during a direct admission names nothing; the account stays held until the turn it admits is there', async () => {
  // Before wire 4 a Stop of the chat cancelled the admission and released the account. Wire 4:
  // an admission without an Outbox row is never stopped by resemblance (the stage 3 design,
  // «Contratto 4», run.cancel); the Stop is armed when an identified run appears.
  const wait = gate(); let block = false, entered = false;
  const seen: string[] = [];
  const { engine, root } = await setup(async c => { seen.push(c.text); say(c, 'a', 'done'); }, {}, {
    ...accounts(profiles), catalog,
    historySettings: { get: async () => { if (block) { block = false; entered = true; await wait.promise; } return {}; }, save: async () => {} },
  });
  const c = await chat(engine, root, 'claude'); await engine.request(pick(c.id));
  block = true;
  const starting = engine.request({ method: 'run.start', conversationId: c.id, text: 'cancel me' });
  const outcome = starting.then(() => 'started', () => 'cancelled');
  await until(() => entered);
  expect(shownStopTarget(engine.conversations.get(c.id)!)).toBeUndefined();
  const change = await engine.request(pick(c.id, 'claude:b')).then(() => 'accepted', () => 'refused');
  wait.release();
  expect(await outcome).toBe('started');
  await idle(engine);
  // The account could not change under the admitted turn; the message went once.
  expect(change).toBe('refused');
  expect(seen).toEqual(['cancel me']);
});

it('T3: a competing first send cannot rewrite an already admitted chat to another provider', async () => {
  const wait = gate(); let hold = false, entered = false;
  const seen: ProviderContext[] = [];
  const { engine, root } = await setup(async c => { seen.push(c); say(c, 'a', 'done'); }, {}, {
    catalog: async () => ({ errors: {}, models: [model('codex', 'gpt-6-sol'), model('claude', fable)] }),
    historySettings: { get: async () => { if (hold) { hold = false; entered = true; await wait.promise; } return {}; }, save: async () => {} },
  });
  const c = await chat(engine, root);
  hold = true;
  // No selection: a new chat on the provider default, held before its journal is opened.
  const first = engine.request({ method: 'run.start', conversationId: c.id, text: 'first' }).then(() => 'started', () => 'refused');
  await until(() => entered);
  const second = engine.request({ method: 'run.start', conversationId: c.id, text: 'second', selection: { provider: 'claude', model: fable } }).then(() => 'started', () => 'refused');
  await second; await idle(engine); wait.release(); await first; await idle(engine);
  expect(seen.filter(x => x.text === 'first').map(x => x.provider)).toEqual(['codex']);
});

it.each(['empty', 'attachments', 'voice'])('T-control: rejected %s admission releases the account lock', async kind => {
  const { engine, root } = await setup(async c => say(c, 'a', 'done'), {}, {
    ...accounts(profiles), catalog, attachments: async () => { throw new Error('fake missing attachment'); },
  });
  const c = await chat(engine, root, 'claude'); await engine.request(pick(c.id));
  const command = kind === 'voice' ? { method: 'voice.start', conversationId: c.id, sdp: 'v=0' } : { method: 'run.start', conversationId: c.id, text: kind === 'empty' ? '' : 'work', attachments: kind === 'attachments' ? ['missing'] : [] };
  await expect(engine.request(command)).rejects.toThrow();
  await engine.request(pick(c.id, 'claude:b'));
  expect(engine.conversations.get(c.id)?.providerInstanceId).toBe('claude:b');
  expect((engine as any).admitting.size).toBe(0);
});

it('T5: a newly created voice chat must be protected throughout admission even when voice.start had no conversationId', async () => {
  const chatsRoot = await mkdtemp(join(tmpdir(), 'cadrega-model-voice-'));
  cleanup.push(() => rm(chatsRoot, { recursive: true, force: true }));
  const wait = gate(); let entered = false;
  const seen: string[] = [];
  const { engine } = await setup(async c => {
    seen.push(c.provider); c.voiceEvent?.({ type: 'sdp', sdp: 'v=0' }); say(c, 'a', 'done');
  }, {}, { chatsRoot, catalog: async () => ({ models: [model('codex', 'gpt-6-sol'), model('claude', opus)], errors: {} }),
    voiceSettings: { get: async () => { entered = true; await wait.promise; return voiceSettingsSchema.parse({}); }, save: async () => {} },
  });
  const started = engine.request({ method: 'voice.start', selection: { provider: 'codex', model: 'gpt-6-sol' }, sdp: 'v=0' });
  const outcome = started.then(() => 'started', () => 'failed');
  await until(() => entered);
  const c = [...engine.conversations.values()].find(x => x.projectless)!;
  const change = await engine.request({ method: 'conversation.configure', conversationId: c.id, provider: 'claude', model: opus }).then(() => 'accepted', () => 'refused');
  wait.release(); await outcome; await idle(engine);
  expect.soft(change).toBe('refused');
  expect(seen).toEqual(['codex']);
});
