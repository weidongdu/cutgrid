import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { parseKeyframeCsv } from '../src/probe.mjs';
import { buildPlan, assertCommand, hashCommands } from '../src/planner.mjs';
import { safePath } from '../src/store.mjs';
import { compareProbes } from '../src/inspector.mjs';
import { parseHashOutput } from '../src/verifier.mjs';
import { ROOT } from '../src/store.mjs';

test('probe: 解析带尾随逗号的关键帧 CSV', () => {
  const pts = parseKeyframeCsv('0.000000,\n\n4.800000\n9.600000\r\n');
  assert.deepEqual(pts, [0, 4.8, 9.6]);
});

test('probe: NaN / 乱序必须显式失败，不得静默跳过', () => {
  assert.throws(() => parseKeyframeCsv('0\n0.10%\n1\n'), /解析失败/);
  assert.throws(() => parseKeyframeCsv('2\n1\n'), /严格递增/);
});

test('planner: 两个片段的命令与 ffconcat', () => {
  const project = {
    sourcePath: 'C:/media/in.mp4',
    fps: 30,
    gops: [
      { index: 0, startTime: 0, endTime: 4.8 },
      { index: 1, startTime: 4.8, endTime: 9.6 },
      { index: 2, startTime: 9.6, endTime: 14.4 },
      { index: 3, startTime: 14.4, endTime: 19.2 },
    ],
    clips: [{ id: 1, gopStart: 1, gopEnd: 2, order: 0 }, { id: 2, gopStart: 0, gopEnd: 0, order: 1 }],
  };
  const plan = buildPlan(project);
  assert.equal(plan.commands.length, 3);
  assert.deepEqual(plan.commands[0].args.slice(0, 9), ['-y', '-ss', '4.800', '-i', 'C:/media/in.mp4', '-map', '0', '-c', 'copy']);
  assert.equal(plan.commands[0].args[9], '-frames:v');
  assert.equal(plan.commands[0].args[10], '288');
  assert.equal(plan.commands[0].args.includes('-c'), true);
  assert.equal(plan.commands[0].args[plan.commands[0].args.indexOf('-c') + 1], 'copy');
  assert.equal(plan.commands[2].args[0], '-y');
  assert.equal(plan.commands[2].args[1], '-f');
  assert.equal(plan.commands[2].args[2], 'concat');
  assert.equal(plan.ffconcat, "ffconcat version 1.0\nfile 'seg_01.mp4'\nfile 'seg_02.mp4'\n");
  assert.equal(plan.expectedDuration, 14.4);
});

test('planner: 白名单拦截所有编码参数', () => {
  const base = ['-i', 'in.mp4', '-c', 'copy', 'out.mp4'];
  for (const bad of ['-crf', '-vf', '-c:v', '-force_key_frames', '-b:v', '-preset']) {
    assert.throws(() => assertCommand({ bin: 'ffmpeg', args: [...base, bad, 'x'] }), /禁止|未授权/, bad);
  }
  assert.throws(() => assertCommand({ bin: 'ffmpeg', args: ['-i', 'in.mp4', '-c', 'libx264', 'out.mp4'] }), /copy/);
  assert.throws(() => assertCommand({ bin: 'ffmpeg', args: ['-i', 'in.mp4', '-ss', '1', '-c', 'copy', 'o.mp4'] }), /-ss/);
  assert.equal(assertCommand({ bin: 'ffprobe', args: ['-v', 'error', '-of', 'json', 'in.mp4'] }), true);
  assert.equal(hashCommands().length, 3);
});

test('store: 路径越界被拒绝', () => {
  assert.equal(safePath(ROOT, 'index.html'), path.join(ROOT, 'index.html'));
  assert.throws(() => safePath(ROOT, '../secret'), (e) => e.code === 'E-PATH-UNSAFE');
  assert.throws(() => safePath(ROOT, path.resolve(ROOT, '..', 'secret')), (e) => e.code === 'E-PATH-UNSAFE');
});

test('inspector: 编码参数差异被检出', () => {
  const a = { streams: [{ codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, pix_fmt: 'yuv420p', time_base: '1/30', profile: 'High', r_frame_rate: '30/1' }] };
  const b = { streams: [{ ...a.streams[0], width: 1280 }] };
  const r = compareProbes([a, b]);
  assert.equal(r.match, false);
  assert.match(r.diffs.join(' '), /width/);
  assert.equal(compareProbes([a, a]).match, true);
});

test('verifier: 解析 hash / streamhash 输出', () => {
  assert.deepEqual(parseHashOutput('SHA256=062c5283c5c733b2675fb0f1f921eeadaed0fc5c80c33a1d52d2336b7c836cea\n'), ['hash=062c5283c5c733b2675fb0f1f921eeadaed0fc5c80c33a1d52d2336b7c836cea']);
  assert.deepEqual(parseHashOutput('0, 0, 0, 100, abcdef0123456789abcdef0123456789\n'), ['0:abcdef0123456789abcdef0123456789']);
  assert.equal(parseHashOutput('garbage').length, 0);
});
