# PR dashboard

A local page for one engineer: open pull requests they authored, issues assigned to them on two GitHub Projects boards, live updates and macOS notifications, and four confirmed write actions. It runs on 127.0.0.1 only, with Node and no npm packages.

## Status

- **Phase 1 (this commit): research and three mock-ups.** Everything is in [`mockups/`](mockups/); start with [`mockups/README.md`](mockups/README.md).
- **Phase 2: the app.** Not started. It waits for a pick of mock-up A, B or C.

## Look at the mock-ups

```bash
node mockups/serve.js
```

Open http://127.0.0.1:8000/. The pages use fake data in `mockups/fixture.json` and `mockups/events.json`, and send nothing anywhere.

## What runs, and what it touches

| File | What it does | Network |
|---|---|---|
| `mockups/serve.js` | Static file server for `mockups/` | Listens on 127.0.0.1:8000 only |
| `mockups/shared.js`, `mockups/*/index.html` | The mock-ups, plain browser JavaScript | `fetch()` of the two JSON files from the same server |
| `mockups/screenshot.js` | Starts Google Chrome headless with a throwaway profile and saves screenshots | DevTools on 127.0.0.1:9333, pages from 127.0.0.1:8000 |

There are no dependencies, no install step and no build step. `serve.js` needs Node 20.11 or newer; `screenshot.js` needs Node 22 or newer for its built-in WebSocket.
