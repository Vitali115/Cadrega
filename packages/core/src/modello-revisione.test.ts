/**
 * GPT-6 Astra's review of `a2e19a1a` (17 November 2026), M1–M6b and M2b, copied as it
 * was written. Adapted only where the next round changed the rule it checks, each marked
 * «Adapted»: M4, a message to an existing chat carries no selection (decision D removed
 * `chosen`); M5, a provider's fallback is said as «Questo turno ha girato su … invece di …»,
 * the «A → B» line being for real changes (decision F); M6 and M6b, work in flight is never
 * ended by a pick (the conductor, 17 November 2026): a model picked meanwhile is taken by the
 * kept session or said with F's line, another account is refused while the work lives.
 * Typing only: `configure` takes a selection without `fast`, as the review wrote them.
 */
import { expect, it, vi } from 'vitest';
import type { ModelCatalog, ModelSelection } from '@cadrega/contracts';
import { mergeClaudeModels, codexModels } from '../../providers/src/catalog';
import { TurnEmitter, type ProviderContext } from '../../providers/src/types';
import { account, accounts, chat, children, idle, model, page, say, setup, until } from './orchestra.harness';
// Adapted (D): `sent` is gone with `chosen`.
import { chatSelection, followChat, pick, settled, messageSelection } from '../../../apps/renderer/src/chatModel';

const fable = 'claude-fable-5-2', opus = 'claude-opus-5-5';
const catalog = (which = fable): ModelCatalog => ({ errors: {}, models: mergeClaudeModels([
  { value: 'default', resolvedModel: which, displayName: 'Default (recommended)', description: which === fable ? 'Fable 5.2' : 'Opus 5.5', supportedEffortLevels: ['high'] },
  { value: which === fable ? 'opus' : 'fable', resolvedModel: which === fable ? opus : fable, displayName: which === fable ? 'Opus 5.5' : 'Fable 5.2', description: '', supportedEffortLevels: ['high'] },
]) });
const select = (m: string): ModelSelection => ({ provider: 'claude', model: m, effort: '', fast: false });
// Typing only: the review's selections leave `fast` out.
async function configure(e: any, id: string, selection: Omit<ModelSelection, 'fast'> & { fast?: boolean }) {
  await e.request({ method: 'conversation.configure', conversationId: id, ...selection });
}
async function send(e: any, id: string, text: string, more = {}) {
  await e.request({ method: 'run.start', conversationId: id, text, ...more });
  await idle(e);
}

it('M1: Orchestra start with an explicit resolved model must not send default to the adapter', async () => {
  const seen: ProviderContext[] = [];
  let result: any;
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    if (c.text === 'delegate') {
      result = await o.call(c.conversationId, 'orchestra_start', { key: 'worker', title: 'Worker', prompt: 'work', provider: 'claude', model: fable, effort: 'high' });
    }
    say(c, 'a', 'done');
  }, {}, { catalog: async () => catalog() });
  const parent = await chat(engine, root, 'claude');
  await configure(engine, parent.id, select(opus));
  await send(engine, parent.id, 'delegate');
  expect(result).toBeDefined();
  const child = children(engine, parent.id)[0]!;
  expect(child).toBeDefined();
  expect(seen.find(c => c.conversationId === child.id)?.model).toBe(fable);
  expect(engine.conversations.get(child.id)?.model).toBe(fable);
});

it('M2: a delayed catalog pins default before the first turn, even without a provider model report', async () => {
  let current: ModelCatalog = { models: [], errors: {} };
  const seen: string[] = [];
  const { engine, root } = await setup(async c => { seen.push(c.model); say(c, 'a', 'done'); }, {}, { catalog: async () => current });
  const c = await chat(engine, root, 'claude');
  await configure(engine, c.id, select('default'));
  current = catalog();
  await send(engine, c.id, 'first');
  current = catalog(opus);
  await send(engine, c.id, 'second');
  expect(seen).toEqual([fable, fable]);
  expect(engine.conversations.get(c.id)?.model).toBe(fable);
});

