#!/usr/bin/env node
// 批量导入 words.txt（어휘: 单词区 + 문법: 语法区）到云端词库/语法库（通过线上 Worker API + DeepSeek）。
//
// 用法：
//   node scripts/import-bulk.mjs --dry-run          # 只解析并打印单词/语法列表，不调用 API
//   node scripts/import-bulk.mjs                    # 正式导入（每个单词/语法调用一次 DeepSeek 小请求）
// 可选参数：
//   --file words.txt      输入文件
//   --concurrency 5       并发数
//   --words-only / --grammar-only
//   --limit 20            只处理前 N 个（调试用）
//   --source "성균 한국어 1"  写入词条的来源字段
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './lib/paths.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : def;
};

function readVarFromDotEnv(name) {
  const f = path.join(ROOT, '.dev.vars');
  if (!fs.existsSync(f)) return '';
  const m = fs.readFileSync(f, 'utf8').match(new RegExp(`^${name}=(.*)$`, 'm'));
  return m ? m[1].trim() : '';
}

const FILE = path.resolve(ROOT, opt('file', 'words.txt'));
// Worker 地址从 --base、环境变量或 .dev.vars 的 WORKER_URL 读取（不写死在代码里）
const BASE = (opt('base', '') || process.env.WORKER_URL || readVarFromDotEnv('WORKER_URL')).replace(/\/+$/, '');
const CONC = Math.max(1, Number(opt('concurrency', 5)));
const LIMIT = Number(opt('limit', 0));
const SOURCE = opt('source', '성균 한국어 1');
const DRY = flag('dry-run');

// ---------- 文本修正（针对 words.txt 里的手误/OCR 错误，已逐个人工校对） ----------
const TEXT_FIXES = [
  ['베트남 사림', '베트남 사람'],
  ['잘 날려 오세요', '잘 다녀오세요'],
  ['쇼핑에 천국', '쇼핑의 천국'],
  ['생일 파티 하다', '생일 파티를 하다'],
  ['인터넷 하다', '인터넷을 하다'],
  ['컴퓨터하다', '컴퓨터를 하다'],
  ['다음주', '다음 주'],
  ['몇 년', '몇, 년'],
  ['았아요', '았어요'],
  ['N니/가', 'N이/가'],
];
const TOKEN_FIXES = {
  '종국': '중국', '테국': '태국', '개나다': '캐나다',
  '꼭접': '국적', '운동은': '운동장', '휴진': '휴지', '목병': '물병', '소정': '소파',
  '최소': '채소', '게시고기': '돼지고기', '부스': '주스', '샐러리': '셀러리',
  '경기가': '경기', '이제는': '이제',
};
// 看不清原词、先不导入的（等用户确认）
const SKIP_TOKENS = new Set(['보기', '자수', '보답', '사장을 하다']);

// ---------- 解析 words.txt ----------

function mergeLine(line) {
  const toks = line.split(/[\s,，]+/).filter(Boolean).map((t) => TOKEN_FIXES[t] || t);
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    const tk = toks[i];
    const next = toks[i + 1];
    if (tk === '생일' && toks[i + 1] === '파티를' && toks[i + 2] === '하다') { out.push('생일 파티를 하다'); i += 2; continue; }
    if (next === '사람') { out.push(`${tk} 사람`); i++; continue; }
    if (['지난', '이번', '다음'].includes(tk) && next === '주') { out.push(`${tk} 주`); i++; continue; }
    if (tk === '매운' && next === '음식') { out.push('매운 음식'); i++; continue; }
    if (tk === '잘' && next === '다녀오세요') { out.push('잘 다녀오세요'); i++; continue; }
    if (/의$/.test(tk) && next) { out.push(`${tk} ${next}`); i++; continue; }
    if (/(을|를)$/.test(tk) && next) { out.push(`${tk} ${next}`); i++; continue; }
    out.push(tk);
  }
  return out;
}

