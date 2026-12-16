// PR dashboard server. Serves public/ and a JSON API on 127.0.0.1 only, polls a provider, turns changes
// into events, streams them to the page and hands them to notify.js. Standard library only.
//   node server.js [--provider=fixture|github] [--port=7353] [--poll=SECONDS] [--stale=20]
//                  [--notify=auto|terminal-notifier|osascript|off]
import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNotifier, macSender } from './notify.js';

const PUBLIC = new URL('./public/', import.meta.url);
const ACTIONS = { 'update-branch': 'updateBranch', 'rerun-ci': 'rerunCi', merge: 'merge', reply: 'reply' };
const MERGE_METHODS = ['squash', 'merge', 'rebase'];
const MAX_BODY = 128 * 1024; // bytes in a POST body
const MAX_REPLY = 20_000;    // characters in a reply
const KEEP_EVENTS = 500;     // events kept in memory for the page; nothing is written to disk

// A provider call that hangs must not stall polling (or the page, which waits for the first poll).
function timed(promise, ms, what) {
  let timer;
  const late = new Promise((_, fail) => { timer = setTimeout(() => fail(new Error(`${what} gave no answer within ${ms / 1000} s`)), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

function hostOf(state) {
  for (const x of [...(state?.pullRequests || []), ...(state?.issues || [])]) {
    try { return new URL(x.url).host; } catch { /* try the next one */ }
  }
}
const TYPE = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8' };
const HEADERS = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
    + "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cross-origin-resource-policy': 'same-origin',
  'cache-control': 'no-store',
};

// Compares two polls and returns the events they imply. `settled` remembers each PR's last CI result that
// was not "pending", so failing, then pending, then passing still counts as ci_recovered. It is updated in place.
export function diffState(prev, next, settled = new Map(), staleBehind = 20) {
  const out = [];
  const at = next.generatedAt || new Date().toISOString();
  const none = { actor: '', isBot: false };
  const before = new Map(prev.pullRequests.map(p => [p.id, p]));
  for (const b of next.pullRequests) {
    const a = before.get(b.id);
    const last = settled.get(b.id);
    if (b.ci.state !== 'pending') settled.set(b.id, b.ci.state);
    if (!a) continue; // a PR seen for the first time is not news
    const n = `#${b.number}`, la = b.lastActivity || {};
    const by = (...kinds) => kinds.includes(la.kind) ? { actor: la.actor || '', isBot: !!la.isBot } : none;
    const add = (type, who, title, body = '', url = b.url) => out.push({ at, type, subject: b.id, ...who, title, body, url });

    if (a.state === 'open' && b.state !== 'open') {
      const who = by('merge', 'other');
      if (b.state === 'merged') add('merged', who, `${who.actor || 'Someone'} merged ${n}`, b.title);
      else add('closed', who, `${n} was closed`, b.title);
    }
    if (a.ci.state !== b.ci.state) {
      if (b.ci.state === 'failing') {
        // Links to the PR, not the CI system: a check's URL is set by whoever runs that check.
        add('ci_failed', by('ci'), `CI failed on ${n}`, b.ci.failedChecks.map(c => c.name).join(', '));
      } else if (b.ci.state === 'passing') {
        const was = a.ci.state === 'pending' ? last : a.ci.state;
        add(was === 'failing' ? 'ci_recovered' : 'ci_passed', by('ci'), `CI ${was === 'failing' ? 'recovered' : 'passed'} on ${n}`,
          `${b.ci.total} of ${b.ci.total} checks passing`);
      }
    }
    let reviewed = false;
    if (a.review.decision !== b.review.decision && ['approved', 'changes_requested'].includes(b.review.decision)) {
      const who = by('review');
      add('review', who, b.review.decision === 'approved' ? `${who.actor || 'A reviewer'} approved ${n}`
        : `${who.actor || 'A reviewer'} requested changes on ${n}`, la.kind === 'review' ? la.excerpt : '', la.kind === 'review' ? la.url : b.url);
      reviewed = true;
    }
    const asked = b.review.pendingReviewers.filter(r => !a.review.pendingReviewers.includes(r));
    if (asked.length) add('review_requested', none, `Review requested from ${asked.join(', ')} on ${n}`, b.title);
    if (a.mergeable !== 'conflicting' && b.mergeable === 'conflicting') add('conflict', none, `${n} has merge conflicts`, `Conflicts with ${b.baseRef}`);
    if (a.behindBy < staleBehind && b.behindBy >= staleBehind) add('stale_branch', none, `${n} is ${b.behindBy} commits behind ${b.baseRef}`, b.title);
    if (la.at && la.at !== a.lastActivity?.at && !reviewed) {
      if (la.kind === 'comment') add('comment', by('comment'), `${la.actor || 'Someone'} commented on ${n}`, la.excerpt, la.url);
      if (la.kind === 'review') add('review', by('review'), `${la.actor || 'A reviewer'} reviewed ${n}`, la.excerpt, la.url);
    }
  }
  const was = new Map(prev.issues.map(i => [i.id, i]));
  for (const i of next.issues) {
    const a = was.get(i.id), n = `#${i.number}`;
    const add = (type, title, body) => out.push({ at, type, subject: i.id, ...none, title, body, url: i.url });
    if (!a) add('issue_assigned', `You were assigned ${n}`, i.title);
    else if (a.board?.status !== i.board?.status || a.board?.name !== i.board?.name) {
      add('issue_status_changed', `${n} moved to ${i.board?.status}`, a.board?.name === i.board?.name
        ? `${i.board?.name}: ${a.board?.status} to ${i.board?.status}` : `${a.board?.name}: ${a.board?.status} to ${i.board?.name}: ${i.board?.status}`);
    }
  }
  return out;
}

function json(res, status, body) {
  res.writeHead(status, { ...HEADERS, 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((ok, fail) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size <= MAX_BODY) return chunks.push(c);
      fail(Object.assign(new Error('Body too large'), { status: 413 }));
      req.removeAllListeners('data');
      req.resume(); // drain the rest so the 413 can still be sent
    });
    req.on('end', () => ok(Buffer.concat(chunks).toString('utf8')));
    req.on('error', fail);
  });
}

export async function startServer({ provider, port = 7353, pollSeconds = 60, staleBehind = 20, notifier = null, log = console, providerTimeoutMs = 30_000 }) {
  const token = randomBytes(32).toString('hex');
  const boot = randomBytes(4).toString('hex'); // event cursors from before a restart are recognised and reset
  const settled = new Map();
  const events = [];
  const clients = new Set();
  let state = null, seq = 0, cursor, first = true, running = null, again = false, timer = null, closed = false, ready;

  const server = createServer((req, res) => handle(req, res).catch(err => {
    log.error(err);
    if (!res.headersSent) json(res, 500, { ok: false, message: 'Internal error' });
    else res.end();
  }));
  await new Promise((ok, fail) => { server.once('error', fail); server.listen(port, '127.0.0.1', ok); });
  const host = `127.0.0.1:${server.address().port}`;
  const origin = `http://${host}`;
  const heartbeat = setInterval(() => { for (const c of clients) c.write(': ping\n\n'); }, 25_000);

  async function handle(req, res) {
    // DNS rebinding: a hostile name resolving to 127.0.0.1 still sends its own Host header.
    if (req.headers.host !== host) return json(res, 421, { ok: false, message: `Open ${origin}/ instead` });
    const site = req.headers['sec-fetch-site'];
    if ((req.headers.origin && req.headers.origin !== origin) || (site && site !== 'same-origin' && site !== 'none')) {
      return json(res, 403, { ok: false, message: 'Cross-origin request refused' });
    }
    const url = new URL(req.url, origin);
    if (req.method === 'POST') return action(req, res, url.pathname);
    if (req.method !== 'GET') return json(res, 405, { ok: false, message: 'Method not allowed' });
    if (url.pathname === '/api/state') { await ready; return json(res, 200, state); }
    if (url.pathname === '/api/events') { await ready; return json(res, 200, since(url.searchParams.get('since'))); }
    if (url.pathname === '/api/events/stream') return stream(req, res, url);
    return file(res, url.pathname);
  }

  async function action(req, res, path) {
    const name = path.startsWith('/api/actions/') ? path.slice('/api/actions/'.length) : '';
    if (!Object.hasOwn(ACTIONS, name)) return json(res, 404, { ok: false, message: 'Unknown action' });
    const given = Buffer.from(String(req.headers['x-dashboard-token'] ?? ''));
    const want = Buffer.from(token);
    if (given.length !== want.length || !timingSafeEqual(given, want)) {
      return json(res, 403, { ok: false, message: 'Missing or wrong X-Dashboard-Token' });
    }
    if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] || '')) {
      return json(res, 415, { ok: false, message: 'Send the body as application/json' });
    }
    let args;
    try { args = JSON.parse(await readBody(req)); } catch (err) {
      return json(res, err.status || 400, { ok: false, message: err.status ? err.message : 'Body is not valid JSON' });
    }
    await ready;
    const pr = args && typeof args === 'object' ? state.pullRequests.find(p => p.id === args.pr) : null;
    if (!pr) return json(res, 404, { ok: false, message: 'That pull request is not on the dashboard' });
    if (pr.allowed?.[ACTIONS[name]] !== true) return json(res, 403, { ok: false, message: `${name} is not allowed on ${pr.id}` });
    const clean = { pr: pr.id }; // only known fields reach the provider
    if (name === 'merge') {
      if (!MERGE_METHODS.includes(args.method)) return json(res, 400, { ok: false, message: 'method must be squash, merge or rebase' });
      clean.method = args.method;
    }
    if (name === 'reply') {
      if (typeof args.body !== 'string' || !args.body.trim()) return json(res, 400, { ok: false, message: 'The reply is empty' });
      if (args.body.length > MAX_REPLY) return json(res, 400, { ok: false, message: `The reply is longer than ${MAX_REPLY} characters` });
      clean.body = args.body;
    }
    let result;
    try { result = await timed(provider.runAction(name, clean), 2 * providerTimeoutMs, `${name}`); } catch (err) {
      result = { ok: false, message: `${err.message}. It may still complete; check GitHub.` };
    }
    const ok = result?.ok === true;
    json(res, ok ? 200 : 502, { ok, message: String(result?.message ?? '') });
    if (ok) poll().catch(err => log.error(err)); // show the change without waiting for the next poll
  }

  function stream(req, res, url) {
    res.writeHead(200, { ...HEADERS, 'content-type': 'text/event-stream; charset=utf-8', connection: 'keep-alive' });
    res.write('retry: 3000\n\n');
    const from = req.headers['last-event-id'] ?? url.searchParams.get('since');
    if (from != null) for (const e of since(from).events) res.write(sse(e));
    clients.add(res);
    req.on('close', () => clients.delete(res));
  }

  const sse = e => `id: ${e.id}\nevent: activity\ndata: ${JSON.stringify(e)}\n\n`;
  const plain = ({ seq: _, ...e }) => e;

  function since(c) {
    const [b, n] = String(c ?? '').split('-');
    const after = b === boot ? Number(n) || 0 : 0;
    return { events: events.filter(e => e.seq > after).map(plain), cursor: `${boot}-${seq}` };
  }

  async function file(res, path) {
    const name = path === '/' ? 'index.html' : path.slice(1);
    if (!/^[a-z0-9-]+\.(html|js|css)$/.test(name)) return json(res, 404, { ok: false, message: 'Not found' });
    let data;
    try { data = await readFile(new URL(name, PUBLIC)); } catch { return json(res, 404, { ok: false, message: 'Not found' }); }
    if (name === 'index.html') {
      data = data.toString('utf8').replace('__DASHBOARD_TOKEN__', token)
        .replace('__POLL_SECONDS__', String(pollSeconds)).replace('__STALE_BEHIND__', String(staleBehind));
    }
    res.writeHead(200, { ...HEADERS, 'content-type': TYPE[name.split('.').pop()] });
    res.end(data);
  }

  function record(list, notify) {
    const now = new Date().toISOString();
    const added = list.sort((x, y) => Date.parse(x.at ?? now) - Date.parse(y.at ?? now))
      .map(e => ({ at: now, actor: '', isBot: false, title: '', body: '', url: '', ...e, id: `${boot}-${++seq}`, seq }));
    events.push(...added);
    if (events.length > KEEP_EVENTS) events.splice(0, events.length - KEEP_EVENTS);
    for (const e of added) for (const c of clients) c.write(sse(plain(e)));
    if (!notify || !added.length || !notifier) return;
    try { notifier.push(added.map(plain), state.viewer?.login, hostOf(state)); } // a failed banner must not stop the poll
    catch (err) { log.error(`Notifier: ${err.message}`); }
  }

  function poll() {
    if (running) { again = true; return running; }
    running = (async () => {
      const at = new Date().toISOString();
      const fail = (source, err) => {
        const message = String(err?.message ?? err);
        log.error(`${source}: ${message}`);
        return { source, message, at };
      };
      let found = [];
      try {
        const next = await timed(provider.getState(), providerTimeoutMs, 'getState');
        if (state?.generatedAt) found = diffState(state, next, settled, staleBehind);
        else for (const p of next.pullRequests) if (p.ci.state !== 'pending') settled.set(p.id, p.ci.state);
        state = { ...next, errors: [...(next.errors || [])] };
      } catch (err) {
        const error = fail('provider', err);
        state = state ? { ...state, errors: [error] }
          : { generatedAt: null, viewer: { login: '' }, pullRequests: [], issues: [], boards: [], errors: [error] };
      }
      try {
        const r = await timed(provider.getEvents(cursor), providerTimeoutMs, 'getEvents');
        cursor = r?.cursor ?? cursor;
        const theirs = Array.isArray(r?.events) ? r.events : [];
        // The provider usually knows more (who acted, which comment), so its event wins over a diffed duplicate.
        found = [...theirs, ...found.filter(d => !theirs.some(p => p.type === d.type && p.subject === d.subject))];
      } catch (err) {
        const error = fail('provider events', err);
        if (!state.errors.some(e => e.message === error.message)) state.errors.push(error);
      }
      record(found, !first); // the first poll is history, not news: no notifications for it
      first = false;
      for (const c of clients) c.write(`event: state\ndata: ${JSON.stringify({ generatedAt: state.generatedAt })}\n\n`);
    })().finally(() => {
      running = null;
      if (again) { again = false; poll().catch(err => log.error(err)); }
    });
    return running;
  }

  const loop = () => poll().catch(err => log.error(err)).finally(() => {
    if (!closed) timer = setTimeout(loop, pollSeconds * 1000);
  });
  ready = loop();

  return {
    url: `${origin}/`, token, poll, ready,
    get state() { return state; },
    async close() {
      closed = true;
      clearTimeout(timer);
      clearInterval(heartbeat);
      for (const c of clients) c.end();
      await new Promise(r => server.close(r));
    },
  };
}

