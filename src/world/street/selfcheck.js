// Debug aid, not loaded by the game. Casts a ray down on a grid of points and compares what the
// street geometry has there with G.surfaceAt / G.groundY. In the console with ?show=street&level=city:
//   import('/src/world/street/selfcheck.js').then(m => m.run())
// It reports through console.error so the tool prints the result.
export function run(step = 12.37) {
  const G = window.__G, THREE = G.THREE, st = G.street;
  const want = { road: 'street:asphalt_wet', sidewalk: 'street:sidewalk_concrete', alley: 'street:alley_concrete' };
  const name = m => m.name.split('@')[0]; // LOD cells append @cellId
  const meshes = st.group.children.filter(m => Object.values(want).includes(name(m)) || name(m) === 'street:curb');
  const rc = new THREE.Raycaster(), o = new THREE.Vector3(), d = new THREE.Vector3(0, -1, 0);
  let n = 0, bad = 0, holes = 0, nearKerb = 0, edges = 0; const ex = [];
  const { minX, maxX, minZ, maxZ } = G.level.bounds;
  for (let x = minX + step / 2; x < maxX; x += step) for (let z = minZ + step / 2; z < maxZ; z += step * 0.97) {
    const s = G.surfaceAt(x, z); if (s === 'lot') continue;
    n++;
    o.set(x, G.gradeY(x, z) + 2, z); rc.set(o, d);
    const hits = rc.intersectObjects(meshes, false);
    let hit = hits[0];
    // A vertical ray exactly on a kerb face can touch both decks. surfaceAt includes
    // the boundary in the road, so verify the asphalt hit there and count the ties.
    if (s === 'road' && hit && name(hit.object) === 'street:curb' && G.level.streets.some(st =>
      Math.abs(st.axis === 'x' ? z - st.c : x - st.c) === st.half)) {
      edges++;
      hit = hits.find(h => name(h.object) === want.road);
    }
    if (!hit && s === 'sidewalk') continue; // includes unpaved block interiors
    if (!hit) { holes++; if (ex.length < 14) ex.push('HOLE ' + s + ' ' + x.toFixed(1) + ',' + z.toFixed(1)); continue; }
    const y = hit.point.y, gy = G.groundY(x, z);
    const okMat = name(hit.object) === want[s] || (s === 'sidewalk' && ['street:curb', want.road].includes(name(hit.object)));
    if (Math.abs(y - gy) > (G.terrain ? 0.03 : 0.012) || !okMat) {
      // expected differences: kerb ramps, driveway aprons, the rounded corners, the alley dish and its end ramps
      const explained = !G.terrain && ((s === 'sidewalk' && y < gy && y > -0.001) || (s === 'alley' && y > -0.06 && y < 0.151));
      if (explained) nearKerb++; else { bad++; if (ex.length < 14) ex.push(s + ' ' + x.toFixed(1) + ',' + z.toFixed(1) + ' y=' + y.toFixed(3) + ' on ' + hit.object.name.slice(7)); }
    }
  }
  console.error('SELFCHECK points=' + n + ' unexplained=' + bad + ' holes=' + holes + ' kerb edges=' + edges + ' ramps/dish=' + nearKerb + ' :: ' + ex.join(' | '));
}
