const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const crypto = require('crypto');

// ---------- Ayarlar ----------
const PORT = Number(process.env.PORT) || 3000;
const TICK_MS = 50;          // saniyede 20 güncelleme
const SPEED = 6;             // oyuncu hızı
const MAP_HALF = 50;
const MOB_COUNT = 18;
const MOB_RESPAWN_MS = 8000;
const BOSS_RESPAWN_MS = 60000;
const BOSS_SKILL_COOLDOWN_MS = 10000;
const BOSS_SKILL_WINDUP_MS = 1400;
const BOSS_SKILL_RANGE = 10;
const BOSS_SKILL_INNER_RANGE = 4.2;
const BOSS_SKILL_HALF_ANGLE = Math.PI * 0.44;
const PLAYER_RESPAWN_MS = 3000;
const AI_BOT_ENABLED = process.env.WEBKO_AI_BOT !== 'false';
const AI_BOT_ID = -1;
// GM yetkisi hesap (giriş kullanıcı adı) bazlıdır. Render'da GM_ACCOUNTS=kullaniciadi (birden fazlaysa virgülle).
const GM_ACCOUNTS = new Set((process.env.GM_ACCOUNTS || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean));
const DASH_DURATION_MS = 380;
const ROLL_DURATION_MS = 620;
const DASH_COOLDOWN_MS = 1800;
const ATTACK_RANGE = 3.5;
const ARCHER_RANGE = ATTACK_RANGE * 2;
const SAFE_RADIUS = 10;
const TOWN_X = 0, TOWN_Z = 38;
const safeDistance = (x, z) => Math.hypot(x - TOWN_X, z - TOWN_Z);
// ---------- Haritalar ----------
// main: ana ada, winter: kar haritası. Her haritanın kendi güvenli bölgesi ve teleport kapısı vardır.
const MAPS = {
  main:   { id:'main',   name:'Diril', safeX:0, safeZ:38, safeR:10, portal:{x:7,z:34}, arrive:{x:7,z:37} },
  winter: { id:'winter', name:'Buzul', safeX:0, safeZ:38, safeR:8,  portal:{x:0,z:33.5}, arrive:{x:0,z:37} },
  arena:  { id:'arena',  name:'Kanlı Arena', safeX:0, safeZ:38, safeR:0, portal:{x:0,z:46}, arrive:{x:0,z:0}, pvp:true },
};
const PORTAL_USE_RANGE = 6;
function randomArenaSpawn() {
  const a = rand(0, Math.PI * 2), r = rand(18, 32);
  return { x: clamp(Math.cos(a) * r, -MAP_HALF + 3, MAP_HALF - 3), z: clamp(Math.sin(a) * r, -MAP_HALF + 3, MAP_HALF - 3) };
}
// Kasabadaki ev ve çeşme (public/game/world.js ile aynı): oyuncular içinden geçemez.
const OBSTACLES = [{x:-16,z:37,r:2.6},{x:17,z:41,r:2.6},{x:-14,z:47,r:2.6},{x:14,z:48,r:2.6},{x:0,z:45,r:1.9}];
function collide(p) {
  if (p.map !== 'main') return;
  for (const o of OBSTACLES) {
    const dx = p.x - o.x, dz = p.z - o.z, d = Math.hypot(dx, dz);
    if (d < o.r) { const k = o.r / (d || 1); p.x = o.x + (d ? dx : 1) * k; p.z = o.z + dz * k; }
  }
}

// ---------- Görev zinciri ----------
const QUESTS = [
  { title:'Toprağın Altı',  kind:'worm',   target:'Worm',    map:'main',   need:6,  exp:180,  coins:150,  reward:'hpPotion', qty:10 },
  { title:'Goblin Baskını', kind:'goblin', target:'Goblin',  map:'main',   need:8,  exp:600,  coins:500,  reward:'upgradeScroll', qty:1 },
  { title:'Aç Sürü',        kind:'dog',    target:'Köpek',   map:'main',   need:8,  exp:1100, coins:900,  reward:'mpPotion', qty:20 },
  { title:'Kara Kanatlar',  kind:'crow',   target:'Karga',   map:'main',   need:10, exp:2000, coins:1500, reward:'protectionCharm', qty:1 },
  { title:'Buzda Sürünen',  kind:'snake',  target:'Yılan',   map:'winter', need:10, exp:2400, coins:2000, reward:'upgradeScroll', qty:2 },
  { title:'Mağaranın Efendisi', kind:'bear', target:'Ayı',   map:'winter', need:10, exp:3200, coins:2600, reward:'hpPotion', qty:40 },
  { title:'Ağ Örenler',     kind:'spider', target:'Örümcek', map:'winter', need:12, exp:4500, coins:3500, reward:'upgradeScroll', qty:3 },
  { title:'Gece Çığlığı',   kind:'bat',    target:'Yarasa',  map:'winter', need:12, exp:6000, coins:4500, reward:'protectionCharm', qty:2 },
  { title:'Kadim Muhafız',  kind:'boss',   target:'Boss',    map:'winter', need:1,  exp:5000, coins:6000, reward:'protectionCharm', qty:3 },
];
// Zincir bitince baştan başlar; her turda ödüller artar.
const questOf = (p) => { const q = QUESTS[p.quest.i % QUESTS.length], round = Math.floor(p.quest.i / QUESTS.length) + 1; return { ...q, exp: q.exp * round, coins: q.coins * round }; };
function sendQuest(p, done) {
  const q = questOf(p);
  sendTo(p, { t:'quest', title:q.title, kind:q.kind, target:q.target, map:q.map, n:p.quest.n, need:q.need, exp:q.exp, coins:q.coins, done });
}
function questKill(p, mob) {
  if (p.isBot || !p.quest) return;
  const q = questOf(p);
  if (q.kind !== mob.kind) return;
  if (++p.quest.n < q.need) return sendQuest(p);
  p.quest = { i: p.quest.i + 1, n: 0 };
  p.coins += q.coins;
  gainExp(p, q.exp);
  const item = q.reward === 'hpPotion' || q.reward === 'mpPotion' ? makePotion(q.reward) : makeUpgradeSupply(q.reward);
  item.qty = q.qty;
  giveItem(p, item);
  sendQuest(p, `${q.title}: +${q.exp} EXP, +${q.coins} altın, ${q.qty} × ${item.name}`);
}
const inSafe = (mapId, x, z) => { const M = MAPS[mapId] || MAPS.main; return Math.hypot(x - M.safeX, z - M.safeZ) <= M.safeR; };
function pushOutSafe(mapId, x, z) {
  const M = MAPS[mapId] || MAPS.main;
  const ox = x - M.safeX, oz = z - M.safeZ, r = Math.hypot(ox, oz);
  if (r < M.safeR + 0.7) { const a = Math.atan2(oz, ox); return { x: M.safeX + Math.cos(a) * (M.safeR + 0.7), z: M.safeZ + Math.sin(a) * (M.safeR + 0.7) }; }
  return { x, z };
}
const ANVIL_X = 3.5, ANVIL_Z = TOWN_Z;
const ANVIL_USE_RANGE = 3.8;
const SUNDRIEST_X = -4.2, SUNDRIEST_Z = TOWN_Z;
const SUNDRIEST_USE_RANGE = 5.0;
const SHOP = { hpPotion: { name:'HP Potu', price:25 }, mpPotion: { name:'Mana Potu', price:25 }, upgradeScroll: { name:'Upgrade Kağıdı', price:500 }, protectionCharm: { name:'Koruma Tılsımı', price:1500 }, arrows: { name:'Ok Paketi (100 adet)', price:100 } };
const MAX_UPGRADE = 8;
const UPGRADE_CHANCES = [100, 100, 95, 85, 70, 55, 40, 25];
const ATTACK_CD = 1000;
const AGGRO_RANGE = 9;
const SKILL1_MANA = 15;
const ARCHER_SKILL_MANA = 20;      // 1 tuşu: Güçlü Vuruş
const CD = { 1: 2500, 2: 5000, 3: 5000, 4: 6000 };
// 4. tuş: her sınıfın kendi özel yeteneği (Savaşçı: Hücum, Okçu: Geri Atılma, Rahip: Şifa)
const SKILL4_CD = { warrior: 8000, archer: 7000, priest: 6000, mage: 9000 };
const MAGE_NOVA_MANA = 32;
const SKILL4_MANA = { warrior: 20, archer: 15, priest: 25, mage: MAGE_NOVA_MANA };
const MAGE_RANGE = 15;                 // Büyücü ateş topu menzili
const MAGE_NOVA_RANGE = 7;              // Nova hedef noktası azami menzili
const MAGE_NOVA_RADIUS = 4.2;            // Nova alan yarıçapı
const MAGE_SKILL_MANA = 18;
const MAGE_BASIC_RANGE = 9;           // Büyücü düz vuruş menzili (asadan ışık)
const PRIEST_RANGE = 8;              // Rahip menzili (uzaktan büyü)
const PRIEST_SKILL_MANA = 18;          // Rahip 1 tuşu: Kutsal Ok
const PRIEST_HEAL_RANGE = 22;          // Şifa: bu mesafedeki party üyelerine ulaşır
const PRIEST_HEAL_RATIO = 0.20;        // Şifa: hedefin max canının %20'si
const CHARGE_RANGE = 14, CHARGE_SPEED = 28, CHARGE_MAX_MS = 900, CHARGE_MULT = 2.2;   // Savaşçı Hücum
const KNOCK_SPEED = 20, KNOCK_MS = 300;                                               // moba savurma
const BACKSTEP_MS = 450, BACKSTEP_BOOST = 18;                                         // Okçu geri atılma (~8 birim)
const rangeOf = (p) => p.classType === 'archer' ? ARCHER_RANGE : p.classType === 'priest' ? PRIEST_RANGE : p.classType === 'mage' ? MAGE_BASIC_RANGE : ATTACK_RANGE;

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
const RARITY_COLORS = ['#35c96f', '#d1d5db', '#4a90ff', '#ffcc33'];   // Common yeşil, Uncommon gri, Rare mavi, Legend altın
const RARITY_MULT = [1, 1.4, 1.9, 2.8];
const RARITY_PREFIX = ['', 'Sağlam', 'Usta İşi', 'Efsanevi'];
const SELL_BASE = [4, 12, 40, 160];

// Hangi eşya türü hangi slota takılır (boşsa ilk sıradaki seçilir)
const SLOTS_FOR = {
  weapon: ['weaponR', 'weaponL'], raptor: ['weaponR'], bow: ['weaponR'], crossbow: ['weaponR'], staff: ['weaponR'], shield: ['weaponL'], head: ['head'], arms: ['arms'], chest: ['chest'],
  legs: ['legs'], feet: ['feet'], ring: ['ring1', 'ring2'], earring: ['earring1', 'earring2'],
  necklace: ['necklace'], belt: ['belt'],
};
const CLASS_WEAPONS = { warrior: ['weapon', 'raptor'], archer: ['bow', 'crossbow'], priest: ['shield'], mage: ['staff'] };
const ALL_WEAPON_TYPES = ['weapon', 'raptor', 'bow', 'crossbow', 'staff', 'shield'];
const weaponClassOk = (cls, type) => !ALL_WEAPON_TYPES.includes(type) || (CLASS_WEAPONS[cls] || []).includes(type);
const ALL_SLOTS = ['weaponL', 'weaponR', 'head', 'arms', 'chest', 'legs', 'feet',
  'ring1', 'ring2', 'earring1', 'earring2', 'necklace', 'belt'];

