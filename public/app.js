'use strict';

const state = {
  pass: sessionStorage.getItem('ko_pass') || '',
  tab: 'quiz',
  quiz: null,
  resume: null,
  lookup: null,
  grammarLookup: null,
  wordsAll: [],
  wordsTotal: 0,
  chat: { messages: [], sending: false },
  essays: [],
  essayDetail: null,
  stats: null,
};

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let toastTimer = null;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 2200);
}

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    headers: { 'content-type': 'application/json', 'x-passcode': state.pass },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* 非 JSON 响应 */ }
  if (res.status === 401) {
    showLogin();
    throw new Error((data && data.error) || '口令不正确');
  }
  if (!res.ok) throw new Error((data && data.error) || `请求失败 (${res.status})`);
  return data;
}

function fmtDate(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function fmtDuration(sec) {
  sec = Math.max(0, Math.round(Number(sec) || 0));
  if (sec < 60) return `${sec}秒`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m < 60) return `${m}分${s}秒`;
  return `${Math.floor(m / 60)}小时${m % 60}分`;
}

// ---------- 登录 / 框架 ----------

function showLogin() {
  $('#app').classList.add('hidden');
  $('#login').classList.remove('hidden');
  $('#pass-input').value = '';
  $('#login-msg').textContent = '';
}

function showApp() {
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  switchTab('quiz');
}

// 复习页顶部：今日已学 / 需复习 / 词库总数 + 今日答题情况
async function loadQuizOverview() {
  try {
    const s = await api('/api/stats');
    state.stats = s;
    const t = s.today || {};
    $('#quiz-today-studied').textContent = String(t.distinct_words ?? 0);
    $('#quiz-today-due').textContent = String(s.words.due);
    $('#quiz-today-total').textContent = String(s.words.total);
    $('#due-badge').textContent = `到期 ${s.words.due} · 词库 ${s.words.total}`;
    const detail = $('#quiz-today-detail');
    if (detail) {
      if (t.reviews) {
        const pct = Math.round(((t.correct || 0) / t.reviews) * 100);
        detail.textContent = `今日答题 ${t.reviews} 次，正确率 ${pct}%${t.sec ? `，学习 ${fmtDuration(t.sec)}` : ''}`;
      } else {
        detail.textContent = '今天还没开始复习测试';
      }
    }
  } catch { /* 静默失败，不影响测试 */ }
}

async function doLogin() {
  const pass = $('#pass-input').value.trim();
  if (!pass) return;
  state.pass = pass;
  $('#login-msg').textContent = '';
  $('#login-btn').disabled = true;
  try {
    await api('/api/me');
    sessionStorage.setItem('ko_pass', pass);
    showApp();
  } catch (e) {
    state.pass = '';
    sessionStorage.removeItem('ko_pass');
    $('#login-msg').textContent = e.message;
  } finally {
    $('#login-btn').disabled = false;
  }
}

async function refreshDue() {
  try {
    state.stats = await api('/api/stats');
    $('#due-badge').textContent = `到期 ${state.stats.words.due} · 词库 ${state.stats.words.total}`;
  } catch { /* ignore */ }
}

const TAB_LOADERS = {
  quiz: () => { loadQuizOverview(); loadResumeState(); },
  lookup: () => {},
  words: () => loadWords(),
  essay: () => loadEssays(),
  chat: () => renderChat(),
  more: () => { loadStats(); },
};

