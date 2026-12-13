import { spawn } from 'node:child_process';
import path from 'node:path';
import { appError } from './common.mjs';

/**
 * 三端「在文件管理器中显示」的命令构造。
 * - Windows：explorer /select,<file> 会打开父目录并选中该文件；目标是目录时直接打开该目录
 * - macOS：open -R <file> 在 Finder 中显示；目录用 open
 * - Linux：xdg-open 打开父目录（无统一的选中协议）
 */
export function revealCommand(platform, target, isDir = false) {
  const abs = path.resolve(target);
  if (platform === 'win32') return { bin: 'explorer.exe', args: isDir ? [abs] : ['/select,' + abs] };
  if (platform === 'darwin') return { bin: 'open', args: isDir ? [abs] : ['-R', abs] };
  return { bin: 'xdg-open', args: [isDir ? abs : path.dirname(abs)] };
}

/** 启动文件管理器并立即脱离；只等待启动期错误，不等待窗口生命周期。 */
export function reveal(platform, target, isDir = false) {
  const { bin, args } = revealCommand(platform, target, isDir);
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, v) => { if (settled) return; settled = true; fn(v); };
    let child;
    try {
      child = spawn(bin, args, { detached: true, stdio: 'ignore', windowsHide: false });
    } catch (e) {
      done(reject, appError('E-REVEAL-FAILED', '无法调用系统文件管理器', String(e.message || e)));
      return;
    }
    child.on('error', (e) => done(reject, appError('E-REVEAL-FAILED', '无法调用系统文件管理器', String(e.message || e))));
    child.unref();
    setTimeout(() => done(resolve, { opened: true, target: path.resolve(target), bin }), 150);
  });
}
