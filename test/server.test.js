import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { startServer } from '../server.js';

const T0 = '2026-12-16T10:00:00Z';
const pr = (id, allowed, over = {}) => ({
  id, repo: id.split('#')[0], number: Number(id.split('#')[1]), title: `PR ${id}`, url: `https://github.example.com/${id.replace('#', '/pull/')}`,
  draft: false, state: 'open', createdAt: T0, updatedAt: T0, headRef: 'me/x', baseRef: 'main', behindBy: 3, mergeable: 'clean',
  ci: { state: 'passing', total: 2, failedChecks: [] },
  review: { decision: 'approved', approvals: 1, changesRequested: 0, pendingReviewers: [] },
  unresolvedThreads: 0, commentCount: 0,
  lastActivity: { kind: 'push', actor: 'me', isBot: false, at: T0, excerpt: '', url: '' },
  linkedIssues: [], allowed, ...over,
});
const ALL = { updateBranch: true, rerunCi: true, merge: true, reply: true };
const NONE = { updateBranch: false, rerunCi: false, merge: false, reply: false };

// A provider the tests steer: `next` is what getState returns, `calls` records runAction.
const provider = {
  next: null, calls: [], result: { ok: true, message: 'done' }, fail: null, events: [],
  async getState() { if (this.fail) throw new Error(this.fail); return structuredClone(this.next); },
  async getEvents() { const events = this.events; this.events = []; return { events, cursor: 'c' }; },
  async runAction(name, args) { this.calls.push([name, args]); return this.result; },
};
const pushed = [];
const quiet = { log() {}, warn() {}, error() {} };
let app, port;

const snap = prs => ({ generatedAt: new Date().toISOString(), viewer: { login: 'me' }, pullRequests: prs, issues: [], boards: [], errors: [] });

before(async () => {
  provider.next = snap([pr('o/r#1', ALL), pr('o/r#2', NONE)]);
  app = await startServer({ provider, port: 0, pollSeconds: 3600, notifier: { push: (e, viewer) => pushed.push(...e.map(x => [x.type, viewer])) }, log: quiet });
  port = new URL(app.url).port;
  await app.ready;
});
after(() => app.close());
beforeEach(() => { provider.calls = []; provider.result = { ok: true, message: 'done' }; provider.fail = null; pushed.length = 0; });

// node:http lets the tests set Host and Origin exactly, which fetch() does not.
function call(method, path, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, ...headers } }, res => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        let json; try { json = JSON.parse(data); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text: data, json });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}
// Actions start a background poll; awaiting poll() twice outlasts any poll already in flight.
const settle = async () => { await app.poll(); await app.poll(); };
const post = (name, body, headers = {}) => call('POST', `/api/actions/${name}`, {
  body, headers: { 'content-type': 'application/json', 'x-dashboard-token': app.token, origin: `http://127.0.0.1:${port}`, ...headers },
});

test('the page is served with the token and a strict CSP', async () => {
  const r = await call('GET', '/');
  assert.equal(r.status, 200);
  assert.ok(r.text.includes(`content="${app.token}"`));
  assert.match(r.headers['content-security-policy'], /script-src 'self'/);
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
});

test('Host must be exactly 127.0.0.1 and the bound port', async () => {
  for (const host of ['localhost:' + port, '127.0.0.1', 'evil.example', `127.0.0.1:${Number(port) + 1}`, `evil.example:${port}`]) {
    const r = await call('GET', '/api/state', { headers: { host } });
    assert.equal(r.status, 421, host);
  }
  assert.equal((await call('GET', '/api/state')).status, 200);
});

