'use strict';
/* =========================================================
   単語イラスト（非公開）
   ・イラストは GitHub の「非公開リポジトリ」（既定名 eigo-illust）に置く。公開リポジトリには置かない
   ・ファイル名は「00303_headache.png」形式。先頭の番号＝単語の No
   ・同期トークン（repo 権限つき）で一覧と画像を読む。一度見た画像は端末に保存（オフラインでも見られる）
   app.js より先に読む（関数だけ定義。SY / toast などは呼ばれた時に app.js のものを使う）
   ========================================================= */
const ILL_KEY = 'eigo001_illust';
const ILL_CACHE = 'eigo-illust-v1';           // sw.js の古いキャッシュ削除の対象外にしてある
let ILL = (() => { try { return JSON.parse(localStorage.getItem(ILL_KEY)) || {}; } catch { return {}; } })();
ILL.items = ILL.items || {};                   // { "303": { path, sha } }
const illSave = () => localStorage.setItem(ILL_KEY, JSON.stringify(ILL));
const illRepoName = () => ((typeof SY !== 'undefined' && SY.illRepo) || 'eigo-illust').trim();
const illHas = w => !!(w && w.no && ILL.items[String(w.no)]);

// 単語カードの「イラスト」ボタン（ある＝色付き／ない＝グレー）
function illBtn(w) {
  if (!w || w.osaru || w.basic) return '';
  const on = illHas(w);
  return `<button class="ill-btn ${on ? 'on' : ''}" data-act="ill" data-no="${w.no || ''}" title="${on ? 'イラストを見る' : 'イラストはまだない'}">イラスト</button>`;
}
function illPaint() {
  document.querySelectorAll('.ill-btn').forEach(b => {
    const on = !!ILL.items[b.dataset.no];
    b.classList.toggle('on', on); b.title = on ? 'イラストを見る' : 'イラストはまだない';
  });
}

async function illApi(path, accept) {
  const r = await fetch('https://api.github.com' + path, {
    headers: { Accept: accept || 'application/vnd.github+json', Authorization: 'Bearer ' + SY.token }, cache: 'no-store' });
  if (!r.ok) {
    const e = new Error(r.status === 404 ? 'イラスト用リポジトリが見つからない（名前、またはトークンの repo 権限を確認）'
      : r.status === 401 ? 'トークンが無効（401）' : r.status === 409 ? 'リポジトリが空' : 'HTTP ' + r.status);
    e.status = r.status; throw e;
  }
  return r;
}

// イラスト一覧を取り直す（10分以内に取ってたら省略。force で必ず）
let illBusy = null;
function illRefresh(force) {
  if (typeof SY === 'undefined' || !SY.token || !navigator.onLine) return Promise.resolve();
  if (!force && ILL.at && Date.now() - ILL.at < 10 * 60 * 1000 && ILL.repoKey === illRepoName()) return Promise.resolve();
  if (illBusy) return illBusy;
  illBusy = (async () => {
    try {
      let repo = illRepoName();
      if (!repo.includes('/')) {
        if (!ILL.login) ILL.login = (await (await illApi('/user')).json()).login;
        repo = ILL.login + '/' + repo;
      }
      const items = {};
      try {
        const t = await (await illApi(`/repos/${repo}/git/trees/HEAD?recursive=1`)).json();
        for (const e of t.tree || []) {
          if (e.type !== 'blob') continue;
          const m = e.path.split('/').pop().match(/^0*(\d+)_.+\.(png|jpe?g|webp|gif)$/i);
          if (m) items[String(+m[1])] = { path: e.path, sha: e.sha };
        }
      } catch (e) { if (e.status !== 409) throw e; }  // 409＝まだ空のリポジトリ
      ILL.items = items; ILL.repo = repo; ILL.err = '';
    } catch (e) { ILL.err = String(e.message || e); console.warn(e); }
    ILL.at = Date.now(); ILL.repoKey = illRepoName(); illSave(); illPaint();
    illBusy = null;
  })();
  return illBusy;
}

// 画像本体：端末キャッシュ → なければ GitHub から取って縮小して保存
async function illBlob(it) {
  const key = location.origin + '/__illust/' + it.sha;
  let c = null;
  try { c = await caches.open(ILL_CACHE); const hit = await c.match(key); if (hit) return hit.blob(); } catch { c = null; }
  const path = it.path.split('/').map(encodeURIComponent).join('/');
  const r = await illApi(`/repos/${ILL.repo}/contents/${path}`, 'application/vnd.github.raw+json');
  const blob = await illShrink(await r.blob());
  if (c) try { await c.put(key, new Response(blob, { headers: { 'Content-Type': blob.type || 'image/jpeg' } })); } catch { }
  return blob;
}
async function illShrink(blob) {   // 2MBのPNG → 長辺1200pxのJPEG（200KB前後）にして保存容量を節約
  try {
    const bmp = await createImageBitmap(blob);
    const s = Math.min(1, 1200 / Math.max(bmp.width, bmp.height));
    if (s >= 1 && blob.size < 500000) return blob;
    const cv = document.createElement('canvas');
    cv.width = Math.round(bmp.width * s); cv.height = Math.round(bmp.height * s);
    cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
    return await new Promise(res => cv.toBlob(b => res(b || blob), 'image/jpeg', 0.86));
  } catch { return blob; }
}

// 表示（全画面。右上の × か、背景タップ、Esc で閉じる）
let illSeq = 0, illUrl = '';
function illViewer() {
  let el = document.getElementById('illv');
  if (!el) {
    el = document.createElement('div');
    el.id = 'illv'; el.className = 'illv hidden'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true');
    el.innerHTML = `<div class="illv-bg" data-act="illclose"></div>
      <figure class="illv-box"><img alt=""><figcaption class="illv-msg"></figcaption>
      <button class="illv-x" data-act="illclose" aria-label="閉じる" title="閉じる">×</button></figure>`;
    document.body.appendChild(el);
  }
  return { el, img: el.querySelector('img'), msg: el.querySelector('.illv-msg') };
}
async function illOpen(no, word) {
  const it = ILL.items[String(no)];
  if (!it) {
    toast(!SY.token ? '同期設定（トークン）をするとイラストが見られるよ'
      : ILL.err ? 'イラストの読み込みエラー：' + ILL.err : 'この単語のイラストはまだないよ');
    return;
  }
  const v = illViewer(), seq = ++illSeq;
  if (illUrl) { URL.revokeObjectURL(illUrl); illUrl = ''; }
  v.img.removeAttribute('src'); v.img.alt = word ? `${word} のイラスト` : 'イラスト';
  v.msg.textContent = '読み込み中…'; v.el.classList.remove('hidden');
  try {
    const blob = await illBlob(it);
    if (seq !== illSeq) return;
    illUrl = URL.createObjectURL(blob); v.img.src = illUrl; v.msg.textContent = '';
  } catch (e) {
    if (seq !== illSeq) return;
    v.msg.textContent = navigator.onLine ? '読み込めなかった：' + (e.message || e) : 'オフライン中で、まだこの端末に保存されてないイラストだよ';
  }
}
function illClose() {
  const el = document.getElementById('illv'); if (!el) return;
  illSeq++; el.classList.add('hidden');
  if (illUrl) { URL.revokeObjectURL(illUrl); illUrl = ''; }
}
const illOpenNow = () => { const el = document.getElementById('illv'); return !!el && !el.classList.contains('hidden'); };
document.addEventListener('keydown', e => { if (e.key === 'Escape' && illOpenNow()) { e.stopImmediatePropagation(); illClose(); } }, true);
