#!/usr/bin/env node
// 韩语学习工具 CLI（阶段 0 · 本地版）
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

import { ROOT } from './lib/paths.mjs';
import { dayKey, fmtDate, fmtDuration, normalizeKo } from './lib/util.mjs';
import { accuracy, buildQuizQueue, filterAndSort } from './lib/srs.mjs';
import * as store from './lib/store.mjs';
import { aiEnrichGrammar, aiEnrichWord, aiLookupGrammar, aiLookupWord, aiReviewEssay, grammarLookupItemToFields, lookupToWordFields } from './lib/prompts.mjs';

// ---------- 配置 ----------

function loadConfig() {
  const defaults = {
    level: '1급',
    source: '성균 한국어 1',
    models: { word: 'deepseek-chat', essay: 'deepseek-chat', grammar: 'deepseek-chat' },
  };
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
    return { ...defaults, ...raw, models: { ...defaults.models, ...(raw.models || {}) } };
  } catch {
    return defaults;
  }
}

// ---------- 参数解析 ----------

const BOOLEAN_FLAGS = new Set(['yes', 'json', 'review', 'ai', 'add']);

function parseArgs(argv) {
  const pos = [];
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      pos.push(...argv.slice(i + 1));
      break;
    }
    if (a === '-y') {
      opts.yes = true;
      continue;
    }
    if (a.startsWith('--')) {
      const key = a.slice(2);
      if (key.startsWith('no-')) {
        opts[key.slice(3)] = false;
        continue;
      }
      if (BOOLEAN_FLAGS.has(key)) {
        opts[key] = true;
        continue;
      }
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        opts[key] = true;
      } else {
        opts[key] = next;
        i++;
      }
    } else {
      pos.push(a);
    }
  }
  return { pos, opts };
}

// ---------- 交互输入 ----------

let rl = null;
function ask(question) {
  if (!rl) rl = readline.createInterface({ input, output });
  return rl.question(question);
}
function closeRl() {
  if (rl) {
    rl.close();
    rl = null;
  }
}

// ---------- 展示辅助 ----------

const SCOPE_LABEL = { due: '今天到期', all: '全部单词', wrong: '错过的词', new: '新词', hard: '难词', random: '随机' };
const DIR_LABEL = { mixed: '混合（韩→中 / 中→韩）', ko2zh: '韩→中', zh2ko: '中→韩' };
const GRADE_LABEL = ['忘了', '模糊', '记得', '简单'];

function printWordCard(info) {
  const lines = [];
  const restored = info.input_was_conjugated && info.input && normalizeKo(info.input) !== info.korean ? `（由 “${info.input}” 还原）` : '';
  lines.push(`  单词：${info.korean}${restored}`);
  lines.push(`  词性：${info.pos || '-'}    释义：${info.meaning_zh || '-'}${info.meaning_en ? ` / ${info.meaning_en}` : ''}`);
  if (info.pronunciation) lines.push(`  发音：${info.pronunciation}`);
  if (info.hanja) lines.push(`  汉字词：${info.hanja}`);
  if (info.conjugation) lines.push(`  活用：${info.conjugation}`);
  (info.examples || []).forEach((e, i) => lines.push(`  例句${i + 1}：${e.ko}${e.zh ? ` — ${e.zh}` : ''}`));
  if (info.notes) lines.push(`  备注：${info.notes}`);
  console.log(lines.join('\n'));
}

// ---------- 单词：添加 ----------

async function addRelatedWords(pend, cfg, level, source) {
  console.log('\n💡 相关词建议：');
  pend.forEach((s, idx) => console.log(`  ${idx + 1}. ${s.word} — ${s.reason || ''}`));
  const sel = (await ask('要顺便添加吗？输入编号（如 1,2），直接回车跳过：')).trim();
  if (!sel) return;
  const idxs = [...new Set(
    sel.split(/[,，\s]+/).map((x) => Number(x)).filter((n) => Number.isInteger(n) && n >= 1 && n <= pend.length),
  )];
  for (const n of idxs) {
    const word = pend[n - 1].word;
    if (store.findWordByText(word)) {
      console.log(`⏭  已存在，跳过：${word}`);
      continue;
    }
    console.log(`🔎 正在查询：${word} ...`);
    let info;
    try {
      info = await aiEnrichWord(word, { level, source, model: cfg.models.word });
    } catch (e) {
      console.error(`❌ ${word}: ${e.message}`);
      continue;
    }
    info.input = word;
    console.log(`\n[相关词] ${info.korean}`);
    printWordCard(info);
    const ok = (await ask('添加到词库？[Y/n] ')).trim().toLowerCase();
    if (ok === 'n' || ok === 'no') continue;
    store.addWord({
      korean: info.korean, pos: info.pos, meaning_zh: info.meaning_zh, meaning_en: info.meaning_en,
      pronunciation: info.pronunciation, hanja: info.hanja, examples: info.examples,
      conjugation: info.conjugation, notes: info.notes, source, level,
      related_suggestions: info.related_suggestions || [],
    });
    console.log(`✅ 已加入词库：${info.korean}`);
  }
}

