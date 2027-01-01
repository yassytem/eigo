'use strict';
/* =========================================================
   英語学習ダッシュボード  (offline-first PWA + GitHub Gist sync)
   ========================================================= */
const APP_VERSION = 'v19（SET番号だけ表示）';
const KEY = 'eigo001', PKEY = 'eigo001_prefs', SKEY = 'eigo001_sync';
const GIST_FILE = 'eigo001-progress.json';
// 内部キーは以前のまま（自信ゼロ→自信ゼロ、忘れそう→おそらく、習得→覚えた に自動で引き継がれる）
const STATUSES = [
  { k: 'new', l: '未チェック' }, { k: 'first', l: '初見' }, { k: 'zero', l: '自信ゼロ' },
  { k: 'forget', l: 'おそらく' }, { k: 'done', l: '覚えた' }, { k: 'perfect', l: '完璧' }];
const MARKS = STATUSES.filter(s => s.k !== 'new');           // カードに並べる5つ
const isLearned = st => st === 'done' || st === 'perfect';   // 「覚えた」以上
const POS_CHIPS = [{ k: '動', l: '動詞' }, { k: '名', l: '名詞' }, { k: '形', l: '形容詞' }, { k: '副', l: '副詞' }, { k: 'other', l: 'その他' }];
const posKey = p => ['動', '名', '形', '副'].includes(p) ? p : 'other';
const FIELDS = [
  { k: 'word', l: '単語' }, { k: 'ipa', l: '発音' }, { k: 'audio', l: '音声' },
  { k: 'ja', l: '日本語訳' }, { k: 'ety', l: '語源' }, { k: 'ex', l: '例文' }];
const WORDS_FILE = 'eigo001-mywords.json', MKEY = 'eigo001_mywords';
let BASE_WORDS = [];
const GRAMMAR = window.GRAMMAR || [];

const $ = (s, el = document) => el.querySelector(s);
const now = () => Date.now();
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ymd = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const today = () => ymd(new Date());
function load(k, def) { try { return JSON.parse(localStorage.getItem(k)) || def; } catch { return def; } }

/* ---------- state ---------- */
// S = 同期されるデータ / P = 端末ごとの表示設定 / SY = 同期設定
let S = load(KEY, {});
for (const k of ['words', 'custom', 'lessons', 'log', 'memo', 'quiz', 'exq']) S[k] = S[k] || {};
const P = load(PKEY, {});
P.deviceId = P.deviceId || ('d' + Math.random().toString(36).slice(2, 9));
P.fields = P.fields || { word: 1, ipa: 1, audio: 1, ja: 1, ety: 1, ex: 1 };
P.st = P.st || {};
for (const s of STATUSES) if (P.st[s.k] === undefined) P.st[s.k] = 1;
P.src = P.src || { reg: 1, add: 1 };
P.pos = P.pos || { '動': 1, '名': 1, '形': 1, '副': 1, other: 1 };
P.day = P.day || '';
P.lv = P.lv || { b: 1, a: 1 }; // レベル：b=基礎（ターゲット1900レベル） a=それ以外
// 基：基礎単語の絞り込み（A：単語とは別に覚えておく）
P.bf = P.bf || { st: Object.fromEntries(STATUSES.map(s => [s.k, 1])), pos: { '動': 1, '名': 1, '形': 1, '副': 1, other: 1 }, lv: { A1: 1, A2: 1 } };
P.xst = P.xst || {};
for (const s of STATUSES) if (P.xst[s.k] === undefined) P.xst[s.k] = 1;
P.rate = P.rate || 0.9;
const clampGap = v => { v = Math.round(parseFloat(v) * 2) / 2; return isNaN(v) ? 1 : Math.min(30, Math.max(0, v)); };
P.gap = P.gap === undefined ? 1 : clampGap(P.gap); // 自動再生の間隔（秒）
if (P.chunk === undefined) P.chunk = true;
let SY = load(SKEY, {});
let query = '';

const savePrefs = () => localStorage.setItem(PKEY, JSON.stringify(P));
const saveSY = () => localStorage.setItem(SKEY, JSON.stringify(SY));
let syncTimer = null;
function save(noSync) {
  localStorage.setItem(KEY, JSON.stringify(S));
  if (!noSync) { clearTimeout(syncTimer); syncTimer = setTimeout(() => sync(), 4000); }
}
function bump(field, n = 1) {
  const d = today();
  S.log[d] = S.log[d] || {};
  const e = S.log[d][P.deviceId] = S.log[d][P.deviceId] || {};
  e[field] = (e[field] || 0) + n;
}
const statusOf = id => (S.words[id] && S.words[id].st) || 'new';

/* ---------- 基：基礎単語（data/basic.js。CEFR A1・A2 のうち A：単語にない語） ----------
   A：単語とは一覧も進捗も別。状態は S.words に id「b_…」で入るので、同期はそのまま効く */
const BASICS = (window.BASIC_WORDS || []).map((w, i) => ({ ipa: '', ety: '', ex: '', exJa: '', kana: '', adv: [], ...w, ...((window.BASIC_EXTRA || {})[w.id] || {}), basic: true, bi: i + 1, day: Math.floor(i / 16) + 1 }));
const BITEMS = {}, BMAP = {};
for (const w of BASICS) { BITEMS[w.id] = w; for (const k of [w.w, ...(w.v || '').split('／')]) if (k && !BMAP[k.toLowerCase()]) BMAP[k.toLowerCase()] = w; }
const isBasicPage = () => parseHash().sub === 'basic';
const FS = () => isBasicPage() ? P.bf : P; // 今の一覧の絞り込み設定

/* ---------- dictionary helpers ---------- */
// 非公開の単語データ（Gistに置く。公開リポジトリには入れない）
let MY = load(MKEY, null); // {version, updated, words:[...]}
let GLOSS = {}, WMAP = {};
function setupWords() {
  const mine = (MY && MY.words || []).map(w => ({ ...w, ex: w.ex || '', adv: w.adv || [] }));
  const mineSet = new Set(mine.map(w => w.w.toLowerCase()));
  // 公開単語の追加情報（覚え方 mn・基本の訳 ja2・基礎クラス t19）は data/extra.js
  const XT = window.WORD_EXTRA || {};
  // 非公開データに同じ単語があれば、そっちを優先
  BASE_WORDS = mine.concat((window.WORDS || []).filter(w => !mineSet.has(w.w.toLowerCase())).map(w => XT[w.id] ? { ...w, ...XT[w.id] } : w));
  GLOSS = {}; WMAP = {};
  for (const w of BASE_WORDS.concat(BASICS)) for (const a of (w.adv || [])) GLOSS[a.w.toLowerCase()] = a;
  for (const g of GRAMMAR) for (const e of g.examples) for (const a of (e.adv || [])) GLOSS[a.w.toLowerCase()] = a;
  for (const w of BASE_WORDS) WMAP[w.w.toLowerCase()] = w;
}
setupWords();
function setMyWords(data, fromRemote) {
  MY = data; localStorage.setItem(MKEY, JSON.stringify(MY));
  if (!fromRemote) { SY.wordsDirty = 1; saveSY(); }
  setupWords();
}

// おさるの教材（非公開。単語データと同じくGistに置く）
const OSARU_FILE = 'eigo001-osaru.json', OKEY = 'eigo001_osaru';
const OSARU_COURSES = [
  { id: 'gram', title: '英文法', icon: '📘', desc: '文型〜関係代名詞 ・ 章ごとの要約＋復習問題', type: 'chapters' },
  { id: 'verbs', title: '基本動詞50', icon: '🏃', desc: 'コアイメージで覚える ・ 単語帳＋小テスト', type: 'cards', pos: '動詞' },
  { id: 'preps', title: '前置詞44', icon: '🧭', desc: '本当の意味をイメージで ・ 単語帳＋小テスト', type: 'cards', pos: '前置詞' },
  { id: 'idioms', title: '英熟語100', icon: '🧩', desc: '熟語＋例文100個 ・ 単語帳＋小テスト', type: 'cards', pos: '熟語' },
  { id: 'roots', title: '語源', icon: '🌱', desc: '接頭辞・語根で語彙を増やす ・ 要約＋復習問題', type: 'chapters' },
  { id: 'koukou', title: '高校英語', icon: '🎓', desc: '仮定法・関係詞・分詞構文・比較の発展', type: 'chapters' }];
let OS = load(OKEY, null); // {version, updated, courses:{gram:{chapters:[...]}, verbs:{items:[...]}, ...}}
let OITEMS = {};           // 単語帳形式の項目 id → item
function setupOsaru() {
  OITEMS = {};
  for (const c of OSARU_COURSES) for (const it of osaruItems(c.id)) OITEMS[it.id] = it;
}
function osaruCourse(cid) { return (OS && OS.courses && OS.courses[cid]) || null; }
function osaruChapters(cid) { const c = osaruCourse(cid); return (c && c.chapters) || []; }
function osaruItems(cid) {
  const c = osaruCourse(cid), meta = OSARU_COURSES.find(x => x.id === cid);
  return ((c && c.items) || []).map((it, i) => ({ ...it, pos: it.pos || meta.pos, ety: it.core || it.ety || '', etyLabel: it.core ? 'コア' : '語源',
    adv: it.adv || [], osaru: cid, oi: i + 1 }));
}
setupOsaru();
function setOsaru(data, fromRemote) {
  OS = data; localStorage.setItem(OKEY, JSON.stringify(OS));
  if (!fromRemote) { SY.osaruDirty = 1; saveSY(); }
  setupOsaru();
}
const findWord = id => OITEMS[id] || BITEMS[id] || allWords().find(x => x.id === id);

// 例文解説（キクタン分は非公開：Gistに置く。量が多いので端末内は IndexedDB に保存）
const EXPLAIN_FILE = 'eigo001-explain.json';
let EXPL = null; // {version, updated, explain:{id:{...}}}
const idb = (() => {
  let dbp = null;
  const open = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('eigo001', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const tx = (mode, fn) => open().then(db => new Promise((res, rej) => {
    const t = db.transaction('kv', mode), q = fn(t.objectStore('kv'));
    t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error);
  }));
  return { get: k => tx('readonly', s => s.get(k)), set: (k, v) => tx('readwrite', s => s.put(v, k)) };
})();
const explainReady = ('indexedDB' in window ? idb.get('explain') : Promise.resolve(null))
  .then(d => { if (d && d.explain) EXPL = d; }).catch(() => {});
function setExplain(data, fromRemote) {
  EXPL = data;
  if ('indexedDB' in window) idb.set('explain', data).catch(e => console.error(e));
  if (!fromRemote) { SY.explainDirty = 1; saveSY(); }
}
const getExp = id => (EXPL && EXPL.explain && EXPL.explain[id]) || (window.EXPLAIN || {})[id] || null;
const explainCount = () => Object.keys((EXPL && EXPL.explain) || {}).length + Object.keys(window.EXPLAIN || {}).length;
// 要チェックは「例文の重要ポイント1つ」ごと。キーは "単語ID#ポイント番号"
const exqOn = key => !!(S.exq[key] && S.exq[key].on);
const exqAny = id => Object.keys(S.exq).some(k => k.startsWith(id + '#') && S.exq[k].on);
const xstOf = key => (S.exq[key] && S.exq[key].st) || 'new';
function setExq(key, patch) {
  const cur = S.exq[key] || { on: 0, st: 'new' };
  S.exq[key] = { ...cur, ...patch, t: now() };
  save();
}

function customList() {
  return Object.entries(S.custom).filter(([, c]) => !c.del).map(([id, c]) => ({
    id, w: c.w, pos: '追加', ipa: '', ja: c.ja || '（意味未入力）', ety: c.note || '', etyLabel: 'メモ',
    ex: c.ex || '', exJa: c.exJa || '', kana: '', adv: [], added: true, src: c.src || ''
  }));
}
function allWords() { return BASE_WORDS.concat(customList()); }
function customByWord(w) {
  w = w.toLowerCase();
  for (const [id, c] of Object.entries(S.custom)) if (!c.del && c.w.toLowerCase() === w) return { id, ...c };
  return null;
}
function lemmas(w) {
  w = w.toLowerCase().replace(/’/g, "'");
  const out = [w, w.replace(/'s$/, ''), w.replace(/n't$/, ''), w.replace(/ies$/, 'y'), w.replace(/es$/, ''), w.replace(/s$/, ''),
    w.replace(/ied$/, 'y'), w.replace(/ed$/, ''), w.replace(/d$/, ''), w.replace(/ing$/, ''), w.replace(/ing$/, 'e'),
    w.replace(/(\w)\1(ed|ing)$/, '$1'), w.replace(/er$/, ''), w.replace(/est$/, ''), w.replace(/ly$/, '')];
  return [...new Set(out)].filter(Boolean);
}
function lookup(w) {
  for (const c of lemmas(w)) {
    if (WMAP[c]) return { type: 'reg', e: WMAP[c], base: c };
    const cu = customByWord(c); if (cu) return { type: 'add', e: cu, base: c };
    if (BMAP[c]) return { type: 'basic', e: BMAP[c], base: c };
  }
  for (const c of lemmas(w)) if (GLOSS[c]) return { type: 'gloss', e: GLOSS[c], base: c };
  return null;
}
const HEAD_SKIP = new Set(['a', 'an', 'the', 'one', "one's", 'oneself', 'sb', 'sth', 'be', 'to', 'of']);
const IRREG = { go: 'went gone', come: 'came', get: 'got gotten', take: 'took taken', run: 'ran', bring: 'brought', keep: 'kept', leave: 'left',
  see: 'saw seen', hold: 'held', break: 'broke broken', make: 'made', give: 'gave given', grow: 'grew grown', know: 'knew known', think: 'thought',
  tell: 'told', say: 'said', speak: 'spoke spoken', hear: 'heard', feel: 'felt', catch: 'caught', build: 'built', become: 'became', have: 'had has',
  drive: 'drove driven', spread: 'spread', carry: 'carried', fall: 'fell fallen', stand: 'stood', find: 'found', set: 'set', put: 'put', cut: 'cut' };