function parseWordsTxt(rawText) {
  let text = rawText.replace(/\r\n/g, '\n');
  for (const [a, b] of TEXT_FIXES) text = text.split(a).join(b);
  const words = [];
  const grammars = [];
  const skippedTokens = [];
  const seenW = new Set();
  const seenG = new Set();
  let section = 'vocab';
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^어휘\s*:?$/.test(line)) { section = 'vocab'; continue; }
    if (/^문법\s*:?$/.test(line)) { section = 'grammar'; continue; }
    if (section === 'vocab') {
      for (const tk of mergeLine(line)) {
        const norm = tk.normalize('NFC');
        if (SKIP_TOKENS.has(norm)) { skippedTokens.push(norm); continue; }
        if (seenW.has(norm)) continue;
        seenW.add(norm);
        words.push(norm);
      }
    } else {
      const g = line.replace(/\s+/g, ' ').normalize('NFC');
      if (seenG.has(g)) continue;
      seenG.add(g);
      grammars.push(g);
    }
  }
  return { words, grammars, skippedTokens };
}

// ---------- 导入 ----------

function loadPasscode() {
  const varsFile = path.join(ROOT, '.dev.vars');
  const m = fs.readFileSync(varsFile, 'utf8').match(/^APP_PASSCODE=(.*)$/m);
  const pass = m ? m[1].trim() : '';
  if (!pass) throw new Error('.dev.vars 里没有 APP_PASSCODE');
  return pass;
}

const PASS = DRY ? '' : loadPasscode();

async function api(method, p, body) {
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-passcode': PASS },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  return { status: res.status, data };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function withRetry(fn, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    last = await fn();
    const retriable = last && last.status === 'error' && /频繁|网络|502|503|timeout|fetch/i.test(last.error || '');
    if (!retriable || i === tries - 1) return last;
    await sleep(1500 * (i + 1));
  }
  return last;
}

async function importWord(word) {
  return withRetry(async () => {
    let lk;
    try {
      lk = await api('POST', '/api/lookup', { word });
    } catch (e) {
      return { word, status: 'error', error: 'fetch: ' + e.message };
    }
    if (lk.status !== 200) return { word, status: 'error', error: lk.data?.error || `HTTP ${lk.status}` };
    const { info, already_in_library } = lk.data;
    if (!info.found) return { word, status: 'not_found', notes: info.notes, guessed: info.korean };
    if (already_in_library) return { word, status: 'exists', korean: info.korean };
    let sv;
    try {
      sv = await api('POST', '/api/words', { info, source: SOURCE });
    } catch (e) {
      return { word, status: 'error', error: 'fetch: ' + e.message };
    }
    if (sv.status === 200) {
      return { word, status: 'saved', id: sv.data.saved.id, korean: sv.data.saved.korean, pos: info.pos, meaning_zh: info.meaning_zh };
    }
    if (sv.status === 409) return { word, status: 'exists', korean: info.korean };
    return { word, status: 'error', error: sv.data?.error || `HTTP ${sv.status}` };
  });
}

async function importGrammar(point) {
  return withRetry(async () => {
    let r;
    try {
      r = await api('POST', '/api/grammars', { point });
    } catch (e) {
      return { point, status: 'error', error: 'fetch: ' + e.message };
    }
    if (r.status === 200) {
      const g = r.data.grammar;
      return { point, status: 'saved', id: g.id, canonical: g.point, meaning: g.meaning_zh };
    }
    if (r.status === 409) return { point, status: 'exists' };
    return { point, status: 'error', error: r.data?.error || `HTTP ${r.status}` };
  });
}

async function runPool(items, concurrency, fn, onResult) {
  let idx = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (idx < items.length) {
      const item = items[idx++];
      const r = await fn(item);
      onResult(item, r);
    }
  });
  await Promise.all(workers);
}

// ---------- 主流程 ----------