async function cmdAdd(rest, opts) {
  const cfg = loadConfig();
  if (!rest.length) {
    console.log('用法: node scripts/ko.mjs add <韩语单词> [更多单词...] [--yes] [--level 1급] [--source 书名] [--no-ai]');
    process.exitCode = 1;
    return;
  }
  const level = opts.level || cfg.level;
  const source = opts.source || cfg.source;
  const useAi = opts.ai !== false;
  try {
    for (const raw of rest) {
      const inputWord = normalizeKo(raw);
      if (!inputWord) continue;
      const existing = store.findWordByText(inputWord);
      if (existing) {
        console.log(`⏭  已存在，跳过：${existing.korean}（${existing.meaning_zh || '暂无释义'}）`);
        continue;
      }

      let info;
      if (useAi) {
        console.log(`🔎 正在查询：${inputWord} ...`);
        try {
          info = await aiEnrichWord(inputWord, { level, source, model: cfg.models.word });
        } catch (e) {
          console.error(`❌ ${inputWord}: ${e.message}`);
          process.exitCode = 1;
          continue;
        }
        info.input = inputWord;
        const dup = store.findWordByText(info.korean);
        if (dup) {
          console.log(`⏭  已存在（词典形 ${info.korean}），跳过：${inputWord}`);
          continue;
        }
      } else {
        info = {
          input: inputWord, korean: inputWord, input_was_conjugated: false, pos: '', meaning_zh: '',
          meaning_en: '', pronunciation: '', hanja: '', conjugation: '', notes: '', examples: [],
          related_suggestions: [],
        };
      }

      console.log(`\n📘 ${info.korean}`);
      printWordCard(info);
      if (!opts.yes) {
        const ok = (await ask('保存这个词条吗？[Y/n] ')).trim().toLowerCase();
        if (ok === 'n' || ok === 'no') {
          console.log('已跳过');
          continue;
        }
      }
      const rec = store.addWord({
        korean: info.korean, pos: info.pos, meaning_zh: info.meaning_zh, meaning_en: info.meaning_en,
        pronunciation: info.pronunciation, hanja: info.hanja, examples: info.examples,
        conjugation: info.conjugation, notes: info.notes, source, level,
        related_suggestions: info.related_suggestions || [],
      });
      console.log(`✅ 已加入词库：${rec.korean}（${rec.id}）`);

      const pend = (info.related_suggestions || []).filter((s) => s.word && !store.findWordByText(s.word));
      if (pend.length) {
        if (opts.yes) {
          console.log(`💡 相关词建议：${pend.map((s) => `${s.word}（${s.reason}）`).join('；')}`);
          console.log('   （交互模式下可选择顺便加入，或再用 add 命令单独添加）');
        } else {
          await addRelatedWords(pend, cfg, level, source);
        }
      }
      console.log('');
    }
  } finally {
    closeRl();
  }
}

// ---------- 查词（只看不存，用户决定是否加入词库） ----------

function printLookupCard(info) {
  console.log(`\n🔍 查词结果：${info.input}`);
  if (info.found === false) {
    console.log('  ⚠️  未能确定这个词的含义。');
    if (info.korean && normalizeKo(info.korean) !== normalizeKo(info.input)) console.log(`  可能想查的是：${info.korean}`);
    if (info.notes) console.log(`  说明：${info.notes}`);
    return;
  }
  const kind = info.is_slang ? '网络用语/非标准表达' : '标准语';
  const lines = [];
  const std = info.standard_form && normalizeKo(info.standard_form) !== normalizeKo(info.korean) ? `（对应标准表达：${info.standard_form}）` : '';
  lines.push(`  写法：${info.korean}${std}`);
  lines.push(`  类型：${kind}${info.register ? `｜语体/场合：${info.register}` : ''}`);
  lines.push(`  词性：${info.pos || '-'}    释义：${info.meaning_zh || '-'}${info.meaning_en ? ` / ${info.meaning_en}` : ''}`);
  if (info.pronunciation) lines.push(`  发音：${info.pronunciation}`);
  if (info.hanja) lines.push(`  汉字词：${info.hanja}`);
  if (info.conjugation) lines.push(`  活用：${info.conjugation}`);
  (info.examples || []).forEach((e, i) => lines.push(`  例句${i + 1}：${e.ko}${e.zh ? ` — ${e.zh}` : ''}`));
  if (info.notes) lines.push(`  用法：${info.notes}`);
  console.log(lines.join('\n'));
  const pend = (info.related_suggestions || []).filter((s) => s.word);
  if (pend.length) {
    console.log('  💡 相关词建议：');
    pend.forEach((s, i) => console.log(`    ${i + 1}. ${s.word} — ${s.reason || ''}`));
  }
}

