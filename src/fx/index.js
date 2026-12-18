// fx: gunfire, impacts, sparks, smoke, wet-road spray and the "just after rain" weather.
// Interface: docs/CONTRACT.md section 5. Continuous effects use the fixed-size
// particle and ambient buffers. Nearby bursts can also use Effekseer.
import * as THREE from 'three';
import { makeAccents } from './effekseer.js';
import { makeStreetFX } from './street.js';
import { makeShared } from './shared.js';
import { makeParticles, F, SHAPE, ORIENT } from './particles.js';
import { makeAmbient } from './ambient.js';
import { makeRain } from './rain.js';
import { makeDecals, DECAL } from './decals.js';
import { placeLevelWeather, nearestWall } from './weather.js';

const BEAM_LEN = 8, BEAM_W = 1.1, BEAM_GAIN = 0.09;    // the lit air in front of a headlamp: metres long, half-width at the far end, brightness

export async function create(G, opts = {}) {
  const shared = makeShared(G);
  const P = makeParticles(G, shared, opts.capacity || 3072);
  const A = makeAmbient(G, shared);
  const D = makeDecals(G, shared);
  const S = P.S;
  const group = new THREE.Group(); group.name = 'fx';
  group.add(D.mesh, A.mesh, P.mesh);
  G.scene.add(group);

  const rnd = G.rng.fork('fx-sim');
  const _p = new THREE.Vector3(), _d = new THREE.Vector3(), _q = new THREE.Vector3(), _t = new THREE.Vector3(), _b = new THREE.Vector3(), _v = new THREE.Vector3();
  let ground = (x, z) => (G.groundY ? G.groundY(x, z) : 0);

  // ---- input helpers --------------------------------------------------------------------------
  function rd(v, out) {
    if (!v) return false;
    if (typeof v.x === 'number') out.set(v.x, v.y, v.z || 0);
    else if (typeof v[0] === 'number') out.set(v[0], v[1], v[2] || 0);
    else return false;
    return Number.isFinite(out.x + out.y + out.z);
  }
  function rdDir(v, out, fx = 0, fy = 1, fz = 0) {
    if (!rd(v, out) || out.lengthSq() < 1e-10) out.set(fx, fy, fz);
    return out.normalize();
  }
  function basis(n) {                                   // fills _t, _b perpendicular to n
    if (Math.abs(n.y) > 0.99) _t.set(1, 0, 0); else _t.set(0, 1, 0);
    _t.cross(n).normalize(); _b.crossVectors(n, _t);
  }
  // random unit direction within `spread` radians of n (basis() must have been called); result in _v
  function cone(n, spread) {
    const th = spread * Math.sqrt(rnd()), ph = rnd() * 6.2832, s = Math.sin(th), c = Math.cos(th), cp = Math.cos(ph) * s, sp = Math.sin(ph) * s;
    return _v.set(n.x * c + _t.x * cp + _b.x * sp, n.y * c + _t.y * cp + _b.y * sp, n.z * c + _t.z * cp + _b.z * sp);
  }
  const camDist2 = (x, y, z) => { const c = G.camera.position; return (c.x - x) * (c.x - x) + (c.y - y) * (c.y - y) + (c.z - z) * (c.z - z); };
  const tooFar = (x, y, z, d) => camDist2(x, y, z) > d * d;

  // ---- soft meeting with walls ----------------------------------------------------------------
  // There is no scene depth to read, so smoke is told which wall it is next to instead: each
  // effect looks up the nearest building face once (level data, real level only) and every puff
  // it emits fades out across that plane. Impacts already know their plane and set it themselves.
  const levelMode = opts.ambient ?? !G.params.show;
  const wall = new Float32Array([0, 0, 0, 1e4]);
  function noWall() { wall[0] = 0; wall[1] = 0; wall[2] = 0; wall[3] = 1e4; }
  function wallAt(x, z) {
    noWall();
    if (!levelMode) return;
    const w = nearestWall(G.level, x, z);
    if (w && !w.inside && w.d < 3) { wall[0] = w.nx; wall[2] = w.nz; wall[3] = -(w.nx * w.wx + w.nz * w.wz); }
  }

  // ---- particle recipes -----------------------------------------------------------------------
  function puff(x, y, z, vx, vy, vz, life, s0, s1, r, g, b, a) {
    const o = P.add(x, y, z, vx, vy, vz, life, s0, s1, r, g, b, a, SHAPE.PUFF, ORIENT.FACE);
    if (o < 0) return o;
    S[o + F.SEED] = rnd(); S[o + F.ROT] = rnd() * 6.283; S[o + F.ROTV] = (rnd() - 0.5) * 1.4;
    S[o + F.FADEIN] = 0.1; S[o + F.SOFT] = 0.7; S[o + F.AOUT] = 1.5; S[o + F.DRAG] = 2.2; S[o + F.WINDK] = 0.8;
    S[o + F.ER0] = 0.12; S[o + F.ER1] = 0.7;
    S[o + F.PNX] = wall[0]; S[o + F.PNY] = wall[1]; S[o + F.PNZ] = wall[2]; S[o + F.PND] = wall[3];
    return o;
  }
  function spark(x, y, z, vx, vy, vz, life, w, floorY, bright) {
    const o = P.add(x, y, z, vx, vy, vz, life, w, w * 0.6, 14 * bright, 6.4 * bright, 1.9 * bright, 1, SHAPE.DOT, ORIENT.STRETCH);
    if (o < 0) return o;
    S[o + F.EMIS] = 1; S[o + F.ADD] = 1; S[o + F.GRAV] = 9.8; S[o + F.DRAG] = 0.6; S[o + F.STRETCH] = 0.016; S[o + F.COOL] = 0.85;
    S[o + F.FLOOR] = floorY; S[o + F.BOUNCE] = 0.42; S[o + F.AOUT] = 0.6; S[o + F.SEED] = rnd();
    return o;
  }
  function droplet(x, y, z, vx, vy, vz, life, w, floorY, a) {
    const o = P.add(x, y, z, vx, vy, vz, life, w, w, 0.8, 0.86, 0.95, a, SHAPE.DOT, ORIENT.STRETCH);
    if (o < 0) return o;
    S[o + F.ADD] = 1; S[o + F.GRAV] = 9.8; S[o + F.DRAG] = 0.5; S[o + F.STRETCH] = 0.014; S[o + F.FLOOR] = floorY; S[o + F.BOUNCE] = 0;
    S[o + F.AOUT] = 0.4; S[o + F.SEED] = rnd();
    return o;
  }
  function chip(x, y, z, vx, vy, vz, life, s, r, g, b, floorY, glint) {
    const o = P.add(x, y, z, vx, vy, vz, life, s, s, r, g, b, 1, SHAPE.CHIP, ORIENT.FACE);
    if (o < 0) return o;
    S[o + F.GRAV] = 9.8; S[o + F.DRAG] = 0.4; S[o + F.FLOOR] = floorY; S[o + F.BOUNCE] = 0.3; S[o + F.ROT] = rnd() * 6.283; S[o + F.ROTV] = (rnd() - 0.5) * 30;
    S[o + F.AOUT] = 0.3; S[o + F.SEED] = rnd(); S[o + F.GLINT] = glint; S[o + F.ADD] = glint > 0 ? 0.85 : 0;
    S[o + F.AX] = 0.6 + 0.8 * rnd(); S[o + F.AY] = 0.5 + 0.7 * rnd();
    return o;
  }
  function ring(x, y, z, nx, ny, nz, life, s0, s1, a, delay) {
    const o = P.add(x, y, z, 0, 0, 0, life, s0, s1, 0.85, 0.9, 0.98, a, SHAPE.RING, ORIENT.PLANE);
    if (o < 0) return o;
    S[o + F.AX] = nx; S[o + F.AY] = ny; S[o + F.AZ] = nz; S[o + F.ADD] = 0.8; S[o + F.SEED] = rnd(); S[o + F.AOUT] = 1.2; S[o + F.FADEIN] = 0.08;
    S[o + F.ROT] = rnd() * 6.283; S[o + F.AGE] = -(delay || 0); S[o + F.EMIS] = -0.9;      // lit as water: never a white-hot hoop under a headlamp
    return o;
  }

  // ---- pooled flash lights --------------------------------------------------------------------
  const flashes = [];
  if (G.render && G.render.addLight) {
    for (let i = 0; i < 4; i++) {
      try { flashes.push({ h: G.render.addLight({ type: 'point', pos: [0, -50, 0], color: 0xffb060, intensity: 0, distance: 18, on: false }), t: 0, life: 0, peak: 0 }); } catch (e) { /* no lights: effects still draw */ }
    }
  }
  let flashI = 0;
  function flashLight(x, y, z, color, intensity, life) {
    if (!flashes.length) return;
    const f = flashes[flashI]; flashI = (flashI + 1) % flashes.length;
    f.h.pos.set(x, y, z); f.h.color.set(color); f.h.intensity = intensity; f.h.on = true; f.t = 0; f.life = life; f.peak = intensity;
  }

  const enabled = G.params.vfx === '1' || G.params.vfx === 'lite' ||
    (!G.testMode && G.params.vfx !== '0' && G.params.stream !== '0');
  const accents = enabled && G.params.vfx !== 'lite' && G.render?.kind === 'full'
    ? makeAccents(G, G.quality.name === 'low' ? 3 : 6) : null;
  const street = enabled ? makeStreetFX(G,P,{
    puff, spark, chip, droplet, ring, ground:(x,z)=>ground(x,z), noWall, flashLight, tooFar,
  },accents) : null;

  // ---- gunfire --------------------------------------------------------------------------------
  function muzzleFlash(pos, dir) {
    if (!rd(pos, _p)) return; rdDir(dir, _d, 0, 0, 1);
    if (tooFar(_p.x, _p.y, _p.z, 160)) return;
    const x = _p.x, y = _p.y, z = _p.z, dx = _d.x, dy = _d.y, dz = _d.z;
    wallAt(x, z);
    if (accents && !tooFar(x,y,z,32)) accents.burst(x+dx*.22,y+dy*.22,z+dz*.22,.045,G.time.frame);
    // 1100 bleached anything within a couple of metres (a car beside the shooter went pale for the frame, even at
    // midday where the sun runs at about 28); 140 still lights the shooter and nearby walls at night
    flashLight(x + dx * 0.35, y + dy * 0.35 + 0.05, z + dz * 0.35, 0xffb468, 140, 0.07);
    let o = P.add(x + dx * 0.07, y + dy * 0.07, z + dz * 0.07, dx, dy, dz, 0.05, 0.15, 0.24, 9, 5.4, 2.0, 1, SHAPE.STAR, ORIENT.FACE);
    if (o >= 0) { S[o + F.EMIS] = 1; S[o + F.ADD] = 1; S[o + F.SEED] = rnd(); S[o + F.ROT] = rnd() * 6.283; S[o + F.AOUT] = 0.5; S[o + F.SPOW] = 1; }
    o = P.add(x + dx * 0.17, y + dy * 0.17, z + dz * 0.17, dx * 5, dy * 5, dz * 5, 0.045, 0.06, 0.035, 10, 6.2, 2.4, 1, SHAPE.DOT, ORIENT.STRETCH);
    if (o >= 0) { S[o + F.EMIS] = 1; S[o + F.ADD] = 1; S[o + F.STRETCH] = 0.034; S[o + F.AOUT] = 0.5; }
    o = P.add(x + dx * 0.1, y + dy * 0.1, z + dz * 0.1, 0, 0, 0, 0.065, 0.5, 0.75, 1.5, 0.75, 0.26, 0.5, SHAPE.DOT, ORIENT.FACE);
    if (o >= 0) { S[o + F.EMIS] = 1; S[o + F.ADD] = 1; S[o + F.AOUT] = 1; }
    basis(_d);
    for (let i = 0; i < 4; i++) {
      cone(_d, 0.35); const sp = 9 + 16 * rnd();
      o = spark(x + dx * 0.1, y + dy * 0.1, z + dz * 0.1, _v.x * sp, _v.y * sp, _v.z * sp, 0.06 + 0.1 * rnd(), 0.004, -1e4, 0.8);
      if (o >= 0) S[o + F.BOUNCE] = -1;
    }
    for (let i = 0; i < 3; i++) {
      cone(_d, 0.3); const sp = 0.8 + 2.2 * rnd();
      o = puff(x + dx * 0.08, y + dy * 0.08, z + dz * 0.08, _v.x * sp, _v.y * sp + 0.25, _v.z * sp, 0.9 + 0.8 * rnd(), 0.035, 0.26 + 0.14 * rnd(), 0.7, 0.7, 0.72, 0.2);
      if (o >= 0) { S[o + F.DRAG] = 3.2; S[o + F.SOFT] = 0.6; S[o + F.ER0] = 0.2; }
    }
  }

  function tracer(from, to) {
    if (!rd(from, _p) || !rd(to, _q)) return;
    _d.subVectors(_q, _p); const dist = _d.length(); if (dist < 2.5) return; _d.multiplyScalar(1 / dist);
    const half = Math.min(4.5, dist * 0.3), speed = 300, life = Math.max(0.034, (dist - 2 * half) / speed), sp = (dist - 2 * half) / life;
    const o = P.add(_p.x + _d.x * half, _p.y + _d.y * half, _p.z + _d.z * half, _d.x * sp, _d.y * sp, _d.z * sp, life, 0.009, 0.009, 2.6, 1.9, 1.05, 0.5, SHAPE.DOT, ORIENT.STRETCH);
    if (o >= 0) { S[o + F.EMIS] = 1; S[o + F.ADD] = 1; S[o + F.STRETCH] = half / sp; S[o + F.AOUT] = 0.3; }
  }

  // ---- impacts --------------------------------------------------------------------------------
  const recent = new Float32Array(8 * 4); let recentI = 0;       // x, y, z, frame: suppresses event + call doubles
  function isRepeat(x, y, z) {
    const fr = G.time.frame;
    for (let i = 0; i < 8; i++) { const o = i * 4; if (recent[o + 3] === fr && Math.abs(recent[o] - x) + Math.abs(recent[o + 1] - y) + Math.abs(recent[o + 2] - z) < 0.02) return true; }
    const o = recentI * 4; recentI = (recentI + 1) % 8; recent[o] = x; recent[o + 1] = y; recent[o + 2] = z; recent[o + 3] = fr;
    return false;
  }
  // Decals live in world space and cannot ride along with a car. A hole put into something that
  // can drive away is kept only for a moment, rather than left hanging in the air behind it.
  function onMover(x, z) {
    const list = G.vehicles && G.vehicles.list; if (!list) return false;
    for (let i = 0; i < list.length; i++) {
      const v = list[i]; if (!v || v.parked || !v.pos) continue;
      const dx = x - v.pos.x, dz = z - v.pos.z, r = ((v.dims && v.dims.length) || 4.8) * 0.5 + 0.3;
      if (dx * dx + dz * dz < r * r) return true;
    }
    return false;
  }
  function impact(pos, normal, surface, accent = true) {
    if (!rd(pos, _p)) return; const n = rdDir(normal, _d, 0, 1, 0); noWall();
    const x = _p.x, y = _p.y, z = _p.z;
    if (isRepeat(x, y, z) || tooFar(x, y, z, 140)) return;
    const nx = n.x, ny = n.y, nz = n.z, pd = -(nx * x + ny * y + nz * z);
    const fy = ny > 0.7 ? y : ground(x + nx * 0.3, z + nz * 0.3);
    basis(n);
    const s = surface || 'concrete';
    let o;
    if (s === 'body') { bloodBurst(x, y, z, nx, ny, nz, fy); return; }
    if (s === 'water') { splashAt(x, y, z, 0.55, fy); return; }
    if (s === 'metal') {
      if (accent && accents && !tooFar(x,y,z,38)) accents.burst(x+nx*.06,y+ny*.06,z+nz*.06,.063,G.time.frame);
      D.add(x, y, z, nx, ny, nz, 0.05 + 0.02 * rnd(), DECAL.METAL, 1, onMover(x, z) ? 0.5 : 40);
      flashLight(x + nx * 0.15, y + ny * 0.15, z + nz * 0.15, 0xffa050, 140, 0.09);
      o = P.add(x + nx * 0.02, y + ny * 0.02, z + nz * 0.02, 0, 0, 0, 0.05, 0.06, 0.11, 9, 6, 2.6, 1, SHAPE.STAR, ORIENT.FACE);
      if (o >= 0) { S[o + F.EMIS] = 1; S[o + F.ADD] = 1; S[o + F.SEED] = rnd(); S[o + F.AOUT] = 0.6; }
      const cnt = 12 + ((rnd() * 7) | 0);
      for (let i = 0; i < cnt; i++) { cone(n, 1.15); const sp = 2.5 + 9 * rnd() * rnd(); spark(x + nx * 0.01, y + ny * 0.01, z + nz * 0.01, _v.x * sp, _v.y * sp, _v.z * sp, 0.25 + 0.6 * rnd(), 0.0035 + 0.002 * rnd(), fy, 0.6 + 0.8 * rnd()); }
      o = puff(x + nx * 0.05, y + ny * 0.05, z + nz * 0.05, nx * 0.5, ny * 0.5 + 0.3, nz * 0.5, 0.8, 0.03, 0.22, 0.55, 0.55, 0.57, 0.14);
      if (o >= 0) { S[o + F.PNX] = nx; S[o + F.PNY] = ny; S[o + F.PNZ] = nz; S[o + F.PND] = pd; }
      return;
    }
    if (s === 'glass') {
      D.add(x, y, z, nx, ny, nz, 0.17 + 0.09 * rnd(), DECAL.GLASS, 2, onMover(x, z) ? 0.5 : 60);
      for (let i = 0; i < 14; i++) {
        cone(n, 1.3); const sp = 0.5 + 2.4 * rnd();
        o = chip(x + nx * 0.02, y + ny * 0.02, z + nz * 0.02, _v.x * sp, _v.y * sp + 0.4, _v.z * sp, 0.7 + 0.7 * rnd(), 0.004 + 0.007 * rnd(), 0.75, 0.85, 0.9, fy, 1);
      }
      o = puff(x + nx * 0.05, y + ny * 0.05, z + nz * 0.05, nx * 0.7, ny * 0.7, nz * 0.7, 0.5, 0.03, 0.2, 0.8, 0.85, 0.9, 0.1);
      if (o >= 0) { S[o + F.PNX] = nx; S[o + F.PNY] = ny; S[o + F.PNZ] = nz; S[o + F.PND] = pd; }
      return;
    }
    // concrete (default) and asphalt: dust that hangs, chips that fly, a hole
    const asphalt = s === 'asphalt';
    D.add(x, y, z, nx, ny, nz, asphalt ? 0.04 + 0.02 * rnd() : 0.06 + 0.035 * rnd(), asphalt ? DECAL.ASPHALT : DECAL.CONCRETE, 0, onMover(x, z) ? 0.5 : 50);
    const dr = asphalt ? 0.3 : 0.62, dg = asphalt ? 0.29 : 0.59, db = asphalt ? 0.28 : 0.54;
    for (let i = 0; i < 6; i++) {
      cone(n, 0.55); const sp = 0.6 + 3.2 * rnd() * rnd();
      o = puff(x + nx * 0.04, y + ny * 0.04, z + nz * 0.04, _v.x * sp, _v.y * sp + 0.15, _v.z * sp, 0.8 + 1.1 * rnd(), 0.05, 0.3 + 0.3 * rnd(), dr, dg, db, asphalt ? 0.24 : 0.34);
      if (o >= 0) { S[o + F.DRAG] = 3.4; S[o + F.ER0] = 0.18; S[o + F.ER1] = 0.75; S[o + F.PNX] = nx; S[o + F.PNY] = ny; S[o + F.PNZ] = nz; S[o + F.PND] = pd; S[o + F.FLOOR] = fy; S[o + F.SOFT] = 0.8; }
    }
    for (let i = 0; i < 8; i++) {
      cone(n, 1.1); const sp = 1.5 + 5 * rnd(), k = 0.5 + 0.7 * rnd();
      chip(x + nx * 0.02, y + ny * 0.02, z + nz * 0.02, _v.x * sp, _v.y * sp + 0.6, _v.z * sp, 0.5 + 0.6 * rnd(), 0.006 + 0.012 * rnd(), dr * k, dg * k, db * k, fy, 0);
    }
    if (asphalt) for (let i = 0; i < 5; i++) { cone(n, 0.8); const sp = 1.2 + 2.5 * rnd(); droplet(x, y + 0.02, z, _v.x * sp, _v.y * sp, _v.z * sp, 0.5, 0.004, fy, 0.5); }
    else if (rnd() < 0.5) { cone(n, 0.9); const sp = 4 + 4 * rnd(); spark(x + nx * 0.01, y + ny * 0.01, z + nz * 0.01, _v.x * sp, _v.y * sp, _v.z * sp, 0.12 + 0.15 * rnd(), 0.003, fy, 0.7); }
  }

  function bloodBurst(x, y, z, dx, dy, dz, fy) {
    _d.set(dx, dy, dz); basis(_d);
    for (let i = 0; i < 3; i++) {
      cone(_d, 0.5); const sp = 0.5 + 1.6 * rnd();
      const o = puff(x, y, z, _v.x * sp, _v.y * sp, _v.z * sp, 0.28 + 0.2 * rnd(), 0.025, 0.11 + 0.07 * rnd(), 0.16, 0.012, 0.012, 0.5);
      if (o >= 0) { S[o + F.DRAG] = 5; S[o + F.SOFT] = 0.6; S[o + F.ER0] = 0.25; S[o + F.ER1] = 0.8; S[o + F.WINDK] = 0; }
    }
    for (let i = 0; i < 4; i++) {
      cone(_d, 0.7); const sp = 1 + 2.5 * rnd();
      const o = chip(x, y, z, _v.x * sp, _v.y * sp + 0.5, _v.z * sp, 0.4 + 0.3 * rnd(), 0.004 + 0.005 * rnd(), 0.12, 0.008, 0.008, fy, 0);
      if (o >= 0) S[o + F.BOUNCE] = 0;
    }
  }
  function bloodPuff(pos, dir) {
    if (!rd(pos, _p)) return; const d = rdDir(dir, _q, 0, 1, 0);
    if (tooFar(_p.x, _p.y, _p.z, 80)) return; wallAt(_p.x, _p.z);
    bloodBurst(_p.x, _p.y, _p.z, d.x, d.y, d.z, ground(_p.x, _p.z));
  }

  // A crash can reach here twice in one frame: the vehicles module calls sparks() and also emits
  // 'vehicle_hit', which this module answers with sparks of its own. Whichever comes second is dropped.
  const lastSpark = new Float32Array([0, 0, 0, -1]);                       // x, y, z, frame
  function sparkRepeat(x, y, z) {
    const same = lastSpark[3] === G.time.frame && Math.abs(lastSpark[0] - x) + Math.abs(lastSpark[1] - y) + Math.abs(lastSpark[2] - z) < 3;
    lastSpark[0] = x; lastSpark[1] = y; lastSpark[2] = z; lastSpark[3] = G.time.frame;
    return same;
  }
  function sparks(pos, dir, count) {
    if (!rd(pos, _p)) return; const d = rdDir(dir, _q, 0, 1, 0);
    const x = _p.x, y = _p.y, z = _p.z; if (tooFar(x, y, z, 120)) return;
    if (count >= 4 && sparkRepeat(x, y, z)) return;
    const n = Math.max(1, Math.min(60, Math.round(Number.isFinite(count) ? count : 12)));
    const fy = Math.min(y, ground(x, z)); basis(d);
    for (let i = 0; i < n; i++) {
      cone(d, 0.5); const sp = 2.5 + 8.5 * rnd();
      spark(x, y, z, _v.x * sp, _v.y * sp + 0.6, _v.z * sp, 0.25 + 0.75 * rnd() * rnd(), 0.003 + 0.0025 * rnd(), fy, 0.55 + 0.9 * rnd());
    }
    if (n >= 4) {
      const o = P.add(x, y, z, 0, 0, 0, 0.05, 0.035, 0.07, 8, 5, 2, 1, SHAPE.STAR, ORIENT.FACE);
      if (o >= 0) { S[o + F.EMIS] = 1; S[o + F.ADD] = 1; S[o + F.SEED] = rnd(); S[o + F.AOUT] = 0.6; }
      flashLight(x, y + 0.1, z, 0xff9a48, 25 + n * 4, 0.08);
    }
  }

  // ---- smoke: one-off bursts, or a steady column when called every frame from the same place ---
  const sites = new Float32Array(8 * 5); let siteI = 0;          // x, y, z, last time, accumulator
  for (let i = 0; i < 8; i++) sites[i * 5 + 3] = -1e9;
  function smoke(pos, o = {}) {
    if (!rd(pos, _p)) return; if (!o || typeof o !== 'object') o = {};
    const x = _p.x, y = _p.y, z = _p.z; if (tooFar(x, y, z, 130)) return; wallAt(x, z);
    const t = G.time.t, rate = o.rate ?? 22;
    let n = -1;
    for (let i = 0; i < 8; i++) {
      const s = i * 5, dt = t - sites[s + 3];
      if (dt >= 0 && dt < 0.25 && Math.abs(sites[s] - x) + Math.abs(sites[s + 1] - y) + Math.abs(sites[s + 2] - z) < 2.5) {
        sites[s + 4] += rate * dt; n = Math.floor(sites[s + 4]); sites[s + 4] -= n; sites[s] = x; sites[s + 1] = y; sites[s + 2] = z; sites[s + 3] = t; break;
      }
    }
    if (n < 0) { const s = siteI * 5; siteI = (siteI + 1) % 8; sites[s] = x; sites[s + 1] = y; sites[s + 2] = z; sites[s + 3] = t; sites[s + 4] = 0; n = o.count ?? 2; }
    let r = o.dark ? 0.06 : 0.5, g = o.dark ? 0.06 : 0.5, b = o.dark ? 0.065 : 0.53;      // grey coolant smoke by default, oily black with { dark: true }
    if (typeof o.color === 'number') { r = ((o.color >> 16) & 255) / 255; g = ((o.color >> 8) & 255) / 255; b = (o.color & 255) / 255; r *= r; g *= g; b *= b; }
    else if (o.color && typeof o.color[0] === 'number') { r = o.color[0]; g = o.color[1]; b = o.color[2]; }
    const size = o.size ?? 1, rise = o.rise ?? 1.5, life = o.life ?? 3.4, alpha = o.alpha ?? 0.8;
    const vx = o.vel ? (o.vel.x ?? o.vel[0] ?? 0) : 0, vy = o.vel ? (o.vel.y ?? o.vel[1] ?? 0) : 0, vz = o.vel ? (o.vel.z ?? o.vel[2] ?? 0) : 0;
    for (let i = 0; i < Math.min(n, 24); i++) smokePuff(x, y, z, vx, vy, vz, r, g, b, size, rise, life, alpha);
  }
  function smokePuff(x, y, z, vx, vy, vz, r, g, b, size, rise, life, alpha) {
    const a = rnd() * 6.283, sp = 0.25 * rnd(), k = 0.75 + 0.5 * rnd();
    const q = puff(x + Math.cos(a) * 0.06 * size, y, z + Math.sin(a) * 0.06 * size, vx + Math.cos(a) * sp, vy + rise * (0.7 + 0.6 * rnd()), vz + Math.sin(a) * sp,
      life * (0.7 + 0.6 * rnd()), 0.1 * size, 1.25 * size * k, r * k, g * k, b * k, alpha);
    if (q >= 0) { S[q + F.DRAG] = 0.35; S[q + F.GRAV] = -0.25; S[q + F.WINDK] = 0.55; S[q + F.SPOW] = 0.7; S[q + F.ER0] = 0.16; S[q + F.ER1] = 0.72; S[q + F.SOFT] = 0.6; S[q + F.FADEIN] = 0.06; S[q + F.WOB] = 1.1; }
  }
  // Nobody has to call smoke() for a wrecked car: anything in G.vehicles.list whose health has
  // dropped below 60 steams from under the bonnet, and smokes black below 20.
  function engineSmoke(dt) {
    const list = G.vehicles && G.vehicles.list; if (!list) return;
    const t = G.time.t;
    for (let i = 0; i < list.length; i++) {
      const v = list[i]; if (!v || !v.pos || !(v.health < 60) || tooFar(v.pos.x, 1, v.pos.z, 80)) continue;
      // someone is already calling smoke() for this car (the vehicles module does below 35 health)
      let busy = false;
      for (let s = 0; s < 8 * 5; s += 5) if (t - sites[s + 3] < 0.3 && Math.abs(sites[s] - v.pos.x) + Math.abs(sites[s + 2] - v.pos.z) < 4) { busy = true; break; }
      if (busy) continue;
      const dmg = 1 - Math.max(0, v.health) / 60, h = v.heading || 0, L = (v.dims && v.dims.length) || 4.6, H = (v.dims && v.dims.height) || 1.45;
      const n = Math.floor((3 + 19 * dmg) * dt + rnd());
      const {x,y,z} = street && v.toWorld ? v.toWorld(0,H*.62,L*(v.spec?.style==='supercar' ? -.31 : .34),_p)
        : _p.set(v.pos.x + Math.sin(h)*(L*.5-.8), (v.pos.y || 0) + H*.62, v.pos.z + Math.cos(h)*(L*.5-.8));
      wallAt(x, z); const dark = v.health < 20, c = dark ? 0.06 : 0.5, vx = v.vel ? v.vel.x * 0.35 : 0, vz = v.vel ? v.vel.z * 0.35 : 0;
      for (let k = 0; k < n; k++) smokePuff(x, y, z, vx, 0, vz, c, c, c * 1.05, 0.55 + 0.6 * dmg, 1.3, 2.6 + 1.2 * dmg, dark ? 0.9 : 0.55 + 0.25 * dmg);
    }
  }

  // ---- water ----------------------------------------------------------------------------------
  // Spray sources ("tracks"). Callers call tireSpray() at whatever rate suits them (the vehicles
  // module: 20 times a second per rear wheel; the game: every frame for the player's car), so the
  // amount emitted is driven by the time since the same source last called, found by matching
  // the call to where each known source should have moved to by now.
  const TR = 16, tracks = new Float32Array(TR * 6); let trackI = 0;        // x, z, time, vx, vz, kind (0 wheel, 1 centreline)
  for (let i = 0; i < TR; i++) tracks[i * 6 + 2] = -1e9;
  function trackDt(x, z, vx, vz, kind) {
    const t = G.time.t; let best = -1, bd = 0.45;
    for (let i = 0; i < TR; i++) {
      const o = i * 6, age = t - tracks[o + 2]; if (age <= 0 || age > 0.3 || tracks[o + 5] !== kind) continue;
      const d = Math.hypot(x - (tracks[o] + tracks[o + 3] * age), z - (tracks[o + 1] + tracks[o + 4] * age)); if (d < bd) { bd = d; best = i; }
    }
    let dt = G.time.dt || 1 / 60;
    if (best < 0) { best = trackI; trackI = (trackI + 1) % TR; } else dt = t - tracks[best * 6 + 2];
    const o = best * 6; tracks[o] = x; tracks[o + 1] = z; tracks[o + 2] = t; tracks[o + 3] = vx; tracks[o + 4] = vz; tracks[o + 5] = kind;
    return dt;
  }
  function sprayedNear(x, z, radius, kind) {                               // is a source of this kind already spraying here?
    const t = G.time.t;
    for (let i = 0; i < TR; i++) { const o = i * 6, age = t - tracks[o + 2]; if (age >= 0 && age < 0.3 && tracks[o + 5] === kind && Math.abs(x - tracks[o]) + Math.abs(z - tracks[o + 1]) < radius) return true; }
    return false;
  }
  // Tyre spray is water, not smoke: a fine mist that stays below the bumper, fans out behind the
  // wheel, hangs for a second or two and is close to invisible until a lamp is behind it. Every
  // piece of it is lit as mist (EMIS < 0, see fxParticleLit), so it takes the red of the tail
  // lamps, the white of the headlights following and the red and blue of a light bar.
  const puddleDepth = (x, z) => { const m = G.mats; if (!m || typeof m.puddleAt !== 'function') return 0.25; const d = m.puddleAt(x, z); return d > 0 ? (d < 1 ? d : 1) : 0; };
  let sprayAcc = 0, sheetAcc = 0;
  function sprayAt(x, y, z, vx, vz, amount, dt) {
    const speed = Math.hypot(vx, vz); if (speed < 2.5) return; noWall();
    if (street && !G.params.show && (G.weather?.wet ?? 1)<.04 && puddleDepth(x,z)<.4) return;
    // A wet road throws visible spray from about 40 km/h, so the amount climbs early and then levels off.
    const k = Math.min(1, (speed - 2.5) / 20), kq = Math.min(1, (speed - 4) / 10), deep = puddleDepth(x, z), wet = (0.55 + 0.9 * deep) * Math.min(1, (G.mats?.uniforms?.uWetness?.value ?? 0.85) / 0.85) * (1 + 0.9 * (G.weather?.rain || 0));   // a drying road throws less, a road under rain more
    sprayAcc += (0.4 + 0.6 * Math.min(1, amount)) * (amount > 0 ? 1 : 0) * wet * (0.35 + 0.65 * kq) * 400 * dt;
    let n = Math.floor(sprayAcc); sprayAcc -= n; if (n > 10) n = 10;
    const ux = vx / speed, uz = vz / speed, fy = y, am = Math.min(1.3, 0.6 + 0.4 * amount) * (0.8 + 0.5 * deep) * 0.8;
    for (let i = 0; i < n; i++) {
      const lat = (rnd() - 0.5) * 2, pick = rnd();
      const back = rnd() * dt;                                             // spread along the path covered since the last call
      const px = x - vx * back + (rnd() - 0.5) * 0.2, pz = z - vz * back + (rnd() - 0.5) * 0.2;
      if (pick < 0.3) {
        // a streak of mist: a low sliver lying along the direction of travel, trailing the wheel
        const hl = (0.25 + 0.4 * rnd()) * (0.5 + 0.7 * k), tilt = 0.12 + 0.3 * rnd();
        const o = puff(px - ux * hl * 0.5, y + 0.06 + 0.1 * rnd() + hl * tilt * 0.5, pz - uz * hl * 0.5, vx * 0.5 - uz * lat * 0.45, 0.25 + 0.5 * rnd(), vz * 0.5 + ux * lat * 0.45,
          0.35 + 0.4 * rnd(), 0.05, 0.11 + 0.12 * rnd(), 1.7, 1.78, 1.95, (0.28 + 0.2 * rnd()) * am);
        if (o >= 0) {
          S[o + F.CODE] = SHAPE.PUFF + 8 * ORIENT.STRETCH; S[o + F.STRETCH] = -1; S[o + F.AX] = ux * hl; S[o + F.AY] = -tilt * hl; S[o + F.AZ] = uz * hl;
          S[o + F.DRAG] = 4; S[o + F.FLOOR] = fy; S[o + F.SOFT] = 0.5; S[o + F.ER0] = -0.15; S[o + F.ER1] = -0.62; S[o + F.GRAV] = 0; S[o + F.WINDK] = 0.4;
          S[o + F.AOUT] = 1.2; S[o + F.ROTV] = 0; S[o + F.ROT] = 0; S[o + F.FADEIN] = 0.07; S[o + F.EMIS] = -1;
        }
      } else if (pick < 0.48) {
        // what hangs behind for a moment: thin, flat, lower than the bumper
        const o = puff(px, y + 0.06 + 0.1 * rnd(), pz, vx * 0.45 - uz * lat * 0.6, (0.3 + 0.6 * rnd()) * (0.5 + 0.7 * k), vz * 0.45 + ux * lat * 0.6,
          0.4 + 0.5 * rnd(), 0.07, (0.18 + 0.2 * rnd()) * (0.7 + 0.5 * k), 1.6, 1.68, 1.85, (0.09 + 0.06 * rnd()) * am);
        if (o >= 0) {
          S[o + F.DRAG] = 3.6; S[o + F.FLOOR] = fy; S[o + F.SOFT] = 1.0; S[o + F.ER0] = -0.15; S[o + F.ER1] = -0.62; S[o + F.GRAV] = 0.1; S[o + F.WINDK] = 0.5;
          S[o + F.AOUT] = 1.3; S[o + F.AX] = 1.7; S[o + F.AY] = 0.6; S[o + F.ROTV] = 0; S[o + F.ROT] = (rnd() - 0.5) * 0.25; S[o + F.FADEIN] = 0.14; S[o + F.EMIS] = -1;
        }
      } else {
        // fine droplets off the tread, drawn as the streaks they are at this speed: low, thrown back, gone within a metre or two
        const carry = 0.3 + 0.4 * rnd();
        const o = droplet(px, y + 0.04, pz, vx * carry - uz * lat * 0.9, (0.5 + 1.6 * rnd()) * (0.5 + 0.8 * k), vz * carry + ux * lat * 0.9,
          0.18 + 0.3 * rnd(), 0.003 + 0.004 * rnd(), fy, 0.7);
        if (o >= 0) { S[o + F.STRETCH] = 0.012 + 0.016 * rnd(); S[o + F.EMIS] = -1; S[o + F.R] = 2.4; S[o + F.G] = 2.55; S[o + F.B] = 2.85; }
      }
    }
    // Through standing water the tyre throws a sheet out to each side, and leaves a wake on the puddle.
    if (deep > 0.4) {
      sheetAcc += (deep - 0.3) * (0.4 + 0.6 * k) * 80 * dt;
      let m = Math.floor(sheetAcc); sheetAcc -= m; if (m > 6) m = 6;
      for (let i = 0; i < m; i++) {
        const side = rnd() < 0.5 ? -1 : 1, out = (1.2 + 2.6 * rnd()) * (0.5 + 0.7 * k), up = (0.8 + 1.6 * rnd()) * (0.5 + 0.7 * k);
        const o = droplet(x + (rnd() - 0.5) * 0.3, fy + 0.03, z + (rnd() - 0.5) * 0.3, vx * 0.35 - uz * side * out, up, vz * 0.35 + ux * side * out, 0.6, 0.003 + 0.004 * rnd(), fy, 0.45);
        if (o >= 0) { S[o + F.STRETCH] = 0.012; S[o + F.EMIS] = -0.9; }
        if (i === 0) {
          const q = puff(x, fy + 0.06, z, vx * 0.3 - uz * side * out * 0.5, up * 0.6, vz * 0.3 + ux * side * out * 0.5, 0.35 + 0.25 * rnd(), 0.07, 0.3 + 0.2 * rnd(), 0.85, 0.89, 0.95, 0.16 * am);
          if (q >= 0) { S[q + F.FLOOR] = fy; S[q + F.SOFT] = 0.7; S[q + F.ER0] = -0.3; S[q + F.ER1] = -0.85; S[q + F.GRAV] = 5; S[q + F.DRAG] = 1.2; S[q + F.WINDK] = 0; S[q + F.AX] = 1.5; S[q + F.AY] = 0.8; S[q + F.ROTV] = 0; S[q + F.EMIS] = -1; S[q + F.FADEIN] = 0.05; }
          ring(x - vx * 0.03, fy + 0.012, z - vz * 0.03, 0, 1, 0, 0.6 + 0.4 * rnd(), 0.1, 0.3 + 0.25 * rnd(), 0.11, 0);
        }
      }
    }
  }
  function tireSpray(pos, vel, amount) {
    if (!rd(pos, _p) || !rd(vel, _q)) return;
    if (tooFar(_p.x, _p.y, _p.z, 90)) return;
    const a = Number.isFinite(amount) ? Math.max(0, Math.min(2, amount)) : 1;
    const gy = ground(_p.x, _p.z);
    const y = street && _p.y>gy+.5 ? _p.y-.05 : Math.min(Math.max(_p.y - 0.02, gy), gy + 0.1);
    // A caller that gives one point on a car's centreline gets both wheel tracks, unless that
    // car's wheels are already being sprayed for (then this call would only double it).
    const list = G.vehicles && G.vehicles.list;
    if (list) {
      for (let i = 0; i < list.length; i++) {
        const v = list[i]; if (!v || !v.pos || v.parked) continue;
        const dx = _p.x - v.pos.x, dz = _p.z - v.pos.z; if (!(dx * dx + dz * dz <= 9)) continue;
        const h = v.heading || 0, cx = Math.cos(h), sz = -Math.sin(h);
        if (Math.abs(dx * cx + dz * sz) < 0.3) {
          const dt = trackDt(_p.x, _p.z, _q.x, _q.z, 1);
          if (sprayedNear(v.pos.x, v.pos.z, 4, 0)) return;
          const w = ((v.dims && v.dims.width) || 1.8) * 0.42;
          sprayAt(_p.x + cx * w, y, _p.z + sz * w, _q.x, _q.z, a * 0.6, dt);
          sprayAt(_p.x - cx * w, y, _p.z - sz * w, _q.x, _q.z, a * 0.6, dt);
          return;
        }
        break;
      }
    }
    sprayAt(_p.x, y, _p.z, _q.x, _q.z, a, trackDt(_p.x, _p.z, _q.x, _q.z, 0));
  }
  function splashAt(x, y, z, size, fy) {
    const sq = Math.sqrt(size); noWall();
    ring(x, fy + 0.012, z, 0, 1, 0, 0.6 + 0.4 * sq, 0.05 * sq, 0.6 * sq, 0.3, 0);
    ring(x, fy + 0.012, z, 0, 1, 0, 0.6 + 0.4 * sq, 0.03 * sq, 0.4 * sq, 0.2, 0.14);
    if (size > 0.4) ring(x, fy + 0.012, z, 0, 1, 0, 0.6 + 0.4 * sq, 0.03 * sq, 0.3 * sq, 0.14, 0.3);
    // the crown: a ring of water thrown nearly straight up
    const cn = Math.round(6 + 12 * size);
    for (let i = 0; i < cn; i++) {
      const a = (i + rnd()) / cn * 6.283, rr = (0.05 + 0.05 * rnd()) * sq, up = (1.6 + 1.4 * rnd()) * sq, out = (0.25 + 0.35 * rnd()) * sq;
      const o = droplet(x + Math.cos(a) * rr, fy + 0.02, z + Math.sin(a) * rr, Math.cos(a) * out, up, Math.sin(a) * out, 0.9, 0.003 + 0.003 * rnd() * sq, fy, 0.45);
      if (o >= 0) S[o + F.STRETCH] = 0.022;
    }
    const n = Math.round(4 + 14 * size);
    for (let i = 0; i < n; i++) {
      const a = rnd() * 6.283, out = (0.3 + 1.5 * rnd()) * sq, up = (1.2 + 2.6 * rnd()) * sq, rr = 0.06 * sq * rnd();
      droplet(x + Math.cos(a) * rr, fy + 0.03, z + Math.sin(a) * rr, Math.cos(a) * out, up, Math.sin(a) * out, 1.2, 0.0025 + 0.003 * rnd() * sq, fy, 0.5);
    }
    // the body of the splash: a short-lived sheet of white water that breaks into lace as it falls
    const m = Math.round(3 + 5 * size);
    for (let i = 0; i < m; i++) {
      const a = rnd() * 6.283, out = (0.15 + 0.5 * rnd()) * sq;
      const o = puff(x + Math.cos(a) * 0.04 * sq, fy + 0.05, z + Math.sin(a) * 0.04 * sq, Math.cos(a) * out, (1.3 + 1.2 * rnd()) * sq, Math.sin(a) * out,
        0.3 + 0.25 * rnd(), 0.05 * sq, (0.13 + 0.12 * rnd()) * sq, 0.9, 0.93, 0.97, 0.42);
      if (o >= 0) { S[o + F.FLOOR] = fy; S[o + F.SOFT] = 0.5; S[o + F.ER0] = -0.45; S[o + F.ER1] = -0.9; S[o + F.AY] = 1.5; S[o + F.ROTV] = 0; S[o + F.ROT] = (rnd() - 0.5) * 0.6; S[o + F.GRAV] = 7; S[o + F.DRAG] = 0.8; S[o + F.WINDK] = 0; S[o + F.ADD] = 0.35; S[o + F.FADEIN] = 0.03; S[o + F.AOUT] = 0.7; }
    }
    // and the fine mist it leaves hanging for a moment
    for (let i = 0; i < 2 + Math.round(2 * size); i++) {
      const a = rnd() * 6.283, out = 0.4 * rnd() * sq;
      const o = puff(x, fy + 0.08, z, Math.cos(a) * out, (0.4 + 0.5 * rnd()) * sq, Math.sin(a) * out, 0.6 + 0.5 * rnd(), 0.06 * sq, (0.25 + 0.2 * rnd()) * sq, 0.84, 0.87, 0.93, 0.12);
      if (o >= 0) { S[o + F.FLOOR] = fy; S[o + F.SOFT] = 0.9; S[o + F.ER0] = -0.28; S[o + F.ER1] = -0.7; S[o + F.GRAV] = 0.8; }
    }
    // a few fat drops among the fine ones
    for (let i = 0; i < Math.round(3 + 5 * size); i++) {
      const a = rnd() * 6.283, out = (0.4 + 1.2 * rnd()) * sq, up = (1.5 + 2.2 * rnd()) * sq;
      const o = P.add(x, fy + 0.04, z, Math.cos(a) * out, up, Math.sin(a) * out, 1.0, 0.006 + 0.007 * rnd() * sq, 0.004, 0.85, 0.9, 0.97, 0.7, SHAPE.CHIP, ORIENT.FACE);
      if (o >= 0) { S[o + F.GRAV] = 9.8; S[o + F.FLOOR] = fy; S[o + F.BOUNCE] = 0; S[o + F.ADD] = 0.8; S[o + F.GLINT] = 0.6; S[o + F.SEED] = rnd(); S[o + F.ROT] = rnd() * 6.283; S[o + F.AOUT] = 0.3; }
    }
  }
  function splash(pos, size) {
    if (!rd(pos, _p)) return; if (tooFar(_p.x, _p.y, _p.z, 90)) return;
    const s = Number.isFinite(size) ? Math.max(0.05, Math.min(3, size)) : 1;
    splashAt(_p.x, _p.y, _p.z, s, Math.max(ground(_p.x, _p.z), Math.min(_p.y, ground(_p.x, _p.z) + 0.3)));
  }

  // ---- events ---------------------------------------------------------------------------------
  const listeners = [];
  const listen = (name, fn) => listeners.push(G.events.on(name, fn));
  if (G.events && G.events.on) {
    listen('footstep', (e) => {
      if (!e || !e.wet || !rd(e.pos, _p) || tooFar(_p.x, _p.y, _p.z, 35)) return;
      // The event gives the middle of the body; put the splash under a foot, to one side and the other in turn.
      const fy = ground(_p.x, _p.z), a0 = rnd() * 6.283, x = _p.x + Math.cos(a0) * 0.13, z = _p.z + Math.sin(a0) * 0.13;
      const deep = fy > 0.05 ? 0.15 : puddleDepth(x, z), big = deep > 0.35, run = e.run ? 1.5 : 1;
      ring(x, fy + 0.012, z, 0, 1, 0, big ? 0.6 : 0.35, 0.03, big ? 0.3 : 0.11, big ? 0.4 : 0.2, 0);
      if (big) ring(x, fy + 0.012, z, 0, 1, 0, 0.6, 0.02, 0.2, 0.25, 0.12);
      const n = big ? 6 : 2;
      for (let i = 0; i < n; i++) {
        const a = rnd() * 6.283, sp = (0.3 + 0.8 * rnd()) * run * (big ? 1.4 : 1);
        const o = droplet(x, fy + 0.02, z, Math.cos(a) * sp, (0.5 + 0.9 * rnd()) * run * (big ? 1.3 : 0.8), Math.sin(a) * sp, 0.5, 0.0022 + 0.002 * rnd(), fy, big ? 0.5 : 0.3);
        if (o >= 0) { S[o + F.STRETCH] = 0.016; S[o + F.EMIS] = -1; }
      }
    });
    // The game may either call impact() or only emit the event; isRepeat() makes doing both harmless.
    listen('impact', (e) => { if (e) impact(e.pos, e.normal, e.surface); });
    // Car against car or car against wall: sparks where the metal meets, glass and dust on a hard hit.
    let hitFrame = -1, hitsThisFrame = 0;
    const pairs = [];
    listen('vehicle_hit', (e) => {
      if (!e) return;
      if (G.time.frame !== hitFrame) { hitFrame = G.time.frame; hitsThisFrame = 0; pairs.length = 0; }
      if (street && e.other) {
        for (let i=0;i<pairs.length;i+=2) if ((pairs[i]===e.vehicle && pairs[i+1]===e.other) ||
          (pairs[i]===e.other && pairs[i+1]===e.vehicle)) return;
        if (pairs.length<6) pairs.push(e.vehicle,e.other);
      }
      if (++hitsThisFrame > 3) return;
      if (!rd(e.pos, _p) && !(e.vehicle && rd(e.vehicle.pos, _p))) return;
      const sp = Number.isFinite(e.speed) ? Math.abs(e.speed) : 3; if (sp < 1) return;
      const gy = ground(_p.x, _p.z); if (_p.y < gy + 0.3) _p.y = gy + 0.45;        // bumper height
      const x = _p.x, y = _p.y, z = _p.z; if (tooFar(x, y, z, 90)) return; wallAt(x, z);
      // the contact normal's sign is not specified, so throw the sparks up and to both sides of it
      rdDir(e.normal, _d, 0, 1, 0);
      street?.crash(e.vehicle,x,y,z,_d,sp);
      _d.multiplyScalar(street ? .95 : .25); _d.y = 1;
      sparks(_p.set(x, y, z), _d, Math.min(34, 3 + sp * 2.4));
      if (sp > 5) {
        _d.set(0, 1, 0); basis(_d);
        for (let i = 0; i < 10; i++) { cone(_d, 1.2); const s2 = 1 + 3 * rnd(); chip(x, y, z, _v.x * s2, _v.y * s2 + 1, _v.z * s2, 0.7 + 0.6 * rnd(), 0.005 + 0.008 * rnd(), 0.75, 0.85, 0.9, gy, 1); }
        for (let i = 0; i < 3; i++) { cone(_d, 1.2); const o = puff(x, y, z, _v.x, _v.y * 0.6, _v.z, 0.8 + 0.6 * rnd(), 0.1, 0.5 + 0.3 * rnd(), 0.45, 0.44, 0.43, 0.22); if (o >= 0) { S[o + F.FLOOR] = gy; S[o + F.SOFT] = 0.8; } }
      }
    });
  }

  // ---- level weather --------------------------------------------------------------------------
  const wantAmbient = opts.ambient ?? !G.params.show;
  let weather = null;
  if (wantAmbient) { try { weather = placeLevelWeather(G, A); } catch (e) { console.warn('[fx] level weather skipped: ' + (e && e.message)); } }

  // ---- steam stacks (src/world/props/steamstacks.js places them): a plume out of the top of each, or out of
  // the open hole once a car has knocked it over, and a low wisp from the plain manholes. Its own buffer,
  // shown at every hour (the stacks vent at midday too); one more draw call.
  const SA = makeAmbient(G, shared, 3072, { always: true });
  SA.mesh.name = 'fx_stacks'; group.add(SA.mesh);
  if (wantAmbient && G.props?.stacks) {
    for (const st of G.props.stacks.list) {
      const plume = { strength: 1.5, radius: 0.1, up: 1.5, puffs: 56, size0: 0.55, size1: 2.6, life: 7, rise: 0.5, spread: 0.4, wobble: 0.5, floorY: st.y, alpha: 0.95 };
      const top = SA.steamVent(st.x, st.y + 3.0, st.z, plume);
      const hole = SA.steamVent(st.x, st.y + 0.06, st.z, { ...plume, radius: 0.24, up: 1.9, alpha: 0.55, on: false });   // (thinner: cars drive through it)
      st.plume = (down) => { SA.fade(top, down ? 0 : 1); SA.fade(hole, down ? 1 : 0); };
      if (st.down) st.plume(true);
    }
    for (const m of G.props.stacks.manholes) SA.steamVent(m.x, m.y + 0.01, m.z, { strength: 0.5, radius: 0.26, puffs: 18, up: 0.45, floorY: m.y, alpha: 0.75 });
  }

  if (street && wantAmbient) for (const stair of G.level.life?.subways ?? []) {
    const y = ground(stair.x,stair.z);
    SA.steamVent(stair.x,y+.06,stair.z,{ strength:.55, radius:.72, puffs:16, up:.66, floorY:y, alpha:.44 });
  }

  // ---- rain (rain.js): streaks, road splashes, puddle rings, mist; the rainy look; splashes on roofs and pavements
  let rain = null;
  if (wantAmbient || G.params.rain) {
    try {
      rain = makeRain(G, shared, { splash(p, onCar) {
        noWall(); const fy = p.y;
        ring(p.x, fy + 0.01, p.z, 0, 1, 0, 0.32, 0.01, onCar ? 0.06 : 0.08, 0.35, 0);
        for (let i = 0; i < 3; i++) { const a = rnd() * 6.283, o = 0.25 + 0.5 * rnd(); droplet(p.x, fy + 0.012, p.z, Math.cos(a) * o, 0.7 + 0.9 * rnd(), Math.sin(a) * o, 0.4, 0.0022, fy, 0.45); }
      } });
      group.add(rain.mesh);
    } catch (e) { console.error('[fx] rain failed: ' + (e && e.stack || e)); }
  }

  // ---- per frame ------------------------------------------------------------------------------
  function autoSpray(dt) {
    // If nobody calls tireSpray(), throw spray from the rear wheels of anything moving fast on the wet road.
    // A vehicle someone else is already spraying for (a recent tireSpray() call next to it) is left alone.
    const list = G.vehicles && G.vehicles.list; if (!list) return;
    for (let i = 0; i < list.length; i++) {
      const v = list[i]; if (!v || v.parked || !v.pos || !(Math.abs(v.speed) > 6) || tooFar(v.pos.x, 0, v.pos.z, 70)) continue;
      if (street && (v.overturned || (v.quat && !v.ph?.rearContact))) continue;
      if (sprayedNear(v.pos.x, v.pos.z, 4, 0) || sprayedNear(v.pos.x, v.pos.z, 4, 1)) continue;
      const h = v.heading || 0, sx = Math.sin(h), cz = Math.cos(h), wb = (v.dims && v.dims.wheelbase) || 2.7, w = ((v.dims && v.dims.width) || 1.8) * 0.42;
      const vx = v.vel ? v.vel.x : sx * v.speed, vz = v.vel ? v.vel.z : cz * v.speed;
      for (let side = -1; side <= 1; side += 2) {
        const x = v.pos.x - sx * wb * 0.5 + cz * w * side, z = v.pos.z - cz * wb * 0.5 - sx * w * side;
        const wet = G.mats && G.mats.puddleAt ? 0.5 + G.mats.puddleAt(x, z) : 0.7;
        sprayAt(x, street && v.quat ? v.pos.y : ground(x,z), z, vx, vz, wet * 0.85, dt);
      }
    }
  }
  // ---- headlights in damp air ------------------------------------------------------------------
  // Every low, long-range spot the renderer knows about is a headlamp. Each gets one shaft of lit
  // air in front of it, redrawn every frame (a particle that lives for exactly one), seen from
  // the side and gone when looked at end-on, where the lamp's own glare takes over.
  const heads = []; let headScan = 0;
  function beams(dt) {
    headScan -= dt;
    if (headScan <= 0) {
      headScan = 0.5; heads.length = 0;
      const L = G.render && G.render.lights;
      if (L) for (let i = 0; i < L.length; i++) { const h = L[i]; if (h && h.type === 'spot' && h.pos && h.dir && h.color && h.pos.y < 1.6 && h.distance >= 30) heads.push(h); }
    }
    for (let i = 0; i < heads.length; i++) {
      const h = heads[i]; if (!h.on || !(h.intensity > 400) || tooFar(h.pos.x, h.pos.y, h.pos.z, 70)) continue;
      let dx = h.dir.x, dy = h.dir.y * 0.3, dz = h.dir.z; const dl = Math.hypot(dx, dy, dz); if (!(dl > 1e-4)) continue; dx /= dl; dy /= dl; dz /= dl;
      const half = BEAM_LEN * 0.5, g = BEAM_GAIN * Math.min(1.5, h.intensity / 2400), c = h.color;
      const o = P.add(h.pos.x + dx * (half + 0.12), h.pos.y + dy * half, h.pos.z + dz * half, dx, dy, dz, dt * 0.2, BEAM_W, BEAM_W, c.r * g, c.g * g, c.b * g, 1, SHAPE.BEAM, ORIENT.STRETCH);
      if (o >= 0) { S[o + F.AGE] = -dt * 0.9; S[o + F.EMIS] = 1; S[o + F.ADD] = 1; S[o + F.AOUT] = 0; S[o + F.STRETCH] = half; S[o + F.ER0] = 0.1; S[o + F.ER1] = 0.1; S[o + F.SEED] = (i % 16) / 16; }
    }
  }

  // ---- speed ----------------------------------------------------------------------------------
  // At driving speed the water hanging over the road goes past the lens as short streaks. Driven
  // by how fast the camera itself is moving (whatever it is riding in), drawn low and ahead so
  // they cross the bottom of the frame, each one the length it covers while the shutter is open.
  const camPrev = new THREE.Vector3(), camFwd = new THREE.Vector3(); let camSeen = false, camSpeedPrev = 0, streakAcc = 0;
  function speedStreaks(dt) {
    const c = G.camera.position;
    if (!camSeen) { camSeen = true; camPrev.copy(c); return; }
    const vx = (c.x - camPrev.x) / dt, vz = (c.z - camPrev.z) / dt, sp = Math.hypot(vx, vz), was = camSpeedPrev;
    camPrev.copy(c); camSpeedPrev = sp;
    if (!(sp > 8) || sp > 70 || Math.abs(sp - was) > 12) return;           // on foot, a cut, or a teleport
    const k = Math.min(1, (sp - 8) / 12), ux = vx / sp, uz = vz / sp;
    G.camera.getWorldDirection(camFwd);
    let fx = camFwd.x, fz = camFwd.z; const fl = Math.hypot(fx, fz); if (fl < 0.2) return; fx /= fl; fz /= fl;
    if (fx * ux + fz * uz < 0.3) return;                                   // looking back or sideways: nothing flies at the lens
    streakAcc += (0.25 + 0.75 * k) * 380 * dt;
    let n = Math.floor(streakAcc); streakAcc -= n; if (n > 8) n = 8;
    noWall();
    for (let i = 0; i < n; i++) {
      const d = 3.5 + 13 * Math.pow(rnd(), 1.3), side = rnd() < 0.5 ? -1 : 1;
      const lat = side * (d > 5 ? 1.2 + 3.4 * rnd() : 2.6 * rnd());
      const x = c.x + fx * d - fz * lat, z = c.z + fz * d + fx * lat, gy = ground(x, z);
      if (gy > 0.05) continue;                                             // only over the road
      const hr = rnd(), life = Math.min(0.2 + 0.25 * rnd(), (d - 1.6) / (sp * 0.9));
      if (!(life > 0.05)) continue;
      const hl = sp * (0.007 + 0.009 * rnd());                              // half of what it covers in 1/70 to 1/30 s
      const o = P.add(x, gy + 0.04 + 0.55 * hr * hr, z, vx * 0.1, (rnd() - 0.6) * 0.5, vz * 0.1, life, 0.006 + 0.01 * rnd(), 0.005, 4.2, 4.5, 5.0, 0.2 + 0.28 * rnd(), SHAPE.DOT, ORIENT.STRETCH);
      if (o >= 0) { S[o + F.STRETCH] = -1; S[o + F.AX] = ux * hl; S[o + F.AY] = -0.03 * hl; S[o + F.AZ] = uz * hl; S[o + F.ADD] = 1; S[o + F.EMIS] = -1; S[o + F.FADEIN] = 0.25; S[o + F.AOUT] = 0.7; S[o + F.SEED] = rnd(); }
    }
  }

  // ---- explosion: flash, fireball, sparks, flung grit, a dust skirt along the ground, dark smoke, and a scorch left behind ----
  const scorch = (() => {
    const cv = document.createElement('canvas'); cv.width = cv.height = 128; const g = cv.getContext('2d'), r2 = G.rng.fork('fx-scorch');
    const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64); gr.addColorStop(0, 'rgba(0,0,0,0.95)'); gr.addColorStop(0.35, 'rgba(0,0,0,0.8)'); gr.addColorStop(0.7, 'rgba(0,0,0,0.3)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
    g.strokeStyle = 'rgba(0,0,0,0.5)'; g.lineCap = 'round';
    for (let i = 0; i < 26; i++) { const a = r2() * 6.283, r0 = 14 + 16 * r2(), r1 = 40 + 22 * r2(); g.lineWidth = 1.5 + 4 * r2(); g.beginPath(); g.moveTo(64 + Math.cos(a) * r0, 64 + Math.sin(a) * r0); g.lineTo(64 + Math.cos(a) * r1, 64 + Math.sin(a) * r1); g.stroke(); }
    const tex = new THREE.CanvasTexture(cv), geo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), pool = []; let next = 0;
    for (let n = 0; n < 6; n++) {
      const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: tex, color: 0x000000, transparent: true, opacity: 0, depthWrite: false, fog: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -7 }));
      m.name = 'fx_scorch'; m.visible = false; m.renderOrder = 3; group.add(m); pool.push({ m, t0: 0 });
    }
    return {
      pool,
      add(x, y, z, size) { const q = pool[next]; next = (next + 1) % pool.length; q.m.position.set(x, y + 0.02, z); q.m.scale.set(size, 1, size); q.m.rotation.y = rnd() * 6.283; q.m.material.opacity = 0.9; q.m.visible = true; q.t0 = G.time.t; },
      update() { for (const q of pool) if (q.m.visible) { const age = G.time.t - q.t0; if (age > 90) q.m.visible = false; else q.m.material.opacity = 0.9 * Math.min(1, (90 - age) / 30); } },
    };
  })();
  function explosion(pos, o = {}) {
    if (!rd(pos, _p)) return;
    const x = _p.x, y = _p.y, z = _p.z, k = (o && o.size) || 1, gy = ground(x, z);
    if (!o.airborne) scorch.add(x, gy, z, 3.2 * k);
    if (tooFar(x, y, z, 220)) return;
    noWall();
    street?.blast(x,y,z,k,o.airborne);
    flashLight(x, y + 0.7, z, 0xffa550, 15000 * k, 0.34);
    let q = P.add(x, y + 0.4, z, 0, 0, 0, 0.1, 1.4 * k, 5.5 * k, 12, 8, 3.6, 1, SHAPE.DOT, ORIENT.FACE);
    if (q >= 0) { S[q + F.EMIS] = 1; S[q + F.ADD] = 1; S[q + F.AOUT] = 1; }
    for (let i = 0; i < 10; i++) {           // fireball
      const a = rnd() * 6.283, e = rnd() * 1.3, sp = (1.5 + 4.5 * rnd()) * k;
      q = P.add(x, y + 0.3, z, Math.cos(a) * Math.cos(e) * sp, Math.sin(e) * sp + 1.5, Math.sin(a) * Math.cos(e) * sp, 0.24 + 0.22 * rnd(), 0.5 * k, (2.0 + 1.5 * rnd()) * k, 9, 4.4, 1.2, 0.9, SHAPE.PUFF, ORIENT.FACE);
      if (q >= 0) { S[q + F.EMIS] = 1; S[q + F.ADD] = 1; S[q + F.SEED] = rnd(); S[q + F.ROT] = rnd() * 6.283; S[q + F.AOUT] = 0.7; S[q + F.DRAG] = 3; S[q + F.SOFT] = 0.6; S[q + F.ER0] = 0.2; S[q + F.ER1] = 0.75; }
    }
    for (let i = 0; i < 48; i++) {           // sparks
      const a = rnd() * 6.283, e = rnd() * 1.45, sp = 7 + 20 * rnd();
      spark(x, y + 0.2, z, Math.cos(a) * Math.cos(e) * sp, Math.sin(e) * sp, Math.sin(a) * Math.cos(e) * sp, 0.35 + 0.8 * rnd(), 0.011, gy, 1.2);
    }
    for (let i = 0; i < 26; i++) {           // grit
      const a = rnd() * 6.283, e = 0.2 + rnd() * 1.2, sp = 4 + 10 * rnd();
      chip(x, y + 0.2, z, Math.cos(a) * Math.cos(e) * sp, Math.sin(e) * sp, Math.sin(a) * Math.cos(e) * sp, 1.1 + rnd(), 0.03 + 0.04 * rnd(), 0.05, 0.05, 0.05, gy, 0);
    }
    for (let i = 0; !o.airborne && i < 14; i++) {           // dust rolling out along the ground
      const a = (i + rnd()) / 14 * 6.283, sp = 4 + 4.5 * rnd();
      q = puff(x + Math.cos(a) * 0.5, gy + 0.3, z + Math.sin(a) * 0.5, Math.cos(a) * sp, 0.5, Math.sin(a) * sp, 1.5 + rnd(), 0.6 * k, 2.8 * k, 0.3, 0.29, 0.27, 0.5);
      if (q >= 0) S[q + F.DRAG] = 2.6;
    }
    for (let i = 0; i < 16; i++) smokePuff(x + (rnd() - 0.5) * 1.4 * k, y + 0.4 + rnd() * 1.3, z + (rnd() - 0.5) * 1.4 * k, 0, 0, 0, 0.07, 0.07, 0.075, 2.4 * k, 1.8, 4.4, 0.85);
  }

  function update(dt) {
    if (enabled && dt <= 1e-6) return;
    if (!(dt > 0)) dt = 1 / 60; if (dt > 0.1) dt = 0.1;
    const t = G.time.t, w = shared.uniforms.uWind.value;
    w.set(0.3 + 0.12 * Math.sin(t * 0.07), 0, 0.13 + 0.09 * Math.sin(t * 0.05 + 1));
    for (let i = 0; i < flashes.length; i++) {
      const f = flashes[i]; if (!f.h.on) continue;
      f.t += dt; if (f.t >= f.life) { f.h.on = false; f.h.intensity = 0; } else f.h.intensity = f.peak * (1 - f.t / f.life);
    }
    street?.update(dt);
    accents?.update(dt);
    autoSpray(dt); engineSmoke(dt); beams(dt); speedStreaks(dt); if (rain) rain.update(dt);
    shared.update();
    P.update(dt); A.update(); SA.update(); D.update(); scorch.update();
  }

  return {
    rocketTrail(pos) {
      if (tooFar(pos.x, pos.y, pos.z, 180)) return;
      noWall();
      smokePuff(pos.x, pos.y, pos.z, 0, .12, 0, .57, .55, .50, .51, .38, .78, .82);
    },
    muzzleFlash, tracer, impact, bloodPuff, sparks, tireSpray, splash, smoke, explosion, update,
    // extras beyond the contract (all optional for callers)
    group, weather, rain, accents, streetEnabled:enabled, scrape:street?.scrape,
    dispose() { for (const off of listeners.splice(0)) off(); street?.dispose(); accents?.dispose(); },
    addSteamVent: (pos, o) => { if (rd(pos, _p)) A.steamVent(_p.x, _p.y, _p.z, o || {}); },
    addMist: (minX, maxX, minZ, maxZ, o) => A.mist(minX, maxX, minZ, maxZ, o || {}),
    addDrip: (pos, o) => { if (rd(pos, _p)) A.drip(_p.x, _p.y, _p.z, o || {}); },
    addDrizzle: (pos, o) => { if (rd(pos, _p)) A.drizzle(_p.x, _p.y, _p.z, o || {}); },
    setGround: (fn) => { if (typeof fn === 'function') ground = fn; },
    stats: () => ({ particles: P.count, capacity: P.capacity, ambient: A.count + SA.count, street:street?.stats,
      effekseer:accents?.stats, visibleMeshes:group.children.filter(m => m.visible).length }),
  };
}
