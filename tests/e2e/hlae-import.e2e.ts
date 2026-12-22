/**
 * «Импорт → HLAE Take» в настоящем редакторе на синтетической записи rec_mixed (камера и глубина 300 fps, видео 60 fps,
 * старт видео 0.1 с в контейнере, пропуск кадра глубины). Реальный CS2 take здесь не проверяется — его нет.
 *
 * Путь человека: палитра → «Импорт → HLAE Take…» → папка (системный диалог подменён в основном процессе) → отчёт
 * (фаза, сдвиг кадрами) → «Импортировать» → одна запись истории → кадр видео в превью и экспорте → сохранение и повторное открытие.
 */
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { ElectronApplication, Page } from 'playwright-core';
import { createProject } from '../../src/core/defaults.js';
import { Store } from '../../src/core/store.js';
import { saveProject } from '../../src/node/project-file.js';
import { resolveFfmpeg } from '../../src/node/export.js';
import { accDir } from '../hlae/acc.js';
import { launch, out, runAction, webglOk } from './launch.js';

const W = 320, H = 180;
const shots = path.join(out, 'hlae-import');
let app: ElectronApplication, page: Page, dir: string, take: string, video: Buffer[] = [];

const model = <T>(js: string) => page.evaluate(`(() => { const m = window.__innerlight; ${js} })()`) as Promise<T>;
/** Кадр рендера (как для Claude и экспорта: точные кадры) → RGBA. */
async function rendered(t: number): Promise<Uint8Array> {
  const png = await page.evaluate(`window.__frame(${t}, ${W})`) as string;
  return pngRgba(Buffer.from(png, 'base64'));
}
function pngRgba(png: Buffer): Uint8Array {
  const r = spawnSync(resolveFfmpeg(), ['-v', 'error', '-i', 'pipe:0', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'], { input: png, maxBuffer: 64 << 20 });
  return new Uint8Array(r.stdout);
}
/** PSNR по RGB. */
function psnr(a: Uint8Array, b: Uint8Array): number {
  let s = 0, n = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i += 4) for (let c = 0; c < 3; c++) { const d = a[i + c]! - b[i + c]!; s += d * d; n++; }
  return s === 0 ? 99 : 10 * Math.log10((255 * 255) / (s / n));
}
/** Какой кадр видео записи показан: ближайший по PSNR. */
function whichFrame(px: Uint8Array): { j: number; db: number } {
  let best = { j: -1, db: -1 };
  video.forEach((f, j) => { const db = psnr(px, f); if (db > best.db) best = { j, db }; });
  return best;
}

beforeAll(async () => {
  take = path.join(await accDir(), 'rec_mixed', 'take0000');
  const r = spawnSync(resolveFfmpeg(), ['-v', 'error', '-i', path.join(take, 'normal', 'video.mov'), '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'], { maxBuffer: 256 << 20 });
  for (let o = 0; o + W * H * 4 <= r.stdout.length; o += W * H * 4) video.push(r.stdout.subarray(o, o + W * H * 4));
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight hlae '));
  const s = new Store(createProject({ duration: 4, fps: 60, w: W, h: H, bpm: 120 }));
  await saveProject(dir, s.doc, 0);
  await fs.mkdir(shots, { recursive: true });
  ({ app, page } = await launch(dir));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1600, 1000));
  // системный выбор папки — подменён: тот же обработчик hlae:scan получает папку записи
  await app.evaluate(({ dialog }, root) => {
    (dialog as unknown as { showOpenDialog: () => Promise<unknown> }).showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
  }, take);
}, 300000);
afterAll(async () => { await app?.close(); });

