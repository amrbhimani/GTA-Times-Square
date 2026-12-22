import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import initJolt from 'jolt-physics/wasm-compat';
import { makeCollision } from '../../src/core/collision.js';
import { makeEvents } from '../../src/core/util.js';
import { SPECS } from '../../src/vehicles/specs.js';
import { initPhysics, stepVehicle, collidePair, H_STEP } from '../../src/vehicles/physics.js';
import { createJoltBackend } from '../../src/vehicles/jolt/index.js';
import { ensureBreakables, mergePrototype } from '../../src/world/breakables.js';

const J = await initJolt();

function makeHarness({ groundY = () => 0, bounds = null, decks = null } = {}) {
  const G = {
    collision: makeCollision(groundY),
    events: makeEvents(),
    weather: { grip: 1 },
    decks: decks || [],
    scene: new THREE.Scene(),
  };
  const sys = {
    G,
    list: [],
    groundY,
    bounds,
  };
  const backend = createJoltBackend(J, sys);

  function spawn(type, o = {}) {
    const s = SPECS[type] || SPECS.sedan;
    const v = {
      type: s.type,
      spec: s,
      pos: new THREE.Vector3(o.x || 0, o.y !== undefined ? o.y : groundY(o.x || 0, o.z || 0), o.z || 0),
      heading: o.heading || 0,
      speed: 0,
      vel: new THREE.Vector3(),
      dims: { length: s.L, width: s.W, height: s.H, wheelbase: s.wb },
      controls: { throttle: 0, brake: 0, steer: 0, handbrake: false },
      onHit: null,
      health: 100,
      shove: null,
      driver: o.driver || null,
      isTraffic: !!o.isTraffic,
      _parked: !!o.parked,
      get parked() { return this._parked; },
      set parked(val) {
        this._parked = !!val;
        if (this._parked && !this.box) {
          this.box = G.collision.addBox({ minX: 0, maxX: 0, minZ: 0, maxZ: 0, y0: 0, y1: s.H, tag: 'vehicle', ref: this });
          this.updateBox();
        } else if (!this._parked && this.box) {
          G.collision.remove(this.box);
          this.box = null;
        }
      },
      box: null,
      batch: null,
      quat: null,
      susp: null,
      overturned: false,
      updateBox() {
        if (!this.box) return;
        const c = Math.abs(Math.cos(this.heading)), sn = Math.abs(Math.sin(this.heading));
        const hx = (s.W / 2) * c + (s.L / 2) * sn, hz = (s.W / 2) * sn + (s.L / 2) * c;
        this.box.minX = this.pos.x - hx; this.box.maxX = this.pos.x + hx;
        this.box.minZ = this.pos.z - hz; this.box.maxZ = this.pos.z + hz;
        this.box.y0 = this.pos.y; this.box.y1 = this.pos.y + s.H;
      },
      damage(amount) { this.health = Math.max(0, this.health - (amount || 0)); },
    };
    initPhysics(v);
    if (v._parked) {
      v.box = G.collision.addBox({ minX: 0, maxX: 0, minZ: 0, maxZ: 0, y0: 0, y1: s.H, tag: 'vehicle', ref: v });
      v.updateBox();
    }
    sys.list.push(v);
    return v;
  }

  function remove(v) {
    const i = sys.list.indexOf(v);
    if (i >= 0) sys.list.splice(i, 1);
    backend.release(v);
    if (v.box) { G.collision.remove(v.box); v.box = null; }
  }

  function stepFor(secs, fn) {
    const n = Math.round(secs / H_STEP);
    for (let i = 0; i < n; i++) {
      if (fn && fn(i * H_STEP) === false) return i * H_STEP;
      backend.step(H_STEP);
    }
    return secs;
  }

  return { G, sys, backend, spawn, remove, stepFor };
}

