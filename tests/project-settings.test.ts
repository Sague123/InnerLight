/** Этап 16: настройки проекта (кадр, частота, длина, формат экспорта, ссылка/копия) и экспорт ProRes 422 HQ. */
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { encodeWav } from '../src/core/analysis/wav.js';
import { Project } from '../src/core/schema.js';
import { DEFAULT_SETUP, FRAME_PRESETS, presetOf, sanitizeSetup } from '../src/app/shared/project-setup.js';
import { exportExt, ffmpegArgs, FrameSink, resolveFfmpeg } from '../src/node/export.js';

const dirs: string[] = [];
afterAll(async () => { for (const d of dirs) await fs.rm(d, { recursive: true, force: true }); });

describe('настройки нового проекта', () => {
  it('пресеты кадра узнаются по размеру; свой размер — custom', () => {
    expect(presetOf(1080, 1920)).toBe('9:16');
    expect(presetOf(1080, 1350)).toBe('4:5');
    expect(presetOf(1000, 1000)).toBe('custom');
    expect(new Set(FRAME_PRESETS.map((p) => p.id)).size).toBe(FRAME_PRESETS.length);
  });

  it('введённое приводится к допустимому: чётный размер, пределы, известные значения', () => {
    expect(sanitizeSetup({})).toEqual(DEFAULT_SETUP);
    expect(sanitizeSetup({ w: 1081, h: 3, fps: 0, duration: -5, media: 'x' as never, exportFormat: 'avi' as never }))
      .toEqual({ w: 1082, h: 16, fps: 1, duration: 0.1, media: 'link', exportFormat: 'mp4' });
    expect(sanitizeSetup({ w: 99999, fps: 23.976, duration: 1e9, media: 'copy', exportFormat: 'prores' }))
      .toMatchObject({ w: 8192, fps: 23.976, duration: 3600, media: 'copy', exportFormat: 'prores' });
  });

  it('проект создаётся с выбранными настройками и проходит схему', () => {
    const doc = createProject(sanitizeSetup({ w: 1080, h: 1920, fps: 25, duration: 95, media: 'copy', exportFormat: 'prores' }));
    expect(doc.comp).toMatchObject({ w: 1080, h: 1920, fps: 25, duration: 95 });
    expect(doc.settings).toEqual({ media: 'copy', exportFormat: 'prores' });
    expect(Project.safeParse(doc).success).toBe(true);
  });
});

describe('экспорт ProRes 422 HQ', () => {
  it('аргументы FFmpeg: prores_ks профиль 3 (HQ), 10 бит 4:2:2, звук PCM в MOV', () => {
    const a = ffmpegArgs({ format: 'prores', out: 'x.mov', width: 16, height: 16, fps: 24, frames: 24, audio: [{ path: 'a.wav', offset: 0, gain: 1 }] }).join(' ');
    expect(a).toContain('-c:v prores_ks -profile:v 3');
    expect(a).toContain('yuv422p10le');
    expect(a).toContain('-c:a pcm_s16le');
    expect(a).toContain('-f mov');
    expect(exportExt('prores')).toBe('.mov');
    expect(exportExt('mp4')).toBe('.mp4');
  });

  it('настоящий FFmpeg пишет .mov, который читается как ProRes HQ со звуком', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight prores '));
    dirs.push(dir);
    const wav = path.join(dir, 'tone.wav');
    const sr = 48000, x = new Float32Array(sr);
    for (let i = 0; i < sr; i++) x[i] = Math.sin((i / sr) * 2 * Math.PI * 440) * 0.3;
    await fs.writeFile(wav, encodeWav([x], sr));
    const out = path.join(dir, 'клип.mov');
    const w = 64, h = 36, frames = 12;
    const sink = await FrameSink.open({ format: 'prores', out, width: w, height: h, fps: 24, frames, audio: [{ path: wav, offset: 0, gain: 1 }] }, resolveFfmpeg());
    const px = new Uint8Array(w * h * 4);
    for (let i = 0; i < frames; i++) { px.fill(i * 20); await sink.write(px); }
    await sink.finish();
    const info = spawnSync(resolveFfmpeg(), ['-hide_banner', '-i', out], { encoding: 'utf8' }).stderr;
    expect(info).toMatch(/Video: prores \(HQ\)/);
    expect(info).toMatch(/yuv422p10le/);
    expect(info).toMatch(/Audio: pcm_s16le/);
    expect(info).toMatch(/64x36/);
  }, 30000);
});
