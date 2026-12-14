// Stage 2 normalizers: one per source. Each turns a raw record into a canonical feature in the game frame, or
// rejects it with an issue code. Code tables are copied from the publishers' data dictionaries (see sources.json);
// a value outside a table is schema drift and stops the build.
import { polygonsOf, linesOf, bboxOf, anchorOf, round } from './geo.mjs';
import { parseBbl } from './fetch.mjs';
import { sha256 } from './store.mjs';

export const FT_TO_M = 0.3048;             // the international foot; NYC data is in US survey feet, which differ by 2 ppm (negligible here)
const IN_TO_CM = 2.54;

/** Thrown for data that contradicts the data dictionary: the build stops and names the record. */
export class SchemaDriftError extends Error {}

const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
const int = (v) => { const n = num(v); return n === null ? null : Math.round(n); };
const str = (v) => (v === null || v === undefined ? null : String(v).replace(/\s+/g, ' ').trim() || null);
function lookup(table, value, what, id) {
  if (value === null || value === undefined) return null;
  if (!(value in table)) throw new SchemaDriftError(`${what} "${value}" on record ${id} is not in the data dictionary table (${Object.keys(table).join(', ')})`);
  return table[value];
}

// ---- buildings (Building Footprints, FEATURE_CODE table) ----------------------------------------------------
export const BUILDING_KIND = {
  1000: 'parking', 1001: 'gas_station_canopy', 1002: 'storage_tank', 1003: 'placeholder', 1004: 'auxiliary',
  1005: 'temporary', 1006: 'cantilevered', 2100: 'building', 2110: 'skybridge', 5100: 'under_construction', 5110: 'garage',
};
// the tallest roof in the city (Central Park Tower) is about 472 m; anything above this is a data error
const MAX_ROOF_M = 500;

export function normalizeBuilding(f, frame, ctx) {
  const p = f.properties, id = int(p.doitt_id);
  if (id === null) return ctx.issue('building.no_id', p.bin);
  const kind = lookup(BUILDING_KIND, int(p.feature_code), 'building feature_code', id);
  if (kind === 'placeholder') return ctx.issue('building.placeholder', id);       // a triangle standing in for an unmapped footprint
  if (p.last_status_type === 'Demolition') return ctx.issue('building.demolished', id);
  const polygons = polygonsOf(frame, f.geometry);
  if (!polygons.length) return ctx.issue('building.degenerate_geometry', id);
  const h = num(p.height_roof);
  if (h !== null && h < 0) throw new SchemaDriftError(`building ${id}: negative height_roof ${h}`);
  const heightM = h ? round(h * FT_TO_M) : null;                                // 0 or null: "not available" (dictionary)
  if (heightM === null) ctx.issue('building.no_height', id);
  else if (heightM > MAX_ROOF_M) ctx.issue('building.implausible_height', id);
  const g = num(p.ground_elevation);
  const groundNavd88M = g === null ? null : round(g * FT_TO_M);
  if (groundNavd88M === null) ctx.issue('building.no_ground_elevation', id);
  const bbl = parseBbl(p.mappluto_bbl);
  if (p.mappluto_bbl && !bbl) ctx.issue('building.invalid_bbl', id);
  const lot = bbl ? ctx.lot(bbl) : null;
  if (bbl && !lot) ctx.issue('building.no_pluto_lot', id);
  if (!['Constructed', 'Alteration', 'Geometry', 'Initialization', 'Correction', 'Marked for Construction', 'Marked For Demolition', undefined].includes(p.last_status_type)) {
    ctx.issue(`building.undocumented_status:${p.last_status_type}`, id);           // e.g. "Merged": kept, listed for review
  }
  return {
    anchor: anchorOf({ polygons }),
    feature: {
      id, bin: int(p.bin), bbl, baseBbl: parseBbl(p.base_bbl), name: str(p.name), kind, status: str(p.last_status_type),
      heightM, groundNavd88M, groundY: groundNavd88M === null ? null : round(frame.elevationToY(groundNavd88M)),
      yearBuilt: int(p.construction_year) || null, geomSource: str(p.geom_source),
      lot, footprint: polygons, bbox: bboxOf(polygons.map((q) => q.outer)),
    },
  };
}

