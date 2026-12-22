/**
 * P1 в настоящем редакторе: точка привязки по записи HLAE щелчком во вьюпорте → опора (null) → привязанная фигура.
 * Синтетическая запись rec_mixed (300/60 fps, фаза записи «середина», пропуск кадра глубины 47). Реальный CS2 take не проверялся.
 *
 * Фигура — на метке вне центра кадра; проверяем её пиксели против метки на ПОКАЗАННОМ кадре видео при ramp, реверсе и стоп-кадре:
 * точный кадр (как для Claude/экспорта), превью вьюпорта, пререндер и экспорт PNG.
 */
import { spawnSync } from 'node:child_process';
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
import { resolveFfmpeg } from '../../src/node/export.js';
import { projectSource } from '../../src/core/hlae/coords.js';
import { accDir } from '../hlae/acc.js';
import { takeCamera } from '../hlae/synth/make.js';
import { MARKERS, markerCentroid } from '../hlae/synth/scene.js';
import { launch, out, runAction, webglOk } from './launch.js';

const W = 320, H = 180;
const shots = path.join(out, 'hlae-anchor');
let app: ElectronApplication, page: Page, dir: string, take: string, gl = true;
const video: Uint8Array[] = [];

const model = <T>(js: string) => page.evaluate(`(() => { const m = window.__innerlight; ${js} })()`) as Promise<T>;
const doc = async () => JSON.parse(await model<string>('return JSON.stringify(m.doc)')) as ProjectDoc;
function pngRgba(png: Buffer): Uint8Array {
  const r = spawnSync(resolveFfmpeg(), ['-v', 'error', '-i', 'pipe:0', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'], { input: png, maxBuffer: 64 << 20 });
  return new Uint8Array(r.stdout);
}
const exact = async (t: number) => pngRgba(Buffer.from(await page.evaluate(`window.__frame(${t}, ${W})`) as string, 'base64'));
const GRAB = `const grab = (src) => { const c = new OffscreenCanvas(${W}, ${H}), g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(src, 0, 0, ${W}, ${H}); return Array.from(g.getImageData(0, 0, ${W}, ${H}).data); };`;
const preview = async (t: number) => Uint8Array.from(await model<Promise<number[]>>(`${GRAB}
  return (async () => {
    m.pause(); m.seek(${t}, { free: true });
    const end = performance.now() + 20000;
    do { await new Promise((r) => setTimeout(r, 60)); m.renderNow(); } while (m.media.stale && performance.now() < end);
    return grab(document.querySelector('[data-testid=viewport]'));
  })();`));
/** Центр пятна фигуры (пурпурный #FF3BD4). */
function magenta(px: Uint8Array): { x: number; y: number; n: number } | null {
  let sx = 0, sy = 0, n = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    if (px[i]! > 190 && px[i + 1]! < 120 && px[i + 2]! > 150) { sx += x + 0.5; sy += y + 0.5; n++; }
  }
  return n ? { x: sx / n, y: sy / n, n } : null;
}
/** Показанный кадр видео в момент t монтажа (по документу — тот же evaluate, что у окна). */
const shownFrame = (d: ProjectDoc, t: number) => {
  const shot = d.shots.find((s) => s.comp)!, comp = d.compositions[0]!;
  return frameShot(evaluate(d, t), shot.id)?.layers.find((l) => l.id === comp.sync!.display)?.frame?.index ?? null;
};
/** Щелчок по пикселю (px, py) кадра записи во вьюпорте. */
async function clickFrame(px: number, py: number) {
  const r = (await page.locator('[data-testid=viewport]').boundingBox())!;
  await page.mouse.click(r.x + (px / W) * r.width, r.y + (py / H) * r.height);
}
/** Пиксель метки 0 на показанном кадре j (центр пикселя — как щелчок человека). */
const markPx = (j: number) => { const q = projectSource(takeCamera({ frames: 150 }, 5 * j + 2), MARKERS[0]!, { w: W, h: H })!; return { px: Math.floor(q.x) + 0.5, py: Math.floor(q.y) + 0.5 }; };
/** Промах фигуры против метки на показанном кадре. */
function miss(px: Uint8Array, j: number) {
  const s = magenta(px), m = markerCentroid(video[j]!, W, H, 0);
  return s && m ? { err: Math.hypot(s.x - m.x, s.y - m.y), off: Math.abs(s.x - W / 2) / (W / 2), n: s.n } : null;
}

beforeAll(async () => {
  take = path.join(await accDir(), 'rec_mixed', 'take0000');
  const r = spawnSync(resolveFfmpeg(), ['-v', 'error', '-i', path.join(take, 'normal', 'video.mov'), '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'], { maxBuffer: 256 << 20 });
  for (let o = 0; o + W * H * 4 <= r.stdout.length; o += W * H * 4) video.push(new Uint8Array(r.stdout.subarray(o, o + W * H * 4)));
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight hlae anchor '));
  await saveProject(dir, new Store(createProject({ duration: 9, fps: 60, w: W, h: H, bpm: 120 })).doc, 0);
  await fs.mkdir(shots, { recursive: true });
  ({ app, page } = await launch(dir));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1600, 1000));
  await app.evaluate(({ dialog }, root) => {
    (dialog as unknown as { showOpenDialog: () => Promise<unknown> }).showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
  }, take);
  gl = await webglOk(page);
}, 300000);
afterAll(async () => { await app?.close(); });

