// Acclaim ASF (skeleton) / AMC (motion) parsing and forward kinematics, as the CMU database documents the format
// (http://mocap.cs.cmu.edu/faqs.php, "ASF/AMC"; Acclaim's spec: https://research.cs.wisc.edu/graphics/Courses/cs-838-1999/Jeff/ASF-AMC.html).
// Per bone: C = the bone's axis (Euler XYZ, degrees), M = the frame's dof rotation (Euler XYZ), and the bone's global
// rotation is parent * C * M * C^-1; the segment runs from the parent's end along global * direction for its length.
// Units: the ASF's ":units length 0.45" means lengths are inches x 0.45, so metres = value / 0.45 * 0.0254.
import * as THREE from 'three';

const D2R = Math.PI / 180;
// Acclaim "XYZ" = rotate about X, then Y, then Z, about the fixed axes: R = Rz * Ry * Rx (three.js Euler order 'ZYX')
const eulerXYZ = (x, y, z) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x * D2R, y * D2R, z * D2R, 'ZYX'));

export function parseASF(text, name) {
  const lines = text.split(/\r?\n/);
  const bones = { root: { name: 'root', dof: ['tx', 'ty', 'tz', 'rx', 'ry', 'rz'], dir: new THREE.Vector3(), length: 0, C: new THREE.Quaternion(), parent: null, children: [] } };
  let units = { length: 1, angle: 'deg' }, section = '', cur = null, rootOrder = null, rootAxis = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith(':')) {
      const [key, ...rest] = line.slice(1).split(/\s+/);
      section = key;
      if (key === 'version' || key === 'name' || key === 'documentation') continue;
      if (rest.length && key !== 'units') continue;
      continue;
    }
    const tok = line.split(/\s+/);
    if (section === 'units') { if (tok[0] === 'length') units.length = +tok[1]; if (tok[0] === 'angle') units.angle = tok[1]; }
    else if (section === 'root') {
      if (tok[0] === 'order') rootOrder = tok.slice(1).map((t) => t.toLowerCase());
      if (tok[0] === 'axis') rootAxis = tok[1];
    } else if (section === 'bonedata') {
      if (tok[0] === 'begin') cur = { dof: [], children: [], parent: null };
      else if (tok[0] === 'end') { bones[cur.name] = cur; cur = null; }
      else if (tok[0] === 'name') cur.name = tok[1];
      else if (tok[0] === 'direction') cur.dir = new THREE.Vector3(+tok[1], +tok[2], +tok[3]).normalize();
      else if (tok[0] === 'length') cur.length = +tok[1];
      else if (tok[0] === 'axis') {
        if (tok[4] !== 'XYZ') throw new Error(`${name}: bone ${cur.name} axis order ${tok[4]} (only XYZ is handled)`);
        cur.C = eulerXYZ(+tok[1], +tok[2], +tok[3]);
      } else if (tok[0] === 'dof') cur.dof = tok.slice(1);
      else if (tok[0] === 'limits' || (cur && cur.limits && tok[0].startsWith('('))) {
        const nums = line.replace(/^limits/, '').replace(/[()]/g, ' ').trim().split(/\s+/).map(Number);
        if (nums.length !== 2 || nums.some(Number.isNaN)) throw new Error(`${name}: bone ${cur.name} has a limits line that is not a pair: ${line}`);
        (cur.limits ||= []).push(nums);
      }
    } else if (section === 'hierarchy') {
      if (tok[0] === 'begin' || tok[0] === 'end') continue;
      const p = bones[tok[0]];
      if (!p) throw new Error(`${name}: hierarchy names unknown bone ${tok[0]}`);
      for (const c of tok.slice(1)) {
        if (!bones[c]) throw new Error(`${name}: hierarchy names unknown bone ${c}`);
        bones[c].parent = tok[0]; p.children.push(c);
      }
    }
  }
  if (units.angle !== 'deg') throw new Error(`${name}: angle units ${units.angle} (only deg is handled)`);
  if (rootAxis !== 'XYZ' || !rootOrder || rootOrder.join() !== 'tx,ty,tz,rx,ry,rz') throw new Error(`${name}: root order/axis ${rootOrder} ${rootAxis} (only TX TY TZ RX RY RZ / XYZ handled)`);
  // topological order, root first
  const order = [], walk = (b) => { order.push(b); for (const c of bones[b].children) walk(c); };
  walk('root');
  return { bones, order, metres: 0.0254 / units.length };
}

