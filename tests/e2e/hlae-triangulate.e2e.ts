/**
 * P2.4 в настоящем редакторе: точка триангуляцией по 3 кадрам (щелчки во вьюпорте, глубина не нужна), к ней — 3D-текст и
 * частицы. Частицы (неподвижные, из точки) держатся на метке показанного кадра при ramp, реверсе и стоп-кадре — в точном
 * кадре, превью, пререндере и экспорте PNG. Синтетическая запись rec_mixed: реальный CS2 take не проверялся.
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
import { projectSource, sourceToThree, threeToSource } from '../../src/core/hlae/coords.js';
import { accDir } from '../hlae/acc.js';
import { MARKERS, markerCentroid } from '../hlae/synth/scene.js';
import { takeCamera } from '../hlae/synth/make.js';
import { launch, out, runAction, webglOk } from './launch.js';

const W = 320, H = 180;
const shots = path.join(out, 'hlae-triangulate');
let app: ElectronApplication, page: Page, dir: string, take: string, gl = true;
const video: Uint8Array[] = [];
const report: Record<string, unknown> = {};

const model = <T>(js: string) => page.evaluate(`(() => { const m = window.__innerlight; ${js} })()`) as Promise<T>;
const doc = async () => JSON.parse(await model<string>('return JSON.stringify(m.doc)')) as ProjectDoc;
const dispatch = async (cmds: unknown[], label: string) => expect(await model<boolean>(`return m.dispatch(${JSON.stringify(cmds)}, ${JSON.stringify(label)})`), label).toBe(true);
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
/**
 * Центр пятна цвета: particle — частицы #FF3BD4 после тонмаппинга кадра (спрайты идут через ACES: выходят #EC9EDC),
 * cyan — текст #00E5FF.
 */
function blob(px: Uint8Array, kind: 'particle' | 'cyan') {
  let sx = 0, sy = 0, n = 0, x0 = W, x1 = 0, y0 = H, y1 = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4, r = px[i]!, g = px[i + 1]!, b = px[i + 2]!;
    const hit = kind === 'particle' ? r > 200 && b > 170 && g > 120 && g < 190 : r < 90 && g > 170 && b > 170;
    if (hit) { sx += x + 0.5; sy += y + 0.5; n++; x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1); }
  }
  return n ? { x: sx / n, y: sy / n, n, box: { x0, x1, y0, y1 } } : null;
}
const shownFrame = (d: ProjectDoc, t: number) => {
  const shot = d.shots.find((s) => s.comp)!, comp = d.compositions[0]!;
  return frameShot(evaluate(d, t), shot.id)?.layers.find((l) => l.id === comp.sync!.display)?.frame?.index ?? null;
};
async function clickFrame(px: number, py: number) {
  const r = (await page.locator('[data-testid=viewport]').boundingBox())!;
  await page.mouse.click(r.x + (px / W) * r.width, r.y + (py / H) * r.height);
}
/** Пиксель метки 0 на показанном кадре видео j (камера записи — кадр 5j + 2 при фазе «середина»). */
const markPx = (j: number) => { const q = projectSource(takeCamera({ frames: 150 }, 5 * j + 2), MARKERS[0]!, { w: W, h: H })!; return { px: Math.floor(q.x) + 0.5, py: Math.floor(q.y) + 0.5 }; };
function miss(px: Uint8Array, j: number) {
  const s = blob(px, 'particle'), m = markerCentroid(video[j]!, W, H, 0);
  return s && m ? { err: Math.hypot(s.x - m.x, s.y - m.y), off: Math.abs(s.x - W / 2) / (W / 2) } : null;
}

