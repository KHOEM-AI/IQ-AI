// KHOEM-AI: make a story video from a folder. No JSON to write.
//   01.jpg + 01.wav (your recorded voice) + 01.txt (optional caption)   -> scene 1
//   02.png + 02.mp3 ...                                                 -> scene 2
// usage: node scripts/story-from-folder.mjs DIR [--out FILE] [--width 720] [--height 1280]
// A scene needs an image or a .txt. Voice must be wav, ogg or mp3 (convert m4a: ffmpeg -i a.m4a a.wav).
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, extname, basename, join } from 'node:path';
import { homedir } from 'node:os';

try { process.loadEnvFile(new URL('../.env', import.meta.url)); } catch { /* token may come from the environment */ }
const API = (process.env.IQAI_BASE_URL || 'http://127.0.0.1:8799').replace(/\/+$/, '') + '/api/v1';
const TOKEN = process.env.IQAI_TOKEN || '';
const MAX_SCENES = 30;
const IMG = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' };
const AUD = { '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg' };
const die = (m) => { console.error('STOP: ' + m); process.exit(1); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pick = (j) => (j && j.data !== undefined ? j.data : j);
const expand = (p) => (p.startsWith('~/') ? homedir() + p.slice(1) : p);

const args = process.argv.slice(2);
const val = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const dir = args[0] && !args[0].startsWith('--') ? expand(args[0]) : die('usage: node scripts/story-from-folder.mjs DIR [--out FILE]');
if (!TOKEN) die('IQAI_TOKEN is missing (set it in .env)');

// group files by name without extension: 01.jpg, 01.wav, 01.txt -> one scene
const groups = new Map();
let names;
try { names = readdirSync(dir); } catch (e) { die('cannot read folder: ' + e.message); }
for (const f of names.sort()) {
  const ext = extname(f).toLowerCase();
  const key = basename(f, extname(f));
  const g = groups.get(key) || {};
  if (IMG[ext]) g.image = join(dir, f);
  else if (AUD[ext]) g.voice = join(dir, f);
  else if (ext === '.txt') g.text = readFileSync(join(dir, f), 'utf8').trim();
  else if (ext === '.m4a' || ext === '.aac') die(`${f}: m4a/aac is not accepted. Convert: ffmpeg -i ${f} ${key}.wav`);
  else continue;
  groups.set(key, g);
}
const keys = [...groups.keys()].sort();
if (!keys.length) die('no scenes found (need NN.jpg / NN.wav / NN.txt)');
if (keys.length > MAX_SCENES) die(`${keys.length} scenes (max ${MAX_SCENES}); split into two folders`);
keys.forEach((k) => { const g = groups.get(k); if (!g.image && !g.text) die(`scene ${k}: needs an image or a .txt`); });

async function call(method, path, { body, headers } = {}) {
  const res = await fetch(API + path, { method, body, headers: { authorization: 'Bearer ' + TOKEN, ...headers } });
  const isJson = (res.headers.get('content-type') || '').includes('json');
  const data = isJson ? await res.json() : Buffer.from(await res.arrayBuffer());
  if (!res.ok) die(`${method} ${path} -> ${res.status} ${isJson ? JSON.stringify(data.error ?? data) : '(binary)'}`);
  return data;
}
async function upload(f, mimes) {
  const r = pick(await call('POST', '/media', { body: readFileSync(f), headers: { 'content-type': mimes[extname(f).toLowerCase()], 'x-filename': encodeURIComponent(basename(f)) } }));
  if (!r || !r.id) die('upload returned no id: ' + f);
  return r.id;
}

const scenes = [];
for (const k of keys) {
  const g = groups.get(k);
  const sc = {};
  if (g.image) sc.imageId = await upload(g.image, IMG);
  if (g.voice) sc.voiceId = await upload(g.voice, AUD);
  if (g.text) sc.text = g.text;
  scenes.push(sc);
  console.log('scene ' + k + ': ' + [g.image && 'image', g.voice && 'voice', g.text && 'text'].filter(Boolean).join(' + '));
}
const params = { scenes };
if (val('--width')) params.width = Number(val('--width'));
if (val('--height')) params.height = Number(val('--height'));
const j = pick(await call('POST', '/jobs', { body: JSON.stringify({ type: 'video.story', params }), headers: { 'content-type': 'application/json' } }));
if (!j || !j.id) die('job was not created');
let last = -1;
for (;;) {
  await sleep(3000);
  const s = pick(await call('GET', '/jobs/' + j.id));
  const pct = Math.round((s.progress || 0) * 100);
  if (pct !== last) { console.log(`  ${s.status} ${pct}%`); last = pct; }
  if (s.status === 'done') {
    const stamp = new Date().toISOString().slice(0, 16).replace(/\D/g, '');
    const dest = expand(val('--out') || `~/story-out/story-${stamp}.mp4`);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, await call('GET', `/media/${s.result.mediaId}/content`));
    console.log('DONE ' + dest);
    break;
  }
  if (s.status === 'failed' || s.status === 'cancelled') die(`${s.status}: ${s.error ? s.error.message : ''}`);
}
