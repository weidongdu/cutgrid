// 在常见桌面视口（1440×900）下截取主界面，确认画面、波形、双轨联动与导出入口的最终视觉。
import fs from 'node:fs';
import path from 'node:path';

const BASE = `http://127.0.0.1:${process.env.CUTGRID_PORT || 17861}`;
const version = await (await fetch(`http://127.0.0.1:${process.env.CDP_PORT || 9222}/json/version`)).json();
const ws = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let seq = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { const { res } = pending.get(m.id); pending.delete(m.id); res(m.result); }
};
const send = (method, params = {}, sessionId) => new Promise((res) => { const id = ++seq; pending.set(id, { res }); ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ev = async (session, expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true }, session)).result.value;

const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
await send('Page.enable', {}, sessionId);
await send('Runtime.enable', {}, sessionId);
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
await send('Page.navigate', { url: BASE }, sessionId);
await sleep(4000);

// 选中第 2 段，展示原片联动 + 自动滚动
await ev(sessionId, "(()=>{const o=document.querySelectorAll('#outtrack .oclip');if(o[1])o[1].click();return 1})()");
await sleep(700);
const state = await ev(sessionId, "({clips:clips().length,linked:document.querySelectorAll('#srctrack .linked').length,scope:document.getElementById('tlscope').textContent.trim(),timelineFits:Math.round(document.querySelector('.timeline').getBoundingClientRect().bottom)<=innerHeight})");
console.log('state =', JSON.stringify(state));

let shot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
fs.writeFileSync('test/ux-final.png', Buffer.from(shot.data, 'base64'));
console.log('saved test/ux-final.png');

// 打开导出弹层并跑一次导出，截结果区（展示文件名/目录/三个操作）
const outDir = path.resolve('test/export-out');
await ev(sessionId, `document.getElementById('exportMask').classList.add('on');document.getElementById('outDir').value=${JSON.stringify(outDir)};document.getElementById('outName').value='final-demo.mp4'`);
await ev(sessionId, "document.getElementById('mbtn').click()");
for (let i = 0; i < 100; i++) { if (await ev(sessionId, "document.getElementById('result').classList.contains('on')")) break; await sleep(300); }
await sleep(400);
shot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
fs.writeFileSync('test/ux-final-result.png', Buffer.from(shot.data, 'base64'));
console.log('saved test/ux-final-result.png', JSON.stringify(await ev(sessionId, "({name:document.getElementById('resName').textContent,dir:document.getElementById('resDir').textContent})")));

await send('Target.closeTarget', { targetId });
ws.close();