// Türe göre temel statlar: yalnızca nadirlik kalitesi belirler; mob/karakter seviyesi item gücünü etkilemez.
const BASE_STATS = {
  weapon: { atk: 3 }, raptor: { atk: 7.5 }, bow: { atk: 2.5 }, crossbow: { atk: 3.2 }, staff: { atk: 4.2, mp: 4 }, shield: { def: 4, hp: 8 },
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
  weapon: ['Balta', 'Savaş Baltası', 'Kemik Baltası', 'Çift Ağızlı Balta'], bow: ['Avcı Yayı', 'Meşe Yay', 'Kompozit Yay'], crossbow: ['Hafif Arbalet', 'Avcı Arbaleti', 'Savaş Arbaleti'], staff: ['Alev Asası', 'Büyücü Asası', 'Kadim Asa'], shield: ['Rahip Kalkanı', 'Kutsal Kalkan', 'İnanç Kalkanı'],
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

function rollRarity(maxRarity = 3, rareBias = false) {
  // İki haritada da efsanevi kapalı. Winter'da Rare ağırlıklı dağılım.
  const r = Math.random();
  if (maxRarity >= 2 && rareBias && r < 0.68) return 2;
  if (r < 0.10) return 2;
  if (r < 0.35) return 1;
  return 0;
}

function makeItem(_mobLevel, forcedType, forcedRarity, maxRarity = 3, rareBias = false) {
  // Tüm normal ekipman türleri drop havuzunda: 4 job silahları/kalkanları da düşebilir.
  const types = Object.keys(BASE_STATS).filter(t => t !== 'raptor');
  const type = forcedType || types[Math.floor(Math.random() * types.length)];
  const rarity = forcedRarity !== undefined ? forcedRarity : rollRarity(maxRarity, rareBias);
  const scale = RARITY_MULT[rarity];
  const item = { uid: nextItemUid++, type, rarity, plus: 0, atk: 0, def: 0, hp: 0, mp: 0 };
  for (const [stat, base] of Object.entries(BASE_STATS[type])) {
    item[stat] = Math.max(1, Math.round(base * scale * rand(0.85, 1.15)));
  }
  const extras = rarity >= 3 ? 2 : rarity === 2 ? 1 : 0;
  const keys = ['atk', 'def', 'hp', 'mp'];
  for (let i = 0; i < extras; i++) {
    const k = keys[Math.floor(Math.random() * keys.length)];
    item[k] += Math.max(1, Math.round(EXTRA_UNIT[k] * scale * 0.6));
  }
  const names = TYPE_NAMES[type];
  const base = names[Math.floor(Math.random() * names.length)];
  item.name = `${RARITY_PREFIX[rarity]} ${base}`.trim();
  item.price = SELL_BASE[rarity];
  return item;
}

// Raptor özel silahtır: yalnızca Efsanevi kalitede ve sabit stat aralığında üretilir.
function makeRaptorItem(_mobLevel) {
  const scale = RARITY_MULT[3];
  return {
    uid: nextItemUid++, type: 'raptor', rarity: 3, plus: 0,
    name: 'Efsanevi Raptor', atk: Math.max(1, Math.round(7.5 * scale * rand(0.94, 1.06))),
    def: 0, hp: 0, mp: 0, price: SELL_BASE[3],
  };
}

// Eski kayıtlar için tek seferlik uyumluluk: item seviyesine bağlı şişmiş statları
// sabit rarity aralığına taşır. UID tabanlı değerler her girişte aynı sonucu verir.
function normalizeItemForRarity(it) {
  if (!it || typeof it !== 'object') return it;
  if (it.type === 'raptor') it.rarity = 3;
  const rarity = clamp(Number.isInteger(Number(it.rarity)) ? Number(it.rarity) : 0, 0, 3);
  it.rarity = rarity;
  if (BASE_STATS[it.type]) {
    const scale = RARITY_MULT[rarity];
    const stable = (salt) => {
      const seed = (Number(it.uid) || 1) * 127.1 + salt * 311.7;
      const x = Math.sin(seed) * 43758.5453;
      return 0.85 + (x - Math.floor(x)) * 0.30;
    };
    for (const stat of ['atk', 'def', 'hp', 'mp']) it[stat] = 0;
    for (const [stat, base] of Object.entries(BASE_STATS[it.type])) {
      it[stat] = Math.max(1, Math.round(base * scale * stable(['atk','def','hp','mp'].indexOf(stat) + 1)));
    }
    const extras = rarity >= 3 ? 2 : rarity === 2 ? 1 : 0;
    const keys = ['atk', 'def', 'hp', 'mp'];
    for (let i = 0; i < extras; i++) {
      const k = keys[Math.floor(stable(i + 10) * keys.length) % keys.length];
      it[k] += Math.max(1, Math.round(EXTRA_UNIT[k] * scale * 0.6));
    }
    if (it.type === 'raptor') it.name = 'Efsanevi Raptor';
    it.price = SELL_BASE[rarity];
  }
  delete it.lvl;
  return it;
}

function upgradedStat(baseValue, plusLevel) {
  const base = Number(baseValue) || 0;
  const plus = Math.max(0, Number(plusLevel) || 0);
  if (!base || !plus) return Math.round(base);
  // Düşük seviyeli itemlerde %12 yuvarlama yüzünden +1'in etkisiz kalmasını önle.
  const perLevel = Math.max(1, Math.round(base * 0.12));
  return Math.round(base + perLevel * plus);
}

function recalc(p) {
  const b = { atk: 0, def: 0, hp: 0, mp: 0 };
  for (const slot of ALL_SLOTS) {
    const it = p.equip[slot];
    if (it) {
      b.atk += upgradedStat(it.atk, it.plus);
      b.def += upgradedStat(it.def, it.plus);
      b.hp += upgradedStat(it.hp, it.plus);
      b.mp += upgradedStat(it.mp, it.plus);
    }
  }
  p.bonus = b;
  p.maxHp = maxHpFor(p.lvl) + b.hp;
  p.maxMana = maxManaFor(p.lvl) + b.mp;
  p.hp = Math.min(p.hp, p.maxHp);
  p.mana = Math.min(p.mana, p.maxMana);
}

function sendInv(p) { sendTo(p, { t: 'inv', bag: p.bag, equip: p.equip, bonus: p.bonus }); }

const STACKABLE_TYPES = new Set(['upgradeScroll', 'protectionCharm', 'hpPotion', 'mpPotion']);
function potionCounts(p) {
  return {
    hp: p.bag.reduce((n, it) => n + (it && it.type === 'hpPotion' ? Math.max(1, Number(it.qty) || 1) : 0), 0),
    mp: p.bag.reduce((n, it) => n + (it && it.type === 'mpPotion' ? Math.max(1, Number(it.qty) || 1) : 0), 0),
  };
}
function syncPotionCounts(p) { p.pots = potionCounts(p); }
const MAX_STACK_SIZE = 999;

// ---------- Bot kendini geliştirme sistemi ----------
// Bot; daha iyi eşyayı giyer, işe yaramayanı satar, coin ile upgrade/tılsım/iksir alır
// ve upgrade kağıtlarını giydiği eşyalara basar.
function botItemScore(item) {
  if (!item || !SLOTS_FOR[item.type]) return -1;
  const u = (k) => upgradedStat(item[k], item.plus);
  return u('atk')*2 + u('def')*1.6 + u('hp')*0.035 + u('mp')*0.025;
}
// Potansiyel karşılaştırma: +0 gelen mavi eşya, +5 sıradan eşyaya karşı da aynı seviyede denenir.
// Ref seviye = iki eşyanın en yüksek +'sı (en fazla BOT_REF_PLUS). Böylece yüksek +'lı (7-8) eşyayı atmaz.
const BOT_REF_PLUS = 6, BOT_SWAP_MARGIN = 1.10;
function botScoreAt(item, plus) {
  if (!item || !SLOTS_FOR[item.type]) return -1;
  const u = (k) => upgradedStat(item[k], plus);
  return u('atk')*2 + u('def')*1.6 + u('hp')*0.035 + u('mp')*0.025;
}
function botRefPlus(items) {
  return Math.min(BOT_REF_PLUS, Math.max(0, ...items.filter(Boolean).map(it => Number(it.plus) || 0)));
}
// Bir eşyanın karşılaştırmadaki değeri: kendi + seviyesi ile referans seviyeden büyük olanı.
function botValue(item, ref) { return botScoreAt(item, Math.max(Number(item.plus) || 0, ref)); }
// yeni eşya eskisinden anlamlı biçimde iyi mi? (eski yoksa kullanılabilir olması yeter)
function botBetter(newIt, oldIt) {
  if (!oldIt) return botScoreAt(newIt, Number(newIt.plus) || 0) >= 0;
  const ref = botRefPlus([newIt, oldIt]);
  return botValue(newIt, ref) > botValue(oldIt, ref) * BOT_SWAP_MARGIN;
}
function botCanUse(bot, item) {
  if (!item || !SLOTS_FOR[item.type]) return false;
  if (!weaponClassOk(bot.classType, item.type)) return false;
  return true;
}
function botCount(bot, type) {
  return bot.bag.reduce((n, it) => n + (it && it.type === type ? Math.max(1, Number(it.qty) || 1) : 0), 0);
}
// Silahlar: tek Raptor mu, yoksa en iyi iki balta mı daha güçlü? Genel olarak en iyisini seçer.
function botWeaponPass(bot) {
  for (let guard = 0; guard < 6; guard++) {
    const carried = [];
    bot.bag.forEach((it, idx) => { if (it && botCanUse(bot, it) && ['weapon','raptor'].includes(it.type)) carried.push({ it, idx }); });
    for (const slot of ['weaponL','weaponR']) { const it = bot.equip[slot]; if (it && botCanUse(bot, it)) carried.push({ it, idx: -1, slot }); }
    const ref = botRefPlus(carried.map(c => c.it));
    const sc = (it) => botValue(it, ref);
    const byScore = (a, b) => sc(b.it) - sc(a.it);
    const raptors = carried.filter(c => c.it.type === 'raptor').sort(byScore);
    const axes = carried.filter(c => c.it.type === 'weapon').sort(byScore);
    const topAxes = axes.slice(0, 2);
    const axeSum = topAxes.reduce((n, c) => n + sc(c.it), 0);
    const raptorScore = raptors.length ? sc(raptors[0].it) : 0;
    if (raptors.length && raptorScore > axeSum) {
      if (raptors[0].idx < 0) return;                    // en iyi Raptor zaten takılı
      equipItem(bot, raptors[0].idx);
      if (bot.bag[raptors[0].idx] === raptors[0].it) return; // takılamadı (çanta dolu)
      continue;
    }
    const next = topAxes.find(c => c.idx >= 0);
    if (!next) return;                                   // en iyi baltalar zaten takılı
    const keep = new Set(topAxes.map(c => c.it));
    const slot = ['weaponL','weaponR'].find(s => !bot.equip[s] || !keep.has(bot.equip[s])) || 'weaponL';
    equipItem(bot, next.idx, slot);
    if (bot.bag[next.idx] === next.it) return;
  }
}
function botAutoEquip(bot) {
  if (!bot || !bot.isBot) return;
  botWeaponPass(bot);
  for (let guard = 0; guard < 30; guard++) {
    let changed = false;
    for (let i = 0; i < bot.bag.length; i++) {
      const item = bot.bag[i];
      if (!item || !botCanUse(bot, item) || ['weapon','raptor'].includes(item.type)) continue;
      let bestSlot = null, bestOld = Infinity;
      for (const slot of SLOTS_FOR[item.type]) {      // iki slotluysa en zayıf olanın yerine geçer
        const old = bot.equip[slot] ? botItemScore(bot.equip[slot]) : -1;
        if (old < bestOld) { bestOld = old; bestSlot = slot; }
      }
      if (bestSlot && botBetter(item, bot.equip[bestSlot])) {
        const name = item.name;
        equipItem(bot, i, bestSlot);
        log(bot, `🤖 Daha güçlü eşya kuşanıldı: ${name}`, '#7ee7d8');
        changed = true;
      }
    }
    if (!changed) break;
  }
}
// Çantadaki işe yaramayan ekipmanı satar (iksir / scroll / tılsıma dokunmaz).
function botSellJunk(bot) {
  for (let i = 0; i < bot.bag.length; i++) {
    const it = bot.bag[i];
    if (it && SLOTS_FOR[it.type] && !STACKABLE_TYPES.has(it.type)) sellItem(bot, i);
  }
}
// Coin ile ihtiyacı olanı alır: iksir (öncelikli) → koruma tılsımı → upgrade kağıdı.
function botShopping(bot) {
  const buy = (type, price, qty) => {
    if (bot.coins < price * qty) return false;
    bot.coins -= price * qty;
    const item = type === 'hpPotion' || type === 'mpPotion' ? makePotion(type) : makeUpgradeSupply(type);
    item.qty = qty;
    return giveItem(bot, item) > 0;
  };
  if (botCount(bot, 'hpPotion') < 15 && buy('hpPotion', SHOP.hpPotion.price, 30)) return;
  if (botCount(bot, 'mpPotion') < 15 && buy('mpPotion', SHOP.mpPotion.price, 30)) return;
  if (botCount(bot, 'protectionCharm') < 2 && bot.coins >= SHOP.protectionCharm.price + SHOP.upgradeScroll.price && buy('protectionCharm', SHOP.protectionCharm.price, 1)) return;
  if (botCount(bot, 'upgradeScroll') < 4) buy('upgradeScroll', SHOP.upgradeScroll.price, 1);
}
// Giydiği eşyalardan +'sı en düşük olanı yükseltir. Tılsımı yoksa sadece %100 şanslı basamakları dener.
function botUpgrade(bot) {
  const scrollIdx = bot.bag.findIndex(it => it && it.type === 'upgradeScroll');
  if (scrollIdx < 0) return;
  const charmIdx = bot.bag.findIndex(it => it && it.type === 'protectionCharm');
  let best = null;
  for (const slot of ALL_SLOTS) {
    const it = bot.equip[slot];
    if (!itemCanUpgrade(it)) continue;
    const plus = Math.max(0, Number(it.plus) || 0);
    if (plus >= MAX_UPGRADE) continue;
    if ((UPGRADE_CHANCES[plus] ?? 0) < 100 && charmIdx < 0) continue;
    const key = plus * 1000 - botItemScore(it);
    if (!best || key < best.key) best = { slot, it, plus, key };
  }
  if (!best) return;
  const chance = UPGRADE_CHANCES[best.plus] ?? 0;
  consumeStack(bot, scrollIdx);
  if (Math.random() * 100 < chance) {
    best.it.plus = best.plus + 1;
    console.log(`🤖 KankaBot: ${best.it.name} +${best.it.plus} oldu`);
  } else if (charmIdx >= 0) {
    consumeStack(bot, bot.bag.findIndex(it => it && it.type === 'protectionCharm'));
    console.log(`🤖 KankaBot: upgrade başarısız, tılsım ${best.it.name} itemini kurtardı`);
  } else {
    bot.equip[best.slot] = null;
    console.log(`🤖 KankaBot: ${best.it.name} yandı`);
  }
  recalc(bot); syncPotionCounts(bot);
}
function botMaintain(bot) {
  botAutoEquip(bot);
  botSellJunk(bot);
  botShopping(bot);
  botUpgrade(bot);
  botAutoEquip(bot);   // yanan/yeni eşya sonrası boşalan slotları doldur
  syncPotionCounts(bot);
}
function giveItem(p, item) {
  // Malzemeler ve iksirler aynı türde olduklarında 999'luk yığınlara bölünür.
  if (STACKABLE_TYPES.has(item.type)) {
    let remaining = Math.max(1, Number(item.qty) || 1);
    for (const existing of p.bag) {
      if (!existing || existing.type !== item.type) continue;
      const current = Math.max(1, Number(existing.qty) || 1);
      const add = Math.min(MAX_STACK_SIZE - current, remaining);
      if (add > 0) { existing.qty = current + add; remaining -= add; }
      if (!remaining) break;
    }
    while (remaining > 0) {
      const idx = p.bag.indexOf(null);
      if (idx === -1) break;
      const add = Math.min(MAX_STACK_SIZE, remaining);
      p.bag[idx] = { ...item, qty: add };
      remaining -= add;
    }
    const given = Math.max(0, Math.max(1, Number(item.qty) || 1) - remaining);
    syncPotionCounts(p);
    if (remaining > 0) log(p, `Çanta dolu! ${remaining} adet ${item.name} eklenemedi.`, '#ff8888');
    if (given > 0) log(p, `${item.name} envantere eklendi. Toplam eklenen: ${given}`, RARITY_COLORS[item.rarity]);
    sendInv(p); persistPlayer(p); return given;
  }
  const idx = p.bag.indexOf(null);
  if (idx === -1) { log(p, `Çanta dolu! ${item.name} envantere eklenemedi.`, '#ff8888'); return 0; }
  p.bag[idx] = item;
  syncPotionCounts(p);
  log(p, `Drop: ${item.name} (${RARITY_NAMES[item.rarity]})`, RARITY_COLORS[item.rarity]);
  sendInv(p); persistPlayer(p); return 1;
}
function consumeStack(p, index) {
  const stack = p.bag[index];
  if (!stack) return false;
  if (!STACKABLE_TYPES.has(stack.type)) { p.bag[index] = null; return true; }
  const qty = Math.max(1, Number(stack.qty) || 1);
  if (qty <= 1) p.bag[index] = null;
  else stack.qty = qty - 1;
  return true;
}

const validIdx = (i) => Number.isInteger(i) && i >= 0 && i < BAG_SIZE;

function equipItem(p, idx, slotHint) {
  if (!validIdx(idx) || !p.bag[idx]) return;
  const it = p.bag[idx];
  if (!weaponClassOk(p.classType, it.type))
    return log(p, 'Bu silah sınıfına uygun değil.', '#ff8888');
  const allowed = SLOTS_FOR[it.type];
  if (!allowed) return log(p, 'Bu eşya doğrudan takılamaz.', '#ff8888');

  // Raptor iki el yuvasını kaplar: çift baltalar otomatik olarak çantaya alınır.
  if (it.type === 'raptor') {
    const oldWeapons = [p.equip.weaponL, p.equip.weaponR].filter(Boolean);
    const freeSlots = p.bag.reduce((n, item, i) => n + (!item && i !== idx ? 1 : 0), 0);
    if (oldWeapons.length > freeSlots + 1) return log(p, 'Raptor için çantanda eski silahları koyacak yer aç.', '#ff8888');
    p.equip.weaponL = null;
    p.equip.weaponR = it;
    p.bag[idx] = oldWeapons.shift() || null;
    for (const old of oldWeapons) {
      const free = p.bag.indexOf(null);
      if (free !== -1) p.bag[free] = old;
    }
    log(p, 'Efsanevi Raptor kuşanıldı! Çift baltaların çantana kaldırıldı.', '#ffcc33');
    recalc(p); sendInv(p); persistPlayer(p); return;
  }

  let slot;
  if (slotHint) {
    if (!allowed.includes(slotHint)) return log(p, 'Bu eşya o slota takılamaz.', '#ff8888');
    slot = slotHint;
  } else {
    slot = allowed.find((s) => !p.equip[s]) || allowed[0];
  }

  // Raptor takılıyken normal tek/çift el silahına geçilirse Raptor çantaya alınır.
  const raptorSlot = ['weaponL','weaponR'].find(s => p.equip[s]?.type === 'raptor');
  let old = p.equip[slot] || null;
  if (it.type === 'weapon' && raptorSlot) {
    old = p.equip[raptorSlot];
    p.equip[raptorSlot] = null;
  }
  // Item tek bir yerde bulunmalı: önce çanta yuvasını boşalt, eski ekipmanı
  // varsa aynı yuvaya geri koy. `p.bag[idx]` değerini korumak item dupe açığıydı.
  p.equip[slot] = it;
  p.bag[idx] = old;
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
  const quantity = STACKABLE_TYPES.has(it.type) ? Math.max(1, Number(it.qty) || 1) : 1;
  const totalPrice = it.price * quantity;
  p.coins += totalPrice;
  p.bag[idx] = null;
  syncPotionCounts(p);
  log(p, `${it.name}${quantity > 1 ? ` x${quantity}` : ''} satıldı: +${totalPrice} coin`, '#ffd966');
  sendInv(p);
}

// Toplu satış: seçilen çanta yuvaları tek seferde satılır. uid kontrolü yanlış eşyanın satılmasını önler.
function sellMany(p, list) {
  if (!Array.isArray(list)) return;
  let total = 0, count = 0;
  for (const entry of list.slice(0, BAG_SIZE)) {
    const idx = Number(entry && entry.from);
    const it = validIdx(idx) ? p.bag[idx] : null;
    if (!it || it.uid !== entry.uid) continue;
    const quantity = STACKABLE_TYPES.has(it.type) ? Math.max(1, Number(it.qty) || 1) : 1;
    total += it.price * quantity;
    p.bag[idx] = null;
    count++;
  }
  if (!count) return;
  p.coins += total;
  syncPotionCounts(p);
  log(p, `${count} eşya toplu satıldı: +${total} coin`, '#ffd966');
  sendInv(p);
}

function makePotion(type) {
  const hp = type === 'hpPotion';
  return { uid: nextItemUid++, type, rarity: 0, lvl: 1, plus: 0, qty: 1,
    name: hp ? 'HP Potu' : 'Mana Potu', atk: 0, def: 0, hp: 0, mp: 0, price: hp ? 3 : 3 };
}
function makeUpgradeSupply(type) {
  const isCharm = type === 'protectionCharm';
  return { uid: nextItemUid++, type, rarity: isCharm ? 3 : 2, lvl: 1, plus: 0, qty: 1,
    name: isCharm ? 'Koruma Tılsımı' : 'Upgrade Scroll', atk: 0, def: 0, hp: 0, mp: 0,
    price: isCharm ? 80 : 25 };
}
function itemCanUpgrade(it) {
  return !!it && ['weapon','raptor','bow','crossbow','staff','shield','head','arms','chest','legs','feet','ring','earring','necklace','belt'].includes(it.type);
}
function isNearAnvil(p) { return p.map === 'main' && Math.hypot(p.x - ANVIL_X, p.z - ANVIL_Z) <= ANVIL_USE_RANGE && safeDistance(p.x,p.z) <= SAFE_RADIUS; }
function upgradeItem(p, itemIndex, scrollIndex, charmIndex) {
  if (!isNearAnvil(p)) return log(p, 'Upgrade için Anvil yanında olmalısın.', '#ff8888');
  if (![itemIndex, scrollIndex].every(validIdx) || (charmIndex !== null && charmIndex !== undefined && !validIdx(charmIndex))) return;
  if (itemIndex === scrollIndex || itemIndex === charmIndex || scrollIndex === charmIndex) return log(p, 'Aynı eşya birden fazla slota seçilemez.', '#ff8888');
  const item = p.bag[itemIndex], scroll = p.bag[scrollIndex];
  const charm = charmIndex === null || charmIndex === undefined ? null : p.bag[charmIndex];
  if (!itemCanUpgrade(item)) return log(p, 'Bu eşya yükseltilemez.', '#ff8888');
  if (!scroll || scroll.type !== 'upgradeScroll') return log(p, 'Upgrade Scroll seçmelisin.', '#ff8888');
  if (charmIndex !== null && charmIndex !== undefined && (!charm || charm.type !== 'protectionCharm')) return log(p, 'Koruma Tılsımı seçimi geçersiz.', '#ff8888');
  const plus = Math.max(0, Number(item.plus) || 0);
  if (plus >= MAX_UPGRADE) return log(p, `Bu eşya +${MAX_UPGRADE} seviyesine ulaşmış.`, '#ffcc33');
  const chance = UPGRADE_CHANCES[plus] ?? 0;
  consumeStack(p, scrollIndex);
  const success = Math.random() * 100 < chance;
  if (success) {
    item.plus = plus + 1;
    log(p, `BAŞARILI! ${item.name} artık +${item.plus}.`, '#ffcc33');
  } else if (charm) {
    consumeStack(p, charmIndex);
    log(p, `Başarısız! Koruma Tılsımı ${item.name} itemini yanmaktan kurtardı. Item +${plus} kaldı.`, '#65c7ff');
  } else {
    p.bag[itemIndex] = null;
    log(p, `BAŞARISIZ! ${item.name} yandı ve yok oldu!`, '#ff5555');
  }
  recalc(p); sendInv(p); persistPlayer(p);
  sendTo(p, { t:'upgradeResult', success, protected:!success && !!charm, burned:!success && !charm, chance, plus:success ? item.plus : plus });
}

// ---------- GM konsolu / item verme ----------
function normalizeCommandText(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ı/g, 'i').toLocaleLowerCase('tr-TR').trim();
}
function createGMItem(target, rawName, plus, quantity) {
  const key = normalizeCommandText(rawName).replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ');
  const stackMap = {
    'upgrade scroll': 'upgradeScroll', 'scroll': 'upgradeScroll', 'upgrade': 'upgradeScroll',
    'koruma tılsımı': 'protectionCharm', 'koruma tilsimi': 'protectionCharm', 'protection charm': 'protectionCharm', 'charm': 'protectionCharm',
    'hp potu': 'hpPotion', 'hp potion': 'hpPotion', 'can potu': 'hpPotion',
    'mana potu': 'mpPotion', 'mp potu': 'mpPotion', 'mana potion': 'mpPotion'
  };
  if (stackMap[key]) {
    const type = stackMap[key];
    const item = type === 'hpPotion' || type === 'mpPotion' ? makePotion(type) : makeUpgradeSupply(type);
    item.qty = quantity;
    return item;
  }
  if (key === 'raptor') {
    if (target.classType !== 'warrior') return { error: 'Raptor yalnızca Savaşçı karakterine verilebilir.' };
    const item = makeRaptorItem();
    item.plus = plus;
    return item;
  }
  const aliases = {
    'balta': 'weapon', 'silah': 'weapon', 'weapon': 'weapon', 'cift balta': 'weapon', 'çift balta': 'weapon',
    'asa': 'staff', 'staff': 'staff', 'büyücü asası': 'staff', 'buyucu asasi': 'staff', 'kalkan': 'shield', 'rahip kalkani': 'shield', 'shield': 'shield', 'yay': 'bow', 'bow': 'bow', 'arbalet': 'crossbow', 'crossbow': 'crossbow', 'tatar yayi': 'crossbow', 'miğfer': 'head', 'migfer': 'head', 'kask': 'head', 'head': 'head',
    'eldiven': 'arms', 'kol zirhi': 'arms', 'arms': 'arms', 'gogusluk': 'chest', 'zincir zirh': 'chest', 'chest': 'chest',
    'pantolon': 'legs', 'bacak zirhi': 'legs', 'legs': 'legs', 'bot': 'feet', 'cizme': 'feet', 'feet': 'feet',
    'yuzuk': 'ring', 'ring': 'ring', 'kupe': 'earring', 'earring': 'earring', 'kolye': 'necklace', 'necklace': 'necklace',
    'kemer': 'belt', 'belt': 'belt'
  };
  let type = aliases[key];
  if (!type) {
    for (const [candidate, names] of Object.entries(TYPE_NAMES)) {
      if (names.some(n => normalizeCommandText(n) === key)) { type = candidate; break; }
    }
  }
  if (!type) return null;
  if (['bow','crossbow'].includes(type) && target.classType !== 'archer') return { error: 'Yay ve arbalet yalnızca Okçu karakterine verilebilir.' };
  if (type === 'weapon' && target.classType !== 'warrior') return { error: 'Balta yalnızca Savaşçı karakterine verilebilir.' };
  if (type === 'staff' && target.classType !== 'mage') return { error: 'Asa yalnızca Büyücü karakterine verilebilir.' };
  if (type === 'shield' && target.classType !== 'priest') return { error: 'Kalkan yalnızca Rahip karakterine verilebilir.' };
  const item = makeItem(1, type, 3);
  item.plus = plus;
  return item;
}
function findOnlinePlayer(name) {
  const key = normalizeCommandText(name);
  return [...players.values()].find(q => !q.isBot && normalizeCommandText(q.name) === key);
}
function handleGMCommand(sender, command) {
  // Yetki sunucuda kontrol edilir: panel gizli olsa bile sahte mesaj gönderen biri komut çalıştıramaz.
  if (!sender.isGM) { console.warn(`⚠ Yetkisiz GM komutu denemesi: ${sender.name}: ${String(command || '').slice(0, 80)}`); return; }
  const parts = String(command || '').trim().split(/\s+/);
  const cmd0 = (parts[0] || '').toLowerCase();
  if (cmd0 === '/list') {
    const names = [...players.values()].filter(q => !q.isBot).map(q => q.name);
    return log(sender, `Çevrimiçi (${names.length}): ${names.join(', ')}`, '#9fe7ff');
  }
  if (cmd0 === '/g') {
    if (parts.length !== 3) return log(sender, 'Kullanım: /g Nick miktar  |  Örnek: /g Orc 50000', '#ff8888');
    const targetName = parts[1], amount = Number(parts[2]);
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > 2000000000) return log(sender, 'Gold miktarı 1-2.000.000.000 arasında tam sayı olmalı.', '#ff8888');
    const target = findOnlinePlayer(targetName);
    if (!target) return log(sender, `Oyunda çevrimiçi '${targetName}' adlı karakter bulunamadı. (/list ile bakabilirsin)`, '#ff8888');
    target.coins = Math.min(2000000000, target.coins + amount);
    persistPlayer(target); sendTo(target, { t: 'shopCoins', coins: target.coins });
    console.log(`🛠 GM ${sender.name} → ${target.name}: +${amount} coin`);
    if (target.id !== sender.id) log(target, `🎁 GM sana ${amount.toLocaleString('tr-TR')} coin gönderdi!`, '#ffd966');
    return log(sender, `GM: ${target.name} oyuncusuna +${amount.toLocaleString('tr-TR')} coin eklendi. Yeni bakiye: ${target.coins.toLocaleString('tr-TR')}`, '#78f0a0');
  }
  // /c Nick itemadı upgrade(+) adet
  const usage = 'Kullanım: /c Nick itemadı upgrade(+) adet  |  Örnek: /c Orc raptor 8 1';
  if (parts.length < 5 || cmd0 !== '/c') return log(sender, usage, '#ff8888');
  parts.shift();
  const quantity = Number(parts.pop());
  const plus = Number(parts.pop());
  const targetName = parts.shift();
  const itemName = parts.join(' ');
  if (!itemName) return log(sender, usage, '#ff8888');
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_STACK_SIZE)
    return log(sender, `Adet 1-${MAX_STACK_SIZE} arasında tam sayı olmalı.`, '#ff8888');
  if (!Number.isInteger(plus) || plus < 0 || plus > MAX_UPGRADE)
    return log(sender, `Upgrade seviyesi 0 ile +${MAX_UPGRADE} arasında olmalı.`, '#ff8888');
  const target = findOnlinePlayer(targetName);
  if (!target) return log(sender, `Oyunda çevrimiçi '${targetName}' adlı karakter bulunamadı. (/list ile bakabilirsin)`, '#ff8888');
  const item = createGMItem(target, itemName, plus, quantity);
  if (!item) return log(sender, ` '${itemName}' tanınmadı. Raptor, Balta, Yay, HP Potu, Mana Potu, Upgrade Scroll veya Koruma Tılsımı deneyebilirsin.`, '#ff8888');
  if (item.error) return log(sender, item.error, '#ff8888');
  if (!STACKABLE_TYPES.has(item.type) && quantity !== 1)
    log(sender, 'Ekipmanlar tek adet verilir; adet değeri 1 olarak uygulandı.', '#ffd36b');
  const added = giveItem(target, item);
  persistPlayer(target);
  if (added > 0) {
    console.log(`🛠 GM ${sender.name} → ${target.name}: ${item.name}${item.plus ? ' +' + item.plus : ''} x${added}`);
    if (target.id !== sender.id) log(target, `🎁 GM sana ${item.name}${item.plus ? ` +${item.plus}` : ''} gönderdi${STACKABLE_TYPES.has(item.type) ? ` (x${added})` : ''}!`, '#ffd966');
    log(sender, `GM: ${target.name} oyuncusuna ${item.name}${item.plus ? ` +${item.plus}` : ''} verildi${STACKABLE_TYPES.has(item.type) ? ` (x${added})` : ''}.`, '#78f0a0');
  } else log(sender, `${target.name} oyuncusunun çantası dolu, item verilemedi.`, '#ff8888');
}

