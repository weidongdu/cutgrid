import { spawn } from 'node:child_process';
import path from 'node:path';

export function appError(code, message, hint = '') {
  const e = new Error(message);
  e.code = code;
  e.hint = hint;
  return e;
}

export function parseCli(argv = process.argv.slice(2)) {
  const out = { port: 17860, host: '127.0.0.1', ffmpegDir: '', timeout: 1800000, root: process.cwd() };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    const key = eq === -1 ? a.slice(2) : a.slice(2, eq);
    const val = eq === -1 ? argv[++i] : a.slice(eq + 1);
    if (key === 'port') out.port = Number(val);
    else if (key === 'host') out.host = val;
    else if (key === 'ffmpeg-dir') out.ffmpegDir = val;
    else if (key === 'timeout') out.timeout = Number(val);
    else if (key === 'root') out.root = val;
  }
  if (!Number.isInteger(out.port) || out.port < 1 || out.port > 65535) throw appError('E-CLI', '无效端口', '使用 --port 17860');
  return out;
}

export function resolveBins(ffmpegDir = '') {
  const ext = process.platform === 'win32' ? '.exe' : '';
  const pick = (name) => (ffmpegDir ? path.resolve(ffmpegDir, name + ext) : name);
  return { ffmpeg: pick('ffmpeg'), ffprobe: pick('ffprobe') };
}

export function run(bin, args, opts = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(bin, args, {
        shell: false,
        windowsHide: true,
        cwd: opts.cwd || process.cwd(),
        env: process.env,
      });
    } catch (e) {
      resolve({ code: -1, stdout: '', stderr: String(e && e.message || e), spawnError: true });
      return;
    }
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    let done = false;
    const finish = (r) => { if (done) return; done = true; resolve(r); };
    const timer = opts.timeout ? setTimeout(() => { try { child.kill(); } catch {} finish({ code: -2, stdout, stderr: 'timeout', timeout: true }); }, opts.timeout) : null;
    child.on('error', (e) => { if (timer) clearTimeout(timer); finish({ code: -1, stdout, stderr: String(e.message || e), spawnError: true }); });
    child.on('close', (code) => { if (timer) clearTimeout(timer); finish({ code: code == null ? -1 : code, stdout, stderr }); });
    if (opts.onSpawn) opts.onSpawn(child);
  });
}

export function tail(s, n = 1200) {
  const str = String(s || '');
  return str.length > n ? str.slice(-n) : str;
}
