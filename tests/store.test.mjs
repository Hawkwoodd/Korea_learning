import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 用临时目录隔离测试数据，不碰真实词库
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-store-test-'));
process.env.KO_DATA_DIR = tmpDir;

const store = await import('../scripts/lib/store.mjs');
const { buildQuizQueue } = await import('../scripts/lib/srs.mjs');

test.after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('初始化会创建 5 个数据文件和 meta', () => {
  store.ensureData();
  for (const name of ['words', 'grammars', 'essays', 'reviews', 'sessions', 'meta']) {
    assert.ok(fs.existsSync(path.join(tmpDir, `${name}.json`)), name);
  }
});

test('添加单词、重复检测（含去空格与 NFC 归一化）', () => {
  const w = store.addWord({ korean: '먹다', pos: '동사', meaning_zh: '吃', examples: [{ ko: '밥을 먹다', zh: '吃饭' }] });
  assert.equal(w.korean, '먹다');
  assert.equal(w.srs.state, 'new');
  assert.equal(w.stats.correct, 0);
  assert.equal(w.stats.wrong, 0);
  assert.throws(() => store.addWord({ korean: ' 먹다 ' }), /已存在/);
  assert.throws(() => store.addWord({ korean: '먹다'.normalize('NFD') }), /已存在/);
  assert.equal(store.listWords().length, 1);
});

test('recordReview 更新 SRS、统计并写入复习日志', () => {
  const w = store.findWordByText('먹다');
  const now = new Date();

  const r1 = store.recordReview({ itemType: 'word', itemId: w.id, grade: 2, ms: 2000, scope: 'due', now });
  assert.equal(r1.item.srs.state, 'review');
  assert.equal(r1.item.srs.interval_days, 1);
  assert.equal(r1.item.stats.correct, 1);
  assert.equal(r1.review.correct, true);

  const r2 = store.recordReview({ itemType: 'word', itemId: w.id, grade: 0, ms: 5000, now });
  assert.equal(r2.item.srs.state, 'relearning');
  assert.equal(r2.item.srs.lapses, 1);
  assert.equal(r2.item.stats.wrong, 1);
  assert.equal(store.read('reviews').length, 2);

  // 现在它应该出现在 wrong 范围里
  assert.deepEqual(buildQuizQueue(store.listWords(), { scope: 'wrong', now }).map((x) => x.id), [w.id]);
  // 10 分钟的再次复习间隔：此刻未到期，5 分钟后未到期，11 分钟后到期
  assert.equal(buildQuizQueue(store.listWords(), { scope: 'due', now }).length, 0);
  const soon = new Date(now.getTime() + 5 * 60 * 1000);
  assert.equal(buildQuizQueue(store.listWords(), { scope: 'due', now: soon }).length, 0);
  const later = new Date(now.getTime() + 11 * 60 * 1000);
  assert.equal(buildQuizQueue(store.listWords(), { scope: 'due', now: later }).length, 1);
});

test('作文与语法的存取', () => {
  const e = store.addEssay({ title: '나의 하루', content: '저는 아침에 밥을 먹어요.' });
  assert.equal(store.getEssay(e.id).content, '저는 아침에 밥을 먹어요.');
  store.addEssayReview(e.id, { score: 90, summary: '좋아요', corrected: '...', errors: [] });
  assert.equal(store.getEssay(e.id).reviews.length, 1);

  const g = store.addGrammar({ point: '-고 싶다', meaning_zh: '想要' });
  assert.equal(store.listGrammars().length, 1);
  assert.equal(g.srs.state, 'new');
  assert.throws(() => store.addGrammar({ point: '-고 싶다' }), /已存在/);
});

test('学习时长记录', () => {
  const s = store.addSession({
    type: 'word_quiz', scope: 'due', started_at: new Date().toISOString(),
    ended_at: new Date().toISOString(), duration_sec: 125, items: 10, correct: 8,
  });
  store.updateSession(s.id, { duration_sec: 130 });
  const saved = store.read('sessions').find((x) => x.id === s.id);
  assert.equal(saved.duration_sec, 130);
  assert.equal(saved.correct, 8);
});
