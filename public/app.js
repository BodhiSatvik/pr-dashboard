// Dashboard page: reads /api/state, follows /api/events/stream, and sends confirmed actions with the token.
// No framework and no build step. Everything shown comes from the server; text is escaped before it is inserted.
const $ = s => document.querySelector(s);
const meta = name => document.querySelector(`meta[name="${name}"]`)?.content;
const TOKEN = meta('dashboard-token');
const POLL = Number(meta('dashboard-poll')) || 60;
const STALE_BEHIND = Number(meta('dashboard-stale')) || 20;
const STALE_AFTER = Math.max(3 * POLL + 10, 30); // seconds without a fresh poll before the data counts as stale
const params = new URLSearchParams(location.search);

const GROUPS = [['needs', 'Needs you'], ['waiting', 'Waiting'], ['ready', 'Ready'], ['draft', 'Draft'], ['done', 'Merged or closed']];
const ACTIONS = [
  { key: 'u', id: 'update-branch', flag: 'updateBranch', label: 'Update branch', short: 'Update', busy: 'Updating' },
  { key: 'r', id: 'rerun-ci', flag: 'rerunCi', label: 'Re-run failed', short: 'Re-run', busy: 'Re-running' },
  { key: 'm', id: 'merge', flag: 'merge', label: 'Merge', short: 'Merge', busy: 'Merging' },
  { key: 'c', id: 'reply', flag: 'reply', label: 'Reply', short: 'Reply', busy: 'Posting' },
];
const KIND = { comment: 'commented', review: 'reviewed', push: 'pushed', ci: 'CI run', merge: 'merged', other: 'updated' };
const NOTIFY_TEXT = { notify: 'Notification', page: 'Page only', self: 'Your action' }; // the rule, not a record of what was sent
const sentence = s => { s = String(s ?? '').trim(); return s && !/[.!?]$/.test(s) ? `${s}.` : s; };

let state = null, events = [], cursor = '', boot = '', selected = params.get('item'), connected = true;
const byId = new Map();
const changed = new Set(); // subjects with new events, highlighted on the next render

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
// Links from GitHub data (a CI system sets its own check URLs) are only rendered if they are http(s).
const href = u => { try { return /^https?:$/.test(new URL(u).protocol) ? esc(u) : '#'; } catch { return '#'; } };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// ---- what a PR needs (same rules as the Phase 1 mock-ups) ----

function reasons(pr) {
  const r = [];
  if (pr.ci.state === 'failing') r.push(`CI failing: ${pr.ci.failedChecks.map(c => c.name).join(', ')}`);
  if (pr.review.decision === 'changes_requested') r.push('Changes requested');
  if (pr.mergeable === 'conflicting') r.push(`Conflicts with ${pr.baseRef}`);
  if (pr.behindBy >= STALE_BEHIND) r.push(`${pr.behindBy} commits behind ${pr.baseRef}`);
  return r;
}
const severity = pr => pr.ci.state === 'failing' ? 0 : pr.review.decision === 'changes_requested' ? 1 : pr.mergeable === 'conflicting' ? 2 : 3;

function waitingOn(pr) {
  const w = [];
  if (pr.ci.state === 'pending') w.push('CI');
  if (pr.review.decision === 'review_required') w.push(pr.review.pendingReviewers.join(', ') || 'a reviewer');
  if (pr.mergeable === 'unknown') w.push('the mergeability check');
  return w;
}

function groupOf(pr) {
  if (pr.state !== 'open') return 'done';
  if (pr.draft) return 'draft';
  if (reasons(pr).length) return 'needs';
  return waitingOn(pr).length ? 'waiting' : 'ready';
}

function summary(pr) {
  const g = groupOf(pr);
  if (g === 'needs') return reasons(pr).join('; ');
  if (g === 'waiting') return `Waiting on ${waitingOn(pr).join(' and ')}`;
  if (g === 'ready') return `Ready to merge into ${pr.baseRef}`;
  if (g === 'draft') return pr.ci.state === 'failing' ? `Draft; CI failing: ${pr.ci.failedChecks.map(c => c.name).join(', ')}` : 'Draft';
  return `${pr.state === 'merged' ? 'Merged' : 'Closed'} by ${pr.lastActivity.actor}`;
}

