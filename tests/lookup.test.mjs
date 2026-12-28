import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeLookupResult, lookupToWordFields } from '../scripts/lib/prompts.mjs';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-lookup-test-'));
process.env.KO_DATA_DIR = tmpDir;
const store = await import('../scripts/lib/store.mjs');

test.after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('normalizeLookupResult：网络用语结果归一化', () => {
  const info = normalizeLookupResult({
    found: true,
    korean: '인정',
    is_slang: true,
    register: '网络聊天/聊天缩写',
    standard_form: '인정',
    pos: '명사 名词',
    meaning_zh: '认可；我同意',
    examples: [{ ko: 'ㅇㅈ!', zh: '认可！' }],
    related_suggestions: [{ word: 'ㅇㅈ', reason: '常见缩写' }, { reason: '没有 word 字段，应被过滤' }],
  }, 'ㅇㅈ');
  assert.equal(info.input, 'ㅇㅈ');
  assert.equal(info.found, true);
  assert.equal(info.korean, '인정');
  assert.equal(info.is_slang, true);
  assert.equal(info.standard_form, '인정');
  assert.equal(info.related_suggestions.length, 1);
});

test('normalizeLookupResult：无法识别时 found=false 且有默认值', () => {
  const info = normalizeLookupResult({ found: false, korean: '', notes: '不是韩语' }, 'xyz');
  assert.equal(info.found, false);
  assert.equal(info.korean, 'xyz');
  assert.deepEqual(info.examples, []);
  assert.deepEqual(info.related_suggestions, []);
});

test('lookupToWordFields：网络用语映射到已有 words 字段', () => {
  const info = normalizeLookupResult({
    found: true,
    korean: '인정',
    is_slang: true,
    register: '网络聊天/聊天缩写',
    standard_form: '인정',
    pos: '명사 名词',
    meaning_zh: '认可',
    notes: '聊天常用缩写，正式写作避免使用',
    related_suggestions: [{ word: 'ㄹㅇ', reason: '同类缩写' }],
  }, 'ㅇㅈ');
  const fields = lookupToWordFields(info, { level: '1급', source: '查词' });
  assert.equal(fields.korean, '인정');
  assert.equal(fields.level, '课外'); // 网络用语不标为教材级别词汇
  assert.ok(fields.tags.includes('网络用语'));
  assert.ok(fields.tags.includes('网络聊天'));
  assert.ok(fields.tags.includes('聊天缩写'));
  assert.match(fields.notes, /语体\/场合/);
  assert.match(fields.notes, /正式写作避免/);
  assert.equal(fields.source, '查词');
  assert.deepEqual(fields.related_suggestions, [{ word: 'ㄹㅇ', reason: '同类缩写', status: 'pending' }]);
});

test('lookupToWordFields：标准词标为 1급，写法与标准表达相同时不重复写备注', () => {
  const info = normalizeLookupResult({
    found: true,
    korean: '먹다',
    is_slang: false,
    register: '标准语',
    standard_form: '먹다',
    pos: '동사 动词',
    meaning_zh: '吃',
    notes: '常见搭配：밥을 먹다',
  }, '먹어요');
  const fields = lookupToWordFields(info);
  assert.equal(fields.level, '1급');
  assert.deepEqual(fields.tags, ['标准语']);
  assert.doesNotMatch(fields.notes, /标准表达/);
  assert.match(fields.notes, /밥을 먹다/);
});

test('查词结果可以保存进词库并走正常的 SRS 流程', () => {
  const info = normalizeLookupResult({
    found: true,
    korean: 'ㅋㅋㅋ',
    is_slang: true,
    register: '网络聊天',
    pos: '감탄사 感叹词',
    meaning_zh: '哈哈哈（笑声）',
    notes: '聊天中表示笑，数量越多表示越好笑',
    examples: [{ ko: 'ㅋㅋㅋ 진짜?', zh: '哈哈哈真的吗？' }],
  }, 'ㅋㅋㅋ');
  const rec = store.addWord(lookupToWordFields(info));
  assert.equal(rec.korean, 'ㅋㅋㅋ');
  assert.equal(rec.srs.state, 'new');
  assert.equal(rec.stats.wrong, 0);
  assert.equal(store.findWordByText('ㅋㅋㅋ').id, rec.id);
  assert.throws(() => store.addWord(lookupToWordFields(info)), /已存在/);
  const { item } = store.recordReview({ itemType: 'word', itemId: rec.id, grade: 2, ms: 1200 });
  assert.equal(item.stats.correct, 1);
});
