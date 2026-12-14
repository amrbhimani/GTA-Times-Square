// Binary glTF (.glb) reading, writing, pruning and measuring. glTF 2.0 spec, "GLB File Format Specification".
const MAGIC = 0x46546c67, JSON_CHUNK = 0x4e4f534a, BIN_CHUNK = 0x004e4942;

export function readGlb(buf, name = 'glb') {
  if (buf.length < 20 || buf.readUInt32LE(0) !== MAGIC) throw new Error(`${name}: not a binary glTF file`);
  if (buf.readUInt32LE(4) !== 2) throw new Error(`${name}: glTF container version ${buf.readUInt32LE(4)}, expected 2`);
  let off = 12, json = null, bin = Buffer.alloc(0);
  while (off < buf.length) {
    const len = buf.readUInt32LE(off), type = buf.readUInt32LE(off + 4);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === JSON_CHUNK) json = JSON.parse(data.toString('utf8'));
    else if (type === BIN_CHUNK) bin = Buffer.from(data);
    off += 8 + len;
  }
  if (!json) throw new Error(`${name}: no JSON chunk`);
  return { json, bin };
}

const pad4 = (b, fill) => (b.length % 4 ? Buffer.concat([b, Buffer.alloc(4 - (b.length % 4), fill)]) : b);

export function writeGlb({ json, bin }) {
  const j = pad4(Buffer.from(JSON.stringify(json), 'utf8'), 0x20);
  const b = pad4(bin, 0);
  const head = Buffer.alloc(12);
  head.writeUInt32LE(MAGIC, 0); head.writeUInt32LE(2, 4);
  const chunk = (type, data) => { const h = Buffer.alloc(8); h.writeUInt32LE(data.length, 0); h.writeUInt32LE(type, 4); return Buffer.concat([h, data]); };
  const parts = [head, chunk(JSON_CHUNK, j)];
  if (b.length) parts.push(chunk(BIN_CHUNK, b));
  const out = Buffer.concat(parts);
  out.writeUInt32LE(out.length, 8);
  return out;
}

// Removes a node and its subtree, remapping every node index in scenes, children, skins and animation channels.
export function removeNodes(json, drop) {
  const gone = new Set();
  const visit = (i) => { if (gone.has(i)) return; gone.add(i); for (const c of json.nodes[i].children ?? []) visit(c); };
  for (const i of drop) visit(i);
  const map = new Map(); let n = 0;
  json.nodes.forEach((_, i) => { if (!gone.has(i)) map.set(i, n++); });
  const re = (i) => { if (!map.has(i)) throw new Error(`node ${json.nodes[i].name} is still referenced`); return map.get(i); };
  json.nodes = json.nodes.filter((_, i) => !gone.has(i));
  for (const nd of json.nodes) if (nd.children) { nd.children = nd.children.filter((c) => !gone.has(c)).map(re); if (!nd.children.length) delete nd.children; }
  for (const s of json.scenes ?? []) s.nodes = s.nodes.filter((c) => !gone.has(c)).map(re);
  for (const sk of json.skins ?? []) { sk.joints = sk.joints.map(re); if (sk.skeleton !== undefined) sk.skeleton = re(sk.skeleton); }
  for (const a of json.animations ?? []) for (const ch of a.channels) if (ch.target.node !== undefined) ch.target.node = re(ch.target.node);
}

