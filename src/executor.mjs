import path from 'node:path';
import { run, tail, appError } from './common.mjs';
import { atomicWrite } from './store.mjs';
import { assertCommand } from './planner.mjs';

export async function executePlan(plan, opts) {
  const { bins, workdir, timeout = 1800000, onProgress = () => {}, shouldCancel = () => false, onSpawn = () => {} } = opts;
  await atomicWrite(path.join(workdir, 'parts.ffconcat'), plan.ffconcat);
  const results = [];
  const total = plan.commands.length;
  for (let i = 0; i < total; i++) {
    if (shouldCancel()) throw appError('E-JOB-CANCELLED', '用户取消', '中转片段已保留');
    const cmd = plan.commands[i];
    assertCommand(cmd);
    const bin = bins[cmd.bin.replace(/\.exe$/i, '')];
    if (!bin) throw appError('E-FFMPEG-MISSING', `缺少可执行文件: ${cmd.bin}`);
    let child;
    const r = await run(bin, cmd.args, { cwd: workdir, timeout, onSpawn: (c) => { child = c; onSpawn(c); } });
    results.push({ purpose: cmd.purpose, args: cmd.args, code: r.code, stderr: tail(r.stderr), stdout: tail(r.stdout, 400) });
    if (r.spawnError) throw appError('E-FFMPEG-MISSING', `无法启动 ${bin}`, r.stderr);
    if (r.timeout) throw appError('E-EXEC-FAILED', '命令超时', cmd.args.join(' '));
    if (r.code !== 0) throw appError('E-EXEC-FAILED', `命令失败 (exit ${r.code})`, `${cmd.args.join(' ')}\n${tail(r.stderr)}`);
    onProgress((i + 1) / total, cmd.purpose);
  }
  return { results, outputPath: path.join(workdir, plan.outputName) };
}
