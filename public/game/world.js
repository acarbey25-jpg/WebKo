// Dünya süslemeleri: evler, çeşme, pazar tezgâhı, yollar, av bölgesi tabelaları, çiçekler.
(function () {
  const bakedMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const put = (parent, parts, x, z, ry) => {
    const m = new THREE.Mesh(WK_MODELS.bake(parts), bakedMat);
    m.position.set(x, 0, z); m.rotation.y = ry || 0; parent.add(m); return m;
  };
  const Q = Math.PI / 4;

  function house(x, z, ry, roof) {
    const pyramid = (y, w, h) => ['cone', roof, [0, y, 0], [w, h, w], [0, Q / 2, 0]];
    const win = (px) => [['box', 0x4a2f1d, [px, 1.45, 2.01], [0.86, 0.86, 0.08]], ['box', 0xffc766, [px, 1.45, 2.05], [0.64, 0.64, 0.06]], ['box', 0x4a2f1d, [px, 1.45, 2.09], [0.07, 0.66, 0.03]]];
    put(mainWorld, [
      ['box', 0x6d6770, [0, 0.25, 0], [4.4, 0.5, 4.2]], ['box', 0xcdb992, [0, 1.55, 0], [4.0, 2.2, 3.9]],
      ...[-1.95, 1.95].flatMap((px) => [['box', 0x5b3b24, [px, 1.55, 1.92], [0.22, 2.25, 0.2]], ['box', 0x5b3b24, [px, 1.55, -1.92], [0.22, 2.25, 0.2]]]),
      ['box', 0x5b3b24, [0, 2.62, 0], [4.25, 0.18, 4.15]],
      pyramid(3.75, 3.35, 2.15), ['box', 0x6d6770, [1.2, 4.0, -0.6], [0.5, 1.3, 0.5]],
      ['box', 0x4a2f1d, [0, 1.05, 2.0], [0.96, 1.6, 0.1]], ['ball', 0xe0b04a, [0.28, 1.0, 2.08], [0.06, 0.06, 0.04]],
      ...win(-1.25), ...win(1.25),
    ], x, z, ry);
  }
  // Konum ve yarıçaplar server.js içindeki OBSTACLES ile aynı olmalı.
  house(-16, 37, Math.PI / 2, 0x8c3b34);
  house(17, 41, -Math.PI / 2, 0x3d5a86);
  house(-14, 47, Math.PI * 0.75, 0x4f6d3d);
  house(14, 48, -Math.PI * 0.75, 0x7a4a7e);
  put(mainWorld, [
    ['cyl', 0x8a8494, [0, 0.28, 0], [1.6, 0.56, 1.6]], ['cyl', 0x3f8fc4, [0, 0.58, 0], [1.38, 0.05, 1.38]],
    ['cyl', 0x8a8494, [0, 1.0, 0], [0.28, 1.0, 0.28]], ['cyl', 0xa49db0, [0, 1.52, 0], [0.7, 0.16, 0.7]],
    ['cyl', 0x6fc0e8, [0, 1.62, 0], [0.56, 0.04, 0.56]], ['rock', 0xd7ab4a, [0, 1.92, 0], [0.2, 0.3, 0.2]],
  ], 0, 45);
  put(mainWorld, [
    ['box', 0x6b4527, [0, 0.55, 0], [2.0, 0.14, 0.9]],
    ...[-0.95, 0.95].flatMap((px) => [['box', 0x5b3b24, [px, 1.1, -0.4], [0.12, 2.2, 0.12]], ['box', 0x5b3b24, [px, 0.85, 0.4], [0.12, 1.7, 0.12]]]),
    ...[0, 1, 2, 3, 4].map((i) => ['box', i % 2 ? 0xe9dcc0 : 0xa8343a, [-0.88 + i * 0.44, 2.02, 0], [0.44, 0.08, 1.35], [0.34, 0, 0]]),
    ['ball', 0xd2333a, [-0.6, 0.74, 0], [0.15, 0.15, 0.15]], ['ball', 0x3f7fd4, [-0.25, 0.74, 0.1], [0.13, 0.15, 0.13]], ['box', 0xe8d7a8, [0.45, 0.68, 0], [0.5, 0.1, 0.35]],
  ], -6.3, 36.4, 0.5);

  // ---------- Av bölgeleri ----------
  function zoneSign(parent, x, z, name, levels) {
    put(parent, [['box', 0x5b3b24, [0, 0.9, 0], [0.18, 1.8, 0.18]], ['box', 0x8a6238, [0, 1.65, 0], [1.5, 0.6, 0.12]], ['box', 0xd7ab4a, [0, 1.99, 0], [1.56, 0.08, 0.16]]], x, z);
    const label = textSprite(`${name} · ${levels}`, '#ffdf9a', 7, 5.4, 1.35, 34);
    label.position.set(x, 2.75, z); parent.add(label);
  }
  // server.js içindeki MOB_ZONES ile aynı sıra.
  const ZONES = [[-30, 24], [30, 24], [-36, 0], [36, 0], [-34, -30], [-12, -38], [12, -38], [34, -30]];
  const AREAS = {
    main: { world: mainWorld, ground: 0x6a543c, path: 0x77664c, list: [['Solucan Çukuru', 'Lv 1-5'], ['Goblin Obası', 'Lv 5-10'], ['Kurt İni', 'Lv 10-15'], ['Karga Tarlası', 'Lv 15-20']] },
    winter: { world: winterWorld, ground: 0x8b8fae, path: 0x9b9ab4, list: [['Yılan Vadisi', 'Lv 15-20'], ['Ayı Mağarası', 'Lv 20-25'], ['Örümcek Yuvası', 'Lv 25-30'], ['Yarasa Harabesi', 'Lv 30-35']] },
  };
  for (const area of Object.values(AREAS)) {
    const groundMat = new THREE.MeshLambertMaterial({ color: area.ground, transparent: true, opacity: 0.62, depthWrite: false });
    const pathMat = new THREE.MeshLambertMaterial({ color: area.path, transparent: true, opacity: 0.55, depthWrite: false });
    ZONES.forEach(([x, z], i) => {
      const disc = new THREE.Mesh(new THREE.CircleGeometry(8.5, 22), groundMat);
      disc.rotation.x = -Math.PI / 2; disc.position.set(x, -0.05, z); area.world.add(disc);
      const dx = x, dz = z - 38, len = Math.hypot(dx, dz);
      if (i % 2 === 0) {
        const strip = new THREE.Mesh(new THREE.PlaneGeometry(2.2, len - 16), pathMat);
        strip.rotation.set(-Math.PI / 2, 0, Math.atan2(dx, dz)); strip.position.set(dx / 2, -0.04 + i * 0.001, 38 + dz / 2); area.world.add(strip);
      }
      const [name, levels] = area.list[Math.floor(i / 2)];
      zoneSign(area.world, x - dx / len * 9.2, z - dz / len * 9.2, name, levels);
    });
  }

  // ---------- Çiçek ve mantarlar (tek instanced mesh) ----------
  const COUNT = 420, flower = new THREE.InstancedMesh(new THREE.OctahedronGeometry(0.13, 0), new THREE.MeshLambertMaterial({ color: 0xffffff }), COUNT);
  const dummy = new THREE.Object3D(), tint = new THREE.Color(), colors = [0xffd76a, 0xe88cc4, 0xf4f1ff, 0x8fb4ff, 0xd9564a], rnd = seededRng(99);
  for (let i = 0; i < COUNT; i++) {
    const cx = (rnd() - 0.5) * 110, cz = (rnd() - 0.5) * 110, inTown = Math.hypot(cx, cz - 38) < 11;
    dummy.position.set(cx, inTown ? -2 : 0.1, cz); dummy.scale.setScalar(0.6 + rnd() * 0.8); dummy.updateMatrix();
    flower.setMatrixAt(i, dummy.matrix); flower.setColorAt(i, tint.setHex(colors[(rnd() * colors.length) | 0]));
  }
  mainWorld.add(flower);
})();
