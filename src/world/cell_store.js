// Session-local, lossless backing for procedural geometry. Only unique static buffers
// are paged out. Textures, shared model geometry, transforms and simulation stay live.
// A lock protects each tab's directory. A later launch removes abandoned sessions.
async function openStore() {
  const { storage, locks } = globalThis.navigator ?? {};
  if (!storage?.getDirectory || !locks) return null;
  const parent = await (await storage.getDirectory()).getDirectoryHandle('midtown-mesh-cache-v1', { create:true });
  const key = name => 'midtown-mesh-cache-' + name;
  for await (const name of parent.keys()) {
    if (!/^session-[0-9a-f-]{36}$/.test(name)) continue;
    await locks.request(key(name), { ifAvailable:true }, async lock => {
      if (lock) await parent.removeEntry(name, { recursive:true }).catch(() => {});
    });
  }
  const name = 'session-' + crypto.randomUUID();
  return new Promise((resolve, reject) => {
    locks.request(key(name), async () => {
      const dir = await parent.getDirectoryHandle(name, { create:true });
      resolve(dir);
      await new Promise(done => {
        const leave = e => {
          if (e.persisted) return;
          removeEventListener('pagehide', leave);
          done();
        };
        addEventListener('pagehide', leave);
      });
      await parent.removeEntry(name, { recursive:true });
    }).catch(reject);
  });
}

// Align each view to its native element size. The attribute objects and bounds
// remain intact while evicted, but do not retain their old ArrayBuffers.
export function describeBuffers(geometries) {
  const views = [];
  let bytes = 0;
  for (const geometry of geometries) {
    const attrs = Object.values(geometry.attributes);
    if (geometry.index) attrs.push(geometry.index);
    for (const attr of attrs) {
      const type = attr.array.constructor;
      const offset = Math.ceil(bytes/type.BYTES_PER_ELEMENT)*type.BYTES_PER_ELEMENT;
      views.push({ attr, type, offset, length:attr.array.length });
      bytes = offset + attr.array.byteLength;
    }
  }
  return { views, bytes };
}

export async function saveBuffers(file, layout) {
  const out = await file.createWritable();
  try {
    // Coalesce many small attributes without copying an entire district in one frame.
    const block = new Uint8Array(Math.min(layout.bytes, 1024*1024));
    let used = 0, written = 0;
    for (const {attr,offset} of layout.views) {
      const a = attr.array;
      const src = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
      let cursor = written + used - offset;
      while (cursor < src.length) {
        const n = Math.min(src.length-cursor, block.length-used);
        const pad = Math.min(n, Math.max(0, -cursor));
        if (pad) block.fill(0, used, used+pad);
        if (n>pad) block.set(src.subarray(cursor+pad,cursor+n),used+pad);
        used += n;
        cursor += n;
        if (used === block.length) {
          await out.write(block);
          written += used;
          used = 0;
        }
      }
    }
    if (used) await out.write(block.subarray(0,used));
    await out.close();
    if ((await file.getFile()).size !== layout.bytes) throw Error('Short cell write');
  } catch (err) {
    await out.abort().catch(()=>{});
    throw err;
  }
}

export async function readBuffers(file, layout) {
  const buffer = await (await file.getFile()).arrayBuffer();
  if (buffer.byteLength !== layout.bytes) throw Error('Short cell read');
  for (const {attr,type,offset,length} of layout.views) {
    attr.array = new type(buffer,offset,length);
    attr.needsUpdate = true;
  }
}

export function makeCellStore() {
  let directory, disabled = false, writing = false, reading = 0;
  const stats = { writes:0, reads:0, failures:0, bytesReleased:0 };
  function release(cell) {
    if (!cell.file || cell.cold || cell.active || cell.reading) return;
    for (const {attr} of cell.layout.views) attr.array = null;
    cell.cold = true;
    stats.bytesReleased += cell.layout.bytes;
  }
  async function save(cell) {
    if (disabled || writing || cell.file || !cell.layout.bytes) return;
    writing = true;
    try {
      directory ??= await openStore();
      if (!directory) { disabled = true; return; }
      const file = await directory.getFileHandle(cell.i+'.bin', {create:true});
      await saveBuffers(file, cell.layout);
      cell.file = file;
      stats.writes++;
      release(cell);
    } catch (err) {
      disabled = true;
      stats.failures++;
      console.warn('[stream] Disk cache unavailable, keeping CPU buffers',err);
    } finally { writing = false; }
  }
  async function load(cell) {
    if (!cell.cold || cell.reading || reading>=2 || performance.now() < (cell.retryAt ?? 0)) return;
    reading++;
    cell.reading = true;
    try {
      await readBuffers(cell.file,cell.layout);
      cell.cold = false;
      stats.reads++;
      stats.bytesReleased -= cell.layout.bytes;
    } catch (err) {
      stats.failures++;
      cell.retryAt = performance.now()+2000;
      console.warn('[stream] Keeping distant facade while retrying',cell.id,err);
    } finally {
      reading--;
      cell.reading = false;
      release(cell);
    }
  }
  return { save, load, release, stats };
}
