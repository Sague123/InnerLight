/**
 * Один визуальный язык «Монтажа» и «Сцены»: слой → группы → эффект → параметр → ключи; цвет типа слоя и цвет эффекта,
 * янтарный — только выделение. Кадры обоих режимов — test-results/timeline-language/.
 */
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Locator, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { Store } from '../../src/core/store.js';
import { saveProject } from '../../src/node/project-file.js';
import { fxColor, MAIN_COLOR, TYPE_COLOR } from '../../src/app/renderer/fx-colors.js';
import { launch, out } from './launch.js';

const shots = path.join(out, 'timeline-language');
const L = 'shots/s1/layers/plate', T = 'shots/s1/layers/back';
let app: ElectronApplication, page: Page, dir: string;
const read = <T,>(expression: string) => page.evaluate(`(m => ${expression})(window.__innerlight)`) as Promise<T>;
const snap = (name: string) => page.screenshot({ path: path.join(shots, `${name}.png`) });
const size = async (w: number, h: number) => {
  await app.evaluate(({ BrowserWindow }, [cw, ch]) => { const x = BrowserWindow.getAllWindows()[0]!; x.setMinimumSize(300, 300); x.setContentSize(cw!, ch!); }, [w, h]);
  await page.waitForFunction((x) => innerWidth === x, w);
  await page.waitForTimeout(300);
};
const mode = (name: 'Монтаж' | 'Сцена') => page.locator('header.top').getByRole('tab', { name }).click();
const rgb = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
const css = (l: Locator, prop: string) => l.first().evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), prop);
/** Высота панели таймлайна: чтобы на кадре были видны все уровни дерева. */
const tall = async () => { await read("(m.graphOpen = false, m.changed())"); };

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'innerlight-tl-'));
  const st = new Store(createProject({ duration: 8, fps: 30, w: 320, h: 180 }));
  const r = st.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 's1', name: 'Припев', start: { s: 1 }, end: { s: 6 }, camera: false },
    { type: 'add_layer', shot: 's1', layer: { id: 'plate', type: 'shape', name: 'Плашка' } },
    { type: 'add_layer', shot: 's1', layer: { id: 'back', type: 'solid', name: 'Фон' } },
    { type: 'set_keys', target: `${L}/params/opacity`, keys: [{ id: 'o1', time: { s: 1.5 }, v: 0.2, ease: 'ease' }, { id: 'o2', time: { s: 4 }, v: 1, ease: 'ease' }] },
    { type: 'add_stack', target: L, item: { id: 'glow', type: 'deepGlow' } },
    { type: 'add_stack', target: L, item: { id: 'shk', type: 'shake' } },
    { type: 'set_keys', target: `${L}/stack/glow/params/intensity`, keys: [{ id: 'g1', time: { s: 2 }, v: 0.4, ease: 'bezier' }, { id: 'g2', time: { s: 5 }, v: 1.6, ease: 'bezier' }] },
    { type: 'set_keys', target: `${L}/stack/shk/params/amount`, keys: [{ id: 'a1', time: { s: 2.5 }, v: 0, ease: 'ease' }, { id: 'a2', time: { s: 3.5 }, v: 20, ease: 'ease' }] },
    { type: 'set_keys', target: `${T}/params/color`, keys: [{ id: 'c1', time: { s: 2 }, v: '#102030', ease: 'ease' }, { id: 'c2', time: { s: 5 }, v: '#FF8800', ease: 'ease' }] },
  ] as never });
  expect(r.ok, r.ok ? '' : r.error.message).toBe(true);
  await saveProject(dir, st.doc, 0);
  await mkdir(shots, { recursive: true });
  ({ app, page } = await launch(dir));
  await size(1600, 900);
  await read("(m.zoom = 150, m.seek(3), m.toggleRow('openClips', 's1'), m.changed())");
}, 120000);
afterAll(async () => { await app?.close(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

/** Растянуть нижнюю панель вверх: дерево целиком на кадре. */
const raise = async () => {
  const panel = (await page.locator('.timeline').first().boundingBox())!;
  const sashes = page.locator('.dv-sash');
  for (let i = 0; i < await sashes.count(); i++) {
    const b = await sashes.nth(i).boundingBox();
    if (!b || b.width < b.height || Math.abs(b.y - panel.y) > 80 || b.y < 250) continue;
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.down(); await page.mouse.move(b.x + b.width / 2, 300, { steps: 6 }); await page.mouse.up();
    break;
  }
  await page.waitForTimeout(300);
};

describe('один язык таймлайнов', () => {
  it('кадры обоих режимов', async () => {
    await raise();
    await tall();
    await page.waitForTimeout(300);
    await snap('1600-montage');
    await mode('Сцена');
    await read("(m.select({ kind: 'layer', shot: 's1', id: 'plate' }), m.expanded.add('plate'), m.expanded.add('back'), m.changed())");
    await raise();
    await page.getByRole('button', { name: 'По шоту' }).click();
    await page.waitForTimeout(400);
    await snap('1600-scene');
    await size(1024, 720);
    await page.getByRole('button', { name: 'По шоту' }).click();
    await page.waitForTimeout(400);
    await snap('1024-scene');
    await mode('Монтаж');
    await page.waitForTimeout(400);
    await snap('1024-montage');
    await size(1600, 900);
    await mode('Сцена');
    await page.waitForTimeout(400);
  });

  it('слой: значок, имя и сводные ключи — цвет типа; в «Монтаже» строка слоя такая же', async () => {
    const head = (name: string) => page.locator('.timeline.scene .names .n-layer', { hasText: name });
    for (const [name, type] of [['Плашка', 'shape'], ['Фон', 'solid']] as const) {
      expect(await css(head(name).locator('.lname'), 'color')).toBe(rgb(TYPE_COLOR[type]!));
      expect(await css(head(name).locator('.ltype'), 'color')).toBe(rgb(TYPE_COLOR[type]!));
      expect(await css(head(name), '--c')).toBe(TYPE_COLOR[type]);
    }
    const dots = await page.locator('.timeline.scene .kdot.layer-sum').evaluateAll((els) => [...new Set(els.map((e) => getComputedStyle(e).backgroundColor))].sort());
    expect(dots).toEqual([rgb(TYPE_COLOR.shape!), rgb(TYPE_COLOR.solid!)].sort());
    await mode('Монтаж');
    const row = page.locator('.timeline .clip-tree .t-layer', { hasText: 'Плашка' });
    expect(await css(row.locator('.tr-l'), 'color')).toBe(rgb(TYPE_COLOR.shape!));
    expect(await row.locator('.ltype').count()).toBe(1);
    await mode('Сцена');
  });

  it('эффект: заголовок, ключи и кривая — одного цвета в обоих режимах; янтарный только у выделенного', async () => {
    const glow = fxColor('deepGlow');
    for (const m of ['Сцена', 'Монтаж'] as const) {
      await mode(m);
      const root = m === 'Сцена' ? '.timeline.scene' : '.timeline:not(.scene)';
      expect(await css(page.locator(`${root} .t-effect .tr-l`).filter({ hasText: 'Deep Glow' }), 'color')).toBe(rgb(glow));
      expect(await css(page.locator(`${root} .kf[aria-label$="Deep Glow · Интенсивность"]`), 'background-color')).toBe(rgb(glow));
      expect(await css(page.locator(`${root} .kf[aria-label$="Прозрачность"]`), 'background-color')).toBe(rgb(MAIN_COLOR));
    }
    await mode('Сцена');
    await read(`(m.showCurve('${L}/stack/glow/params/intensity'), m.openGraph('${L}/stack/glow/params/intensity'))`);
    await page.locator('.graph-dock .gk').first().waitFor();
    expect(await css(page.locator('.graph-dock .gk:not(.sel)'), 'border-top-color')).toBe(rgb(glow));
    await snap('1600-scene-graph');
    await read('(m.graphOpen = false, m.changed())');
    // выделение: тёплая подложка и янтарная черта только у выбранного слоя
    const accent = rgb('#f5b448');
    const bar = (name: string) => css(page.locator('.timeline.scene .names .n-layer', { hasText: name }), 'box-shadow');
    expect(await bar('Плашка')).toContain(accent);
    expect(await bar('Фон')).not.toContain(accent);
  });

  it('уровни видны отступами; сворачивание — на месте', async () => {
    const left = async (sel: string) => (await page.locator(`.timeline.scene .names ${sel}`).first().boundingBox())!.x;
    // стрелки: слой → группа → эффект — каждый уровень правее предыдущего; параметр правее подписи своей группы и эффекта
    const folds = [await left('.n-layer .tr-fold'), await left('.t-group .tr-fold'), await left('.t-effect .tr-fold')];
    for (let i = 1; i < folds.length; i++) expect(folds[i]! - folds[i - 1]!, folds.join(' ')).toBeGreaterThanOrEqual(10);
    expect(await left('.t-group + .t-param .tr-l') - await left('.t-group .tr-l')).toBeGreaterThanOrEqual(10);
    expect(await left('.t-effect + .t-param .tr-l') - await left('.t-effect .tr-l')).toBeGreaterThanOrEqual(10);
    const rows = () => page.locator('.timeline.scene .names [data-row]').count();
    const y = async () => (await page.locator('.timeline.scene .names .n-layer', { hasText: 'Плашка' }).boundingBox())!.y;
    const before = [await rows(), await y()];
    await page.locator('.timeline.scene').getByRole('button', { name: 'Свернуть Deep Glow' }).click();
    expect(await rows()).toBe(before[0]! - 1);
    expect(await y()).toBe(before[1]);
    await page.locator('.timeline.scene').getByRole('button', { name: 'Развернуть Deep Glow' }).click();
  });
});