async function cmdLookup(rest, opts) {
  const cfg = loadConfig();
  if (!rest.length) {
    console.log('用法: node scripts/ko.mjs lookup <词...> [--json] [--add] [--yes] [--level 1급] [--source 查词]');
    process.exitCode = 1;
    return;
  }
  const level = opts.level || cfg.level;
  const source = opts.source || '查词';
  const results = [];
  try {
    for (const raw of rest) {
      const query = normalizeKo(raw);
      if (!query) continue;
      if (!opts.json) console.log(`🔍 正在查询：${query} ...`);

      let info;
      try {
        info = await aiLookupWord(query, { level, model: cfg.models.word });
      } catch (e) {
        console.error(`❌ ${query}: ${e.message}`);
        process.exitCode = 1;
        continue;
      }
      info.input = query;

      if (!opts.json) printLookupCard(info);

      let existing = info.found === false ? null : store.findWordByText(info.korean);
      let saved = null;

      if (info.found !== false && !existing) {
        let shouldAdd = false;
        if (opts.add) shouldAdd = true;
        else if (!opts.json) {
          const ans = (await ask('要加入词库吗？[y/N] ')).trim().toLowerCase();
          shouldAdd = ['y', 'yes', '是', '要'].includes(ans);
        }
        if (shouldAdd) {
          try {
            saved = store.addWord(lookupToWordFields(info, { level, source }));
            if (!opts.json) console.log(`✅ 已加入词库：${saved.korean}（${saved.id}）`);
          } catch (e) {
            if (e.code === 'DUPLICATE') existing = store.findWordByText(info.korean);
            else {
              console.error(`❌ 保存失败：${e.message}`);
              process.exitCode = 1;
            }
          }
        } else if (!opts.json) {
          console.log('   未加入词库。');
        }
      } else if (!opts.json) {
        if (existing) console.log(`📚 已在词库中：${existing.korean}（${existing.id}），未重复添加`);
      }

      if (opts.json) {
        results.push({ ...info, already_in_library: !!existing, saved: saved ? { id: saved.id, korean: saved.korean } : null });
      } else {
        console.log('');
      }
    }
  } finally {
    closeRl();
  }
  if (opts.json) {
    if (results.length === 1) console.log(JSON.stringify(results[0], null, 2));
    else if (results.length > 1) console.log(JSON.stringify(results, null, 2));
  }
}

// ---------- 单词：列表 ----------

function cmdList(rest, opts) {
  const scope = opts.scope || 'all';
  const limit = Number(opts.limit || 0);
  let items;
  try {
    items = filterAndSort(store.listWords(), scope, new Date());
  } catch (e) {
    console.error('❌ ' + e.message);
    process.exitCode = 1;
    return;
  }
  if (limit > 0) items = items.slice(0, limit);
  if (opts.json) {
    console.log(JSON.stringify(items, null, 2));
    return;
  }
  if (!items.length) {
    console.log('没有符合条件的单词。');
    return;
  }
  console.log(`单词：${items.length} 个（范围：${SCOPE_LABEL[scope] || scope}）`);
  for (const w of items) {
    const st = w.stats || {};
    const acc = accuracy(st);
    const parts = [
      w.korean.padEnd(10, ' '),
      (w.pos || '-').padEnd(6, ' '),
      (w.meaning_zh || '-').padEnd(12, ' '),
      (w.srs?.state || 'new').padEnd(10, ' '),
      `下次 ${fmtDate(w.srs?.due)}`,
      `✅${st.correct || 0} ❌${st.wrong || 0}`,
    ];
    if (acc != null) parts.push(`正确率${Math.round(acc * 100)}%`);
    console.log(parts.join('  '));
  }
}

// ---------- 单词：对话测试用队列 / 记录 ----------

function cmdQueue(rest, opts) {
  const scope = opts.scope || 'due';
  const limit = Number(opts.limit || 20);
  let items;
  try {
    items = buildQuizQueue(store.listWords(), { scope, limit, now: new Date() });
  } catch (e) {
    console.error('❌ ' + e.message);
    process.exitCode = 1;
    return;
  }
  const out = items.map((w) => ({
    id: w.id, korean: w.korean, pos: w.pos, meaning_zh: w.meaning_zh, meaning_en: w.meaning_en,
    hanja: w.hanja, conjugation: w.conjugation, notes: w.notes, examples: w.examples || [],
    stats: w.stats, srs: { state: w.srs?.state, due: w.srs?.due },
  }));
  console.log(JSON.stringify(out, null, 2));
}

function cmdRecord(rest, opts) {
  const [id, gradeRaw] = rest;
  const grade = Number(gradeRaw);
  if (!id || !Number.isInteger(grade) || grade < 0 || grade > 3) {
    console.error('用法: node scripts/ko.mjs record <单词id> <0|1|2|3> [--ms 3000] [--scope due] [--direction ko2zh]');
    process.exitCode = 1;
    return;
  }
  const { item, review } = store.recordReview({
    itemType: 'word', itemId: id, grade, ms: Number(opts.ms || 0),
    scope: opts.scope || '', direction: opts.direction || '',
  });
  if (opts.json) {
    console.log(JSON.stringify({ item, review }, null, 2));
    return;
  }
  console.log(`✅ 已记录：${item.korean} → ${grade}（${GRADE_LABEL[grade]}），下次复习：${fmtDate(item.srs.due)}`);
  console.log(`   累计：正确 ${item.stats.correct} 次，错误 ${item.stats.wrong} 次`);
}

