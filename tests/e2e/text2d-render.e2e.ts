/**
 * «2D-текст» в настоящем рендере: точный цвет, место в пикселях, эффекты, маска, прекомпозиция, сцена, эхо, частицы, экспорт = превью,
 * пределы памяти, старый 3D-текст рядом. Интерфейс — в text2d-ui.e2e.ts.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { Store } from '../../src/core/store.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, out, webglOk } from './launch.js';

let app: ElectronApplication, page: Page, dir: string, gl = true;
const withModel = <T,>(fn: string) => page.evaluate(`(async (m) => { ${fn} })(window.__innerlight)`) as Promise<T>;
const frame = (t: number, w = 1280) => page.evaluate(`window.__frame(${t}, ${w})`) as Promise<string>;
const save = (name: string, png: string) => fs.writeFile(path.join(out, name), Buffer.from(png, 'base64'));
/** Пиксели кадра: для каждой точки (пиксели клипа от центра, y вверх) — цвет; box — рамка пикселей, отличных от фона. */
const pixels = (png: string, pts: [number, number][]) => page.evaluate(`(async () => {
  const i = new Image(); i.src = 'data:image/png;base64,${png}'; await i.decode();
  const c = new OffscreenCanvas(i.width, i.height), g = c.getContext('2d'); g.drawImage(i, 0, 0);
  return ${JSON.stringify(pts)}.map(([x, y]) => [...g.getImageData(Math.round(i.width / 2 + x * i.width / 1920), Math.round(i.height / 2 - y * i.width / 1920), 1, 1).data].slice(0, 3));
})()`) as Promise<number[][]>;
/** Рамка (в пикселях клипа от центра, y вверх) и средняя яркость пикселей ярче порога. */
const bright = (png: string, min = 40) => page.evaluate(`(async () => {
  const i = new Image(); i.src = 'data:image/png;base64,${png}'; await i.decode();
  const c = new OffscreenCanvas(i.width, i.height), g = c.getContext('2d'); g.drawImage(i, 0, 0);
  const d = g.getImageData(0, 0, i.width, i.height).data; let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1, n = 0;
  for (let y = 0; y < i.height; y++) for (let x = 0; x < i.width; x++) { const k = (y * i.width + x) * 4; if (Math.max(d[k], d[k+1], d[k+2]) > ${min}) { n++; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); } }
  const s = 1920 / i.width; return n ? { x0: (x0 - i.width / 2) * s, x1: (x1 + 1 - i.width / 2) * s, y1: (i.height / 2 - y0) * s, y0: (i.height / 2 - y1 - 1) * s, n } : null;
})()`) as Promise<{ x0: number; x1: number; y0: number; y1: number; n: number } | null>;
/** Среднее и наибольшее отличие двух кадров (0…255). */
const diff = (a: string, b: string) => page.evaluate(`(async () => {
  const load = async (s) => { const i = new Image(); i.src = 'data:image/png;base64,' + s; await i.decode(); const c = new OffscreenCanvas(i.width, i.height), g = c.getContext('2d'); g.drawImage(i, 0, 0); return g.getImageData(0, 0, i.width, i.height).data; };
  const [x, y] = [await load('${a}'), await load('${b}')]; let sum = 0, max = 0;
  for (let k = 0; k < x.length; k++) { const d = Math.abs(x[k] - y[k]); sum += d; max = Math.max(max, d); }
  return { mean: sum / x.length, max };
})()`) as Promise<{ mean: number; max: number }>;
const near = (a: number[], hex: string, tol: number, what: string) => {
  const b = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  for (let i = 0; i < 3; i++) expect(Math.abs(a[i]! - b[i]!), `${what}: ${a} вместо ${b}`).toBeLessThanOrEqual(tol);
};

