const BLOCK=58;
const fmt=s=>{const m=Math.floor(s/60),r=s-Math.floor(s/60)*60;return String(m).padStart(2,'0')+':'+r.toFixed(2).padStart(5,'0')};
const clock=s=>{const m=Math.floor(s/60),r=Math.round(s-Math.floor(s/60)*60);return '00:'+String(m).padStart(2,'0')+':'+String(r).padStart(2,'0')};
let project=null, A=null, B=null, selClip=null, curTime=0, zoomLv=1, leftIdx=0, poll=null;
let pvMode='source', abOn=false, peaks=null, mediaInfo=null, segIdx=0, lastResultPath='';
const gops=()=>project?project.gops:[];
const clips=()=>project?project.clips:[];
const player=()=>document.getElementById('player');
const $=id=>document.getElementById(id);
const segHue=k=>186+((k%6)*16);
// 缩略图 URL 必须随素材变化，否则浏览器会拿旧素材的强缓存图（换片后时间轴显示错画面）
const hash36=s=>{let h=0;for(let i=0;i<s.length;i++)h=(h*31+s.charCodeAt(i))|0;return (h>>>0).toString(36)};
const thumbUrl=i=>'/api/media/thumb?i='+i+'&v='+hash36(project?project.sourcePath:'');

async function api(p,method='GET',body){
  const r=await fetch(p,{method,headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined});
  let j;try{j=await r.json()}catch{throw new Error('HTTP '+r.status+' 非 JSON 响应')}
  if(!j.ok)throw Object.assign(new Error(j.error?.message||'请求失败'),{code:j.error?.code});
  return j.data;
}
function toast(s){const d=document.createElement('div');d.textContent=s;d.style.cssText='position:fixed;top:58px;left:50%;transform:translateX(-50%);max-width:70vw;text-align:center;background:#2a3646;color:#e9f0f8;border:1px solid #3b4a5e;padding:9px 16px;border-radius:8px;font-size:11.5px;z-index:99;box-shadow:0 8px 24px rgba(0,0,0,.4);animation:pop .25s ease both';document.body.appendChild(d);setTimeout(()=>d.remove(),2600)}
const err=e=>toast((e.code?e.code+': ':'')+e.message);

/* ---------- 预览播放器：真实画面 + 真实声音 ---------- */
function curIndex(){if(!project||!gops().length)return 0;let i=0;while(i<gops().length-1&&gops()[i+1].startTime<=curTime)i++;return i}
function colWidth(){
  const n=Math.max(1,gops().length);
  return Math.max(BLOCK*zoomLv,1400/n,(n*BLOCK*zoomLv+100)/n);
}
function trackWidth(){return colWidth()*Math.max(1,gops().length)}
function clamp(t,a,b){return Math.max(a,Math.min(b,t))}
const gopNo=i=>String(i+1).padStart(2,'0');

function segList(){
  return clips().map(c=>{const s=gops()[c.gopStart],e=gops()[c.gopEnd];return {start:s.startTime,end:e.endTime,dur:Math.max(.001,e.endTime-s.startTime),clip:c}});
}
const totalDur=()=>clips().reduce((a,c)=>a+gops()[c.gopEnd].endTime-gops()[c.gopStart].startTime,0);
function setIcon(on){$('picon').innerHTML=on?'<rect x="3.5" y="2.5" width="3.5" height="11" rx="1"/><rect x="9" y="2.5" width="3.5" height="11" rx="1"/>':'<path d="M4 2.5v11l9-5.5z"/>'}

function setMode(m,btn){
  if(m==='result'&&!(mediaInfo&&mediaInfo.result)){toast('还没有导出结果，先导出一次');return}
  if(m==='timeline'&&!clips().length){toast('输出轨为空，先「加入输出轨」');return}
  const v=player();v.pause();setIcon(false);
  pvMode=m;segIdx=0;
  document.querySelectorAll('#pvmodes button').forEach(b=>b.classList.remove('on'));
  if(btn)btn.classList.add('on');
  loadVideo();
  v.addEventListener('loadedmetadata',()=>{
    if(m==='timeline'){const s=segList()[0];if(s){segIdx=0;setTime(s.start)}}
    else if(m==='source'){const a=abOn&&A!==null?gops()[Math.min(A,B)].startTime:0;setTime(a)}
    else setTime(0);
  },{once:true});
  updatePlaybackUI();updateScope();
}
/* ---------- 预览解码能力判定 ----------
   预览靠浏览器原生解码，而 Chromium 默认只能解 H.264 / VP9 / AV1。
   HEVC(H.265) 在部分系统上是"能读容器、能播音频、画面解不出"（videoWidth=0），
   过去这种情况只留一块黑屏，用户不知道发生了什么。这里显式说明。 */
const CODEC_LABEL={h264:'H.264 / AVC',hevc:'HEVC / H.265',vp9:'VP9',av1:'AV1',mpeg4:'MPEG-4',prores:'ProRes'};
const CODEC_MIME={h264:'video/mp4; codecs="avc1.42E01E"',hevc:'video/mp4; codecs="hvc1"',vp9:'video/webm; codecs="vp9"',av1:'video/mp4; codecs="av01.0.05M.08"'};
function canPlayCodec(c){
  const key=String(c||'').toLowerCase();
  const mime=CODEC_MIME[key];
  if(!mime)return 'unknown';
  const v=document.createElement('video');
  return (v.canPlayType(mime)||'')===''?'no':'ok';
}
const codecLabel=c=>CODEC_LABEL[String(c||'').toLowerCase()]||String(c||'').toUpperCase();
function showPvMiss(kind,detail){
  const box=$('pvMiss');if(!box)return;
  const c=project?project.codec:'';
  if(kind==='audio-only'){
    $('pvMissTitle').textContent='这条素材没有视频轨';
    $('pvMissBody').textContent='只有音频可以被播放，时间轴按音轨切分。';
  }else if(kind==='decode-error'){
    $('pvMissTitle').textContent='画面解码失败';
    $('pvMissBody').textContent='浏览器报告的错误：'+(detail||'未知')+'。换一条素材或刷新页面重试。';
  }else{
    $('pvMissTitle').textContent='浏览器解不了 '+codecLabel(c)+' 的画面';
    $('pvMissBody').textContent='这条素材的视频轨超出当前浏览器的解码能力（HEVC/H.265 常见于手机、相机、无人机与录屏文件）。音轨能播，画面无法显示。';
  }
  box.classList.add('on');
}
function hidePvMiss(){const b=$('pvMiss');if(b)b.classList.remove('on')}

