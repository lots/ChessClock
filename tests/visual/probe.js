#!/usr/bin/env node
'use strict';
/**
 * probe.js —— 用无头 Chrome/Edge 的 DevTools 协议做**真实手势探针**
 *
 *     node tests/visual/probe.js
 *     node tests/visual/probe.js --scene help
 *
 * 和 tests/visual/build.js（只截图）不同，这个脚本会：
 *   1. 用手机尺寸（默认 390×844，`--size=390x844` 可改）打开页面
 *   2. 找到设置页的滚动区 `.scroll`，量出 scrollHeight / clientHeight
 *   3. 派发真实的触摸事件（touchStart → touchMove ×N → touchEnd），
 *      用的就是 CDP 的 Input.dispatchTouchEvent —— 和手指划屏是同一路径
 *   4. 读回 scrollTop，确认**真的被拖动了**
 *
 * 依赖：Chrome 或 Edge（用 CHROME_PATH 指定），Node ≥ 22（内置 WebSocket / fetch）。
 * 需要能正常启动浏览器（沙箱里跑不了 Chrome）。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');

function arg(name, dflt) {
  const p = process.argv.find((a) => a.startsWith('--' + name + '='));
  return p ? p.slice(name.length + 3) : dflt;
}
const SCENE = arg('scene', 'setup');
const [W, H] = arg('size', '390x844').split('x').map(Number);
const DY = Number(arg('dy', '260'));          // 往上拖多少像素
const PORT = Number(arg('port', String(9333 + Math.floor(Math.random() * 400))));

function findChrome() {
  if (process.env.CHROME_PATH) { return process.env.CHROME_PATH; }
  const cands = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium'
  ];
  for (const c of cands) { if (fs.existsSync(c)) { return c; } }
  return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cdpTarget(port, url) {
  // 打开一个标签页，返回它的 webSocketDebuggerUrl
  const res = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  if (!res.ok) { throw new Error('open tab failed: ' + res.status); }
  return res.json();
}

(async () => {
  const chrome = findChrome();
  if (!chrome) { console.error('没找到 Chrome / Edge'); process.exit(1); }

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-'));
  const page = 'file:///' + path.join(ROOT, 'index.html').replace(/\\/g, '/') +
    (SCENE === 'setup' ? '' : '?scene=' + SCENE);

  const proc = spawn(chrome, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
    '--no-default-browser-check', '--mute-audio',
    '--user-data-dir=' + profile,
    '--window-size=' + W + ',' + H,
    '--force-device-scale-factor=2',
    '--remote-debugging-port=' + PORT,
    'about:blank'
  ], { stdio: 'ignore' });

  try {
    // 等 DevTools 端口起来
    let ver = null;
    for (let i = 0; i < 60; i++) {
      try { ver = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); break; }
      catch (e) { await sleep(150); }
    }
    if (!ver) { throw new Error('DevTools 端口没起来'); }

    const tab = await cdpTarget(PORT, page);
    const ws = new WebSocket(tab.webSocketDebuggerUrl);
    let id = 0;
    const pending = new Map();
    const send = (method, params) => new Promise((resolve, reject) => {
      const mid = ++id;
      pending.set(mid, { resolve, reject });
      ws.send(JSON.stringify({ id: mid, method, params: params || {} }));
    });
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) { p.reject(new Error(msg.error.message)); } else { p.resolve(msg.result); }
      }
    });
    await new Promise((r) => ws.addEventListener('open', r, { once: true }));

    await send('Page.enable');
    await send('Runtime.enable');
    await sleep(900);   // 让 app.js 跑完启动流程

    // 手机触摸（有些 Chrome 版本要显式打开触摸模拟，gesture 才会被当成触摸滚动）
    await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await send('Emulation.setDeviceMetricsOverride', {
      width: W, height: H, deviceScaleFactor: 2, mobile: true
    });
    await sleep(250);

    const measure = async () => {
      const r = await send('Runtime.evaluate', {
        expression: `(() => {
          const sc = document.querySelector('#screen-setup:not([hidden]) .scroll')
                  || document.querySelector('.screen:not([hidden]) .scroll');
          if (!sc) return { found: false };
          const cs = getComputedStyle(sc);
          return {
            found: true,
            scrollHeight: sc.scrollHeight, clientHeight: sc.clientHeight,
            scrollTop: sc.scrollTop, overflowY: cs.overflowY,
            touchAction: cs.touchAction, atBottom: sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 1
          };
        })()`, returnByValue: true
      });
      return r.result.value;
    };

    const before = await measure();
    if (!before.found) { throw new Error('页面里没找到 .scroll'); }

    // 真实触摸拖拽：从下半屏往上划
    const x = Math.round(W / 2);
    const y0 = Math.round(H * 0.72);
    await send('Input.dispatchTouchEvent', {
      type: 'touchStart', touchPoints: [{ x, y: y0, id: 1, radiusX: 6, radiusY: 6, force: 1 }]
    });
    const STEPS = 12;
    for (let i = 1; i <= STEPS; i++) {
      await send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x, y: y0 - Math.round((DY * i) / STEPS), id: 1, radiusX: 6, radiusY: 6, force: 1 }]
      });
      await sleep(16);
    }
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(500);

    const after = await measure();
    console.log('scene        :', SCENE, `(${W}×${H})`);
    console.log('content      :', before.scrollHeight, 'px tall, viewport', before.clientHeight, 'px');
    console.log('overflow-y   :', before.overflowY, '| touch-action:', before.touchAction);
    console.log('scrollTop    :', before.scrollTop, '→', after.scrollTop, `(drag ${DY}px up)`);
    const moved = after.scrollTop > before.scrollTop + 20;
    console.log(moved ? 'RESULT: OK  拖动可以滚动设置页' : 'RESULT: FAIL  拖动没有让页面滚动');
    ws.close();
    process.exitCode = moved ? 0 : 2;
  } catch (e) {
    console.error('probe failed:', e.message);
    process.exitCode = 1;
  } finally {
    try { proc.kill(); } catch (e) {}
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) {}
  }
})();
