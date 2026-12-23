// West 42nd and Eighth. The photo-derived faces are printed vinyl on a folded frame.
// All distances are metres. Keep the street-facing pieces in the same coordinates as the collision footprints.
import * as THREE from 'three';
import { Batch, faceFrame, worldFrame, buildMeshes } from '../buildings/batch.js';
import { makeRng } from '../../core/util.js';

const sides = ['N', 'E', 'S', 'W'];
const skins = {
  steel: 0x62626a,
  iron: 0x303139,
  coping: 0x797a79,
  shadow: 0x282a33,
  brick: 0x775456,
  mullion: 0x4a4748,
  basalt: 0x484549,
  crimson: 0x7e2836,
  brass: 0xc39e69,
  glass: 0x50606a,
  turquoise: 0x547c73,
  silver: 0x84999e,
  sandstone: 0x977b6c,
  roof: 0x515256,
};
const signBase = 10.05,
  signHeight = 12.573,
  eastWidth = 21.374,
  northWidth = 22.39;
const textureRoot = '/assets/world/port-authority/';

function canvasTexture(width, height, draw) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  draw(canvas.getContext('2d'), width, height);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function textSign(text, bg, fg) {
  return canvasTexture(768, 96, (c, w, h) => {
    c.fillStyle = bg;
    c.fillRect(0, 0, w, h);
    c.fillStyle = fg;
    c.font = 'bold 50px Helvetica, Arial, sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(text, w / 2, h / 2, w - 28);
  });
}

