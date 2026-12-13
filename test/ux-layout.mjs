import fs from 'node:fs';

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

const { targetId } = await send('Target.createTarget', { url: BASE });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
await send('Page.enable', {}, sessionId);
await send('Runtime.enable', {}, sessionId);
await sleep(3200);

await ev(sessionId, "(()=>{const o=document.querySelectorAll('#outtrack .oclip');if(o[1])o[1].click();return 1})()");
await sleep(800);

const out = await ev(sessionId, `(()=>{
  const rect=e=>{const b=e.getBoundingClientRect();return {w:Math.round(b.width),h:Math.round(b.height),x:Math.round(b.left),y:Math.round(b.top)}};
  const t=document.getElementById('outtrack'),sc=document.getElementById('tlscroll');
  const oc=[...document.querySelectorAll('#outtrack .oclip')];
  const rows=[...document.querySelectorAll('#props .row')];
  const pick=t=>rows.find(r=>r.textContent.includes(t));
  const row=pick('输出轨片段')||rows[0];
  const sp=row.querySelector('span'),b=row.querySelector('b');
  const tl=document.querySelector('.timeline');
  const pv=document.querySelector('.preview');
  const vw=document.getElementById('viewer');
  return {
    vp:{w:innerWidth,h:innerHeight},
    rowText:sp.textContent, span:rect(sp), row:rect(row),
    spanWhiteSpace:getComputedStyle(sp).whiteSpace, spanFlex:getComputedStyle(sp).flex,
    rowDisplay:getComputedStyle(row).display,
    props:rect(document.getElementById('props')),
    preview:rect(pv), viewer:rect(vw), timeline:rect(tl),
    timelineFits: rect(tl).y+rect(tl).h <= innerHeight,
    outtrack:{pos:getComputedStyle(t).position,left:getComputedStyle(t).left,...rect(t)},
    oclips:oc.map(o=>({...rect(o),txt:o.textContent.replace(/\\s+/g,' ').trim().slice(0,28)})),
    scrollLeft:Math.round(sc.scrollLeft), scrollClient:Math.round(sc.clientWidth), scrollWidth:Math.round(sc.scrollWidth),
    tlscroll:rect(sc)
  };
})()`);
console.log(JSON.stringify(out, null, 1));
await send('Target.closeTarget', { targetId });
ws.close();
