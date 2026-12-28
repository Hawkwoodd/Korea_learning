// Cloudflare Worker：手机端 API（数据存在 D1；AI 调用 DeepSeek）
// 鉴权：所有 /api/*（除 /api/health）都要带请求头 x-passcode，值与 Worker secret APP_PASSCODE 一致。
import { filterAndSort, buildQuizQueue, schedule, updateStats, defaultSrs, defaultStats, accuracy } from '../scripts/lib/srs.mjs';
import { newId, normalizeKo } from '../scripts/lib/util.mjs';
import {
  LOOKUP_SYSTEM, ESSAY_SYSTEM, GRAMMAR_SYSTEM, GRAMMAR_LOOKUP_SYSTEM, CHAT_SYSTEM,
  normalizeLookupResult, lookupToWordFields, normalizeEssayReview, normalizeGrammarResult,
  normalizeGrammarLookupResult, grammarLookupItemToFields, normalizeChatResult, parseJsonLoose,
} from '../scripts/lib/prompts-core.mjs';

class HttpError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

function timingSafeEqual(a, b) {
  const x = String(a ?? '');
  const y = String(b ?? '');
  if (!y) return false;
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x.charCodeAt(i) || 0) ^ (y.charCodeAt(i) || 0);
  return diff === 0;
}

async function readJson(request) {
  try {
    const v = await request.json();
    if (!v || typeof v !== 'object') throw new Error('not object');
    return v;
  } catch {
    throw new HttpError('请求体不是合法 JSON', 400);
  }
}

// ---------- D1 辅助 ----------

const dbAll = async (env, sql, ...params) => (await env.DB.prepare(sql).bind(...params).all()).results || [];
const dbFirst = (env, sql, ...params) => env.DB.prepare(sql).bind(...params).first();
const parseJson = (text, fallback) => {
  try {
    const v = JSON.parse(text);
    return v ?? fallback;
  } catch {
    return fallback;
  }
};

function rowToWord(r) {
  return {
    id: r.id, korean: r.korean, pos: r.pos, meaning_zh: r.meaning_zh, meaning_en: r.meaning_en,
    pronunciation: r.pronunciation, hanja: r.hanja, examples: parseJson(r.examples, []), conjugation: r.conjugation,
    notes: r.notes, source: r.source, level: r.level, tags: parseJson(r.tags, []),
    related_suggestions: parseJson(r.related_suggestions, []),
    srs: { state: r.state, due: r.due, interval_days: r.interval_days, ease: r.ease, reps: r.reps, lapses: r.lapses, last_review: r.last_review },
    stats: { correct: r.correct, wrong: r.wrong, streak: r.streak, best_streak: r.best_streak, avg_ms: r.avg_ms },
    created_at: r.created_at, updated_at: r.updated_at,
  };
}

function rowToGrammar(r) {
  return {
    id: r.id, point: r.point, meaning_zh: r.meaning_zh, structure: r.structure,
    examples: parseJson(r.examples, []), notes: r.notes, level: r.level, source: r.source,
    tags: parseJson(r.tags, []), related_suggestions: parseJson(r.related_suggestions, []),
    srs: { state: r.state, due: r.due, interval_days: r.interval_days, ease: r.ease, reps: r.reps, lapses: r.lapses, last_review: r.last_review },
    stats: { correct: r.correct, wrong: r.wrong, streak: r.streak, best_streak: r.best_streak, avg_ms: r.avg_ms },
    created_at: r.created_at, updated_at: r.updated_at,
  };
}

function rowToEssayReview(v) {
  return {
    id: v.id, at: v.at, model: v.model, score: v.score, summary: v.summary, corrected: v.corrected,
    errors: parseJson(v.errors, []), strengths: parseJson(v.strengths, []), focus_next: v.focus_next,
  };
}

const loadWords = async (env) => (await dbAll(env, 'SELECT * FROM words ORDER BY created_at DESC')).map(rowToWord);

// ---------- DeepSeek ----------

