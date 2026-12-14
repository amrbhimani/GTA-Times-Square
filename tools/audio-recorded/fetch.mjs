// fetch stage for recorded sounds (sources.json): writes raw/<id>.mp3, skipping files already there (delete one to regenerate it).
//  - tts / sfx: ElevenLabs text-to-speech (eleven_v3) and sound generation; needs ELEVENLABS_API_KEY
//  - freesound: the sound's high-quality preview (128 kbps mp3, served without a login); every entry must be CC0
import { readFile, writeFile, access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const src = JSON.parse(await readFile(path.join(DIR, 'sources.json'), 'utf8'));
const KEY = process.env.ELEVENLABS_API_KEY;
const exists = (p) => access(p).then(() => true, () => false);

async function get(url, init) {
  const r = await fetch(url, init);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status} ${(await r.text()).slice(0, 300)}`);
  return Buffer.from(await r.arrayBuffer());
}
async function freesoundPreview(id) {
  const page = (await get(`https://freesound.org/s/${id}/`, { headers: { 'User-Agent': 'Mozilla/5.0' } })).toString();
  const m = page.match(new RegExp(`https://cdn\\.freesound\\.org/previews/\\d+/${id}_\\d+-hq\\.mp3`));
  if (!m) throw new Error(`freesound ${id}: no hq preview link on the sound page`);
  if (!/Creative Commons 0|publicdomain\/zero/.test(page)) throw new Error(`freesound ${id}: the page does not say CC0; only CC0 sounds are allowed here`);
  return get(m[0], { headers: { 'User-Agent': 'Mozilla/5.0' } });
}
function eleven(endpoint, body) {
  if (!KEY) throw new Error('ELEVENLABS_API_KEY is not set');
  return get(`https://api.elevenlabs.io${endpoint}`, { method: 'POST', headers: { 'xi-api-key': KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

let made = 0;
const groups = [...Object.entries(src.sounds), ...Object.entries(src.engines || {}).map(([fam, list]) => [`engine ${fam}`, list])];
for (const [name, list] of groups) {
  for (const s of list) {
    const out = path.join(DIR, 'raw', `${s.id}.mp3`);
    if (await exists(out)) continue;
    let buf;
    if (s.kind === 'freesound') buf = await freesoundPreview(s.sound);
    else if (s.kind === 'tts') {
      const voice = src.elevenlabs.voices[s.voice];
      if (!voice) throw new Error(`${s.id}: voice "${s.voice}" is not in elevenlabs.voices`);
      buf = await eleven(`/v1/text-to-speech/${voice}?output_format=mp3_44100_192`, { text: s.text, model_id: 'eleven_v3', voice_settings: { stability: 0.3 } });
    } else if (s.kind === 'sfx') buf = await eleven('/v1/sound-generation?output_format=mp3_44100_192', { text: s.text, duration_seconds: s.seconds, prompt_influence: 0.6 });
    else throw new Error(`${s.id}: unknown kind "${s.kind}"`);
    await writeFile(out, buf); made++;
    console.log(`[fetch] ${name}/${s.id} (${s.kind}) ${buf.length} bytes`);
  }
}
console.log(`[fetch] ${made} new raw files`);
