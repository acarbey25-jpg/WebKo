const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

// ---------- Ayarlar ----------
const PORT = 3000;
const TICK_MS = 50;          // saniyede 20 güncelleme
const SPEED = 6;             // oyuncu hızı
const MAP_HALF = 50;
const MOB_COUNT = 12;
const MOB_RESPAWN_MS = 8000;
const PLAYER_RESPAWN_MS = 3000;
const ATTACK_RANGE = 3.5;
const ATTACK_CD = 1000;
const AGGRO_RANGE = 9;
const SKILL1_MANA = 15;      // 1 tuşu: Güçlü Vuruş
const CD = { 1: 2500, 2: 5000, 3: 5000 };

const rand = (a, b) => a + Math.random() * (b - a);
const randInt = (a, b) => Math.floor(rand(a, b + 1));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const maxHpFor = (lvl) => 100 + (lvl - 1) * 25;
const expNeedFor = (lvl) => lvl * 60;
const maxManaFor = (lvl) => 50 + (lvl - 1) * 10;

// ---------- Eşya / envanter sistemi ----------
const BAG_SIZE = 24;
const RARITY_NAMES = ['Common', 'Uncommon', 'Rare', 'Legend'];
const RARITY_COLORS = ['#ffffff', '#4cd964', '#5aa9ff', '#ffcc33'];   // beyaz, yeşil, mavi, sarı
const RARITY_MULT = [1, 1.4, 1.9, 2.8];
const RARITY_PREFIX = ['', 'Sağlam', 'Usta İşi', 'Efsanevi'];
const SELL_BASE = [4, 12, 40, 160];

// Hangi eşya türü hangi slota takılır (boşsa ilk sıradaki seçilir)
const SLOTS_FOR = {
  weapon: ['weaponR', 'weaponL'], head: ['head'], arms: ['arms'], chest: ['chest'],
  legs: ['legs'], feet: ['feet'], ring: ['ring1', 'ring2'], earring: ['earring1', 'earring2'],
  necklace: ['necklace'], belt: ['belt'],
};
const ALL_SLOTS = ['weaponL', 'weaponR', 'head', 'arms', 'chest', 'legs', 'feet',
  'ring1', 'ring2', 'earring1', 'earring2', 'necklace', 'belt'];

// Türe göre temel statlar (rarity ve mob seviyesiyle çarpılır)
const BASE_STATS = {
  weapon: { atk: 3 },
  head: { def: 2, hp: 6 },
  arms: { def: 1.5, atk: 1 },
  chest: { def: 3, hp: 10 },
  legs: { def: 2.5, hp: 6 },
  feet: { def: 1.5, hp: 4 },
  ring: { atk: 1.5, mp: 3 },
  earring: { mp: 5, hp: 3 },
  necklace: { hp: 10, mp: 5, def: 1 },
  belt: { def: 1.5, hp: 8 },
};
const TYPE_NAMES = {
  weapon: ['Balta', 'Savaş Baltası', 'Kemik Baltası', 'Çift Ağızlı Balta'],
  head: ['Miğfer', 'Boynuzlu Başlık', 'Demir Kask'],
  arms: ['Eldiven', 'Kol Zırhı', 'Pençe Bileklik'],
  chest: ['Göğüslük', 'Deri Yelek', 'Zincir Zırh'],
  legs: ['Pantolon', 'Bacak Zırhı', 'Deri Dizlik'],
  feet: ['Bot', 'Çelik Çizme', 'Deri Çizme'],
  ring: ['Yüzük', 'Mühür Yüzük', 'Kemik Yüzük'],
  earring: ['Küpe', 'Kemik Küpe', 'Tılsım Küpe'],
  necklace: ['Kolye', 'Tılsım Kolye', 'Diş Kolyesi'],
  belt: ['Kemer', 'Deri Kemer', 'Savaş Kemeri'],
};
const EXTRA_UNIT = { atk: 1.5, def: 1.5, hp: 6, mp: 5 };
let nextItemUid = 1;

