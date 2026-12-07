// Arayüz ayarları: panelleri sürükleyip taşıma, renk teması, grafik kalitesi, giriş ekranı manzarası.
(function () {
  const $ = (id) => document.getElementById(id);
  const store = {
    get(k, d) { try { const v = localStorage.getItem('webko.' + k); return v === null ? d : JSON.parse(v); } catch (_) { return d; } },
    set(k, v) { try { localStorage.setItem('webko.' + k, JSON.stringify(v)); } catch (_) {} },
  };

  // ---------- Renk teması (köşe taşları) ----------
  const GEMS = { mavi: ['#9fe0ff', '#1546b0'], yesil: ['#b5ffb0', '#14752c'], kirmizi: ['#ffb0a0', '#98101c'], mor: ['#efc0ff', '#6414a0'] };
  const GEM_NAMES = { mavi: 'Mavi', yesil: 'Yeşil', kirmizi: 'Kızıl', mor: 'Mor' };
  function setTheme(name) {
    const [a, b] = GEMS[name] || GEMS.mavi;
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 40 40'><path d='M20 1l19 19-19 19L1 20z' fill='#c99d48' stroke='#1c1206' stroke-width='2'/><path d='M20 8l12 12-12 12L8 20z' fill='${b}' stroke='#3a2808' stroke-width='1.5'/><path d='M20 8l12 12H20z' fill='${a}' opacity='.85'/><path d='M20 20L8 20 20 32z' fill='#000' opacity='.3'/></svg>`;
    document.documentElement.style.setProperty('--gem', `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}")`);
    store.set('theme', name);
  }

  // ---------- Giriş ekranı: yıldızlı alacakaranlık, tepeler, çamlar ----------
  function duskScene() {
    let seed = 7; const r = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    let stars = '', pines = '';
    for (let i = 0; i < 90; i++) stars += `<circle cx='${(r() * 1600) | 0}' cy='${(r() * 480) | 0}' r='${(0.6 + r()).toFixed(1)}' fill='#fff' opacity='${(0.35 + r() * 0.6).toFixed(2)}'/>`;
    for (let i = 0; i < 80; i++) { const x = r() * 1600, h = 70 + r() * 150, y = 800 + r() * 110; pines += `<path d='M${x | 0} ${(y - h) | 0}l${(h * 0.17) | 0} ${h | 0}h-${(h * 0.34) | 0}z' fill='#12101c'/>`; }
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1600 900' preserveAspectRatio='xMidYMax slice'><linearGradient id='s' x1='0' y1='0' x2='0' y2='1'><stop offset='0' stop-color='#120f22'/><stop offset='.45' stop-color='#3a2743'/><stop offset='.72' stop-color='#6b4048'/></linearGradient><rect width='1600' height='900' fill='url(#s)'/>${stars}<path d='M0 640C200 600 380 690 600 660S900 520 1100 540s320 130 500 90v270H0z' fill='#35294a'/><path d='M0 720c250-70 430 20 700 0s520-110 900-10v190H0z' fill='#221c33'/>${pines}<path d='M0 850c400-30 900 30 1600-10v60H0z' fill='#0e0c16'/></svg>`;
    return `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}")`;
  }

  // ---------- Taşınabilir paneller ----------
  const MOVABLE = ['quest', 'stats', 'skillbar', 'xpBar', 'minimapBox', 'chatBox', 'log', 'partyPanel', 'inv'];
  let layout = store.get('layout', {});
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  function place(el, x, y) {
    const z = parseFloat(getComputedStyle(el).zoom) || 1;
    Object.assign(el.style, { left: x / z + 'px', top: y / z + 'px', right: 'auto', bottom: 'auto', transform: 'none' });
  }
  // Konumlar ekran boyutundan bağımsız oran olarak saklanır; pencere küçülse de panel ekranda kalır.
  function applyOne(id) {
    const el = $(id), pos = layout[id]; if (!el || !pos) return;
    const rect = el.getBoundingClientRect(); if (!rect.width) return;
    place(el, pos[0] * Math.max(0, innerWidth - rect.width), pos[1] * Math.max(0, innerHeight - rect.height));
  }
  const applyLayout = () => MOVABLE.forEach(applyOne);
  function resetLayout() {
    layout = {}; store.set('layout', layout);
    for (const id of MOVABLE) { const el = $(id); if (el) for (const p of ['left', 'top', 'right', 'bottom', 'transform']) el.style[p] = ''; }
  }
  function makeMovable(id) {
    const el = $(id); if (!el) return;
    el.classList.add('movable');
    el.addEventListener('pointerdown', (e) => {
      // Envanter her zaman başlığından tutularak taşınabilir; diğerleri düzenleme modunda.
      const byHeader = id === 'inv' && e.target.closest('.inv-head') && !e.target.classList.contains('x');
      const byMapTitle = id === 'minimapBox' && e.target.id === 'minimapTitle';
      if (!document.body.classList.contains('editing') && !byHeader && !byMapTitle) return;
      e.preventDefault();
      const rect = el.getBoundingClientRect(), ox = e.clientX - rect.left, oy = e.clientY - rect.top;
      const move = (ev) => {
        const maxX = Math.max(0, innerWidth - rect.width), maxY = Math.max(0, innerHeight - rect.height);
        const x = clamp(ev.clientX - ox, 0, maxX), y = clamp(ev.clientY - oy, 0, maxY);
        place(el, x, y);
        layout[id] = [maxX ? x / maxX : 0, maxY ? y / maxY : 0];
      };
      const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); store.set('layout', layout); };
      addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
    });
    new ResizeObserver(() => applyOne(id)).observe(el);   // panel görünür olunca kayıtlı yerine gider
  }
  function setEditing(on) {
    document.body.classList.toggle('editing', on);
    $('layoutBtn').textContent = on ? '✔' : '✥';
    const b = $('editLayout'); b.classList.toggle('on', on); b.textContent = on ? 'Kilitle' : 'Taşı';
  }

  // ---------- Ayarlar paneli ----------
  function init(onQuality) {
    const group = (title, key, options, current, apply) => {
      const h = document.createElement('b'); h.textContent = title;
      const row = document.createElement('div'); row.className = 'row';
      for (const [value, label] of options) {
        const btn = document.createElement('button'); btn.type = 'button'; btn.textContent = label;
        btn.classList.toggle('on', value === current);
        btn.onclick = () => { row.querySelectorAll('button').forEach((x) => x.classList.remove('on')); btn.classList.add('on'); store.set(key, value); apply(value); };
        row.appendChild(btn);
      }
      $('settingsPanel').append(h, row);
    };
    const theme = store.get('theme', 'mavi'), quality = store.get('quality', 'auto');
    setTheme(theme);
    group('Taş rengi', 'theme', Object.keys(GEMS).map((k) => [k, GEM_NAMES[k]]), theme, setTheme);
    group('Grafik', 'quality', [['auto', 'Oto'], ['low', 'Düşük'], ['mid', 'Orta'], ['high', 'Yüksek']], quality, onQuality);
    // Skill bar yönü: yatay / dikey
    const setBar = (value) => {
      document.body.classList.toggle('bar-vertical', value === 'v');
      delete layout.skillbar; store.set('layout', layout);
      for (const p of ['left', 'top', 'right', 'bottom', 'transform']) $('skillbar').style[p] = '';
    };
    const bar = store.get('bar', 'h');
    document.body.classList.toggle('bar-vertical', bar === 'v');
    group('Skill bar', 'bar', [['h', 'Yatay'], ['v', 'Dikey']], bar, setBar);
    const h = document.createElement('b'); h.textContent = 'Arayüz yerleşimi';
    const row = document.createElement('div'); row.className = 'row';
    row.innerHTML = '<button type="button" id="editLayout">Taşı</button><button type="button" id="resetLayout">Sıfırla</button>';
    $('settingsPanel').append(h, row);
    $('editLayout').onclick = () => setEditing(!document.body.classList.contains('editing'));
    $('resetLayout').onclick = resetLayout;
    $('layoutBtn').onclick = () => setEditing(!document.body.classList.contains('editing'));
    $('settingsBtn').onclick = () => toggleSettings();
    addEventListener('keydown', (e) => { if (e.code === 'Escape') { setEditing(false); toggleSettings(false); } });
    MOVABLE.forEach(makeMovable);
    addEventListener('resize', applyLayout);
    $('authScreen').style.background = duskScene();
    onQuality(quality);
  }
  function toggleSettings(force) {
    const el = $('settingsPanel');
    el.style.display = (force !== undefined ? force : el.style.display !== 'block') ? 'block' : 'none';
  }
  window.WK_UI = { init, toggleSettings, applyLayout };
})();