// ---------- Statik dosya sunucusu ----------
const PUBLIC = path.join(__dirname, 'public');
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'webko-data.json');
const DATABASE_URL = process.env.DATABASE_URL || '';
let database = { accounts: [] };
let storageReady = false;
let lastBackupAt = 0;

// Dosyadan yükleme (yerel geliştirme + Postgres'e ilk taşıma için)
function loadFromFile() {
  if (!fs.existsSync(DATA_FILE)) return;
  try {
    database = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    if (!database || !Array.isArray(database.accounts)) database = { accounts: [] };
  } catch (e) {
    // Bozuk dosyayı sessizce ezme: önce kopyasını sakla, varsa yedekten yükle.
    const bad = DATA_FILE + '.bozuk-' + Date.now();
    try { fs.copyFileSync(DATA_FILE, bad); } catch (_) {}
    console.error(`⚠ Veri dosyası okunamadı (${e.message}). Kopyası saklandı: ${bad}`);
    try { if (fs.existsSync(DATA_FILE + '.bak')) { database = JSON.parse(fs.readFileSync(DATA_FILE + '.bak', 'utf8')); console.error('✔ Hesaplar .bak yedeğinden yüklendi.'); } } catch (_) {}
  }
}

// ---------- Postgres (DATABASE_URL tanımlıysa) ----------
// Tüm oyun verisi tek bir JSONB satırında (id=1) tutulur; id=2 periyodik yedektir.
let pgPool = null, pgSaving = false, pgDirty = false, pgTimer = null, lastPgJson = '';
async function flushPg() {
  if (!pgPool || !storageReady) return;
  if (pgSaving) { pgDirty = true; return; }
  const json = JSON.stringify(database);
  if (json === lastPgJson) return;
  pgSaving = true;
  try {
    if (Date.now() - lastBackupAt > 600000) {
      await pgPool.query(`INSERT INTO webko_state (id, data, updated_at) SELECT 2, data, now() FROM webko_state WHERE id = 1
        ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`);
      lastBackupAt = Date.now();
    }
    await pgPool.query(`INSERT INTO webko_state (id, data, updated_at) VALUES (1, $1::jsonb, now())
      ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`, [json]);
    lastPgJson = json;
  } catch (e) {
    console.error('⚠ Postgres kayıt hatası:', e.message);
    pgDirty = true;
  } finally { pgSaving = false; }
  if (pgDirty) { pgDirty = false; schedulePgFlush(); }
}
function schedulePgFlush() {
  if (pgTimer) return;
  pgTimer = setTimeout(() => { pgTimer = null; flushPg(); }, 5000);
}
function syncNextItemUid() {
  for (const a of database.accounts || []) for (const c of a.characters || []) { const d = c.data || {}; for (const it of [...(d.bag || []), ...Object.values(d.equip || {})]) if (it && Number.isFinite(it.uid)) nextItemUid = Math.max(nextItemUid, it.uid + 1); }
}
async function initStorage() {
  if (DATABASE_URL) {
    const { Pool } = require('pg');
    const local = /localhost|127\.0\.0\.1/.test(DATABASE_URL);
    pgPool = new Pool({ connectionString: DATABASE_URL, ssl: local ? false : { rejectUnauthorized: false }, max: 3 });
    pgPool.on('error', (e) => console.error('Postgres havuz hatası:', e.message));
    await pgPool.query(`CREATE TABLE IF NOT EXISTS webko_state (id INTEGER PRIMARY KEY, data JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    const r = await pgPool.query('SELECT data FROM webko_state WHERE id = 1');
    if (r.rows.length) {
      const d = r.rows[0].data;
      // Bozuk/beklenmedik veri varsa üzerine yazmadan dur.
      if (!d || !Array.isArray(d.accounts)) throw new Error('Postgres verisi geçersiz, üzerine yazılmadı.');
      database = d;
      lastPgJson = JSON.stringify(database);
      console.log(`🐘 Postgres: ${database.accounts.length} hesap yüklendi`);
    } else {
      loadFromFile();   // ilk çalıştırma: varsa eski dosyadaki hesapları taşı
      console.log(`🐘 Postgres boş, ilk kayıt oluşturuluyor (${database.accounts.length} hesap taşındı)`);
    }
    syncNextItemUid();
    storageReady = true;
    await flushPg();
  } else {
    loadFromFile();
    console.log(`📁 Veri dosyası: ${path.resolve(DATA_FILE)} · ${database.accounts.length} hesap yüklendi`);
    syncNextItemUid();
    storageReady = true;
  }
}
let fileTimer = null;
function saveDatabase(immediate = false) {
  if (!storageReady) return;
  if (pgPool) { if (immediate) flushPg(); else schedulePgFlush(); return; }
  if (!immediate) { if (!fileTimer) fileTimer = setTimeout(() => saveDatabase(true), 3000); return; }
  clearTimeout(fileTimer); fileTimer = null;
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(database, null, 2));
  // En fazla 5 dakikada bir, bir önceki sağlam sürümü .bak olarak sakla.
  if (Date.now() - lastBackupAt > 300000 && fs.existsSync(DATA_FILE)) { try { fs.copyFileSync(DATA_FILE, DATA_FILE + '.bak'); lastBackupAt = Date.now(); } catch (_) {} }
  fs.renameSync(tmp, DATA_FILE);
}
function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) { const hash = crypto.scryptSync(password, salt, 64).toString('hex'); return { salt, hash }; }
function verifyPassword(password, account) { const h = crypto.scryptSync(password, account.salt, 64); const old = Buffer.from(account.passwordHash, 'hex'); return old.length === h.length && crypto.timingSafeEqual(h, old); }
function getAccount(id) { return database.accounts.find(a => a.id === id); }
function getCharacter(account, id) { return account && account.characters.find(c => c.id === id); }
function persistPlayer(p, write = true) { if (!p || !p.accountId || !p.characterId) return; const a = getAccount(p.accountId), c = getCharacter(a, p.characterId); if (!c) return; c.data = { map:p.map, name:p.name, classType:p.classType, color:p.color, x:p.x, z:p.z, lvl:p.lvl, exp:p.exp, coins:p.coins, hp:p.hp, mana:p.mana, pots:{hp:0,mp:0}, bag:p.bag, equip:p.equip, arrows:p.arrows, quest:p.quest }; c.updatedAt = Date.now(); if (write) saveDatabase(); }
const MIME = { '.json': 'application/json; charset=utf-8', '.glb': 'model/gltf-binary', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };
const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  const file = path.join(PUBLIC, path.normalize(url === '/' ? '/index.html' : url));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('404'); }
    res.writeHead(200, {
  'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
  'Cache-Control': url.startsWith('/models/') ? 'public, max-age=604800' : 'no-cache'
});
    res.end(data);
  });
});

// ---------- Oyun durumu ----------
const players = new Map();

// ---------- Party sistemi ----------
const PARTY_MAX = 8;                 // en fazla 8 kişi
const PARTY_SHARE_RANGE = 40;        // exp / item paylaşımı için moba bu kadar yakın olmak gerekir
const PARTY_EXP_BONUS = 0.10;        // party'deki her ekstra kişi için toplam exp'e +%10
const PARTY_INVITE_TTL = 30000;      // davet 30 sn geçerli
const parties = new Map();           // partyId -> { id, leaderId, members:[playerId], rr }
const partyInvites = new Map();      // hedefOyuncuId -> { from, at }
let nextPartyId = 1;

const partyOf = (p) => (p && p.partyId ? parties.get(p.partyId) || null : null);
function partyLog(party, text, color, exceptId) {
  for (const id of party.members) { const q = players.get(id); if (q && q.id !== exceptId) log(q, text, color || '#9fe7ff'); }
}
function partyView(party) {
  return {
    t: 'party', leader: party.leaderId,
    members: party.members.map((id) => {
      const q = players.get(id); if (!q) return null;
      return { id: q.id, name: q.name, classType: q.classType, lvl: q.lvl, hp: Math.max(0, Math.round(q.hp)), maxHp: q.maxHp,
        mana: Math.floor(q.mana), maxMana: q.maxMana, map: q.map, dead: !!q.dead };
    }).filter(Boolean),
  };
}
function sendParty(party) {
  const msg = partyView(party);
  for (const id of party.members) { const q = players.get(id); if (q) sendTo(q, msg); }
}
function partyInvite(p, targetId) {
  const t = players.get(targetId);
  if (!t || t.isBot || t.id === p.id) return log(p, 'Bu oyuncuya davet gönderilemez.', '#ff8888');
  if (t.map !== p.map) return log(p, `${t.name} başka haritada.`, '#ff8888');
  if (t.partyId) return log(p, `${t.name} zaten bir partide.`, '#ff8888');
  const party = partyOf(p);
  if (party) {
    if (party.leaderId !== p.id) return log(p, 'Sadece party lideri davet edebilir.', '#ff8888');
    if (party.members.length >= PARTY_MAX) return log(p, `Party dolu (${PARTY_MAX}/${PARTY_MAX}).`, '#ff8888');
  }
  const old = partyInvites.get(t.id), now = Date.now();
  if (old && old.from === p.id && now - old.at < 3000) return;   // spam koruması
  partyInvites.set(t.id, { from: p.id, at: now });
  sendTo(t, { t: 'partyInvite', from: p.id, name: p.name, lvl: p.lvl, ttl: PARTY_INVITE_TTL });
  log(p, `${t.name} oyuncusuna party daveti gönderildi.`, '#9fe7ff');
}
function partyAccept(p, fromId) {
  const inv = partyInvites.get(p.id);
  partyInvites.delete(p.id);
  if (!inv || inv.from !== fromId || Date.now() - inv.at > PARTY_INVITE_TTL) return log(p, 'Davetin süresi dolmuş.', '#ff8888');
  if (p.partyId) return log(p, 'Zaten bir partidesin.', '#ff8888');
  const inviter = players.get(fromId);
  if (!inviter) return log(p, 'Davet eden oyuncu çevrimdışı.', '#ff8888');
  let party = partyOf(inviter);
  if (party && party.members.length >= PARTY_MAX) return log(p, `Party dolu (${PARTY_MAX}/${PARTY_MAX}).`, '#ff8888');
  if (!party) {
    party = { id: nextPartyId++, leaderId: inviter.id, members: [inviter.id], rr: 0 };
    parties.set(party.id, party);
    inviter.partyId = party.id;
  }
  party.members.push(p.id);
  p.partyId = party.id;
  partyLog(party, `🤝 ${p.name} party'ye katıldı! (${party.members.length}/${PARTY_MAX})`);
  sendParty(party);
}
function partyDecline(p, fromId) {
  const inv = partyInvites.get(p.id);
  if (!inv || inv.from !== fromId) return;
  partyInvites.delete(p.id);
  const inviter = players.get(fromId);
  if (inviter) log(inviter, `${p.name} party davetini reddetti.`, '#ffb4a8');
}
function partyRemove(p, text) {
  const party = partyOf(p);
  p.partyId = null;
  if (!party) return;
  const idx = party.members.indexOf(p.id);
  if (idx === -1) return;
  party.members.splice(idx, 1);
  if (idx < party.rr) party.rr--;
  if (party.rr >= party.members.length || party.rr < 0) party.rr = 0;
  sendTo(p, { t: 'party', leader: null, members: [] });
  if (party.members.length <= 1) {                       // tek kişi kaldıysa party dağılır
    for (const id of party.members) {
      const q = players.get(id);
      if (q) { q.partyId = null; log(q, 'Party dağıldı.', '#ffb4a8'); sendTo(q, { t: 'party', leader: null, members: [] }); }
    }
    parties.delete(party.id);
    return;
  }
  if (party.leaderId === p.id) {
    party.leaderId = party.members[0];
    const nl = players.get(party.leaderId);
    if (nl) partyLog(party, `👑 ${nl.name} yeni party lideri.`, '#ffd36b');
  }
  partyLog(party, text || `${p.name} party'den ayrıldı.`, '#ffb4a8');
  sendParty(party);
}
function partyKick(p, targetId) {
  const party = partyOf(p);
  if (!party || party.leaderId !== p.id) return log(p, 'Sadece party lideri oyuncu atabilir.', '#ff8888');
  const t = players.get(targetId);
  if (!t || t.id === p.id || t.partyId !== party.id) return;
  log(t, 'Party liderin seni party\'den attı.', '#ff8888');
  partyRemove(t, `${t.name} party'den atıldı.`);
}
// Öldürülen moba yakın, canlı party üyelerini (ödülü paylaşacaklar) döndürür.
function partyShareList(killer, mob) {
  const party = partyOf(killer);
  if (!party) return null;
  const list = [];
  for (const id of party.members) {
    const q = players.get(id);
    if (!q || q.map !== mob.map) continue;
    if (q !== killer && (q.dead || dist(q, mob) > PARTY_SHARE_RANGE)) continue;
    list.push(q);
  }
  return list.length > 1 ? { party, list, killer } : null;
}
// EXP ve coin eşit bölünür; party bonusu toplam exp'e eklenir.
function partyReward(share, exp, coins, label) {
  const { list, killer } = share, n = list.length;
  const expEach = Math.max(1, Math.floor(Math.round(exp * (1 + PARTY_EXP_BONUS * (n - 1))) / n));
  const coinEach = Math.floor(coins / n);
  const leftover = coins - coinEach * n;      // artan coin öldürene
  for (const q of list) {
    q.coins += coinEach + (q === killer ? leftover : 0);
    gainExp(q, expEach);
    log(q, `${label}: +${expEach} EXP, +${coinEach + (q === killer ? leftover : 0)} coin (party ${n} kişi)`, '#9fe7ff');
  }
}
function partyHasRoom(p, item) {   // (bot değil, genel) çantada bu eşya için yer var mı
  if (p.bag.includes(null)) return true;
  if (STACKABLE_TYPES.has(item.type)) return p.bag.some((it) => it && it.type === item.type && (Number(it.qty) || 1) < MAX_STACK_SIZE);
  return false;
}
// Item dağıtımı sıralıdır: her düşen eşya party listesindeki sıradaki kişiye gider.
function givePartyItem(share, item) {
  const { party, list } = share, n = party.members.length;
  let chosen = null, chosenK = 0;
  for (let k = 0; k < n && !chosen; k++) {            // önce çantasında yeri olan sıradaki
    const q = list.find((x) => x.id === party.members[(party.rr + k) % n]);
    if (q && partyHasRoom(q, item)) { chosen = q; chosenK = k; }
  }
  for (let k = 0; k < n && !chosen; k++) {            // herkesin çantası doluysa sıradaki uygun kişi
    const q = list.find((x) => x.id === party.members[(party.rr + k) % n]);
    if (q) { chosen = q; chosenK = k; }
  }
  if (!chosen) return 0;
  party.rr = (party.rr + chosenK + 1) % n;
  const given = giveItem(chosen, item);
  if (given && (item.rarity >= 2 || item.type === 'raptor')) {
    for (const q of list) if (q !== chosen) log(q, `🎁 Party: ${chosen.name} → ${item.name}`, RARITY_COLORS[item.rarity]);
  }
  return given;
}
let nextId = 1;
let hits = []; // bu tick'te olan vuruşlar (hasar yazıları için)

const mobs = [];
// Her haritada 8 ayrı spawn slotu: her yaratık türüne 2 slot, her slotta 6 mob.
const MOBS_PER_SLOT = 6;
const SLOTS_PER_SPECIES = 2;
// Tüm slotlar oyuncu hareket sınırlarının (-50..50) içinde tutulur.
// Eski ±66/±69 koordinatları oyuncuların erişemediği alanlarda kalıyordu.
// Sıra türlerle eşleşir: düşük seviyeler kasabaya yakın, yüksek seviyeler uzakta.
// public/game/world.js içindeki ZONES ile aynı olmalı.
const MOB_ZONES = [
  {x:-30,z:24},  {x:30,z:24},
  {x:-36,z:0},   {x:36,z:0},
  {x:-34,z:-30}, {x:-12,z:-38},
  {x:12,z:-38},  {x:34,z:-30}
];
const MAIN_SPECIES = [
  {kind:'worm', name:'Worm', min:1, max:5, count:2},
  {kind:'goblin', name:'Goblin', min:5, max:10, count:2},
  {kind:'dog', name:'Köpek', min:10, max:15, count:2},
  {kind:'crow', name:'Karga', min:15, max:20, count:2},
];
const WINTER_SPECIES = [
  {kind:'snake', name:'Yılan', min:15, max:20, count:3},
  {kind:'bear', name:'Ayı', min:20, max:25, count:3},
  {kind:'spider', name:'Örümcek', min:25, max:30, count:3},
  {kind:'bat', name:'Yarasa', min:30, max:35, count:3},
];
const ARENA_SPECIES = [
  {kind:'goblin', name:'Arena Akıncısı', min:28, max:34, count:3},
  {kind:'bear', name:'Kanlı Pençe', min:34, max:40, count:3},
  {kind:'spider', name:'Zehir Engereği', min:38, max:44, count:3},
  {kind:'bat', name:'Gece Avcısı', min:42, max:48, count:3},
];
function initMob(m) {
  const local = m.local !== undefined ? m.local : m.id;
  const speciesList = m.map === 'winter' ? WINTER_SPECIES : m.map === 'arena' ? ARENA_SPECIES : MAIN_SPECIES;
  const mobsPerSpecies = SLOTS_PER_SPECIES * MOBS_PER_SLOT;
  const speciesIndex = Math.floor(local / mobsPerSpecies) % speciesList.length;
  const species = speciesList[speciesIndex];
  const withinSpecies = local % mobsPerSpecies;
  const slot = Math.floor(withinSpecies / MOBS_PER_SLOT); // türün 1. veya 2. slotu
  const member = withinSpecies % MOBS_PER_SLOT;            // slot içindeki 6 mobdan biri
  const arenaZones = [{x:-38,z:18},{x:38,z:18},{x:-38,z:-20},{x:38,z:-20},{x:-18,z:-40},{x:18,z:-40},{x:-18,z:40},{x:18,z:40}];
   const zone = (m.map === 'arena' ? arenaZones : MOB_ZONES)[speciesIndex * SLOTS_PER_SPECIES + slot];
  const a = (member / MOBS_PER_SLOT) * Math.PI * 2 + speciesIndex * 0.37 + slot * 0.19;
  const r = 4.2 + (member % 2) * 1.6;
  const x = zone.x + Math.cos(a) * r + rand(-0.7,0.7);
  const z = zone.z + Math.sin(a) * r + rand(-0.7,0.7);
  m.homeX = x; m.homeZ = z;
  m.kind = species.kind; m.lvl = randInt(species.min, species.max); m.name = species.name;
  const speciesMult = ({dog:1.12,crow:1.08,worm:0.9,snake:1.12,bear:1.5,spider:1.25,bat:1.18,goblin:1.25})[m.kind] || 1;
  m.maxHp = Math.round((42 + m.lvl * 34) * speciesMult); m.hp = m.maxHp;
  m.x = x; m.z = z; m.tx = x; m.tz = z;
  m.alive = true; m.nextWander = 0; m.lastAttack = 0;
}
const MAIN_MOB_COUNT = MAIN_SPECIES.length * SLOTS_PER_SPECIES * MOBS_PER_SLOT;
const WINTER_MOB_COUNT = WINTER_SPECIES.length * SLOTS_PER_SPECIES * MOBS_PER_SLOT;
const ARENA_MOB_COUNT = ARENA_SPECIES.length * SLOTS_PER_SPECIES * MOBS_PER_SLOT;
for (let i = 0; i < MAIN_MOB_COUNT; i++) { const m = { id:i, map:'main', local:i }; initMob(m); mobs.push(m); }
for (let i = 0; i < WINTER_MOB_COUNT; i++) { const m = { id:MAIN_MOB_COUNT+i, map:'winter', local:i }; initMob(m); mobs.push(m); }
for (let i = 0; i < ARENA_MOB_COUNT; i++) { const m = { id:MAIN_MOB_COUNT+WINTER_MOB_COUNT+i, map:'arena', local:i }; initMob(m); }

const ARENA_BOSSES = [
  { name:'Kızıl Cellat', interval:10*60*1000, x:-39, z:0, lvl:55, hp:24000, atk:1.0, loot:{legend:0.10,rare:0.40,scroll:1.00,charm:0.05} },
  { name:'Gölge İmparator', interval:20*60*1000, x:39, z:0, lvl:65, hp:42000, atk:1.25, loot:{legend:0.25,rare:0.60,scroll:1.00,charm:0.15} },
  { name:'Zehir Ana', interval:30*60*1000, x:0, z:-39, lvl:75, hp:68000, atk:1.55, loot:{legend:0.50,rare:0.80,scroll:1.00,charm:0.30} },
  { name:'Karanlık Hüküm', interval:60*60*1000, x:0, z:39, lvl:90, hp:115000, atk:2.0, loot:{legend:0.90,rare:0,scroll:1.00,charm:0.80} },
  { name:'Kıyamet Hükümdarı', interval:60*60*1000, x:0, z:0, lvl:100, hp:160000, atk:2.4, loot:{legend:1.00,rare:0,scroll:1.00,charm:1.00} },
];
const arenaBosses = ARENA_BOSSES.map((cfg, i) => ({
  id:MAIN_MOB_COUNT+WINTER_MOB_COUNT+ARENA_MOB_COUNT+i, map:'arena', kind:'boss',
  name:cfg.name, bossTier:i, lvl:cfg.lvl, x:cfg.x, z:cfg.z, tx:cfg.x, tz:cfg.z,
  angle:Math.PI, hp:0, maxHp:cfg.hp, alive:false,
  respawnAt:Date.now()+cfg.interval, respawnMs:cfg.interval, attackMult:cfg.atk, loot:cfg.loot,
  lastAttack:0,nextSkillAt:0,skill:null,
}));
mobs.push(...arenaBosses);
const winterBoss = {
  id:MAIN_MOB_COUNT+WINTER_MOB_COUNT+ARENA_MOB_COUNT+ARENA_BOSSES.length,
  map:'winter', kind:'boss', name:'Kadim Muhafız', bossTier:-1, lvl:50,
  x:-70,z:-70,tx:-70,tz:-70, angle:Math.PI,
  hp:0,maxHp:15000,alive:false,respawnAt:Date.now()+BOSS_RESPAWN_MS,
  respawnMs:BOSS_RESPAWN_MS,attackMult:1,loot:null,
  lastAttack:0,nextSkillAt:0,skill:null,
};
mobs.push(winterBoss);
function initBoss(m, now) {
  const cfg = m.bossTier >= 0 ? ARENA_BOSSES[m.bossTier] : null;
  if (cfg) {
    m.x = cfg.x; m.z = cfg.z; m.tx = cfg.x; m.tz = cfg.z;
    m.hp = m.maxHp = cfg.hp; m.lvl = cfg.lvl; m.name = cfg.name;
  } else {
    m.x = -35; m.z = -35; m.tx = -35; m.tz = -35;
    m.hp = m.maxHp = 15000; m.lvl = 50; m.name = 'Kadim Muhafız';
  }
  m.alive = true; m.lastAttack = 0; m.angle = Math.PI;
  m.skill = null; m.nextSkillAt = now + BOSS_SKILL_COOLDOWN_MS; m.respawnAt = 0;
  for (const p of players.values()) if (p.map === m.map) log(p, `⚠ ${m.name} ortaya çıktı!`, '#ff7777');
}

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

// ---------- Z: en yakın hedef / R: hedefe koş ve vur ----------
const TARGET_SCAN_RANGE = 40;      // Z / R bu mesafeye kadar olan mobları tarar
const CHASE_STOP_MELEE = 1.8;      // savaşçı mobun yanına kadar gider
// Yakındaki canlı mobları uzaklığa göre sıralar. cycle=true ise Z'ye tekrar basınca sıradakine geçer.
function selectNearestMob(p, cycle) {
  const list = [];
  for (const m of mobs) {
    if (!m.alive || m.map !== p.map) continue;
    const d = dist(p, m);
    if (d <= TARGET_SCAN_RANGE) list.push({ m, d });
  }
  if (!list.length) { p.targetId = null; log(p, 'Yakında hedef yok.', '#ffb4a8'); return null; }
  list.sort((a, b) => a.d - b.d);
  let pick = list[0].m;
  if (cycle) {
    const cur = list.findIndex((x) => x.m.id === p.targetId);
    if (cur !== -1) pick = list[(cur + 1) % list.length].m;
  }
  p.targetId = pick.id;
  return pick;
}

function killMob(m, killer, now) {
  m.alive = false;
  m.aggroId = null; m.returning = false; m.kbUntil = 0; m.stunUntil = 0;
  for (const q of (partyShareList(killer, m)?.list || [killer])) questKill(q, m);
  m.respawnAt = now + (m.kind === 'boss' ? BOSS_RESPAWN_MS : MOB_RESPAWN_MS);
  if (m.kind === 'boss') {
    m.skill = null;
    m.respawnAt = now + (m.respawnMs || BOSS_RESPAWN_MS);
    const bossName = m.name;
    const notice = { t:'chat', ch:'notice', from:'SİSTEM', text:`🏆 ${killer.name} adlı oyuncu ${bossName} bossunu kesti!` };
    for (const q of players.values()) if (q && !q.isBot) sendTo(q, notice);
    for (const p of players.values()) if (p.targetId === m.id) p.targetId = null;
    const exp = m.bossTier >= 0 ? 2500 + m.lvl * 80 : 1500;
    const coins = m.bossTier >= 0 ? 5000 + m.lvl * 100 : 3000;
    killer.coins += coins; gainExp(killer, exp);
    if (m.bossTier >= 0) {
      const loot = m.loot || {};
      if (Math.random() < (loot.legend || 0)) {
        const legend = makeItem(1, undefined, 3);
        const legendTitles = ['Cellatın Mührü','Gölge İmparatorun Tacı','Zehir Ana’nın Kalbi','Karanlık Hüküm Reliki','Kıyamet Tacı'];
        const baseType = (TYPE_NAMES[legend.type] || ['Efsanevi Eşya'])[0];
        legend.name = `${legendTitles[m.bossTier] || 'Arena Efsanesi'} · ${baseType}`;
        giveItem(killer, legend);
      }
      if (Math.random() < (loot.rare || 0)) giveItem(killer, makeItem(1, undefined, 2));
      if (Math.random() < (loot.scroll || 0)) giveItem(killer, makeUpgradeSupply('upgradeScroll'));
      if (Math.random() < (loot.charm || 0)) giveItem(killer, makeUpgradeSupply('protectionCharm'));
      log(killer, `${bossName} ödülü: +${exp} EXP, +${coins} coin.`, '#ffd45c');
    } else {
      giveItem(killer, makeItem(1, undefined, 2, 2));
      log(killer, `Boss ödülü: +${exp} EXP, +${coins} coin ve 1 Rare eşya!`, '#ffd45c');
    }
    persistPlayer(killer);
    return;
  }
  for (const p of players.values()) if (p.targetId === m.id) p.targetId = null;
  const exp = (m.kind === 'dog' ? 17 : 15) * m.lvl;
  if (killer.classType === 'archer') { killer.arrows += randInt(4, 8); sendTo(killer,{t:'ammo',arrows:killer.arrows}); }
  const coins = randInt(5, m.kind === 'dog' ? 18 : 15) * m.lvl;
  const share = partyShareList(killer, m);
  if (share) {
    partyReward(share, exp, coins, `${m.name} Lv${m.lvl} öldü`);
  } else {
    killer.coins += coins;
    gainExp(killer, exp);
    log(killer, `${m.name} Lv${m.lvl} öldü: +${exp} EXP, +${coins} coin`);
  }
  const drop = (item) => (share ? givePartyItem(share, item) : giveItem(killer, item));
  const roll = Math.random();
  if (roll < 0.25) drop(makePotion('hpPotion'));
  else if (roll < 0.45) drop(makePotion('mpPotion'));
  const maxDropRarity = 2; // Her iki haritada da efsanevi kapalı
  if (Math.random() < 0.6) drop(makeItem(1, undefined, undefined, maxDropRarity, m.map === 'winter'));
  // Raptor (efsanevi) normal mob drop havuzunda kapalı.
  if (Math.random() < 0.12) drop(makeUpgradeSupply('upgradeScroll'));
  if (Math.random() < 0.035) drop(makeUpgradeSupply('protectionCharm'));
}

function killPlayer(p, now) {
  p.dead = true;
  p.respawnAt = now + PLAYER_RESPAWN_MS;
  p.dx = 0; p.dz = 0; p.targetId = null; p.targetPlayerId = null; p.chase = false; p.charge = null; p.dest = null;
  log(p, p.map === 'arena' ? 'Öldün! Birazdan arenada farklı bir noktada doğacaksın.' : 'Öldün! Birazdan başlangıç noktasında doğacaksın.');
}

function useSkill(p, n, now, request = {}) {
  if (!CD[n] || now < p.cd[n]) return;
  if (n === 1) {
    if (p.map === 'arena' && p.targetPlayerId !== null) {
      const target = players.get(p.targetPlayerId);
      if (!target || target.dead || target.map !== 'arena' || dist(p,target) > rangeOf(p)) return log(p, 'Oyuncu hedefi menzil dışında.');
      const manaCost = p.classType === 'archer' ? ARCHER_SKILL_MANA : p.classType === 'priest' ? PRIEST_SKILL_MANA : p.classType === 'mage' ? MAGE_SKILL_MANA : SKILL1_MANA;
      if (p.mana < manaCost) return log(p, 'Yeterli mana yok.');
      if (p.classType === 'archer' && p.arrows <= 0) return log(p, 'Okun kalmadı.');
      p.mana -= manaCost; p.cd[1] = now + CD[1]; p.lastAttack = now;
      if (p.classType === 'archer') p.arrows--;
      const mult = p.classType === 'archer' ? 2.2 : p.classType === 'priest' ? 2.3 : p.classType === 'mage' ? 2.0 : 2.5;
      const raw = Math.round((8 + p.lvl * 2 + randInt(0,6) + p.bonus.atk) * mult);
      const dmg = Math.max(1, Math.round(raw * 30 / (30 + target.bonus.def)));
      target.hp -= dmg; target.hurtAt = now;
      hits.push({key:'p'+target.id,text:dmg+'!',kind:'crit',by:'p'+p.id});
      if (target.hp <= 0) { log(target, `⚔ ${p.name} seni Kanlı Arena'da yendi!`, '#ff6666'); log(p, `⚔ ${target.name} oyuncusunu yendin!`, '#ffd45c'); killPlayer(target, now); }
      sendTo(p,{t:'ammo',arrows:p.arrows}); persistPlayer(p); return;
    }
    const m = p.targetId !== null ? mobs[p.targetId] : null;
    if (!m || !m.alive || m.map !== p.map) return log(p, 'Önce bir hedef seç.');
    const range = p.classType === 'mage' ? MAGE_RANGE : rangeOf(p);
    if (dist(p, m) > range) return log(p, 'Hedef menzil dışında.');
    const manaCost = p.classType === 'archer' ? ARCHER_SKILL_MANA : p.classType === 'priest' ? PRIEST_SKILL_MANA : p.classType === 'mage' ? MAGE_SKILL_MANA : SKILL1_MANA;
    if (p.mana < manaCost) return log(p, 'Yeterli mana yok.');
    if (p.classType === 'archer' && p.arrows <= 0) return log(p, 'Okun kalmadı.');
    p.mana -= manaCost; p.cd[1] = now + CD[1]; p.lastAttack = now;
    if (p.classType === 'archer') p.arrows--;
    const multiplier = p.classType === 'archer' ? 2.2 : p.classType === 'priest' ? 2.3 : p.classType === 'mage' ? 2.0 : 2.5;
    const dmg = Math.round((8 + p.lvl * 2 + randInt(0, 6) + p.bonus.atk) * multiplier);
    m.hp -= dmg;
    hits.push({ key: 'm' + m.id, text: dmg + '!', kind: 'crit', by: 'p' + p.id, projectile: p.classType === 'archer' ? 'powerArrow' : p.classType === 'priest' ? 'holyBolt' : p.classType === 'mage' ? 'fireball' : null });
    if (m.hp <= 0) killMob(m, p, now);
    sendTo(p, { t:'ammo', arrows:p.arrows });
  } else if (n === 2) {
    const potIndex = p.bag.findIndex(it => it && it.type === 'hpPotion');
    if (potIndex < 0) return log(p, 'Envanterinde HP potu yok.');
    if (p.hp >= p.maxHp) return log(p, 'HP zaten dolu.');
    const heal = Math.min(p.maxHp - p.hp, 60 + p.lvl * 5);
    consumeStack(p, potIndex); syncPotionCounts(p); sendInv(p); p.hp += heal; p.cd[2] = now + CD[2];
    hits.push({ key: 'p' + p.id, text: '+' + heal, kind: 'heal', by: 'p' + p.id });
  } else if (n === 3) {
    const potIndex = p.bag.findIndex(it => it && it.type === 'mpPotion');
    if (potIndex < 0) return log(p, 'Envanterinde Mana potu yok.');
    if (p.mana >= p.maxMana) return log(p, 'Mana zaten dolu.');
    const gain = Math.min(p.maxMana - p.mana, 40);
    consumeStack(p, potIndex); syncPotionCounts(p); sendInv(p); p.mana += gain; p.cd[3] = now + CD[3];
    hits.push({ key: 'p' + p.id, text: '+' + gain, kind: 'mana', by: 'p' + p.id });
  } else if (n === 4) {
    if (!useClassSkill(p, now, request)) return;
  }
  persistPlayer(p);
}

// ---------- 4. tuş: sınıf yeteneği ----------
function useClassSkill(p, now, request = {}) {
  const cls = SKILL4_MANA[p.classType] ? p.classType : 'warrior';
  const manaCost = SKILL4_MANA[cls];
  if (p.mana < manaCost) { log(p, 'Yeterli mana yok.'); return false; }
  const target = p.targetId !== null ? mobs[p.targetId] : null;
  const hasTarget = !!(target && target.alive && target.map === p.map);

  if (cls === 'mage') {
    const tx = Number(request.x), tz = Number(request.z);
    if (!Number.isFinite(tx) || !Number.isFinite(tz)) { log(p, 'Nova için önce 4 tuşuna bas, sonra yerde hedef noktayı seç.'); return false; }
    const dx = tx - p.x, dz = tz - p.z, d = Math.hypot(dx, dz);
    if (d < 0.35) { log(p, 'Nova noktası çok yakın.'); return false; }
    const scale = d > MAGE_NOVA_RANGE ? MAGE_NOVA_RANGE / d : 1;
    const aimX = clamp(p.x + dx * scale, -MAP_HALF, MAP_HALF);
    const aimZ = clamp(p.z + dz * scale, -MAP_HALF, MAP_HALF);
    if (p.mana < MAGE_NOVA_MANA) { log(p, 'Nova için yeterli mana yok.'); return false; }
    p.mana -= MAGE_NOVA_MANA; p.cd[4] = now + SKILL4_CD.mage; p.targetId = null; p.targetPlayerId = null; p.chase = false;
    let struck = 0;
    for (const mob of mobs) {
      if (!mob.alive || mob.map !== p.map || Math.hypot(mob.x - aimX, mob.z - aimZ) > MAGE_NOVA_RADIUS) continue;
      const dmg = Math.round((8 + p.lvl * 2 + randInt(0, 6) + p.bonus.atk) * CHARGE_MULT * 2); // Savaşçı 4. skill hasarının 2 katı
      mob.hp -= dmg; struck++;
      hits.push({ key: 'm' + mob.id, text: dmg + '!', kind: 'crit', by: 'p' + p.id, projectile: 'nova' });
      if (mob.hp <= 0) killMob(mob, p, now);
    }
    hits.push({ key: 'p' + p.id, text: struck ? `Nova · ${struck}` : 'Nova!', kind: 'mana', by: 'p' + p.id, fx: 'nova', x: aimX, z: aimZ });
    log(p, struck ? `✨ Nova ${struck} hedefe isabet etti!` : '✨ Nova patladı ama hedef vurmadı.', '#a7e8ff');
    return true;
  }

  if (cls === 'priest') {
    // Şifa: kendine ve party üyelerine hedefin max canının %20'si kadar can basar.
    const party = partyOf(p);
    const ids = party ? party.members : [p.id];
    const targets = [];
    for (const id of ids) {
      const q = players.get(id);
      if (!q || q.dead || q.map !== p.map) continue;
      if (q.id !== p.id && dist(p, q) > PRIEST_HEAL_RANGE) continue;
      targets.push(q);
    }
    if (!targets.some(q => q.hp < q.maxHp)) { log(p, 'Şifa verilecek kimse yok, herkesin canı dolu.', '#ffb4a8'); return false; }
    p.mana -= manaCost; p.cd[4] = now + SKILL4_CD.priest;
    hits.push({ key: 'p' + p.id, text: '', kind: 'heal', by: 'p' + p.id, fx: 'holycast' });
    let healed = 0;
    for (const q of targets) {
      const amt = Math.min(q.maxHp - q.hp, Math.round(q.maxHp * PRIEST_HEAL_RATIO));
      if (amt <= 0) continue;
      q.hp += amt; healed++;
      hits.push({ key: 'p' + q.id, text: '+' + amt, kind: 'heal', by: 'p' + p.id, fx: 'holy' });
      if (q.id !== p.id) log(q, `✚ ${p.name} sana ${amt} can verdi.`, '#9dff9d');
    }
    log(p, `✚ Şifa: ${healed} kişiye can verdin.`, '#9dff9d');
    return true;
  }

  if (cls === 'archer') {
    // Geri atılma: hedeften (yoksa baktığı yönün tersine) hızlıca uzaklaşır, kaçış yeteneği.
    if (now < p.dashUntil) return false;
    let ux, uz;
    if (hasTarget) { const d = dist(p, target) || 1; ux = (p.x - target.x) / d; uz = (p.z - target.z) / d; }
    else { ux = -p.faceDx; uz = -p.faceDz; if (!ux && !uz) uz = -1; const l = Math.hypot(ux, uz) || 1; ux /= l; uz /= l; }
    p.mana -= manaCost; p.cd[4] = now + SKILL4_CD.archer;
    p.dashDx = ux; p.dashDz = uz; p.dashStart = now; p.dashUntil = now + BACKSTEP_MS;
    p.dashDur = BACKSTEP_MS; p.dashBoost = BACKSTEP_BOOST; p.backUntil = now + BACKSTEP_MS;
    p.faceDx = -ux; p.faceDz = -uz;           // bakış yönü korunur (geriye doğru kayar)
    p.chase = false; p.rollUntil = 0;
    return true;
  }

  // Savaşçı: hedef moba uçarak çarpar, çarpınca mobu savurur.
  if (!hasTarget) { log(p, 'Önce bir hedef seç.'); return false; }
  if (dist(p, target) > CHARGE_RANGE) { log(p, 'Hedef çok uzak.'); return false; }
  p.mana -= manaCost; p.cd[4] = now + SKILL4_CD.warrior;
  p.charge = { mobId: target.id, until: now + CHARGE_MAX_MS };
  p.dashUntil = 0; p.chase = false; p.dx = 0; p.dz = 0; p.dest = null;
  return true;
}
function chargeImpact(p, m, ux, uz, now) {
  const dmg = Math.round((8 + p.lvl * 2 + randInt(0, 6) + p.bonus.atk) * CHARGE_MULT);
  p.lastAttack = now;
  m.hp -= dmg;
  hits.push({ key: 'm' + m.id, text: dmg + '!', kind: 'crit', by: 'p' + p.id });
  if (m.hp <= 0) return killMob(m, p, now);
  if (m.kind !== 'boss') {   // boss savrulmaz
    m.kbVx = ux * KNOCK_SPEED; m.kbVz = uz * KNOCK_SPEED;
    m.kbUntil = now + KNOCK_MS; m.stunUntil = now + KNOCK_MS + 250;
  }
}

function isNearSundriest(p) {
  return p.map === 'main' && Math.hypot(p.x - SUNDRIEST_X, p.z - SUNDRIEST_Z) <= SUNDRIEST_USE_RANGE && safeDistance(p.x,p.z) <= SAFE_RADIUS;
}
function canFitStack(p, type, qty=1) {
  let room = 0;
  for (const it of p.bag) {
    if (!it) room += MAX_STACK_SIZE;
    else if (it.type === type) room += MAX_STACK_SIZE - Math.max(1, Number(it.qty)||1);
  }
  return room >= qty;
}
function openSundriest(p) {
  if (!isNearSundriest(p)) return log(p, 'Sundriest\'e yaklaşmalısın.', '#ff8888');
  sendTo(p, { t:'shopOpen', coins:p.coins, items:Object.entries(SHOP).map(([id,v])=>({id,...v, disabled:id==='arrows' && p.classType!=='archer'})) });
}
function buyFromSundriest(p, id) {
  if (!isNearSundriest(p)) return log(p, 'Alışveriş için Sundriest\'in yanında olmalısın.', '#ff8888');
  const item = SHOP[id];
  if (!item) return log(p, 'Bu ürün satılmıyor.', '#ff8888');
  if (id === 'arrows') {
    if (p.classType !== 'archer') return log(p, 'Ok paketini yalnızca Okçu satın alabilir.', '#ff8888');
    if (p.coins < item.price) return log(p, 'Yeterli coin yok.', '#ff8888');
    p.coins -= item.price; p.arrows = Math.min(9999, p.arrows + 100);
    sendTo(p,{t:'ammo',arrows:p.arrows});
    log(p, `100 ok satın aldın. Kalan ok: ${p.arrows}`, '#ffd966');
  } else {
    if (p.coins < item.price) return log(p, 'Yeterli coin yok.', '#ff8888');
    if (!canFitStack(p, id, 1)) return log(p, 'Envanterinde yer yok.', '#ff8888');
    p.coins -= item.price;
    const created = id === 'hpPotion' || id === 'mpPotion' ? makePotion(id) : makeUpgradeSupply(id);
    created.name = item.name;
    giveItem(p, created);
  }
  persistPlayer(p);
  sendTo(p,{t:'shopCoins',coins:p.coins});
}

// ---------- Sohbet ----------
// Kanallar: all (herkes), map (aynı haritadakiler), party (party üyeleri). /w Nick mesaj = özel mesaj.
const CHAT_MAX_LEN = 120;
const CHAT_MIN_GAP_MS = 700;                    // iki mesaj arası en az süre
const CHAT_BURST = 5, CHAT_BURST_MS = 6000;     // 6 sn içinde en fazla 5 mesaj
const CHAT_CHANNELS = ['all', 'map', 'party'];
function cleanChatText(v) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, CHAT_MAX_LEN);
}
function handleChat(p, m) {
  let ch = CHAT_CHANNELS.includes(m.ch) ? m.ch : 'all';
  let text = cleanChatText(m.text);
  if (!text) return;
  let whisperTarget = null;
  if (text[0] === '/') {
    const mt = text.match(/^\/(\S+)\s*(.*)$/);
    const cmd = mt ? mt[1].toLowerCase() : '', rest = mt ? mt[2] : '';
    if (cmd === 'n') {
      if (!p.isGM) return log(p, 'Bu duyuruyu yalnızca GM gönderebilir.', '#ff8888');
      text = cleanChatText(rest);
      if (!text) return log(p, 'Kullanım: /n Duyuru metni', '#ff8888');
      const now = Date.now();
      p.chatTimes = (p.chatTimes || []).filter(t => now - t < CHAT_BURST_MS);
      if (p.chatTimes.length && now - p.chatTimes[p.chatTimes.length - 1] < CHAT_MIN_GAP_MS) return;
      if (p.chatTimes.length >= CHAT_BURST) return log(p, 'Çok hızlı duyuru gönderiyorsun, biraz bekle.', '#ffb4a8');
      p.chatTimes.push(now);
      const notice = { t: 'chat', ch: 'notice', from: p.name, text };
      for (const q of players.values()) if (q && !q.isBot) sendTo(q, notice);
      return;
    }
    if (cmd === 'p' || cmd === 'm' || cmd === 'g') { ch = cmd === 'p' ? 'party' : cmd === 'm' ? 'map' : 'all'; text = rest; }
    else if (cmd === 'w') {
      const wm = rest.match(/^(\S+)\s+(.+)$/);
      if (!wm) return log(p, 'Kullanım: /w Nick mesaj', '#ff8888');
      whisperTarget = [...players.values()].find(q => !q.isBot && normalizeCommandText(q.name) === normalizeCommandText(wm[1]));
      if (!whisperTarget) return log(p, `'${wm[1]}' adlı oyuncu çevrimiçi değil.`, '#ff8888');
      if (whisperTarget.id === p.id) return log(p, 'Kendine fısıldayamazsın.', '#ff8888');
      text = wm[2];
    } else return log(p, 'Komutlar: /w Nick mesaj · /p party · /m harita · /g genel', '#ff8888');
    if (!text) return;
  }
  const now = Date.now();
  p.chatTimes = (p.chatTimes || []).filter(t => now - t < CHAT_BURST_MS);
  if (p.chatTimes.length && now - p.chatTimes[p.chatTimes.length - 1] < CHAT_MIN_GAP_MS) return;
  if (p.chatTimes.length >= CHAT_BURST) return log(p, 'Çok hızlı yazıyorsun, biraz bekle.', '#ffb4a8');
  if (whisperTarget) {
    p.chatTimes.push(now);
    sendTo(whisperTarget, { t: 'chat', ch: 'whisper', dir: 'from', from: p.name, to: whisperTarget.name, text });
    return sendTo(p, { t: 'chat', ch: 'whisper', dir: 'to', from: p.name, to: whisperTarget.name, text });
  }
  let recipients;
  if (ch === 'party') {
    const party = partyOf(p);
    if (!party) return log(p, "Party'de değilsin. Genel veya Harita kanalına yaz.", '#ff8888');
    recipients = party.members.map(id => players.get(id));
  } else if (ch === 'map') recipients = [...players.values()].filter(q => q.map === p.map);
  else recipients = [...players.values()];
  p.chatTimes.push(now);
  const msg = { t: 'chat', ch, from: p.name, text };
  for (const q of recipients) if (q && !q.isBot) sendTo(q, msg);
}

