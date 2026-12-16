// Turns dashboard events into macOS notifications: the spec's rules, burst collapsing, and the sender.
// Sender: terminal-notifier if installed (a click opens the PR), else osascript (no install; a click
// cannot open a URL). Text from GitHub goes in as arguments or stdin, never into a script or a shell.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';

// Notify on every type except ci_passed, never for your own actions. Bot events do notify.
export const shouldNotify = (ev, viewer) => ev.type !== 'ci_passed' && ev.actor !== viewer;

const NOUN = {
  comment: ['comment', 'comments'], review: ['review', 'reviews'], ci_failed: ['CI failure', 'CI failures'],
  ci_recovered: ['CI recovery', 'CI recoveries'], merged: ['merge', 'merges'], closed: ['closed PR', 'closed PRs'],
  review_requested: ['review request', 'review requests'], conflict: ['conflict', 'conflicts'],
  stale_branch: ['stale branch', 'stale branches'], issue_assigned: ['new issue', 'new issues'],
  issue_status_changed: ['board move', 'board moves'],
};

// A click may only open an https page on the GitHub host the PRs live on (when known). Anything else,
// such as file:, a custom scheme or a CI system's own link, opens the dashboard instead.
export function safeUrl(url, fallback, host) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && (!host || u.host === host) ? u.href : fallback;
  } catch { return fallback; }
}

function note(ev, dashboardUrl, host) {
  return { title: ev.title || ev.type, subtitle: ev.subject, message: ev.body || ev.title || ev.type, url: safeUrl(ev.url, dashboardUrl, host), group: ev.subject };
}

function summary(events, dashboardUrl) {
  const count = new Map();
  for (const e of events) count.set(e.type, (count.get(e.type) || 0) + 1);
  const parts = [...count].map(([t, n]) => `${n} ${(NOUN[t] || [t, t])[n === 1 ? 0 : 1]}`);
  return { title: `${events.length} updates on your pull requests`, subtitle: 'Open the dashboard', message: parts.join(', '), url: dashboardUrl, group: 'summary' };
}

// More than `max` notifying events within `windowMs` become one summary. Polls deliver events in batches,
// so a batch that takes the window over the limit is summarised; batches before it were already shown.
export function createNotifier({ send, dashboardUrl, now = Date.now, windowMs = 10_000, max = 3 }) {
  let recent = []; // times of notifying events still inside the window
  return {
    push(events, viewer, host) {
      const due = events.filter(e => shouldNotify(e, viewer));
      if (!due.length) return [];
      const t = now();
      recent = recent.filter(x => t - x < windowMs).concat(due.map(() => t));
      const notes = recent.length > max ? [summary(due, dashboardUrl)] : due.map(e => note(e, dashboardUrl, host));
      notes.forEach(send);
      return notes;
    },
  };
}

// Control characters go too: execFile refuses an argument that contains a NUL byte.
const clip = (s, n) => {
  const t = String(s ?? '').replace(/[\s\0-\x1f\x7f]+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

// osascript reads the text from argv; `--` stops a message that starts with "-" being read as an option.
export const osascriptArgs = n => ['-e', 'on run argv', '-e',
  'display notification (item 1 of argv) with title (item 2 of argv) subtitle (item 3 of argv)', '-e', 'end run',
  '--', clip(n.message, 240), clip(n.title, 100), clip(n.subtitle, 100)];

// Only -title, -subtitle, -open and -group; the message goes in on stdin. Never -execute, which runs a shell command.
// terminal-notifier reads arguments through NSUserDefaults: a value starting with [ ( { or " needs a backslash
// (its README), and a leading "-" gets a space so it cannot be read as an option (inferred).
const arg = s => /^[[({"]/.test(s) ? `\\${s}` : s.startsWith('-') ? ` ${s}` : s;
export const terminalNotifierArgs = n => ['-title', arg(clip(n.title, 100)), '-subtitle', arg(clip(n.subtitle, 100)),
  '-open', n.url, '-group', arg(clip(n.group || 'pr-dashboard', 100))];

// launchd's PATH does not include Homebrew, so look in both Homebrew locations.
export const TERMINAL_NOTIFIER = ['/opt/homebrew/bin/terminal-notifier', '/usr/local/bin/terminal-notifier'];

export function macSender(choice = 'auto', { run = execFile, log = console, paths = TERMINAL_NOTIFIER } = {}) {
  if (choice === 'off') return () => {};
  const tn = choice === 'osascript' ? null : paths.find(p => existsSync(p));
  if (choice === 'terminal-notifier' && !tn) log.warn('terminal-notifier not found; using osascript, so clicks will not open the PR');
  log.log(`Notifications: ${tn ? `terminal-notifier (${tn})` : 'osascript'}`);
  // execFile can also throw at once (bad arguments); a notification must never take the server down.
  const spawn = (cmd, args, done) => { try { return run(cmd, args, { timeout: 10_000 }, done); } catch (err) { done(err); } };
  const osascript = n => spawn('/usr/bin/osascript', osascriptArgs(n), err => {
    if (err) log.error(`Notification failed: ${err.message}`);
  });
  if (!tn) return osascript;
  // terminal-notifier exits non-zero when it is not allowed to notify (3), has no GUI session (4) or is refused (5):
  // fall back to osascript so the banner still shows, just without the click-to-open.
  return n => {
    const child = spawn(tn, terminalNotifierArgs(n), err => {
      if (!err) return;
      log.error(`terminal-notifier failed (${err.code ?? err.message}); using osascript. Try: ${tn} -diagnose`);
      osascript(n);
    });
    child?.stdin?.end(clip(n.message, 240));
  };
}
