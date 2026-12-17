// Only the browser build's copies change. The Blender exports stay usable by every other tool.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const EXT = 'KHR_meshopt_compression';
const pad = n => (4 - n % 4) % 4;

export function readGlb(bytes) {
  const end = 20 + bytes.readUInt32LE(12);
  if (bytes.toString('ascii', 0, 4) !== 'glTF' || bytes.readUInt32LE(4) !== 2 ||
      bytes.readUInt32LE(8) !== bytes.length || bytes.readUInt32LE(16) !== 0x4e4f534a ||
      bytes.readUInt32LE(end + 4) !== 0x004e4942 || end + 8 + bytes.readUInt32LE(end) !== bytes.length) {
    throw new Error('Expected a GLB 2.0 file with JSON and BIN chunks');
  }
  const json = JSON.parse(bytes.toString('utf8', 20, end));
  const bin = bytes.subarray(end + 8);
  return { json, bin };
}

function writeGlb(json, parts, size) {
  const text = Buffer.from(JSON.stringify(json));
  const length = text.length + pad(text.length);
  const header = Buffer.alloc(20);
  header.write('glTF');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(28 + length + size, 8);
  header.writeUInt32LE(length, 12);
  header.write('JSON', 16);
  const chunk = Buffer.alloc(8);
  chunk.writeUInt32LE(size);
  chunk.write('BIN', 4);
  return Buffer.concat([header, text, Buffer.alloc(pad(text.length), 32), chunk, ...parts]);
}

// Encode each standalone vertex/index stream in place in the glTF structure. INDICES
// preserves the exact order within every triangle. No reindexing or quantization.
export async function packCharacter(bytes, { crowd = false } = {}) {
  const { MeshoptEncoder } = await import('meshoptimizer/encoder');
  await MeshoptEncoder.ready;
  const { json, bin } = readGlb(bytes);
  if (json.buffers.length !== 1 || json.buffers[0].uri || json.buffers[0].byteLength > bin.length) {
    throw new Error('Expected one embedded buffer');
  }
  const streams = new Map();
  for (const a of json.accessors) {
    const v = json.bufferViews[a.bufferView];
    if (v?.target !== 34962 && v?.target !== 34963) continue;
    const stride = v.byteLength / a.count;
    if (streams.has(a.bufferView) || a.byteOffset || a.sparse || v.byteStride || !Number.isInteger(stride)) {
      throw new Error('Expected one tightly packed accessor per geometry view');
    }
    streams.set(a.bufferView, { count: a.count, byteStride: stride, mode: v.target === 34963 ? 'INDICES' : 'ATTRIBUTES' });
  }

  // The crowd's repeated positions gzip better in their original representation.
  // Packing those too made the whole set larger on servers with gzip enabled.
  if (crowd) for (const mesh of json.meshes) for (const p of mesh.primitives) {
    streams.delete(json.accessors[p.attributes.POSITION].bufferView);
  }

  let size = 0, decodedSize = 0;
  const parts = [];
  for (const [i, v] of json.bufferViews.entries()) {
    const start = v.byteOffset ?? 0;
    let data = bin.subarray(start, start + v.byteLength);
    if (v.buffer !== 0 || data.length !== v.byteLength) throw new Error('Invalid buffer view ' + i);
    v.byteOffset = size;
    const stream = streams.get(i);
    if (stream) {
      const encoded = MeshoptEncoder.encodeGltfBuffer(data, stream.count, stream.byteStride, stream.mode, 1);
      if (encoded.length < data.length) {
        data = encoded;
        v.extensions = { ...v.extensions, [EXT]: { buffer: 0, byteOffset: size, byteLength: data.length, ...stream } };
        v.buffer = 1;
        v.byteOffset = decodedSize;
        decodedSize += v.byteLength + pad(v.byteLength);
      }
    }
    parts.push(data, Buffer.alloc(pad(data.length)));
    size += data.length + pad(data.length);
  }
  if (!decodedSize) return bytes;
  // Buffer 1 describes the decoded layout only. No duplicate fallback data is shipped.
  json.buffers[0].byteLength = size;
  json.buffers.push({ byteLength: decodedSize, extensions: { [EXT]: { fallback: true } } });
  (json.extensionsUsed ??= []).push(EXT);
  (json.extensionsRequired ??= []).push(EXT);
  const packed = writeGlb(json, parts, size);
  return packed.length < bytes.length ? packed : bytes;
}

// Vite has copied public/ to the output directory by writeBundle. Process one file
// at a time to keep peak memory independent of the number of pedestrian variants.
export function compressModels() {
  return {
    name: 'browser-model-meshopt',
    apply: 'build',
    async writeBundle({ dir }) {
      const { compressVehicles } = await import('./vehicles.mjs');
      await compressVehicles(join(dir, 'assets/vehicles'));
      const root = join(dir, 'assets/characters');
      const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
      let before = 0, after = 0;
      for (const name of [...Object.keys(manifest), 'hero/lead']) {
        if (name !== 'hero/lead' && !/^[\w-]+$/.test(name)) throw new Error('Invalid character name ' + name);
        const path = join(root, name + '.glb');
        const source = await readFile(path);
        const packed = await packCharacter(source, { crowd: name !== 'hero/lead' })
          .catch(e => { throw new Error(path + ': ' + e.message, { cause: e }); });
        if (packed !== source) await writeFile(path, packed);
        if (name !== 'hero/lead') manifest[name].bytes = packed.length;
        before += source.length;
        after += packed.length;
      }
      await writeFile(join(root, 'manifest.json'), JSON.stringify(manifest));
      console.log('[meshopt] browser characters: ' + before + ' -> ' + after + ' bytes');
    },
  };
}
