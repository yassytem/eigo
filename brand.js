// やすしの英語！ TOPのヒーロー表示（app.js とは独立）
(function () {
  const hero = document.getElementById('yxHero');
  const art = document.getElementById('yxArt');
  const greet = document.getElementById('yxGreet');
  const isTop = () => { const p = (location.hash.slice(1) || 'study').split('/'); return p[0] === 'study' && !p[1]; };
  const upd = () => document.body.classList.toggle('yx-top', isTop());
  addEventListener('hashchange', upd); upd();

  // 時間帯のあいさつ
  const h = new Date().getHours();
  greet.textContent = h < 11 ? '🌅 朝イチの一貫！'
    : h < 17 ? '🍣 へい、らっしゃい！'
    : h < 22 ? '🏮 夜の部、開店！'
    : '🌙 サクッと一貫だけ';

  // ChatGPTで作った絵（img/yasushi.png）を置いたら、そっちを優先して使う
  const t = new Image();
  t.onload = () => { art.src = t.src; hero.classList.add('has-photo'); };
  t.src = 'img/yasushi.png';
})();
