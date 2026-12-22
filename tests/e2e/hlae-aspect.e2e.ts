/**
 * P2.3 в настоящем редакторе: запись 16:9 (rec_mixed, 320×180) в проекте другой формы — 9:16 и 4:3.
 * Картинка записи вписана с полями; камера записи — ровно в её прямоугольник; щелчок во вьюпорте (и с зумом вьюпорта)
 * переводится в пиксель записи через этот прямоугольник; опора и фигура ложатся на метку в точном кадре и в превью.
 * Синтетика: реальный CS2 take не проверялся.
 */
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ElectronApplication, Page } from 'playwright-core';
import { createProject } from '../../src/core/defaults.js';
import type { ProjectDoc } from '../../src/core/schema.js';
import { Store } from '../../src/core/store.js';
import { saveProject } from '../../src/node/project-file.js';
import { resolveFfmpeg } from '../../src/node/export.js';
import { plateRect, takeToFrame, visiblePart, type Rect, type TakePlacement } from '../../src/core/hlae/frame-rect.js';
import { accDir } from '../hlae/acc.js';
import { markerCentroid } from '../hlae/synth/scene.js';
import { launch, out, runAction, webglOk } from './launch.js';

const TW = 320, TH = 180;
const video: Uint8Array[] = [];
const report: Record<string, unknown> = {};
const shots = path.join(out, 'hlae-aspect');

function pngRgba(png: Buffer): Uint8Array {
  const r = spawnSync(resolveFfmpeg(), ['-v', 'error', '-i', 'pipe:0', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'], { input: png, maxBuffer: 64 << 20 });
  return new Uint8Array(r.stdout);
}
/** Центр пятна фигуры (пурпурный #FF3BD4). */
function magenta(px: Uint8Array, w: number, h: number): { x: number; y: number; n: number } | null {
  let sx = 0, sy = 0, n = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    if (px[i]! > 190 && px[i + 1]! < 120 && px[i + 2]! > 150) { sx += x + 0.5; sy += y + 0.5; n++; }
  }
  return n ? { x: sx / n, y: sy / n, n } : null;
}

/** Центр метки 0 в отрисованном кадре: только чисто красные пиксели (игрок жёлтый, у него тоже большой R). */
function redMark(px: Uint8Array, w: number, h: number): { x: number; y: number } | null {
  let sx = 0, sy = 0, s = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4, r = px[i]!;
    if (r > 8 && px[i + 1]! < r * 0.25 && px[i + 2]! < r * 0.25) { sx += (x + 0.5) * r; sy += (y + 0.5) * r; s += r; }
  }
  return s ? { x: sx / s, y: sy / s } : null;
}

beforeAll(async () => {
  const take = path.join(await accDir(), 'rec_mixed', 'take0000');
  const r = spawnSync(resolveFfmpeg(), ['-v', 'error', '-i', path.join(take, 'normal', 'video.mov'), '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'], { maxBuffer: 256 << 20 });
  for (let o = 0; o + TW * TH * 4 <= r.stdout.length; o += TW * TH * 4) video.push(new Uint8Array(r.stdout.subarray(o, o + TW * TH * 4)));
  await fs.mkdir(shots, { recursive: true });
}, 300000);
afterAll(async () => { await fs.writeFile(path.join(shots, 'measurements.json'), JSON.stringify(report, null, 2)).catch(() => {}); });

