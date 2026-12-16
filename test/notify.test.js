import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldNotify, createNotifier, safeUrl, osascriptArgs, terminalNotifierArgs, macSender } from '../notify.js';

const DASH = 'http://127.0.0.1:7353/';
const ev = (type, actor = 'ana', extra = {}) => ({ type, actor, isBot: false, subject: 'o/r#1', title: `${type} on #1`, body: 'b', url: 'https://github.example.com/o/r/pull/1', ...extra });

function setup() {
  let clock = 0;
  const sent = [];
  const n = createNotifier({ send: x => sent.push(x), dashboardUrl: DASH, now: () => clock });
  return { n, sent, tick: ms => { clock += ms; } };
}

test('rules: every type notifies except ci_passed; ci_recovered and bot comments do', () => {
  assert.equal(shouldNotify(ev('ci_passed'), 'me'), false);
  assert.equal(shouldNotify(ev('ci_recovered'), 'me'), true);
  assert.equal(shouldNotify(ev('comment', 'codecov[bot]', { isBot: true }), 'me'), true);
  for (const t of ['comment', 'review', 'ci_failed', 'merged', 'closed', 'review_requested', 'conflict', 'stale_branch', 'issue_assigned', 'issue_status_changed']) {
    assert.equal(shouldNotify(ev(t), 'me'), true, t);
  }
});

test('rules: never notify for your own actions', () => {
  const { n, sent } = setup();
  assert.equal(shouldNotify(ev('merged', 'me'), 'me'), false);
  n.push([ev('comment', 'me'), ev('merged', 'me')], 'me');
  assert.equal(sent.length, 0);
});

test('three events at once are three notifications, each opening its own URL', () => {
  const { n, sent } = setup();
  n.push([ev('comment'), ev('review'), ev('ci_failed')], 'me');
  assert.equal(sent.length, 3);
  assert.equal(sent[0].url, 'https://github.example.com/o/r/pull/1');
});

test('a burst of more than three in 10 s becomes one summary that opens the dashboard', () => {
  const { n, sent } = setup();
  n.push([ev('ci_failed'), ev('ci_failed'), ev('comment'), ev('merged')], 'me');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].title, '4 updates on your pull requests');
  assert.equal(sent[0].message, '2 CI failures, 1 comment, 1 merge');
  assert.equal(sent[0].url, DASH);
});

test('two then two within 10 s: the second pair is summarised', () => {
  const { n, sent, tick } = setup();
  n.push([ev('comment'), ev('review')], 'me');
  tick(9_000);
  n.push([ev('merged'), ev('conflict')], 'me');
  assert.deepEqual(sent.map(s => s.title), ['comment on #1', 'review on #1', '2 updates on your pull requests']);
});

test('two then two more than 10 s apart are four notifications', () => {
  const { n, sent, tick } = setup();
  n.push([ev('comment'), ev('review')], 'me');
  tick(10_000);
  n.push([ev('merged'), ev('conflict')], 'me');
  assert.equal(sent.length, 4);
});

test('silent events do not count towards a burst', () => {
  const { n, sent } = setup();
  n.push([ev('ci_passed'), ev('comment', 'me'), ev('merged', 'me'), ev('comment'), ev('review'), ev('ci_failed')], 'me');
  assert.equal(sent.length, 3);
});

test('only https links are opened; anything else opens the dashboard', () => {
  assert.equal(safeUrl('https://github.example.com/x', DASH), 'https://github.example.com/x');
  for (const bad of ['http://github.example.com/x', 'javascript:alert(1)', 'file:///Applications/Calculator.app', 'x-apple.systempreferences:', 'not a url', '']) {
    assert.equal(safeUrl(bad, DASH), DASH, bad);
  }
  const { n, sent } = setup();
  n.push([ev('comment', 'ana', { url: 'file:///etc/passwd' })], 'me');
  assert.equal(sent[0].url, DASH);
});

test('osascript gets the text as arguments after --, never inside the script', () => {
  const hostile = '" & do shell script "touch /tmp/pwned" & "';
  const args = osascriptArgs({ title: hostile, subtitle: '-s', message: '-e boom', url: DASH });
  const script = args.slice(0, args.indexOf('--')).join(' ');
  assert.ok(!script.includes('pwned') && !script.includes('boom'));
  assert.deepEqual(args.slice(args.indexOf('--') + 1), ['-e boom', hostile, '-s']);
});

