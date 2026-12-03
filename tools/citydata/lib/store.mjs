// Raw data cache and lockfile.
//
// Cache (git-ignored): citydata/raw/<source>/<key>.json.gz, one file per source and tile (or join batch). Each
// file holds the records exactly as the API returned them, plus the request and a SHA-256 of the records.
//
// Lockfile (committed): tools/citydata/lock.json pins, for every cache entry, the request and the content hash.
// The public datasets change daily and Socrata keeps no history, so the lock cannot bring back old data. What it
// does is make every change explicit: a fetch whose request or content differs from the lock stops with an error
// unless it runs with --update, and the lock diff in review shows exactly which tiles changed.
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';

export const LOCK_SCHEMA = 1;
export const RAW_SCHEMA = 1;

export const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/** Stable JSON: object keys sorted at every level. Used for hashing and for files that live in git. */
export function stableStringify(value, indent) {
  const sort = (v) => (Array.isArray(v) ? v.map(sort) : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])])) : v);
  return JSON.stringify(sort(value), null, indent);
}

export function writeFileAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

export class Store {
  /** @param {{ rawDir: string, lockFile: string }} paths */
  constructor({ rawDir, lockFile }) {
    this.rawDir = rawDir;
    this.lockFile = lockFile;
    this.lock = fs.existsSync(lockFile) ? JSON.parse(fs.readFileSync(lockFile, 'utf8')) : { schemaVersion: LOCK_SCHEMA, datasets: {}, entries: {} };
    if (this.lock.schemaVersion !== LOCK_SCHEMA) throw new Error(`${lockFile}: schemaVersion ${this.lock.schemaVersion}, this tool reads ${LOCK_SCHEMA}`);
  }

  rawPath(sourceId, key) { return path.join(this.rawDir, sourceId, `${key}.json.gz`); }

  readRaw(sourceId, key) {
    const file = this.rawPath(sourceId, key);
    if (!fs.existsSync(file)) return null;
    const entry = JSON.parse(gunzipSync(fs.readFileSync(file)).toString('utf8'));
    if (entry.schemaVersion !== RAW_SCHEMA) return null;              // an old cache format is simply refetched
    if (sha256(JSON.stringify(entry.records)) !== entry.sha256) throw new Error(`${file} is corrupt (hash mismatch): delete it and fetch again`);
    return entry;
  }

  writeRaw(sourceId, key, entry) {
    writeFileAtomic(this.rawPath(sourceId, key), gzipSync(JSON.stringify({ schemaVersion: RAW_SCHEMA, ...entry })));
  }

  lockEntry(sourceId, key) { return this.lock.entries[`${sourceId}/${key}`]; }
  setLockEntry(sourceId, key, value) { this.lock.entries[`${sourceId}/${key}`] = value; }
  setDataset(sourceId, value) { this.lock.datasets[sourceId] = value; }

  saveLock() { writeFileAtomic(this.lockFile, `${stableStringify(this.lock, 2)}\n`); }
}

/** The identity of a request: what is asked of which dataset. A change to sources.json changes it. */
export function requestHash(source, where) {
  return sha256(stableStringify({ domain: source.domain, dataset: source.dataset, format: source.format, select: source.select, where, id: source.id })).slice(0, 16);
}