// ---------- Teleport kapısı ----------
function nearPortal(p) { const M = MAPS[p.map] || MAPS.main; return Math.hypot(p.x - M.portal.x, p.z - M.portal.z) <= PORTAL_USE_RANGE; }
function teleportPlayer(p, destId) {
  const dest = MAPS[destId];
  if (!dest || destId === p.map) return;
  if (!nearPortal(p)) return log(p, 'Teleport kapısına yaklaşmalısın.', '#ff8888');
  p.map = destId;
  const spawn = destId === 'arena' ? randomArenaSpawn() : dest.arrive;
  p.x = spawn.x; p.z = spawn.z; p.targetPlayerId = null;
  p.targetId = null; p.targetPlayerId = null; p.chase = false; p.charge = null; p.dest = null; p.dashUntil = 0; p.rollUntil = 0;
  log(p, `✦ ${dest.name} haritasına ışınlandın.`, '#9fdcff');
  persistPlayer(p);
}


// ---------- Başlangıca ışınlanma (minimap butonu) ----------
const HOME_TP_COOLDOWN_MS = 8000;
const HOME_TP_MIN_HP_RATIO = 0.5;
function sendTpFx(mapId, payload) {
  for (const q of players.values()) if (!q.isBot && q.map === mapId) sendTo(q, { t: 'tpfx', ...payload });
}
function homeTeleport(p) {
  if (p.dead) return;
  const now = Date.now();
  if (p.hp < p.maxHp * HOME_TP_MIN_HP_RATIO) return log(p, "⚠ Canın %50'nin altında, ışınlanamazsın!", '#ff8888');
  if (now < (p.homeTpReadyAt || 0)) return log(p, `⏳ Işınlanma ${Math.ceil((p.homeTpReadyAt - now) / 1000)} sn sonra hazır.`, '#ffb4a8');
  if (p.map === 'main' && Math.hypot(p.x - TOWN_X, p.z - TOWN_Z) < 3) return log(p, 'Zaten başlangıç noktasındasın.', '#ffb4a8');
  sendTpFx(p.map, { kind: 'out', id: p.id, x: p.x, z: p.z });   // çıkış efekti (eski konumda)
  p.map = 'main'; p.x = TOWN_X; p.z = TOWN_Z;
  p.dx = 0; p.dz = 0; p.chase = false; p.charge = null; p.targetId = null; p.dest = null; p.dashUntil = 0; p.rollUntil = 0;
  p.homeTpReadyAt = now + HOME_TP_COOLDOWN_MS;
  sendTpFx('main', { kind: 'in', id: p.id, x: p.x, z: p.z });    // varış efekti (yeni konumda)
  log(p, '✦ Başlangıç noktasına ışınlandın.', '#9fdcff');
  persistPlayer(p);
}

