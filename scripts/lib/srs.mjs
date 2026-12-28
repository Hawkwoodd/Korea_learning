// 记忆曲线调度（简化版 SM-2 + 学习步进）。纯代码实现，不调用 AI。
//
// 评分 grade：
//   0 = 忘了(again)   1 = 模糊(hard)   2 = 记得(good)   3 = 简单(easy)
//
// 状态 state：
//   new        新词，尚未复习
//   learning   学新词时忘了，10 分钟后再考
//   review     正常复习中
//   relearning 复习时忘了，10 分钟后再考

export const STATE = { NEW: 'new', LEARNING: 'learning', REVIEW: 'review', RELEARNING: 'relearning' };

const DAY_MS = 24 * 60 * 60 * 1000;
export const AGAIN_DELAY_MS = 10 * 60 * 1000; // 忘了 → 10 分钟后再考
export const MAX_INTERVAL_DAYS = 365; // 最长间隔上限，防止日期溢出
const EASE_MIN = 1.3;
const EASE_MAX = 2.8;

export function defaultSrs(now = new Date()) {
  return {
    state: STATE.NEW,
    due: new Date(now).toISOString(),
    interval_days: 0,
    ease: 2.5,
    reps: 0,
    lapses: 0,
    last_review: null,
  };
}

export function defaultStats() {
  return { correct: 0, wrong: 0, streak: 0, best_streak: 0, avg_ms: 0 };
}

function clampEase(e) {
  return Math.min(EASE_MAX, Math.max(EASE_MIN, Number(e) || 2.5));
}

function clampInterval(days) {
  return Math.max(1, Math.min(MAX_INTERVAL_DAYS, Math.round(days)));
}

// 按天计算的到期时间：目标日期当天 00:00（本地时区），即当天任意时间都算到期
function dueAtDayStart(now, days) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + days);
  return d.toISOString();
}

export function schedule(prev, grade, now = new Date()) {
  const s = { ...defaultSrs(now), ...(prev || {}) };
  const g = Number(grade);
  if (!Number.isInteger(g) || g < 0 || g > 3) throw new Error(`无效的评分 grade: ${grade}（应为 0-3）`);

  const next = { ...s, last_review: new Date(now).toISOString() };
  const firstTime = s.reps === 0; // 还没有任何一次“记得”的记录
  const prevInterval = s.interval_days || 0;

  switch (g) {
    case 0: {
      next.lapses = s.lapses + 1;
      next.reps = 0;
      next.ease = +(s.ease - 0.2).toFixed(2);
      next.interval_days = 0;
      next.due = new Date(new Date(now).getTime() + AGAIN_DELAY_MS).toISOString();
      next.state = s.state === STATE.NEW || s.state === STATE.LEARNING ? STATE.LEARNING : STATE.RELEARNING;
      break;
    }
    case 1: {
      next.reps = s.reps + 1;
      next.ease = +(s.ease - 0.15).toFixed(2);
      next.interval_days = firstTime ? 1 : clampInterval(prevInterval * 1.2);
      next.due = dueAtDayStart(now, next.interval_days);
      next.state = STATE.REVIEW;
      break;
    }
    case 2: {
      next.reps = s.reps + 1;
      if (firstTime) next.interval_days = 1;
      else if (s.reps === 1) next.interval_days = 3;
      else next.interval_days = clampInterval(prevInterval * clampEase(s.ease));
      next.due = dueAtDayStart(now, next.interval_days);
      next.state = STATE.REVIEW;
      break;
    }
    case 3: {
      next.reps = s.reps + 1;
      next.ease = +(s.ease + 0.15).toFixed(2);
      if (firstTime) next.interval_days = 2;
      else if (s.reps === 1) next.interval_days = 5;
      else next.interval_days = clampInterval(prevInterval * clampEase(next.ease) * 1.3);
      next.due = dueAtDayStart(now, next.interval_days);
      next.state = STATE.REVIEW;
      break;
    }
  }
  next.ease = clampEase(next.ease);
  return next;
}

export function updateStats(prev, grade, ms = 0) {
  const st = { ...defaultStats(), ...(prev || {}) };
  const ok = Number(grade) >= 1; // 模糊/记得/简单 都算“没有忘”
  st.correct += ok ? 1 : 0;
  st.wrong += ok ? 0 : 1;
  if (ok) {
    st.streak += 1;
    st.best_streak = Math.max(st.best_streak, st.streak);
  } else {
    st.streak = 0;
  }
  const total = st.correct + st.wrong;
  st.avg_ms = Math.round((st.avg_ms * (total - 1) + (Number(ms) || 0)) / total);
  return st;
}

export function accuracy(stats) {
  const c = stats?.correct || 0;
  const w = stats?.wrong || 0;
  return c + w > 0 ? c / (c + w) : null;
}

// 越大越该先考：过期越久、错得越多、错误率越高、遗忘次数越多、难度越低
export function priority(item, now = new Date()) {
  const s = item.srs || {};
  const st = item.stats || {};
  const due = s.due ? new Date(s.due).getTime() : 0;
  const overdueDays = Math.max(0, (new Date(now).getTime() - due) / DAY_MS);
  const acc = accuracy(st);
  const wrongRate = acc == null ? 0 : 1 - acc;
  return overdueDays * 1 + (st.wrong || 0) * 2 + wrongRate * 5 + (s.lapses || 0) * 1.5 - (s.ease ?? 2.5) * 0.5;
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export const SCOPES = ['due', 'all', 'wrong', 'new', 'hard', 'random'];

// 按范围筛选并排序
export function filterAndSort(items, scope = 'due', now = new Date()) {
  const t = new Date(now).getTime();
  let arr;
  switch (scope) {
    case 'all':
      arr = [...items].sort((a, b) => priority(b, now) - priority(a, now));
      break;
    case 'due':
      arr = items.filter((it) => !it.srs?.due || new Date(it.srs.due).getTime() <= t);
      arr.sort((a, b) => priority(b, now) - priority(a, now));
      break;
    case 'wrong':
      arr = items.filter((it) => (it.stats?.wrong || 0) > 0);
      arr.sort((a, b) => (b.stats.wrong - a.stats.wrong) || (accuracy(a.stats) ?? 0) - (accuracy(b.stats) ?? 0));
      break;
    case 'new':
      arr = items.filter((it) => ((it.stats?.correct || 0) + (it.stats?.wrong || 0)) === 0);
      break;
    case 'hard':
      arr = items.filter((it) => (it.srs?.lapses || 0) > 0 || (it.srs?.ease ?? 2.5) <= 2.0);
      arr.sort((a, b) => (b.srs?.lapses || 0) - (a.srs?.lapses || 0));
      break;
    case 'random':
      arr = shuffle([...items]);
      break;
    default:
      throw new Error(`未知的 scope: ${scope}（可用: ${SCOPES.join(', ')}）`);
  }
  return arr;
}

export function buildQuizQueue(items, { scope = 'due', limit = 20, now = new Date() } = {}) {
  const arr = filterAndSort(items, scope, now);
  return limit && limit > 0 ? arr.slice(0, limit) : arr;
}
