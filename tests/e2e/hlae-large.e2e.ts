/**
 * P2.4, производительность: большая запись — 1800 кадров TGA 1920×1080 (300 fps, 6 с; 8,3 МБ кадр, 15 ГБ если бы кадры
 * были разными). Кадры — жёсткие ссылки на 8 разных файлов (цвет = номер кадра mod 8): чтение и загрузка на видеокарту
 * настоящие, диск — 66 МБ. Проверяется, что кэш кадров держит предел в БАЙТАХ при прокрутке, что показан нужный кадр,
 * и сколько это стоит по времени. Синтетика: реальный CS2 take не проверялся; цифры времени — эта машина (Linux,
 * программный WebGL), не обещание.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { ElectronApplication, Page } from 'playwright-core';
import { createProject } from '../../src/core/defaults.js';
import { evaluate, frameShot } from '../../src/core/evaluate.js';
import type { ProjectDoc } from '../../src/core/schema.js';
import { Store } from '../../src/core/store.js';
import { saveProject } from '../../src/node/project-file.js';
import { makeTake } from '../hlae/synth/make.js';
import { tga } from '../hlae/synth/writers.js';
import { launch, out, runAction, webglOk } from './launch.js';

const BW = 1920, BH = 1080, FRAMES = 1800, FRAME_BYTES = BW * BH * 4;
const PW = 320, PH = 180;
const shots = path.join(out, 'hlae-large');
const COLORS: [number, number, number][] = [[200, 30, 30], [30, 200, 30], [30, 30, 200], [200, 200, 30], [30, 200, 200], [200, 30, 200], [230, 230, 230], [120, 60, 20]];
let app: ElectronApplication, page: Page, root: string, gl = true;
const report: Record<string, unknown> = {};

const model = <T>(js: string) => page.evaluate(`(() => { const m = window.__innerlight; ${js} })()`) as Promise<T>;
const doc = async () => JSON.parse(await model<string>('return JSON.stringify(m.doc)')) as ProjectDoc;
const shown = (d: ProjectDoc, t: number) => {
  const shot = d.shots.find((s) => s.comp)!, comp = d.compositions[0]!;
  return frameShot(evaluate(d, t), shot.id)?.layers.find((l) => l.id === comp.sync!.display)?.frame?.index ?? null;
};
/** Показать момент t в превью и дождаться кадра; цвет центра кадра и сколько держит кэш. */
const show = (t: number) => model<Promise<{ ms: number; rgb: number[]; bytes: number; size: number }>>(`
  return (async () => {
    const t0 = performance.now();
    m.pause(); m.seek(${t}, { free: true });
    const end = performance.now() + 30000;
    do { await new Promise((r) => setTimeout(r, 15)); m.renderNow(); } while (m.media.stale && performance.now() < end);
    const ms = performance.now() - t0;
    const c = new OffscreenCanvas(${PW}, ${PH}), g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(document.querySelector('[data-testid=viewport]'), 0, 0, ${PW}, ${PH});
    const p = g.getImageData(${PW / 2}, ${PH / 2}, 1, 1).data;
    const s = m.media.seqCache;
    return { ms, rgb: [p[0], p[1], p[2]], bytes: s.bytes, size: s.size };
  })();`);
const near = (a: number[], b: readonly number[]) => a.every((v, i) => Math.abs(v - b[i]!) <= 4);

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight hlae large '));
  const take = path.join(root, 'take0000');
  const t0 = Date.now();
  // камера и кадры на 1800 кадров (маленькие), затем кадры normal → ссылки на 8 больших файлов
  await makeTake(take, { fps: 300, frames: FRAMES, w: 64, h: 36, streams: { normal: { kind: 'beauty', as: 'tga' } } });
  const big = path.join(root, 'big');
  await fs.mkdir(big);
  for (const [i, c] of COLORS.entries()) {
    const px = new Uint8Array(FRAME_BYTES);
    for (let k = 0; k < BW * BH; k++) px.set([c[0], c[1], c[2], 255], k * 4);
    await fs.writeFile(path.join(big, `${i}.tga`), tga(BW, BH, px, false));
  }
  const folder = path.join(take, 'normal');
  for (const f of (await fs.readdir(folder)).filter((x) => x.endsWith('.tga'))) {
    const k = Number(f.slice(0, 5));
    await fs.rm(path.join(folder, f));
    await fs.link(path.join(big, `${k % 8}.tga`), path.join(folder, f));
  }
  report.generateMs = Date.now() - t0;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight hlae large project '));
  await saveProject(dir, new Store(createProject({ duration: 12, fps: 60, w: PW, h: PH, bpm: 120 })).doc, 0);
  await fs.mkdir(shots, { recursive: true });
  ({ app, page } = await launch(dir));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1600, 1000));
  await app.evaluate(({ dialog }, p) => {
    (dialog as unknown as { showOpenDialog: () => Promise<unknown> }).showOpenDialog = async () => ({ canceled: false, filePaths: [p] });
  }, take);
  gl = await webglOk(page);
}, 600000);
afterAll(async () => {
  await fs.writeFile(path.join(shots, 'measurements.json'), JSON.stringify(report, null, 2)).catch(() => {});
  await app?.close();
  await fs.rm(root, { recursive: true, force: true }).catch(() => {});
});