function windowSkin(style) {
  const palette = {
    terminal: ['#393c41', '#5a5251', '#7b716b'],
    hotel: ['#455c6d', '#86929e', '#a78b84'],
    office: ['#354e5e', '#708b9b', '#8b9fa8'],
    warm: ['#825e58', '#c0987e', '#b87866'],
  }[style];
  const rng = makeRng(501 + style.charCodeAt(0));
  const tex = canvasTexture(512, 384, (c, w, h) => {
    c.fillStyle = '#383b40';
    c.fillRect(0, 0, w, h);
    for (let y = 0; y < 4; y++)
      for (let x = 0; x < 8; x++) {
        const u = x * 64,
          v = y * 96,
          r = rng();
        const grad = c.createLinearGradient(u, v, u + 38, v + 92);
        grad.addColorStop(0, palette[r > 0.72 ? 2 : 1]);
        grad.addColorStop(0.43, palette[r > 0.6 ? 1 : 0]);
        grad.addColorStop(1, palette[0]);
        c.fillStyle = grad;
        c.fillRect(u + 2, v + 2, 61, 88);
        const blinds = r > 0.43 ? Math.floor(rng() * 40 + 8) : 0;
        c.fillStyle = 'rgba(27,29,33,.30)';
        c.fillRect(u + 2, v + 3, 60, blinds);
        c.fillStyle = 'rgba(208,205,181,.30)';
        for (let j = 3; j < blinds; j += 3) c.fillRect(u + 3, v + j, 59, 1);
        if (r > 0.74) {
          c.fillStyle = 'rgba(246,213,150,.68)';
          c.fillRect(u + 8, v + 22, 36, 2);
        }
        c.fillStyle = 'rgba(204,214,214,.47)';
        c.fillRect(u + 1, v, 1, 92);
        c.fillRect(u + 1, v + 90, 63, 1);
        c.fillStyle = '#53575a';
        c.fillRect(u, v + 92, 64, 4);
      }
  });
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

// The McGraw-Hill tower's skin, drawn here: blue-green glazed terracotta spandrels under strips of dark
// steel windows. One tile is TOWER_BAYS bays by TOWER_STOREYS storeys, so lit windows do not repeat bay by bay.
// Sizes and colours are design choices (the storey: about the tower's 148 m over its 35 storeys).
const TOWER_BAY = 4.7, TOWER_STOREY = 4.2, TOWER_BAYS = 4, TOWER_STOREYS = 8;
function towerSkin() {
  const rng = makeRng(330), bw = 128, fh = 112;   // pixels per bay and per storey (about 27 a metre)
  const lit = new Set();
  while (lit.size < 5) lit.add(Math.floor(rng() * TOWER_BAYS * 4 * TOWER_STOREYS));
  // the same drawing twice: the facade, and what of it shows by its own light at night
  const paint = (glow) => canvasTexture(bw * TOWER_BAYS, fh * TOWER_STOREYS, (c, w) => {
    for (let y = 0; y < TOWER_STOREYS; y++) {
      const v = y * fh;
      c.fillStyle = glow ? '#0d1a19' : '#4f8b86';        // spandrel
      c.fillRect(0, v, w, fh);
      c.fillStyle = glow ? '#09100f' : '#3d6f6c';        // block joints
      for (let j = 14; j < 44; j += 14) c.fillRect(0, v + j, w, 2);
      c.fillStyle = glow ? '#11211f' : '#6aa59e';        // sill
      c.fillRect(0, v + 44, w, 5);
      for (let x = 0; x < TOWER_BAYS; x++) {
        const u = x * bw;
        for (let k = 0; k < 4; k++) {                     // four lights a bay, between the piers
          const on = lit.has((y * TOWER_BAYS + x) * 4 + k);
          c.fillStyle = on ? (glow ? '#d9a560' : '#8d7a58') : glow ? '#000000' : rng() > 0.7 ? '#2b424a' : '#1e3038';
          c.fillRect(u + 10 + k * 27.5, v + 49, 25, fh - 49);
        }
        c.fillStyle = glow ? '#050a0a' : '#26332f';       // window head and transom
        c.fillRect(u + 10, v + 49, bw - 18, 4);
        c.fillRect(u + 10, v + 72, bw - 18, 2);
      }
    }
  });
  const map = paint(false), glow = paint(true);
  for (const t of [map, glow]) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return { map, glow };
}

function materials(G) {
  const mats = new Map();
  for (const [name, color] of Object.entries(skins))
    mats.set(name, new THREE.MeshStandardMaterial({ color, roughness: 0.78 }));
  // Ambient lighting is baked into the photograph. A small diffuse component accepts street shadows;
  // the emissive component keeps the printed colours visible under their dedicated floodlights at night.
  const add = (name, map, intensity = 0.28) => {
    const mat = new THREE.MeshStandardMaterial({
      map,
      color: 0xb8b8b8,
      emissive: 0xffffff,
      emissiveMap: map,
      emissiveIntensity: intensity,
      roughness: 0.87,
    });
    mats.set(name, mat);
    return mat;
  };
  for (const name of ['eighth', 'forty-second', 'awning', 'bakery-glass', 'concourse']) {
    const tex = G.assets.texture(textureRoot + name + '.webp', {
      srgb: true,
      wrap: name === 'concourse',
      aniso: 8,
    });
    add(name, tex, name === 'bakery-glass' ? 0.85 : 0.4);
  }
  const tower = towerSkin();
  add('tower-bay', tower.map, 0.15).emissiveMap = tower.glow;
  for (const style of ['terminal', 'hotel', 'office', 'warm']) add('windows-' + style, windowSkin(style), 0.22);
  for (const [key, label, bg, fg] of [
    ['terminal-sign', 'Port Authority Bus Terminal', '#263338', '#efeee5'],
    ['subway', 'Subway   42 St – Port Authority', '#15191b', '#faf9f4'],
    ['operator', 'branded cities', '#393839', '#eee2d8'],
    ['westin-sign', 'THE WESTIN', '#33343a', '#ede9dc'],
    ['eleven-sign', 'ELEVEN TIMES SQUARE', '#242b30', '#e1e4e3'],
    ['retail-sign', '661 EIGHTH AVENUE', '#252d36', '#d7eff7'],
  ])
    add(key, textSign(label, bg, fg), 0.45);
  const turn = canvasTexture(192, 216, (c, w, h) => {
    c.fillStyle = '#e4e2da';
    c.fillRect(0, 0, w, h);
    c.strokeStyle = '#262626';
    c.lineWidth = 3;
    c.strokeRect(4, 4, w - 8, h - 8);
    c.lineWidth = 12;
    c.beginPath();
    c.moveTo(59, 133);
    c.lineTo(59, 77);
    c.lineTo(117, 77);
    c.stroke();
    c.fillStyle = '#292829';
    c.beginPath();
    c.moveTo(104, 55);
    c.lineTo(139, 77);
    c.lineTo(104, 99);
    c.fill();
    c.strokeStyle = '#c72d32';
    c.lineWidth = 10;
    c.beginPath();
    c.arc(94, 86, 62, 0, Math.PI * 2);
    c.stroke();
    c.beginPath();
    c.moveTo(50, 43);
    c.lineTo(138, 132);
    c.stroke();
    c.fillStyle = '#292829';
    c.font = 'bold 22px Arial';
    c.textAlign = 'center';
    c.fillText('EXCEPT BUSES', 96, 188, 168);
  });
  add('no-right', turn, 0.3);
  mats.set('lamp', new THREE.MeshBasicMaterial({ color: 0xffeac2 }));
  G.tod.on(() => {
    const { night = 0, sunset = 0, midday = 0 } = G.tod.weights;
    for (const key of ['eighth', 'forty-second']) {
      const m = mats.get(key);
      m.emissiveIntensity = 1.04 * night + 0.72 * sunset + 0.66 * midday;
    }
    mats.get('bakery-glass').emissiveIntensity = 1.1 + 0.35 * night;
    mats.get('tower-bay').emissiveIntensity = night + 0.45 * sunset + 0.15 * midday;
  }, 'Port Authority floodlights');
  return mats;
}

function bar(b, key, a, c, width, depth = width) {
  const from = new THREE.Vector3(...a),
    to = new THREE.Vector3(...c),
    axis = to.clone().sub(from);
  const mesh = new THREE.BoxGeometry(width, axis.length(), depth);
  const matrix = new THREE.Matrix4().compose(
    from.lerp(to, 0.5),
    new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis.normalize()),
    new THREE.Vector3(1, 1, 1)
  );
  b.addGeom(key, mesh, matrix);
  mesh.dispose();
}

