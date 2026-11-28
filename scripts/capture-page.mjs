// 뉴스 원문 페이지 전체 캡처 (headless Chrome + DevTools Protocol, 가로 1440px).
// 리더의 스크랩 이미지는 이 캡처에서 필요한 구간만 잘라 쓴다(PIL 등).
// usage: node scripts/capture-page.mjs <url> <out.png> [debug-port]
import { spawn } from "node:child_process";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [url, out, port = "9333"] = process.argv.slice(2);
const CH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const profile = mkdtempSync(join(tmpdir(), "cdp-"));
const chrome = spawn(CH, [
  "--headless=new", "--disable-gpu", "--hide-scrollbars",
  `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  "--window-size=1440,900", "about:blank",
], { stdio: "ignore" });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let target;
for (let i = 0; i < 40 && !target; i++) {
  await sleep(250);
  try {
    const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    target = list.find((t) => t.type === "page");
  } catch {}
}
if (!target) { chrome.kill(); throw new Error("no chrome target"); }

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0;
const pending = new Map();
ws.addEventListener("message", (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
});
const send = (method, params = {}) => new Promise((res) => {
  const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params }));
});

await send("Network.setUserAgentOverride", { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36" });
await send("Page.enable");
await send("Page.navigate", { url });
await sleep(4000);
// scroll through to trigger lazy content
const h0 = await send("Runtime.evaluate", { expression: "document.documentElement.scrollHeight", returnByValue: true });
const total = h0.result.result.value;
for (let y = 0; y < total; y += 800) {
  await send("Runtime.evaluate", { expression: `window.scrollTo(0, ${y})` });
  await sleep(250);
}
await send("Runtime.evaluate", { expression: "window.scrollTo(0,0)" });
await sleep(1500);
const m = await send("Page.getLayoutMetrics");
const { width, height } = m.result.cssContentSize;
const shot = await send("Page.captureScreenshot", {
  format: "png", captureBeyondViewport: true,
  clip: { x: 0, y: 0, width: Math.min(width, 1440), height: Math.min(height, 16000), scale: 1 },
});
writeFileSync(out, Buffer.from(shot.result.data, "base64"));
console.log(JSON.stringify({ width, height }));
ws.close();
chrome.kill();
