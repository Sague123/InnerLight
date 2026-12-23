/**
 * Чтения кадров записи при ramp, стоп-кадре и реверсе (300 fps → 60): читаются ровно те кадры, что показывает клип
 * (плюс пара вперёд), каждый один раз, не больше восьми сразу; seek и быстрые прыжки показывают нужный кадр;
 * экспорт берёт ровно свои кадры. Запись синтетическая, три цветовых прохода, глубина EXR и камера.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MediaTextures } from '../../src/app/renderer/render/media.js';
import { createProject } from '../../src/core/defaults.js';
import { evaluate } from '../../src/core/evaluate.js';
import { takeImportCommands } from '../../src/core/hlae/import.js';
import type { ProjectDoc } from '../../src/core/schema.js';
import { Store } from '../../src/core/store.js';
import { loadCamTrack, sequenceFileName } from '../../src/core/take.js';
import { scanRecording } from '../../src/node/hlae/scan.js';
import { saveProject } from '../../src/node/project-file.js';
import { resolveFfmpeg } from '../../src/node/export.js';
import { makeTake } from '../hlae/synth/make.js';
import { spawnSync } from 'node:child_process';
import { launch, webglOk } from './launch.js';

const FPS = 60, N = 120, W = 320, H = 180;
const pngRgba = (png: Buffer) => new Uint8Array(spawnSync(resolveFfmpeg(), ['-v', 'error', '-i', 'pipe:0', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'], { input: png, maxBuffer: 64 << 20 }).stdout);
let app: ElectronApplication, page: Page, dir: string, work: string, doc: ProjectDoc, gl = true;
/** Кадры записи, которые клип показывает в кадре n: «папка/имя файла». Отображение времени — то же evaluate, что у экспорта. */
const wanted: string[][] = [];
const indices: number[][] = [];

beforeAll(async () => {
  work = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight prefetch '));
  const take = path.join(work, 'take0000');
  await makeTake(take, {
    fps: 300, frames: 600, w: 96, h: 54,
    streams: {
      normal: { kind: 'beauty', as: 'tga' }, particlesBlack: { kind: 'particlesBlack', as: 'tga' }, particlesWhite: { kind: 'particlesWhite', as: 'tga' },
      depth: { kind: 'depth', as: 'exr' },
    },
  });
  const store = new Store(createProject({ duration: 2, fps: FPS, w: W, h: H, bpm: 120 }));
  const run = (commands: unknown[]) => { const r = store.dispatch({ author: 'user', commands: commands as never }); if (!r.ok) throw new Error(r.error.message); };
  const plan = await scanRecording(take, { projectFps: FPS });
  const imp = takeImportCommands(store.doc, plan.takes[0]!, { at: 0, track: store.doc.videoTracks[0]!.id });
  run(imp.commands);
  const comp = store.doc.compositions[0]!;
  const depthLayer = comp.layers.find((l) => l.params.role?.value === 'depth')!;
  const depth = store.doc.media.find((m) => `media:${m.id}` === depthLayer.source)!;
  run([
    { type: 'set_media_source', media: depth.id, depthMode: depth.depth!.mode, depthScale: depth.depth!.scale },
    { type: 'add_local_layer', comp: comp.id, layer: { id: 'anchored', type: 'text3d', name: 'Объект', params: { text: 'ОПОРА', size: 2, color: '#7CFF9B', position: [0, 0, -6] } } },
    { type: 'add_stack', target: `compositions/${comp.id}/layers/anchored`, item: { type: 'hlaeOcclusion', params: { reference: depthLayer.id } } },
    // запись вложенным слоем с переменной скоростью: разгон 100→300 %, стоп-кадр, реверс, дальше как было
    { type: 'remove_shot', shot: imp.shot },
    { type: 'add_shot', id: 'warp', name: 'Время', start: { s: 0 }, end: { s: 2 } },
    { type: 'add_layer', shot: 'warp', layer: { id: 'take', type: 'comp', name: 'Запись', source: `comp:${comp.id}`, params: { scale: W / 96 } } },
    { type: 'set_keys', target: 'shots/warp/layers/take/params/speed', keys: [
      { time: { s: 0 }, v: 100 }, { time: { s: 0.5 }, v: 300, ease: 'hold' }, { time: { s: 32 / FPS }, v: 0, ease: 'hold' },
      { time: { s: 0.8 }, v: -100, ease: 'hold' }, { time: { s: 1.2 }, v: 100, ease: 'hold' },
    ] },
  ]);
  doc = store.doc;
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight prefetch project '));
  await saveProject(dir, doc, 0);

  // трек камеры нужен и здесь: по нему считается кадр глубины
  for (const m of doc.media) if (m.kind === 'camtrack') loadCamTrack(m, await fs.readFile(m.file, 'utf8'));
  const media = new MediaTextures({} as never, dir);
  for (let n = 0; n <= N; n++) {
    const frame = evaluate(doc, n / FPS);
    const wants = media.sequenceWants(doc, frame.tracks.flatMap((x) => x.shots));
    wanted[n] = wants.map((w) => `${w.m.file}/${sequenceFileName(w.m.seq!.pattern, w.m.seq!.first + w.k)}`);
    indices[n] = wants.filter((w) => !w.depth).map((w) => w.k);
  }

  ({ app, page } = await launch(dir));
  gl = await webglOk(page);
  await page.waitForFunction(() => !!(window as any).__innerlight?.doc);
  await page.evaluate(() => {
    const m = (window as any).__innerlight, w = window as any;
    m.setPreviewQuality('full');
    const media = m.media, api = media.api;
    w.__reads = { names: [], flying: 0, max: 0 };
    const count = async (name: string, read: () => Promise<unknown>) => {
      const r = w.__reads;
      r.names.push(name);
      r.max = Math.max(r.max, ++r.flying);
      try { return await read(); } finally { r.flying--; }
    };
    media.api = { ...api,
      mediaSeqFrame: (d: string, f: string, n: string) => count(`${f}/${n}`, () => api.mediaSeqFrame(d, f, n)),
      hlaeDepthFrame: (d: string, f: string, n: string, c: string) => count(`${f}/${n}`, () => api.hlaeDepthFrame(d, f, n, c)) };
  });
}, 300000);

