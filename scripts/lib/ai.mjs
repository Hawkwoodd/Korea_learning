// DeepSeek API 调用（OpenAI 兼容格式，直接用 Node 18+ 自带的 fetch，无需安装依赖）。
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './paths.mjs';
import { parseJsonLoose } from './prompts-core.mjs';

export { parseJsonLoose };

export function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, 'utf8');
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let val = m[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    if (!(m[1] in process.env)) process.env[m[1]] = val;
  }
}

export function loadEnv() {
  loadEnvFile(path.join(ROOT, '.dev.vars'));
  loadEnvFile(path.join(ROOT, '.env.local'));
}

export function getApiKey() {
  loadEnv();
  const key = process.env.DEEPSEEK_API_KEY;
  if (!key || key === 'REPLACE_ME') {
    throw new Error('未配置 DEEPSEEK_API_KEY：请用记事本打开项目根目录的 .dev.vars，把 DEEPSEEK_API_KEY=REPLACE_ME 改成你的 DeepSeek API key 后重试（详见 README「一次性配置」）。');
  }
  return key;
}

export function apiBase() {
  loadEnv();
  return (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
}

export async function chatJSON({ model, system, user, temperature = 0.3, maxTokens = 2000 }) {
  const key = getApiKey();
  const body = {
    model,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    max_tokens: maxTokens,
    stream: false,
  };
  // reasoner 模型不支持 temperature / response_format，解析时靠 parseJsonLoose 兜底
  if (!String(model).includes('reasoner')) {
    body.temperature = temperature;
    body.response_format = { type: 'json_object' };
  }

  let res;
  try {
    res = await fetch(`${apiBase()}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(180000),
    });
  } catch (e) {
    throw new Error(`调用 DeepSeek 失败（网络错误）：${e.message}`);
  }

  const text = await res.text();
  if (!res.ok) {
    if (res.status === 401) throw new Error('DeepSeek 返回 401：API key 无效，请检查 .dev.vars 中的 DEEPSEEK_API_KEY。');
    if (res.status === 402) throw new Error('DeepSeek 返回 402：账户余额不足，请到 DeepSeek 开放平台充值。');
    if (res.status === 429) throw new Error('DeepSeek 返回 429：请求过于频繁或额度受限，请稍后再试。');
    throw new Error(`DeepSeek 返回错误 ${res.status}：${text.slice(0, 300)}`);
  }

  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`DeepSeek 返回了无法解析的响应：${text.slice(0, 200)}`);
  }
  const content = data?.choices?.[0]?.message?.content ?? '';
  return parseJsonLoose(content);
}
