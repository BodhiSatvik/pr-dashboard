# PR dashboard

One local page for one engineer: the open pull requests you authored, grouped by what they need from you; the issues assigned to you, in columns by each Projects board's Status; live updates; a macOS notification when something happens; and four write actions, each behind a confirm dialog. It runs on your Mac at `http://127.0.0.1:7353/`, using Node and nothing else: no npm packages, no build step, nothing fetched from the internet.

The layout is mock-up A (Inbox) from Phase 1, with an activity bell instead of an activity tab. The mock-ups and the research behind them are in [`mockups/`](mockups/README.md).

![The dashboard on the fixture data, 1440 px, light](screenshots/app-1440-light.png)

## Try it on fake data

```bash
node server.js --provider=fixture
```

Then open http://127.0.0.1:7353/. The fixture provider changes on its own: CI fails at 20 s, a bot comments at 45 s, someone merges one of your PRs at 70 s, five things happen at once at 90 s (one summary notification), and you comment at 110 s (no notification). Actions work against the fake data: a re-run goes green 15 s later, a merge moves the PR to "Merged or closed". The fixture polls every 5 s so this shows up quickly; every other provider polls every 60 s.

Options: `--provider=fixture|github` (default `fixture`), `--port=7353`, `--poll=SECONDS`, `--stale=20` (commits behind before a branch counts as stale), `--notify=auto|terminal-notifier|osascript|off`.

Keys: `j`/`k` or arrows move, `Enter` opens, `u` update branch, `r` re-run failed checks, `m` merge, `c` reply, `a` activity, `t` theme, `?` the list, `Esc` closes. Action keys work on the focused row, or on the selected item when no row has focus.

Screenshots of the finished UI against the fixture: [1440 light](screenshots/app-1440-light.png), [1440 dark](screenshots/app-1440-dark.png), [800 light](screenshots/app-800-light.png), [800 dark](screenshots/app-800-dark.png), [activity panel](screenshots/activity-1440-light.png).

## Files

| File | What it does | Network and disk |
|---|---|---|
| `server.js` | HTTP server, security checks, JSON API, server-sent events, polling loop, state diff | Listens on 127.0.0.1 only. Writes nothing to disk |
| `providers/fixture.js` | Fake data and the scripted timeline (default) | Reads `providers/fixture-data/*.json` at start |
| `providers/github.js` | Stub with the same interface. Every method throws "not implemented" | None |
| `notify.js` | Notification rules, burst summary, the macOS sender | Runs `terminal-notifier` or `/usr/bin/osascript` |
| `public/` | The page: `index.html`, `style.css`, `app.js` | Talks only to its own server |
| `test/` | `node:test` suites | Starts a server on a random 127.0.0.1 port |
| `launchd/` | Plist template, `install.sh`, `uninstall.sh` | Writes `~/Library/LaunchAgents/local.pr-dashboard.plist` |
| `scripts/screenshot.js` | Screenshots via the Chrome already installed, over the DevTools protocol | 127.0.0.1 only; refuses other URLs |
| `mockups/` | Phase 1: mock-ups, fixture, research | `mockups/serve.js` listens on 127.0.0.1:8000 |

## Security

- **127.0.0.1 only**, and every request must carry exactly `Host: 127.0.0.1:<port>`. A rebinding attack makes the browser send the attacker's host name, so it gets `421`.
- **Cross-origin requests are refused**: any `Origin` other than the dashboard's own, or `Sec-Fetch-Site` of `cross-site` or `same-site`, gets `403`. That covers reads too, and covers other servers on other localhost ports. No CORS headers are ever sent.
- **A token for every POST.** `server.js` makes 32 random bytes at start, puts them in the page's `<meta name="dashboard-token">`, and requires them in `X-Dashboard-Token` on every POST, compared in constant time. It is never logged and changes on every restart.
- **The server enforces the rules, not the page.** A POST must be `application/json` under 128 KB. The PR must be in the current state, which only holds PRs you authored. Its `allowed` flag for that action must be `true`. `method` must be `squash`, `merge` or `rebase`. A reply must be non-empty and at most 20,000 characters. Only `pr`, `method` and `body` reach the provider.
- **The page** gets a strict Content-Security-Policy (`script-src 'self'`, no inline script or style, `connect-src 'self'`, `frame-ancestors 'none'`), and `Referrer-Policy: no-referrer`, so GitHub never learns your local URL. Every piece of GitHub text is HTML-escaped before it is inserted, numbers are forced to be numbers, and only `http(s)` links are rendered. Links open with `rel="noopener noreferrer"`.
- **Provider calls time out** (30 s for reads, 60 s for actions), so a hung `gh` cannot stall polling or the page. A timed-out action says it may still complete.
- **No credentials are stored.** The GitHub provider is meant to read a token from `gh` at run time. Nothing is written to disk except the launchd log.
- **What the token does not stop:** a program running as you on this Mac can read the page, token included. The token keeps out other websites, not local software.