afterAll(async () => {
  await app?.close();
  await fs.rm(work, { recursive: true, force: true });
  await fs.rm(dir, { recursive: true, force: true });
});

/** Дождаться нужного кадра в превью. */
const settle = (t: number) => page.evaluate(async (t) => {
  const m = (window as any).__innerlight;
  m.pause(); m.seek(t, { free: true });
  const t0 = performance.now();
  do { await new Promise((r) => setTimeout(r, 10)); m.renderNow(); } while ((m.media.stale || (window as any).__reads.flying) && performance.now() - t0 < 30000);
  return !m.media.stale;
}, t);
/** Пустой кэш кадров и счётчики с нуля. */
const reset = () => page.evaluate(async () => {
  const m = (window as any).__innerlight;
  await new Promise((r) => setTimeout(r, 200));
  const budget = m.media.seqCache.budget;
  m.media.setSeqBudget(0, 0); m.media.setSeqBudget(budget);
  Object.assign((window as any).__reads, { names: [], max: 0 });
});
const reads = () => page.evaluate(() => (window as any).__reads as { names: string[]; max: number; flying: number });
/** Кадр вьюпорта и точный кадр (как в экспорте) в одном размере. */
const pair = (t: number) => page.evaluate(async (t) => {
  const small = async (src: CanvasImageSource) => {
    const c = document.createElement('canvas');
    c.width = 80; c.height = 45;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(src, 0, 0, 80, 45);
    return [...g.getImageData(0, 0, 80, 45).data];
  };
  const b64 = await (window as any).__frame(t, 320) as string;
  const bmp = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: 'image/png' }));
  return { preview: await small(document.querySelector('[data-testid=viewport]') as HTMLCanvasElement), exact: await small(bmp) };
}, t);
const diff = (a: number[], b: number[]) => a.reduce((s, v, i) => s + Math.abs(v - b[i]!), 0) / a.length;