it('импорт 1800 кадров 1080p: отчёт и одна запись истории', async () => {
  const t0 = Date.now();
  await runAction(page, 'Импорт → HLAE Take…');
  const dlg = page.getByRole('dialog', { name: 'Импорт HLAE Take' });
  await expect.poll(() => model<boolean>('return !!m.hlae && !m.hlae.busy && !!m.hlae.plan'), { timeout: 120000 }).toBe(true);
  report.scanMs = Date.now() - t0;
  const hist = await model<number>('return m.store.history.length');
  await dlg.getByRole('button', { name: 'Импортировать' }).click();
  await expect.poll(() => model<number>('return m.doc.compositions.length'), { timeout: 120000 }).toBe(1);
  report.importMs = Date.now() - t0;
  expect(await model<number>('return m.store.history.length')).toBe(hist + 1);
  const d = await doc();
  const seq = d.media.find((m) => m.kind === 'sequence')!;
  expect([seq.w, seq.h, seq.seq!.count]).toEqual([BW, BH, FRAMES]);
}, 300000);

it('прокрутка 300 кадров подряд: кэш не больше предела в байтах (не в штуках); каждый показанный кадр — тот', async () => {
  if (!gl) return;
  const d = await doc();
  const budget = await model<{ budget: number; maxItems: number }>('return m.media.seqCache');
  let maxBytes = 0, maxSize = 0, total = 0, wrong = 0, n = 0;
  const times: number[] = [];
  for (let k = 0; k < 300; k++) {
    const t = (k + 0.5) / 300, j = shown(d, t)!;
    const r = await show(t);
    maxBytes = Math.max(maxBytes, r.bytes); maxSize = Math.max(maxSize, r.size);
    times.push(r.ms); total += r.ms; n++;
    if (!near(r.rgb, COLORS[j % 8]!)) wrong++;
  }
  times.sort((a, b) => a - b);
  report.scroll = { frames: n, budgetBytes: budget.budget, maxItems: budget.maxItems, maxBytes, maxFrames: maxSize, frameBytes: FRAME_BYTES, avgMs: total / n, p50Ms: times[n >> 1], p95Ms: times[Math.floor(n * 0.95)], wrong };
  expect(wrong).toBe(0);
  // предел — байты: 1080p-кадров влезает ~46, а не 192 «штуки»
  expect(maxBytes).toBeLessThanOrEqual(budget.budget + FRAME_BYTES);
  expect(maxSize).toBeLessThan(budget.maxItems);
  expect(maxSize).toBeLessThanOrEqual(Math.ceil(budget.budget / FRAME_BYTES) + 1);
  await page.screenshot({ path: path.join(shots, '1-large-scroll.png') });
}, 600000);

it('меньший бюджет (64 МБ): кэш держит ~8 кадров 1080p и сразу освобождает лишнее; кадры по-прежнему те', async () => {
  if (!gl) return;
  const d = await doc();
  const B = 64 * 1024 * 1024;
  const after = await model<{ bytes: number }>(`m.media.setSeqBudget(${B}); return m.media.seqCache;`);
  expect(after.bytes).toBeLessThanOrEqual(B + FRAME_BYTES);
  let maxBytes = 0, wrong = 0;
  for (let k = 600; k < 700; k++) {
    const t = (k + 0.5) / 300, j = shown(d, t)!;
    const r = await show(t);
    maxBytes = Math.max(maxBytes, r.bytes);
    if (!near(r.rgb, COLORS[j % 8]!)) wrong++;
  }
  // назад по уже выброшенным кадрам — снова читаются, без ошибок
  for (const k of [610, 605, 601]) { const j = shown(d, (k + 0.5) / 300)!; if (!near((await show((k + 0.5) / 300)).rgb, COLORS[j % 8]!)) wrong++; }
  report.smallBudget = { budget: B, maxBytes, frames: Math.round(maxBytes / FRAME_BYTES), wrong };
  expect(wrong).toBe(0);
  expect(maxBytes).toBeLessThanOrEqual(B + FRAME_BYTES);
}, 600000);