async function chatJSON(env, { system, user, messages, temperature = 0.3, maxTokens = 1500, model }) {
  const key = env.DEEPSEEK_API_KEY;
  if (!key) throw new HttpError('服务端未配置 DEEPSEEK_API_KEY', 500);
  const m = model || env.MODEL_CHAT || 'deepseek-chat';
  const chatMessages = [{ role: 'system', content: system }, ...(Array.isArray(messages) && messages.length ? messages : [{ role: 'user', content: user }])];
  const body = { model: m, messages: chatMessages, max_tokens: maxTokens, stream: false };
  if (!String(m).includes('reasoner')) {
    body.temperature = temperature;
    body.response_format = { type: 'json_object' };
  }
  let res;
  try {
    res = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
    });
  } catch {
    throw new HttpError('调用 DeepSeek 失败（网络错误）', 502);
  }
  const text = await res.text();
  if (!res.ok) {
    if (res.status === 401) throw new HttpError('DeepSeek：API key 无效', 502);
    if (res.status === 402) throw new HttpError('DeepSeek：账户余额不足', 502);
    if (res.status === 429) throw new HttpError('DeepSeek：请求过于频繁，请稍后再试', 502);
    throw new HttpError(`DeepSeek 返回错误 ${res.status}`, 502);
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new HttpError('DeepSeek 返回了无法解析的响应', 502);
  }
  return parseJsonLoose(data?.choices?.[0]?.message?.content ?? '');
}

// AI 聊天：返回 { reply, words, grammars }（候选词/语法供用户一键加入学习库）
async function handleChat(env, body) {
  const raw = Array.isArray(body.messages) ? body.messages : [];
  const msgs = raw
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .map((m) => ({ role: m.role, content: m.content.trim().slice(0, 2000) }))
    .slice(-16);
  if (!msgs.length || msgs[msgs.length - 1].role !== 'user') throw new HttpError('请输入问题');
  const data = await chatJSON(env, { system: CHAT_SYSTEM, messages: msgs, temperature: 0.7, maxTokens: 1800 });
  const out = normalizeChatResult(data);
  if (!out.reply) throw new HttpError('AI 没有返回内容，请重试', 502);
  return out;
}

// ---------- 业务处理 ----------

async function handleLookup(env, body) {
  const word = normalizeKo(body.word || '');
  if (!word) throw new HttpError('请输入要查的词');
  const data = await chatJSON(env, {
    system: LOOKUP_SYSTEM,
    user: `学习者级别：${env.LEVEL || '1급'}\n要查的词：${word}`,
    temperature: 0.3,
    maxTokens: 1500,
  });
  const info = normalizeLookupResult(data, word);
  let already = false;
  if (info.found) {
    const row = await dbFirst(env, 'SELECT id FROM words WHERE korean = ?', normalizeKo(info.korean));
    already = !!row;
  }
  return { info, already_in_library: already };
}