describe('чтения кадров записи при ramp, стоп-кадре и реверсе', () => {
  it('сценарий: разгон, стоп-кадр, реверс действительно есть', () => {
    const at = (n: number) => indices[n]![0]!;
    expect(at(29) - at(28)).toBeGreaterThan(10); // разгон: за кадр клипа — больше десяти кадров записи
    expect(at(40)).toBe(at(46)); // стоп-кадр
    expect(at(60)).toBeLessThan(at(50)); // реверс
    expect(indices[10]!.length).toBe(3); // три цветовых прохода
    expect(wanted[10]!.length).toBe(4); // и глубина
  });

  it('по кадрам подряд: читаются ровно показанные, каждый один раз, не больше восьми сразу', async () => {
    if (!gl) return;
    await settle(0);
    await reset();
    for (let n = 0; n < N; n++) expect(await settle(n / FPS)).toBe(true);
    // кадры момента 0 показаны перед очисткой кэша и остаются в нём — их заново не читают
    const r = await reads(), kept = new Set(wanted[0]), needed = new Set(wanted.slice(0, N).flat().filter((x) => !kept.has(x))), allowed = new Set(wanted.flat());
    expect(r.names.length).toBe(new Set(r.names).size);
    expect(r.names.filter((x) => !allowed.has(x))).toEqual([]);
    expect([...needed].filter((x) => !r.names.includes(x))).toEqual([]);
    expect(r.max).toBeLessThanOrEqual(8);
  }, 300000);

  it('воспроизведение: читаются только кадры сетки клипа, не больше восьми сразу', async () => {
    if (!gl) return;
    await settle(0);
    await reset();
    await page.evaluate(async () => {
      const m = (window as any).__innerlight;
      m.play();
      const t0 = performance.now();
      while (m.playing && performance.now() - t0 < 60000) await new Promise((r) => setTimeout(r, 20));
      m.pause();
    });
    await page.waitForFunction(() => !(window as any).__reads.flying);
    const r = await reads(), allowed = new Set(wanted.flat());
    expect(r.names.filter((x) => !allowed.has(x))).toEqual([]);
    expect(r.names.length).toBe(new Set(r.names).size);
    expect(r.names.length).toBeGreaterThan(8);
    expect(r.max).toBeLessThanOrEqual(8);
  }, 120000);

  it('прыжки: очередь не растёт, после остановки показан нужный кадр (как точный)', async () => {
    if (!gl) return;
    await reset();
    // быстрые прыжки без ожидания — старые заказы отменяются
    const queued = await page.evaluate(async () => {
      const m = (window as any).__innerlight;
      let max = 0;
      for (const t of [1.9, 0.1, 1.3, 0.6, 1.7, 0.3, 1.1, 0.9, 1.5, 0.2, 1.0, 0.45]) {
        m.seek(t, { free: true }); m.renderNow();
        max = Math.max(max, m.media.seqReads.queued);
        await new Promise((r) => setTimeout(r, 1));
      }
      return max;
    });
    expect(queued).toBeLessThanOrEqual(12); // не больше заказов одного показа: нынешний кадр и два вперёд
    expect((await reads()).max).toBeLessThanOrEqual(8);
    for (const t of [25 / FPS, 40 / FPS, 66 / FPS, 100 / FPS]) {
      expect(await settle(t)).toBe(true);
      const p = await pair(t);
      expect(diff(p.preview, p.exact)).toBeLessThan(4);
    }
    // контроль чувствительности: соседний по времени точный кадр отличается
    await settle(100 / FPS);
    expect(diff((await pair(100 / FPS)).preview, (await pair(40 / FPS)).exact)).toBeGreaterThan(4);
  }, 120000);

  it('экспорт PNG: все кадры, стоп-кадр одинаков, кадры равны точным', async () => {
    if (!gl) return;
    const out = path.join(work, 'png');
    const res = await page.evaluate(async ({ dir, out }) => (window as any).innerlight.startExport({ dir, out, format: 'png', scale: 1, mb: 1, shutter: 180 }), { dir, out });
    expect(res).toMatchObject({ ok: true });
    const files = (await fs.readdir(out)).filter((f) => f.endsWith('.png')).sort();
    expect(files.length).toBe(N);
    const png = async (n: number) => pngRgba(await fs.readFile(path.join(out, files[n]!)));
    expect(diff([...(await png(40))], [...(await png(46))])).toBeLessThan(0.01);
    for (const n of [25, 66, 100]) {
      const b64 = await page.evaluate(([t]) => (window as any).__frame(t, 320) as Promise<string>, [n / FPS]);
      expect(diff([...(await png(n))], [...pngRgba(Buffer.from(b64, 'base64'))])).toBeLessThan(0.5);
    }
  }, 600000);
});