function grouped(prs) {
  const out = Object.fromEntries(GROUPS.map(([k]) => [k, []]));
  for (const pr of prs) out[groupOf(pr)].push(pr);
  const recent = (a, b) => Date.parse(b.lastActivity.at) - Date.parse(a.lastActivity.at);
  for (const k in out) out[k].sort(k === 'needs' ? (a, b) => severity(a) - severity(b) || recent(a, b) : recent);
  return out;
}

const ciText = pr => ({ failing: `${pr.ci.failedChecks.length} of ${pr.ci.total} failed`, pending: `${pr.ci.total} running`,
  passing: `${pr.ci.total} passed`, none: 'No checks' })[pr.ci.state];
const reviewText = pr => ({ approved: `Approved (${pr.review.approvals})`, changes_requested: 'Changes requested',
  review_required: pr.review.approvals ? `Review required (${pr.review.approvals} approved)` : 'Review required', none: 'No review' })[pr.review.decision];
const actorName = a => (a.isBot ? String(a.actor).replace(/\[bot\]$/, '') : a.actor) || 'GitHub';

const icon = {
  failing: '<svg class="i i-failing" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  passing: '<svg class="i i-passing" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6.5l2.3 2.3L9.5 3.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  pending: '<svg class="i i-pending" viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="17 8"/></svg>',
  none: '<svg class="i i-none" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 6h6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
};

