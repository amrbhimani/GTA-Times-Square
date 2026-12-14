// build stage for recorded one-shots: raw/<id>.mp3 -> public/assets/audio/recorded/oneshots/<id>.wav (mono, 44.1 kHz, 16-bit)
// + public/assets/audio/recorded/index.json, read by src/audio/recorded.js (the browser game and the Godot export).
// Each file is cut to its `trim` window, has leading / trailing silence under -50 dBFS removed, a 4 ms fade-in and a 40 ms
// fade-out (so a cut never clicks), and is peak-normalised to -1 dBFS; the export scales it to the sound's own `peak`.
// Needs ffmpeg on the path. Deterministic: the same raw files give the same bytes.
import { readFile, writeFile, mkdir, access } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(DIR, '..', '..', 'public', 'assets', 'audio', 'recorded');
const SR = 44100, SILENCE_DB = -50, FADE_IN = 0.004, FADE_OUT = 0.04, PEAK_DB = -1;
const src = JSON.parse(await readFile(path.join(DIR, 'sources.json'), 'utf8'));
await mkdir(path.join(OUT, 'oneshots'), { recursive: true });

const ff = (args) => execFileSync('ffmpeg', ['-v', 'error', '-nostdin', ...args], { maxBuffer: 1 << 28 });
const index = { version: 1, sampleRate: SR, sounds: {} };
for (const [name, list] of Object.entries(src.sounds)) {
  index.sounds[name] = [];
  for (const s of list) {
    const raw = path.join(DIR, 'raw', `${s.id}.mp3`);
    await access(raw).catch(() => { throw new Error(`${s.id}: raw/${s.id}.mp3 is missing; run node tools/audio-recorded/fetch.mjs`); });
    const [t0, t1] = s.trim || [0, null];
    const trim = `atrim=start=${t0}${t1 != null ? `:end=${t1}` : ''},asetpts=PTS-STARTPTS`;
    const strip = `silenceremove=start_periods=1:start_threshold=${SILENCE_DB}dB,areverse,silenceremove=start_periods=1:start_threshold=${SILENCE_DB}dB,areverse`;
    // pass 1: the trimmed, stripped float samples (to measure the length and peak)
    const pcm = ff(['-i', raw, '-ac', '1', '-ar', String(SR), '-af', `${trim},${strip}`, '-f', 'f32le', '-']);
    const x = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.length / 4);
    if (x.length < SR * 0.05) throw new Error(`${s.id}: under 50 ms left after trim [${t0}, ${t1}] and silence removal; check the trim`);
    let peak = 0; for (const v of x) peak = Math.max(peak, Math.abs(v));
    const secs = x.length / SR, gain = Math.pow(10, PEAK_DB / 20) / peak;
    const out = path.join(OUT, 'oneshots', `${s.id}.wav`);
    ff(['-y', '-i', raw, '-ac', '1', '-ar', String(SR), '-af',
      `${trim},${strip},afade=t=in:d=${FADE_IN},afade=t=out:st=${(secs - FADE_OUT).toFixed(4)}:d=${FADE_OUT},volume=${gain.toFixed(6)}`,
      '-c:a', 'pcm_s16le', '-map_metadata', '-1', '-fflags', '+bitexact', '-flags:a', '+bitexact', out]);
    const { id, kind, ...prov } = s;
    index.sounds[name].push({ file: `oneshots/${s.id}.wav`, id, kind, seconds: +secs.toFixed(4), ...prov });
    console.log(`[build] ${name}/${s.id} ${secs.toFixed(2)} s`);
  }
}
await writeFile(path.join(OUT, 'index.json'), JSON.stringify(index, null, 1) + '\n');
console.log(`[build] ${Object.values(index.sounds).flat().length} files`);