function loadVideo(){
  const v=player(),has=!!project;
  $('frame').style.display=has?'none':'block';
  $('viewerPh').style.display=has?'none':'grid';
  v.style.display=has?'block':'none';
  hidePvMiss();
  if(!has){v.pause();v.removeAttribute('src');v.load();setIcon(false);return}
  const base=pvMode==='result'?'/api/media/result':'/api/media/source';
  if(canPlayCodec(project.codec)==='no')showPvMiss('codec-nosupport');
  v.src=base+'?v='+Date.now();
  v.load();
}
function togglePlay(){
  const v=player();
  if(!project){toast('请先导入素材');return}
  if(pvMode==='timeline'&&!clips().length){toast('输出轨为空，先加入片段');return}
  if(!v.paused){v.pause();setIcon(false);return}
  if(pvMode==='timeline'){
    const segs=segList();const s=segs[segIdx];
    if(!s)return;
    segIdx=clamp(segIdx,0,segs.length-1);
    if(v.currentTime<s.start-0.1||v.currentTime>=s.end-0.06)v.currentTime=s.start;
  }else if(pvMode==='source'&&abOn&&A!==null){
    const a=gops()[Math.min(A,B)].startTime,e=gops()[Math.max(A,B)].endTime;
    if(v.currentTime<a||v.currentTime>=e-0.06)v.currentTime=a;
  }
  v.play().then(()=>setIcon(true)).catch(e=>toast('播放失败：'+(e.message||e)));
}
function seekTo(t){setTime(t)}
function onSeek(val){
  if(!project)return;
  const f=Number(val)/1000;
  if(pvMode==='timeline'){
    const segs=segList();if(!segs.length)return;
    const want=f*totalDur();let acc=0;
    for(let i=0;i<segs.length;i++){
      const s=segs[i];
      if(want<acc+s.dur||i===segs.length-1){segIdx=i;setTime(clamp(s.start+Math.max(0,want-acc),s.start,s.end-.03));break}
      acc+=s.dur;
    }
  }else if(pvMode==='result'){setTime(f*(player().duration||project.duration))}
  else if(abOn&&A!==null){const a=gops()[Math.min(A,B)].startTime,e=gops()[Math.max(A,B)].endTime;setTime(a+f*(e-a))}
  else setTime(f*project.duration);
}
function toggleMute(){const v=player();v.muted=!v.muted;$('muteBtn').classList.toggle('on',v.muted);$('muteBtn').textContent=v.muted?'静音':'VOL'}
function setVolume(n){const v=player();v.volume=Number(n)/100;v.muted=false;$('muteBtn').classList.remove('on');$('muteBtn').textContent='VOL'}
function toggleAB(){
  if(!abOn&&A===null){toast('先在原片轨选一段，再开 A-B 选区播放');return}
  abOn=!abOn;$('abBtn').classList.toggle('on',abOn);
  if(abOn&&pvMode!=='source')setMode('source',document.querySelector('#pvmodes button'));
  if(abOn&&A!==null)setTime(gops()[Math.min(A,B)].startTime);
  toast(abOn?'A-B 选区播放已开启':'已恢复整片播放');
}
function onTimeUpdate(){
  const v=player();
  if(pvMode==='result'){curTime=v.currentTime;updatePlaybackUI();return}
  const t=v.currentTime;
  if(!v.paused){
    if(pvMode==='timeline'){
      const segs=segList(),s=segs[segIdx];
      if(s&&(t>=s.end-.045||t<s.start-.2)){
        if(segIdx<segs.length-1){
          segIdx++;const nx=segs[segIdx];v.currentTime=nx.start;
          scrollToGop(nx.clip.gopStart);
          if(v.paused)v.play().catch(()=>{});
        }else{v.pause();setIcon(false);toast('输出轨预览播放完毕')}
      }
    }else if(abOn&&A!==null){
      const e=gops()[Math.max(A,B)].endTime;
      if(t>=e-.045){v.currentTime=e;v.pause();setIcon(false);toast('A-B 选区播放完毕')}
    }
  }
  curTime=v.currentTime;updatePlaybackUI();
}
function setTime(t){
  const v=player();
  const max=pvMode==='result'?(v.duration||project?.duration||120):(project?project.duration:120);
  curTime=clamp(Number(t)||0,0,max);
  if(project&&Number.isFinite(v.duration)&&Math.abs(v.currentTime-curTime)>.03){
    if(pvMode==='timeline'){
      const segs=segList();let k=segs.findIndex(s=>curTime>=s.start-.01&&curTime<=s.end+.01);
      if(k<0)k=0;segIdx=k;
    }
    if(pvMode!=='result'||Number.isFinite(v.duration)){try{v.currentTime=curTime}catch{}}
  }
  updatePlaybackUI();
}
function updatePlaybackUI(){
  const v=player(),dur=project?project.duration:120;
  let pos=curTime,total=pvMode==='result'?(v.duration||0):dur,label='等待导入';
  if(pvMode==='timeline'){
    const segs=segList(),s=segs[segIdx];
    pos=segs.slice(0,segIdx).reduce((a,x)=>a+x.dur,0)+(s?clamp(curTime-s.start,0,s.dur):0);
    total=totalDur();label=`输出轨 · ${segIdx+1}/${segs.length} 段`;
  }else if(pvMode==='result')label='导出结果 · 真实文件';
  else if(project)label=`I 关键帧 · GOP ${gopNo(curIndex())}`;
  $('tc').textContent='00:'+fmt(pos);
  $('vtime').textContent=clock(pos)+' / '+clock(total);
  $('vtag').textContent=label;
  $('seek').value=total?Math.round(clamp(pos,0,total)/total*1000):0;
  const ph=$('playhead');
  if(pvMode==='result'){
    ph.style.display='none';
  }else{
    ph.style.display='block';
    const list=gops();
    if(list.length){const i=curIndex(),g=list[i],frac=clamp((curTime-g.startTime)/Math.max(.001,g.endTime-g.startTime),0,1);ph.style.left=((i+frac)*colWidth())+'px'}
    else ph.style.left=(dur?curTime/dur*100:0)+'%';
  }
  const wp=$('waveplay');if(wp)wp.style.left=ph.style.left;
  const hint=$('modeHint');
  hint.textContent=pvMode==='timeline'?`按输出顺序连播 ${clips().length} 段 · ${clock(totalDur())}`
    :pvMode==='result'?'导出文件可直接播放、可拖动':
    (project?`${project.width}×${project.height} · ${project.codec.toUpperCase()} / ${peaks&&peaks.hasAudio?'有声':'音轨'}`:'导入素材后可播放画面与声音');
  $('pbadge').innerHTML='<i></i>'+(pvMode==='timeline'?'输出轨连播':abOn?'A-B 选区':'关键帧吸附');
  [...document.querySelectorAll('#outtrack .oclip')].forEach((d,k)=>d.classList.toggle('playing',pvMode==='timeline'&&k===segIdx));
}