test('terminal-notifier gets -open with the URL, never -execute or -message, and text cannot become an option', () => {
  const args = terminalNotifierArgs({ title: '-execute', subtitle: '[o/r#1]', message: '-open file:///x', url: 'https://github.example.com/p', group: 'o/r#1' });
  assert.ok(!args.includes('-execute') && !args.includes('-message'));
  assert.equal(args[args.indexOf('-open') + 1], 'https://github.example.com/p');
  assert.equal(args.filter(a => a === '-open').length, 1);
  assert.equal(args[args.indexOf('-title') + 1], ' -execute');
  assert.equal(args[args.indexOf('-subtitle') + 1], '\\[o/r#1]'); // NSUserDefaults escape from its README
  assert.ok(!args.some(a => a.includes('file:///x')), 'the message travels on stdin, not as an argument');
});

test('macSender: terminal-notifier when installed with the message on stdin, osascript otherwise or on failure, nothing when off', () => {
  const quiet = { log() {}, warn() {}, error() {} };
  const calls = [], stdin = [];
  const run = (cmd, args, opts, cb) => { calls.push(cmd); return { stdin: { end: m => stdin.push(m) } }; };
  const n = { title: 't', subtitle: 's', message: 'the body', url: DASH };
  macSender('auto', { run, log: quiet, paths: ['/nonexistent/terminal-notifier'] })(n);
  macSender('auto', { run, log: quiet, paths: [process.execPath] })(n); // any file that exists stands in for it
  macSender('osascript', { run, log: quiet, paths: [process.execPath] })(n);
  macSender('off', { run, log: quiet })(n);
  assert.deepEqual(calls, ['/usr/bin/osascript', process.execPath, '/usr/bin/osascript']);
  assert.deepEqual(stdin, ['the body']);
  // Exit code 3 means terminal-notifier is not allowed to notify: the same note goes out through osascript.
  const failing = (cmd, args, opts, cb) => {
    calls.push(cmd);
    if (cmd !== '/usr/bin/osascript') cb(Object.assign(new Error('exit 3'), { code: 3 }));
    return { stdin: { end() {} } };
  };
  macSender('auto', { run: failing, log: quiet, paths: [process.execPath] })(n);
  assert.deepEqual(calls.slice(-2), [process.execPath, '/usr/bin/osascript']);
});

test('control characters, NUL included, never reach osascript (execFile refuses NUL)', () => {
  const args = osascriptArgs({ title: 'a\u0000b', subtitle: 's\u0007', message: 'line\nnext\u0000', url: DASH });
  assert.ok(args.every(a => !/[\u0000-\u001f\u007f]/.test(a)));
  assert.equal(args.at(-3), 'line next');
});

test('with the GitHub host known, a click opens only that host', () => {
  assert.equal(safeUrl('https://github.example.com/o/r/pull/1', DASH, 'github.example.com'), 'https://github.example.com/o/r/pull/1');
  assert.equal(safeUrl('https://github.example.com.evil.example/login', DASH, 'github.example.com'), DASH);
  assert.equal(safeUrl('https://ci.example.com/run/1', DASH, 'github.example.com'), DASH);
  const { n, sent } = setup();
  n.push([ev('ci_failed', 'bot', { url: 'https://lookalike.example/login' })], 'me', 'github.example.com');
  assert.equal(sent[0].url, DASH);
});

test('a sender that throws at once is logged, not thrown', () => {
  const errors = [];
  const log = { log() {}, warn() {}, error: m => errors.push(m) };
  const run = () => { throw new TypeError('The argument must be a string without null bytes'); };
  assert.doesNotThrow(() => macSender('osascript', { run, log })({ title: 't', subtitle: 's', message: 'm', url: DASH }));
  assert.doesNotThrow(() => macSender('auto', { run, log, paths: [process.execPath] })({ title: 't', subtitle: 's', message: 'm', url: DASH }));
  assert.ok(errors.length >= 2);
});
