import path from 'node:path';
import { run, appError, tail } from './common.mjs';

export function parseKeyframeCsv(stdout) {
  const lines = String(stdout || '').split(/\r?\n/);
  const pts = [];
  let bad = 0, sample = '';
  for (const line of lines) {
    const token = line.split(',')[0].trim();
    if (!token) continue;
    const n = Number(token);
    if (!Number.isFinite(n) || n < 0) { bad++; sample = sample || line; continue; }
    pts.push(n);
  }
  if (bad) throw appError('E-PROBE-FAILED', `关键帧时间解析失败 ${bad} 行`, `样本: ${sample}`);
  for (let i = 1; i < pts.length; i++) {
    if (pts[i] <= pts[i - 1]) throw appError('E-PROBE-FAILED', '关键帧时间未严格递增', `第 ${i} 项 ${pts[i]} <= ${pts[i - 1]}`);
  }
  return pts;
}

export async function probeSource(sourcePath, bins, timeout) {
  const keyArgs = ['-v', 'error', '-select_streams', 'v:0', '-skip_frame', 'nokey',
    '-show_entries', 'frame=best_effort_timestamp_time', '-of', 'csv=p=0', sourcePath];
  const keyRes = await run(bins.ffprobe, keyArgs, { timeout });
  if (keyRes.spawnError) throw appError('E-FFMPEG-MISSING', '找不到 ffprobe', '请安装 FFmpeg 或使用 --ffmpeg-dir 指定');
  if (keyRes.code !== 0) throw appError('E-PROBE-FAILED', '关键帧扫描失败', tail(keyRes.stderr));
  const keyframes = parseKeyframeCsv(keyRes.stdout);
  if (!keyframes.length) throw appError('E-PROBE-NOKEY', '未取到关键帧', '该素材无法无损分割');

  const metaArgs = ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', sourcePath];
  const metaRes = await run(bins.ffprobe, metaArgs, { timeout });
  let meta = {};
  try { meta = JSON.parse(metaRes.stdout); } catch { throw appError('E-PROBE-FAILED', '流信息解析失败', tail(metaRes.stderr)); }
  const streams = Array.isArray(meta.streams) ? meta.streams : [];
  const video = streams.find((s) => s.codec_type === 'video');
  if (!video) throw appError('E-PROBE-FAILED', '文件不含视频轨');
  const duration = Number(meta.format && meta.format.duration) || Number(video.duration) || keyframes[keyframes.length - 1];
  if (!Number.isFinite(duration) || duration <= 0) throw appError('E-PROBE-FAILED', '无法获取有效时长');

  const gops = keyframes.map((start, i) => ({
    index: i,
    startTime: start,
    endTime: i + 1 < keyframes.length ? keyframes[i + 1] : duration,
    keyframePts: start,
  }));
  const rate = String(video.avg_frame_rate || video.r_frame_rate || '30/1').split('/').map(Number);
  const fps = rate[0] > 0 && rate[1] > 0 ? rate[0] / rate[1] : 30;
  const intervals = gops.slice(1).map((g, i) => g.startTime - gops[i].startTime);
  const keyframeInterval = intervals.length ? intervals.reduce((a, b) => a + b, 0) / intervals.length : duration;
  return {
    sourcePath: path.resolve(sourcePath),
    duration,
    keyframes,
    gops,
    streams,
    codec: video.codec_name,
    width: video.width,
    height: video.height,
    pix_fmt: video.pix_fmt,
    timeBase: video.time_base,
    fps,
    keyframeInterval,
  };
}