it('M3: hidden but runnable Codex model must not be declared unavailable', async () => {
  const listed = (name: string, hidden = false) => ({ id: name, model: name, displayName: name, description: '', hidden, isDefault: !hidden, supportedReasoningEfforts: [], defaultReasoningEffort: '' });
  let current: ModelCatalog = { models: codexModels([listed('gpt-6-sol'), listed('gpt-5.6-sol')]), errors: {} };
  const seen: string[] = [];
  const { engine, root } = await setup(async c => { seen.push(c.model); say(c, 'a', 'supported'); }, {}, { catalog: async () => current });
  const c = await chat(engine, root);
  await configure(engine, c.id, { provider: 'codex', model: 'gpt-5.6-sol', effort: '' });
  await send(engine, c.id, 'before');
  current = { models: codexModels([listed('gpt-6-sol'), listed('gpt-5.6-sol', true)]), errors: {} };
  await send(engine, c.id, 'after');
  expect((await page(engine, c.id)).filter(i => i.status === 'failed')).toEqual([]);
  expect(seen).toEqual(['gpt-5.6-sol', 'gpt-5.6-sol']);
});

// Astra's own version of the D adaptation (second reading): the composer's ack through `settled`.
it('M4: a stale catalog must not leave chosen pending after acknowledgement and overwrite another window', async () => {
  const seen: string[] = [];
  const { engine, root } = await setup(async c => { seen.push(c.model); say(c, 'a', 'done'); }, {}, { catalog: async () => catalog(opus) });
  const c = await chat(engine, root, 'claude');
  await configure(engine, c.id, select(opus));
  await send(engine, c.id, 'first');
  let state = pick({ selection: select(opus), picked: null, touched: false }, select('default'));
  await configure(engine, c.id, state.selection);
  // D: the configure response, not catalog matching, acknowledges the pick.
  state = settled(state, chatSelection(engine.conversations.get(c.id)));
  state = followChat(state, chatSelection(engine.conversations.get(c.id)), catalog().models);
  // Another window now makes a newer, deliberate selection in the same chat.
  await configure(engine, c.id, select(fable));
  // The earlier acknowledgement was not recognized with the stale catalog.
  // Now both the newer chat update and the refreshed catalog arrive in this window.
  state = followChat(state, chatSelection(engine.conversations.get(c.id)), catalog(opus).models);
  await send(engine, c.id, 'from first window', messageSelection(state.selection, false));
  expect(seen.at(-1)).toBe(fable);
  expect(engine.conversations.get(c.id)?.model).toBe(fable);
});

it('M5: a provider fallback on the same native session must leave a model-change notice', async () => {
  let actual = fable;
  const { engine, root } = await setup(async c => {
    const out = new TurnEmitter(c);
    out.session(c.session?.nativeId ?? 'same-session', actual);
    say(c, 'a', 'done');
  }, {}, { catalog: async () => catalog() });
  const c = await chat(engine, root, 'claude');
  await configure(engine, c.id, select(fable));
  await send(engine, c.id, 'first');
  actual = opus;
  await send(engine, c.id, 'fallback');
  const changes = (await page(engine, c.id)).filter(i => i.kind === 'notice' && i.title === 'Modello');
  // Adapted (F): a fallback is not a change of the chat's model, and says what the turn ran on.
  expect(changes.map(i => i.text).join('\n')).toMatch(/Questo turno ha girato su Opus 5\.5 invece di Fable 5\.2/);
  expect(engine.conversations.get(c.id)?.model).toBe(fable);
});