function switchTab(name) {
  state.tab = name;
  document.querySelectorAll('.tab').forEach((s) => s.classList.toggle('hidden', s.id !== `tab-${name}`));
  document.querySelectorAll('#nav button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  const fn = TAB_LOADERS[name];
  if (fn) fn();
}

// ---------- 复习 ----------

const SCOPE_LABEL = { due: '今天到期', wrong: '错过的词', new: '新词', all: '全部单词', hard: '难词' };
const MODE_LABEL = { zh2ko: '看中文写韩语', ko2zh: '看韩语想中文', mixed: '混合' };

async function loadResumeState() {
  try {
    const data = await api('/api/quiz-state');
    state.resume = data.state || null;
  } catch {
    state.resume = null;
  }
  renderResume();
}

function renderResume() {
  const box = $('#quiz-resume');
  if (!box) return;
  const s = state.resume;
  if (!s || !s.items || !s.items.length) {
    box.classList.add('hidden');
    box.innerHTML = '';
    return;
  }
  box.innerHTML = `<div class="resume-info"><b>上次背到一半</b><div class="muted small">${esc(SCOPE_LABEL[s.scope] || s.scope)} · ${esc(MODE_LABEL[s.mode] || s.mode)} · 还剩 ${s.items.length} 题（已完成 ${s.done}，答对 ${s.correct}）</div></div>
    <div class="resume-actions"><button id="quiz-resume-btn" class="primary">继续背</button><button id="quiz-discard-btn" class="ghost">放弃</button></div>`;
  box.classList.remove('hidden');
  $('#quiz-resume-btn').onclick = () => resumeQuiz(s);
  $('#quiz-discard-btn').onclick = async () => {
    try { await api('/api/quiz-state', { method: 'DELETE' }); } catch (e) { toast(e.message); }
    state.resume = null;
    renderResume();
  };
}

function resumeQuiz(s) {
  state.quiz = {
    scope: s.scope, mode: s.mode, queue: (s.items || []).slice(), done: s.done || 0, correct: s.correct || 0,
    startedAt: Date.now(), requeued: { ...(s.requeued || {}) },
    current: null, direction: '', shownAt: 0, answered: false, awaitingRetry: false, recorded: false,
  };
  $('#quiz-setup').classList.add('hidden');
  $('#quiz-done').classList.add('hidden');
  $('#quiz-card').classList.remove('hidden');
  nextQuizCard();
}

// 把当前进度存到云端（D1 meta），退出或关闭页面后下次可继续
function saveQuizState() {
  const q = state.quiz;
  if (!q) return Promise.resolve();
  const queueIds = [];
  if (q.current && !q.recorded) queueIds.push(q.current.id);
  for (const it of q.queue) queueIds.push(it.id);
  const st = {
    scope: q.scope, mode: q.mode, queueIds, done: q.done, correct: q.correct,
    startedAt: new Date(q.startedAt).toISOString(), requeued: q.requeued,
  };
  return api('/api/quiz-state', { method: 'PUT', body: { state: st } }).catch(() => {});
}

async function exitQuiz() {
  const q = state.quiz;
  if (!q) return;
  await saveQuizState();
  state.quiz = null;
  $('#quiz-card').classList.add('hidden');
  $('#quiz-setup').classList.remove('hidden');
  loadQuizOverview();
  loadResumeState();
}

function startQuiz() {
  const scope = $('#quiz-scope').value;
  const limit = Number($('#quiz-limit').value);
  const mode = $('#quiz-mode').value;
  const msg = $('#quiz-msg');
  msg.textContent = '加载中…';
  api(`/api/queue?scope=${encodeURIComponent(scope)}&limit=${limit}`).then(async (data) => {
    if (!data.items.length) {
      msg.textContent = scope === 'due' ? '今天没有到期的单词 🎉 可以换一个范围试试。' : '这个范围下没有单词。';
      return;
    }
    msg.textContent = '';
    try { await api('/api/quiz-state', { method: 'DELETE' }); } catch { /* ignore */ }
    state.resume = null;
    state.quiz = {
      scope, mode, queue: data.items, done: 0, correct: 0,
      startedAt: Date.now(), requeued: {}, current: null, direction: '', shownAt: 0,
      answered: false, awaitingRetry: false, recorded: false,
    };
    $('#quiz-setup').classList.add('hidden');
    $('#quiz-done').classList.add('hidden');
    $('#quiz-card').classList.remove('hidden');
    nextQuizCard();
  }).catch((e) => { msg.textContent = e.message; });
}

const normKo = (s) => String(s || '').normalize('NFC').replace(/\s+/g, '');

// 把较长的释义压缩成最凝练的几个意思（用于背单词卡片）
function compactMeaning(raw, maxTokens = 5) {
  let s = String(raw || '').replace(/\r/g, '\n').trim();
  if (!s) return '';
  s = s.replace(/[①-⑳]/g, '\u0001');
  s = s.replace(/\d{1,2}\s*[\.、\)）](?!\d)/g, '\u0001');
  const parts = s.split('\u0001').flatMap((x) => x.split(/[；;\n]+/)).map((x) => x.trim()).filter(Boolean);
  const out = [];
  for (const p of parts) {
    let x = p.split(/[。\n]/)[0].trim();
    const lm = x.match(/^([^：:]{1,8})[：:](.+)$/);
    if (lm) {
      const label = lm[1].replace(/[（(][^）)]*[）)]/g, '').trim();
      if (label && label.length <= 4 && !/[、，,；;\/]/.test(label)) x = lm[2].trim();
    }
    x = x.split(/——|--|[：:]/)[0];
    x = x.replace(/（[^）]*）|\([^)]*\)/g, '');
    x = x.split(/[，,]/)[0];
    if (/^(在|也|如|例如|比如|指|表示|用于|初学者|注意|另|与|和|作为|接在|常接|常与|常用|多用于|多指|一般)/.test(x)) continue;
    for (let tk of x.split(/[、／/]/)) {
      tk = tk.replace(/[“”"'‘’]/g, '').replace(/\s+/g, ' ').trim();
      tk = tk.replace(/^(汉字词|依存名词|名词|动词|形容词|副词|前缀|后缀)/, '').trim();
      if (!tk || /作为/.test(tk)) continue;
      if (tk.length > 16) tk = tk.slice(0, 15) + '…';
      if (!out.includes(tk)) out.push(tk);
      if (out.length >= maxTokens) return out.join('、');
    }
  }
  return out.join('、');
}

const RATE_BTN = {
  0: { cls: 'bad', label: '忘了' },
  1: { cls: 'warn', label: '模糊' },
  2: { cls: 'good', label: '记得' },
  3: { cls: 'easy', label: '简单' },
};

function showRateButtons(grades) {
  const box = $('#quiz-rate');
  box.innerHTML = grades.map((g) => `<button data-grade="${g}" class="${RATE_BTN[g].cls}">${RATE_BTN[g].label}</button>`).join('');
  box.style.gridTemplateColumns = `repeat(${grades.length}, 1fr)`;
  box.classList.remove('hidden');
  box.querySelectorAll('button').forEach((b) => { b.onclick = () => rateQuiz(Number(b.dataset.grade)); });
}

