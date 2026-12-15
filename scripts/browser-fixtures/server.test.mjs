import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { request } from 'node:http';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { startBrowserFixtures } from './server.mjs';

async function setup(t) {
  const fixture = await startBrowserFixtures();
  t.after(() => fixture.close());
  return {
    ...fixture,
    get: (route) => fetch(fixture.url + route),
    post: (route, body = '', options = {}) => fetch(fixture.url + route, {
      method: 'POST', body, headers: { Origin: fixture.origin }, ...options,
    }),
  };
}
async function poll(read, predicate) {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    const value = await read();
    if (predicate(value)) return value;
    await sleep(10);
  }
  throw new Error('Fixture state did not reach the expected condition');
}

test('entry page provides continuity, popup, dialog and upload instrumentation', async (t) => {
  const f = await setup(t);
  const response = await f.get('');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-security-policy'), /object-src 'none'/);
  const html = await response.text();
  for (const id of ['nonce', 'draft', 'count', 'spa', 'blank-popup', 'confirm', 'prompt', 'file', 'mutate']) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  assert.equal((await (await f.get('state')).json()).documents, 1);
});

test('redirect chain is local and reaches exactly one document', async (t) => {
  const f = await setup(t);
  const response = await f.get('redirect?remaining=2');
  assert.equal(response.url, f.url + '?arrived=redirect');
  assert.equal(response.status, 200);
  assert.equal((await (await f.get('state')).json()).documents, 1);
});

test('observation does not create a document or mutate fixture state', async (t) => {
  const f = await setup(t);
  const before = await (await f.get('state')).json();
  assert.deepEqual(await (await f.get('state')).json(), before);
  assert.deepEqual(before, { documents: 0, commits: 0, requests: {} });
});

test('unknown capability paths, Host and mutation Origins are rejected', async (t) => {
  const f = await setup(t);
  assert.equal((await fetch(f.origin + '/state')).status, 404);
  const hostStatus = await new Promise((resolve, reject) => {
    const req = request(f.url, { headers: { Host: 'untrusted.invalid' } }, (res) => {
      res.resume(); res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject); req.end();
  });
  assert.equal(hostStatus, 403);
  assert.equal((await f.post('commit?id=x', '', { headers: { Origin: 'https://untrusted.invalid' } })).status, 403);
  assert.equal((await f.post('commit?id=x', '', { headers: {} })).status, 403);
  assert.equal((await (await f.get('state')).json()).commits, 0);
});

test('commit becomes observable before its delayed acknowledgement', async (t) => {
  const f = await setup(t);
  let acknowledged = false;
  const response = f.post('commit?delay=1500&id=first').then(async (res) => {
    const value = await res.json(); acknowledged = true; return value;
  });
  const observed = await poll(async () => (await f.get('state')).json(), (state) => state.commits === 1);
  assert.equal(observed.requests.first, 1);
  assert.equal(acknowledged, false);
  assert.equal((await response).ordinal, 1);
});

test('abort does not roll back; a blind retry really commits twice', async (t) => {
  const f = await setup(t);
  const controller = new AbortController();
  const outcome = f.post('commit?delay=1500&id=uncertain', '', { signal: controller.signal })
    .then(() => 'acknowledged', () => 'unknown');
  await poll(async () => (await f.get('state')).json(), (state) => state.commits === 1);
  controller.abort();
  assert.equal(await outcome, 'unknown');
  assert.equal((await (await f.get('state')).json()).commits, 1);
  await (await f.post('commit?id=uncertain')).json();
  assert.equal((await (await f.get('state')).json()).requests.uncertain, 2);
});

test('upload returns only bounded size and digest without saving a file', async (t) => {
  const f = await setup(t);
  const sample = Buffer.from('synthetic fixture file');
  assert.deepEqual(await (await f.post('upload', sample)).json(), {
    bytes: sample.length, sha256: createHash('sha256').update(sample).digest('hex'),
  });
  assert.equal((await f.post('upload', Buffer.alloc(65537))).status, 413);
});

test('invalid routes and parameters cannot trigger mutations', async (t) => {
  const f = await setup(t);
  for (const route of ['commit?delay=-1&id=x', 'commit?delay=2001&id=x', 'commit?delay=no&id=x', 'commit?id=']) {
    assert.equal((await f.post(route)).status, 400);
  }
  assert.equal((await f.get('redirect?remaining=99')).status, 400);
  assert.equal((await f.get('popup?state=invalid')).status, 400);
  assert.equal((await f.post('not-a-route')).status, 404);
  assert.equal((await f.get('commit?id=x')).status, 404);
  assert.equal((await (await f.get('state')).json()).commits, 0);
});

test('separate fixture instances keep mutation and document state isolated', async (t) => {
  const first = await setup(t);
  const second = await setup(t);
  await (await first.post('commit?id=first')).json();
  await first.get('');
  assert.deepEqual(await (await second.get('state')).json(), { documents: 0, commits: 0, requests: {} });
  assert.notEqual(first.url, second.url);
});

test('the video page is silent, local, and its stand-in Picture-in-Picture opens no window', async (t) => {
  const f = await setup(t);
  const response = await f.get('video');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-security-policy'), /media-src blob:/);
  const html = await response.text();
  assert.ok(html.includes('id="v" muted'), 'the video is muted');
  assert.ok(!html.includes('__pip'), 'no stand-in without stub=1');
  assert.ok((await (await f.get('video?stub=1')).text()).includes('window.__pip=[]'));
  assert.equal((await (await f.get('state')).json()).documents, 0);
});
