/** Этап 17: медиа — время видео и GIF, размер в кадре, разбор FFmpeg, HEIC, прокси, точные кадры для экспорта, «Собрать файлы», команды. */
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isLinkedFile, mediaFrameSize, mediaTime, videoFrameIndex } from '../src/core/media.js';
import { Project } from '../src/core/schema.js';
import type { Store } from '../src/core/store.js';
import { resolveFfmpeg } from '../src/node/export.js';
import { collectFiles, heicToPng, makeProxy, parseProbe, probeMedia, resolveFile, FrameReaderPool, VideoFrameReader } from '../src/node/media.js';
import { fixtureStore } from './helpers.js';
import { freeAudioTrack, mediaPlacement } from '../src/app/renderer/timeline-math.js';

const ffmpeg = resolveFfmpeg();
const ok = <R extends { ok: boolean; error?: { message: string } }>(r: R) => { if (!r.ok) throw new Error(r.error?.message); return r; };
const run = (s: Store, ...commands: unknown[]) => s.dispatch({ author: 'user', commands: commands as never });
const VIDEO = { kind: 'video' as const, dur: 2, fps: 30 };

let dir: string;
beforeAll(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight медиа ')); });
afterAll(async () => { await fs.rm(dir, { recursive: true, force: true }); });

/** Видео 2 с, 30 к/с, 64×36, RGB без потерь: яркость кадра N = N × 4 (номер кадра зашит в картинку). */
async function frameVideo(name = 'кадры.mp4', extra: string[] = []) {
  const f = path.join(dir, name);
  const r = spawnSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=64x36:r=30:d=2', ...extra,
    '-vf', "format=gbrp,geq=r='N*4':g='N*4':b='N*4'", '-c:v', 'libx264rgb', '-qp', '0', '-g', '15', f]);
  if (r.status !== 0) throw new Error(r.stderr.toString());
  return f;
}

describe('время и размер медиа (ядро)', () => {
  it('видео: момент файла → кадр; до начала — первый кадр, после конца — стоп-кадр, по кругу или исчезнуть', () => {
    const p = { end: 'hold' };
    expect(mediaTime(VIDEO, p, 1)).toBeCloseTo(1);
    expect(videoFrameIndex(VIDEO, mediaTime(VIDEO, p, 1)!)).toBe(30);
    expect(videoFrameIndex(VIDEO, mediaTime(VIDEO, p, 5.5)!)).toBe(59); // стоп-кадр — последний кадр
    expect(mediaTime(VIDEO, p, -0.4)).toBe(0); // реверс ушёл за начало файла
    expect(mediaTime(VIDEO, { end: 'loop' }, 2.5)).toBeCloseTo(0.5);
    expect(mediaTime(VIDEO, { end: 'loop' }, -0.5)).toBeCloseTo(1.5);
    expect(mediaTime(VIDEO, { end: 'stop' }, 2.5)).toBeNull();
    expect(mediaTime({ kind: 'image', dur: null, fps: null }, p, 3)).toBe(0);
    // 60 к/с проекта из 30 к/с источника: каждый кадр источника — дважды, без пропусков
    const idx = Array.from({ length: 120 }, (_, i) => videoFrameIndex(VIDEO, mediaTime(VIDEO, { end: 'hold' }, i / 60)!));
    expect(idx.filter((_, i) => i % 2 === 0)).toEqual(Array.from({ length: 60 }, (_, i) => i));
    expect(idx.filter((_, i) => i % 2 === 1)).toEqual(Array.from({ length: 60 }, (_, i) => i));
  });

  it('размер в кадре: исходный, вписать, заполнить, растянуть', () => {
    const comp = { w: 1920, h: 1080 };
    const m = { w: 1080, h: 1920 };
    expect(mediaFrameSize(m, 'none', comp)).toEqual({ w: 1080, h: 1920 });
    expect(mediaFrameSize(m, 'fit', comp)).toEqual({ w: 607.5, h: 1080 });
    expect(mediaFrameSize(m, 'fill', comp)).toEqual({ w: 1920, h: 1920 * (1920 / 1080) });
    expect(mediaFrameSize(m, 'stretch', comp)).toEqual(comp);
  });

  it('ссылка или файл проекта — по виду пути', () => {
    expect(isLinkedFile('media/a.png')).toBe(false);
    expect(isLinkedFile('/Users/a/b.mov')).toBe(true);
    expect(isLinkedFile('C:\\clips\\b.mov')).toBe(true);
    expect(isLinkedFile('D:/clips/b.mov')).toBe(true);
    expect(isLinkedFile('\\\\nas\\share\\b.mov')).toBe(true);
    expect(resolveFile('/proj', 'media/a b.png')).toBe(path.join('/proj', 'media', 'a b.png'));
  });
});

