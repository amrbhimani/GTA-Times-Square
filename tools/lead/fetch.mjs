// Stage 1 (fetch) of the lead pipeline: downloads every input in lock.json into cache/inputs/<group>/<file>, checks
// its size and SHA-256, and unpacks the zips into cache/unpacked/<group>/. Inputs marked "manual" cannot be downloaded
// by a script (itch.io needs a browser session); the stage names the page and the path to save them to.
//   pnpm lead:fetch
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const CACHE = path.join(HERE, 'cache');
const lock = JSON.parse(fs.readFileSync(path.join(HERE, 'lock.json'), 'utf8'));
const rel = (p) => path.relative(ROOT, p);

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
export const inputPath = (e) => path.join(CACHE, 'inputs', e.group, e.file);
export const unpackedPath = (e) => path.join(CACHE, 'unpacked', e.group);

function check(e, file) {
  const size = fs.statSync(file).size;
  if (size !== e.size) return `size ${size}, lock says ${e.size}`;
  const h = sha256(file);
  if (h !== e.sha256) return `sha256 ${h}, lock says ${e.sha256}`;
  return null;
}

async function download(e, file) {
  // Generic client name: the asset hosts reject some browser-like agents, and nothing about this project is sent.
  const res = await fetch(e.url, { headers: { 'User-Agent': 'asset-fetch/1.0' }, redirect: 'follow' });
  if (!res.ok) throw new Error(`${e.group}/${e.file}: HTTP ${res.status} from ${e.url}`);
  const part = file + '.part';
  fs.writeFileSync(part, Buffer.from(await res.arrayBuffer()));
  const bad = check(e, part);
  if (bad) { fs.rmSync(part); throw new Error(`${e.group}/${e.file}: downloaded file has ${bad}. The source changed; review it before updating lock.json.`); }
  fs.renameSync(part, file);
}

function unpack(e, file) {
  const dir = unpackedPath(e), stamp = path.join(dir, '.sha256');
  if (fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === e.sha256) return false;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  // Info-ZIP refuses entries that would land outside the target directory.
  execFileSync('unzip', ['-q', '-o', file, '-d', dir], { stdio: ['ignore', 'ignore', 'inherit'] });
  fs.writeFileSync(stamp, e.sha256);
  return true;
}

async function main() {
  const errors = [];
  for (const e of lock.inputs) {
    const file = inputPath(e);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (fs.existsSync(file)) {
      const bad = check(e, file);
      if (bad) { errors.push(`${rel(file)} has ${bad}. Delete it and run pnpm lead:fetch again${e.manual ? ' after downloading it by hand' : ''}.`); continue; }
    } else if (e.manual) {
      errors.push(`${rel(file)} is missing. ${e.manual} (page: ${e.url}). Expected ${e.size} bytes, sha256 ${e.sha256}.`);
      continue;
    } else {
      process.stdout.write(`[lead:fetch] downloading ${e.group}/${e.file} ... `);
      try { await download(e, file); console.log('ok'); } catch (err) { console.log('failed'); errors.push(err.message); continue; }
    }
    if (e.unpack && unpack(e, file)) console.log(`[lead:fetch] unpacked ${e.group} -> ${rel(unpackedPath(e))}`);
  }
  if (errors.length) { console.error(`[lead:fetch] ${errors.length} input(s) not ready:\n- ${errors.join('\n- ')}`); process.exit(1); }
  console.log(`[lead:fetch] all ${lock.inputs.length} inputs match lock.json`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
