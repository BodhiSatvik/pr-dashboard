# Phase 1: three mock-ups

Three clickable mock-ups of the same dashboard, built on the same fake data. Pick one (or a mix) and Phase 2 builds it.

## Open them

```bash
node mockups/serve.js
```

Then open http://127.0.0.1:8000/ and choose A, B or C. `serve.js` binds 127.0.0.1 only and serves this folder. A server is needed because browsers block `fetch()` from `file://` pages.

- Keys in all three: `j` and `k` (or arrows) move, `Enter` opens, `u` update branch, `r` re-run failed checks, `m` merge, `c` reply, `t` theme, `?` the key list, `Esc` closes a dialog.
- Add `?state=loading`, `?state=empty`, `?state=error` or `?state=stale` to see those states. The select at the bottom of each page does the same.
- Add `?theme=light` or `?theme=dark` to force a theme. Otherwise the page follows macOS, and the Theme button cycles system, light and dark.
- Nothing is sent anywhere. Every action goes through the confirm dialog, and on confirm the page shows the exact request the Phase 2 app would send, for example `POST /api/actions/merge {"pr":"tessellate/edge-gateway#412","method":"squash"}`.

## What each one optimises for

| | A. Inbox | B. Ledger | C. Queue |
|---|---|---|---|
| Optimises for | Keyboard triage with full context beside the list | Seeing every field of every PR at once and comparing them | Knowing the one thing to do next, with the least reading |
| Layout | Mac three-pane window: section sidebar with counts, two-line list, inspector on the right | One table grouped by what each PR needs, rows expand in place; boards as tables; an event log table | A full-width band holds the next PR, explained in sentences, with its action as the largest button; the rest is a queue; activity in a side column |
| Type | SF Pro (`system-ui`), 13 px | Helvetica Neue, 12.5 px, tabular figures | Avenir Next, 14 px body, 26 px band title |
| Palette | macOS neutrals and Apple's darker status colours | Black, white and grey; red only on the cell that puts a PR in "Needs you"; pale yellow marks the open row | Grey-green neutrals and one deep green band |
| "Needs you" shown by | Orange square, the reason in orange on the row's second line, counts in the sidebar | The red cell itself (failed checks, changes requested, conflicts, 64 behind) | Position: the first one is the band, and each one has a sentence saying why |
| Actions | Inspector buttons; the one that fits the situation is filled; unavailable ones list why | Four small buttons per row; the expanded row shows full labels and the reasons | Each item shows its one main action; the band shows every allowed action |
| Notification history | Activity tab in the inspector, each event tagged Banner, Page only or Yours | Event log with a Notification column | Activity column: "Notified you", "Shown here only", "Your action" |
| Weak spots | Below 1240 px the sidebar folds into a bar; below 1000 px the inspector becomes a drawer | Below 980 px the actions column hides, so actions live in the expanded row | Least dense; long at 800 px; reviewers and branch names only appear in sentences |

All three share `shared.js`, so they group PRs the same way, use the same confirm dialog text, the same keys and the same four states. Each also puts the "Needs you" count in the tab title and favicon. "Needs you" means CI failing, changes requested, a conflict, or 20 or more commits behind the base branch, in that order. "Waiting" means a review is required, CI is pending, or mergeability is unknown. "Ready" is everything else that is open and not a draft.

## Screenshots

Taken with `node scripts/screenshot.js a=http://127.0.0.1:8000/a/,b=http://127.0.0.1:8000/b/,c=http://127.0.0.1:8000/c/ --out=mockups/screenshots` (in Phase 1 the script lived at `mockups/screenshot.js`). Full page, 1x, with the color scheme set through the DevTools protocol. It needs Node 22+ and Google Chrome. It starts Chrome headless with a throwaway profile, which it deletes afterwards.

| | 1440 light | 1440 dark | 800 light | 800 dark |
|---|---|---|---|---|
| A | [a-1440-light](screenshots/a-1440-light.png) | [a-1440-dark](screenshots/a-1440-dark.png) | [a-800-light](screenshots/a-800-light.png) | [a-800-dark](screenshots/a-800-dark.png) |
| B | [b-1440-light](screenshots/b-1440-light.png) | [b-1440-dark](screenshots/b-1440-dark.png) | [b-800-light](screenshots/b-800-light.png) | [b-800-dark](screenshots/b-800-dark.png) |
| C | [c-1440-light](screenshots/c-1440-light.png) | [c-1440-dark](screenshots/c-1440-dark.png) | [c-800-light](screenshots/c-800-light.png) | [c-800-dark](screenshots/c-800-dark.png) |

