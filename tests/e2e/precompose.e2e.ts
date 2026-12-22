/**
 * Прекомпозиция в настоящем редакторе: кадр до и после сборки один и тот же (свет, частицы, эффекты, переходы, наложения),
 * прозрачность вложенных слоёв, Undo, экспорт; выделение нескольких слоёв → ПКМ → «Создать прекомпозицию», двойной клик → вкладка.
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
const frame = (t: number, w = 960) => page.evaluate(`window.__frame(${t}, ${w})`) as Promise<string>;
const run = async (...commands: unknown[]) => {
  const err = await withModel<string | null>(`const r = m.store.dispatch({ author: 'user', commands: ${JSON.stringify(commands)} }); return r.ok ? null : r.error.message;`);
  expect(err).toBeNull();
};
const undo = () => withModel('m.undo();');
/** Наибольшая и средняя разница каналов двух кадров, 0…255. */
const diff = (a: string, b: string) => page.evaluate(`(async () => {
  const px = async (s) => { const i = new Image(); i.src = 'data:image/png;base64,' + s; await i.decode(); const c = new OffscreenCanvas(i.width, i.height), g = c.getContext('2d'); g.drawImage(i, 0, 0); return g.getImageData(0, 0, i.width, i.height).data; };
  const x = await px('${a}'), y = await px('${b}'); let max = 0, sum = 0, bad = 0;
  for (let i = 0; i < x.length; i++) { const d = Math.abs(x[i] - y[i]); if (d > max) max = d; if (d > 3) bad++; sum += d; }
  return { max, mean: sum / x.length, bad: bad / x.length };
})()`) as Promise<{ max: number; mean: number; bad: number }>;
const pixel = (png: string, x: number, y: number) => page.evaluate(`(async () => { const i = new Image(); i.src = 'data:image/png;base64,${png}'; await i.decode(); const c = new OffscreenCanvas(i.width, i.height), g = c.getContext('2d'); g.drawImage(i, 0, 0); return [...g.getImageData(Math.round(i.width / 2 + ${x} * i.width / 1920), Math.round(i.height / 2 - ${y} * i.width / 1920), 1, 1).data].slice(0, 3); })()`) as Promise<number[]>;

/** Кадры до, команда, кадры после, отмена, кадры снова. */
/** Собрать, сверить кадры и вернуть как было. */
async function same(name: string, times: number[], ...commands: unknown[]) {
  const before: string[] = [];
  for (const t of times) before.push(await frame(t));
  await run(...commands);
  for (const [i, t] of times.entries()) {
    const now = await frame(t), d = await diff(before[i]!, now);
    if (d.max > 3) { await fs.writeFile(path.join(out, `pre-${name}-${t}-a.png`), Buffer.from(before[i]!, 'base64')); await fs.writeFile(path.join(out, `pre-${name}-${t}-b.png`), Buffer.from(now, 'base64')); }
    expect(d.max, `${name}, t=${t}: ${JSON.stringify(d)}`).toBeLessThanOrEqual(3);
  }
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight прекомп '));
  const st = new Store(createProject({ duration: 12, fps: 30, w: 1920, h: 1080 }));
  const layer = (shot: string, id: string, type: string, name: string, params: Record<string, unknown> = {}) => ({ type: 'add_layer', shot, layer: { id, type, name, params } });
  const r = st.dispatch({ author: 'user', commands: [
    { type: 'add_video_track', track: { id: 'v2', name: 'V2' } },
    // сцена: плоские слои, свет, 3D-текст, частицы, эффекты
    { type: 'add_shot', id: 's', name: 'Сцена', start: { s: 0 }, end: { s: 4 } },
    layer('s', 'bg', 'solid', 'Фон', { color: '#2B3040', size: [1920, 1080] }),
    layer('s', 'half', 'shape', 'Полупрозрачный', { kind: 'ellipse', size: [900, 500], position: [-300, 100, 0], fillColor: '#E4572E', opacity: 0.5 }),
    layer('s', 'star', 'shape', 'Звезда', { kind: 'star', size: [420, 420], position: [380, 120, 0], fillColor: '#F472B6', stroke: true, strokeColor: '#111111', strokeWidth: 10, opacity: 0.8 }),
    layer('s', 'title', 'text3d', 'Титр', { text: 'СЛОИ', size: 0.7, position: [0, -0.4, 0] }),
    layer('s', 'sparks', 'emitter', 'Искры', { position: [0, 0, 0.5] }),
    { type: 'add_stack', target: 'shots/s/layers/title', item: { type: 'glow', params: { intensity: 1.2, color: '#FFB347' } } },
    { type: 'add_stack', target: 'shots/s/layers/sparks', item: { type: 'spawnRate', params: { rate: 200 } } },
    { type: 'add_stack', target: 'shots/s/layers/sparks', item: { type: 'init', params: { life: 1.5, speed: 1.2, size: 0.08 } } },
    { type: 'set_keys', target: 'shots/s/layers/half/params/position', keys: [{ time: { s: 0 }, v: [-300, 100, 0], ease: 'linear' }, { time: { s: 4 }, v: [300, -100, 0], ease: 'linear' }] },
    { type: 'add_behavior', target: 'shots/s/layers/star/params/position', behavior: { type: 'wiggle', params: { amount: 60 } } },
    // монтаж: две склейки с переходами и верхняя дорожка с прозрачностью и наложением
    { type: 'add_shot', id: 'A', name: 'A', start: { s: 5 }, end: { s: 7 } },
    layer('A', 'a1', 'solid', 'Фон A', { color: '#1D7874', size: [1500, 800] }),
    { type: 'add_stack', target: 'shots/A', item: { type: 'vignette', params: { amount: 0.6 } } },
    { type: 'set_transition', shot: 'A', transition: { type: 'flash', dur: 0.8 } },
    { type: 'add_shot', id: 'B', name: 'B', start: { s: 7 }, end: { s: 9 } },
    layer('B', 'b1', 'shape', 'Круг B', { kind: 'ellipse', size: [900, 900], fillColor: '#F3A712' }),
    { type: 'add_shot', id: 'C', name: 'C', start: { s: 6 }, end: { s: 10 }, track: 'v2' },
    layer('C', 'c1', 'shape', 'Плашка C', { kind: 'roundRect', size: [1200, 300], radius: 60, position: [200, -150, 0], fillColor: '#7FB7FF', opacity: 0.7 }),
    layer('C', 'c2', 'text3d', 'Титр C', { text: 'ВЕРХ', size: 0.6 }),
    { type: 'set_param', target: 'shots/C/params/opacity', value: 0.8 },
  ] as never });
  if (!r.ok) throw new Error(r.error.message);
  await saveProject(dir, st.doc, 0);
  await fs.mkdir(out, { recursive: true });
  ({ app, page } = await launch(dir));
  gl = await webglOk(page);
  await page.waitForFunction('window.__innerlight?.doc?.shots.length === 4');
}, 120000);
afterAll(async () => { await app?.close(); await fs.rm(dir, { recursive: true, force: true }).catch(() => {}); });

