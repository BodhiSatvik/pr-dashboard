// Fixture provider: fake GitHub data plus a scripted timeline, so the dashboard changes on its own.
// Same interface as providers/github.js: getState(), getEvents(sinceCursor), runAction(name, args).
// Nothing here touches the network or the disk beyond reading ./fixture-data/*.json at start.
import { readFileSync } from 'node:fs';

const STALE_BEHIND = 20;
const load = name => JSON.parse(readFileSync(new URL(`./fixture-data/${name}.json`, import.meta.url), 'utf8'));

// Shift every ISO timestamp by d ms (keys "at" and "...At").
function shift(o, d) {
  if (!o || typeof o !== 'object') return;
  for (const k of Object.keys(o)) {
    if ((k === 'at' || k.endsWith('At')) && typeof o[k] === 'string') o[k] = new Date(Date.parse(o[k]) + d).toISOString();
    else shift(o[k], d);
  }
}

// The flags a real provider would read from GitHub (branch protection, permissions); here they follow the PR's state.
export function allowedFor(pr) {
  const open = pr.state === 'open';
  return {
    updateBranch: open && pr.behindBy > 0 && pr.mergeable !== 'conflicting',
    rerunCi: open && pr.ci.state === 'failing',
    merge: open && !pr.draft && pr.review.decision === 'approved' && pr.ci.state === 'passing'
      && pr.mergeable === 'clean' && pr.behindBy < STALE_BEHIND,
    reply: open,
  };
}

