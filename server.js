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
  main:   { id:'main',   name:'1. Harita · Başlangıç Bölgesi', safeX:0, safeZ:38, safeR:10, portal:{x:7,z:34}, arrive:{x:7,z:37} },
  winter: { id:'winter', name:'2. Harita · Kış Toprakları', safeX:0, safeZ:38, safeR:8,  portal:{x:0,z:33.5}, arrive:{x:0,z:37} },
};
const PORTAL_USE_RANGE = 6;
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
const SHOP = { fairy: { name:'Toplayıcı Peri', price:100000 }, hpPotion: { name:'HP Potu', price:25 }, mpPotion: { name:'Mana Potu', price:25 }, upgradeScroll: { name:'Upgrade Kağıdı', price:500 }, protectionCharm: { name:'Koruma Tılsımı', price:1500 }, arrows: { name:'Ok Paketi (100 adet)', price:100 } };
const MAX_UPGRADE = 8;
const UPGRADE_CHANCES = [100, 100, 95, 85, 70, 55, 40, 25];
const ATTACK_CD = 1000;
const AGGRO_RANGE = 9;
const SKILL1_MANA = 15;
const ARCHER_SKILL_MANA = 20;      // 1 tuşu: Güçlü Vuruş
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
const RARITY_COLORS = ['#35c96f', '#d1d5db', '#4a90ff', '#ffcc33'];   // Common yeşil, Uncommon gri, Rare mavi, Legend altın
const RARITY_MULT = [1, 1.4, 1.9, 2.8];
const RARITY_PREFIX = ['', 'Sağlam', 'Usta İşi', 'Efsanevi'];
const SELL_BASE = [4, 12, 40, 160];

// Hangi eşya türü hangi slota takılır (boşsa ilk sıradaki seçilir)
const SLOTS_FOR = {
  weapon: ['weaponR', 'weaponL'], raptor: ['weaponR'], bow: ['weaponR'], crossbow: ['weaponR'], head: ['head'], arms: ['arms'], chest: ['chest'],
  legs: ['legs'], feet: ['feet'], ring: ['ring1', 'ring2'], earring: ['earring1', 'earring2'],
  necklace: ['necklace'], belt: ['belt'], fairy: ['fairy'],
};
const ALL_SLOTS = ['weaponL', 'weaponR', 'head', 'arms', 'chest', 'legs', 'feet',
  'ring1', 'ring2', 'earring1', 'earring2', 'necklace', 'belt', 'fairy'];