// Drops everything nothing refers to any more (meshes, materials, textures, images, samplers, accessors, buffer views)
// and rewrites the binary chunk with the surviving buffer views in their original order, 4-byte aligned.
export function prune({ json, bin }) {
  const keepIdx = (arr, used) => { const map = new Map(); let n = 0; (arr ?? []).forEach((_, i) => { if (used.has(i)) map.set(i, n++); }); return map; };
  const meshUsed = new Set(json.nodes.filter((n) => n.mesh !== undefined).map((n) => n.mesh));
  const meshMap = keepIdx(json.meshes, meshUsed);
  json.meshes = (json.meshes ?? []).filter((_, i) => meshUsed.has(i));
  for (const n of json.nodes) if (n.mesh !== undefined) n.mesh = meshMap.get(n.mesh);
  const skinUsed = new Set(json.nodes.filter((n) => n.skin !== undefined).map((n) => n.skin));
  // Skins are kept even when no mesh uses them: the importer builds the skeleton from the skin's joints.
  for (const i of skinUsed) if (!json.skins?.[i]) throw new Error(`skin ${i} missing`);

  const matUsed = new Set();
  for (const m of json.meshes) for (const p of m.primitives) if (p.material !== undefined) matUsed.add(p.material);
  const matMap = keepIdx(json.materials, matUsed);
  json.materials = (json.materials ?? []).filter((_, i) => matUsed.has(i));
  for (const m of json.meshes) for (const p of m.primitives) if (p.material !== undefined) p.material = matMap.get(p.material);

  const texUsed = new Set();
  const walkTex = (o) => { if (!o || typeof o !== 'object') return; for (const [k, v] of Object.entries(o)) { if (/Texture$/.test(k) && v && typeof v.index === 'number') texUsed.add(v.index); else walkTex(v); } };
  json.materials.forEach(walkTex);
  const texMap = keepIdx(json.textures, texUsed);
  json.textures = (json.textures ?? []).filter((_, i) => texUsed.has(i));
  const remapTex = (o) => { if (!o || typeof o !== 'object') return; for (const [k, v] of Object.entries(o)) { if (/Texture$/.test(k) && v && typeof v.index === 'number') v.index = texMap.get(v.index); else remapTex(v); } };
  json.materials.forEach(remapTex);
  const imgUsed = new Set(json.textures.map((t) => t.source).filter((s) => s !== undefined));
  const smpUsed = new Set(json.textures.map((t) => t.sampler).filter((s) => s !== undefined));
  const imgMap = keepIdx(json.images, imgUsed), smpMap = keepIdx(json.samplers, smpUsed);
  json.images = (json.images ?? []).filter((_, i) => imgUsed.has(i));
  json.samplers = (json.samplers ?? []).filter((_, i) => smpUsed.has(i));
  for (const t of json.textures) { if (t.source !== undefined) t.source = imgMap.get(t.source); if (t.sampler !== undefined) t.sampler = smpMap.get(t.sampler); }

  const accUsed = new Set();
  for (const m of json.meshes) for (const p of m.primitives) {
    Object.values(p.attributes).forEach((a) => accUsed.add(a));
    if (p.indices !== undefined) accUsed.add(p.indices);
    for (const t of p.targets ?? []) Object.values(t).forEach((a) => accUsed.add(a));
  }
  for (const sk of json.skins ?? []) if (sk.inverseBindMatrices !== undefined) accUsed.add(sk.inverseBindMatrices);
  for (const a of json.animations ?? []) for (const s of a.samplers) { accUsed.add(s.input); accUsed.add(s.output); }
  const accMap = keepIdx(json.accessors, accUsed);
  json.accessors = (json.accessors ?? []).filter((_, i) => accUsed.has(i));
  for (const m of json.meshes) for (const p of m.primitives) {
    for (const k of Object.keys(p.attributes)) p.attributes[k] = accMap.get(p.attributes[k]);
    if (p.indices !== undefined) p.indices = accMap.get(p.indices);
    for (const t of p.targets ?? []) for (const k of Object.keys(t)) t[k] = accMap.get(t[k]);
  }
  for (const sk of json.skins ?? []) if (sk.inverseBindMatrices !== undefined) sk.inverseBindMatrices = accMap.get(sk.inverseBindMatrices);
  for (const a of json.animations ?? []) for (const s of a.samplers) { s.input = accMap.get(s.input); s.output = accMap.get(s.output); }

  const bvUsed = new Set([...json.accessors.map((a) => a.bufferView), ...json.images.map((i) => i.bufferView)].filter((v) => v !== undefined));
  const parts = []; let off = 0; const bvMap = new Map(); const views = [];
  (json.bufferViews ?? []).forEach((bv, i) => {
    if (!bvUsed.has(i)) return;
    if ((bv.buffer ?? 0) !== 0) throw new Error('only single-buffer glb files are supported');
    const data = bin.subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength);
    const padN = (4 - (off % 4)) % 4;
    if (padN) { parts.push(Buffer.alloc(padN)); off += padN; }
    bvMap.set(i, views.length);
    views.push({ ...bv, byteOffset: off });
    parts.push(data); off += data.length;
  });
  json.bufferViews = views;
  for (const a of json.accessors) if (a.bufferView !== undefined) a.bufferView = bvMap.get(a.bufferView);
  for (const im of json.images) if (im.bufferView !== undefined) im.bufferView = bvMap.get(im.bufferView);
  const newBin = Buffer.concat(parts);
  json.buffers = [{ byteLength: newBin.length }];
  for (const k of ['meshes', 'materials', 'textures', 'images', 'samplers']) if (json[k] && !json[k].length) delete json[k];
  return { json, bin: newBin };
}

