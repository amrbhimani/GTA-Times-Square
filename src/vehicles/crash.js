// Crash feedback, on top of the physics (physics.js resolves the hit and emits 'vehicle_hit'; fx answers it with sparks and
// chips, audio with crash_light / crash_heavy). Everything here scales with the closing speed, k = 0 at 2 m/s, 1 at 24 m/s:
//   - camera shake: vehicle.shake (0..1, decays in about half a second) on both cars, and G.events 'camera_shake'
//     { amount, vehicle, pos } once per hit, for whoever owns the camera
//   - a second, bigger spark burst and debris at the contact point (fx.impact on metal), a metal crunch over the crash sound
//   - the struck car is shoved (physics does that for parked cars) and rocks on its springs: rockV / bobV kicks
//   - lamps flicker for a moment: vehicle.flicker (seconds left)
//   - light visible damage on both cars: a dark scuffed patch on the panel that was hit (at most six per car)
// A parked car hit hard enough to rock is given its own meshes first (the instanced copy cannot move on its own).
import * as THREE from 'three';

const SCUFF_MAX = 6;
let scuffGeo = null, scuffMat = null;

// Scraped paint, drawn once: streaks along the direction of the scrape where the lacquer is gone to bright bare metal,
// grey primer at their edges, a few fine dark scratches; everything else transparent (no stain, no oval).
function scrapeTexture() {
  const c = document.createElement('canvas'); c.width = 256; c.height = 96; const g = c.getContext('2d');
  g.clearRect(0, 0, 256, 96);
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);   // (fixed sequence: the same scrape every time)
  // each gouge is a bundle of fine scratches of uneven length and brightness: bare metal in the middle, primer at the edges
  for (let k = 0; k < 4; k++) {
    const y0 = 26 + k * 13 + rnd() * 6, x0 = 20 + rnd() * 60, len = 90 + rnd() * 120, n = 6 + Math.floor(rnd() * 6);
    for (let i = 0; i < n; i++) {
      const y = y0 + (rnd() - 0.5) * 7, a0 = x0 + rnd() * 30, a1 = Math.min(250, a0 + len * (0.4 + rnd() * 0.6)), core = Math.abs(y - y0) < 2.2;
      g.strokeStyle = core ? `rgba(${200 + rnd() * 40 | 0},${200 + rnd() * 40 | 0},${205 + rnd() * 40 | 0},${0.55 + rnd() * 0.4})` : `rgba(130,126,118,${0.35 + rnd() * 0.4})`;
      g.lineWidth = core ? 0.8 + rnd() * 1.6 : 0.6 + rnd(); g.beginPath(); g.moveTo(a0, y); g.lineTo(a1, y + (rnd() - 0.5) * 3); g.stroke();
    }
  }
  for (let i = 0; i < 5; i++) { const y = 15 + rnd() * 66, a0 = rnd() * 120; g.strokeStyle = 'rgba(25,22,20,0.7)'; g.lineWidth = 0.7; g.beginPath(); g.moveTo(a0, y); g.lineTo(a0 + 60 + rnd() * 120, y + (rnd() - 0.5) * 6); g.stroke(); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

const _ray = new THREE.Raycaster(), _o = new THREE.Vector3(), _d = new THREE.Vector3(), _n = new THREE.Vector3(), _z = new THREE.Vector3(0, 0, 1), _inv = new THREE.Matrix4();
// m sits on the box face, facing out: cast from 0.6 m further out back toward the car, onto the near model's panels (the
// chassis frame), and put it 4 mm off the panel it meets, facing along that panel's normal
function onPanel(v, m) {
  v.chassis.updateWorldMatrix(true, true); _inv.copy(v.chassis.matrixWorld).invert();
  _d.set(0, 0, 1).applyQuaternion(m.quaternion);                       // the box face's outward direction (chassis frame)
  _o.copy(m.position).addScaledVector(_d, 0.6).applyMatrix4(v.chassis.matrixWorld);
  _ray.set(_o, _d.clone().transformDirection(v.chassis.matrixWorld).negate()); _ray.far = 1.6;
  const vis = v.hi.visible; v.hi.visible = true;
  const hit = _ray.intersectObjects(v.hi.children.filter((o) => o.name === 'paint' || o.name.startsWith('door_')), true).find((h) => h.object.name === 'paint');
  v.hi.visible = vis;
  if (!hit) return null;
  // (on a door the scuff rides on the door: it goes into the door's own group, in that group's frame)
  const par = hit.object.parent && hit.object.parent.parent && hit.object.parent.parent.name.startsWith('door_') ? hit.object.parent : v.chassis;
  par.updateWorldMatrix(true, false); _inv.copy(par.matrixWorld).invert(); _d.transformDirection(v.chassis.matrixWorld).transformDirection(_inv);
  _n.copy(hit.face.normal).transformDirection(hit.object.matrixWorld).transformDirection(_inv);
  if (_n.dot(_d) < 0) _n.negate();
  m.position.copy(hit.point).applyMatrix4(_inv).addScaledVector(_n, 0.004);
  m.quaternion.setFromUnitVectors(_z, _n);
  return par;
}

export function installCrash(sys) {
  const G = sys.G, _p = new THREE.Vector3(), _l = new THREE.Vector3();
  scuffGeo ||= new THREE.PlaneGeometry(0.34, 0.12);
  scuffMat ||= new THREE.MeshStandardMaterial({ map: scrapeTexture(), transparent: true, alphaTest: 0.05, roughness: 0.45, metalness: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  G.render?.prewarm?.(new THREE.Mesh(scuffGeo, scuffMat));   // (its program built at load, not at the first crash)

  function scuff(v, pos, k) {
    if (!v.group || k < 0.12) return;
    v.group.updateWorldMatrix(true, false); _l.copy(pos); v.group.worldToLocal(_l);
    const W2 = v.dims.width / 2, L2 = v.dims.length / 2, m = new THREE.Mesh(scuffGeo, scuffMat);
    // on the nearest face of the body's box: a side, or the nose or tail
    if (Math.abs(_l.x) / W2 > Math.abs(_l.z) / L2) { m.position.set(Math.sign(_l.x) * (W2 + 0.004), 0.48, Math.max(-L2 + 0.4, Math.min(L2 - 0.4, _l.z))); m.rotation.y = Math.sign(_l.x) * Math.PI / 2; }
    else { m.position.set(Math.max(-W2 + 0.3, Math.min(W2 - 0.3, _l.x)), 0.42, Math.sign(_l.z) * (L2 + 0.004)); m.rotation.y = _l.z > 0 ? 0 : Math.PI; }
    // a Meshy car is no box: the scuff goes where a ray from outside toward that point meets the panel, laid flat on it
    const on = v.meshy && v.hi ? onPanel(v, m) : null;
    m.scale.set(0.6 + k * 0.7, 0.7 + k * 0.5, 1); m.rotateZ(0.12 * (v.scuffs?.length || 0) - 0.2); m.name = 'scuff'; m.renderOrder = 2;
    v.scuffs ||= []; v.scuffs.push(m); if (v.scuffs.length > SCUFF_MAX) { const old = v.scuffs.shift(); old.removeFromParent(); }
    (on || v.chassis || v.group).add(m);
  }

  function jolt(v, k, pos, side) {
    if (!v) return;
    if (v._parked && k > 0.15 && !v.built) { try { v.setDoor('L', 0.0001); v.setDoor('L', 0); } catch { /* keep it instanced */ } }
    v.shake = Math.max(v.shake || 0, k);
    v.flicker = Math.max(v.flicker || 0, k > 0.2 ? 0.25 + 0.5 * k : 0);
    v.bobV = (v.bobV || 0) - 1.4 * k; v.rockV = (v.rockV || 0) + side * 2.6 * k;
    scuff(v, pos, k);
  }

  let lastF = -1, lastPair = null;
  G.events.on('vehicle_hit', (e) => {
    if (!e || !e.vehicle || !e.pos) return;
    // a car-to-car hit is reported once for each car: answer it once
    if (e.other && G.time.frame === lastF && lastPair && lastPair.has(e.vehicle) && lastPair.has(e.other)) return;
    lastF = G.time.frame; lastPair = new Set([e.vehicle, e.other]);
    const sp = Math.abs(e.speed || 0), k = Math.min(1, Math.max(0, (sp - 2) / 22)); if (k <= 0) return;
    const v = e.vehicle; _p.copy(e.pos); if (_p.y < v.pos.y + 0.3) _p.y = v.pos.y + 0.5;
    // which way each car rocks: away from the side it was hit on
    const sideOf = (c) => { if (!c) return 1; const dx = _p.x - c.pos.x, dz = _p.z - c.pos.z; return Math.sign(dx * Math.cos(c.heading) - dz * Math.sin(c.heading)) || 1; };
    jolt(v, k, _p, -sideOf(v)); if (e.other && e.other !== v) jolt(e.other, k * 0.9, _p, -sideOf(e.other));
    G.events.emit('camera_shake', { amount: k, vehicle: v, pos: _p.clone() });
    if (k > 0.25) {
      G.fx?.impact?.(_p.clone(), (e.normal || new THREE.Vector3(0, 1, 0)).clone(), 'metal', false); // vehicle_hit already supplies the burst
      G.fx?.sparks?.(_p.clone().add(new THREE.Vector3(0, 0.15, 0)), new THREE.Vector3(0, 1, 0), Math.round(16 + 30 * k));
      G.audio?.play?.('impact_metal', { pos: _p.clone(), gain: Math.min(1, 0.4 + 0.6 * k) });
    }
  });

  // decay, run once a frame for every car that was hit
  return {
    update(dt) {
      for (const v of sys.list) {
        if (v.shake) v.shake = Math.max(0, v.shake - dt * 2);
        if (v.flicker) v.flicker = Math.max(0, v.flicker - dt);
        if (v.rockV || v.rock) { v.rockV += (-(v.rock || 0) * 140 - v.rockV * 9) * dt; v.rock = (v.rock || 0) + v.rockV * dt; v.rock = Math.max(-0.08, Math.min(0.08, v.rock)); if (Math.abs(v.rock) < 1e-4 && Math.abs(v.rockV) < 1e-3) v.rock = v.rockV = 0; }
      }
    },
  };
}