function cladding(batch, lot, y0, y1, skin, bay = 2.1, floor = 3.65) {
  for (const side of sides) {
    const f = faceFrame(batch, lot, side);
    const repeats =
      skin === 'tower-bay'
        ? [f.len / (TOWER_BAYS * TOWER_BAY), (y1 - y0) / (TOWER_STOREYS * TOWER_STOREY)]
        : [f.len / (8 * bay), (y1 - y0) / (4 * floor)];
    f.faceD(skin, 0, 0, f.len, y0, y1, 1, [0, 0, ...repeats]);
  }
  worldFrame(batch).faceY('roof', y1, lot.minX, lot.maxX, lot.minZ, lot.maxZ, 1);
}

function terminal(batch, lot) {
  const W = worldFrame(batch);
  W.box('shadow', lot.minX + 0.8, lot.maxX - 0.8, 0.15, 21.65, lot.minZ + 0.8, lot.maxZ - 0.8, '');
  W.faceY('roof', 22.35, lot.minX, lot.maxX, lot.minZ, lot.maxZ, 1);
  for (const side of sides) {
    const f = faceFrame(batch, lot, side),
      east = side === 'E',
      north = side === 'N',
      len = f.len;
    const front = east || north;
    const art0 = east ? len + 0.24 - eastWidth : -0.24,
      art1 = east ? len + 0.24 : northWidth - 0.24;
    const shop0 = east ? len - 21 : 0,
      shop1 = east ? len : 6;
    f.faceD('concourse', -0.48, 0, len, 4.7, 9.45, 1, [0, 0, len / 9.7, 1]);
    for (let u = 0.25; u < len; u += 1.85) f.box('mullion', u, u + 0.075, 4.68, 9.52, -0.5, -0.34);
    f.box('basalt', 0, len, 4.15, 4.78, -0.7, -0.18);
    f.box('coping', 0, len, 9.38, 9.94, -0.85, 0.2);
    for (let u = 0.4; u < len; u += 3.1) {
      const end = Math.min(len, u + 2.95);
      const bakery = front && u >= shop0 - 1 && u < shop1;
      f.faceD(bakery ? 'bakery-glass' : 'windows-terminal', -0.54, u, end, 0.34, 3.84, 1, [0, 0, 1, 1]);
      f.box('mullion', u, u + 0.11, 0.22, 4.22, -0.6, -0.38);
      f.box('mullion', u, end, 2.7, 2.78, -0.59, -0.37);
      if (bakery) f.box('brass', end - 0.23, end - 0.19, 1.0, 1.62, -0.38, -0.3);
    }
    for (let u = 3.15; u < len; u += 12.1) {
      const pos = f.world(u, 4.87, -0.04);
      const g = new THREE.CylinderGeometry(0.38, 0.47, 9.45, 12);
      batch.addGeom('brick', g, new THREE.Matrix4().makeTranslation(...pos));
      g.dispose();
      for (let y = 0.33; y < 9.55; y += 0.28) f.box('basalt', u - 0.34, u + 0.34, y, y + 0.019, 0.24, 0.33);
    }
    // The terminal's open steel screen continues past the printed wrap on both streets.
    f.faceD('windows-terminal', -0.72, 0, len, 9.92, 22.22, 1, [0, 0, len / 15, 1.4]);
    for (let u = 0; u < len; u += 3.05) {
      const u1 = Math.min(u + 3.05, len);
      if (front && u >= art0 && u1 <= art1) continue;
      f.box('steel', u, u + 0.13, 9.9, 22.42, -0.23, 0.1);
      bar(batch, 'steel', f.world(u, 10.05, -0.02), f.world(u1, 22.28, -0.02), 0.15);
      bar(batch, 'steel', f.world(u, 22.28, -0.04), f.world(u1, 10.05, -0.04), 0.12);
    }
    for (const y of [10.1, 13.95, 18.0, 22.33]) f.box('steel', 0, len, y, y + 0.11, -0.14, 0.02);
    if (!front) continue;
    // One continuous vinyl fold. The two faces meet at the projecting northeast corner.
    f.faceD(east ? 'eighth' : 'forty-second', 0.24, art0, art1, signBase, signBase + signHeight, 1);
    f.box('iron', art0, art1, signBase - 0.11, signBase, -0.02, 0.28);
    f.box('iron', art0, art1, signBase + signHeight, signBase + signHeight + 0.08, -0.02, 0.28);
    for (let u = art0 + 0.75; u < art1; u += 2.75) {
      bar(batch, 'iron', f.world(u, signBase - 0.15, 0.1), f.world(u, signBase - 0.01, 0.97), 0.055);
      f.box('steel', u - 0.19, u + 0.19, signBase - 0.06, signBase + 0.12, 0.83, 1.03, '');
      f.faceY('lamp', signBase + 0.125, u - 0.145, u + 0.145, 0.84, 1.02, 1);
    }
    f.faceD('operator', 0.23, (art0 + art1) / 2 - 0.95, (art0 + art1) / 2 + 0.95, 9.43, 9.85, 1);
    const modules = Math.round((shop1 - shop0) / 5.6);
    for (let i = 0; i < modules; i++) {
      const u = shop0 + (i * (shop1 - shop0)) / modules,
        v = shop0 + ((i + 1) * (shop1 - shop0)) / modules - 0.06;
      f.quadN('awning', [u, 3.14, 1.25], [v, 3.14, 1.25], [v, 4.38, -0.2], [u, 4.38, -0.2]);
      f.box('crimson', u, v, 2.98, 3.16, 1.16, 1.25);
      for (let k = u + 0.18; k < v; k += 0.32) f.box('crimson', k - 0.14, k + 0.14, 2.92, 2.99, 1.17, 1.24);
    }
    // The entrance canopy projects beyond the glazed bus concourse, away from Carlo's.
    const a = east ? 1 : shop1 + 5,
      b = east ? shop0 - 2 : len - 2;
    if (b > a) {
      f.box('coping', a, b, 4.7, 4.96, -0.3, 2.3);
      for (let u = a; u + 2.9 < b; u += 3) {
        bar(batch, 'steel', f.world(u, 4.05, 2.28), f.world(u + 1.5, 4.7, 2.28), 0.09);
        bar(batch, 'steel', f.world(u + 1.5, 4.7, 2.28), f.world(u + 3, 4.05, 2.28), 0.09);
      }
      f.box('steel', a, b, 4.0, 4.09, 2.2, 2.34);
      f.faceD('terminal-sign', -0.3, a + 1, Math.min(a + 12, b), 3.1, 4.05, 1);
    }
  }
  const cx = lot.maxX - 16,
    cz = lot.minZ + 27;
  W.box('roof', cx - 9, cx + 9, 22.3, 23.85, cz - 6, cz + 6, '');
  for (let y = 22.46; y < 24; y += 0.32)
    W.box('iron', cx - 9.15, cx + 9.15, y, y + 0.09, cz - 6.15, cz + 6.15, '');
}