test('jolt sedan sits still, drives, brakes without creep, and reverses', () => {
  const h = makeHarness();
  try {
    const v = h.spawn('sedan', { x: 0, z: 0, heading: 0, driver: {} });
    let hitEvents = 0;
    h.G.events.on('vehicle_hit', () => hitEvents++);
    h.stepFor(2);
    assert.ok(Math.abs(v.pos.x) < 0.02, `x drifted: ${v.pos.x}`);
    assert.ok(Math.abs(v.pos.z) < 0.02, `z drifted: ${v.pos.z}`);
    assert.ok(Math.abs(v.pos.y) < 0.03, `y off ground: ${v.pos.y}`);
    assert.ok(Math.abs(v.speed) < 0.02, `speed non-zero at rest: ${v.speed}`);

    v.controls.throttle = 1;
    const t100 = h.stepFor(20, () => v.speed < 100 / 3.6);
    assert.ok(Math.abs(t100 - 6.83) / 6.83 < 0.05, `0-100 off >5% from 6.83: ${t100.toFixed(2)}s`);
    assert.ok(Math.abs(v.pos.x) < 0.2, `veered sideways: ${v.pos.x}`);

    const z0 = v.pos.z;
    v.controls.throttle = 0; v.controls.brake = 1;
    const tb = h.stepFor(10, () => v.speed > 0.02);
    const brakeDist = v.pos.z - z0;
    assert.ok(Math.abs(tb - 2.02) / 2.02 < 0.05, `brake time off >5% from 2.02: ${tb.toFixed(2)}s`);
    assert.ok(Math.abs(brakeDist - 27.61) / 27.61 < 0.05, `brake dist off >5% from 27.61: ${brakeDist.toFixed(2)}m`);

    const stopZ = v.pos.z;
    h.stepFor(2);
    assert.ok(Math.abs(v.pos.z - stopZ) < 0.02, `crept after stop: ${v.pos.z - stopZ}`);

    v.controls.brake = 0; v.controls.throttle = -1;
    h.stepFor(8);
    assert.ok(Math.abs(Math.abs(v.speed) - 10.29) / 10.29 < 0.05, `reverse speed off >5%: ${v.speed.toFixed(2)}`);
    assert.equal(hitEvents, 0, `ordinary driving fired ${hitEvents} vehicle_hit events`);

    h.remove(v);
  } finally {
    h.backend.dispose();
  }
});

test('jolt steering sign and low-speed turning circle match legacy within 5%', () => {
  const h = makeHarness();
  try {
    const v = h.spawn('sedan', { x: 0, z: 0, heading: 0, driver: {} });
    v.controls.throttle = 0.5;
    h.stepFor(1.5);
    const h0 = v.heading;
    v.controls.steer = 1;
    h.stepFor(1);
    assert.ok(v.heading - h0 > 0.2, `steer sign wrong: dHeading=${v.heading - h0}`);
    h.remove(v);

    const c = h.spawn('sedan', { x: 0, z: 0, heading: 0, driver: {} });
    c.controls.steer = 1;
    let minX = c.pos.x, maxX = c.pos.x;
    h.stepFor(40, () => {
      c.controls.throttle = c.speed < 3.5 ? 0.3 : 0.04;
      minX = Math.min(minX, c.pos.x);
      maxX = Math.max(maxX, c.pos.x);
    });
    const dia = maxX - minX;
    assert.ok(Math.abs(dia - 6.59) / 6.59 < 0.05, `turn diameter off >5% from 6.59: ${dia.toFixed(2)}m`);
    h.remove(c);
  } finally {
    h.backend.dispose();
  }
});

