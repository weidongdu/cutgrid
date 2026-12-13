import path from 'node:path';
import { run, tail, appError } from './common.mjs';
import { hashCommands } from './planner.mjs';

export function parseHashOutput(stdout) {
  const text = String(stdout || '');
  const simple = text.match(/^(?:SHA256|MD5)=([0-9a-fA-F]+)\s*$/im);
  if (simple) return ['hash=' + simple[1].toLowerCase()];
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const parts = line.split(',').map((x) => x.trim()).filter(Boolean);
    if (!parts.length) continue;
    const last = parts[parts.length - 1];
    if (/^[0-9a-f]{32,64}$/i.test(last)) out.push(parts[0] + ':' + last.toLowerCase());
  }
  return out;
}

export async function verifyOutput(bins, workdir, timeout = 1800000, outputName = 'out.mp4') {
  const cmds = hashCommands(outputName);
  const hashes = [];
  for (const cmd of cmds) {
    const bin = bins[cmd.bin.replace(/\.exe$/i, '')];
    const r = await run(bin, cmd.args, { cwd: workdir, timeout });
    if (r.code !== 0) throw appError('E-VERIFY-FAILED', '校验命令执行失败', tail(r.stderr));
    if (cmd.purpose === 'verify-build') continue;
    const parsed = parseHashOutput(r.stdout);
    if (!parsed.length) throw appError('E-VERIFY-FAILED', '校验输出解析失败', tail(r.stdout));
    hashes.push(parsed);
  }
  const match = hashes[0].length === hashes[1].length && hashes[0].every((h, i) => h === hashes[1][i]);
  return {
    match,
    algorithm: 'SHA256',
    expected: hashes[0],
    actual: hashes[1],
    outputPath: path.join(workdir, path.basename(outputName)),
    detail: match ? '期望流与导出流的 SHA256 逐流一致，码流逐字节无损' : '流哈希不一致，请检查中转片段与日志',
  };
}