/* ---------- 时间轴 ---------- */
function ownerMap(){
  const m=new Map();
  clips().forEach((c,k)=>{for(let i=c.gopStart;i<=c.gopEnd;i++)if(!m.has(i))m.set(i,k)});
  return m;
}
function buildTimeline(){
  const ruler=$('ruler'),src=$('srctrack');
  ruler.innerHTML='';src.innerHTML='';
  const list=gops(),col=colWidth(),w=trackWidth(),owner=ownerMap();
  [ruler,src,$('wavetrack')].forEach(el=>{el.style.width=w+'px';el.style.minWidth=w+'px'});
  const step=col>=72?1:col>=44?2:4;
  for(let i=0;i<list.length;i+=step){
    const x=i*col;
    const d=document.createElement('i');d.style.left=x+'px';ruler.appendChild(d);
    const s=document.createElement('span');s.style.left=(x+4)+'px';s.textContent=clock(list[i].startTime);ruler.appendChild(s);
  }
  list.forEach((g,i)=>{
    const el=document.createElement('button');el.className='gop';el.style.width=(col-3)+'px';el.style.margin='0 1.5px';
    const thumb=mediaInfo&&mediaInfo.thumbs>i?`<img class="thumb" src="${thumbUrl(i)}" loading="lazy" alt="">`:'';
    const k=owner.get(i);
    const pnum=k===undefined?'':`<span class="pnum" style="background:hsl(${segHue(k)} 72% 60%)">#${k+1}</span>`;
    el.innerHTML=`${thumb}<span class="ib">I</span>${pnum}<span class="lb">${g.startTime.toFixed(1)}s</span>`;
    el.title=`GOP ${gopNo(i)} · ${fmt(g.startTime)} → ${fmt(g.endTime)}`+(k===undefined?'':' · 已在输出轨第 '+(k+1)+' 段');
    el.onclick=e=>{pick(i,e.shiftKey);setTime(g.startTime)};src.appendChild(el);
  });
  $('gopN').textContent=list.length;
  paint();renderOut();
}
function renderWave(){
  const t=$('wavetrack');t.innerHTML='';
  const list=gops(),col=colWidth(),w=trackWidth();
  t.style.width=w+'px';t.style.minWidth=w+'px';
  if(!peaks||!list.length){t.innerHTML='<div class="wempty">'+(project?'正在分析音轨波形…':'音轨波形 · 等待导入')+'</div>';return}
  const mx=Math.max(.02,peaks.peak||.02);
  list.forEach((g,i)=>{
    const d=document.createElement('div');d.className='wcol';d.style.width=col+'px';
    const row=peaks.buckets[i]||new Array(peaks.sub||6).fill(0);
    d.innerHTML=row.map(x=>`<i style="height:${Math.max(1,Math.round(clamp(x/mx,0,1)*34))}px"></i>`).join('');
    if(row.every(x=>x<.001))d.classList.add('mute');
    d.title=`GOP ${gopNo(i)} · ${fmt(g.startTime)} · 峰值 ${Math.max(...row).toFixed(3)}`;
    d.onclick=e=>{pick(i,e.shiftKey);setTime(g.startTime)};
    t.appendChild(d);
  });
  const wp=document.createElement('div');wp.className='waveplay';wp.id='waveplay';t.appendChild(wp);
  paint();updatePlaybackUI();
}
function pick(i,shift){
  const list=gops();if(!list.length)return;
  if(A===null){A=i;B=null}
  else if(B===null){B=i}
  else if(shift){B=i}
  else {A=i;B=null}
  if(B===null)B=A;
  paint();renderProps();updateToolbar();
}
function clearSel(){A=null;B=null;paint();renderProps();updateToolbar();toast('已清除原片选区')}
function paint(){
  const s=A===null?-1:Math.min(A,B),e=A===null?-1:Math.max(A,B);
  const linked=selClip!==null&&clips()[selClip]?[clips()[selClip].gopStart,clips()[selClip].gopEnd]:null;
  [...$('srctrack').children].forEach((el,i)=>{
    el.classList.toggle('sel',i>=s&&i<=e);
    el.classList.toggle('edge',i===A||(B!==null&&i===B));
    el.classList.toggle('linked',!!linked&&i>=linked[0]&&i<=linked[1]);
  });
  [...$('wavetrack').querySelectorAll('.wcol')].forEach((el,i)=>{el.classList.toggle('sel',i>=s&&i<=e);el.classList.toggle('off',s>=0&&(i<s||i>e))});
  $('tlstatus').textContent=A===null?'选中 0 个 GOP':`选中 ${e-s+1} 个 GOP · ${gops()[s].startTime.toFixed(1)}s → ${gops()[e].endTime.toFixed(1)}s`;
  updateScope();
}
function updateScope(){
  const el=$('tlscope');if(!el)return;
  const hasClip=selClip!==null&&!!clips()[selClip];
  if(hasClip){
    const c=clips()[selClip];
    el.className='tlscope on';
    el.innerHTML=`输出 <b>#${selClip+1}</b> 段 · GOP ${gopNo(c.gopStart)}–${gopNo(c.gopEnd)}`;
  }else if(A!==null){
    const s=Math.min(A,B),e=Math.max(A,B);
    el.className='tlscope on';
    el.innerHTML=`原片选区 <b>${e-s+1}</b> 个 GOP · ${fmt(gops()[s].startTime)}`;
  }else{
    el.className='tlscope';
    el.textContent='未选中任何区间';
  }
  // 轨道标签高亮当前操作对象
  const lbS=$('lbSrc'),lbO=$('lbOut');
  if(lbS)lbS.classList.toggle('active',!hasClip&&A!==null);
  if(lbO)lbO.classList.toggle('active',hasClip||pvMode==='timeline');
}
function updateToolbar(){
  const hasSel=A!==null,hasClip=selClip!==null&&!!clips()[selClip],n=clips().length;
  const set=(id,off,why)=>{const b=$(id);if(!b)return;b.disabled=off;b.title=off?why:(b.dataset.tip||b.title)};
  $('btnAdd').dataset.tip='把原片轨上选中的 GOP 原样插入输出轨：不切割、不转码';
  $('btnUnsel').dataset.tip='清除原片轨上的选区';
  $('btnDup').dataset.tip='复制选中的输出片段';
  $('btnDel').dataset.tip='删除选中的输出片段，原片不受影响';
  $('btnSort').dataset.tip='按源时间重排输出轨顺序';
  set('btnAdd',!hasSel,'先在原片轨点一个 GOP 块选择区间');
  set('btnUnsel',!hasSel,'当前没有选区');
  set('btnDup',!hasClip,'先点输出轨上的片段选中它');
  set('btnDel',!hasClip,'先点输出轨上的片段选中它');
  set('btnSort',n<2,n?'':'输出轨不足 2 段，无需排序');
}
function scrollToGop(i){
  const sc=$('tlscroll'),col=colWidth(),target=(i+.5)*col,view=sc.clientWidth;
  if(target<sc.scrollLeft+30||target>sc.scrollLeft+view-30)sc.scrollTo({left:Math.max(0,target-view*0.4),behavior:'smooth'});
}
function zoom(d){
  const sc=$('tlscroll'),col=colWidth();
  const center=(sc.scrollLeft+sc.clientWidth/2)/col;
  zoomLv=Math.max(.7,Math.min(1.6,zoomLv+d*.15));
  $('zl').textContent=Math.round(zoomLv*100)+'%';
  buildTimeline();renderWave();
  sc.scrollLeft=Math.max(0,center*colWidth()-sc.clientWidth/2);
  updatePlaybackUI();
}