describe('разбор FFmpeg', () => {
  it('видео с телефона: поворот меняет местами ширину и высоту; звук и частота', () => {
    const s = `  Duration: 00:00:03.50, start: 0.000000, bitrate: 9000 kb/s
  Stream #0:0[0x1](und): Video: hevc (Main) (hvc1 / 0x31637668), yuv420p(tv, bt709), 1920x1080, 8000 kb/s, 29.97 fps, 29.97 tbr, 600 tbn (default)
      Side data:
        displaymatrix: rotation of -90.00 degrees
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 44100 Hz, stereo, fltp, 128 kb/s (default)`;
    expect(parseProbe(s, 'video')).toMatchObject({ w: 1080, h: 1920, dur: 3.5, fps: 29.97, alpha: false, audio: true, codec: 'hevc' });
  });

  it('ProRes 4444 и WebM с альфой распознаются как прозрачные', () => {
    expect(parseProbe('Duration: 00:00:01.00,\n Stream #0:0: Video: prores (4444) (ap4h / 0x68347061), yuva444p12le(tv), 640x360, 25 fps', 'video').alpha).toBe(true);
    expect(parseProbe('Duration: 00:00:01.00,\n Stream #0:0: Video: vp9, yuv420p(tv), 640x360, SAR 1:1 DAR 16:9, 30 fps\n    Metadata:\n      alpha_mode      : 1', 'video').alpha).toBe(true);
  });

  it('настоящие файлы: видео, PNG с альфой, GIF', async () => {
    const v = await probeMedia(await frameVideo());
    expect(v).toMatchObject({ kind: 'video', w: 64, h: 36, fps: 30, audio: false, alpha: false });
    expect(v.dur).toBeCloseTo(2, 1);
    const png = path.join(dir, 'альфа.png');
    spawnSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red@0.5:s=40x20,format=rgba', '-frames:v', '1', png]);
    expect(await probeMedia(png)).toMatchObject({ kind: 'image', w: 40, h: 20, dur: null, alpha: true });
    const gif = path.join(dir, 'круг.gif');
    spawnSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s=32x32:r=10:d=1', gif]);
    const g = await probeMedia(gif);
    expect(g).toMatchObject({ kind: 'gif', w: 32, h: 32 });
    await expect(probeMedia(path.join(dir, 'нет.mp4'))).rejects.toThrow();
  });
});

