// 纯 JS 的 AI prompt 与结果归一化（不依赖 Node API）：本地 CLI 与 Cloudflare Worker 共用。
import { normalizeKo } from './util.mjs';

export const str = (v) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v));
export const toExamples = (arr) => (Array.isArray(arr) ? arr.filter((e) => e && (e.ko || e.zh)).map((e) => ({ ko: str(e.ko), zh: str(e.zh) })) : []);

// 模型有时会把 JSON 包在 ```json 代码块里或加前后说明文字，这里做宽松解析
export function parseJsonLoose(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('模型输出为空');
  let t = text.trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1].trim();
  try {
    return JSON.parse(t);
  } catch { /* 继续尝试截取 {...} */ }
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(t.slice(start, end + 1));
    } catch { /* 落到下面抛错 */ }
  }
  throw new Error(`模型输出不是合法 JSON：${t.slice(0, 200)}`);
}

// ---------- 1. 单词补全 ----------

export const WORD_SYSTEM = `你是一名面向中文母语者的韩语老师，熟悉韩国语学堂初级阶段的教学范围。
用户会给你一个韩语单词（可能是变形后的形式）。请给出它的词典形和适合初学者的学习信息。
只输出一个 json 对象，不要输出 markdown 代码块或任何多余文字，字段如下：
{
  "korean": "词典形（动词/形容词以 -다 结尾）",
  "input_was_conjugated": false,
  "pos": "词性（如 명사 名词 / 동사 动词 / 형용사 形容词 / 부사 副词 / 조사 助词）",
  "meaning_zh": "简洁的中文释义",
  "meaning_en": "英文释义",
  "pronunciation": "发音提示或罗马音，可留空",
  "hanja": "汉字词来源（如 학생 → 学生），没有则留空",
  "conjugation": "不规则活用提示（如 먹다 → 먹어요），无则留空",
  "examples": [{"ko": "例句", "zh": "中文翻译"}],
  "notes": "记忆提示 / 常见搭配 / 易错点（中文，1-2 句）",
  "related_suggestions": [{"word": "相关词（词典形）", "reason": "中文原因：近义/反义/敬语/同场景"}]
}
要求：examples 给 2 个日常常用、难度接近 1급 的句子；related_suggestions 给 0-3 个日常高频且适合 1급 学习者的相关词（近义、反义、敬语、同场景常用词）；不确定的信息不要编造，留空即可。`;

export function normalizeWordResult(d, input) {
  const src = d && typeof d === 'object' ? d : {};
  return {
    input: str(input),
    korean: str(src.korean) || str(src.word) || str(input),
    input_was_conjugated: !!src.input_was_conjugated,
    pos: str(src.pos),
    meaning_zh: str(src.meaning_zh),
    meaning_en: str(src.meaning_en),
    pronunciation: str(src.pronunciation),
    hanja: str(src.hanja),
    conjugation: str(src.conjugation),
    notes: str(src.notes),
    examples: toExamples(src.examples),
    related_suggestions: Array.isArray(src.related_suggestions)
      ? src.related_suggestions.filter((r) => r && r.word).map((r) => ({ word: str(r.word), reason: str(r.reason), status: 'pending' }))
      : [],
  };
}

// ---------- 1b. 查词（标准词 + 网络用语/缩写/新造语都能查，查完由用户决定是否入库） ----------