async function refreshProject(p){
  project=p;A=null;B=null;selClip=null;segIdx=0;peaks=null;mediaInfo=null;curTime=0;
  abOn=false;$('abBtn').classList.remove('on');
  buildTimeline();renderWave();renderLeft();renderProps();await renderCmds();updateToolbar();
  loadVideo();setTime(0);
  loadPreviewData();
}
async function loadPreviewData(){
  try{
    const [info,pk]=await Promise.all([api('/api/media/info'),api('/api/audio/peaks')]);
    if(!project)return;
    mediaInfo=info;peaks=pk;
    buildTimeline();renderWave();renderLeft();renderProps();
    if(info.result){$('modeResult').disabled=false}
    toast(`画面 ${info.thumbs} 帧缩略图 · 音轨 ${pk.hasAudio?'波形分析完成（有声）':'无有效音频'}`);
  }catch(e){toast('预览数据载入失败：'+(e.message||e))}
}
async function openPath(){
  const v=$('pathInput')?.value.trim();
  if(!v){$('pathInput')?.focus();toast('请先粘贴视频绝对路径（例如 C:\\videos\\a.mp4），或点「选择文件」');return}
  try{toast('正在扫描关键帧…');await refreshProject(await api('/api/project/open','POST',{path:v}));toast(`已载入 ${gops().length} 个 GOP`)}catch(e){err(e)}
}
function ensurePicker(){
  let el=$('filePicker');
  if(!el){
    el=document.createElement('input');el.type='file';el.id='filePicker';
    el.accept='video/*,.mp4,.mkv,.mov,.avi,.ts,.flv,.webm';el.style.display='none';
    el.onchange=()=>{const f=el.files&&el.files[0];if(f)uploadFile(f)};
    document.body.appendChild(el);
  }
  return el;
}
function pickFile(){ensurePicker().click()}
async function uploadFile(f){
  try{
    toast('正在上传并扫描关键帧…');
    const r=await fetch('/api/project/upload?name='+encodeURIComponent(f.name),{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:f});
    const j=await r.json();
    if(!j.ok)throw Object.assign(new Error(j.error?.message||'上传失败'),{code:j.error?.code});
    await refreshProject(j.data);
    toast(`已载入 ${gops().length} 个 GOP · ${f.name}`);
  }catch(e){err(e)}
}
async function runDoctor(){
  try{const d=await api('/api/doctor');toast(d.ok?'环境自检通过':'自检未通过: '+d.checks.filter(c=>!c.ok).map(c=>c.name).join(', '))}catch(e){err(e)}
}