async function main() {
  const opts = Object.fromEntries(process.argv.slice(2).map(a => {
    const [k, ...v] = a.replace(/^--/, '').split('=');
    return [k, v.join('=') || 'true'];
  }));
  const fail = msg => { console.error(msg); process.exit(2); };
  const name = opts.provider || 'fixture';
  if (!['fixture', 'github'].includes(name)) fail(`--provider must be fixture or github, not "${name}"`);
  const port = Number(opts.port || 7353);
  const pollSeconds = Number(opts.poll || (name === 'fixture' ? 5 : 60)); // the fixture's timeline is in seconds
  const staleBehind = Number(opts.stale || 20);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) fail('--port must be a whole number from 1024 to 65535');
  if (!(pollSeconds >= 2)) fail('--poll must be at least 2 seconds');
  if (!(staleBehind >= 1)) fail('--stale must be at least 1 commit');
  const { default: createProvider } = await import(`./providers/${name}.js`);
  const url = `http://127.0.0.1:${port}/`;
  const notifier = createNotifier({ send: macSender(opts.notify || 'auto'), dashboardUrl: url });
  const app = await startServer({ provider: createProvider(), port, pollSeconds, staleBehind, notifier });
  console.log(`PR dashboard on ${app.url} (provider: ${name}, polling every ${pollSeconds} s)`);
  const stop = () => app.close().then(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => { console.error(err.message); process.exit(1); });
}
