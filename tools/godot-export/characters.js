// Characters exporter (godot/PORT.md "characters/"): the procedural skeleton, the decoded motion-capture clips, and an
// index of the retro character models and their specs. The meshes already exist as skinned .glb files in
// public/assets/characters/ (built in Blender, joints named after the rig); pnpm godot:assets copies them to
// godot/assets/characters/, so they are not re-exported through GLTFExporter (that would only lose the original skin
// weights and texture files). The lead's model is not exported here: Godot has its own (characters/hero/lead.glb); the
// browser's lead (kofi) and its materials stay in the browser build.
import { BONES, REST } from '/src/characters/rig.js';
import { BONES as MOCAP_BONES, CLIPS, NB } from '/src/characters/mocap/index.js';
import DATA from '/src/characters/mocap/clips.json';
import { RETRO, COPS, RPEDS } from '/src/characters/retro/specs.js';

const round = (arr, d) => { const k = 10 ** d, o = new Array(arr.length); for (let i = 0; i < arr.length; i++) o[i] = Math.round(arr[i] * k) / k; return o; };

export async function exportCharacters(ctx) {
  const { log, stats, plain, materialId, sendText } = ctx;

  // ---- skeleton: every bone has identity rest rotation (axes = character axes: +X left, +Y up, +Z forward), so the rest
  // pose is positions only. `rest` is model space (metres, character origin on the ground), `local` is relative to the parent.
  const bones = BONES.map(([name, parent, x, y, z], i) => {
    const p = parent ? REST[parent] : null;
    return { index: i, name, parent: parent || null, parentIndex: parent ? BONES.findIndex((b) => b[0] === parent) : -1, rest: [x, y, z], local: p ? [x - p.x, y - p.y, z - p.z] : [x, y, z] };
  });
  await sendText('characters/rig.json', {
    version: 1, note: 'rest rotations are identity; local = offset from the parent bone; model space is the character\'s own (feet on y=0, facing +Z, +X = the left hand side); the glb joints use these names',
    bones, mocapBones: MOCAP_BONES,
  });

  // ---- mocap clips, decoded with the game's own decoder (src/characters/mocap/index.js)
  const clips = {};
  let frames = 0;
  for (const [name, c] of Object.entries(CLIPS)) {
    const o = {
      name, kind: c.kind, fps: DATA.fps, frames: c.n, duration: c.dur, loop: c.kind === 'loop' || c.kind === 'idle', src: c.src,
      // per frame, per mocap bone: local quaternion x y z w (bone order = mocapBones; written straight to bone.quaternion by mocap/lead.js)
      quats: round(c.q, 5),
      // per frame: hips position (model space, metres)
      hipsPos: round(c.p, 4),
      // per frame: foot contact bits, bit0 = left foot planted, bit1 = right foot planted
      contacts: Array.from(c.c),
    };
    if (c.speed) { o.speed = c.speed; o.stride = c.stride; }
    if (c.rStrike !== undefined) o.rightStrikePhase = c.rStrike;   // loops: the phase (0..1) at which the right foot strikes
    if (c.root) { o.rootMotion = round(c.root, 4); o.rootMotionNote = 'per frame [x, z, yaw] relative to the clip\'s first frame'; }
    if (c.phase) o.phase = plain(c.phase);
    if (c.speedCurve) o.speedCurve = plain(c.speedCurve);
    if (c.turn !== undefined) o.turn = plain(c.turn);
    if (c.kind === 'jump') { o.take = c.take; o.land = c.land; o.tuck = plain(c.tuck); }
    clips[name] = o; frames += c.n;
  }
  await sendText('characters/mocap.json', {
    version: 1, source: DATA.source, fps: DATA.fps, bones: MOCAP_BONES, boneCount: NB,
    loopOrder: ['walk_slow', 'walk', 'jog', 'run'],
    sampling: 'frame x (fractional): nlerp the two neighbouring frames per bone (shortest way round), loops wrap, others clamp; see mocap/index.js sample()',
    clips,
  });

  // ---- character index: models are the game's own glb files
  let man = {};
  try { man = await (await fetch('/assets/characters/manifest.json')).json(); } catch { /* none */ }
  const models = {};
  // (kofi.glb is the browser's retro lead: Godot's lead is its own model)
  for (const [key, m] of Object.entries(man)) if (key !== 'kofi') models[key] = { glb: `characters/${key}.glb`, tris: m.tris, atlas: m.tex, kind: key.startsWith('cop') ? 'cop' : key.startsWith('ped') ? 'ped' : key };

  // the one retro material every character but the lead is drawn with (src/characters/retro/mat.js)
  const mats = {};
  try {
    const { retroMaterial } = await import('/src/characters/retro/mat.js');
    mats.retro = materialId(retroMaterial(null, { name: 'ch_ps2_retro' }), 'ch_retro');
  } catch (e) { log('[export] retro material failed: ' + (e && e.message)); }

  await sendText('characters/index.json', {
    version: 2, rig: 'characters/rig.json', mocap: 'characters/mocap.json', materials: mats,
    note: 'glb paths are relative to godot/assets/ (copied from public/assets/characters/); skin joints are named after rig.json bones; specs.player is the lead\'s build and kit (his model is characters/hero/lead.glb, not listed here)',
    kinds: { cop: Object.keys(models).filter((k) => k.startsWith('cop')), ped: Object.keys(models).filter((k) => k.startsWith('ped')) },
    models,
    specs: { player: plain(RETRO.player), robber: plain(RETRO.robber), cops: plain(COPS), peds: plain(RPEDS) },
    notShipped: ['weapon models (src/characters/weapons_geo.js)', 'the far crowd mesh (src/characters/crowd.js)'],
  });
  stats.mocapClips = Object.keys(clips).length; stats.mocapFrames = frames;
  log(`[export] characters: rig ${bones.length} bones, ${stats.mocapClips} clips / ${frames} frames, ${Object.keys(models).length} glb models, ${Object.keys(mats).length} materials`);
}