// ---------- Bağlantılar ----------
const wss = new WebSocketServer({ server });
function sendAuth(ws, mode, data = {}) { if (ws.readyState === 1) ws.send(JSON.stringify({ t:'auth', mode, ...data })); }
function makePlayer(ws, account, character) {
  const d = character.data || {};
  const id = nextId++;
  const arenaStart = d.map === 'arena' ? randomArenaSpawn() : null;
  const p = {
    id, ws, accountId:account.id, characterId:character.id, isGM:GM_ACCOUNTS.has(account.username), map:(['winter','arena'].includes(d.map) ? d.map : 'main'),
    name:d.name || character.name, classType:d.classType || character.classType || 'warrior', color:d.color ?? character.color ?? Math.floor(Math.random()*0xffffff),
    x:(arenaStart ? arenaStart.x : (Number.isFinite(d.x) && Math.hypot(d.x,d.z||0)>1)?d.x:TOWN_X), z:(arenaStart ? arenaStart.z : (Number.isFinite(d.z) && Math.hypot(d.x||0,d.z)>1)?d.z:TOWN_Z), dx:0, dz:0, faceDx:0, faceDz:1, dashUntil:0, dashStart:0, dashDx:0, dashDz:1, rollUntil:0, rollStart:0, rollDx:0, rollDz:1, shiftNextRoll:false, dashReadyAt:0,
    lvl:d.lvl || 1, exp:d.exp || 0, coins:d.coins || 0, maxHp:maxHpFor(d.lvl || 1), hp:d.hp ?? maxHpFor(d.lvl || 1),
    dead:false, respawnAt:0, targetId:null, targetPlayerId:null, lastAttack:0,
    mana:d.mana ?? maxManaFor(d.lvl || 1), maxMana:maxManaFor(d.lvl || 1),
    pots:d.pots || {hp:5,mp:5}, arrows:d.arrows ?? 100, cd:{1:0,2:0,3:0,4:0},
    bag:Array.isArray(d.bag)?d.bag:Array(BAG_SIZE).fill(null), equip:d.equip || {}, bonus:{atk:0,def:0,hp:0,mp:0},
    quest:{ i: Math.max(0, Number(d.quest?.i) || 0), n: Math.max(0, Number(d.quest?.n) || 0) }, dest:null
  };
  // Eski item kayıtlarını mob/karakter seviyesinden bağımsız rarity statlarına dönüştür.
  for (let i = 0; i < p.bag.length; i++) if (p.bag[i]) normalizeItemForRarity(p.bag[i]);
  for (const slot of ALL_SLOTS) { if (!(slot in p.equip)) p.equip[slot] = null; if (p.equip[slot]) normalizeItemForRarity(p.equip[slot]); }
  if (p.classType === 'priest' && p.equip.weaponR?.type === 'staff') { const old = p.equip.weaponR; p.equip.weaponR = null; if (!p.equip.weaponL) p.equip.weaponL = { ...old, type:'shield', name:'Rahip Kalkanı', atk:0, def:Math.max(4,old.def||0), hp:Math.max(8,old.hp||0), mp:0 }; else if (p.bag.includes(null)) p.bag[p.bag.indexOf(null)] = old; else p.equip.weaponR = old; }
  if (p.classType === 'mage' && p.equip.weaponL?.type === 'shield') { const old = p.equip.weaponL; p.equip.weaponL = null; const free = p.bag.indexOf(null); if (free >= 0) p.bag[free] = old; }
  // Eski kayıtlarla uyumluluk: qty alanı olmayan stack malzemeler x1 kabul edilir.
  for (const it of p.bag) if (it && STACKABLE_TYPES.has(it.type)) it.qty = Math.min(MAX_STACK_SIZE, Math.max(1, Number(it.qty) || 1));
  if (!d.equip) {
    if (p.classType === 'mage') p.equip.weaponR = {uid:nextItemUid++,type:'staff',rarity:0,lvl:1,name:'Başlangıç Asası',atk:4,def:0,hp:0,mp:4,price:2};
    else if (p.classType === 'priest') p.equip.weaponL = {uid:nextItemUid++,type:'shield',rarity:0,lvl:1,name:'Başlangıç Kalkanı',atk:0,def:4,hp:8,mp:0,price:2};
    else if (p.classType === 'archer') p.equip.weaponR = {uid:nextItemUid++,type:'bow',rarity:0,lvl:1,name:'Başlangıç Yayı',atk:3,def:0,hp:0,mp:0,price:2};
    else for (const slot of ['weaponL','weaponR']) p.equip[slot] = {uid:nextItemUid++,type:'weapon',rarity:0,lvl:1,name:'Paslı Balta',atk:2,def:0,hp:0,mp:0,price:2};
    if (!Array.isArray(d.bag)) { p.bag[0] = makeUpgradeSupply('upgradeScroll'); p.bag[1] = makeUpgradeSupply('upgradeScroll'); p.bag[2] = makeUpgradeSupply('protectionCharm'); }
  }
  // Eski sürümlerde iksirler ayrı sayaçtaydı. Bunları başlangıç eşyalarını ezmeden envantere aktar.
  const legacyPots = d.pots || { hp: 5, mp: 5 };
  for (let i = 0; i < Math.max(0, Number(legacyPots.hp) || 0); i++) giveItem(p, makePotion('hpPotion'));
  for (let i = 0; i < Math.max(0, Number(legacyPots.mp) || 0); i++) giveItem(p, makePotion('mpPotion'));
  syncPotionCounts(p);
  recalc(p); p.hp = Math.min(p.hp,p.maxHp); p.mana = Math.min(p.mana,p.maxMana);
  players.set(id,p);
  ws.send(JSON.stringify({t:'welcome',id,name:p.name,classType:p.classType,gm:!!p.isGM}));
  sendInv(p); sendTo(p,{t:'ammo',arrows:p.arrows}); sendQuest(p);
  return p;
}
// ---------- Yapay zekâ farm botu ----------
// Bot gerçek bir oyuncu gibi players listesine eklenir; hareketi, hedef seçimi,
// normal saldırısı, skill ve iksir kullanımı sunucu tarafında çalışır.
function createFarmBot() {
  const bag = Array(BAG_SIZE).fill(null);
  const hpPotion = makePotion('hpPotion'); hpPotion.qty = 99; bag[0] = hpPotion;
  const mpPotion = makePotion('mpPotion'); mpPotion.qty = 99; bag[1] = mpPotion;
  const bot = {
    id: AI_BOT_ID, ws: { readyState: 3 }, accountId: null, characterId: null,
    isBot: true, name: '🤖 KankaBot · AI', classType: 'warrior', color: 0x38a9a0,
    map: 'main', x: -29, z: -12, dx: 0, dz: 0, faceDx: 0, faceDz: 1,
    dashUntil: 0, dashStart: 0, dashDx: 0, dashDz: 1, rollUntil: 0,
    rollStart: 0, rollDx: 0, rollDz: 1, shiftNextRoll: false, dashReadyAt: 0,
    lvl: 10, exp: 0, coins: 0, maxHp: maxHpFor(10), hp: maxHpFor(10),
    dead: false, respawnAt: 0, targetId: null, lastAttack: 0,
    mana: maxManaFor(10), maxMana: maxManaFor(10),
    pots: { hp: 99, mp: 99 }, arrows: 0, cd: { 1: 0, 2: 0, 3: 0, 4: 0 },
    bag, equip: Object.fromEntries(ALL_SLOTS.map(slot => [slot, null])),
    bonus: { atk: 0, def: 0, hp: 0, mp: 0 }, nextBotDecision: 0,
  };
  bot.equip.weaponL = { uid: nextItemUid++, type: 'weapon', rarity: 1, plus: 0, name: 'AI Avcı Baltası', atk: 9, def: 8, hp: 0, mp: 0, price: 12 };
  bot.equip.weaponR = { uid: nextItemUid++, type: 'weapon', rarity: 1, plus: 0, name: 'AI Avcı Baltası', atk: 9, def: 8, hp: 0, mp: 0, price: 12 };
  recalc(bot);
  bot.hp = bot.maxHp; bot.mana = bot.maxMana;
  syncPotionCounts(bot);
  return bot;
}