test('jolt high-speed impact with thin barrier does not tunnel', () => {
  const h = makeHarness();
  try {
    const wall = h.G.collision.addBox({ minX: -20, maxX: 20, minZ: 120, maxZ: 120.25, y0: 0, y1: 3, tag: 'barrier' });
    const v = h.spawn('supercar', { x: 0, z: 0, heading: 0, driver: {} });
    let onHits = 0, maxImpact = 0, lastNormal = null;
    v.onHit = (e) => { onHits++; maxImpact = Math.max(maxImpact, e.speed); lastNormal = e.normal; };
    let events = 0;
    h.G.events.on('vehicle_hit', () => { events++; });
    v.controls.throttle = 1;
    let maxNose = -Infinity;
    h.stepFor(6, () => {
      maxNose = Math.max(maxNose, v.pos.z + v.dims.length / 2);
    });
    assert.ok(maxNose < 120.3, `supercar tunnelled through thin barrier: maxNose=${maxNose.toFixed(2)}`);
    assert.ok(onHits >= 1, `expected onHit call, got ${onHits}`);
    assert.equal(onHits, events);
    assert.ok(v.health < 50, 'high-speed barrier hit should cause major damage');
    assert.ok(maxImpact > 30, `expected high impact, got ${maxImpact.toFixed(1)}`);
    assert.ok(lastNormal && lastNormal.z < -0.5, `normal should push back (-Z)`);
    h.remove(v);
    h.G.collision.remove(wall);
  } finally {
    h.backend.dispose();
  }
});

test('jolt car-to-car head-on, corner clip, and parked car settling', () => {
  const h = makeHarness();
  try {
    const a = h.spawn('sedan', { x: 0, z: 0, heading: 0, driver: {} });
    const b = h.spawn('sedan', { x: 0, z: 45, heading: Math.PI, driver: {} });
    a.controls.throttle = 1; b.controls.throttle = 1;
    let hitsA = 0, hitsB = 0;
    a.onHit = () => hitsA++; b.onHit = () => hitsB++;
    h.stepFor(4);
    const gap = b.pos.z - a.pos.z;
    assert.ok(gap >= (a.dims.length + b.dims.length) / 2 - 0.5, `cars passed through each other: gap=${gap.toFixed(2)}`);
    assert.ok(a.health<85 && b.health<85, 'head-on collision should damage both cars');
    assert.ok(hitsA >= 1 && hitsB >= 1, `expected hits on both cars: a=${hitsA}, b=${hitsB}`);
    h.remove(a); h.remove(b);

    // Off-centre corner clip: taxi clips rear corner of parked SUV
    const suv = h.spawn('suv', { x: 0, z: 30, heading: 0, parked: true });
    const taxi = h.spawn('taxi', { x: 1.35, z: 0, heading: 0, driver: {} });
    taxi.controls.throttle = 1;
    let peakTaxiHeading = 0;
    h.stepFor(4.5, () => {
      if (taxi.pos.z > 24) taxi.controls.throttle = 0;
      peakTaxiHeading = Math.max(peakTaxiHeading, Math.abs(taxi.heading));
    });
    const suvMoved = Math.hypot(suv.pos.x, suv.pos.z - 30);
    assert.ok(peakTaxiHeading > 0.08, `taxi did not turn on corner clip: peakHeading=${peakTaxiHeading.toFixed(3)}`);
    assert.ok(suvMoved > 0.3, `parked SUV did not shift: moved=${suvMoved.toFixed(2)}`);
    assert.ok(Math.abs(suv.heading) > 0.03, `parked SUV did not rotate: heading=${suv.heading.toFixed(3)}`);
    // Check parked SUV settles back to sleep while still near a live car
    const watch = h.spawn('sedan', { x: 8, z: 30, heading: 0, driver: {} });
    h.remove(taxi);
    h.stepFor(4);
    const st = h.backend.stats();
    assert.equal(st.cars.parked, 1, 'parked SUV body should still exist near watch car');
    assert.equal(st.activeBodies, 1, `parked SUV never went back to sleep (activeBodies=${st.activeBodies})`);
    h.remove(watch);
    h.remove(suv);
  } finally {
    h.backend.dispose();
  }
});

