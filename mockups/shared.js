// Shared by mock-ups A, B and C: fixture loading, PR grouping, time, theme, keys, confirm dialog.
// Mock-up only: nothing here sends a request. A confirmed action is described on screen instead.

export const params = new URLSearchParams(location.search);
const STALE_BEHIND = 20; // shortcut: fixed "stale branch" threshold; becomes a server setting in Phase 2

export const GROUPS = [
  ['needs', 'Needs you'], ['waiting', 'Waiting'], ['ready', 'Ready'], ['draft', 'Draft'], ['done', 'Merged or closed'],
];

export const ACTIONS = [
  { key: 'u', id: 'update-branch', flag: 'updateBranch', label: 'Update branch' },
  { key: 'r', id: 'rerun-ci', flag: 'rerunCi', label: 'Re-run failed' },
  { key: 'm', id: 'merge', flag: 'merge', label: 'Merge' },
  { key: 'c', id: 'reply', flag: 'reply', label: 'Reply' },
];

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

// ?state=loading|empty|error|stale previews the non-happy states. ?theme=light|dark forces a theme.
export async function load() {
  const mode = params.get('state') || 'live';
  if (mode === 'loading') return new Promise(() => {});
  const get = u => fetch(u).then(r => { if (!r.ok) throw new Error(`${u}: HTTP ${r.status}`); return r.json(); });
  const [state, feed] = await Promise.all([get('../fixture.json'), get('../events.json')]);
  const delta = Date.now() - Date.parse(state.generatedAt); // re-date so "3m ago" reads the same any day
  shift(state, delta); shift(feed, delta);
  const now = new Date().toISOString();
  if (mode === 'empty') { state.pullRequests = []; state.issues = []; feed.events = []; }
  if (mode === 'error') {
    Object.assign(state, { pullRequests: [], issues: [], boards: [] }); feed.events = [];
    state.errors.push({ source: 'github', at: now,
      message: 'gh is not logged in to github.example.com. Run gh auth login --hostname github.example.com, then reload.' });
  }
  if (mode === 'stale') {
    state.generatedAt = new Date(Date.now() - 7 * 60e3).toISOString();
    state.errors.push({ source: 'github', at: now, message: 'gh api graphql returned HTTP 502 on the last 7 polls. Retrying every 60 s.' });
  }
  return { state, events: feed.events.reverse(), mode };
}

function shift(o, d) {
  if (!o || typeof o !== 'object') return;
  for (const k of Object.keys(o)) {
    if ((k === 'at' || k.endsWith('At')) && typeof o[k] === 'string') o[k] = new Date(Date.parse(o[k]) + d).toISOString();
    else shift(o[k], d);
  }
}

// What puts a PR in "Needs you", in the order they are worked on.
export function reasons(pr) {
  const r = [];
  if (pr.ci.state === 'failing') r.push(`CI failing: ${pr.ci.failedChecks.map(c => c.name).join(', ')}`);
  if (pr.review.decision === 'changes_requested') r.push('Changes requested');
  if (pr.mergeable === 'conflicting') r.push(`Conflicts with ${pr.baseRef}`);
  if (pr.behindBy >= STALE_BEHIND) r.push(`${pr.behindBy} commits behind ${pr.baseRef}`);
  return r;
}
const severity = pr => pr.ci.state === 'failing' ? 0 : pr.review.decision === 'changes_requested' ? 1 : pr.mergeable === 'conflicting' ? 2 : 3;

export function waitingOn(pr) {
  const w = [];
  if (pr.ci.state === 'pending') w.push('CI');
  if (pr.review.decision === 'review_required') w.push(pr.review.pendingReviewers.join(', ') || 'a reviewer');
  if (pr.mergeable === 'unknown') w.push('the mergeability check');
  return w;
}

export function groupOf(pr) {
  if (pr.state !== 'open') return 'done';
  if (pr.draft) return 'draft';
  if (reasons(pr).length) return 'needs';
  return waitingOn(pr).length ? 'waiting' : 'ready';
}

