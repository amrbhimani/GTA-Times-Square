// One vehicle: the object the game drives. Holds the contract fields, builds its own meshes on
// demand (parked cars normally live in the instanced batches and have no meshes of their own),
// animates wheels and body, and runs its lamps and light handles.
import * as THREE from 'three';
import { SPECS } from './specs.js';
import { initPhysics } from './physics.js';
import { buildMeshy, meshyLod, meshyLamps } from './meshy.js';

function roadHeight(x, z, yaw, axle) {
  const u = x + Math.sin(yaw) * axle, v = z + Math.cos(yaw) * axle;
  return 0.009 * Math.sin(u * 0.69 + v * 0.83) + 0.005 * Math.sin(u * 1.36 - v * 1.18);
}
function sstepRoad(speed) {
  return THREE.MathUtils.smoothstep(speed, 1, 9) * (1 - 0.7 * THREE.MathUtils.smoothstep(speed, 23, 50));
}

const _v = new THREE.Vector3(), _e = new THREE.Euler(), _steerAxis = new THREE.Vector3(), _mat = new THREE.Matrix4();
const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
let glareTex = null;
function getGlareTex() {
  if (glareTex) return glareTex;
  const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d');
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,255,255,1)'); grad.addColorStop(0.08, 'rgba(255,255,255,0.7)'); grad.addColorStop(0.25, 'rgba(255,255,255,0.18)'); grad.addColorStop(0.6, 'rgba(255,255,255,0.04)'); grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad; g.fillRect(0, 0, 128, 128);
  glareTex = new THREE.CanvasTexture(c); return glareTex;
}

export class Vehicle {
  constructor(sys, type, o = {}) {
    const s = SPECS[type] || SPECS.sedan;
    this.sys = sys; this.type = s.type; this.spec = s; this.isPolice = !!s.police;
    this.crewed = false;   // officers are inside it (police.js keeps this): nobody else can get in
    this.group = new THREE.Group(); this.group.name = 'vehicle_' + s.type;
    this.pos = this.group.position; this.pos.set(o.x || 0, 0, o.z || 0);
    this.pos.y = o.y !== undefined ? o.y : sys.groundY(this.pos.x, this.pos.z);
    this.heading = o.heading || 0; this.speed = 0; this.vel = new THREE.Vector3();
    this.quat = null; this.susp = null; this.overturned = false;
    this.dims = { length: s.L, width: s.W, height: s.H, wheelbase: s.wb };
    this.controls = { throttle: 0, brake: 0, steer: 0, handbrake: false };
    this.onHit = null; this.health = 100;
    this.colorIndex = s.fixedColor ?? (((o.color | 0) % 12) + 12) % 12;
    this.plateIndex = sys.plateRng.int(0, 63);
    this.lightState = { head: false, brake: false, reverse: false, siren: false, hazard: false, park: false, cabin: false };
    this.shove = null; this.built = false; this.batch = null; this.box = null; this.target = null;
    this.roll = 0; this.pitch = 0; this.bob = 0; this.bobV = 0; this.gy = Array(4).fill(this.pos.y);
    // each cruiser's bar runs out of step with the last one's, so a group of them never flashes as one
    this.sirenT = this.isPolice ? (sys.sirenSeq = (sys.sirenSeq || 0) + 1) * 0.37 : 0;
    initPhysics(this);
    this._parked = false;
    this.group.rotation.y = this.heading;
    sys.G.scene.add(this.group);
    this.parked = !!o.parked;
    if (!this._parked) this.build();
  }

