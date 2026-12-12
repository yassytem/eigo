// やすしの英語！ TOP画面のときだけヒーロー（メインビジュアル）を出す（app.js とは独立）
(function () {
  const isTop = () => { const p = (location.hash.slice(1) || 'study').split('/'); return p[0] === 'study' && !p[1]; };
  const upd = () => document.body.classList.toggle('yx-top', isTop());
  addEventListener('hashchange', upd); upd();
})();