const irregular = (tok, base) => !!IRREG[base] && IRREG[base].split(' ').includes(tok);
function isHead(tok, hw) {
  hw = hw.toLowerCase();
  if (/\s/.test(hw)) { // 熟語：構成する語それぞれでハイライト（冠詞などは除く）
    const parts = hw.split(/\s+/).filter(p => !HEAD_SKIP.has(p) && /^[a-z']+$/.test(p));
    if (!parts.length) parts.push(...hw.split(/\s+/));
    return parts.some(p => isHead(tok, p));
  }
  if (irregular(tok, hw)) return true;
  if (hw.length <= 3) return [hw, hw + 's', hw + 'es', hw + 'ing', hw + 'ed', hw + hw.slice(-1) + 'ing', hw + hw.slice(-1) + 'ed'].includes(tok); // up/on/go などは誤爆しやすいので厳密に
  if (tok === hw) return true;
  const stem = hw.length > 3 ? hw.replace(/(e|y)$/, '') : hw;
  return tok.startsWith(stem) && tok.length <= hw.length + 4;
}

/* ---------- sentence rendering ---------- */
function sentenceHTML(text, hw, adv) {
  const advSet = new Set((adv || []).map(a => a.w.toLowerCase()));
  return String(text).split(/([A-Za-z]+(?:['’][A-Za-z]+)*)/).map((p, i) => {
    if (i % 2 === 0) return esc(p).replace(/\s\/\s?/g, ' <span class="slash">/</span> ');
    const lw = p.toLowerCase();
    let cls = 'tok';
    if (hw && isHead(lw, hw)) cls += ' hw';
    else if (advSet.has(lw)) cls += ' adv';
    else if (customByWord(lw) || (lemmas(lw).some(l => customByWord(l)))) cls += ' added';
    return `<span class="${cls}" data-w="${esc(p)}">${esc(p)}</span>`;
  }).join('');
}
function exBlock(ctx, { en, ja, kana, hw, adv, showJa = true }) {
  return `<div class="exbox" data-ctx="${esc(ctx)}">
    <div class="ex">${sentenceHTML(en, hw, adv)}</div>
    ${showJa && ja ? `<div class="exja">${esc(ja)}</div>` : ''}
    ${kana ? `<div class="kana hidden">${esc(kana)}</div>` : ''}
    <div class="exctl">
      <button class="btn sm" data-act="say" data-text="${esc(en.replace(/\s\/\s?/g, ' '))}">🔊 例文</button>
      ${kana ? `<button class="btn sm" data-act="kana">カタカナ</button>` : ''}
      ${ctx.startsWith('w:') && getExp(ctx.slice(2)) ? `<button class="btn sm xbtn ${exqAny(ctx.slice(2)) ? 'on' : ''}" data-act="expl" data-eid="${esc(ctx.slice(2))}">例文解説${exqAny(ctx.slice(2)) ? ' ☑' : ''}</button>` : ''}
      ${!showJa && ja ? `<button class="btn sm" data-act="tr">訳</button><div class="exja hidden">${esc(ja)}</div>` : ''}
    </div></div>`;
}
function ctxData(ctx) {
  const [t, id, idx] = ctx.split(':');
  if (t === 'w') { const w = findWord(id); return w && { en: w.ex, ja: w.exJa, adv: w.adv, src: `単語「${w.w}」の例文` }; }
  if (t === 'g') { const g = GRAMMAR.find(x => x.id === id); const e = g && g.examples[+idx]; return e && { en: e.en, ja: e.ja, adv: e.adv, src: `${g.title}` }; }
  if (t === 'o') { const ch = findChapter(id); const e = ch && ch.c.examples[+idx]; return e && { en: e.en, ja: e.ja, adv: e.adv, src: `おさる：${ch.c.title}` }; }
  return null;
}

/* ---------- speech ---------- */
let voice = null;
function pickVoice() {
  if (!('speechSynthesis' in window)) return;
  const all = speechSynthesis.getVoices();
  const us = all.filter(v => /^en[-_]US/i.test(v.lang));
  voice = us.find(v => /Samantha|Google US|Aria|Jenny|Ava|Zira/i.test(v.name)) || us[0] || all.find(v => /^en/i.test(v.lang)) || null;
  const ja = all.filter(v => /^ja/i.test(v.lang));
  jaVoice = ja.find(v => /Kyoko|Nanami|Google 日本語|Haruka/i.test(v.name)) || ja[0] || null;
}
let jaVoice = null;
if ('speechSynthesis' in window) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }
function speak(text) {
  if (!('speechSynthesis' in window)) return toast('この端末は音声読み上げ非対応みたい');
  apStop();
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'en-US'; if (voice) u.voice = voice; u.rate = P.rate;
  speechSynthesis.speak(u);
}

/* ---------- toast / sheet ---------- */
let toastT;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 2200); }
function openSheet(html) { const s = $('#sheet'); $('.sheet-body', s).innerHTML = html; s.classList.remove('hidden'); s.setAttribute('aria-hidden', 'false'); }
function closeSheet() { const s = $('#sheet'); s.classList.add('hidden'); s.setAttribute('aria-hidden', 'true'); if (pendingRender && !inQuiz()) { pendingRender = false; if ($('#wlist')) renderWordList(); else if ($('#xlist')) renderExqList(); else render(); } }
const inQuiz = () => parseHash().parts.includes('quiz');
const sheetOpen = () => !$('#sheet').classList.contains('hidden');

/* =========================================================
   Router / render
   ========================================================= */
const app = $('#app');
function parseHash() { const parts = (location.hash.slice(1) || 'study').split('/').map(decodeURIComponent); const [tab = 'study', sub = '', id = ''] = parts; return { tab, sub, id, parts }; }
function render() {
  const r = parseHash();
  document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === r.tab));
  if (r.tab === 'progress') return renderProgress();
  if (r.sub === 'osaru') return renderOsaru(r.parts.slice(2));
  if (r.sub === 'words' || r.sub === 'basic') return renderWords();
  if (r.sub === 'grammar') return r.id ? renderLesson(r.id) : renderGrammar();
  if (r.sub === 'speaking') return renderSoon();
  renderEntrance();
}
let lastList = '';
window.addEventListener('hashchange', () => {
  apStop();
  const r = parseHash(), list = r.sub === 'words' || r.sub === 'basic' ? r.sub : (curCardCourse() ? 'o:' + r.parts[2] : '');
  if (list && list !== lastList) query = ''; // 単語帳を切り替えたら検索語をリセット
  if (list) lastList = list;
  render(); window.scrollTo(0, 0);
});

/* ---------- 自動再生 ----------
   表示項目の「単語・日本語訳・例文」のチェックで読み上げ内容が変わる
   ※「→1秒→」の秒数は自動再生ボタン横の入力欄（P.gap）で変えられる
   単語のみ        : 単語 →1秒→ 次
   単語＋日本語訳  : 単語 →1秒→ 日本語 →1秒→ 次
   単語＋訳＋例文  : 単語 →1秒→ 日本語 → 例文 → 例文の訳 →1秒→ 次
   単語＋例文      : 単語 →1秒→ 例文 →1秒→ 次                      */
let AP = null, apSeq = 0; // AP = { list, i, token }。tokenは再生ごとに一意（古いループを確実に止める）
const wait = ms => new Promise(r => setTimeout(r, ms));
function cleanJa(s) {
  return String(s || '')
    .replace(/（[動名形副代前接限助数間不]）/g, '').replace(/／/g, '、')  // 品詞の印
    .replace(/\d+\.\s*/g, '')                          // 1. 2.
    .replace(/[（(][^）)]*[A-Za-z][^）)]*[）)]/g, '')   // （⇔fail）（to ...）など英字入りの括弧
    .replace(/～/g, '').replace(/［/g, '、').replace(/］/g, '')
    .replace(/\.{2,}|…/g, '').replace(/\s+/g, ' ').trim();
}
// 1回しゃべる。結果 'ok'／'fail'（すぐエラーや一瞬で終わった＝鳴らなかった）
function sayOnce(text, lang) {
  return new Promise(res => {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang;
    if (lang === 'en-US') { if (voice) u.voice = voice; u.rate = P.rate; }
    else { if (jaVoice) u.voice = jaVoice; u.rate = 1.05; }
    const t0 = performance.now();
    let done = false; const fin = r => { if (!done) { done = true; res(r); } };
    u.onend = () => fin(performance.now() - t0 < 120 ? 'fail' : 'ok');
    u.onerror = e => fin(e && (e.error === 'interrupted' || e.error === 'canceled') ? 'stop' : 'fail');
    setTimeout(() => fin('ok'), 4000 + text.length * 300); // 端末によってonendが来ない時の保険
    if (speechSynthesis.paused) speechSynthesis.resume();   // iPhoneで勝手に一時停止状態になることがある
    speechSynthesis.speak(u);
  });
}
// 間が空いた後に音声エンジンが寝ていて1回目が鳴らずに飛ばされることがあるので、その時だけもう1回
async function say(text, lang) {
  if (!text) return;
  if (await sayOnce(text, lang) === 'fail' && AP) { speechSynthesis.cancel(); await wait(150); if (AP) await sayOnce(text, lang); }
}
/* 自動再生中の「無音の間」に音声出力が眠らないようにする
   （間隔を2秒以上にすると、Bluetoothイヤホンや iPhone のスピーカーが省電力で切れて、
     次の読み上げの頭が欠けたり飛んだりする → 聞こえない程度のごく小さな音を流し続けて起こしておく） */
let keepCtx = null, keepNode = null;
function keepAwakeOn() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
    if (!keepCtx) keepCtx = new AC();
    if (keepCtx.state === 'suspended') keepCtx.resume();
    if (keepNode) return;
    const len = keepCtx.sampleRate * 2, buf = keepCtx.createBuffer(1, len, keepCtx.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * 0.0004; // -68dB 程度のごく小さなノイズ（耳には聞こえない）
    const src = keepCtx.createBufferSource(); src.buffer = buf; src.loop = true;
    src.connect(keepCtx.destination); src.start();
    keepNode = src;
  } catch (e) { console.warn(e); }
}
/* 自動再生中は画面を消さない（Screen Wake Lock）
   スマホは画面が消えるとブラウザの読み上げが止まり、そのまま再生が止まってしまう。
   ロックは画面を切り替えると自動で外れるので、戻ってきたら取り直す */
let wakeLock = null;
async function screenOn() {
  try {
    if (!('wakeLock' in navigator) || wakeLock || document.visibilityState !== 'visible') return;
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
    if (!AP) screenOff(); // 取得中に停止された場合
  } catch (e) { console.warn('wakeLock', e); }
}
function screenOff() {
  const l = wakeLock; wakeLock = null;
  if (l) l.release().catch(() => { });
}
// 画面が消えた・アプリを切り替えた後に戻ってきたら、今の単語から再生し直す
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !AP) return;
  screenOn(); keepAwakeOn();
  AP.token = ++apSeq; speechSynthesis.cancel();
  setTimeout(() => { if (AP) apRun(AP.token); }, 300);
});
function keepAwakeOff() {
  try { if (keepNode) { keepNode.stop(); keepNode.disconnect(); } } catch { }
  keepNode = null;
  if (keepCtx && keepCtx.state === 'running') keepCtx.suspend().catch(() => { });
}
function apStart() {
  if (!('speechSynthesis' in window)) return toast('この端末は音声読み上げ非対応みたい');
  const f = P.fields;
  if (!f.word && !f.ja && !f.ex) return toast('表示項目の「単語・日本語訳・例文」のどれかにチェックを入れてね');
  const list = filteredWords();
  if (!list.length) return toast('再生する単語がない');
  AP = { list, i: apStartIndex(list), token: ++apSeq };
  speechSynthesis.cancel();
  keepAwakeOn(); // ボタンを押した瞬間（ユーザー操作中）に起動しないと iPhone では鳴らせない
  screenOn();    // 再生中は画面を消さない（画面が消えると読み上げが止まるため）
  apBar(); apRun(AP.token);
}
// どこから再生するか
// ① 止めた単語のカードが画面内にあれば、その単語から再開
// ② なければ、絞り込みバーの下に見えている一番上のカードから
//    （再生中に状態を変えて今の絞り込みから外れたカードは飛ばして、次のカードを探す。
//      以前は見つからないと先頭に戻っていた）
let apLastId = null;
function apStartIndex(list) {
  const idx = new Map(list.map((w, k) => [w.id, k]));
  const barBottom = (() => { const b = $('#fbar'); return b ? b.getBoundingClientRect().bottom : 0; })();
  const inView = el => { const r = el.getBoundingClientRect(); return r.bottom > barBottom + 8 && r.top < innerHeight - 40; };
  if (apLastId && idx.has(apLastId)) {
    const el = app.querySelector(`.wcard[data-id="${CSS.escape(apLastId)}"]`);
    if (el && inView(el)) return idx.get(apLastId);
  }
  const cards = [...app.querySelectorAll('.wcard')];
  const k0 = cards.findIndex(inView);
  if (k0 < 0) return 0;
  for (let k = k0; k < cards.length; k++) if (idx.has(cards[k].dataset.id)) return idx.get(cards[k].dataset.id);
  for (let k = k0 - 1; k >= 0; k--) if (idx.has(cards[k].dataset.id)) return idx.get(cards[k].dataset.id);
  return 0;
}
function apStop() {
  if (!AP) return;
  if (AP.list[AP.i]) apLastId = AP.list[AP.i].id;
  AP = null; speechSynthesis.cancel(); keepAwakeOff(); screenOff();
  app.querySelectorAll('.wcard.playing').forEach(c => c.classList.remove('playing'));
  const b = $('#apbar'); if (b) b.remove();
  const btn = $('#apbtn'); if (btn) { btn.textContent = '▶ 自動再生'; btn.classList.remove('primary'); }
}
function apGo(delta) {
  if (!AP) return;
  AP.i = Math.min(AP.list.length - 1, Math.max(0, AP.i + delta));
  AP.token = ++apSeq; speechSynthesis.cancel();
  apRun(AP.token);
}
function apBar() {
  let b = $('#apbar');
  if (!b) { b = document.createElement('div'); b.id = 'apbar'; b.className = 'apbar'; document.body.appendChild(b); }
  const w = AP.list[AP.i];
  b.innerHTML = `<button class="icon-btn" data-act="apprev" title="前へ">⏮</button>
    <div class="apinfo"><b>${esc(w.w)}</b><span>${AP.i + 1} / ${AP.list.length}${w.dayLabel ? ' ・ ' + esc(w.dayLabel) : ''}</span></div>
    <button class="icon-btn" data-act="apnext" title="次へ">⏭</button>
    <button class="btn sm primary" data-act="apstop">■ 停止</button>`;
  const btn = $('#apbtn'); if (btn) { btn.textContent = '■ 停止'; btn.classList.add('primary'); }
}
function apMark(w) {
  app.querySelectorAll('.wcard.playing').forEach(c => c.classList.remove('playing'));
  const el = app.querySelector(`.wcard[data-id="${CSS.escape(w.id)}"]`);
  if (el) { el.classList.add('playing'); el.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
  apBar();
}
async function apRun(token) {
  const alive = () => AP && AP.token === token;
  while (alive() && AP.i < AP.list.length) {
    const w = AP.list[AP.i], f = P.fields;
    apMark(w);
    let spoke = false;
    if (f.word) { await say(w.w, 'en-US'); spoke = true; }
    if (!alive()) return;
    if (f.ja && w.ja) {
      if (spoke) await wait(P.gap * 1000); if (!alive()) return;
      await say(cleanJa(w.ja), 'ja-JP'); spoke = true; if (!alive()) return;
      if (f.ex && w.ex) {                      // 日本語のすぐ後に例文＆訳
        await say(w.ex, 'en-US'); if (!alive()) return;
        if (w.exJa) await say(w.exJa, 'ja-JP');
      }
    } else if (f.ex && w.ex) {
      if (spoke) await wait(P.gap * 1000); if (!alive()) return;
      await say(w.ex, 'en-US');
    }
    if (!alive()) return;
    await wait(P.gap * 1000);
    if (!alive()) return;
    AP.i++;
  }
  if (alive()) { apStop(); toast('自動再生おわり'); }
}

/* ---------- entrance ---------- */
function renderEntrance() {
  const ws = allWords(), done = ws.filter(w => isLearned(statusOf(w.id))).length;
  const gd = GRAMMAR.filter(g => S.lessons[g.id] && S.lessons[g.id].done).length;
  const pct = (a, b) => b ? Math.round(a / b * 100) : 0;
  const bd = BASICS.filter(w => isLearned(statusOf(w.id))).length;
  app.innerHTML = `<div class="entrance">
    <button class="door basic" data-go="study/basic"><div class="big">基</div><h3><span class="kb">基礎</span>単語</h3>
      <div class="muted small">中学〜高校はじめのレベル（CEFR A1・A2） ・ A：単語にない語</div>
      <div class="muted small">覚えた以上 ${bd} / ${BASICS.length} 語（${pct(bd, BASICS.length)}%）</div>
      <div class="meter"><i style="width:${pct(bd, BASICS.length)}%"></i></div></button>
    <button class="door" data-go="study/words"><div class="big">A</div><h3>単語</h3>
      <div class="muted small">Basic 4000語レベル ・ 発音／音声／語源／例文</div>
      <div class="muted small">覚えた以上 ${done} / ${ws.length} 語（${pct(done, ws.length)}%）</div>
      <div class="meter"><i style="width:${pct(done, ws.length)}%"></i></div></button>
    <button class="door" data-go="study/grammar"><div class="big">B</div><h3>文法・フレーズ</h3>
      <div class="muted small">初級から順番に ・ スラッシュリーディング対応</div>
      <div class="muted small">完了 ${gd} / ${GRAMMAR.length} レッスン（${pct(gd, GRAMMAR.length)}%）</div>
      <div class="meter"><i style="width:${pct(gd, GRAMMAR.length)}%"></i></div></button>
    <button class="door soon" data-go="study/speaking"><div class="big">C</div><h3>スピーキング</h3>
      <div class="muted small">近日公開！乞うご期待！</div><div class="meter"><i style="width:0"></i></div></button>
    <button class="door osaru" data-go="study/osaru"><div class="big">🐵</div><h3>おさるの教材</h3>
      <div class="muted small">英文法・基本動詞・前置詞・熟語・語源・高校英語 ・ 要約＋復習問題</div>
      ${(() => { const t = OSARU_COURSES.map(courseStats).reduce((s, x) => ({ a: s.a + x.done, b: s.b + x.total }), { a: 0, b: 0 });
        return OS ? `<div class="muted small">クリア・覚えた ${t.a} / ${t.b}（${pct(t.a, t.b)}%）</div><div class="meter"><i style="width:${pct(t.a, t.b)}%"></i></div>`
                  : '<div class="muted small">教材データ未読み込み</div><div class="meter"><i style="width:0"></i></div>'; })()}</button>
  </div>`;
}
function renderSoon() {
  app.innerHTML = `<div class="crumb"><button class="icon-btn" data-go="study">←</button><h2>C：スピーキング</h2></div>
  <div class="card soon-hero"><div class="big">🎤</div><h2>近日公開！</h2><p class="muted">乞うご期待！</p></div>`;
}

/* ---------- A: words ---------- */
// No指定の解釈：「200」→200番だけ、「200～」→200番以降、「～300」→300番まで、「200～300」→その範囲
// 全角数字・「〜 ~ - ー」なども可。先頭の「No.」はあってもなくてもOK
function parseNoQuery(q) {
  const s = q.replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/^no\.?\s*/i, '').replace(/\s+/g, '');
  const m = s.match(/^(\d*)([～〜~\-－ー−–—]?)(\d*)$/);
  if (!m || (!m[1] && !m[3])) return null;
  const a = m[1] ? +m[1] : null, b = m[3] ? +m[3] : null;
  if (!m[2]) return { min: a, max: a };        // 単独の番号
  return { min: a ?? 1, max: b ?? Infinity };   // 範囲
}
// 今見ている単語帳（おさるの単語帳形式コースなら、そのコースID）
function curCardCourse() {
  const r = parseHash();
  if (r.sub !== 'osaru') return null;
  const m = OSARU_COURSES.find(c => c.id === r.parts[2] && c.type === 'cards');
  return m && !r.parts[3] ? m : null;
}
// 「SET番号つきだけ」にチェックがあれば、ほかの絞り込みに加えて SET した単語だけに絞る
function filteredWords() {
  const list = baseFilteredWords(), set = seqOnly() && new Set(P.seq[seqKey()]);
  return set ? list.filter(w => set.has(w.id)) : list;
}
function baseFilteredWords() {
  const q = query.trim().toLowerCase();
  const nq = q ? parseNoQuery(q) : null;
  const oc = curCardCourse();
  if (oc) return osaruItems(oc.id).filter(w => P.st[statusOf(w.id)] &&
    (!q || (nq ? (w.oi >= Math.min(nq.min, nq.max) && w.oi <= Math.max(nq.min, nq.max)) : (w.w.toLowerCase().includes(q) || (w.ja || '').includes(q)))));
  if (isBasicPage()) { const f = P.bf; return BASICS.filter(w => f.st[statusOf(w.id)] && f.lv[w.lv] && (!f.day || String(w.day) === f.day) && w.pos.split('・').some(p => f.pos[posKey(p)]) &&
    (!q || (nq ? (w.bi >= Math.min(nq.min, nq.max) && w.bi <= Math.max(nq.min, nq.max))
                : (w.w.toLowerCase().includes(q) || (w.v || '').toLowerCase().includes(q) || w.ja.includes(q))))); }
  return allWords().filter(w => P.st[statusOf(w.id)] && P.src[w.added ? 'add' : 'reg'] && P.pos[posKey(w.pos)] && P.lv[w.t19 ? 'b' : 'a'] &&
    (!P.day || String(w.day) === P.day) &&
    (!q || (nq ? (w.no && w.no >= Math.min(nq.min, nq.max) && w.no <= Math.max(nq.min, nq.max))
                : (w.w.toLowerCase().includes(q) || (w.ja || '').includes(q)))));
}
function statusButtons(st, added) {
  return `<div class="wst">${MARKS.map(s => `<button data-act="st" data-st="${s.k}" class="${st === s.k ? 'on' : ''}">${s.l}</button>`).join('')}
    ${added ? `<button data-act="editc" title="編集">✎</button>` : ''}</div>`;
}
// 基本の訳：単語帳に載っていない代表的な訳（色を分けて表示）
const ja2HTML = w => w && w.ja2 ? `<div class="wja2"><span class="ja2lbl">基本の訳</span>${esc(w.ja2)}</div>` : '';