export const LOOKUP_SYSTEM = `你是一名面向中文母语者的韩语老师，既熟悉韩国语学堂初级教学，也熟悉韩国人日常聊天中的网络用语、缩写、新造语（신조어）、外来语和聊天表达（如 ㅋㅋㅋ、ㅎㅎ、ㅇㅈ、ㄱㄱ 这类初声缩写）。
用户会输入一个韩语词形，可能是标准单词、动词/形容词的变形、网络用语、聊天缩写、新造语或外来语。请判断它是什么并解释清楚。
只输出一个 json 对象，不要输出 markdown 代码块或任何多余文字，字段如下：
{
  "found": true,
  "korean": "标准写法：标准词给词典形；网络用语/缩写给常用写法；变形给原形",
  "is_slang": false,
  "register": "语体与使用场合，如 标准语 / 口语 / 网络聊天 / 聊天缩写 / 新造语 / 外来语 / 敬语 等（中文，可多个，用 / 分隔）",
  "standard_form": "若是缩写、变形或网络用语，给出对应的标准表达或原形；否则留空",
  "pos": "词性（如 명사 名词 / 동사 动词 / 감탄사 感叹词 / 缩写 等）",
  "meaning_zh": "中文释义（网络用语要给出实际意思和用法；有多个常用意思时都写出来）",
  "meaning_en": "英文释义",
  "pronunciation": "发音提示或罗马音，可留空",
  "hanja": "汉字词来源（如 학생 → 学生），没有则留空",
  "conjugation": "不规则活用提示，没有则留空",
  "examples": [{"ko": "例句", "zh": "中文翻译"}],
  "notes": "用法说明（中文 1-3 句）：词源/由来、使用场合、语体注意（例如只用于聊天、不要用于正式写作或考试）、与标准语的区别、易错点等",
  "related_suggestions": [{"word": "相关词（词典形或常用写法）", "reason": "中文原因：近义/反义/敬语/同场景/同类型网络用语"}]
}
要求：
- examples 给 2 个自然常用的句子；网络用语/聊天缩写的例句写成聊天对话风格，并在 zh 中体现语气。
- 如果判断是网络用语/聊天缩写/新造语：is_slang 设为 true，在 standard_form 写出对应的标准语或原形，在 notes 说明词源（例如是哪个词的缩写）和使用场合，并提醒正式写作/考试中是否可用。
- 如果是标准词：is_slang 设为 false，notes 写常见搭配或易错点。
- related_suggestions 给 0-3 个日常高频的相关表达。
- 实在无法识别（不是韩语、或拼写完全不对）时：found 设为 false，在 notes 里说明原因，并尽量猜一下用户可能想查的词写进 korean（猜不到就保留输入）。
- 不确定的信息不要编造，留空即可。`;

export function normalizeLookupResult(d, input) {
  const src = d && typeof d === 'object' ? d : {};
  const found = src.found !== false;
  return {
    input: str(input),
    found,
    korean: str(src.korean) || str(input),
    is_slang: !!src.is_slang,
    register: str(src.register),
    standard_form: str(src.standard_form),
    pos: str(src.pos),
    meaning_zh: str(src.meaning_zh),
    meaning_en: str(src.meaning_en),
    pronunciation: str(src.pronunciation),
    hanja: str(src.hanja),
    conjugation: str(src.conjugation),
    notes: str(src.notes),
    examples: toExamples(src.examples),
    related_suggestions: Array.isArray(src.related_suggestions)
      ? src.related_suggestions.filter((r) => r && r.word).map((r) => ({ word: str(r.word), reason: str(r.reason), status: 'pending' }))
      : [],
  };
}

// 把查词结果映射成词库 words 记录（只使用已有的 words 字段，不新增 D1 列）
export function lookupToWordFields(info, { level = '1급', source = '查词' } = {}) {
  const tags = [];
  if (info.is_slang) tags.push('网络用语');
  else tags.push('标准语');
  for (const t of String(info.register || '').split(/[/,，、;；]+/).map((x) => x.trim()).filter(Boolean)) {
    if (!tags.includes(t)) tags.push(t);
  }
  const noteParts = [];
  if (info.standard_form && normalizeKo(info.standard_form) !== normalizeKo(info.korean)) {
    noteParts.push(`标准表达：${info.standard_form}`);
  }
  if (info.register) noteParts.push(`语体/场合：${info.register}`);
  if (info.notes) noteParts.push(info.notes);
  return {
    korean: info.korean,
    pos: info.pos || '',
    meaning_zh: info.meaning_zh || '',
    meaning_en: info.meaning_en || '',
    pronunciation: info.pronunciation || '',
    hanja: info.hanja || '',
    examples: info.examples || [],
    conjugation: info.conjugation || '',
    notes: noteParts.join('；'),
    source,
    level: info.is_slang ? '课外' : level,
    tags,
    related_suggestions: (info.related_suggestions || []).filter((s) => s && s.word).map((s) => ({ word: s.word, reason: s.reason || '', status: 'pending' })),
  };
}

// ---------- 2. 作文批改 ----------

export const ESSAY_SYSTEM = `你是一名韩语写作老师，学生是初级水平的韩语学习者（母语中文）。
请批改用户提供的韩语作文：
1. 逐句找出错误（拼写、助词、词尾/时态、语序、词汇搭配、敬语等），没问题的句子不要改；
2. 给出修改后的完整作文；
3. 用中文向初学者解释原因，简洁清楚；
4. 给出 0-100 分。
只输出一个 json 对象，不要输出 markdown 代码块或任何多余文字，字段如下：
{
  "score": 0,
  "summary": "中文总评（2-3 句）",
  "corrected": "修改后的完整韩文",
  "errors": [{"original": "原句或片段", "corrected": "修改后", "type": "错误类型（中文）", "explanation": "中文解释"}],
  "strengths": ["做得好的地方（中文，1-3 条）"],
  "focus_next": "下次写作重点（中文一句话）"
}
如果作文没有错误，errors 返回空数组。不要虚构不存在的错误。`;

