import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const chromePath = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const [, , url, out, clickText = ""] = process.argv;

if (!url || !out) {
  console.error("Usage: node tools/capture-site.mjs <url> <out> [clickText]");
  process.exit(1);
}

await mkdir(dirname(out), { recursive: true });

const port = 9333 + Math.floor(Math.random() * 1000);
const chrome = spawn(chromePath, [
  "--headless=new",
  "--disable-gpu",
  "--no-sandbox",
  "--hide-scrollbars",
  "--window-size=1884,916",
  `--remote-debugging-port=${port}`,
  "about:blank",
], { stdio: "ignore" });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function getWebSocketUrl() {
  for (let i = 0; i < 80; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json`);
      const targets = await res.json();
      const page = targets.find((target) => target.type === "page");
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch {
      await sleep(100);
    }
  }
  throw new Error("Chrome debugging endpoint did not start.");
}

const ws = new WebSocket(await getWebSocketUrl());
let id = 0;
const pending = new Map();

ws.addEventListener("message", (event) => {
  const data = JSON.parse(event.data);
  if (data.id && pending.has(data.id)) {
    pending.get(data.id)(data);
    pending.delete(data.id);
  }
});

await new Promise((resolve) => ws.addEventListener("open", resolve, { once: true }));

function send(method, params = {}) {
  const messageId = ++id;
  ws.send(JSON.stringify({ id: messageId, method, params }));
  return new Promise((resolve) => pending.set(messageId, resolve));
}

await send("Page.enable");
await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", {
  width: 1884,
  height: 916,
  deviceScaleFactor: 1,
  mobile: false,
});
await send("Page.navigate", { url });
await sleep(5500);

if (clickText) {
  await send("Runtime.evaluate", {
    expression: `
      (() => {
        const target = [...document.querySelectorAll('button, a, [role="button"]')]
          .find((el) => (el.innerText || el.textContent || '').trim().toLowerCase().includes(${JSON.stringify(clickText.toLowerCase())}));
        if (target) {
          target.click();
          return true;
        }
        return false;
      })()
    `,
  });
  await sleep(5500);
}

const shot = await send("Page.captureScreenshot", {
  format: "png",
  captureBeyondViewport: false,
  fromSurface: true,
});

if (!shot.result?.data) {
  throw new Error(JSON.stringify(shot));
}

await writeFile(out, Buffer.from(shot.result.data, "base64"));
ws.close();
chrome.kill();