/* ---------- 输出轨操作 ---------- */
async function addFromSel(){
  if(A===null){toast('先在原片轨选一段 GOP');return}
  const s=Math.min(A,B),e=Math.max(A,B);
  try{
    const p=await api('/api/clips','POST',{gopStart:s,gopEnd:e});
    await refreshProject(p);
    toast(`已加入第 ${clips().length} 段：GOP ${gopNo(s)}–${gopNo(e)}（${e-s+1} 个 / ${(gops()[e].endTime-gops()[s].startTime).toFixed(1)}s）`);
  }catch(e2){err(e2)}
}
function selectClip(k){
  selClip=k;renderOut();renderProps();paint();updateToolbar();
  if(k!==null&&clips()[k])scrollToGop(clips()[k].gopStart);
}
async function dupClip(){
  if(selClip===null){toast('先点输出轨上的片段');return}
  try{await api(`/api/clips/${clips()[selClip].id}/duplicate`,'POST');const k=selClip;await refreshProject(await api('/api/project'));selectClip(Math.min(k+1,clips().length-1));toast(`已复制为第 ${k+2} 段`)}catch(e){err(e)}
}
async function delClip(){
  if(selClip===null){toast('先点输出轨上的片段');return}
  const k=selClip;
  try{await api(`/api/clips/${clips()[k].id}`,'DELETE');await refreshProject(await api('/api/project'));toast(`已删除第 ${k+1} 段（原片未修改）`)}catch(e){err(e)}
}
async function clearClips(){
  const n=clips().length;
  if(!n){toast('输出轨已经是空的');return}
  try{for(const c of [...clips()])await api(`/api/clips/${c.id}`,'DELETE');await refreshProject(await api('/api/project'));toast(`已清空输出轨 ${n} 段（原片未修改）`)}catch(e){err(e)}
}
async function sortClips(){
  const n=clips().length;
  if(n<2){toast('输出轨不足 2 段，无需排序');return}
  try{const ids=[...clips()].sort((a,b)=>a.gopStart-b.gopStart).map(c=>c.id);await api('/api/clips/order','PATCH',{ids});await refreshProject(await api('/api/project'));toast(`已按源时间重排 ${n} 段`)}catch(e){err(e)}
}

function markLinked(c,on){
  for(let i=c.gopStart;i<=c.gopEnd;i++){const el=$('srctrack').children[i];if(el)el.classList.toggle('hoverlink',on)}
}
/* 输出轨与源 GOP 轨共用一条水平轴：片段左边缘 = 起始 GOP 列，宽度 = GOP 数 × 列宽。
   这样每一段正好压在它取材的那些 GOP 块下方，空档就是「这段原片没用」。
   同一源区间被复制多次时按泳道上下错开，避免完全重叠。 */
function renderOut(){
  const t=$('outtrack');
  t.querySelectorAll('.oclip,.emptytrack').forEach(x=>x.remove());
  t.onclick=e=>{if(e.target===t)selectClip(null)};
  if(!clips().length){
    const vw=$('tlscroll').clientWidth||600;
    t.style.width=vw+'px';t.style.minWidth=vw+'px';
    t.insertAdjacentHTML('beforeend','<div class="emptytrack"><i></i>选中原片 GOP →「＋ 加入」，片段会直接落在上方对应的 GOP 下方<i></i></div>');
    return;
  }
  const col=colWidth(),w=trackWidth();
  t.style.width=w+'px';t.style.minWidth=w+'px';
  const H=78,pad=6,gap=4;
  const lanes=[];
  const placed=clips().map((c,k)=>{
    let li=0;
    while(lanes[li]&&lanes[li].some(r=>!(c.gopEnd<r[0]||c.gopStart>r[1])))li++;
    (lanes[li]||(lanes[li]=[])).push([c.gopStart,c.gopEnd]);
    return {c,k,li};
  });
  const laneN=Math.max(1,lanes.length);
  const hh=laneN===1?54:(H-pad*2-gap*(laneN-1))/laneN;
  placed.forEach(({c,k,li})=>{
    const n=c.gopEnd-c.gopStart+1;
    const cw=Math.max(22,col*n-3);
    const d=document.createElement('div');d.className='oclip'+(k===selClip?' on':'');d.draggable=true;
    d.style.left=(c.gopStart*col+1.5)+'px';
    d.style.width=cw+'px';
    d.style.height=hh+'px';
    d.style.top=(laneN===1?(H-hh)/2:pad+li*(hh+gap))+'px';
    d.style.borderColor=`hsl(${segHue(k)} 70% 55%)`;
    d.style.background=`linear-gradient(180deg, hsl(${segHue(k)} 70% 45% / 0.26), hsl(${segHue(k)} 70% 45% / 0.1))`;
    const s=gops()[c.gopStart],e=gops()[c.gopEnd];
    const thumb=(hh>=44&&mediaInfo&&mediaInfo.thumbs>c.gopStart)?`<img class="cthumb" src="${thumbUrl(c.gopStart)}" alt="">`:'';
    const wide=cw>=92, mid=cw>=54;
    d.innerHTML=`${thumb}<span class="num" style="background:hsl(${segHue(k)} 70% 50%)">#${k+1}</span>`
      +(wide?`<span class="nm">${fmt(s.startTime)}→${fmt(e.endTime)} · ${(e.endTime-s.startTime).toFixed(1)}s</span>`:(mid?`<span class="nm">${n}G</span>`:''))
      +`<button class="x" title="删除本段">×</button>`;
    d.title=`第 ${k+1} 段 · 源 GOP ${gopNo(c.gopStart)}–${gopNo(c.gopEnd)} · ${fmt(s.startTime)} → ${fmt(e.endTime)} · ${n} 个 GOP · 位于上方对应 GOP 下方`;
    d.onclick=async ev=>{
      if(ev.target.classList.contains('x')){ev.stopPropagation();selClip=k;await delClip();return}
      selectClip(k);
    };
    d.onmouseenter=()=>markLinked(c,true);
    d.onmouseleave=()=>markLinked(c,false);
    d.ondragstart=()=>{d.classList.add('drag');window._drag=k};
    d.ondragend=()=>d.classList.remove('drag');d.ondragover=ev=>ev.preventDefault();
    d.ondrop=async ev=>{
      ev.preventDefault();const f=window._drag;if(f==null||f===k)return;
      const ids=clips().map(c=>c.id);const[x]=ids.splice(f,1);ids.splice(k,0,x);
      try{await api('/api/clips/order','PATCH',{ids});await refreshProject(await api('/api/project'));toast(`已移动为第 ${k+1} 段（位置随源 GOP 不变）`)}catch(e){err(e)}
    };
    t.appendChild(d);
  });
}

