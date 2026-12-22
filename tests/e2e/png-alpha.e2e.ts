/**
 * Прозрачность PNG снаружи и внутри: одна картинка с альфой прямо в шоте, в композиции, в композиции композиции,
 * на верхней видеодорожке, уменьшенная и с эффектом. Кадры превью, пререндера и экспорта сверяются между собой и с фоном.
 * Под прозрачным местом в файле спрятан яркий цвет — если альфу где-то потеряют или смешают неправильно, он вылезет.
 */
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { Store } from '../../src/core/store.js';
import { resolveFfmpeg } from '../../src/node/export.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, out, webglOk } from './launch.js';

const ffmpeg = resolveFfmpeg(), W = 640, H = 360, FPS = 10;
let app: ElectronApplication, page: Page, dir: string, work: string, gl = true;
const withModel = <T,>(fn: string) => page.evaluate(`(async (m) => { ${fn} })(window.__innerlight)`) as Promise<T>;

/** Случаи: каждый — своя секунда клипа. */
const CASES = ['шот', 'композиция', 'вложенность 2', 'композиция как дорожка', 'дорожка V2', 'дорожка V2, композиция', 'шот, 37 %', 'вложенность 2, 37 %', 'непрозрачность экземпляра 50 %', 'размытие в шоте', 'размытие внутри', 'плоскость в 3D', 'плоскость в 3D-композиции'] as const;
type Case = (typeof CASES)[number];
const at = (c: Case) => CASES.indexOf(c) + 0.5;

function build(png: string) {
  const st = new Store(createProject({ duration: CASES.length, fps: FPS, w: W, h: H }));
  const pic = (params = {}) => ({ type: 'media', name: 'PNG', source: 'media:p', params });
  const cmds: object[] = [
    { type: 'add_media', media: { id: 'p', name: 'альфа.png', file: png, kind: 'image', w: 320, h: 180, dur: null, fps: null, alpha: true, audio: false } },
    { type: 'add_video_track', track: { id: 'v2', name: 'V2' } },
  ];
  for (const [id, kind, layer] of [['a', '2d', { id: 'pa', ...pic() }], ['a2', '2d', { id: 'na', type: 'comp', name: 'Внутри', source: 'comp:a' }], ['blur', '2d', { id: 'pb', ...pic() }], ['deep', '3d', { id: 'p3', ...pic({ space: 'scene' }) }]] as const) {
    cmds.push({ type: 'add_composition', id, name: id, kind, w: W, h: H, fps: FPS, duration: 20 }, { type: 'add_local_layer', comp: id, layer });
  }
  cmds.push({ type: 'add_stack', target: 'compositions/blur/layers/pb', item: { id: 'b1', type: 'blur' } });
  const inst = (source: string, params = {}) => ({ type: 'comp', name: 'Экземпляр', source: `comp:${source}`, params });
  const top: Record<Case, object | null> = {
    'шот': pic(), 'композиция': inst('a'), 'вложенность 2': inst('a2'), 'композиция как дорожка': inst('a2', { mix: 'track' }), 'дорожка V2': null, 'дорожка V2, композиция': null,
    'шот, 37 %': pic({ scale: 0.37 }), 'вложенность 2, 37 %': inst('a2', { scale: 0.37 }), 'непрозрачность экземпляра 50 %': inst('a2', { opacity: 0.5 }),
    'размытие в шоте': pic(), 'размытие внутри': inst('blur'), 'плоскость в 3D': pic({ space: 'scene' }), 'плоскость в 3D-композиции': inst('deep'),
  };
  CASES.forEach((c, i) => {
    const is3d = c.startsWith('плоскость');
    cmds.push({ type: 'add_shot', id: `s${i}`, name: c, start: { s: i }, end: { s: i + 1 }, camera: is3d }, { type: 'add_layer', shot: `s${i}`, layer: { type: 'solid', name: 'Фон', params: { color: '#2040C0', size: [W, H] } } });
    if (top[c]) cmds.push({ type: 'add_layer', shot: `s${i}`, layer: { id: `t${i}`, ...top[c] } });
    if (c === 'дорожка V2') cmds.push({ type: 'add_shot', id: 'up1', name: 'Верх', start: { s: i }, end: { s: i + 1 }, track: 'v2', camera: false }, { type: 'add_layer', shot: 'up1', layer: { id: 'u1', ...pic() } });
    if (c === 'дорожка V2, композиция') cmds.push({ type: 'add_shot', id: 'up2', name: 'Верх 2', start: { s: i }, end: { s: i + 1 }, track: 'v2', comp: 'a2' });
    if (c === 'размытие в шоте') cmds.push({ type: 'add_stack', target: `shots/s${i}/layers/t${i}`, item: { id: 'b0', type: 'blur' } });
  });
  const r = st.dispatch({ author: 'user', commands: cmds });
  if (!r.ok) throw new Error(r.error.message);
  return st.doc;
}
const GRAB = `const grab = (src) => { const c = new OffscreenCanvas(${W}, ${H}), g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(src, 0, 0, ${W}, ${H}); const d = g.getImageData(0, 0, ${W}, ${H}).data; const o = []; for (let i = 0; i < d.length; i += 4) o.push(d[i], d[i + 1], d[i + 2]); return o; };`;
type Img = Uint8Array;
const px = (a: Img, x: number, y: number) => { const i = (Math.round(H / 2 - y) * W + Math.round(W / 2 + x)) * 3; return [a[i]!, a[i + 1]!, a[i + 2]!]; };
/** Середины четырёх полос PNG: альфа 0, 1/3, 2/3, 1. */
const bands = (a: Img, k = 1) => [-120, -40, 40, 120].map((x) => px(a, x * k, 0));
const far = (a: Img, b: Img) => { let m = 0; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i]! - b[i]!)); return m; };
const mean = (a: Img, b: Img) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i]! - b[i]!); return s / a.length; };

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight альфа ')); work = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight out '));
  const png = path.join(work, 'альфа.png');
  // полосы по 80 px: альфа 0 / 85 / 170 / 255; цвет оранжевый, под нулевой альфой — пурпур
  const r = spawnSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=320x180', '-vf', "format=rgba,geq=r='255':g='if(lt(X,80),0,160)':b='if(lt(X,80),255,0)':a='85*floor(X/80)'", '-frames:v', '1', png], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  await saveProject(dir, build(png), 0);
  await fs.mkdir(out, { recursive: true });
  ({ app, page } = await launch(dir));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1600, 960));
  gl = await webglOk(page);
  const end = Date.now() + 30000;
  while (Date.now() < end && !(await withModel<boolean>(`return !!m.doc && m.media.status(m.doc.media[0]) === 'ready';`))) await page.waitForTimeout(100);
  await withModel("m.setPreviewQuality('full'); return null;");
}, 120000);
afterAll(async () => { await app?.close(); for (const d of [dir, work]) await fs.rm(d, { recursive: true, force: true }).catch(() => {}); });