for (const [name, W, H, zoom] of [['9x16', 360, 640, false], ['4x3', 480, 360, true]] as const) describe(`проект ${name} (${W}×${H}), запись 16:9`, () => {
  let app: ElectronApplication, page: Page, gl = true;
  const model = <T>(js: string) => page.evaluate(`(() => { const m = window.__innerlight; ${js} })()`) as Promise<T>;
  const doc = async () => JSON.parse(await model<string>('return JSON.stringify(m.doc)')) as ProjectDoc;
  const exact = async (t: number) => { const png = Buffer.from(await page.evaluate(`window.__frame(${t}, ${W})`) as string, 'base64'); return { png, px: pngRgba(png) }; };
  const GRAB = `const grab = (src) => { const c = new OffscreenCanvas(${W}, ${H}), g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(src, 0, 0, ${W}, ${H}); return Array.from(g.getImageData(0, 0, ${W}, ${H}).data); };`;
  const preview = async (t: number) => Uint8Array.from(await model<Promise<number[]>>(`${GRAB}
    return (async () => {
      m.pause(); m.seek(${t}, { free: true });
      const end = performance.now() + 20000;
      do { await new Promise((r) => setTimeout(r, 60)); m.renderNow(); } while (m.media.stale && performance.now() < end);
      return grab(document.querySelector('[data-testid=viewport]'));
    })();`));
  // картинка записи в кадре проекта: вписана по центру (как ставит импорт)
  const rect = plateRect({ w: W, h: H }, { w: TW, h: TH }, { fit: 'fit' }) as Rect;
  const pl: TakePlacement = { frame: { w: W, h: H }, take: { w: TW, h: TH }, rect, visible: visiblePart(rect, null) };
  /** Метка 0 показанного кадра j: в пикселях записи (по кадру видео) и в пикселях кадра проекта. */
  const mark = (j: number) => { const m = markerCentroid(video[j]!, TW, TH, 0)!; const f = takeToFrame(pl, m.x, m.y); return { take: m, frame: { x: f.fx * W, y: f.fy * H } }; };

  beforeAll(async () => {
    const take = path.join(await accDir(), 'rec_mixed', 'take0000');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), `innerlight hlae aspect ${name} `));
    await saveProject(dir, new Store(createProject({ duration: 9, fps: 60, w: W, h: H, bpm: 120 })).doc, 0);
    ({ app, page } = await launch(dir));
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1600, 1000));
    await app.evaluate(({ dialog }, root) => {
      (dialog as unknown as { showOpenDialog: () => Promise<unknown> }).showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    }, take);
    gl = await webglOk(page);
  }, 300000);
  afterAll(async () => { await app?.close(); });

  it('импорт: картинка записи вписана с полями; метка записи — там, где говорит прямоугольник', async () => {
    await runAction(page, 'Импорт → HLAE Take…');
    const dlg = page.getByRole('dialog', { name: 'Импорт HLAE Take' });
    await dlg.getByRole('combobox', { name: 'Фаза' }).selectOption('center');
    await expect.poll(() => model<string>('return m.hlae.busy ? "" : m.hlae.plan.takes[0].precomp.sync.phaseSource'), { timeout: 30000 }).toBe('user');
    await dlg.getByRole('button', { name: 'Импортировать' }).click();
    await expect.poll(() => model<number>('return m.doc.compositions.length'), { timeout: 60000 }).toBe(1);
    if (!gl) return;
    const { png, px } = await exact(0.5 / 60);
    await fs.writeFile(path.join(shots, `${name}-1-plate.png`), png);
    const got = redMark(px, W, H)!, want = mark(0).frame;
    // поля сверху/снизу чёрные
    let lit = 0;
    for (const y0 of [0, Math.ceil(rect.y + rect.h) + 1]) for (let y = y0; y < y0 + Math.floor(rect.y) - 1; y++) for (let x = 0; x < W; x++) lit = Math.max(lit, px[(y * W + x) * 4]!, px[(y * W + x) * 4 + 1]!, px[(y * W + x) * 4 + 2]!);
    report[`${name}.plate`] = { rect, got, want, err: Math.hypot(got.x - want.x, got.y - want.y), letterboxMax: lit };
    expect(Math.hypot(got.x - want.x, got.y - want.y)).toBeLessThan(0.5);
    expect(lit).toBeLessThanOrEqual(3);
  }, 180000);

  it('Depth Pick щелчком во вьюпорте (поля — отказ с причиной); опора и фигура на метке: точный кадр и превью', async () => {
    if (!gl) return;
    const media = (await doc()).media.find((m) => m.depth)!;
    expect(await model<boolean>(`return m.dispatch([{ type: 'set_media_source', media: ${JSON.stringify(media.id)}, depthMode: 'radial', depthScale: 1 }], 'глубина')`)).toBe(true);
    await preview(0.5 / 60);
    await runAction(page, 'HLAE: точка по глубине (Depth Pick)');
    const panel = page.getByRole('dialog', { name: 'Точка привязки' });
    await panel.waitFor();
    const canvas = page.locator('[data-testid=viewport]');
    // щелчок по полю над картинкой записи — честный отказ, без точки
    let box = (await canvas.boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * (rect.y / 2 / H));
    await expect.poll(() => model<string | null>('return m.hlaePick?.message ?? null')).toMatch(/мимо картинки записи/);
    // метка — центр её пикселя на кадре записи (как щёлкнул бы человек)
    const m0 = mark(0), clickTake = { x: Math.floor(m0.take.x) + 0.5, y: Math.floor(m0.take.y) + 0.5 };
    const f = takeToFrame(pl, clickTake.x, clickTake.y);
    if (zoom) {
      // зум вьюпорта ×~2 у метки: канвас сдвигается и растёт, доли — по его новому прямоугольнику
      await page.mouse.move(box.x + f.fx * box.width, box.y + f.fy * box.height);
      await page.keyboard.down('Control');
      for (let i = 0; i < 2; i++) await page.mouse.wheel(0, -120);
      await page.keyboard.up('Control');
      await page.waitForTimeout(300);
      const z = (await canvas.boundingBox())!;
      report[`${name}.zoom`] = { before: box, after: z };
      expect(z.width).toBeGreaterThan(box.width * 1.3);
      box = z;
    }
    await page.mouse.click(box.x + f.fx * box.width, box.y + f.fy * box.height);
    await expect.poll(() => model<string | null>('return m.hlaePick?.result?.label ?? null'), { timeout: 20000 }).toBe('high');
    const hist = await model<number>('return m.store.history.length');
    await panel.getByRole('button', { name: 'Опора + фигура' }).click();
    expect(await model<number>('return m.store.history.length')).toBe(hist + 1);
    const { png, px } = await exact(0.5 / 60);
    await fs.writeFile(path.join(shots, `${name}-2-anchor.png`), png);
    const s = magenta(px, W, H)!, want = m0.frame;
    const err = Math.hypot(s.x - want.x, s.y - want.y), scaleK = rect.w / TW;
    const pv = magenta(await preview(0.5 / 60), W, H)!;
    const pvErr = Math.hypot(pv.x - want.x, pv.y - want.y);
    await page.screenshot({ path: path.join(shots, `${name}-3-editor.png`) });
    report[`${name}.anchor`] = { shape: s, want, err, errTakePx: err / scaleK, preview: pv, previewErr: pvErr, off: Math.abs(m0.take.x - TW / 2) / (TW / 2) };
    // тот же допуск, что у P1 в пикселях записи (< 1 px), в пикселях кадра проекта — с масштабом картинки
    expect(err / scaleK).toBeLessThan(1);
    expect(pvErr / scaleK).toBeLessThan(2);
  }, 240000);
});