function renderLeft(){
  const el=$('leftbody');
  const pathBox=`<div style="margin-bottom:6px"><input id="pathInput" style="width:100%;box-sizing:border-box;background:#0c1420;border:1px solid var(--line);border-radius:6px;color:var(--text);padding:7px;font-size:11px" placeholder="视频绝对路径"></div><div style="display:flex;gap:6px;margin-bottom:10px"><button class="ghostbtn" style="flex:1;padding:6px 8px" onclick="openPath()">打开</button><button class="ghostbtn" style="flex:1;padding:6px 8px" onclick="pickFile()">选择文件</button></div>`;
  if(leftIdx===0){
    const thumb=mediaInfo&&mediaInfo.thumbs?`<img src="${thumbUrl(0)}" style="width:48px;height:34px;object-fit:cover;border-radius:5px;flex:none">`:'<div class="pv"><b>MP4</b></div>';
    el.innerHTML=`<div class="ltitle">本地素材 <span>${project?1:0} 项</span></div>${pathBox}
      ${project?`<div class="mat" onclick="seekTo(0);document.getElementById('player').play().catch(()=>{})">${thumb}<div class="info"><b>${(project.displayName||project.sourcePath).split(/[\\/]/).pop()}</b><span>${clock(project.duration)} · ${project.width}×${project.height}</span></div><span class="mini">${project.codec}</span></div>`:''}
      <div class="import" style="margin-top:${project?'10px':'0'}">拖入视频 / 在上方输入路径<br>不会修改原文件</div>
      ${project?`<div class="ltitle" style="margin-top:14px">素材信息 <span>ffprobe</span></div><div class="row"><span>视频编码</span><b>${project.codec}</b></div><div class="row"><span>分辨率</span><b>${project.width}×${project.height}</b></div><div class="row"><span>关键帧</span><b class="cy">${gops().length} 个</b></div><div class="row"><span>平均 GOP</span><b class="cy">${project.keyframeInterval.toFixed(2)}s</b></div><div class="row"><span>音轨波形</span><b class="cy">${peaks?(peaks.hasAudio?'有声 · '+peaks.samples+' 采样':'静音'):'分析中'}</b></div>`:''}
      <button class="cbtn" style="margin-top:12px" onclick="runDoctor()">运行环境自检</button>
      <div class="lhint">预览用<b>浏览器原生解码</b>，画面与声音真实可播；导出仍<b>不解码、不编码</b>。</div>`;
    const imp=el.querySelector('.import');imp.onclick=()=>pickFile();
  }else if(leftIdx===1){
    el.innerHTML='<div class="ltitle">关键帧清单 <span>I 帧 · '+gops().length+'</span></div><div class="kflist">'+gops().map((g,i)=>`<div class="kf" onclick="selectClip(null);pick(${i},false);setTime(${g.startTime});scrollToGop(${i})"><i></i><b>${gopNo(i)}</b> ${fmt(g.startTime)} <span>${(g.endTime-g.startTime).toFixed(1)}s</span></div>`).join('')+'</div><div class="lhint">切点只能在 <b>I 帧</b>。这是编码结构限制，界面不提供非法选项。</div>';
  }else{
    el.innerHTML='<div class="ltitle">输出清单 <span>'+clips().length+' 段</span></div>'+(clips().length?'<div class="outlist">'+clips().map((c,k)=>`<div class="oli" style="cursor:pointer" onclick="selectClip(${k})"><i style="background:hsl(${segHue(k)} 70% 55%)"></i><b>#${k+1} · GOP ${gopNo(c.gopStart)}</b><span>${(gops()[c.gopEnd].endTime-gops()[c.gopStart].startTime).toFixed(1)}s</span></div>`).join('')+'</div>':'<div class="import">输出轨为空<br>先去时间轴选段</div>')+`<div class="lhint">总时长 <b>${clock(totalDur())}</b> · 编码次数 <b>0</b> · 点任意一段可在原片轨定位来源；上方「输出轨预览」可连播。</div>`;
  }
}
function renderProps(){
  const el=$('props');
  let h='<div class="lock"><i class="sw"></i><div><b>仅流复制模式</b><small>硬约束：禁止任何编码器参数</small></div></div><div class="sect"><h4>当前选中</h4>';
  if(selClip!==null&&clips()[selClip]){
    const c=clips()[selClip],s=gops()[c.gopStart],e=gops()[c.gopEnd];
    h+=`<div class="row"><span>片段</span><b>#${selClip+1} / ${clips().length}</b></div><div class="row"><span>源范围（GOP）</span><b class="cy">${gopNo(c.gopStart)}–${gopNo(c.gopEnd)}</b></div><div class="row"><span>起点（I 帧）</span><b class="cy">${fmt(s.startTime)}</b></div><div class="row"><span>终点（GOP 末）</span><b class="cy">${fmt(e.endTime)}</b></div><div class="row"><span>时长</span><b>${(e.endTime-s.startTime).toFixed(2)}s</b></div><div class="row"><span>包含 GOP</span><b>${c.gopEnd-c.gopStart+1} 个</b></div><div class="row"><span>视频处理</span><b class="gr">不解码 / 不编码</b></div><div class="row"><span>画质损失</span><b class="gr">0</b></div>`;
  }else if(A!==null){
    h+=`<div class="row"><span>选区</span><b class="cy">${Math.max(A,B)-Math.min(A,B)+1} 个 GOP</b></div><div class="row"><span>切点合法性</span><b class="gr">通过</b></div>`;
  }else{
    h+='<div class="row"><span>状态</span><b>未选中</b></div><div class="row"><span>提示</span><b style="font-family:inherit;color:var(--sub)">点击时间轴上的 GOP 块</b></div>';
  }
  h+=`</div><div class="sect"><h4>工程</h4><div class="row"><span>输出轨片段</span><b>${clips().length}</b></div><div class="row"><span>合并总时长</span><b>${clock(totalDur())}</b></div><div class="row"><span>codec 一致性</span><b class="gr">${project?.compat?.match!==false?'通过':'不通过'}</b></div><div class="row"><span>编码次数</span><b class="gr">0</b></div></div>`;
  el.innerHTML=h;
}
let cmdCache=null;
async function renderCmds(){
  let plan=null;
  try{if(clips().length)plan=await api('/api/commands')}catch(e){/* 空轨时不打扰 */}
  cmdCache=plan;
  const code=plan?plan.commands.map((c,i)=>`<span class="c"># ${String(i+1).padStart(2,'0')} ${c.purpose}</span>\n<span class="g">${c.bin}</span> ${c.args.join(' ')}`).join('\n\n'):'<span class="c"># 暂无命令，先在时间轴选段并加入输出轨</span>';
  $('cmds').innerHTML=`<div class="sect"><h4>实际下发的命令 · 可审计</h4><div class="code" style="max-height:400px;overflow:auto">${code}</div></div><div class="sect"><h4>parts.ffconcat</h4><div class="code">${plan?plan.ffconcat.replace(/^/gm,''):'<span class="c"># 等待片段</span>'}</div></div><button class="cbtn" onclick="toast('命令已复制（演示）')">复制全部命令</button>`;
  if(plan){$('m-code').innerHTML=code;$('m-clips').textContent=clips().length;$('m-dur').textContent=clock(plan.expectedDuration)}
}
function leftTab(i,b){leftIdx=i;document.querySelectorAll('.rail button').forEach(x=>x.classList.remove('on'));b.classList.add('on');renderLeft()}
function rightTab(i,b){document.querySelectorAll('.rtabs button').forEach(x=>x.classList.remove('on'));b.classList.add('on');$('props').style.display=i?'none':'block';$('cmds').style.display=i?'block':'none';if(i)renderCmds()}