async function handleSaveWord(env, body) {
  const raw = body.info;
  if (!raw || typeof raw !== 'object') throw new HttpError('缺少 info');
  const info = normalizeLookupResult(raw, raw.input || raw.korean || '');
  if (!info.found) throw new HttpError('未识别的词不能加入词库');
  const source = typeof body.source === 'string' && body.source.trim() ? body.source.trim().slice(0, 40) : '查词';
  const fields = lookupToWordFields(info, { level: env.LEVEL || '1급', source });
  const korean = normalizeKo(fields.korean);
  if (!korean) throw new HttpError('缺少单词');
  const existing = await dbFirst(env, 'SELECT id, korean FROM words WHERE korean = ?', korean);
  if (existing) throw new HttpError(`已在词库中：${existing.korean}`, 409);

  const now = new Date();
  const srs = defaultSrs(now);
  const stats = defaultStats();
  const id = newId('w');
  await env.DB.prepare(
    `INSERT INTO words (id, korean, pos, meaning_zh, meaning_en, pronunciation, hanja, examples, conjugation, notes, source, level, tags, related_suggestions, state, due, interval_days, ease, reps, lapses, last_review, correct, wrong, streak, best_streak, avg_ms, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    id, korean, fields.pos, fields.meaning_zh, fields.meaning_en, fields.pronunciation, fields.hanja,
    JSON.stringify(fields.examples || []), fields.conjugation, fields.notes, fields.source, fields.level,
    JSON.stringify(fields.tags || []), JSON.stringify(fields.related_suggestions || []),
    srs.state, srs.due, srs.interval_days, srs.ease, srs.reps, srs.lapses, srs.last_review,
    stats.correct, stats.wrong, stats.streak, stats.best_streak, stats.avg_ms, now.toISOString(), now.toISOString(),
  ).run();
  return { saved: { id, korean } };
}

const queueItem = (w) => ({
  id: w.id, korean: w.korean, pos: w.pos, meaning_zh: w.meaning_zh, meaning_en: w.meaning_en,
  hanja: w.hanja, conjugation: w.conjugation, notes: w.notes, examples: w.examples,
  stats: w.stats, srs: { state: w.srs.state, due: w.srs.due },
});

async function handleQueue(env, url) {
  const scope = url.searchParams.get('scope') || 'due';
  const limit = Number(url.searchParams.get('limit') || 20);
  const words = await loadWords(env);
  let items;
  try {
    items = buildQuizQueue(words, { scope, limit: Number.isFinite(limit) ? limit : 20, now: new Date() });
  } catch (e) {
    throw new HttpError(e.message, 400);
  }
  return { scope, items: items.map(queueItem) };
}

// 背单词中途退出/关闭后的续背进度，存在 meta 表 key = quiz_state
const QUIZ_STATE_KEY = 'quiz_state';

async function handleQuizStateGet(env) {
  const row = await dbFirst(env, 'SELECT value FROM meta WHERE key = ?', QUIZ_STATE_KEY);
  if (!row) return { state: null };
  const saved = parseJson(row.value, null);
  if (!saved || !Array.isArray(saved.queueIds)) return { state: null };
  const byId = new Map((await loadWords(env)).map((w) => [w.id, w]));
  const items = saved.queueIds.map((id) => byId.get(id)).filter(Boolean).map(queueItem);
  if (!items.length) return { state: null };
  return {
    state: {
      scope: String(saved.scope || 'due'),
      mode: String(saved.mode || 'zh2ko'),
      done: Number(saved.done) || 0,
      correct: Number(saved.correct) || 0,
      startedAt: saved.startedAt || null,
      requeued: saved.requeued && typeof saved.requeued === 'object' ? saved.requeued : {},
      savedAt: saved.savedAt || null,
      items,
    },
  };
}

async function handleQuizStatePut(env, body) {
  const s = body.state;
  if (!s || typeof s !== 'object') throw new HttpError('缺少 state');
  const queueIds = Array.isArray(s.queueIds) ? s.queueIds.map(String).filter(Boolean).slice(0, 5000) : [];
  const requeued = {};
  if (s.requeued && typeof s.requeued === 'object') {
    for (const k of Object.keys(s.requeued).slice(0, 5000)) requeued[k] = true;
  }
  const rec = {
    scope: String(s.scope || 'due'),
    mode: String(s.mode || 'zh2ko'),
    queueIds,
    done: Number(s.done) || 0,
    correct: Number(s.correct) || 0,
    startedAt: s.startedAt || null,
    requeued,
    savedAt: new Date().toISOString(),
  };
  await env.DB.prepare(
    `INSERT INTO meta (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).bind(QUIZ_STATE_KEY, JSON.stringify(rec)).run();
  return { ok: true };
}

async function handleQuizStateDelete(env) {
  await env.DB.prepare('DELETE FROM meta WHERE key = ?').bind(QUIZ_STATE_KEY).run();
  return { ok: true };
}

async function handleReview(env, body) {
  const wordId = String(body.wordId || '');
  const grade = Number(body.grade);
  if (!wordId) throw new HttpError('缺少 wordId');
  if (!Number.isInteger(grade) || grade < 0 || grade > 3) throw new HttpError('grade 应为 0-3');
  const row = await dbFirst(env, 'SELECT * FROM words WHERE id = ?', wordId);
  if (!row) throw new HttpError('找不到单词', 404);

  const w = rowToWord(row);
  const now = new Date();
  const srs = schedule(w.srs, grade, now);
  const stats = updateStats(w.stats, grade, Number(body.ms) || 0);
  const nowIso = now.toISOString();
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE words SET state = ?, due = ?, interval_days = ?, ease = ?, reps = ?, lapses = ?, last_review = ?, correct = ?, wrong = ?, streak = ?, best_streak = ?, avg_ms = ?, updated_at = ? WHERE id = ?`,
    ).bind(srs.state, srs.due, srs.interval_days, srs.ease, srs.reps, srs.lapses, srs.last_review, stats.correct, stats.wrong, stats.streak, stats.best_streak, stats.avg_ms, nowIso, wordId),
    env.DB.prepare(
      `INSERT INTO reviews (id, item_type, item_id, grade, correct, ms, scope, direction, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(newId('r'), 'word', wordId, grade, grade >= 1 ? 1 : 0, Number(body.ms) || 0, String(body.scope || ''), String(body.direction || ''), nowIso),
  ]);
  return { id: wordId, korean: w.korean, srs, stats };
}

