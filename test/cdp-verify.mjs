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
function send(method, params = {}, sessionId) {
  const id = ++seq;
  return new Promise((res, rej) => { pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function ev(session, expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }, session);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
  return r.result.value;
}
async function waitFor(session, expr, timeout = 15000) {
  const t = Date.now();
  while (Date.now() - t < timeout) { const v = await ev(session, expr); if (v) return v; await sleep(150); }
  throw new Error('waitFor timeout: ' + expr);
}

const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
await send('Page.enable', {}, sessionId);
await send('Runtime.enable', {}, sessionId);
await send('DOM.enable', {}, sessionId);
await send('Page.navigate', { url: BASE }, sessionId);
await waitFor(sessionId, "document.readyState==='complete' && !!document.getElementById('pathInput')");

console.log('1) 页面加载 OK, title=', await ev(sessionId, 'document.title'));

await ev(sessionId, "[...document.querySelectorAll('button')].find(b=>b.textContent.includes('运行环境自检')).click()");
const doctorToast = await waitFor(sessionId, "[...document.querySelectorAll('div')].map(d=>d.textContent).find(t=>t&&(t.includes('自检通过')||t.includes('自检未通过')))");
console.log('2) 环境自检 toast =', doctorToast);

const filePath = process.env.CUTGRID_SAMPLE || path.resolve('test/fixtures/sample.mp4');
await ev(sessionId, 'ensurePicker()');
const { root } = await send('DOM.getDocument', {}, sessionId);
const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: '#filePicker' }, sessionId);
await send('DOM.setFileInputFiles', { files: [filePath], nodeId }, sessionId);
const openToast = await waitFor(sessionId, "[...document.querySelectorAll('div')].map(d=>d.textContent).find(t=>t&&t.includes('已载入'))");
const gopCount = await ev(sessionId, "document.querySelectorAll('#srctrack .gop').length");
console.log('3) 打开素材 toast =', openToast, '| GOP 块 =', gopCount);

await waitFor(sessionId, "document.getElementById('player').readyState>=1 && document.querySelectorAll('#wavetrack .wcol').length>0", 40000);
const pv = await ev(sessionId, "(()=>{const v=document.getElementById('player');return {src:v.currentSrc.split('?')[0],ready:v.readyState,w:v.videoWidth,h:v.videoHeight,dur:+v.duration.toFixed(2),muted:v.muted}})()");
console.log('3b) 真实视频画面 =', JSON.stringify(pv));
await ev(sessionId, "document.querySelector('.play').click()");
await sleep(1000);
const pl = await ev(sessionId, "(()=>{const v=document.getElementById('player');return {t:+v.currentTime.toFixed(2),paused:v.paused,audioBytes:v.webkitAudioDecodedByteCount,vol:v.volume}})()");
console.log('3c) 播放推进 / 音频解码 =', JSON.stringify(pl));
await ev(sessionId, "document.getElementById('player').pause();setTime(0)");
const media = await ev(sessionId, "(()=>({thumbs:document.querySelectorAll('#srctrack .gop img.thumb').length,loaded:[...document.querySelectorAll('#srctrack .gop img.thumb')].filter(x=>x.complete&&x.naturalWidth>0).length,waves:document.querySelectorAll('#wavetrack .wcol').length,bars:document.querySelectorAll('#wavetrack .wcol i').length}))()");
console.log('3d) 缩略图 / 波形 =', JSON.stringify(media));

await ev(sessionId, "(()=>{const g=document.querySelectorAll('#srctrack .gop');g[1].click();g[2].dispatchEvent(new MouseEvent('click',{bubbles:true,shiftKey:true}));return true})()");
await ev(sessionId, "document.getElementById('btnAdd').click()");
await waitFor(sessionId, "document.querySelectorAll('#outtrack .oclip').length>0");
console.log('4) 分割入轨 OK, 输出片段 =', await ev(sessionId, "document.querySelectorAll('#outtrack .oclip').length"));

await ev(sessionId, "[...document.querySelectorAll('#pvmodes button')].find(b=>b.textContent.includes('输出轨')).click()");
await waitFor(sessionId, "document.getElementById('vtag').textContent.includes('输出轨')", 6000);
console.log('4b) 输出轨连播模式 =', JSON.stringify(await ev(sessionId, "({tag:document.getElementById('vtag').textContent,hint:document.getElementById('modeHint').textContent})")));
await ev(sessionId, "setMode('source',document.querySelector('#pvmodes button'))");

await ev(sessionId, "[...document.querySelectorAll('.rtabs button')].find(b=>b.textContent.includes('执行命令')).click()");
await sleep(300);
const cmdText = await ev(sessionId, "document.getElementById('cmds').textContent");
console.log('5) 命令预览含 -c copy =', cmdText.includes('-c copy'), '| 含 ffconcat =', cmdText.includes('ffconcat version 1.0'));

await ev(sessionId, "[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='导出').click()");
await sleep(200);
const exportDir = path.resolve('test/export-out');
fs.mkdirSync(exportDir, { recursive: true });
await ev(sessionId, `document.getElementById('outDir').value=${JSON.stringify(exportDir)}`);
await ev(sessionId, "document.getElementById('outName').value='cdp-out.mp4'");
console.log('6a) 输出目录已设置为', exportDir);
await ev(sessionId, "document.getElementById('mbtn').click()");
await waitFor(sessionId, "document.getElementById('result').classList.contains('on')", 30000);
const result = await ev(sessionId, "document.getElementById('result-txt').textContent");
console.log('6) 导出结果 =', result);
const finalPath = result.match(/([A-Za-z]:[^\s]+?\.mp4)/)?.[1] || '';
console.log('6b) 目标文件存在 =', finalPath.startsWith(exportDir) && fs.existsSync(finalPath), '|', finalPath);

await ev(sessionId, 'playResult()');
await sleep(900);
const rv = await ev(sessionId, "(()=>{const v=document.getElementById('resultVideo');return {src:v.currentSrc.split('?')[0],ready:v.readyState,w:v.videoWidth,dur:+Number(v.duration||0).toFixed(2),shown:v.classList.contains('on')}})()");
console.log('6c) 导出结果播放器 =', JSON.stringify(rv));
await ev(sessionId, "closeMask('exportMask');[...document.querySelectorAll('#pvmodes button')].find(b=>b.textContent.includes('导出结果')).click()");
await sleep(800);
console.log('6d) 主预览切到导出结果 =', await ev(sessionId, "document.getElementById('vtag').textContent"));

const errs = [];
ws.onerror = (e) => errs.push(String(e));
console.log('CDP VERIFY:', gopCount > 0 && cmdText.includes('-c copy') && result.includes('逐字节未变') && pv.w > 0 && pl.t > 0 && media.waves > 0 && rv.w > 0 ? 'ALL PASS' : 'CHECK OUTPUT');
const shot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
fs.writeFileSync('test/cdp-screenshot.png', Buffer.from(shot.data, 'base64'));
console.log('screenshot saved: test/cdp-screenshot.png');
await send('Target.closeTarget', { targetId });
ws.close();
