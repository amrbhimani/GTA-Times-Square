// The city: one seamless map of Midtown West, Times Square to the Hudson, 48th to 41st Street.
//
// It is described here as a list of districts on one street grid. Each district contributes its streets,
// blocks, lots and street life; this file joins them into the one `level` object every module already reads
// (the shape of src/data/levels/times_square.js, see docs/CONTRACT.md section 3), so a district can be added
// later by writing one more file and listing it below.
//
//   times_square  src/data/levels/times_square.js, exactly as it is: the bowtie, its screens, the store,
//                 the plazas, the spawn and every anchor. Only its western perimeter row (the strip past
//                 Eighth Avenue that closed the view) gives way to the next district.
//   west_side     src/data/districts/west_side.js: Eighth Avenue to the riverside highway, built from
//                 downtown's own buildings, shops and alleys.
//   riverfront    src/data/districts/riverfront.js: the highway, the park along the water, the piers, the
//                 carrier museum, and the Hudson west of the bulkhead.
//
// FRAME: the Times Square one (x crosstown east along the grid, -z uptown, Seventh Avenue at x = 0).
// The avenue positions and the shoreline are OpenStreetMap centre lines in this frame; the numbers and their
// sources are constants in tools/westside.mjs, which measures the built city against them.
import { level as TS, CURB_H, inLot } from './levels/times_square.js';
import { westSide } from './districts/west_side.js';
import { riverfront } from './districts/riverfront.js';
import { terminalLots, addTerminalCrowd } from './port_authority.js';
import { clearLotsUnderDecks } from '../core/roadways.js';
import ROADWAYS from './roadways/midtown_west.json' with { type: 'json' };
import { makeRng } from '../core/util.js';

export { CURB_H };
const E = Math.PI / 2, W = -Math.PI / 2, N = Math.PI, S = 0;

// ---- the grid -----------------------------------------------------------------------------------
const AVE = { ...TS.grid.AVE, ninth: -548, tenth: -822, eleventh: -1095, twelfth: -1305 };
const ST = TS.grid.ST;
const AVE_HALF = 9, AVE_WALK = 6, ST_HALF = 5, ST_WALK = 4;
const HWY = { c: AVE.twelfth, half: 12.5, walk: 5 };     // the riverside highway: three lanes each way, a painted median, no parking
const SHORE = -1341;                                     // the bulkhead (the water's edge)
const BOUND = { minX: SHORE, maxX: TS.bounds.maxX, minZ: TS.bounds.minZ, maxZ: TS.bounds.maxZ };
const stLine = (n, side) => ST[n] + side * (n === 42 ? 15 : 9);
const rowZ = [[BOUND.minZ, stLine(48, -1)], [stLine(48, 1), stLine(47, -1)], [stLine(47, 1), stLine(46, -1)], [stLine(46, 1), stLine(45, -1)],
  [stLine(45, 1), stLine(44, -1)], [stLine(44, 1), stLine(43, -1)], [stLine(43, 1), stLine(42, -1)], [stLine(42, 1), stLine(41, -1)], [stLine(41, 1), BOUND.maxZ]];
const FRAME = { AVE, ST, AVE_HALF, AVE_WALK, ST_HALF, ST_WALK, HWY, SHORE, BOUND, rowZ, stLine };

// ---- the districts ------------------------------------------------------------------------------
const WS = westSide(FRAME), RF = riverfront(FRAME);
// Times Square's western perimeter row (blocks A0..A8, west of Eighth Avenue) is where the west side begins
const tsWest = (b) => b.maxX <= AVE.eighth - AVE_HALF - AVE_WALK + 0.01;
const tsBlocks = TS.blocks.filter((b) => !tsWest(b)).map((b) => ({ ...b, district: 'times_square' }));
const tsLots = TS.lots.filter((l) => !TS.blocks.some((b) => tsWest(b) && b.id === l.block)).map((l) => ({ ...l, district: 'times_square' }));
export const DISTRICTS = [
  { id: 'times_square', name: 'Times Square', area: { minX: AVE.eighth + AVE_HALF, maxX: BOUND.maxX, minZ: BOUND.minZ, maxZ: BOUND.maxZ } },
  { id: 'west_side', name: 'Hell’s Kitchen', area: { minX: HWY.c + HWY.half, maxX: AVE.eighth + AVE_HALF, minZ: BOUND.minZ, maxZ: BOUND.maxZ } },
  { id: 'riverfront', name: 'Hudson River Park', area: { minX: -1700, maxX: HWY.c + HWY.half, minZ: BOUND.minZ, maxZ: BOUND.maxZ } },
];
export const districtAt = (x, z) => DISTRICTS.find((d) => x >= d.area.minX && x < d.area.maxX && z >= d.area.minZ && z <= d.area.maxZ) || DISTRICTS[0];