beforeAll(async () => {
  take = path.join(await accDir(), 'rec_mixed', 'take0000');
  const r = spawnSync(resolveFfmpeg(), ['-v', 'error', '-i', path.join(take, 'normal', 'video.mov'), '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'], { maxBuffer: 256 << 20 });
  for (let o = 0; o + W * H * 4 <= r.stdout.length; o += W * H * 4) video.push(new Uint8Array(r.stdout.subarray(o, o + W * H * 4)));
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight hlae tri '));
  await saveProject(dir, new Store(createProject({ duration: 9, fps: 60, w: W, h: H, bpm: 120 })).doc, 0);
  await fs.mkdir(shots, { recursive: true });
  ({ app, page } = await launch(dir));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1600, 1000));
  await app.evaluate(({ dialog }, root) => {
    (dialog as unknown as { showOpenDialog: () => Promise<unknown> }).showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
  }, take);
  gl = await webglOk(page);
}, 300000);
afterAll(async () => {
  await fs.writeFile(path.join(shots, 'measurements.json'), JSON.stringify(report, null, 2)).catch(() => {});
  await app?.close();
});

it('импорт записи (фаза «середина»)', async () => {
  await runAction(page, 'Импорт → HLAE Take…');
  const dlg = page.getByRole('dialog', { name: 'Импорт HLAE Take' });
  await dlg.getByRole('combobox', { name: 'Фаза' }).selectOption('center');
  await expect.poll(() => model<string>('return m.hlae.busy ? "" : m.hlae.plan.takes[0].precomp.sync.phaseSource'), { timeout: 30000 }).toBe('user');
  await dlg.getByRole('button', { name: 'Импортировать' }).click();
  await expect.poll(() => model<number>('return m.doc.compositions.length'), { timeout: 60000 }).toBe(1);
}, 120000);

/** Триангуляция щелчками по метке на кадрах js; результат — метка уверенности. */
async function triangulate(js: number[]) {
  await runAction(page, 'HLAE: точка по нескольким кадрам (триангуляция)');
  const panel = page.getByRole('dialog', { name: 'Точка привязки' });
  await panel.waitFor();
  for (const [n, j] of js.entries()) {
    await preview((j + 0.5) / 60);
    await clickFrame(markPx(j).px, markPx(j).py);
    await expect.poll(() => model<number>('return m.hlaePick?.views.length ?? 0')).toBe(n + 1);
    if (n === 0) {
      expect(await model<string | null>('return m.hlaePick?.result?.label ?? null')).toBeNull();
      expect(await panel.getByText('Отмечено на 1 кадре', { exact: false }).isVisible()).toBe(true);
    }
  }
  return panel;
}