async function handleSession(env, body) {
  const now = new Date();
  const secs = Math.max(0, Math.round(Number(body.seconds) || 0));
  const rec = {
    id: newId('s'),
    type: String(body.type || 'word_quiz'),
    scope: String(body.scope || ''),
    started_at: new Date(now.getTime() - secs * 1000).toISOString(),
    ended_at: now.toISOString(),
    duration_sec: secs,
    items: Number(body.items) || 0,
    correct: Number(body.correct) || 0,
  };
  await env.DB.prepare(
    `INSERT INTO sessions (id, type, scope, started_at, ended_at, duration_sec, items, correct) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(rec.id, rec.type, rec.scope, rec.started_at, rec.ended_at, rec.duration_sec, rec.items, rec.correct).run();
  return { session: rec };
}

async function handleEssayList(env) {
  const rows = await dbAll(
    env,
    `SELECT e.id, e.title, e.level, e.created_at, e.content,
            (SELECT COUNT(*) FROM essay_reviews r WHERE r.essay_id = e.id) AS review_count,
            (SELECT score FROM essay_reviews r WHERE r.essay_id = e.id ORDER BY r.at DESC LIMIT 1) AS last_score
     FROM essays e ORDER BY e.created_at DESC`,
  );
  return {
    items: rows.map((e) => ({
      id: e.id, title: e.title, level: e.level, created_at: e.created_at,
      chars: String(e.content || '').length, review_count: e.review_count, last_score: e.last_score,
    })),
  };
}

async function handleEssayAdd(env, body) {
  const content = String(body.content || '').trim();
  if (!content) throw new HttpError('作文内容不能为空');
  if (content.length > 8000) throw new HttpError('作文太长了（最多 8000 字）');
  const now = new Date().toISOString();
  const rec = {
    id: newId('e'), title: String(body.title || '').trim() || '未命名作文', content,
    level: String(body.level || env.LEVEL || '1급'), source: String(body.source || env.SOURCE || '성균 한국어 1'),
    created_at: now, updated_at: now,
  };
  await env.DB.prepare(
    `INSERT INTO essays (id, title, content, level, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).bind(rec.id, rec.title, rec.content, rec.level, rec.source, rec.created_at, rec.updated_at).run();
  return { essay: { ...rec, reviews: [] } };
}

async function handleEssayGet(env, id) {
  const e = await dbFirst(env, 'SELECT * FROM essays WHERE id = ?', id);
  if (!e) throw new HttpError('找不到作文', 404);
  const reviews = await dbAll(env, 'SELECT * FROM essay_reviews WHERE essay_id = ? ORDER BY at ASC', id);
  return { essay: { ...e, reviews: reviews.map(rowToEssayReview) } };
}

async function handleEssayReview(env, id) {
  const e = await dbFirst(env, 'SELECT * FROM essays WHERE id = ?', id);
  if (!e) throw new HttpError('找不到作文', 404);
  const model = env.MODEL_ESSAY || 'deepseek-chat';
  const data = await chatJSON(env, {
    system: ESSAY_SYSTEM,
    user: `作文题目：${e.title || '（无题目）'}\n学习者级别：${e.level || '1급'}\n作文原文：\n${e.content}`,
    temperature: 0.2,
    maxTokens: 2500,
    model,
  });
  const rev = normalizeEssayReview(data, model);
  const rec = {
    id: newId('er'), essay_id: id, at: new Date().toISOString(), model: rev.model,
    score: rev.score, summary: rev.summary, corrected: rev.corrected,
    errors: rev.errors, strengths: rev.strengths, focus_next: rev.focus_next,
  };
  await env.DB.prepare(
    `INSERT INTO essay_reviews (id, essay_id, at, model, score, summary, corrected, errors, strengths, focus_next) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(rec.id, rec.essay_id, rec.at, rec.model, rec.score, rec.summary, rec.corrected, JSON.stringify(rec.errors), JSON.stringify(rec.strengths), rec.focus_next).run();
  return { review: rowToEssayReview(rec) };
}

async function handleGrammarList(env) {
  const rows = await dbAll(env, 'SELECT * FROM grammars ORDER BY created_at DESC');
  return { items: rows.map(rowToGrammar) };
}

async function insertGrammar(env, fields) {
  const point = normalizeKo(fields.point || '');
  if (!point) throw new HttpError('语法点不能为空');
  const dup = await dbFirst(env, 'SELECT id FROM grammars WHERE point = ?', point);
  if (dup) throw new HttpError(`这个语法已在语法库中：${point}`, 409);
  const now = new Date();
  const srs = defaultSrs(now);
  const stats = defaultStats();
  const id = newId('g');
  const row = {
    id, point,
    meaning_zh: fields.meaning_zh || '', structure: fields.structure || '', examples: fields.examples || [], notes: fields.notes || '',
    level: fields.level || env.LEVEL || '1급', source: fields.source || env.SOURCE || '성균 한국어 1',
    tags: fields.tags || [], related_suggestions: fields.related_suggestions || [],
    state: srs.state, due: srs.due, interval_days: srs.interval_days, ease: srs.ease, reps: srs.reps, lapses: srs.lapses, last_review: srs.last_review,
    correct: stats.correct, wrong: stats.wrong, streak: stats.streak, best_streak: stats.best_streak, avg_ms: stats.avg_ms,
    created_at: now.toISOString(), updated_at: now.toISOString(),
  };
  await env.DB.prepare(
    `INSERT INTO grammars (id, point, meaning_zh, structure, examples, notes, level, source, tags, related_suggestions, state, due, interval_days, ease, reps, lapses, last_review, correct, wrong, streak, best_streak, avg_ms, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    row.id, row.point, row.meaning_zh, row.structure, JSON.stringify(row.examples), row.notes, row.level, row.source,
    JSON.stringify(row.tags), JSON.stringify(row.related_suggestions),
    row.state, row.due, row.interval_days, row.ease, row.reps, row.lapses, row.last_review,
    row.correct, row.wrong, row.streak, row.best_streak, row.avg_ms, row.created_at, row.updated_at,
  ).run();
  return rowToGrammar(row);
}

// 语法查询：输入语法点或一句话 → 找出语法点并解释（只查不存，由用户决定是否加入）
async function handleGrammarLookup(env, body) {
  const query = normalizeKo(body.query || '');
  if (!query) throw new HttpError('请输入语法点或一句话');
  const data = await chatJSON(env, {
    system: GRAMMAR_LOOKUP_SYSTEM,
    user: `学习者级别：${env.LEVEL || '1급'}\n输入：${query}`,
    temperature: 0.2,
    maxTokens: 2000,
    model: env.MODEL_GRAMMAR || 'deepseek-chat',
  });
  const info = normalizeGrammarLookupResult(data, query);
  const items = [];
  for (const it of info.items) {
    const row = await dbFirst(env, 'SELECT id FROM grammars WHERE point = ?', normalizeKo(it.point));
    items.push({ ...it, already_in_library: !!row });
  }
  return { ...info, items };
}

async function handleGrammarAdd(env, body) {
  const level = env.LEVEL || '1급';
  // 方式 1：保存“语法查询”的结果（用户已确认，不再调用 AI）
  if (body.item && typeof body.item === 'object') {
    const one = normalizeGrammarLookupResult({ found: true, kind: 'grammar', items: [body.item] }, body.item.point || '');
    if (!one.items.length) throw new HttpError('语法点不能为空');
    const fields = grammarLookupItemToFields(one.items[0], { level, source: '语法查询' });
    return { grammar: await insertGrammar(env, fields) };
  }
  // 方式 2（兼容旧接口）：直接给语法点，AI 整理后保存
  const point = normalizeKo(body.point || '');
  if (!point) throw new HttpError('请输入语法点或一句话');
  const dup = await dbFirst(env, 'SELECT id FROM grammars WHERE point = ?', point);
  if (dup) throw new HttpError('这个语法已在语法库中', 409);
  const data = await chatJSON(env, {
    system: GRAMMAR_SYSTEM,
    user: `学习者级别：${level}\n语法点：${point}`,
    temperature: 0.2,
    maxTokens: 1500,
    model: env.MODEL_GRAMMAR || 'deepseek-chat',
  });
  const g = normalizeGrammarResult(data, point);
  const fields = {
    point: g.point, meaning_zh: g.meaning_zh, structure: g.structure, examples: g.examples, notes: g.notes,
    level, source: env.SOURCE || '성균 한국어 1', tags: [], related_suggestions: g.related_suggestions,
  };
  return { grammar: await insertGrammar(env, fields) };
}

// 学习者按韩国时间（UTC+9）算日期
function kstDayKey(dateValue) {
  const d = new Date(new Date(dateValue).getTime() + 9 * 3600 * 1000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

async function handleStats(env) {
  const words = await loadWords(env);
  const now = new Date();
  const states = { new: 0, learning: 0, review: 0, relearning: 0 };
  let due = 0;
  for (const w of words) {
    const st = w.srs.state || 'new';
    states[st] = (states[st] || 0) + 1;
    if (!w.srs.due || new Date(w.srs.due) <= now) due += 1;
  }
  const grammarCount = (await dbFirst(env, 'SELECT COUNT(*) AS n FROM grammars')).n;
  const essayCount = (await dbFirst(env, 'SELECT COUNT(*) AS n FROM essays')).n;
  const reviews = await dbAll(env, 'SELECT item_type, item_id, correct, at FROM reviews');
  const sessions = await dbAll(env, 'SELECT started_at, duration_sec FROM sessions');
  const wordReviews = reviews.filter((r) => r.item_type === 'word');
  const correctCount = wordReviews.filter((r) => r.correct).length;
  const totalSec = sessions.reduce((a, s) => a + (Number(s.duration_sec) || 0), 0);

  const last7 = [];
  for (let i = 6; i >= 0; i--) {
    const dayKey = kstDayKey(new Date(now.getTime() - i * 86400000));
    const dayRev = wordReviews.filter((r) => kstDayKey(r.at) === dayKey);
    const daySec = sessions.filter((s) => s.started_at && kstDayKey(s.started_at) === dayKey).reduce((a, s) => a + (Number(s.duration_sec) || 0), 0);
    last7.push({ day: dayKey, sec: daySec, items: dayRev.length, correct: dayRev.filter((r) => r.correct).length });
  }

  // 今日概况（韩国时间）：复习测试中练过的不同单词数、答题次数、正确数、学习时长
  const todayKey = kstDayKey(now);
  const todayRev = wordReviews.filter((r) => kstDayKey(r.at) === todayKey);
  const today = {
    day: todayKey,
    distinct_words: new Set(todayRev.map((r) => r.item_id)).size,
    reviews: todayRev.length,
    correct: todayRev.filter((r) => r.correct).length,
    sec: sessions.filter((s) => s.started_at && kstDayKey(s.started_at) === todayKey).reduce((a, s) => a + (Number(s.duration_sec) || 0), 0),
  };

  const topWrong = words
    .filter((w) => (w.stats.wrong || 0) > 0)
    .sort((a, b) => b.stats.wrong - a.stats.wrong)
    .slice(0, 5)
    .map((w) => ({ korean: w.korean, meaning_zh: w.meaning_zh, wrong: w.stats.wrong, correct: w.stats.correct }));

  return {
    words: { total: words.length, states, due },
    grammars: grammarCount,
    essays: essayCount,
    reviews: {
      total: wordReviews.length,
      correct: correctCount,
      accuracy: wordReviews.length ? Math.round((correctCount / wordReviews.length) * 100) : null,
    },
    study: { total_sec: totalSec, sessions: sessions.length },
    today,
    last7,
    top_wrong: topWrong,
  };
}

// ---------- 路由 ----------

async function route(request, env, url) {
  const path = url.pathname;
  const method = request.method;

  if (path === '/api/health') return json({ ok: true });

  if (!path.startsWith('/api/')) {
    return env.ASSETS ? env.ASSETS.fetch(request) : new Response('Not found', { status: 404 });
  }

  if (!env.APP_PASSCODE) return json({ error: '服务端未配置登录口令 APP_PASSCODE' }, 500);
  if (!timingSafeEqual(request.headers.get('x-passcode'), env.APP_PASSCODE)) {
    return json({ error: '口令不正确' }, 401);
  }

  const body = (method === 'POST' || method === 'PUT') ? await readJson(request) : {};

  if (method === 'GET' && path === '/api/me') return json({ ok: true });

  if (method === 'POST' && path === '/api/lookup') return json(await handleLookup(env, body));

  if (method === 'GET' && path === '/api/words') {
    const scope = url.searchParams.get('scope') || 'all';
    const limit = Number(url.searchParams.get('limit') || 0);
    const words = await loadWords(env);
    let items;
    try {
      items = filterAndSort(words, scope, new Date());
    } catch (e) {
      throw new HttpError(e.message, 400);
    }
    if (limit > 0) items = items.slice(0, limit);
    return json({ total: words.length, count: items.length, items });
  }
  if (method === 'POST' && path === '/api/words') return json(await handleSaveWord(env, body));

  if (method === 'GET' && path === '/api/queue') return json(await handleQueue(env, url));
  if (method === 'GET' && path === '/api/quiz-state') return json(await handleQuizStateGet(env));
  if (method === 'PUT' && path === '/api/quiz-state') return json(await handleQuizStatePut(env, body));
  if (method === 'DELETE' && path === '/api/quiz-state') return json(await handleQuizStateDelete(env));
  if (method === 'POST' && path === '/api/review') return json(await handleReview(env, body));
  if (method === 'POST' && path === '/api/session') return json(await handleSession(env, body));

  if (method === 'GET' && path === '/api/essays') return json(await handleEssayList(env));
  if (method === 'POST' && path === '/api/essays') return json(await handleEssayAdd(env, body));
  let m = path.match(/^\/api\/essays\/([^/]+)$/);
  if (method === 'GET' && m) return json(await handleEssayGet(env, decodeURIComponent(m[1])));
  m = path.match(/^\/api\/essays\/([^/]+)\/review$/);
  if (method === 'POST' && m) return json(await handleEssayReview(env, decodeURIComponent(m[1])));

  if (method === 'GET' && path === '/api/grammars') return json(await handleGrammarList(env));
  if (method === 'POST' && path === '/api/grammars/lookup') return json(await handleGrammarLookup(env, body));
  if (method === 'POST' && path === '/api/grammars') return json(await handleGrammarAdd(env, body));

  if (method === 'GET' && path === '/api/stats') return json(await handleStats(env));

  if (method === 'POST' && path === '/api/chat') return json(await handleChat(env, body));

  throw new HttpError('接口不存在: ' + method + ' ' + path, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      return await route(request, env, url);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      return json({ error: '服务器错误：' + (e?.message || e) }, 500);
    }
  },
};