// One line saying why a PR sits in its group.
export function summary(pr) {
  const g = groupOf(pr);
  if (g === 'needs') return reasons(pr).join('; ');
  if (g === 'waiting') return `Waiting on ${waitingOn(pr).join(' and ')}`;
  if (g === 'ready') return `Ready to merge into ${pr.baseRef}`;
  if (g === 'draft') return pr.ci.state === 'failing' ? `Draft; CI failing: ${pr.ci.failedChecks.map(c => c.name).join(', ')}` : 'Draft';
  return `${pr.state === 'merged' ? 'Merged' : 'Closed'} by ${pr.lastActivity.actor}`;
}

// Open PRs by group. "Needs you" in a fixed order (CI, changes, conflict, stale), then newest activity first.
export function grouped(prs) {
  const out = Object.fromEntries(GROUPS.map(([k]) => [k, []]));
  for (const pr of prs) out[groupOf(pr)].push(pr);
  const recent = (a, b) => Date.parse(b.lastActivity.at) - Date.parse(a.lastActivity.at);
  for (const k in out) out[k].sort(k === 'needs' ? (a, b) => severity(a) - severity(b) || recent(a, b) : recent);
  return out;
}

// Bots show as their name plus a "bot" tag, so "[bot]" is dropped from the login.
export const actorName = a => (a.isBot ? a.actor.replace(/\[bot\]$/, '') : a.actor) || 'GitHub';

export const ciText = pr => ({
  failing: `${pr.ci.failedChecks.length} of ${pr.ci.total} failed`, pending: `${pr.ci.total} running`,
  passing: `${pr.ci.total} passed`, none: 'No checks',
})[pr.ci.state];

export const reviewText = pr => ({
  approved: `Approved (${pr.review.approvals})`, changes_requested: 'Changes requested',
  review_required: pr.review.approvals ? `Review required (${pr.review.approvals} approved)` : 'Review required', none: 'No review',
})[pr.review.decision];

// 12 px status glyphs. Shape carries the meaning as well as colour; the text next to them says it again.
export const icon = {
  failing: '<svg class="i i-failing" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  passing: '<svg class="i i-passing" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6.5l2.3 2.3L9.5 3.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  pending: '<svg class="i i-pending" viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="17 8"/></svg>',
  none: '<svg class="i i-none" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 6h6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
};

export function whyNot(pr, a) {
  if (pr.allowed[a.flag]) return '';
  if (pr.state !== 'open') return `#${pr.number} is ${pr.state}`;
  if (a.flag === 'updateBranch') return pr.mergeable === 'conflicting' ? 'Has conflicts; resolve them locally' : `Already up to date with ${pr.baseRef}`;
  if (a.flag === 'rerunCi') return 'No failed checks';
  if (a.flag === 'merge') {
    const miss = [pr.draft && 'still a draft', pr.review.decision !== 'approved' && 'needs approval',
      pr.ci.state !== 'passing' && 'CI not green', pr.mergeable === 'conflicting' && 'has conflicts',
      pr.behindBy >= STALE_BEHIND && 'branch out of date'].filter(Boolean).join(', ') || 'blocked by branch rules';
    return miss[0].toUpperCase() + miss.slice(1);
  }
  return 'Not allowed for this PR';
}

