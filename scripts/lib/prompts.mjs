// AI 任务入口（本地 CLI 用）：调用 DeepSeek 并做结果归一化。
// prompt 文本和归一化逻辑在 prompts-core.mjs（与 Cloudflare Worker 共用）。
import { chatJSON } from './ai.mjs';
import {
  WORD_SYSTEM, LOOKUP_SYSTEM, ESSAY_SYSTEM, GRAMMAR_SYSTEM, GRAMMAR_LOOKUP_SYSTEM,
  normalizeWordResult, normalizeLookupResult, normalizeEssayReview, normalizeGrammarResult,
  normalizeGrammarLookupResult, normalizeGrammarLookupItem, grammarLookupItemToFields,
  lookupToWordFields, parseJsonLoose,
} from './prompts-core.mjs';

export {
  normalizeWordResult, normalizeLookupResult, normalizeEssayReview, normalizeGrammarResult,
  normalizeGrammarLookupResult, normalizeGrammarLookupItem, grammarLookupItemToFields,
  lookupToWordFields, parseJsonLoose,
};

export async function aiEnrichWord(word, { level = '1급', source = '성균 한국어 1', model = 'deepseek-chat' } = {}) {
  const data = await chatJSON({
    model,
    system: WORD_SYSTEM,
    user: `学习者级别：${level}\n教材：${source}\n单词：${word}`,
    temperature: 0.3,
    maxTokens: 1500,
  });
  return normalizeWordResult(data, word);
}

export async function aiLookupWord(word, { level = '1급', model = 'deepseek-chat' } = {}) {
  const data = await chatJSON({
    model,
    system: LOOKUP_SYSTEM,
    user: `学习者级别：${level}\n要查的词：${word}`,
    temperature: 0.3,
    maxTokens: 1500,
  });
  return normalizeLookupResult(data, word);
}

export async function aiReviewEssay({ title = '', content, level = '1급', model = 'deepseek-chat' }) {
  const data = await chatJSON({
    model,
    system: ESSAY_SYSTEM,
    user: `作文题目：${title || '（无题目）'}\n学习者级别：${level}\n作文原文：\n${content}`,
    temperature: 0.2,
    maxTokens: 2500,
  });
  return normalizeEssayReview(data, model);
}

export async function aiEnrichGrammar(point, { level = '1급', model = 'deepseek-chat' } = {}) {
  const data = await chatJSON({
    model,
    system: GRAMMAR_SYSTEM,
    user: `学习者级别：${level}\n语法点：${point}`,
    temperature: 0.2,
    maxTokens: 1500,
  });
  return normalizeGrammarResult(data, point);
}

export async function aiLookupGrammar(query, { level = '1급', model = 'deepseek-chat' } = {}) {
  const data = await chatJSON({
    model,
    system: GRAMMAR_LOOKUP_SYSTEM,
    user: `学习者级别：${level}\n输入：${query}`,
    temperature: 0.2,
    maxTokens: 2000,
  });
  return normalizeGrammarLookupResult(data, query);
}