// ---------- 单词：终端交互测试 ----------

async function cmdQuiz(rest, opts) {
  const scope = opts.scope || 'due';
  const limit = Number(opts.limit || 20);
  const dir = opts.dir || 'mixed';
  const words = store.listWords();
  if (!words.length) {
    console.log('词库还是空的，先用 `node scripts/ko.mjs add <单词>` 添加单词吧。');
    return;
  }
  let queue;
  try {
    queue = buildQuizQueue(words, { scope, limit, now: new Date() });
  } catch (e) {
    console.error('❌ ' + e.message);
    process.exitCode = 1;
    return;
  }
  if (!queue.length) {
    if (scope === 'due') console.log('今天没有到期的单词 🎉 可以用 --scope all / new / wrong / random 指定别的范围。');
    else console.log(`范围「${SCOPE_LABEL[scope] || scope}」下没有单词。`);
    return;
  }

  const startedAt = new Date();
  let sessionId = null;
  let done = 0;
  let correct = 0;
  const active = [...queue];
  const requeued = new Map();

  const touchSession = () => {
    const now = new Date();
    const patch = {
      ended_at: now.toISOString(),
      duration_sec: Math.round((now.getTime() - startedAt.getTime()) / 1000),
      items: done,
      correct,
    };
    if (!sessionId) {
      sessionId = store.addSession({ type: 'word_quiz', scope, started_at: startedAt.toISOString(), ended_at: null, duration_sec: 0, items: 0, correct: 0 }).id;
    }
    store.updateSession(sessionId, patch);
  };

  console.log(`🎯 单词测试｜范围：${SCOPE_LABEL[scope] || scope}｜共 ${queue.length} 题｜方向：${DIR_LABEL[dir] || dir}`);
  console.log('   评分：0 忘了 / 1 模糊 / 2 记得 / 3 简单；在评分时输入 q 可提前结束\n');
  try {
    while (active.length) {
      const item = active.shift();
      const direction = dir === 'mixed' ? (Math.random() < 0.5 ? 'ko2zh' : 'zh2ko') : dir;
      const prompt = direction === 'ko2zh'
        ? `【韩 → 中】${item.korean}`
        : `【中 → 韩】${item.meaning_zh || '(无释义)'}${item.pos ? `（${item.pos}）` : ''}`;
      console.log('──────────────────────────────');
      console.log(prompt);
      const shownAt = Date.now();
      await ask('按回车显示答案… ');
      const ex = (item.examples || [])[0];
      console.log(`\n👉 ${item.korean}  ${item.pos ? `[${item.pos}]` : ''}  ${item.meaning_zh || ''}${item.meaning_en ? ` / ${item.meaning_en}` : ''}`);
      if (ex) console.log(`   例句：${ex.ko}${ex.zh ? ` — ${ex.zh}` : ''}`);
      if (item.notes) console.log(`   备注：${item.notes}`);

      let g;
      for (;;) {
        const ans = (await ask('评分 [0]忘了 [1]模糊 [2]记得 [3]简单 / q 退出：')).trim().toLowerCase();
        if (ans === 'q') {
          console.log('已结束测试。');
          break;
        }
        if (/^[0-3]$/.test(ans)) {
          g = Number(ans);
          break;
        }
        console.log('请输入 0-3 或 q');
      }
      if (g === undefined) break;

      const ms = Date.now() - shownAt;
      const { item: updated } = store.recordReview({ itemType: 'word', itemId: item.id, grade: g, ms, scope, direction });
      done += 1;
      if (g >= 1) correct += 1;
      if (g === 0 && (requeued.get(item.id) || 0) < 1) {
        requeued.set(item.id, (requeued.get(item.id) || 0) + 1);
        active.push(item);
        console.log('   ↻ 忘了的词稍后会再考一次');
      }
      console.log(`   下次复习：${fmtDate(updated.srs.due)}`);
      touchSession();
      console.log('');
    }
  } finally {
    closeRl();
  }

  const secs = Math.round((Date.now() - startedAt.getTime()) / 1000);
  console.log('══════════════════════════════');
  console.log(`本次测试：作答 ${done} 次，正确 ${correct} 次${done ? `（${Math.round((correct / done) * 100)}%）` : ''}，用时 ${fmtDuration(secs)}`);
  if (done > 0) console.log('已写入学习记录。');
  console.log('══════════════════════════════');
}

// ---------- 作文 ----------

function printEssayReview(essay, rev) {
  console.log(`\n📝 作文批改：《${essay.title}》`);
  if (rev.score != null) console.log(`得分：${rev.score}/100`);
  if (rev.summary) console.log(`总评：${rev.summary}`);
  if (rev.errors?.length) {
    console.log('\n逐句问题：');
    rev.errors.forEach((e, i) => {
      console.log(`  ${i + 1}. 【${e.type || '问题'}】`);
      console.log(`     原句：${e.original}`);
      console.log(`     改为：${e.corrected}`);
      console.log(`     原因：${e.explanation}`);
    });
  } else {
    console.log('\n没有发现明显错误 🎉');
  }
  if (rev.corrected) console.log(`\n修改后全文：\n${rev.corrected}`);
  if (rev.strengths?.length) {
    console.log('\n做得好的地方：');
    rev.strengths.forEach((s) => console.log(`  + ${s}`));
  }
  if (rev.focus_next) console.log(`\n下次重点：${rev.focus_next}`);
  console.log('');
}