/** PLUTO lot attributes. PLUTO's numfloors is the floor count of the tallest building on the lot. */
export function normalizeLot(r) {
  return {
    bbl: parseBbl(r.bbl), address: str(r.address), lotFloors: num(r.numfloors), bldgClass: str(r.bldgclass),
    landUse: str(r.landuse), yearBuilt: int(r.yearbuilt) || null, landmark: str(r.landmark), historicDistrict: str(r.histdist),
    plutoVersion: str(r.version),
  };
}

// ---- streets (CSCL: STATUS, RW_TYPE, TRAFDIR, BIKE_LANE, *_LEVEL_CODE tables) ----------------------------------
export const ROADWAY_TYPE = {
  1: 'street', 2: 'highway', 3: 'bridge', 4: 'tunnel', 5: 'boardwalk', 6: 'path', 7: 'step_street', 8: 'driveway',
  9: 'ramp', 10: 'alley', 11: 'unknown', 12: 'non_physical', 13: 'u_turn', 14: 'ferry_route',
};
/** Traffic direction relative to the order of the line's points (the segment's address direction). */
export const FLOW = { FT: 'forward', TF: 'backward', TW: 'both', NV: 'none' };
/** NYC DOT bicycle facility classes: I = path or protected lane, II = painted lane, III = shared or signed route. */
export const BIKE_LANE = {
  1: ['I'], 2: ['II'], 3: ['III'], 4: ['link'], 5: ['I', 'II'], 6: ['II', 'III'], 7: ['stairs'], 8: ['I', 'III'],
  9: ['II', 'I'], 10: ['III', 'I'], 11: ['III', 'II'],
};
export const STREET_STATUS = { 1: 'planned_private', 2: 'constructed', 3: 'paper', 4: 'under_construction', 5: 'demapped', 9: 'paper_boundary' };
const GRADE = 13;   // level code 13 = at grade; 1-12 below, 14+ above

export function normalizeStreet(f, frame, ctx) {
  const p = f.properties, id = int(p.physicalid);
  if (id === null) return ctx.issue('street.no_id', p.full_street_name);
  const status = lookup(STREET_STATUS, int(p.status), 'street status', id);
  if (status !== 'constructed') return ctx.issue(`street.not_built:${status}`, id);
  const type = lookup(ROADWAY_TYPE, int(p.rw_type), 'street rw_type', id);
  if (type === 'non_physical' || type === 'ferry_route') return ctx.issue(`street.not_physical:${type}`, id);
  const lines = linesOf(frame, f.geometry);
  if (!lines.length) return ctx.issue('street.degenerate_geometry', id);
  const w = num(p.streetwidth);
  const widthM = w ? round(w * FT_TO_M) : null;
  if (widthM === null && ['street', 'highway', 'bridge', 'tunnel', 'ramp'].includes(type)) ctx.issue('street.no_width', id);
  const level = (v) => { const n = int(v); return n === null ? null : n - GRADE; };
  return {
    anchor: anchorOf({ lines }),
    feature: {
      id, name: str(p.full_street_name), label: str(p.stname_label), type,
      flow: lookup(FLOW, p.trafdir, 'street trafdir', id), bikeFlow: lookup(FLOW, p.bike_trafdir, 'street bike_trafdir', id),
      widthM, travelLanes: int(p.number_travel_lanes), parkingLanes: int(p.number_park_lanes), speedLimitMph: int(p.posted_speed),
      bikeLane: lookup(BIKE_LANE, int(p.bike_lane), 'street bike_lane', id),
      level: { from: level(p.from_level_code), to: level(p.to_level_code) },
      lines, bbox: bboxOf(lines),
    },
  };
}

// ---- planimetrics (feature and sub codes kept as published; see the capture rules linked in sources.json) ------
// SOURCE_ID is not unique in these layers (many records carry 0, and some ids repeat with different shapes), so a
// feature's id is a hash of its source geometry: stable while the shape is unchanged, and the same in every tile.
function planimetric(kindOf, extra = () => ({})) {
  return (f, frame, ctx) => {
    const p = f.properties, id = sha256(JSON.stringify(f.geometry ?? null)).slice(0, 16);
    if (!f.geometry) return ctx.issue(`${kindOf}.no_geometry`, int(p.source_id));
    const isLine = /LineString/.test(f.geometry?.type ?? '');
    const polygons = isLine ? null : polygonsOf(frame, f.geometry);
    const lines = isLine ? linesOf(frame, f.geometry) : null;
    if (!(polygons?.length || lines?.length)) return ctx.issue(`${kindOf}.degenerate_geometry`, id);
    return {
      anchor: anchorOf({ polygons, lines }),
      feature: {
        id, sourceId: int(p.source_id) || null, featCode: int(p.feat_code), subCode: int(p.sub_code), status: str(p.status), ...extra(p),
        ...(polygons ? { polygons } : { lines }), bbox: bboxOf(polygons ? polygons.map((q) => q.outer) : lines),
      },
    };
  };
}