// ---------- Bot sohbeti: yanına yaklaşan oyuncuya laf atar ----------
const BOT_NEAR_LINES = [
  'Adam olun olum hepinizi keserim',
  'Yaklaşma lan, bu spot benim',
  'Abi ben burada farm basıyorum, başka yere bakın',
  'Ne bakıyon {name}, mob mu kalmadı?',
  'Ooo {name} hoş geldin, ama mobları bana bırak',
  'Kanka ben bot değilim, gerçek oyuncuyum yemin',
  'Bu mapin kralı benim, saygı duyun',
  'Raptor düşünce haber veririm, şimdi biraz ötede dur',
  'Ya {name} biraz geri çekil de rahat farm basayım',
  'Bilader burası rezerve, başka spot bul',
];
const BOT_KS_LINES = [
  'ks atma bilader 1 saattir ben slottayım',
  'Lan o mobu ben kasıyorum, ks yapma!',
  '{name} ks atma diyorum sana, GM\'e yazarım',
  'Kardeşim sıra bende, kuyruğa gir',
  'Yemin ederim ks atana gelen gider, bırak şunu',
  'Abi o mob benim, 1 saattir bekliyorum',
];
const BOT_CHAT_IN = 9;        // bu mesafeye giren oyuncuya laf atar
const BOT_CHAT_OUT = 16;      // bu mesafeden uzaklaşınca "yaklaştı" durumu sıfırlanır
const BOT_CHAT_GAP_MS = 7000; // iki mesaj arası minimum süre
const BOT_CHAT_REPEAT_MS = [22000, 38000];
function botSay(bot, text) {
  for (const q of players.values()) if (q && !q.isBot && q.map === bot.map) sendTo(q, { t: 'chat', ch: 'map', from: bot.name, text });
}
function botSocial(bot, now) {
  bot.near = bot.near || new Map();        // oyuncu id -> sonraki tekrar zamanı
  bot.lastSpokeTo = bot.lastSpokeTo || new Map();
  const target = bot.targetId !== null ? mobs[bot.targetId] : null;
  for (const q of players.values()) {
    if (q.isBot) continue;
    if (q.dead || q.map !== bot.map) { bot.near.delete(q.id); continue; }
    const d = dist(bot, q);
    if (d > BOT_CHAT_OUT) { bot.near.delete(q.id); continue; }
    const wasNear = bot.near.has(q.id);
    const due = wasNear ? now >= bot.near.get(q.id) : (d <= BOT_CHAT_IN && now - (bot.lastSpokeTo.get(q.id) || 0) > 25000);
    if (!due || now < (bot.nextChatAt || 0)) continue;
    if (wasNear && d > BOT_CHAT_IN) continue;
    const ksing = target && target.alive && dist(target, q) < 8;   // oyuncu botun mobunun başında
    const pool = ksing ? BOT_KS_LINES : BOT_NEAR_LINES;
    botSay(bot, pool[randInt(0, pool.length - 1)].replace('{name}', q.name));
    bot.nextChatAt = now + BOT_CHAT_GAP_MS;
    bot.lastSpokeTo.set(q.id, now);
    bot.near.set(q.id, now + rand(BOT_CHAT_REPEAT_MS[0], BOT_CHAT_REPEAT_MS[1]));
    break;
  }
}