function rollRarity(lvl) {
  const r = Math.random();
  const bonus = (lvl - 1) * 0.01;
  if (r < 0.02 + bonus / 2) return 3;
  if (r < 0.10 + bonus) return 2;
  if (r < 0.35 + bonus * 2) return 1;
  return 0;
}

function makeItem(lvl, forcedType, forcedRarity) {
  const types = Object.keys(BASE_STATS);
  const type = forcedType || types[Math.floor(Math.random() * types.length)];
  const rarity = forcedRarity !== undefined ? forcedRarity : rollRarity(lvl);
  const scale = (0.8 + lvl * 0.4) * RARITY_MULT[rarity];
  const item = { uid: nextItemUid++, type, rarity, lvl, atk: 0, def: 0, hp: 0, mp: 0 };
  for (const [stat, base] of Object.entries(BASE_STATS[type])) {
    item[stat] = Math.max(1, Math.round(base * scale * rand(0.85, 1.15)));
  }
  const extras = rarity >= 3 ? 2 : rarity === 2 ? 1 : 0;   // rare +1, legend +2 ekstra stat
  const keys = ['atk', 'def', 'hp', 'mp'];
  for (let i = 0; i < extras; i++) {
    const k = keys[Math.floor(Math.random() * keys.length)];
    item[k] += Math.max(1, Math.round(EXTRA_UNIT[k] * scale * 0.6));
  }
  const names = TYPE_NAMES[type];
  const base = names[Math.floor(Math.random() * names.length)];
  item.name = `${RARITY_PREFIX[rarity]} ${base}`.trim();
  item.price = Math.round(SELL_BASE[rarity] * (0.7 + lvl * 0.3));
  return item;
}

function recalc(p) {
  const b = { atk: 0, def: 0, hp: 0, mp: 0 };
  for (const slot of ALL_SLOTS) {
    const it = p.equip[slot];
    if (it) { b.atk += it.atk; b.def += it.def; b.hp += it.hp; b.mp += it.mp; }
  }
  p.bonus = b;
  p.maxHp = maxHpFor(p.lvl) + b.hp;
  p.maxMana = maxManaFor(p.lvl) + b.mp;
  p.hp = Math.min(p.hp, p.maxHp);
  p.mana = Math.min(p.mana, p.maxMana);
}

function sendInv(p) { sendTo(p, { t: 'inv', bag: p.bag, equip: p.equip, bonus: p.bonus }); }

function giveItem(p, item) {
  const idx = p.bag.indexOf(null);
  if (idx === -1) { log(p, `Çanta dolu! ${item.name} yerde kaldı.`, '#ff8888'); return; }
  p.bag[idx] = item;
  log(p, `Drop: ${item.name} (${RARITY_NAMES[item.rarity]})`, RARITY_COLORS[item.rarity]);
  sendInv(p);
}

const validIdx = (i) => Number.isInteger(i) && i >= 0 && i < BAG_SIZE;

function equipItem(p, idx, slotHint) {
  if (!validIdx(idx) || !p.bag[idx]) return;
  const it = p.bag[idx];
  const allowed = SLOTS_FOR[it.type];
  let slot;
  if (slotHint) {
    if (!allowed.includes(slotHint)) return log(p, 'Bu eşya o slota takılamaz.', '#ff8888');
    slot = slotHint;
  } else {
    slot = allowed.find((s) => !p.equip[s]) || allowed[0];
  }
  const old = p.equip[slot];
  p.equip[slot] = it;
  p.bag[idx] = old || null;
  recalc(p);
  sendInv(p);
}

function unequipItem(p, slot) {
  const it = p.equip[slot];
  if (!it) return;
  const free = p.bag.indexOf(null);
  if (free === -1) return log(p, 'Çanta dolu!', '#ff8888');
  p.bag[free] = it;
  p.equip[slot] = null;
  recalc(p);
  sendInv(p);
}

function moveItem(p, from, to) {
  if (!validIdx(from) || !validIdx(to) || from === to) return;
  [p.bag[from], p.bag[to]] = [p.bag[to], p.bag[from]];
  sendInv(p);
}