// ---- streets: Times Square's, the cross streets carried on west to the highway, and four new avenues ---
// oneway: +1 = traffic runs toward +axis (south on an avenue, east on a street), -1 the other way.
const ave = (id, name, c, oneway) => ({ id, name, axis: 'z', c, half: AVE_HALF, sidewalk: AVE_WALK, from: BOUND.minZ, to: BOUND.maxZ,
  lanes: [-4.95, -1.65, 1.65, 4.95], parking: [-7.8, 7.8], major: true, oneway });
// (runPhase keeps the side each street lamp of Times Square stands on: the cross streets now have three more
// kerb runs west of Eighth Avenue, and the lamps alternate sides run by run)
const streets = TS.streets.map((s) => (s.axis === 'x' ? { ...s, from: HWY.c, runPhase: 1 } : { ...s }));
streets.push(
  ave('ninth', '9th Ave', AVE.ninth, 1), ave('tenth', '10th Ave', AVE.tenth, -1), ave('eleventh', '11th Ave', AVE.eleventh, undefined),
  { id: 'twelfth', name: 'West Side Hwy', axis: 'z', c: HWY.c, half: HWY.half, sidewalk: HWY.walk, from: BOUND.minZ, to: BOUND.maxZ,
    lanes: [-9.15, -5.85, -2.55, 2.55, 5.85, 9.15], parking: [-12.0, 12.0], noParking: true, major: true, highway: true },
);
const street = (id) => streets.find((s) => s.id === id);

// ---- blocks, alleys, lots -------------------------------------------------------------------------
const blocks = [...tsBlocks, ...WS.blocks, RF.park];
const alleys = [...(TS.alleys || []), ...WS.alleys];
// the elevated roadways of the region (the bus terminal's ramps), from the city survey. The filler buildings the
// west side generator put where their decks run are removed: in the survey that ground is open under the ramps.
// The asset is checked where it is built (src/world/landmarks/ramps.js), not here: tools/citydata reads this level
// for its cross-checks, and must still be able to run to regenerate an asset written by an older version.
const roadways = ROADWAYS;
const { lots, yards } = clearLotsUnderDecks(terminalLots([...tsLots, ...WS.lots], blocks, alleys), roadways);

// ---- intersections (Times Square's first, in its own order) --------------------------------------------
const intersections = [];
for (const sx of streets.filter((s) => s.axis === 'z')) for (const sz of streets.filter((s) => s.axis === 'x')) {
  intersections.push({ id: `${sz.id}_${sx.id}`, x: sx.c, z: sz.c, halfX: sx.half, halfZ: sz.half, signals: true, terminal: sx.id === 'eighth' && sz.id === 'w42', tee: sx.highway || undefined });
}

// ---- parked cars: Times Square's, and the west side's kerbs at downtown's density ------------------------
const parked = [...TS.parked];
{
  const r = makeRng(4321).fork('parked-west');
  const types = ['sedan', 'sedan', 'hatch', 'suv', 'pickup', 'taxi', 'sedan', 'hatch'];
  const keep = [TS.anchors.player_car, TS.anchors.nvidia_store_kerb, TS.spawn.getawayCar];
  const westEdge = AVE.eighth - AVE_HALF - 0.5;
  for (const s of streets) for (const p of s.parking) {
    if (s.noParking) continue;
    const west = s.axis === 'z' ? s.c < AVE.eighth - 1 : true; if (!west) continue;
    const lo = s.axis === 'x' ? HWY.c + HWY.half + 14 : s.from + 30, hi = s.axis === 'x' ? westEdge - 12 : s.to - 30;
    for (let t = lo; t < hi; t += r.range(6.6, 11.5)) {
      const x = s.axis === 'x' ? t : s.c + p, z = s.axis === 'x' ? s.c + p : t;
      const nearCross = intersections.some((i) => Math.abs(i.x - x) < i.halfX + 11 && Math.abs(i.z - z) < i.halfZ + 11);
      const nearAlley = s.axis === 'x' && alleys.some((a) => Math.abs(a.c - x) < 7.5 && Math.abs(z - s.c) < 15);
      if (nearCross || nearAlley || keep.some((k) => Math.hypot(x - k.x, z - k.z) < 13) || !r.chance(s.axis === 'x' ? 0.3 : 0.22)) continue;
      const dir = s.oneway || (s.axis === 'x' ? Math.sign(p) : -Math.sign(p));
      parked.push({ x, z, heading: s.axis === 'x' ? (dir > 0 ? E : W) : (dir > 0 ? S : N), type: r.pick(types), color: r.int(0, 11), fewLit: true });
    }
  }
}

