import { describeBuffers, makeCellStore } from './cell_store.js';
import { rectangleIndex } from '../core/rectangle_index.js';

// Metres beyond the existing full-detail distance. Same policy as CellStreamer.
const FADE = 40, PREFETCH = 155, RELEASE = 240, LOOK = 180;
const UPLOAD_BYTES = 4 * 1024 * 1024, GENERATION_MS = 6;
const distance = (c,x,z) => Math.hypot(Math.max(c.minX-x,x-c.maxX,0),Math.max(c.minZ-z,z-c.maxZ,0));

export function coverage(distance, range, ready) {
  const t = Math.max(0, Math.min(1, (distance-range)/FADE));
  return Math.min(ready, 1-t*t*(3-2*t));
}

// Keep a separate uniform per cell, sharing textures, live lighting uniforms and
// shader programs. The two facade shaders use complementary screen-space masks.
function fadeMaterial(source, value, far) {
  const m = new source.constructor();
  const { uuid, _listeners, ...settings } = source;
  Object.assign(m,settings);
  if (source.uniforms) m.uniforms = { ...source.uniforms };
  const key = source.customProgramCacheKey();
  m.customProgramCacheKey = () => key + (far ? ':cityFar' : ':cityNear');
  m.onBeforeCompile = (shader,renderer) => {
    source.onBeforeCompile(shader,renderer);
    shader.uniforms.cityCoverage = value;
    shader.fragmentShader = shader.fragmentShader.replace(/void\s+main\s*\(\s*(?:void)?\s*\)\s*\{/, `
      uniform float cityCoverage;
      void main() {
        float hCity = fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715))));
        if (hCity ${far ? '<' : '>='} cityCoverage) discard;`);
  };
  return m;
}

function display(c) {
  const mix = coverage(c.dist,c.range,c.ready);
  c.near = mix > 0;
  c.mix.value = mix;
  for (const e of c.objs) {
    const far = e.mode === 'far';
    const amount = e.range === c.range ? mix : coverage(c.dist,e.range,c.ready);
    e.near = amount > 0;
    e.obj.visible = far ? amount < 1 : amount > 0;
    if (!e.source || !e.obj.visible) continue;
    if (mix > 0 && mix < 1) {
      e.fade ??= fadeMaterial(e.source,c.mix,far);
      e.fade.envMapIntensity = e.source.envMapIntensity;
      e.fade.emissiveIntensity = e.source.emissiveIntensity;
      e.obj.material = e.fade;
    } else e.obj.material = e.source;
  }
}

export function makeStreaming(G, cells, store = makeCellStore()) {
  const candidates = rectangleIndex(cells.map(cell => {
    const r = cell.range + PREFETCH;
    return {cell,minX:cell.minX-r,maxX:cell.maxX+r,minZ:cell.minZ-r,maxZ:cell.maxZ+r};
  }),256);
  const active = new Set(), unsaved = new Set();
  const stats = { total:cells.length, active:0, ready:0, evictions:0, activations:0, cache:store.stats };
  const owners = new Map(), prepared = new Set();
  G.scene.traverse(o => {
    if (o.geometry) owners.set(o.geometry,owners.has(o.geometry) ? null : o);
  });
  for (const c of cells) {
    c.mix = {value:0};
    c.ready = 0;
    c.dist = Infinity;
    if (c.generate) { c.active = false; continue; }
    c.detail = c.objs.filter(e=>e.mode==='detail');
    c.buffers = [];
    for (const e of c.objs) {
      if (e.mode==='far' || e.obj.parent?.name === 'buildings') {
        e.source = e.obj.material;
        if (G.render?.prepareProgram && !prepared.has(e.source)) {
          prepared.add(e.source);
          e.fade = fadeMaterial(e.source,c.mix,e.mode==='far');
          G.render.prepareProgram(e.obj,e.source);
          G.render.prepareProgram(e.obj,e.fade);
        }
      }
      if (e.mode!=='detail') continue;
      e.parent = e.obj.parent;
      const g = e.obj.geometry;
      if (!g || owners.get(g)!==e.obj || e.obj.isInstancedMesh || e.obj.userData.items /* (written to when something breaks) */ || Object.values(g.attributes).some(a=>a.isInterleavedBufferAttribute)) continue;
      c.buffers.push({geometry:g,bytes:describeBuffers([g]).bytes});
    }
    c.layout = describeBuffers(c.buffers.map(b=>b.geometry));
    c.active = true;
    active.add(c);
  }
  owners.clear();
  prepared.clear();

  function evict(c) {
    c.active = false;
    c.ready = 0;
    if (c.generate) {
      c.job?.return();
      c.job = null;
      c.payload?.dispose();
      c.payload = null;
      c.objs = c.far ? [c.far] : [];
      if (c.far) display(c);
      active.delete(c);
      stats.evictions++;
      return;
    }
    display(c);
    for (const e of c.detail) e.obj.removeFromParent();
    for (const b of c.buffers) b.geometry.dispose();
    active.delete(c);
    if (!c.file) unsaved.add(c);
    store.release(c);
    stats.evictions++;
  }

  let lastX, lastZ, vx = 0, vz = 0;
  function update(x,z,dt) {
    const first = lastX === undefined;
    const dx = x-lastX, dz = z-lastZ;
    lastX = x; lastZ = z;
    if (first || Math.hypot(dx,dz)>12) { vx = 0; vz = 0; }
    else if (dt > 0) {
      const k = 1-Math.exp(-6*dt);
      vx += (dx/dt-vx)*k; vz += (dz/dt-vz)*k;
    }
    const lead = Math.min(3,LOOK/Math.max(1,Math.hypot(vx,vz)));
    const ax = x+vx*lead, az = z+vz*lead;
    const wanted = new Set();
    for (const [px,pz] of [[x,z],[ax,az]]) for (const {cell:c} of candidates(px,pz)) {
      if (distance(c,px,pz)<=c.range+PREFETCH) wanted.add(c);
    }
    for (const c of active) {
      c.dist = distance(c,x,z);
      if (!wanted.has(c) && (first || c.dist>c.range+RELEASE)) evict(c);
    }
    for (const c of wanted) {
      if (!c.active) {
        c.active = true;
        active.add(c);
        unsaved.delete(c);
        c.dist = distance(c,x,z);
        c.upload = 0;
        if (!c.generate && !c.buffers.length) for (const e of c.detail) e.parent.add(e.obj);
        stats.activations++;
      }
      if (first && !c.generate) { c.ready = 1; c.upload = c.buffers.length; }
    }
    const pending = [], generation = [];
    stats.ready = 0;
    for (const c of active) {
      if (c.generate) {
        if (c.payload) {
          c.ready = Math.min(1,c.ready+dt/.35);
          c.payload.update?.(dt);
          if (c.ready===1) stats.ready++;
        }
        const ahead = Math.hypot(vx,vz)>6 ? distance(c,ax,az)+FADE : Infinity;
        const score = Math.min(c.dist,ahead)-c.range;
        if (score<FADE && !c.payload && !c.failed) generation.push({c,score});
        display(c);
        continue;
      }
      if (c.ready < 1 && (c.cold || c.upload < c.buffers.length)) {
        c.score = Math.min(c.dist,distance(c,ax,az)+FADE)-c.range;
        pending.push(c);
      } else {
        c.ready = Math.min(1,c.ready + dt/0.35);
        if (c.ready === 1) stats.ready++;
      }
      display(c);
    }
    let budget = UPLOAD_BYTES;
    const uploads = [];
    for (const c of pending.sort((a,b)=>a.score-b.score)) {
      if (c.cold) { store.load(c); continue; }
      while (c.upload<c.buffers.length && budget>0) {
        const item = c.buffers[c.upload++];
        uploads.push(item.geometry);
        budget -= item.bytes;
      }
      if (c.upload === c.buffers.length) {
        for (const e of c.detail) e.parent.add(e.obj);
      }
    }
    if (uploads.length) G.render?.uploadCell?.(uploads);
    generation.sort((a,b)=>a.score-b.score);
    const deadline = performance.now()+GENERATION_MS;
    for (const {c} of generation) {
      c.job ??= c.generate();
      try {
        let stage;
        do { stage=c.job.next(); } while (!stage.done && performance.now()<deadline);
        if (stage.done) {
          c.job=null;
          c.payload=stage.value;
          c.objs = c.far ? [...c.payload.objs,c.far] : c.payload.objs;
          if (first || c.dist===0) c.ready = 1;
          display(c);
        }
      } catch (e) {
        c.failed=true;
        c.job=null;
        throw e;
      }
      if (performance.now()>=deadline) break;
    }
    stats.active = active.size;
    for (const c of unsaved) {
      if (c.file || !c.layout.bytes) unsaved.delete(c);
      else { store.save(c); break; }
    }
  }
  return {update,stats,active};
}