function sellItem(p, idx) {
  if (!validIdx(idx) || !p.bag[idx]) return;
  const it = p.bag[idx];
  p.coins += it.price;
  p.bag[idx] = null;
  log(p, `${it.name} satıldı: +${it.price} coin`, '#ffd966');
  sendInv(p);
}

// ---------- Statik dosya sunucusu ----------
const PUBLIC = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };
const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  const file = path.join(PUBLIC, path.normalize(url === '/' ? '/index.html' : url));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('404'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});

// ---------- Oyun durumu ----------
const players = new Map();
let nextId = 1;
let hits = []; // bu tick'te olan vuruşlar (hasar yazıları için)

const mobs = [];
function initMob(m) {
  let x, z;
  do { x = rand(-MAP_HALF + 5, MAP_HALF - 5); z = rand(-MAP_HALF + 5, MAP_HALF - 5); }
  while (Math.hypot(x, z) < 12); // spawn noktasından uzak olsun
  m.lvl = randInt(1, 3);
  m.name = 'Goblin';
  m.maxHp = 30 + m.lvl * 20;
  m.hp = m.maxHp;
  m.x = x; m.z = z; m.tx = x; m.tz = z;
  m.alive = true;
  m.nextWander = 0;
  m.lastAttack = 0;
}
for (let i = 0; i < MOB_COUNT; i++) { const m = { id: i }; initMob(m); mobs.push(m); }

function sendTo(p, msg) {
  if (p.ws.readyState === 1) p.ws.send(JSON.stringify(msg));
}
function log(p, text, color) { sendTo(p, { t: 'log', text, color }); }

function gainExp(p, amount) {
  p.exp += amount;
  while (p.exp >= expNeedFor(p.lvl)) {
    p.exp -= expNeedFor(p.lvl);
    p.lvl++;
    recalc(p);
    p.hp = p.maxHp;
    p.mana = p.maxMana;
    log(p, `Seviye atladın! Artık Lv ${p.lvl}`);
  }
}

function killMob(m, killer, now) {
  m.alive = false;
  m.respawnAt = now + MOB_RESPAWN_MS;
  for (const p of players.values()) if (p.targetId === m.id) p.targetId = null;
  const exp = 15 * m.lvl;
  const coins = randInt(5, 15) * m.lvl;
  killer.coins += coins;
  gainExp(killer, exp);
  log(killer, `${m.name} Lv${m.lvl} öldü: +${exp} EXP, +${coins} coin`);
  const roll = Math.random();
  if (roll < 0.25) { killer.pots.hp++; log(killer, 'Drop: HP Potu'); }
  else if (roll < 0.45) { killer.pots.mp++; log(killer, 'Drop: Mana Potu'); }
  if (Math.random() < 0.6) giveItem(killer, makeItem(m.lvl));
}

function killPlayer(p, now) {
  p.dead = true;
  p.respawnAt = now + PLAYER_RESPAWN_MS;
  p.dx = 0; p.dz = 0; p.targetId = null;
  log(p, 'Öldün! Birazdan başlangıç noktasında doğacaksın.');
}

function useSkill(p, n, now) {
  if (!CD[n] || now < p.cd[n]) return;
  if (n === 1) {
    const m = p.targetId !== null ? mobs[p.targetId] : null;
    if (!m || !m.alive) return log(p, 'Önce bir hedef seç.');
    if (dist(p, m) > ATTACK_RANGE) return log(p, 'Hedef menzil dışında.');
    if (p.mana < SKILL1_MANA) return log(p, 'Yeterli mana yok.');
    p.mana -= SKILL1_MANA;
    p.cd[1] = now + CD[1];
    p.lastAttack = now;
    const dmg = Math.round((8 + p.lvl * 2 + randInt(0, 6) + p.bonus.atk) * 2.5);
    m.hp -= dmg;
    hits.push({ key: 'm' + m.id, text: dmg + '!', kind: 'crit', by: 'p' + p.id });
    if (m.hp <= 0) killMob(m, p, now);
  } else if (n === 2) {
    if (p.pots.hp <= 0) return log(p, 'HP potun kalmadı.');
    if (p.hp >= p.maxHp) return log(p, 'HP zaten dolu.');
    const heal = Math.min(p.maxHp - p.hp, 60 + p.lvl * 5);
    p.pots.hp--; p.hp += heal; p.cd[2] = now + CD[2];
    hits.push({ key: 'p' + p.id, text: '+' + heal, kind: 'heal', by: 'p' + p.id });
  } else if (n === 3) {
    if (p.pots.mp <= 0) return log(p, 'Mana potun kalmadı.');
    if (p.mana >= p.maxMana) return log(p, 'Mana zaten dolu.');
    const gain = Math.min(p.maxMana - p.mana, 40);
    p.pots.mp--; p.mana += gain; p.cd[3] = now + CD[3];
    hits.push({ key: 'p' + p.id, text: '+' + gain, kind: 'mana', by: 'p' + p.id });
  }
}