function printEssay(essay) {
  console.log(`《${essay.title}》  id: ${essay.id}  创建于 ${fmtDate(essay.created_at)}  级别：${essay.level || '-'}`);
  console.log(`原文：\n${essay.content}`);
  essay.reviews.forEach((rev, i) => {
    console.log(`\n—— 第 ${i + 1} 次批改（${fmtDate(rev.at)}）——`);
    if (rev.score != null) console.log(`得分：${rev.score}/100`);
    if (rev.summary) console.log(`总评：${rev.summary}`);
    (rev.errors || []).forEach((e, j) => {
      console.log(`  ${j + 1}. 【${e.type || '问题'}】${e.original} → ${e.corrected}`);
      console.log(`     原因：${e.explanation}`);
    });
    if (rev.corrected) console.log(`修改后全文：\n${rev.corrected}`);
  });
}

async function essayAdd(args, opts, cfg) {
  let content = '';
  if (opts.text) content = String(opts.text);
  if (opts.file) content = fs.readFileSync(path.resolve(String(opts.file)), 'utf8');
  if (!content.trim() && args.length) {
    const first = args[0];
    if (fs.existsSync(first) && fs.statSync(first).isFile()) content = fs.readFileSync(first, 'utf8');
    else content = args.join(' ');
  }
  if (!content.trim()) {
    console.log('用法: node scripts/ko.mjs essay add --text "作文原文" [--title 题目] [--review] [--yes]  或  --file 路径');
    process.exitCode = 1;
    return;
  }
  const essay = store.addEssay({
    title: opts.title || '', content: content.trim(),
    level: opts.level || cfg.level, source: opts.source || cfg.source,
  });
  console.log(`✅ 已保存作文：《${essay.title}》（id: ${essay.id}，${essay.content.length} 字）`);

  let doReview = opts.review === true;
  if (!doReview && !opts.yes) {
    const ans = (await ask('要现在用 DeepSeek 批改吗？[y/N] ')).trim().toLowerCase();
    doReview = ans === 'y' || ans === 'yes' || ans === '是';
  }
  if (doReview) await essayReview(essay.id, { json: opts.json, model: opts.model }, cfg);
}

async function essayReview(id, opts, cfg) {
  if (!id) {
    console.log('用法: node scripts/ko.mjs essay review <作文id> [--json] [--model deepseek-chat|deepseek-reasoner]');
    process.exitCode = 1;
    return;
  }
  const essay = store.getEssay(id);
  if (!essay) {
    console.log('找不到作文: ' + id);
    process.exitCode = 1;
    return;
  }
  const model = opts.model || cfg.models.essay;
  console.log(`🔎 正在批改《${essay.title}》...（约需十几秒到一分钟）`);
  const review = await aiReviewEssay({ title: essay.title, content: essay.content, level: essay.level, model });
  const saved = store.addEssayReview(id, review);
  if (opts.json) {
    console.log(JSON.stringify({ essayId: id, review: saved }, null, 2));
    return;
  }
  printEssayReview(essay, saved);
}

function essayList(opts) {
  const essays = store.listEssays().slice().sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  if (opts.json) {
    console.log(JSON.stringify(essays.map((e) => ({
      id: e.id, title: e.title, level: e.level, created_at: e.created_at,
      chars: e.content.length, review_count: e.reviews.length, last_score: e.reviews.at(-1)?.score ?? null,
    })), null, 2));
    return;
  }
  if (!essays.length) {
    console.log('还没有作文。');
    return;
  }
  for (const e of essays) {
    const last = e.reviews.at(-1);
    console.log(`${e.id}  ${fmtDate(e.created_at)}  《${e.title}》  ${e.content.length}字  批改${e.reviews.length}次${last?.score != null ? `  最近得分 ${last.score}` : ''}`);
  }
}

function essayShow(id) {
  if (!id) {
    console.log('用法: node scripts/ko.mjs essay show <作文id>');
    process.exitCode = 1;
    return;
  }
  const essay = store.getEssay(id);
  if (!essay) {
    console.log('找不到作文: ' + id);
    process.exitCode = 1;
    return;
  }
  printEssay(essay);
}

async function cmdEssay(rest, opts) {
  const sub = rest[0] || 'list';
  const args = rest.slice(1);
  const cfg = loadConfig();
  try {
    if (sub === 'add') return await essayAdd(args, opts, cfg);
    if (sub === 'list') return essayList(opts);
    if (sub === 'show') return essayShow(args[0]);
    if (sub === 'review') return await essayReview(args[0], opts, cfg);
    console.log('用法: node scripts/ko.mjs essay add|list|show|review ...');
    process.exitCode = 1;
  } finally {
    closeRl();
  }
}

