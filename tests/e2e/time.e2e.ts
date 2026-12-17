/**
 * Этап 18: «Время». Тестовое видео 30 к/с — номер кадра в яркости (кадр k → серый 4k), в звуке тон 1 кГц на 0,5…1,0 с файла.
 * Критерий: ремап и скорость дают один и тот же кадр экспорта для одной кривой; реверс и стоп-кадр — точные кадры
 * источника; звук видео при 50 % — вдвое длиннее и на октаву ниже; слоумо шота замедляет частицы и камеру,
 * а триггер на бочку остаётся на месте.
 */
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { timePresetCommands } from '../../src/app/renderer/time-presets.js';
import { createProject } from '../../src/core/defaults.js';
import type { ProjectDoc } from '../../src/core/schema.js';
import { Store } from '../../src/core/store.js';
import { resolveFfmpeg } from '../../src/node/export.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, out, webglOk } from './launch.js';

let gl = true;
let app: ElectronApplication, page: Page, dir: string, src: string, work: string;
const ffmpeg = resolveFfmpeg();
const FPS = 60;

const withModel = <T,>(fn: string) => page.evaluate(`(async (m) => { ${fn} })(window.__innerlight)`) as Promise<T>;
const until = async (fn: string, ms = 60000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await withModel<boolean>(`return !!(${fn});`)) return; await page.waitForTimeout(100); }
  throw new Error(`не дождался: ${fn}`);
};
const dispatch = async (cmds: unknown[], label: string) => {
  const ok = await withModel<boolean>(`return m.dispatch(${JSON.stringify(cmds)}, ${JSON.stringify(label)});`);
  if (!ok) throw new Error(`команда не прошла: ${label} — ${await withModel<string>('return String(m.error ?? m.status ?? "")')}`);
};
const frame = (t: number) => page.evaluate(`window.__frame(${t}, 320)`) as Promise<string>;
async function pixel(png: string, fx: number, fy: number): Promise<[number, number, number]> {
  return page.evaluate(`(async () => {
    const i = new Image(); i.src = 'data:image/png;base64,${png}'; await i.decode();
    const c = new OffscreenCanvas(i.width, i.height), g = c.getContext('2d'); g.drawImage(i, 0, 0);
    const d = g.getImageData(Math.round(i.width * ${fx}) - 2, Math.round(i.height * ${fy}) - 2, 5, 5).data;
    const s = [0, 0, 0]; for (let k = 0; k < d.length; k += 4) for (let j = 0; j < 3; j++) s[j] += d[k + j];
    return s.map((x) => Math.round(x / 25));
  })()`) as Promise<[number, number, number]>;
}
/** PSNR двух кадров (дБ). */
async function psnr(a: string, b: string): Promise<number> {
  return page.evaluate(`(async () => {
    const load = async (s) => { const i = new Image(); i.src = 'data:image/png;base64,' + s; await i.decode();
      const c = new OffscreenCanvas(i.width, i.height), g = c.getContext('2d'); g.drawImage(i, 0, 0); return g.getImageData(0, 0, i.width, i.height).data; };
    const x = await load('${a}'), y = await load('${b}');
    let se = 0, n = 0;
    for (let k = 0; k < x.length; k += 4) for (let j = 0; j < 3; j++) { const d = x[k + j] - y[k + j]; se += d * d; n++; }
    return se === 0 ? 99 : 10 * Math.log10((255 * 255) / (se / n));
  })()`) as Promise<number>;
}
const index = async (t: number) => Math.round((await pixel(await frame(t), 0.5, 0.5))[1] / 4);
function ff(args: string[]) {
  const r = spawnSync(ffmpeg, ['-v', 'error', '-y', ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
}
function pcm(file: string): Float32Array {
  const r = spawnSync(ffmpeg, ['-v', 'error', '-i', file, '-f', 'f32le', '-ac', '1', '-ar', '48000', '-'], { maxBuffer: 256 * 1024 * 1024 });
  return new Float32Array(r.stdout.buffer.slice(r.stdout.byteOffset, r.stdout.byteOffset + r.stdout.byteLength));
}
/** Номер кадра источника (по яркости) в центре каждого кадра PNG-секвенции. */
function sequenceIndices(folder: string): number[] {
  const r = spawnSync(ffmpeg, ['-v', 'error', '-start_number', '1', '-i', path.join(folder, 'frame_%05d.png'), '-vf', 'crop=1:1:160:90', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 64 * 1024 * 1024 });
  const px: number[] = [];
  for (let i = 0; i + 2 < r.stdout.length; i += 3) px.push(Math.round(r.stdout[i + 1]! / 4));
  return px;
}
async function exportRange(from: number, to: number, target: string) {
  const range = { in: { s: from }, out: { s: to } };
  if (JSON.stringify(await withModel('return m.doc.comp.range ?? null;')) !== JSON.stringify(range)) await dispatch([{ type: 'set_range', range }], 'отрезок');
  const dlg = page.getByRole('dialog', { name: 'Экспорт' });
  if (!(await dlg.count())) {
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+E' : 'Control+E');
    await dlg.waitFor();
  }
  await page.getByRole('combobox', { name: 'Что экспортировать' }).selectOption('range'); // диапазон — только по явному выбору
  await page.getByRole('combobox', { name: 'Формат' }).selectOption('png');
  await page.getByRole('combobox', { name: 'Размер', exact: true }).selectOption('1');
  await page.getByRole('combobox', { name: 'Motion blur' }).selectOption('1');
  await page.evaluate(`window.__exportStart(${JSON.stringify(target)})`);
  const err = await page.locator('.palette.export .err').count();
  if (err) throw new Error(await page.locator('.palette.export .err').textContent() ?? 'ошибка экспорта');
  await dlg.getByRole('button', { name: 'Закрыть' }).click();
}

// раскладка: warp 0…2,4 (кривая скорости) · slow 3…7 (50 %, звук связан) · rev 8…10 · frz 11…12 · scene 13…17 (камера, частицы, бочка)
const S = { warp: [0, 2.4], slow: [3, 7], rev: [8, 10], frz: [11, 12], scene: [13, 17] } as const;
const KICK = 13.6;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight время '));
  src = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight исходники '));
  work = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight out '));
  const video = path.join(src, 'номера кадров.mp4'), white = path.join(src, 'белый.png'), red = path.join(src, 'красный.png'), silence = path.join(src, 'тишина.wav');
  ff(['-f', 'lavfi', '-i', 'color=c=black:s=160x90:r=30:d=2', '-f', 'lavfi', '-i', "aevalsrc='if(between(t,0.5,1),0.8*sin(2*PI*1000*t),0)':s=48000:d=2",
    '-vf', "format=gbrp,geq=r='N*4':g='N*4':b='N*4'", '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '0', '-c:a', 'aac', '-b:a', '192k', '-shortest', video]);
  ff(['-f', 'lavfi', '-i', 'color=c=white:s=64x64', '-frames:v', '1', white]);
  ff(['-f', 'lavfi', '-i', 'color=c=red:s=64x64', '-frames:v', '1', red]);
  ff(['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-t', '1', silence]);

  const st = new Store(createProject({ duration: 18, fps: FPS, w: 320, h: 180, bpm: 120 }));
  const V = { kind: 'video', w: 160, h: 90, dur: 2, fps: 30, alpha: false, audio: true };
  const I = { kind: 'image', w: 64, h: 64, dur: null, fps: null, alpha: false, audio: false };
  const vid = (id: string, extra: Record<string, unknown> = {}) => [
    { type: 'add_shot', id, name: id, start: { s: S[id as keyof typeof S][0] }, end: { s: S[id as keyof typeof S][1] }, camera: false },
    { type: 'add_layer', shot: id, layer: { id: `v${id}`, type: 'media', name: 'видео', source: 'media:vid', params: extra } },
  ];
  const r = st.dispatch({ author: 'user', commands: [
    { type: 'add_media', media: { id: 'vid', name: 'номера кадров.mp4', file: video, ...V } },
    { type: 'add_media', media: { id: 'white', name: 'белый.png', file: white, ...I } },
    { type: 'add_media', media: { id: 'red', name: 'красный.png', file: red, ...I } },
    ...vid('warp'),
    { type: 'set_keys', target: 'shots/warp/layers/vwarp/params/speed', keys: [{ time: { s: 0 }, v: 100, ease: 'linear' }, { time: { s: 2.4 }, v: 60, ease: 'linear' }] },
    ...vid('slow', { speed: 50 }),
    { type: 'add_audio', clip: { id: 'va', name: 'номера кадров', file: video, role: 'sfx', offset: 3, dur: 2, link: 'slow' } },
    ...vid('rev'),
    ...vid('frz'),
    // сцена: камера едет по x, белый квадрат стоит в центре сцены, частицы, красная вспышка на бочку (в углу кадра)
    { type: 'add_shot', id: 'scene', name: 'Сцена', start: { s: 13 }, end: { s: 17 } },
    { type: 'add_layer', shot: 'scene', layer: { id: 'sq', type: 'media', name: 'квадрат', source: 'media:white', params: { space: 'scene', scale: 0.5 } } },
    { type: 'add_layer', shot: 'scene', layer: { id: 'em', type: 'emitter', name: 'Искры', params: { position: [0, -1, 0] } } },
    { type: 'add_stack', target: 'shots/scene/layers/em', item: { id: 'rate', type: 'spawnRate', params: { rate: 60 } } },
    { type: 'add_stack', target: 'shots/scene/layers/em', item: { id: 'init', type: 'init', params: { life: 10, speed: 0.6, lifeVar: 0 } } },
    { type: 'add_layer', shot: 'scene', layer: { id: 'flash', type: 'media', name: 'вспышка', source: 'media:red', params: { position: [-120, 60, 0], opacity: 0 } } },
    { type: 'add_behavior', target: 'shots/scene/layers/flash/params/opacity', behavior: { type: 'trigger', params: { source: 'kick', track: 'kick', amount: 1, attack: 0, release: 0.15 } } },
    { type: 'add_audio', clip: { id: 'kick', name: 'бочка', file: silence, role: 'music', offset: KICK - 0.5 } },
    { type: 'set_analysis', clip: 'kick', analysis: { bpm: 120, downbeat: 0, beatsPerBar: 4, onsets: { kick: [0.5], snare: [], hat: [] }, sections: [] } },
  ] as never });
  if (!r.ok) throw new Error(r.error.message);
  const cam = st.doc.shots.find((s) => s.id === 'scene')!.layers.find((l) => l.type === 'camera')!.id;
  const k = st.dispatch({ author: 'user', commands: [
    { type: 'set_keys', target: `shots/scene/layers/${cam}/params/position`, keys: [{ time: { s: 13 }, v: [-1.5, 0, 5], ease: 'linear' }, { time: { s: 17 }, v: [1.5, 0, 5], ease: 'linear' }] },
    { type: 'set_param', target: `shots/scene/layers/${cam}/params/useTarget`, value: false },
  ] as never });
  if (!k.ok) throw new Error(k.error.message);
  await saveProject(dir, st.doc, 0);
  await fs.mkdir(out, { recursive: true });
  ({ app, page } = await launch(dir));
  gl = await webglOk(page);
  await until('m.doc && m.doc.shots.length === 5');
}, 120000);

afterAll(async () => {
  await app?.close();
  for (const d of [dir, src, work]) await fs.rm(d, { recursive: true, force: true }).catch(() => {});
});

describe('этап 18: время', () => {
  it('скорость с кривой и тот же ремап — одинаковые кадры экспорта; кадр = интеграл скорости', async () => {
    if (!gl) return;
    const [a, b] = S.warp;
    await exportRange(a, b, path.join(work, 'speed'));
    const speed = sequenceIndices(path.join(work, 'speed'));
    expect(speed).toHaveLength(Math.round((b - a) * FPS));
    // скорость 100 → 60 % линейно: момент файла = u − 0,4·u²/(2·2,4)
    const wrong: string[] = [];
    speed.forEach((got, i) => {
      const u = i / FPS, x = 30 * (u - (0.4 * u * u) / (2 * (b - a)));
      if (Math.abs(x - Math.round(x)) > 0.02 && got !== Math.floor(x)) wrong.push(`${i}: ${got}≠${Math.floor(x)}`);
    });
    expect(wrong).toEqual([]);

    await dispatch([{ type: 'set_time_mode', target: 'shots/warp/layers/vwarp', mode: 'remap' }], 'в ремап');
    expect(await withModel<string>('return m.doc.shots.find((s) => s.id === "warp").layers[0].params.timeMode.value;')).toBe('remap');
    await exportRange(a, b, path.join(work, 'remap'));
    const remap = sequenceIndices(path.join(work, 'remap'));
    const diff = remap.flatMap((x, i) => (x === speed[i] ? [] : [`${i}: ремап ${x}, скорость ${speed[i]}`]));
    expect(diff).toEqual([]);
  }, 600000);

  it('реверс и стоп-кадр (пресеты) — точные кадры источника', async () => {
    if (!gl) return;
    const doc = await withModel<ProjectDoc>('return m.doc;');
    await dispatch(timePresetCommands(doc, 'shots/rev/layers/vrev', 'reverse', 9)!, 'реверс');
    await dispatch(timePresetCommands(await withModel<ProjectDoc>('return m.doc;'), 'shots/frz/layers/vfrz', 'freeze', 11.5)!, 'стоп-кадр');
    const start = await withModel<number>('return m.doc.shots.find((s) => s.id === "rev").layers[0].params.start.value;');
    expect(start).toBeCloseTo(2, 1);
    for (const k of [0, 1, 17, 60, 100, 118]) {
      const t = S.rev[0] + (k + 0.5) / FPS;
      const want = Math.max(0, Math.min(59, Math.floor(30 * (start - (k + 0.5) / FPS))));
      expect(await index(t), `реверс, кадр ${k}`).toBe(want);
    }
    // до плейхеда — обычный ход, после — стоит кадр 15 (0,5 с файла)
    expect(await index(11.25 + 0.5 / FPS)).toBe(7);
    for (const t of [11.52, 11.7, 11.95]) expect(await index(t), `стоп-кадр в ${t}`).toBe(15);
  }, 120000);

  it('звук видео при 50 %: вдвое длиннее и на октаву ниже; картинка — каждый кадр дважды по два', async () => {
    if (!gl) return;
    const [a, b] = S.slow;
    await exportRange(a, b, path.join(work, 'slow'));
    const idx = sequenceIndices(path.join(work, 'slow'));
    expect(idx).toHaveLength(Math.round((b - a) * FPS));
    const wrong = idx.flatMap((got, i) => (got === Math.floor(i / 4 + 1e-6) ? [] : [`${i}: ${got}`]));
    expect(wrong).toEqual([]);
    const x = pcm(path.join(work, 'slow', 'audio.wav')), sr = 48000;
    const loud = (v: number) => Math.abs(v) > 0.2;
    const first = x.findIndex(loud) / sr, last = (x.length - 1 - [...x].reverse().findIndex(loud)) / sr;
    // тон 0,5…1,0 с файла → 1,0…2,0 с отрезка: вдвое длиннее
    expect(first).toBeCloseTo(1.0, 1);
    expect(last).toBeCloseTo(2.0, 1);
    expect(last - first).toBeGreaterThan(0.95);
    expect(last - first).toBeLessThan(1.05);
    // 1 кГц → 500 Гц: 1000 пересечений нуля в секунду
    let n = 0;
    for (let i = Math.round(1.2 * sr) + 1; i < Math.round(1.8 * sr); i++) if ((x[i - 1]! < 0) !== (x[i]! < 0)) n++;
    expect(n / 0.6).toBeGreaterThan(985);
    expect(n / 0.6).toBeLessThan(1015);
  }, 600000);

  it('слоумо шота замедляет камеру и частицы, а вспышка на бочку остаётся в своём моменте', async () => {
    if (!gl) return;
    const red = async (t: number) => { const c = await pixel(await frame(t), 0.125, 0.167); return c[0] - c[1]; };
    const norm14 = await frame(14), norm15 = await frame(15);
    expect(await red(KICK + 0.03), 'без слоумо вспышка на бочке').toBeGreaterThan(150);
    expect(await red(KICK - 0.1)).toBeLessThan(30);

    await dispatch([{ type: 'set_param', target: 'shots/scene/params/speed', value: 50 }], 'слоумо');
    const slow15 = await frame(15);
    await fs.writeFile(path.join(out, 'time-slowmo-15.png'), Buffer.from(slow15, 'base64'));
    await fs.writeFile(path.join(out, 'time-normal-14.png'), Buffer.from(norm14, 'base64'));
    // через 2 с реального времени при 50 % сцена там же, где без слоумо через 1 с: камера и частицы
    const same = await psnr(slow15, norm14), moved = await psnr(slow15, norm15);
    expect(same, `слоумо 15 с ≈ обычный 14 с: ${same.toFixed(1)} дБ`).toBeGreaterThan(28);
    expect(moved, `и не похож на обычный 15 с: ${moved.toFixed(1)} дБ`).toBeLessThan(same - 6);
    // вспышка — в реальный момент удара, а не в момент сцены (иначе была бы в 16 с)
    expect(await red(KICK + 0.03), 'в слоумо вспышка на бочке').toBeGreaterThan(150);
    expect(await red(13 + 2 * (KICK - 13) + 0.03), 'не уехала вслед за сценой').toBeLessThan(30);
  }, 120000);
});