// ---- elevation points (planimetric ELEVATION layer, Capture_Rules.md) ------------------------------------------
/**
 * Elevation point subtypes by sub_code, with the feature code each must carry. spot: road surface at the centre of
 * the roadbed (and on interior sidewalk centre lines), at intersections, mid-block and every 200 ft; bridge: the
 * subset of spots on visible bridge and overpass decks; water: standing water; roof: the highest roof of a building.
 */
export const ELEVATION_KIND = {
  300000: { kind: 'spot', featCode: 3000 }, 300020: { kind: 'bridge', featCode: 3000 },
  301000: { kind: 'water', featCode: 3010 }, 302000: { kind: 'roof', featCode: 3020 },
};

export function normalizeElevation(f, frame, ctx) {
  // source_id repeats (0 on many records), and a few points citywide share a position, so the id hashes the
  // position with the subtype and value: records that are the same in all three are the same point
  const p = f.properties, id = sha256(JSON.stringify([f.geometry ?? null, p.sub_code ?? null, p.elevation ?? null])).slice(0, 16);
  if (f.geometry?.type !== 'Point') return ctx.issue('elevation.no_point', id);
  const sub = int(p.sub_code);
  if (sub === null) throw new SchemaDriftError(`elevation point ${id} has no sub_code`);
  const { kind, featCode } = lookup(ELEVATION_KIND, sub, 'elevation sub_code', id);
  if (int(p.feat_code) !== featCode) throw new SchemaDriftError(`elevation point ${id}: sub_code ${sub} with feat_code ${p.feat_code} (the dictionary pairs it with ${featCode})`);
  const ft = num(p.elevation);
  if (ft === null) return ctx.issue('elevation.no_value', id);
  const [lon, lat] = f.geometry.coordinates;
  const navd88M = round(ft * FT_TO_M), position = frame.toGame(lon, lat).map(round);
  return {
    anchor: position,
    feature: { id, sourceId: int(p.source_id) || null, kind, status: str(p.status), position, navd88M, y: round(frame.elevationToY(navd88M)) },
  };
}

// ---- trees (2015 Street Tree Census) ----------------------------------------------------------------------------
export function normalizeTree(r, frame, ctx) {
  const id = int(r.tree_id), lat = num(r.latitude), lon = num(r.longitude);
  if (id === null || lat === null || lon === null) return ctx.issue('tree.no_position', id);
  const point = frame.toGame(lon, lat).map(round);
  const dbh = num(r.tree_dbh);
  return {
    anchor: point,
    feature: {
      id, position: point, status: str(r.status), health: str(r.health),
      trunkDiameterCm: dbh ? round(dbh * IN_TO_CM) : null, species: { latin: str(r.spc_latin), common: str(r.spc_common) },
      curbLocation: str(r.curb_loc),
    },
  };
}

/**
 * The layer each source becomes in a built tile: its normalizer and how features are split between tiles.
 *   whole: the tile containing the feature's anchor stores the whole feature (objects: buildings, street
 *          segments, trees). Its id is unique across the city.
 *   clip:  every tile the feature overlaps stores the part inside it (surfaces and long lines: one roadbed polygon
 *          or the shoreline can span kilometres). The id is shared by the pieces.
 */
export const LAYERS = {
  buildings: { normalize: normalizeBuilding, split: 'whole' },
  streets: { normalize: normalizeStreet, split: 'whole' },
  curbs: { normalize: planimetric('curb'), split: 'clip' },
  sidewalks: { normalize: planimetric('sidewalk'), split: 'clip' },
  roadbed: { normalize: planimetric('roadbed'), split: 'clip' },
  shoreline: { normalize: planimetric('shoreline'), split: 'clip' },
  water: { normalize: planimetric('water', (p) => ({ name: str(p.name) })), split: 'clip' },
  parks: { normalize: planimetric('park', (p) => ({ name: str(p.park_name), landUse: str(p.landuse), parkNumber: str(p.parknum), system: str(p.system) })), split: 'clip' },
  trees: { normalize: normalizeTree, split: 'whole' },
  elevation: { normalize: normalizeElevation, split: 'whole' },
};