function answerHtml(item) {
  const ex = (item.examples || [])[0];
  const meaning = compactMeaning(item.meaning_zh) || item.meaning_zh || '';
  const rows = [];
  rows.push(`<div class="headline">${esc(item.korean)} <span class="muted small">${esc(item.pos || '')}</span></div>`);
  rows.push(`<div>${esc(meaning)}${item.meaning_en ? ` <span class="muted">/ ${esc(item.meaning_en)}</span>` : ''}</div>`);
  if (ex) rows.push(`<div class="ex" style="margin-top:6px">${esc(ex.ko)}${ex.zh ? `<div class="zh">${esc(ex.zh)}</div>` : ''}</div>`);
  if (item.notes) rows.push(`<div class="muted small" style="margin-top:6px">${esc(item.notes)}</div>`);
  return `<div class="quiz-answer-box">${rows.join('')}</div>`;
}

function nextQuizCard() {
  const q = state.quiz;
  if (!q || !q.queue.length) return finishQuiz();
  const item = q.queue.shift();
  const direction = q.mode === 'mixed' ? (Math.random() < 0.5 ? 'ko2zh' : 'zh2ko') : q.mode;
  q.current = item;
  q.direction = direction;
  q.shownAt = Date.now();
  q.answered = false;
  q.awaitingRetry = false;
  q.recorded = false;
  $('#quiz-progress').textContent = `第 ${q.done + 1} 题（已完成 ${q.done}）`;
  $('#quiz-dir').textContent = direction === 'ko2zh' ? '韩 → 中' : '中 → 韩';
  if (direction === 'ko2zh') {
    $('#quiz-prompt').innerHTML = `<div>${esc(item.korean)}</div>`;
    $('#quiz-typing').classList.add('hidden');
    $('#quiz-reveal').classList.remove('hidden');
  } else {
    const meaning = compactMeaning(item.meaning_zh) || item.meaning_zh || '(无释义)';
    const sizeCls = meaning.length > 28 ? ' xlong' : (meaning.length > 16 ? ' long' : '');
    $('#quiz-prompt').innerHTML = `<div class="meaning${sizeCls}">${esc(meaning)}</div>${item.pos ? `<div class="sub">${esc(item.pos)}</div>` : ''}`;
    $('#quiz-reveal').classList.add('hidden');
    $('#quiz-typing').classList.remove('hidden');
    const inp = $('#quiz-input');
    inp.value = '';
    inp.placeholder = '输入韩语单词';
    inp.focus();
  }
  $('#quiz-answer').classList.add('hidden');
  $('#quiz-answer').innerHTML = '';
  $('#quiz-rate').classList.add('hidden');
  $('#quiz-rate').innerHTML = '';
  $('#quiz-next').classList.add('hidden');
  saveQuizState();
}

function revealQuiz() {
  const q = state.quiz;
  if (!q || !q.current || q.answered) return;
  q.answered = true;
  $('#quiz-reveal').classList.add('hidden');
  $('#quiz-answer').innerHTML = answerHtml(q.current);
  $('#quiz-answer').classList.remove('hidden');
  showRateButtons([0, 1, 2, 3]);
}

function showNextButton() {
  const next = $('#quiz-next');
  next.textContent = '下一题';
  next.classList.remove('hidden');
}

async function checkTyped() {
  const q = state.quiz;
  if (!q || !q.current) return;
  const raw = $('#quiz-input').value;
  if (!raw.trim()) {
    toast('先输入韩语单词');
    $('#quiz-input').focus();
    return;
  }
  // 答错后的重写：不限次数，写对才能进入下一题（不重复记录）
  if (q.answered) {
    if (!q.awaitingRetry) return;
    if (normKo(raw) !== normKo(q.current.korean)) {
      toast('还没写对，照着上面的正确答案再写一遍');
      const inp = $('#quiz-input');
      inp.value = '';
      inp.focus();
      return;
    }
    q.awaitingRetry = false;
    $('#quiz-typing').classList.add('hidden');
    $('#quiz-answer').insertAdjacentHTML('beforeend', '<div class="quiz-feedback ok">✓ 写对了</div>');
    showNextButton();
    return;
  }
  q.answered = true;
  const ok = normKo(raw) === normKo(q.current.korean);
  if (ok) {
    $('#quiz-typing').classList.add('hidden');
    $('#quiz-answer').innerHTML = `<div class="quiz-feedback ok">✓ 正确（已记为「记得」）</div>${answerHtml(q.current)}`;
    $('#quiz-answer').classList.remove('hidden');
    await recordGrade(2);
    showNextButton();
  } else {
    $('#quiz-answer').innerHTML = `<div class="quiz-feedback bad">✗ 你写的是：${esc(raw.trim())}，正确答案：<b>${esc(q.current.korean)}</b><span class="small">已记为「忘了」，稍后会再考一次。请照着正确答案再写一遍。</span></div>${answerHtml(q.current)}`;
    $('#quiz-answer').classList.remove('hidden');
    await recordGrade(0);
    q.awaitingRetry = true;
    const inp = $('#quiz-input');
    inp.value = '';
    inp.placeholder = '照着正确答案再写一遍';
    inp.focus();
  }
}