function whyNot(pr, a) {
  if (pr.allowed?.[a.flag]) return '';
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

function primary(pr) {
  if (pr.ci.state === 'failing' && pr.allowed?.rerunCi) return 'rerun-ci';
  if (pr.review.decision === 'changes_requested') return 'reply';
  if (pr.behindBy >= STALE_BEHIND && pr.allowed?.updateBranch) return 'update-branch';
  return pr.allowed?.merge ? 'merge' : '';
}

// ---- time ----

function ago(iso) {
  const s = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}
const clockTime = iso => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const when = iso => new Date(iso).toDateString() === new Date().toDateString() ? clockTime(iso)
  : `${new Date(iso).toLocaleDateString([], { weekday: 'short' })} ${clockTime(iso)}`;

// ---- events and the bell ----

const notifyKind = ev => ev.actor === state?.viewer?.login ? 'self' : ev.type === 'ci_passed' ? 'page' : 'notify';
const seq = id => { const [b, n] = String(id || '').split('-'); return { b, n: Number(n) || 0 }; };
function isNew(ev) {
  const seen = seq(localStorage.getItem('seen')), e = seq(ev.id);
  return e.b === seen.b && e.n > seen.n;
}

async function getJSON(url) {
  const r = await fetch(url, { headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error(`${url} answered HTTP ${r.status}`);
  return r.json();
}

async function loadEvents() {
  const r = await getJSON('/api/events');
  events = r.events.reverse(); // newest first
  cursor = r.cursor;
  boot = seq(cursor).b;
  // First visit, or the server restarted: what it already had is history, not news.
  if (seq(localStorage.getItem('seen')).b !== boot) localStorage.setItem('seen', cursor);
  renderBell();
}

function connect() {
  const es = new EventSource(`/api/events/stream?since=${encodeURIComponent(cursor)}`);
  es.addEventListener('activity', e => {
    const ev = JSON.parse(e.data);
    if (seq(ev.id).b !== boot) { es.close(); loadEvents().then(connect, () => setTimeout(connect, 3000)); return; }
    if (events.some(x => x.id === ev.id)) return;
    events.unshift(ev);
    cursor = ev.id;
    changed.add(ev.subject);
    if ($('#activity').matches(':popover-open')) { renderFeed(); localStorage.setItem('seen', cursor); }
    renderBell();
  });
  es.addEventListener('state', () => refresh());
  es.onopen = () => { if (!connected) refresh(); online(true); };
  es.onerror = () => online(false); // EventSource reconnects by itself
}

function online(ok) { connected = ok; drawUpdated(); }

function renderBell() {
  const fresh = events.filter(e => isNew(e) && notifyKind(e) === 'notify');
  $('#dot').hidden = !fresh.length;
  $('#bell').setAttribute('aria-label', fresh.length ? `Activity, ${fresh.length} new` : 'Activity');
}

function renderFeed() {
  $('#activity-count').textContent = plural(events.length, 'event');
  $('#feed').innerHTML = events.length ? events.map(ev => {
    const k = notifyKind(ev);
    const target = byId.has(ev.subject) ? itemLink(ev.subject, ev.title) : `<a href="${href(ev.url)}" target="_blank" rel="noopener noreferrer">${esc(ev.title)}</a>`;
    return `<li class="${isNew(ev) ? 'new' : ''}"><time datetime="${esc(ev.at)}">${when(ev.at)}</time><p>${target}</p>
      ${ev.body ? `<p class="eb">${esc(ev.body)}</p>` : ''}<p class="k k-${k}">${isNew(ev) ? 'New. ' : ''}${NOTIFY_TEXT[k]}</p></li>`;
  }).join('') : '<li><p>No activity yet. Changes appear here as the dashboard finds them.</p></li>';
}

// ---- state and rendering ----

async function refresh() {
  try {
    state = await getJSON('/api/state');
    online(true);
  } catch (e) {
    online(false);
    if (!state) unreachable(e);
    return;
  }
  // Numbers are interpolated unescaped below, so make sure they are numbers.
  for (const x of [...state.pullRequests, ...state.issues]) x.number = Number(x.number) || 0;
  for (const p of state.pullRequests) {
    for (const k of ['behindBy', 'unresolvedThreads', 'commentCount']) p[k] = Number(p[k]) || 0;
    p.ci.total = Number(p.ci.total) || 0;
    p.review.approvals = Number(p.review.approvals) || 0;
  }
  byId.clear();
  for (const x of [...state.pullRequests, ...state.issues]) byId.set(x.id, x);
  if (!byId.has(selected)) {
    const g = grouped(state.pullRequests);
    selected = (g.needs[0] || g.waiting[0] || state.pullRequests[0] || state.issues[0])?.id;
  }
  const host = [...byId.values()].map(x => { try { return new URL(x.url).host; } catch { return ''; } }).find(Boolean);
  $('#who').textContent = state.viewer?.login ? `${state.viewer.login}${host ? ` on ${host}` : ''}` : '';
  render();
}

function unreachable(e) {
  $('#list').removeAttribute('aria-busy');
  $('#list').innerHTML = `<div class="state"><h2>Cannot reach the dashboard server</h2><p>${esc(e.message)}</p>
    <p>Check that <code>node server.js</code> is still running. This page reconnects on its own.</p></div>`;
}

function drawUpdated() {
  const el = $('#upd');
  if (!connected) { el.textContent = 'Reconnecting to the dashboard server…'; el.classList.add('stale'); return; }
  if (!state?.generatedAt) { el.textContent = state ? 'Nothing loaded yet' : 'Loading…'; el.classList.toggle('stale', !!state); return; }
  const s = Math.max(0, Math.floor((Date.now() - Date.parse(state.generatedAt)) / 1000));
  el.textContent = `Updated ${s < 60 ? `${s} s` : `${Math.floor(s / 60)} min`} ago${s >= STALE_AFTER ? ', data may be out of date' : ''}`;
  el.classList.toggle('stale', s >= STALE_AFTER);
}

function badge(n) {
  const title = 'Pull requests and issues';
  document.title = n ? `(${n}) ${title}` : title;
  const link = document.querySelector('link[rel=icon]') || document.head.appendChild(Object.assign(document.createElement('link'), { rel: 'icon' }));
  link.href = 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="5" fill="${n ? '#c93400' : '#8e8e93'}"/><text x="16" y="23" font-family="Helvetica" font-size="19" font-weight="700" fill="#fff" text-anchor="middle">${n}</text></svg>`);
}

function render() {
  const list = $('#list');
  list.removeAttribute('aria-busy');
  const g = grouped(state.pullRequests);
  badge(g.needs.length);
  nav(g);
  const hasData = state.pullRequests.length || state.issues.length;
  $('#banner').hidden = !state.errors.length;
  $('#banner').innerHTML = state.errors.map(er => `<p><strong>${esc(er.source.charAt(0).toUpperCase() + er.source.slice(1))} failed.</strong> ${esc(sentence(er.message))}${hasData
    ? ' The list shows the last data that loaded.' : ''} It retries every ${POLL} s.</p>`).join('');
  drawUpdated();
  if (!hasData) {
    list.innerHTML = state.generatedAt
      ? `<div class="state"><h2>No open pull requests and no assigned issues</h2><p>Pull requests you open, and issues assigned to you on your boards, appear here within ${POLL} seconds.</p></div>`
      : `<div class="state"><h2>Nothing loaded from GitHub yet</h2><p>The dashboard is running, but the provider failed. The banner above says why. Fix that and this page fills in on the next poll.</p></div>`;
    $('#pane').innerHTML = '<p class="where">Nothing to show.</p>';
    return;
  }
  const focusId = document.activeElement?.closest?.('#list [data-row]')?.dataset.id;
  list.innerHTML = GROUPS.map(([k, label]) => group(k, label, g[k])).join('') + state.boards.map(board).join('');
  if (focusId) document.querySelector(`#list [data-id="${CSS.escape(focusId)}"]`)?.focus({ preventScroll: true });
  changed.clear();
  renderPane();
}

function nav(g) {
  const prs = GROUPS.filter(([k]) => g[k].length || k === 'needs').map(([k, label]) =>
    `<a href="#g-${k}"${k === 'needs' && g[k].length ? ' class="hot"' : ''}><span class="mark g-${k}" aria-hidden="true"></span>${label}<span class="num">${g[k].length}</span></a>`);
  const boards = state.boards.map((b, i) =>
    `<a href="#board-${i}">${esc(b.name)}<span class="num">${state.issues.filter(x => x.board?.name === b.name && x.state === 'open').length}</span></a>`);
  $('#side').innerHTML = `<h2>Pull requests</h2>${prs.join('')}${boards.length ? `<h2>Boards</h2>${boards.join('')}` : ''}`;
  $('#jump').innerHTML = prs.filter(a => !a.includes('#g-done')).join('') + boards.join('');
}

function group(k, label, items) {
  if (!items.length && k !== 'needs') return '';
  return `<section class="g-${k}" id="g-${k}" aria-label="${label}"><h2>${label}<span class="num">${items.length}</span></h2>
    ${items.length ? `<ul>${items.map(row).join('')}</ul>` : '<p class="none">Nothing needs you right now.</p>'}</section>`;
}

function row(pr) {
  const g = groupOf(pr), la = pr.lastActivity, rv = pr.review;
  const branch = pr.mergeable === 'conflicting' ? 'Conflicts' : pr.behindBy ? `${pr.behindBy} behind ${pr.baseRef}` : 'Up to date';
  const branchWarn = pr.mergeable === 'conflicting' || pr.behindBy >= STALE_BEHIND;
  const acts = pr.state === 'open' ? ACTIONS.filter(a => pr.allowed?.[a.flag]) : [];
  return `<li class="row g-${g}${pr.id === selected ? ' sel' : ''}${changed.has(pr.id) ? ' changed' : ''}" data-row data-id="${esc(pr.id)}" data-pr="${esc(pr.id)}" tabindex="0"
      aria-label="${esc(`${pr.title}. ${pr.id}. ${summary(pr)}`)}">
    <span class="mark" aria-hidden="true"></span>
    <span class="title">${esc(pr.title)}</span>
    <span class="c3 ci-${esc(pr.ci.state)}">${icon[pr.ci.state] || ''}${esc(ciText(pr))}</span>
    <span class="c4 rv-${esc(rv.decision)}">${{ approved: 'Approved', changes_requested: 'Changes requested', review_required: 'Review required', none: 'No review' }[rv.decision]}</span>
    <span class="c5 right">${esc(actorName(la))}${la.isBot ? '<span class="bot">bot</span>' : ''}</span>
    <span class="l2 c2"><span class="repo" translate="no">${esc(pr.repo.split('/')[1])} #${pr.number}</span><span class="why">${esc(summary(pr))}</span></span>
    <span class="l2 c3${branchWarn ? ' warn' : ''}">${esc(branch)}</span>
    <span class="l2 c4">${pr.unresolvedThreads} unresolved</span>
    <span class="l2 c5 right"><time datetime="${esc(la.at)}">${ago(la.at)} ago</time></span>
    ${acts.length ? `<span class="acts">${acts.map(a => `<button data-act="${a.id}" data-pr="${esc(pr.id)}" tabindex="-1" aria-label="${a.label} #${pr.number}">${a.short}</button>`).join('')}</span>` : ''}
  </li>`;
}

function board(b, i) {
  const items = state.issues.filter(x => x.board?.name === b.name);
  return `<section class="board" id="board-${i}" aria-label="${esc(b.name)} board"><h2>${esc(b.name)}<span class="num">${items.length}</span></h2>
    <div class="cols">${b.statusOptions.map(st => {
      const col = items.filter(x => x.board.status === st);
      return `<div class="col"><h3>${esc(st)}<span class="num">${col.length}</span></h3><ul>${col.map(is => `
        <li class="issue${is.state === 'closed' ? ' closed' : ''}${is.id === selected ? ' sel' : ''}${changed.has(is.id) ? ' changed' : ''}" data-row data-id="${esc(is.id)}" tabindex="0" aria-label="${esc(`${is.title}. ${is.id}. ${st}`)}">
          <span class="t">${esc(is.title)}</span>
          <span class="m"><span translate="no">${esc(is.repo.split('/')[1])} #${is.number}</span>${is.linkedPrs.map(id => {
            const pr = byId.get(id);
            return pr ? `<span><span class="mark g-${groupOf(pr)}" aria-hidden="true"></span>PR #${pr.number}</span>` : '';
          }).join('')}</span>
        </li>`).join('') || '<li class="none">None</li>'}</ul></div>`;
    }).join('')}</div></section>`;
}

const itemLink = (id, text) => `<a href="?item=${encodeURIComponent(id)}" data-goto="${esc(id)}">${esc(text)}</a>`;

function prPane(pr) {
  const g = groupOf(pr), la = pr.lastActivity, p = primary(pr);
  const lines = g === 'needs' ? reasons(pr) : [summary(pr)];
  const blocked = pr.state === 'open' ? ACTIONS.map(a => [a, whyNot(pr, a)]).filter(([, w]) => w) : [];
  const recent = events.filter(e => e.subject === pr.id).slice(0, 5);
  return `<h2><a href="${href(pr.url)}" target="_blank" rel="noopener noreferrer">${esc(pr.title)}</a></h2>
    <p class="where"><span translate="no">${esc(pr.repo)}</span> #${pr.number}${pr.draft ? ', draft' : ''}</p>
    <ul class="reasons g-${g}">${lines.map(r => `<li><span class="mark" aria-hidden="true"></span>${esc(r)}</li>`).join('')}</ul>
    ${pr.state === 'open' ? `<div class="actions">${ACTIONS.map(a => {
      const w = whyNot(pr, a);
      return `<button data-act="${a.id}" data-pr="${esc(pr.id)}"${a.id === p ? ' class="primary"' : ''}${w ? ' disabled' : ''} aria-keyshortcuts="${a.key}">${a.label}<kbd>${a.key}</kbd></button>`;
    }).join('')}</div>
    <ul class="blocked">${blocked.map(([a, w]) => `<li>${a.label}: ${esc(w)}</li>`).join('')}</ul>` : ''}
    <dl class="facts">
      <dt>Branch</dt><dd><code translate="no">${esc(pr.headRef)}</code> into <code translate="no">${esc(pr.baseRef)}</code>
        <span class="sub">${pr.behindBy ? `${pr.behindBy} commits behind` : 'Up to date'}, ${pr.mergeable === 'conflicting' ? 'has conflicts' : pr.mergeable === 'clean' ? 'no conflicts' : 'mergeability unknown'}</span></dd>
      <dt>Checks</dt><dd class="ci-${esc(pr.ci.state)}">${icon[pr.ci.state] || ''}${esc(ciText(pr))}${pr.ci.failedChecks.map(c =>
        `<span class="sub"><a href="${href(c.url)}" target="_blank" rel="noopener noreferrer">${esc(c.name)}</a></span>`).join('')}</dd>
      <dt>Review</dt><dd>${esc(reviewText(pr))}${pr.review.pendingReviewers.length ? `<span class="sub">Requested from ${esc(pr.review.pendingReviewers.join(', '))}</span>` : ''}</dd>
      <dt>Threads</dt><dd>${pr.unresolvedThreads} unresolved, ${plural(pr.commentCount, 'comment')}</dd>
      <dt>Issues</dt><dd>${pr.linkedIssues.map(id => { const is = byId.get(id); return is
        ? `${itemLink(id, `#${is.number} ${is.title}`)}<span class="sub">${esc(is.board?.name)}: ${esc(is.board?.status)}</span>` : esc(id); }).join('') || 'None linked'}</dd>
      <dt>Opened</dt><dd><time datetime="${esc(pr.createdAt)}">${ago(pr.createdAt)} ago</time></dd>
      ${recent.length ? `<dt>Recently</dt><dd>${recent.map(e => `<span class="sub">${when(e.at)}: ${esc(e.title)}</span>`).join('')}</dd>` : ''}
    </dl>
    <figure class="last"><figcaption><strong>${esc(actorName(la))}</strong>${la.isBot ? '<span class="bot">bot</span>' : ''} ${KIND[la.kind] || ''} <time datetime="${esc(la.at)}">${ago(la.at)} ago</time></figcaption>
      ${la.excerpt ? `<blockquote>“${esc(la.excerpt)}”</blockquote>` : ''}<a href="${href(la.url || pr.url)}" target="_blank" rel="noopener noreferrer">Open on GitHub</a></figure>`;
}

function issuePane(is) {
  return `<h2><a href="${href(is.url)}" target="_blank" rel="noopener noreferrer">${esc(is.title)}</a></h2>
    <p class="where"><span translate="no">${esc(is.repo)}</span> #${is.number}, issue, ${esc(is.state)}</p>
    <ul class="labels">${is.labels.map(l => `<li>${esc(l)}</li>`).join('')}</ul>
    <dl class="facts"><dt>Board</dt><dd>${esc(is.board?.name)}<span class="sub">Status: ${esc(is.board?.status)}</span></dd>
      <dt>PRs</dt><dd>${is.linkedPrs.map(id => { const pr = byId.get(id); return pr
        ? `${itemLink(id, `#${pr.number} ${pr.title}`)}<span class="sub">${esc(summary(pr))}</span>` : esc(id); }).join('') || 'None linked'}</dd>
      <dt>Updated</dt><dd><time datetime="${esc(is.updatedAt)}">${ago(is.updatedAt)} ago</time></dd></dl>`;
}

function renderPane() {
  const x = byId.get(selected);
  $('#pane').innerHTML = !x ? '<p class="where">Select an item.</p>' : x.ci ? prPane(x) : issuePane(x);
}

function select(id, open) {
  if (!byId.has(id)) return;
  selected = id;
  params.set('item', id);
  history.replaceState(null, '', `?${params}${location.hash}`);
  document.querySelectorAll('#list .sel').forEach(el => el.classList.remove('sel'));
  document.querySelector(`#list [data-id="${CSS.escape(id)}"]`)?.classList.add('sel');
  renderPane();
  if (open) $('#detail').classList.add('open');
}

// ---- actions ----

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { el.textContent = ''; }, 8000);
}

async function post(action, body) {
  try {
    const r = await fetch(`/api/actions/${action}`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-dashboard-token': TOKEN }, body: JSON.stringify(body),
    });
    const j = await r.json().catch(() => null);
    return j && typeof j.ok === 'boolean' ? j : { ok: false, message: `The dashboard server answered HTTP ${r.status}.` };
  } catch {
    return { ok: false, message: 'Could not reach the dashboard server.' };
  }
}

let dlg;
function dialog() {
  dlg ??= document.body.appendChild(document.createElement('dialog'));
  return dlg;
}

// Names the exact action and PR, sends the request only on confirm, and stays open to show a failure.
// Resolves to the server's { ok, message }, or null if cancelled.
function confirmAction(pr, a) {
  const d = dialog();
  const n = `#${pr.number}`;
  const checks = pr.ci.failedChecks.map(c => c.name);
  const copy = {
    'update-branch': [`Update the branch of ${n}?`, `Brings ${plural(pr.behindBy, 'commit')} from ${pr.baseRef} into ${pr.headRef} on GitHub. CI runs again.`, `Update ${n}`],
    'rerun-ci': [`Re-run ${plural(checks.length, 'failed check')} on ${n}?`, `Re-runs ${checks.join(' and ')}. Passing checks are left alone.`, `Re-run ${plural(checks.length, 'check')}`],
    'merge': [`Merge ${n} into ${pr.baseRef}?`, `Merges ${pr.headRef} into ${pr.baseRef}. You cannot undo this from the dashboard.`, `Merge ${n}`],
    'reply': [`Reply on ${n}`, `Posts as ${state.viewer.login}. Everyone who can see ${pr.repo} can read it.`, 'Post reply'],
  }[a.id];
  const extra = a.id === 'merge'
    ? `<fieldset class="confirm-method"><legend>Merge method</legend>${['squash', 'merge', 'rebase'].map((m, i) =>
        `<label><input type="radio" name="method" value="${m}"${i ? '' : ' checked'}> ${{ squash: 'Squash', merge: 'Merge commit', rebase: 'Rebase' }[m]}</label>`).join('')}</fieldset>`
    : a.id === 'reply' ? '<label class="confirm-body">Comment <textarea name="body" rows="5" required maxlength="20000" placeholder="Write a reply…"></textarea></label><p class="confirm-hint">⌘ Enter posts</p>' : '';
  d.innerHTML = `<form>
    <h2>${esc(copy[0])}</h2>
    <p class="confirm-pr"><span translate="no">${esc(pr.repo)}</span> ${esc(n)}: ${esc(pr.title)}</p>
    <p class="confirm-detail">${esc(copy[1])}</p>
    ${extra}
    <p class="confirm-error" role="alert"></p>
    <p class="confirm-request">Sends <code translate="no">POST /api/actions/${a.id}</code></p>
    <div class="confirm-buttons"><button type="button" class="confirm-cancel">Cancel</button><button class="confirm-go${a.id === 'merge' ? ' danger' : ''}">${esc(copy[2])}</button></div>
  </form>`;
  const form = d.querySelector('form'), go = d.querySelector('.confirm-go');
  let busy = false, result = null;
  d.querySelector('.confirm-cancel').onclick = () => d.close();
  d.oncancel = e => { if (busy) e.preventDefault(); }; // Esc cannot abandon a request in flight
  const ta = d.querySelector('textarea');
  if (ta) ta.onkeydown = e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); form.requestSubmit(go); } };
  form.onsubmit = async e => {
    e.preventDefault();
    if (busy) return;
    const body = { pr: pr.id };
    if (a.id === 'merge') body.method = form.method.value;
    if (a.id === 'reply') body.body = form.body.value;
    busy = true;
    go.disabled = true;
    go.textContent = `${a.busy}…`;
    const r = await post(a.id, body);
    busy = false;
    if (r.ok) { result = r; d.close(); return; }
    go.disabled = false;
    go.textContent = copy[2];
    d.querySelector('.confirm-error').textContent = r.message || 'The action failed.';
  };
  return new Promise(resolve => {
    d.onclose = () => resolve(result);
    d.showModal();
    (ta || d.querySelector('.confirm-cancel')).focus();
  });
}