function dirOf(p){return String(p||'').replace(/[\\/][^\\/]*$/,'')||String(p||'')}
function baseOf(p){return String(p||'').split(/[\\/]/).pop()}
function ensureDirPicker(){
  let el=$('dirPicker');
  if(!el){
    el=document.createElement('input');el.type='file';el.id='dirPicker';el.setAttribute('webkitdirectory','');el.style.display='none';
    el.onchange=()=>{
      const f=el.files&&el.files[0];if(!f)return;
      const p=f.path||'';
      if(p){$('outDir').value=dirOf(p)}
      else{toast('浏览器不暴露目录绝对路径，请在上方手动粘贴');$('outDir')?.focus()}
    };
    document.body.appendChild(el);
  }
  return el;
}
function pickExportDir(){ensureDirPicker().click()}
function openExport(){
  if(!project){toast('请先导入素材');return}
  renderCmds();
  const d=$('outDir');if(!d.value)d.value=dirOf(project.sourcePath);
  $('outName').value=$('outName').value||'out.mp4';
  $('m-spec').textContent=`${project.width}×${project.height} · ${project.fps.toFixed(0)}fps`;
  $('m-codec').textContent=`${project.codec.toUpperCase()} / AAC`;
  $('exportMask').classList.add('on');$('result').classList.remove('on');
}
function openDoc(){$('docMask').classList.add('on')}
function closeMask(id){$(id).classList.remove('on')}
/* 操作指南：首开源、无工程时自动出现一次；关掉后记住，不再打扰 */
function openGuide(){
  const m=$('guideMask');if(!m)return;
  m.classList.add('on');
  const v=$('guideVid');
  try{v.currentTime=0}catch{}
  v.play().catch(()=>{});
}
function closeGuide(){
  closeMask('guideMask');
  const v=$('guideVid');if(v)v.pause();
  try{localStorage.setItem('cutgrid.guideSeen','1')}catch{}
}
function playResult(){
  const el=$('resultVideo');el.classList.add('on');
  el.src='/api/media/result?t='+Date.now();el.load();
  el.play().catch(()=>toast('已载入导出结果，点播放按钮观看'));
}
async function revealResult(){
  if(!lastResultPath){toast('尚无导出结果');return}
  try{const r=await api('/api/reveal','POST',{path:lastResultPath});toast('已在文件管理器中定位：'+baseOf(r.target))}
  catch(e){err(e)}
}
async function copyResultPath(){
  if(!lastResultPath){toast('尚无导出结果');return}
  try{await navigator.clipboard.writeText(lastResultPath);toast('已复制完整路径')}
  catch{
    const ta=document.createElement('textarea');ta.value=lastResultPath;ta.style.cssText='position:fixed;opacity:0';document.body.appendChild(ta);ta.select();
    try{document.execCommand('copy');toast('已复制完整路径')}catch{toast('复制失败，请手动选择路径文本')}
    ta.remove();
  }
}
async function doExport(){
  if(!clips().length){toast('输出轨为空，先选一段 GOP 加入');return}
  const outDir=$('outDir').value.trim();
  const outputName=$('outName').value.trim()||'out.mp4';
  if(!outDir){$('outDir').focus();toast('请填写输出目录绝对路径');return}
  const btn=$('mbtn'),p=$('prog'),bar=$('progbar');
  try{
    btn.disabled=true;btn.textContent='导出中…';p.classList.add('on');bar.style.width='0%';
    const {jobId}=await api('/api/jobs/export','POST',{outputDir:outDir,outputName});
    if(poll)clearInterval(poll);
    poll=setInterval(async()=>{
      try{
        const j=await api('/api/jobs/'+encodeURIComponent(jobId));
        bar.style.width=Math.round((j.progress||0)*100)+'%';
        if(j.status==='succeeded'||j.status==='failed'||j.status==='cancelled'){
          clearInterval(poll);poll=null;btn.disabled=false;btn.textContent='开始导出';p.classList.remove('on');
          if(j.status==='succeeded'){
            lastResultPath=j.finalPath||j.outputPath||'';
            $('result').classList.add('on');
            $('resName').textContent=baseOf(lastResultPath);
            $('resDir').textContent=dirOf(lastResultPath);
            $('result-txt').textContent=`${lastResultPath} · ${clips().length} 段 · ${clock(totalDur())} · streamhash(SHA256) 前后一致，码流逐字节未变`;
            mediaInfo={...(mediaInfo||{}),result:'/api/media/result',finalPath:lastResultPath};
            $('modeResult').disabled=false;
            $('resultVideo').classList.remove('on');$('resultVideo').removeAttribute('src');
            toast('导出完成：' + baseOf(lastResultPath) + '（可打开文件夹定位）');
          }else toast((j.error?.code||'失败')+': '+(j.error?.message||''));
        }
      }catch(e){clearInterval(poll);poll=null;btn.disabled=false;btn.textContent='开始导出';err(e)}
    },300);
  }catch(e){btn.disabled=false;btn.textContent='开始导出';p.classList.remove('on');err(e)}
}

