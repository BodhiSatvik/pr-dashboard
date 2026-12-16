import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffState } from '../server.js';

const T0 = '2026-12-16T10:00:00Z';
const pr = (over = {}) => ({
  id: 'o/r#1', repo: 'o/r', number: 1, title: 'Fix it', url: 'https://github.example.com/o/r/pull/1', draft: false,
  state: 'open', createdAt: T0, updatedAt: T0, headRef: 'me/fix', baseRef: 'main', behindBy: 0, mergeable: 'clean',
  ci: { state: 'passing', total: 3, failedChecks: [] },
  review: { decision: 'review_required', approvals: 0, changesRequested: 0, pendingReviewers: [] },
  unresolvedThreads: 0, commentCount: 0,
  lastActivity: { kind: 'push', actor: 'me', isBot: false, at: T0, excerpt: 'Pushed 1 commit', url: '' },
  linkedIssues: [], allowed: { updateBranch: false, rerunCi: false, merge: false, reply: true },
  ...over,
});
const issue = (over = {}) => ({
  id: 'o/r#9', repo: 'o/r', number: 9, title: 'Bug', url: 'https://github.example.com/o/r/issues/9', state: 'open',
  labels: [], updatedAt: T0, board: { name: 'Board', status: 'Todo' }, linkedPrs: [], ...over,
});
const snap = (prs, issues = []) => ({ generatedAt: '2026-12-16T10:01:00Z', viewer: { login: 'me' }, pullRequests: prs, issues, boards: [], errors: [] });
const later = (minute, extra) => ({ at: `2026-12-16T10:0${minute}:00Z`, ...extra });
const types = events => events.map(e => e.type);

test('no change means no events', () => {
  assert.deepEqual(diffState(snap([pr()], [issue()]), snap([pr()], [issue()])), []);
});

test('a PR or issue seen for the first time is only news for issues (newly assigned)', () => {
  const events = diffState(snap([]), snap([pr()], [issue()]));
  assert.deepEqual(types(events), ['issue_assigned']);
});

test('CI going red is ci_failed, naming the failed checks and linking the PR, not the CI system', () => {
  const failing = { state: 'failing', total: 3, failedChecks: [{ name: 'lint', url: 'https://ci/1' }, { name: 'unit', url: 'https://ci/2' }] };
  const [e] = diffState(snap([pr()]), snap([pr({ ci: failing, lastActivity: { kind: 'ci', actor: 'github-actions[bot]', isBot: true, ...later(1), excerpt: 'x', url: '' } })]));
  assert.equal(e.type, 'ci_failed');
  assert.equal(e.body, 'lint, unit');
  assert.equal(e.url, 'https://github.example.com/o/r/pull/1');
  assert.equal(e.actor, 'github-actions[bot]');
  assert.equal(e.isBot, true);
});

test('failing, then pending, then passing is ci_recovered', () => {
  const settled = new Map();
  const failing = pr({ ci: { state: 'failing', total: 3, failedChecks: [{ name: 'unit', url: '' }] } });
  const pending = pr({ ci: { state: 'pending', total: 3, failedChecks: [] } });
  diffState(snap([pr()]), snap([failing]), settled);
  assert.deepEqual(diffState(snap([failing]), snap([pending]), settled), []);
  assert.deepEqual(types(diffState(snap([pending]), snap([pr()]), settled)), ['ci_recovered']);
});

test('pending to passing with no failure before is ci_passed', () => {
  const settled = new Map([['o/r#1', 'passing']]);
  const pending = pr({ ci: { state: 'pending', total: 3, failedChecks: [] } });
  assert.deepEqual(types(diffState(snap([pending]), snap([pr()]), settled)), ['ci_passed']);
});

test('failing straight to passing is ci_recovered', () => {
  const failing = pr({ ci: { state: 'failing', total: 3, failedChecks: [{ name: 'unit', url: '' }] } });
  assert.deepEqual(types(diffState(snap([failing]), snap([pr()]))), ['ci_recovered']);
});

test('changes requested is a review event by the reviewer, with their words', () => {
  const after = pr({
    review: { decision: 'changes_requested', approvals: 0, changesRequested: 1, pendingReviewers: [] },
    lastActivity: { kind: 'review', actor: 'ana', isBot: false, ...later(2), excerpt: 'Please split this', url: 'https://r/1' },
  });
  const events = diffState(snap([pr()]), snap([after]));
  assert.deepEqual(types(events), ['review']); // not also a comment
  assert.equal(events[0].actor, 'ana');
  assert.equal(events[0].title, 'ana requested changes on #1');
  assert.equal(events[0].body, 'Please split this');
});

test('a newly requested reviewer is review_requested', () => {
  const after = pr({ review: { decision: 'review_required', approvals: 0, changesRequested: 0, pendingReviewers: ['bo'] } });
  const [e] = diffState(snap([pr()]), snap([after]));
  assert.equal(e.type, 'review_requested');
  assert.match(e.title, /bo/);
});

test('becoming conflicting is conflict; staying conflicting is not news', () => {
  const conflicting = pr({ mergeable: 'conflicting' });
  assert.deepEqual(types(diffState(snap([pr()]), snap([conflicting]))), ['conflict']);
  assert.deepEqual(diffState(snap([conflicting]), snap([conflicting])), []);
});

test('crossing the stale threshold is stale_branch, once', () => {
  const stale = pr({ behindBy: 25 });
  assert.deepEqual(types(diffState(snap([pr({ behindBy: 19 })]), snap([stale]))), ['stale_branch']);
  assert.deepEqual(diffState(snap([stale]), snap([pr({ behindBy: 30 })])), []);
  assert.deepEqual(types(diffState(snap([pr({ behindBy: 5 })]), snap([pr({ behindBy: 6 })]), new Map(), 6)), ['stale_branch']);
});

test('open to merged is merged, by whoever merged it', () => {
  const merged = pr({ state: 'merged', lastActivity: { kind: 'merge', actor: 'mchen', isBot: false, ...later(3), excerpt: '', url: '' } });
  const [e] = diffState(snap([pr()]), snap([merged]));
  assert.equal(e.type, 'merged');
  assert.equal(e.actor, 'mchen');
});

test('open to closed is closed', () => {
  assert.deepEqual(types(diffState(snap([pr()]), snap([pr({ state: 'closed' })]))), ['closed']);
});

test('a new bot comment is a comment event marked as a bot', () => {
  const after = pr({ commentCount: 1, lastActivity: { kind: 'comment', actor: 'codecov[bot]', isBot: true, ...later(4), excerpt: 'Coverage 91%', url: 'https://c/1' } });
  const [e] = diffState(snap([pr()]), snap([after]));
  assert.deepEqual([e.type, e.actor, e.isBot, e.body, e.url], ['comment', 'codecov[bot]', true, 'Coverage 91%', 'https://c/1']);
});

test('an issue moving column is issue_status_changed with both columns', () => {
  const [e] = diffState(snap([], [issue()]), snap([], [issue({ board: { name: 'Board', status: 'In progress' } })]));
  assert.equal(e.type, 'issue_status_changed');
  assert.equal(e.body, 'Board: Todo to In progress');
});

test('every event carries the contract fields', () => {
  const after = pr({ ci: { state: 'failing', total: 3, failedChecks: [{ name: 'unit', url: 'https://ci/1' }] }, mergeable: 'conflicting' });
  for (const e of diffState(snap([pr()]), snap([after]))) {
    assert.deepEqual(Object.keys(e).sort(), ['actor', 'at', 'body', 'isBot', 'subject', 'title', 'type', 'url']);
  }
});