it('триангуляция по 3 кадрам: точка на метке (без глубины), «Опора + текст» — одной записью; текст на метке', async () => {
  if (!gl) return;
  const panel = await triangulate([0, 14, 28]);
  const r = await model<{ label: string; rms: number; pos: number[] }>('const r = m.hlaePick.result; return { label: r.label, rms: r.reprojection.rmsPx, pos: r.position };');
  const camMedia = (await doc()).media.find((m) => m.kind === 'camtrack')!;
  const truth = sourceToThree(MARKERS[0]!, { metersPerUnit: camMedia.cam!.metersPerUnit, origin: camMedia.cam!.origin as [number, number, number] });
  const world = { metersPerUnit: camMedia.cam!.metersPerUnit, origin: camMedia.cam!.origin as [number, number, number] };
  const err = Math.hypot(r.pos[0]! - truth[0], r.pos[1]! - truth[1], r.pos[2]! - truth[2]);
  // щелчок — центр пикселя (±0.5 px); пиксель на расстоянии метки ~0.2 м, поэтому мерим в пикселях: на кадрах без щелчка
  const unclicked: Record<number, number> = {};
  for (const j of [5, 10, 20, 27]) {
    const q = projectSource(takeCamera({ frames: 150 }, 5 * j + 2), threeToSource(r.pos as [number, number, number], world), { w: W, h: H })!;
    const m = markerCentroid(video[j]!, W, H, 0)!;
    unclicked[j] = Math.hypot(q.x - m.x, q.y - m.y);
  }
  report.triangulation = { ...r, truth, errM: err, unclickedPx: unclicked };
  expect(r.label).not.toBe('rejected');
  expect(r.rms).toBeLessThan(1);
  expect(Math.max(...Object.values(unclicked))).toBeLessThan(1);
  expect(err).toBeLessThan(0.5);
  await page.screenshot({ path: path.join(shots, '1-triangulated.png') });
  const hist = await model<number>('return m.store.history.length');
  await panel.getByRole('button', { name: 'Опора + текст' }).click();
  expect(await model<number>('return m.store.history.length')).toBe(hist + 1);
  const comp = (await doc()).compositions[0]!;
  const text = comp.layers.find((l) => l.type === 'text3d')!, nul = comp.layers.find((l) => l.type === 'null')!;
  expect(text.parent).toBe(nul.id);
  await dispatch([
    { type: 'set_param', target: `compositions/${comp.id}/layers/${text.id}/params/text`, value: 'O' },
    { type: 'set_param', target: `compositions/${comp.id}/layers/${text.id}/params/color`, value: '#00E5FF' },
  ], 'текст O');
  // текст накрывает метку на кадрах, где точку не ставили, — в точном кадре и в превью (один и тот же кадр)
  const texts: Record<string, unknown> = {};
  for (const j of [5, 20, 27]) {
    const t = (j + 0.5) / 60, m = markerCentroid(video[j]!, W, H, 0)!;
    const e = blob(await exact(t), 'cyan')!, p = blob(await preview(t), 'cyan')!;
    texts[`frame${j}`] = { marker: m, exact: e, preview: p };
    for (const b of [e, p]) {
      expect(m.x).toBeGreaterThan(b.box.x0); expect(m.x).toBeLessThan(b.box.x1);
      expect(m.y).toBeGreaterThan(b.box.y0); expect(m.y).toBeLessThan(b.box.y1);
    }
    expect(Math.hypot(e.x - p.x, e.y - p.y)).toBeLessThan(1);
  }
  report.text = texts;
  await page.screenshot({ path: path.join(shots, '2-text-on-anchor.png') });
}, 240000);

it('вторая точка (2 кадра) + частицы: модули по умолчанию; частицы из точки — на метке', async () => {
  if (!gl) return;
  const panel = await triangulate([3, 25]);
  const hist = await model<number>('return m.store.history.length');
  await panel.getByRole('button', { name: 'Опора + частицы' }).click();
  expect(await model<number>('return m.store.history.length')).toBe(hist + 1);
  const comp = (await doc()).compositions[0]!;
  const em = comp.layers.find((l) => l.type === 'emitter')!;
  expect(em.stack.map((i) => i.type)).toEqual(['spawnRate', 'shape', 'init', 'overLife', 'render']);
  const base = `compositions/${comp.id}/layers/${em.id}`;
  const id = (type: string) => em.stack.find((i) => i.type === type)!.id;
  // для замера: частицы неподвижны и выходят из одной точки (фонтан по умолчанию разлетается)
  await dispatch([
    { type: 'set_param', target: `${base}/stack/${id('init')}/params/speed`, value: 0 },
    { type: 'set_param', target: `${base}/stack/${id('init')}/params/speedVar`, value: 0 },
    { type: 'set_param', target: `${base}/stack/${id('init')}/params/sizeVar`, value: 0 },
    { type: 'set_param', target: `${base}/stack/${id('init')}/params/size`, value: 1.2 },
    { type: 'set_param', target: `${base}/stack/${id('render')}/params/softness`, value: 0 },
    { type: 'set_param', target: `${base}/stack/${id('shape')}/params/kind`, value: 'point' },
    { type: 'set_param', target: `${base}/stack/${id('render')}/params/blend`, value: 'alpha' },
    { type: 'set_stack', target: base, item: id('overLife'), enabled: false },
    { type: 'set_local_layer', comp: comp.id, layer: comp.layers.find((l) => l.type === 'text3d')!.id, enabled: false },
  ], 'частицы для замера');
  const png = Buffer.from(await page.evaluate(`window.__frame(${10.5 / 60}, ${W})`) as string, 'base64');
  await fs.writeFile(path.join(shots, '3-particles-frame.png'), png);
  const m = miss(pngRgba(png), 10)!;
  report.particles = m;
  expect(m.err).toBeLessThan(1);
  await page.screenshot({ path: path.join(shots, '3-particles.png') });
}, 240000);