// ---- police: Times Square's spawn points, plus mid-block points all over the city ------------------------
const police = TS.spawn.police.filter((p) => p.x > AVE.eighth);
for (const s of streets) {
  const lanes = s.lanes.filter((o) => (s.oneway ? true : Math.abs(o) < 3.5));
  const pick = lanes.length ? lanes[0] : 0;
  if (s.axis === 'z' && s.c < AVE.eighth) for (let zi = 1; zi < rowZ.length - 1; zi += 2) {
    const z = (rowZ[zi][0] + rowZ[zi][1]) / 2, o = s.oneway ? pick : (zi % 4 === 1 ? -Math.abs(pick) : Math.abs(pick)), dir = s.oneway || -Math.sign(o);
    police.push({ x: s.c + o, z, heading: dir > 0 ? S : N });
  }
  if (s.axis === 'x') for (const xc of [-410, -686, -958, -1200]) {
    const dir = s.oneway || 1, o = s.oneway ? 0 : (dir > 0 ? Math.abs(pick) : -Math.abs(pick));
    police.push({ x: xc, z: s.c + o, heading: dir > 0 ? E : W });
  }
}

// ---- pedestrians: Times Square's crowd, and a west-side crowd that keeps near the player ------------------
// The west side is far bigger than downtown, so its people are a pool: each keeps to the pavements of the
// west side, and one who is far behind the camera is moved to a pavement ahead of it, out of sight
// (src/game/peds.js, `pool`). Downtown's density is about one person per 25 m of pavement in view.
const peds = { ...TS.peds, lines: [...TS.peds.lines], walkers: [...TS.peds.walkers], groups: [...TS.peds.groups], standers: [...TS.peds.standers], pool: [] };
{
  const r = makeRng(4321).fork('peds-west');
  const L = (o) => peds.lines.push({ w: 0.9, k: 0, s0: 0, ...o }) - 1;
  const poolLines = [];
  const xMin = HWY.c + HWY.half + 2, xMax = AVE.eighth - 2;
  for (const n of [48, 47, 46, 45, 44, 43, 42, 41]) {
    const s = street('w' + n), off = s.half + (n === 42 ? 2.6 : 2.0), w = n === 42 ? 1.3 : 0.8;
    for (const sd of [-1, 1]) poolLines.push(L({ axis: 'x', lat: s.c + sd * off, w, min: xMin, max: xMax, at: s.c, pool: true }));
  }
  for (const id of ['ninth', 'tenth', 'eleventh']) { const s = street(id); for (const sd of [-1, 1]) poolLines.push(L({ axis: 'z', lat: s.c + sd * (s.half + 2.6), w: 1.2, min: BOUND.minZ + 34, max: BOUND.maxZ - 34, at: s.c, pool: true })); }
  // the esplanade and the greenway's footpath in the park
  const esp = L({ axis: 'z', lat: (RF.park.paths.esplanade.x0 + RF.park.paths.esplanade.x1) / 2, w: 1.6, min: BOUND.minZ + 20, max: BOUND.maxZ - 20, at: HWY.c, pool: true, park: true });
  poolLines.push(esp);
  peds.poolLines = poolLines;
  // the people themselves: spread over the west side to begin with; the pool moves them as the player goes
  const N0 = 120;
  for (let i = 0; i < N0; i++) {
    const li = poolLines[i % poolLines.length], l = peds.lines[li];
    peds.pool.push([li, r.range(l.min, l.max), r.chance(0.5) ? 1 : -1]);
  }
  peds.count = TS.peds.count + N0;
}

// ---- traffic: the same population, kept round the player wherever he is ----------------------------------
addTerminalCrowd(peds, AVE.eighth, ST[42]);
const entry = new URLSearchParams(globalThis.location?.search);
const atTerminal = (entry.get('start') ?? 'port-authority') === 'port-authority';
const curb = { x: AVE.eighth + 23.8, z: ST[42] - 11.3, heading: -0.945, pitch: 0.165 };
const terminalCar = { ...TS.anchors.player_car, x:curb.x+6, z:ST[42]-7.8, heading:W };
if (atTerminal) {
  const hero = parked.findIndex(car => car.hero);
  parked[hero] = { ...parked[hero], ...terminalCar };
}
const approaching = [['eighth', -1.65, ST[42]+46, 8, 2, 'taxi'], ['w42', -1.65, AVE.eighth+48, 9, 2, 'taxi'],
  ['w42', 1.65, AVE.eighth-59, 8, 1], ['eighth', 4.95, ST[42]+75, 8, 2]];
