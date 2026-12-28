import test from 'node:test';
import assert from 'node:assert/strict';
import {
  schedule, defaultSrs, updateStats, defaultStats, accuracy, buildQuizQueue, priority,
} from '../scripts/lib/srs.mjs';

const NOW = new Date('2026-12-28T10:00:00+09:00');
const DAY_MS = 24 * 60 * 60 * 1000;

function localMidnightPlus(date, days) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + days);
  return d.getTime();
}

test('新词评"记得"→ 1 天后复习', () => {
  const s = schedule(defaultSrs(NOW), 2, NOW);
  assert.equal(s.state, 'review');
  assert.equal(s.reps, 1);
  assert.equal(s.interval_days, 1);
  assert.equal(s.ease, 2.5);
  assert.equal(new Date(s.due).getTime(), localMidnightPlus(NOW, 1));
});

test('连续评"记得"：1 → 3 → 间隔 × ease', () => {
  let s = defaultSrs(NOW);
  s = schedule(s, 2, NOW);
  assert.equal(s.interval_days, 1);
  s = schedule(s, 2, NOW);
  assert.equal(s.interval_days, 3);
  s = schedule(s, 2, NOW);
  assert.equal(s.interval_days, Math.round(3 * 2.5)); // 8
});

test('评"忘了"：lapses+1、ease-0.2、10 分钟后再考', () => {
  let s = schedule(defaultSrs(NOW), 2, NOW); // 进入复习状态
  s = schedule(s, 0, NOW);
  assert.equal(s.state, 'relearning');
  assert.equal(s.lapses, 1);
  assert.equal(s.reps, 0);
  assert.equal(s.ease, 2.3);
  assert.equal(s.interval_days, 0);
  assert.equal(new Date(s.due).getTime(), NOW.getTime() + 10 * 60 * 1000);
});

test('ease 有上下限：最低 1.3，最高 2.8；间隔不超过 365 天', () => {
  let s = defaultSrs(NOW);
  for (let i = 0; i < 20; i++) s = schedule(s, 0, NOW);
  assert.equal(s.ease, 1.3);
  s = defaultSrs(NOW);
  for (let i = 0; i < 20; i++) s = schedule(s, 3, NOW);
  assert.equal(s.ease, 2.8);
  assert.ok(s.interval_days <= 365);
  assert.ok(!Number.isNaN(new Date(s.due).getTime()));
});

test('评"简单"新词 → 2 天后复习', () => {
  const s = schedule(defaultSrs(NOW), 3, NOW);
  assert.equal(s.interval_days, 2);
  assert.equal(s.ease, 2.65);
});

test('评"模糊"新词 → 1 天后复习，ease 降 0.15', () => {
  const s = schedule(defaultSrs(NOW), 1, NOW);
  assert.equal(s.interval_days, 1);
  assert.equal(s.ease, 2.35);
});

test('非法 grade 会抛错', () => {
  assert.throws(() => schedule(defaultSrs(NOW), 9, NOW), /无效的评分/);
});

test('updateStats 统计正确率、连胜和平均耗时', () => {
  let st = defaultStats();
  st = updateStats(st, 2, 4000);
  st = updateStats(st, 3, 2000);
  assert.equal(st.correct, 2);
  assert.equal(st.wrong, 0);
  assert.equal(st.streak, 2);
  assert.equal(st.best_streak, 2);
  assert.equal(st.avg_ms, 3000);
  st = updateStats(st, 0, 6000);
  assert.equal(st.wrong, 1);
  assert.equal(st.streak, 0);
  assert.equal(st.best_streak, 2);
  assert.equal(accuracy(st), 2 / 3);
});

function mkWord(id, { wrong = 0, correct = 0, due = NOW, lapses = 0, ease = 2.5 } = {}) {
  return {
    id,
    korean: id,
    meaning_zh: id,
    srs: { state: 'review', due: new Date(due).toISOString(), interval_days: 1, ease, reps: 1, lapses },
    stats: { correct, wrong, streak: 0, best_streak: 0, avg_ms: 0 },
  };
}

test('测试范围 wrong：只含错过的词，按错误次数降序', () => {
  const items = [
    mkWord('a', { correct: 5, wrong: 0 }),
    mkWord('b', { correct: 2, wrong: 1 }),
    mkWord('c', { correct: 1, wrong: 4 }),
  ];
  const q = buildQuizQueue(items, { scope: 'wrong', limit: 10, now: NOW });
  assert.deepEqual(q.map((x) => x.id), ['c', 'b']);
});

test('测试范围 due：只含到期的词，过期的排最前', () => {
  const past = new Date(NOW.getTime() - 3 * DAY_MS);
  const future = new Date(NOW.getTime() + 3 * DAY_MS);
  const items = [
    mkWord('later', { due: future }),
    mkWord('overdue', { due: past, correct: 1 }),
    mkWord('today', { due: NOW }),
  ];
  const q = buildQuizQueue(items, { scope: 'due', limit: 10, now: NOW });
  assert.equal(q[0].id, 'overdue');
  assert.ok(q.some((x) => x.id === 'today'));
  assert.ok(!q.some((x) => x.id === 'later'));
});

test('limit 限制题量；new 只含从未测过的词', () => {
  const items = [
    mkWord('new1', { correct: 0, wrong: 0 }),
    mkWord('new2', { correct: 0, wrong: 0 }),
    mkWord('old', { correct: 3, wrong: 0 }),
  ];
  assert.equal(buildQuizQueue(items, { scope: 'new', limit: 10, now: NOW }).length, 2);
  assert.equal(buildQuizQueue(items, { scope: 'all', limit: 2, now: NOW }).length, 2);
});

test('priority：错得多、忘得多的词得分更高', () => {
  const bad = mkWord('bad', { correct: 1, wrong: 3, lapses: 2 });
  const good = mkWord('good', { correct: 10, wrong: 0 });
  assert.ok(priority(bad, NOW) > priority(good, NOW));
});