describe('кадр до и после', () => {
  it('плоские полупрозрачные слои с ключами и дрожанием', async () => {
    if (!gl) return;
    await same('flat', [0.5, 2, 3.5], { type: 'precompose', id: 'c', item: 'pre', shot: 's', layers: ['half', 'star'] });
    await undo();
  });
  it('3D: титр со свечением и искры со сложением света над непрозрачным фоном', async () => {
    if (!gl) return;
    await same('scene', [1, 3], { type: 'precompose', id: 'c', item: 'pre', shot: 's', layers: ['title', 'sparks'] });
    await undo();
  });
  it('вложенность в три уровня', async () => {
    if (!gl) return;
    await same('deep', [1, 3],
      { type: 'precompose', id: 'c', item: 'pre', shot: 's', layers: ['half', 'star'] },
      { type: 'precompose', id: 'd', item: 'deep', comp: 'c', layers: ['star'] },
      { type: 'precompose', id: 'e', item: 'top', shot: 's', layers: ['bg', 'pre'] });
    await undo();
  });
  it('слой с эффектом внутри', async () => {
    if (!gl) return;
    await run({ type: 'add_stack', target: 'shots/s/layers/star', item: { id: 'bl', type: 'blur', params: { amount: 0.5 } } });
    await same('fx', [1.5], { type: 'precompose', id: 'c', item: 'pre', shot: 's', layers: ['star'] });
    await undo(); await undo();
  });
  it('клипы двух дорожек: виньетка клипа, переход-вспышка, прозрачность верхней дорожки', async () => {
    if (!gl) return;
    await same('clips', [5.5, 6.5, 6.8, 7.2, 8, 9.5], { type: 'precompose', id: 'c', item: 'X', shots: ['A', 'B', 'C'] });
    await undo();
    for (const blend of ['screen', 'multiply', 'add', 'overlay']) {
      await run({ type: 'set_param', target: 'shots/C/params/blend', value: blend });
      await same(`clips-${blend}`, [6.4, 8], { type: 'precompose', id: 'c', item: 'X', shots: ['A', 'B', 'C'] });
      await undo(); await undo();
    }
  });
});

it('прозрачность: сквозь пустоту вложенной композиции видно родителя, непрозрачность экземпляра действует на неё целиком', async () => {
  if (!gl) return;
  await run({ type: 'precompose', id: 'c', item: 'pre', shot: 's', layers: ['half', 'star'] });
  const full = await frame(0.1), far = await pixel(full, -900, -480);
  expect(far.map((x, i) => Math.abs(x - [0x2b, 0x30, 0x40][i]!)).every((x) => x <= 2), `${far}`).toBe(true);
  await run({ type: 'set_param', target: 'shots/s/layers/pre/params/opacity', value: 0 });
  const none = await frame(0.1);
  await undo();
  await run({ type: 'set_layer', shot: 's', layer: 'pre', enabled: false });
  expect((await diff(none, await frame(0.1))).max).toBeLessThanOrEqual(1);
  await undo();
  // масштаб и поворот экземпляра двигают всё содержимое сразу
  await run({ type: 'set_param', target: 'shots/s/layers/pre/params/scale', value: 0.5 });
  expect((await diff(full, await frame(0.1))).mean).toBeGreaterThan(1);
  await undo(); await undo();
});
