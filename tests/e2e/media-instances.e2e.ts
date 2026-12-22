/**
 * Один видеофайл в нескольких экземплярах с независимым временем: разгон, реверс, стоп-кадр, вложенная вложенность.
 * Номер кадра зашит в картинку двоичным штрихкодом (8 полос), поэтому чужой или соседний кадр виден точно, а не «по яркости».
 * Сверяются настоящие картинки: превью на паузе, пререндер, экспорт PNG — и ожидание из evaluate.
 */
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { evaluate, scenesOf } from '../../src/core/evaluate.js';
import { mediaOf, mediaTime, videoFrameIndex } from '../../src/core/media.js';
import type { ProjectDoc } from '../../src/core/schema.js';
import { Store } from '../../src/core/store.js';
import { resolveFfmpeg } from '../../src/node/export.js';
import { saveProject } from '../../src/node/project-file.js';
import { seekVideo } from '../../src/app/renderer/render/video-seek.js';
import { launch, out, webglOk } from './launch.js';

type Cmd = Record<string, unknown>;
const ffmpeg = resolveFfmpeg(), FPS = 20, SRC_FPS = 25, W = 640, H = 360;
let app: ElectronApplication, page: Page, dir: string, work: string, gl = true, doc: ProjectDoc;

const withModel = <T,>(fn: string) => page.evaluate(`(async (m) => { ${fn} })(window.__innerlight)`) as Promise<T>;
const ff = (args: string[]) => { const r = spawnSync(ffmpeg, ['-v', 'error', '-y', ...args], { encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); };

/** Клетки кадра: середины четырёх экземпляров, px от центра (y вверх). */
const CELLS: Record<string, [number, number]> = { ramp: [-160, 90], back: [160, 90], still: [-160, -90], deep: [160, -90] };
const speedKeys = (id: string, keys: [number, number][]): Cmd => ({ type: 'set_keys', target: `shots/host/layers/${id}/params/speed`, keys: keys.map(([s, v]) => ({ time: { s }, v })) });

function build(file: string, gif: string): ProjectDoc {
  const st = new Store(createProject({ duration: 5, fps: FPS, w: W, h: H }));
  const inst = (id: string, source: string, params: Cmd): Cmd => ({ type: 'add_layer', shot: 'host', layer: { id, type: 'comp', name: id, source, params: { position: [...CELLS[id]!, 0], end: 'hold', ...params } } });
  const r = st.dispatch({ author: 'user', commands: [
    { type: 'add_media', media: { id: 'v', name: 'номера', file, kind: 'video', w: 320, h: 180, dur: 6, fps: SRC_FPS, alpha: false, audio: false } },
    { type: 'add_composition', id: 'clip', name: 'Клип', kind: '2d', w: 320, h: 180, fps: FPS, duration: 6 },
    { type: 'add_local_layer', comp: 'clip', layer: { id: 'video', type: 'media', name: 'Видео', source: 'media:v', params: { fit: 'fill' } } },
    { type: 'add_composition', id: 'outer', name: 'Обёртка', kind: '2d', w: 320, h: 180, fps: FPS, duration: 6 },
    { type: 'add_local_layer', comp: 'outer', layer: { id: 'in', type: 'comp', name: 'Внутри', source: 'comp:clip', params: { speed: 200, start: 0.5 } } },
    { type: 'add_shot', id: 'host', name: 'Монтаж', start: { s: 0 }, end: { s: 4 }, camera: false },
    inst('ramp', 'comp:clip', {}), speedKeys('ramp', [[0, 40], [4, 220]]),
    inst('back', 'comp:clip', { speed: -100, start: 5 }),
    inst('still', 'comp:clip', { speed: 0, start: 1.7 }),
    inst('deep', 'comp:outer', { speed: 50 }),
    // второй клип: один GIF в двух местах со сдвигом на кадр и видео с эхом (в одном кадре нужны несколько кадров файла)
    { type: 'add_media', media: { id: 'g', name: 'ступени', file: gif, kind: 'gif', w: 64, h: 64, dur: 0.6, fps: null, alpha: true, audio: false } },
    { type: 'add_shot', id: 'mix', name: 'GIF и эхо', start: { s: 4 }, end: { s: 5 }, camera: false },
    { type: 'add_layer', shot: 'mix', layer: { id: 'g1', type: 'media', name: 'GIF 1', source: 'media:g', params: { position: [-160, 90, 0], end: 'loop' } } },
    { type: 'add_layer', shot: 'mix', layer: { id: 'g2', type: 'media', name: 'GIF 2', source: 'media:g', params: { position: [160, 90, 0], end: 'loop', start: 0.2 } } },
    { type: 'add_layer', shot: 'mix', layer: { id: 'e', type: 'media', name: 'Видео с эхом', source: 'media:v', params: { position: [0, -90, 0], start: 2 } } },
    { type: 'add_stack', target: 'shots/mix/layers/e', item: { id: 'echo', type: 'echo', params: { copies: 3, delay: 0.1, decay: 0.6, blend: 'add' } } },
  ] as never });
  if (!r.ok) throw new Error(r.error.message);
  return st.doc;
}

/** Какой кадр файла должен показывать каждый экземпляр в момент t. */
function expected(d: ProjectDoc, t: number): Record<string, number> {
  const res: Record<string, number> = {};
  for (const tr of evaluate(d, t).tracks) for (const s of tr.shots) for (const sc of scenesOf(s)) for (const l of sc.layers) {
    if (l.type !== 'media') continue;
    const m = mediaOf(d, l)!, at = mediaTime(m, l.params, l.time);
    if (at !== null) res[sc.id.split('/')[1]!] = videoFrameIndex(m, at);
  }
  return res;
}

/** Прочитать штрихкоды из картинки w×h (яркость в 0…255 построчно). */
function decode(gray: Uint8Array, w: number, h: number, cells = CELLS, size: [number, number] = [320, 180]): Record<string, number> {
  const res: Record<string, number> = {}, k = w / W;
  for (const [id, [cx, cy]] of Object.entries(cells)) {
    let n = 0;
    for (let b = 0; b < 8; b++) {
      const x = Math.round((W / 2 + cx + ((b + 0.5) / 8 - 0.5) * size[0]) * k), y = Math.round((H / 2 - cy) * k);
      if (gray[y * w + x]! > 110) n |= 1 << b;
    }
    res[id] = n;
  }
  return res;
}
const GRAB = `const grab = (src) => { const c = new OffscreenCanvas(${W}, ${H}), g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(src, 0, 0, ${W}, ${H}); const d = g.getImageData(0, 0, ${W}, ${H}).data; const o = []; for (let i = 0; i < d.length; i += 4) o.push(d[i]); return o; };`;
/** Превью на паузе: дождаться, пока все нужные кадры видео встали, и снять холст вьюпорта. */
const preview = async (t: number) => Uint8Array.from(await withModel<number[]>(`${GRAB}
  m.pause(); m.seek(${t}, { free: true });
  const end = performance.now() + 20000;
  do { await new Promise((r) => setTimeout(r, 60)); m.renderNow(); } while (m.media.stale && performance.now() < end);
  if (m.media.stale) throw new Error('кадры видео не встали');
  return grab(document.querySelector('[data-testid=viewport]'));`));

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight экземпляры '));
  work = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight out '));
  const file = path.join(work, 'штрихкод.mp4');
  ff(['-f', 'lavfi', '-i', `color=c=black:s=320x180:r=${SRC_FPS}:d=6`, '-vf', "format=gray,geq=lum='255*mod(floor(N/pow(2,floor(X/40))),2)'", '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '12', file]);
  const gif = path.join(work, 'ступени.gif');
  ff(['-f', 'lavfi', '-i', 'color=c=black:s=64x64:r=5:d=0.6', '-filter_complex', "format=gray,geq=lum='40+95*N',format=rgb24,split[a][b];[a]palettegen[p];[b][p]paletteuse=dither=none", '-loop', '0', gif]);
  doc = build(file, gif);
  await saveProject(dir, doc, 0);
  await fs.mkdir(out, { recursive: true });
  ({ app, page } = await launch(dir));
  gl = await webglOk(page);
  const end = Date.now() + 60000;
  while (Date.now() < end && !(await withModel<boolean>(`return !!m.doc && m.media.status(m.doc.media[0]) === 'ready';`))) await page.waitForTimeout(100);
}, 120000);
afterAll(async () => {
  await app?.close();
  for (const d of [dir, work]) await fs.rm(d, { recursive: true, force: true }).catch(() => {});
});

/** Снимки превью на паузе — потом сверяются с пререндером и экспортом точка в точку. */
const paused = new Map<number, Uint8Array>(), mixed = new Map<number, Uint8Array>();
/** Кадр GIF (0, 1, 2) в двух местах: по яркости и каким он должен быть. */
const steps = (g: Uint8Array) => [-160, 160].map((x) => Math.round((g[(H / 2 - 90) * W + W / 2 + x]! - 40) / 95));
const gifSteps = (t: number) => [0, 0.2].map((s) => Math.floor(((t - 4 + s) % 0.6) / 0.2 + 1e-6) % 3);
const TIMES = [0, 0.75, 1.5, 2.25, 3.05, 3.9];
describe('один файл, независимое время', () => {
  it('ожидание осмысленно: у экземпляров в один момент разные кадры, реверс убывает, стоп-кадр стоит', () => {
    const a = expected(doc, 1.5), b = expected(doc, 3.05);
    expect(new Set(Object.values(a)).size).toBe(4);
    expect(b.back!).toBeLessThan(a.back!);
    expect(b.still).toBe(a.still);
    expect(b.ramp! - a.ramp!).toBeGreaterThan(a.ramp! - expected(doc, 0).ramp!);
  });

  it('превью на паузе: каждый экземпляр — свой точный кадр, в любом порядке перемотки', async () => {
    if (!gl) return;
    for (const t of [2.25, 0.75, 3.9, 0, 3.05, 1.5]) { paused.set(t, await preview(t)); expect(decode(paused.get(t)!, W, H), `t=${t}`).toEqual(expected(doc, t)); }
    await page.screenshot({ path: path.join(out, 'instances-paused.png') });
    expect(await withModel<number>('return m.media.videos.decoders;')).toBeLessThanOrEqual(6);
    for (const t of [4.75, 4.1, 4.5]) { mixed.set(t, await preview(t)); expect(steps(mixed.get(t)!), `GIF ${t}`).toEqual(gifSteps(t)); }
  });

  it('декодер: сразу после чужой перемотки снимается свой кадр, а не прежний', async () => {
    const r = await withModel<{ n: number; wrong: string[] }>(`const seekVideo = ${seekVideo.toString()};
      const { url } = await window.innerlight.mediaPreview(m.project.dir, m.doc.media.find((x) => x.id === 'v').file, 'video', false);
      const v = document.createElement('video'); v.crossOrigin = 'anonymous'; v.muted = true;
      await new Promise((ok, bad) => { v.onloadeddata = ok; v.onerror = bad; v.src = url; });
      const g = new OffscreenCanvas(320, 180).getContext('2d', { willReadFrequently: true });
      const read = () => { g.drawImage(v, 0, 0, 320, 180); const d = g.getImageData(0, 90, 320, 1).data; let n = 0; for (let b = 0; b < 8; b++) if (d[(b * 40 + 20) * 4] > 128) n |= 1 << b; return n; };
      const tick = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); });
      const at = (i) => (i + 0.5) / ${SRC_FPS}, res = { n: 0, wrong: [] };
      for (let k = 0; k < 150; k++) {
        const a = (k * 37) % 140, i = (k * 53 + 20) % 140;
        v.currentTime = at(a);
        while (v.seeking) await tick(); // встал, а событие seeked ещё в очереди
        await seekVideo(v, at(i), 1 / ${SRC_FPS}, () => { const f = new VideoFrame(v), x = f.timestamp / 1e6; f.close(); return x; });
        res.n++; const got = read(); if (got !== i) res.wrong.push(a + ' → ' + i + ': ' + got);
      }
      return res;`);
    expect(r).toEqual({ n: 150, wrong: [] });
  }, 60000);

  it('пререндер и экспорт — те же кадры, что превью', async () => {
    if (!gl) return;
    await withModel(`m.startPrerender(); return null;`);
    const end = Date.now() + 100000;
    while (Date.now() < end && await withModel<boolean>('return !!m.prerender;')) await page.waitForTimeout(200);
    const target = path.join(work, 'seq');
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+E' : 'Control+E');
    const dlg = page.getByRole('dialog', { name: 'Экспорт' });
    await dlg.waitFor();
    await page.getByRole('combobox', { name: 'Формат' }).selectOption('png');
    await page.getByRole('combobox', { name: 'Размер', exact: true }).selectOption('1');
    await page.getByRole('combobox', { name: 'Motion blur' }).selectOption('1');
    await page.evaluate(`window.__exportStart(${JSON.stringify(target)})`);
    await dlg.getByRole('button', { name: 'Закрыть' }).click();
    const raw = spawnSync(ffmpeg, ['-v', 'error', '-start_number', '1', '-i', path.join(target, 'frame_%05d.png'), '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 512 * 1024 * 1024 }).stdout;
    expect(raw.length).toBe(W * H * FPS * 5);
    const wrong: string[] = [];
    const diff = { prerender: 0, export: 0 };
    const mean = (a: Uint8Array, b: Uint8Array) => { let s = 0; for (let p = 0; p < a.length; p++) s += Math.abs(a[p]! - b[p]!); return s / a.length; };
    for (let i = 0; i < FPS * 4; i++) {
      const want = JSON.stringify(expected(doc, i / FPS));
      const exp = raw.subarray(i * W * H, (i + 1) * W * H);
      if (JSON.stringify(decode(exp, W, H)) !== want) wrong.push(`экспорт ${i}`);
      const bmp = Uint8Array.from(await withModel<number[]>(`${GRAB} const b = m.cache.get(${i}); return b ? grab(b) : [];`));
      if (!bmp.length || JSON.stringify(decode(bmp, W, H)) !== want) wrong.push(`пререндер ${i}: ${bmp.length ? JSON.stringify(decode(bmp, W, H)) : 'нет'} ≠ ${want}`);
      if (TIMES.includes(i / FPS)) {
        diff.prerender = Math.max(diff.prerender, mean(paused.get(i / FPS)!, bmp));
        diff.export = Math.max(diff.export, mean(paused.get(i / FPS)!, exp));
      }
    }
    expect(wrong).toEqual([]);
    await fs.writeFile(path.join(out, 'instances-diff.json'), JSON.stringify(diff));
    // GIF и эхо: те же три пути
    for (const t of [4.1, 4.5, 4.75]) {
      const i = Math.round(t * FPS), pv = mixed.get(t)!, exp = raw.subarray(i * W * H, (i + 1) * W * H);
      const bmp = Uint8Array.from(await withModel<number[]>(`${GRAB} const b = m.cache.get(${i}); return b ? grab(b) : [];`));
      for (const [name, a] of [['превью', pv], ['пререндер', bmp], ['экспорт', exp]] as const) expect(steps(a), `${name} ${t}`).toEqual(gifSteps(t));
      expect(mean(pv, bmp)).toBeLessThan(0.5);
      expect(mean(pv, exp)).toBeLessThan(4);
    }
    expect(diff.prerender).toBeLessThan(0.5);
    expect(diff.export).toBeLessThan(4); // экспорт — оригинал в полном размере, превью — сжатый прокси в размере окна
  }, 240000);

  it('воспроизведение: у каждого экземпляра своё видео — кадры около своего времени, чужих нет; декодеров не больше предела', async () => {
    if (!gl) return;
    const got = await withModel<{ t: number; px: number[]; n: number }[]>(`${GRAB}
      m.cache.clear(); m.seek(0, { free: true }); m.renderNow(); m.play();
      const res = [], end = performance.now() + 5000;
      while (performance.now() < end && m.playing) {
        await new Promise((r) => setTimeout(r, 250));
        const t = m.time; m.renderNow();
        res.push({ t, px: grab(document.querySelector('[data-testid=viewport]')), n: m.media.videos.decoders });
      }
      m.pause(); return res;`);
    const late: Record<string, number[]> = {};
    for (const g of got.filter((x) => x.t < 3.9)) {
      expect(g.n).toBeLessThanOrEqual(6);
      const d = decode(Uint8Array.from(g.px), W, H), e = expected(doc, g.t);
      for (const id of Object.keys(CELLS)) (late[id] ??= []).push(d[id]! - e[id]!);
    }
    await fs.writeFile(path.join(out, 'instances-lag.json'), JSON.stringify(late));
    expect(got.length).toBeGreaterThan(5);
    // программная отрисовка даёт несколько кадров в секунду: допуск — полсекунды файла, но не чужой кадр
    for (const [id, d] of Object.entries(late)) for (const x of d.slice(2)) expect(Math.abs(x), id).toBeLessThanOrEqual(id === 'still' ? 0 : SRC_FPS * 0.6);
  }, 60000);

  it('повторное открытие проекта: те же экземпляры, тот же кадр', async () => {
    if (!gl) return;
    await app.close();
    ({ app, page } = await launch(dir));
    await webglOk(page);
    const end = Date.now() + 60000;
    while (Date.now() < end && !(await withModel<boolean>(`return !!m.doc && m.media.status(m.doc.media[0]) === 'ready';`))) await page.waitForTimeout(100);
    expect(decode(await preview(3.05), W, H)).toEqual(expected(doc, 3.05));
  }, 90000);
});
