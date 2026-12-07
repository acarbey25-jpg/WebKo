// WebKo ikon seti: tamamı kodla çizilen SVG'ler (harici görsel dosyası gerekmez).
(function () {
  const grad = (id, a, b) => `<linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>`;
  const defs = '<defs>' + grad('s', '#f4f7fb', '#5d6672') + grad('g', '#ffe9a0', '#9a6a18') + grad('w', '#b9834c', '#4a2d16') +
    grad('l', '#8a5e3c', '#3a2415') + grad('r', '#ff8a7a', '#8d0f1d') + grad('b', '#8fd0ff', '#14388f') + grad('p', '#e0b0ff', '#4b1c8a') + '</defs>';
  const url = (body, bg) => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">${defs}` +
    (bg ? `<radialGradient id="k" cx=".5" cy=".5" r=".7"><stop offset="0" stop-color="${bg[0]}"/><stop offset="1" stop-color="${bg[1]}"/></radialGradient><rect width="64" height="64" fill="url(#k)"/>` : '') +
    `<g stroke="#140d06" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round">${body}</g></svg>`);
  const P = (d, f, extra = '') => `<path d="${d}" fill="${f}" ${extra}/>`;
  const L = (d, c, w) => `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}"/>`;
  const C = (x, y, r, f, extra = '') => `<circle cx="${x}" cy="${y}" r="${r}" fill="${f}" ${extra}/>`;
  const potion = (f) => P('M26 8h12v6h-2v10c9 4 13 10 13 18 0 9-7 15-17 15S15 51 15 42c0-8 4-14 13-18V14h-2z', '#cfe3ee', 'fill-opacity=".35"') +
    P('M18 41c0-4 3-8 6-9h16c4 2 6 5 6 10 0 7-6 12-14 12s-14-5-14-13z', f) + P('M25 6h14v7H25z', 'url(#w)') + L('M23 40c0-4 2-6 4-7', '#fff', 2.5);

  const items = {
    weapon: L('M16 54L42 20', 'url(#w)', 6) + P('M34 10c10-3 20 4 21 15-5 0-8 2-10 8L31 22c4-3 4-7 3-12z', 'url(#s)'),
    raptor: L('M14 56L40 14', 'url(#w)', 5) + P('M36 14c13-8 22 2 20 22-4-12-10-16-24-12z', 'url(#g)') + C(39, 17, 4, 'url(#r)'),
    bow: L('M18 8c34 8 34 40 0 48', 'url(#w)', 5) + L('M18 8v48', '#e8dfc9', 1.5) + L('M10 32h40', '#d8c49a', 2.5) + P('M48 27l10 5-10 5z', 'url(#s)'),
    crossbow: P('M28 16h8v42h-8z', 'url(#w)') + L('M8 28c12-18 36-18 48 0', 'url(#s)', 5) + L('M8 28l24 10 24-10', '#e8dfc9', 1.5) + P('M32 4l5 12H27z', 'url(#s)'),
    staff: L('M18 56L42 18', 'url(#w)', 5) + C(45, 15, 9, 'url(#b)') + L('M36 14c0 9 6 12 14 9', 'url(#g)', 3) + C(42, 12, 2.5, '#fff', 'stroke="none"'),
    shield: P('M32 6l22 8v16c0 15-9 24-22 29C19 54 10 45 10 30V14z', 'url(#s)') + P('M32 13l15 6v11c0 10-6 17-15 21-9-4-15-11-15-21V19z', 'url(#b)') + P('M29 21h6v8h8v6h-8v12h-6V35h-8v-6h8z', 'url(#g)'),
    head: P('M14 34c0-18 8-26 18-26s18 8 18 26v20l-10-5V37H24v12l-10 5z', 'url(#s)') + P('M18 30h28v6H35v16h-6V36H18z', '#1b1b22') + L('M32 8v20', 'url(#g)', 3),
    arms: P('M20 28V14c0-5 6-5 6 0v10-14c0-5 6-5 6 0v14-12c0-5 6-5 6 0v14-9c0-5 6-5 6 0v21c0 8-3 10-3 14H23c0-5-4-9-11-17-3-5 2-8 5-4z', 'url(#s)') + P('M21 51h22v8H21z', 'url(#g)'),
    chest: P('M18 8l8 4c3 4 9 4 12 0l8-4 12 10-6 11-6-3v28c-9 6-23 6-32 0V26l-6 3-6-11z', 'url(#s)') + L('M32 18v38M20 40h24', 'url(#g)', 2.5) + C(32, 30, 5, 'url(#b)'),
    legs: P('M17 8h30l5 50H37l-5-32-5 32H12z', 'url(#l)') + P('M17 8h30l1 7H16z', 'url(#g)') + L('M17 38h9M38 38h9', 'url(#s)', 5),
    feet: P('M18 8h18v30c10 3 20 6 20 14v6H18z', 'url(#l)') + P('M17 8h20v8H17z', 'url(#g)') + P('M18 52h38v6H18z', '#25160c'),
    ring: C(32, 38, 17, 'none', 'stroke="url(#g)" stroke-width="8"') + P('M32 6l11 11-11 11-11-11z', 'url(#r)'),
    earring: L('M32 6c10 0 10 12 0 14', 'url(#g)', 4) + C(32, 24, 5, 'url(#g)') + P('M32 29c10 12 14 17 14 22a14 12 0 01-28 0c0-5 4-10 14-22z', 'url(#b)'),
    necklace: L('M10 8c2 24 12 32 22 32s20-8 22-32', 'url(#g)', 3.5) + P('M32 36l12 12-12 12-12-12z', 'url(#g)') + C(32, 48, 5, 'url(#b)'),
    belt: P('M4 24c18 6 38 6 56 0v14c-18 6-38 6-56 0z', 'url(#l)') + P('M22 22h20v22H22z', 'url(#g)') + P('M28 28h8v10h-8z', '#2a1b0c'),
    upgradeScroll: P('M14 14h34v38H14z', '#e8d7a8') + P('M10 10c10-4 6 8 4 6h36c6-2 6-10 0-8H14z', 'url(#w)') + P('M8 52c-2 8 8 8 10 4h34c4-2 2-8-4-6H12z', 'url(#w)') + L('M22 24h18M22 31h18M22 38h10', '#6b5330', 2) + C(42, 43, 7, 'url(#r)'),
    protectionCharm: P('M32 6l20 14-6 30-14 9-14-9-6-30z', 'url(#g)') + P('M32 16l11 9-4 19-7 6-7-6-4-19z', 'url(#p)') + L('M32 22v22M25 31h14', '#fff', 2.5),
    hpPotion: potion('url(#r)'),
    mpPotion: potion('url(#b)'),
    unknown: C(32, 32, 20, 'url(#s)'),
    coin: C(24, 42, 14, 'url(#g)') + C(42, 42, 14, 'url(#g)') + C(33, 26, 14, 'url(#g)') + L('M33 19v14', '#8a5a10', 3),
  };

  const sky = ['#3b6fb0', '#0b1630'], fire = ['#a8441a', '#2a0a05'], green = ['#2f8a4a', '#062414'], violet = ['#6a3fb0', '#170a33'], gold = ['#a87a1c', '#2b1a04'];
  const skills = {
    warrior1: url(L('M12 52L46 14M52 52L18 14', 'url(#s)', 6) + L('M12 40l12 12M40 52l12-12', 'url(#g)', 5), gold),
    warrior4: url(P('M32 6l6 17 18-6-11 15 13 11-18 2-1 17-9-14-14 11 5-18-15-9 18-3-2-18z', 'url(#g)') + C(32, 33, 8, '#fff6c8'), fire),
    archer1: url(L('M12 52L48 16', '#e8dfc9', 4) + P('M40 10h16v16l-6-4z', 'url(#s)') + L('M8 38l14-14M24 56l16-16', '#8fd0ff', 3), sky),
    archer4: url(P('M30 10h12v24c8 3 14 6 14 12v6H30z', 'url(#l)') + L('M6 20h18M4 32h20M8 44h16', '#cdefff', 4), sky),
    priest1: url(P('M32 4l6 22 22 6-22 6-6 22-6-22-22-6 22-6z', '#fff3b0') + C(32, 32, 8, '#fff'), gold),
    priest4: url(P('M25 10h14v15h15v14H39v15H25V39H10V25h15z', '#b8ffc8') + C(32, 32, 26, 'none', 'stroke="#7dffa0" stroke-width="2"'), green),
    mage1: url(P('M52 10C30 12 10 28 12 42s18 20 28 8c8-10 4-24 12-40z', 'url(#r)') + C(27, 41, 11, '#ffb52e') + C(25, 43, 5, '#fff3b0'), fire),
    mage4: url(L('M32 4v56M4 32h56M12 12l40 40M52 12L12 52', '#bfe3ff', 3.5) + C(32, 32, 13, 'url(#b)') + C(32, 32, 5, '#fff'), violet),
    hp: url(potion('url(#r)'), ['#5a1a1a', '#1a0606']),
    mp: url(potion('url(#b)'), ['#16305a', '#060d1c']),
    dash: url(P('M16 12l24 20-24 20 6-20zM36 12l24 20-24 20 6-20z', '#cdefff') + L('M4 32h14', '#cdefff', 4), sky),
    target: url(C(32, 32, 20, 'none', 'stroke="#ffd36b" stroke-width="4"') + C(32, 32, 7, 'url(#r)') + L('M32 4v14M32 46v14M4 32h14M46 32h14', '#ffd36b', 4), fire),
    chase: url(L('M14 54L44 20', 'url(#s)', 6) + P('M40 8h18v18l-8-4z', 'url(#s)') + L('M10 40l16 16', 'url(#g)', 5) + L('M6 14h18M4 24h14', '#fff', 3), violet),
    inv: url(P('M14 24c0-6 8-8 18-8s18 2 18 8l4 26c0 6-10 8-22 8s-22-2-22-8z', 'url(#l)') + L('M24 18c0-12 16-12 16 0', 'url(#g)', 4) + P('M26 30h12v12H26z', 'url(#g)'), gold),
    map: url(P('M8 14l16-6 16 6 16-6v42l-16 6-16-6-16 6z', '#e8d7a8') + L('M24 8v42M40 14v42', '#8a6a30', 2) + L('M14 40c8-14 20 4 32-14', '#a3231f', 3), green),
    home: url(P('M8 32L32 10l24 22h-7v22H15V32z', 'url(#g)') + P('M27 38h10v16H27z', 'url(#w)'), sky),
    settings: url(P('M28 6h8l2 8 7 3 7-4 6 6-4 7 3 7 7 2v8l-8 2-3 7 4 7-6 6-7-4-7 3-2 7h-8l-2-8-7-3-7 4-6-6 4-7-3-7-7-2v-8l8-2 3-7-4-7 6-6 7 4 7-3z', 'url(#s)', 'transform="translate(5 4) scale(.84)"') + C(32, 32, 8, '#222'), violet),
  };

  const cache = {};
  window.WK_ICONS = {
    item: (type) => cache[type] || (cache[type] = url(items[type] || items.unknown)),
    skill: (id) => skills[id] || skills.settings,
  };
})();
