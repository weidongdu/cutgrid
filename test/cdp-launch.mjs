// 启动一个带远程调试端口的 Chromium 系浏览器，供 test/cdp-*.mjs 等 CDP 脚本使用。
// 用法：node test/cdp-launch.mjs   （需常驻，Ctrl+C 退出）
// 可用环境变量 CUTGRID_BROWSER 指定浏览器可执行文件路径，否则按平台探测常见位置。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const candidates = {
  win32: [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ],
  darwin: [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  ],
  linux: ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'],
};

const exe = process.env.CUTGRID_BROWSER || (candidates[process.platform] || []).find((p) => fs.existsSync(p));
if (!exe) {
  console.error(`未找到 Chromium 系浏览器。请用 CUTGRID_BROWSER=<可执行文件路径> 指定。`);
  process.exit(1);
}

const port = Number(process.env.CDP_PORT || 9222);
const profile = path.resolve('.cutgrid', 'cdp-profile');
const args = [
  `--remote-debugging-port=${port}`,
  `--user-data-dir=${profile}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-features=TranslateUI',
  '--autoplay-policy=no-user-gesture-required',
  '--window-size=1600,1000',
  'about:blank',
];
const child = spawn(exe, args, { stdio: 'ignore', windowsHide: false });
child.on('exit', (code) => console.log('browser exited', code));
console.log(`CDP browser launched: ${exe} (pid=${child.pid}, port=${port})`);
setInterval(() => {}, 60000);