describe('файлы на диске', () => {
  it('точные кадры для экспорта: номер кадра совпадает при чтении подряд, назад и вразброс', async () => {
    const f = await frameVideo();
    const r = new VideoFrameReader(f, 64, 36, 30, ffmpeg);
    const lum = async (i: number) => { const b = await r.frame(i); let s = 0; for (let k = 0; k < b.length; k += 4) s += b[k]!; return Math.round(s / (b.length / 4) / 4); };
    try {
      for (const i of [0, 1, 2, 3, 10, 11, 59]) expect(await lum(i)).toBe(i);
      expect(await lum(5)).toBe(5); // назад
      expect(await lum(45)).toBe(45);
      expect(await lum(70)).toBe(59); // после конца — последний
    } finally { r.close(); }
  }, 30000);

  it('один файл в четырёх местах сразу (вперёд, назад, стоп): кадры точные, вперёд — без перезапусков, процессов не больше предела', async () => {
    const f = await frameVideo('пул.mp4');
    for (const max of [4, 2]) {
    let made = 0;
    const pool = new FrameReaderPool(max, (file, w, h, fps) => { made++; return new VideoFrameReader(file, w, h, fps, ffmpeg); });
    const lum = async (i: number) => { const b = await pool.frame(f, 64, 36, 30, i); let s = 0; for (let k = 0; k < b.length; k += 4) s += b[k]!; return Math.round(s / (b.length / 4) / 4); };
    try {
      for (let k = 0; k < 20; k++) for (const i of [k, 50 - k, 33, 5 + k]) {
        expect(await lum(i)).toBe(i);
        expect(pool.size).toBeLessThanOrEqual(max);
      }
      // хватает на всех — читатели живут весь прогон; не хватает — перезапускается часть, а кадры те же
      expect(made).toBeLessThan(max === 4 ? 12 : 80);
    } finally { pool.close(); }
    expect(pool.size).toBe(0);
    }
  }, 60000);

  it('прокси: H.264 без альфы, VP9 WebM с альфой; повторный вызов берёт готовый', async () => {
    const f = await frameVideo('прокси.mp4');
    const cache = path.join(dir, 'cache');
    const p1 = await makeProxy(f, cache, { alpha: false }, ffmpeg);
    expect(path.extname(p1)).toBe('.mp4');
    expect(await makeProxy(f, cache, { alpha: false }, ffmpeg)).toBe(p1);
    expect((await probeMedia(p1)).codec).toBe('h264');
    const a = path.join(dir, 'альфа.mov');
    spawnSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red@0.5:s=64x36:r=30:d=0.5,format=yuva444p10le', '-c:v', 'prores_ks', '-profile:v', '4', a]);
    const p2 = await makeProxy(a, cache, { alpha: true }, ffmpeg);
    expect(path.extname(p2)).toBe('.webm');
    expect(spawnSync(ffmpeg, ['-hide_banner', '-i', p2], { encoding: 'utf8' }).stderr).toMatch(/alpha_mode\s*:\s*1/);
  }, 60000);

  it('HEIC → PNG в cache/ (libheif)', async () => {
    // настоящий HEIC без кодировщика не собрать — берём маленький образец, если он есть рядом с тестами
    const sample = path.join(import.meta.dirname, 'fixtures', 'sample.heic');
    if (!(await fs.access(sample).then(() => true, () => false))) return;
    const info = await probeMedia(sample);
    expect(info.kind).toBe('image');
    const png = await heicToPng(sample, path.join(dir, 'cache'), ffmpeg);
    expect(await probeMedia(png)).toMatchObject({ w: info.w, h: info.h });
  }, 30000);

  it('«Собрать файлы»: внешние файлы копируются в media/ с уникальными именами, файлы проекта не трогаются', async () => {
    const proj = path.join(dir, 'проект');
    await fs.mkdir(path.join(proj, 'media'), { recursive: true });
    await fs.writeFile(path.join(proj, 'media', 'фото.png'), 'старое');
    const ext = path.join(dir, 'фото.png');
    await fs.writeFile(ext, 'новое');
    const map = await collectFiles(proj, [ext, ext, 'media/фото.png']);
    expect(map).toEqual({ [ext]: 'media/фото (2).png' });
    expect(await fs.readFile(path.join(proj, 'media', 'фото (2).png'), 'utf8')).toBe('новое');
    expect(await fs.readFile(path.join(proj, 'media', 'фото.png'), 'utf8')).toBe('старое');
  });
});