/** Шоты по секунде: у каждого своя проверка. Время проверки — середина. */
const SHOTS = ['plain', 'turn', 'half', 'scene', 'glow', 'matte', 'comp', 'zoom', 'echo', 'blur', 'emit', 'old'] as const;
const at = (s: (typeof SHOTS)[number]) => SHOTS.indexOf(s) + 0.5;
const BLOCK = { text: 'ШШШ', font: 'bundled:russo-one', size: 300 };

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight текст '));
  const st = new Store(createProject({ duration: SHOTS.length, fps: 10, bpm: 120, w: 1920, h: 1080 }));
  const text = (shot: string, params: object, id = `${shot}T`) => ({ type: 'add_layer', shot, layer: { id, type: 'text2d', name: 'Текст', params: { ...BLOCK, ...params } } });
  const run = (...commands: object[]) => { const r = st.dispatch({ author: 'user', commands: commands as never }); if (!r.ok) throw new Error(r.error.message); };
  run(...SHOTS.map((id, i) => ({ type: 'add_shot', id, name: id, start: { s: i }, end: { s: i + 1 } })));
  run(
    text('plain', { fillColor: '#E4572E' }),
    text('turn', { position: [300, 200, 0], rotation: [0, 0, 90], scale: 0.5 }),
    { type: 'add_layer', shot: 'half', layer: { id: 'halfB', type: 'solid', name: 'Фон', params: { color: '#2060A0', size: [1920, 1080] } } }, text('half', { opacity: 0.5 }),
    text('scene', { space: 'scene', size: 100, rotation: [0, 50, 0] }),
    text('glow', { fillColor: '#28E0FF' }), { type: 'add_stack', target: 'shots/glow/layers/glowT', item: { id: 'g', type: 'glow', params: { intensity: 2 } } },
    text('matte', { guide: true }), { type: 'add_layer', shot: 'matte', layer: { id: 'matteS', type: 'solid', name: 'Плашка', params: { color: '#A8C686', size: [1920, 1080] } } },
    { type: 'add_stack', target: 'shots/matte/layers/matteS', item: { id: 'tm', type: 'trackMatte', params: { reference: 'matteT' } } },
    text('comp', { fillColor: '#E4572E' }), { type: 'precompose', id: 'c1', item: 'compI', shot: 'comp', layers: ['compT'] },
    text('zoom', { size: 30, fillColor: '#FFFFFF' }), { type: 'precompose', id: 'c2', item: 'zoomI', shot: 'zoom', layers: ['zoomT'] }, { type: 'set_param', target: 'shots/zoom/layers/zoomI/params/scale', value: 8 },
    text('echo', { size: 120 }), { type: 'set_keys', target: 'shots/echo/layers/echoT/params/position', keys: [{ time: { s: 8 }, v: [-600, 0, 0], ease: 'linear' }, { time: { s: 9 }, v: [600, 0, 0], ease: 'linear' }] },
    { type: 'add_stack', target: 'shots/echo/layers/echoT', item: { id: 'ec', type: 'echo' } },
    text('blur', { size: 120 }), { type: 'set_keys', target: 'shots/blur/layers/blurT/params/position', keys: [{ time: { s: 9 }, v: [-900, 0, 0], ease: 'linear' }, { time: { s: 10 }, v: [900, 0, 0], ease: 'linear' }] },
    { type: 'add_stack', target: 'shots/blur/layers/blurT', item: { id: 'mb', type: 'motionBlur' } },
    { type: 'add_layer', shot: 'old', layer: { id: 'oldT', type: 'text3d', name: '3D', params: { text: 'СТАРЫЙ', size: 0.5 } } },
    { type: 'add_layer', shot: 'emit', layer: { id: 'emitT', type: 'text2d', name: 'Буквы', params: { ...BLOCK, size: 200, guide: true } } },
    { type: 'add_layer', shot: 'emit', layer: { id: 'emitE', type: 'emitter', name: 'Частицы' } },
    ...[['spawnRate', { rate: 3000 }], ['init', { speed: 0, speedVar: 0, size: 0.03, life: 5 }], ['shape', { kind: 'text', source: 'emitT' }]].map(([type, params]) => ({ type: 'add_stack', target: 'shots/emit/layers/emitE', item: { id: `m_${type as string}`, type, params } })),
  );
  await saveProject(dir, st.doc, 0);
  await fs.mkdir(out, { recursive: true });
  ({ app, page } = await launch(dir));
  gl = await webglOk(page);
  await page.waitForFunction(`window.__innerlight?.doc?.shots.length === ${SHOTS.length}`);
}, 120000);
afterAll(async () => { await app?.close(); await fs.rm(dir, { recursive: true, force: true }).catch(() => {}); });

const box = async (s: (typeof SHOTS)[number], w?: number) => (await bright(await frame(at(s), w)))!;

