// Takes full-page screenshots with the Google Chrome already installed, over the DevTools protocol.
// Needs Node 22+ (global WebSocket). Every target is shot 1440 and 800 px wide, in light and dark.
//   node scripts/screenshot.js NAME=URL[,NAME=URL...] [--out=DIR]
// Writes DIR/NAME-WIDTH-light.png and DIR/NAME-WIDTH-dark.png at 1x. DIR defaults to screenshots/.
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const out = resolve(args.find(a => a.startsWith('--out='))?.slice(6) || 'screenshots');
const targets = (args.find(a => !a.startsWith('--')) || '').split(',').filter(Boolean).map(t => {
  const i = t.indexOf('=');
  if (i < 1) throw new Error(`Expected NAME=URL, got "${t}"`);
  return [t.slice(0, i), t.slice(i + 1)];
});
if (!targets.length) throw new Error('Usage: node scripts/screenshot.js NAME=URL[,NAME=URL...] [--out=DIR]');
for (const [, url] of targets) if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(url)) throw new Error(`Only http://127.0.0.1 pages: ${url}`);

const chrome = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const port = 9333;
const profile = await mkdtemp(join(tmpdir(), 'pr-dash-shots-')); // throwaway profile, deleted at the end
const proc = spawn(chrome, ['--headless=new', `--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1',
  `--user-data-dir=${profile}`, '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));

try {
  await mkdir(out, { recursive: true });
  let target;
  for (let i = 0; i < 50 && !target; i++) {
    await sleep(200);
    target = await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json()).then(l => l.find(t => t.type === 'page')).catch(() => null);
  }
  if (!target) throw new Error('Chrome did not start its DevTools endpoint');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = fail; });
  let seq = 0;
  const calls = new Map(), waits = [];
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) return calls.get(m.id)?.(m);
    for (const w of waits.filter(w => w.method === m.method)) { waits.splice(waits.indexOf(w), 1); w.resolve(m.params); }
  };
  const send = (method, params = {}) => new Promise((ok, fail) => {
    const id = ++seq;
    calls.set(id, m => { calls.delete(id); m.error ? fail(new Error(`${method}: ${m.error.message}`)) : ok(m.result); });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const next = method => new Promise(resolve => waits.push({ method, resolve }));
  const go = async url => {
    const loaded = next('Page.loadEventFired');
    await send('Page.navigate', { url });
    await Promise.race([loaded, sleep(15_000)]);
  };

  await send('Page.enable');
  for (const [name, url] of targets) for (const width of [1440, 800]) for (const scheme of ['light', 'dark']) {
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
    await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
    await go('about:blank'); // a jump to a #fragment of the same page would fire no load event
    await go(url);
    await sleep(1500); // data fetch and first render
    // Grow the window to the page height so sticky panes span the whole capture, as on a tall screen.
    const { cssContentSize } = await send('Page.getLayoutMetrics');
    const height = Math.min(Math.ceil(cssContentSize.height), 6000);
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await sleep(400);
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    const file = join(out, `${name}-${width}-${scheme}.png`);
    await writeFile(file, Buffer.from(data, 'base64'));
    console.log(`${file} (${width}x${height})`);
  }
  ws.close();
} finally {
  proc.kill();
  await sleep(300);
  await rm(profile, { recursive: true, force: true });
}