async function main() {
  const raw = fs.readFileSync(FILE, 'utf8');
  const { words, grammars, skippedTokens } = parseWordsTxt(raw);
  console.log(`解析结果：单词 ${words.length} 个，语法 ${grammars.length} 条，暂不导入 ${skippedTokens.length} 处（${[...new Set(skippedTokens)].join('、') || '无'}）`);

  if (DRY) {
    console.log('\n[单词]\n' + words.join(' | '));
    console.log('\n[语法]\n' + grammars.join('\n'));
    return;
  }
  if (!BASE) {
    console.error('❌ 未配置 WORKER_URL：请在 .dev.vars 里加一行 WORKER_URL=你的 Worker 地址，或用 --base 指定。');
    process.exitCode = 1;
    return;
  }

  const doWords = !flag('grammar-only');
  const doGrammars = !flag('words-only');
  const wordList = doWords ? (LIMIT > 0 ? words.slice(0, LIMIT) : words) : [];
  const grammarList = doGrammars ? (LIMIT > 0 ? grammars.slice(0, LIMIT) : grammars) : [];

  const report = { started_at: new Date().toISOString(), file: FILE, source: SOURCE, words: {}, grammars: {}, skipped_tokens: [...new Set(skippedTokens)] };
  const t0 = Date.now();

  if (wordList.length) {
    console.log(`\n开始导入单词：${wordList.length} 个（并发 ${CONC}）。每个词 = 1 次 DeepSeek 查词 + 1 次入库，请稍等…`);
    let n = 0;
    await runPool(wordList, CONC, importWord, (word, r) => {
      n++;
      report.words[word] = r;
      const tag = { saved: '✅', exists: '⏭ ', not_found: '❓', error: '❌' }[r.status] || '?';
      const detail = r.status === 'saved' ? `${r.korean} — ${(r.meaning_zh || '').slice(0, 30)}` : (r.korean || r.guessed || r.error || r.notes || '');
      console.log(`[${String(n).padStart(3)}/${wordList.length}] ${tag} ${word}  ${detail}`);
    });
  }

  if (grammarList.length) {
    console.log(`\n开始导入语法：${grammarList.length} 条（并发 ${CONC}）…`);
    let n = 0;
    await runPool(grammarList, CONC, importGrammar, (point, r) => {
      n++;
      report.grammars[point] = r;
      const tag = { saved: '✅', exists: '⏭ ', error: '❌' }[r.status] || '?';
      const detail = r.status === 'saved' ? `${r.canonical} — ${(r.meaning || '').slice(0, 30)}` : (r.error || '已存在');
      console.log(`[${String(n).padStart(2)}/${grammarList.length}] ${tag} ${point}  ${detail}`);
    });
  }

  report.finished_at = new Date().toISOString();
  const summarize = (obj) => {
    const c = { saved: 0, exists: 0, not_found: 0, error: 0 };
    for (const r of Object.values(obj)) c[r.status] = (c[r.status] || 0) + 1;
    return c;
  };
  const ws = summarize(report.words);
  const gs = summarize(report.grammars);
  console.log('\n========== 导入汇总 ==========');
  console.log(`单词：新增 ${ws.saved}｜已存在 ${ws.exists}｜未识别 ${ws.not_found}｜出错 ${ws.error}`);
  console.log(`语法：新增 ${gs.saved}｜已存在 ${gs.exists}｜出错 ${gs.error}`);
  const notFound = Object.values(report.words).filter((r) => r.status === 'not_found');
  if (notFound.length) console.log('未识别的词：' + notFound.map((r) => `${r.word}（猜测：${r.guessed}；${(r.notes || '').slice(0, 40)}）`).join('；'));
  const errors = [...Object.values(report.words), ...Object.values(report.grammars)].filter((r) => r.status === 'error');
  if (errors.length) console.log('出错的条目：' + errors.map((r) => `${r.word || r.point}（${r.error}）`).join('；'));
  console.log(`用时 ${Math.round((Date.now() - t0) / 1000)} 秒`);

  const reportDir = path.join(ROOT, 'backup');
  fs.mkdirSync(reportDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const reportFile = path.join(reportDir, `import-report-${stamp}.json`);
  fs.writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`详细报告：${reportFile}`);
}

main().catch((e) => { console.error('❌ ' + (e?.message || e)); process.exitCode = 1; });