async function recordGrade(grade) {
  const q = state.quiz;
  if (!q || !q.current) return;
  const item = q.current;
  const ms = Date.now() - q.shownAt;
  q.recorded = true;
  try {
    await api('/api/review', { method: 'POST', body: { wordId: item.id, grade, ms, scope: q.scope, direction: q.direction } });
  } catch (e) { toast(e.message); }
  q.done += 1;
  if (grade >= 1) q.correct += 1;
  if (grade === 0 && !q.requeued[item.id]) {
    q.requeued[item.id] = true;
    q.queue.push(item);
    toast('忘了的词稍后会再考一次');
  }
  saveQuizState();
}

async function rateQuiz(grade) {
  const q = state.quiz;
  if (!q || !q.current) return;
  $('#quiz-rate').classList.add('hidden');
  await recordGrade(grade);
  nextQuizCard();
}

async function finishQuiz() {
  const q = state.quiz;
  if (!q) return;
  state.quiz = null;
  state.resume = null;
  api('/api/quiz-state', { method: 'DELETE' }).catch(() => {});
  const seconds = Math.round((Date.now() - q.startedAt) / 1000);
  $('#quiz-card').classList.add('hidden');
  const pct = q.done ? Math.round((q.correct / q.done) * 100) : 0;
  const done = $('#quiz-done');
  done.innerHTML = `<h3>测试完成</h3><p>作答 ${q.done} 次，正确 ${q.correct} 次（${pct}%），用时 ${fmtDuration(seconds)}</p><p class="muted small">已记录到学习统计。</p><button id="quiz-again" class="primary big">再来一组</button>`;
  done.classList.remove('hidden');
  $('#quiz-again').onclick = () => { done.classList.add('hidden'); $('#quiz-setup').classList.remove('hidden'); loadQuizOverview(); loadResumeState(); };
  if (q.done > 0) {
    try {
      await api('/api/session', { method: 'POST', body: { type: 'word_quiz', scope: q.scope, seconds, items: q.done, correct: q.correct } });
    } catch (e) { toast(e.message); }
  }
  loadQuizOverview();
}

// ---------- 查词 ----------

function renderLookup(data) {
  const box = $('#lookup-result');
  const info = data.info;
  if (!info.found) {
    box.innerHTML = `<div class="card"><div class="kv"><b>未能识别：</b>${esc(info.input)}</div>${info.korean && info.korean !== info.input ? `<div class="kv">可能想查的是：<b>${esc(info.korean)}</b></div>` : ''}${info.notes ? `<div class="notes">${esc(info.notes)}</div>` : ''}</div>`;
    return;
  }
  const parts = [];
  parts.push(`<div style="font-size:24px;font-weight:700">${esc(info.korean)}</div>${info.standard_form && info.standard_form !== info.korean ? `<div class="muted small">标准表达：${esc(info.standard_form)}</div>` : ''}`);
  const chips = [`<span class="chip ${info.is_slang ? 'slang' : 'std'}">${info.is_slang ? '网络用语/非标准' : '标准语'}</span>`];
  if (info.register) chips.push(`<span class="chip">${esc(info.register)}</span>`);
  parts.push(`<div class="chips">${chips.join('')}</div>`);
  parts.push('<div class="divider"></div>');
  parts.push(`<div class="kv"><b>词性：</b>${esc(info.pos || '-')}</div>`);
  parts.push(`<div class="kv"><b>释义：</b>${esc(info.meaning_zh || '-')}${info.meaning_en ? ` <span class="muted">/ ${esc(info.meaning_en)}</span>` : ''}</div>`);
  if (info.pronunciation) parts.push(`<div class="kv"><b>发音：</b>${esc(info.pronunciation)}</div>`);
  if (info.hanja) parts.push(`<div class="kv"><b>汉字词：</b>${esc(info.hanja)}</div>`);
  if (info.conjugation) parts.push(`<div class="kv"><b>活用：</b>${esc(info.conjugation)}</div>`);
  (info.examples || []).forEach((e, i) => parts.push(`<div class="ex"><b>例句${i + 1}：</b>${esc(e.ko)}${e.zh ? `<div class="zh">${esc(e.zh)}</div>` : ''}</div>`));
  if (info.notes) parts.push(`<div class="notes"><b>用法：</b>${esc(info.notes)}</div>`);
  if (info.related_suggestions && info.related_suggestions.length) {
    parts.push('<div class="divider"></div><div class="muted small">相关词建议</div>');
    info.related_suggestions.forEach((s) => parts.push(`<div class="suggestion">· <b>${esc(s.word)}</b> — ${esc(s.reason || '')}</div>`));
  }
  parts.push('<div class="divider"></div>');
  if (data.saved) parts.push(`<div class="kv" style="color:var(--green)">✅ 已加入词库：${esc(data.saved.korean)}</div>`);
  else if (data.already_in_library) parts.push('<div class="kv muted">📚 这个词已在词库中</div>');
  else parts.push('<button id="lookup-add" class="primary big">加入词库</button>');
  box.innerHTML = `<div class="card">${parts.join('')}</div>`;
  const btn = $('#lookup-add');
  if (btn) btn.onclick = addLookupToLibrary;
}