  // parked: true = never simulated, static collider. Flipping it wakes the car up or puts it to sleep.
  get parked() { return this._parked; }
  set parked(p) {
    p = !!p; const col = this.sys.G.collision;
    if (p && !this.box) { this.box = col.addBox({ minX: 0, maxX: 0, minZ: 0, maxZ: 0, y0: 0, y1: this.spec.H, tag: 'vehicle', ref: this }); this.updateBox(); }
    if (!p && this.box) { col.remove(this.box); this.box = null; }
    if (!p && !this.target) this.target = col.addTarget({ tag: 'vehicle', ref: this, shape: () => ({ x: this.pos.x, z: this.pos.z, r: 1.15, y0: this.pos.y, y1: this.pos.y + this.spec.H }) });
    if (p && this.target) { col.removeTarget?.(this.target); this.target = null; }
    this._parked = p;
    // (a Meshy car is never drawn from the instanced batches: it always has its own meshes, with their own levels of detail)
    if (p) { this.ph.vx = this.ph.vy = this.ph.r = 0; this.speed = 0; this.vel.set(0, 0, 0); if (!this.built) { if (this.spec.meshy) this.build(); else this.sys.batchAdd(this); } }
    else { this.sys.batchRemove(this); this.build(); }
  }
  updateBox() {
    if (!this.box) return;
    const W2 = this.spec.W / 2, L2 = this.spec.L / 2;
    if (this.quat) {
      const H2 = this.spec.H / 2, e = _mat.makeRotationFromQuaternion(this.quat).elements;
      const cx = this.pos.x + e[4] * H2, cy = this.pos.y + e[5] * H2, cz = this.pos.z + e[6] * H2;
      const hx = Math.abs(e[0]) * W2 + Math.abs(e[4]) * H2 + Math.abs(e[8]) * L2;
      const hy = Math.abs(e[1]) * W2 + Math.abs(e[5]) * H2 + Math.abs(e[9]) * L2;
      const hz = Math.abs(e[2]) * W2 + Math.abs(e[6]) * H2 + Math.abs(e[10]) * L2;
      this.box.minX = cx - hx; this.box.maxX = cx + hx; this.box.minZ = cz - hz; this.box.maxZ = cz + hz;
      this.box.y0 = cy - hy; this.box.y1 = cy + hy;
      return;
    }
    const c = Math.abs(Math.cos(this.heading)), s = Math.abs(Math.sin(this.heading));
    const hx = W2 * c + L2 * s, hz = W2 * s + L2 * c;
    this.box.minX = this.pos.x - hx; this.box.maxX = this.pos.x + hx; this.box.minZ = this.pos.z - hz; this.box.maxZ = this.pos.z + hz;
    this.box.y0 = this.pos.y; this.box.y1 = this.pos.y + this.spec.H;
  }