it('отчёт: проходы, FPS источников, ведущий проход, фаза не записана — предупреждение', async () => {
  const before = await fs.readdir(take, { recursive: true });
  const stat0 = await fs.stat(path.join(take, 'cam_main.cam'));
  await runAction(page, 'Импорт → HLAE Take…');
  const dlg = page.getByRole('dialog', { name: 'Импорт HLAE Take' });
  await dlg.waitFor();
  expect(await dlg.getByRole('table', { name: 'Проходы' }).isVisible()).toBe(true);
  expect(await dlg.getByRole('radio', { name: 'Ведущий: normal' }).isChecked()).toBe(true);
  expect(await dlg.getByText('Фаза не записана в файлах', { exact: false }).isVisible()).toBe(true);
  expect(await dlg.getByLabel('FPS: depth').getAttribute('placeholder')).toBe('300');
  expect(await dlg.getByLabel('FPS: normal').getAttribute('placeholder')).toBe('60');
  await page.screenshot({ path: path.join(shots, '1-report.png') });
  // фаза — середина (так писали синтетическую запись); предупреждение уходит
  await dlg.getByRole('combobox', { name: 'Фаза' }).selectOption('center');
  await expect.poll(() => model<string>('return m.hlae.plan.takes[0].precomp.sync.phaseSource')).toBe('user');
  expect(await dlg.getByText('Фаза не записана в файлах', { exact: false }).count()).toBe(0);
  // сдвиг кадрами потока: «1f» у глубины = 1/300 с
  await dlg.getByLabel('Сдвиг: depth').fill('1f');
  await dlg.getByLabel('Сдвиг: depth').press('Enter');
  await expect.poll(() => model<number>("return m.hlae.busy ? -1 : m.hlae.plan.takes[0].passes.find((p) => p.name === 'depth').start")).toBeCloseTo(1 / 300, 9);
  await dlg.getByLabel('Сдвиг: depth').fill('');
  await dlg.getByLabel('Сдвиг: depth').press('Enter');
  await expect.poll(() => model<number>("return m.hlae.busy ? -1 : m.hlae.plan.takes[0].passes.find((p) => p.name === 'depth').start")).toBe(0);
  await page.screenshot({ path: path.join(shots, '2-report-phase.png') });
  // разбор только читает: файлы записи не тронуты
  expect(await fs.readdir(take, { recursive: true })).toEqual(before);
  expect((await fs.stat(path.join(take, 'cam_main.cam'))).mtimeMs).toBe(stat0.mtimeMs);
}, 120000);

it('импорт — одна запись истории: 3D-композиция, экземпляр, трек камеры; Undo убирает всё, Redo возвращает', async () => {
  const hist0 = await model<number>('return m.store.history.length');
  await page.getByRole('dialog', { name: 'Импорт HLAE Take' }).getByRole('button', { name: 'Импортировать' }).click();
  await expect.poll(() => model<number>('return m.doc.compositions.length')).toBe(1);
  expect(await model<number>('return m.store.history.length')).toBe(hist0 + 1);
  const doc = await model<{ compositions: { kind: string; fps: number; sync: unknown; layers: { type: string; source: string | null; params: Record<string, { keys: unknown[] }> }[] }[]; shots: { comp?: string }[]; media: { kind: string; fps: number | null; file: string }[] }>('return m.doc');
  const comp = doc.compositions[0]!;
  expect(comp).toMatchObject({ kind: '3d', fps: 60, sync: { phase: 'center', phaseSource: 'user' } });
  expect(doc.shots.filter((s) => s.comp)).toHaveLength(1);
  expect(doc.media.map((m) => [m.kind, m.fps && Math.round(m.fps)]).sort()).toEqual([['camtrack', 300], ['sequence', 300], ['sequence', 60], ['video', 60]].sort());
  const cam = comp.layers.find((l) => l.type === 'camera')!;
  expect(cam.source).toMatch(/^media:/);
  expect(Object.values(cam.params).every((p) => p.keys.length === 0)).toBe(true);
  await page.screenshot({ path: path.join(shots, '3-imported.png') });
  await page.getByRole('button', { name: 'Отменить', exact: true }).click();
  expect(await model<number>('return m.doc.compositions.length + m.doc.media.length + m.doc.shots.length')).toBe(0);
  await page.getByRole('button', { name: 'Повторить', exact: true }).click();
  expect(await model<number>('return m.doc.compositions.length')).toBe(1);
}, 120000);

const GRAB = `const grab = (src) => { const c = new OffscreenCanvas(${W}, ${H}), g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(src, 0, 0, ${W}, ${H}); return Array.from(g.getImageData(0, 0, ${W}, ${H}).data); };`;
/** Превью вьюпорта на паузе: дождаться, пока кадры встали (видео, кадры последовательностей, трек камеры), и снять холст. */
const preview = async (t: number) => Uint8Array.from(await model<Promise<number[]>>(`${GRAB}
  return (async () => {
    m.pause(); m.seek(${t}, { free: true });
    const end = performance.now() + 20000;
    do { await new Promise((r) => setTimeout(r, 60)); m.renderNow(); } while (m.media.stale && performance.now() < end);
    if (m.media.stale) throw new Error('кадры не встали');
    return grab(document.querySelector('[data-testid=viewport]'));
  })();`));