async function addLookupToLibrary() {
  if (!state.lookup) return;
  const btn = $('#lookup-add');
  if (btn) btn.disabled = true;
  try {
    const res = await api('/api/words', { method: 'POST', body: { info: state.lookup.info } });
    state.lookup.saved = res.saved;
    toast(`已加入词库：${res.saved.korean}`);
    renderLookup(state.lookup);
    refreshDue();
  } catch (e) {
    toast(e.message);
    if (btn) btn.disabled = false;
    if (/已在词库/.test(e.message)) {
      state.lookup.already_in_library = true;
      renderLookup(state.lookup);
    }
  }
}

function doLookup() {
  const input = $('#lookup-input');
  const word = input.value.trim();
  if (!word) return;
  const msg = $('#lookup-msg');
  const btn = $('#lookup-btn');
  msg.textContent = '查询中…（AI 约需几秒）';
  btn.disabled = true;
  api('/api/lookup', { method: 'POST', body: { word } }).then((data) => {
    state.lookup = data;
    msg.textContent = '';
    renderLookup(data);
  }).catch((e) => { msg.textContent = e.message; }).finally(() => { btn.disabled = false; });
}

// ---------- 词库 ----------

async function loadWords() {
  const list = $('#words-list');
  list.innerHTML = '<div class="card muted">加载中…</div>';
  try {
    const scope = $('#words-scope').value;
    const data = await api(`/api/words?scope=${encodeURIComponent(scope)}`);
    state.wordsAll = data.items;
    state.wordsTotal = data.total;
    renderWords();
  } catch (e) {
    list.innerHTML = `<div class="card error">${esc(e.message)}</div>`;
  }
}

function renderWords() {
  const list = $('#words-list');
  const kw = ($('#words-search').value || '').trim().toLowerCase();
  let items = state.wordsAll || [];
  if (kw) {
    items = items.filter((w) => [w.korean, w.meaning_zh, w.meaning_en, w.pos, w.notes, ...(w.tags || [])]
      .some((s) => (s || '').toLowerCase().includes(kw)));
  }
  $('#words-count').textContent = kw
    ? `找到 ${items.length} / ${state.wordsAll.length}`
    : `${items.length} / ${state.wordsTotal}`;
  if (!items.length) {
    if (kw) {
      list.innerHTML = `<div class="card empty-box"><div class="muted">词库里没有找到「${esc(kw)}」</div><button id="words-ai-lookup" class="primary big">用 AI 查词：${esc(kw)}</button></div>`;
      const b = $('#words-ai-lookup');
      if (b) {
        b.onclick = () => {
          switchTab('lookup');
          $('#lookup-input').value = kw;
          doLookup();
        };
      }
    } else {
      list.innerHTML = '<div class="card muted">还没有单词。去「查词」添加吧。</div>';
    }
    return;
  }
  list.innerHTML = items.map((w) => {
    const st = w.stats || {};
    const tags = (w.tags || []).map((t) => `<span class="chip ${t === '网络用语' ? 'slang' : ''}">${esc(t)}</span>`).join('');
    return `<div class="word-item"><div class="item-flex">
      <div>
        <div class="ko">${esc(w.korean)} <span class="muted small">${esc(w.pos || '')}</span></div>
        <div>${esc(w.meaning_zh || '')}</div>
        ${tags ? `<div class="chips">${tags}</div>` : ''}
        <div class="meta">下次复习：${fmtDate(w.srs && w.srs.due)}</div>
      </div>
      <div class="stats">✅${st.correct || 0} ❌${st.wrong || 0}</div>
    </div></div>`;
  }).join('');
}

// ---------- 作文 ----------

async function loadEssays() {
  const box = $('#essay-list');
  try {
    const data = await api('/api/essays');
    state.essays = data.items;
    if (!data.items.length) {
      box.innerHTML = '<div class="card muted">还没有作文。</div>';
      return;
    }
    box.innerHTML = data.items.map((e) => `<div class="essay-item" data-id="${esc(e.id)}">
      <div class="item-flex">
        <div><b>${esc(e.title)}</b><div class="meta small muted">${fmtDate(e.created_at)} · ${e.chars}字 · 批改${e.review_count}次${e.last_score != null ? ` · 得分 ${e.last_score}` : ''}</div></div>
        <span class="muted">›</span>
      </div>
    </div>`).join('');
    box.querySelectorAll('.essay-item').forEach((el) => { el.onclick = () => openEssay(el.dataset.id); });
  } catch (e) {
    box.innerHTML = `<div class="card error">${esc(e.message)}</div>`;
  }
}

async function openEssay(id) {
  const box = $('#essay-detail');
  box.innerHTML = '<div class="card muted">加载中…</div>';
  try {
    const data = await api(`/api/essays/${encodeURIComponent(id)}`);
    state.essayDetail = data.essay;
    renderEssayDetail();
  } catch (e) {
    box.innerHTML = `<div class="card error">${esc(e.message)}</div>`;
  }
}

