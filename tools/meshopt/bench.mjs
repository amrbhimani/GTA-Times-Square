// node tools/meshopt/bench.mjs [public dist [rounds]]
// Warm Chrome, uncached GLBs served uncompressed from RAM. Measures fetch + GLTFLoader,
// excluding the manifest, game-specific rig setup, GPU upload and rendering.
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const [before = 'public', after = 'dist', count = '3'] = process.argv.slice(2);
const rounds = Number(count);
if (!Number.isSafeInteger(rounds) || rounds < 1) throw new Error('Expected a positive number of rounds');
const files = new Map([['/', '<script type="importmap">{"imports":{"three":"/build/three.module.js"}}</script>']]);
const three = new URL('../', import.meta.resolve('three'));
for (const name of ['build/three.module.js', 'build/three.core.js', 'examples/jsm/loaders/GLTFLoader.js',
  'examples/jsm/utils/BufferGeometryUtils.js', 'examples/jsm/utils/SkeletonUtils.js', 'examples/jsm/libs/meshopt_decoder.module.js']) {
  files.set('/' + name, await readFile(new URL(name, three)));
}

const roots = [before, after];
const variants = [];
for (const [id, root] of roots.entries()) {
  const dir = join(root, 'assets/characters');
  const names = Object.keys(JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')));
  if (!names.length || names.some(n => !/^[\w-]+$/.test(n))) throw new Error(`Invalid character manifest in ${dir}`);
  if (id && names.join() !== variants[0].names.join()) throw new Error('Character lists differ');
  let bytes = 0;
  for (const name of [...names, 'hero/lead']) {
    const data = await readFile(join(dir, name + '.glb'));
    files.set(`/${id}/${name}.glb`, data);
    bytes += data.length;
  }
  variants.push({ names, bytes });
}

const server = createServer(({ url }, res) => {
  if (!files.has(url)) return res.writeHead(404).end();
  res.writeHead(200, {
    'Content-Type': url === '/' ? 'text/html' : url.endsWith('.glb') ? 'model/gltf-binary' : 'text/javascript',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'self' blob: data: 'unsafe-inline' 'wasm-unsafe-eval'",
  });
  res.end(files.get(url));
});

let browser;
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port);
  const names = variants[0].names;
  const samples = await page.evaluate(async ({ names, rounds }) => {
    const { GLTFLoader } = await import('/examples/jsm/loaders/GLTFLoader.js');
    const { MeshoptDecoder } = await import('/examples/jsm/libs/meshopt_decoder.module.js');
    await MeshoptDecoder.ready;
    const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    const errors = [];
    loader.manager.onError = url => errors.push(url);
    const times = [[], []];
    for (let round = 0; round < rounds; round++) {
      for (const id of round % 2 ? [1, 0] : [0, 1]) {
        const start = performance.now();
        const crowd = await Promise.all(names.map(name => loader.loadAsync(`/${id}/${name}.glb`)));
        const lead = await loader.loadAsync(`/${id}/hero/lead.glb`);
        times[id].push(performance.now() - start);
        if (errors.length) throw new Error('Failed GLB resources: ' + errors.join(', '));
        for (const gltf of [...crowd, lead]) gltf.scene.traverse(o => o.material?.map?.image?.close?.());
      }
    }
    return times;
  }, { names, rounds });
  console.log(`Chrome ${browser.version()}, localhost, ${names.length} characters in parallel then lead`);
  for (const [id, times] of samples.entries()) {
    const sorted = times.toSorted((a, b) => a - b);
    const median = (sorted[Math.floor(rounds / 2)] + sorted[Math.floor((rounds - 1) / 2)]) / 2;
    console.log(`${roots[id]}: ${variants[id].bytes} bytes, median ${median.toFixed(1)} ms, runs ${times.map(t => t.toFixed(1)).join(', ')} ms`);
  }
} finally {
  server.close();
  await browser?.close();
}