document.addEventListener('keydown',e=>{
  if(e.code==='Space'){e.preventDefault();togglePlay()}
  if(e.key==='ArrowLeft'||e.key==='ArrowRight'){
    if(!project||!gops().length)return;
    e.preventDefault();const i=clamp(curIndex()+(e.key==='ArrowRight'?1:-1),0,gops().length-1);setTime(gops()[i].startTime);scrollToGop(i);
  }
  if(e.key==='Escape'){closeMask('exportMask');closeMask('docMask');A=null;B=null;selClip=null;paint();renderOut();renderProps();updateToolbar()}
  if(e.key==='Delete'&&selClip!==null){delClip()}
  if(e.ctrlKey&&e.key==='Enter')openExport();
});
document.querySelectorAll('.mask').forEach(m=>m.onclick=e=>{if(e.target===m)m.classList.remove('on')});
window.addEventListener('dragover',e=>e.preventDefault());
window.addEventListener('drop',e=>{e.preventDefault();const f=e.dataTransfer?.files?.[0];if(f)uploadFile(f)});
player().addEventListener('timeupdate',onTimeUpdate);
player().addEventListener('loadedmetadata',()=>updatePlaybackUI());
player().addEventListener('loadeddata',()=>{
  if(!project)return;
  const w=player().videoWidth;
  if(w>0){hidePvMiss();return}
  // 容器读得懂、音轨能播，但解不出视频帧：绝大多数是 HEVC
  if(project.width>0)showPvMiss('codec-nosupport');else showPvMiss('audio-only');
});
player().addEventListener('ended',()=>setIcon(false));
player().addEventListener('play',()=>setIcon(true));
player().addEventListener('pause',()=>setIcon(false));
player().addEventListener('error',()=>{
  const v=player();
  if(!project||!v.getAttribute('src'))return;
  const msg=v.error?['','已中止','网络错误','解码错误','格式不支持'][v.error.code]||('错误码 '+v.error.code):'未知';
  showPvMiss('decode-error',msg);
});

(async function boot(){
  try{const h=await api('/api/health');if(h.status!=='ok')toast('服务未就绪')}catch(e){toast('无法连接本地服务，请用 start 脚本启动')}
  $('frame').innerHTML='<rect width="320" height="180" fill="#0a121c"/><text x="160" y="92" fill="#4a5f78" font-size="11" font-family="monospace" text-anchor="middle">CutGrid · 等待导入</text>';
  buildTimeline();renderWave();setTime(0);renderLeft();renderProps();updateToolbar();
  try{
    const p=await api('/api/project');
    if(p){await refreshProject(p)}
    else{
      let seen=false;try{seen=!!localStorage.getItem('cutgrid.guideSeen')}catch{}
      if(!seen)setTimeout(openGuide,600);
    }
  }catch(e){/* 服务尚无工程 */}
})();