function renderEssayDetail() {
  const e = state.essayDetail;
  if (!e) return;
  const parts = [];
  parts.push(`<div class="item-flex"><h3 style="margin:0">《${esc(e.title)}》</h3><button id="essay-close">关闭</button></div>`);
  parts.push(`<div class="muted small">${fmtDate(e.created_at)} · ${esc(e.level || '')}</div>`);
  parts.push(`<div class="divider"></div><div class="pre">${esc(e.content)}</div><div class="divider"></div>`);
  parts.push('<button id="essay-review" class="primary big">让 AI 批改（约几分钱）</button><p id="essay-review-msg" class="muted small"></p>');
  parts.push(reviewsHtml(e.reviews || []));
  $('#essay-detail').innerHTML = `<div class="card">${parts.join('')}</div>`;
  $('#essay-close').onclick = () => { state.essayDetail = null; $('#essay-detail').innerHTML = ''; };
  $('#essay-review').onclick = () => reviewEssay(e.id);
}

function reviewsHtml(reviews) {
  return reviews.map((r, i) => {
    const out = [];
    out.push(`<div class="divider"></div><div><b>第 ${i + 1} 次批改</b> <span class="muted small">${fmtDate(r.at)}</span>${r.score != null ? ` <span class="big-score">${r.score}分</span>` : ''}</div>`);
    if (r.summary) out.push(`<p>${esc(r.summary)}</p>`);
    if (r.errors && r.errors.length) {
      out.push('<div><b>逐句问题</b></div>');
      r.errors.forEach((er, j) => {
        out.push(`<div class="err-item"><div>${j + 1}. 【${esc(er.type || '问题')}】</div><div><span class="orig">${esc(er.original)}</span> → <span class="fix">${esc(er.corrected)}</span></div><div class="muted small">${esc(er.explanation)}</div></div>`);
      });
    } else out.push('<p class="muted">没有发现明显错误 🎉</p>');
    if (r.corrected) out.push(`<div class="notes"><b>修改后全文：</b><div class="pre" style="margin-top:6px">${esc(r.corrected)}</div></div>`);
    if (r.strengths && r.strengths.length) out.push(`<div style="margin-top:8px"><b>做得好的地方：</b>${r.strengths.map((s) => `<div class="suggestion">+ ${esc(s)}</div>`).join('')}</div>`);
    if (r.focus_next) out.push(`<p style="margin-top:8px"><b>下次重点：</b>${esc(r.focus_next)}</p>`);
    return out.join('');
  }).join('');
}

async function saveEssay() {
  const title = $('#essay-title').value.trim();
  const content = $('#essay-text').value.trim();
  const msg = $('#essay-msg');
  if (!content) { msg.textContent = '请先输入作文内容'; return; }
  msg.textContent = '保存中…';
  $('#essay-save').disabled = true;
  try {
    const data = await api('/api/essays', { method: 'POST', body: { title, content } });
    $('#essay-title').value = '';
    $('#essay-text').value = '';
    msg.textContent = '已保存。要批改的话点下面作文里的「让 AI 批改」。';
    await loadEssays();
    openEssay(data.essay.id);
  } catch (e) {
    msg.textContent = e.message;
  } finally {
    $('#essay-save').disabled = false;
  }
}

async function reviewEssay(id) {
  const btn = $('#essay-review');
  const msg = $('#essay-review-msg');
  if (btn) btn.disabled = true;
  if (msg) msg.textContent = 'AI 正在批改…（可能需要十几秒到一分钟）';
  try {
    await api(`/api/essays/${encodeURIComponent(id)}/review`, { method: 'POST', body: {} });
    await openEssay(id);
    loadEssays();
    toast('批改完成');
  } catch (e) {
    toast(e.message);
    if (msg) msg.textContent = e.message;
    if (btn) btn.disabled = false;
  }
}

// ---------- 语法查询（只查不存；加语法在 AI 聊天页点候选词条） ----------

async function lookupGrammar() {
  const input = $('#grammar-input');
  const query = input.value.trim();
  if (!query) return;
  const msg = $('#grammar-msg');
  msg.textContent = '查询中…（AI 约需几秒）';
  $('#grammar-add').disabled = true;
  try {
    const data = await api('/api/grammars/lookup', { method: 'POST', body: { query } });
    state.grammarLookup = data;
    msg.textContent = '';
    input.value = '';
    renderGrammarLookup(data);
  } catch (e) {
    msg.textContent = e.message;
  } finally {
    $('#grammar-add').disabled = false;
  }
}

