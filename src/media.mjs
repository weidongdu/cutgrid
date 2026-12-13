import fs from 'node:fs/promises';
import nodeFs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { appError } from './common.mjs';

const TYPES = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska', '.webm': 'video/webm', '.ts': 'video/mp2t',
  '.avi': 'video/x-msvideo', '.flv': 'video/x-flv', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
};
export const mimeOf = (file) => TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';

/** HTTP Range 文件流：<video> 的 seek 依赖 206 响应，普通静态读文件无法满足。 */
export async function serveFile(req, res, file, { cache = false } = {}) {
  const st = await fs.stat(file).catch(() => null);
  if (!st || !st.isFile()) throw appError('E-NO-MEDIA', '媒体文件不存在', file);
  const size = st.size;
  const base = {
    'Content-Type': mimeOf(file),
    'Accept-Ranges': 'bytes',
    'Cache-Control': cache ? 'public, max-age=86400' : 'no-store',
    'Content-Length': size,
  };
  if (req.method === 'HEAD') { res.writeHead(200, base); return res.end(); }
  let start = 0, end = size - 1;
  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
    if (!m) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
    if (m[1] === '' && m[2] !== '') {
      start = Math.max(0, size - Number(m[2])); end = size - 1;
    } else {
      start = Number(m[1] || 0);
      end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end();
    }
    res.writeHead(206, { ...base, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
  } else {
    res.writeHead(200, base);
  }
  if (size === 0) return res.end();
  const stream = nodeFs.createReadStream(file, { start, end });
  stream.on('error', () => { try { res.destroy(); } catch {} });
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

/** 收集 ffmpeg 的二进制 stdout（run() 会把 stdout 当字符串，二进制必须单独走）。 */
export function capture(ffmpeg, args, { timeout = 120000, maxBytes = 64 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try { child = spawn(ffmpeg, args, { shell: false, windowsHide: true }); }
    catch (e) { reject(appError('E-FFMPEG-MISSING', '找不到 ffmpeg', String(e.message || e))); return; }
    const chunks = [];
    let len = 0, err = '', done = false;
    const finish = (e, buf) => {
      if (done) return; done = true; clearTimeout(timer);
      e ? reject(e) : resolve(Buffer.concat(chunks));
    };
    const timer = setTimeout(() => { try { child.kill(); } catch {} ; finish(appError('E-MEDIA-TIMEOUT', '预览数据生成超时')); }, timeout);
    child.stdout.on('data', (d) => {
      len += d.length;
      if (len > maxBytes) { try { child.kill(); } catch {} ; finish(appError('E-MEDIA-TOOBIG', '预览数据过大')); return; }
      chunks.push(d);
    });
    child.stderr.on('data', (d) => { err += d.toString(); });
    child.on('error', (e) => finish(appError('E-FFMPEG-MISSING', '找不到 ffmpeg', String(e.message || e))));
    child.on('close', (code) => {
      if (code !== 0) finish(appError('E-MEDIA-FAILED', '预览数据生成失败', err.slice(-600)));
      else finish(null);
    });
  });
}

/** 按 SOI/EOI 切分 image2pipe 输出的连续 JPEG。 */
export function splitJpeg(buf) {
  const out = [];
  let s = -1;
  for (let i = 0; i < buf.length - 1; i++) {
    if (buf[i] === 0xff && buf[i + 1] === 0xd8) { if (s < 0) s = i; }
    else if (buf[i] === 0xff && buf[i + 1] === 0xd9 && s >= 0) { out.push(buf.subarray(s, i + 2)); s = -1; i++; }
  }
  return out;
}

/** 只解码关键帧生成缩略图，数量与 GOP 一一对应；仅用于预览，不参与导出。 */
export async function keyframeThumbs(ffmpeg, sourcePath, { timeout = 120000, width = 160 } = {}) {
  const buf = await capture(ffmpeg, [
    '-v', 'error', '-skip_frame', 'nokey', '-i', sourcePath,
    '-an', '-vf', `scale=${width}:-2`, '-vsync', '0', '-q:v', '6',
    '-f', 'image2pipe', '-vcodec', 'mjpeg', '-',
  ], { timeout });
  return splitJpeg(buf);
}

/** 低采样率单声道 PCM → 按 GOP 分桶的音频包络；用于波形轨，不写任何代理文件。 */
export async function audioBuckets(ffmpeg, sourcePath, gops, { timeout = 120000, rate = 4000, sub = 6 } = {}) {
  let samples = 0;
  let buf = Buffer.alloc(0);
  try {
    buf = await capture(ffmpeg, [
      '-v', 'error', '-i', sourcePath, '-vn', '-ac', '1', '-ar', String(rate), '-f', 's16le', '-',
    ], { timeout });
  } catch (e) {
    if (e.code !== 'E-MEDIA-FAILED') throw e;  // 无音轨时视为静音，不阻断预览
  }
  samples = Math.floor(buf.length / 2);
  const buckets = gops.map((g) => {
    const row = [];
    const a = g.startTime * rate, b = Math.max(g.endTime * rate, a + 1);
    for (let k = 0; k < sub; k++) {
      const s = Math.max(0, Math.floor(a + (b - a) * k / sub));
      const e = Math.max(s + 1, Math.floor(a + (b - a) * (k + 1) / sub));
      let peak = 0, sum = 0, count = 0;
      for (let i = s; i < e && i < samples; i++) {
        const v = Math.abs(buf.readInt16LE(i * 2)) / 32768;
        if (v > peak) peak = v;
        sum += v * v; count++;
      }
      const rms = count ? Math.sqrt(sum / count) : 0;
      row.push(count ? Number(Math.sqrt(peak * rms).toFixed(4)) : 0);
    }
    return row;
  });
  const flat = buckets.flat();
  return { rate, sub, buckets, samples, hasAudio: samples > 0 && flat.some((v) => v > 0.0005), peak: Math.max(0, ...flat) };
}