const traffic = { ...TS.traffic, count: 24, roam: true, opening: atTerminal ? [...approaching, ...TS.traffic.opening] : TS.traffic.opening,
  taxiZone: { x:AVE.eighth, z:ST[42], range:96 } };

// ---- level of detail: where each part of the city is built and drawn as one piece ------------------------
// Times Square stays one piece (as it always was). The west side is cut into columns between the avenues and into
// three bands (north of 46th St, 46th to 43rd, south of 43rd: each cut runs down a street), the riverfront is one more. A piece further than `range` from the camera is drawn by
// the backdrop's facade shader instead of its modelled buildings (src/world/lod.js).
const _q = typeof location !== 'undefined' ? new URLSearchParams(location.search) : null, CELL_BANDS = Number(_q?.get('bands') || 3), CELL_RANGE = Number(_q?.get('crange') || 150);
const cells = [{ id: 'ts', minX: AVE.eighth - AVE_HALF - AVE_WALK + 0.5, maxX: BOUND.maxX, minZ: BOUND.minZ, maxZ: BOUND.maxZ, range: 170 }];
for (let k = 0; k < 4; k++) for (const [z0, z1, h] of (CELL_BANDS === 3 ? [[BOUND.minZ, ST[46] + 0.5, 'n'], [ST[46] + 0.5, ST[43] + 0.5, 'm'], [ST[43] + 0.5, BOUND.maxZ, 's']] : [[BOUND.minZ, (ST[45] + ST[44]) / 2, 'n'], [(ST[45] + ST[44]) / 2, BOUND.maxZ, 's']])) {
  const [x0, x1] = WS.xs[k];
  cells.push({ id: 'w' + (k + 1) + h, minX: k === 3 ? HWY.c - HWY.half : x0 - 15, maxX: k === 0 ? AVE.eighth - AVE_HALF - AVE_WALK + 0.5 : x1 + 15, minZ: z0, maxZ: z1, range: CELL_RANGE });
}
cells.push({ id: 'river', minX: -1700, maxX: HWY.c - HWY.half, minZ: BOUND.minZ - 40, maxZ: BOUND.maxZ, range: 320 });

// ---- fixed cameras: Times Square's, and a few on the west side for the proof pictures ----------------------
const shots = {
  ...TS.shots,
  port_authority: { cam:[curb.x,1.84,curb.z], target:[curb.x-32.4,8.44,curb.z+23.4], fov:58 },
  // Ninth Avenue north of W 41st Street, looking downtown at the bus terminal's ramps crossing the avenue
  terminal_ramps: { cam: [AVE.ninth + 3, 1.7, ST[41] - 34], target: [AVE.ninth - 12, 9, ST[41] + 30], fov: 62 },
  west_44: { cam: [AVE.ninth + 24, 1.7, ST[44]], target: [AVE.eleventh, 4, ST[44]], fov: 55 },
  west_42: { cam: [-560, 1.7, 214], target: [-900, 12, 205], fov: 60 },           // 42nd St at Ninth, looking west to the river
  west_46: { cam: [-300, 1.7, -128], target: [-560, 10, -120], fov: 60 },         // 46th St just west of Eighth
  river: { cam: [-1330, 1.8, -60], target: [-1500, 12, -160], fov: 62 },          // on the esplanade, the carrier off 46th St
  river_north: { cam: [-1325, 1.7, 40], target: [-1340, 4, -240], fov: 60 },      // up the park toward the piers
  city_plan: { cam: [-650, 2350, 6], target: [-650, 0, 5], fov: 32 },             // (north is up)
};

// ---- the river ----------------------------------------------------------------------------------------
const river = { shore: SHORE, waterY: RF.waterY, park: RF.park, piers: RF.piers, carrier: RF.carrier, farShore: -2805 };