// ---------- 语法：查询（语法点或一句话 → 找出语法点，由用户决定是否入库） ----------

function printGrammarLookup(info) {
  console.log(`\n🔍 语法查询：${info.input}`);
  if (!info.found) {
    console.log('  ⚠️  未能识别出语法点。');
    if (info.notes) console.log(`  说明：${info.notes}`);
    return;
  }
  if (info.kind === 'sentence') console.log(`  类型：句子${info.translation_zh ? `｜翻译：${info.translation_zh}` : ''}`);
  else console.log('  类型：语法点');
  if (info.notes) console.log(`  说明：${info.notes}`);
  info.items.forEach((g, i) => {
    console.log(`\n  ${i + 1}. ${g.point}${g.level ? `（${g.level}）` : ''}`);
    console.log(`     意思：${g.meaning_zh || '-'}`);
    console.log(`     接续：${g.structure || '-'}`);
    if (g.explanation) console.log(`     句中用法：${g.explanation}`);
    (g.examples || []).forEach((e, j) => console.log(`     例句${j + 1}：${e.ko}${e.zh ? ` — ${e.zh}` : ''}`));
    if (g.notes) console.log(`     注意：${g.notes}`);
    const rel = (g.related_suggestions || []).filter((s) => s.point);
    if (rel.length) console.log(`     相关语法建议：${rel.map((s) => `${s.point}（${s.reason || ''}）`).join('；')}`);
  });
}

function saveGrammarFromLookupItem(item, level, quiet = false) {
  try {
    const rec = store.addGrammar(grammarLookupItemToFields(item, { level, source: '语法查询' }));
    if (!quiet) console.log(`✅ 已加入语法库：${rec.point}（${rec.id}）`);
    return { id: rec.id, point: rec.point };
  } catch (e) {
    if (e.code === 'DUPLICATE' || /已存在/.test(e.message)) {
      if (!quiet) console.log(`📚 已在语法库中：${normalizeKo(item.point)}`);
      return null;
    }
    console.error(`❌ 保存失败：${e.message}`);
    process.exitCode = 1;
    return null;
  }
}

async function grammarLookupCmd(args, opts, cfg) {
  if (!args.length) {
    console.log('用法: node scripts/ko.mjs grammar lookup <语法点或一句话> [--add] [--json] [--level 1급]');
    process.exitCode = 1;
    return;
  }
  const level = opts.level || cfg.level;
  const results = [];
  for (const raw of args) {
    const query = normalizeKo(raw);
    if (!query) continue;
    if (!opts.json) console.log(`🔍 正在查询语法：${query} ...`);
    let info;
    try {
      info = await aiLookupGrammar(query, { level, model: cfg.models.grammar });
    } catch (e) {
      console.error(`❌ ${query}: ${e.message}`);
      process.exitCode = 1;
      continue;
    }
    info.input = query;
    if (!opts.json) printGrammarLookup(info);

    const itemsOut = info.items.map((it) => ({
      ...it,
      already_in_library: store.listGrammars().some((g) => normalizeKo(g.point) === normalizeKo(it.point)),
      saved: null,
    }));
    const pending = itemsOut.filter((it) => !it.already_in_library);

    if (info.found && pending.length) {
      if (opts.add) {
        for (const it of pending) it.saved = saveGrammarFromLookupItem(it, level, !!opts.json);
      } else if (!opts.json) {
        let chosen = [];
        if (pending.length === 1 && itemsOut.length === 1) {
          const ans = (await ask('要加入语法库吗？[y/N] ')).trim().toLowerCase();
          if (['y', 'yes', '是', '要'].includes(ans)) chosen = pending;
        } else {
          const sel = (await ask(`要加入语法库吗？输入编号（如 1,2；1-${itemsOut.length}），回车跳过：`)).trim();
          if (sel) {
            const idxs = [...new Set(sel.split(/[,，\s]+/).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= itemsOut.length))];
            chosen = idxs.map((n) => itemsOut[n - 1]).filter((it) => it && !it.already_in_library);
          }
        }
        for (const it of chosen) it.saved = saveGrammarFromLookupItem(it, level);
      }
    } else if (!opts.json && info.found && !pending.length) {
      console.log('\n📚 这些语法都已在语法库中');
    }
    if (opts.json) results.push({ ...info, items: itemsOut });
    else console.log('');
  }
  if (opts.json) {
    if (results.length === 1) console.log(JSON.stringify(results[0], null, 2));
    else if (results.length > 1) console.log(JSON.stringify(results, null, 2));
  }
}

// ---------- 语法 ----------

