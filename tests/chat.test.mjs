import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeChatResult } from '../scripts/lib/prompts-core.mjs';

test('normalizeChatResult：回答正文 + 候选单词/语法（过滤无效项、去空白、最多 4 个）', () => {
  const r = normalizeChatResult({
    reply: '  -고 싶다 表示愿望…  ',
    words: [
      { korean: ' 사과 ', meaning_zh: '苹果' },
      { meaning_zh: '没有 korean，应过滤' },
      { korean: '먹다', meaning_zh: '吃' },
      { korean: '가다' }, { korean: '오다' }, { korean: '보다' }, { korean: '자다' },
    ],
    grammars: [
      { point: '-고 싶다', meaning_zh: '想要…' },
      { meaning_zh: '没有 point，应过滤' },
      { point: '-(으)ㄹ 수 있다', meaning_zh: '能够' },
    ],
  });
  assert.equal(r.reply, '-고 싶다 表示愿望…');
  assert.equal(r.words.length, 4);
  assert.deepEqual(r.words[0], { korean: '사과', meaning_zh: '苹果' });
  assert.deepEqual(r.grammars, [
    { point: '-고 싶다', meaning_zh: '想要…' },
    { point: '-(으)ㄹ 수 있다', meaning_zh: '能够' },
  ]);
});

test('normalizeChatResult：缺字段时安全返回空数组', () => {
  const r = normalizeChatResult({ reply: '你好' });
  assert.equal(r.reply, '你好');
  assert.deepEqual(r.words, []);
  assert.deepEqual(r.grammars, []);
  const empty = normalizeChatResult(null);
  assert.equal(empty.reply, '');
});