// ---------- Bağlantılar ----------
const wss = new WebSocketServer({ server });
wss.on('connection', (ws) => {
  const id = nextId++;
  const p = {
    id, ws, name: 'Oyuncu' + id, color: Math.floor(Math.random() * 0xffffff),
    x: 0, z: 0, dx: 0, dz: 0,
    lvl: 1, exp: 0, coins: 0, maxHp: maxHpFor(1), hp: maxHpFor(1),
    dead: false, respawnAt: 0, targetId: null, lastAttack: 0,
    mana: maxManaFor(1), maxMana: maxManaFor(1),
    pots: { hp: 5, mp: 5 }, cd: { 1: 0, 2: 0, 3: 0 },
    bag: Array(BAG_SIZE).fill(null),
    equip: {},
    bonus: { atk: 0, def: 0, hp: 0, mp: 0 },
  };
  for (const s of ALL_SLOTS) p.equip[s] = null;
  // Başlangıç: iki elde de paslı balta
  for (const s of ['weaponL', 'weaponR']) {
    p.equip[s] = { uid: nextItemUid++, type: 'weapon', rarity: 0, lvl: 1, name: 'Paslı Balta', atk: 2, def: 0, hp: 0, mp: 0, price: 2 };
  }
  recalc(p);
  p.hp = p.maxHp; p.mana = p.maxMana;
  players.set(id, p);
  ws.send(JSON.stringify({ t: 'welcome', id }));
  sendInv(p);

  ws.on('message', (raw) => {
    try {
      const m = JSON.parse(raw);
      if (m.t === 'input' && !p.dead) {
        let dx = Number(m.dx) || 0, dz = Number(m.dz) || 0;
        const len = Math.hypot(dx, dz);
        if (len > 0) { dx /= len; dz /= len; }
        p.dx = dx; p.dz = dz;
      } else if (m.t === 'name') {
        p.name = String(m.name).slice(0, 16) || p.name;
      } else if (m.t === 'equip') {
        equipItem(p, Number(m.from), m.slot ? String(m.slot) : null);
      } else if (m.t === 'unequip') {
        unequipItem(p, String(m.slot));
      } else if (m.t === 'move') {
        moveItem(p, Number(m.from), Number(m.to));
      } else if (m.t === 'sell') {
        sellItem(p, Number(m.from));
      } else if (m.t === 'skill' && !p.dead) {
        useSkill(p, Number(m.n), Date.now());
      } else if (m.t === 'target') {
        const mob = mobs[m.id];
        p.targetId = (mob && mob.alive && !p.dead) ? mob.id : null;
      }
    } catch (e) { /* bozuk mesajı yoksay */ }
  });
  ws.on('close', () => players.delete(id));
});