function inset(lot, x, z = x) {
  return { ...lot, minX: lot.minX + x, maxX: lot.maxX - x, minZ: lot.minZ + z, maxZ: lot.maxZ - z };
}

function neighbours(batch, lot) {
  const w = worldFrame(batch),
    id = lot.custom;
  if (id === 'terminal_south') {
    cladding(batch, lot, 0.15, 20, 'windows-terminal');
    for (const side of ['N', 'E']) {
      const f = faceFrame(batch, lot, side);
      for (let u = 0; u < f.len; u += 7) {
        f.box('steel', u, u + 0.24, 0.3, 20, 0, 0.25);
        bar(batch, 'steel', f.world(u, 6, 0.12), f.world(Math.min(f.len, u + 7), 18, 0.12), 0.24);
      }
    }
    return;
  }
  if (id === 'mcgraw_hill') {
    const podium = { ...lot, maxZ: lot.minZ + 38 };
    cladding(batch, lot, 0.16, 15, 'tower-bay');
    let body = podium,
      base = 15;
    for (const [top, dx, dz] of [
      [28, 1, 1],
      [48, 0.45, 3.5],
      [72, 0.45, 3.8],
      [97, 1.3, 3.0],
      [126, 2.5, 3.8],
      [145, 3.1, 2.7],
    ]) {
      cladding(batch, body, base, top, 'tower-bay');
      w.box(
        'turquoise',
        body.minX - 0.17,
        body.maxX + 0.17,
        top - 0.4,
        top,
        body.minZ - 0.17,
        body.maxZ + 0.17,
        ''
      );
      body = inset(body, dx, dz);
      base = top;
    }
    cladding(batch, body, base, 148, 'tower-bay');
    return;
  }
  const hotel = id === 'westin',
    retail = id === '661_eighth';
  const podium = retail ? 11 : hotel ? 18 : 20;
  cladding(batch, lot, 0.15, podium, 'windows-' + (retail ? 'terminal' : 'office'));
  for (const side of sides) {
    const f = faceFrame(batch, lot, side);
    for (let u = 0.2; u < f.len; u += 3.55) f.box('silver', u, u + 0.12, 0.18, podium, 0, 0.12);
    const label = retail ? 'retail-sign' : hotel ? 'westin-sign' : 'eleven-sign';
    f.faceD(label, 0.14, 0.35, f.len - 0.35, 3.7, 4.8, 1);
    f.box('iron', 0.05, f.len - 0.05, 3.52, 3.67, 0.06, 0.55);
  }
  if (retail) return;
  let body = inset(lot, hotel ? 2 : 1.6, hotel ? 3 : 2.2);
  cladding(batch, body, podium, lot.height - 18, 'windows-' + (hotel ? 'warm' : 'office'));
  if (hotel) {
    // The hotel's west and south walls change from blue glass to warm panels across a sweeping diagonal.
    for (const side of ['W', 'S']) {
      const f = faceFrame(batch, body, side);
      for (let y = podium; y < lot.height - 18; y += 3.7) {
        const u = f.len * (0.12 + 0.73 * ((y - podium) / (lot.height - 18 - podium)) ** 0.72);
        f.faceD('windows-hotel', 0.04, 0, u, y, Math.min(y + 3.7, lot.height - 18), 1, [
          0,
          y / 14.8,
          u / 16,
          (y + 3.7) / 14.8,
        ]);
        f.box('silver', u, u + 0.1, y, Math.min(y + 3.7, lot.height - 18), 0.05, 0.14);
      }
    }
  } else {
    for (const side of ['N', 'W']) {
      const f = faceFrame(batch, body, side);
      for (let u = 0; u < f.len; u += 2.7) f.box('silver', u, u + 0.1, podium, lot.height - 18, 0, 0.17);
    }
  }
  body = inset(body, 1.4, 2.2);
  cladding(batch, body, lot.height - 18, lot.height, 'windows-' + (hotel ? 'hotel' : 'office'));
}

