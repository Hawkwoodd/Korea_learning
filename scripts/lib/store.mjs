// 数据存取层：所有数据都是 data/*.json 文件（阶段 1 会平移到 Cloudflare D1 表）。
import fs from 'node:fs';
import { dataDir, dataFile } from './paths.mjs';
import { newId, normalizeKo } from './util.mjs';
import { defaultSrs, defaultStats, schedule, updateStats } from './srs.mjs';

const COLLECTIONS = ['words', 'grammars', 'essays', 'reviews', 'sessions'];

export function ensureData() {
  fs.mkdirSync(dataDir(), { recursive: true });
  for (const name of COLLECTIONS) {
    const file = dataFile(name);
    if (!fs.existsSync(file)) writeJson(file, []);
  }
  const meta = dataFile('meta');
  if (!fs.existsSync(meta)) writeJson(meta, { schema_version: 1, created_at: new Date().toISOString() });
}

function writeJson(file, data) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

export function read(name) {
  const file = dataFile(name);
  if (!fs.existsSync(file)) return name === 'meta' ? {} : [];
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function write(name, data) {
  ensureData();
  writeJson(dataFile(name), data);
}

// ---------- 通用条目（带 SRS 的 words / grammars） ----------

function addSrsItem(collection, prefix, fields) {
  ensureData();
  const items = read(collection);
  const now = new Date();
  const rec = {
    id: newId(prefix),
    ...fields,
    srs: fields.srs || defaultSrs(now),
    stats: fields.stats || defaultStats(),
    created_at: fields.created_at || now.toISOString(),
    updated_at: now.toISOString(),
  };
  items.push(rec);
  write(collection, items);
  return rec;
}

function updateSrsItem(collection, id, patch) {
  const items = read(collection);
  const i = items.findIndex((x) => x.id === id);
  if (i < 0) throw new Error(`找不到条目: ${id}`);
  items[i] = { ...items[i], ...patch, updated_at: new Date().toISOString() };
  write(collection, items);
  return items[i];
}

// ---------- 单词 ----------

export function listWords() {
  ensureData();
  return read('words');
}

export function findWordByText(korean) {
  const k = normalizeKo(korean);
  if (!k) return null;
  return listWords().find((w) => normalizeKo(w.korean) === k) || null;
}

export function getWord(id) {
  return listWords().find((w) => w.id === id) || null;
}

export function addWord({
  korean, pos = '', meaning_zh = '', meaning_en = '', pronunciation = '', hanja = '',
  examples = [], conjugation = '', notes = '', source = '', level = '', tags = [],
  related_suggestions = [], srs = null, stats = null,
}) {
  const norm = normalizeKo(korean);
  if (!norm) throw new Error('单词不能为空');
  if (findWordByText(norm)) {
    const err = new Error(`已存在: ${norm}`);
    err.code = 'DUPLICATE';
    throw err;
  }
  return addSrsItem('words', 'w', {
    korean: norm, pos, meaning_zh, meaning_en, pronunciation, hanja, examples, conjugation,
    notes, source, level, tags, related_suggestions, srs, stats,
  });
}

export function updateWord(id, patch) {
  return updateSrsItem('words', id, patch);
}

// ---------- 语法 ----------

export function listGrammars() {
  ensureData();
  return read('grammars');
}

export function getGrammar(id) {
  return listGrammars().find((g) => g.id === id) || null;
}

export function addGrammar({
  point, meaning_zh = '', structure = '', examples = [], notes = '', level = '', source = '',
  tags = [], related_suggestions = [], srs = null, stats = null,
}) {
  const norm = normalizeKo(point);
  if (!norm) throw new Error('语法点不能为空');
  if (listGrammars().some((g) => normalizeKo(g.point) === norm)) throw new Error(`已存在: ${norm}`);
  return addSrsItem('grammars', 'g', {
    point: norm, meaning_zh, structure, examples, notes, level, source, tags, related_suggestions, srs, stats,
  });
}

export function updateGrammar(id, patch) {
  return updateSrsItem('grammars', id, patch);
}

// ---------- 复习记录（单词和语法共用） ----------

const ITEM_COLLECTION = { word: 'words', grammar: 'grammars' };

export function recordReview({ itemType = 'word', itemId, grade, ms = 0, scope = '', direction = '', now = new Date() }) {
  ensureData();
  const collection = ITEM_COLLECTION[itemType];
  if (!collection) throw new Error(`未知 itemType: ${itemType}（应为 word 或 grammar）`);
  const items = read(collection);
  const i = items.findIndex((x) => x.id === itemId);
  if (i < 0) throw new Error(`找不到条目: ${itemId}`);

  const it = items[i];
  const g = Number(grade);
  const srs = schedule(it.srs, g, now);
  const stats = updateStats(it.stats, g, ms);
  items[i] = { ...it, srs, stats, updated_at: new Date(now).toISOString() };
  write(collection, items);

  const reviews = read('reviews');
  const log = {
    id: newId('r'), item_type: itemType, item_id: itemId, grade: g, correct: g >= 1,
    ms: Number(ms) || 0, scope, direction, at: new Date(now).toISOString(),
  };
  reviews.push(log);
  write('reviews', reviews);
  return { item: items[i], review: log };
}

// ---------- 作文 ----------

export function listEssays() {
  ensureData();
  return read('essays');
}

export function getEssay(id) {
  return listEssays().find((e) => e.id === id) || null;
}

export function addEssay({ title = '', content, level = '', source = '' }) {
  const text = String(content ?? '').trim();
  if (!text) throw new Error('作文内容不能为空');
  ensureData();
  const essays = read('essays');
  const now = new Date().toISOString();
  const rec = {
    id: newId('e'), title: title || '未命名作文', content: text, level, source,
    created_at: now, updated_at: now, reviews: [],
  };
  essays.push(rec);
  write('essays', essays);
  return rec;
}

export function addEssayReview(essayId, review) {
  const essays = read('essays');
  const i = essays.findIndex((e) => e.id === essayId);
  if (i < 0) throw new Error(`找不到作文: ${essayId}`);
  const rec = { id: newId('er'), at: new Date().toISOString(), ...review };
  essays[i].reviews.push(rec);
  essays[i].updated_at = new Date().toISOString();
  write('essays', essays);
  return rec;
}

// ---------- 学习时长 ----------

export function addSession({ type, scope = '', started_at, ended_at = null, duration_sec = 0, items = 0, correct = 0 }) {
  ensureData();
  const sessions = read('sessions');
  const rec = {
    id: newId('s'), type, scope, started_at, ended_at,
    duration_sec: Math.max(0, Math.round(Number(duration_sec) || 0)),
    items: Number(items) || 0, correct: Number(correct) || 0,
  };
  sessions.push(rec);
  write('sessions', sessions);
  return rec;
}

export function updateSession(id, patch) {
  const sessions = read('sessions');
  const i = sessions.findIndex((s) => s.id === id);
  if (i < 0) throw new Error(`找不到学习记录: ${id}`);
  sessions[i] = { ...sessions[i], ...patch };
  write('sessions', sessions);
  return sessions[i];
}
