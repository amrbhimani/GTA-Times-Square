// Turn a surveyed strip adjoining an authored grid into the same blocks, lots and streets
// the browser builds and Godot imports. Only this adapter assumes rectangular blocks.
import { bboxOf, clipPolygonsToRect, round } from './geo.mjs';
import { featureIndex, streetGraph, crossStreets } from './streets.mjs';
import { sha256, stableStringify } from './store.mjs';
import { SHOP_NAMES, STYLES } from '../../../src/data/levels/downtown.js';

const area = b => (b.maxX-b.minX)*(b.maxZ-b.minZ);
const overlaps = (a,b) => a.minX < b.maxX && b.minX < a.maxX && a.minZ < b.maxZ && b.minZ < a.maxZ;
const width = r => Math.min(r.maxX-r.minX,r.maxZ-r.minZ);
function boundsOf(polygons) {
  const [minX,minZ,maxX,maxZ] = bboxOf(polygons.map(p=>p.outer));
  return {minX,minZ,maxX,maxZ};
}

// Adjacent surveyed footprints can have overlapping bounding boxes. Keep the largest
// remaining strip after each overlap. Parks and larger buildings have first claim.
function fit(rect, occupied) {
  for (const b of occupied) {
    if (!overlaps(rect,b)) continue;
    const choices = [
      {...rect,maxX:b.minX}, {...rect,minX:b.maxX}, {...rect,maxZ:b.minZ}, {...rect,minZ:b.maxZ},
    ].filter(r=>width(r)>=5);
    if (!choices.length) return null;
    rect = choices.sort((a,b)=>area(b)-area(a))[0];
  }
  return rect;
}

function building(f, r, block) {
  const seed = parseInt(sha256(String(f.id)).slice(0,7),16);
  // The facade kit uses fixed storey heights. Quantize the podium, retaining tall
  // roofs as lightweight shafts. Style and storefronts are art choices.
  const tall = f.heightM >= 48 && width(r)>=10;
  const floors = tall ? 9 : Math.max(1,1+Math.round((f.heightM-5.7)/3.5));
  const height = round(5.7+(floors-1)*3.5);
  const style = tall ? STYLES[2+seed%4] : STYLES[seed%STYLES.length];
  const fronts = [['N',r.minZ-block.minZ],['S',block.maxZ-r.maxZ],['W',r.minX-block.minX],['E',block.maxX-r.maxX]];
  fronts.sort((a,b)=>a[1]-b[1]);
  const groundFloor = f.kind==='garage' ? 'garage' : seed%3 ? 'retail' : 'lobby';
  return { ...r, id:'nyc_'+f.id, block:block.id, seed, style, height, floors, groundFloor, outer:block.outer,
    fronts:fronts.map(([face])=>face), sign:groundFloor==='retail' ? SHOP_NAMES[seed%SHOP_NAMES.length] : null,
    surveyHeight:f.heightM, ...(tall ? {tower:{h:f.heightM,inset:1,kind:style==='glass_curtain'?'glass':'masonry'}} : {}) };
}

