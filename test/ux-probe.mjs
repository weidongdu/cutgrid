// UX 测量脚本：用 CDP 读取真实 DOM 像素坐标，定位时间轴对齐与操作语义问题。
// 用法：先 `node server.mjs --port 17861 --ffmpeg-dir test/tools/bin`，再 `node test/cdp-launch.mjs`，最后跑本脚本。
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
  if (m.id && pending.has(m.id)) { const { res, rej } = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result); }
};
const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function ev(session, expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }, session);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
  return r.result.value;
}
async function waitFor(session, expr, timeout = 20000) {
  const t = Date.now();
  while (Date.now() - t < timeout) { const v = await ev(session, expr); if (v) return v; await sleep(120); }
  throw new Error('timeout: ' + expr);
}

const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
await send('Page.enable', {}, sessionId);
await send('Runtime.enable', {}, sessionId);
await send('Page.navigate', { url: BASE }, sessionId);
await waitFor(sessionId, "document.readyState==='complete' && !!document.getElementById('pathInput')");

const file = process.argv[2] || process.env.CUTGRID_SAMPLE || path.resolve('test/fixtures/sample.mp4');
// 先等 boot 恢复服务端工程，避免重复 open 清空 clips
let restored = true;
try { await waitFor(sessionId, "!!project", 6000); } catch { restored = false; }
if (!restored) {
  await ev(sessionId, `document.getElementById('pathInput').value=${JSON.stringify(file)}`);
  await ev(sessionId, "[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='打开').click()");
  await waitFor(sessionId, "document.querySelectorAll('#srctrack .gop').length>0 && document.querySelectorAll('#wavetrack .wcol').length>0", 40000);
}

// 建两段相距较远的片段，暴露输出轨与原片的位置脱节
if (!(await ev(sessionId, "clips().length>0"))) {
  for (const [a, b] of [[2, 4], [30, 33]]) {
    const before = await ev(sessionId, "clips().length");
    await ev(sessionId, `(()=>{const g=document.querySelectorAll('#srctrack .gop');g[${a}].click();g[${b}].dispatchEvent(new MouseEvent('click',{bubbles:true,shiftKey:true}));document.getElementById('btnAdd').click();return 1})()`);
    await waitFor(sessionId, `clips().length>${before}`, 10000);
  }
}

const measure = `(()=>{
  const box=e=>{const b=e.getBoundingClientRect();return {l:Math.round(b.left),w:Math.round(b.width)}};
  const gops=[...document.querySelectorAll('#srctrack .gop')];
  const cols=[...document.querySelectorAll('#wavetrack .wcol')];
  const marks=[...document.querySelectorAll('#ruler span')];
  const px=e=>Math.round(e.getBoundingClientRect().left);
  return {
    zoom:document.getElementById('zl').textContent,
    step:Math.round(gops.length/Math.max(1,document.querySelectorAll('#ruler span').length)),
    gopLefts:gops.slice(0,4).map(px),
    gopWidths:gops.slice(0,4).map(g=>box(g).w),
    colLefts:cols.slice(0,4).map(px),
    rulerMarks:marks.slice(0,4).map(s=>({l:px(s),t:s.textContent})),
    rulerLines:[...document.querySelectorAll('#ruler i')].slice(0,4).map(px),
    playhead:px(document.getElementById('playhead')),
    trackScroll:{left:document.getElementById('tlscroll').scrollLeft,width:document.getElementById('tlscroll').scrollWidth},
    oclips:[...document.querySelectorAll('#outtrack .oclip')].map(o=>({...box(o),txt:o.textContent.replace(/\\s+/g,' ').trim().slice(0,46)})),
    toolbar:[...document.querySelectorAll('.tltool button')].map(b=>({t:b.textContent.trim(),disabled:b.disabled,title:(b.title||'').slice(0,40)})),
    scope:document.getElementById('tlscope').textContent,
    pnumBadges:document.querySelectorAll('#srctrack .pnum').length,
    linkedBlocks:document.querySelectorAll('#srctrack .linked').length,
    marks:document.querySelectorAll('#ruler .mark').length,
    selectedGop:gops.findIndex(g=>g.classList.contains('edge'))
  };
})()`;

const before = await ev(sessionId, measure);
console.log('=== 100% ===');
console.log(JSON.stringify(before, null, 1));

await ev(sessionId, "document.querySelectorAll('.tlfoot .zoom button')[1].click()");
await sleep(300);
await ev(sessionId, "document.querySelectorAll('.tlfoot .zoom button')[1].click()");
await sleep(300);
const after = await ev(sessionId, measure);
console.log('=== zoom in x2 ===');
console.log(JSON.stringify(after, null, 1));

await ev(sessionId, "document.querySelectorAll('.tlfoot .zoom button')[0].click()");
await sleep(250);
await ev(sessionId, "document.querySelectorAll('.tlfoot .zoom button')[0].click()");
await sleep(250);
await ev(sessionId, "document.querySelectorAll('.tlfoot .zoom button')[0].click()");
await sleep(300);
console.log('=== zoom out x3 ===');
console.log(JSON.stringify(await ev(sessionId, measure), null, 1));

const shot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
fs.writeFileSync('test/ux-after.png', Buffer.from(shot.data, 'base64'));
console.log('screenshot: test/ux-after.png');

await send('Target.closeTarget', { targetId });
ws.close();