export function normalizeEssayReview(d, model = 'deepseek-chat') {
  const src = d && typeof d === 'object' ? d : {};
  const scoreNum = Number(src.score);
  return {
    model,
    score: Number.isFinite(scoreNum) ? Math.round(scoreNum) : null,
    summary: str(src.summary),
    corrected: str(src.corrected),
    errors: Array.isArray(src.errors)
      ? src.errors.filter(Boolean).map((e) => ({ original: str(e.original), corrected: str(e.corrected), type: str(e.type), explanation: str(e.explanation) }))
      : [],
    strengths: Array.isArray(src.strengths) ? src.strengths.map(str).filter(Boolean) : [],
    focus_next: str(src.focus_next),
  };
}

// ---------- 3. 语法卡片 ----------

export const GRAMMAR_SYSTEM = `你是一名面向中文母语者的韩语老师，熟悉韩国语学堂初级阶段的教学范围。
用户会给你一个韩语语法点。请整理成适合初学者的语法卡片。
只输出一个 json 对象，不要输出 markdown 代码块或任何多余文字，字段如下：
{
  "point": "语法点的标准写法",
  "meaning_zh": "中文意思",
  "structure": "接续方式（如 동사/형용사 + -고 싶다）",
  "examples": [{"ko": "例句", "zh": "中文翻译"}],
  "notes": "使用注意 / 易混点（中文）",
  "related_suggestions": [{"point": "相关语法点", "reason": "中文原因"}]
}
要求：examples 给 2 个日常常用、难度接近 1급 的句子；related_suggestions 给 0-3 个“韩国人日常口语中高频、难度不超过当前级别 +1”的相关语法（近义表达、常搭配句型等），不要推荐生僻或书面语法；不确定的信息不要编造。`;

export function normalizeGrammarResult(d, point) {
  const src = d && typeof d === 'object' ? d : {};
  return {
    point: str(src.point) || str(point),
    meaning_zh: str(src.meaning_zh),
    structure: str(src.structure),
    examples: toExamples(src.examples),
    notes: str(src.notes),
    related_suggestions: Array.isArray(src.related_suggestions)
      ? src.related_suggestions.filter((r) => r && r.point).map((r) => ({ point: str(r.point), reason: str(r.reason), status: 'pending' }))
      : [],
  };
}

// ---------- 3b. 语法查询（输入语法点或一句话 → 找出语法点并解释，由用户决定是否入库） ----------

export const GRAMMAR_LOOKUP_SYSTEM = `你是一名面向中文母语者的韩语老师，熟悉韩国语学堂初级阶段的教学范围。
用户会输入一个韩语语法点（如 -고 싶다）或者一句韩语句子（如 저는 밥을 먹고 싶어요）。请判断输入类型，找出其中的语法点并整理成适合初学者的语法卡片。
只输出一个 json 对象，不要输出 markdown 代码块或任何多余文字，字段如下：
{
  "found": true,
  "kind": "grammar 或 sentence",
  "translation_zh": "如果输入是一句话，给出整句中文翻译；如果是语法点则留空",
  "notes": "整体说明（中文，可选）：句子结构说明；或认不出时的原因",
  "items": [
    {
      "point": "语法点的标准写法（带接续符号，如 -고 싶다 / -(으)ㄹ 수 있다 / N + 이에요/예요）",
      "meaning_zh": "中文意思",
      "structure": "接续方式（如 동사/형용사 + -고 싶다）",
      "explanation": "如果输入是句子：解释这个语法点在这句话里怎么用、表示什么（中文）；如果是语法点则留空",
      "level": "难度（如 1급 / 2급 / 초급 / 중급）",
      "examples": [{"ko": "例句", "zh": "中文翻译"}],
      "notes": "使用注意 / 易混点（中文）",
      "related_suggestions": [{"point": "相关语法点", "reason": "中文原因"}]
    }
  ]
}
要求：
- 如果输入是语法点：items 放 1 个（该语法点本身），kind 设为 "grammar"。
- 如果输入是句子：找出句中 1-3 个最主要、对理解句子最关键的语法点/句型（最关键的放第一个），kind 设为 "sentence"；如果句子只是简单词加基本助词，可以放最核心的基础句型（如 N은/는 N이에요/예요）；如果没有任何值得学的语法点，items 返回空数组并在 notes 说明。
- examples 每个语法点给 2 个日常常用、难度接近 1급 的句子。
- related_suggestions 给 0-3 个日常口语高频、难度不超过当前级别 +1 的相关语法；不要推荐生僻或书面语法。
- 实在无法识别（不是韩语或拼写完全不对）时：found 设为 false，items 返回空数组，在 notes 说明原因。
- 不确定的信息不要编造，留空即可。`;

