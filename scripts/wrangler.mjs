#!/usr/bin/env node
// 用项目内的 .config/ 作为 wrangler 的 XDG_CONFIG_HOME，
// 让 wrangler 的登录凭据和日志留在项目目录，不写到 C:\Users\...\AppData。
// 用法: node scripts/wrangler.mjs <wrangler 子命令...>
import { spawn } from 'node:child_process';
import path from 'node:path';
import { ROOT } from './lib/paths.mjs';

const env = { ...process.env, XDG_CONFIG_HOME: path.join(ROOT, '.config') };
const isWin = process.platform === 'win32';
const child = spawn(isWin ? 'npx.cmd' : 'npx', ['--yes', 'wrangler', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env,
  shell: isWin, // Windows 上 Node 不允许直接 spawn .cmd
});
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