const shown = new Map<Case, Img>();
describe('прозрачность PNG', () => {
  it('превью: внутри и снаружи одинаково, под прозрачным — фон, край без чужого цвета', async () => {
    if (!gl) return;
    for (const c of CASES) {
      shown.set(c, Uint8Array.from(await withModel<number[]>(`${GRAB} m.pause(); m.seek(${at(c)}, { free: true }); await new Promise((r) => setTimeout(r, 150)); m.renderNow(); return grab(document.querySelector('[data-testid=viewport]'));`)));
      if (c === 'вложенность 2') await page.screenshot({ path: path.join(out, 'png-alpha-nested.png') });
    }
    const v = (c: Case) => shown.get(c)!, k = (c: Case) => (c.includes('37') ? 0.37 : c.startsWith('плоскость') ? 0.7 : 1);
    const BG = [32, 64, 192], TOP = [255, 160, 0];
    const near = (a: number[], b: number[], d = 3) => a.every((x, q) => Math.abs(x - b[q]!) <= d);
    for (const c of CASES) {
      const b = bands(v(c), k(c));
      expect(near(b[0]!, BG), `${c}: прозрачное место ${b[0]}`).toBe(true);
      if (!c.startsWith('непрозрачность')) expect(near(b[3]!, TOP), `${c}: непрозрачное место ${b[3]}`).toBe(true);
      // полупрозрачное — между фоном и цветом, и чем больше альфа, тем ближе к цвету
      for (const q of [0, 1]) expect(b[0]![q]! < b[1]![q]! && b[1]![q]! < b[2]![q]! && b[2]![q]! < b[3]![q]! + 1, `${c}: ${JSON.stringify(b)}`).toBe(true);
      expect(b[1]![2]! < BG[2]! && b[2]![2]! < b[1]![2]!, `${c}: синий ${JSON.stringify(b)}`).toBe(true);
    }
    // вложенность не меняет ни точки: снаружи = в композиции = в композиции композиции
    for (const [a, b] of [['шот', 'композиция'], ['шот', 'вложенность 2'], ['дорожка V2', 'дорожка V2, композиция'], ['дорожка V2', 'композиция как дорожка'], ['размытие в шоте', 'размытие внутри']] as [Case, Case][]) expect(far(v(a), v(b)), `${a} ↔ ${b}`).toBeLessThanOrEqual(2);
    expect(mean(v('плоскость в 3D'), v('плоскость в 3D-композиции'))).toBeLessThan(0.5);
    expect(mean(v('шот, 37 %'), v('вложенность 2, 37 %'))).toBeLessThan(0.5);
    // 50 % экземпляра: альфа делится пополам — непрозрачное место становится как 2/3 · 3/4
    expect(near(bands(v('непрозрачность экземпляра 50 %'))[2]!, bands(v('вложенность 2'))[1]!)).toBe(true);
  }, 60000);

  it('пререндер и экспорт — та же картинка', async () => {
    if (!gl) return;
    await withModel('m.startPrerender(); return null;');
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
    const raw = spawnSync(ffmpeg, ['-v', 'error', '-start_number', '1', '-i', path.join(target, 'frame_%05d.png'), '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 512 * 1024 * 1024 }).stdout;
    expect(raw.length).toBe(W * H * 3 * CASES.length * FPS);
    const report: Record<string, number[]> = {};
    for (const c of CASES) {
      const i = Math.round(at(c) * FPS), pv = shown.get(c)!, exp = raw.subarray(i * W * H * 3, (i + 1) * W * H * 3);
      const pre = Uint8Array.from(await withModel<number[]>(`${GRAB} const b = m.cache.get(${i}); return b ? grab(b) : [];`));
      expect(pre.length, `${c}: кадра нет в пререндере`).toBe(pv.length);
      report[c] = [mean(pv, pre), mean(pv, exp)];
      expect(mean(pv, pre), `${c}: пререндер`).toBeLessThan(0.5);
      expect(mean(pv, exp), `${c}: экспорт`).toBeLessThan(1.5); // холст вьюпорта приведён к размеру кадра — отличаются только края
      for (const [q, b] of bands(exp, c.includes('37') ? 0.37 : 1).entries()) expect(Math.max(...b.map((x, z) => Math.abs(x - bands(pv, c.includes('37') ? 0.37 : 1)[q]![z]!))), `${c}: полоса ${q}`).toBeLessThanOrEqual(3);
    }
    await fs.writeFile(path.join(out, 'png-alpha-diff.json'), JSON.stringify(report, null, 1));
  }, 180000);
});