export function normalizeGrammarLookupItem(x) {
  const src = x && typeof x === 'object' ? x : {};
  const g = normalizeGrammarResult(src, src.point);
  return {
    point: g.point,
    meaning_zh: g.meaning_zh,
    structure: g.structure,
    explanation: str(src.explanation),
    level: str(src.level),
    examples: g.examples,
    notes: g.notes,
    related_suggestions: g.related_suggestions,
  };
}

export function normalizeGrammarLookupResult(d, input) {
  const src = d && typeof d === 'object' ? d : {};
  const items = Array.isArray(src.items)
    ? src.items.filter((x) => x && typeof x === 'object' && str(x.point)).map(normalizeGrammarLookupItem)
    : [];
  const kind = src.kind === 'grammar' || src.kind === 'sentence' ? src.kind : (items.length > 1 ? 'sentence' : 'grammar');
  return {
    input: str(input),
    found: src.found !== false && items.length > 0,
    kind,
    translation_zh: str(src.translation_zh),
    notes: str(src.notes),
    items,
  };
}

// ---------- 4. AI 聊天问答 ----------

export const CHAT_SYSTEM = `你是一名友好的韩语学习助手，正在帮助一名初级水平的韩语学习者（母语中文）。
用中文回答（除非用户要求用韩语）。解释要简洁、条理清楚、适合初学者。
- 韩语例句要附中文翻译；必要时标出罗马音或发音提示。
- 用户问某个词、句子或语法时：先直接回答，再给 1-2 个简短例句和常见易错点。
- 用户问生活/文化问题或闲聊时也自然回答，并可顺带教一两句实用的韩语表达。
- 不确定的内容如实说明，不要编造。
只输出一个 json 对象，不要输出 markdown 代码块或任何多余文字，字段如下：
{
  "reply": "回答正文（纯文本，可用换行、序号、· 等符号；不要用 markdown 语法如 **加粗**、# 标题、表格、代码块）",
  "words": [{"korean": "回答中重点讲解、值得加入单词库的韩语单词（词典形）", "meaning_zh": "中文简释"}],
  "grammars": [{"point": "回答中重点讲解、值得加入语法库的语法点（标准写法）", "meaning_zh": "中文简释"}]
}
要求：
- words / grammars 只列出回答中重点讲解的词或语法（用户问词汇就给相关 words，问语法/句子就给相关 grammars），最多各 3 个；没有就给空数组 []；顺带提到的普通词不要列。
- reply 里不要出现 markdown 加粗标记 **。`;

export function normalizeChatResult(d) {
  const src = d && typeof d === 'object' ? d : {};
  const reply = str(src.reply) || str(src.answer) || str(src.content);
  const words = Array.isArray(src.words)
    ? src.words.filter((w) => w && typeof w === 'object' && str(w.korean)).slice(0, 4).map((w) => ({ korean: str(w.korean), meaning_zh: str(w.meaning_zh) }))
    : [];
  const grammars = Array.isArray(src.grammars)
    ? src.grammars.filter((g) => g && typeof g === 'object' && str(g.point)).slice(0, 4).map((g) => ({ point: str(g.point), meaning_zh: str(g.meaning_zh) }))
    : [];
  return { reply, words, grammars };
}

// 把语法查询的单个 item 映射成语法库记录（只用已有 grammars 字段，不新增 D1 列）
export function grammarLookupItemToFields(item, { level = '1급', source = '语法查询' } = {}) {
  const noteParts = [];
  if (item.explanation) noteParts.push(`句中使用：${item.explanation}`);
  if (item.notes) noteParts.push(item.notes);
  return {
    point: normalizeKo(item.point),
    meaning_zh: item.meaning_zh || '',
    structure: item.structure || '',
    examples: item.examples || [],
    notes: noteParts.join('；'),
    level: item.level || level,
    source,
    tags: [],
    related_suggestions: (item.related_suggestions || [])
      .filter((s) => s && s.point)
      .map((s) => ({ point: s.point, reason: s.reason || '', status: 'pending' })),
  };
}
