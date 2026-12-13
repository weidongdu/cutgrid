// 交互语义验证：双轨列对齐、工具栏禁用态、打点已移除、导出结果区结构、reveal 路径校验。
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
// 页面 boot 会异步恢复服务端工程；必须先等它结束，否则会被误判成「无工程」而重复 open（会清空 clips）
let restored = true;
try { await waitFor(sessionId, "!!project", 6000); } catch { restored = false; }
if (!restored) {
  await ev(sessionId, `document.getElementById('pathInput').value=${JSON.stringify(file)}`);
  await ev(sessionId, "[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='打开').click()");
  await waitFor(sessionId, "document.querySelectorAll('#srctrack .gop').length>0 && document.querySelectorAll('#wavetrack .wcol').length>0", 40000);
}
if (!(await ev(sessionId, "clips().length>0"))) {
  for (const [a, b] of [[2, 4], [30, 33]]) {
    const before = await ev(sessionId, "clips().length");
    await ev(sessionId, `(()=>{const g=document.querySelectorAll('#srctrack .gop');g[${a}].click();g[${b}].dispatchEvent(new MouseEvent('click',{bubbles:true,shiftKey:true}));document.getElementById('btnAdd').click();return 1})()`);
    await waitFor(sessionId, `clips().length>${before}`, 10000);
  }
}

const disabledBefore = await ev(sessionId, "Object.fromEntries(['btnAdd','btnUnsel','btnDup','btnDel','btnSort'].map(id=>[id,document.getElementById(id).disabled]))");
console.log('1) 初始禁用态 =', JSON.stringify(disabledBefore));

await ev(sessionId, "document.querySelectorAll('#outtrack .oclip')[1].click()");
await sleep(700);
const link = await ev(sessionId, `(()=>{
  const c=clips()[selClip];
  const sc=document.getElementById('tlscroll');
  return {
    selClip, scope:document.getElementById('tlscope').textContent.trim(),
    linked:document.querySelectorAll('#srctrack .linked').length,
    expect:(c.gopEnd-c.gopStart+1),
    scrollLeft:Math.round(sc.scrollLeft),
    activeLabel:[...document.querySelectorAll('.tllabel .t')].map(t=>t.textContent.replace(/\\s+/g,' ').trim()),
    delEnabled:!document.getElementById('btnDel').disabled
  };
})()`);
console.log('2) 选中第 2 段 → 原片联动 =', JSON.stringify(link));

const align = await ev(sessionId, `(()=>{
  const gops=[...document.querySelectorAll('#srctrack .gop')];
  const rows=[...document.querySelectorAll('#outtrack .oclip')].map((o,i)=>{
    const c=clips()[i];
    const g=gops[c.gopStart], ge=gops[c.gopEnd];
    const ob=o.getBoundingClientRect(), gb=g.getBoundingClientRect(), gbe=ge.getBoundingClientRect();
    return {seg:i+1, gop:c.gopStart+1, leftDelta:Math.round(ob.left-gb.left), rightDelta:Math.round(ob.right-gbe.right), w:Math.round(ob.width)};
  });
  return {rows, sameScroller:document.getElementById('outtrack').parentElement.id, markBtn:!!document.getElementById('btnMark'), marks:document.querySelectorAll('#ruler .mark').length, playheadOut:!!document.getElementById('playheadOut')};
})()`);
console.log('3) 输出轨压在原片 GOP 下方 =', JSON.stringify(align));

const revealBad = await (await fetch(`${BASE}/api/reveal`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: 'C:\\Windows\\notepad.exe' }) })).json();
console.log('4) reveal 越界拒绝 =', JSON.stringify(revealBad));

const resultStructure = await ev(sessionId, `(()=>{
  const r=document.getElementById('result');
  return {hasName:!!document.getElementById('resName'),hasDir:!!document.getElementById('resDir'),buttons:[...r.querySelectorAll('.resbtns button')].map(b=>b.textContent.trim()),resultOn:r.classList.contains('on')};
})()`);
console.log('5) 导出结果区结构 =', JSON.stringify(resultStructure));

const outDir = path.resolve('test/export-out');
await ev(sessionId, `document.getElementById('exportMask').classList.add('on');document.getElementById('outDir').value=${JSON.stringify(outDir)};document.getElementById('outName').value='ux-out.mp4'`);
await ev(sessionId, "document.getElementById('mbtn').click()");
await waitFor(sessionId, "document.getElementById('result').classList.contains('on')", 40000);
const after = await ev(sessionId, `({name:document.getElementById('resName').textContent,dir:document.getElementById('resDir').textContent,txt:document.getElementById('result-txt').textContent.slice(0,120),revealBtn:!!document.getElementById('revealBtn')})`);
console.log('6) 导出后位置展示 =', JSON.stringify(after));

const shot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
fs.writeFileSync('test/ux-result.png', Buffer.from(shot.data, 'base64'));
await ev(sessionId, "closeMask('exportMask')");
await sleep(300);
const shot2 = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
fs.writeFileSync('test/ux-main.png', Buffer.from(shot2.data, 'base64'));
console.log('screenshots: test/ux-result.png / test/ux-main.png');

await send('Target.closeTarget', { targetId });
ws.close();
