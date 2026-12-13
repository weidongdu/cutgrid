import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import { ROOT, ensureDir } from '../src/store.mjs';
import { resolveBins } from '../src/common.mjs';
import { probeSource } from '../src/probe.mjs';
import { buildPlan } from '../src/planner.mjs';
import { executePlan } from '../src/executor.mjs';
import { verifyOutput } from '../src/verifier.mjs';

const bins = resolveBins(path.join(ROOT, 'test', 'tools', 'bin'));
const fixture = path.join(ROOT, 'test', 'fixtures', 'sample.mp4');
const workdir = path.join(ROOT, 'test', 'fixtures', 'work');

test('端到端：扫描 → 计划 → 流复制 → 拼接 → SHA256 校验', { timeout: 120000 }, async () => {
  await fs.rm(workdir, { recursive: true, force: true });
  await ensureDir(workdir);
  const p = await probeSource(fixture, bins, 30000);
  assert.equal(p.gops.length, 5, '5 秒 GOP 的 24s 夹具应得到 5 个 GOP');
  assert.deepEqual(p.keyframes.map((x) => Math.round(x * 10) / 10), [0, 4.8, 9.6, 14.4, 19.2]);

  const project = {
    sourcePath: fixture,
    fps: p.fps,
    gops: p.gops,
    clips: [{ id: 1, gopStart: 1, gopEnd: 2, order: 0 }, { id: 2, gopStart: 3, gopEnd: 4, order: 1 }],
  };
  const plan = buildPlan(project);
  assert.equal(plan.commands.length, 3);
  const r = await executePlan(plan, { bins, workdir, timeout: 30000 });
  assert.ok(r.outputPath.endsWith('out.mp4'));
  const stat = await fs.stat(r.outputPath);
  assert.ok(stat.size > 10000, '输出文件不应为空');

  const v = await verifyOutput(bins, workdir, 30000);
  assert.equal(v.match, true, v.detail);
  assert.deepEqual(v.expected, v.actual);

  const segs = await fs.readdir(workdir);
  assert.ok(segs.includes('seg_01.mp4') && segs.includes('seg_02.mp4') && segs.includes('parts.ffconcat'));
});
