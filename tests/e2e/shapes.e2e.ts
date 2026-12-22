/**
 * «Плашка» и «Фигура» в настоящем редакторе: цвет в кадре — точно заданный, обводка и прозрачность на месте,
 * эффекты слоя не портят фон, добавление и правка — через интерфейс, отмена, экспортный кадр = превью.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { Store } from '../../src/core/store.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, openTab, out, runAction, webglOk } from './launch.js';

let app: ElectronApplication, page: Page, dir: string, gl = true;
const withModel = <T,>(fn: string) => page.evaluate(`(async (m) => { ${fn} })(window.__innerlight)`) as Promise<T>;
const frame = (t: number, w = 960) => page.evaluate(`window.__frame(${t}, ${w})`) as Promise<string>;
/** Цвет в точке кадра; x, y — пиксели клипа от центра, y вверх. */
const pixels = (png: string, pts: [number, number][]) => page.evaluate(`(async () => {
  const i = new Image(); i.src = 'data:image/png;base64,${png}'; await i.decode();
  const c = new OffscreenCanvas(i.width, i.height), g = c.getContext('2d'); g.drawImage(i, 0, 0);
  return ${JSON.stringify(pts)}.map(([x, y]) => [...g.getImageData(Math.round(i.width / 2 + x * i.width / 1920), Math.round(i.height / 2 - y * i.width / 1920), 1, 1).data].slice(0, 3));
})()`) as Promise<number[][]>;
const near = (a: number[], hex: string, tol: number, what: string) => {
  const b = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  for (let i = 0; i < 3; i++) expect(Math.abs(a[i]! - b[i]!), `${what}: ${a} вместо ${b}`).toBeLessThanOrEqual(tol);
};

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight фигуры '));
  const st = new Store(createProject({ duration: 4, fps: 30, w: 1920, h: 1080 }));
  const shape = (id: string, name: string, params: Record<string, unknown>) => ({ type: 'add_layer', shot: 's', layer: { id, type: 'shape', name, params } });
  const r = st.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 's', name: 'Фигуры', start: { s: 0 }, end: { s: 4 } },
    { type: 'add_layer', shot: 's', layer: { id: 'bg', type: 'solid', name: 'Фон', params: { color: '#2B3040', size: [1920, 1080] } } },
    shape('rect', 'Прямоугольник', { kind: 'rect', size: [300, 200], position: [-600, 250, 0], fillColor: '#E4572E' }),
    shape('rrect', 'Скруглённый', { kind: 'roundRect', size: [300, 200], radius: 60, position: [0, 250, 0], fillColor: '#F3A712', stroke: true, strokeColor: '#FFFFFF', strokeWidth: 20 }),
    shape('ell', 'Эллипс', { kind: 'ellipse', size: [300, 200], position: [600, 250, 0], fillColor: '#29335C', stroke: true, strokeColor: '#4FD1C5', strokeWidth: 12, strokeAlign: 'outside' }),
    shape('poly', 'Шестиугольник', { kind: 'polygon', sides: 6, size: [260, 260], position: [-600, -200, 0], fillColor: '#A8C686', opacity: 0.5 }),
    shape('star', 'Звезда', { kind: 'star', size: [280, 280], position: [0, -200, 0], fillColor: '#F472B6', stroke: true, strokeColor: '#111111', strokeWidth: 10 }),
    shape('line', 'Линия', { kind: 'line', size: [360, 1], position: [600, -200, 0], rotation: [0, 0, 30], stroke: true, strokeColor: '#FFFFFF', strokeWidth: 24, strokeCap: 'round' }),
    shape('fade', 'Белый 50 %', { kind: 'ellipse', size: [100, 100], position: [0, 0, 0], opacity: 0.5 }),
    shape('ring', 'Кольцо', { kind: 'ellipse', size: [120, 120], position: [600, -420, 0], fill: false, stroke: true, strokeColor: '#FFD166', strokeWidth: 16 }),
    { type: 'set_keys', target: 'shots/s/layers/rect/params/position', keys: [{ time: { s: 2 }, v: [-600, 250, 0], ease: 'linear' }, { time: { s: 3 }, v: [-300, 250, 0], ease: 'linear' }] },
  ] as never });
  if (!r.ok) throw new Error(r.error.message);
  await saveProject(dir, st.doc, 0);
  await fs.mkdir(out, { recursive: true });
  ({ app, page } = await launch(dir));
  gl = await webglOk(page);
  await page.waitForFunction('window.__innerlight?.doc?.shots.length === 1');
}, 120000);
afterAll(async () => { await app?.close(); await fs.rm(dir, { recursive: true, force: true }).catch(() => {}); });

