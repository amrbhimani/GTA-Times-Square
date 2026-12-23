// Street module: the ground and street infrastructure of the whole level, built from G.level.
// Returns { group, lamps, signals, treePits, update(dt) }. See docs/CONTRACT.md section 5.
import * as THREE from 'three';
import { Bufs } from './geom.js';
import { buildLayout } from './layout.js';
import { buildGround } from './ground.js';
import { buildMarkings, buildKerbPaint } from './markings.js';
import { makeAtlas, makeNameAtlas } from './atlas.js';
import { buildLamps, buildPedLamps } from './lamps.js';
import { buildSignals } from './signals.js';
import { makeIronAtlas, makeLeafAtlas } from './iron_atlas.js';
import { buildIronwork, buildTreePits } from './ironwork.js';
import { buildWear, makeWaterFilm } from './wear.js';
import { buildSigns } from './signs.js';
import { followSun, offMirror } from '../sunshadow.js';

// design choices for the dry street (glossWhenWet)
const DRY_ROUGHNESS = '0.92', DRY_GLANCE = '0.2';

// Tar seals, patch repairs and fallen leaves shine only when the street is wet. Dry they are matte and keep
// little of the glancing mirror; a fixed gloss drew every crack and patch edge as a line of sky. Follows the
// live wetness, over the same span as the road shader's resurfaced junction (materials/shader.js).
function glossWhenWet(G, material) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uWetness = G.mats.uniforms.uWetness;
    shader.fragmentShader = 'uniform float uWetness;\n' + shader.fragmentShader.replace('#include <lights_physical_fragment>', `float wetShine = smoothstep( 0.35, 0.75, uWetness );
roughnessFactor = mix( ${DRY_ROUGHNESS}, roughnessFactor, wetShine );
#include <lights_physical_fragment>
material.specularF90 *= mix( ${DRY_GLANCE}, 1.0, wetShine );`);
  };
  material.customProgramCacheKey = () => 'street-gloss-when-wet';
  return material;
}