async function act(pr, a) {
  if (!pr || !a) return;
  const why = whyNot(pr, a);
  if (why) return toast(`${a.label} is not available on #${pr.number}. ${why}.`);
  const r = await confirmAction(pr, a);
  toast(r ? r.message || 'Done.' : `Cancelled. Nothing was sent for #${pr.number}.`);
}

const HELP = [['j or ↓', 'Next item'], ['k or ↑', 'Previous item'], ['Enter', 'Open the item'], ['u', 'Update branch'],
  ['r', 'Re-run failed checks'], ['m', 'Merge'], ['c', 'Reply'], ['a', 'Activity'], ['t', 'Switch theme'], ['?', 'Show this list'], ['Esc', 'Close']];

function showHelp() {
  const d = dialog();
  d.innerHTML = `<form method="dialog"><h2>Keyboard shortcuts</h2><dl class="keys">${HELP.map(([k, v]) =>
    `<dt><kbd>${k}</kbd></dt><dd>${v}</dd>`).join('')}</dl><div class="confirm-buttons"><button value="ok">Close</button></div></form>`;
  d.onclose = null;
  d.oncancel = null;
  d.showModal();
}

// ---- wiring ----

function theme() {
  const order = ['system', 'light', 'dark'];
  let t = localStorage.getItem('theme') || 'system';
  const btn = $('[data-theme-toggle]');
  const apply = () => { document.documentElement.dataset.theme = t; btn.textContent = `Theme: ${t}`; };
  btn.onclick = () => { t = order[(order.indexOf(t) + 1) % 3]; localStorage.setItem('theme', t); apply(); };
  apply();
}