it('M6: an automatic continuation cannot silently run the old model after a deliberate change', async () => {
  const seen: ProviderContext[] = [];
  const runtime = { key: '', live: 1, liveTasks() { return this.live; }, stopTask: async () => {}, close: vi.fn(async () => {}), onContinuation: undefined as (() => void) | undefined, onExit: undefined as ((e?: Error) => void) | undefined };
  const { engine, root } = await setup(async c => {
    seen.push(c);
    runtime.key = [c.provider, c.cwd, c.model, c.effort ?? '', c.fastTier ? 'fast' : '', c.permissionMode, '', '', ''].join('|');
    const out = new TurnEmitter(c);
    if (!c.continuation) {
      out.start('spawn', 'tool', 'Worker', '', { itemId: 'spawn' }, { activity: { kind: 'agent', agentStatus: 'running', taskId: 'task-1', background: true } });
      out.seal('completed', () => true);
    } else {
      runtime.live = 0;
      say(c, 'after', 'done');
    }
    c.keepRuntime?.(runtime);
  }, {}, { catalog: async () => ({ models: [model('codex', 'gpt-6-sol'), model('codex', 'gpt-6-astra')], errors: {} }) });
  const c = await chat(engine, root);
  await configure(engine, c.id, { provider: 'codex', model: 'gpt-6-sol', effort: 'low' });
  await send(engine, c.id, 'spawn');
  expect(runtime.onContinuation).toBeTypeOf('function');
  await configure(engine, c.id, { provider: 'codex', model: 'gpt-6-astra', effort: 'high' });
  // Adapted: the work is never ended for a model.
  expect(runtime.close).not.toHaveBeenCalled();
  runtime.onContinuation!();
  await until(() => seen.length > 1, 'continuation');
  await idle(engine);
  // This fake session cannot switch model (no `setModel`): the continuation runs in it, on
  // its own model, and says so with F's line.
  expect(seen[1]?.continuation).toBeTruthy();
  expect(seen[1]).toMatchObject({ model: 'gpt-6-sol', effort: 'low' });
  const said = (await page(engine, c.id)).filter(i => i.kind === 'notice' && i.title === 'Modello').map(i => i.text).join('\n');
  expect(said).toMatch(/Questo turno ha girato su gpt-6-sol invece di gpt-6-astra; lo sforzo high non si è potuto applicare/);
  expect(engine.conversations.get(c.id)).toMatchObject({ model: 'gpt-6-astra', effort: 'high' });
});

it('M6b: an automatic continuation must not silently use the previous account', async () => {
  const seen: ProviderContext[] = [];
  const runtime = { key: '', live: 1, liveTasks() { return this.live; }, stopTask: async () => {}, close: vi.fn(async () => {}), onContinuation: undefined as (() => void) | undefined, onExit: undefined as ((e?: Error) => void) | undefined };
  const profiles = [account('claude:a', 'A'), account('claude:b', 'B')];
  const { engine, root } = await setup(async c => {
    seen.push(c);
    runtime.key = [c.provider, c.claudeLaunch!.key, c.cwd, c.model, c.effort ?? '', '', c.permissionMode, '', '', ''].join('|');
    const out = new TurnEmitter(c);
    if (!c.continuation) {
      out.start('spawn', 'tool', 'Worker', '', { itemId: 'spawn' }, { activity: { kind: 'agent', agentStatus: 'running', taskId: 'task-1', background: true } });
      out.seal('completed', () => true);
    } else { runtime.live = 0; say(c, 'after', 'done'); }
    c.keepRuntime?.(runtime);
  }, {}, { ...accounts(profiles), catalog: async () => ({ models: profiles.map(p => model('claude', fable, p.id)), accounts: profiles, errors: {} }) });
  const c = await chat(engine, root, 'claude');
  await configure(engine, c.id, { ...select(fable), providerInstanceId: 'claude:a' });
  await send(engine, c.id, 'spawn');
  // Adapted: the account pick is refused while the work lives, so the chat never shows B
  // while A works; the continuation goes on where the work began.
  await expect(configure(engine, c.id, { ...select(fable), providerInstanceId: 'claude:b' })).rejects.toThrow('Questa chat sta lavorando su A: fermala o aspetta che finisca per cambiare account.');
  expect(engine.conversations.get(c.id)?.providerInstanceId).toBe('claude:a');
  runtime.onContinuation!();
  await until(() => seen.length > 1, 'continuation');
  await idle(engine);
  expect(engine.conversations.get(c.id)?.providerInstanceId).toBe('claude:a');
  expect(seen[1]?.claudeLaunch?.instanceId).toBe('claude:a');
});

it('M2b: a moving alias chosen while the catalog is unavailable is pinned when the provider reports its real id', async () => {
  const { engine, root } = await setup(async c => { new TurnEmitter(c).session('native', opus); say(c, 'a', 'done'); }, {}, { catalog: async () => ({ models: [], errors: {} }) });
  const c = await chat(engine, root, 'claude');
  await configure(engine, c.id, select('opus'));
  await send(engine, c.id, 'first');
  expect(engine.conversations.get(c.id)?.model).toBe(opus);
});
