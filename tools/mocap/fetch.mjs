#!/usr/bin/env node
// Fetch stage of the mocap pipeline (tools/mocap/README.md): downloads the CMU ASF/AMC files and the 100STYLE BVH files
// listed in sources.json into tools/mocap/cache/ (git-ignored) and checks each against the SHA-256 pinned in lock.json.
//
//   pnpm mocap:fetch              download what the cache lacks; a file whose hash differs from the lock is an error
//   pnpm mocap:fetch -- --update  also pin files the lock does not list yet (new trials in sources.json)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseArgs } from 'node:util';
import { P, readJSON, stableJSON, trialFiles } from './lib/paths.mjs';

const { values: opt } = parseArgs({ options: { update: { type: 'boolean', default: false } } });
const sources = readJSON(P.sources);
const lock = fs.existsSync(P.lock) ? readJSON(P.lock) : { version: 1, files: {} };
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

const S100 = sources.style100;
const urlOf = (rel) => (rel.endsWith('.bvh') ? S100.base + S100.trials[path.basename(rel, '.bvh')].id : sources.base + rel);

const wanted = [...new Set([...Object.keys(sources.trials), ...Object.keys(S100.trials)].flatMap(trialFiles))].sort();
let fetched = 0, cached = 0, added = 0;
for (const rel of wanted) {
  const file = path.join(P.cache, rel), pin = lock.files[rel];
  if (!pin && !opt.update) throw new Error(`${rel} is in sources.json but not pinned in lock.json; run pnpm mocap:fetch -- --update to pin it`);
  let buf = fs.existsSync(file) ? fs.readFileSync(file) : null;
  if (!buf) {
    const url = urlOf(rel), res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    buf = Buffer.from(await res.arrayBuffer());
    if (rel.endsWith('.bvh') && !buf.toString('latin1', 0, 9).startsWith('HIERARCHY')) throw new Error(`${url} did not return a BVH file (Google Drive answers with a web page when it will not serve one)`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, buf);
    fetched++;
  } else cached++;
  const h = sha(buf);
  if (pin && pin.sha256 !== h) throw new Error(`${rel}: SHA-256 ${h} does not match lock.json (${pin.sha256}); delete the cached file to refetch, or re-pin with --update only if its publisher changed it on purpose`);
  if (!pin) { lock.files[rel] = { sha256: h, bytes: buf.length }; added++; }
}
if (added) {
  lock.files = Object.fromEntries(Object.entries(lock.files).sort(([a], [b]) => (a < b ? -1 : 1)));
  fs.writeFileSync(P.lock, stableJSON(lock));
}
console.log(`mocap fetch: ${wanted.length} files (${fetched} downloaded, ${cached} cached, ${added} newly pinned)`);
