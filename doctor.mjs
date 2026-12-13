import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseCli, resolveBins, run } from './src/common.mjs';
import { ROOT, ensureDir } from './src/store.mjs';

export async function doctor(opts = {}, flags = {}) {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  const nv = process.versions.node.split('.').map(Number);
  add('Node >= 18', nv[0] >= 18, process.versions.node);
  const bins = resolveBins(opts.ffmpegDir || '');
  for (const [name, bin] of Object.entries(bins)) {
    const r = await run(bin, ['-version'], { timeout: 10000 });
    add(`${name} 可执行`, r.code === 0 && !r.spawnError, r.spawnError ? r.stderr : r.stdout.split('\n')[0]);
  }
  const dir = path.join(ROOT, '.cutgrid', '_doctor');
  try { await ensureDir(dir); await fs.writeFile(path.join(dir, 'probe.txt'), 'ok', 'utf8'); add('工作目录可写', true, dir); }
  catch (e) { add('工作目录可写', false, String(e.message || e)); }
  let portFree = true;
  if (!flags.skipPortCheck) {
    try {
      const net = await import('node:net');
      const server = net.createServer();
      await new Promise((res, rej) => { server.once('error', rej); server.listen(opts.port || 17860, '127.0.0.1', res); });
      await new Promise((res) => server.close(res));
    } catch { portFree = false; }
    add('端口可用', portFree, String(opts.port || 17860));
  } else {
    add('端口可用', true, '由服务进程占用，已跳过检测');
  }
  add('平台', true, `${process.platform} ${os.release()}`);
  const ok = checks.every((c) => c.ok);
  return { ok, node: process.versions.node, platform: process.platform, arch: process.arch, ffmpegDir: opts.ffmpegDir || 'PATH', checks };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const opts = parseCli();
  const r = await doctor(opts);
  for (const c of r.checks) console.log(`${c.ok ? '[OK]  ' : '[FAIL]'} ${c.name}: ${c.detail}`);
  console.log(r.ok ? '\n环境自检通过' : '\n环境自检未通过');
  process.exitCode = r.ok ? 0 : 1;
}
