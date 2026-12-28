// 校验 migrations/0001_init.sql 与本地 data/*.json 的记录字段保持同步
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ROOT } from '../scripts/lib/paths.mjs';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-schema-test-'));
process.env.KO_DATA_DIR = tmpDir;
const store = await import('../scripts/lib/store.mjs');

const db = new DatabaseSync(':memory:');
db.exec(fs.readFileSync(path.join(ROOT, 'migrations', '0001_init.sql'), 'utf8'));

test.after(() => {
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function columns(table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
}

// 把本地 JSON 条目拍平成 D1 行：srs/stats 子对象展开到顶层，数组字段转 JSON 文本
function flattenItem(item) {
  const { srs, stats, ...rest } = item;
  const row = { ...rest, ...(srs || {}), ...(stats || {}) };
  for (const [k, v] of Object.entries(row)) {
    if (Array.isArray(v) || (v && typeof v === 'object')) row[k] = JSON.stringify(v);
  }
  return row;
}

function insertRow(table, row) {
  const cols = Object.keys(row);
  const sql = `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`;
  db.prepare(sql).run(...cols.map((c) => row[c]));
}

test('迁移脚本创建 7 张表并写入 meta', () => {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
  assert.deepEqual(tables, ['essay_reviews', 'essays', 'grammars', 'meta', 'reviews', 'sessions', 'words']);
  const v = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get();
  assert.equal(v.value, '1');
});

test('words / grammars 的字段（含 srs、stats）都有对应的 D1 列，且能插入', () => {
  const w = store.addWord({
    korean: '먹다', pos: '동사', meaning_zh: '吃', examples: [{ ko: '밥을 먹다', zh: '吃饭' }],
    tags: ['1급'], related_suggestions: [{ word: '드시다', reason: '敬语', status: 'pending' }],
  });
  const wordRow = flattenItem(w);
  assert.deepEqual(Object.keys(wordRow).sort(), columns('words').sort());
  insertRow('words', wordRow);

  const g = store.addGrammar({
    point: '-고 싶다', meaning_zh: '想', structure: '동사 + -고 싶다',
    examples: [{ ko: '밥을 먹고 싶어요.', zh: '想吃饭。' }],
  });
  const grammarRow = flattenItem(g);
  assert.deepEqual(Object.keys(grammarRow).sort(), columns('grammars').sort());
  insertRow('grammars', grammarRow);
});

test('reviews / sessions 记录能插入', () => {
  const w = store.findWordByText('먹다');
  const { review } = store.recordReview({ itemType: 'word', itemId: w.id, grade: 2, ms: 1500, scope: 'due', direction: 'ko->zh' });
  const reviewRow = { ...review, correct: review.correct ? 1 : 0 };
  assert.deepEqual(Object.keys(reviewRow).sort(), columns('reviews').sort());
  insertRow('reviews', reviewRow);

  const s = store.addSession({ type: 'quiz', scope: 'due', started_at: new Date().toISOString(), ended_at: new Date().toISOString(), duration_sec: 60, items: 1, correct: 1 });
  assert.deepEqual(Object.keys(s).sort(), columns('sessions').sort());
  insertRow('sessions', s);
});

test('essays.reviews 拆到 essay_reviews 表，字段一致', () => {
  const e = store.addEssay({ title: '自我介绍', content: '저는 학생이에요.' });
  const rev = store.addEssayReview(e.id, {
    model: 'deepseek-chat', score: 90, summary: '不错', corrected: '저는 학생이에요.',
    errors: [], strengths: ['助词正确'], focus_next: '多练习',
  });
  const essayRow = { ...e };
  delete essayRow.reviews;
  assert.deepEqual(Object.keys(essayRow).sort(), columns('essays').sort());
  insertRow('essays', essayRow);

  const reviewRow = { ...rev, essay_id: e.id };
  for (const k of ['errors', 'strengths']) reviewRow[k] = JSON.stringify(reviewRow[k]);
  assert.deepEqual(Object.keys(reviewRow).sort(), columns('essay_reviews').sort());
  insertRow('essay_reviews', reviewRow);
});
