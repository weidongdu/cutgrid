import { appError } from './common.mjs';

const VIDEO_KEYS = ['codec_name', 'profile', 'width', 'height', 'pix_fmt', 'time_base', 'r_frame_rate'];
const AUDIO_KEYS = ['codec_name', 'sample_rate', 'channels', 'channel_layout', 'time_base'];

export function compareProbes(probes) {
  const diffs = [];
  if (probes.length < 2) return { match: true, diffs };
  const base = probes[0];
  for (let i = 1; i < probes.length; i++) {
    const p = probes[i];
    const bv = base.streams.filter((s) => s.codec_type === 'video');
    const pv = p.streams.filter((s) => s.codec_type === 'video');
    const ba = base.streams.filter((s) => s.codec_type === 'audio');
    const pa = p.streams.filter((s) => s.codec_type === 'audio');
    if (bv.length !== pv.length || ba.length !== pa.length) diffs.push(`源文件 ${i} 的流数量不同`);
    bv.forEach((s, k) => VIDEO_KEYS.forEach((key) => {
      if (String(s[key] ?? '') !== String(pv[k]?.[key] ?? '')) diffs.push(`源文件 ${i} 视频流 ${key}: ${s[key]} ≠ ${pv[k]?.[key]}`);
    }));
    ba.forEach((s, k) => AUDIO_KEYS.forEach((key) => {
      if (String(s[key] ?? '') !== String(pa[k]?.[key] ?? '')) diffs.push(`源文件 ${i} 音频流 ${key}: ${s[key]} ≠ ${pa[k]?.[key]}`);
    }));
  }
  return { match: diffs.length === 0, diffs };
}

export function assertCompatible(project) {
  const report = compareProbes(project.probes || [project]);
  if (!report.match) throw appError('E-COMPAT-MISMATCH', '编码参数不一致，无法无损合并', report.diffs.slice(0, 5).join('；'));
  return report;
}