test('jolt heavy SUV vs light hatch and multi-car pileup stay finite and valid', () => {
  const h = makeHarness();
  try {
    // Heavy SUV hits stationary light hatch head-on
    const suv = h.spawn('suv', { x: 0, z: 0, heading: 0, driver: {} });
    const hatch = h.spawn('hatch', { x: 0, z: 30, heading: 0, driver: {} });
    suv.controls.throttle = 1;
    h.stepFor(4.5);
    assert.ok(hatch.pos.z > 33, `hatch not pushed forward enough by SUV: z=${hatch.pos.z}`);
    assert.ok(Number.isFinite(suv.pos.x) && Number.isFinite(hatch.pos.z), 'NaN transform after SUV-vs-hatch');
    h.remove(suv); h.remove(hatch);

    // 4-car pileup
    const cars = [
      h.spawn('sedan', { x: 0, z: 0, heading: 0, driver: {} }),
      h.spawn('hatch', { x: 0.4, z: 16, heading: Math.PI, driver: {} }),
      h.spawn('suv', { x: -16, z: 8, heading: Math.PI / 2, driver: {} }),
      h.spawn('pickup', { x: 16, z: 8, heading: -Math.PI / 2, driver: {} }),
    ];
    for (const c of cars) c.controls.throttle = 1;
    h.stepFor(4);
    for (const c of cars) {
      assert.ok(Number.isFinite(c.pos.x) && Number.isFinite(c.pos.y) && Number.isFinite(c.pos.z), 'invalid pos in pileup');
      assert.ok(c.vel.length() < 60, `exploding velocity in pileup: ${c.vel.length()}`);
    }
    for (const c of cars) h.remove(c);
  } finally {
    h.backend.dispose();
  }
});

test('jolt patch boundary crossing, diagonal lot prism, and turned pier box', () => {
  const h = makeHarness();
  try {
    // Diagonal lot prism: west face runs from x=8 at z=0 to x=2 at z=20
    const lot = { id: 'diag1', minX: 2, maxX: 20, minZ: 0, maxZ: 20, diag: { f: 'W', xN: 8, xS: 2 } };
    h.G.collision.addBox({ minX: 5, maxX: 20, minZ: 0, maxZ: 10, y0: 0, y1: 15, tag: 'building', ref: lot });
    h.G.collision.addBox({ minX: 2, maxX: 20, minZ: 10, maxZ: 20, y0: 0, y1: 15, tag: 'building', ref: lot });
    // Turned pier box at (x=-10, z=40), rotated 45 deg
    const s2 = Math.SQRT1_2;
    h.G.collision.addBox({ minX: -11, maxX: -9, minZ: 39, maxZ: 41, y0: 0, y1: 10, tag: 'barrier', turned: { x: -10, z: 40, ux: s2, uz: s2, along: 0.65, across: 0.65 } });

    // Drive straight across multiple 32 m patch boundaries (z = 0 -> 100)
    const v = h.spawn('sedan', { x: -4, z: -20, heading: 0, driver: {} });
    v.controls.throttle = 1;
    h.stepFor(6);
    assert.ok(v.pos.z > 50, `car did not cross patch boundaries smoothly: z=${v.pos.z}`);
    assert.ok(Math.abs(v.pos.y) < 0.04, `y jumped across patch boundary: y=${v.pos.y}`);
    assert.ok(h.backend.stats().loads >= 4, `expected patch loads, got ${h.backend.stats().loads}`);
    h.remove(v);

    // Hit the diagonal face at z=5 (where diagonal face is at x=6.5, NOT x=5)
    const d = h.spawn('sedan', { x: -5, z: 5, heading: Math.PI / 2, driver: {} });
    d.controls.throttle = 1;
    h.stepFor(3);
    assert.ok(d.pos.x + d.dims.length / 2 > 5.8 && d.pos.x + d.dims.length / 2 < 7.2, `did not hit diagonal prism at x~6.5: noseX=${(d.pos.x + d.dims.length / 2).toFixed(2)}`);
    h.remove(d);
  } finally {
    h.backend.dispose();
  }
});

