/**
 * GPT-6 Astra's review of `a2e19a1a` (17 November 2026), M7–M10, copied as it was written:
 * the entries that set a chat's model besides the composer (a Bot, the importer, a fork,
 * the voice). No assertion adapted; typing only, for the repo's typecheck (the fixtures'
 * import, the harness rows).
 */
import { expect, it } from 'vitest';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { voiceSettingsSchema, type Conversation, type ForkOperation, type ModelCatalog } from '@cadrega/contracts';
import { TurnEmitter, type ProviderContext } from '../../providers/src/types';
import { WorkspaceService } from '../../workspace/src/service';
import { chat, cleanup, idle, model, say, setup, STORAGE } from './orchestra.harness';
// Existing synthetic fixtures only: never an owner's home.
// @ts-expect-error a plain ES module shared with scripts/smoke-import.mjs (typing only, as import.test.ts)
import { IDS, syntheticHome } from '../../../scripts/import-fixtures.mjs';

const fable = 'claude-fable-5-2', opus = 'claude-opus-5-5';
// Typing only: rows built from the harness's `model`, which leaves `effort` and `fast` out.
const catalog = (): ModelCatalog => ({ models: <ModelCatalog['models']>[
  { ...model('claude', 'default', undefined, ['high'], true), resolvedModel: fable, label: 'Fable 5.2' },
  { ...model('claude', 'opus', undefined, ['high']), resolvedModel: opus, label: 'Opus 5.5' },
], errors: {} });
async function temporary() {
  const dir = await mkdtemp(join(tmpdir(), 'cadrega-model-path-'));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
async function send(engine: any, id: string, selection?: unknown) {
  const result = await engine.request({ method: 'run.start', conversationId: id, text: 'continue', ...(selection ? { selection } : {}) });
  await idle(engine);
  return result;
}

it('M7: a Bot model choice must store the resolved id, before the default changes', async () => {
  const botsRoot = await temporary();
  let current = catalog();
  const seen: string[] = [];
  const { engine } = await setup(async c => { seen.push(c.model); say(c, 'a', 'done'); }, {}, { botsRoot, catalog: async () => current });
  const c = await engine.request({ method: 'bot.create', profile: { name: 'Bot' }, selection: { provider: 'claude', model: 'default', effort: 'high' } }) as Conversation;
  current = { errors: {}, models: <ModelCatalog['models']>[{ ...model('claude', 'default', undefined, ['high'], true), resolvedModel: opus }, { ...model('claude', 'fable'), resolvedModel: fable }] };
  await send(engine, c.id);
  expect(seen).toEqual([fable]);
  expect(engine.conversations.get(c.id)?.model).toBe(fable);
});

it('M8: a just-imported Codex chat keeps the model, effort and provider of its real turns', async () => {
  if (!STORAGE.includes('usageAttribution')) STORAGE.push('usageAttribution');
  const root = await temporary(), home = join(root, 'synthetic-codex-home'), project = join(root, 'project');
  await mkdir(project);
  syntheticHome(home, { project, gone: join(root, 'gone') });
  const seen: ProviderContext[] = [];
  const { engine, db } = await setup(async c => { seen.push(c); say(c, 'a', 'done'); }, {}, {
    imports: { root: join(root, 'imports'), homes: () => [{ path: home, label: 'Synthetic', instanceId: 'codex:default' }] },
    catalog: async () => ({ models: [model('codex', 'gpt-5.5'), model('claude', opus)], errors: {} }),
  });
  const imported = await engine.request({ method: 'import.thread', ref: `codex://threads/${IDS.plain}` }) as { conversationId: string };
  const turns = db.turns(imported.conversationId);
  expect(turns.at(-1)?.selection).toMatchObject({ provider: 'codex', model: 'gpt-5.5', effort: 'high' });
  await send(engine, imported.conversationId, { provider: 'claude', model: opus, effort: 'low' });
  expect(seen.at(-1)).toMatchObject({ provider: 'codex', model: 'gpt-5.5', effort: 'high' });
});

it('M9: a fork at a legacy default turn keeps its effective model immediately, without a restart', async () => {
  const root = await temporary();
  // Extend the existing harness storage surface for the real fork path.
  for (const method of ['forkPoint', 'forkHistory']) if (!STORAGE.includes(method)) STORAGE.push(method);
  let current: ModelCatalog = { models: [], errors: {} };
  const seen: ProviderContext[] = [];
  let engine: any;
  const service = new WorkspaceService(diff => engine.workspaceUpdated(diff));
  cleanup.push(() => service.close());
  const t = await setup(async c => {
    seen.push(c);
    const out = new TurnEmitter(c);
    out.session(c.session?.nativeId ?? 'parent', fable);
    out.nativeTurn({ turnId: c.turnId }, { kind: 'claude-assistant', id: c.turnId });
    say(c, 'a', 'done');
  }, {}, { workspaceService: service, forks: { root: join(root, 'forks'), native: async () => 'fake-native-fork' }, catalog: async () => current });
  engine = t.engine;
  const c = await chat(engine, t.root, 'claude');
  await engine.request({ method: 'conversation.configure', conversationId: c.id, provider: 'claude', model: 'default' });
  const turn = await send(engine, c.id);
  expect(engine.conversations.get(c.id)?.model).toBe(fable);
  current = catalog();
  const fork = await engine.request({ method: 'fork.create', conversationId: c.id, turnId: turn.turnId, requestId: randomUUID(), mode: 'current' }) as ForkOperation;
  await send(engine, fork.conversation.id);
  expect(seen.at(-1)?.model).toBe(fable);
});

it('M10: voice.connect on an existing model-less chat must not apply a stale composer selection', async () => {
  const { engine, root } = await setup(async c => say(c, 'a', 'done'), {}, {
    voiceSettings: { get: async () => voiceSettingsSchema.parse({ realtime: { engine: 'grok' } }), save: async () => {} },
    realtimeDrivers: { grok: { defaultVoice: 'fake', sampleRate: 24000, status: async () => ({ available: true, voices: [] }), connect: async () => ({ url: 'wss://fake.invalid', protocols: [] }), audio: () => ({}) } },
  });
  const c = await chat(engine, root, 'codex');
  await send(engine, c.id);
  await engine.request({ method: 'voice.connect', conversationId: c.id, selection: { provider: 'claude', model: opus, effort: 'high' } });
  expect(engine.conversations.get(c.id)).toMatchObject({ provider: 'codex', model: '' });
});
