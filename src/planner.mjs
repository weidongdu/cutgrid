import path from 'node:path';
import { appError } from './common.mjs';

const ALLOWED = new Set(['-v', '-select_streams', '-skip_frame', '-show_entries', '-of', '-show_streams',
  '-show_format', '-ss', '-copyts', '-i', '-t', '-frames:v', '-map', '-c', '-avoid_negative_ts', '-movflags', '-f', '-safe', '-hash', '-y']);
const FORBIDDEN = ['-c:v', '-c:a', '-c:s', '-vf', '-af', '-filter_complex', '-crf', '-qp', '-preset',
  '-b:v', '-b:a', '-r', '-s', '-force_key_frames', '-copyinkf', '-re'];
const ALLOWED_FORMAT = new Set(['concat', 'streamhash', 'hash']);

export function assertCommand(cmd) {
  const base = String(cmd.bin || '').split(/[\\/]/).pop().replace(/\.exe$/i, '');
  if (!['ffmpeg', 'ffprobe'].includes(base)) throw appError('E-PLAN-FORBIDDEN', `禁止的可执行文件: ${cmd.bin}`);
  const args = cmd.args.map(String);
  for (const a of args) {
    if (FORBIDDEN.includes(a)) throw appError('E-PLAN-FORBIDDEN', `禁止参数: ${a}`);
    if (a.length > 1 && a.startsWith('-') && !ALLOWED.has(a)) throw appError('E-PLAN-FORBIDDEN', `未授权参数: ${a}`);
  }
  const ci = args.indexOf('-c');
  if (ci !== -1 && args[ci + 1] !== 'copy') throw appError('E-PLAN-FORBIDDEN', '-c 仅允许 copy');
  const fi = args.indexOf('-f');
  if (fi !== -1 && !ALLOWED_FORMAT.has(args[fi + 1])) throw appError('E-PLAN-FORBIDDEN', `未授权输出格式: ${args[fi + 1]}`);
  const si = args.indexOf('-ss');
  const ii = args.indexOf('-i');
  if (si !== -1 && ii !== -1 && si > ii) throw appError('E-PLAN-FORBIDDEN', '-ss 必须位于 -i 之前');
  return true;
}

export function buildPlan(project, outputName = 'out.mp4') {
  const gops = project.gops || [];
  const clips = project.clips || [];
  if (!clips.length) throw appError('E-PLAN-EMPTY', '输出轨为空', '先在 GOP 轨选一段并分割');
  const byIndex = new Map(gops.map((g) => [g.index, g]));
  for (const c of clips) {
    if (!byIndex.has(c.gopStart) || !byIndex.has(c.gopEnd)) throw appError('E-PLAN-CLIP', '片段引用了不存在的 GOP');
    if (c.gopEnd < c.gopStart) throw appError('E-PLAN-CLIP', '片段起止 GOP 顺序错误');
  }

  const segNames = clips.map((_, i) => `seg_${String(i + 1).padStart(2, '0')}.mp4`);
  const commands = [];
  clips.forEach((c, i) => {
    const start = byIndex.get(c.gopStart).startTime;
    const end = byIndex.get(c.gopEnd).endTime;
    const fps = Number(project.fps) > 0 ? Number(project.fps) : 30;
    const frames = Math.max(1, Math.round((end - start) * fps));
    commands.push({
      bin: 'ffmpeg',
      args: ['-y', '-ss', start.toFixed(3), '-i', project.sourcePath, '-map', '0', '-c', 'copy',
        '-frames:v', String(frames), '-avoid_negative_ts', 'make_zero', segNames[i]],
      purpose: 'extract',
      order: i + 1,
    });
  });
  commands.push({
    bin: 'ffmpeg',
    args: ['-y', '-f', 'concat', '-safe', '0', '-i', 'parts.ffconcat', '-map', '0', '-c', 'copy', '-movflags', '+faststart', outputName],
    purpose: 'concat',
    order: commands.length + 1,
  });

  const ffconcat = ['ffconcat version 1.0', ...segNames.map((n) => `file '${n}'`)].join('\n') + '\n';
  const expectedDuration = Number(clips.reduce((a, c) => a + byIndex.get(c.gopEnd).endTime - byIndex.get(c.gopStart).startTime, 0).toFixed(3));
  const plan = { commands, ffconcat, outputName, expectedDuration, segNames };
  commands.forEach(assertCommand);
  return plan;
}

export function hashCommands(outputName = 'out.mp4') {
  return [
    { bin: 'ffmpeg', args: ['-y', '-f', 'concat', '-safe', '0', '-i', 'parts.ffconcat', '-map', '0', '-c', 'copy', '-movflags', '+faststart', 'verify_ref.mp4'], purpose: 'verify-build' },
    { bin: 'ffmpeg', args: ['-i', 'verify_ref.mp4', '-map', '0', '-c', 'copy', '-f', 'hash', '-hash', 'SHA256', '-'], purpose: 'verify-expected' },
    { bin: 'ffmpeg', args: ['-i', path.basename(outputName), '-map', '0', '-c', 'copy', '-f', 'hash', '-hash', 'SHA256', '-'], purpose: 'verify-actual' },
  ].map((c) => { assertCommand(c); return c; });
}