function build(G, options = {}) {
  const group = new THREE.Group(); group.name = 'street';
  const L = options.layout ?? G.layout ?? buildLayout(G.level);
  const B = new Bufs(G);
  const custom = new Map(options.custom);          // '@name' -> material made by this module
  const ctx = { G, L, B, custom, rng: G.rng.fork('street'), updaters: [], lamps: [], signals: [], treePits: [], group, meshes: {}, ...options, prototypes:options.prototypes ?? new Map() };

  // ---- materials this module makes itself (printed and lit things) ---------------------------
  const atlas = ctx.atlas = options.atlas ?? makeAtlas(G);
  let nameAtlas;
  if (options.streamed && L.corners.length) {
    nameAtlas = makeNameAtlas(L.corners.flatMap(c=>[c.streetA,c.streetB]));
    ctx.names = nameAtlas.uv;
    B.get('@street_names',{uv:true});
    const m = options.custom.get('@signs').clone();
    m.map = m.emissiveMap = nameAtlas.tex;
    custom.set('@street_names',m);
  }
  if (!options.custom) {
  custom.set('@signs', new THREE.MeshStandardMaterial({ map: atlas.tex, roughness: 0.5, metalness: 0, emissive: 0xffffff, emissiveMap: atlas.tex, emissiveIntensity: 0.1 }));
  const sl = new THREE.MeshBasicMaterial({ map: atlas.tex, vertexColors: true, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false });
  sl.userData = { noShadow: true, noCast: true, renderOrder: 5 };
  custom.set('@signal_lights', sl);
  custom.set('@lamp_lens', G.mats.emissive(0xffc27a, 14));
  custom.set('@lamp_globe', G.mats.emissive(0xffb874, 2.6));
  for (const n of ['@lamp_lens', '@lamp_globe']) { const m = custom.get(n); m.userData = { ...(m.userData || {}), noCast: true }; }
  }
  B.get('@signs', { uv: true }); B.get('@signal_lights', { uv: true, color: true });
  const iron = ctx.iron = options.iron ?? makeIronAtlas();
  const decal = (m, f = -2, u = -4) => { m.polygonOffset = true; m.polygonOffsetFactor = f; m.polygonOffsetUnits = u; m.userData = { noCast: true }; return m; };
  if (!options.custom) {
  custom.set('@iron', decal(new THREE.MeshStandardMaterial({ map: iron.map, normalMap: iron.normalMap, normalScale: new THREE.Vector2(1.6, 1.6), roughness: 0.42, metalness: 0.55, envMapIntensity: 0.7 }), -3, -8));
  // (the colour of the seals the road shader bakes into the asphalt)
  custom.set('@tar', glossWhenWet(G, decal(new THREE.MeshStandardMaterial({ color: 0x1c1c1e, roughness: 0.2, metalness: 0, envMapIntensity: 0.8 }), -2, -6)));
  custom.set('@patch', glossWhenWet(G, decal(new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, transparent: true, depthWrite: false, roughness: 0.34, metalness: 0, envMapIntensity: 0.6 }), -1, -3)));
  custom.get('@patch').userData.renderOrder = -10;
  custom.set('@leaves', glossWhenWet(G, decal(new THREE.MeshStandardMaterial({ map: makeLeafAtlas().map, alphaTest: 0.5, roughness: 0.38, metalness: 0, envMapIntensity: 0.6 }), -3, -8)));
  const wet = makeWaterFilm(G);
  wet.userData = { noCast: true, noShadow: true, renderOrder: -9 };
  custom.set('@wet', wet);
  custom.set('@void',decal(new THREE.MeshBasicMaterial({ color: 0x030303 }), -2, -4));
  custom.set('@sign_back', new THREE.MeshStandardMaterial({ color: 0x6f7376, roughness: 0.58, metalness: 0.55, envMapIntensity: 0.6 }));
  custom.set('@plate_edge',G.mats.get('metal_painted_yellow', { color: 0x6e570e }));
  custom.set('@plaza', G.mats.get('asphalt_wet'));   // plaza paving (levels with open blocks): dark wet stone, mirrors like the road

  }
  B.get('@iron', { uv:true }); B.get('@tar'); B.get('@patch', { color:true }); B.get('@leaves',{uv:true});
  buildGround(G, B, L);
  // Each remaining part is optional: if one throws, the streets still load without it.
  const part = (label, fn) => { try { return fn(); } catch (e) { if (options.streamed) throw e; console.error('[street] ' + label + ' failed: ' + (e && e.stack || e)); return null; } };
  const streetWorld = options.streamed ? {...G,level:{...G.level,streets:G.level.streets.filter(s=>!s.pathOnly && !s.limited)}} : G;
  if (options.streamed) ctx.G = streetWorld;
  ctx.marks = part('markings', () => buildMarkings(streetWorld, B, L));
  part('kerb paint', () => buildKerbPaint(G, B, L));
  const lampInfo = part('lamps', () => buildLamps(ctx)) || { poles: [] };
  const sigInfo = part('signals', () => buildSignals(ctx)) || { poles: [] };
  ctx.taken = [...lampInfo.poles, ...sigInfo.poles];
  part('ped lamps', () => buildPedLamps(ctx, ctx.taken));
  part('signs', () => buildSigns(ctx));
  part('tree pits', () => buildTreePits(ctx));
  const ironInfo = part('ironwork', () => buildIronwork(ctx));
  ctx.drains = ironInfo ? ironInfo.drains : [];
  ctx.manholes = ironInfo ? ironInfo.manholes.map((m) => ({ x: m.x, y: G.gradeY(m.x, m.z) + 0.01, z: m.z })) : [];
  part('wear', () => buildWear(ctx));

  // Paint lies 6 mm above the asphalt; a depth bias keeps it from fighting the road far away.
  for (const n of ['road_paint_white', 'road_paint_yellow']) {
    const m = G.mats.get(n);
    if (m && !m.polygonOffset) { m.polygonOffset = true; m.polygonOffsetFactor = -2; m.polygonOffsetUnits = -6; }
  }

  // ---- one mesh per material ------------------------------------------------------------------
  const NO_CAST = new Set(['asphalt_wet', 'sidewalk_concrete', 'alley_concrete', 'road_paint_white', 'road_paint_yellow']);
  let tris = 0;
  for (const [name, buf] of B.map) {
    if (!buf.count) continue;
    const m = name[0] === '@' ? custom.get(name) : G.mats.get(name);
    if (!m) { console.warn('[street] no material for ' + name); continue; }
    const mesh = new THREE.Mesh(buf.build(), m);
    mesh.name = 'street:' + name;
    mesh.receiveShadow = !m.userData.noShadow;
    mesh.castShadow = !(NO_CAST.has(name) || name[0] === '@' && m.userData.noCast);
    if (m.userData.renderOrder) mesh.renderOrder = m.userData.renderOrder;
    group.add(mesh); tris += buf.tris; ctx.meshes[name] = mesh; mesh.userData.streetKey = name;
  }
  B.map.clear();
  G.breakables?.flushToGroup(group, { castShadow: true, receiveShadow: true, mergeBy: G.lod?.on ? G.lod.cellAt : () => 0 });
  // a city cut into cells (src/world/lod.js): every mesh split along them; the road, the pavements and what is
  // painted on them are drawn at any distance, the street furniture only near (the signal lenses stay one mesh:
  // the signal plan recolours them by vertex range)
  const GROUND = new Set(['asphalt_wet', 'sidewalk_concrete', 'alley_concrete', '@plaza', 'road_paint_white', 'road_paint_yellow']);
  G.lod?.splitGroup(group, (m) => (m.userData.streetKey === '@signal_lights' ? null : GROUND.has(m.userData.streetKey) ? 'ground' : 'detail'), 120);
  if (options.target) options.target.add(group);
  else { G.scene.add(group); followSun(G,group); }
  // a level may ask for the road surface and what lies flat on it to be left out of the road's own mirror (level.leanMirror)
  if (G.level.leanMirror) { const off = new Set(['asphalt_wet', '@plaza', 'road_paint_white', 'road_paint_yellow', '@iron', '@tar', '@patch', '@wet', '@leaves', '@void']); for (const m of group.children) if (off.has(m.userData.streetKey)) offMirror(G, m); }

  // Run the signal plan once so the lamps are lit and G.street.signals has a state before the first frame.
  for (const u of ctx.updaters) { try { u(0); } catch (e) { console.error('[street] first update failed: ' + (e && e.stack || e)); } }

  return {
    group, custom, atlas, iron, prototypes:ctx.prototypes, releaseNames() { nameAtlas?.tex.dispose(); custom.get('@street_names')?.dispose(); }, lamps: ctx.lamps, signals: ctx.signals, treePits: ctx.treePits, tris,
    ironwork: { uv:iron.uv, material:custom.get('@iron') },
    // Extras beyond the contract (see the module report):
    layout: L,                                              // kerb chains, corners, alley aprons
    poles: ctx.taken,                                       // [{ x, z }] every pole, post and tree pit this module placed
    stopLines: ctx.marks ? ctx.marks.stops : [],            // [{ street, t, sign, lanes }] where traffic stops
    crossings: ctx.marks ? ctx.marks.crossings : [],        // [{ street, t0, t1 }] crosswalk bands
    manholes: ctx.manholes,                                 // [{ x, y, z }] manhole covers in the roadway (for steam)
    drains: ctx.drains.map((d) => ({ x: d.x, y: G.gradeY(d.x, d.z), z: d.z })), // [{ x, y, z }] gutter grates
    // The signalled intersection at or near a point, or null. Its .stateFor('x' | 'z') is
    // 'green' | 'amber' | 'red' for traffic travelling along that axis.
    signalAt(x, z, pad = 16) {
      for (const S of ctx.signals) if (Math.abs(x - S.x) < S.halfX + pad && Math.abs(z - S.z) < S.halfZ + pad) return S;
      return null;
    },
    update(dt) { for (const u of ctx.updaters) u(dt); },
  };
}

export async function create(G) {
  const api = build(G);
  api.buildCell = (world,layout,target,clear) => build(world,{layout,target,clear,custom:api.custom,atlas:api.atlas,iron:api.iron,prototypes:api.prototypes,streamed:true});
  return api;
}