test('jolt traffic handover transfers momentum once and removes rails', () => {
  const h = makeHarness();
  try {
    const tr = h.spawn('sedan', { x: 0, z: 12, heading: 0, parked: true, isTraffic: true });
    tr.speed = 6; tr.vel.set(0, 0, 6);
    const pl = h.spawn('sedan', { x: 0, z: 0, heading: 0, driver: {} });
    pl.controls.throttle = 1;
    let handed = false, peakTrSpeed = 0;
    h.stepFor(6, () => {
      if (tr.parked) {
        tr.pos.z += tr.speed * H_STEP;
        tr.updateBox();
      } else {
        handed = true;
        peakTrSpeed = Math.max(peakTrSpeed, tr.speed);
      }
    });
    assert.ok(handed, 'traffic car was never handed over');
    assert.ok(h.backend.stats().handoffs >= 1, 'handoff counter not incremented');
    assert.ok(peakTrSpeed > 7, `traffic car should have gained speed from rear hit, got ${peakTrSpeed.toFixed(2)}`);
    h.remove(pl); h.remove(tr);
  } finally {
    h.backend.dispose();
  }
});

test('jolt heavy side impact rolls SUV, settles, and right() recovers it', () => {
  const h = makeHarness();
  try {
    const victim = h.spawn('suv', { x: 0, z: 0, heading: 0, driver: {} });
    const ram = h.spawn('pickup', { x: -45, z: 0, heading: Math.PI / 2, driver: {} });
    ram.controls.throttle = 1;
    let flipped = false;
    h.stepFor(6, () => {
      if (victim.overturned) flipped = true;
    });
    assert.ok(flipped, 'expected heavy side T-bone to overturn SUV');
    assert.equal(h.backend.right(victim), true);
    h.stepFor(1.5);
    assert.equal(victim.overturned, false);
    assert.ok(Math.abs(victim.pos.y) < 0.05, `after right() car did not settle: y=${victim.pos.y}`);
    h.remove(victim); h.remove(ram);
  } finally {
    h.backend.dispose();
  }
});

test('jolt kerb mount, slope driving, and elevated deck above/below', () => {
  const deck = {
    pts: [[0, 10, -20], [0, 10, 40]],
    widthM: 8,
    deckDepth: 1.5,
    parapetH: 1.07,
    parapetT: 0.35,
  };
  const groundY = (x, z) => {
    if (x > 90 && x < 110 && z > 15 && z < 35) return 0.15; // 15 cm kerb
    if (x > 190 && x < 210) return Math.max(0, Math.min(4, (z - 10) * 0.08)); // 8% grade slope
    return 0;
  };
  const h = makeHarness({ groundY, decks: [deck] });
  try {
    // Kerb mount
    const k = h.spawn('sedan', { x: 100, z: 0, heading: 0, driver: {} });
    k.controls.throttle = 0.6;
    h.stepFor(4);
    assert.ok(k.pos.z > 20 && k.pos.z < 34, `did not reach kerb top: z=${k.pos.z}`);
    assert.ok(Math.abs(k.pos.y - 0.15) < 0.04, `car not on kerb height 0.15: y=${k.pos.y}`);
    h.remove(k);

    // Slope driving
    const sl = h.spawn('sedan', { x: 200, z: 0, heading: 0, driver: {} });
    sl.controls.throttle = 0.7;
    h.stepFor(6);
    const gy = groundY(sl.pos.x, sl.pos.z);
    assert.ok(gy > 1.5, `did not climb slope: gy=${gy}`);
    assert.ok(Math.abs(sl.pos.y - gy) < 0.12, `car off slope surface: y=${sl.pos.y} vs gy=${gy}`);
    h.remove(sl);

    // Under deck: drive underneath at y = 0
    const under = h.spawn('sedan', { x: 0, z: -15, heading: 0, driver: {} });
    under.controls.throttle = 0.8;
    h.stepFor(5);
    assert.ok(under.pos.z > 15, `car blocked under deck: z=${under.pos.z}`);
    assert.ok(Math.abs(under.pos.y) < 0.05, `car snapped up onto deck from underneath: y=${under.pos.y}`);
    assert.equal(h.backend.onDeck(under), false);
    h.remove(under);

    // On deck: spawn at y = 10, drive along deck, steer into parapet
    const on = h.spawn('sedan', { x: 0, z: -10, y: 10, heading: 0, driver: {} });
    on.controls.throttle = 0.6;
    h.stepFor(4);
    assert.ok(on.pos.z > 5, `car could not drive on deck: z=${on.pos.z}`);
    assert.ok(Math.abs(on.pos.y - 10) < 0.08, `car fell through deck: y=${on.pos.y}`);
    assert.equal(h.backend.onDeck(on), true);
    // Steer left into parapet: must not pass through
    on.controls.steer = 1;
    h.stepFor(2);
    assert.ok(on.pos.x < 4.2 && on.pos.y > 9.5, `car left deck through parapet: pos=${on.pos.toArray()}`);
    h.remove(on);
  } finally {
    h.backend.dispose();
  }
});