async function cmdGrammar(rest, opts) {
  const sub = rest[0] || 'list';
  const args = rest.slice(1);
  const cfg = loadConfig();
  try {
    if (sub === 'lookup') {
      await grammarLookupCmd(args, opts, cfg);
      return;
    }
    if (sub === 'list') {
      const items = filterAndSort(store.listGrammars(), opts.scope || 'all', new Date());
      if (opts.json) {
        console.log(JSON.stringify(items, null, 2));
        return;
      }
      if (!items.length) {
        console.log('语法库还是空的。');
        return;
      }
      for (const g of items) {
        console.log(`${g.id}  ${g.point}  —  ${g.meaning_zh || '-'}  [${g.srs?.state || 'new'}]  下次复习 ${fmtDate(g.srs?.due)}`);
      }
      return;
    }
    if (sub === 'add') {
      if (!args.length) {
        console.log('用法: node scripts/ko.mjs grammar add <语法点> [--yes]');
        process.exitCode = 1;
        return;
      }
      const level = opts.level || cfg.level;
      const source = opts.source || cfg.source;
      for (const raw of args) {
        const point = normalizeKo(raw);
        if (store.listGrammars().some((g) => normalizeKo(g.point) === point)) {
          console.log(`⏭  已存在，跳过：${point}`);
          continue;
        }
        console.log(`🔎 正在整理语法：${point} ...`);
        let info;
        try {
          info = await aiEnrichGrammar(point, { level, model: cfg.models.grammar });
        } catch (e) {
          console.error(`❌ ${point}: ${e.message}`);
          process.exitCode = 1;
          continue;
        }
        console.log(`\n📗 ${info.point}`);
        console.log(`  意思：${info.meaning_zh || '-'}`);
        console.log(`  接续：${info.structure || '-'}`);
        (info.examples || []).forEach((e, i) => console.log(`  例句${i + 1}：${e.ko}${e.zh ? ` — ${e.zh}` : ''}`));
        if (info.notes) console.log(`  备注：${info.notes}`);
        if (!opts.yes) {
          const ok = (await ask('保存这个语法吗？[Y/n] ')).trim().toLowerCase();
          if (ok === 'n' || ok === 'no') {
            console.log('已跳过');
            continue;
          }
        }
        const rec = store.addGrammar({
          point: info.point, meaning_zh: info.meaning_zh, structure: info.structure,
          examples: info.examples, notes: info.notes, level, source,
          related_suggestions: info.related_suggestions,
        });
        console.log(`✅ 已加入语法库：${rec.point}（${rec.id}）`);
        const pend = (info.related_suggestions || []).filter((s) => s.point);
        if (pend.length) {
          console.log('💡 相关高频语法建议：');
          pend.forEach((s, i) => console.log(`  ${i + 1}. ${s.point} — ${s.reason || ''}`));
          console.log('   （确认要学的话，用 grammar add "<语法点>" 加入）');
        }
        console.log('');
      }
      return;
    }
    console.log('用法: node scripts/ko.mjs grammar add|list ...');
    process.exitCode = 1;
  } finally {
    closeRl();
  }
}

// ---------- 统计 ----------

function cmdStats() {
  const words = store.listWords();
  const grammars = store.listGrammars();
  const essays = store.listEssays();
  const reviews = store.read('reviews');
  const sessions = store.read('sessions');
  const now = new Date();

  const states = { new: 0, learning: 0, review: 0, relearning: 0 };
  let dueCount = 0;
  for (const w of words) {
    const st = w.srs?.state || 'new';
    states[st] = (states[st] || 0) + 1;
    if (!w.srs?.due || new Date(w.srs.due) <= now) dueCount += 1;
  }
  const wordReviews = reviews.filter((r) => r.item_type === 'word');
  const correctAll = wordReviews.filter((r) => r.correct).length;
  const totalSec = sessions.reduce((a, s) => a + (s.duration_sec || 0), 0);

  console.log('📊 学习统计');
  console.log('─'.repeat(36));
  console.log(`词库：共 ${words.length} 词（新词 ${states.new}｜学习中 ${states.learning}｜复习中 ${states.review}｜重学 ${states.relearning}）`);
  console.log(`语法库：${grammars.length} 条｜作文：${essays.length} 篇`);
  console.log(`当前到期（可复习）：${dueCount} 词`);
  if (wordReviews.length) {
    console.log(`单词测试累计：${wordReviews.length} 次，正确率 ${Math.round((correctAll / wordReviews.length) * 100)}%`);
  }
  console.log(`累计学习时长：${fmtDuration(totalSec)}（${sessions.length} 次学习）`);

  console.log('\n近 7 天：');
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  for (let i = 6; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    const key = dayKey(d);
    const dayRev = wordReviews.filter((r) => dayKey(r.at) === key);
    const daySec = sessions
      .filter((s) => s.started_at && dayKey(s.started_at) === key)
      .reduce((a, s) => a + (s.duration_sec || 0), 0);
    const c = dayRev.filter((r) => r.correct).length;
    const accTxt = dayRev.length ? `正确率 ${Math.round((c / dayRev.length) * 100)}%（${c}/${dayRev.length}）` : '无测试';
    console.log(`  ${key}  ${fmtDuration(daySec).padStart(10)}  ${accTxt}`);
  }

  const wrongTop = words
    .filter((w) => (w.stats?.wrong || 0) > 0)
    .sort((a, b) => b.stats.wrong - a.stats.wrong)
    .slice(0, 5);
  if (wrongTop.length) {
    console.log('\n错得最多的词：');
    for (const w of wrongTop) {
      console.log(`  ${w.korean}  ${w.meaning_zh || ''}  错${w.stats.wrong}次 / 对${w.stats.correct}次`);
    }
  }
}