/* ---------- 覚え方（おもしろ・こじつけ） ----------
   単語データの mn に入れる（キクタン分は非公開の eigo-mywords.json の中）
   mn = { g:こじつけ, s:場面, alt:[[こじつけ,場面],...], best:イチオシ・語源, ex:[英文,訳], pts:[ポイント,...] } */
const getMn = w => (w && w.mn && w.mn.g) ? w.mn : null;
function mnBtn(w) {
  if (!w || w.osaru || w.basic) return '';
  const on = !!getMn(w);
  return `<button class="mn-btn ${on ? 'on' : ''}" data-act="mn" data-mid="${esc(w.id)}" title="${on ? '覚え方を見る' : '覚え方はまだない'}">覚え方</button>`;
}
function openMn(id) {
  const w = findWord(id), m = getMn(w);
  if (!m) return toast('この単語の覚え方はまだない');
  openSheet(`<div class="mnp" data-wid="${esc(w.id)}">
    <div class="wmeta">覚え方${w.no ? ` ・ No.${String(w.no).padStart(5, '0')}` : ''}${w.dayLabel ? ` ・ ${esc(w.dayLabel)}` : ''}</div>
    <h3>${esc(w.w)} <span class="wpos">${esc(w.pos)}</span> ${illBtn(w)}
      <button class="icon-btn" data-act="say" data-text="${esc(w.w)}">🔊</button></h3>
    ${w.ipa ? `<div class="wipa">${esc(w.ipa)}</div>` : ''}
    <div class="wja">${esc(w.ja)}</div>${ja2HTML(w)}
    <div class="mn-main"><div class="mn-g">${esc(m.g)}</div>${m.s ? `<div class="mn-s">${esc(m.s)}</div>` : ''}</div>
    ${(m.alt || []).length ? `<h4>他にもこじつけるなら</h4><ul class="mn-alt">${m.alt.map(a => `<li><b>${esc(a[0])}</b>${a[1] ? `<br><span class="muted">${esc(a[1])}</span>` : ''}</li>`).join('')}</ul>` : ''}
    ${m.best ? `<h4>イチオシ・語源</h4><p>${esc(m.best)}</p>` : ''}
    ${m.ex && m.ex[0] ? `<h4>例文</h4><ul class="xex"><li>${sayBtn(m.ex[0])}<span><b>${esc(m.ex[0])}</b><br><span class="muted">${esc(m.ex[1] || '')}</span></span></li></ul>` : ''}
    ${(m.pts || []).length ? `<h4>ポイント</h4><ul class="mn-pts">${m.pts.map(p => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}
  </div>`);
}

/* ---------- 絞り込み連番 ----------
   ふだん：今の絞り込み結果に上から 1,2,3… を振る
   SET中 ：SETを押した瞬間の並びで番号を固定（状態を変えて一覧から消えても、残りの番号は変わらない）
   単語帳ごと（A単語／おさるの各単語帳）に端末内で保存 */
P.seq = P.seq || {};
P.seqOnly = P.seqOnly || {}; // SET番号つきだけ表示（単語帳ごと）
const seqOnly = () => !!(P.seq[seqKey()] && P.seqOnly[seqKey()]);
const seqKey = () => { const oc = curCardCourse(); return oc ? 'o:' + oc.id : isBasicPage() ? 'basic' : 'words'; };
let SEQNO = new Map(), SEQSET = false;
function seqToggle() {
  const k = seqKey();
  if (P.seq[k]) { delete P.seq[k]; delete P.seqOnly[k]; toast('連番のSETを解除した'); }
  else {
    const ids = filteredWords().map(w => w.id);
    if (!ids.length) return toast('SETする単語がない');
    P.seq[k] = ids; toast(`${ids.length}語に連番をSETした`);
  }
  savePrefs(); renderWordList();
}

function wordCard(w) {
  const f = P.fields, st = statusOf(w.id), n = SEQNO.get(w.id);
  const lvTag = w.t19 ? `<span class="lvtag" title="基礎クラス（ターゲット1900レベル）">基礎</span>` : '';
  const meta = w.no ? `No.${String(w.no).padStart(5, '0')}${w.dayLabel ? ` ・ ${esc(w.dayLabel)}` : ''}${lvTag}`
             : w.basic ? `No.${String(w.bi).padStart(5, '0')} ・ Day ${w.day} ・ ${w.lv}${w.v ? ` ・ 別の書き方：${esc(w.v)}` : ''}`
             : w.osaru ? `No.${w.oi}${w.group ? ` ・ ${esc(w.group)}` : ''}` : lvTag;
  return `<article class="card wcard ${isLearned(st) ? 'done' : ''}" data-id="${esc(w.id)}">
   ${meta || n ? `<div class="wtop"><span class="wmeta">${meta}</span>${n ? `<span class="seqno ${SEQSET ? 'set' : ''}" title="${SEQSET ? '絞り込み連番（SET中）' : '絞り込み連番'}">${n}</span>` : ''}</div>` : ''}
   <div class="whead">
     <input type="checkbox" data-act="done" ${isLearned(st) ? 'checked' : ''} title="覚えたにする">
     ${f.word ? `<button class="wword" data-act="wpop" title="タップで意味・例文">${esc(w.w)}</button><span class="wpos">${esc(w.pos)}</span>`
              : `<button class="wword muted" data-act="wpop">？？？</button>`}
     ${illBtn(w)}${mnBtn(w)}
     ${f.ipa && w.ipa ? `<span class="wipa">${esc(w.ipa)}</span>` : '<span class="wipa"></span>'}
     ${w.added ? `<span class="wtag">追加</span>` : ''}
     ${f.audio ? `<button class="icon-btn" data-act="say" data-text="${esc(w.w)}" title="発音を再生">🔊</button>` : ''}
   </div>
   ${statusButtons(st, w.added)}
   ${f.ja ? `<div class="wja">${esc(w.ja)}</div>${ja2HTML(w)}` : ''}
   ${f.ety && w.ety ? `<div class="wety"><b>${w.etyLabel || '語源'}</b>${esc(w.ety)}</div>` : ''}
   ${f.ex && w.ex ? exBlock('w:' + w.id, { en: w.ex, ja: w.exJa, kana: w.kana, hw: w.w, adv: w.adv, showJa: !!f.ja }) : ''}
  </article>`;
}
function dayOptions() {
  const m = new Map();
  for (const w of isBasicPage() ? BASICS : BASE_WORDS) if (w.day && !m.has(w.day)) m.set(w.day, w.dayLabel || `Day ${w.day}`);
  return [...m.entries()].sort((a, b) => a[0] - b[0]);
}
function renderWords(oc) {
  const chk = (k, l) => `<label class="chk"><input type="checkbox" data-act="fld" data-k="${k}" ${P.fields[k] ? 'checked' : ''}>${l}</label>`;
  const bs = !oc && isBasicPage(), F = FS(); // bs=基：基礎単語
  const fl = oc ? FIELDS.map(f => f.k === 'ety' ? { ...f, l: 'コア' } : f) : FIELDS;
  app.innerHTML = `
  ${oc ? `<div class="crumb"><button class="icon-btn" data-go="study/osaru">←</button><h2>${oc.icon} ${esc(oc.title)}</h2></div>
    ${osaruSetsHTML(oc)}`
  : `<div class="crumb"><button class="icon-btn" data-go="study">←</button><h2>${bs ? '基：基礎単語' : 'A：単語'}</h2>
    <span style="margin-left:auto" class="row">
      <button class="btn sm pc-only" data-act="xlsx" title="今の絞り込み結果を Excel で保存">⤓ Excel出力</button>
      ${bs ? '' : '<button class="btn sm" data-act="bulk">＋ まとめて追加</button>'}
    </span></div>`}
  <div class="filterbar collapsed" id="fbar">
    <div class="frow"><span class="lbl">表示項目</span>${fl.map(f => chk(f.k, f.l)).join('')}</div>
    ${oc ? '' : `<div class="frow"><span class="lbl">品詞</span>${POS_CHIPS.map(p => `<button class="chip ${F.pos[p.k] ? 'on' : ''}" data-act="posf" data-k="${p.k}">${p.l}</button>`).join('')}
      ${dayOptions().length ? `<select id="dayf" class="daysel"><option value="">Day：すべて</option>${dayOptions().map(([d, l]) => `<option value="${d}" ${F.day === String(d) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>` : ''}</div>`}
    <div class="frow opt"><span class="lbl">状態</span>${STATUSES.map(s => `<button class="chip ${F.st[s.k] ? 'on' : ''}" data-act="stf" data-k="${s.k}">${s.l}</button>`).join('')}</div>
    ${bs ? `<div class="frow opt"><span class="lbl">レベル</span>${['A1', 'A2'].map(k => `<button class="chip ${F.lv[k] ? 'on' : ''}" data-act="lvf" data-k="${k}">${k === 'A1' ? 'A1（やさしい）' : 'A2（少し上）'}</button>`).join('')}</div>` : ''}
    ${oc || bs ? '' : `<div class="frow opt"><span class="lbl">レベル</span>
      <button class="chip ${P.lv.b ? 'on' : ''}" data-act="lvf" data-k="b">基礎（ターゲット1900）</button>
      <button class="chip ${P.lv.a ? 'on' : ''}" data-act="lvf" data-k="a">それ以外</button></div>`}
    ${oc || bs ? '' : `<div class="frow opt"><span class="lbl">種類</span>
      <button class="chip ${P.src.reg ? 'on' : ''}" data-act="srcf" data-k="reg">登録単語</button>
      <button class="chip ${P.src.add ? 'on' : ''}" data-act="srcf" data-k="add">追加単語</button></div>`}
    <div class="frow"><button class="btn sm ${AP ? 'primary' : ''}" id="apbtn" data-act="aptoggle" style="flex:none">${AP ? '■ 停止' : '▶ 自動再生'}</button>
      <label class="apgap" title="自動再生の間隔（秒）"><input type="number" id="apgap" min="0" max="30" step="0.5" inputmode="decimal" value="${P.gap}">秒</label>
      <input type="search" id="q" placeholder="${oc ? '単語・意味・No（例 1～10）' : '単語・意味・No（例 200～300）'}" value="${esc(query)}">
      <button class="btn sm ftoggle" data-act="fbar">絞り込み ▾</button><span class="fcount" id="fcount"></span></div>
    <div class="frow seqrow"><button class="btn sm seqbtn" id="seqbtn" data-act="seqset" title="今の絞り込み結果に連番を固定する／解除する">絞り込み連番SET</button><label class="chk seqonly" title="SET番号がついた単語だけを表示する"><input type="checkbox" id="seqonly" data-act="seqonly">SET番号つきだけ</label><span class="seqinfo" id="seqinfo"></span></div>
  </div>
  ${bs ? `<div class="legend"><span>例文の単語はタップで意味が見られる ・ 出典：『CEFR-J Wordlist Version 1.5』東京外国語大学 投野由紀夫研究室（日本語訳・例文は自作）</span></div>` : `<div class="legend"><span><i style="background:var(--head)"></i>見出し語</span>
    <span><i style="background:var(--adv-soft);border-bottom:2px dotted var(--adv)"></i>Basic超え（タップで解説）</span>
    <span><i style="border-bottom:2px solid var(--st-forget)"></i>追加済み</span>
    <span>※例文の単語はどれでもタップで単語帳に追加できる</span></div>`}
  <div class="wlist" id="wlist"></div>`;
  $('#q').addEventListener('input', e => { query = e.target.value; renderWordList(); });
  $('#apgap').addEventListener('change', e => { P.gap = clampGap(e.target.value); e.target.value = P.gap; savePrefs(); });
  const ds = $('#dayf'); if (ds) ds.addEventListener('change', e => { FS().day = e.target.value; savePrefs(); renderWordList(); });
  renderWordList();
}
function renderWordList() {
  const list = filteredWords(), set = P.seq[seqKey()];
  SEQSET = !!set;
  SEQNO = new Map(set ? set.map((id, i) => [id, i + 1]) : list.map((w, i) => [w.id, i + 1]));
  $('#wlist').innerHTML = list.length ? list.map(wordCard).join('') : `<div class="empty">該当する単語なし</div>`;
  $('#fcount').textContent = `${list.length} 語`;
  const b = $('#seqbtn'), info = $('#seqinfo');
  if (b) { b.textContent = set ? 'SET解除' : '絞り込み連番SET'; b.classList.toggle('primary', !!set); }
  const only = $('#seqonly');
  if (only) { only.checked = seqOnly(); only.disabled = !set; only.parentElement.classList.toggle('off', !set); }
  if (info) {
    if (set) { const left = list.filter(w => SEQNO.has(w.id)).length;
      info.innerHTML = `SET <b>${set.length}</b>語 ・ 残り <b>${left}</b> ・ 移動済み <b>${set.length - left}</b>`; }
    else info.textContent = '';
  }
}
function refreshCard(id) {
  const el = app.querySelector(`.wcard[data-id="${CSS.escape(id)}"]`);
  const w = findWord(id);
  if (el && w) { const kanaOpen = el.querySelector('.kana:not(.hidden)'); el.outerHTML = wordCard(w); if (kanaOpen) app.querySelector(`.wcard[data-id="${CSS.escape(id)}"] .kana`)?.classList.remove('hidden'); }
  // ポップアップ側のボタンも更新
  const sw = document.querySelector(`.sheet-body [data-wid="${CSS.escape(id)}"] .wst`);
  if (sw) sw.outerHTML = statusButtons(statusOf(id), w && w.added);
}
function setStatus(id, st) {
  const prev = statusOf(id);
  if (prev === st) return;
  S.words[id] = { st, t: now() };
  const b = BITEMS[id] ? 'b' : ''; // 基礎単語は bw・bm に分けて数える
  bump(b + 'w'); if (isLearned(st) && !isLearned(prev)) bump(b + 'm');
  save();
}
// 見出し語タップ：日本語訳・例文・読み上げをポップアップで（日本語を隠している時の確認用）
function openWordDetail(id) {
  const w = findWord(id); if (!w) return;
  openSheet(`<div data-wid="${esc(w.id)}">
    ${w.no ? `<div class="wmeta">No.${String(w.no).padStart(5, '0')}${w.dayLabel ? ` ・ ${esc(w.dayLabel)}` : ''}</div>` : w.basic ? `<div class="wmeta">基礎単語 No.${String(w.bi).padStart(5, '0')} ・ Day ${w.day} ・ ${w.lv}${w.v ? ` ・ 別の書き方：${esc(w.v)}` : ''}</div>` : ''}
    <h3>${esc(w.w)} <span class="wpos">${esc(w.pos)}</span> ${illBtn(w)}${mnBtn(w)}
      <button class="icon-btn" data-act="say" data-text="${esc(w.w)}">🔊</button></h3>
    ${w.ipa ? `<div class="wipa">${esc(w.ipa)}</div>` : ''}
    <div class="wja" style="font-size:17px">${esc(w.ja)}</div>${ja2HTML(w)}
    ${w.ety ? `<div class="wety"><b>${w.etyLabel || '語源'}</b>${esc(w.ety)}</div>` : ''}
    ${w.ex ? exBlock('w:' + w.id, { en: w.ex, ja: w.exJa, kana: w.kana, hw: w.w, adv: w.adv, showJa: true }) : ''}
    <div style="margin-top:12px">${statusButtons(statusOf(w.id), w.added)}</div>
  </div>`);
}

/* ---------- 例文解説（ポップアップ）＆ 例文からの文法 ---------- */
const CIRC = '①②③④⑤⑥⑦⑧';
function xstButtons(key) {
  const st = xstOf(key);
  return `<div class="wst" data-xkey="${esc(key)}">${MARKS.map(s => `<button data-act="xst" data-key="${esc(key)}" data-st="${s.k}" class="${st === s.k ? 'on' : ''}">${s.l}</button>`).join('')}</div>`;
}
const sayBtn = en => `<button class="icon-btn" data-act="say" data-text="${esc(en)}" title="読み上げ">🔊</button>`;
const slashHTML = s => esc(s).replace(/\s\/\s?/g, ' <span class="slash">/</span> ');
function pointBody(p) {
  return `${(p.d || []).map(x => `<p>${esc(x)}</p>`).join('')}
    ${(p.ex || []).length ? `<ul class="xex">${p.ex.map(([en, ja]) => `<li>${sayBtn(en)}<span><b>${esc(en)}</b><br><span class="muted">${esc(ja)}</span></span></li>`).join('')}</ul>` : ''}`;
}
function openExplain(id) {
  const e = getExp(id), w = findWord(id);
  if (!e) return toast('この例文の解説データがまだない');
  const en = e.en || (w && w.ex) || '';
  openSheet(`<div class="xp" data-xp="${esc(id)}">
    <div class="wmeta">例文解説${w ? ` ・ 単語「${esc(w.w)}」${w.no ? ` No.${w.no}` : ''}` : ''}</div>
    <div class="xen">${esc(en)} ${sayBtn(en)}</div>
    <div class="xja">${esc(e.ja)}</div>
    <h4>1. 単語ごとの品詞と意味</h4>
    <div class="xtw"><table class="xt"><thead><tr><th>単語</th><th>品詞</th><th>意味</th></tr></thead>
      <tbody>${(e.w || []).map(r => `<tr><td><b>${esc(r[0])}</b></td><td>${esc(r[1])}</td><td>${esc(r[2])}</td></tr>`).join('')}</tbody></table></div>
    <h4>2. 文の構造</h4>
    <div class="xslash">${slashHTML(e.slash || en)}</div>
    <div class="xtw"><table class="xt"><thead><tr><th>部分</th><th>文法上の役割</th></tr></thead>
      <tbody>${(e.s || []).map(r => `<tr><td><b>${esc(r[0])}</b></td><td>${esc(r[1])}</td></tr>`).join('')}</tbody></table></div>
    <p>基本構造は <b>${esc(e.p)}</b></p>${e.pn ? `<p>${esc(e.pn)}</p>` : ''}
    <h4>3. 特に重要なポイント</h4>
    ${(e.k || []).map((p, j) => { const key = id + '#' + j; return `<div class="xk ${exqOn(key) ? 'on' : ''}" data-xk="${esc(key)}">
      <div class="xkh"><h5>${CIRC[j] || j + 1} ${esc(p.t)}</h5>
        <label class="xchk"><input type="checkbox" data-act="exq" data-key="${esc(key)}" ${exqOn(key) ? 'checked' : ''}>要チェック</label></div>
      ${pointBody(p)}
      ${exqOn(key) ? xstButtons(key) : ''}</div>`; }).join('')}
    <div class="xsum"><b>今回の重要ポイント</b>${(e.sum || []).map(s => `<div>${esc(s)}</div>`).join('')}</div>
    ${e.note ? `<p class="small muted">ちなみに：${esc(e.note)}</p>` : ''}
    <p class="small muted">☑ 要チェックにしたポイントは「B：文法・フレーズ → 例文からの文法」に1つずつ入る</p>
  </div>`);
}
function exqToggle(key, on) {
  const [id, j] = key.split('#'), e = getExp(id), p = e && e.k && e.k[+j];
  setExq(key, on ? { on: 1, ti: p ? p.t : '', en: e ? e.en : '' } : { on: 0 });
  if (on) bump('l');
  // ポップアップ内をその場で更新（スクロール位置を保つ）
  const box = document.querySelector(`.sheet-body [data-xk="${CSS.escape(key)}"]`);
  if (box) {
    box.classList.toggle('on', on);
    const sb = box.querySelector('.wst'); if (sb) sb.remove();
    if (on) box.insertAdjacentHTML('beforeend', xstButtons(key));
  }
  if (app.querySelector(`.wcard[data-id="${CSS.escape(id)}"]`)) refreshCard(id);
  if (isExqPage()) pendingRender = true;
  toast(on ? '「例文からの文法」に入れた' : '要チェックを外した');
}
function setXst(key, st) {
  setExq(key, { st: xstOf(key) === st ? 'new' : st });
  bump('l');
  document.querySelectorAll(`.wst[data-xkey="${CSS.escape(key)}"]`).forEach(el => { el.outerHTML = xstButtons(key); });
  const c = app.querySelector(`.xcard[data-xkey-card="${CSS.escape(key)}"]`);
  if (c) c.classList.toggle('done', isLearned(xstOf(key)));
}
const isExqPage = () => { const r = parseHash(); return r.sub === 'grammar' && r.id === 'exq'; };
function exqItems() {
  return Object.entries(S.exq).filter(([, v]) => v.on).map(([key, v]) => {
    const [id, j] = key.split('#'), e = getExp(id), p = e && e.k && e.k[+j], w = findWord(id);
    return { key, id, j: +j, e, p, w, v, st: v.st || 'new', title: (p && p.t) || v.ti || '（解説データ未読み込み）', en: (e && e.en) || v.en || (w && w.ex) || '' };
  }).sort((a, b) => ((a.w && a.w.no) || 1e9) - ((b.w && b.w.no) || 1e9) || a.id.localeCompare(b.id) || a.j - b.j);
}
let xquery = '';
function filteredExq() {
  const q = xquery.trim().toLowerCase();
  return exqItems().filter(x => P.xst[x.st] && (!q || [x.title, x.en, x.e && x.e.ja, x.w && x.w.w, ...((x.e && x.e.tags) || [])].some(s => s && String(s).toLowerCase().includes(q))));
}
function xCard(x) {
  return `<article class="card xcard ${isLearned(x.st) ? 'done' : ''}" data-xkey-card="${esc(x.key)}">
    <div class="wmeta">${x.w ? `単語「${esc(x.w.w)}」${x.w.no ? ` No.${x.w.no}` : ''}の例文` : '例文'}${x.e && x.e.tags ? ` ・ ${x.e.tags.map(esc).join(' ・ ')}` : ''}</div>
    <h3 class="xct">${CIRC[x.j] || ''} ${esc(x.title)}</h3>
    ${xstButtons(x.key)}
    <div class="xen">${esc(x.en)} ${sayBtn(x.en)}</div>
    ${x.e ? `<div class="xja">${esc(x.e.ja)}</div>` : ''}
    ${x.p ? `<div class="xk">${pointBody(x.p)}</div>` : ''}
    <div class="row" style="margin-top:8px">
      ${x.e ? `<button class="btn sm" data-act="expl" data-eid="${esc(x.id)}">例文の解説ぜんぶ</button>` : ''}
      <button class="btn sm" data-act="xoff" data-key="${esc(x.key)}">要チェックを外す</button></div>
  </article>`;
}
function renderExq() {
  app.innerHTML = `<div class="crumb"><button class="icon-btn" data-go="study/grammar">←</button><h2>例文からの文法</h2></div>
  <div class="filterbar" id="xbar">
    <div class="frow opt"><span class="lbl">状態</span>${STATUSES.map(s => `<button class="chip ${P.xst[s.k] ? 'on' : ''}" data-act="xstf" data-k="${s.k}">${s.l}</button>`).join('')}</div>
    <div class="frow"><input type="search" id="xq" placeholder="文法・単語・例文で検索" value="${esc(xquery)}"><span class="fcount" id="xcount"></span></div>
  </div>
  <div class="wlist" id="xlist"></div>`;
  $('#xq').addEventListener('input', e => { xquery = e.target.value; renderExqList(); });
  renderExqList();
}
function renderExqList() {
  const all = exqItems(), list = filteredExq();
  $('#xlist').innerHTML = list.length ? list.map(xCard).join('')
    : `<div class="empty">${all.length ? '該当するポイントなし' : 'まだ何もない。A：単語の例文にある「例文解説」を開いて、気になるポイントの「要チェック」に☑すると、ここに入る'}</div>`;
  $('#xcount').textContent = `${list.length} 件`;
}

/* ---------- B: grammar ---------- */
function renderGrammar() {
  const item = g => {
    const done = S.lessons[g.id] && S.lessons[g.id].done;
    return `<button class="gitem ${done ? 'done' : ''}" data-go="study/grammar/${g.id}">
      <span class="num">${done ? '✓' : g.id.slice(1)}</span>
      <span style="min-width:0"><span class="t">${esc(g.title)}</span> <span class="lv">Lv${g.lv}</span><br><span class="s">${esc(g.summary)}</span></span></button>`;
  };
  const sec = cat => GRAMMAR.filter(g => g.cat === cat);
  const xs = exqItems(), xd = xs.filter(x => isLearned(x.st)).length;
  app.innerHTML = `<div class="crumb"><button class="icon-btn" data-go="study">←</button><h2>B：文法・フレーズ</h2></div>
   <div class="gsec-title">例文からの文法</div>
   <div class="glist"><button class="gitem ${xs.length && xd === xs.length ? 'done' : ''}" data-go="study/grammar/exq">
     <span class="num">☑</span>
     <span style="min-width:0"><span class="t">例文からの文法</span> <span class="lv">${xs.length}件</span><br>
     <span class="s">単語の「例文解説」で要チェックにしたポイント ・ 覚えた以上 ${xd} / ${xs.length}</span></span></button></div>
   <div class="gsec-title">文法（初級から順番に）</div><div class="glist">${sec('文法').map(item).join('')}</div>
   <div class="gsec-title">フレーズ</div><div class="glist">${sec('フレーズ').map(item).join('')}</div>`;
}
function renderLesson(id) {
  if (id === 'exq') return renderExq();
  const i = GRAMMAR.findIndex(g => g.id === id), g = GRAMMAR[i];
  if (!g) { location.hash = 'study/grammar'; return; }
  const done = S.lessons[g.id] && S.lessons[g.id].done;
  const prev = GRAMMAR[i - 1], next = GRAMMAR[i + 1];
  app.innerHTML = `<div class="crumb"><button class="icon-btn" data-go="study/grammar">←</button><h2>${esc(g.cat)}</h2>
    <span style="margin-left:auto"><button class="chip ${P.chunk ? 'on' : ''}" data-act="chunk">／ スラッシュ表示</button></span></div>
  <div class="card lesson">
    <div class="lv">${esc(g.cat)} ・ Lv${g.lv}</div>
    <h2>${esc(g.title)}</h2>
    <div>${esc(g.summary)}</div>
    <ul class="points">${g.points.map(p => `<li>${esc(p)}</li>`).join('')}</ul>
    ${g.examples.map((e, k) => `<div class="gex">${exBlock(`g:${g.id}:${k}`, { en: P.chunk ? (e.chunk || e.en) : e.en, ja: e.ja, kana: e.kana, adv: e.adv })}</div>`).join('')}
    ${g.tip ? `<div class="tip">💡 ${esc(g.tip)}</div>` : ''}
    <div class="row" style="margin-top:16px">
      ${prev ? `<button class="btn" data-go="study/grammar/${prev.id}">← 前へ</button>` : ''}
      <button class="btn ${done ? '' : 'primary'}" data-act="ldone" data-id="${g.id}" style="margin:0 auto">${done ? '✓ 完了済み（取り消す）' : 'このレッスンを完了'}</button>
      ${next ? `<button class="btn" data-go="study/grammar/${next.id}">次へ →</button>` : ''}
    </div>
  </div>`;
}

/* =========================================================
   おさるの教材（要約＋復習問題 ／ 単語帳＋小テスト）
   ========================================================= */
const QPASS = 8; // 10問中8問以上でクリア
function findChapter(chid) {
  for (const m of OSARU_COURSES) { const cs = osaruChapters(m.id), i = cs.findIndex(c => c.id === chid); if (i >= 0) return { m, c: cs[i], i, cs }; }
  return null;
}
const qrec = key => S.quiz[key] || null;
const cleared = key => { const r = qrec(key); return !!(r && r.best >= QPASS); };
// 単語帳形式は10語ずつのセットで小テスト
function osaruSets(cid) {
  const items = osaruItems(cid), sets = [];
  for (let i = 0; i < items.length; i += 10) sets.push({ n: sets.length + 1, key: `${cid}:set${sets.length + 1}`, items: items.slice(i, i + 10) });
  return sets;
}
function setQuiz(set) {
  return set.items.map(it => it.q ? { ...it.q, src: it.w } : (it.ex ? { t: 'order', ja: it.exJa, en: it.ex, src: it.w } : null)).filter(Boolean);
}
function courseStats(m) {
  if (m.type === 'cards') {
    const items = osaruItems(m.id), sets = osaruSets(m.id);
    return { total: items.length, done: items.filter(w => isLearned(statusOf(w.id))).length, unit: '語',
      sets: sets.length, setsDone: sets.filter(s => cleared(s.key)).length };
  }
  const cs = osaruChapters(m.id);
  return { total: cs.length, done: cs.filter(c => cleared(c.id)).length, unit: '章' };
}
function scoreBadge(key) {
  const r = qrec(key);
  if (!r) return '<span class="qbadge">未挑戦</span>';
  return `<span class="qbadge ${r.best >= QPASS ? 'ok' : ''}">${r.best >= QPASS ? '✓ ' : ''}最高 ${r.best}/${r.n}</span>`;
}
function renderOsaru(p) {
  const [cid, chid, mode, sub] = p;
  if (!cid) return renderOsaruHome();
  const m = OSARU_COURSES.find(c => c.id === cid);
  if (!m) { location.hash = 'study/osaru'; return; }
  if (!osaruCourse(cid)) return renderOsaruEmpty(m);
  if (m.type === 'cards') {
    if (chid && mode === 'quiz') { const s = osaruSets(cid).find(x => `set${x.n}` === chid); if (s) return startQuiz(s.key, setQuiz(s), `${m.title} 小テスト ${(s.n - 1) * 10 + 1}～${(s.n - 1) * 10 + s.items.length}`, `study/osaru/${cid}`, sub === 'wrong'); }
    return renderWords(m);
  }
  if (!chid) return renderChapterList(m);
  const ch = findChapter(chid);
  if (!ch) { location.hash = 'study/osaru/' + cid; return; }
  if (mode === 'quiz') return startQuiz(chid, ch.c.quiz || [], ch.c.title, `study/osaru/${cid}/${chid}`, sub === 'wrong');
  renderChapter(m, ch);
}
function renderOsaruHome() {
  const pct = (a, b) => b ? Math.round(a / b * 100) : 0;
  app.innerHTML = `<div class="crumb"><button class="icon-btn" data-go="study">←</button><h2>🐵 おさるの教材</h2></div>
  ${OS ? '' : `<div class="card panel"><p style="margin:0">教材データがまだ読み込まれてないよ。PCで <b>② 進捗管理 → データ → 非公開データ読み込み</b> から <code>osaru-data.json</code> を読み込むと、同期で全端末に入る。</p></div>`}
  <div class="ocourses">${OSARU_COURSES.map(m => {
    const has = !!osaruCourse(m.id), st = courseStats(m);
    return `<button class="card ocourse ${has ? '' : 'soon'}" data-go="study/osaru/${m.id}">
      <div class="oicon">${m.icon}</div>
      <div class="obody"><h3>${esc(m.title)}</h3><div class="muted small">${esc(m.desc)}</div>
      ${has ? `<div class="muted small">${m.type === 'cards' ? `覚えた以上 ${st.done} / ${st.total} 語 ・ 小テスト合格 ${st.setsDone} / ${st.sets}` : `クリア ${st.done} / ${st.total} 章`}</div>
        <div class="meter"><i style="width:${pct(st.done, st.total)}%"></i></div>` : '<div class="muted small">準備中</div>'}</div></button>`;
  }).join('')}</div>`;
}
function renderOsaruEmpty(m) {
  app.innerHTML = `<div class="crumb"><button class="icon-btn" data-go="study/osaru">←</button><h2>${m.icon} ${esc(m.title)}</h2></div>
  <div class="card soon-hero"><div class="big">${m.icon}</div><h2>準備中</h2><p class="muted">このコースのデータはまだ入ってない</p></div>`;
}
function osaruSetsHTML(m) {
  const sets = osaruSets(m.id);
  if (!sets.length) return '';
  return `<div class="card panel osets"><h3>小テスト（10語ずつ・${QPASS}問以上で合格）</h3><div class="osetgrid">${sets.map(s => {
    const r = qrec(s.key);
    return `<button class="oset ${cleared(s.key) ? 'ok' : ''}" data-go="study/osaru/${m.id}/set${s.n}/quiz">
      <b>${(s.n - 1) * 10 + 1}～${(s.n - 1) * 10 + s.items.length}</b><span>${r ? `${cleared(s.key) ? '✓ ' : ''}${r.best}/${r.n}` : '未挑戦'}</span></button>`;
  }).join('')}</div></div>`;
}
function renderChapterList(m) {
  const cs = osaruChapters(m.id), st = courseStats(m);
  app.innerHTML = `<div class="crumb"><button class="icon-btn" data-go="study/osaru">←</button><h2>${m.icon} ${esc(m.title)}</h2>
    <span style="margin-left:auto" class="muted small">クリア ${st.done} / ${st.total} 章</span></div>
  <div class="glist">${cs.map((c, i) => `<button class="gitem ${cleared(c.id) ? 'done' : ''}" data-go="study/osaru/${m.id}/${c.id}">
    <span class="num">${cleared(c.id) ? '✓' : i + 1}</span>
    <span style="min-width:0;flex:1"><span class="t">${esc(c.title)}</span> ${scoreBadge(c.id)}<br><span class="s">${esc(c.lead || '')}</span></span></button>`).join('')}</div>`;
}
function renderChapter(m, { c, i, cs }) {
  const prev = cs[i - 1], next = cs[i + 1], r = qrec(c.id);
  const tbl = c.table && c.table.length > 1 ? `<div style="overflow-x:auto"><table class="otable"><thead><tr>${c.table[0].map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead>
    <tbody>${c.table.slice(1).map(row => `<tr>${row.map(x => `<td>${esc(x)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : '';
  app.innerHTML = `<div class="crumb"><button class="icon-btn" data-go="study/osaru/${m.id}">←</button><h2>${m.icon} ${esc(m.title)}</h2>
    <span style="margin-left:auto" class="muted small">${i + 1} / ${cs.length}</span></div>
  <div class="card lesson">
    <div class="lv">第${i + 1}章 ・ 要約</div>
    <h2>${esc(c.title)}</h2>
    ${c.lead ? `<div class="olead">${esc(c.lead)}</div>` : ''}
    <ul class="points">${(c.points || []).map(p => `<li>${esc(p)}</li>`).join('')}</ul>
    ${tbl}
    ${(c.examples || []).map((e, k) => `<div class="gex">${exBlock(`o:${c.id}:${k}`, { en: e.en, ja: e.ja, kana: e.kana, adv: e.adv })}${e.note ? `<div class="small muted onote">👉 ${esc(e.note)}</div>` : ''}</div>`).join('')}
    ${c.tip ? `<div class="tip">💡 ${esc(c.tip)}</div>` : ''}
    <div class="oquizbox">
      <div><b>復習問題</b>（${(c.quiz || []).length}問・穴埋め／並べ替え）${scoreBadge(c.id)}</div>
      <div class="row" style="margin-top:8px">
        <button class="btn primary" data-go="study/osaru/${m.id}/${c.id}/quiz">▶ 問題を解く</button>
        ${r && r.wrong && r.wrong.length ? `<button class="btn" data-go="study/osaru/${m.id}/${c.id}/quiz/wrong">間違えた ${r.wrong.length} 問だけ</button>` : ''}
      </div>
    </div>
    <div class="row" style="margin-top:16px">
      ${prev ? `<button class="btn" data-go="study/osaru/${m.id}/${prev.id}">← 前の章</button>` : ''}
      <span style="margin:0 auto"></span>
      ${next ? `<button class="btn" data-go="study/osaru/${m.id}/${next.id}">次の章 →</button>` : ''}
    </div>
  </div>`;
}

/* ---------- 問題（穴埋め・並べ替え） ---------- */
let QZ = null; // {key, title, back, qs:[{...q, idx}], i, ok:[], wrongOnly, picked, ans:[], pool:[], judged}
function shuffle(a) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function orderChunks(q) {
  if (q.chunks && q.chunks.length) return q.chunks;
  return q.en.replace(/[.?!]+$/, '').split(/\s+/);
}
function startQuiz(key, quiz, title, back, wrongOnly) {
  const rec = qrec(key);
  let qs = quiz.map((q, idx) => ({ ...q, idx }));
  if (wrongOnly && rec && rec.wrong && rec.wrong.length) qs = qs.filter(q => rec.wrong.includes(q.idx));
  else wrongOnly = false;
  qs = shuffle(qs); // 出題順は毎回シャッフル
  if (!qs.length) { app.innerHTML = `<div class="crumb"><button class="icon-btn" data-go="${back}">←</button><h2>${esc(title)}</h2></div><div class="empty">問題がまだない</div>`; return; }
  QZ = { key, title, back, total: quiz.length, qs, i: 0, ok: [], wrongOnly };
  prepQ(); renderQuiz();
}
function prepQ() {
  const q = QZ.qs[QZ.i];
  QZ.judged = null; QZ.picked = null; QZ.ans = [];
  if (q.t === 'order') {
    const ch = orderChunks(q).map((t, k) => ({ t, k }));
    let p = shuffle(ch), guard = 0;
    while (ch.length > 1 && p.every((x, k) => x.k === k) && guard++ < 10) p = shuffle(ch);
    QZ.pool = p;
  }
}
const fillSentence = (q, word, cls) => esc(q.en).replace('___', `<span class="${cls}">${word ? esc(word) : '&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;'}</span>`);
const fullFill = q => q.en.replace('___', q.choices[q.a]);
function renderQuiz() {
  const q = QZ.qs[QZ.i], n = QZ.qs.length, j = QZ.judged;
  let body = '';
  if (q.t === 'fill') {
    const pick = QZ.picked;
    body = `<div class="qkind">穴埋め：空欄に入るものを選ぼう</div>
      <div class="qen">${fillSentence(q, j ? q.choices[q.a] : (pick != null ? q.choices[pick] : ''), 'qblank' + (j ? (j === 'ok' ? ' ok' : ' ng') : ''))}</div>
      ${q.ja ? `<div class="qja">${esc(q.ja)}</div>` : ''}
      <div class="qchoices">${q.choices.map((c, k) => `<button class="qchoice ${j ? (k === q.a ? 'ok' : (k === pick ? 'ng' : '')) : ''}" data-act="qpick" data-k="${k}" ${j ? 'disabled' : ''}>${esc(c)}</button>`).join('')}</div>`;
  } else {
    body = `<div class="qkind">並べ替え：日本語に合う英文を作ろう</div>
      <div class="qja big">${esc(q.ja || '')}</div>
      <div class="qline ${j ? (j === 'ok' ? 'ok' : 'ng') : ''}">${QZ.ans.length ? QZ.ans.map((c, k) => `<button class="qchip" data-act="qback" data-k="${k}" ${j ? 'disabled' : ''}>${esc(c.t)}</button>`).join('') : '<span class="muted small">下の語句をタップして並べる</span>'}</div>
      <div class="qpool">${QZ.pool.map((c, k) => `<button class="qchip" data-act="qput" data-k="${k}">${esc(c.t)}</button>`).join('')}</div>
      ${j ? '' : `<div class="row"><button class="btn primary" data-act="qcheck" ${QZ.pool.length ? 'disabled' : ''}>答え合わせ</button><button class="btn" data-act="qreset">やり直す</button></div>`}`;
  }
  const answer = q.t === 'fill' ? fullFill(q) : q.en;
  app.innerHTML = `<div class="crumb"><button class="icon-btn" data-act="qquit">←</button><h2>${esc(QZ.title)}</h2></div>
  <div class="qprog"><span>${QZ.wrongOnly ? '間違えた問題 ' : ''}${QZ.i + 1} / ${n}</span><span class="bar"><i style="width:${(QZ.i) / n * 100}%"></i></span><span>○ ${QZ.ok.filter(Boolean).length}</span></div>
  <div class="card qcard">${q.src ? `<div class="muted small">${esc(q.src)}</div>` : ''}${body}
    ${j ? `<div class="qres ${j}">
      <div class="qmark">${j === 'ok' ? '⭕ 正解！' : '❌ 不正解'}</div>
      <div class="qans"><span>${esc(answer)}</span> <button class="icon-btn" data-act="say" data-text="${esc(answer)}">🔊</button></div>
      ${q.exp ? `<div class="qexp">${esc(q.exp)}</div>` : ''}
      <div class="row" style="margin-top:10px"><button class="btn primary" data-act="qnext">${QZ.i + 1 < n ? '次へ →' : '結果を見る'}</button></div></div>` : ''}
  </div>`;
}
function judge(ok) {
  QZ.judged = ok ? 'ok' : 'ng'; QZ.ok[QZ.i] = ok;
  renderQuiz();
  const b = app.querySelector('.qres'); if (b) b.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
function finishQuiz() {
  const rec = qrec(QZ.key) || { best: 0, n: QZ.total, wrong: [], tries: 0 };
  const wrongNow = QZ.qs.filter((q, k) => !QZ.ok[k]).map(q => q.idx);
  const score = QZ.ok.filter(Boolean).length;
  let next;
  if (QZ.wrongOnly) {
    const fixed = QZ.qs.filter((q, k) => QZ.ok[k]).map(q => q.idx);
    next = { ...rec, wrong: (rec.wrong || []).filter(x => !fixed.includes(x)), t: now() };
  } else {
    next = { best: Math.max(rec.best || 0, score), last: score, n: QZ.total, wrong: wrongNow, tries: (rec.tries || 0) + 1, t: now() };
  }
  S.quiz[QZ.key] = next; bump('q', QZ.qs.length); save();
  const wrongQs = QZ.qs.filter((q, k) => !QZ.ok[k]);
  const pass = !QZ.wrongOnly && score >= QPASS;
  app.innerHTML = `<div class="crumb"><button class="icon-btn" data-go="${QZ.back}">←</button><h2>${esc(QZ.title)}</h2></div>
  <div class="card qcard qsum">
    <div class="qscore ${pass || (QZ.wrongOnly && !wrongQs.length) ? 'ok' : ''}">${score}<small> / ${QZ.qs.length}</small></div>
    <div>${QZ.wrongOnly ? (wrongQs.length ? `まだ ${wrongQs.length} 問まちがえてる。もう一回いこう` : '間違えた問題、全部クリア！') : pass ? `合格！（最高 ${next.best}/${next.n}）` : `あと少し！${QPASS}問以上で合格（最高 ${next.best}/${next.n}）`}</div>
    ${wrongQs.length ? `<div class="qwrong"><h3>間違えた問題</h3>${wrongQs.map(q => `<div class="qwi"><div>${esc(q.t === 'fill' ? fullFill(q) : q.en)}</div>${q.ja ? `<div class="small muted">${esc(q.ja)}</div>` : ''}${q.exp ? `<div class="small">${esc(q.exp)}</div>` : ''}</div>`).join('')}</div>` : ''}
    <div class="row" style="margin-top:14px;justify-content:center">
      ${next.wrong && next.wrong.length ? `<button class="btn primary" data-act="qretry" data-wrong="1">間違えた ${next.wrong.length} 問だけ</button>` : ''}
      <button class="btn" data-act="qretry">最初からもう一回</button>
      <button class="btn" data-go="${QZ.back}">戻る</button>
    </div>
  </div>`;
  window.scrollTo(0, 0);
}

/* ---------- word sheet (tap a word) ---------- */
function openWordSheet(word, ctx) {
  const cd = ctx ? ctxData(ctx) : null;
  const hit = lookup(word);
  const lw = word.toLowerCase();
  const advHit = cd && (cd.adv || []).find(a => a.w.toLowerCase() === lw);
  const gloss = advHit || (hit && hit.type === 'gloss' ? hit.e : null);
  let body = `<h3>${esc(word)} <button class="icon-btn" data-act="say" data-text="${esc(word)}">🔊</button></h3>`;
  if (gloss) body += `<div class="note"><b>${esc(gloss.ja)}</b>${gloss.note ? `<br>${esc(gloss.note)}` : ''}</div>`;
  if (hit && hit.type === 'reg') {
    const e = hit.e;
    body += `<p><b>${esc(e.w)}</b> <span class="wpos">${esc(e.pos)}</span> <span class="wipa">${esc(e.ipa)}</span><br>${esc(e.ja)}</p>
      <p class="muted small">登録単語に収録済み（状態：${STATUSES.find(s => s.k === statusOf(e.id)).l}）</p>
      <div class="row"><button class="btn" data-act="jump" data-w="${esc(e.w)}">単語帳で見る</button></div>`;
  } else if (hit && hit.type === 'basic') {
    const e = hit.e;
    body += `<p><b>${esc(e.w)}</b> <span class="wpos">${esc(e.pos)}</span><br>${esc(e.ja)}</p>
      <p class="muted small">基礎単語に収録済み（状態：${STATUSES.find(s => s.k === statusOf(e.id)).l}）</p>
      <div class="row"><button class="btn" data-act="jumpb" data-w="${esc(e.w)}">基礎単語で見る</button></div>`;
  } else if (hit && hit.type === 'add') {
    body += `<p>${esc(hit.e.ja || '（意味未入力）')}</p><p class="muted small">追加単語に登録済み</p>
      <div class="row"><button class="btn" data-act="editc" data-cid="${esc(hit.e.id)}">編集</button>
      <button class="btn" data-act="jump" data-w="${esc(hit.e.w)}">単語帳で見る</button></div>`;
  } else {
    body += `<div class="field"><label>単語帳に登録する形（原形に直してOK）</label><input id="nw" value="${esc(hit ? hit.base : lw)}"></div>
      <div class="field"><label>意味</label><input id="nja" value="${esc(gloss ? gloss.ja : '')}" placeholder="例：～を決める"></div>
      <div class="field"><label>メモ（任意）</label><input id="nnote" value="${esc(gloss && gloss.note ? gloss.note : '')}"></div>
      <div class="row"><button class="btn primary" data-act="addc" data-ctx="${esc(ctx || '')}">＋ 単語帳に追加</button></div>`;
  }
  body += `<p class="small muted" style="margin-top:14px">オンライン時：<a href="https://ejje.weblio.jp/content/${encodeURIComponent(lw)}" target="_blank" rel="noopener">Weblioで調べる</a> ／
    <a href="https://dictionary.cambridge.org/dictionary/english-japanese/${encodeURIComponent(lw)}" target="_blank" rel="noopener">Cambridge</a></p>`;
  openSheet(body);
}
function addCustom(w, ja, note, ctx) {
  w = w.trim(); if (!w) return toast('単語が空だよ');
  if (WMAP[w.toLowerCase()]) return toast('それは登録単語に入ってる');
  const cd = ctx ? ctxData(ctx) : null;
  const id = 'c_' + w.toLowerCase().replace(/[^a-z0-9]+/g, '_');
  S.custom[id] = { w, ja: ja.trim(), note: note.trim(), ex: cd ? cd.en.replace(/\s\/\s?/g, ' ') : (S.custom[id] && S.custom[id].ex) || '', exJa: cd && cd.ja || '', src: cd ? cd.src : '', t: now() };
  bump('a'); save();
  toast(`「${w}」を単語帳に追加した`);
}
function openEditCustom(cid) {
  const c = S.custom[cid]; if (!c) return;
  openSheet(`<h3>追加単語を編集</h3>
    <div class="field"><label>単語</label><input id="ew" value="${esc(c.w)}"></div>
    <div class="field"><label>意味</label><input id="eja" value="${esc(c.ja)}"></div>
    <div class="field"><label>メモ</label><input id="enote" value="${esc(c.note)}"></div>
    <div class="field"><label>例文</label><textarea id="eex" rows="2">${esc(c.ex)}</textarea></div>
    ${c.src ? `<p class="small muted">出典：${esc(c.src)}</p>` : ''}
    <div class="row"><button class="btn primary" data-act="savec" data-cid="${esc(cid)}">保存</button>
    <button class="btn" data-act="delc" data-cid="${esc(cid)}" style="color:var(--danger)">削除</button></div>`);
}
function openBulk() {
  openSheet(`<h3>単語をまとめて追加</h3>
   <p class="small muted">1行に「単語, 意味」。手持ちのキクタンの単語を自分で入れたい時などに。例：<br>decide, ～を決める<br>borrow, ～を借りる</p>
   <div class="field"><textarea id="bulk" rows="8" placeholder="word, 意味"></textarea></div>
   <div class="row"><button class="btn primary" data-act="bulkgo">追加する</button></div>`);
}

/* =========================================================
   ② 進捗管理
   ========================================================= */
function dayTotals(d) {
  const e = S.log[d] || {}, t = { w: 0, m: 0, bw: 0, bm: 0, l: 0, a: 0, q: 0, sec: 0 };
  for (const dev of Object.values(e)) for (const k in t) t[k] += dev[k] || 0;
  t.act = t.w + t.bw + t.l + t.a + t.q;
  return t;
}
function streak() {
  let n = 0; const d = new Date();
  const active = x => { const t = dayTotals(ymd(x)); return t.act > 0 || t.sec >= 60; };
  if (!active(d)) d.setDate(d.getDate() - 1);
  while (active(d)) { n++; d.setDate(d.getDate() - 1); }
  return n;
}
// ドーナツ型の円グラフ（中央に主要な数字、横に件数と割合の凡例）
function donut(items, centerHtml, centerLabel) {
  const total = items.reduce((s, x) => s + x.v, 0) || 1;
  const R = 54, r = 34, C = 70;
  const pt = (a, rad) => [C + rad * Math.sin(a), C - rad * Math.cos(a)];
  let a0 = 0, paths = '';
  const live = items.filter(x => x.v > 0);
  for (const x of live) {
    const a1 = a0 + x.v / total * Math.PI * 2;
    const pctTxt = Math.round(x.v / total * 1000) / 10;
    if (live.length === 1) {
      paths += `<circle cx="${C}" cy="${C}" r="${(R + r) / 2}" fill="none" stroke="${x.c}" stroke-width="${R - r}" class="dseg"><title>${x.l} ${x.v}語（${pctTxt}%）</title></circle>`;
    } else {
      const large = a1 - a0 > Math.PI ? 1 : 0;
      const [x1, y1] = pt(a0, R), [x2, y2] = pt(a1, R), [x3, y3] = pt(a1, r), [x4, y4] = pt(a0, r);
      paths += `<path class="dseg" fill="${x.c}" d="M${x1},${y1} A${R},${R} 0 ${large} 1 ${x2},${y2} L${x3},${y3} A${r},${r} 0 ${large} 0 ${x4},${y4} Z"><title>${x.l} ${x.v}語（${pctTxt}%）</title></path>`;
    }
    a0 = a1;
  }
  return `<div class="donut">
    <div class="dwrap"><svg viewBox="0 0 140 140" role="img" aria-label="${esc(centerLabel)}">${paths}</svg>
      <div class="dcenter"><b>${centerHtml}</b><span>${esc(centerLabel)}</span></div></div>
    <table class="dlegend">${items.map(x => `<tr><td><i style="background:${x.c}"></i>${esc(x.l)}</td><td>${x.v}語</td><td>${Math.round(x.v / total * 1000) / 10}%</td></tr>`).join('')}</table>
  </div>`;
}
function countStatus(ws) {
  const cnt = Object.fromEntries(STATUSES.map(s => [s.k, 0]));
  ws.forEach(w => { const s = statusOf(w.id); cnt[s in cnt ? s : 'new']++; });
  cnt.learned = cnt.done + cnt.perfect; cnt.total = ws.length; cnt.checked = ws.length - cnt.new;
  return cnt;
}
// 円グラフ2つ（チェック済みの割合・チェック中の内訳）。A：単語と基：基礎単語で別々に出す
function piesHTML(title, c) {
  return `<h2 class="psec">${title}</h2>
  <div class="pies">
    <div class="card panel"><h3>① チェック済みの割合（全${c.total}語）</h3>
      ${donut([{ k: 'checked', l: 'チェック済み', v: c.checked, c: 'var(--primary)' }, { k: 'none', l: '未チェック', v: c.new, c: 'var(--st-new)' }],
        `${c.total ? Math.round(c.checked / c.total * 100) : 0}<small>%</small>`, 'チェック済み')}
    </div>
    <div class="card panel"><h3>② チェック中の内訳（${c.checked}語）</h3>
      ${c.checked ? donut(MARKS.map(s => ({ k: s.k, l: s.l, v: c[s.k], c: `var(--st-${s.k})` })), `${c.checked}<small>語</small>`, 'チェック中')
                : '<div class="empty">まだチェックした単語がない</div>'}
    </div>
  </div>`;
}
function renderProgress() {
  const ws = allWords(), cnt = countStatus(ws), bc = countStatus(BASICS);
  const reg = BASE_WORDS.length, regDone = BASE_WORDS.filter(w => isLearned(statusOf(w.id))).length;
  const cus = customList(), cusDone = cus.filter(w => isLearned(statusOf(w.id))).length;
  const gram = GRAMMAR.filter(g => g.cat === '文法'), phr = GRAMMAR.filter(g => g.cat === 'フレーズ');
  const ld = arr => arr.filter(g => S.lessons[g.id] && S.lessons[g.id].done).length;
  const td = dayTotals(today());
  const pct = (a, b) => b ? Math.round(a / b * 100) : 0;
  // 直近14日
  const days = [];
  for (let i = 13; i >= 0; i--) { const d = new Date(); d.setDate(d.getDate() - i); days.push({ d: ymd(d), date: d, ...dayTotals(ymd(d)) }); }
  const forecastOf = (k, remainW) => {
  const m14 = days.reduce((s, x) => s + x[k], 0);
  let forecast = 'まだ予測できるデータなし（単語を「覚えた」「完璧」にすると出る）';
  if (m14 > 0) {
    const perDay = m14 / 14, left = Math.ceil(remainW / perDay);
    const fd = new Date(); fd.setDate(fd.getDate() + left);
    forecast = remainW === 0 ? '単語は全部「覚えた」以上！' : `直近14日のペース（1日 ${perDay.toFixed(1)} 語）だと、残り ${remainW} 語は <b>約${left}日後（${fd.getMonth() + 1}/${fd.getDate()}）</b>に終わる見込み`;
  }
  return forecast; };
  const logDays = Object.keys(S.log).concat(Object.keys(S.memo)).filter((v, i, a) => a.indexOf(v) === i).sort().reverse().slice(0, 30);

  app.innerHTML = `
  <div class="tiles t5">
    <div class="card tile"><div class="k">基：基礎単語 覚えた以上</div><div class="v">${bc.learned}<small> / ${bc.total}</small></div><div class="sub">${pct(bc.learned, bc.total)}% 完了</div></div>
    <div class="card tile"><div class="k">A：単語 覚えた以上</div><div class="v">${cnt.learned}<small> / ${ws.length}</small></div><div class="sub">${pct(cnt.learned, ws.length)}% 完了</div></div>
    <div class="card tile"><div class="k">文法・フレーズ 完了</div><div class="v">${ld(GRAMMAR)}<small> / ${GRAMMAR.length}</small></div><div class="sub">${pct(ld(GRAMMAR), GRAMMAR.length)}% 完了</div></div>
    <div class="card tile"><div class="k">連続学習</div><div class="v">${streak()}<small> 日</small></div><div class="sub">今日の分を含む</div></div>
    <div class="card tile"><div class="k">今日の学習</div><div class="v">${Math.round(td.sec / 60)}<small> 分</small></div><div class="sub">基礎 ${td.bw} ・ 単語 ${td.w} ・ 文法 ${td.l} ・ 問題 ${td.q} ・ 追加 ${td.a}</div></div>
  </div>
  ${piesHTML('基：基礎単語', bc)}
  ${piesHTML('A：単語', cnt)}
  <div class="card panel"><h3>コンテンツ終了までの進捗</h3>
    ${[['基：基礎単語', bc.learned, bc.total], ['A：登録単語', regDone, reg], ['A：追加単語', cusDone, cus.length], ['文法', ld(gram), gram.length], ['フレーズ', ld(phr), phr.length],
      (() => { const xs = exqItems(); return ['例文からの文法', xs.filter(x => isLearned(x.st)).length, xs.length]; })(),
      ...OSARU_COURSES.filter(m => osaruCourse(m.id)).map(m => { const s = courseStats(m); return ['🐵' + m.title, s.done, s.total]; })].map(([n, a, b]) =>
      `<div class="prow"><span class="name">${n}</span><span class="bar"><i style="width:${pct(a, b)}%"></i></span><span class="val">${a} / ${b}（${pct(a, b)}%）</span></div>`).join('')}
    <p class="small muted" style="margin:10px 0 0">📅 <b>基：基礎単語</b>　${forecastOf('bm', bc.total - bc.learned)}</p>
    <p class="small muted" style="margin:6px 0 0">📅 <b>A：単語</b>　${forecastOf('m', ws.length - cnt.learned)}</p>
  </div>
  <div class="card panel"><h3>直近14日の学習時間（分）</h3><div class="chart" id="chart"></div></div>
  <div class="card panel"><h3>今日のメモ（${today()}）</h3>
    <textarea class="memo-area" id="memo" placeholder="今日やったこと・気づき・覚えにくい単語など">${esc((S.memo[today()] || {}).text || '')}</textarea></div>
  <div class="card panel"><h3>学習記録（直近30日）</h3>
    ${logDays.length ? `<div style="overflow-x:auto"><table class="log"><thead><tr><th>日付</th><th>時間</th><th>基礎</th><th>基礎習得</th><th>単語</th><th>単語習得</th><th>文法</th><th>問題</th><th>追加</th><th style="text-align:left">メモ</th></tr></thead><tbody>
    ${logDays.map(d => { const t = dayTotals(d); return `<tr><td>${d.slice(5).replace('-', '/')}</td><td>${Math.round(t.sec / 60)}分</td><td>${t.bw}</td><td>${t.bm}</td><td>${t.w}</td><td>${t.m}</td><td>${t.l}</td><td>${t.q}</td><td>${t.a}</td><td class="memo">${esc((S.memo[d] || {}).text || '')}</td></tr>`; }).join('')}
    </tbody></table></div>` : '<div class="empty">まだ記録なし。学習するとここに自動で溜まっていく</div>'}
  </div>
  <div class="card panel"><h3>データ</h3>
    <div class="row"><button class="btn" data-act="syncset">同期設定</button><button class="btn" data-act="export">バックアップ書き出し</button>
    <label class="btn">バックアップ読み込み<input type="file" id="importf" accept=".json" hidden></label>
    <label class="btn">非公開データ読み込み<input type="file" id="wordsf" accept=".json" hidden></label></div>
    <p class="small muted">非公開の単語データ：${MY && MY.words ? `${MY.words.length}語（${esc(MY.updated || '')}）${SY.wordsDirty ? ' ・ 未アップ' : ''}` : 'なし'} ／ おさるの教材：${OS ? `${OSARU_COURSES.filter(m => osaruCourse(m.id)).length}コース（${esc(OS.updated || '')}）${SY.osaruDirty ? ' ・ 未アップ' : ''}` : 'なし'} ／ 例文解説：${EXPL ? `${Object.keys(EXPL.explain).length}文（${esc(EXPL.updated || '')}）${SY.explainDirty ? ' ・ 未アップ' : ''}` : 'なし'} ／ 端末ID：${esc(P.deviceId)} ／ アプリ版：${APP_VERSION}</p>
  </div>`;
  drawChart($('#chart'), days);
  let mt; $('#memo').addEventListener('input', e => { clearTimeout(mt); mt = setTimeout(() => { S.memo[today()] = { text: e.target.value, t: now() }; save(); }, 600); });
  $('#importf').addEventListener('change', importFile);
  $('#wordsf').addEventListener('change', importWords);
}
function drawChart(el, days) {
  const W = Math.max(300, el.clientWidth || 700), H = 190, padL = 30, padB = 22, padT = 10, plotH = H - padB - padT, plotW = W - padL;
  const vals = days.map(d => Math.round(d.sec / 60));
  const maxV = Math.max(10, ...vals), top = Math.ceil(maxV / 10) * 10;
  const slot = plotW / days.length, bw = Math.min(28, slot * 0.6), base = padT + plotH;
  const y = v => base - v / top * plotH;
  let g = '';
  for (let k = 0; k <= 2; k++) { const v = top * k / 2, yy = y(v); g += `<line class="grid" x1="${padL}" x2="${W}" y1="${yy}" y2="${yy}"/><text class="axis" x="${padL - 6}" y="${yy + 3}" text-anchor="end">${v}</text>`; }
  days.forEach((d, i) => {
    const cx = padL + slot * i + slot / 2, x = cx - bw / 2, v = vals[i], yy = y(v), r = Math.min(4, (base - yy));
    g += `<rect class="hit" data-i="${i}" x="${padL + slot * i}" y="${padT}" width="${slot}" height="${plotH}"/>`;
    g += v > 0 ? `<path class="bar" d="M${x},${base} V${yy + r} Q${x},${yy} ${x + r},${yy} H${x + bw - r} Q${x + bw},${yy} ${x + bw},${yy + r} V${base} Z"/>` : '<g></g>';
    if (i % 2 === 1 || days.length <= 7) g += `<text class="axis" x="${cx}" y="${H - 6}" text-anchor="middle">${d.date.getMonth() + 1}/${d.date.getDate()}</text>`;
  });
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="直近14日の学習時間">${g}</svg><div class="ctip"></div>`;
  const tip = $('.ctip', el);
  const show = (rect) => {
    const i = +rect.dataset.i, d = days[i], box = el.getBoundingClientRect(), rb = rect.getBoundingClientRect();
    tip.innerHTML = `<b>${d.date.getMonth() + 1}/${d.date.getDate()}</b> ${vals[i]}分<br>基礎 ${d.bw}（習得 ${d.bm}）・単語 ${d.w}（習得 ${d.m}）・文法 ${d.l}・追加 ${d.a}`;
    const half = tip.offsetWidth / 2 + 4;
    tip.style.left = Math.min(box.width - half, Math.max(half, rb.left - box.left + rb.width / 2)) + 'px';
    tip.style.top = Math.max(52, (y(vals[i]) / H) * box.height) + 'px';
    tip.classList.add('show');
    el.querySelectorAll('.bar').forEach(b => b.classList.remove('hl'));
    rect.nextElementSibling && rect.nextElementSibling.classList && rect.nextElementSibling.classList.add('hl');
  };
  el.querySelectorAll('.hit').forEach(r => { r.addEventListener('mouseenter', () => show(r)); r.addEventListener('click', () => show(r)); });
  el.addEventListener('mouseleave', () => { tip.classList.remove('show'); el.querySelectorAll('.bar').forEach(b => b.classList.remove('hl')); });
}

/* =========================================================
   同期（GitHub Gist） — オフライン優先、つながったら自動マージ
   ========================================================= */
function canon(o) {
  if (Array.isArray(o)) return '[' + o.map(canon).join(',') + ']';
  if (o && typeof o === 'object') return '{' + Object.keys(o).sort().map(k => JSON.stringify(k) + ':' + canon(o[k])).join(',') + '}';
  return JSON.stringify(o);
}
const pick = o => ({ words: o.words || {}, custom: o.custom || {}, lessons: o.lessons || {}, log: o.log || {}, memo: o.memo || {}, quiz: o.quiz || {}, exq: o.exq || {} });
function mergeState(a, b) {
  a = pick(a); b = pick(b);
  const out = { words: {}, custom: {}, lessons: {}, log: {}, memo: {}, quiz: {}, exq: {} };
  for (const k of ['words', 'custom', 'lessons', 'memo', 'quiz', 'exq']) {
    for (const id of new Set([...Object.keys(a[k]), ...Object.keys(b[k])])) {
      const x = a[k][id], y = b[k][id];
      out[k][id] = !x ? y : !y ? x : ((y.t || 0) > (x.t || 0) ? y : x);
    }
  }
  for (const d of new Set([...Object.keys(a.log), ...Object.keys(b.log)])) {
    const A = a.log[d] || {}, B = b.log[d] || {}; out.log[d] = {};
    for (const dev of new Set([...Object.keys(A), ...Object.keys(B)])) {
      const x = A[dev] || {}, y = B[dev] || {}, e = {};
      for (const f of new Set([...Object.keys(x), ...Object.keys(y)])) e[f] = Math.max(x[f] || 0, y[f] || 0);
      out.log[d][dev] = e;
    }
  }
  return out;
}
async function gh(path, opt = {}) {
  const headers = { 'Accept': 'application/vnd.github+json', 'Authorization': 'Bearer ' + SY.token };
  if (opt.body) headers['Content-Type'] = 'application/json';
  const r = await fetch('https://api.github.com' + path, { ...opt, headers, cache: 'no-store' });
  if (!r.ok) throw new Error(r.status === 401 ? 'トークンが無効（401）' : r.status === 404 ? 'Gistが見つからない（404）' : 'HTTP ' + r.status);
  return r.json();
}
let syncing = false, syncAgain = false, pendingRender = false;
function setSync(state) {
  const b = $('#syncBtn'), l = $('#syncLabel');
  b.className = 'sync-pill ' + ({ ok: 'ok', busy: 'busy', err: 'err', off: 'off' }[state] || '');
  const t = SY.last ? new Date(SY.last) : null;
  const hm = t ? `${t.getHours()}:${String(t.getMinutes()).padStart(2, '0')}` : '';
  l.textContent = { none: '同期未設定', off: 'オフライン（端末に保存中）', busy: '同期中…', ok: `同期済 ${hm}`, err: '同期エラー' }[state];
  b.title = state === 'err' ? (SY.err || '') : '同期設定';
}
async function sync(manual) {
  if (!SY.token) { setSync('none'); return; }
  if (!navigator.onLine) { setSync('off'); return; }
  if (syncing) { syncAgain = true; return; }
  syncing = true; setSync('busy');
  try {
    let remote = null, remoteWords = null, remoteOsaru = null, remoteExplain = null;
    if (!SY.gistId) {
      const list = await gh('/gists?per_page=100');
      const g = list.find(g => g.files && g.files[GIST_FILE]);
      if (g) SY.gistId = g.id;
    }
    if (SY.gistId) {
      const g = await gh('/gists/' + SY.gistId);
      const f = g.files[GIST_FILE];
      if (f) {
        let txt = f.content;
        if (f.truncated) txt = await (await fetch(f.raw_url, { cache: 'no-store' })).text();
        remote = JSON.parse(txt || '{}');
      }
      const wf = g.files[WORDS_FILE];
      if (wf) {
        let txt = wf.content;
        if (wf.truncated) txt = await (await fetch(wf.raw_url, { cache: 'no-store' })).text();
        try { remoteWords = JSON.parse(txt); } catch { remoteWords = null; }
      }
      const of = g.files[OSARU_FILE];
      if (of) {
        let txt = of.content;
        if (of.truncated) txt = await (await fetch(of.raw_url, { cache: 'no-store' })).text();
        try { remoteOsaru = JSON.parse(txt); } catch { remoteOsaru = null; }
      }
      // 例文解説：大きいので、更新日時が違う時だけ本体を取りに行く
      const xf = g.files[EXPLAIN_FILE];
      await explainReady;
      if (xf && !(SY.explainDirty && EXPL)) {
        const head = (xf.content || '').slice(0, 200).match(/"updated"\s*:\s*"([^"]*)"/);
        if (!head || !EXPL || head[1] !== EXPL.updated) {
          let txt = xf.content;
          if (xf.truncated) txt = await (await fetch(xf.raw_url, { cache: 'no-store' })).text();
          try { remoteExplain = JSON.parse(txt); } catch { remoteExplain = null; }
        }
      }
    }
    // 単語データ・教材データ：この端末で読み込んだ直後ならアップ、そうでなければGist側を採用
    let wordsChanged = false;
    const pushWords = SY.wordsDirty && MY, pushOsaru = SY.osaruDirty && OS, pushExplain = SY.explainDirty && EXPL;
    if (!pushExplain && remoteExplain && remoteExplain.explain && remoteExplain.updated !== (EXPL && EXPL.updated)) { setExplain(remoteExplain, true); wordsChanged = true; }
    if (!pushWords && remoteWords && canon(remoteWords) !== canon(MY)) { setMyWords(remoteWords, true); wordsChanged = true; }
    if (!pushOsaru && remoteOsaru && (remoteOsaru.updated !== (OS && OS.updated) || canon(remoteOsaru) !== canon(OS))) { setOsaru(remoteOsaru, true); wordsChanged = true; }
    const merged = mergeState(S, remote || {});
    const mc = canon(merged);
    if (!remote || mc !== canon(pick(remote)) || pushWords || pushOsaru || pushExplain) {
      const files = { [GIST_FILE]: { content: JSON.stringify(merged) } };
      if (pushExplain) files[EXPLAIN_FILE] = { content: JSON.stringify({ version: EXPL.version, updated: EXPL.updated, explain: EXPL.explain }) };
      if (pushWords) files[WORDS_FILE] = { content: JSON.stringify(MY) };
      if (pushOsaru) files[OSARU_FILE] = { content: JSON.stringify(OS) };
      if (SY.gistId) await gh('/gists/' + SY.gistId, { method: 'PATCH', body: JSON.stringify({ files }) });
      else { const g = await gh('/gists', { method: 'POST', body: JSON.stringify({ description: '英語学習アプリ 進捗データ（自動同期用）', public: false, files }) }); SY.gistId = g.id; }
    }
    // 通信中（数百ms〜数秒）にユーザーが押したチェックを消さないよう、今の端末データともう一度マージする
    // （以前は通信前の内容で上書きしていたため、押した直後にチェックが外れることがあった）
    const latest = mergeState(S, merged);
    const changedLocal = canon(latest) !== canon(pick(S)) || wordsChanged;
    if (canon(latest) !== mc) syncAgain = true; // 通信中に変更があった→もう一度アップ
    Object.assign(S, latest);
    localStorage.setItem(KEY, JSON.stringify(S));
    if (pushWords) SY.wordsDirty = 0;
    if (pushOsaru) SY.osaruDirty = 0;
    if (pushExplain) SY.explainDirty = 0;
    SY.last = now(); SY.err = ''; saveSY(); setSync('ok');
    illRefresh(manual); // イラスト一覧（非公開リポジトリ）も確認
    if (manual) toast('同期完了');
    if (changedLocal) {
      const typing = document.activeElement && /INPUT|TEXTAREA/.test(document.activeElement.tagName);
      if (sheetOpen() || typing || AP) pendingRender = true;
      else if (inQuiz()) { /* 問題を解いている途中は描き直さない */ }
      else if ($('#wlist')) renderWordList(); // スクロール位置を保ったまま反映
      else if ($('#xlist')) renderExqList();
      else render();
    }
  } catch (e) {
    console.error(e); SY.err = String(e.message || e); saveSY(); setSync(navigator.onLine ? 'err' : 'off');
    if (manual) toast('同期エラー：' + SY.err);
  } finally {
    syncing = false;
    if (syncAgain) { syncAgain = false; setTimeout(() => sync(), 800); }
  }
}
function openSyncSettings() {
  const t = SY.last ? new Date(SY.last).toLocaleString('ja-JP') : 'まだ';
  openSheet(`<h3>☁️ 同期設定</h3>
   <p class="small muted">進捗は端末に保存（オフラインOK）。ネットにつながってる時は <b>起動時・操作の数秒後・5分ごと・オンライン復帰時・アプリを閉じる時</b> に自動でGitHub（非公開Gist）とマージ同期する。
   各端末で同じトークンを1回入れるだけ。</p>
   <div class="field"><label>GitHubトークン（gist権限。単語イラストも使うなら repo 権限も）</label><input id="tok" type="password" value="${esc(SY.token || '')}" placeholder="ghp_... / github_pat_..."></div>
   <div class="field"><label>Gist ID（空欄なら自動で探す／作る）</label><input id="gid" value="${esc(SY.gistId || '')}"></div>
   <div class="row"><button class="btn primary" data-act="syncsave">保存して同期</button>
     <button class="btn" data-act="syncnow">今すぐ同期</button>
     ${SY.token ? `<button class="btn" data-act="syncoff" style="color:var(--danger)">この端末の同期を解除</button>` : ''}</div>
   <p class="small muted">最終同期：${esc(t)}${SY.err ? `<br><span style="color:var(--danger)">エラー：${esc(SY.err)}</span>` : ''}</p>
   <div class="field"><label>単語イラスト用の非公開リポジトリ名（トークンに repo 権限が必要）</label><input id="illrepo" value="${esc(SY.illRepo || '')}" placeholder="eigo-illust"></div>
   <p class="small muted">イラスト：${Object.keys(ILL.items).length}枚${ILL.repo ? `（${esc(ILL.repo)}）` : ''}${ILL.err ? `<br><span style="color:var(--danger)">${esc(ILL.err)}</span>` : ''}</p>
   <div class="field"><label>読み上げ速度：<span id="ratev">${P.rate}</span></label><input type="range" id="rate" min="0.6" max="1.2" step="0.05" value="${P.rate}"></div>`);
  $('#rate').addEventListener('input', e => { P.rate = +e.target.value; $('#ratev').textContent = P.rate; savePrefs(); });
}
function exportData() {
  const blob = new Blob([JSON.stringify(pick(S), null, 1)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `eigo-backup-${today()}.json`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
/* ---------- Excel出力（今の絞り込み結果：No・英単語・品詞・日本語訳） ----------
   ライブラリなしで .xlsx（中身はXMLをZIPにまとめたもの）を作る */
const POS_FULL = { '動': '動詞', '名': '名詞', '形': '形容詞', '副': '副詞', '前': '前置詞', '接': '接続詞', '代': '代名詞', '熟': '熟語', '限': '限定詞', '助': '助動詞', '数': '数詞', '間': '間投詞', '不': '不定詞の to' };
const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b) { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC_T[(c ^ b[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
function zipStore(files) { // 無圧縮ZIP
  const enc = new TextEncoder(), parts = [], cen = [];
  let off = 0;
  const d = new Date(), dt = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(), tm = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const put = (dv, list) => list.forEach(([p, v, n]) => n === 4 ? dv.setUint32(p, v, true) : dv.setUint16(p, v, true));
  for (const f of files) {
    const name = enc.encode(f.name), data = enc.encode(f.data), crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    put(h, [[0, 0x04034b50, 4], [4, 20, 2], [6, 0x0800, 2], [8, 0, 2], [10, tm, 2], [12, dt, 2], [14, crc, 4], [18, data.length, 4], [22, data.length, 4], [26, name.length, 2], [28, 0, 2]]);
    const c = new DataView(new ArrayBuffer(46));
    put(c, [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, 0x0800, 2], [10, 0, 2], [12, tm, 2], [14, dt, 2], [16, crc, 4], [20, data.length, 4], [24, data.length, 4], [28, name.length, 2],
      [30, 0, 2], [32, 0, 2], [34, 0, 2], [36, 0, 2], [38, 0, 4], [42, off, 4]]);
    parts.push(h, name, data); cen.push(c, name);
    off += 30 + name.length + data.length;
  }
  const cenSize = cen.reduce((s, x) => s + x.byteLength, 0);
  const e = new DataView(new ArrayBuffer(22));
  put(e, [[0, 0x06054b50, 4], [4, 0, 2], [6, 0, 2], [8, files.length, 2], [10, files.length, 2], [12, cenSize, 4], [16, off, 4], [20, 0, 2]]);
  return new Blob([...parts, ...cen, e], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
function makeXlsx(rows, widths) {
  const x = s => String(s ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const col = i => String.fromCharCode(65 + i);
  const sheetRows = rows.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => {
    const ref = col(ci) + (ri + 1), st = ri === 0 ? ' s="1"' : '';
    return typeof v === 'number' ? `<c r="${ref}"${st}><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr"${st}><is><t xml:space="preserve">${x(v)}</t></is></c>`;
  }).join('')}</row>`).join('');
  const last = col(rows[0].length - 1) + rows.length;
  const NS = 'http://schemas.openxmlformats.org';
  const XH = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  return zipStore([
    { name: '[Content_Types].xml', data: `${XH}<Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>` },
    { name: '_rels/.rels', data: `${XH}<Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${NS}/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `${XH}<workbook xmlns="${NS}/spreadsheetml/2006/main" xmlns:r="${NS}/officeDocument/2006/relationships"><sheets><sheet name="単語" sheetId="1" r:id="rId1"/></sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `${XH}<Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${NS}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${NS}/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    { name: 'xl/styles.xml', data: `${XH}<styleSheet xmlns="${NS}/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Yu Gothic"/></font><font><b/><sz val="11"/><name val="Yu Gothic"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>` },
    { name: 'xl/worksheets/sheet1.xml', data: `${XH}<worksheet xmlns="${NS}/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${sheetRows}</sheetData><autoFilter ref="A1:${last}"/></worksheet>` }
  ]);
}
function exportWordsXlsx() {
  const list = filteredWords();
  if (!list.length) return toast('出力する単語がない');
  const rows = [['No', '英単語', '品詞', '日本語訳', '基本の訳', '基礎']].concat(list.map(w => [w.no || w.oi || w.bi || '', w.w, (w.pos || '').split('・').map(p => POS_FULL[p] || p).join('・'), w.ja || '', w.ja2 || '', w.basic ? w.lv : w.t19 ? '基礎' : '']));
  if (isBasicPage()) rows[0][5] = 'レベル';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(makeXlsx(rows, [8, 22, 10, 60, 40, 6]));
  a.download = `${isBasicPage() ? '基礎' : ''}単語リスト_${today()}_${list.length}語.xlsx`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast(`${list.length}語を Excel に出力した`);
}
function importWords(e) {
  const f = e.target.files[0]; if (!f) return;
  f.text().then(txt => {
    const d = JSON.parse(txt);
    if (d && d.explain && typeof d.explain === 'object') { // 例文解説
      d.updated = d.updated || new Date().toISOString();
      setExplain(d);
      render(); toast(`例文解説 ${Object.keys(d.explain).length}文を読み込んだ`);
      return sync(true);
    }
    if (d && d.courses && typeof d.courses === 'object') { // おさるの教材
      setOsaru(d);
      render(); toast(`おさるの教材（${Object.keys(d.courses).length}コース）を読み込んだ`);
      return sync(true);
    }
    if (!d || !Array.isArray(d.words) || !d.words.every(w => w.id && w.w && w.ja)) throw new Error('bad');
    setMyWords(d);
    render(); toast(`単語データ ${d.words.length}語を読み込んだ`);
    sync(true);
  }).catch(() => toast('読み込み失敗：単語データ／教材データのJSONじゃないかも'));
  e.target.value = '';
}
function importFile(e) {
  const f = e.target.files[0]; if (!f) return;
  f.text().then(txt => { Object.assign(S, mergeState(S, JSON.parse(txt))); save(); render(); toast('バックアップを統合した'); })
    .catch(() => toast('読み込み失敗：JSONじゃないかも'));
}

/* =========================================================
   Events
   ========================================================= */
document.addEventListener('click', e => {
  const go = e.target.closest('[data-go]');
  if (go) { location.hash = go.dataset.go; return; }
  const tab = e.target.closest('.tab');
  if (tab) { location.hash = tab.dataset.tab; return; }
  if (e.target.closest('#syncBtn')) { openSyncSettings(); return; }
  if (e.target.closest('[data-close]')) { closeSheet(); return; }
  const tok = e.target.closest('.tok');
  if (tok) { const box = tok.closest('.exbox'); openWordSheet(tok.dataset.w, box && box.dataset.ctx); return; }
  const a = e.target.closest('[data-act]'); if (!a) return;
  const act = a.dataset.act, card = a.closest('.wcard') || a.closest('[data-wid]');
  const id = card && (card.dataset.id || card.dataset.wid);
  switch (act) {
    case 'say': speak(a.dataset.text); break;
    case 'ill': { const w = id && findWord(id); illOpen(a.dataset.no, w && w.w); break; }
    case 'illclose': illClose(); break;
    case 'mn': openMn(a.dataset.mid); break;
    case 'seqset': seqToggle(); break;
    case 'seqonly': P.seqOnly[seqKey()] = a.checked ? 1 : 0; savePrefs(); renderWordList(); break;
    case 'kana': a.closest('.exbox').querySelector('.kana').classList.toggle('hidden'); a.classList.toggle('primary'); break;
    case 'tr': a.parentElement.querySelector('.exja').classList.toggle('hidden'); break;
    case 'st': { const st = a.dataset.st; setStatus(id, statusOf(id) === st ? 'new' : st); refreshCard(id); break; }
    case 'wpop': openWordDetail(id); break;
    case 'expl': openExplain(a.dataset.eid); break;
    case 'xst': setXst(a.dataset.key, a.dataset.st); break;
    case 'xstf': P.xst[a.dataset.k] = P.xst[a.dataset.k] ? 0 : 1; savePrefs(); a.classList.toggle('on'); renderExqList(); break;
    case 'xoff': exqToggle(a.dataset.key, false); pendingRender = false; renderExqList(); break;
    case 'lvf': FS().lv[a.dataset.k] = FS().lv[a.dataset.k] ? 0 : 1; savePrefs(); a.classList.toggle('on'); renderWordList(); break;
    case 'stf': FS().st[a.dataset.k] = FS().st[a.dataset.k] ? 0 : 1; savePrefs(); a.classList.toggle('on'); renderWordList(); break;
    case 'aptoggle': if (AP) apStop(); else apStart(); break;
    case 'apstop': apStop(); break;
    case 'apnext': apGo(1); break;
    case 'apprev': apGo(-1); break;
    case 'posf': FS().pos[a.dataset.k] = FS().pos[a.dataset.k] ? 0 : 1; savePrefs(); a.classList.toggle('on'); renderWordList(); break;
    case 'srcf': P.src[a.dataset.k] = P.src[a.dataset.k] ? 0 : 1; savePrefs(); a.classList.toggle('on'); renderWordList(); break;
    case 'fbar': $('#fbar').classList.toggle('collapsed'); break;
    case 'bulk': openBulk(); break;
    case 'xlsx': exportWordsXlsx(); break;
    case 'bulkgo': {
      let n = 0;
      $('#bulk').value.split(/\r?\n/).forEach(line => {
        const [w, ...rest] = line.split(/[,\t、，]/); if (!w || !w.trim()) return;
        if (WMAP[w.trim().toLowerCase()]) return;
        const cid = 'c_' + w.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_');
        S.custom[cid] = { w: w.trim(), ja: rest.join(',').trim(), note: '', ex: '', exJa: '', src: 'まとめて追加', t: now() }; n++;
      });
      if (n) { bump('a', n); save(); } closeSheet(); toast(`${n} 語追加した`); if (parseHash().sub === 'words') renderWordList(); break;
    }
    case 'addc': addCustom($('#nw').value, $('#nja').value, $('#nnote').value, a.dataset.ctx); closeSheet(); rerenderSentences(); break;
    case 'editc': openEditCustom(a.dataset.cid || id); break;
    case 'savec': { const c = S.custom[a.dataset.cid]; Object.assign(c, { w: $('#ew').value.trim() || c.w, ja: $('#eja').value, note: $('#enote').value, ex: $('#eex').value, t: now() }); save(); closeSheet(); render(); break; }
    case 'delc': if (confirm('この単語を削除する？')) { S.custom[a.dataset.cid] = { ...S.custom[a.dataset.cid], del: 1, t: now() }; save(); closeSheet(); render(); } break;
    case 'jumpb': closeSheet(); query = a.dataset.w; lastList = 'basic'; P.seqOnly.basic = 0; P.bf = { st: Object.fromEntries(STATUSES.map(s => [s.k, 1])), pos: { '動': 1, '名': 1, '形': 1, '副': 1, other: 1 }, lv: { A1: 1, A2: 1 } };
      if (isBasicPage()) renderWords(); else location.hash = 'study/basic'; break;
    case 'jump': closeSheet(); query = a.dataset.w; lastList = 'words'; P.seqOnly.words = 0; P.st = Object.fromEntries(STATUSES.map(s => [s.k, 1])); P.src = { reg: 1, add: 1 }; P.pos = { '動': 1, '名': 1, '形': 1, '副': 1, other: 1 }; P.lv = { b: 1, a: 1 }; P.day = '';
      if (parseHash().sub === 'words') renderWords(); else location.hash = 'study/words'; break;
    case 'chunk': P.chunk = !P.chunk; savePrefs(); render(); break;
    case 'ldone': { const lid = a.dataset.id, was = S.lessons[lid] && S.lessons[lid].done; S.lessons[lid] = { done: !was, t: now() }; if (!was) bump('l'); save(); render(); if (!was) toast('レッスン完了！'); break; }
    case 'syncset': openSyncSettings(); break;
    case 'syncsave': SY.token = $('#tok').value.trim(); SY.gistId = $('#gid').value.trim(); SY.illRepo = $('#illrepo').value.trim(); saveSY(); closeSheet(); sync(true); illRefresh(true); break;
    case 'syncnow': closeSheet(); sync(true); break;
    case 'syncoff': if (confirm('この端末の同期設定を消す？（学習データは端末に残る）')) { SY = {}; saveSY(); setSync('none'); closeSheet(); } break;
    case 'export': exportData(); break;
    // 問題
    case 'qpick': if (QZ && !QZ.judged) { const q = QZ.qs[QZ.i]; QZ.picked = +a.dataset.k; judge(QZ.picked === q.a); } break;
    case 'qput': if (QZ && !QZ.judged) { QZ.ans.push(QZ.pool.splice(+a.dataset.k, 1)[0]); renderQuiz(); } break;
    case 'qback': if (QZ && !QZ.judged) { QZ.pool.push(QZ.ans.splice(+a.dataset.k, 1)[0]); renderQuiz(); } break;
    case 'qreset': if (QZ && !QZ.judged) { QZ.pool = QZ.pool.concat(QZ.ans); QZ.ans = []; renderQuiz(); } break;
    case 'qcheck': if (QZ && !QZ.judged && !QZ.pool.length) {
      const q = QZ.qs[QZ.i], norm = s => s.toLowerCase().replace(/[’]/g, "'").replace(/[.,?!]/g, '').replace(/\s+/g, ' ').trim();
      judge(norm(QZ.ans.map(c => c.t).join(' ')) === norm(orderChunks(q).join(' ')));
    } break;
    case 'qnext': if (QZ) { if (QZ.i + 1 < QZ.qs.length) { QZ.i++; prepQ(); renderQuiz(); window.scrollTo(0, 0); } else finishQuiz(); } break;
    case 'qquit': if (!QZ || !QZ.ok.length || confirm('途中でやめる？（結果は保存されない）')) location.hash = QZ ? QZ.back : 'study/osaru'; break;
    case 'qretry': { const h = parseHash(); const base = h.parts.slice(0, h.parts.indexOf('quiz') + 1).join('/'); const target = base + (a.dataset.wrong ? '/wrong' : '');
      if (location.hash.slice(1) === target) render(); else location.hash = target; break; }
  }
});
document.addEventListener('change', e => {
  const a = e.target.closest('[data-act]'); if (!a) return;
  if (a.dataset.act === 'done') { const id = a.closest('.wcard').dataset.id; setStatus(id, a.checked ? 'done' : 'new'); refreshCard(id); }
  if (a.dataset.act === 'exq') exqToggle(a.dataset.key, a.checked);
  if (a.dataset.act === 'fld') { P.fields[a.dataset.k] = a.checked ? 1 : 0; savePrefs(); renderWordList(); }
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && sheetOpen()) closeSheet(); });
function rerenderSentences() { // 追加単語の下線を反映
  const r = parseHash();
  if ($('#wlist')) renderWordList(); else if (r.sub === 'grammar' && r.id) renderLesson(r.id);
  else if (r.sub === 'osaru' && !inQuiz()) render();
}

/* ---------- 学習時間の計測（操作があった時だけカウント） ---------- */
let lastInteract = now();
['pointerdown', 'keydown', 'scroll', 'touchstart'].forEach(ev => addEventListener(ev, () => { lastInteract = now(); }, { passive: true }));
setInterval(() => {
  if (document.visibilityState === 'visible' && now() - lastInteract < 120000) { bump('sec', 15); save(true); }
}, 15000);

/* ---------- 自動同期トリガー ---------- */
addEventListener('online', () => sync());
addEventListener('offline', () => setSync('off'));
document.addEventListener('visibilitychange', () => sync());
setInterval(() => sync(), 5 * 60 * 1000);

/* ---------- boot ---------- */
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').then(reg => {
    reg.update();
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update(); });
  });
  // 新しい版が入ったら1回だけ自動で再読み込み（再生中・入力中は避ける）
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloaded) return;
    const busy = AP || sheetOpen() || (document.activeElement && /INPUT|TEXTAREA/.test(document.activeElement.tagName));
    if (busy) { toast('新しい版があるよ。アプリを開き直すと反映される'); return; }
    reloaded = true; location.reload();
  });
}
setSync(SY.token ? (navigator.onLine ? 'ok' : 'off') : 'none');
render();
// 例文解説は IndexedDB から非同期で読むので、読めたら「例文解説」ボタンを出すために描き直す
explainReady.then(() => { if (!EXPL || inQuiz() || sheetOpen()) return; if ($('#wlist')) renderWordList(); else if (isExqPage()) renderExqList(); });
sync();