test('jolt repeated spawn, crash, and removal releases bodies and keeps memory stable', () => {
  const h = makeHarness();
  try {
    // Warm up
    for (let i = 0; i < 5; i++) {
      const v = h.spawn('sedan', { x: 0, z: 0, heading: 0, driver: {} });
      v.controls.throttle = 1; h.stepFor(0.5); h.remove(v);
    }
    h.stepFor(0.2);
    const mem0 = h.backend.stats().memory.usedBytes;
    const bodies0 = h.backend.stats().bodies;
    for (let i = 0; i < 30; i++) {
      const a = h.spawn('sedan', { x: 0, z: 0, heading: 0, driver: {} });
      const b = h.spawn('suv', { x: 0, z: 12, heading: Math.PI, driver: {} });
      a.controls.throttle = 1; b.controls.throttle = 1;
      h.stepFor(1.2);
      h.remove(a); h.remove(b);
    }
    h.stepFor(0.5);
    const st = h.backend.stats();
    console.log('[node test] memory delta after 30 crash cycles:', st.memory.usedBytes - mem0, 'bytes; bodies:', bodies0, '->', st.bodies, 'tiles:', st.tiles);
    assert.equal(st.cars.drive + st.cars.parked + st.cars.traffic, 0);
    assert.equal(st.bodies, 0, `bodies left behind after clearing all cars: ${st.bodies}`);
    assert.ok(st.memory.usedBytes - mem0 < 64 * 1024, `memory grew by ${st.memory.usedBytes - mem0} bytes`);
  } finally {
    h.backend.dispose();
  }
});