// Width, height, format and whether the image carries an alpha channel, read from the PNG or JPEG header.
export function imageInfo(data) {
  if (data.readUInt32BE(0) === 0x89504e47) {
    const colorType = data[25];
    let alpha = colorType === 4 || colorType === 6;
    // A palette or grey/RGB image can carry alpha in a tRNS chunk.
    for (let o = 8; o < data.length;) { const len = data.readUInt32BE(o), t = data.toString('latin1', o + 4, o + 8); if (t === 'tRNS') alpha = true; if (t === 'IDAT') break; o += 12 + len; }
    return { format: 'png', width: data.readUInt32BE(16), height: data.readUInt32BE(20), alpha };
  }
  if (data[0] === 0xff && data[1] === 0xd8) {
    for (let o = 2; o < data.length;) {
      if (data[o] !== 0xff) throw new Error('corrupt JPEG');
      const m = data[o + 1], len = data.readUInt16BE(o + 2);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { format: 'jpeg', width: data.readUInt16BE(o + 7), height: data.readUInt16BE(o + 5), alpha: false };
      o += 2 + len;
    }
  }
  throw new Error('unknown image format');
}

// Per-mesh triangle counts, images and the node tree summary used by the budget check and the report.
export function measure({ json, bin }) {
  const tri = (p) => {
    const mode = p.mode ?? 4;
    if (mode !== 4) throw new Error(`primitive mode ${mode} (only triangle lists are supported)`);
    const acc = json.accessors[p.indices ?? p.attributes.POSITION];
    return acc.count / 3;
  };
  const meshes = (json.meshes ?? []).map((m) => ({ name: m.name, triangles: m.primitives.reduce((s, p) => s + tri(p), 0) }));
  const images = (json.images ?? []).map((im) => {
    const bv = json.bufferViews[im.bufferView];
    const data = bin.subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength);
    return { name: im.name, bytes: data.length, ...imageInfo(data) };
  });
  return { meshes, images, triangles: meshes.reduce((s, m) => s + m.triangles, 0) };
}

// Points a buffer view at new bytes (appended to the binary chunk; prune() drops the old ones).
export function setBufferView(g, index, data) {
  const pad = (4 - (g.bin.length % 4)) % 4;
  const offset = g.bin.length + pad;
  g.bin = Buffer.concat([g.bin, Buffer.alloc(pad), data]);
  g.json.bufferViews[index] = { ...g.json.bufferViews[index], byteOffset: offset, byteLength: data.length };
}

// Removes the given APPn segments (0xe0-0xef) from a JPEG; everything from the first scan on is kept as it is.
export function stripJpegSegments(data, markers) {
  if (data[0] !== 0xff || data[1] !== 0xd8) throw new Error('not a JPEG');
  const out = [data.subarray(0, 2)];
  for (let o = 2; ;) {
    if (data[o] !== 0xff) throw new Error('corrupt JPEG');
    const m = data[o + 1];
    if (m === 0xda) { out.push(data.subarray(o)); break; }
    const len = data.readUInt16BE(o + 2);
    if (!markers.includes(m)) out.push(data.subarray(o, o + 2 + len));
    o += 2 + len;
  }
  return Buffer.concat(out);
}
