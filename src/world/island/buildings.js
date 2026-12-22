import { inside } from '../../data/manhattan.js';
import { GROUND_H, FLOOR_H, PARAPET, STYLES } from '../buildings/styles.js';
export { polygonFaces } from '../buildings/footprint.js';

const PALETTES = {
  prewar_brick: [0x9f604b, 0x8d5647, 0xb39170, 0x886453],
  brick_tenement: [0x924d3b, 0xa16c59, 0xb39379],
  brick_commercial: [0xa67c64, 0xb3997c, 0xaf9b84],
  limestone_block: [0xb5b0a2, 0xc9beab, 0xa79e8e],
  deco_tower: [0xb59a79, 0xc7b49a, 0xab927e],
  modern_slab: [0xb7b6ae, 0xaba49b, 0x9b9da0],
  curtain_blue: [0x768e9e, 0x75899a, 0x7a8694],
  curtain_bronze: [0x958d81, 0x8b8680, 0x7b7163],
};
const STONE = 2, RIBBON = 3, GLASS = 4;
const PROFILE = { prewar_brick: 0, brick_tenement: 0, brick_commercial: 1,
  limestone_block: STONE, deco_tower: STONE, modern_slab: RIBBON, curtain_blue: GLASS, curtain_bronze: GLASS };
const WALKUP = ['prewar_brick', 'brick_tenement', 'brick_tenement', 'brick_commercial'];
const CAST_IRON = ['brick_commercial', 'brick_commercial', 'limestone_block', 'prewar_brick'];
const OFFICE = ['limestone_block', 'deco_tower', 'curtain_blue', 'curtain_bronze', 'modern_slab'];
export function buildingStyle(district, height, rng) {
  if (height > 80) return rng.pick(OFFICE);
  if (/Financial|Midtown|United Nations/.test(district) && height > 28) return rng.pick(OFFICE);
  if (/SoHo|Tribeca|Flatiron/.test(district)) return rng.pick(CAST_IRON);
  if (/West Side|East Side|Harlem|Heights|Inwood|Village|Gramercy/.test(district)) return rng.pick(WALKUP);
  if (/Chelsea/.test(district)) return rng.pick(['brick_commercial', 'brick_commercial', 'modern_slab', 'prewar_brick']);
  return rng.pick(height < 24 ? WALKUP : ['prewar_brick', 'modern_slab', 'limestone_block', 'brick_commercial']);
}

const HOUSE = ['BROADWAY DELI', 'ORCHARD MARKET', 'GROVE COFFEE', 'UNION BAKERY', 'MILLER HARDWARE',
  'CITY PHARMACY', 'PARKSIDE FLORIST', 'AMSTERDAM BOOKS', 'HUDSON LAUNDRY', 'SULLIVAN PIZZA',
  'RIVERSIDE CAFE', 'LENOX MARKET', 'CANAL GIFTS', 'MERCER GALLERY', 'SPRING CLOTHING', 'COBBLER & KEY'];
const BUSINESS = ['BROADWAY DELI', 'GROVE COFFEE', 'CITY PHARMACY', 'UNION BAKERY', 'MERCER GALLERY',
  'SPRING CLOTHING', 'CANAL GIFTS', 'ORCHARD MARKET'];


export function describeLot(G,lot) {
  const district = G.level.districtAt(lot.x,lot.z).name, rng = G.rng.fork('island bld ' + lot.seed);
  const style = buildingStyle(district,lot.h,rng), height = lot.h;
  const office = STYLES[style].curtain || height > 42, names = office ? BUSINESS : HOUSE;
  return Object.assign(lot, { style, height, grade:lot.y, footing:lot.foot,
    id:'survey-' + lot.seed, district, block:'survey-' + Math.floor(lot.x/64) + ':' + Math.floor(lot.z/64),
    fronts:[], floors:Math.max(1,Math.floor((height - GROUND_H - PARAPET)/FLOOR_H)+1),
    neonP:.24, sign:rng.pick(names), extraSigns:names,
    groundFloor:office ? 'lobby' : rng.chance(height < 28 ? .60 : .25) ? 'residential' : 'retail',
    facadeProfile:PROFILE[style], wallTint:rng.pick(PALETTES[style]),
  });
}

export function surveyedFacades(G,lotsAt) {
  const map = G.level.island;
  function touching(lot,F) {
    const x = F.wx(F.len/2,.65), z = F.wz(F.len/2,.65);
    return lotsAt(x,z).find(l => l !== lot && inside(l.p,x,z));
  }
  function faceAt(lot,F) {
    if (touching(lot,F)) return {kind:'party'};
    const x = F.wx(F.len/2,1.0), z = F.wz(F.len/2,1.0);
    const {d,street} = map.roadAt(x,z);
    if (d < 15 && street?.width > 3 && map.roadAt(F.wx(F.len/2,3),F.wz(F.len/2,3)).d < d + .08)
      return {kind:'street',sidewalk:Math.max(2.1,d+1)};
    return {kind:'alley'};
  }
  function neighbourHeight(lot,F) {
    const l = touching(lot,F);
    return l ? l.top - lot.grade : 0;
  }
  return { faceAt, neighbourHeight };
}
