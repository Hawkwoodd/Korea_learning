import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeGrammarLookupResult, grammarLookupItemToFields } from '../scripts/lib/prompts.mjs';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-grammar-lookup-test-'));
process.env.KO_DATA_DIR = tmpDir;
const store = await import('../scripts/lib/store.mjs');

test.after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('句子查询：归一化句子类型、翻译和多个语法点', () => {
  const info = normalizeGrammarLookupResult({
    found: true,
    kind: 'sentence',
    translation_zh: '我想吃饭。',
    notes: '句子结构：主语 + 宾语 + -고 싶다',
    items: [
      {
        point: ' -고 싶다 ',
        meaning_zh: '想要…',
        structure: '동사 + -고 싶다',
        explanation: '表示说话人的愿望',
        level: '1급',
        examples: [{ ko: '밥을 먹고 싶어요.', zh: '我想吃饭。' }],
        notes: '主语用 이/가',
        related_suggestions: [{ point: '-(으)ㄹ래요', reason: '口语意愿表达' }, { reason: '没有 point 的项应被过滤' }],
      },
      { point: 'N을/를', meaning_zh: '宾语助词', structure: '名词 + 을/를' },
      { meaning_zh: '没有 point 的项应被过滤' },
    ],
  }, '저는 밥을 먹고 싶어요');
  assert.equal(info.found, true);
  assert.equal(info.kind, 'sentence');
  assert.equal(info.translation_zh, '我想吃饭。');
  assert.equal(info.items.length, 2);
  assert.equal(info.items[0].point, '-고 싶다');
  assert.equal(info.items[0].explanation, '表示说话人的愿望');
  assert.equal(info.items[0].level, '1급');
  assert.equal(info.items[0].related_suggestions.length, 1);
  assert.equal(info.notes, '句子结构：主语 + 宾语 + -고 싶다');
});

test('语法点查询 kind 为 grammar；没有语法点时 found=false', () => {
  const g = normalizeGrammarLookupResult({ found: true, kind: 'grammar', items: [{ point: '-(으)ㄹ 수 있다', meaning_zh: '能够' }] }, '-ㄹ 수 있다');
  assert.equal(g.found, true);
  assert.equal(g.kind, 'grammar');
  assert.equal(g.items.length, 1);

  const none = normalizeGrammarLookupResult({ found: true, kind: 'sentence', notes: '只是普通单词', items: [] }, '안녕');
  assert.equal(none.found, false);

  const bad = normalizeGrammarLookupResult({ found: false, notes: '不是韩语' }, 'xyz');
  assert.equal(bad.found, false);
  assert.equal(bad.items.length, 0);
});

test('grammarLookupItemToFields：句中解释合并进 notes，映射到语法库字段', () => {
  const info = normalizeGrammarLookupResult({
    found: true,
    kind: 'sentence',
    translation_zh: '我想吃饭。',
    items: [{
      point: '-고 싶다', meaning_zh: '想要…', structure: '동사 + -고 싶다', explanation: '在句中表示愿望', level: '1급',
      notes: '容易和 -겠다 混淆', examples: [{ ko: '먹고 싶어요', zh: '想吃' }],
      related_suggestions: [{ point: '-(으)ㄹ래요', reason: '口语意愿表达' }],
    }],
  }, '밥을 먹고 싶어요');
  const fields = grammarLookupItemToFields(info.items[0], { level: '1급' });
  assert.equal(fields.point, '-고 싶다');
  assert.equal(fields.source, '语法查询');
  assert.equal(fields.level, '1급');
  assert.match(fields.notes, /句中使用：在句中表示愿望/);
  assert.match(fields.notes, /容易和 -겠다 混淆/);
  assert.deepEqual(fields.related_suggestions, [{ point: '-(으)ㄹ래요', reason: '口语意愿表达', status: 'pending' }]);
});

test('语法查询结果可存入语法库（重复检测 + SRS 初始状态）', () => {
  const info = normalizeGrammarLookupResult({ found: true, kind: 'grammar', items: [{ point: '-고 싶다', meaning_zh: '想要…' }] }, '-고 싶다');
  const rec = store.addGrammar(grammarLookupItemToFields(info.items[0], { level: '1급' }));
  assert.equal(rec.point, '-고 싶다');
  assert.equal(rec.srs.state, 'new');
  assert.equal(store.listGrammars().length, 1);
  assert.throws(() => store.addGrammar(grammarLookupItemToFields(info.items[0], { level: '1급' })), /已存在/);
});