function renderGrammarLookup(data) {
  const box = $('#grammar-result');
  if (!data.found) {
    box.innerHTML = `<div class="card" style="box-shadow:none;background:#f8fafc;margin-top:10px"><div class="muted">未能识别出语法点：${esc(data.input)}</div>${data.notes ? `<div class="notes">${esc(data.notes)}</div>` : ''}</div>`;
    return;
  }
  const parts = [];
  parts.push(`<div class="muted small">查询：${esc(data.input)}（${data.kind === 'sentence' ? '句子' : '语法点'}）</div>`);
  if (data.translation_zh) parts.push(`<div class="kv"><b>句子翻译：</b>${esc(data.translation_zh)}</div>`);
  if (data.notes) parts.push(`<div class="notes">${esc(data.notes)}</div>`);
  data.items.forEach((g, i) => {
    const c = [];
    c.push('<div class="divider"></div>');
    c.push(`<div style="font-size:19px;font-weight:700">${i + 1}. ${esc(g.point)}${g.level ? ` <span class="chip">${esc(g.level)}</span>` : ''}</div>`);
    c.push(`<div class="kv"><b>意思：</b>${esc(g.meaning_zh || '-')}</div>`);
    c.push(`<div class="kv"><b>接续：</b>${esc(g.structure || '-')}</div>`);
    if (g.explanation) c.push(`<div class="kv"><b>句中用法：</b>${esc(g.explanation)}</div>`);
    (g.examples || []).forEach((e, j) => c.push(`<div class="ex"><b>例句${j + 1}：</b>${esc(e.ko)}${e.zh ? `<div class="zh">${esc(e.zh)}</div>` : ''}</div>`));
    if (g.notes) c.push(`<div class="notes">${esc(g.notes)}</div>`);
    if (g.related_suggestions && g.related_suggestions.length) {
      c.push('<div class="muted small" style="margin-top:6px">相关语法建议：</div>');
      g.related_suggestions.forEach((s) => c.push(`<div class="suggestion">· <b>${esc(s.point)}</b> — ${esc(s.reason || '')}</div>`));
    }
    if (g.already_in_library) c.push('<div class="kv muted small">📚 这个语法已在语法库中</div>');
    parts.push(`<div>${c.join('')}</div>`);
  });
  box.innerHTML = `<div class="card" style="box-shadow:none;background:#f8fafc;margin-top:10px">${parts.join('')}</div>`;
}

// ---------- 统计 ----------

async function loadStats() {
  const box = $('#stats-box');
  try {
    const s = await api('/api/stats');
    state.stats = s;
    $('#due-badge').textContent = `到期 ${s.words.due} · 词库 ${s.words.total}`;
    const rows = s.last7.slice().reverse().map((d) => `<tr><td>${d.day}</td><td>${fmtDuration(d.sec)}</td><td>${d.items ? `${d.correct}/${d.items}（${Math.round((d.correct / d.items) * 100)}%）` : '无测试'}</td></tr>`).join('');
    const html = [];
    html.push(`<div class="kv">词库：共 ${s.words.total} 词（新词 ${s.words.states.new}｜学习中 ${s.words.states.learning}｜复习中 ${s.words.states.review}｜重学 ${s.words.states.relearning}）</div>`);
    html.push(`<div class="kv">当前到期：${s.words.due} 词｜语法 ${s.grammars} 条｜作文 ${s.essays} 篇</div>`);
    html.push(`<div class="kv">单词测试累计：${s.reviews.total} 次${s.reviews.accuracy != null ? `，正确率 ${s.reviews.accuracy}%` : ''}</div>`);
    html.push(`<div class="kv">累计学习时长：${fmtDuration(s.study.total_sec)}（${s.study.sessions} 次）</div>`);
    html.push(`<div class="divider"></div><b>近 7 天</b><table class="stats-table">${rows}</table>`);
    if (s.top_wrong && s.top_wrong.length) {
      html.push(`<div class="divider"></div><b>错得最多的词</b>${s.top_wrong.map((w) => `<div class="kv">${esc(w.korean)} <span class="muted">${esc(w.meaning_zh || '')}</span> · 错${w.wrong}/对${w.correct}</div>`).join('')}`);
    }
    box.innerHTML = html.join('');
    box.classList.remove('muted');
  } catch (e) {
    box.textContent = e.message;
  }
}

// ---------- AI 聊天 ----------

// 只支持最轻量的格式：**加粗** 和换行，其余一律转义
function formatChatText(text) {
  return esc(text)
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\n/g, '<br>');
}

// AI 回答下方的候选单词/语法按钮：点一下加入词库/语法库
function chatCandsHtml(m, mi) {
  if (m.role !== 'assistant' || m.error) return '';
  const ws = m.words || [];
  const gs = m.grammars || [];
  if (!ws.length && !gs.length) return '';
  const btn = (kind, c, ci) => {
    const label = kind === 'word' ? c.korean : c.point;
    const zh = c.meaning_zh ? ` · ${esc(c.meaning_zh)}` : '';
    const prefix = kind === 'word' ? '单词' : '语法';
    if (c.status === 'saving') return `<button class="cand ${kind}" disabled>加入中…</button>`;
    if (c.status === 'saved') return `<button class="cand ${kind} done" disabled>✅ 已加入：${esc(label)}</button>`;
    if (c.status === 'exists') return `<button class="cand ${kind} done" disabled>📚 已在库中：${esc(label)}</button>`;
    if (c.status === 'error') return `<button class="cand ${kind} err" data-mi="${mi}" data-kind="${kind}" data-ci="${ci}">❌ 重试：${esc(label)}</button>`;
    return `<button class="cand ${kind}" data-mi="${mi}" data-kind="${kind}" data-ci="${ci}">＋ ${prefix}：${esc(label)}${zh}</button>`;
  };
  const out = ['<div class="chat-cands"><span class="cand-label">加入学习库</span>'];
  ws.forEach((w, ci) => out.push(btn('word', w, ci)));
  gs.forEach((g, ci) => out.push(btn('grammar', g, ci)));
  out.push('</div>');
  return out.join('');
}