// ---------- Ana döngü ----------
setInterval(() => {
  const now = Date.now();
  const dt = TICK_MS / 1000;
  // NOT: hits burada sıfırlanmaz. Skill/pot olayları tick'ler arasında (ws mesajında) eklendiği için
  // başta sıfırlamak onları istemciye gitmeden siliyordu. Yayından sonra sıfırlanır.

  // Oyuncular
  for (const p of players.values()) {
    if (p.dead) {
      if (now >= p.respawnAt) { p.dead = false; p.hp = p.maxHp; p.x = 0; p.z = 0; }
      continue;
    }
    p.mana = Math.min(p.maxMana, p.mana + 1.5 * dt);
    p.x = clamp(p.x + p.dx * SPEED * dt, -MAP_HALF, MAP_HALF);
    p.z = clamp(p.z + p.dz * SPEED * dt, -MAP_HALF, MAP_HALF);

    // Otomatik saldırı (KO'daki gibi hedef seç, menzildeysen vurur)
    if (p.targetId !== null) {
      const m = mobs[p.targetId];
      if (!m || !m.alive) { p.targetId = null; }
      else if (dist(p, m) <= ATTACK_RANGE && now - p.lastAttack >= ATTACK_CD) {
        p.lastAttack = now;
        const dmg = 8 + p.lvl * 2 + randInt(0, 6) + p.bonus.atk;
        m.hp -= dmg;
        hits.push({ key: 'm' + m.id, text: String(dmg), kind: 'hit', by: 'p' + p.id });
        if (m.hp <= 0) killMob(m, p, now);
      }
    }
  }

  // Mob'lar
  for (const m of mobs) {
    if (!m.alive) {
      if (now >= m.respawnAt) initMob(m);
      continue;
    }
    let target = null, best = AGGRO_RANGE;
    for (const p of players.values()) {
      if (p.dead) continue;
      const d = dist(p, m);
      if (d < best) { best = d; target = p; }
    }
    if (target) {
      if (best > 1.8) {
        m.x += ((target.x - m.x) / best) * 3 * dt;
        m.z += ((target.z - m.z) / best) * 3 * dt;
      } else if (now - m.lastAttack >= 1200) {
        m.lastAttack = now;
        const raw = 2 + m.lvl * 2 + randInt(0, 3);
        const dmg = Math.max(1, Math.round(raw * 30 / (30 + target.bonus.def)));
        target.hp -= dmg;
        hits.push({ key: 'p' + target.id, text: String(dmg), kind: 'hit', by: 'm' + m.id });
        if (target.hp <= 0) killPlayer(target, now);
      }
    } else {
      if (now > m.nextWander) {
        m.tx = clamp(m.x + rand(-8, 8), -MAP_HALF, MAP_HALF);
        m.tz = clamp(m.z + rand(-8, 8), -MAP_HALF, MAP_HALF);
        m.nextWander = now + rand(2000, 5000);
      }
      const d = Math.hypot(m.tx - m.x, m.tz - m.z);
      if (d > 0.3) {
        m.x += ((m.tx - m.x) / d) * 1.5 * dt;
        m.z += ((m.tz - m.z) / d) * 1.5 * dt;
      }
    }
  }

  // Durumu herkese yolla
  const msg = JSON.stringify({
    t: 'state',
    players: [...players.values()].map((p) => ({
      id: p.id, x: p.x, z: p.z, color: p.color, name: p.name,
      hp: Math.max(0, Math.round(p.hp)), maxHp: p.maxHp, lvl: p.lvl,
      exp: p.exp, expNeed: expNeedFor(p.lvl), coins: p.coins,
      mana: Math.floor(p.mana), maxMana: p.maxMana, pots: p.pots,
      cd: [1, 2, 3].map((n) => Math.max(0, p.cd[n] - now)),
      dead: p.dead, target: p.targetId,
      weap: [p.equip.weaponL ? p.equip.weaponL.rarity : -1, p.equip.weaponR ? p.equip.weaponR.rarity : -1],
    })),
    mobs: mobs.map((m) => ({
      id: m.id, x: m.x, z: m.z, hp: Math.max(0, Math.round(m.hp)),
      maxHp: m.maxHp, lvl: m.lvl, name: m.name, alive: m.alive,
    })),
    hits,
  });
  for (const c of wss.clients) if (c.readyState === 1) c.send(msg);
  hits = [];
}, TICK_MS);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`WebKo çalışıyor: http://localhost:${PORT}`);
  console.log('Arkadaşların için: http://<senin-lokal-IP>:' + PORT);
});
