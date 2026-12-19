import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createStorage } from '../src/media/storage.mjs';
import { createRegistry } from '../src/media/registry.mjs';
import { createHandlers } from '../src/jobs/handlers.mjs';
import { ffmpegAvailable } from '../src/audio/ffmpeg.mjs';

// Recorded voice per scene (voiceId): no speech engine is used at all (the tts below fails if called).
const noTts = { async synthesizeDialogue() { throw new Error('tts must not be called'); } };
let dir, registry, has, imageId, voiceId, m4aId;
const run = (params) => createHandlers({ registry, tts: noTts })['video.story']({ params, signal: new AbortController().signal, setProgress() {} });
const rejects = (p) => p.then(() => assert.fail('should have failed'), (e) => e);
const dur = (f) => Number(String(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', f]).stdout).trim());

before(async () => {
  has = await ffmpegAvailable();
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'iqai-recvoice-'));
  registry = createRegistry(createStorage(dir));
  if (!has) return;
  const sh = (a) => assert.equal(spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...a]).status, 0);
  sh(['-f', 'lavfi', '-i', 'testsrc=s=200x300', '-frames:v', '1', path.join(dir, 'a.png')]);
  sh(['-f', 'lavfi', '-i', 'sine=f=300:d=6', path.join(dir, 'v.wav')]);
  sh(['-f', 'lavfi', '-i', 'sine=f=300:d=2', '-c:a', 'aac', path.join(dir, 'v.m4a')]);
  imageId = (await registry.create({ buf: await fs.readFile(path.join(dir, 'a.png')), mime: 'image/png', filename: 'a.png' })).data.id;
  voiceId = (await registry.create({ buf: await fs.readFile(path.join(dir, 'v.wav')), mime: 'audio/wav', filename: 'v.wav' })).data.id;
  const m = await registry.create({ buf: await fs.readFile(path.join(dir, 'v.m4a')), mime: 'audio/mp4', filename: 'v.m4a' });
  m4aId = m.ok ? m.data.id : null;
});
after(async () => { await fs.rm(dir, { recursive: true, force: true }); });

test('a recorded wav voice is used and the scene grows to fit it', async (t) => {
  if (!has) return t.skip('ffmpeg missing');
  const r = await run({ scenes: [{ imageId, seconds: 2, voiceId }, { imageId, seconds: 2 }] });
  const f = path.join(dir, 'o.mp4');
  await fs.writeFile(f, await registry.content(r.mediaId));
  assert.equal(r.applied.narrated, 1);
  assert.ok(dur(f) >= 6 + 0.3 + 0.8 + 2 - 0.6, `duration ${dur(f)}`);
});

test('a recorded m4a voice works too (if the registry accepts the type)', async (t) => {
  if (!has || !m4aId) return t.skip('m4a not accepted or ffmpeg missing');
  const r = await run({ scenes: [{ imageId, seconds: 2, voiceId: m4aId }] });
  assert.equal(r.applied.narrated, 1);
});

test('say and voiceId together are refused; unknown or non-audio ids are refused', async (t) => {
  if (!has) return t.skip('ffmpeg missing');
  assert.match((await rejects(run({ scenes: [{ imageId, say: 'x', voiceId }] }))).jobMessage, /either say or voiceId/);
  assert.equal((await rejects(run({ scenes: [{ imageId, voiceId: '00000000-0000-4000-8000-000000000000' }] }))).jobCode, 'not_found');
  assert.equal((await rejects(run({ scenes: [{ imageId, voiceId: imageId }] }))).jobCode, 'unsupported_type');
});
