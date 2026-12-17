import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { vehicleStreams, decodeVehicle } from '../../src/vehicles/meshopt.js';

export async function packVehicle(model, source) {
  const { MeshoptEncoder } = await import('meshoptimizer/encoder');
  await MeshoptEncoder.ready;
  const parts = [];
  for (const { offset, count, stride, mode, name } of vehicleStreams(model)) {
    const raw = source.subarray(offset, offset + count * stride);
    if (raw.length !== count * stride) throw new Error('Truncated vehicle geometry at ' + offset);
    // The taxi's repeated colours and normals compress better directly under HTTP gzip.
    const encoded = name === 'color' || name === 'normal' ? raw :
      MeshoptEncoder.encodeGltfBuffer(raw, count, stride, mode, 1);
    parts.push(encoded.length < raw.length ? encoded : raw);
  }
  const bin = Buffer.concat(parts);
  const meshopt = { version: 1, bytes: source.length, sizes: parts.map(p => p.length) };
  const packed = { ...model, meshopt };
  // Fail the build if an export changes layout or leaves meaningful data in a gap.
  const decoded = await decodeVehicle(packed, bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.length));
  if (!source.equals(new Uint8Array(decoded))) throw new Error(model.type + ': vehicle data did not round-trip');
  return { model: packed, bin };
}

export async function compressVehicles(root) {
  const index = JSON.parse(await readFile(join(root, 'index.json'), 'utf8'));
  for (const { json } of Object.values(index.models)) {
    const path = join(root, json);
    const model = JSON.parse(await readFile(path, 'utf8'));
    const file = join(dirname(path), model.file);
    const source = await readFile(file);
    const packed = await packVehicle(model, source);
    if (packed.bin.length >= source.length) continue;
    await writeFile(file, packed.bin);
    await writeFile(path, JSON.stringify(packed.model));
    console.log('[meshopt] ' + model.type + ': ' + source.length + ' -> ' + packed.bin.length + ' bytes');
  }
}
