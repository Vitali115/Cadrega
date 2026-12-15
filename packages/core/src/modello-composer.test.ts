/**
 * GPT-6 Astra's second reading (17 November 2026), the composer: R1, R2, R11 and a control,
 * on the production callbacks taken from Composer.tsx. Harness only: `sending`, the ref the
 * new one-send-at-a-time rule uses, is injected like the other refs. No assertion adapted.
 */
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { chatSelection, pick, settled, messageSelection } from '../../../apps/renderer/src/chatModel';
import { leftAfterSend } from '../../../apps/renderer/src/artifactReferences';

// Execute the production callbacks, as the repository's after-send test does.
const file = 'apps/renderer/src/Composer.tsx';
const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function find(predicate: (n: ts.Node) => boolean) {
  let found: ts.Node | undefined;
  const walk = (n: ts.Node) => { if (!found && predicate(n)) found = n; else if (!found) ts.forEachChild(n, walk); };
  walk(source);
  if (!found) throw new Error('production callback not found');
  return found;
}
const chooseNode = find(n => ts.isVariableDeclaration(n) && n.name.getText(source) === 'choose') as ts.VariableDeclaration;
const submitNode = find(n => ts.isFunctionDeclaration(n) && n.name?.text === 'submit');
// The Return's way to another Computer (stage 3), which submit asks first: taken from Composer.tsx too.
const sendToOtherNode = find(n => ts.isFunctionDeclaration(n) && n.name?.text === 'sendToOther');
const evaluate = (code: string, vars: Record<string, unknown>) => new Function(...Object.keys(vars), ts.transpileModule(`return (${code});`, { compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext } }).outputText)(...Object.values(vars));
const tick = () => new Promise(r => setTimeout(r, 0));
function composer(voice = false) {
  const selection = { provider: 'codex', model: 'gpt-6-sol', effort: 'low', fast: false };
  const conversation = { id: 'conv', ...selection, canSteer: false };
  const latest = { current: { text: 'hello', files: [], chats: [], selection } };
  const picked = { current: null }, touched = { current: false }, configuring = { current: null as Promise<boolean> | null }, chatNow = { current: selection };
  const pending: { resolve: () => void; reject: () => void }[] = [];
  const sent: string[] = [];
  let actual = selection.model;
  const request = vi.fn((r: any) => {
    if (r.method === 'conversation.configure') return new Promise((resolve, reject) => pending.push({
      resolve: () => { actual = r.model; resolve({ ...conversation, ...r }); }, reject: () => reject(new Error('choice refused')),
    }));
    if (r.method === 'run.start') sent.push(actual);
    return Promise.resolve({});
  });
  const update = (patch: object) => { latest.current = { ...latest.current, ...patch }; };
  const vars = {
    latest, picked, touched, configuring, chatNow, conversation, modelState: () => ({ selection: latest.current.selection, picked: picked.current, touched: touched.current }),
    update, pick, settled, chatModelOf: chatSelection, client: { request, error: { set: vi.fn() } }, edit: undefined,
    inCall: voice, call: { phase: 'active' }, sendToVoice: async () => { sent.push(actual); }, voice: { busy: false }, editing: null, busy: false, loading: false, hasContent: true, imagine: undefined, cwd: '/fake', running: false,
    setBusy: vi.fn(), queue: {}, inChatQuestions: false, dispatch: { current: null }, reply: null, simple: false, messageSelection,
    // Harness only: the ref submit now guards one send at a time with.
    sending: { current: false },
    sendHeld: () => false, otherPage: null,
    // Harness only (Artefatti v3): what submit keeps of the chats and artifacts attached after its snapshot.
    leftAfterSend,
    // Harness only: submit's first question, the production `sendToOther`, run as a page of this Mac
    // (`toOther` false): it answers false and the local Return goes on exactly as before.
    sendToOther: evaluate(sendToOtherNode.getText(source), { edit: undefined, conversation, ARBITER: false, toOther: false }),
  };
  return { choose: evaluate(chooseNode.initializer!.getText(source), vars), submit: evaluate(submitNode.getText(source), vars), pending, sent, request, latest };
}

