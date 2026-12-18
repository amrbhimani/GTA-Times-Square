// The authored grid is also the seam contract for generated adjoining blocks.
// Keep it independent of generated assets so city:generate can rebuild them from scratch.
import { level as TS } from '../levels/times_square.js';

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
export { FRAME, streets };
