// The Blender binary is a sequence of attribute and index arrays, with some
// alignment padding. Keep the original offsets so every vehicle LOD, wheel and
// door can use the same views after decoding. A full-length stream is raw.
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

export function* vehicleStreams(model) {
  for (const m of model.meshes) {
    for (const a of m.attributes) {
      if (a.type !== 'f32') throw new Error('Unknown vehicle attribute type ' + a.type);
      yield { offset: a.offset, count: m.vertexCount, stride: a.itemSize * 4, mode: 'ATTRIBUTES', name: a.name };
    }
    if (!['u16', 'u32'].includes(m.index.type)) throw new Error('Unknown vehicle index type ' + m.index.type);
    yield { offset: m.index.offset, count: m.indexCount, stride: m.index.type === 'u16' ? 2 : 4, mode: 'INDICES' };
  }
}

export async function decodeVehicle(model, bin) {
  if (!model.meshopt) return bin;
  const { version, bytes, sizes } = model.meshopt;
  if (version !== 1 || !Array.isArray(sizes)) throw new Error('Unknown vehicle compression format');
  await MeshoptDecoder.ready;
  const output = new ArrayBuffer(bytes);
  let read = 0, i = 0;
  for (const { offset, count, stride, mode } of vehicleStreams(model)) {
    const size = sizes[i++], length = count * stride;
    if (!(size > 0 && size <= length && read + size <= bin.byteLength)) throw new Error('Invalid vehicle stream ' + i);
    const src = new Uint8Array(bin, read, size), dst = new Uint8Array(output, offset, length);
    if (size === length) dst.set(src);
    else MeshoptDecoder.decodeGltfBuffer(dst, count, stride, src, mode);
    read += size;
  }
  if (i !== sizes.length || read !== bin.byteLength) throw new Error('Vehicle stream size mismatch');
  return output;
}