it('превью: трек камеры прочитан, кадр — показанный кадр видео; глубина (данные) не рисуется', async () => {
  if (!(await webglOk(page))) return;
  // вид — через камеру (как в кадре экспорта)
  for (const k of [0, 7, 9, 22]) {
    const got = whichFrame(await preview((k + 0.5) / 60));
    expect(got.j, `кадр ${k}`).toBe(k);
    expect(got.db).toBeGreaterThan(22); // превью — сжатый прокси в размере окна; поверх видео — проход игроков
    const exact = whichFrame(await rendered((k + 0.5) / 60));
    expect(exact.j).toBe(k);
    expect(exact.db).toBeGreaterThan(22); // поверх видео — проход игроков (альфа)
  }
  // камера с треком — не «не готова»
  expect(await model<boolean>("return m.media.status(m.doc.media.find((x) => x.kind === 'camtrack')) === 'ready'")).toBe(true);
  await page.screenshot({ path: path.join(shots, '4-preview.png') });
}, 120000);

it('замедление 10 %: экспорт PNG — каждый кадр = кадр видео под ним, без смешивания', async () => {
  if (!(await webglOk(page))) return;
  const shot = await model<string>('return m.doc.shots.find((s) => s.comp).id');
  const ok = await model<boolean>(`return m.dispatch([{ type: 'set_shot', shot: ${JSON.stringify(shot)}, end: { s: 4 } }, { type: 'set_param', target: 'shots/${shot}/params/speed', value: 10 }], 'замедление')`);
  expect(ok).toBe(true);
  // пререндер: те же кадры, что дальше даст экспорт
  await page.waitForTimeout(300); // окно увидело правку (иначе новая версия документа сразу останавливает пререндер)
  await model('m.startPrerender(); return null;');
  const end = Date.now() + 150000;
  while (Date.now() < end && await model<boolean>('return !!m.prerender;')) await page.waitForTimeout(250);
  for (const i of [9, 10, 101, 230]) {
    const bmp = Uint8Array.from(await model<Promise<number[]>>(`${GRAB} const b = m.cache.get(${i}); return b ? grab(b) : [];`));
    expect(bmp.length, `пререндер ${i}`).toBe(W * H * 4);
    expect(whichFrame(bmp).j, `пререндер ${i}`).toBe(Math.floor(0.1 * i + 1e-9));
  }
  const target = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight hlae out ')), 'seq'); // PNG — папка кадров
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+E' : 'Control+E');
  const dlg = page.getByRole('dialog', { name: 'Экспорт' });
  await dlg.waitFor();
  await page.getByRole('combobox', { name: 'Формат' }).selectOption('png');
  await page.getByRole('combobox', { name: 'Размер', exact: true }).selectOption('1');
  await page.getByRole('combobox', { name: 'Motion blur' }).selectOption('1');
  await page.evaluate(`window.__exportStart(${JSON.stringify(target)})`);
  expect(await page.locator('.palette.export .err').count()).toBe(0);
  await dlg.getByRole('button', { name: 'Закрыть' }).click();
  const folder = target;
  const files = (await fs.readdir(folder)).filter((f) => f.endsWith('.png')).sort();
  expect(files.length).toBeGreaterThan(200);
  // кадр i монтажа: время записи 0.1·i/60 → кадр видео floor(0.1·i) (без смешивания соседних)
  for (const i of [0, 9, 10, 55, 99, 101, 230]) {
    const px = pngRgba(await fs.readFile(path.join(folder, files[i]!)));
    const got = whichFrame(px);
    expect(got.j, `кадр экспорта ${i}`).toBe(Math.floor(0.1 * i + 1e-9));
    expect(got.db).toBeGreaterThan(22);
  }
  await fs.copyFile(path.join(folder, files[99]!), path.join(shots, '5-export-frame-99.png'));
}, 300000);

it('сохранение и повторное открытие: композиция, трек камеры и синхронизация на месте; кадр тот же', async () => {
  const before = JSON.parse(await model<string>('return JSON.stringify({ c: m.doc.compositions, media: m.doc.media, shots: m.doc.shots })'));
  await page.evaluate('window.__innerlight.flush()');
  await app.close();
  ({ app, page } = await launch(dir));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1600, 1000));
  expect(JSON.parse(await model<string>('return JSON.stringify({ c: m.doc.compositions, media: m.doc.media, shots: m.doc.shots })'))).toEqual(before);
  expect(await model<string[]>('return m.missing')).toEqual([]);
  if (await webglOk(page)) {
    const got = whichFrame(await rendered(1 + 0.5 / 60)); // замедление 10 %: τ = 0.1 с → кадр 6
    expect(got.j).toBe(6);
  }
  await page.screenshot({ path: path.join(shots, '6-reopened.png') });
}, 180000);
