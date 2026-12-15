/**
 * GPT-6 Astra's second reading (17 November 2026), the engine: R5, R6, R7, R8, R12, copied as
 * written. Adapted only where the conductor's answer changed the contract, each marked:
 * R5 (1: another provider cannot be picked while a turn is admitted), R7 (2: `listed` is gone
 * with the local check), R12 (1: the refusal's sentence).
 */
import { expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ModelCatalog } from '@cadrega/contracts';
import { TurnEmitter, type ProviderContext } from '../../providers/src/types';
import { CodexSession } from '../../providers/src/codex-session';
import { codex } from '../../providers/src/codex';
import { account, accounts, chat, cleanup, idle, model, page, say, setup, until } from './orchestra.harness';

const fable = 'claude-fable-5-2', opus = 'claude-opus-5-5';
function gate() { let release!: () => void; const promise = new Promise<void>(r => { release = r; }); return { promise, release }; }
const profiles = [account('claude:a', 'A'), account('claude:b', 'B')];
const select = (id: string, profile: string, m = fable) => ({ method: 'conversation.configure', conversationId: id, provider: 'claude', providerInstanceId: profile, model: m, effort: '', fast: false });

it('R5: a provider chosen during admission must also select that provider adapter', async () => {
  const blocked = gate(); let wait = false, entered = false;
  const seen: { adapter: string; provider: string; model: string }[] = [];
  const { engine, root } = await setup(async c => say(c, 'a', 'done'), {}, {
    catalog: async () => ({ models: [model('codex', 'gpt-6-sol'), model('claude', opus)], errors: {} }),
    historySettings: { get: async () => { if (wait) { wait = false; entered = true; await blocked.promise; } return {}; }, save: async () => {} },
  });
  // Distinct fake adapters are necessary to detect a provider/context mismatch.
  for (const provider of ['codex', 'claude']) (engine as any).adapters[provider] = async (c: ProviderContext) => { seen.push({ adapter: provider, provider: c.provider, model: c.model }); say(c, 'a', 'done'); };
  const c = await chat(engine, root);
  await engine.request({ method: 'conversation.configure', conversationId: c.id, provider: 'codex', model: 'gpt-6-sol' });
  wait = true;
  const started = engine.request({ method: 'run.start', conversationId: c.id, text: 'work' });
  await until(() => entered, 'admission awaits history settings');
  // Adapted (1): the chat is not at rest while its turn is admitted, so another provider is
  // refused; the turn runs on one selection, its adapter and its context alike.
  await expect(engine.request({ method: 'conversation.configure', conversationId: c.id, provider: 'claude', model: opus })).rejects.toThrow('Questa chat sta lavorando su Codex: fermala o aspetta che finisca per cambiare account.');
  blocked.release(); await started; await idle(engine);
  expect(seen).toEqual([{ adapter: 'codex', provider: 'codex', model: 'gpt-6-sol' }]);
});

it('R6: configure must recheck live work after its catalog await, even if the turn already ended', async () => {
  const providerGate = gate(), catalogGate = gate(); let waitCatalog = false, catalogEntered = false, started = false;
  const runtime = { key: '', liveTasks: () => 1, close: vi.fn(async () => {}), stopTask: async () => {} };
  const { engine, root } = await setup(async c => {
    started = true; await providerGate.promise;
    const out = new TurnEmitter(c);
    out.start('spawn', 'tool', 'Worker', '', { itemId: 'spawn' }, { activity: { kind: 'agent', agentStatus: 'running', taskId: 'task', background: true } });
    out.seal('completed', () => true); c.keepRuntime?.(runtime);
  }, {}, { ...accounts(profiles), catalog: async () => {
    if (waitCatalog) { waitCatalog = false; catalogEntered = true; await catalogGate.promise; }
    return { models: profiles.map(p => model('claude', fable, p.id)), accounts: profiles, errors: {} };
  } });
  const c = await chat(engine, root, 'claude');
  await engine.request(select(c.id, 'claude:a'));
  await engine.request({ method: 'run.start', conversationId: c.id, text: 'work' });
  await until(() => started);
  waitCatalog = true;
  const choosing = engine.request(select(c.id, 'claude:b'));
  const result = choosing.then(() => 'accepted', () => 'refused');
  await until(() => catalogEntered);
  providerGate.release(); await idle(engine);
  catalogGate.release();
  expect(await result).toBe('refused');
  expect(engine.conversations.get(c.id)?.providerInstanceId).toBe('claude:a');
  expect(runtime.close).not.toHaveBeenCalled();
});

