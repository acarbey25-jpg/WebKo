// Yaratık modelleri ve karakter zırhları. Her hareketli parça, köşe renkli TEK geometriye
// "pişirilir": görünüm zengin, maliyet düşük (parça başına 1 draw call, geometri türler arası ortak).
(function () {
  const G = {
    ball: new THREE.SphereGeometry(1, 14, 10),
    box: new THREE.BoxGeometry(1, 1, 1),
    cone: new THREE.ConeGeometry(1, 1, 8),
    spike: new THREE.ConeGeometry(1, 1, 5),
    cyl: new THREE.CylinderGeometry(1, 1, 1, 10),
    taper: new THREE.CylinderGeometry(0.62, 1, 1, 10),
    rock: new THREE.DodecahedronGeometry(1, 0),
  };
  const dummy = new THREE.Object3D(), color = new THREE.Color(), nm = new THREE.Matrix3(), v = new THREE.Vector3();
  // parça: [şekil, renk, konum, ölçek, dönüş?]
  function bake(list) {
    const pos = [], nor = [], col = [];
    for (const [shape, c, p, s, r] of list) {
      const src = G[shape].index ? G[shape].toNonIndexed() : G[shape];
      dummy.position.set(...p); dummy.scale.set(...s); dummy.rotation.set(...(r || [0, 0, 0])); dummy.updateMatrix();
      nm.getNormalMatrix(dummy.matrix); color.setHex(c);
      const P = src.attributes.position, N = src.attributes.normal;
      for (let i = 0; i < P.count; i++) {
        v.fromBufferAttribute(P, i).applyMatrix4(dummy.matrix);
        // Alt taraflar hafif koyu: düz renk yerine hacim hissi.
        const shade = 0.82 + Math.max(0, Math.min(0.26, v.y * 0.16));
        pos.push(v.x, v.y, v.z); col.push(color.r * shade, color.g * shade, color.b * shade);
        v.fromBufferAttribute(N, i).applyMatrix3(nm).normalize(); nor.push(v.x, v.y, v.z);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.computeBoundingSphere();
    return g;
  }
  const cache = {};
  const geo = (key, make) => cache[key] || (cache[key] = bake(make()));
  const both = (f) => [...f(-1), ...f(1)];

  function rig(kind) {
    const model = new THREE.Group();
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    const glowMat = new THREE.MeshBasicMaterial({ vertexColors: true });
    const part = (name, parent, p, make, glow) => {
      const m = new THREE.Mesh(geo(kind + ':' + name.replace(/\d+$/, ''), make), glow ? glowMat : mat);
      m.position.set(...p); parent.add(m); return m;
    };
    return { model, mat, part };
  }

  const BUILD = {
    worm(R) {
      const segs = [];
      for (let i = 0; i < 6; i++) {
        const r = 0.34 - i * 0.034;
        segs.push(R.part('seg' + i, R.model, [0, r * 0.9, 0.5 - i * 0.3], () => [
          ['ball', 0xc9825f, [0, 0, 0], [0.31, 0.29, 0.26]], ['ball', 0xe8b58c, [0, -0.09, 0.02], [0.27, 0.2, 0.22]],
          ['spike', 0x6b3a2a, [0, 0.28, 0], [0.06, 0.16, 0.06]]]));
        segs[i].scale.setScalar(r / 0.31);
      }
      R.part('head', segs[0], [0, 0.06, 0.18], () => [
        ['ball', 0x3a120e, [0, -0.04, 0.12], [0.17, 0.14, 0.08]],
        ...both((s) => [['spike', 0xf4e9c8, [s * 0.11, -0.02, 0.2], [0.035, 0.18, 0.035], [1.5, 0, s * 0.5]], ['ball', 0x151010, [s * 0.14, 0.17, 0.08], [0.055, 0.055, 0.055]]])]);
      return { height: 1.0, anim(t, moving) {
        const sp = moving ? 9 : 2.5, a = moving ? 0.13 : 0.05;
        segs.forEach((s, i) => { s.position.y = (0.34 - i * 0.034) * 0.9 + Math.max(0, Math.sin(t * sp - i * 0.9)) * a; s.position.x = Math.sin(t * sp * 0.5 - i * 0.7) * 0.07; });
      } };
    },
    snake(R) {
      const segs = [];
      for (let i = 0; i < 10; i++) {
        segs.push(R.part('seg' + i, R.model, [0, 0.16, 0.55 - i * 0.19], () => [
          ['ball', 0x4f8f45, [0, 0, 0], [0.17, 0.15, 0.17]], ['ball', 0xd9d27a, [0, -0.07, 0], [0.13, 0.09, 0.15]], ['rock', 0x2c5a2a, [0, 0.11, 0], [0.09, 0.06, 0.1]]]));
        segs[i].scale.setScalar(1 - i * 0.07);
      }
      const head = R.part('head', R.model, [0, 0.55, 0.72], () => [
        ['ball', 0x55984a, [0, 0, 0.06], [0.2, 0.14, 0.26]], ['ball', 0xd9d27a, [0, -0.07, 0.07], [0.15, 0.07, 0.22]],
        ['box', 0xd2333a, [0, -0.05, 0.38], [0.03, 0.012, 0.22]],
        ...both((s) => [['ball', 0xffd23a, [s * 0.12, 0.07, 0.16], [0.05, 0.05, 0.05]], ['ball', 0x100c08, [s * 0.15, 0.075, 0.19], [0.022, 0.04, 0.022]], ['spike', 0xffffff, [s * 0.07, -0.1, 0.26], [0.022, 0.12, 0.022], [Math.PI, 0, 0]]])]);
      R.part('neck', R.model, [0, 0.34, 0.62], () => [['taper', 0x4f8f45, [0, 0, 0], [0.13, 0.46, 0.13], [0.35, 0, 0]]]);
      return { height: 1.1, anim(t, moving, atk) {
        segs.forEach((s, i) => { s.position.x = Math.sin(t * (moving ? 8 : 2.2) - i * 0.75) * (moving ? 0.17 : 0.09) * Math.min(1, i / 3); });
        head.position.set(Math.sin(t * 2) * 0.04, 0.55 - atk * 0.15, 0.72 + atk * 0.45);
      } };
    },
    dog(R) {
      const FUR = 0x8d8a92, DARK = 0x45424c, LIGHT = 0xd5d0cc;
      const body = R.part('body', R.model, [0, 0.68, 0], () => [
        ['ball', FUR, [0, 0, -0.1], [0.33, 0.31, 0.6]], ['ball', FUR, [0, 0.05, 0.3], [0.37, 0.37, 0.36]], ['ball', LIGHT, [0, -0.13, 0.36], [0.26, 0.25, 0.28]],
        ...[0, 1, 2, 3, 4].map((i) => ['spike', DARK, [0, 0.36 - i * 0.025, 0.35 - i * 0.2], [0.08, 0.2, 0.08], [-0.7, 0, 0]])]);
      const head = R.part('head', body, [0, 0.27, 0.62], () => [
        ['ball', FUR, [0, 0, 0], [0.27, 0.25, 0.26]], ['taper', LIGHT, [0, -0.07, 0.27], [0.15, 0.32, 0.13], [Math.PI / 2, 0, 0]], ['ball', 0x1a1416, [0, -0.04, 0.43], [0.07, 0.06, 0.06]],
        ...both((s) => [['spike', DARK, [s * 0.17, 0.27, -0.04], [0.09, 0.25, 0.07], [0, 0, -s * 0.25]], ['ball', 0xffb52e, [s * 0.12, 0.06, 0.22], [0.045, 0.04, 0.03]], ['spike', 0xffffff, [s * 0.07, -0.17, 0.35], [0.022, 0.09, 0.022], [Math.PI, 0, 0]]])]);
      const legs = [[-1, 0.34], [1, 0.34], [-1, -0.46], [1, -0.46]].map(([s, z], i) => R.part('leg' + i, R.model, [s * 0.23, 0.62, z], () => [
        ['taper', FUR, [0, -0.17, 0], [0.12, 0.36, 0.13], [Math.PI, 0, 0]], ['cyl', DARK, [0, -0.43, 0.02], [0.065, 0.24, 0.065]], ['ball', DARK, [0, -0.56, 0.07], [0.1, 0.07, 0.14]]]));
      const tail = R.part('tail', body, [0, 0.12, -0.66], () => [['ball', FUR, [0, 0.12, -0.14], [0.11, 0.11, 0.3], [0.7, 0, 0]], ['ball', LIGHT, [0, 0.28, -0.34], [0.08, 0.08, 0.15], [0.7, 0, 0]]]);
      return { height: 1.35, anim(t, moving, atk) {
        legs.forEach((l, i) => { l.rotation.x = moving ? Math.sin(t * 12 + (i === 0 || i === 3 ? 0 : Math.PI)) * 0.6 : 0; });
        body.position.y = 0.68 + (moving ? Math.abs(Math.sin(t * 12)) * 0.07 : Math.sin(t * 2.4) * 0.012);
        body.position.z = atk * 0.3; head.rotation.x = -atk * 0.55 + Math.sin(t * 1.7) * 0.05; tail.rotation.y = Math.sin(t * 6) * 0.45;
      } };
    },
    bear(R) {
      const FUR = 0x6b4a33, DARK = 0x3e2a1d, SNOUT = 0xc29a74;
      const body = R.part('body', R.model, [0, 0.98, 0], () => [
        ['ball', FUR, [0, 0, -0.2], [0.6, 0.55, 0.72]], ['ball', FUR, [0, 0.14, 0.34], [0.66, 0.64, 0.55]], ['ball', DARK, [0, 0.5, 0.24], [0.4, 0.28, 0.4]], ['ball', DARK, [0, 0.04, -0.9], [0.14, 0.14, 0.14]]]);
      const head = R.part('head', body, [0, 0.26, 0.88], () => [
        ['ball', FUR, [0, 0, 0], [0.38, 0.35, 0.34]], ['ball', SNOUT, [0, -0.1, 0.3], [0.2, 0.17, 0.2]], ['ball', 0x1a1010, [0, -0.04, 0.5], [0.08, 0.06, 0.06]],
        ...both((s) => [['ball', DARK, [s * 0.27, 0.3, -0.02], [0.13, 0.13, 0.08]], ['ball', 0x120c0a, [s * 0.16, 0.07, 0.3], [0.045, 0.045, 0.035]]])]);
      const legs = [[-1, 0.4], [1, 0.4], [-1, -0.55], [1, -0.55]].map(([s, z], i) => R.part('leg' + i, R.model, [s * 0.38, 0.8, z], () => [
        ['taper', FUR, [0, -0.3, 0], [0.24, 0.62, 0.24], [Math.PI, 0, 0]], ['ball', DARK, [0, -0.68, 0.08], [0.21, 0.13, 0.27]],
        ...[-1, 0, 1].map((k) => ['spike', 0xe9e0cc, [k * 0.1, -0.74, 0.34], [0.03, 0.12, 0.03], [1.6, 0, 0]])]));
      return { height: 2.0, anim(t, moving, atk) {
        legs.forEach((l, i) => { l.rotation.x = moving ? Math.sin(t * 7 + (i === 0 || i === 3 ? 0 : Math.PI)) * 0.45 : 0; });
        body.rotation.x = -atk * 0.35; body.position.y = 0.98 + atk * 0.15 + Math.sin(t * 1.8) * 0.018; head.rotation.x = atk * 0.3;
        legs[0].rotation.x -= atk * 1.3; legs[1].rotation.x -= atk * 0.7;
      } };
    },
    spider(R) {
      const BODY = 0x3b2b4a, DARK = 0x1f1728;
      const body = R.part('body', R.model, [0, 0.55, 0], () => [
        ['ball', BODY, [0, 0.12, -0.46], [0.46, 0.4, 0.52]], ['ball', 0xd0304a, [0, 0.5, -0.46], [0.11, 0.05, 0.28]], ['ball', DARK, [0, 0, 0.14], [0.3, 0.22, 0.32]],
        ...both((s) => [['ball', 0xff3040, [s * 0.09, 0.1, 0.43], [0.055, 0.055, 0.04]], ['ball', 0xff3040, [s * 0.2, 0.09, 0.37], [0.033, 0.033, 0.03]], ['spike', 0xece3d0, [s * 0.09, -0.15, 0.44], [0.045, 0.22, 0.045], [Math.PI, 0, s * 0.3]]])]);
      const legs = [];
      for (const s of [-1, 1]) for (let i = 0; i < 4; i++) {
        const leg = R.part((s < 0 ? 'legL' : 'legR') + i, R.model, [s * 0.2, 0.56, 0.3 - i * 0.18], () => [
          ['cyl', BODY, [s * 0.26, 0.17, 0], [0.05, 0.66, 0.05], [0, 0, -s * 1.0]], ['taper', DARK, [s * 0.72, -0.1, 0], [0.05, 0.95, 0.05], [0, 0, s * 0.52 + Math.PI]]]);
        leg.rotation.y = s * (i - 1.5) * -0.34; leg.userData.base = leg.rotation.y; legs.push(leg);
      }
      return { height: 1.3, anim(t, moving, atk) {
        legs.forEach((l, i) => { l.rotation.y = l.userData.base + (moving ? Math.sin(t * 13 + i * 1.7) * 0.2 : Math.sin(t * 2 + i) * 0.03); });
        body.rotation.x = -atk * 0.4; body.position.z = atk * 0.3; body.position.y = 0.55 + Math.sin(t * 3) * 0.02;
      } };
    },
    crow(R) { return flyer(R, 0x2a2f45, 0x151827, 0xe8a53a, false); },
    bat(R) { return flyer(R, 0x5a3f66, 0x34223f, 0xff5a6a, true); },
    boss(R) {
      const STONE = 0x5d5a66, DARK = 0x34323d, GOLD = 0xc99a3c, FIRE = 0xff5a22;
      const hips = R.part('hips', R.model, [0, 1.25, 0], () => [['rock', DARK, [0, 0, 0], [0.55, 0.34, 0.42]], ['box', GOLD, [0, 0.12, 0], [1.0, 0.14, 0.7]], ['box', 0x7a1f24, [0, -0.42, 0.34], [0.46, 0.78, 0.08]]]);
      const torso = R.part('torso', hips, [0, 0.62, 0], () => [
        ['rock', STONE, [0, 0.14, 0], [0.9, 0.72, 0.62]], ['rock', DARK, [0, -0.28, 0], [0.55, 0.45, 0.44]],
        ...both((s) => [['rock', STONE, [s * 0.92, 0.5, 0], [0.46, 0.36, 0.46]], ['spike', GOLD, [s * 1.05, 0.92, 0], [0.14, 0.62, 0.14], [0, 0, -s * 0.45]]])]);
      R.part('core', torso, [0, 0.16, 0.6], () => [['rock', FIRE, [0, 0, 0], [0.2, 0.24, 0.12]]], true);
      const head = R.part('head', torso, [0, 0.98, 0.08], () => [
        ['rock', STONE, [0, 0, 0], [0.36, 0.36, 0.34]], ['box', GOLD, [0, 0.2, 0.06], [0.62, 0.12, 0.56]],
        ...both((s) => [['spike', 0xe8dcc0, [s * 0.38, 0.38, 0], [0.12, 0.66, 0.12], [0, 0, -s * 0.8]]])]);
      R.part('eyes', head, [0, -0.01, 0.31], () => both((s) => [['box', FIRE, [s * 0.13, 0, 0], [0.12, 0.06, 0.04]]]), true);
      const arms = [-1, 1].map((s, i) => R.part('arm' + i, torso, [s * 1.0, 0.34, 0], () => [
        ['rock', DARK, [0, -0.38, 0], [0.24, 0.46, 0.24]], ['rock', STONE, [0, -1.0, 0.06], [0.36, 0.5, 0.36]], ['box', GOLD, [0, -0.72, 0.06], [0.56, 0.12, 0.56]]]));
      const legs = [-1, 1].map((s, i) => R.part('leg' + i, R.model, [s * 0.4, 1.2, 0], () => [
        ['rock', DARK, [0, -0.34, 0], [0.28, 0.46, 0.28]], ['rock', STONE, [0, -0.92, 0.08], [0.34, 0.34, 0.46]]]));
      return { height: 3.7, anim(t, moving, atk) {
        legs.forEach((l, i) => { l.rotation.x = moving ? Math.sin(t * 5 + i * Math.PI) * 0.45 : 0; });
        arms.forEach((a, i) => { a.rotation.x = (moving ? Math.sin(t * 5 + (1 - i) * Math.PI) * 0.35 : Math.sin(t * 1.5) * 0.05) - atk * 2.3; });
        torso.rotation.x = atk * 0.25; hips.position.y = 1.25 + Math.sin(t * 1.6) * 0.03;
      } };
    },
  };

  function flyer(R, BODY, DARK, ACCENT, isBat) {
    const body = R.part('body', R.model, [0, 1.15, 0], () => [
      ['ball', BODY, [0, 0, 0], [0.24, 0.26, 0.34]], ['ball', BODY, [0, 0.22, 0.28], [0.2, 0.2, 0.2]],
      ...(isBat
        ? both((s) => [['spike', DARK, [s * 0.14, 0.48, 0.26], [0.09, 0.3, 0.06], [0, 0, -s * 0.3]], ['ball', ACCENT, [s * 0.09, 0.25, 0.46], [0.04, 0.04, 0.03]], ['spike', 0xffffff, [s * 0.05, 0.09, 0.45], [0.02, 0.08, 0.02], [Math.PI, 0, 0]]])
        : [['cone', ACCENT, [0, 0.18, 0.55], [0.08, 0.26, 0.08], [Math.PI / 2, 0, 0]], ['box', DARK, [0, 0.02, -0.48], [0.3, 0.05, 0.38], [-0.2, 0, 0]], ...both((s) => [['ball', 0xff3b30, [s * 0.14, 0.27, 0.4], [0.035, 0.035, 0.03]]])]),
      ...both((s) => [['cyl', ACCENT, [s * 0.09, -0.3, 0], [0.022, 0.18, 0.022]]])]);
    const wings = [-1, 1].map((s, i) => R.part((s < 0 ? 'wingL' : 'wingR') + i, body, [s * 0.18, 0.08, 0], () => [
      ['box', BODY, [s * 0.3, 0, 0.1], [0.56, 0.05, 0.12]], ['box', DARK, [s * 0.34, -0.01, -0.07], [0.62, 0.025, 0.3]],
      ...[0, 1, 2].map((k) => ['spike', DARK, [s * (0.42 + k * 0.2), -0.01, -0.22 - (isBat ? 0 : k * 0.02)], [0.09, 0.28, 0.015], [-Math.PI / 2, 0, s * k * 0.25]]),
      ['box', BODY, [s * 0.76, 0, 0.04], [0.42, 0.035, 0.07], [0, s * 0.35, 0]]]));
    return { height: 1.8, anim(t, moving, atk) {
      const flap = Math.sin(t * (isBat ? 13 : 9));
      wings.forEach((w, i) => { w.rotation.z = (i ? 1 : -1) * flap * 0.7; });
      body.position.y = 1.15 + Math.sin(t * 2.6) * 0.14 - flap * 0.05 - atk * 0.45; body.position.z = atk * 0.45; body.rotation.x = atk * 0.5;
    } };
  }

  // Goblin dışındaki yaratıklar. Dönen yapı createEnt'in beklediği { model, parts } biçimindedir.
  function creature(kind) {
    if (!BUILD[kind]) return null;
    const R = rig(kind), info = BUILD[kind](R);
    return { model: R.model, parts: { creature: info, flashMats: [R.mat], skinMat: R.mat, chestY: info.height * 0.55 } };
  }

  // İnsansı karakterlere sınıfa göre zırh, başlık ve pelerin. Zırh rengi mevcut materyallerden
  // geldiği için takılan eşyanın nadirlik rengi bu parçalara da yansır.
  function dressHuman(built, classType) {
    const P = built.parts, S = P.S, mm = P.mm;
    const L = (c) => { const m = new THREE.MeshLambertMaterial({ color: c }); P.mats.push(m); return m; };
    const gold = L(0xd7ab4a), steel = L(0xaab4c4), dark = L(0x2b2530);
    const add = (parent, shape, material, pos, scale, rot) => {
      const m = new THREE.Mesh(G[shape].clone(), material);
      m.position.set(...pos.map((n) => n * S)); m.scale.set(...scale.map((n) => n * S));
      if (rot) m.rotation.set(...rot);
      parent.add(m); return m;
    };
    const cape = (c) => {
      const g = new THREE.CylinderGeometry(0.2 * S, 0.36 * S, 0.95 * S, 12, 1, true, Math.PI * 0.68, Math.PI * 0.64);
      const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: c, side: THREE.DoubleSide }));
      m.position.set(0, 0.12 * S, -0.02 * S); P.spine.add(m);
    };
    const HR = 0.155, hy = HR * 0.95;
    for (const s of [-1, 1]) {
      const arm = P[s > 0 ? 'armL' : 'armR'], shin = P[s > 0 ? 'shinL' : 'shinR'];
      if (classType === 'warrior') {
        add(arm, 'ball', mm.sleeve, [s * 0.035, 0.025, 0], [0.14, 0.11, 0.14]);
        add(arm, 'cyl', gold, [s * 0.035, -0.035, 0], [0.138, 0.025, 0.138]);
        add(arm, 'spike', steel, [s * 0.1, 0.13, 0], [0.035, 0.12, 0.035], [0, 0, -s * 0.6]);
        add(shin, 'ball', steel, [0, -0.01, 0.055], [0.075, 0.085, 0.06]);
      } else add(arm, 'ball', mm.sleeve, [s * 0.02, 0.01, 0], [0.1, 0.075, 0.1]);
    }
    add(P.spine, 'cyl', gold, [0, 0.015, 0], [0.202, 0.035, 0.165]);
    add(P.hips, 'box', mm.torso, [0, -0.16, 0.17], [0.15, 0.32, 0.025]);
    if (classType === 'warrior') {
      add(P.spine, 'ball', mm.torso, [0, 0.46, 0.04], [0.235, 0.17, 0.15]);
      add(P.spine, 'box', gold, [0, 0.46, 0.19], [0.035, 0.24, 0.02]);
      add(P.head, 'ball', steel, [0, hy + 0.065, -0.012], [HR * 1.13, HR * 0.86, HR * 1.17]);
      add(P.head, 'box', gold, [0, hy + 0.075, HR * 1.12], [0.26, 0.032, 0.03]);
      add(P.head, 'box', mm.torso, [0, hy + 0.215, -0.04], [0.04, 0.1, 0.26]);
      cape(0x8d1f2b);
    } else if (classType === 'mage') {
      add(P.head, 'cyl', mm.torso, [0, hy + 0.11, -0.01], [0.29, 0.022, 0.29]);
      add(P.head, 'cone', mm.torso, [0, hy + 0.31, -0.045], [0.165, 0.42, 0.165], [-0.22, 0, 0]);
      add(P.head, 'cyl', gold, [0, hy + 0.14, -0.012], [0.163, 0.035, 0.163]);
      add(P.hips, 'taper', mm.torso, [0, -0.34, 0], [0.33, 0.74, 0.29]);
      cape(0x2e2478);
    } else if (classType === 'priest') {
      add(P.spine, 'box', gold, [0, 0.36, 0.17], [0.085, 0.46, 0.02]);
      add(P.spine, 'ball', gold, [0, 0.47, 0.18], [0.06, 0.06, 0.03]);
      cape(0xd9c68a);
    } else {
      add(P.head, 'cone', dark, [0, hy + 0.13, -0.05], [0.19, 0.26, 0.2], [-0.4, 0, 0]);
      cape(0x2f5236);
    }
  }

  window.WK_MODELS = { creature, dressHuman, bake };
})();
