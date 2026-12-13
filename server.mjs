import http from 'node:http';
import fs from 'node:fs/promises';
import nodeFs from 'node:fs';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { parseCli, resolveBins, appError, tail } from './src/common.mjs';
import { ROOT, safePath, ensureDir, exists, workDirFor } from './src/store.mjs';
import { probeSource } from './src/probe.mjs';
import { assertCompatible } from './src/inspector.mjs';
import { buildPlan } from './src/planner.mjs';
import { executePlan } from './src/executor.mjs';
import { verifyOutput } from './src/verifier.mjs';
import { doctor } from './doctor.mjs';
import { serveFile, keyframeThumbs, audioBuckets } from './src/media.mjs';
import { reveal } from './src/reveal.mjs';

const opts = parseCli();
const bins = resolveBins(opts.ffmpegDir);
const state = {
  project: null, probe: null, workdir: null, lastOutputName: 'out.mp4', jobs: new Map(),
  lastFinalPath: null, thumbCache: null, peakCache: null,
};

function send(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
const ok = (res, data) => send(res, 200, { ok: true, data });
const fail = (res, e) => {
  const code = e && e.code && e.code.startsWith('E-') ? e.code : 'E-INTERNAL';
  send(res, code === 'E-INTERNAL' ? 500 : 400, { ok: false, error: { code, message: String(e && e.message || e), hint: e && e.hint || '' } });
};
async function body(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const s = Buffer.concat(chunks).toString('utf8');
  return s ? JSON.parse(s) : {};
}
function needProject() {
  if (!state.project) throw appError('E-NO-PROJECT', '尚未导入素材', '先调用 /api/project/open');
  return state.project;
}

async function deliverOutput(workdir, outputDir, requestedName) {
  const dir = path.resolve(String(outputDir || ''));
  const st = await fs.stat(dir).catch(() => null);
  if (!st || !st.isDirectory()) throw appError('E-INPUT', '输出目录不存在或不是目录', dir);
  let name = path.basename(String(requestedName || 'out.mp4')) || 'out.mp4';
  if (!/\.mp4$/i.test(name)) name += '.mp4';
  let target = path.join(dir, name);
  if (await exists(target)) {
    const ext = path.extname(name);
    const stem = path.basename(name, ext);
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    target = path.join(dir, stem + '_' + stamp + ext);
  }
  await fs.copyFile(path.join(workdir, name), target);
  return target;
}

async function thumbsFor(src) {
  if (!state.thumbCache || state.thumbCache.src !== src) {
    state.thumbCache = { src, frames: await keyframeThumbs(bins.ffmpeg, src, { timeout: Math.min(opts.timeout, 120000) }) };
  }
  return state.thumbCache.frames;
}
async function peaksFor(src) {
  if (!state.peakCache || state.peakCache.src !== src) {
    const p = needProject();
    state.peakCache = { src, data: await audioBuckets(bins.ffmpeg, src, p.gops, { timeout: Math.min(opts.timeout, 120000) }) };
  }
  return state.peakCache.data;
}

async function openProject(abs, displayName = '') {
  const p = await probeSource(abs, bins, opts.timeout);
  const workdir = await ensureDir(workDirFor(opts.root, abs));
  state.probe = p;
  state.workdir = workdir;
  state.lastFinalPath = null;
  state.thumbCache = null;
  state.peakCache = null;
  state.project = {
    sourcePath: abs,
    displayName: displayName || path.basename(abs),
    duration: p.duration,
    keyframeInterval: p.keyframeInterval,
    codec: p.codec,
    width: p.width,
    height: p.height,
    fps: p.fps,
    keyframes: p.keyframes,
    gops: p.gops,
    clips: [],
    compat: { match: true, diffs: [] },
  };
  return state.project;
}

const routes = {
  'GET /api/health': async () => ({ status: 'ok', version: '0.1.0', ffmpeg: !!bins.ffmpeg, ffprobe: !!bins.ffprobe }),
  'GET /api/doctor': async () => doctor(opts, { skipPortCheck: true }),
  'POST /api/project/open': async (q) => {
    const src = String(q.path || '');
    if (!src) throw appError('E-INPUT', '缺少 path');
    const abs = path.resolve(src);
    if (!(await exists(abs))) throw appError('E-INPUT', '文件不存在', abs);
    return openProject(abs);
  },
  'GET /api/project': async () => state.project,
  'GET /api/audio/peaks': async () => {
    const p = needProject();
    return { ...(await peaksFor(p.sourcePath)), gopCount: p.gops.length, duration: p.duration };
  },
  'GET /api/media/info': async () => {
    const p = needProject();
    const frames = await thumbsFor(p.sourcePath);
    return { source: '/api/media/source', result: state.lastFinalPath ? '/api/media/result' : null, finalPath: state.lastFinalPath, thumbs: frames.length };
  },
  'POST /api/clips': async (q) => {
    const p = needProject();
    const a = Number(q.gopStart), b = Number(q.gopEnd);
    const valid = new Set(p.gops.map((g) => g.index));
    if (!valid.has(a) || !valid.has(b)) throw appError('E-INPUT', 'GOP 索引无效');
    const id = (p.clips.reduce((m, c) => Math.max(m, c.id), 0) || 0) + 1;
    p.clips.push({ id, gopStart: Math.min(a, b), gopEnd: Math.max(a, b), order: p.clips.length });
    return p;
  },
  'PATCH /api/clips/order': async (q) => {
    const p = needProject();
    const ids = Array.isArray(q.ids) ? q.ids.map(Number) : [];
    if (ids.length !== p.clips.length || new Set(ids).size !== ids.length) throw appError('E-INPUT', '排序 id 无效');
    const map = new Map(p.clips.map((c) => [c.id, c]));
    p.clips = ids.map((id, i) => { const c = map.get(id); if (!c) throw appError('E-INPUT', '未知片段 id'); c.order = i; return c; });
    return p;
  },
  'POST /api/clips/:id/duplicate': async (q, m) => {
    const p = needProject();
    const id = Number(m[1]);
    const i = p.clips.findIndex((c) => c.id === id);
    if (i < 0) throw appError('E-INPUT', '未知片段 id');
    const c = p.clips[i];
    p.clips.splice(i + 1, 0, { ...c, id: p.clips.reduce((x, y) => Math.max(x, y.id), 0) + 1 });
    p.clips.forEach((x, k) => { x.order = k; });
    return p;
  },
  'DELETE /api/clips/:id': async (q, m) => {
    const p = needProject();
    const id = Number(m[1]);
    p.clips = p.clips.filter((c) => c.id !== id);
    p.clips.forEach((c, i) => { c.order = i; });
    return p;
  },
  'GET /api/commands': async () => {
    const p = needProject();
    const plan = buildPlan(p);
    return { commands: plan.commands, ffconcat: plan.ffconcat, outputName: plan.outputName, expectedDuration: plan.expectedDuration };
  },
  'POST /api/jobs/export': async (q) => {
    const p = needProject();
    const compat = assertCompatible(p);
    p.compat = compat;
    const outputName = path.basename(String(q.outputName || 'out.mp4')) || 'out.mp4';
    const outputDir = String(q.outputDir || path.dirname(p.sourcePath));
    state.lastOutputName = outputName;
    const plan = buildPlan(p, outputName);
    const id = 'job-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
    const job = { id, type: 'export', status: 'queued', progress: 0, current: '', error: null, verify: null, commands: plan.commands, outputPath: null, finalPath: null, startedAt: Date.now(), endedAt: null, cancel: false, child: null };
    state.jobs.set(id, job);
    setImmediate(async () => {
      job.status = 'running';
      try {
        const r = await executePlan(plan, {
          bins,
          workdir: state.workdir,
          timeout: opts.timeout,
          onProgress: (v, purpose) => { job.progress = v * 0.9; job.current = purpose; },
          shouldCancel: () => job.cancel,
          onSpawn: (child) => { job.child = child; },
        });
        job.outputPath = r.outputPath;
        job.current = 'verify';
        const v = await verifyOutput(bins, state.workdir, opts.timeout, outputName);
        job.verify = v;
        if (!v.match) throw appError('E-VERIFY-MISMATCH', '校验未通过', v.detail);
        job.current = 'deliver';
        job.finalPath = await deliverOutput(state.workdir, outputDir, outputName);
        state.lastFinalPath = job.finalPath;
        job.progress = 1;
        job.status = 'succeeded';
      } catch (e) {
        job.status = job.cancel ? 'cancelled' : 'failed';
        job.error = { code: e.code || 'E-EXEC-FAILED', message: String(e.message || e), hint: e.hint || '' };
      } finally {
        job.child = null;
        job.endedAt = Date.now();
      }
    });
    return { jobId: id };
  },
  'GET /api/jobs/:id': async (q, m) => {
    const j = state.jobs.get(m[1]);
    if (!j) throw appError('E-INPUT', '未知 job');
    const { child, cancel, ...view } = j;
    return view;
  },
  'POST /api/jobs/:id/cancel': async (q, m) => {
    const j = state.jobs.get(m[1]);
    if (!j) throw appError('E-INPUT', '未知 job');
    j.cancel = true;
    if (j.child) { try { j.child.kill(); } catch {} }
    return { id: j.id, status: j.status };
  },
  'POST /api/reveal': async (q) => {
    const raw = String(q.path || '');
    if (!raw) throw appError('E-INPUT', '缺少 path');
    const target = path.resolve(raw);
    const allowed = new Set();
    if (state.lastFinalPath) {
      allowed.add(path.resolve(state.lastFinalPath));
      allowed.add(path.dirname(path.resolve(state.lastFinalPath)));
    }
    if (state.project) allowed.add(path.dirname(path.resolve(state.project.sourcePath)));
    if (!allowed.has(target)) throw appError('E-PATH-UNSAFE', '只允许打开本次导出的文件或其所在目录', target);
    const st = await fs.stat(target).catch(() => null);
    if (!st) throw appError('E-INPUT', '路径不存在', target);
    return reveal(process.platform, target, st.isDirectory());
  },
  'GET /api/verify': async () => {
    if (!state.workdir) throw appError('E-NO-PROJECT', '尚未导出', '先执行一次导出');
    return verifyOutput(bins, state.workdir, opts.timeout, state.lastOutputName);
  },
};

function matchRoute(method, pathname) {
  for (const [key, fn] of Object.entries(routes)) {
    const [m, p] = key.split(' ');
    if (m !== method) continue;
    if (!p.includes(':')) { if (p === pathname) return { fn, params: null }; continue; }
    const pat = new RegExp('^' + p.replace(/:[^/]+/g, '([^/]+)') + '$');
    const hit = pathname.match(pat);
    if (hit) return { fn, params: hit };
  }
  return null;
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
  try {
    if (req.method === 'POST' && u.pathname === '/api/project/upload') {
      const raw = String(u.searchParams.get('name') || 'upload.mp4');
      const name = path.basename(raw).replace(/[^A-Za-z0-9._-]/g, '_') || 'upload.mp4';
      const dir = await ensureDir(path.join(opts.root, '.cutgrid', 'uploads'));
      const target = path.join(dir, Date.now() + '-' + Math.random().toString(36).slice(2, 7) + '-' + name);
      await pipeline(req, nodeFs.createWriteStream(target));
      const size = (await fs.stat(target)).size;
      if (!size) { await fs.unlink(target).catch(() => {}); throw appError('E-INPUT', '上传文件为空'); }
      return ok(res, await openProject(target, raw));
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && ['/api/media/source', '/api/media/result', '/api/media/thumb'].includes(u.pathname)) {
      if (u.pathname === '/api/media/source') return await serveFile(req, res, needProject().sourcePath);
      if (u.pathname === '/api/media/result') {
        if (!state.lastFinalPath) throw appError('E-NO-MEDIA', '尚无导出结果', '先执行一次导出');
        return await serveFile(req, res, state.lastFinalPath);
      }
      if (u.pathname === '/api/media/thumb') {
        const src = needProject().sourcePath;
        const i = Number(u.searchParams.get('i') || 0);
        const frames = await thumbsFor(src);
        if (!Number.isInteger(i) || i < 0 || i >= frames.length) throw appError('E-INPUT', '缩略图索引越界', String(i));
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': frames[i].length, 'Cache-Control': 'no-store' });
        return res.end(frames[i]);
      }
    }
    // 操作指南视频：走 Range 端点，<video> 才能拖动进度条
    if ((req.method === 'GET' || req.method === 'HEAD') && u.pathname === '/docs/guide.mp4') {
      return await serveFile(req, res, path.join(ROOT, 'docs', 'guide.mp4'), { cache: true });
    }
    if (u.pathname.startsWith('/api/')) {
      const route = matchRoute(req.method, u.pathname);
      if (!route) return fail(res, appError('E-ROUTE', '未知接口', `${req.method} ${u.pathname}`));
      const q = req.method === 'GET' ? Object.fromEntries(u.searchParams) : await body(req);
      return ok(res, await route.fn(q, route.params));
    }
    const rel = u.pathname === '/' ? 'index.html' : decodeURIComponent(u.pathname).replace(/^\/+/, '');
    const file = safePath(ROOT, rel);
    const data = await fs.readFile(file);
    const ext = path.extname(file).toLowerCase();
    const type = ext === '.html' ? 'text/html; charset=utf-8' : ext === '.js' ? 'text/javascript; charset=utf-8' : 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    return res.end(data);
  } catch (e) {
    return fail(res, e);
  }
});

server.listen(opts.port, opts.host, () => {
  console.log(`格剪服务已就绪: http://${opts.host}:${opts.port}`);
  console.log(`FFmpeg 目录: ${opts.ffmpegDir || 'PATH'}  工作目录根: ${opts.root}`);
});

let shutting = false;
function shutdown(sig) {
  if (shutting) return;
  shutting = true;
  for (const j of state.jobs.values()) {
    j.cancel = true;
    try { if (j.child) j.child.kill(); } catch {}
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