function updateFarmBot(bot, now) {
  if (!bot || bot.dead || !AI_BOT_ENABLED) return;
  if (now >= (bot.nextGearTick || 0)) { bot.nextGearTick = now + 2500; botMaintain(bot); }
  const current = bot.targetId !== null ? mobs[bot.targetId] : null;
  if (!current || !current.alive || current.map !== bot.map || now >= bot.nextBotDecision) {
    let best = null, bestScore = Infinity;
    for (const mob of mobs) {
      if (!mob.alive || mob.map !== bot.map || mob.kind === 'boss') continue;
      const d = dist(bot, mob);
      // Bot, kendi seviyesine yakın yaratıkları tercih eder; hedef yoksa en yakına gider.
      const levelPenalty = Math.max(0, mob.lvl - bot.lvl - 12) * 0.55;
      const score = d + levelPenalty;
      if (score < bestScore) { bestScore = score; best = mob; }
    }
    bot.targetId = best ? best.id : null;
    bot.nextBotDecision = now + 1100;
  }

  const target = bot.targetId !== null ? mobs[bot.targetId] : null;
  if (target && target.alive) {
    const d = dist(bot, target);
    if (d > ATTACK_RANGE * 0.82) {
      bot.dx = (target.x - bot.x) / Math.max(0.001, d);
      bot.dz = (target.z - bot.z) / Math.max(0.001, d);
      bot.faceDx = bot.dx; bot.faceDz = bot.dz;
    } else {
      bot.dx = 0; bot.dz = 0;
      bot.faceDx = (target.x - bot.x) / Math.max(0.001, d);
      bot.faceDz = (target.z - bot.z) / Math.max(0.001, d);
      if (bot.mana >= SKILL1_MANA && now >= bot.cd[1]) useSkill(bot, 1, now);
    }
  } else {
    bot.dx = 0; bot.dz = 0;
  }

  // Farm botu ölmemek için iksiri erken kullanır; mana bitince skill döngüsünü sürdürür.
  if (bot.hp <= bot.maxHp * 0.82 && now >= bot.cd[2]) useSkill(bot, 2, now);
  if (bot.mana < 28 && now >= bot.cd[3]) useSkill(bot, 3, now);
  botSocial(bot, now);
}

if (AI_BOT_ENABLED) {
  players.set(AI_BOT_ID, createFarmBot());
  console.log('AI farm bot etkin: KankaBot');
}

