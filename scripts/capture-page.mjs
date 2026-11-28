#!/usr/bin/env node
// 뉴스 원문 페이지 전체 캡처 (headless Chrome + DevTools Protocol, 가로 1440px).
// 리더의 스크랩 이미지는 이 캡처에서 필요한 구간만 잘라 쓴다(PIL 등).
//
// usage: node scripts/capture-page.mjs <url> <out.png> [--wait-ms 4000] [--max-height 16000]
// - 디버깅 포트는 Chrome이 고르게 하고(--remote-debugging-port=0) DevToolsActivePort 파일에서 읽는다.
// - 성공, 실패와 관계없이 Chrome을 종료하고 임시 프로필 디렉터리를 지운다.

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const CALL_TIMEOUT_MS = 30000;

function parseArgs(argv) {
  const pos = [];
  const opt = { waitMs: 4000, maxHeight: 16000 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--wait-ms') opt.waitMs = Number(argv[++i]);
    else if (a === '--max-height') opt.maxHeight = Number(argv[++i]);
    else if (a === '--help' || a === '-h') { console.log('usage: node scripts/capture-page.mjs <url> <out.png> [--wait-ms 4000] [--max-height 16000]'); process.exit(0); }
    else if (a.startsWith('--')) throw new Error(`Unknown option: ${a}`);
    else pos.push(a);
  }
  if (pos.length !== 2) throw new Error('usage: node scripts/capture-page.mjs <url> <out.png> [--wait-ms N] [--max-height N]');
  const [url, out] = pos;
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error(`Invalid URL: ${url}`); }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error(`Only http(s) URLs are allowed: ${url}`);
  if (!out.endsWith('.png')) throw new Error(`Output must be a .png path: ${out}`);
  for (const [k, v] of Object.entries(opt)) if (!Number.isFinite(v) || v <= 0) throw new Error(`--${k} must be a positive number`);
  return { url, out, ...opt };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (p, ms, what) => Promise.race([
  p, new Promise((_, rej) => setTimeout(() => rej(new Error(`Timeout after ${ms}ms: ${what}`)), ms)),
]);

async function readDevToolsPort(profile, chrome) {
  const file = join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 100; i++) {
    if (chrome.exitCode !== null) throw new Error(`Chrome exited early (code ${chrome.exitCode})`);
    if (existsSync(file)) {
      const port = Number(readFileSync(file, 'utf8').split('\n')[0]);
      if (port > 0) return port;
    }
    await sleep(100);
  }
  throw new Error('Chrome did not report a DevTools port within 10s');
}

async function capture({ url, out, waitMs, maxHeight }) {
  const profile = mkdtempSync(join(tmpdir(), 'npn-capture-'));
  const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--remote-debugging-port=0',
    `--user-data-dir=${profile}`, '--window-size=1440,900', 'about:blank'], { stdio: 'ignore' });
  let ws;
  try {
    const port = await readDevToolsPort(profile, chrome);
    const targets = await withTimeout(fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()), 10000, 'list targets');
    const target = targets.find((t) => t.type === 'page');
    if (!target) throw new Error('No page target in Chrome');

    ws = new WebSocket(target.webSocketDebuggerUrl);
    await withTimeout(new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', () => reject(new Error('WebSocket error while connecting')), { once: true });
    }), 10000, 'WebSocket open');

    let id = 0;
    const pending = new Map();
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(e.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    });
    ws.addEventListener('close', () => { for (const [, res] of pending) res({ error: { message: 'WebSocket closed' } }); pending.clear(); });
    const send = async (method, params = {}) => {
      const i = ++id;
      const res = await withTimeout(new Promise((r) => { pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); }), CALL_TIMEOUT_MS, method);
      if (res.error) throw new Error(`${method}: ${res.error.message}`);
      return res.result;
    };

    await send('Network.setUserAgentOverride', { userAgent: UA });
    await send('Page.enable');
    const nav = await send('Page.navigate', { url });
    if (nav.errorText) throw new Error(`Navigation failed: ${nav.errorText}`);
    await sleep(waitMs);
    const total = (await send('Runtime.evaluate', { expression: 'document.documentElement.scrollHeight', returnByValue: true })).result.value;
    for (let y = 0; y < total; y += 800) {  // lazy 로딩 요소를 띄우기 위해 끝까지 스크롤
      await send('Runtime.evaluate', { expression: `window.scrollTo(0, ${y})` });
      await sleep(250);
    }
    await send('Runtime.evaluate', { expression: 'window.scrollTo(0,0)' });
    await sleep(1500);
    const { width, height } = (await send('Page.getLayoutMetrics')).cssContentSize;
    const shot = await send('Page.captureScreenshot', {
      format: 'png', captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: Math.min(width, 1440), height: Math.min(height, maxHeight), scale: 1 },
    });
    writeFileSync(out, Buffer.from(shot.data, 'base64'));
    return { width, height, out };
  } finally {
    try { ws?.close(); } catch {}
    if (chrome.exitCode === null) {
      chrome.kill('SIGTERM');
      await Promise.race([new Promise((r) => chrome.once('exit', r)), sleep(5000)]);
      if (chrome.exitCode === null) { chrome.kill('SIGKILL'); await Promise.race([new Promise((r) => chrome.once('exit', r)), sleep(2000)]); }
    }
    rmSync(profile, { recursive: true, force: true });
  }
}

try {
  const result = await capture(parseArgs(process.argv.slice(2)));
  console.log(JSON.stringify(result));
} catch (err) {
  console.error(String(err.message || err));
  process.exit(1);
}
