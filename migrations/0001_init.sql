-- 0001_init.sql — 阶段 1：把本地 data/*.json 平移到 Cloudflare D1 的初始表结构
-- 应用: node scripts/wrangler.mjs d1 migrations apply korea-learning --remote
--
-- 与本地 JSON 的对应关系:
--   words.json      -> words            (srs 对象拍平成 state/due/interval_days/ease/reps/lapses/last_review，
--                                        stats 对象拍平成 correct/wrong/streak/best_streak/avg_ms)
--   grammars.json   -> grammars         (同上，主键字段是 point)
--   reviews.json    -> reviews
--   essays.json     -> essays + essay_reviews (原 essays[].reviews 数组拆成独立表)
--   sessions.json   -> sessions
--   meta.json       -> meta (key/value)
-- 数组/对象字段(examples、tags、related_suggestions、errors、strengths)存为 JSON 文本，读取时 JSON.parse。
-- 时间字段统一使用 ISO 8601 字符串（与本地 new Date().toISOString() 一致）。

CREATE TABLE words (
  id TEXT PRIMARY KEY,
  korean TEXT NOT NULL UNIQUE,
  pos TEXT NOT NULL DEFAULT '',
  meaning_zh TEXT NOT NULL DEFAULT '',
  meaning_en TEXT NOT NULL DEFAULT '',
  pronunciation TEXT NOT NULL DEFAULT '',
  hanja TEXT NOT NULL DEFAULT '',
  examples TEXT NOT NULL DEFAULT '[]',             -- JSON: [{ "ko": "...", "zh": "..." }]
  conjugation TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  level TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',                 -- JSON: ["..."]
  related_suggestions TEXT NOT NULL DEFAULT '[]',  -- JSON: [{ "word": "...", "reason": "...", "status": "pending" }]
  state TEXT NOT NULL DEFAULT 'new',               -- 对应 srs.state: new | learning | review | relearning
  due TEXT NOT NULL,                               -- 对应 srs.due（ISO 时间）
  interval_days INTEGER NOT NULL DEFAULT 0,
  ease REAL NOT NULL DEFAULT 2.5,
  reps INTEGER NOT NULL DEFAULT 0,
  lapses INTEGER NOT NULL DEFAULT 0,
  last_review TEXT,                                -- 对应 srs.last_review，可为 NULL
  correct INTEGER NOT NULL DEFAULT 0,              -- 对应 stats.correct
  wrong INTEGER NOT NULL DEFAULT 0,
  streak INTEGER NOT NULL DEFAULT 0,
  best_streak INTEGER NOT NULL DEFAULT 0,
  avg_ms INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_words_due ON words (due);

CREATE TABLE grammars (
  id TEXT PRIMARY KEY,
  point TEXT NOT NULL UNIQUE,
  meaning_zh TEXT NOT NULL DEFAULT '',
  structure TEXT NOT NULL DEFAULT '',
  examples TEXT NOT NULL DEFAULT '[]',             -- JSON: [{ "ko": "...", "zh": "..." }]
  notes TEXT NOT NULL DEFAULT '',
  level TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',                 -- JSON: ["..."]
  related_suggestions TEXT NOT NULL DEFAULT '[]',  -- JSON: [{ "point": "...", "reason": "...", "status": "pending" }]
  state TEXT NOT NULL DEFAULT 'new',
  due TEXT NOT NULL,
  interval_days INTEGER NOT NULL DEFAULT 0,
  ease REAL NOT NULL DEFAULT 2.5,
  reps INTEGER NOT NULL DEFAULT 0,
  lapses INTEGER NOT NULL DEFAULT 0,
  last_review TEXT,
  correct INTEGER NOT NULL DEFAULT 0,
  wrong INTEGER NOT NULL DEFAULT 0,
  streak INTEGER NOT NULL DEFAULT 0,
  best_streak INTEGER NOT NULL DEFAULT 0,
  avg_ms INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_grammars_due ON grammars (due);

-- 单词和语法共用的复习日志；item_id 指向 words.id 或 grammars.id（多态引用，不建外键）
CREATE TABLE reviews (
  id TEXT PRIMARY KEY,
  item_type TEXT NOT NULL CHECK (item_type IN ('word', 'grammar')),
  item_id TEXT NOT NULL,
  grade INTEGER NOT NULL CHECK (grade BETWEEN 0 AND 3),  -- 0 忘了 / 1 模糊 / 2 记得 / 3 简单
  correct INTEGER NOT NULL CHECK (correct IN (0, 1)),
  ms INTEGER NOT NULL DEFAULT 0,
  scope TEXT NOT NULL DEFAULT '',
  direction TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL
);

CREATE INDEX idx_reviews_item ON reviews (item_type, item_id, at);
CREATE INDEX idx_reviews_at ON reviews (at);

CREATE TABLE essays (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  level TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_essays_created_at ON essays (created_at);

-- 对应 essays.json 里每篇作文的 reviews 数组
CREATE TABLE essay_reviews (
  id TEXT PRIMARY KEY,
  essay_id TEXT NOT NULL REFERENCES essays (id) ON DELETE CASCADE,
  at TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT '',
  score INTEGER,                                   -- 0-100，AI 没给分数时为 NULL
  summary TEXT NOT NULL DEFAULT '',
  corrected TEXT NOT NULL DEFAULT '',
  errors TEXT NOT NULL DEFAULT '[]',               -- JSON: [{ "original", "corrected", "type", "explanation" }]
  strengths TEXT NOT NULL DEFAULT '[]',            -- JSON: ["..."]
  focus_next TEXT NOT NULL DEFAULT ''
);

CREATE INDEX idx_essay_reviews_essay ON essay_reviews (essay_id, at);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT '',
  started_at TEXT NOT NULL,
  ended_at TEXT,                                   -- 尚未结束时为 NULL
  duration_sec INTEGER NOT NULL DEFAULT 0,
  items INTEGER NOT NULL DEFAULT 0,
  correct INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_sessions_started_at ON sessions (started_at);

-- 对应 meta.json: { "schema_version": 1, "created_at": "..." }
CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

INSERT INTO meta (key, value) VALUES ('schema_version', '1');