## Notifications

Rules, as specified: every event type notifies except `ci_passed`, which only updates the page; `ci_recovered` notifies; events whose `actor` is you never notify; bot events notify. Events found by the first poll after a start are history and never notify. More than 3 notifying events within 10 s become one summary notification that opens the dashboard. Events arrive in batches, one per poll, so a batch that takes the 10 s window over 3 is summarised; notifications already shown from an earlier batch stay.

### Which sender

| Option | Click opens the PR? | Install | State on current macOS |
|---|---|---|---|
| `osascript` `display notification` | **No.** It takes text, a title, a subtitle and a sound ([AppleScript Language Guide](https://developer.apple.com/library/archive/documentation/AppleScript/Conceptual/AppleScriptLangGuide/reference/ASLR_cmds.html)). Clicking opens the app that posted it ([Mac Automation Scripting Guide](https://developer.apple.com/library/archive/documentation/LanguagesUtilities/Conceptual/MacAutomationScriptingGuide/DisplayNotifications.html)), which is Script Editor ([report on macOS 27.2.1](https://github.com/anthropics/claude-code/issues/112414)) | Built in | Shows nothing until Script Editor is allowed to notify, and exits 0 even when the banner is dropped ([report](https://zenn.dev/todesking/articles/d45044c470339e), [Apple forums](https://developer.apple.com/forums/thread/808496)) |
| **terminal-notifier** 3.1.0 | **Yes:** `-open URL` is stored with the notification and opened on click ([README](https://github.com/julienXX/terminal-notifier#readme)) | `brew install terminal-notifier` ([formula](https://formulae.brew.sh/formula/terminal-notifier)) | 3.0.0 moved to the UserNotifications framework and ships a universal binary ([3.0.0 notes](https://github.com/julienXX/terminal-notifier/releases/tag/3.0.0)); 3.1.0 was released 2026-08-30 ([releases](https://github.com/julienXX/terminal-notifier/releases)) |
| alerter 26.5 | Only through your own code: it waits for the click and prints `@CONTENTCLICKED` ([README](https://github.com/vjeantet/alerter#readme)) | Third-party Homebrew tap | Uses `NSUserNotification`, which Apple deprecated in macOS 11 ([Apple](https://developer.apple.com/documentation/foundation/nsusernotification)); reported showing nothing on macOS 27.0.1 ([issue comment](https://github.com/vjeantet/alerter/issues/61#issuecomment-6782387746)); one waiting process per notification |
| Swift helper with `UNUserNotificationCenter` | Yes, in the delegate's `didReceive` ([Apple](https://developer.apple.com/documentation/usernotifications/unusernotificationcenterdelegate/usernotificationcenter%28_:didreceive:withcompletionhandler:%29)) | Must be compiled into a signed `.app`: a bare binary aborts ([Apple forums](https://developer.apple.com/forums/thread/724249)) | Needs a build step, which this project rules out; terminal-notifier 3 already is this helper (inferred) |

**Choice: terminal-notifier when it is installed, `osascript` otherwise.** With `--notify=auto` (the default), `notify.js` looks for `/opt/homebrew/bin/terminal-notifier` and `/usr/local/bin/terminal-notifier`, because launchd's PATH does not include Homebrew. If terminal-notifier exits non-zero (its README lists 3 for "not authorized", 4 for no GUI session, 5 for refused), the same notification goes out through `osascript`, without the click.

To get click-to-open:

```bash
brew install terminal-notifier
```

Then run `terminal-notifier -message test` once from Terminal and allow it. If nothing appears, run `terminal-notifier -diagnose` ([README](https://github.com/julienXX/terminal-notifier#readme)). For the `osascript` fallback, allow Script Editor in System Settings > Notifications ([Apple](https://support.apple.com/guide/mac-help/change-notifications-settings-mh40583/mac)). A Focus silences both unless you allow them ([Apple](https://support.apple.com/guide/mac-help/set-up-a-focus-to-stay-on-task-mchl613dc43f/mac)).

How text from GitHub is kept harmless:
- `osascript` runs a fixed `on run argv` script, and the text arrives as arguments after `--`. Without `--`, a message starting with `-` is read as an option; this was tested on this Mac. AppleScript can run shell commands, so text is never put into the script.
- terminal-notifier gets the message on stdin ([README](https://github.com/julienXX/terminal-notifier#readme): piped text becomes the body). Its argument values are read through NSUserDefaults, so a first character of `[ ( { "` gets a backslash (same README). `-execute`, which runs a shell command, is never used.
- A click opens only an `https:` page on the GitHub host your PRs live on. Anything else (`file:`, custom schemes, a CI system's own link) opens the dashboard instead. A CI failure links to the PR, because a check's URL is set by whoever runs the check.
- Control characters are removed. `execFile` refuses any argument that contains a NUL byte, and before this fix such a comment could crash the server.
- Every command runs through `execFile`, never a shell.

## The data contract

Unchanged. No fields were added to `/api/state` or to events. Three things sit outside the contract:

- The page reads three values from `<meta>` tags that the server fills in: the token, the poll interval and the stale threshold.
- Event `id`s and cursors look like `<boot>-<n>`. `<boot>` is random per server start, so a cursor from before a restart returns every event since the restart.
- `GET /api/events/stream` sends `event: activity` with one event per message, and `event: state` after each poll. It resumes from `Last-Event-ID` or `?since=`.

What the server turns into events when it compares two polls:

| Change between polls | Event | `actor` |
|---|---|---|
| CI to failing | `ci_failed` | last activity's actor if it was a CI event, else `""` |
| CI to passing after failing (also through pending) | `ci_recovered` | same |
| CI to passing otherwise | `ci_passed` | same |
| Review decision to approved or changes requested | `review` | the reviewer, if last activity was their review |
| New name in `pendingReviewers` | `review_requested` | `""` |
| Mergeable to conflicting | `conflict` | `""` |
| `behindBy` crosses `--stale` | `stale_branch` | `""` |
| Open to merged or closed | `merged` / `closed` | last activity's actor |
| New last activity that is a comment or review | `comment` / `review` | its actor and `isBot` |
| New issue in the list | `issue_assigned` | `""` |
| Issue's board Status changed | `issue_status_changed` | `""` |

A PR seen for the first time is not news. The provider's own events (from `getEvents`) replace a diffed event with the same type and PR, because the provider usually knows who did it. `""` means "unknown", which is not you, so such events notify.

## Writing `providers/github.js`

Export a function that returns `{ getState, getEvents, runAction }`, as the stub and `providers/fixture.js` do. The stub's comments list what each must return. Notes:
- Compute `allowed` per PR from GitHub's answer. The server refuses any action whose flag is not `true`.
- `getEvents` can return `{ events: [], cursor }` at first; the diff covers the basics. Adding events for "who requested the review" and "who moved the issue" makes notifications name the person.
- If you poll GitHub's notifications API, send `If-Modified-Since`: a 304 does not count against the rate limit, and `X-Poll-Interval` says how often to poll ([GitHub REST docs](https://docs.github.com/en/rest/activity/notifications)).
- Call `gh` with `execFile` and an argument array, never through a shell. Send the reply text on stdin with `gh pr comment --body-file -` ([gh manual](https://cli.github.com/manual/gh_pr_comment)). Put your own timeouts on calls too.
- The server checks `allowed` against state up to one poll old. To merge exactly the commit you saw, `gh pr merge --match-head-commit <SHA>` refuses if the head has moved ([gh manual](https://cli.github.com/manual/gh_pr_merge)). That needs the head SHA in the state, a contract change, so it is listed as an open question below.
- Run it with `node server.js --provider=github` and the page shows its errors in a banner.

## Run it at login (launchd)

```bash
launchd/install.sh --provider=github
```

This writes `~/Library/LaunchAgents/local.pr-dashboard.plist` from `launchd/pr-dashboard.plist.template`, with the absolute paths of your current `node` and this folder filled in by `plutil`, and loads it with `launchctl bootstrap gui/$(id -u)`. It starts at login, restarts if it crashes (at most every 30 s), and logs to `~/Library/Logs/pr-dashboard.log`. A LaunchAgent runs in your GUI session, which notifications need ([launchctl(1)](https://keith.github.io/xcode-man-pages/launchctl.1.html); terminal-notifier's maintainer on agents versus daemons: [comment](https://github.com/julienXX/terminal-notifier/issues/259#issuecomment-5388375999)). Re-run it after you change Node versions. No sudo.

To remove it:

```bash
launchd/uninstall.sh
```

That runs `launchctl bootout` and deletes the plist. The log stays; delete it yourself if you want.

## Tests

```bash
node --test
```

55 tests in four files:
- `test/diff.test.js`: state diffing into events.
- `test/notify.test.js`: notification rules, including your own actions and bursts, URL checks, and safe arguments for `osascript` and terminal-notifier.
- `test/server.test.js`: the Host, Origin and token checks, each action's request handling (validation, the `allowed` flags, only known fields passed on), static-file traversal, the events feed, the event stream, and provider failure.
- `test/fixture.test.js`: the fixture timeline and actions.

## Not done, and limits

- `providers/github.js` is a stub, as agreed.
- Events live in memory only (the last 500). A restart empties the activity panel.
- Burst collapsing works per poll batch, as described above.
- The log file is never rotated. It grows by about one line per failed poll.
- Open contract questions from Phase 1 are still open: an issue on two boards or none, `""` as the actor for derived events, the stale threshold, unanswered review comments not counting as "Needs you", and showing required approvals. One more from the security review: adding the head SHA to each PR, so a merge can be pinned to the commit you approved.