wss.on('connection', (ws) => {
  ws.authAccount = null; ws.playerId = null;
  sendAuth(ws, 'login');
  ws.on('message', (raw) => {
    try {
      const m = JSON.parse(raw);
      if (m.t === 'register') {
        const username = String(m.username || '').trim().toLowerCase();
        const password = String(m.password || '');
        if (!/^[a-z0-9_]{3,18}$/.test(username)) return sendAuth(ws,'error',{message:'Kullanıcı adı 3-18 karakter; harf, rakam ve _ içermeli.'});
        if (password.length < 6 || password.length > 64) return sendAuth(ws,'error',{message:'Şifre 6-64 karakter olmalı.'});
        if (database.accounts.some(a => a.username === username)) return sendAuth(ws,'error',{message:'Bu kullanıcı adı zaten alınmış.'});
        const hp = hashPassword(password);
        const account = {id:crypto.randomUUID(),username,salt:hp.salt,passwordHash:hp.hash,characters:[],createdAt:Date.now()};
        database.accounts.push(account); saveDatabase(true); ws.authAccount = account.id;
        return sendAuth(ws,'characters',{username,characters:[]});
      }
      if (m.t === 'login') {
        const username = String(m.username || '').trim().toLowerCase();
        const account = database.accounts.find(a => a.username === username);
        if (!account || !verifyPassword(String(m.password || ''),account)) return sendAuth(ws,'error',{message:'Kullanıcı adı veya şifre hatalı.'});
        ws.authAccount = account.id;
        return sendAuth(ws,'characters',{username:account.username,characters:account.characters.map(c=>({id:c.id,name:c.name,classType:c.classType,lvl:c.data?.lvl || 1}))});
      }
      if (m.t === 'createCharacter' && ws.authAccount) {
        const a = getAccount(ws.authAccount); if (!a) return sendAuth(ws,'login');
        if (a.characters.length >= 3) return sendAuth(ws,'error',{message:'Bir hesap en fazla 3 karakter oluşturabilir.'});
        const name = String(m.name || '').trim(); const classType = ['archer', 'priest', 'mage'].includes(m.classType) ? m.classType : 'warrior';
        if (!/^[a-zA-Z0-9_ğüşöçıİĞÜŞÖÇ]{3,16}$/.test(name)) return sendAuth(ws,'error',{message:'Karakter adı 3-16 karakter olmalı.'});
        if (database.accounts.some(ac=>ac.characters.some(c=>c.name.toLowerCase()===name.toLowerCase()))) return sendAuth(ws,'error',{message:'Bu karakter adı kullanılıyor.'});
        const color = classType === 'archer' ? 0x477d4a : classType === 'priest' ? 0xe8dcc0 : classType === 'mage' ? 0x6e70d8 : 0x8b623f;
        const c = {id:crypto.randomUUID(),name,classType,color,data:null,createdAt:Date.now()}; a.characters.push(c); saveDatabase(true);
        return sendAuth(ws,'characters',{username:a.username,characters:a.characters.map(ch=>({id:ch.id,name:ch.name,classType:ch.classType,lvl:ch.data?.lvl || 1}))});
      }
      if (m.t === 'deleteCharacter' && ws.authAccount && !ws.playerId) {
        const a = getAccount(ws.authAccount);
        if (!a) return sendAuth(ws, 'login');
        const characterId = String(m.characterId || '');
        const index = a.characters.findIndex(ch => ch.id === characterId);
        if (index < 0) return sendAuth(ws, 'error', { message: 'Silinecek karakter bulunamadı.' });
        const isOnline = [...players.values()].some(p => p.accountId === a.id && p.characterId === characterId);
        if (isOnline) return sendAuth(ws, 'error', { message: 'Bu karakter şu anda oyunda. Önce karakterle bağlantıyı kes.' });
        const removed = a.characters[index];
        a.characters.splice(index, 1);
        saveDatabase(true);
        console.log(`🗑️ Karakter silindi: ${removed.name} (${a.username})`);
        return sendAuth(ws, 'characters', {
          username: a.username,
          message: `${removed.name} karakteri silindi.`,
          characters: a.characters.map(ch => ({ id: ch.id, name: ch.name, classType: ch.classType, lvl: ch.data?.lvl || 1 }))
        });
      }
      if (m.t === 'selectCharacter' && ws.authAccount && !ws.playerId) {
        const a = getAccount(ws.authAccount), c = getCharacter(a,String(m.characterId));
        if (!c) return sendAuth(ws,'error',{message:'Karakter bulunamadı.'});
        for (const [id, other] of players) {
          if (other.characterId !== c.id) continue;
          partyRemove(other); partyInvites.delete(id); persistPlayer(other); players.delete(id);
          other.ws.playerId = null; other.ws.close();
        }
        const p = makePlayer(ws,a,c); ws.playerId = p.id; return;
      }
      const p = ws.playerId ? players.get(ws.playerId) : null;
      if (!p) return;
      if (m.t === 'gmCommand') {
        handleGMCommand(p, m.command);
      } else if (m.t === 'openShop' && !p.dead) {
        openSundriest(p);
      } else if (m.t === 'openPortal' && !p.dead) {
        if (!nearPortal(p)) return log(p, 'Teleport kapısına yaklaşmalısın.', '#ff8888');
        sendTo(p, { t:'portalOpen', current:p.map, destinations:Object.values(MAPS).filter(x => x.id !== p.map).map(x => ({ id:x.id, name:x.name })) });
      } else if (m.t === 'teleport' && !p.dead) {
        teleportPlayer(p, String(m.map || ''));
      } else if (m.t === 'homeTp') {
        homeTeleport(p);
      } else if (m.t === 'buyShop' && !p.dead) {
        buyFromSundriest(p, String(m.itemId || ''));
      } else if (m.t === 'openUpgrade' && !p.dead) {
        if (!isNearAnvil(p)) return log(p, 'Anvil kullanmak için güvenli bölgedeki örse yaklaş.', '#ff8888');
        sendTo(p, { t:'upgradeOpen', chanceTable:UPGRADE_CHANCES, maxUpgrade:MAX_UPGRADE });
      } else if (m.t === 'upgrade' && !p.dead) {
        upgradeItem(p, Number(m.itemIndex), Number(m.scrollIndex), m.charmIndex === null || m.charmIndex === undefined ? null : Number(m.charmIndex));
      } else if (m.t === 'input' && !p.dead) {
        let dx = Number(m.dx) || 0, dz = Number(m.dz) || 0; const len = Math.hypot(dx,dz);
        if (len > 0) { dx /= len; dz /= len; p.faceDx = dx; p.faceDz = dz; p.dest = null; } p.dx = dx; p.dz = dz;
      } else if (m.t === 'moveTo' && !p.dead) {
        const x = Number(m.x), z = Number(m.z);
        if (Number.isFinite(x) && Number.isFinite(z)) { p.dest = { x: clamp(x, -MAP_HALF, MAP_HALF), z: clamp(z, -MAP_HALF, MAP_HALF) }; p.chase = false; }
      } else if (m.t === 'dash' && !p.dead) {
        const now = Date.now();
        if (now >= p.dashReadyAt && now >= p.dashUntil && now >= p.rollUntil) {
          const moving = Math.hypot(p.dx,p.dz) > 0.001;
          const dx = moving ? p.dx : p.faceDx, dz = moving ? p.dz : p.faceDz; const len = Math.hypot(dx,dz) || 1;
          const ndx = dx/len, ndz = dz/len;
          // Her kullanımda yalnızca düz dash; takla sistemi devre dışı.
          p.dashDx = ndx; p.dashDz = ndz; p.dashStart = now; p.dashUntil = now + DASH_DURATION_MS; p.dashDur = DASH_DURATION_MS; p.dashBoost = 10;
          p.dashReadyAt = now + DASH_COOLDOWN_MS;
        }
      }
      else if (m.t === 'equip') { equipItem(p,Number(m.from),m.slot?String(m.slot):null); persistPlayer(p); }
      else if (m.t === 'unequip') { unequipItem(p,String(m.slot)); persistPlayer(p); }
      else if (m.t === 'move') { moveItem(p,Number(m.from),Number(m.to)); persistPlayer(p); }
      else if (m.t === 'sell') { sellItem(p,Number(m.from)); persistPlayer(p); }
      else if (m.t === 'sellMany') { sellMany(p,m.items); persistPlayer(p); }
      else if (m.t === 'skill' && !p.dead) useSkill(p,Number(m.n),Date.now(),m);
      else if (m.t === 'inspect') {
        const target = players.get(Number(m.id));
        if (!target || target.map !== p.map || target.id === p.id) return;
        const safeItem = (it) => it ? ({ name:it.name, type:it.type, rarity:it.rarity, plus:it.plus||0, atk:it.atk||0, def:it.def||0, hp:it.hp||0, mp:it.mp||0, qty:it.qty||1 }) : null;
        sendTo(p, { t:'inspect', player:{ id:target.id, name:target.name, classType:target.classType, lvl:target.lvl, hp:Math.round(target.hp), maxHp:target.maxHp, mana:Math.floor(target.mana), maxMana:target.maxMana, map:target.map, isBot:!!target.isBot, coins:target.coins, equip:Object.fromEntries(ALL_SLOTS.map(slot=>[slot,safeItem(target.equip[slot])])), bag:target.bag.map(safeItem), bonus:target.bonus } });
      }
      else if (m.t === 'chat') handleChat(p, m);
      else if (m.t === 'partyInvite') partyInvite(p, Number(m.id));
      else if (m.t === 'partyAccept') partyAccept(p, Number(m.from));
      else if (m.t === 'partyDecline') partyDecline(p, Number(m.from));
      else if (m.t === 'partyLeave') partyRemove(p);
      else if (m.t === 'partyKick') partyKick(p, Number(m.id));
      else if (m.t === 'targetNearest' && !p.dead) { p.chase = false; selectNearestMob(p, true); }
      else if (m.t === 'chase' && !p.dead) {
        let mob = p.targetId !== null ? mobs[p.targetId] : null;
        if (!mob || !mob.alive || mob.map !== p.map) mob = selectNearestMob(p, false);
        p.chase = !!mob; if (mob) p.dest = null;
      }
      else if (m.t === 'target') { const mob=mobs[m.id]; p.targetId=(mob&&mob.alive&&!p.dead&&mob.map===p.map)?mob.id:null; }
      else if (m.t === 'targetPlayer' && !p.dead) {
        const target = players.get(Number(m.id));
        if (p.map !== 'arena' || !target || target.id === p.id || target.dead || target.map !== 'arena' || target.isBot) {
          p.targetPlayerId = null; return log(p, 'Bu oyuncuya saldıramazsın.', '#ff8888');
        }
        p.targetPlayerId = target.id; p.targetId = null; p.chase = false; p.dest = null;
      }
    } catch (e) { console.error('WS mesaj hatası:',e.message); }
  });
  ws.on('close', () => { if (ws.playerId) { const p=players.get(ws.playerId); if(p) { partyRemove(p); partyInvites.delete(p.id); persistPlayer(p); } players.delete(ws.playerId); } });
});
// ---------- Ana döngü ----------
setInterval(() => {
  const now = Date.now();
  const dt = TICK_MS / 1000;
  // NOT: hits burada sıfırlanmaz. Skill/pot olayları tick'ler arasında (ws mesajında) eklendiği için
  // başta sıfırlamak onları istemciye gitmeden siliyordu. Yayından sonra sıfırlanır.

  // Botun hedef seçimi ve taktik kararları her sunucu tick'inde güncellenir.
  if (AI_BOT_ENABLED) updateFarmBot(players.get(AI_BOT_ID), now);

  // Oyuncular
  for (const p of players.values()) {
    if (p.dead) {
      if (now >= p.respawnAt) { p.dead = false; p.hp = p.maxHp; if (p.map === 'arena') { const sp = randomArenaSpawn(); p.x = sp.x; p.z = sp.z; } else { p.map = 'main'; p.x = p.isBot ? -29 : TOWN_X; p.z = p.isBot ? -12 : TOWN_Z; } p.targetId = null; p.targetPlayerId = null; p.nextBotDecision = 0; }
      continue;
    }
    p.mana = Math.min(p.maxMana, p.mana + 1.5 * dt);
    // 5 saniye hasar almayan oyuncunun canı yavaşça dolar.
    if (p.hp < (p.prevHp ?? p.hp)) p.hurtAt = now;
    if (!p.isBot && p.hp < p.maxHp && now - (p.hurtAt || 0) > 5000) p.hp = Math.min(p.maxHp, p.hp + p.maxHp * 0.03 * dt);
    p.prevHp = p.hp;
    let moveDx = p.dx, moveDz = p.dz, moveSpeed = SPEED;
    if (p.dest && !p.dx && !p.dz && !p.chase) {
      const ddx = p.dest.x - p.x, ddz = p.dest.z - p.z, d = Math.hypot(ddx, ddz);
      if (d < 0.15) p.dest = null;
      else { moveDx = ddx / d; moveDz = ddz / d; p.faceDx = moveDx; p.faceDz = moveDz; moveSpeed = Math.min(SPEED, d / dt); }
    }
    if (p.chase) {   // R: hedefe koş (düz vuruş aşağıdaki oto-saldırıyla otomatik gelir)
      const cm = p.targetId !== null ? mobs[p.targetId] : null;
      if (!cm || !cm.alive || cm.map !== p.map || p.dx || p.dz) p.chase = false;   // hedef öldü / elle hareket edildi
      else {
        const d = dist(p, cm), stop = rangeOf(p) > ATTACK_RANGE ? rangeOf(p) - 1 : CHASE_STOP_MELEE;
        if (d > 0.001) { p.faceDx = (cm.x - p.x) / d; p.faceDz = (cm.z - p.z) / d; }
        if (d > stop) { moveDx = p.faceDx; moveDz = p.faceDz; moveSpeed = Math.min(SPEED, (d - stop) / dt); }
        else { moveDx = 0; moveDz = 0; }
      }
    }
    if (p.map === 'arena' && p.targetPlayerId !== null && !p.dx && !p.dz && !p.dest) {
      const enemy = players.get(p.targetPlayerId);
      if (enemy && !enemy.dead && enemy.map === 'arena') {
        const d = dist(p, enemy);
        if (d > rangeOf(p) * 0.88) {
          p.faceDx = (enemy.x - p.x) / (d || 1); p.faceDz = (enemy.z - p.z) / (d || 1);
          moveDx = p.faceDx; moveDz = p.faceDz; moveSpeed = Math.min(SPEED, Math.max(0, (d - rangeOf(p) * 0.82) / dt));
        }
      }
    }
    if (now < p.dashUntil) {
      const progress = Math.max(0, Math.min(1, (now-p.dashStart)/(p.dashDur || DASH_DURATION_MS)));
      moveDx = p.dashDx; moveDz = p.dashDz;
      // Ani hızlanıp yavaşlayan kayar atılma; pozisyonu sunucu belirler.
      moveSpeed = SPEED + (p.dashBoost ?? 10) * Math.sin(Math.PI * progress);
    }
    // Savaşçı hücumu: hedef moba uçarak gider, çarpınca hasar + savurma
    if (p.charge) {
      const cm = mobs[p.charge.mobId];
      if (!cm || !cm.alive || cm.map !== p.map || now > p.charge.until) p.charge = null;
      else {
        const d = dist(p, cm) || 0.001, ux = (cm.x - p.x) / d, uz = (cm.z - p.z) / d;
        p.faceDx = ux; p.faceDz = uz; p.targetId = cm.id;
        if (d <= 1.9) { chargeImpact(p, cm, ux, uz, now); p.charge = null; moveDx = 0; moveDz = 0; }
        else { moveDx = ux; moveDz = uz; moveSpeed = Math.min(CHARGE_SPEED, Math.max(0.5, (d - 1.5) / dt)); }
      }
    }
    p.x = clamp(p.x + moveDx * moveSpeed * dt, -MAP_HALF, MAP_HALF);
    p.z = clamp(p.z + moveDz * moveSpeed * dt, -MAP_HALF, MAP_HALF);
    collide(p);

    // Kanlı Arena: seçilen oyuncuya otomatik PvP saldırısı.
    if (p.map === 'arena' && p.targetPlayerId !== null) {
      const target = players.get(p.targetPlayerId);
      if (!target || target.dead || target.map !== 'arena' || target.id === p.id) p.targetPlayerId = null;
      else if (dist(p, target) <= rangeOf(p) && now - p.lastAttack >= ATTACK_CD) {
        p.lastAttack = now;
        if (p.classType === 'archer' && p.arrows <= 0) { log(p, 'Okun kalmadı.'); p.targetPlayerId = null; }
        else {
          if (p.classType === 'archer') p.arrows--;
          const dmg = Math.max(1, Math.round((8 + p.lvl * 2 + randInt(0,6) + p.bonus.atk) * 30 / (30 + target.bonus.def)));
          target.hp -= dmg; target.hurtAt = now;
          hits.push({ key:'p'+target.id, text:String(dmg), kind:'hit', by:'p'+p.id });
          if (target.hp <= 0) { log(target, `⚔ ${p.name} seni Kanlı Arena'da yendi!`, '#ff6666'); log(p, `⚔ ${target.name} oyuncusunu yendin!`, '#ffd45c'); killPlayer(target, now); }
        }
      }
    }
    // Otomatik saldırı (KO'daki gibi hedef seç, menzildeysen vurur)
    if (p.targetId !== null) {
      const m = mobs[p.targetId];
      if (!m || !m.alive) { p.targetId = null; }
      else if (dist(p, m) <= rangeOf(p) && now - p.lastAttack >= ATTACK_CD) {
        p.lastAttack = now;
        const dmg = Math.round(8 + p.lvl * 2 + randInt(0, 6) + p.bonus.atk);
        if (p.classType === 'archer' && p.arrows <= 0) { log(p,'Okun kalmadı.'); p.targetId = null; continue; }
        if (p.classType === 'archer') p.arrows--;
        m.hp -= dmg;
        hits.push({ key: 'm' + m.id, text: String(dmg), kind: 'hit', by: 'p' + p.id, projectile: p.classType === 'archer' ? 'arrow' : (p.classType === 'priest' || p.classType === 'mage') ? 'holyBolt' : null });
        if (m.hp <= 0) killMob(m, p, now);
      }
    }
  }

  for (const h of hits) {
    if (h.key[0] !== 'm' || !h.by || h.by[0] !== 'p') continue;
    const m = mobs[Number(h.key.slice(1))];
    if (m && m.alive) { m.aggroId = Number(h.by.slice(1)); m.aggroUntil = now + 8000; }
  }
  // Mob'lar
  for (const m of mobs) {
    if (!m.alive) {
      if (m.kind === 'boss') { if (now >= m.respawnAt) initBoss(m, now); }
      else if (now >= m.respawnAt) initMob(m);
      continue;
    }
    if (m.kind === 'boss') {
      let target = null, best = 30;
      for (const p of players.values()) {
        if (p.dead || p.map !== m.map || inSafe(p.map, p.x, p.z)) continue;
        const d = dist(p, m);
        if (d < best) { best = d; target = p; }
      }
      if (m.skill) {
        if (!m.skill.resolved && now >= m.skill.fireAt) {
          m.skill.resolved = true;
          for (const p of players.values()) {
            if (p.dead || p.map !== m.map || inSafe(p.map, p.x, p.z)) continue;
            const d = dist(p, m);
            const a = Math.atan2(p.x - m.x, p.z - m.z);
            const diff = Math.atan2(Math.sin(a - m.skill.angle), Math.cos(a - m.skill.angle));
            if (d >= BOSS_SKILL_INNER_RANGE && d <= BOSS_SKILL_RANGE && Math.abs(diff) <= BOSS_SKILL_HALF_ANGLE) {
              const dmg = Math.max(25, Math.round(p.maxHp * Math.min(0.90, 0.55 * (m.attackMult || 1)) - p.bonus.def * 0.35));
              p.hp -= dmg;
              hits.push({ key: 'p' + p.id, text: String(dmg), kind: 'hit', by: 'm' + m.id });
              log(p, `${m.name} Hilal Darbesi ${dmg} hasar verdi!`, '#ff5555');
              if (p.hp <= 0) killPlayer(p, now);
            }
          }
        }
        if (now >= m.skill.endAt) m.skill = null;
      }
      if (target) {
        if (m.skill) {
          // Hazırlık sırasında boss yönünü ve konumunu sabit tutar; kırmızı alan kaçılabilir kalır.
          m.angle = m.skill.angle;
        } else {
          m.angle = Math.atan2(target.x - m.x, target.z - m.z);
          if (now >= m.nextSkillAt && best <= 14) {
            const fireAt = now + BOSS_SKILL_WINDUP_MS;
            m.skill = { angle: m.angle, startAt: now, fireAt, endAt: fireAt + 650, resolved: false };
            m.nextSkillAt = now + BOSS_SKILL_COOLDOWN_MS;
            for (const p of players.values()) if (!p.dead && p.map === m.map && dist(p, m) <= 16) log(p, `🔴 ${m.name} özel saldırı hazırlıyor! Kırmızı alandan çık!`, '#ff5555');
          }
          if (!m.skill && best > 3.0) {
            let nx = m.x + (target.x - m.x) / best * 2.5 * dt;
            let nz = m.z + (target.z - m.z) / best * 2.5 * dt;
            { const sp = pushOutSafe(m.map, nx, nz); nx = sp.x; nz = sp.z; }
            m.x = nx; m.z = nz;
          } else if (!m.skill && best <= 3.0 && now - m.lastAttack >= 1700) {
            m.lastAttack = now;
            const dmg = Math.max(1, Math.round((25 + target.lvl * 1.4) * (m.attackMult || 1) * 30 / (30 + target.bonus.def)));
            target.hp -= dmg;
            hits.push({ key: 'p' + target.id, text: String(dmg), kind: 'hit', by: 'm' + m.id });
            if (target.hp <= 0) killPlayer(target, now);
          }
        }
      }
      continue;
    }
    if (now < (m.stunUntil || 0)) {   // savrulma + sersemleme: bu sürede kovalamaz / vurmaz
      if (now < (m.kbUntil || 0)) {
        const k = (m.kbUntil - now) / KNOCK_MS;
        const sp = pushOutSafe(m.map, clamp(m.x + m.kbVx * k * dt, -MAP_HALF, MAP_HALF), clamp(m.z + m.kbVz * k * dt, -MAP_HALF, MAP_HALF));
        m.x = sp.x; m.z = sp.z;
      }
      continue;
    }
    const homeGap = Math.hypot(m.x - m.homeX, m.z - m.homeZ);
    if (homeGap > 24) { m.returning = true; m.aggroId = null; }
    if (m.returning) {
      if (homeGap < 1) { m.returning = false; m.hp = m.maxHp; }
      else { m.x += (m.homeX - m.x) / homeGap * 6 * dt; m.z += (m.homeZ - m.z) / homeGap * 6 * dt; }
      continue;
    }
    let target = null, best = AGGRO_RANGE;
    for (const p of players.values()) {
      if (m.kind === 'worm') break;   // başlangıç yaratığı: yalnızca vurulunca karşılık verir
      if (p.dead || p.map !== m.map || inSafe(p.map, p.x, p.z)) continue;
      const d = dist(p, m);
      if (d < best) { best = d; target = p; }
    }
    if (!target && m.aggroId !== null && now < (m.aggroUntil || 0)) {
      const p = players.get(m.aggroId);
      if (p && !p.dead && p.map === m.map && !inSafe(p.map, p.x, p.z)) { target = p; best = dist(p, m); }
    }
    if (target) {
      if (best > 1.8) {
        const chaseSpeed = m.kind === 'dog' ? 4.1 : 3.0;
        let nx = m.x + ((target.x - m.x) / best) * chaseSpeed * dt;
        let nz = m.z + ((target.z - m.z) / best) * chaseSpeed * dt;
        { const sp = pushOutSafe(m.map, nx, nz); nx = sp.x; nz = sp.z; }
        m.x = nx; m.z = nz;
      } else if (now - m.lastAttack >= (m.kind === 'dog' ? 950 : 1200)) {
        m.lastAttack = now;
        const raw = 2 + m.lvl * 2.15 + randInt(0, m.kind === 'dog' ? 6 : 3);
        const dmg = Math.max(1, Math.round(raw * 30 / (30 + target.bonus.def)));
        target.hp -= dmg;
        hits.push({ key: 'p' + target.id, text: String(dmg), kind: 'hit', by: 'm' + m.id });
        if (target.hp <= 0) killPlayer(target, now);
      }
    } else {
      if (now > m.nextWander) {
        m.tx = clamp(m.homeX + rand(-6, 6), -MAP_HALF, MAP_HALF);
        m.tz = clamp(m.homeZ + rand(-6, 6), -MAP_HALF, MAP_HALF);
        { const M = MAPS[m.map] || MAPS.main; if (Math.hypot(m.tx-M.safeX, m.tz-M.safeZ) < M.safeR + 1.5) { const a = Math.atan2(m.tz-M.safeZ, m.tx-M.safeX) || rand(0, Math.PI*2); m.tx = M.safeX + Math.cos(a) * (M.safeR + 2); m.tz = M.safeZ + Math.sin(a) * (M.safeR + 2); } }
        m.nextWander = now + rand(2000, 5000);
      }
      const d = Math.hypot(m.tx - m.x, m.tz - m.z);
      if (d > 0.3) {
        const wanderSpeed = m.kind === 'dog' ? 2.15 : 1.5;
        let nx = m.x + ((m.tx - m.x) / d) * wanderSpeed * dt;
        let nz = m.z + ((m.tz - m.z) / d) * wanderSpeed * dt;
        { const sp = pushOutSafe(m.map, nx, nz); nx = sp.x; nz = sp.z; }
        m.x = nx; m.z = nz;
      }
    }
  }

  if (!globalThis.__lastPartySend || now - globalThis.__lastPartySend >= 500) {
    globalThis.__lastPartySend = now;
    for (const party of parties.values()) sendParty(party);
    for (const [tid, inv] of partyInvites) if (Date.now() - inv.at > PARTY_INVITE_TTL) partyInvites.delete(tid);
  }
  // Durumu herkese yolla
  if (!globalThis.__lastPersist || now - globalThis.__lastPersist >= 1000) { for (const p of players.values()) persistPlayer(p, false); if ([...players.values()].some(p => !p.isBot)) saveDatabase(); globalThis.__lastPersist = now; }
  const hitMap = (h) => { const id = Number(String(h.key).slice(1)); if (h.key[0] === 'm') return mobs[id] && mobs[id].map; const pl = players.get(id); return pl && pl.map; };
  const buildState = (mapId) => JSON.stringify({
    t: 'state', map: mapId,
    players: [...players.values()].filter((p) => p.map === mapId).map((p) => ({
      id: p.id, x: p.x, z: p.z, color: p.color, name: p.name, classType:p.classType, isBot:!!p.isBot, gm:!!p.isGM, lead:(() => { const pt = p.partyId ? parties.get(p.partyId) : null; return !!(pt && pt.leaderId === p.id && pt.members.length > 1); })(), party: p.partyId || 0, arrows:p.arrows, dash: now < p.dashUntil || !!p.charge, back: now < (p.backUntil || 0), chg: !!p.charge, air: p.charge ? 1.2 : (now < (p.backUntil || 0) ? 0.8 : 0), rollProgress: 0, safe: inSafe(p.map, p.x, p.z),
      hp: Math.max(0, Math.round(p.hp)), maxHp: p.maxHp, lvl: p.lvl, targetPlayerId:p.targetPlayerId || null,
      exp: p.exp, expNeed: expNeedFor(p.lvl), coins: p.coins,
      mana: Math.floor(p.mana), maxMana: p.maxMana, pots: p.pots,
      cd: [1, 2, 3, 4].map((n) => Math.max(0, (p.cd[n] || 0) - now)),
      dead: p.dead, target: p.targetId,
      weap: [p.equip.weaponL ? p.equip.weaponL.rarity : -1, p.equip.weaponR ? p.equip.weaponR.rarity : -1],
      weapPlus: [p.equip.weaponL ? (Number(p.equip.weaponL.plus) || 0) : 0, p.equip.weaponR ? (Number(p.equip.weaponR.plus) || 0) : 0],
      weapType: [p.equip.weaponL ? p.equip.weaponL.type : null, p.equip.weaponR ? p.equip.weaponR.type : null],
      armor: { chest:p.equip.chest ? p.equip.chest.rarity : -1, arms:p.equip.arms ? p.equip.arms.rarity : -1, legs:p.equip.legs ? p.equip.legs.rarity : -1, feet:p.equip.feet ? p.equip.feet.rarity : -1, head:p.equip.head ? p.equip.head.rarity : -1 },
    })),
    mobs: mobs.filter((m) => m.map === mapId).map((m) => ({
      id: m.id, kind: m.kind, x: m.x, z: m.z, hp: Math.max(0, Math.round(m.hp)),
      maxHp: m.maxHp, lvl: m.lvl, name: m.name, alive: m.alive, angle: m.angle || 0, bossTier:m.bossTier ?? -1, respawnAt:m.respawnAt || 0,
    })),
    bossSkill: (mobs.find(b => b.map === mapId && b.kind === 'boss' && b.alive && b.skill) || null)?.skill ? (() => { const b = mobs.find(x => x.map === mapId && x.kind === 'boss' && x.alive && x.skill); return { x:b.x,z:b.z,angle:b.skill.angle,startAt:b.skill.startAt,fireAt:b.skill.fireAt,endAt:b.skill.endAt }; })() : null,
    hits: hits.filter((h) => hitMap(h) === mapId),
  });
  const stateMsgs = {};
  for (const c of wss.clients) {
    if (c.readyState !== 1 || c.bufferedAmount > 512 * 1024) continue;   // yavaş bağlantıda kuyruk şişmesin
    const pl = c.playerId ? players.get(c.playerId) : null;
    if (pl) c.send(stateMsgs[pl.map] || (stateMsgs[pl.map] = buildState(pl.map)));
  }
  hits = [];
}, TICK_MS);

initStorage().then(() => {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`WebKo çalışıyor: http://localhost:${PORT}`);
    console.log('Arkadaşların için: http://<senin-lokal-IP>:' + PORT);
  });
}).catch((e) => {
  // Veri yüklenemediyse boş veriyle başlayıp mevcut kayıtların üzerine yazmamak için kapan.
  console.error('❌ Depolama başlatılamadı, sunucu kapanıyor:', e.message);
  process.exit(1);
});

// ---------- Güvenli kapanış ----------
// Güncelleme / yeniden başlatma sırasında (SIGTERM, Ctrl+C) herkesin verisini diske yazıp öyle kapanır.
let shuttingDown = false;
async function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    for (const p of players.values()) persistPlayer(p, false);
    if (pgPool) {
      clearTimeout(pgTimer); pgTimer = null;
      for (let i = 0; i < 50 && pgSaving; i++) await new Promise(r => setTimeout(r, 100));
      await flushPg();
      await pgPool.end().catch(() => {});
    } else saveDatabase(true);
    console.log(`💾 ${signal}: ${players.size} oyuncu kaydedildi, ${database.accounts.length} hesap yazıldı. Kapanıyor.`);
  } catch (e) { console.error('Kapanışta kayıt hatası:', e.message); }
  process.exit(0);
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