export function ago(iso) {
  const s = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

export const clockTime = iso => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
// Time today, weekday and time before that.
export const when = iso => new Date(iso).toDateString() === new Date().toDateString() ? clockTime(iso)
  : `${new Date(iso).toLocaleDateString([], { weekday: 'short' })} ${clockTime(iso)}`;

// Calls draw(secondsSinceLastPoll) every second; fakes a successful poll every 60 s (not in the stale preview).
export function clock(state, mode, draw) {
  const tick = () => draw(Math.max(0, Math.floor((Date.now() - Date.parse(state.generatedAt)) / 1000)));
  tick(); setInterval(tick, 1000);
  if (mode !== 'stale') setInterval(() => { state.generatedAt = new Date().toISOString(); }, 60e3);
}

// The spec's notification rules, so each mock-up can show which events would raise a macOS banner.
export function notifyKind(ev, viewer) {
  if (ev.actor === viewer) return 'self';
  if (ev.type === 'ci_passed') return 'page';
  return 'notify';
}
export const NOTIFY_TEXT = { notify: 'Banner', page: 'Page only', self: 'Yours, silent' };

// Tab title and favicon count only "Needs you" (Graphite's badge setting, GitLab's active-only total).
export function badge(n, title) {
  document.title = n ? `(${n}) ${title}` : title;
  const link = document.querySelector('link[rel=icon]') || document.head.appendChild(Object.assign(document.createElement('link'), { rel: 'icon' }));
  link.href = 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="5" fill="${n ? '#c93400' : '#8e8e93'}"/><text x="16" y="23" font-family="Helvetica" font-size="19" font-weight="700" fill="#fff" text-anchor="middle">${n}</text></svg>`);
}

export function theme() {
  const order = ['system', 'light', 'dark'];
  let t = params.get('theme') || localStorage.getItem('theme') || 'system';
  const btn = document.querySelector('[data-theme-toggle]');
  const apply = () => { document.documentElement.dataset.theme = t; if (btn) btn.textContent = `Theme: ${t}`; };
  btn?.addEventListener('click', () => { t = order[(order.indexOf(t) + 1) % 3]; localStorage.setItem('theme', t); apply(); });
  apply();
}

export function previewSelect() {
  const sel = document.querySelector('[data-preview]');
  if (!sel) return;
  sel.value = params.get('state') || 'live';
  sel.onchange = () => { sel.value === 'live' ? params.delete('state') : params.set('state', sel.value); location.search = params; };
}

export function announce(msg) {
  const el = document.querySelector('[data-status]');
  if (el) el.textContent = msg;
}

let dlg;
function dialog() {
  dlg ??= document.body.appendChild(document.createElement('dialog'));
  dlg.className = 'confirm';
  return dlg;
}

// Confirm dialog naming the exact action and PR. Resolves to the request body, or null if cancelled.
export function confirmAction(pr, a, viewer) {
  const d = dialog();
  const n = `#${pr.number}`;
  const checks = pr.ci.failedChecks.map(c => c.name);
  const copy = {
    'update-branch': [`Update the branch of ${n}?`, `Brings ${pr.behindBy} commit${pr.behindBy === 1 ? '' : 's'} from ${pr.baseRef} into ${pr.headRef} on GitHub. CI runs again.`, `Update ${n}`],
    'rerun-ci': [`Re-run ${checks.length} failed check${checks.length === 1 ? '' : 's'} on ${n}?`, `Re-runs ${checks.join(' and ')}. Passing checks are left alone.`, `Re-run ${checks.length} check${checks.length === 1 ? '' : 's'}`],
    'merge': [`Merge ${n} into ${pr.baseRef}?`, `Merges ${pr.headRef} into ${pr.baseRef}. You cannot undo this from the dashboard.`, `Merge ${n}`],
    'reply': [`Reply on ${n}`, `Posts as ${viewer}. Everyone who can see ${pr.repo} can read it.`, 'Post reply'],
  }[a.id];
  const extra = a.id === 'merge'
    ? `<fieldset class="confirm-method"><legend>Merge method</legend>${['squash', 'merge', 'rebase'].map((m, i) =>
        `<label><input type="radio" name="method" value="${m}"${i ? '' : ' checked'}> ${{ squash: 'Squash', merge: 'Merge commit', rebase: 'Rebase' }[m]}</label>`).join('')}</fieldset>`
    : a.id === 'reply' ? '<label class="confirm-body">Comment <textarea name="body" rows="5" required placeholder="Write a reply…"></textarea></label><p class="confirm-hint">⌘ Enter posts</p>' : '';
  d.innerHTML = `<form method="dialog">
    <h2>${esc(copy[0])}</h2>
    <p class="confirm-pr"><span translate="no">${esc(pr.repo)}</span> ${esc(n)}: ${esc(pr.title)}</p>
    <p class="confirm-detail">${esc(copy[1])}</p>
    ${extra}
    <p class="confirm-request">Sends <code translate="no">POST /api/actions/${a.id}</code></p>
    <div class="confirm-buttons"><button value="cancel" formnovalidate>Cancel</button><button value="ok" class="confirm-go${a.id === 'merge' ? ' danger' : ''}">${esc(copy[2])}</button></div>
  </form>`;
  const ta = d.querySelector('textarea');
  if (ta) ta.onkeydown = e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); d.querySelector('.confirm-go').click(); } };
  return new Promise(resolve => {
    d.onclose = () => {
      if (d.returnValue !== 'ok') return resolve(null);
      const f = d.querySelector('form'), body = { pr: pr.id };
      if (a.id === 'merge') body.method = f.method.value;
      if (a.id === 'reply') body.body = f.body.value;
      resolve(body);
    };
    d.returnValue = '';
    d.showModal();
    (ta || d.querySelector('button[value=cancel]')).focus();
  });
}