it('кадр: цвет точно задан, обводка нужной толщины, полупрозрачность один раз, ключи двигают', async () => {
  if (!gl) return;
  const png = await frame(1, 1280);
  await fs.writeFile(path.join(out, 'shapes-frame.png'), Buffer.from(png, 'base64'));
  const p = await pixels(png, [[-900, 500], [-600, 250], [0, 250], [0, 350], [-145, 345], [600, 250], [600, 356], [600, 343], [0, -200], [600, -200], [600, -420], [600, -364], [-600, -200], [0, 0]]);
  near(p[0]!, '#2B3040', 2, 'фон');
  near(p[1]!, '#E4572E', 2, 'прямоугольник');
  near(p[2]!, '#F3A712', 2, 'скруглённый: заливка');
  near(p[3]!, '#FFFFFF', 3, 'скруглённый: обводка');
  near(p[4]!, '#2B3040', 2, 'скруглённый: угол пуст');
  near(p[5]!, '#29335C', 2, 'эллипс');
  near(p[6]!, '#4FD1C5', 3, 'обводка снаружи');
  near(p[7]!, '#29335C', 3, 'внутри обводки нет');
  near(p[8]!, '#F472B6', 2, 'звезда');
  near(p[9]!, '#FFFFFF', 3, 'линия');
  near(p[10]!, '#2B3040', 2, 'кольцо без заливки');
  near(p[11]!, '#FFD166', 3, 'кольцо');
  // половина — действительно посередине между фоном и цветом (белый и светлые тона не «выгорают»), ровно по всей фигуре: швов сетки не видно
  const half = p[12]!;
  near(half, '#6A7B63', 24, 'половина');
  near(p[13]!, '#959799', 24, 'белый на 50 %');
  const flat = await pixels(png, [[-560, -200], [-600, -160], [-640, -230], [-600, -100], [-520, -200]]);
  for (const c of flat) for (let i = 0; i < 3; i++) expect(Math.abs(c[i]! - half[i]!)).toBeLessThanOrEqual(2);
  const moved = await pixels(await frame(2.5), [[-450, 250], [-740, 250]]);
  near(moved[0]!, '#E4572E', 2, 'ключ позиции'); near(moved[1]!, '#2B3040', 2, 'прежнее место');
});

it('эффект слоя: размывается только фигура, фон под ней остаётся своего цвета', async () => {
  if (!gl) return;
  await withModel(`m.dispatch([{ type: 'add_stack', target: 'shots/s/layers/star', item: { id: 'bl', type: 'blur', params: { amount: 0.5 } } }, { type: 'add_stack', target: 'shots/s/layers/rect', item: { type: 'pixelate', params: { size: 30 } } }], 'эффекты');`);
  const png = await frame(1, 1280);
  await fs.writeFile(path.join(out, 'shapes-fx.png'), Buffer.from(png, 'base64'));
  const [far, center, tip] = await pixels(png, [[-300, 0], [0, -200], [0, -66]]);
  near(far!, '#2B3040', 2, 'фон');
  expect(center![0]).toBeGreaterThan(150);
  expect(Math.abs(tip![0]! - 0x11)).toBeGreaterThan(20); // обводка у вершины размылась
  await withModel('m.undo();');
  near((await pixels(await frame(1, 1280), [[0, -200]]))[0]!, '#F472B6', 2, 'после отмены');
});

it('интерфейс: плитка и палитра создают слой, инспектор показывает параметры вида, отмена убирает', async () => {
  await withModel(`m.setMode('scene'); m.seek(1);`);
  await runAction(page, 'Добавить слой: Плашка');
  expect(await withModel<string>('return m.doc.shots[0].layers.at(-1).type;')).toBe('solid');
  await withModel('m.undo();');
  await runAction(page, 'Добавить слой: Фигура');
  const id = await withModel<string>('return m.selection.id;');
  const insp = page.locator('.insp');
  await insp.getByRole('combobox', { name: 'Фигура' }).selectOption({ label: 'Звезда' });
  await insp.getByRole('checkbox', { name: 'Обводка', exact: true }).check();
  await insp.getByText('Толщина обводки').first().waitFor();
  expect(await insp.getByText('Скругление').count()).toBe(0);
  const params = await withModel<Record<string, { value: unknown }>>(`return m.doc.shots[0].layers.find((l) => l.id === '${id}').params;`);
  expect([params.kind!.value, params.stroke!.value]).toEqual(['star', true]);
  await openTab(page, 'Слои').catch(() => {});
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(out, 'shapes-editor.png') });
  for (let i = 0; i < 3; i++) await withModel('m.undo();');
  expect(await withModel<number>('return m.doc.shots[0].layers.length;')).toBe(10);
});