it('импорт записи (фаза «середина»)', async () => {
  await runAction(page, 'Импорт → HLAE Take…');
  const dlg = page.getByRole('dialog', { name: 'Импорт HLAE Take' });
  await dlg.getByRole('combobox', { name: 'Фаза' }).selectOption('center');
  await expect.poll(() => model<string>('return m.hlae.busy ? "" : m.hlae.plan.takes[0].precomp.sync.phaseSource')).toBe('user');
  await dlg.getByRole('button', { name: 'Импортировать' }).click();
  await expect.poll(() => model<number>('return m.doc.compositions.length')).toBe(1);
}, 120000);

it('Depth Pick: без подтверждения — предварительная; кадр без глубины — отказ; подтвердили — опора и фигура одной записью', async () => {
  if (!gl) return;
  // кадр 9: его кадра глубины (47) нет в записи
  await preview(9.5 / 60);
  await runAction(page, 'HLAE: точка по глубине (Depth Pick)');
  const panel = page.getByRole('dialog', { name: 'Точка привязки' });
  await panel.waitFor();
  await clickFrame(markPx(9).px, markPx(9).py);
  await expect.poll(() => panel.getByRole('alert').textContent()).toContain('Кадра глубины 47 нет');
  expect(await panel.getByRole('button', { name: 'Создать опору' }).count()).toBe(0);
  await page.screenshot({ path: path.join(shots, '1-rejected-frame-9.png') });
  // кадр 0: точка есть, но предварительная
  await preview(0.5 / 60);
  const p = markPx(0);
  expect(Math.abs(p.px - W / 2) / (W / 2)).toBeGreaterThan(0.35);
  await clickFrame(p.px, p.py);
  await expect.poll(() => model<string | null>('return m.hlaePick?.result?.label ?? null')).toBe('low');
  expect(await panel.getByText('Предварительная точка', { exact: false }).isVisible()).toBe(true);
  await page.screenshot({ path: path.join(shots, '2-provisional.png') });
  // человек подтверждает кодировку и щёлкает снова
  await panel.getByRole('button', { name: 'Подтвердить кодировку глубины' }).click();
  expect(await model<string>("return m.doc.media.find((x) => x.depth).depth.modeSource")).toBe('user');
  await clickFrame(p.px, p.py);
  await expect.poll(() => model<string | null>('return m.hlaePick?.result?.label ?? null')).toBe('high');
  const hist = await model<number>('return m.store.history.length');
  await panel.getByRole('button', { name: 'Опора + фигура' }).click();
  expect(await model<number>('return m.store.history.length')).toBe(hist + 1);
  const comp = (await doc()).compositions[0]!;
  const nul = comp.layers.find((l) => l.type === 'null')!, shape = comp.layers.find((l) => l.type === 'shape')!;
  expect(nul.name).not.toContain('предварительная');
  expect(shape.parent).toBe(nul.id);
  // опора и фигура — над основным кадром и под игроками
  const ids = comp.layers.map((l) => l.id);
  expect(ids.indexOf(nul.id)).toBe(ids.indexOf(comp.sync!.display!) + 1);
  expect(ids.indexOf(shape.id)).toBeLessThan(ids.findIndex((id) => id.includes('players')));
  // фигура на метке
  const m0 = miss(await exact(0.5 / 60), 0)!;
  expect(m0.err).toBeLessThan(1);
  await page.screenshot({ path: path.join(shots, '3-anchor-shape.png') });
  // одним Undo уходят и опора, и фигура
  await page.getByRole('button', { name: 'Отменить', exact: true }).click();
  expect((await doc()).compositions[0]!.layers.some((l) => l.type === 'null' || l.type === 'shape')).toBe(false);
  await page.getByRole('button', { name: 'Повторить', exact: true }).click();
}, 180000);