test('cross-origin requests are refused, reads and writes alike', async () => {
  assert.equal((await call('GET', '/api/state', { headers: { origin: 'http://evil.example' } })).status, 403);
  assert.equal((await call('GET', '/api/state', { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await call('GET', '/api/state', { headers: { 'sec-fetch-site': 'same-site' } })).status, 403);
  assert.equal((await post('reply', { pr: 'o/r#1', body: 'hi' }, { origin: 'http://localhost:3000' })).status, 403);
  assert.equal((await call('GET', '/api/state', { headers: { 'sec-fetch-site': 'same-origin' } })).status, 200);
  assert.equal(provider.calls.length, 0);
});

test('every POST needs the X-Dashboard-Token', async () => {
  assert.equal((await post('reply', { pr: 'o/r#1', body: 'hi' }, { 'x-dashboard-token': '' })).status, 403);
  assert.equal((await post('reply', { pr: 'o/r#1', body: 'hi' }, { 'x-dashboard-token': 'a'.repeat(64) })).status, 403);
  assert.equal((await post('reply', { pr: 'o/r#1', body: 'hi' }, { 'x-dashboard-token': 'ü'.repeat(64) })).status, 403);
  assert.equal(provider.calls.length, 0);
  assert.equal((await post('reply', { pr: 'o/r#1', body: 'hi' })).status, 200);
});

test('a POST must be JSON, parse, and stay under the size cap', async () => {
  assert.equal((await post('reply', 'pr=o/r#1', { 'content-type': 'application/x-www-form-urlencoded' })).status, 415);
  assert.equal((await post('reply', '{not json')).status, 400);
  assert.equal((await post('reply', { pr: 'o/r#1', body: 'x'.repeat(200_000) })).status, 413);
  assert.equal(provider.calls.length, 0);
});

test('update-branch passes only the PR to the provider', async () => {
  const r = await post('update-branch', { pr: 'o/r#1', extra: 'dropped' });
  assert.deepEqual([r.status, r.json], [200, { ok: true, message: 'done' }]);
  assert.deepEqual(provider.calls, [['update-branch', { pr: 'o/r#1' }]]);
});

test('rerun-ci passes only the PR to the provider', async () => {
  assert.equal((await post('rerun-ci', { pr: 'o/r#1' })).status, 200);
  assert.deepEqual(provider.calls, [['rerun-ci', { pr: 'o/r#1' }]]);
});

test('merge needs a valid method', async () => {
  assert.equal((await post('merge', { pr: 'o/r#1', method: 'yolo' })).status, 400);
  assert.equal((await post('merge', { pr: 'o/r#1' })).status, 400);
  assert.equal((await post('merge', { pr: 'o/r#1', method: 'rebase' })).status, 200);
  assert.deepEqual(provider.calls, [['merge', { pr: 'o/r#1', method: 'rebase' }]]);
});

test('reply needs a non-empty body under 20,000 characters', async () => {
  assert.equal((await post('reply', { pr: 'o/r#1', body: '   ' })).status, 400);
  assert.equal((await post('reply', { pr: 'o/r#1' })).status, 400);
  assert.equal((await post('reply', { pr: 'o/r#1', body: 'x'.repeat(20_001) })).status, 400);
  assert.equal((await post('reply', { pr: 'o/r#1', body: 'Thanks, fixed.' })).status, 200);
  assert.deepEqual(provider.calls, [['reply', { pr: 'o/r#1', body: 'Thanks, fixed.' }]]);
});

test('the allowed flags are enforced on the server, whatever the page sends', async () => {
  for (const name of ['update-branch', 'rerun-ci', 'merge', 'reply']) {
    const r = await post(name, { pr: 'o/r#2', method: 'squash', body: 'hi' });
    assert.equal(r.status, 403, name);
    assert.equal(r.json.ok, false);
  }
  assert.equal(provider.calls.length, 0);
});

test('unknown pull requests and actions are refused', async () => {
  assert.equal((await post('reply', { pr: 'someone/else#5', body: 'hi' })).status, 404);
  assert.equal((await post('reply', ['o/r#1'])).status, 404);
  assert.equal((await post('close', { pr: 'o/r#1' })).status, 404);
  assert.equal((await post('__proto__', { pr: 'o/r#1' })).status, 404);
  assert.equal((await call('PUT', '/api/actions/merge')).status, 405);
  assert.equal(provider.calls.length, 0);
});

test('a provider failure comes back as ok:false with its message', async () => {
  provider.result = { ok: false, message: 'Branch protection: 1 more approval needed' };
  const r = await post('merge', { pr: 'o/r#1', method: 'squash' });
  assert.deepEqual([r.status, r.json], [502, { ok: false, message: 'Branch protection: 1 more approval needed' }]);
});

test('state and events are served as the contract says', async () => {
  const s = await call('GET', '/api/state');
  assert.deepEqual(Object.keys(s.json).sort(), ['boards', 'errors', 'generatedAt', 'issues', 'pullRequests', 'viewer']);
  const e = await call('GET', '/api/events?since=');
  assert.ok(Array.isArray(e.json.events));
  assert.equal(typeof e.json.cursor, 'string');
});

test('static files outside public/ are not served', async () => {
  for (const path of ['/../server.js', '/%2e%2e/server.js', '/server.js', '/test/server.test.js', '/.env', '/index.html%00.js']) {
    assert.equal((await call('GET', path)).status, 404, path);
  }
});

test('a poll diffs state into events, notifies, and the events feed returns them after the cursor', async () => {
  await settle();
  pushed.length = 0;
  const { cursor } = (await call('GET', '/api/events')).json;
  provider.next = snap([pr('o/r#1', ALL, { ci: { state: 'failing', total: 2, failedChecks: [{ name: 'unit', url: 'https://ci/1' }] } }), pr('o/r#2', NONE)]);
  provider.events = [{ type: 'comment', subject: 'o/r#2', actor: 'me', isBot: false, title: 'me commented on #2', body: 'x', url: '', at: new Date().toISOString() }];
  await settle();
  const { events } = (await call('GET', `/api/events?since=${cursor}`)).json;
  assert.deepEqual(events.map(e => e.type).sort(), ['ci_failed', 'comment']);
  assert.ok(events.every(e => typeof e.id === 'string' && e.id.length > 0));
  // The notifier gets both, with the viewer's login; dropping the viewer's own comment is its job (see notify tests).
  assert.deepEqual(pushed.map(p => p[0]).sort(), ['ci_failed', 'comment']);
  assert.ok(pushed.every(p => p[1] === 'me'));
});

test('a provider event replaces the diffed event of the same type and subject', async () => {
  await settle();
  const { cursor } = (await call('GET', '/api/events')).json;
  provider.next = structuredClone(provider.next); // change one field only, so no other event appears
  provider.next.pullRequests[0].mergeable = 'conflicting';
  provider.events = [{ type: 'conflict', subject: 'o/r#1', actor: 'jl', isBot: false, title: 'jl caused a conflict', body: '', url: '', at: new Date().toISOString() }];
  await settle();
  const { events } = (await call('GET', `/api/events?since=${cursor}`)).json;
  assert.deepEqual(events.map(e => [e.type, e.actor]), [['conflict', 'jl']]);
});

test('when the provider fails, the last data stays and the error is reported', async () => {
  await settle();
  provider.fail = 'gh: HTTP 502';
  await settle();
  const s = (await call('GET', '/api/state')).json;
  assert.equal(s.pullRequests.length, 2);
  assert.ok(s.errors.some(e => e.message === 'gh: HTTP 502' && e.source && e.at));
});

test('the event stream sends new events as they happen', async () => {
  const chunks = [];
  const req = request({ host: '127.0.0.1', port, path: '/api/events/stream', headers: { host: `127.0.0.1:${port}` } });
  const got = new Promise(resolve => req.on('response', res => res.on('data', c => {
    chunks.push(String(c));
    if (chunks.join('').includes('event: activity')) resolve();
  })));
  req.end();
  await new Promise(r => setTimeout(r, 100));
  provider.next = snap([pr('o/r#1', ALL, { state: 'merged', lastActivity: { kind: 'merge', actor: 'mchen', isBot: false, at: new Date().toISOString(), excerpt: '', url: '' } }), pr('o/r#2', NONE)]);
  await settle();
  await got;
  req.destroy();
  assert.match(chunks.join(''), /event: activity\ndata: \{[^\n]*"type":"merged"/);
});

test('a notifier that throws does not stop the poll or the event feed', async () => {
  const quiet2 = { log() {}, warn() {}, error() {} };
  const p = { next: snap([pr('o/r#1', ALL)]), async getState() { return structuredClone(this.next); },
    async getEvents() { return { events: [], cursor: 'c' }; }, async runAction() { return { ok: true, message: '' }; } };
  const other = await startServer({ provider: p, port: 0, pollSeconds: 3600, log: quiet2, notifier: { push() { throw new Error('boom'); } } });
  try {
    await other.ready;
    p.next = snap([pr('o/r#1', ALL, { mergeable: 'conflicting' })]);
    await other.poll();
    assert.equal(other.state.pullRequests[0].mergeable, 'conflicting');
  } finally { await other.close(); }
});

test('a provider that never answers times out and is reported, without blocking the server', async () => {
  const quiet2 = { log() {}, warn() {}, error() {} };
  const hang = { getState: () => new Promise(() => {}), getEvents: () => new Promise(() => {}), runAction: () => new Promise(() => {}) };
  const other = await startServer({ provider: hang, port: 0, pollSeconds: 3600, log: quiet2, providerTimeoutMs: 150 });
  try {
    await other.ready;
    assert.match(other.state.errors.map(e => e.message).join(' | '), /getState gave no answer within 0.15 s/);
  } finally { await other.close(); }
});