export function gridExtension({region, tiles, frameDef, frameHash, base}) {
  const query = layer => featureIndex(tiles,layer,frameDef.tileSize);
  const avenues = base.filter(s=>s.axis==='z').sort((a,b)=>a.c-b.c);
  const seam = base.filter(s=>s.axis==='x').sort((a,b)=>a.c-b.c)[0];
  const bounds = {minX:seam.from,maxX:seam.to,minZ:region.bounds.minZ,maxZ:seam.c};
  if (region.gridExtension.edge !== 'north' || bounds.minZ >= avenues[0].from ||
      bounds.minX < region.bounds.minX || bounds.maxX > region.bounds.maxX)
    throw new Error('Grid extension needs a surveyed north strip spanning the authored roads');
  const graph = streetGraph(query('streets')(bounds));
  const streets = crossStreets(graph,query('sidewalks'),{...bounds,maxZ:avenues[0].from});
  if (!streets.length || streets[0].c-bounds.minZ < 36)
    throw new Error('Move the north boundary to leave room for the outermost junction and closures');
  const buildings=query('buildings'), parks=query('parks');
  const blocks=[], lots=[], green=[], cells=[], skipped=[], used=new Set();
  const rows = [...streets,seam];
  for (const [i,south] of rows.entries()) {
    const north=rows[i-1];
    for (const [j,west] of avenues.entries()) {
      const east=avenues[j+1];
      const block = { id:'grid_'+west.id+'_'+south.id,
        minX:west.c+west.half+west.sidewalk, maxX:east ? east.c-east.half-east.sidewalk : bounds.maxX,
        minZ:north ? north.c+north.half+north.sidewalk : bounds.minZ, maxZ:south.c-south.half-south.sidewalk,
        core:false, outer:!north || !east, paved:true, generated:true };
      if (width(block)<8) throw new Error(block.id+' has no room between sidewalks');
      blocks.push(block);
      const occupied=[];
      for (const p of parks(block)) {
        if (!p.landUse) continue; // omit subfeatures inside a park
        const pieces=clipPolygonsToRect(p.polygons,block);
        if (!pieces.length) continue;
        const box=boundsOf(pieces);
        green.push({...box,name:p.name,id:p.id,block:block.id});
        occupied.push(box);
      }
      const candidates=[];
      for (const f of buildings(block)) {
        const pieces=clipPolygonsToRect(f.footprint,block);
        if (!pieces.length) continue;
        if (!(f.heightM>0)) throw new Error('Missing roof height for building '+f.id);
        candidates.push({f,rect:boundsOf(pieces)});
      }
      candidates.sort((a,b)=>area(b.rect)-area(a.rect) || a.f.id-b.f.id);
      for (const {f,rect} of candidates) {
        const r=fit(rect,occupied);
        if (!r || width(r)<5 || used.has(f.id)) {
          skipped.push({building:f.id,block:block.id,reason:used.has(f.id)?'crosses block':'below facade clearance'});
          continue;
        }
        used.add(f.id);
        occupied.push(r);
        lots.push(building(f,r,block));
      }
    }
  }
  // Preserve census positions where a full grate fits on the adapted sidewalk, clear of corners.
  const trees=[];
  for (const t of query('trees')(bounds)) {
    const [x,z]=t.position;
    if (t.status!=='Alive' || x<bounds.minX || z<bounds.minZ+18) continue;
    const ax=avenues.find(s=>Math.abs(s.c-x)<s.half+s.sidewalk);
    const cross=rows.find(s=>Math.abs(s.c-z)<s.half+s.sidewalk);
    if (!!ax===!!cross) continue;
    const s=ax??cross, offset=Math.abs(s.c-(ax?x:z))-s.half;
    if (offset>=0.8 && offset<=s.sidewalk-0.8) trees.push({id:t.id,x,z});
  }
  // Group a few adjacent rows at a time, cutting along street centres, never through a building.
  const range=150, depth=Math.max(1,Math.floor(frameDef.tileSize/(bounds.maxZ-bounds.minZ)*rows.length));
  for (let i=0;i<rows.length;i+=depth) for (const [j,west] of avenues.entries()) {
    cells.push({id:'grid_'+west.id+'_'+rows[i].id,range,
      minX:j ? west.c : west.c-west.half, maxX:avenues[j+1]?.c??bounds.maxX,
      minZ:i ? rows[i-1].c : bounds.minZ, maxZ:rows[Math.min(i+depth,rows.length)-1].c});
  }
  const inputs=tiles.map(t=>[t.tile.key, t.sources]).sort(([a],[b])=>a.localeCompare(b));
  return {schemaVersion:1,region:region.id,frameHash,inputsSha256:sha256(stableStringify(inputs)),
    bounds,streets,blocks,lots,cells,trees,green,skipped};
}