export default function createProvider({ now = Date.now, ciSeconds = 15 } = {}) {
  const start = now();
  const data = load('state');
  const history = load('events');
  const delta = start - Date.parse(data.generatedAt); // the fixture's "now" becomes the real now
  shift(data, delta);
  shift(history, delta);
  const viewer = data.viewer.login;
  const events = history.events.map((e, i) => ({ ...e, id: `fx-${i + 1}` }));
  const runs = []; // CI runs started by actions: { pr, doneAt }
  const iso = () => new Date(now()).toISOString();
  const pr = id => data.pullRequests.find(p => p.id === id);
  const issue = id => data.issues.find(i => i.id === id);
  const emit = e => events.push({ isBot: false, body: '', ...e, id: `fx-${events.length + 1}`, at: iso() });
  const touch = (p, activity) => { p.lastActivity = { isBot: false, url: p.url, ...activity, at: iso() }; p.updatedAt = iso(); };

  function comment(p, actor, isBot, text) {
    p.commentCount++;
    touch(p, { kind: 'comment', actor, isBot, excerpt: text, url: `${p.url}#issuecomment-${55110000 + events.length}` });
    emit({ type: 'comment', subject: p.id, actor, isBot, title: `${actor} commented on #${p.number}`, body: text, url: p.lastActivity.url });
  }

  function moveIssue(id, status, actor, isBot) {
    const i = issue(id);
    const from = i.board.status;
    i.board.status = status;
    if (status === 'Done') i.state = 'closed';
    i.updatedAt = iso();
    emit({ type: 'issue_status_changed', subject: id, actor, isBot, title: `#${i.number} moved to ${status}`,
      body: `${i.board.name}: ${from} to ${status}`, url: i.url });
  }

  // Seconds after start, and what happens then.
  const timeline = [
    [20, () => { // CI fails on a PR that was waiting on CI
      const p = pr('tessellate/checkout-web#5530');
      const url = 'https://github.example.com/tessellate/checkout-web/actions/runs/88124410';
      p.ci = { state: 'failing', total: 22, failedChecks: [{ name: 'unit (node 24)', url: `${url}/job/240301` }] };
      touch(p, { kind: 'ci', actor: 'github-actions[bot]', isBot: true, excerpt: 'unit (node 24): ShippingQuoteCache evicts stale quotes, expected 3 got 4', url });
      emit({ type: 'ci_failed', subject: p.id, actor: 'github-actions[bot]', isBot: true, title: `CI failed on #${p.number}`, body: 'unit (node 24)', url });
    }],
    [45, () => comment(pr('tessellate/design-system#771'), 'deploy-preview[bot]', true, 'Storybook preview is ready for the 3 changed components.')],
    [70, () => { // someone else merges one of your PRs; board automation closes its issue
      const p = pr('tessellate/edge-gateway#412');
      p.state = 'merged';
      touch(p, { kind: 'merge', actor: 'priya-n', excerpt: 'Squashed and merged into main' });
      emit({ type: 'merged', subject: p.id, actor: 'priya-n', title: `priya-n merged #${p.number}`, body: p.title, url: p.url });
      moveIssue('tessellate/edge-gateway#398', 'Done', 'github-project-automation[bot]', true);
    }],
    [90, () => { // a burst: five events at once become one summary notification
      const a = pr('tessellate/payments-api#2184');
      a.ci = { state: 'passing', total: 14, failedChecks: [] };
      touch(a, { kind: 'ci', actor: 'github-actions[bot]', isBot: true, excerpt: 'All 14 checks passing after mchen re-ran contract-tests' });
      emit({ type: 'ci_recovered', subject: a.id, actor: 'github-actions[bot]', isBot: true, title: `CI recovered on #${a.number}`, body: '14 of 14 checks passing', url: a.url });
      const b = pr('tessellate/checkout-web#5521');
      b.review = { decision: 'approved', approvals: 2, changesRequested: 0, pendingReviewers: [] };
      b.unresolvedThreads = 0;
      touch(b, { kind: 'review', actor: 'a-okafor', excerpt: 'Staging default is off now. Approving.' });
      emit({ type: 'review', subject: b.id, actor: 'a-okafor', title: `a-okafor approved #${b.number}`, body: 'Staging default is off now. Approving.', url: b.url });
      comment(pr('tessellate/data-pipeline#358'), 'priya-n', false, 'Fine by me once the lock is explained in the README.');
      moveIssue('tessellate/platform-infra#1277', 'In progress', 'priya-n', false);
      const c = pr('tessellate/design-system#771');
      c.review.pendingReviewers.push('jlindqvist');
      emit({ type: 'review_requested', subject: c.id, actor: 'mchen', title: `mchen requested a review from jlindqvist on #${c.number}`, body: c.title, url: c.url });
    }],
    [110, () => comment(pr('tessellate/data-pipeline#358'), viewer, false, 'Added a paragraph on the advisory lock to the README.')],
  ];
  let step = 0;

  // Applies every timeline step and CI run that is due. Called on each read, so tests can drive time.
  function advance() {
    const t = (now() - start) / 1000;
    while (step < timeline.length && timeline[step][0] <= t) timeline[step++][1]();
    for (const r of runs.filter(r => r.doneAt <= now())) {
      runs.splice(runs.indexOf(r), 1);
      const p = pr(r.pr);
      if (p.state !== 'open') continue;
      p.ci = { state: 'passing', total: p.ci.total, failedChecks: [] };
      touch(p, { kind: 'ci', actor: 'github-actions[bot]', isBot: true, excerpt: `All ${p.ci.total} checks passing` });
    }
  }

  const startCi = p => {
    p.ci = { state: 'pending', total: p.ci.total || 1, failedChecks: [] };
    runs.push({ pr: p.id, doneAt: now() + ciSeconds * 1000 });
  };

  const actions = {
    'update-branch': p => {
      p.behindBy = 0;
      touch(p, { kind: 'push', actor: viewer, excerpt: `Merged ${p.baseRef} into ${p.headRef}` });
      startCi(p);
      return `Updated ${p.headRef} with ${p.baseRef}. CI is running.`;
    },
    'rerun-ci': p => {
      const n = p.ci.failedChecks.length;
      touch(p, { kind: 'ci', actor: viewer, excerpt: `Re-ran ${n} failed check${n === 1 ? '' : 's'}` });
      startCi(p);
      return `Re-running ${n} failed check${n === 1 ? '' : 's'} on #${p.number}.`;
    },
    merge: (p, { method }) => {
      p.state = 'merged';
      touch(p, { kind: 'merge', actor: viewer, excerpt: `Merged into ${p.baseRef} (${method})` });
      emit({ type: 'merged', subject: p.id, actor: viewer, title: `${viewer} merged #${p.number}`, body: p.title, url: p.url });
      for (const id of p.linkedIssues) if (issue(id)) moveIssue(id, 'Done', viewer, false);
      return `Merged #${p.number} into ${p.baseRef} (${method}).`;
    },
    reply: (p, { body }) => {
      comment(p, viewer, false, body.length > 140 ? `${body.slice(0, 139)}…` : body);
      return `Reply posted on #${p.number}.`;
    },
  };
  const FLAG = { 'update-branch': 'updateBranch', 'rerun-ci': 'rerunCi', merge: 'merge', reply: 'reply' };

  return {
    async getState() {
      advance();
      const out = structuredClone(data);
      out.generatedAt = iso();
      for (const p of out.pullRequests) p.allowed = allowedFor(p);
      return out;
    },

    async getEvents(sinceCursor) {
      advance();
      const after = Number(String(sinceCursor ?? '').replace(/^fx-/, '')) || 0;
      return { events: structuredClone(events.slice(after)), cursor: `fx-${events.length}` };
    },

    async runAction(name, args) {
      advance();
      const p = pr(args?.pr);
      if (!p) return { ok: false, message: `No pull request ${args?.pr} in the fixture.` };
      if (!actions[name]) return { ok: false, message: `Unknown action ${name}.` };
      if (!allowedFor(p)[FLAG[name]]) return { ok: false, message: `${name} is not allowed on #${p.number} right now.` };
      return { ok: true, message: actions[name](p, args) };
    },
  };
}