// ---------- 学习时长（对话测试用） ----------

function cmdSession(rest, opts) {
  if (rest[0] !== 'add') {
    console.log('用法: node scripts/ko.mjs session add --type word_quiz --scope due --seconds 300 --items 10 --correct 8');
    process.exitCode = 1;
    return;
  }
  const now = new Date();
  const secs = Number(opts.seconds || 0);
  const rec = store.addSession({
    type: opts.type || 'word_quiz',
    scope: opts.scope || '',
    started_at: new Date(now.getTime() - secs * 1000).toISOString(),
    ended_at: now.toISOString(),
    duration_sec: secs,
    items: Number(opts.items || 0),
    correct: Number(opts.correct || 0),
  });
  console.log(`✅ 已记录学习时长：${fmtDuration(secs)}（${rec.id}）`);
}

// ---------- 导出 ----------

function cmdExport(opts) {
  store.ensureData();
  const now = new Date();
  const stamp = `${dayKey(now).replace(/-/g, '')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
  const out = opts.out ? path.resolve(String(opts.out)) : path.join(ROOT, 'backup', `ko-backup-${stamp}.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const payload = {
    exported_at: now.toISOString(),
    meta: store.read('meta'),
    words: store.listWords(),
    grammars: store.listGrammars(),
    essays: store.listEssays(),
    reviews: store.read('reviews'),
    sessions: store.read('sessions'),
  };
  fs.writeFileSync(out, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  console.log(`✅ 已导出备份：${out}`);
}

// ---------- 帮助 ----------

const HELP = `韩语学习工具（阶段 0 · 本地版）

用法: node scripts/ko.mjs <命令> [参数]

单词
  lookup <词...> [--add] [--json] [--level 1급] [--source 查词]
                                         查词（标准词、变形、网络用语/缩写字能查），显示意思和词性，
                                         由你决定是否加入词库（--add 直接加入；--json 只输出结果不询问）
  add <单词...> [--yes] [--level 1급] [--source 书名] [--no-ai]
                                         添加单词（DeepSeek 自动补全词性/释义/例句/相关词）
  list [--scope all|due|wrong|new|hard] [--limit N] [--json]
                                         查看词库
  quiz [--scope due|all|wrong|new|hard|random] [--limit 20] [--dir mixed|ko2zh|zh2ko]
                                         终端交互测试（需在真终端运行）
  queue [--scope ...] [--limit N]        输出题目 JSON（供对话内测试）
  record <id> <0|1|2|3> [--ms N] [--scope S] [--direction D]
                                         记录一次测试结果（0忘了 1模糊 2记得 3简单）
  session add --type word_quiz --seconds N --items N --correct N
                                         记录一次学习时长
作文
  essay add --text "..." | --file 路径 [--title 题目] [--review] [--yes]
  essay list [--json]
  essay show <id>
  essay review <id> [--json] [--model deepseek-chat|deepseek-reasoner]
语法
  grammar lookup <语法点或句子...> [--add] [--json] [--level 1급]
                                         查询语法：输入语法点或一句话，AI 找出语法点并解释，
                                         由你决定是否加入语法库（--add 直接加入；--json 只查不存）
  grammar add <语法点...> [--yes]
  grammar list [--json]
统计与其他
  stats              学习统计（词库、正确率、近 7 天时长、错词排行）
  export [--out 路径] 导出全部数据备份
  init               初始化 data/ 目录

提示：说明见 README.md；在 Claude Code 里可直接用 /ko-lookup、/ko-word、/ko-quiz、/ko-essay、/ko-grammar、/ko-grammar-lookup、/ko-stats。`;

// ---------- 入口 ----------

async function main() {
  const argv = process.argv.slice(2);
  const { pos, opts } = parseArgs(argv);
  const cmd = pos[0] || 'help';
  const rest = pos.slice(1);
  switch (cmd) {
    case 'help':
    case '-h':
    case '--help':
      console.log(HELP);
      break;
    case 'init':
      store.ensureData();
      console.log('✅ 已初始化数据目录');
      break;
    case 'add':
      await cmdAdd(rest, opts);
      break;
    case 'lookup':
      await cmdLookup(rest, opts);
      break;
    case 'list':
      cmdList(rest, opts);
      break;
    case 'quiz':
      await cmdQuiz(rest, opts);
      break;
    case 'queue':
      cmdQueue(rest, opts);
      break;
    case 'record':
      cmdRecord(rest, opts);
      break;
    case 'session':
      cmdSession(rest, opts);
      break;
    case 'essay':
      await cmdEssay(rest, opts);
      break;
    case 'grammar':
      await cmdGrammar(rest, opts);
      break;
    case 'stats':
      cmdStats();
      break;
    case 'export':
      cmdExport(opts);
      break;
    default:
      console.error(`未知命令: ${cmd}\n`);
      console.log(HELP);
      process.exitCode = 1;
  }
}

main().catch((e) => {
  closeRl();
  console.error('❌ ' + (e?.message || e));
  process.exitCode = 1;
});