export function addPortAuthority(G, parent) {
  const lots = G.level.lots.filter((l) =>
    ['port_authority', 'mcgraw_hill', '661_eighth', 'westin', 'eleven_times_square', 'terminal_south'].includes(
      l.custom
    )
  );
  if (!lots.length) return;
  const mats = materials(G);
  for (const lot of lots) {
    const batch = new Batch(),
      group = new THREE.Group();
    group.name = lot.id;
    group.position.y = lot.grade ?? 0;
    if (lot.custom === 'port_authority') {
      terminal(batch, lot);
      const signals = G.street?.signals?.find((s) => s.terminal);
      for (const p of signals?.turnPlates || []) {
        const a = 0.48,
          b = 0.54,
          right = [p.fz, -p.fx];
        const point = (u, v, d) => [p.x + right[0] * u + p.fx * d, p.y - group.position.y + v, p.z + right[1] * u + p.fz * d];
        const frame = worldFrame(batch);
        frame.quadN('no-right', point(-a, -b, 0.01), point(a, -b, 0.01), point(a, b, 0.01), point(-a, b, 0.01));
        frame.quadN('steel', point(a, -b, -0.01), point(-a, -b, -0.01), point(-a, b, -0.01), point(a, b, -0.01));
      }
      // This line is separate from the printed image and has parallax as the player crosses the street.
      const x = lot.maxX,
        z = lot.minZ;
      const cable = [
        [x + 13, 7.9, z + 37],
        [x + 12, 8.7, z + 20],
        [x + 12, 10.1, z + 6],
        [x + 14, 12.3, z - 9],
        [x + 19, 15.8, z - 28],
      ];
      for (let i = 1; i < cable.length; i++) bar(batch, 'iron', cable[i - 1], cable[i], 0.03);
    } else neighbours(batch, lot);
    if (lot.footing != null) for (const side of sides) {
      const frame = faceFrame(batch, lot, side);
      frame.faceD('basalt', 0, 0, frame.len, lot.footing - group.position.y, 0);
    }
    buildMeshes(
      batch,
      (key) => ({ material: mats.get(key), cast: skins[key] !== undefined, receive: true }),
      group,
      lot.id
    );
    G.collision.addBox({
      minX: lot.minX,
      maxX: lot.maxX,
      minZ: lot.minZ,
      maxZ: lot.maxZ,
      y0: lot.footing ?? 0,
      y1: lot.height + group.position.y,
      tag: 'building',
      ref: lot,
    });
    parent.add(group);
  }
}