## The fixture

- `fixture.json` is a `GET /api/state` response with exactly the contract's fields. It holds 12 PRs: 4 need you (CI failing, changes requested, conflict, stale), 3 are waiting (one on CI, two on review, one of those with a bot comment), 2 are ready, 2 are drafts (one with failing CI) and 1 is merged. It also has 9 issues on two boards, including empty columns and one closed issue.
- `events.json` is a `GET /api/events` response with 16 events covering 11 of the 12 types (`closed` is missing because no PR is closed). It includes one event by the viewer (never notifies), one `ci_passed` (page only) and several bot events (they notify).
- Every URL points at `github.example.com`. RFC 2606 reserves `example.com`, so no link can reach a real server (https://www.rfc-editor.org/rfc/rfc2606).
- Mock-up only: on load the pages shift every timestamp so that `generatedAt` is "now". That way "25m ago" reads the same whenever you open them.

## Research 1: developer dashboards

A research sub-agent read these pages on 2026-12-16. I then fetched every URL below and each returned HTTP 200, except where noted. Image URLs are screenshot sources; they also return 200, but nobody looked at the images.

**GitHub pull requests dashboard** (PR-centric). Sources: [a] https://github.blog/changelog/2026-03-26-new-pull-requests-dashboard-is-in-public-preview/, [b] https://github.blog/changelog/2026-04-23-global-pull-requests-dashboard-moves-to-opt-out-public-preview, [c] https://github.blog/changelog/2026-07-09-new-pull-requests-dashboard-is-now-generally-available, [d] https://docs.github.com/en/rest/activity/notifications. Screenshot: https://github.blog/media/changelog/new-pull-requests-dashboard-is-in-public-preview/949bd324-3178-4f2e-b93c-15a911322f56.png
- A sidebar of saved views and an inbox split into sections you can filter [a][c]. Sections cover review requests, PRs needing fixes (CI failures, new comments) and PRs ready to merge [c], plus "Your drafts" and "Waiting for review" [b]. Sections can be reordered, hidden and collapsed [b][c].
- Rows show failing checks at a glance and unread-update markers [b]. The notifications API gives each item a reason, including `ci_activity` and `review_requested` [d].
- Borrowed: its sections map almost one to one onto ours. Whether GitHub Enterprise Server has this dashboard is not confirmed.

**GitLab merge request homepage** (PR-centric). Sources: [e] https://docs.gitlab.com/user/project/merge_requests/homepage/, [f] https://docs.gitlab.com/user/todos/. Screenshot: https://docs.gitlab.com/user/project/merge_requests/img/homepage_rows_v17_9.png
- Tabs Active, Merged and Search; each row shows status, title, approvals, a merge-conflict warning, unresolved threads ("0 of 3"), the latest pipeline and the last update, plus reason text such as "Changes requested" [e]. Only active merge requests count towards the total shown in the left sidebar [e].
- A to-do is created when your pipeline fails or you hit a merge conflict, and snooze offers 1 h, 4 h, tomorrow or a custom time [f].
- Borrowed: one reason per row, and only "Needs you" counts in the tab title.

**Graphite PR inbox** (PR-centric). Sources: [g] https://graphite.com/docs/use-pr-inbox, [h] https://graphite.com/docs/customize-pr-inbox, [i] https://graphite.com/docs/slack-notifications. Screenshot: https://mintcdn.com/graphite-58cc94ce/vY1t0Vsr-LRJgMIn/images/014dfd82-1700537534-frame-10123323.png?fit=max&auto=format&n=vY1t0Vsr-LRJgMIn&q=85&s=4344ddd17d0369efb3e31b46356cde27
- Default sections include Needs your review, Approved, Returned to you, Merging and recently merged, Drafts and Waiting for review, listed in a left menu [g][h]. Each section has a setting for whether it counts in the browser-tab badge [h]. Slack notifications cover review requests and activity on your PRs [i].
- Borrowed: the favicon count. The docs do not say what puts a PR in "Returned to you", so all three mock-ups state each group's rule (inferred lesson).

**GitHub Projects (v2)**. Sources: [j] https://docs.github.com/en/issues/planning-and-tracking-with-projects/customizing-views-in-your-project/customizing-the-board-layout, [k] https://docs.github.com/en/issues/planning-and-tracking-with-projects/customizing-views-in-your-project/customizing-the-table-layout, [l] https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/using-the-built-in-automations. Screenshot: https://docs.github.com/assets/images/help/projects-v2/board-column-menu.png
- Board columns come from the Status field (or another single-select field) and show item counts. A column limit highlights the count when exceeded [j]. The table layout is a spreadsheet with group-by [k]. Closing an issue or merging a PR sets Status to Done by default [l].
- Borrowed: each board's own Status options become our columns, with counts. Avoided: dragging a card changes its field on GitHub [j], which would bypass the confirm dialog (inferred), so nothing on our boards is draggable.

**Linear**. Sources: [m] https://linear.app/docs/inbox, [n] https://linear.app/docs/notifications, [o] https://linear.app/docs/my-issues, [p] https://linear.app/docs/display-options, [q] https://linear.app/changelog/2021-06-17-inbox-snooze-and-easier-issue-merge
- My Issues orders the Assigned tab in a fixed order and only shows sections that have items [o]. Groups show counts, and you choose which fields a row shows [p].
- Notifications go to desktop, mobile and Slack [n]. A snoozed item comes back early when there is new activity [m][q].
- Borrowed: a fixed order inside "Needs you". Not built: snooze, because the spec does not ask for it.
- The agent reported that one Linear docs page asks AI agents to connect to an MCP server. It ignored the request, and so did I.

**Raycast**. Sources: [r] https://developers.raycast.com/api-reference/user-interface/list, [s] https://developers.raycast.com/api-reference/menu-bar-commands, [t] https://developers.raycast.com/api-reference/feedback/alert. Screenshot: https://2922539984-files.gitbook.io/~/files/v0/b/gitbook-x-prod.appspot.com/o/spaces%2F-Me_8A39tFhZg3UaVoSN%2Fuploads%2Fgit-blob-6959361ebb463c023b3661bd2dce88fc89d10a82%2Flist-detail.webp?alt=media (not fetched by me)
- A searchable list in sections with an optional detail pane; rows carry small extras on the right, which Raycast suggests dropping while the detail pane is open [r]. Menu bar commands refresh on an interval [s]. Its confirm alert styles the confirm button Destructive or Default [t].
- Borrowed: list plus detail (A), and a confirm button styled by risk (merge is red in all three dialogs).

**Also read: Vercel**. Sources: [u] https://vercel.com/geist/status-dot, [v] https://vercel.com/docs/notifications, [w] https://vercel.com/docs/deployments/managing-deployments. Borrowed: a pending status dot that animates and stops when done [u], and choices placed inside the confirm dialog [w], which is where the merge method lives.

**Height** was in your list. It shut down on 24 September 2025 according to AlternativeTo, citing Height's own announcement (https://alternativeto.net/news/2025/3/height-project-management-tool-to-shut-down-by-september-2025). That page returns HTTP 403 to automated requests, so I could not re-check it, and height.app did not load for the agent. GitLab replaced it.

## Research 2: anti-slop guidance

A second sub-agent found and read these candidates, read-only: no clone, no install, nothing run. I then re-checked every license and last-commit date with the GitHub API on 2026-12-16. "Last commit" is the repo's default branch. The "What it is" and "Runs code?" columns are the agent's reading, except for the three marked Yes or Partly, which I read myself.

| Candidate | License | Last commit | What it is | Runs code? | Used? |
|---|---|---|---|---|---|
| https://github.com/anthropics/skills/blob/main/skills/frontend-design/SKILL.md | Repo: none detected. The folder's LICENSE.txt is Apache-2.0 | 2026-12-04 (the file: 2026-09-03) | A design-director prompt naming five clusters of AI-default design | No, Markdown | **Yes**, read in full |
| https://github.com/anthropics/claude-plugins-official/tree/main/plugins/frontend-design | Apache-2.0 | 2026-12-15 | Same skill packaged as a plugin; its SKILL.md is the same Git blob as the file above (checked, sha a5333457). Its old path in `anthropics/claude-code` returns 404 | Plugin manifest and Markdown | No, read the copy above |
| https://github.com/anthropics/claude-cookbooks/blob/main/coding/prompting_for_frontend_aesthetics.ipynb | MIT | 2026-12-15 | A notebook prompt for frontend aesthetics | Yes, Python cells call the API | No: it pushes web fonts, which your brief rules out |
| https://github.com/pbakaus/impeccable | Apache-2.0 | 2026-12-16 | A large design skill with a Rust engine | Yes: hooks run a binary on session start and after tool use | **Partly**: I read one file, `plugin/skills/impeccable/reference/operate.md`, through the API. Nothing installed |
| https://github.com/vercel-labs/web-interface-guidelines | MIT | 2026-10-05 | A general web UI checklist | `install.sh` copies files with curl; the README is Markdown | **Yes**, read the README; did not run `install.sh` |
| https://github.com/garrytan/gstack/blob/main/design-review/SKILL.md | MIT | 2026-12-16 | Design QA that grades "AI slop" | Yes: bash, a browser binary, a TypeScript detector | No: it runs code, and it counts `system-ui` as slop, which your brief requires |
| https://github.com/addyosmani/agent-skills/blob/main/skills/frontend-ui-engineering/SKILL.md | MIT | 2026-12-03 | UI engineering skill with an "AI aesthetic" table | The skill is Markdown; the repo has scripts | No |
| https://github.com/nextlevelbuilder/ui-ux-pro-max-skill | MIT | 2026-12-16 | A searchable style and font database | Yes: `python scripts/search.py` | No |
| https://github.com/Leonxlnx/taste-skill | MIT | 2026-11-26 | Taste rules aimed at marketing sites | Yes: a Stop hook runs `node gate.mjs` | No |
| https://github.com/cyxzdev/Uncodixfy/blob/main/SKILL.md | MIT | 2026-03-18 (the file: 2026-03-08) | A ban list of patterns found in AI-made dashboards | No, Markdown and images | **Yes**, read in full, minus its palette table |
| https://github.com/Nutlope/hallmark | MIT | 2026-11-11 | An anti-slop skill with a linter | Yes: `scripts/sloplint.mjs` and an image step that needs an API key | No |
| https://github.com/heydamir/unslop | CC-BY-4.0 | 2026-12-11 | Removes slop from an existing UI | Optional Playwright and ffmpeg scripts | No |
| https://github.com/Dammyjay93/interface-design | MIT | 2026-06-20 | Product-UI craft skill with a de-slop command | Markdown; a maintainer pre-commit hook (inferred) | No |

### How the three I used changed the mock-ups

frontend-design asks you to draft a plan, check it against its list of AI defaults, and say what you changed. Mine:

- My first plan for C was an editorial briefing: cream paper, a New York serif headline, a vermilion accent. That is cluster 1 of frontend-design (cream, serif display, terracotta accent) and cluster 3 (broadsheet, hairline rules). C became a queue in Avenir Next on grey-green, with one deep green band.
- My first plan for B was all-monospace on near-black, styled like a terminal. frontend-design lists near-black with one bright accent, and monospace for small data labels, among its tells, and Uncodixfy bans "control room cosplay". B became a Helvetica Neue table; monospace is left only for branch names and request paths.
- My first build of A used tracked all-caps group labels, middle-dot meta strings ("A · B · C"), a coloured bar down the side of the selected row and the reason box, and monospace repo names. frontend-design lists all four as tells, and Uncodixfy bans the first and the coloured side bar. All four are gone.
- Rules applied from Vercel's guidelines: visible `:focus-visible` rings, every flow keyboard-operable, state kept in the URL (`?item=` in A, `?open=` in B), "Loading…" with an ellipsis, tabular figures, status never shown by colour alone (shape, colour and text), ⌘ Enter posts a reply, `translate="no"` on repo and branch names, a skip link, no `transition: all`, and `prefers-reduced-motion` honoured.
- Rules applied from impeccable's `operate.md`: one family per mock-up, a tight type scale, accent colour only for action, selection and state, skeletons rather than spinners, and empty states that say what will appear and when.

Where the guides disagree with each other or with your brief, I followed the brief:

- System fonts. Your brief requires them. frontend-design asks for deliberately chosen typefaces, and gstack treats `system-ui` as slop. A uses SF Pro on purpose (a native Mac look); B and C use Helvetica Neue and Avenir Next, which ship in `/System/Library/Fonts` (checked on this Mac, macOS 27.2; that they also ship with macOS 15 is inferred).
- Dialog shadows in A and C are larger than Uncodixfy's 8 px cap. They follow Vercel's layered-shadow rule instead, and they only appear on the modal.
- Uncodixfy bans `::before` status dots. Status marks here are small SVG shapes that always sit next to text.

## Questions for Phase 2

These came up while writing the fixture against the contract. They are questions for you, not changes.

1. An issue on both boards, or on neither: `board` holds a single object. Options: one issue entry per board, or `board: null` for "on no board" (either needs a README note).
2. Events with no real actor, such as `stale_branch`: the fixture uses `"actor": ""`. Is that acceptable?
3. "Stale" is hard-coded at 20 or more commits behind. Should it be a setting, or based on time since the last push?
4. A reviewer's question with no reply (`data-pipeline#358`) is in "Waiting", because the spec's "Needs you" rules do not include unanswered comments. Is that intended?
5. `review_required` with one approval cannot say how many approvals are required, so the UI shows "Review required (1 approved)" rather than "1 of 2".