// Runs an action through the confirm dialog, then says what the real app would send.
export async function act(pr, a, viewer) {
  const why = whyNot(pr, a);
  if (why) return announce(`${a.label} is not available on #${pr.number}. ${why}.`);
  const body = await confirmAction(pr, a, viewer);
  announce(body ? `Mock-up, nothing sent. The app would POST /api/actions/${a.id} ${JSON.stringify(body)}`
                : `Cancelled. Nothing was sent for #${pr.number}.`);
}

const HELP = [['j or ↓', 'Next item'], ['k or ↑', 'Previous item'], ['Enter', 'Open the item'], ['u', 'Update branch'],
  ['r', 'Re-run failed checks'], ['m', 'Merge'], ['c', 'Reply'], ['t', 'Switch theme'], ['?', 'Show this list'], ['Esc', 'Close a dialog']];

export function showHelp() {
  const d = dialog();
  d.innerHTML = `<form method="dialog"><h2>Keyboard shortcuts</h2><dl class="keys">${HELP.map(([k, v]) =>
    `<dt><kbd>${k}</kbd></dt><dd>${v}</dd>`).join('')}</dl><div class="confirm-buttons"><button value="ok">Close</button></div></form>`;
  d.onclose = null;
  d.showModal();
}

// j/k and arrows move between [data-row] elements; letters act on the focused PR; onKey gets anything else.
export function keyNav({ onOpen, onAction, onKey }) {
  addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.target.closest('input, textarea, select, dialog')) return;
    const rows = [...document.querySelectorAll('[data-row]')].filter(r => r.offsetParent);
    const i = rows.indexOf(document.activeElement?.closest('[data-row]'));
    const k = e.key;
    if (k === 'j' || k === 'ArrowDown') { rows[Math.min(i + 1, rows.length - 1)]?.focus(); e.preventDefault(); }
    else if (k === 'k' || k === 'ArrowUp') { rows[Math.max(i - 1, 0)]?.focus(); e.preventDefault(); }
    else if (k === '?') showHelp();
    else if (k === 't') document.querySelector('[data-theme-toggle]')?.click();
    else if (i >= 0 && (k === 'Enter' || k === 'o') && e.target === rows[i]) { e.preventDefault(); onOpen(rows[i]); }
    else if (i >= 0 && rows[i].dataset.pr && ACTIONS.some(x => x.key === k)) { e.preventDefault(); onAction(rows[i].dataset.pr, ACTIONS.find(x => x.key === k)); }
    else onKey?.(k, e);
  });
}
