import { Sphere } from 'three';

// These are render batches, independent of simulation cells. Large bins keep
// draw calls low while letting each camera reject whole sections of skyline.
// Keep the original near-first order inside each batch. Shader-driven traffic
// can travel outside its starting box, so it keeps an uncullable batch.
// Design choice from the 24-view Midtown sweep. Center the grid on the
// origin so a camera there does not straddle four large batches.
const WIDTH = 576;
export function skylineBatches(boxes, spatial) {
  if (!spatial) return [{ list: boxes, cull: false }];
  const groups = new Map();
  for (const b of boxes) {
    const key = b.mov ? 'moving' : Math.round(b.x / WIDTH) + ',' + Math.round(b.z / WIDTH);
    let batch = groups.get(key);
    if (!batch) {
      batch = { list: [], cull: !b.mov };
      groups.set(key, batch);
    }
    batch.list.push(b);
  }
  return [...groups.values()];
}

// Three's default per-instance spheres inflate tall, narrow buildings on all
// axes. The transformed unit boxes bound their real extents, including yaw,
// lean and roofs that taper inward. A diagonal proxy stays inside its box.
export function boundSkyline(mesh) {
  mesh.computeBoundingBox();
  mesh.boundingSphere = mesh.boundingBox.getBoundingSphere(new Sphere());
}
