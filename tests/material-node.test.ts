/** Весь путь на настоящих файлах: FFmpeg собирает искусственный MP4 (H.264 + AAC), адаптер декодирует, отчёт меряется по правде. */
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { analyzeForEdit } from '../src/core/analysis/material/index.js';
import { encodeWav } from '../src/core/analysis/wav.js';
import { createProject } from '../src/core/defaults.js';
import { Store } from '../src/core/store.js';
import { resolveFfmpeg } from '../src/node/export.js';
import { decodeGameClip } from '../src/node/material-analysis.js';
import { frameOf, H, impulseTrack, W } from './material-synth.js';

// моменты нарочно не на границах кадров: иначе ошибка выходит нулевой и ничего не доказывает
const SECONDS = 5, ACCENTS = [1.2345, 2.7777], CUT = 4.1111;
let dir = '';
beforeAll(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'inner-material-')); await fs.mkdir(path.join(dir, 'media')); });
afterAll(async () => { await fs.rm(dir, { recursive: true, force: true }); });

async function makeVideo(name: string, fps: number) {
  const wav = path.join(dir, `${name}.wav`), raw = path.join(dir, `${name}.gray`), out = path.join(dir, 'media', `${name}.mp4`);
  await fs.writeFile(wav, encodeWav([impulseTrack(ACCENTS, { duration: SECONDS })], 48000));
  await fs.writeFile(raw, Buffer.concat(Array.from({ length: SECONDS * fps }, (_, k) => Buffer.from(frameOf(k, fps, { flashes: ACCENTS, cuts: [CUT] })))));
  const r = spawnSync(resolveFfmpeg(), ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${W}x${H}`, '-r', String(fps), '-i', raw, '-i', wav,
    '-vf', 'scale=256:144:flags=neighbor', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', '-c:a', 'aac', '-b:a', '192k', out]);
  if (r.status !== 0) throw new Error(String(r.stderr));
}

describe('искусственный клип на диске', () => {
  it.each([30, 60, 300])('%i fps: акценты и склейка найдены, ошибка не больше кадра', async (fps) => {
    const name = `v${fps}`;
    await makeVideo(name, fps);
    const s = new Store(createProject({ duration: 10, fps: 60 }));
    const r0 = s.dispatch({ author: 'user', commands: [
      { type: 'add_media', media: { id: 'm1', name, file: `media/${name}.mp4`, kind: 'video', w: 256, h: 144, dur: SECONDS, fps, alpha: false, audio: true } },
      { type: 'add_shot', id: 'a', name: 'a', start: { s: 1 }, end: { s: 6 }, camera: false },
      { type: 'add_layer', shot: 'a', layer: { id: 'v', type: 'media', name: 'v', source: 'media:m1' } },
    ] as never });
    expect(r0.ok).toBe(true);
    const input = await decodeGameClip(s.doc, dir, 'm1');
    expect(input.errors).toEqual([]);
    expect(input.video!.frames).toBe(SECONDS * fps);
    const report = analyzeForEdit(s.doc, { game: [input] });
    expect(report.refusals).toEqual([]);
    const accents = report.candidates.filter((c) => c.kind === 'probable-game-accent');
    const cuts = report.candidates.filter((c) => c.kind === 'scene-change');
    expect(accents.map((c) => c.source)).toEqual(['audio+video', 'audio+video']);
    expect(cuts).toHaveLength(1);
    const errors = accents.map((c, i) => Math.abs(c.sourceTime - ACCENTS[i]!));
    const silent = analyzeForEdit(s.doc, { game: [{ mediaId: 'm1', video: input.video! }] }).candidates.filter((c) => c.kind === 'probable-game-accent');
    const videoErrors = silent.map((c, i) => Math.abs(c.sourceTime - ACCENTS[i]!));
    const ms = (xs: number[]) => xs.map((e) => (e * 1000).toFixed(1)).join(', ');
    console.log(`${fps} fps: ошибка звук+картинка ${ms(errors)} мс; только картинка ${ms(videoErrors)} мс; склейка ${ms([Math.abs(cuts[0]!.sourceTime - CUT)])} мс`);
    for (const e of errors) expect(e).toBeLessThanOrEqual(0.003);
    expect(silent.map((c) => c.source)).toEqual(['video-motion', 'video-motion']);
    for (const e of videoErrors) expect(e).toBeLessThanOrEqual(1 / fps);
    expect(Math.abs(cuts[0]!.sourceTime - CUT)).toBeLessThanOrEqual(1 / fps + 1e-3);
    expect(accents.map((c) => c.placements[0]!.parentTimelineTime)).toEqual(accents.map((c) => expect.closeTo(c.sourceTime + 1, 3)));
  });

  it('не тот id и битый файл — ошибка текстом, не исключение', async () => {
    const s = new Store(createProject({ duration: 10 }));
    s.dispatch({ author: 'user', commands: [{ type: 'add_media', media: { id: 'm1', name: 'x', file: 'media/none.mp4', kind: 'video', w: 16, h: 16, dur: 1, fps: 30, alpha: false, audio: true } }] as never });
    expect((await decodeGameClip(s.doc, dir, 'zz')).errors).toHaveLength(1);
    const broken = await decodeGameClip(s.doc, dir, 'm1');
    expect(broken.errors.length).toBeGreaterThan(0);
    expect(analyzeForEdit(s.doc, { game: [broken] }).status).toBe('refused');
  });
});
