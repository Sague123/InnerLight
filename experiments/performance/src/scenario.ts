/**
 * Синтетическая сцена для замеров: видео, звук, вложенные композиции, ramp / реверс / стоп-кадр, эффекты, частицы
 * и HLAE-запись. Всё собирается из кода и FFmpeg, чужих материалов и текстов нет.
 *
 * Клип поделён на отрезки равной длины, по одному на нагрузку, — чтобы замер говорил, что именно тормозит.
 * Документ собирается обычными командами Store (как из интерфейса), ничего в обход схемы.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { encodeWav } from '../../../src/core/analysis/wav.js';
import { createProject } from '../../../src/core/defaults.js';
import { takeImportCommands } from '../../../src/core/hlae/import.js';
import type { ProjectDoc } from '../../../src/core/schema.js';
import { Store } from '../../../src/core/store.js';
import { resolveFfmpeg } from '../../../src/node/export.js';
import { scanRecording } from '../../../src/node/hlae/scan.js';
import { saveProject } from '../../../src/node/project-file.js';
import { makeTake } from '../../../tests/hlae/synth/make.js';
import { exr, tga } from '../../../tests/hlae/synth/writers.js';

/** Меняется при любой правке генератора: старые материалы пересобираются, а отчёты с разными версиями не сравнить молча. */
export const SCENARIO_VERSION = 3;

export interface ScenarioSpec {
  w: number;
  h: number;
  fps: number;
  /** Длина одного отрезка, с. */
  segment: number;
  /** FPS HLAE-записи. */
  takeFps: number;
  /** Разных крупных кадров на проход записи (остальные — жёсткие ссылки на них). */
  takeDistinct: number;
  /** Частиц в секунду у непрерывного эмиттера. */
  particleRate: number;
}

export interface Segment {
  id: string;
  title: string;
  a: number;
  b: number;
}

export interface Scenario {
  spec: ScenarioSpec;
  /** Папка проекта-образца (без cache/) — каждый прогон копирует её. */
  project: string;
  segments: Segment[];
  duration: number;
  /** Отпечаток документа (без путей машины) и материалов — чтобы сравнивать только одинаковое. */
  fingerprint: string;
}

const SEGMENTS: [string, string][] = [
  ['video', 'Видео со звуком'],
  ['timewarp', 'Ramp / реверс / стоп-кадр'],
  ['nested', 'Вложенные композиции, 6 копий видео'],
  ['fx', 'Эффекты, кеинг, эхо, 3D-текст'],
  ['particles', 'Частицы'],
  ['hlae', 'HLAE-запись: 3 прохода TGA + глубина EXR'],
  ['combined', 'Всё сразу на трёх дорожках'],
];