it('R7: a failed catalog refresh must not apply a previous complete list as a current refusal', async () => {
  // Adapted (2): there is no `listed` any more; the old complete list is the picker's.
  let current: ModelCatalog = <ModelCatalog>{ models: [model('codex', 'gpt-6-sol')], errors: {} };
  const seen: string[] = [];
  const { engine, root } = await setup(async c => { seen.push(c.model); say(c, 'a', 'supported'); }, {}, { catalog: async () => current });
  const c = await chat(engine, root);
  await engine.request({ method: 'conversation.configure', conversationId: c.id, provider: 'codex', model: 'gpt-6-sol' });
  current = { models: [], errors: { codex: 'temporary catalog failure' } };
  await engine.request({ method: 'conversation.configure', conversationId: c.id, provider: 'codex', model: 'gpt-6-astra' });
  await engine.request({ method: 'run.start', conversationId: c.id, text: 'work' }); await idle(engine);
  expect((await page(engine, c.id)).filter(i => i.status === 'failed')).toEqual([]);
  expect(seen).toEqual(['gpt-6-astra']);
});

it('R8: changing a live Codex session successfully must not announce a fallback to its startup model', async () => {
  let sink: (m: any) => void = () => {}, live = 1;
  const requests: string[] = [];
  // No constructor/process: the real Codex adapter over a fake live app-server connection.
  const runtime = Object.assign(Object.create(CodexSession.prototype), {
    key: '', closed: false, threadId: 'root-thread', model: 'gpt-6-sol', approvalTasks: new Set(), limits: new Map(),
    liveTasks: () => live, pendingActivity: () => false, detach() {}, abortRequests() {},
    close: vi.fn(async () => {}), attach: (fn: (m: any) => void) => { sink = fn; },
    request: async (method: string, params: any) => {
      if (method !== 'turn/start') throw new Error('unexpected fake RPC: ' + method);
      requests.push(params.model); live = 0;
      queueMicrotask(() => sink({ method: 'turn/completed', params: { threadId: 'root-thread', turn: { id: 'native-turn', status: 'completed' } } }));
      return { turn: { id: 'native-turn' } };
    },
  });
  let turns = 0;
  const { engine, root } = await setup(async c => {
    if (++turns > 1) return codex(c);
    const out = new TurnEmitter(c); out.session('root-thread', 'gpt-6-sol');
    out.start('spawn', 'tool', 'Worker', '', { itemId: 'spawn' }, { activity: { kind: 'agent', agentStatus: 'running', taskId: 'task', background: true } });
    out.seal('completed', () => true); c.keepRuntime?.(runtime);
  }, {}, { catalog: async () => ({ models: [model('codex', 'gpt-6-sol'), model('codex', 'gpt-6-astra')], errors: {} }) });
  const c = await chat(engine, root);
  await engine.request({ method: 'conversation.configure', conversationId: c.id, provider: 'codex', model: 'gpt-6-sol' });
  await engine.request({ method: 'run.start', conversationId: c.id, text: 'spawn' }); await idle(engine);
  await engine.request({ method: 'conversation.configure', conversationId: c.id, provider: 'codex', model: 'gpt-6-astra' });
  await engine.request({ method: 'run.start', conversationId: c.id, text: 'continue' }); await idle(engine);
  expect(requests).toEqual(['gpt-6-astra']);
  expect((await page(engine, c.id)).filter(i => i.title === 'Modello' && i.text?.includes('invece di'))).toEqual([]);
});

it('R12: the Bot details model picker must not bypass the account guard with live background work', async () => {
  const botsRoot = await mkdtemp(join(tmpdir(), 'cadrega-model-bots-'));
  cleanup.push(() => rm(botsRoot, { recursive: true, force: true }));
  const runtime = { key: '', liveTasks: () => 1, close: vi.fn(async () => {}), stopTask: async () => {} };
  const { engine } = await setup(async c => {
    const out = new TurnEmitter(c);
    out.start('spawn', 'tool', 'Worker', '', { itemId: 'spawn' }, { activity: { kind: 'agent', agentStatus: 'running', taskId: 'task', background: true } });
    out.seal('completed', () => true); c.keepRuntime?.(runtime);
  }, {}, { botsRoot, ...accounts(profiles), catalog: async () => ({ models: profiles.map(p => model('claude', fable, p.id)), accounts: profiles, errors: {} }) });
  const c = await engine.request({ method: 'bot.create', profile: { name: 'Test Bot' }, selection: { provider: 'claude', providerInstanceId: 'claude:a', model: fable } }) as any;
  await engine.request({ method: 'run.start', conversationId: c.id, text: 'work' }); await idle(engine);
  // Adapted (1): the sentence is «Questa chat sta lavorando su ‹account›…».
  await expect(engine.request(select(c.id, 'claude:b'))).rejects.toThrow(/sta lavorando su A/);
  const outcome = await engine.request({ method: 'bot.update', conversationId: c.id, patch: {}, selection: { provider: 'claude', providerInstanceId: 'claude:b', model: fable } }).then(() => 'accepted', () => 'refused');
  expect(outcome).toBe('refused');
  expect(engine.conversations.get(c.id)?.providerInstanceId).toBe('claude:a');
  expect(runtime.close).not.toHaveBeenCalled();
});