  // ---- meshes ----------------------------------------------------------------------------------
  build() {
    if (this.built) return;
    this.built = true;
    const sys = this.sys, mdl = sys.model(this.type), M = sys.mats, s = this.spec;
    this.lampMats = M.lampSet(); this.plateMat = M.plateLit();
    if (mdl.meshy) buildMeshy(this, mdl, M); else this.buildParts(mdl, M, s);
    const blob = new THREE.Mesh(sys.aoGeometry, M.ao); blob.scale.set(this.spec.W + 0.75, 1, this.spec.L + 0.75); blob.position.y = 0.012; blob.renderOrder = -5; this.group.add(blob);
    this.aoBlobs = [blob];
    if (this.spec.style === 'supercar') { const b2 = new THREE.Mesh(sys.aoGeometry, M.ao); b2.scale.set(this.spec.W + 0.12, 1, this.spec.L + 0.1); b2.position.y = 0.014; b2.renderOrder = -5; this.group.add(b2); this.aoBlobs.push(b2); }
    this.ownGlare = sys.G.render?.kind === 'baseline' || !sys.G.render?.addLight;
    // glare cards: a soft bloom where each lamp is, facing only the way the lamp faces
    const glare = (color) => new THREE.SpriteMaterial({ map: getGlareTex(), color, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0, fog: false });
    const A = mdl.anchors;
    this.glare = { head: glare(0xfff2e0), tail: glare(0xff2a12), red: glare(0xff1818), blue: glare(0x2040ff) };
    const addSprite = (mat, p, size) => { const sp = new THREE.Sprite(mat); sp.position.set(p[0], p[1], p[2]); sp.scale.setScalar(size); sp.visible = false; sp.userData.size = size; this.chassis.add(sp); return sp; };
    this.sprites = { head: A.head.map((p) => addSprite(this.glare.head, p, 1.5)), tail: A.tail.map((p) => addSprite(this.glare.tail, p, 0.9)), bar: [] };
    if (A.bar) this.sprites.bar = [addSprite(this.glare.red, [A.bar[0], A.bar[1], A.bar[2]], 2.2), addSprite(this.glare.blue, [-A.bar[0], A.bar[1], A.bar[2]], 2.2)];
    this.handles = null;
    this.applyLights(0);
  }
  // the built cars' meshes: one geometry per material, doors included (split off when a door opens), wheels, extras
  buildParts(mdl, M, s) {
    const sys = this.sys;
    const matOf = (slot) => (slot === 'paint' ? M.paint(this.colorIndex) : slot === 'lens' ? M.lampsOff : slot === 'plate_r' ? this.plateMat : this.lampMats[slot] || M[slot] || M.matte);
    const noShadow = { glass: 1, tint: 1, decal: 1, glow: 1, plate: 1, plate_r: 1, clear: 1, badge: 1 };
    this.chassis = new THREE.Group(); this.hi = new THREE.Group();
    for (const name in mdl.hiParts) {
      let geom = mdl.hiParts[name];
      if (name === 'plate' || name === 'plate_r') geom = sys.plateGeometry(geom, this.plateIndex);
      const mesh = new THREE.Mesh(geom, name === 'glass' ? (s.style === 'supercar' ? M.glassDeep : M.glassHi) : matOf(name)); mesh.name = name;
      mesh.castShadow = !noShadow[name] && !name.startsWith('lamp'); mesh.receiveShadow = name !== 'glow';
      if (name === 'glass') mesh.renderOrder = 2; if (name === 'clear') mesh.renderOrder = 3; if (name === 'decal' || name === 'badge') mesh.renderOrder = 1;
      this.hi.add(mesh);
    }
    // parts that move on their own: the supercar's engine (trembles at idle) and wing (tips up as an air brake)
    this.ex = {};
    for (const ex of mdl.extras || []) {
      const g = new THREE.Group(); g.name = ex.name; g.position.fromArray(ex.pivot);
      for (const name in ex.geoms) { const mesh = new THREE.Mesh(ex.geoms[name], matOf(name)); mesh.name = name; mesh.position.fromArray(ex.pivot).negate(); mesh.castShadow = !noShadow[name]; mesh.receiveShadow = true; if (name === 'badge') mesh.renderOrder = 1; g.add(mesh); }
      this.hi.add(g); this.ex[ex.name] = g;
    }
    this.lo = new THREE.Mesh(mdl.dynLo.geometry, mdl.dynLo.slots.map(matOf)); this.lo.castShadow = true; this.lo.receiveShadow = true; this.lo.visible = false;
    this.chassis.add(this.hi, this.lo);
    this.wheels = [];
    for (const a of mdl.anchors.wheels) {
      const pivot = new THREE.Group(), spin = new THREE.Group();
      const wm = (!a.front && mdl.wheelR) || mdl.wheel, wr = a.r || this.spec.wr;
      pivot.add(spin); pivot.position.set(a.x, wr, a.z);
      if (wm.parts) {   // a Blender-built wheel (authored.js): each part its own material, the fixed ones (the caliper) on the hub
        for (const p of wm.parts) { const m = new THREE.Mesh(p.geo, matOf(p.slot)); m.name = p.part; m.castShadow = !p.fixed; m.receiveShadow = true; (p.fixed ? pivot : spin).add(m); }
      } else {
        const t = new THREE.Mesh(wm.tyre, M.matte), r = new THREE.Mesh(wm.rim, M.metal);
        t.castShadow = r.castShadow = true; t.receiveShadow = r.receiveShadow = true;
        spin.add(t, r);
      }
      if (wm.fixed) { const c = new THREE.Mesh(wm.fixed, M[wm.fixedMat] || M.caliper || matOf('paint')); c.name = 'caliper'; c.castShadow = false; pivot.add(c); }   // brake caliper: steers with the wheel, does not spin
      const base = a.x < 0 ? Math.PI : 0; pivot.rotation.y = base;
      this.wheels.push({ pivot, spin, base, front: a.front, sign: a.x < 0 ? -1 : 1, x: a.x, z: a.z, r: wr });
      this.group.add(pivot);
    }
    this.group.add(this.chassis);
  }
  ensureHandles() {
    if (this.handles || !this.sys.G.render?.addLight) return;
    const add = (o) => { try { return this.sys.G.render.addLight({ cat: 'vehicle', ...o }); } catch { return null; } };
    const bm = this.spec.beam || { intensity: 3000, angle: 0.55, penumbra: 0.7 };
    this.handles = {
      spots: [0, 1].map(() => add({ type: 'spot', pos: [0, 0.6, 0], dir: [0, -0.1, 1], color: 0xfff0dc, intensity: bm.intensity, distance: 70, angle: bm.angle, penumbra: bm.penumbra, on: false, halo: true, haloSize: 0.4 })),
      // the supercar's open engine bay keeps a little light of its own at night
      bay: this.spec.bay ? add({ type: 'point', pos: [0, 1, 0], color: 0xffc9a0, intensity: 9, distance: 1.7, on: false }) : null,
      parkHalo: [0, 1].map(() => add({ type: 'point', pos: [0, 0.6, 0], color: 0xf4f0ff, intensity: 10, distance: 3, on: false, haloOnly: true, haloSize: 0.4 })),
      tailHalo: [0, 1].map(() => add({ type: 'point', pos: [0, 0.6, 0], color: 0xff2410, intensity: 6, distance: 3, on: false, haloOnly: true, haloSize: 0.6 })),
      // the red the tail lamps throw on the wet road behind the car
      // (a spot aimed back and down, so it cannot light the car's own wheels or the road under it)
      tail: add({ type: 'spot', pos: [0, 0.6, 0], dir: [0, -0.5, -1], color: 0xff1c0c, intensity: 32, distance: 7, angle: 0.95, penumbra: 0.9, on: false }),
      // the white the reversing lamps throw on the road behind
      rev: add({ type: 'spot', pos: [0, 0.6, 0], dir: [0, -0.5, -1], color: 0xf2f4ff, intensity: 90, distance: 11, angle: 0.9, penumbra: 0.85, on: false }),
      cabin: null,
      // the light bar throws hard red and blue over the road, the facades and the cars around it
      red: this.isPolice ? add({ type: 'point', pos: [0, 1.6, 0], color: 0xff1408, intensity: 520, distance: 38, on: false, halo: true, haloSize: 2.0 }) : null,
      blue: this.isPolice ? add({ type: 'point', pos: [0, 1.6, 0], color: 0x1438ff, intensity: 700, distance: 38, on: false, halo: true, haloSize: 2.0 }) : null,
    };
    if (this.lightState.cabin) this.handles.cabin = add({ type: 'point', pos: [0, 1.1, 0], color: 0xffd9a8, intensity: 5, distance: 2.4, on: true });
  }

