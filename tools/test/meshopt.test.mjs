import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { packCharacter, readGlb } from '../meshopt/build.mjs';

const root = new URL('../../public/assets/characters/', import.meta.url);
const ext = 'KHR_meshopt_compression';
const slice = (bin, v) => bin.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength);

test('browser models keep the complete rig, materials and every buffer view byte for byte', async () => {
  await MeshoptDecoder.ready;
  const manifest = JSON.parse(await readFile(new URL('manifest.json', root)));
  for (const name of [...Object.keys(manifest), 'hero/lead']) {
    const bytes = await readFile(new URL(name + '.glb', root));
    const packed = await packCharacter(bytes, { crowd: name !== 'hero/lead' });
    assert.ok(packed.length <= bytes.length, name);
    const original = readGlb(bytes), result = readGlb(packed);
    if (packed === bytes) continue;
    assert.ok(result.json.extensionsRequired.includes(ext), name);
    const { buffers, bufferViews, extensionsUsed, extensionsRequired, ...model } = result.json;
    const { buffers: originalBuffers, bufferViews: views, ...originalModel } = original.json;
    if (originalModel.extensionsUsed) model.extensionsUsed = extensionsUsed.filter(x => x !== ext);
    if (originalModel.extensionsRequired) model.extensionsRequired = extensionsRequired.filter(x => x !== ext);
    assert.deepEqual(model, originalModel, name);
    assert.equal(bufferViews.length, views.length);
    for (const [i, view] of bufferViews.entries()) {
      const label = name + ' view ' + i;
      const stream = view.extensions?.[ext];
      let actual;
      if (stream) {
        assert.equal(view.buffer, 1, label);
        assert.ok(view.byteOffset + view.byteLength <= buffers[1].byteLength, label);
        actual = Buffer.alloc(view.byteLength);
        MeshoptDecoder.decodeGltfBuffer(actual, stream.count, stream.byteStride, slice(result.bin, stream), stream.mode);
      } else {
        assert.equal(view.buffer, 0, label);
        actual = slice(result.bin, view);
      }
      assert.ok(actual.equals(slice(original.bin, views[i])), label);
    }
  }
});

test('packing is deterministic and rejects previously compressed inputs', async () => {
  const bytes = await readFile(new URL('ped0.glb', root));
  const pack = () => packCharacter(bytes, { crowd: true });
  const packed = await pack();
  assert.ok(packed.length < bytes.length);
  assert.ok(packed.equals(await pack()));
  await assert.rejects(packCharacter(packed), /one embedded buffer/);
});