export function parseAMC(text, asf, name) {
  const frames = [];
  let cur = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(':')) continue;
    if (/^\d+$/.test(line)) { cur = {}; frames.push(cur); continue; }
    if (!cur) throw new Error(`${name}: data before the first frame number`);
    const tok = line.split(/\s+/), b = asf.bones[tok[0]];
    if (!b) throw new Error(`${name}: frame ${frames.length} names unknown bone ${tok[0]}`);
    if (tok.length - 1 !== b.dof.length) throw new Error(`${name}: frame ${frames.length} bone ${tok[0]} has ${tok.length - 1} values for dof ${b.dof}`);
    cur[tok[0]] = tok.slice(1).map(Number);
  }
  return frames;
}

// Forward kinematics of one frame: per bone the global rotation (quaternion) and the segment's start and end (metres).
export function fk(asf, frame) {
  const out = {};
  for (const n of asf.order) {
    const b = asf.bones[n], v = frame[n] || [];
    const r = { rx: 0, ry: 0, rz: 0 };
    let t = null;
    if (n === 'root') { t = new THREE.Vector3(v[0], v[1], v[2]).multiplyScalar(asf.metres); r.rx = v[3]; r.ry = v[4]; r.rz = v[5]; }
    else b.dof.forEach((d, i) => { r[d] = v[i]; });
    const M = eulerXYZ(r.rx, r.ry, r.rz);
    const local = b.C.clone().multiply(M).multiply(b.C.clone().invert());
    const parent = b.parent ? out[b.parent] : null;
    const g = parent ? parent.q.clone().multiply(local) : local;
    const start = parent ? parent.end.clone() : t;
    const end = start.clone().addScaledVector(b.dir.clone().applyQuaternion(g), b.length * asf.metres);
    out[n] = { q: g, start, end };
  }
  return out;
}

// Solver failures in the feet and toes. On some subjects the foot and toes flip for a few frames while the leg swings fast
// (CMU 104's jogs and runs: lfoot rx goes from 6 to 170 degrees for 0.15 s in every stride, where the skeleton's own
// limit is -45..90). A frame is bad for a bone when one of its angles is more than REPAIR_MARGIN outside the ASF's
// limits; bad runs are widened by REPAIR_PAD frames each side (the frames going into and out of a flip are already off)
// and, if no longer than REPAIR_MAX and with a good frame either side, every angle of the bone is interpolated across.
// The toes are held to the ASF's limits instead (-90..20 degrees): the captured toes of a foot pushing off or coming down
// point up to 50 degrees past them, for as long as the foot is in the air (CMU 127_25, 105_39), which is no flip to bridge.
// Returns { repaired: [{bone, from, to}], bad: [{bone, from, to}] (runs that could not be bridged), toesHeld (frames) };
// frame numbers are indices into `frames`.
const REPAIR_BONES = ['lfoot', 'rfoot'];
const HELD_BONES = ['ltoes', 'rtoes'];
const REPAIR_MARGIN = 25;   // degrees
const REPAIR_PAD = 4;       // frames at 120 Hz
const REPAIR_MAX = 48;      // frames: 0.4 s, about one swing
export function repairFeet(asf, frames) {
  const repaired = [], bad = [];
  let toesHeld = 0;
  for (const bone of HELD_BONES) {
    const b = asf.bones[bone];
    if (!b || !b.limits) continue;
    for (const f of frames) {
      const v = f[bone].map((x, i) => Math.min(b.limits[i][1], Math.max(b.limits[i][0], x)));
      if (v.some((x, i) => x !== f[bone][i])) { f[bone] = v; toesHeld++; }
    }
  }
  for (const bone of REPAIR_BONES) {
    const b = asf.bones[bone];
    if (!b || !b.limits) continue;
    if (b.limits.length !== b.dof.length) throw new Error(`ASF bone ${bone} has ${b.limits.length} limits for dof ${b.dof}`);
    const off = frames.map((f) => f[bone].some((v, i) => v < b.limits[i][0] - REPAIR_MARGIN || v > b.limits[i][1] + REPAIR_MARGIN));
    const wide = off.map((_, k) => { for (let j = Math.max(0, k - REPAIR_PAD); j <= Math.min(frames.length - 1, k + REPAIR_PAD); j++) if (off[j]) return true; return false; });
    for (let k = 0; k < frames.length; k++) {
      if (!wide[k]) continue;
      let e = k; while (e + 1 < frames.length && wide[e + 1]) e++;
      if (k === 0 || e === frames.length - 1 || e - k + 1 > REPAIR_MAX) bad.push({ bone, from: k, to: e });
      else {
        const A = frames[k - 1][bone], B = frames[e + 1][bone];
        for (let j = k; j <= e; j++) { const u = (j - k + 1) / (e - k + 2); frames[j][bone] = A.map((a, i) => a + (B[i] - a) * u); }
        repaired.push({ bone, from: k, to: e });
      }
      k = e;
    }
  }
  return { repaired, bad, toesHeld };
}