describe('кадр', () => {
  it('цвет точно задан, место — в пикселях композиции, поворот и масштаб на месте', async () => {
    if (!gl) return;
    const png = await frame(at('plain'));
    await save('text2d-plain.png', png);
    const b = (await bright(png))!;
    // середина основания буквы Ш — сплошная заливка
    near((await pixels(png, [[0, b.y0 + 12]]))[0]!, '#E4572E', 3, 'заливка');
    expect((b.x0 + b.x1) / 2).toBeCloseTo(0, -1);
    const t = await box('turn'), w = b.x1 - b.x0;
    expect(t.y1 - t.y0).toBeGreaterThan(w / 2 - 6); expect(t.y1 - t.y0).toBeLessThan(w / 2 + 6);
    expect(Math.abs((t.y0 + t.y1) / 2 - 200)).toBeLessThan(4);
    expect(t.x0).toBeGreaterThan(200); expect(t.x1).toBeLessThan(400);
  });
  it('непрозрачность 50 % — один раз', async () => {
    if (!gl) return;
    const b = await box('plain'), png = await frame(at('half')), p = await pixels(png, [[0, 0], [0, b.y0 + 12], [-800, 400]]);
    near(p[2]!, '#2060A0', 3, 'фон');
    // точный полутон зависит от кривой: проверяется, что он между фоном и текстом и не белый
    for (let i = 0; i < 3; i++) { expect(p[1]![i]!).toBeGreaterThan([0x20, 0x60, 0xa0][i]! + 20); expect(p[1]![i]!).toBeLessThan(235); }
  });
  it('в 3D-сцене: перспектива, размер 1 м = 100 px', async () => {
    if (!gl) return;
    const png = await frame(at('scene')); await save('text2d-scene.png', png);
    const b = (await bright(png))!;
    expect(b.n).toBeGreaterThan(2000); expect(b.x1 - b.x0).toBeLessThan(900);
  });
  it('эффект слоя, трек-маска, прекомпозиция (в том числе увеличенная — без мыла)', async () => {
    if (!gl) return;
    const plain = await box('plain'), glow = await box('glow'), png = await frame(at('matte')), m = (await bright(png))!;
    expect(glow.x1 - glow.x0).toBeGreaterThan(plain.x1 - plain.x0 + 40);
    expect(Math.abs(m.x0 - plain.x0)).toBeLessThan(4); near((await pixels(png, [[0, m.y0 + 12]]))[0]!, '#A8C686', 4, 'маска');
    const comp = await frame(at('comp')), d = await diff(comp, await frame(at('plain')));
    expect(d.mean).toBeLessThan(0.4);
    // 30 px × 8 = 240 px: переход от чёрного к белому — не шире 3 пикселей
    const edge = await page.evaluate(`(async () => { const i = new Image(); i.src = 'data:image/png;base64,${await frame(at('zoom'), 1280)}'; await i.decode(); const c = new OffscreenCanvas(i.width, i.height), g = c.getContext('2d'); g.drawImage(i, 0, 0);
      const d = g.getImageData(0, i.height / 2, i.width, 1).data; let n = 0; for (let x = 0; x < i.width; x++) if (d[x * 4] > 20 && d[x * 4] < 235) n++; return n; })()`) as number;
    expect(edge).toBeLessThanOrEqual(9 * 2 * 3);
  });
  it('эхо и Motion Blur видят текст в другие моменты', async () => {
    if (!gl) return;
    const e = await box('echo'), b = await box('blur');
    expect(e.x1 - e.x0).toBeGreaterThan(420); expect(b.x1 - b.x0).toBeGreaterThan(365);
  });
  it('частицы рождаются из букв', async () => {
    if (!gl) return;
    const png = await frame(at('emit')); await save('text2d-emit.png', png);
    const b = (await bright(png))!;
    expect(b.n).toBeGreaterThan(500); expect((b.x1 - b.x0) / (b.y1 - b.y0)).toBeGreaterThan(2);
  });
  it('старый 3D-текст рисуется как раньше', async () => {
    if (!gl) return;
    const b = await box('old');
    expect(b.n).toBeGreaterThan(5000); expect(b.x1 - b.x0).toBeGreaterThan(b.y1 - b.y0);
  });
  it('неподвижный текст не рисуется заново; память картинок ограничена и отдаётся', async () => {
    if (!gl) return;
    const stats = () => page.evaluate('window.__fxStats()') as Promise<{ textBytes: number; textRasters: number; textImages: number; textures: number }>;
    await frame(at('plain')); const a = await stats(); await frame(at('plain')); const b = await stats();
    expect(b.textRasters).toBe(a.textRasters);
    expect(b.textBytes).toBeLessThan(64 * 1024 * 1024);
    // 130 кадров без остальных слоёв — их картинки отпущены
    await page.evaluate(`(async () => { for (let i = 0; i < 125; i++) await window.__frame(${at('old')}, 160); })()`);
    const c = await stats();
    expect(c.textImages).toBe(0); expect(c.textBytes).toBe(0);
  });
});

it('экспорт = превью: те же пиксели во всех проверочных кадрах', async () => {
  if (!gl) return;
  const target = path.join(dir, 'кадры');
  const r = await withModel<{ ok: boolean; out?: string; error?: string }>(`return await window.innerlight.startExport({ dir: m.project.dir, out: ${JSON.stringify(target)}, format: 'png', scale: 0.5, mb: 1, shutter: 180 });`);
  expect(r.error ?? '').toBe(''); expect(r.ok).toBe(true);
  const files = (await fs.readdir(r.out ?? target)).filter((f) => f.endsWith('.png')).sort();
  expect(files.length).toBe(SHOTS.length * 10);
  for (const s of SHOTS) {
    const i = Math.round(at(s) * 10), a = (await fs.readFile(path.join(r.out ?? target, files[i]!))).toString('base64'), d = await diff(a, await frame(i / 10, 960));
    if (d.max > 2) { await save(`text2d-${s}-export.png`, a); await save(`text2d-${s}-preview.png`, await frame(i / 10, 960)); }
    expect.soft(d.max, `${s}: среднее ${d.mean}`).toBeLessThanOrEqual(2);
  }
}, 240000);