test('jolt breakables: easy bench snaps & tumbles, hard bollard stops slow car but snaps at high speed, lamppost cuts light', () => {
  const G = {
    collision: makeCollision(() => 0),
    events: makeEvents(),
    weather: { grip: 1 },
    decks: [],
    scene: new THREE.Scene(),
  };
  const br = ensureBreakables(G);
  const proto = mergePrototype([{ geo: new THREE.BoxGeometry(1.8, 0.9, 0.6).translate(0, 0.45, 0), mat: new THREE.MeshBasicMaterial() }], 'bench');
  const poleProto = mergePrototype([{ geo: new THREE.CylinderGeometry(0.15, 0.18, 8.5, 8).translate(0, 4.25, 0), mat: new THREE.MeshBasicMaterial() }], 'streetLamp');

  const benchCol = G.collision.addBox({ minX: -0.9, maxX: 0.9, minZ: 14.7, maxZ: 15.3, y0: 0, y1: 0.9, tag: 'prop' });
  const bench = br.add('bench', proto, 0, 0, 15, 0, { collider: benchCol });

  const bollardCol = G.collision.addCircle({ x: 30, z: 12, r: 0.1, y0: 0, y1: 0.9, tag: 'prop' });
  const bollard = br.add('bollard', proto, 30, 0, 12, 0, { collider: bollardCol });

  const pipes = [];
  G.events.on('hydrant_break', p => pipes.push(p));
  const hydrantCol = G.collision.addCircle({ x: 90, z: 35, r: 0.17, y0: 0, y1: 0.8, tag: 'prop' });
  const hydrant = br.add('hydrant', proto, 90, 0, 35, 0, { collider: hydrantCol });

  const lampLight = { on: true, intensity: 560, removed: false, remove() { this.removed = true; } };
  const lampCol = G.collision.addCircle({ x: 60, z: 35, r: 0.2, y0: 0, y1: 8.5, tag: 'pole' });
  const lamp = br.add('streetLamp', poleProto, 60, 0, 35, 0, { collider: lampCol, light: lampLight });

  const group = new THREE.Group();
  br.flushToGroup(group);
  G.scene.add(group);

  const sys = { G, list: [], groundY: () => 0, bounds: null };
  const backend = createJoltBackend(J, sys);
  const spawn = (x, z) => {
    const s = SPECS.sedan;
    const v = {
      type: s.type, spec: s, pos: new THREE.Vector3(x, 0, z), heading: 0, speed: 0, vel: new THREE.Vector3(),
      dims: { length: s.L, width: s.W, height: s.H, wheelbase: s.wb },
      controls: { throttle: 0, brake: 0, steer: 0, handbrake: false },
      onHit: null, health: 100, shove: null, driver: {}, isTraffic: false, _parked: false,
      get parked() { return false; }, set parked(_) {}, updateBox() {}, damage() {},
    };
    initPhysics(v); sys.list.push(v); return v;
  };
  const step = (secs, fn) => {
    const n = Math.round(secs / H_STEP);
    for (let i = 0; i < n; i++) { if (fn) fn(); backend.step(H_STEP); }
  };

  try {
    // 1. Bench at ~10 m/s: snaps, leaves G.collision, spawns falling mesh and tumbles/tilts
    const v1 = spawn(0, 0);
    v1.controls.throttle = 1;
    step(3.0);
    assert.equal(bench.broken, true, 'bench should break on moderate hit');
    assert.equal(G.collision.boxes.includes(benchCol), false, 'broken bench collider must be removed');
    assert.ok(bench.mesh !== null, 'broken bench should spawn dynamic mesh');
    assert.ok(bench.pose && Math.hypot(bench.pose.x, bench.pose.z - 15) > 0.5, 'bench did not fly/move after impact');
    sys.list.splice(sys.list.indexOf(v1), 1); backend.release(v1);

    // 2. Bollard at slow speed (~3 m/s): stays rigid and stops car!
    const v2 = spawn(30, 0);
    step(2.5, () => { v2.controls.throttle = v2.speed < 3 ? 0.5 : 0; });
    assert.equal(bollard.broken, false, 'bollard should stay intact on slow bump');
    assert.ok(v2.pos.z < 12, `slow car passed through rigid bollard: z=${v2.pos.z}`);
    sys.list.splice(sys.list.indexOf(v2), 1); backend.release(v2);

    // 3. Bollard at high speed (~20 m/s): snaps!
    const v3 = spawn(30, -35);
    v3.controls.throttle = 1;
    step(5.0);
    assert.equal(bollard.broken, true, 'bollard should break on high-speed hit');
    sys.list.splice(sys.list.indexOf(v3), 1); backend.release(v3);

    // 4. Streetlamp at high speed: snaps, turns off light, and falls flat onto the road
    const v4 = spawn(60, 0);
    v4.controls.throttle = 1;
    step(6.0);
    assert.equal(lamp.broken, true, 'streetLamp should break on high-speed hit');
    assert.equal(lampLight.on, false, 'lamp light must turn off on break');
    assert.equal(lampLight.removed, true, 'lamp light must be removed from render');
    assert.ok(lamp.mesh, 'lamp mesh should exist');
    const upY = 1 - 2 * (lamp.mesh.quaternion.x ** 2 + lamp.mesh.quaternion.z ** 2);
    assert.ok(upY < 0.7, `fallen lamppost should tilt/fall, got upY=${upY.toFixed(2)}`);
    sys.list.splice(sys.list.indexOf(v4), 1); backend.release(v4);

    // 5. Only the hydrant emits a jet, at the original pipe even as the prop moves.
    assert.deepEqual(pipes, []);
    const v5 = spawn(90, 0);
    v5.controls.throttle = 1;
    step(5);
    assert.equal(hydrant.broken, true);
    assert.deepEqual(pipes, [{ x: 90, y: 0, z: 35 }]);
  } finally {
    backend.dispose();
  }
});