async function addChatCandidate(mi, kind, ci) {
  const msg = state.chat.messages[mi];
  if (!msg) return;
  const cand = kind === 'word' ? (msg.words || [])[ci] : (msg.grammars || [])[ci];
  if (!cand || cand.status === 'saving') return;
  cand.status = 'saving';
  renderChat();
  try {
    if (kind === 'word') {
      const lk = await api('/api/lookup', { method: 'POST', body: { word: cand.korean } });
      if (!lk.info || !lk.info.found) throw new Error('没认出来这个词：' + cand.korean);
      if (lk.already_in_library) {
        cand.status = 'exists';
      } else {
        await api('/api/words', { method: 'POST', body: { info: lk.info, source: 'AI 聊天' } });
        cand.korean = lk.info.korean;
        cand.status = 'saved';
        toast(`已加入词库：${lk.info.korean}`);
      }
    } else {
      const res = await api('/api/grammars', { method: 'POST', body: { point: cand.point } });
      cand.point = res.grammar.point;
      cand.status = 'saved';
      toast(`已加入语法库：${res.grammar.point}`);
    }
  } catch (e) {
    if (/已.*库中|已存在/.test(e.message)) {
      cand.status = 'exists';
    } else {
      cand.status = 'error';
      toast(e.message);
    }
  }
  renderChat();
}

function renderChat() {
  const box = $('#chat-messages');
  if (!state.chat.messages.length) {
    box.innerHTML = '<div class="chat-empty"><div class="chat-empty-ico">💬</div><div>想问什么都可以：语法区别、词义辨析、翻译、改写句子…</div></div>';
    return;
  }
  const parts = [];
  state.chat.messages.forEach((m, mi) => {
    parts.push(`<div class="bubble ${m.role === 'user' ? 'user' : 'ai'}">${formatChatText(m.content)}</div>`);
    const cands = chatCandsHtml(m, mi);
    if (cands) parts.push(cands);
  });
  if (state.chat.sending) parts.push('<div class="bubble ai typing"><span></span><span></span><span></span></div>');
  box.innerHTML = parts.join('');
  window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
}

function autoGrowChatInput() {
  const el = $('#chat-input');
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 120) + 'px';
}

async function sendChat() {
  const input = $('#chat-input');
  const content = input.value.trim();
  if (!content || state.chat.sending) return;
  state.chat.messages.push({ role: 'user', content });
  input.value = '';
  autoGrowChatInput();
  state.chat.sending = true;
  renderChat();
  try {
    const history = state.chat.messages.filter((m) => !m.error).slice(-12).map((m) => ({ role: m.role, content: m.content }));
    const data = await api('/api/chat', { method: 'POST', body: { messages: history } });
    state.chat.messages.push({
      role: 'assistant',
      content: data.reply,
      words: (data.words || []).map((w) => ({ ...w, status: 'idle' })),
      grammars: (data.grammars || []).map((g) => ({ ...g, status: 'idle' })),
    });
  } catch (e) {
    state.chat.messages.push({ role: 'assistant', content: '（出错了：' + e.message + '）', error: true });
  } finally {
    state.chat.sending = false;
    renderChat();
  }
}

// ---------- 事件绑定 / 启动 ----------

function bindEvents() {
  $('#login-btn').onclick = doLogin;
  $('#pass-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });
  document.querySelectorAll('#nav button').forEach((b) => { b.onclick = () => switchTab(b.dataset.tab); });
  $('#quiz-start').onclick = startQuiz;
  $('#quiz-exit').onclick = exitQuiz;
  $('#quiz-reveal').onclick = revealQuiz;
  $('#quiz-next').onclick = () => nextQuizCard();
  $('#quiz-check').onclick = checkTyped;
  $('#quiz-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      checkTyped();
    }
  });
  $('#lookup-btn').onclick = doLookup;
  $('#lookup-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') doLookup(); });
  $('#words-refresh').onclick = loadWords;
  $('#words-scope').onchange = loadWords;
  $('#words-search').addEventListener('input', renderWords);
  $('#chat-send').onclick = sendChat;
  $('#chat-input').addEventListener('input', autoGrowChatInput);
  $('#chat-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendChat();
    }
  });
  $('#chat-clear').onclick = () => { state.chat.messages = []; renderChat(); };
  $('#chat-messages').addEventListener('click', (e) => {
    const b = e.target.closest('.cand[data-mi]');
    if (b) addChatCandidate(Number(b.dataset.mi), b.dataset.kind, Number(b.dataset.ci));
  });
  document.querySelectorAll('#chat-chips .chip-btn').forEach((b) => {
    b.onclick = () => {
      const input = $('#chat-input');
      input.value = b.dataset.q || '';
      input.focus();
      autoGrowChatInput();
    };
  });
  $('#essay-save').onclick = saveEssay;
  $('#grammar-add').onclick = lookupGrammar;
  $('#grammar-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') lookupGrammar(); });
  $('#logout').onclick = () => {
    sessionStorage.removeItem('ko_pass');
    state.pass = '';
    location.reload();
  };
}

async function init() {
  bindEvents();
  if (!state.pass) { showLogin(); return; }
  try {
    await api('/api/me');
    showApp();
  } catch {
    showLogin();
  }
}

init();