const SCENARIOS: [string, (shot: string) => unknown[]][] = [
  ['ramp 2 % → 20 % → 1 %', (h) => [{ type: 'set_keys', target: `shots/${h}/params/speed`, keys: [{ time: { s: 0 }, v: 2, ease: 'linear' }, { time: { s: 2 }, v: 20, ease: 'ease' }, { time: { s: 5 }, v: 1, ease: 'linear' }] }]],
  ['реверс', (h) => [{ type: 'set_time_mode', target: `shots/${h}`, mode: 'remap' }, { type: 'set_keys', target: `shots/${h}/params/remap`, keys: [{ time: { s: 0 }, v: 0.499, ease: 'linear' }, { time: { s: 8 }, v: 0, ease: 'linear' }] }]],
  ['стоп-кадр посередине', (h) => [{ type: 'set_time_mode', target: `shots/${h}`, mode: 'speed' }, { type: 'set_keys', target: `shots/${h}/params/speed`, keys: [{ time: { s: 0 }, v: 6, ease: 'hold' }, { time: { s: 2 }, v: 0, ease: 'hold' }, { time: { s: 4 }, v: 6, ease: 'hold' }] }]],
];

it('фигура держится на метке показанного кадра: ramp, реверс, стоп-кадр — точный кадр и превью', async () => {
  if (!gl) return;
  const shot = await model<string>('return m.doc.shots.find((s) => s.comp).id');
  expect(await model<boolean>(`return m.dispatch([{ type: 'set_shot', shot: '${shot}', end: { s: 8 } }], 'длиннее')`)).toBe(true);
  const report: Record<string, { checked: number; worst: number; off: number; preview: number }> = {};
  for (const [name, cmds] of SCENARIOS) {
    expect(await model<boolean>(`return m.dispatch(${JSON.stringify(cmds(shot))}, ${JSON.stringify(name)})`)).toBe(true);
    const d = await doc();
    let checked = 0, worst = 0, off = 0, pv = 0;
    for (const t of [0.3, 1.1, 1.9, 2.6, 3.3, 4.4, 5.2, 6.1, 7.4]) {
      const j = shownFrame(d, t);
      if (j === null) continue;
      const m = miss(await exact(t), j);
      if (!m) continue; // метка за кадром
      worst = Math.max(worst, m.err); off = Math.max(off, m.off); checked++;
      if (t === 1.9 || t === 5.2) { const q = miss(await preview(t), j); if (q) pv = Math.max(pv, q.err); }
    }
    report[name] = { checked, worst, off, preview: pv };
    expect(checked, name).toBeGreaterThan(4);
    expect(worst, name).toBeLessThan(1.5);
    expect(pv, name).toBeLessThan(2);
  }
  await fs.writeFile(path.join(shots, 'misses.json'), JSON.stringify(report, null, 2));
  expect(Math.max(...Object.values(report).map((r) => r.off))).toBeGreaterThan(0.35);
  await page.screenshot({ path: path.join(shots, '4-freeze-preview.png') });
}, 300000);

it('пререндер и экспорт PNG (стоп-кадр посередине): фигура на метке в каждом проверенном кадре', async () => {
  if (!gl) return;
  await page.waitForTimeout(300);
  await model('m.select(null); m.startPrerender(); return null;');
  const end = Date.now() + 200000;
  while (Date.now() < end && await model<boolean>('return !!m.prerender;')) await page.waitForTimeout(250);
  const d = await doc();
  const target = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight hlae anchor out ')), 'seq');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+E' : 'Control+E');
  const dlg = page.getByRole('dialog', { name: 'Экспорт' });
  await dlg.waitFor();
  await page.getByRole('combobox', { name: 'Формат' }).selectOption('png');
  await page.getByRole('combobox', { name: 'Размер', exact: true }).selectOption('1');
  await page.getByRole('combobox', { name: 'Motion blur' }).selectOption('1');
  await page.evaluate(`window.__exportStart(${JSON.stringify(target)})`);
  expect(await page.locator('.palette.export .err').count()).toBe(0);
  await dlg.getByRole('button', { name: 'Закрыть' }).click();
  const files = (await fs.readdir(target)).filter((f) => f.endsWith('.png')).sort();
  let checked = 0, worstExp = 0, worstPre = 0;
  for (const i of [20, 90, 150, 200, 260, 330, 400, 470]) {
    const j = shownFrame(d, i / 60);
    if (j === null) continue;
    const e = miss(pngRgba(await fs.readFile(path.join(target, files[i]!))), j);
    const bmp = Uint8Array.from(await model<Promise<number[]>>(`${GRAB} const b = m.cache.get(${i}); return b ? grab(b) : [];`));
    expect(bmp.length, `пререндер ${i}`).toBe(W * H * 4);
    const pr = miss(bmp, j);
    if (!e || !pr) continue;
    worstExp = Math.max(worstExp, e.err); worstPre = Math.max(worstPre, pr.err); checked++;
  }
  expect(checked).toBeGreaterThan(4);
  expect(worstExp).toBeLessThan(1.5);
  expect(worstPre).toBeLessThan(2);
  await fs.copyFile(path.join(target, files[200]!), path.join(shots, '5-export-frame-200.png'));
}, 400000);