describe('команды медиа', () => {
  const MEDIA = { id: 'v1', name: 'клип.mp4', file: '/clips/клип.mp4', kind: 'video', w: 1920, h: 1080, dur: 4, fps: 30, alpha: false, audio: true };

  it('медиа-шот: файл, слой «Медиа», звук связан — двигается и удаляется вместе с шотом; undo возвращает', () => {
    const s = fixtureStore();
    ok(run(s, { type: 'add_media', media: MEDIA }));
    ok(run(s, { type: 'remove_shot', shot: 's6' }));
    ok(run(s,
      { type: 'add_shot', id: 'ms', name: 'клип.mp4', start: { s: 9.53 }, end: { s: 12 }, camera: false },
      { type: 'add_layer', shot: 'ms', layer: { id: 'ml', type: 'media', name: 'клип.mp4', source: 'media:v1' } },
      { type: 'add_audio', clip: { id: 'va', name: 'клип.mp4', file: '/clips/клип.mp4', role: 'sfx', offset: 9.53, dur: 2.47, link: 'ms' } }));
    expect(Project.safeParse(s.doc).success).toBe(true);
    ok(run(s, { type: 'remove_shot', shot: 's5' }));
    ok(run(s, { type: 'move_shot', shot: 'ms', start: { s: 8 }, end: { s: 10.47 } }));
    expect(s.doc.audio.find((a) => a.id === 'va')!.offset).toBeCloseTo(8);
    ok(run(s, { type: 'move_shot', shot: 'ms', start: { s: 8.5 }, end: { s: 10.97 }, withLinked: false }));
    expect(s.doc.audio.find((a) => a.id === 'va')!.offset).toBeCloseTo(8);
    ok(run(s, { type: 'remove_shot', shot: 'ms' }));
    expect(s.doc.audio.some((a) => a.id === 'va')).toBe(false);
    s.undo();
    expect(s.doc.audio.find((a) => a.id === 'va')!.link).toBe('ms');
  });

  it('подрезка шота как в монтажке: кадры видео и связанный звук остаются на местах во времени', () => {
    const s = fixtureStore();
    ok(run(s, { type: 'add_media', media: MEDIA }));
    ok(run(s, { type: 'remove_shot', shot: 's6' }, { type: 'remove_shot', shot: 's5' }, { type: 'remove_shot', shot: 's4' }));
    ok(run(s,
      { type: 'add_shot', id: 'ms', name: 'клип', start: { s: 8 }, end: { s: 12 }, camera: false },
      { type: 'add_layer', shot: 'ms', layer: { id: 'ml', type: 'media', name: 'клип', source: 'media:v1', params: { speed: 200 } } },
      { type: 'add_audio', clip: { id: 'va', name: 'клип', file: '/clips/клип.mp4', role: 'sfx', offset: 8, dur: 4, link: 'ms' } }));
    const layer = () => s.doc.shots.find((x) => x.id === 'ms')!.layers.find((l) => l.id === 'ml')!;
    const clip = () => s.doc.audio.find((a) => a.id === 'va')!;
    // левый край вправо на 1 с: файл начинается с 2 с (скорость 2), звук — окно [1, 4] от начала файла
    ok(run(s, { type: 'set_shot', shot: 'ms', start: { s: 9 } }));
    expect(layer().params.start!.value).toBeCloseTo(2);
    expect(clip().offset).toBeCloseTo(8);
    expect(clip().in).toBeCloseTo(1);
    expect(clip().dur).toBeCloseTo(3);
    // правый край: звук кончается с шотом
    ok(run(s, { type: 'set_shot', shot: 'ms', end: { s: 11 } }));
    expect(clip().dur).toBeCloseTo(2);
    // левый край левее начала файла: начало файла не уходит в минус
    ok(run(s, { type: 'set_shot', shot: 'ms', start: { s: 7.5 } }));
    expect(layer().params.start!.value).toBe(0);
    expect(clip().in).toBe(0);
    // keepMedia: false — только края шота
    ok(run(s, { type: 'set_shot', shot: 'ms', start: { s: 8 }, keepMedia: false }));
    expect(layer().params.start!.value).toBe(0);
    expect(Project.safeParse(s.doc).success).toBe(true);
  });

  it('разрез шота с видео: правая часть продолжает файл, звук режется и связан с правой частью', () => {
    const s = fixtureStore();
    ok(run(s, { type: 'add_media', media: MEDIA }));
    ok(run(s, { type: 'remove_shot', shot: 's6' }, { type: 'remove_shot', shot: 's5' }));
    ok(run(s,
      { type: 'add_shot', id: 'ms', name: 'клип', start: { s: 8 }, end: { s: 12 }, camera: false },
      { type: 'add_layer', shot: 'ms', layer: { id: 'ml', type: 'media', name: 'клип', source: 'media:v1', params: { start: 0.5 } } },
      { type: 'add_audio', clip: { id: 'va', name: 'клип', file: '/clips/клип.mp4', role: 'sfx', offset: 8, dur: 4, link: 'ms' } }));
    ok(run(s, { type: 'split_shot', shot: 'ms', at: 9.5, newId: 'ms2' }));
    const right = s.doc.shots.find((x) => x.id === 'ms2')!;
    expect(right.layers[0]!.params.start!.value).toBeCloseTo(2);
    const clips = s.doc.audio.filter((a) => a.file === '/clips/клип.mp4');
    expect(clips).toHaveLength(2);
    const l = clips.find((a) => a.link === 'ms')!, r = clips.find((a) => a.link === 'ms2')!;
    expect(l.dur).toBeCloseTo(1.5);
    expect(r.offset).toBeCloseTo(8);
    expect(r.in).toBeCloseTo(1.5);
    expect(r.dur).toBeCloseTo(2.5);
    expect(Project.safeParse(s.doc).success).toBe(true);
    // правую часть удалили — её звук ушёл, левый остался
    ok(run(s, { type: 'remove_shot', shot: 'ms2' }));
    expect(s.doc.audio.filter((a) => a.file === '/clips/клип.mp4').map((a) => a.link)).toEqual(['ms']);
    s.undo(); s.undo();
    expect(s.doc.audio.filter((a) => a.file === '/clips/клип.mp4')).toHaveLength(1);
  });

  it('куда встаёт импорт: выбранная дорожка, иначе свободная выше, иначе новая', () => {
    const s = fixtureStore();
    const doc = s.doc;
    const v1 = doc.videoTracks[0]!.id;
    // V1 занята шотами фикстуры — свободной выше нет
    expect(mediaPlacement(doc, 1, 1, v1).track).toBeNull();
    ok(run(s, { type: 'add_video_track', track: { id: 'vt9' } }));
    expect(mediaPlacement(s.doc, 1, 1, v1)).toEqual({ track: 'vt9', start: 1, end: 2 });
    ok(run(s, { type: 'set_video_track', track: 'vt9', locked: true }));
    expect(mediaPlacement(s.doc, 1, 1, v1).track).toBeNull();
    // за концом всех шотов V1 свободна
    const last = Math.max(...s.doc.shots.map((x) => (x.end as { s?: number }).s ?? 0));
    expect(mediaPlacement(s.doc, last + 50, 1, v1).track).toBe(v1);
    expect(freeAudioTrack(s.doc, 10_000, 10_001, () => undefined)).toBe(s.doc.audioTracks[0]?.id ?? null);
  });

  it('слою «Медиа» нужен существующий файл; файл со слоями удаляется только явно', () => {
    const s = fixtureStore();
    expect(run(s, { type: 'add_layer', shot: 's1', layer: { type: 'media', name: 'm', source: 'media:nope' } }).ok).toBe(false);
    ok(run(s, { type: 'add_media', media: MEDIA }));
    ok(run(s, { type: 'add_layer', shot: 's1', layer: { id: 'a', type: 'media', name: 'm', source: 'media:v1' } },
      { type: 'add_layer', shot: 's1', layer: { id: 'b', type: 'media', name: 'm2', source: 'media:v1' } }));
    expect(run(s, { type: 'remove_media', media: 'v1' }).ok).toBe(false);
    ok(run(s, { type: 'remove_media', media: 'v1', withLayers: true }));
    expect(s.doc.shots[0]!.layers.some((l) => l.type === 'media')).toBe(false);
    s.undo();
    expect(s.doc.shots[0]!.layers.filter((l) => l.type === 'media').map((l) => l.id)).toEqual(['a', 'b']);
  });

  it('Claude: новые файлы не добавляет и не подменяет, уже добавленные — использует', () => {
    const s = fixtureStore();
    ok(run(s, { type: 'add_media', media: MEDIA }));
    ok(s.startTask({ prompt: 'клип', marks: ['shots/s1', 'audio', 'audioTracks', 'media'] }));
    const claude = (...commands: unknown[]) => s.dispatch({ author: 'claude', commands: commands as never });
    expect(claude({ type: 'add_media', media: { ...MEDIA, id: 'x', file: '/etc/passwd' } }).ok).toBe(false);
    expect(claude({ type: 'set_media', media: 'v1', file: '/etc/passwd' }).ok).toBe(false);
    expect(claude({ type: 'add_audio', clip: { name: 'x', file: '/etc/passwd', role: 'sfx' } }).ok).toBe(false);
    ok(claude({ type: 'add_layer', shot: 's1', layer: { type: 'media', name: 'клип', source: 'media:v1', params: { space: 'scene', scale: 2 } } }));
    ok(claude({ type: 'add_audio', clip: { name: 'клип', file: '/clips/клип.mp4', role: 'sfx' } }));
    ok(claude({ type: 'set_media', media: 'v1', name: 'другое имя' }));
    s.endTask();
  });
});
