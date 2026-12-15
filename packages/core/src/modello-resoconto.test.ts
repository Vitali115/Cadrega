/**
 * GPT-6 Astra's second reading (17 November 2026), what the provider reports: R9, a control,
 * R10. Adapted only R10 (the conductor's 5): a fork takes the source chat's own model when
 * that is a real id; a provider's fallback stays that turn's.
 */
import { expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { TurnEmitter } from '../../providers/src/types';
import { ClaudeNormalizer } from '../../providers/src/claude-normalizer';
import { WorkspaceService } from '../../workspace/src/service';
import { chat, cleanup, idle, model, page, setup, STORAGE } from './orchestra.harness';

const fable = 'claude-fable-5-2', opus = 'claude-opus-5-5';
const catalog = async () => ({ models: [model('claude', fable), model('claude', opus)], errors: {} });
const answer = (n: ClaudeNormalizer, id: string, model: string, parent?: string) => n.accept({ type: 'assistant', uuid: id, session_id: 'root-session', parent_tool_use_id: parent ?? null, message: { id, model, content: [{ type: 'text', text: id }] } });

it('R9: a real root response on another model is still announced if the last response returns to the requested model', async () => {
  const { engine, root } = await setup(async c => {
    const out = new TurnEmitter(c), n = new ClaudeNormalizer(out);
    n.accept({ type: 'system', subtype: 'init', session_id: 'root-session', model: fable });
    answer(n, 'first', fable); answer(n, 'fallback', opus); answer(n, 'last', fable);
    out.seal('completed', () => true);
  }, {}, { catalog });
  const c = await chat(engine, root, 'claude');
  await engine.request({ method: 'conversation.configure', conversationId: c.id, provider: 'claude', model: fable });
  await engine.request({ method: 'run.start', conversationId: c.id, text: 'work' }); await idle(engine);
  expect(engine.conversations.get(c.id)?.model).toBe(fable);
  expect((await page(engine, c.id)).filter(i => i.title === 'Modello' && i.text?.includes(opus))).toHaveLength(1);
});

it('R-control: a subagent using another model does not announce a root fallback', async () => {
  const { engine, root } = await setup(async c => {
    const out = new TurnEmitter(c), n = new ClaudeNormalizer(out);
    n.accept({ type: 'system', subtype: 'init', session_id: 'root-session', model: fable });
    answer(n, 'child', opus, 'subagent-tool'); answer(n, 'parent', fable);
    out.seal('completed', () => true);
  }, {}, { catalog });
  const c = await chat(engine, root, 'claude');
  await engine.request({ method: 'conversation.configure', conversationId: c.id, provider: 'claude', model: fable });
  await engine.request({ method: 'run.start', conversationId: c.id, text: 'work' }); await idle(engine);
  expect((await page(engine, c.id)).filter(i => i.title === 'Modello')).toEqual([]);
});

// Adapted (5): the source holds a real id (Fable); its turn's fallback (Opus) is not inherited.
it('R10: a fork takes the source chat\'s own real model, not its turn\'s fallback', async () => {
  for (const method of ['forkPoint', 'forkHistory']) if (!STORAGE.includes(method)) STORAGE.push(method);
  let engine: any;
  const service = new WorkspaceService(diff => engine.workspaceUpdated(diff));
  cleanup.push(() => service.close());
  const root = await mkdtemp(join(tmpdir(), 'cadrega-model-report-'));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const second = await setup(async c => {
    const out = new TurnEmitter(c); out.session('root-session', opus);
    out.nativeTurn({ turnId: c.turnId }, { kind: 'claude-assistant', id: c.turnId });
    out.start('answer', 'assistant', 'Answer', 'done'); out.complete('answer');
  }, {}, { catalog, workspaceService: service, forks: { root: join(root, 'forks'), native: async () => 'fake-native-fork' } });
  engine = second.engine;
  const c = await chat(engine, second.root, 'claude');
  await engine.request({ method: 'conversation.configure', conversationId: c.id, provider: 'claude', model: fable });
  const turn = await engine.request({ method: 'run.start', conversationId: c.id, text: 'work' }) as any; await idle(engine);
  expect(second.db.turns(c.id).at(-1)?.effectiveModel).toBe(opus);
  expect(engine.conversations.get(c.id)?.model).toBe(fable);
  const fork = await engine.request({ method: 'fork.create', conversationId: c.id, turnId: turn.turnId, requestId: randomUUID(), mode: 'current' }) as any;
  expect(fork.conversation.model).toBe(fable);
});