  // ---- contract methods -------------------------------------------------------------------------
  lights(o = {}) {
    for (const k in o) this.lightState[k] = !!o[k];
    if ((o.head || o.siren || o.park || o.cabin) && !this.built) { this.sys.batchRemove(this); this.build(); }
    if (this.built) this.applyLights(0);
  }
  toWorld(lx, ly, lz, out = new THREE.Vector3()) {
    if (this.quat) return out.set(lx, ly, lz).applyQuaternion(this.quat).add(this.pos);
    const sh = Math.sin(this.heading), ch = Math.cos(this.heading);
    return out.set(this.pos.x + lx * ch + lz * sh, this.pos.y + ly, this.pos.z - lx * sh + lz * ch);
  }
  doorPos(side = 'L') { const sg = side === 'R' ? -1 : 1; return this.toWorld(sg * (this.spec.W / 2 + 0.55), 0, this.spec.bPillarZ + 0.45); }
  // ---- doors ----------------------------------------------------------------------
  // The two front doors hinge at their front edge. setDoor('L' | 'R', angle) swings one open (radians, 0 = shut,
  // about 1.1 = fully open); while any door is open the car draws its body without the doors and each door as its
  // own group turning about the hinge line; shut again, it goes back to the one-piece model.
  get doorInfo() { return this.sys.model(this.type).anchors.door; }
  setDoor(side, angle) {
    const A = this.doorA || (this.doorA = { L: 0, R: 0 }); angle = Math.max(0, Math.min(1.35, angle || 0));
    if (A[side] === angle) return; A[side] = angle;
    const open = A.L > 1e-3 || A.R > 1e-3;
    if (open && !this.built) { this.sys.batchRemove(this); this.build(); }
    if (!this.built) return;
    if (open !== !!this.doorsSplit) this.splitDoors(open);
    if (this.doorG) for (const sd of ['L', 'R']) { const r = this.doorRot(sd, A[sd]); this.doorG[sd].rotation.set(r.x, r.y, 0, 'YXZ'); }
  }
  doorAngle(side) { return this.doorA ? this.doorA[side] : 0; }
  // how a door turns for an opening angle: about the upright hinge line, or (hinge 'up') mostly upward about the car's
  // cross axis with a little outward swing, the hinge being at the door's front top corner
  doorRot(side, a) { const sg = side === 'L' ? 1 : -1; return this.doorInfo.hinge === 'up' ? { x: a * 1.03, y: -sg * a * 0.11 } : { x: 0, y: -sg * a }; }
  splitDoors(on) {
    if (this.meshy) { this.doorsSplit = on; return; }   // (a Meshy car's doors are always their own pieces)
    const mdl = this.sys.model(this.type), sp = mdl.split(), M = this.sys.mats, D = mdl.anchors.door;
    for (const mesh of this.hi.children) if (mesh.isMesh && sp.body[mesh.name]) mesh.geometry = on ? sp.body[mesh.name] : mdl.hiParts[mesh.name];
    if (on && !this.doorG) {
      this.doorG = {};
      for (const side of ['L', 'R']) {
        const sg = side === 'L' ? 1 : -1, pivot = new THREE.Group(), inner = new THREE.Group(); pivot.name = 'door_' + side;
        pivot.position.set(sg * D.xHinge, D.yHinge || 0, D.zHinge); inner.position.set(-sg * D.xHinge, -(D.yHinge || 0), -D.zHinge); pivot.add(inner);
        for (const name in sp[side]) {
          const like = this.hi.children.find((m) => m.name === name);
          const mesh = new THREE.Mesh(sp[side][name], like ? like.material : M.matte); mesh.name = name;
          mesh.castShadow = like ? like.castShadow : true; mesh.receiveShadow = true; mesh.renderOrder = like ? like.renderOrder : 0;
          inner.add(mesh);
        }
        this.hi.add(pivot); this.doorG[side] = pivot;
      }
    }
    if (this.doorG) this.doorG.L.visible = this.doorG.R.visible = on;
    this.doorsSplit = on;
  }
  // a point that rides on a door, in the world: 'handle' (outside), 'pull' (the armrest inside), 'edge' (its rear edge)
  doorPoint(side, which, out = new THREE.Vector3()) {
    const D = this.doorInfo, sg = side === 'L' ? 1 : -1, r = this.doorRot(side, this.doorAngle(side)), yH = D.yHinge || 0;
    const p = which === 'edge' ? [D.xHinge + 0.03, D.handle[1], D.zRear] : D[which];
    _v.set(sg * p[0] - sg * D.xHinge, p[1] - yH, p[2] - D.zHinge).applyEuler(_e.set(r.x, r.y, 0, 'YXZ'));
    return this.toWorld(sg * D.xHinge + _v.x, yH + _v.y, D.zHinge + _v.z, out);
  }
  // where the driver's head is for seat 'L' (driver) or 'R' (front passenger), and how far the seat sits above a saloon's
  seatLocal(side = 'L') { const s = this.sys.model(this.type).anchors.seat; return [side === 'R' ? -s[0] : s[0], s[1], s[2]]; }
  seatPos() { const s = this.sys.model(this.type).anchors.seat; return this.toWorld(s[0], s[1], s[2]); }
  damage(amount, point) {
    this.health = Math.max(0, this.health - (amount || 0)); this.lastDamage = { amount, point: point ? point.clone?.() || point : null };
    if (this.built) { this.bobV -= Math.min(1.2, (amount || 0) * 0.05); }
  }
  jolt(rollImp = 0, bobImp = 0) {
    if (!this.built || this.overturned) return;
    this.rollV = (this.rollV || 0) + rollImp;
    this.bobV = (this.bobV || 0) + bobImp;
  }