function ffmpeg(args: string[]) {
  const r = spawnSync(resolveFfmpeg(), ['-v', 'error', '-y', ...args], { maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new Error(`ffmpeg ${args.join(' ')}: ${r.stderr?.toString() ?? r.error?.message}`);
}

async function makeVideos(dir: string, s: ScenarioSpec, seconds: number) {
  const { w, h, fps } = s;
  const x264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-g', String(fps), '-pix_fmt', 'yuv420p'];
  // A: основное видео со звуком (сигналы раз в секунду); лёгкий шум, чтобы битрейт был как у настоящей записи
  ffmpeg(['-f', 'lavfi', '-i', `testsrc2=size=${w}x${h}:rate=${fps}:duration=${seconds}`,
    '-f', 'lavfi', '-i', `sine=frequency=330:beep_factor=3:sample_rate=48000:duration=${seconds}`,
    '-vf', 'noise=alls=8:allf=t', ...x264, '-c:a', 'aac', '-b:a', '192k', path.join(dir, 'a.mp4')]);
  // B: другой рисунок и другая частота (30 fps) — для копий во вложенных композициях
  ffmpeg(['-f', 'lavfi', '-i', `testsrc=size=${w}x${h}:rate=30:duration=${seconds}`, ...x264, path.join(dir, 'b.mp4')]);
  // C: «зелёный экран» с движущимся прямоугольником — для кеинга
  const bw = Math.round(w / 3), bh = Math.round(h / 2);
  ffmpeg(['-f', 'lavfi', '-i', `color=c=0x00B140:size=${w}x${h}:rate=${fps}:duration=${seconds}`,
    '-f', 'lavfi', '-i', `testsrc2=size=${bw}x${bh}:rate=${fps}:duration=${seconds}`,
    '-filter_complex', `[0:v][1:v]overlay=x='(W-w)/2+(W-w)/3*sin(t*2)':y=(H-h)/2`, ...x264, path.join(dir, 'c.mp4')]);
}

/** Музыка: удар на каждую долю (120 BPM) и тихий тон — чтобы было что слушать и сводить при экспорте. */
function makeMusic(seconds: number): Uint8Array {
  const sr = 48000, n = Math.round(seconds * sr), l = new Float32Array(n), r = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr, beat = t % 0.5;
    const kick = beat < 0.12 ? Math.sin(2 * Math.PI * (90 - 300 * beat) * beat) * Math.exp(-beat * 35) * 0.8 : 0;
    l[i] = kick + Math.sin(2 * Math.PI * 220 * t) * 0.08;
    r[i] = kick + Math.sin(2 * Math.PI * 277 * t) * 0.08;
  }
  return encodeWav([l, r], sr);
}

/* ─── крупные кадры записи ─── */

function frameRgba(w: number, h: number, v: number, kind: 'beauty' | 'black' | 'white'): Uint8Array {
  const px = new Uint8Array(w * h * 4);
  const dots = Array.from({ length: 24 }, (_, i) => ({ x: ((i * 397 + v * 53) % w), y: ((i * 211 + v * 31) % h), r: (h / 40) * (1 + (i % 3)) }));
  for (let y = 0, o = 0; y < h; y++) {
    for (let x = 0; x < w; x++, o += 4) {
      if (kind === 'beauty') { px[o] = (x * 255) / w; px[o + 1] = (y * 255) / h; px[o + 2] = (v * 37) % 256; }
      else px[o] = px[o + 1] = px[o + 2] = kind === 'white' ? 255 : 0;
      px[o + 3] = 255;
    }
  }
  if (kind !== 'beauty') {
    for (const d of dots) {
      for (let y = Math.max(0, Math.floor(d.y - d.r)); y < Math.min(h, d.y + d.r); y++) {
        for (let x = Math.max(0, Math.floor(d.x - d.r)); x < Math.min(w, d.x + d.r); x++) {
          const a = Math.max(0, 1 - Math.hypot(x - d.x, y - d.y) / d.r);
          if (a <= 0) continue;
          const o = (y * w + x) * 4;
          // слой S·T + E: на чёрном — E, на белом — T + E
          const e = [255 * a * 0.8, 160 * a * 0.8, 60 * a * 0.8];
          for (let c = 0; c < 3; c++) px[o + c] = kind === 'black' ? e[c]! : Math.min(255, 255 * (1 - a) + e[c]!);
        }
      }
    }
  }
  return px;
}

async function link(src: string, dst: string) {
  await fs.rm(dst, { force: true });
  await fs.link(src, dst).catch(() => fs.copyFile(src, dst)); // exFAT и сетевые диски без жёстких ссылок
}

async function makeHlae(dir: string, s: ScenarioSpec) {
  const take = path.join(dir, 'take0000');
  const frames = Math.round(s.takeFps * s.segment);
  // камера и раскладка папок — от общей синтетики (маленькие кадры), потом кадры заменяются крупными
  await makeTake(take, {
    fps: s.takeFps, frames, w: 64, h: 36, audio: true,
    streams: {
      normal: { kind: 'beauty', as: 'tga' },
      particlesBlack: { kind: 'particlesBlack', as: 'tga' },
      particlesWhite: { kind: 'particlesWhite', as: 'tga' },
      depth: { kind: 'depth', as: 'exr' },
    },
  });
  const big = path.join(dir, 'big');
  await fs.mkdir(big, { recursive: true });
  const { w, h } = s;
  const passes = { normal: 'beauty', particlesBlack: 'black', particlesWhite: 'white' } as const;
  for (const [pass, kind] of Object.entries(passes)) {
    for (let v = 0; v < s.takeDistinct; v++) await fs.writeFile(path.join(big, `${pass}-${v}.tga`), tga(w, h, frameRgba(w, h, v, kind), false));
  }
  const depthDistinct = Math.min(4, s.takeDistinct);
  for (let v = 0; v < depthDistinct; v++) {
    const data = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data[y * w + x] = 100 + (600 * x) / w + 20 * v + y * 0.05;
    await fs.writeFile(path.join(big, `depth-${v}.exr`), exr(w, h, [{ name: 'Z', type: 'float', data }], 'zip'));
  }
  for (const pass of [...Object.keys(passes), 'depth']) {
    const ext = pass === 'depth' ? 'exr' : 'tga', n = pass === 'depth' ? depthDistinct : s.takeDistinct;
    for (let k = 0; k < frames; k++) await link(path.join(big, `${pass}-${k % n}.${ext}`), path.join(take, pass, `${String(k).padStart(5, '0')}.${ext}`));
  }
  return take;
}

/* ─── документ ─── */

type Cmd = Record<string, unknown>;

async function makeDoc(projectDir: string, take: string, s: ScenarioSpec, videoSeconds: number): Promise<{ doc: ProjectDoc; segments: Segment[] }> {
  const { w, h, fps } = s, S = s.segment;
  const segments = SEGMENTS.map(([id, title], i) => ({ id, title, a: i * S, b: (i + 1) * S }));
  const seg = (id: string) => segments.find((x) => x.id === id)!;
  const store = new Store(createProject({ w, h, fps, duration: segments.length * S, bpm: 120 }));
  const run = (commands: Cmd[]) => {
    const r = store.dispatch({ author: 'user', commands: commands as never });
    if (!r.ok) throw new Error(`сценарий: ${r.error.code}: ${r.error.message}`);
  };
  const t = (x: number) => ({ s: Math.round(x * 1000) / 1000 });
  const shot = (id: string, name: string, at: { a: number; b: number }, extra: Cmd = {}): Cmd =>
    ({ type: 'add_shot', id, name, start: t(at.a), end: t(at.b), camera: false, ...extra });
  const media = (id: string, source: string, params: Cmd = {}): Cmd =>
    ({ id, type: 'media', name: id, source: `media:${source}`, params: { space: 'frame', fit: 'fill', ...params } });
  const video = (id: string, file: string, rate: number, audio: boolean): Cmd =>
    ({ type: 'add_media', media: { id, name: `${id}.mp4`, file: `media/${file}`, kind: 'video', w, h, dur: videoSeconds, fps: rate, alpha: false, audio } });

  run([
    video('va', 'a.mp4', fps, true), video('vb', 'b.mp4', 30, false), video('vc', 'c.mp4', fps, false),
    { type: 'add_audio', clip: { id: 'music', name: 'music.wav', file: 'media/music.wav', role: 'music', offset: 0, gain: 0.8 } },
  ]);

  // 1 — просто видео со связанным звуком
  run([
    shot('s-video', 'Видео', seg('video')),
    { type: 'add_layer', shot: 's-video', layer: media('v1', 'va') },
    { type: 'add_audio', clip: { name: 'a video', file: 'media/a.mp4', role: 'sfx', offset: seg('video').a, dur: S, link: 's-video' } },
  ]);

  // 2 — разгон → замедление → стоп-кадр → реверс; звук «как пластинка»
  const tw = seg('timewarp');
  run([
    shot('s-warp', 'Время', tw),
    { type: 'add_layer', shot: 's-warp', layer: media('v2', 'va', { start: 1 }) },
    { type: 'set_keys', target: 'shots/s-warp/layers/v2/params/speed', keys: [
      { time: t(tw.a), v: 100, ease: 'linear' },
      { time: t(tw.a + S * 0.2), v: 320, ease: 'ease-in' },
      { time: t(tw.a + S * 0.4), v: 25, ease: 'hold' },
      { time: t(tw.a + S * 0.55), v: 0, ease: 'hold' },
      { time: t(tw.a + S * 0.7), v: -100, ease: 'linear' },
    ] },
    { type: 'add_audio', clip: { name: 'a warped', file: 'media/a.mp4', role: 'sfx', offset: tw.a, dur: S, link: 's-warp' } },
  ]);

  // 3 — вложенность: внутренняя 3D-сцена с видео, три копии с разным временем + три слоя того же файла
  run([
    { type: 'add_composition', id: 'inner', name: 'Внутренняя', kind: '3d', w, h, fps, duration: S, background: '#101820' },
    { type: 'add_local_layer', comp: 'inner', layer: { id: 'iv', type: 'media', name: 'B', source: 'media:vb', params: { space: 'frame', fit: 'fill', opacity: 0.85 } } },
    { type: 'add_local_layer', comp: 'inner', layer: { id: 'it', type: 'text3d', name: 'Текст', params: { text: 'ЗАГЛУШКА', size: 0.5, color: '#FFD9A8' } } },
    { type: 'add_local_layer', comp: 'inner', layer: { id: 'is', type: 'shape', name: 'Фигура', params: { kind: 'star', size: [h * 0.25, h * 0.25], fillColor: '#4C8DFF', position: [w * 0.3, h * 0.25, 0] } } },
    { type: 'add_composition', id: 'outer', name: 'Внешняя', kind: '2d', w, h, fps, duration: S, background: '#000000' },
    ...([[-0.25, 0.25, 100, 0], [0.25, 0.25, -100, S], [-0.25, -0.25, 0, S / 2]] as const).map(([x, y, speed, start], i) => ({
      type: 'add_local_layer', comp: 'outer',
      layer: { id: `n${i}`, type: 'comp', name: `копия ${i + 1}`, source: 'comp:inner', params: { position: [w * x, h * y, 0], scale: 0.45, speed, start } },
    })),
    ...[0, 1, 2].map((i) => ({
      type: 'add_local_layer', comp: 'outer',
      layer: { id: `d${i}`, type: 'media', name: `B ${i + 1}`, source: 'media:vb', params: { space: 'frame', fit: 'fit', scale: 0.3, position: [w * 0.3, h * (0.3 - 0.3 * i), 0], start: 1 + i * 1.7 } },
    })),
  ]);
  run([shot('s-nest', 'Вложенность', seg('nested'), { comp: 'outer' })]);

  // 4 — эффекты: кеинг поверх видео, свечение, искажение, эхо, пост шота
  run([
    shot('s-fx', 'Эффекты', seg('fx'), { camera: true }),
    { type: 'add_layer', shot: 's-fx', layer: media('v4', 'va', { start: 2 }) },
    { type: 'add_layer', shot: 's-fx', layer: media('k4', 'vc', { fit: 'fit', scale: 0.8 }) },
    { type: 'add_stack', target: 'shots/s-fx/layers/k4', item: { type: 'chromaKey' } },
    { type: 'add_stack', target: 'shots/s-fx/layers/k4', item: { type: 'echo', params: { copies: 4, delay: 0.08 } } },
    { type: 'add_layer', shot: 's-fx', layer: { id: 'title', type: 'text3d', name: 'Заголовок', params: { text: 'ПРОВЕРКА', size: 0.55, color: '#FFFFFF' } } },
    { type: 'add_stack', target: 'shots/s-fx/layers/title', item: { type: 'reveal', params: { range: 'letter', duration: 0.4, stagger: 0.05, fromBlur: 1 } } },
    { type: 'add_stack', target: 'shots/s-fx/layers/title', item: { type: 'deepGlow' } },
    { type: 'add_stack', target: 'shots/s-fx', item: { type: 'bloom', params: { intensity: 0.6, threshold: 0.6 } } },
    { type: 'add_stack', target: 'shots/s-fx', item: { type: 'displace', params: { amount: 0.05 } } },
    { type: 'add_stack', target: 'shots/s-fx', item: { type: 'chromatic', params: { amount: 0.4 } } },
    { type: 'add_stack', target: 'shots/s-fx', item: { type: 'blur', params: { amount: 0.1, falloff: 0.8 } } },
    { type: 'add_stack', target: 'shots/s-fx', item: { type: 'grade', params: { contrast: 1.15, saturation: 1.2 } } },
    { type: 'add_stack', target: 'shots/s-fx', item: { type: 'grain', params: { amount: 0.15 } } },
    { type: 'add_stack', target: 'shots/s-fx', item: { type: 'vignette', params: { amount: 0.4 } } },
  ]);

  // 5 — частицы: постоянный поток + вспышки на долю
  const emitter = (shotId: string, id: string, rate: number): Cmd[] => [
    { type: 'add_layer', shot: shotId, layer: { id, type: 'emitter', name: id, params: { prewarm: 2 } } },
    { type: 'add_stack', target: `shots/${shotId}/layers/${id}`, item: { type: 'spawnRate', params: { rate } } },
    { type: 'add_stack', target: `shots/${shotId}/layers/${id}`, item: { type: 'shape', params: { kind: 'box', size: [8, 4.5, 3] } } },
    { type: 'add_stack', target: `shots/${shotId}/layers/${id}`, item: { type: 'init', params: { life: 3, speed: 0.4, spread: 180, size: 0.02, color: '#BFD4FF' } } },
    { type: 'add_stack', target: `shots/${shotId}/layers/${id}`, item: { type: 'curl', params: { strength: 1, scale: 1 } } },
    { type: 'add_stack', target: `shots/${shotId}/layers/${id}`, item: { type: 'overLife', params: { sizeEnd: 0.3, fadeIn: 0.2, fadeOut: 0.5 } } },
  ];
  run([
    shot('s-part', 'Частицы', seg('particles'), { camera: true }),
    ...emitter('s-part', 'stream', s.particleRate),
    { type: 'add_layer', shot: 's-part', layer: { id: 'burst', type: 'emitter', name: 'Вспышки' } },
    { type: 'add_stack', target: 'shots/s-part/layers/burst', item: { type: 'spawnBurst', params: { count: 2000, on: 'beat' } } },
    { type: 'add_stack', target: 'shots/s-part/layers/burst', item: { type: 'init', params: { life: 1, speed: 3, spread: 180, size: 0.025, color: '#FFB36B' } } },
    { type: 'add_stack', target: 'shots/s-part/layers/burst', item: { type: 'gravity', params: { strength: -3 } } },
    { type: 'add_stack', target: 'shots/s-part/layers/burst', item: { type: 'render', params: { mode: 'streak', stretch: 1.2 } } },
  ]);

  // 6 — HLAE: импорт той же командой, что из интерфейса, плюс 3D-объект с окклюзией по глубине
  const plan = await scanRecording(take, { projectFps: fps });
  const found = plan.takes[0];
  if (!found) throw new Error('синтетическая запись не распозналась');
  const imp = takeImportCommands(store.doc, found, { at: seg('hlae').a, track: store.doc.videoTracks[0]!.id });
  run(imp.commands as Cmd[]);
  const comp = store.doc.compositions.find((c) => c.id === store.doc.shots.find((x) => x.id === imp.shot)!.comp)!;
  const depthLayer = comp.layers.find((l) => l.params.role?.value === 'depth')!;
  const depth = store.doc.media.find((m) => `media:${m.id}` === depthLayer.source)!;
  run([
    { type: 'set_media_source', media: depth.id, depthMode: depth.depth!.mode, depthScale: depth.depth!.scale },
    { type: 'add_local_layer', comp: comp.id, layer: { id: 'anchored', type: 'text3d', name: 'Объект', params: { text: 'ОПОРА', size: 2, color: '#7CFF9B', position: [0, 0, -6] } } },
    { type: 'add_stack', target: `compositions/${comp.id}/layers/anchored`, item: { type: 'hlaeOcclusion', params: { reference: depthLayer.id } } },
  ]);

  // 7 — всё сразу: запись снизу, вложенные сцены экраном, частицы и реверс видео сверху
  const c = seg('combined');
  run([
    { type: 'add_video_track', track: { id: 'vt2', name: 'V2' } },
    { type: 'add_video_track', track: { id: 'vt3', name: 'V3' } },
    shot('s-all1', 'HLAE', c, { comp: comp.id }),
    shot('s-all2', 'Вложенность', c, { comp: 'outer', track: 'vt2' }),
    { type: 'set_param', target: 'shots/s-all2/params/opacity', value: 0.6 },
    { type: 'set_param', target: 'shots/s-all2/params/blend', value: 'screen' },
    shot('s-all3', 'Частицы и реверс', c, { track: 'vt3', camera: true }),
    { type: 'add_layer', shot: 's-all3', layer: media('v7', 'va', { fit: 'fit', scale: 0.35, position: [w * 0.3, -h * 0.3, 0], start: S, speed: -100 }) },
    ...emitter('s-all3', 'dust', Math.round(s.particleRate / 3)),
    { type: 'add_stack', target: 'shots/s-all3', item: { type: 'bloom' } },
  ]);

  await saveProject(projectDir, store.doc, 0);
  return { doc: store.doc, segments };
}

/** Отпечаток: документ без абсолютных путей этой машины + длина отрезков и версия генератора. */
function fingerprint(doc: ProjectDoc, root: string, spec: ScenarioSpec) {
  const plain = JSON.stringify(doc).split(JSON.stringify(root).slice(1, -1)).join('<root>').replace(/\\\\/g, '/');
  return createHash('sha256').update(JSON.stringify({ v: SCENARIO_VERSION, spec })).update(plain).digest('hex').slice(0, 16);
}

/** Собрать сценарий в root (повторный вызов с теми же настройками берёт готовое). */
export async function buildScenario(root: string, spec: ScenarioSpec, log: (s: string) => void = () => {}): Promise<Scenario> {
  const manifest = path.join(root, 'manifest.json');
  const stamp = JSON.stringify({ v: SCENARIO_VERSION, spec });
  try {
    const m = JSON.parse(await fs.readFile(manifest, 'utf8')) as { stamp: string; scenario: Scenario };
    if (m.stamp === stamp) { await fs.access(path.join(m.scenario.project, 'project.json')); log('материалы уже есть — беру готовые'); return m.scenario; }
  } catch { /* собираем заново */ }
  await fs.rm(root, { recursive: true, force: true });
  const project = path.join(root, 'project'), mediaDir = path.join(project, 'media');
  await fs.mkdir(mediaDir, { recursive: true });
  const videoSeconds = Math.ceil(spec.segment * 3 + 6);
  log('видео (FFmpeg)…');
  await makeVideos(mediaDir, spec, videoSeconds);
  await fs.writeFile(path.join(mediaDir, 'music.wav'), makeMusic(spec.segment * SEGMENTS.length));
  log('HLAE-запись…');
  const take = await makeHlae(path.join(root, 'hlae'), spec);
  log('документ…');
  const { doc, segments } = await makeDoc(project, take, spec, videoSeconds);
  const scenario: Scenario = { spec, project, segments, duration: doc.comp.duration, fingerprint: fingerprint(doc, root, spec) };
  await fs.writeFile(manifest, JSON.stringify({ stamp, scenario }, null, 2));
  return scenario;
}
