// Takes the Phase 1 screenshots with the Google Chrome already installed, over the DevTools protocol.
// Needs Node 22+ (global WebSocket). Start `node mockups/serve.js` first, then:
//   node mockups/screenshot.js [a,b,c] [http://127.0.0.1:8000]
// Writes mockups/screenshots/<mock-up>-<width>-<light|dark>.png, full page, at 1x.
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const which = (process.argv[2] || 'a,b,c').split(',');
const base = process.argv[3] || 'http://127.0.0.1:8000';
const chrome = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const port = 9333;
const profile = await mkdtemp(join(tmpdir(), 'pr-dash-shots-')); // throwaway profile, deleted at the end
const proc = spawn(chrome, ['--headless=new', `--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1',
  `--user-data-dir=${profile}`, '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));

try {
  let target;
  for (let i = 0; i < 50 && !target; i++) {
    await sleep(200);
    target = await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json()).then(l => l.find(t => t.type === 'page')).catch(() => null);
  }
  if (!target) throw new Error('Chrome did not start its DevTools endpoint');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0;
  const calls = new Map(), waits = [];
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) return calls.get(m.id)?.(m);
    for (const w of waits.filter(w => w.method === m.method)) { waits.splice(waits.indexOf(w), 1); w.resolve(m.params); }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const id = ++seq;
    calls.set(id, m => { calls.delete(id); m.error ? rej(new Error(`${method}: ${m.error.message}`)) : res(m.result); });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const next = method => new Promise(resolve => waits.push({ method, resolve }));

  await send('Page.enable');
  for (const m of which) for (const width of [1440, 800]) for (const scheme of ['light', 'dark']) {
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
    await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
    const loaded = next('Page.loadEventFired');
    await send('Page.navigate', { url: `${base}/${m}/` });
    await loaded;
    await sleep(1200); // fixture fetch and first render
    // Grow the window to the page height so sticky panes span the whole capture, as on a tall screen.
    const { cssContentSize } = await send('Page.getLayoutMetrics');
    const height = Math.min(Math.ceil(cssContentSize.height), 6000);
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await sleep(400);
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    const file = join(import.meta.dirname, 'screenshots', `${m}-${width}-${scheme}.png`);
    await writeFile(file, Buffer.from(data, 'base64'));
    console.log(`${file} (${width}x${height})`);
  }
  ws.close();
} finally {
  proc.kill();
  await sleep(300);
  await rm(profile, { recursive: true, force: true });
}
