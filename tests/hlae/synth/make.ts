/**
 * Синтетические записи HLAE для приёмки: 500 и 300 fps, видео + камера + глубина, пропуски кадров, неверные форматы,
 * нестандартные имена, несколько take, плоская раскладка. Раскладка папок — как у HLAE (recording-path-reference).
 */
import { spawn } from 'node:child_process';
import { mkdir, rm, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { resolveFfmpeg } from '../../../src/node/hlae/ffmpeg.js';
import { camFile, exr, tga, wav } from './writers.js';
import { cameraAt, fxPasses, fxTruth, render, type RenderOut } from './scene.js';
import type { SamplePhase } from '../../../src/core/hlae/clock.js';

export interface TakeSpec {
  fps: number;
  frames: number;
  w: number;
  h: number;
  /** Игровое время первого кадра. */
  t0?: number;
  /** Имена папок потоков → что в них писать. */
  streams: Record<string, StreamKind>;
  /** Удалить кадры последовательностей (по индексу кадра) в этих потоках. */
  dropFrames?: Record<string, number[]>;
  /** Не писать эти строки камеры. */
  dropCamRows?: number[];
  cam?: false | { version?: number; scaleFov?: string; crlf?: boolean; name?: string };
  audio?: boolean;
  campath?: boolean;
  /** Номер первого файла последовательностей (HLAE — 0). */
  firstNumber?: number;
  /** Частицы, HUD и normal — из эталона в линейном свете (scene.fxTruth), а не простые формы. */
  fx?: boolean;
}

/**
 * Частота потока: rate — FPS потока (по умолчанию FPS take); при rate < FPS take кадр j потока — кадр take
 * j·(fps/rate) + сдвиг по фазе (start — первый из «выдержки», center — средний, end — последний).
 */
export interface StreamRate { rate?: number; phase?: SamplePhase }
export type StreamKind =
  | ({ kind: 'beauty' | 'world' | 'players' | 'markers' | 'particlesBlack' | 'particlesWhite' | 'hudBlack' | 'hudWhite'; as: 'tga' | 'mov' | 'mp4' | 'png-mov'; containerStart?: number } & StreamRate)
  | ({ kind: 'depth'; as: 'exr'; mode?: 'radial' | 'planar'; compression?: 'none' | 'zips' | 'zip'; half?: boolean } & StreamRate)
  | { kind: 'multi'; settings: Record<string, StreamKind> };

/** Кадр take, который показывает кадр j потока с частотой rate (см. StreamRate). */
export function streamSourceFrame(takeFps: number, s: StreamRate, j: number): number {
  const ratio = Math.round(takeFps / (s.rate ?? takeFps));
  const off = s.phase === 'end' ? ratio - 1 : s.phase === 'center' ? Math.floor((ratio - 1) / 2) : 0;
  return j * ratio + off;
}
const streamFrames = (takeFps: number, n: number, s: StreamRate) => Math.floor(n / Math.round(takeFps / (s.rate ?? takeFps)));

/** Отрисовать take: кадр k — момент k / fps, камера — cameraAt(k / (frames − 1)). */
export function takeCamera(spec: Pick<TakeSpec, 'frames'>, k: number) {
  return cameraAt(spec.frames > 1 ? k / (spec.frames - 1) : 0);
}

type Fx = ReturnType<typeof fxPasses>;
function pixels(kind: string, r: RenderOut & { fx?: Fx }, w: number, h: number): Uint8Array {
  if (r.fx) {
    const m: Record<string, Uint8Array> = { beauty: r.fx.beauty, particlesBlack: r.fx.pBlack, particlesWhite: r.fx.pWhite, hudBlack: r.fx.hBlack, hudWhite: r.fx.hWhite };
    if (m[kind]) return m[kind]!;
  }
  if (kind === 'beauty') return r.beauty;
  if (kind === 'world') return r.world;
  if (kind === 'players') return r.players;
  if (kind === 'markers') return r.markers;
  // частицы и HUD: простые формы на чёрном/белом фоне
  const out = new Uint8Array(w * h * 4);
  const white = kind.endsWith('White');
  for (let i = 0; i < w * h; i++) {
    const x = i % w, y = Math.floor(i / w);
    const inside = kind.startsWith('hud') ? y > h * 0.85 && x < w * 0.3 : Math.hypot(x - w * 0.6, y - h * 0.4) < h * 0.15;
    const v = inside ? 200 : white ? 255 : 0;
    out.set([v, v, v, 255], i * 4);
  }
  return out;
}

function encode(file: string, w: number, h: number, fps: number, frames: Uint8Array[], codec: 'mov' | 'mp4' | 'png-mov', start = 0): Promise<void> {
  const enc = codec === 'mov' ? ['-c:v', 'mjpeg', '-q:v', '2', '-pix_fmt', 'yuvj444p']
    : codec === 'png-mov' ? ['-c:v', 'png', '-pix_fmt', 'rgb24'] // без потерь: центры меток читаются точно
      : ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'];
  const args = ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${w}x${h}`, '-r', String(fps), '-i', 'pipe:0',
    ...enc, ...(start ? ['-output_ts_offset', String(start)] : []), file];
  return new Promise((resolve, reject) => {
    const p = spawn(resolveFfmpeg(), args, { windowsHide: true });
    let err = '';
    p.stderr.on('data', (d: Buffer) => { err += d.toString(); });
    p.on('error', reject);
    p.on('close', (c) => (c === 0 ? resolve() : reject(new Error(`ffmpeg: ${err}`))));
    for (const f of frames) p.stdin.write(Buffer.from(f.buffer, f.byteOffset, f.byteLength));
    p.stdin.end();
  });
}

export async function makeTake(dir: string, spec: TakeSpec): Promise<void> {
  await mkdir(dir, { recursive: true });
  const { fps, frames: n, w, h } = spec;
  // кадры take считаются по требованию (потоки реже take берут только свои)
  const cache = new Map<number, RenderOut & { fx?: Fx }>();
  const frameOf = (k: number) => {
    let r = cache.get(k);
    if (!r) {
      const u = n > 1 ? k / (n - 1) : 0; // игрок и дым едут по той же доле u, что и камера
      r = render(takeCamera(spec, k), w, h, u);
      if (spec.fx) r = { ...r, fx: fxPasses(r, fxTruth(w, h, u), w, h) };
      cache.set(k, r);
    }
    return r;
  };
  const first = spec.firstNumber ?? 0;
  const writeStream = async (folder: string, s: StreamKind, drop: number[]) => {
    await mkdir(folder, { recursive: true });
    if (s.kind === 'multi') { for (const [name, sub] of Object.entries(s.settings)) await writeStream(path.join(folder, name), sub, drop); return; }
    const m = streamFrames(fps, n, s);
    const at = (j: number) => frameOf(streamSourceFrame(fps, s, j));
    if (s.kind === 'depth') {
      for (let j = 0; j < m; j++) {
        if (drop.includes(j)) continue;
        const data = s.mode === 'planar' ? at(j).planar : at(j).radial;
        await writeFile(path.join(folder, `${String(first + j).padStart(5, '0')}.exr`), exr(w, h, [{ name: 'Z', type: s.half ? 'half' : 'float', data }], s.compression ?? 'zip'));
      }
      return;
    }
    if (s.as === 'tga') {
      for (let j = 0; j < m; j++) {
        if (drop.includes(j)) continue;
        await writeFile(path.join(folder, `${String(first + j).padStart(5, '0')}.tga`), tga(w, h, pixels(s.kind, at(j), w, h), s.kind === 'players'));
      }
      return;
    }
    const frames = Array.from({ length: m }, (_, j) => pixels(s.kind, at(j), w, h));
    await encode(path.join(folder, s.as === 'mp4' ? 'video.mp4' : 'video.mov'), w, h, s.rate ?? fps, frames, s.as, s.containerStart);
  };
  for (const [name, s] of Object.entries(spec.streams)) await writeStream(path.join(dir, name), s, spec.dropFrames?.[name] ?? []);
  if (spec.cam !== false) {
    const t0 = spec.t0 ?? 812.4375;
    const rows = Array.from({ length: n }, (_, k) => ({ time: t0 + k / fps, cam: takeCamera(spec, k) })).filter((_, k) => !spec.dropCamRows?.includes(k));
    await writeFile(path.join(dir, spec.cam?.name ?? 'cam_main.cam'), camFile(rows, spec.cam ?? {}));
  }
  if (spec.audio) await writeFile(path.join(dir, 'audio.wav'), wav(n / fps, 8000, 1));
  if (spec.campath) await writeFile(path.join(dir, 'campath.xml'), '<?xml version="1.0"?>\n<campath/>\n');
}

/** Весь набор приёмки в папке root (перезаписывается). Возвращает пути. */
export async function makeAcceptanceSet(root: string) {
  await rm(root, { recursive: true, force: true });
  const p = {
    rec500: path.join(root, 'rec_500fps'),
    split300: path.join(root, 'Мой клип 300fps'),
    flat: path.join(root, 'rec_flat'),
    bad: path.join(root, 'rec_bad'),
    mixed: path.join(root, 'rec_mixed'),
    layers: path.join(root, 'rec_layers'),
  };
  // 500 fps: видео + камера + глубина EXR + метки; второй take — последовательность
  await makeTake(path.join(p.rec500, 'take0000'), {
    fps: 500, frames: 100, w: 320, h: 180, audio: true, campath: true,
    streams: { normal: { kind: 'beauty', as: 'mov' }, depth: { kind: 'depth', as: 'exr' }, markers: { kind: 'markers', as: 'tga' } },
  });
  await makeTake(path.join(p.rec500, 'take0001'), {
    fps: 500, frames: 40, w: 320, h: 180, t0: 1003.25,
    streams: { normal: { kind: 'beauty', as: 'tga' }, depth: { kind: 'depth', as: 'exr', compression: 'zips' } },
  });
  // 300 fps: раздельные проходы CS2, нестандартные имена, пропуски, multi-поток
  await makeTake(path.join(p.split300, 'дубль A'), {
    fps: 300, frames: 60, w: 160, h: 90, audio: true,
    streams: {
      мир: { kind: 'world', as: 'tga' }, playersMatte: { kind: 'players', as: 'tga' },
      particlesBlack: { kind: 'particlesBlack', as: 'tga' }, particlesWhite: { kind: 'particlesWhite', as: 'tga' },
      hudBlack: { kind: 'hudBlack', as: 'tga' }, hudWhite: { kind: 'hudWhite', as: 'tga' },
      dNoEnts: { kind: 'depth', as: 'exr', mode: 'planar', half: true },
      normal: { kind: 'multi', settings: { afxClassic: { kind: 'beauty', as: 'tga' }, afxFfmpeg: { kind: 'beauty', as: 'mp4' } } },
      zzz_custom: { kind: 'markers', as: 'tga' },
    },
    dropFrames: { мир: [10, 11, 12] },
    dropCamRows: [30, 31],
  });
  // разные частоты: камера и глубина 300 fps, видео normal 60 fps (без потерь, метки) с началом 0.1 с в контейнере,
  // игровое время камеры 2210.75 с. Кадр видео j снят в момент кадра 5j+2 (середина выдержки) — в файлах это не записано.
  // Глубина: пропущен кадр 47 (= 5·9 + 2, ровно тот, что соответствует кадру видео 9).
  await makeTake(path.join(p.mixed, 'take0000'), {
    fps: 300, frames: 150, w: 320, h: 180, t0: 2210.75, audio: true,
    streams: {
      normal: { kind: 'markers', as: 'png-mov', rate: 60, phase: 'center', containerStart: 0.1 },
      depth: { kind: 'depth', as: 'exr' },
      playersMatte: { kind: 'players', as: 'tga', rate: 60, phase: 'center' },
    },
    dropFrames: { depth: [47] },
  });
  // проходы CS2 с эталоном в линейном свете: мир, игроки (альфа), частицы и HUD парами чёрный/белый, normal — для сверки.
  // Как в HLAE: все потоки пишутся на одном host_framerate (300 fps), кадры TGA без FPS в файлах. Пропуски: кадр 37 частиц
  // на белом, глубина 47.
  await makeTake(path.join(p.layers, 'take0000'), {
    fps: 300, frames: 90, w: 320, h: 180, t0: 1520.5, fx: true,
    streams: {
      world: { kind: 'world', as: 'tga' }, players: { kind: 'players', as: 'tga' },
      particlesBlack: { kind: 'particlesBlack', as: 'tga' }, particlesWhite: { kind: 'particlesWhite', as: 'tga' },
      hudBlack: { kind: 'hudBlack', as: 'tga' }, hudWhite: { kind: 'hudWhite', as: 'tga' },
      normal: { kind: 'beauty', as: 'tga' }, depth: { kind: 'depth', as: 'exr' },
    },
    dropFrames: { particlesWhite: [37], depth: [47] },
  });
  // плоская раскладка: take0000.cam, take0000_normal.mov …
  await mkdir(p.flat, { recursive: true });
  for (const [take, frames] of [['take0000', 30], ['take0001', 20]] as const) {
    const tmp = path.join(root, `.tmp-${take}`);
    await makeTake(tmp, { fps: 500, frames, w: 160, h: 90, audio: true, streams: { normal: { kind: 'beauty', as: 'mov' }, ...(take === 'take0001' ? { depth: { kind: 'depth', as: 'exr' } as StreamKind } : {}) } });
    const { rename, readdir } = await import('node:fs/promises');
    await rename(path.join(tmp, 'cam_main.cam'), path.join(p.flat, `${take}.cam`));
    await rename(path.join(tmp, 'audio.wav'), path.join(p.flat, `${take}.wav`));
    await rename(path.join(tmp, 'normal', 'video.mov'), path.join(p.flat, `${take}_normal.mov`));
    if (take === 'take0001') {
      await mkdir(path.join(p.flat, `${take}_depth`));
      for (const f of await readdir(path.join(tmp, 'depth'))) await rename(path.join(tmp, 'depth', f), path.join(p.flat, `${take}_depth`, f));
    }
    await rm(tmp, { recursive: true, force: true });
  }
  await writeFile(path.join(p.flat, 'notes.txt'), 'заметки оператора\n');
  // неверные форматы
  const bad = path.join(p.bad, 'take0000');
  await makeTake(bad, { fps: 300, frames: 8, w: 64, h: 36, cam: { version: 3 }, streams: { normal: { kind: 'beauty', as: 'tga' }, depth: { kind: 'depth', as: 'exr' } } });
  await writeFile(path.join(bad, 'normal', '00003.tga'), Buffer.from('not a tga at all'));
  await writeFile(path.join(bad, 'normal', '00007.tga'), Buffer.from('broken'));
  await writeFile(path.join(bad, 'depth', '00000.exr'), Buffer.from('garbage'));
  await mkdir(path.join(bad, 'clip'), { recursive: true });
  await writeFile(path.join(bad, 'clip', 'video.mov'), Buffer.from('this is not a movie'));
  await writeFile(path.join(bad, 'thumbs.psd'), Buffer.from('psd'));
  await unlink(path.join(bad, 'depth', '00005.exr'));
  const bad2 = path.join(p.bad, 'take0001');
  await makeTake(bad2, { fps: 300, frames: 6, w: 64, h: 36, streams: { normal: { kind: 'beauty', as: 'tga' } } });
  const { readFile } = await import('node:fs/promises');
  const cam = (await readFile(path.join(bad2, 'cam_main.cam'), 'utf8')).split('\n');
  [cam[6], cam[7]] = [cam[7]!, cam[6]!]; // время назад
  await writeFile(path.join(bad2, 'cam_main.cam'), cam.join('\n'));
  return p;
}
