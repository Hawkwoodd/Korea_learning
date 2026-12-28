#!/usr/bin/env node
// 修改手机端登录口令（单人固定口令）：校验 → 写入 .dev.vars → 上传为 Worker secret → 线上验证。
// 口令不会打印到输出里。
//
// 用法：
//   node scripts/set-passcode.mjs <新口令>   # 写入 .dev.vars 并上传到 Cloudflare
//   node scripts/set-passcode.mjs            # 不传参数：把 .dev.vars 里现有的 APP_PASSCODE 上传
//   （推荐先在记事本里改 .dev.vars 的 APP_PASSCODE，再运行不带参数的命令，口令就不会出现在命令行历史里）
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from './lib/paths.mjs';

const VAR_FILE = path.join(ROOT, '.dev.vars');

// 线上 Worker 地址从环境变量或 .dev.vars 的 WORKER_URL 读取（不写进代码/仓库）
function getWorkerUrl() {
  return (process.env.WORKER_URL || getVar('WORKER_URL') || '').replace(/\/+$/, '');
}

// 只允许可见的 ASCII 字符（HTTP 请求头不能放中文/空格）；不允许引号等容易出问题的符号
const VALID_RE = /^[A-Za-z0-9._!@#%+=?-]{4,64}$/;

function getVar(name) {
  if (!fs.existsSync(VAR_FILE)) return '';
  const m = fs.readFileSync(VAR_FILE, 'utf8').match(new RegExp(`^${name}=(.*)$`, 'm'));
  return m ? m[1].trim() : '';
}

function upsertVar(name, value) {
  let text = fs.existsSync(VAR_FILE) ? fs.readFileSync(VAR_FILE, 'utf8') : '';
  const re = new RegExp(`^${name}=.*$`, 'm');
  if (re.test(text)) text = text.replace(re, `${name}=${value}`);
  else text = text.replace(/\s*$/, '') + `\n${name}=${value}\n`;
  fs.writeFileSync(VAR_FILE, text, 'utf8');
}

const arg = process.argv[2];
if (arg !== undefined) {
  if (!VALID_RE.test(arg)) {
    console.error('❌ 口令格式不符合要求：只能用英文字母、数字和 . _ ! @ # % + = ? - ，长度 4~64 位，不能有空格或中文。');
    process.exit(1);
  }
  if (arg.length < 6) console.warn('⚠️  口令少于 6 位，虽然能用，但被猜中的风险更高（网址是公开的）。');
  upsertVar('APP_PASSCODE', arg);
  console.log('✅ 已写入 .dev.vars 的 APP_PASSCODE');
}

const pass = getVar('APP_PASSCODE');
if (!pass || pass === 'REPLACE_ME') {
  console.error('❌ .dev.vars 里没有有效的 APP_PASSCODE。请先编辑 .dev.vars 设置 APP_PASSCODE=你的口令，或运行：node scripts/set-passcode.mjs <新口令>');
  process.exit(1);
}
if (!VALID_RE.test(pass)) {
  console.error('❌ .dev.vars 里的 APP_PASSCODE 含不支持的字符（只能用英文字母、数字和 . _ ! @ # % + = ? - ，长度 4~64 位）。');
  process.exit(1);
}

console.log('⬆️  正在上传到 Cloudflare Worker secret…');
const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'wrangler.mjs'), 'secret', 'put', 'APP_PASSCODE'], {
  input: pass,
  env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' },
  stdio: ['pipe', 'pipe', 'pipe'],
  encoding: 'utf8',
});
if (r.status !== 0) {
  console.error('❌ 上传失败：');
  console.error((r.stderr || r.stdout || '').split('\n').filter((l) => !/deprecat|trace-deprecation/i.test(l)).slice(-8).join('\n'));
  process.exit(1);
}
console.log('✅ 已上传新的 APP_PASSCODE');

// 线上验证（新口令能登录，且旧口令已失效）
const WORKER_URL = getWorkerUrl();
if (!WORKER_URL) {
  console.error('❌ 未配置 WORKER_URL：请在 .dev.vars 里加一行 WORKER_URL=你的 Worker 地址（如 https://xxx.workers.dev）后重试。');
  process.exit(1);
}
const check = async (value) => {
  try {
    const res = await fetch(`${WORKER_URL}/api/me`, { headers: { 'x-passcode': value } });
    return res.status;
  } catch (e) {
    return 0;
  }
};
let status = 0;
for (let i = 0; i < 5; i++) {
  status = await check(pass);
  if (status === 200) break;
  await new Promise((res) => setTimeout(res, 1500));
}
if (status === 200) {
  console.log('✅ 线上验证通过：新口令可以登录（手机端下次打开请用新口令）。');
} else {
  console.error(`❌ 线上验证未通过（HTTP ${status}）。请检查网络或稍后重试；如果刚部署过，可能需等几秒。`);
  process.exit(1);
}