// ---- gameplay anchors ---------------------------------------------------------------------------------
const anchors = {
  ...TS.anchors,
  ...(atTerminal ? { player_car:terminalCar } : {}),
  // the west-side drive for tools/perf.mjs --route west: from the lead's car down Seventh Avenue, west on 45th St (one way
  // west) to the riverside highway, north to 46th St, back east along 46th St (one way east) and down Seventh: all with
  // the traffic, all right turns
  west_route: [[-4.95, -100], [-4.95, -60], [-10, -44], [-30, -40], ...Array.from({ length: 9 }, (_, k) => [-137 * (k + 1), -40]), [-1270, -40], [-1296, -52], [-1299, -80],
    [-1299, -96], [-1294, -114], [-1278, -119], ...Array.from({ length: 9 }, (_, k) => [-1233 + 137 * k, -120]), [-100, -120], [-12, -120], [-4.95, -110], [-4.95, -60], [-4.95, 40]],
  carrier_deck: { relativeToWater: true, x: RF.carrier.x, y: RF.carrier.deckY, z: RF.carrier.z },
  river_walk: { x: SHORE + 3.2, y: CURB_H, z: -60, heading: N },
};

export const level = {
  ...TS,
  id: 'city', name: 'Midtown West', districtAt, districts: DISTRICTS.map((d) => d.id),
  terminalJunction: {x: AVE.eighth, z: ST[42]},
  attract: atTerminal ? [{
    from: [curb.x - 1.4, 1.84, curb.z + 1], to: [curb.x - 4, 2, curb.z + 0.5],
    lookFrom: shots.port_authority.target, lookTo: shots.port_authority.target,
    fov: shots.port_authority.fov, dur: 11,
  }, ...TS.attract] : TS.attract,
  todLevel: 'times_square',   // (the hours look as they do on Times Square: src/data/tod.js TOD_LEVEL)
  bounds: BOUND,
  // the real ground under the map: the street-grade terrain of the citydata region that covers it (src/core/terrain.js;
  // made by "pnpm city:generate --region midtown_west" from tools/citydata/regions.json)
  terrain: { src: '/assets/world/terrain/midtown_west.json' },
  // the decks above the street grade (src/core/roadways.js), built by src/world/landmarks/ramps.js
  roadways,
  // the open ground left under them where filler buildings were removed, paved by src/world/street/ground.js
  yards,
  // the piers reach into the river: people may walk out on them (the railings keep everyone out of the water)
  playable: { minX: -1672, maxX: BOUND.maxX - 18, minZ: BOUND.minZ + 18, maxZ: BOUND.maxZ - 18 },
  // street furniture and litter: Times Square's own zone, and the whole west side
  propZone: [TS.propZone, { minX: HWY.c - HWY.half - HWY.walk - 1, maxX: AVE.eighth - 1, minZ: BOUND.minZ + 26, maxZ: BOUND.maxZ - 26 }],
  streets, blocks, alleys, lots, intersections, parked, shots, anchors, peds, traffic, river, cells,
  spawn: { ...TS.spawn, ...(atTerminal ? { player:curb } : {}), police },
  grid: { AVE, ST },
  // the city beyond the level continues this grid on three sides; west of the shore is the Hudson and the far shore
  backdrop: { ...TS.backdrop, avenues: Object.values(AVE).sort((a, b) => a - b), west: SHORE, highway: HWY, farShore: river.farShore, waterY: RF.waterY },
};

// ---- queries -------------------------------------------------------------------------------------------
const lotGrid = new Map();   // 40 m cells -> lots
for (const l of lots) for (let gx = Math.floor(l.minX / 40); gx <= Math.floor(l.maxX / 40); gx++) for (let gz = Math.floor(l.minZ / 40); gz <= Math.floor(l.maxZ / 40); gz++) {
  const k = gx * 1000 + gz; if (!lotGrid.has(k)) lotGrid.set(k, []); lotGrid.get(k).push(l);
}
const onPier = (x, z) => RF.piers.some((p) => x >= p.minX && x <= p.maxX && z >= p.minZ && z <= p.maxZ);
export function surfaceAt(x, z) {
  if (x < SHORE && !onPier(x, z)) return 'water';
  for (const s of streets) {
    if (s.axis === 'x' ? (x < s.from - 0.01 || x > s.to + 0.01) : (z < s.from - 0.01 || z > s.to + 0.01)) continue;
    const d = s.axis === 'x' ? Math.abs(z - s.c) : Math.abs(x - s.c);
    if (d <= s.half) return 'road';
  }
  for (const a of alleys) if (Math.abs(x - a.c) <= a.half && z >= a.from && z <= a.to) return 'alley';
  const cell = lotGrid.get(Math.floor(x / 40) * 1000 + Math.floor(z / 40));
  if (cell) for (const l of cell) if (inLot(l, x, z)) return 'lot';
  return 'sidewalk';
}
export function groundY(x, z) { const s = surfaceAt(x, z); return s === 'road' || s === 'alley' ? 0 : s === 'water' ? RF.waterY : CURB_H; }
export { inLot };
