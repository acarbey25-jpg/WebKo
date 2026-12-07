// Oynanış katmanı: fareyle kontrol, sesler, görev takibi, seviye atlama kutlaması.
(function () {
  const canvas = renderer.domElement;
  const store = {
    get(k, d) { try { const v = localStorage.getItem('webko.' + k); return v === null ? d : JSON.parse(v); } catch (_) { return d; } },
    set(k, v) { try { localStorage.setItem('webko.' + k, JSON.stringify(v)); } catch (_) {} },
  };
  const send = (o) => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); };

  // ---------- Sesler (dosyasız, WebAudio ile üretilir) ----------
  let audio = null, soundOn = store.get('sound', true);
  const unlock = () => { if (!audio) { try { audio = new AudioContext(); } catch (_) {} } if (audio && audio.state === 'suspended') audio.resume(); };
  addEventListener('pointerdown', unlock); addEventListener('keydown', unlock);
  const lastPlayed = {};
  function tone(freq, dur, type, vol, slide, delay = 0) {
    const t = audio.currentTime + delay, o = audio.createOscillator(), g = audio.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(slide, t + dur);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g).connect(audio.destination); o.start(t); o.stop(t + dur);
  }
  const SOUNDS = {
    hit: () => tone(180, 0.1, 'square', 0.05, 60),
    crit: () => { tone(260, 0.18, 'sawtooth', 0.08, 50); tone(900, 0.1, 'triangle', 0.05, 300); },
    hurt: () => tone(110, 0.16, 'sawtooth', 0.07, 50),
    heal: () => { tone(520, 0.2, 'sine', 0.06, 780); tone(780, 0.22, 'sine', 0.05, 1040, 0.08); },
    loot: () => { tone(880, 0.08, 'triangle', 0.05); tone(1320, 0.12, 'triangle', 0.05, null, 0.07); },
    level: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.35, 'triangle', 0.09, null, i * 0.11)),
    quest: () => [659, 880, 1175].forEach((f, i) => tone(f, 0.3, 'sine', 0.08, null, i * 0.13)),
  };
  function play(name) {
    if (!soundOn || !audio || audio.state !== 'running') return;
    const now = performance.now();
    if (now - (lastPlayed[name] || 0) < 70) return;
    lastPlayed[name] = now; SOUNDS[name]();
  }
  const baseHit = handleHit;
  handleHit = function (h) {
    baseHit(h);
    const mine = h.by === 'p' + myId, onMe = h.key === 'p' + myId;
    if (h.kind === 'heal' && onMe) play('heal');
    else if (h.kind === 'hit' || h.kind === 'crit') {
      if (mine) setTimeout(() => play(h.kind), h.projectile ? 320 : 180);
      else if (onMe) setTimeout(() => play('hurt'), 200);
    }
  };

  // ---------- Fareyle kontrol ----------
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), floor = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), point = new THREE.Vector3();
  const aim = (e) => { ndc.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1); ray.setFromCamera(ndc, camera); };
  const groundPoint = () => (ray.ray.intersectPlane(floor, point) ? { x: point.x, z: point.z } : null);
  let holding = false, lastEvent = null, pending = null, lastMoveSent = 0;

  const markerMat = new THREE.MeshBasicMaterial({ color: 0xffe08a, transparent: true, side: THREE.DoubleSide, depthWrite: false });
  const marker = new THREE.Mesh(new THREE.RingGeometry(0.34, 0.5, 28), markerMat);
  marker.rotation.x = -Math.PI / 2; marker.visible = false; scene.add(marker);
  function moveTo(x, z, showMarker) {
    send({ t: 'moveTo', x, z });
    lastMoveSent = performance.now();
    if (showMarker) { marker.position.set(x, 0.09, z); marker.visible = true; marker.userData.t = 0; }
  }
  // Uzaktaki NPC / kapıya tıklanınca önce yanına yürür, menzile girince açar.
  function interact(msg, x, z, range) {
    if (myState && Math.hypot(myState.x - x, myState.z - z) <= range) { send({ t: msg }); return; }
    pending = { msg, x, z, range };
    moveTo(x, z, true);
  }
  function mobUnderCursor() {
    const hit = ray.intersectObjects(mobBodies.filter((b) => b.parent && b.parent.visible), false)[0];
    return hit ? hit.object.userData.mobId : null;
  }

  canvas.addEventListener('pointerdown', (e) => {
    if ((e.button !== 0 && e.button !== 2) || myId === null || !myState || myState.dead || document.body.classList.contains('editing')) return;
    aim(e); lastEvent = e; pending = null;
    if (mageNovaAiming) {
      const pt = e.button === 0 && getGroundAim(e.clientX, e.clientY);
      if (pt) { playSkillCast(4); send({ t: 'skill', n: 4, x: pt.x, z: pt.z }); }
      endMageNovaAim(); return;
    }
    if ($('shopOverlay').style.display === 'flex' || $('inspectOverlay').style.display === 'flex' || $('upgradeOverlay').style.display === 'flex') return;
    if (currentMap !== 'winter') {
      if (ray.intersectObject(sundriestHit, false)[0]) return interact('openShop', -4.2, 38, 4.2);
      if (ray.intersectObject(anvilHit, false)[0]) return interact('openUpgrade', 3.5, 38, 3.2);
    }
    if (ray.intersectObject(currentMap === 'winter' ? winterPortalHit : mainPortalHit, false)[0]) {
      return currentMap === 'winter' ? interact('openPortal', 0, 33.5, 5) : interact('openPortal', 7, 34, 5);
    }
    let clicked = null;
    for (const [key, ent] of ents) {
      if (!key.startsWith('p') || key === 'p' + myId || !ent.group.visible) continue;
      const found = ray.intersectObject(ent.group, true).find((h) => h.object.isMesh);
      if (found && (!clicked || found.distance < clicked.distance)) clicked = { distance: found.distance, id: ent.group.userData.playerId };
    }
    const player = clicked && lastPlayers.find((p) => p.id === clicked.id);
    if (player) return showPlayerTarget(player);
    clearPlayerTarget();
    const mob = mobUnderCursor();
    if (mob !== null) { send({ t: 'target', id: mob }); send({ t: 'chase' }); return; }   // tıkla: koş ve saldır
    const pt = groundPoint();
    if (!pt) return;
    send({ t: 'target', id: null });
    moveTo(pt.x, pt.z, true);
    holding = true;
  });
  canvas.addEventListener('pointermove', (e) => {
    lastEvent = e;
    if (holding || myId === null) return;
    aim(e);
    canvas.style.cursor = mobUnderCursor() !== null ? 'crosshair' : '';
  });
  for (const type of ['pointerup', 'pointercancel', 'blur']) addEventListener(type, () => { holding = false; });
  addEventListener('keydown', (e) => { if (/^Key[WASD]$/.test(e.code)) { pending = null; holding = false; marker.visible = false; } });
  setInterval(() => {
    if (!myState || myState.dead) { holding = false; pending = null; return; }
    if (holding && lastEvent && performance.now() - lastMoveSent >= 110) {   // basılı tut: imleci takip et
      aim(lastEvent);
      const pt = groundPoint();
      if (pt) moveTo(pt.x, pt.z, true);
    }
    if (pending && Math.hypot(myState.x - pending.x, myState.z - pending.z) <= pending.range) {
      send({ t: 'moveTo', x: myState.x, z: myState.z }); send({ t: pending.msg });
      pending = null; marker.visible = false;
    }
  }, 60);
  (function animateMarker() {
    requestAnimationFrame(animateMarker);
    if (!marker.visible) return;
    const t = (marker.userData.t = (marker.userData.t || 0) + 1 / 60);
    marker.scale.setScalar(1 + Math.max(0, 0.7 - t * 3)); markerMat.opacity = Math.max(0, 1 - t * 1.2);
    if (t > 0.85) marker.visible = false;
  })();
  // Mini haritaya tıkla: oraya yürü.
  $('minimap').addEventListener('click', (e) => {
    if (document.body.classList.contains('editing')) return;
    const r = e.currentTarget.getBoundingClientRect();
    pending = null;
    moveTo((e.clientX - r.left) / r.width * MM_HALF * 2 - MM_HALF, (e.clientY - r.top) / r.height * MM_HALF * 2 - MM_HALF, false);
  });

  // ---------- Görev takibi ----------
  let quest = null;
  function renderQuest() {
    const box = $('quest');
    if (!quest) { box.style.display = 'none'; return; }
    box.style.display = 'block';
    $('questTitle').textContent = quest.title;
    $('questText').textContent = `${quest.target} avla: ${quest.n} / ${quest.need}` + (quest.map !== currentMap ? (quest.map === 'winter' ? ' · Kış Toprakları' : ' · 1. Harita') : '');
    $('questFill').style.transform = `scaleX(${Math.min(1, quest.n / quest.need)})`;
    $('questReward').textContent = `Ödül: ${quest.exp} EXP · ${quest.coins} altın`;
  }
  function banner(title, sub) {
    const el = $('bigBanner');
    el.innerHTML = '<b></b><span></span>';
    el.firstChild.textContent = title; el.lastChild.textContent = sub;
    el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
  }
  let lastLevel = null;
  const baseMessage = ws.onmessage;
  ws.onmessage = (ev) => {
    if (ev.data.startsWith('{"t":"quest"')) {
      const m = JSON.parse(ev.data);
      if (m.done) { banner('Görev Tamamlandı', m.done); play('quest'); }
      quest = m; renderQuest(); return;
    }
    const mapBefore = currentMap;
    baseMessage(ev);
    if (ev.data.startsWith('{"t":"inv"') && lastLevel !== null) play('loot');
    if (currentMap !== mapBefore) { renderQuest(); pending = null; holding = false; }
    if (myState) {
      if (lastLevel !== null && myState.lvl > lastLevel) {
        banner('Seviye ' + myState.lvl, 'Güçlendin!'); play('level');
        const me = ents.get('p' + myId); if (me) spawnTeleportFx(me.group.position.x, me.group.position.z, 'in');
      }
      lastLevel = myState.lvl;
    }
  };
  // Görevdeki yaratıklar mini haritada sarı görünür.
  const baseMinimap = updateMinimap;
  updateMinimap = function (now) {
    const before = mmLast;
    baseMinimap(now);
    if (mmLast === before || !quest || quest.map !== currentMap) return;
    mmCtx.fillStyle = '#ffe14a';
    for (const m of lastMobs) if (m.alive && m.kind === quest.kind) { mmCtx.beginPath(); mmCtx.arc(mmX(m.x), mmY(m.z), 2.6, 0, Math.PI * 2); mmCtx.fill(); }
  };

  // ---------- Ses ayarı ----------
  const title = document.createElement('b'); title.textContent = 'Ses';
  const row = document.createElement('div'); row.className = 'row';
  const button = document.createElement('button'); button.type = 'button';
  const paint = () => { button.textContent = soundOn ? 'Açık' : 'Kapalı'; button.classList.toggle('on', soundOn); };
  button.onclick = () => { soundOn = !soundOn; store.set('sound', soundOn); paint(); };
  paint(); row.appendChild(button); $('settingsPanel').append(title, row);
})();