test('parking-speed contact moves a parked car without taking health from either car',()=>{
  const h=makeHarness();
  try {
    const driver=h.spawn('sedan',{driver:{}});
    const parked=h.spawn('sedan',{z:6,parked:true});
    driver.controls.throttle=.5;
    h.stepFor(2,()=>{ if(driver.speed>3) driver.controls.throttle=0; });
    assert.ok(parked.pos.z>6.01);
    assert.equal(driver.health,100);
    assert.equal(parked.health,100);
  } finally { h.backend.dispose(); }
});

test('crash damage respects severity, mass and ignition threshold',async()=>{
  const {crashDamage}=await import('../../src/vehicles/physics.js');
  const car=(m=1500)=>({health:100,ph:{m},damage(n){this.health-=n;}});
  const a=car(), b=car(), wall=car();
  for(let i=0;i<100;i++) crashDamage(a,b,4.9);
  assert.equal(a.health,100);
  crashDamage(a,b,30);
  crashDamage(wall,null,30);
  assert.ok(wall.health<50 && a.health>60 && a.health<75);
  const light=car(1000), heavy=car(2500);
  crashDamage(light,heavy,25); crashDamage(heavy,light,25);
  assert.ok(light.health<heavy.health);
  for(let i=0;i<100;i++) crashDamage(a,b,10);
  assert.ok(a.health>=15);
  crashDamage(a,b,25);
  assert.ok(a.health<15);
  crashDamage(b,null,40);
  assert.equal(b.health,0);
});

test('jolt breakables: driving through street furniture at speed is not a crash', () => {
  const proto = mergePrototype([{ geo: new THREE.BoxGeometry(1, 1, 1).toNonIndexed(), mat: new THREE.MeshBasicMaterial() }], 'p');
  for (const kind of ['cone', 'can', 'bench', 'streetLamp']) {
    const h = makeHarness();
    h.backend.dispose();   // the backend picks up G.breakables when it is built
    const br = ensureBreakables(h.G);
    br.add(kind, proto, 0, 0, 12);
    br.flushToGroup(new THREE.Group());
    const backend = createJoltBackend(J, h.sys);
    try {
      const v = h.spawn('sedan', { driver: {} });
      let worst = 0;
      h.G.events.on('vehicle_hit', (e) => { worst = Math.max(worst, e.speed); });
      backend.step(H_STEP);
      v.ph.vx = v.speed = 33; v.vel.set(0, 0, 33); v.controls.throttle = 1;
      for (let i = 0; i < Math.round(1.5 / H_STEP); i++) backend.step(H_STEP);
      assert.equal(br.items[0].broken, true, `${kind} should snap`);
      assert.equal(v.health, 100, `${kind} took car health`);
      assert.equal(worst, 0, `${kind} reported a crash at ${worst.toFixed(1)} m/s`);
    } finally { backend.dispose(); }
  }
});