  // ---- per-frame visuals -------------------------------------------------------------------------
  applyLights(dt) {
    // Time of day: in daylight nobody drives with lamps on, so head, parking and cabin lights stay
    // off whatever was asked for (brake lamps, indicators and the light bar still work).
    const day = this.sys.G.tod ? !this.sys.G.tod.cur.headlights : false;
    const L = day ? Object.assign(this._dayL || (this._dayL = {}), this.lightState, { head: false, park: false, cabin: false }) : this.lightState;
    const lm = this.lampMats, p = this.ph, c = this.controls;
    const awake = !this._parked;
    // a show car greets the lead: at night, with him within 15 m (or in it), its running lamps and the engine-bay lights come on
    let greet = false;
    if (this.spec.bay && !day) { const pl = this.sys.G.game?.world?.player; if (pl && (pl.vehicle === this || (pl.pos && pl.pos.distanceToSquared(this.pos) < 225))) greet = true; }
    this._greet = greet;
    const brake = L.brake || (awake && (c.brake > 0.05 || c.handbrake || (c.throttle * p.vx < 0 && Math.abs(p.vx) > 0.6)));
    const reverse = L.reverse || (awake && p.vx < -0.3 && c.throttle < 0);
    // Emissive levels are set to clip: a lamp is far brighter than anything it lights, and the
    // projector core carries a vertex-colour falloff, so only its centre blows out.
    const tailOn = L.head || L.park || greet;
    lm.lamp_head.emissiveIntensity = L.head ? 36 : 0;
    lm.lamp_drl.emissiveIntensity = L.head ? 4.5 : awake ? (day ? 2.2 : 4.5) : L.park || greet ? 3 : 0;
    lm.lamp_tail.emissiveIntensity = tailOn ? 5.5 : 0;
    lm.lamp_brake.emissiveIntensity = brake ? 30 : tailOn ? 1.3 : 0;   // the brake lamp glows faintly with the tail lamps
    lm.lamp_rev.emissiveIntensity = reverse ? 26 : 0;
    lm.lamp_plate.emissiveIntensity = tailOn ? 8 : 0; this.plateMat.emissiveIntensity = tailOn ? 0.8 : 0;
    this.sirenT += dt;
    const blink = L.hazard && (this.sirenT % 0.9) < 0.45;
    lm.lamp_ind.emissiveIntensity = blink ? 14 : 0;
    lm.taxi_sign.emissiveIntensity = (awake || L.head) && !day ? 2.2 : 0;
    lm.glow.color.setScalar(!day && (awake || L.head || L.cabin || greet) ? 0.3 : 0.02);   // (a dim instrument and accent glow, not a floodlight)
    // Light bar, one-second cycle: the red side fires for half of it, then the blue side. Within a
    // side the two groups of modules double-flash one after the other; the white takedown lamps
    // strobe as the sides change over.
    let rA = false, rB = false, bA = false, bB = false, wh = false;
    if (L.siren) {
      const t = this.sirenT % 1.0, u = t % 0.5, a = u < 0.2 && (u % 0.1) < 0.055, b = u >= 0.22 && u < 0.42 && ((u - 0.22) % 0.1) < 0.055;
      if (t < 0.5) { rA = a; rB = b; } else { bA = a; bB = b; }
      wh = u >= 0.43 && ((u - 0.43) % 0.035) < 0.02;
    }
    const red = rA || rB, blue = bA || bB;
    lm.lb_red.emissiveIntensity = rA ? 70 : 0; lm.lb_red2.emissiveIntensity = rB ? 70 : 0;
    lm.lb_blue.emissiveIntensity = bA ? 90 : 0; lm.lb_blue2.emissiveIntensity = bB ? 90 : 0;
    lm.lb_white.emissiveIntensity = wh ? 50 : 0;
    this._lit = { head: L.head, brake, red, blue, tail: tailOn };
    if (L.head || L.siren || brake || reverse || L.park || L.cabin || greet || (this.spec.bay && awake && !day)) this.ensureHandles();
    // headers and tail pipes: heat builds under hard throttle at speed and fades slowly; the glow follows it
    if (lm.hot) { const hard = awake && c.throttle > 0.6 && Math.abs(p.vx) > 14 ? 1 : 0; this.heat = (this.heat || 0) + (hard - (this.heat || 0)) * Math.min(1, dt * (hard ? 0.3 : 0.07)); lm.hot.emissiveIntensity = this.heat * this.heat * (day ? 1.2 : 2.6); }
    this._braking = brake;
    // just after a hard hit the lamps flicker (crash.js sets flicker, in seconds)
    if (this.flicker > 0) { const t = this.sys.G.time.t, off = Math.sin(t * 53) + Math.sin(t * 31) < 0; if (off) for (const m of Object.values(lm)) if (m && m.emissiveIntensity !== undefined && m !== lm.hot) m.emissiveIntensity *= 0.08; }
    if (this.meshy) meshyLamps(this);
    const H = this.handles;
    if (H) {
      const A = this.sys.model(this.type).anchors, sh = Math.sin(this.heading), ch = Math.cos(this.heading);
      const aimDir = (out, y, z) => (this.quat ? out.set(0, y, z).applyQuaternion(this.quat).normalize() : out.set(sh * z, y, ch * z).normalize());
      for (let i = 0; i < 2; i++) { const h = H.spots[i]; if (!h) continue; h.on = L.head; if (L.head) { this.toWorld(A.head[i][0] * 0.9, A.head[i][1], A.head[i][2] + 0.05, h.pos); aimDir(h.dir, this.spec.beam ? this.spec.beam.pitch : -0.13, 1); } }
      if (H.bay) { H.bay.on = !day && (awake || L.head || L.park || greet); if (H.bay.on) this.toWorld(0, 0.98, -1.55, H.bay.pos); }
      for (let i = 0; i < 2; i++) { const h = H.parkHalo[i]; if (!h) continue; h.on = L.park && !L.head; if (h.on) this.toWorld(A.head[i][0], A.head[i][1] + 0.04, A.head[i][2], h.pos); }
      if (H.tail) { H.tail.on = L.head || brake; H.tail.intensity = brake ? 45 : 7; this.toWorld(0, A.tail[0][1], A.zR - 0.12, H.tail.pos); aimDir(H.tail.dir, -1.1, -1); }   // (wave 3, was 120 / 32: a tail lamp is a few candela, a faint red on the wet road; braking clearly more)
      for (let i = 0; i < 2; i++) { const h = H.tailHalo[i]; if (!h) continue; h.on = tailOn || brake; h.intensity = brake ? 60 : 7; this.toWorld(A.tail[i][0], A.tail[i][1], A.tail[i][2] - (this.meshy ? 0.45 : 0.03), h.pos); }   // (a Meshy car's tail lamps sit on its rear deck: the red glow is kept off its own white haunches)
      if (H.rev) { H.rev.on = reverse; if (reverse) { this.toWorld(0, A.tail[0][1], A.zR - 0.15, H.rev.pos); aimDir(H.rev.dir, -0.75, -1); } }
      if (H.cabin) { H.cabin.on = !!L.cabin; this.toWorld(0, 1.12, A.zBp, H.cabin.pos); }
      // the two sides' lights sit above the bar so they wash the road and the walls, not the roof
      if (H.red) { H.red.on = red; this.toWorld(0.45, A.bar[1] + 0.09, A.bar[2], H.red.pos); }
      if (H.blue) { H.blue.on = blue; this.toWorld(-0.45, A.bar[1] + 0.09, A.bar[2], H.blue.pos); }
    }
  }
  updateGlare(cam) {
    if (!this.ownGlare) return;
    const dx = cam.position.x - this.pos.x, dz = cam.position.z - this.pos.z, d = Math.hypot(dx, dz) || 1;
    const facing = (dx * Math.sin(this.heading) + dz * Math.cos(this.heading)) / d, lit = this._lit, G = this.glare;
    const grow = 1 + d * 0.035;
    G.head.opacity = lit.head ? sstep(0.05, 0.75, facing) * 0.95 : 0;
    G.tail.opacity = lit.brake ? sstep(0.05, 0.7, -facing) * 0.8 : lit.tail ? sstep(0.05, 0.7, -facing) * 0.28 : 0;
    G.red.opacity = lit.red ? 0.9 : 0; G.blue.opacity = lit.blue ? 0.95 : 0;
    for (const s of this.sprites.head) { s.visible = G.head.opacity > 0.01; s.scale.setScalar(s.userData.size * grow); }
    for (const s of this.sprites.tail) { s.visible = G.tail.opacity > 0.01; s.scale.setScalar(s.userData.size * (lit.brake ? 1.3 : 1) * grow); }
    if (this.sprites.bar.length) { this.sprites.bar[0].visible = lit.red; this.sprites.bar[1].visible = lit.blue; for (const s of this.sprites.bar) s.scale.setScalar(s.userData.size * grow); }
  }
  // dt: frame time. Follows the ground (kerbs), leans the body, turns the wheels, runs the lamps.
  updateVisual(dt, cam) {
    const sys = this.sys, s = this.spec, p = this.ph, g = this.group, sim = !!this.quat;
    if (sim) g.quaternion.copy(this.quat); else g.rotation.set(0, this.heading, 0);
    if (!this.built) return;
    if (this.aoBlobs) for (const b of this.aoBlobs) b.visible = !this.overturned;
    let gp = 0, gr = 0;
    if (!sim) {
      const k = 1 - Math.exp(-dt * 16);
      let sum = 0, bump = 0;
      for (let i = 0; i < 4; i++) {
        const w = this.wheels[i]; this.toWorld(w.x, 0, w.z, _v);
        const gy = sys.groundY(_v.x, _v.z); if (Math.abs(gy - this.gy[i]) > 0.05 && dt > 0) bump += 1; this.gy[i] = gy; sum += gy;
      }
      const target = sum / 4;
      if (bump && Math.abs(p.vx) > 0.5) { this.bobV += 0.9 * bump; p.vx *= 1 - 0.012 * bump; }
      this.pos.y += (target - this.pos.y) * k;
      gp = Math.atan2((this.gy[0] + this.gy[1] - this.gy[2] - this.gy[3]) / 2, s.wb);
      gr = Math.atan2((this.gy[0] + this.gy[2] - this.gy[1] - this.gy[3]) / 2, s.W - s.tw);
    }
    // body: roll out of the corner, squat and dive, on springs that overshoot a little and settle (wave 13: weight).
    // How far it leans comes from the body's height (a tall car rolls more): at 1 g about 2 degrees for the supercar,
    // 3 for a saloon, 4 for an SUV; braking at 1 g dips the nose about 1.5 to 2.5 degrees.
    const rk = 0.0026 + 0.0058 * Math.max(0, s.H - 1.0), pk = 0.0026 + 0.0028 * Math.max(0, s.H - 1.0);
    const lean = this.overturned ? 0 : 1;
    const rollT = Math.max(-0.085, Math.min(0.085, p.ay * rk)) * lean + gr, pitchT = Math.max(-0.055, Math.min(0.055, -p.ax * pk)) * lean - gp;
    if (dt > 0) {
      const n = Math.ceil(dt / 0.02), h = dt / n;
      for (let i = 0; i < n; i++) {
        this.rollV = (this.rollV || 0) + (-90 * (this.roll - rollT) - 2 * 0.55 * 9.5 * (this.rollV || 0)) * h; this.roll += this.rollV * h;
        this.pitchV = (this.pitchV || 0) + (-72 * (this.pitch - pitchT) - 2 * 0.6 * 8.5 * (this.pitchV || 0)) * h; this.pitch += this.pitchV * h;
      }
    }
    this.bobV += (-this.bob * 90 - this.bobV * 11) * dt; this.bob += this.bobV * dt;
    this.bob = Math.max(this.spec.bobMin ?? -0.07, Math.min(0.09, this.bob));   // (bobMin: a stiff supercar sinks less, so its tyres stay under the wings)
    // Road undulations sampled in metres. Rear axle follows front through the
    // same patch. Only the sprung body moves, contact patches stay grounded.
    const travel = (p.spin - (this.lastSpin ?? 0)) * s.wr;
    this.lastSpin = p.spin;
    const tanSteer = Math.tan(p.steer * (s.visLock ?? 1));
    const flex = sstepRoad(Math.abs(p.vx));
    const frontRide = roadHeight(this.pos.x, this.pos.z, this.heading, this.wheels[0].z) * flex;
    const rearRide = roadHeight(this.pos.x, this.pos.z, this.heading, this.wheels[2].z) * flex;
    this.chassis.rotation.z = this.roll + (this.rock || 0); this.chassis.rotation.x = this.pitch + (rearRide - frontRide) / s.wb;
    this.chassis.position.y = this.bob * 0.55 + (frontRide + rearRide) * 0.5;
    if (this.ex.engine) { const run = !this._parked && !!(this.driver || Math.abs(p.vx) > 0.2), t = sys.G.time.t, rev = 1 + Math.min(1, Math.abs(p.vx) / 30); this.ex.engine.position.y = run ? 0.0013 * Math.sin(t * 88 * rev) : 0; this.ex.engine.rotation.z = run ? 0.0028 * Math.sin(t * 61 * rev + 1) : 0; }
    // the steering wheel turns about its raked column, about 15:1 to the road wheels (+steer = left: anticlockwise to the driver)
    if (this.ex.steer) { const a = this.sys.model(this.type).anchors.steer, rk = a ? a[3] : 0.42; this.ex.steer.quaternion.setFromAxisAngle(_steerAxis.set(0, Math.sin(rk), Math.cos(rk)), -p.steer * 15); }
    if (this.ex.wing) { const up = this._braking && !this.controls.handbrake && p.vx > 12 ? 1 : 0; this.wingA = (this.wingA || 0) + (up - (this.wingA || 0)) * (1 - Math.exp(-dt * 7)); this.ex.wing.rotation.x = this.wingA * 0.5; }
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      w.pivot.position.y = w.r + (this.susp ? this.susp[i] : this.gy[i] - this.pos.y);
      // Ackermann geometry. Inside wheels describe smaller circles. Integrate
      // each angle so neither unlocking nor dropping wheelspin resets the tread.
      const radiusRatio = Math.max(0.4, 1 - w.x * tanSteer / s.wb);
      const turn = w.front ? Math.atan2(tanSteer, radiusRatio) : 0;
      w.pivot.rotation.y = w.base + turn;
      if (w.front || !this.controls.handbrake) {
        const step = travel * radiusRatio / (Math.cos(turn) * w.r);
        w.spin.rotation.x += w.sign * (step + (w.front ? 0 : p.wheelspin * dt * 60));
      }
    }
    // level of detail
    const d2 = cam ? cam.position.distanceToSquared(this.pos) : 0;
    let far;
    if (this.meshy) far = meshyLod(this, d2) === 0;
    else { far = this.lo.visible ? d2 > 38 * 38 : d2 > 44 * 44; this.hi.visible = !far; this.lo.visible = far; for (const w of this.wheels) w.pivot.visible = !far; }
    this.applyLights(dt);
    if (cam) this.updateGlare(cam);
    // spray off the wet road from the rear wheels, and smoke from a badly damaged engine
    const fx = sys.G.fx, sp = Math.abs(p.vx);
    if (fx && dt > 0 && !far) {
      this.fxT = (this.fxT || 0) + dt;
      if (this.fxT > 0.05) {
        this.fxT = 0;
        if (sp > 5 && fx.tireSpray) for (let i = 2; i < 4; i++) {
          if (sim && fx.streetEnabled && (this.overturned || !(p.rearContact & (1 << (i - 2))))) continue;
          const w = this.wheels[i];
          fx.tireSpray(this.toWorld(w.x, 0.05, w.z - 0.3, _v), this.vel, Math.min(1, sp / 28) * (this.controls.handbrake ? 1.6 : 1));
        }
        if (this.health < 35 && fx.smoke) fx.smoke(this.toWorld(0, s.H * 0.62, s.L * (fx.streetEnabled && s.style === 'supercar' ? -.31 : .36), _v), { size: 0.6, dark: this.health < 15 });
      }
    }
  }
  dispose() {
    const col = this.sys.G.collision;
    if (this.box) col.remove(this.box); if (this.target) col.removeTarget?.(this.target);
    if (this.handles) { for (const h of [...this.handles.spots, ...this.handles.parkHalo, ...this.handles.tailHalo, this.handles.tail, this.handles.cabin, this.handles.bay, this.handles.red, this.handles.blue]) h?.remove?.(); }
    this.sys.G.scene.remove(this.group);
  }
}