const prOf = id => { const x = byId.get(id); return x?.ci ? x : null; };

document.addEventListener('click', e => {
  const btn = e.target.closest('[data-act]');
  if (btn) return act(prOf(btn.dataset.pr), ACTIONS.find(a => a.id === btn.dataset.act));
  const go = e.target.closest('[data-goto]');
  if (go && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
    e.preventDefault();
    if ($('#activity').matches(':popover-open')) $('#activity').hidePopover();
    select(go.dataset.goto, true);
    return document.querySelector(`#list [data-id="${CSS.escape(go.dataset.goto)}"]`)?.scrollIntoView({ block: 'center' });
  }
  const r = e.target.closest('#list [data-row]');
  if (r) select(r.dataset.id, true);
});
document.addEventListener('focusin', e => {
  const r = e.target.closest?.('#list [data-row]');
  if (r && r.dataset.id !== selected) select(r.dataset.id, false);
});
$('#close').onclick = () => $('#detail').classList.remove('open');
$('#help').onclick = showHelp;
$('#activity').addEventListener('toggle', e => {
  if (e.newState !== 'open') return;
  renderFeed(); // shows what is new before marking it seen
  localStorage.setItem('seen', cursor);
  renderBell();
});

addEventListener('keydown', e => {
  if (e.metaKey || e.ctrlKey || e.altKey || e.target.closest('input, textarea, select, dialog')) return;
  const rows = [...document.querySelectorAll('#list [data-row]')].filter(r => r.offsetParent);
  const i = rows.indexOf(document.activeElement?.closest('[data-row]'));
  const k = e.key;
  if (k === 'j' || k === 'ArrowDown') { rows[Math.min(i + 1, rows.length - 1)]?.focus(); e.preventDefault(); }
  else if (k === 'k' || k === 'ArrowUp') { rows[Math.max(i - 1, 0)]?.focus(); e.preventDefault(); }
  else if (k === '?') showHelp();
  else if (k === 't') $('[data-theme-toggle]').click();
  else if (k === 'a') $('#activity').togglePopover();
  else if (k === 'Escape') $('#detail').classList.remove('open');
  else if (i >= 0 && k === 'Enter' && e.target === rows[i]) { e.preventDefault(); select(rows[i].dataset.id, true); }
  else if (ACTIONS.some(a => a.key === k)) {
    const pr = prOf(i >= 0 ? rows[i].dataset.pr : selected);
    if (pr) { e.preventDefault(); act(pr, ACTIONS.find(a => a.key === k)); }
  }
});

theme();
setInterval(drawUpdated, 1000);
await refresh();
try { await loadEvents(); } catch { /* the stream below retries; the bell fills in once it connects */ }
connect();
if (location.hash === '#activity') $('#activity').showPopover();
