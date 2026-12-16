import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import createProvider, { allowedFor } from '../providers/fixture.js';

function clock() {
  let t = Date.parse('2026-12-16T15:00:00Z');
  return { now: () => t, tick: seconds => { t += seconds * 1000; } };
}

test('starts with 12 PRs, 9 issues on 2 boards and 16 history events, dated now', async () => {
  const c = clock();
  const p = createProvider({ now: c.now });
  const s = await p.getState();
  assert.deepEqual([s.pullRequests.length, s.issues.length, s.boards.length], [12, 9, 2]);
  assert.equal(s.generatedAt, new Date(c.now()).toISOString());
  const { events, cursor } = await p.getEvents();
  assert.equal(events.length, 16);
  assert.equal(cursor, 'fx-16');
  assert.ok(events.every(e => Date.parse(e.at) <= c.now()));
});

test('the allowed flags in the data file match the rules the provider applies', () => {
  const raw = JSON.parse(readFileSync(new URL('../providers/fixture-data/state.json', import.meta.url), 'utf8'));
  for (const pr of raw.pullRequests) assert.deepEqual(allowedFor(pr), pr.allowed, pr.id);
});

test('timeline: CI fails at 20 s, a bot comments at 45 s, a merge at 70 s, a burst at 90 s, your comment at 110 s', async () => {
  const c = clock();
  const p = createProvider({ now: c.now });
  let { cursor } = await p.getEvents();
  const after = async seconds => {
    c.tick(seconds);
    const r = await p.getEvents(cursor);
    cursor = r.cursor;
    return r.events.map(e => `${e.type} ${e.subject.split('/')[1]} ${e.actor}`);
  };
  assert.deepEqual(await after(19), []);
  assert.deepEqual(await after(1), ['ci_failed checkout-web#5530 github-actions[bot]']);
  assert.deepEqual(await after(25), ['comment design-system#771 deploy-preview[bot]']);
  assert.deepEqual(await after(25), ['merged edge-gateway#412 priya-n', 'issue_status_changed edge-gateway#398 github-project-automation[bot]']);
  assert.equal((await after(20)).length, 5);
  assert.deepEqual(await after(20), ['comment data-pipeline#358 tkowalski']);
  assert.equal((await p.getState()).pullRequests.find(x => x.number === 412).state, 'merged');
});

test('re-running CI goes pending, then passing after ciSeconds', async () => {
  const c = clock();
  const p = createProvider({ now: c.now, ciSeconds: 15 });
  const id = 'tessellate/payments-api#2184';
  assert.equal((await p.runAction('rerun-ci', { pr: id })).ok, true);
  const ci = async () => (await p.getState()).pullRequests.find(x => x.id === id).ci.state;
  assert.equal(await ci(), 'pending');
  c.tick(15);
  assert.equal(await ci(), 'passing');
});

test('the provider refuses what the flags forbid, too', async () => {
  const p = createProvider({ now: clock().now });
  assert.equal((await p.runAction('merge', { pr: 'tessellate/payments-api#2184', method: 'squash' })).ok, false);
  assert.equal((await p.runAction('reply', { pr: 'nobody/else#1', body: 'hi' })).ok, false);
});

test('merging closes the linked issue, both as your own action', async () => {
  const p = createProvider({ now: clock().now });
  const { cursor } = await p.getEvents();
  assert.equal((await p.runAction('merge', { pr: 'tessellate/edge-gateway#412', method: 'squash' })).ok, true);
  const { events } = await p.getEvents(cursor);
  assert.deepEqual(events.map(e => [e.type, e.actor]), [['merged', 'tkowalski'], ['issue_status_changed', 'tkowalski']]);
  assert.equal((await p.getState()).issues.find(i => i.number === 398).board.status, 'Done');
});