it('R1: Send waits for a newer pick made while the earlier configure was still pending', async () => {
  const c = composer();
  c.choose({ provider: 'codex', model: 'gpt-6-astra', effort: 'high', fast: false });
  const sending = c.submit();
  c.choose({ provider: 'codex', model: 'gpt-6-luna', effort: 'low', fast: false });
  c.pending[0]!.resolve();
  await tick();
  const beforeSecondAcknowledgement = [...c.sent];
  c.pending[1]!.resolve();
  await sending; await tick();
  expect(beforeSecondAcknowledgement).toEqual([]);
  expect(c.sent).toEqual(['gpt-6-luna']);
});

it('R2: a slow configure cannot release two copies of the same draft after two Enter presses', async () => {
  const c = composer();
  c.choose({ provider: 'codex', model: 'gpt-6-astra', effort: 'high', fast: false });
  const a = c.submit(); await tick(); const b = c.submit();
  c.pending[0]!.resolve();
  await Promise.all([a, b]);
  expect(c.request.mock.calls.filter(([r]) => r.method === 'run.start')).toHaveLength(1);
});

it('R-control: one pending pick is awaited; a refused pick leaves the draft unsent', async () => {
  const c = composer();
  c.choose({ provider: 'codex', model: 'gpt-6-astra', effort: 'high', fast: false });
  const sending = c.submit();
  expect(c.sent).toEqual([]);
  c.pending[0]!.reject();
  await sending;
  expect(c.sent).toEqual([]);
  expect(c.latest.current.text).toBe('hello');
});

it('R11: a text sent to an active voice chat must await the chosen model and stay unsent if configure fails', async () => {
  const c = composer(true);
  c.choose({ provider: 'codex', model: 'gpt-6-astra', effort: 'high', fast: false });
  const sending = c.submit();
  await tick();
  const beforeAcknowledgement = [...c.sent];
  c.pending[0]!.reject(); await sending; await tick();
  expect(beforeAcknowledgement).toEqual([]);
  expect(c.sent).toEqual([]);
});

// Cadrega's own, beside the review's (17 November 2026): the chain of picks is one, in order.
it('sends after the last of three picks, each configure issued only once the previous has answered', async () => {
  const c = composer();
  c.choose({ provider: 'codex', model: 'gpt-6-astra', effort: 'high', fast: false });
  c.choose({ provider: 'codex', model: 'gpt-6-luna', effort: 'low', fast: false });
  c.choose({ provider: 'codex', model: 'gpt-6-terra', effort: 'low', fast: false });
  const sending = c.submit();
  // One configure at a time: the second is not asked before the first answered.
  expect(c.pending).toHaveLength(1);
  c.pending[0]!.resolve(); await tick();
  expect(c.pending).toHaveLength(2);
  c.pending[1]!.resolve(); await tick();
  expect(c.sent).toEqual([]);
  c.pending[2]!.resolve();
  await sending; await tick();
  expect(c.request.mock.calls.filter(([r]) => r.method === 'conversation.configure').map(([r]) => r.model)).toEqual(['gpt-6-astra', 'gpt-6-luna', 'gpt-6-terra']);
  expect(c.sent).toEqual(['gpt-6-terra']);
});

// The local voice path as installed (stage 3 leaves this Mac's chats and «Apri» to the letter): once the
// voice session acknowledged the text, the field is emptied, also of what was typed while it was pending.
it("a voice chat's text, once acknowledged, empties the field as installed (also what was typed meanwhile)", async () => {
  const sendToVoiceNode = find(n => ts.isVariableDeclaration(n) && n.name.getText(source) === 'sendToVoice') as ts.VariableDeclaration;
  let acknowledge!: () => void;
  const text = vi.fn(() => new Promise<void>(resolve => { acknowledge = resolve; }));
  const latest = { current: { text: 'confirmed', files: [] as unknown[], chats: [] as unknown[] } };
  const update = (patch: object) => { latest.current = { ...latest.current, ...patch }; };
  const send = evaluate(sendToVoiceNode.initializer!.getText(source), { latest, update, client: { error: { set: vi.fn() } }, voiceSession: () => ({ text }) });
  const sent = send();
  expect(text).toHaveBeenCalledWith('confirmed');
  latest.current = { ...latest.current, text: 'typed during the call' };
  acknowledge();
  await sent;
  expect(latest.current.text).toBe('');
});