const SCENARIOS: [string, (shot: string) => unknown[]][] = [
  ['ramp 2 % → 20 % → 1 %', (h) => [{ type: 'set_keys', target: `shots/${h}/params/speed`, keys: [{ time: { s: 0 }, v: 2, ease: 'linear' }, { time: { s: 2 }, v: 20, ease: 'ease' }, { time: { s: 5 }, v: 1, ease: 'linear' }] }]],
  ['реверс', (h) => [{ type: 'set_time_mode', target: `shots/${h}`, mode: 'remap' }, { type: 'set_keys', target: `shots/${h}/params/remap`, keys: [{ time: { s: 0 }, v: 0.499, ease: 'linear' }, { time: { s: 8 }, v: 0, ease: 'linear' }] }]],
  ['стоп-кадр посередине', (h) => [{ type: 'set_time_mode', target: `shots/${h}`, mode: 'speed' }, { type: 'set_keys', target: `shots/${h}/params/speed`, keys: [{ time: { s: 0 }, v: 6, ease: 'hold' }, { time: { s: 2 }, v: 0, ease: 'hold' }, { time: { s: 4 }, v: 6, ease: 'hold' }] }]],
];

it('частицы держатся на метке показанного кадра: ramp, реверс, стоп-кадр — точный кадр и превью', async () => {
  if (!gl) return;
  const shot = await model<string>('return m.doc.shots.find((s) => s.comp).id');
  await dispatch([{ type: 'set_shot', shot, end: { s: 8 } }], 'длиннее');
  const res: Record<string, { checked: number; worst: number; off: number; preview: number }> = {};
  for (const [name, cmds] of SCENARIOS) {
    await dispatch(cmds(shot), name);
    const d = await doc();
    let checked = 0, worst = 0, off = 0, pv = 0;
    for (const t of [0.3, 1.1, 1.9, 2.6, 3.3, 4.4, 5.2, 6.1, 7.4]) {
      const j = shownFrame(d, t);
      if (j === null) continue;
      const m = miss(await exact(t), j);
      if (!m) continue;
      worst = Math.max(worst, m.err); off = Math.max(off, m.off); checked++;
      if (t === 1.9 || t === 5.2) { const q = miss(await preview(t), j); if (q) pv = Math.max(pv, q.err); }
    }
    res[name] = { checked, worst, off, preview: pv };
    expect(checked, name).toBeGreaterThan(4);
    expect(worst, name).toBeLessThan(1.5);
    expect(pv, name).toBeLessThan(2);
  }
  report.scenarios = res;
  await page.screenshot({ path: path.join(shots, '4-freeze-preview.png') });
}, 300000);

it('пререндер и экспорт PNG (стоп-кадр посередине): частицы на метке в каждом проверенном кадре', async () => {
  if (!gl) return;
  await page.waitForTimeout(300);
  await model('m.select(null); m.startPrerender(); return null;');
  const end = Date.now() + 200000;
  while (Date.now() < end && await model<boolean>('return !!m.prerender;')) await page.waitForTimeout(250);
  const d = await doc();
  const target = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight hlae tri out ')), 'seq');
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
  report.prerenderExport = { checked, worstExp, worstPre, files: files.length };
  expect(checked).toBeGreaterThan(4);
  expect(worstExp).toBeLessThan(1.5);
  expect(worstPre).toBeLessThan(2);
  await fs.copyFile(path.join(target, files[200]!), path.join(shots, '5-export-frame-200.png'));
}, 400000);