// Türe göre temel statlar: yalnızca nadirlik kalitesi belirler; mob/karakter seviyesi item gücünü etkilemez.
const BASE_STATS = {
  weapon: { atk: 3 }, raptor: { atk: 7.5 }, bow: { atk: 2.5 }, crossbow: { atk: 3.2 },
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
  weapon: ['Balta', 'Savaş Baltası', 'Kemik Baltası', 'Çift Ağızlı Balta'], bow: ['Avcı Yayı', 'Meşe Yay', 'Kompozit Yay'], crossbow: ['Hafif Arbalet', 'Avcı Arbaleti', 'Savaş Arbaleti'],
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

function rollRarity() {
  // Mob seviyesi item nadirliğini veya gücünü etkilemez.
  const r = Math.random();
  if (r < 0.02) return 3;       // Legend: %2
  if (r < 0.10) return 2;       // Rare: %8
  if (r < 0.35) return 1;       // Uncommon: %25
  return 0;                     // Common: %65
}

function makeItem(_mobLevel, forcedType, forcedRarity) {
  const types = Object.keys(BASE_STATS).filter(t => !['bow', 'crossbow', 'raptor'].includes(t));
  const type = forcedType || types[Math.floor(Math.random() * types.length)];
  const rarity = forcedRarity !== undefined ? forcedRarity : rollRarity();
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
function botCanUse(bot, item) {
  if (!item || !SLOTS_FOR[item.type]) return false;
  if (bot.classType === 'warrior' && ['bow','crossbow'].includes(item.type)) return false;
  if (bot.classType === 'archer' && ['weapon','raptor'].includes(item.type)) return false;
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
    const byScore = (a, b) => botItemScore(b.it) - botItemScore(a.it);
    const raptors = carried.filter(c => c.it.type === 'raptor').sort(byScore);
    const axes = carried.filter(c => c.it.type === 'weapon').sort(byScore);
    const topAxes = axes.slice(0, 2);
    const axeSum = topAxes.reduce((n, c) => n + botItemScore(c.it), 0);
    const raptorScore = raptors.length ? botItemScore(raptors[0].it) : 0;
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
      for (const slot of SLOTS_FOR[item.type]) {
        const old = bot.equip[slot] ? botItemScore(bot.equip[slot]) : -1;
        if (old < bestOld) { bestOld = old; bestSlot = slot; }
      }
      if (bestSlot && botItemScore(item) > bestOld) {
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
  if ((p.classType === 'archer' && ['weapon','raptor'].includes(it.type)) || (p.classType === 'warrior' && ['bow','crossbow'].includes(it.type)))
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
  if (it.type === 'weapon' && raptorSlot) {
    p.bag[idx] = p.equip[raptorSlot];
    p.equip[raptorSlot] = null;
  }
  const old = p.equip[slot] || null;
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
  return !!it && ['weapon','raptor','bow','crossbow','head','arms','chest','legs','feet','ring','earring','necklace','belt'].includes(it.type);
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
    'yay': 'bow', 'bow': 'bow', 'arbalet': 'crossbow', 'crossbow': 'crossbow', 'tatar yayi': 'crossbow', 'miğfer': 'head', 'migfer': 'head', 'kask': 'head', 'head': 'head',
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
function saveDatabase(immediate = false) {
  if (!storageReady) return;
  if (pgPool) { if (immediate) flushPg(); else schedulePgFlush(); return; }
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
function persistPlayer(p, write = true) { if (!p || !p.accountId || !p.characterId) return; const a = getAccount(p.accountId), c = getCharacter(a, p.characterId); if (!c) return; c.data = { map:p.map, name:p.name, classType:p.classType, color:p.color, x:p.x, z:p.z, lvl:p.lvl, exp:p.exp, coins:p.coins, hp:p.hp, mana:p.mana, pots:{hp:0,mp:0}, bag:p.bag, equip:p.equip, arrows:p.arrows }; c.updatedAt = Date.now(); if (write) saveDatabase(); }
const MIME = { '.json': 'application/json; charset=utf-8', '.glb': 'model/gltf-binary', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };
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
const lootDrops = [];
let nextLootId = 1;
const LOOT_LIFETIME_MS = 10000;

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
const MOB_ZONES = [
  {x:-29,z:-12}, {x:5,z:-31}, {x:32,z:-12}, {x:29,z:28}
];
function initMob(m) {
  // Moblar tek tek haritaya saçılmaz: beşli slot kümeleri halinde kendi bölgelerinde doğar.
  const local = m.local !== undefined ? m.local : m.id;
  const zone = MOB_ZONES[Math.min(MOB_ZONES.length-1, Math.floor(local / 5))];
  const slot = local % 5;
  const a = (slot / 5) * Math.PI * 2 + (Math.floor(local / 5) * 0.37);
  const r = 2.8 + (slot % 2) * 1.5;
  let x = zone.x + Math.cos(a) * r + rand(-0.7,0.7);
  let z = zone.z + Math.sin(a) * r + rand(-0.7,0.7);
  m.homeX = x; m.homeZ = z;
  // 1. harita yeni oyuncular içindir: bölgeler ilerledikçe seviye artar.
  // 2. haritanın mevcut 1-50 seviye dağılımı aynen korunur.
  if (!m.kind) m.kind = Math.random() < 0.42 ? 'dog' : 'goblin';
  if (m.map === 'main') {
    const levelBands = [[1, 2], [3, 5], [6, 8], [9, 10]];
    const band = levelBands[Math.min(levelBands.length - 1, Math.floor(local / 5))];
    m.lvl = randInt(band[0], band[1]);
  } else {
    m.lvl = randInt(1, 50);
  }
  m.name = m.kind === 'dog' ? 'Köpek' : 'Goblin';
  const speciesMult = m.kind === 'dog' ? 1.12 : 1;
  m.maxHp = Math.round((42 + m.lvl * 34) * speciesMult);
  m.hp = m.maxHp;
  m.x = x; m.z = z; m.tx = x; m.tz = z;
  m.alive = true;
  m.damageBy = Object.create(null);
  m.nextWander = 0;
  m.lastAttack = 0;
}
for (let i = 0; i < MOB_COUNT; i++) { const m = { id: i, map: 'main', local: i }; initMob(m); mobs.push(m); }

// Tek boss: sunucu açıldıktan 60 saniye sonra doğar; öldürüldükten 60 saniye sonra yeniden gelir.
const boss = {
  id: MOB_COUNT, map: 'winter', kind: 'boss', name: 'Kadim Muhafız', lvl: 50,
  x: -35, z: -35, tx: -35, tz: -35, angle: Math.PI,
  hp: 0, maxHp: 15000, alive: false, respawnAt: Date.now() + BOSS_RESPAWN_MS,
  lastAttack: 0, nextSkillAt: 0, skill: null,
};
mobs.push(boss);
// Winter haritası: aynı mob türleri (goblin/köpek), kendi bölgelerinde. Dizi indeksi = mob id (boss'tan sonra gelir).
for (let i = 0; i < MOB_COUNT; i++) { const m = { id: MOB_COUNT + 1 + i, map: 'winter', local: i }; initMob(m); mobs.push(m); }
function initBoss(m, now) {
  m.x = -35; m.z = -35; m.tx = -35; m.tz = -35;
  m.hp = m.maxHp = 15000; m.lvl = 50; m.name = 'Kadim Muhafız';
  m.alive = true; m.damageBy = Object.create(null); m.lastAttack = 0; m.angle = Math.PI;
  m.skill = null; m.nextSkillAt = now + BOSS_SKILL_COOLDOWN_MS;
  m.respawnAt = 0;
  for (const p of players.values()) if (p.map === 'winter') log(p, '⚠ Kadim Muhafız ortaya çıktı!');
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

function spawnLoot(m, killer, items, now) {
  if (!items.length) return;
  const ranked = Object.entries(m.damageBy || {}).sort((a,b) => b[1]-a[1]);
  const top = ranked.length ? players.get(Number(ranked[0][0])) : null;
  const owner = top && top.map === m.map ? top : killer;
  const party = partyOf(owner);
  let eligible = [owner];
  if (party) {
    eligible = party.members.map(id => players.get(id)).filter(q => q && q.map === m.map && !q.dead && (q.id === owner.id || dist(q,m) <= PARTY_SHARE_RANGE));
    if (!eligible.includes(owner)) eligible.unshift(owner);
  }
  // Sırayla dağıtımı yalnızca bu sandığı görmeye yetkili grup üyeleri arasında yap.
  // Uygun üye sayısı party.members sayısından farklı olabileceği için sayaç eligible listesine göre döner.
  const start = party ? (Number(party.rr) || 0) % eligible.length : 0;
  const itemOwners = items.map((_, index) => eligible[(start + index) % eligible.length].id);
  if (party) party.rr = (start + items.length) % eligible.length;
  lootDrops.push({ id: nextLootId++, map: m.map, x: m.x, z: m.z, items, itemOwners, allowedIds: eligible.map(q=>q.id), ownerId: owner.id, expiresAt: now + LOOT_LIFETIME_MS });
}
function openLoot(p, id) {
  const d = lootDrops.find(x => x.id === Number(id) && x.map === p.map);
  if (!d || !d.allowedIds.includes(p.id)) return;
  if (Math.hypot(p.x-d.x,p.z-d.z) > 4.5) return log(p, 'Sandığa yaklaşmalısın.', '#ff8888');
  sendTo(p, { t:'lootOpen', id:d.id, items:d.items.map((it,index)=>it && d.itemOwners[index] === p.id ? ({index,name:it.name,rarity:it.rarity,qty:it.qty||1,plus:it.plus||0}) : null).filter(Boolean) });
}
function takeLoot(p, id, index) {
  const d = lootDrops.find(x => x.id === Number(id) && x.map === p.map);
  if (!d || !d.allowedIds.includes(p.id) || !Number.isInteger(index) || d.itemOwners[index] !== p.id || Math.hypot(p.x-d.x,p.z-d.z) > 4.5 || !d.items[index]) return;
  const item = d.items[index];
  const got = giveItem(p, item);
  if (got > 0) d.items[index] = null;
  if (d.items.every(x => !x)) lootDrops.splice(lootDrops.indexOf(d),1);
  else sendTo(p,{t:'lootUpdate',id:d.id,items:d.items.map((it,i)=>it && d.itemOwners[i] === p.id ? ({index:i,name:it.name,rarity:it.rarity,qty:it.qty||1,plus:it.plus||0}) : null).filter(Boolean)});
}
function killMob(m, killer, now) {
  m.alive = false;
  m.respawnAt = now + (m.kind === 'boss' ? BOSS_RESPAWN_MS : MOB_RESPAWN_MS);
  if (m.kind === 'boss') {
    m.skill = null;
    for (const p of players.values()) {
      if (p.targetId === m.id) p.targetId = null;
      log(p, `🏆 ${killer.name}, Kadim Muhafız'ı yendi!`);
    }
    const exp = 1500, coins = 3000;
    const share = partyShareList(killer, m);
    if (share) {
      partyReward(share, exp, coins, '🏆 Boss ödülü');
      spawnLoot(m, killer, [makeItem(1, undefined, 3)], now); // Boss garantili efsanevi sandık bırakır.
    } else {
      killer.coins += coins;
      gainExp(killer, exp);
      spawnLoot(m, killer, [makeItem(1, undefined, 3)], now);
      log(killer, `Boss ödülü: +${exp} EXP, +${coins} coin ve 1 Efsanevi eşya!`, '#ffd45c');
    }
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
  const loot = [];
  const roll = Math.random();
  if (roll < 0.25) loot.push(makePotion('hpPotion'));
  else if (roll < 0.45) loot.push(makePotion('mpPotion'));
  if (Math.random() < 0.6) loot.push(makeItem(1));
  if (Math.random() < 0.01) loot.push(makeRaptorItem());
  if (Math.random() < 0.12) loot.push(makeUpgradeSupply('upgradeScroll'));
  if (Math.random() < 0.035) loot.push(makeUpgradeSupply('protectionCharm'));
  spawnLoot(m, killer, loot, now);
}

function killPlayer(p, now) {
  p.dead = true;
  p.respawnAt = now + PLAYER_RESPAWN_MS;
  p.dx = 0; p.dz = 0; p.targetId = null; p.chase = false;
  log(p, 'Öldün! Birazdan başlangıç noktasında doğacaksın.');
}

function useSkill(p, n, now) {
  if (!CD[n] || now < p.cd[n]) return;
  if (n === 1) {
    const m = p.targetId !== null ? mobs[p.targetId] : null;
    if (!m || !m.alive) return log(p, 'Önce bir hedef seç.');
    const range = p.classType === 'archer' ? ARCHER_RANGE : ATTACK_RANGE;
    if (dist(p, m) > range) return log(p, 'Hedef menzil dışında.');
    const manaCost = p.classType === 'archer' ? ARCHER_SKILL_MANA : SKILL1_MANA;
    if (p.mana < manaCost) return log(p, 'Yeterli mana yok.');
    if (p.classType === 'archer' && p.arrows <= 0) return log(p, 'Okun kalmadı.');
    p.mana -= manaCost; p.cd[1] = now + CD[1]; p.lastAttack = now;
    if (p.classType === 'archer') p.arrows--;
    const multiplier = p.classType === 'archer' ? 2.2 : 2.5;
    const dmg = Math.round((8 + p.lvl * 2 + randInt(0, 6) + p.bonus.atk) * multiplier);
    m.hp -= dmg;
    m.damageBy ||= Object.create(null); m.damageBy[p.id] = (m.damageBy[p.id] || 0) + dmg;
    hits.push({ key: 'm' + m.id, text: dmg + '!', kind: 'crit', by: 'p' + p.id, projectile: p.classType === 'archer' ? 'powerArrow' : null });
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
  }
  persistPlayer(p);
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
  if (id === 'fairy') {
    if (p.equip.fairy) return log(p, 'Zaten bir Toplayıcı Perin var.', '#ff8888');
    if (p.coins < item.price) return log(p, 'Toplayıcı Peri için 100.000 gold gerekli.', '#ff8888');
    if (!p.bag.includes(null)) return log(p, 'Envanterinde yer yok.', '#ff8888');
    p.coins -= item.price;
    giveItem(p, {uid:nextItemUid++,type:'fairy',rarity:2,name:'Toplayıcı Peri',price:item.price,atk:0,def:0,hp:0,mp:0});
  } else if (id === 'arrows') {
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
  p.map = destId; p.x = dest.arrive.x; p.z = dest.arrive.z;
  p.targetId = null; p.dashUntil = 0; p.rollUntil = 0;
  log(p, `✦ ${dest.name} haritasına ışınlandın.`, '#9fdcff');
  persistPlayer(p);
}

// ---------- Bağlantılar ----------
const wss = new WebSocketServer({ server });
function sendAuth(ws, mode, data = {}) { if (ws.readyState === 1) ws.send(JSON.stringify({ t:'auth', mode, ...data })); }
function makePlayer(ws, account, character) {
  const d = character.data || {};
  const id = nextId++;
  const p = {
    id, ws, accountId:account.id, characterId:character.id, isGM:GM_ACCOUNTS.has(account.username), map:(d.map === 'winter' ? 'winter' : 'main'),
    name:d.name || character.name, classType:d.classType || character.classType || 'warrior', color:d.color ?? character.color ?? Math.floor(Math.random()*0xffffff),
    x:(Number.isFinite(d.x) && Math.hypot(d.x,d.z||0)>1)?d.x: TOWN_X, z:(Number.isFinite(d.z) && Math.hypot(d.x||0,d.z)>1)?d.z: TOWN_Z, dx:0, dz:0, faceDx:0, faceDz:1, dashUntil:0, dashStart:0, dashDx:0, dashDz:1, rollUntil:0, rollStart:0, rollDx:0, rollDz:1, shiftNextRoll:false, dashReadyAt:0,
    lvl:d.lvl || 1, exp:d.exp || 0, coins:d.coins || 0, maxHp:maxHpFor(d.lvl || 1), hp:d.hp ?? maxHpFor(d.lvl || 1),
    dead:false, respawnAt:0, targetId:null, lastAttack:0,
    mana:d.mana ?? maxManaFor(d.lvl || 1), maxMana:maxManaFor(d.lvl || 1),
    pots:d.pots || {hp:5,mp:5}, arrows:d.arrows ?? 100, cd:{1:0,2:0,3:0},
    bag:Array.isArray(d.bag)?d.bag:Array(BAG_SIZE).fill(null), equip:d.equip || {}, bonus:{atk:0,def:0,hp:0,mp:0}
  };
  // Eski item kayıtlarını mob/karakter seviyesinden bağımsız rarity statlarına dönüştür.
  for (let i = 0; i < p.bag.length; i++) if (p.bag[i]) normalizeItemForRarity(p.bag[i]);
  for (const slot of ALL_SLOTS) { if (!(slot in p.equip)) p.equip[slot] = null; if (p.equip[slot]) normalizeItemForRarity(p.equip[slot]); }
  // Eski kayıtlarla uyumluluk: qty alanı olmayan stack malzemeler x1 kabul edilir.
  for (const it of p.bag) if (it && STACKABLE_TYPES.has(it.type)) it.qty = Math.min(MAX_STACK_SIZE, Math.max(1, Number(it.qty) || 1));
  if (!d.equip) {
    if (p.classType === 'archer') p.equip.weaponR = {uid:nextItemUid++,type:'bow',rarity:0,lvl:1,name:'Başlangıç Yayı',atk:3,def:0,hp:0,mp:0,price:2};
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
  sendInv(p); sendTo(p,{t:'ammo',arrows:p.arrows});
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
    pots: { hp: 99, mp: 99 }, arrows: 0, cd: { 1: 0, 2: 0, 3: 0 },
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

const BOT_CHAT_LINES = ['Uff ne item çıktı be!', 'Gelin lan, hepinizi kesicem 😎', 'Adam olun olum!', 'KS atma bilader, 1 saattir burdayım, slot benim!', 'KankaBot iş başında 🤖', 'Bu drop benim hakkımdı yalnız 😤', 'Biraz da bana item düşsün be!', 'Yaklaşmayın, farm yapıyorum!'];
function updateFarmBot(bot, now) {
  if (!bot || bot.dead || !AI_BOT_ENABLED) return;
  if (now >= (bot.nextChatAt || 0)) {
    bot.nextChatAt = now + 25000 + Math.random()*45000;
    const text = BOT_CHAT_LINES[Math.floor(Math.random()*BOT_CHAT_LINES.length)];
    const msg = {t:'chat', ch:'map', from:bot.name, text};
    for (const q of players.values()) if (!q.isBot && q.map===bot.map) sendTo(q,msg);
  }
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
        const name = String(m.name || '').trim(); const classType = m.classType === 'archer' ? 'archer' : 'warrior';
        if (!/^[a-zA-Z0-9_ğüşöçıİĞÜŞÖÇ]{3,16}$/.test(name)) return sendAuth(ws,'error',{message:'Karakter adı 3-16 karakter olmalı.'});
        if (database.accounts.some(ac=>ac.characters.some(c=>c.name.toLowerCase()===name.toLowerCase()))) return sendAuth(ws,'error',{message:'Bu karakter adı kullanılıyor.'});
        const color = classType === 'archer' ? 0x477d4a : 0x8b623f;
        const c = {id:crypto.randomUUID(),name,classType,color,data:null,createdAt:Date.now()}; a.characters.push(c); saveDatabase(true);
        return sendAuth(ws,'characters',{username:a.username,characters:a.characters.map(ch=>({id:ch.id,name:ch.name,classType:ch.classType,lvl:ch.data?.lvl || 1}))});
      }
      if (m.t === 'selectCharacter' && ws.authAccount && !ws.playerId) {
        const a = getAccount(ws.authAccount), c = getCharacter(a,String(m.characterId));
        if (!c) return sendAuth(ws,'error',{message:'Karakter bulunamadı.'});
        const p = makePlayer(ws,a,c); ws.playerId = p.id; return;
      }
      const p = ws.playerId ? players.get(ws.playerId) : null;
      if (!p) return;
      if (m.t === 'gmCommand') {
        handleGMCommand(p, m.command);
      } else if (m.t === 'openShop' && !p.dead) {
        openSundriest(p);
      } else if (m.t === 'lootOpen' && !p.dead) {
        openLoot(p, m.id);
      } else if (m.t === 'lootTake' && !p.dead) {
        takeLoot(p, m.id, Number(m.index));
      } else if (m.t === 'openPortal' && !p.dead) {
        if (!nearPortal(p)) return log(p, 'Teleport kapısına yaklaşmalısın.', '#ff8888');
        sendTo(p, { t:'portalOpen', current:p.map, destinations:Object.values(MAPS).filter(x => x.id !== p.map).map(x => ({ id:x.id, name:x.name })) });
      } else if (m.t === 'teleport' && !p.dead) {
        teleportPlayer(p, String(m.map || ''));
      } else if (m.t === 'buyShop' && !p.dead) {
        buyFromSundriest(p, String(m.itemId || ''));
      } else if (m.t === 'openUpgrade' && !p.dead) {
        if (!isNearAnvil(p)) return log(p, 'Anvil kullanmak için güvenli bölgedeki örse yaklaş.', '#ff8888');
        sendTo(p, { t:'upgradeOpen', chanceTable:UPGRADE_CHANCES, maxUpgrade:MAX_UPGRADE });
      } else if (m.t === 'upgrade' && !p.dead) {
        upgradeItem(p, Number(m.itemIndex), Number(m.scrollIndex), m.charmIndex === null || m.charmIndex === undefined ? null : Number(m.charmIndex));
      } else if (m.t === 'input' && !p.dead) {
        let dx = Number(m.dx) || 0, dz = Number(m.dz) || 0; const len = Math.hypot(dx,dz);
        if (len > 0) { dx /= len; dz /= len; p.faceDx = dx; p.faceDz = dz; } p.dx = dx; p.dz = dz;
      } else if (m.t === 'dash' && !p.dead) {
        const now = Date.now();
        if (now >= p.dashReadyAt && now >= p.dashUntil && now >= p.rollUntil) {
          const moving = Math.hypot(p.dx,p.dz) > 0.001;
          const dx = moving ? p.dx : p.faceDx, dz = moving ? p.dz : p.faceDz; const len = Math.hypot(dx,dz) || 1;
          const ndx = dx/len, ndz = dz/len;
          // Her kullanımda yalnızca düz dash; takla sistemi devre dışı.
          p.dashDx = ndx; p.dashDz = ndz; p.dashStart = now; p.dashUntil = now + DASH_DURATION_MS;
          p.dashReadyAt = now + DASH_COOLDOWN_MS;
        }
      } else if (m.t === 'name') { p.name = String(m.name).slice(0,16) || p.name; }
      else if (m.t === 'equip') { equipItem(p,Number(m.from),m.slot?String(m.slot):null); persistPlayer(p); }
      else if (m.t === 'unequip') { unequipItem(p,String(m.slot)); persistPlayer(p); }
      else if (m.t === 'move') { moveItem(p,Number(m.from),Number(m.to)); persistPlayer(p); }
      else if (m.t === 'sell') { sellItem(p,Number(m.from)); persistPlayer(p); }
      else if (m.t === 'skill' && !p.dead) useSkill(p,Number(m.n),Date.now());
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
        p.chase = !!mob;
      }
      else if (m.t === 'target') { const mob=mobs[m.id]; p.targetId=(mob&&mob.alive&&!p.dead&&mob.map===p.map)?mob.id:null; }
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

  // Süresi dolan sandıkları temizle; peri takılı oyuncular yakındaki sandıkları otomatik toplar.
  for (let i=lootDrops.length-1;i>=0;i--) {
    const d=lootDrops[i];
    if (now >= d.expiresAt) { lootDrops.splice(i,1); continue; }
    const petOwner=[...players.values()].find(p=>!p.dead && p.map===d.map && p.equip.fairy && d.allowedIds.includes(p.id) && Math.hypot(p.x-d.x,p.z-d.z)<=5);
    const botOwner=players.get(AI_BOT_ID);
    const autoOwner=petOwner || (botOwner && !botOwner.dead && botOwner.map===d.map && d.allowedIds.includes(botOwner.id) && Math.hypot(botOwner.x-d.x,botOwner.z-d.z)<=4.5 ? botOwner : null);
    if (autoOwner) {
      for (let j=0;j<d.items.length;j++) if (d.items[j] && d.itemOwners[j]===autoOwner.id) { giveItem(autoOwner,d.items[j]); d.items[j]=null; }
      if (d.items.every(it=>!it)) lootDrops.splice(i,1);
    }
  }
  // Oyuncular
  for (const p of players.values()) {
    if (p.dead) {
      if (now >= p.respawnAt) { p.dead = false; p.hp = p.maxHp; p.map = 'main'; p.x = p.isBot ? -29 : TOWN_X; p.z = p.isBot ? -12 : TOWN_Z; p.targetId = null; p.nextBotDecision = 0; }
      continue;
    }
    p.mana = Math.min(p.maxMana, p.mana + 1.5 * dt);
    let moveDx = p.dx, moveDz = p.dz, moveSpeed = SPEED;
    if (p.chase) {   // R: hedefe koş (düz vuruş aşağıdaki oto-saldırıyla otomatik gelir)
      const cm = p.targetId !== null ? mobs[p.targetId] : null;
      if (!cm || !cm.alive || cm.map !== p.map || p.dx || p.dz) p.chase = false;   // hedef öldü / elle hareket edildi
      else {
        const d = dist(p, cm), stop = p.classType === 'archer' ? ARCHER_RANGE - 1 : CHASE_STOP_MELEE;
        if (d > 0.001) { p.faceDx = (cm.x - p.x) / d; p.faceDz = (cm.z - p.z) / d; }
        if (d > stop) { moveDx = p.faceDx; moveDz = p.faceDz; moveSpeed = Math.min(SPEED, (d - stop) / dt); }
        else { moveDx = 0; moveDz = 0; }
      }
    }
    if (now < p.dashUntil) {
      const progress = Math.max(0, Math.min(1, (now-p.dashStart)/DASH_DURATION_MS));
      moveDx = p.dashDx; moveDz = p.dashDz;
      // Ani hızlanıp yavaşlayan kayar atılma; pozisyonu sunucu belirler.
      moveSpeed = SPEED + 10 * Math.sin(Math.PI * progress);
    }
    p.x = clamp(p.x + moveDx * moveSpeed * dt, -MAP_HALF, MAP_HALF);
    p.z = clamp(p.z + moveDz * moveSpeed * dt, -MAP_HALF, MAP_HALF);

    // Otomatik saldırı (KO'daki gibi hedef seç, menzildeysen vurur)
    if (p.targetId !== null) {
      const m = mobs[p.targetId];
      if (!m || !m.alive) { p.targetId = null; }
      else if (dist(p, m) <= (p.classType === 'archer' ? ARCHER_RANGE : ATTACK_RANGE) && now - p.lastAttack >= ATTACK_CD) {
        p.lastAttack = now;
        const dmg = Math.round(8 + p.lvl * 2 + randInt(0, 6) + p.bonus.atk);
        if (p.classType === 'archer' && p.arrows <= 0) { log(p,'Okun kalmadı.'); p.targetId = null; continue; }
        if (p.classType === 'archer') p.arrows--;
        m.hp -= dmg;
        m.damageBy ||= Object.create(null); m.damageBy[p.id] = (m.damageBy[p.id] || 0) + dmg;
        hits.push({ key: 'm' + m.id, text: String(dmg), kind: 'hit', by: 'p' + p.id, projectile: p.classType === 'archer' ? 'arrow' : null });
        if (m.hp <= 0) killMob(m, p, now);
      }
    }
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
              const dmg = Math.max(25, Math.round(p.maxHp * 0.55 - p.bonus.def * 0.35));
              p.hp -= dmg;
              hits.push({ key: 'p' + p.id, text: String(dmg), kind: 'hit', by: 'm' + m.id });
              log(p, `Kadim Muhafız'ın Hilal Darbesi ${dmg} hasar verdi!`, '#ff5555');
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
            for (const p of players.values()) if (!p.dead && dist(p, m) <= 16) log(p, '🔴 Kadim Muhafız Hilal Darbesi hazırlıyor! Kırmızı alandan çık!', '#ff5555');
          }
          if (!m.skill && best > 3.0) {
            let nx = m.x + (target.x - m.x) / best * 2.5 * dt;
            let nz = m.z + (target.z - m.z) / best * 2.5 * dt;
            { const sp = pushOutSafe(m.map, nx, nz); nx = sp.x; nz = sp.z; }
            m.x = nx; m.z = nz;
          } else if (!m.skill && best <= 3.0 && now - m.lastAttack >= 1700) {
            m.lastAttack = now;
            const dmg = Math.max(1, Math.round((25 + target.lvl * 1.4) * 30 / (30 + target.bonus.def)));
            target.hp -= dmg;
            hits.push({ key: 'p' + target.id, text: String(dmg), kind: 'hit', by: 'm' + m.id });
            if (target.hp <= 0) killPlayer(target, now);
          }
        }
      }
      continue;
    }
    let target = null, best = AGGRO_RANGE;
    for (const p of players.values()) {
      if (p.dead || p.map !== m.map || inSafe(p.map, p.x, p.z)) continue;
      const d = dist(p, m);
      if (d < best) { best = d; target = p; }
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
  if (!globalThis.__lastPersist || now - globalThis.__lastPersist >= 1000) { for (const p of players.values()) persistPlayer(p, false); if (players.size) saveDatabase(); globalThis.__lastPersist = now; }
  const hitMap = (h) => { const id = Number(String(h.key).slice(1)); if (h.key[0] === 'm') return mobs[id] && mobs[id].map; const pl = players.get(id); return pl && pl.map; };
  const buildState = (mapId, viewerId = null) => JSON.stringify({
    t: 'state', map: mapId,
    players: [...players.values()].filter((p) => p.map === mapId).map((p) => ({
      id: p.id, x: p.x, z: p.z, color: p.color, name: p.name, classType:p.classType, isBot:!!p.isBot, party: p.partyId || 0, arrows:p.arrows, dash: now < p.dashUntil, rollProgress: 0, safe: inSafe(p.map, p.x, p.z),
      hp: Math.max(0, Math.round(p.hp)), maxHp: p.maxHp, lvl: p.lvl,
      exp: p.exp, expNeed: expNeedFor(p.lvl), coins: p.coins,
      mana: Math.floor(p.mana), maxMana: p.maxMana, pots: p.pots,
      cd: [1, 2, 3].map((n) => Math.max(0, p.cd[n] - now)),
      dead: p.dead, target: p.targetId,
      weap: [p.equip.weaponL ? p.equip.weaponL.rarity : -1, p.equip.weaponR ? p.equip.weaponR.rarity : -1],
      weapPlus: [p.equip.weaponL ? (Number(p.equip.weaponL.plus) || 0) : 0, p.equip.weaponR ? (Number(p.equip.weaponR.plus) || 0) : 0],
      weapType: [p.equip.weaponL ? p.equip.weaponL.type : null, p.equip.weaponR ? p.equip.weaponR.type : null],
      armor: { chest:p.equip.chest ? p.equip.chest.rarity : -1, arms:p.equip.arms ? p.equip.arms.rarity : -1, legs:p.equip.legs ? p.equip.legs.rarity : -1, feet:p.equip.feet ? p.equip.feet.rarity : -1 },
    })),
    loot: lootDrops.filter(d=>d.map===mapId && viewerId !== null && d.allowedIds.includes(viewerId)).map(d=>({id:d.id,x:d.x,z:d.z,expiresAt:d.expiresAt})),
    mobs: mobs.filter((m) => m.map === mapId).map((m) => ({
      id: m.id, kind: m.kind, x: m.x, z: m.z, hp: Math.max(0, Math.round(m.hp)),
      maxHp: m.maxHp, lvl: m.lvl, name: m.name, alive: m.alive, angle: m.angle || 0,
    })),
    bossSkill: mapId === 'main' && boss.alive && boss.skill ? { x: boss.x, z: boss.z, angle: boss.skill.angle, startAt: boss.skill.startAt, fireAt: boss.skill.fireAt, endAt: boss.skill.endAt } : null,
    hits: hits.filter((h) => hitMap(h) === mapId),
  });
  const stateMsgs = {};
  for (const id of Object.keys(MAPS)) stateMsgs[id] = buildState(id);
  for (const c of wss.clients) {
    if (c.readyState !== 1) continue;
    const pl = c.playerId ? players.get(c.playerId) : null;
    c.send(pl ? buildState(pl.map, pl.id) : stateMsgs.main);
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
    } else saveDatabase();
    console.log(`💾 ${signal}: ${players.size} oyuncu kaydedildi, ${database.accounts.length} hesap yazıldı. Kapanıyor.`);
  } catch (e) { console.error('Kapanışta kayıt hatası:', e.message); }
  process.exit(0);
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
