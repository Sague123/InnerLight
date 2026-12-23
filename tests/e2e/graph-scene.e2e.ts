/**
 * «Сцена» на базе с монтажным графом: тот же интерфейс, что и в «Монтаже» (строка типа, выделение, ручки, границы, «Показать весь клип»),
 * но границы локальные — от начала шота. Только настоящая мышь и клавиатура. Кадры — test-results/graph-scene/.
 */
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { Store } from '../../src/core/store.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, out } from './launch.js';

const SCALE = 'shots/s1/layers/t/params/scale';
const shots = path.join(out, 'graph-scene');
let app: ElectronApplication, page: Page, dir: string;
const read = <T,>(expression: string) => page.evaluate(`(m => ${expression})(window.__innerlight)`) as Promise<T>;
const shot = (name: string) => page.screenshot({ path: path.join(shots, `${name}.png`) });
type K = { id: string; ease: string; v: number; in?: number[]; out?: number[]; broken?: boolean };
const keys = () => read<K[]>(`m.doc.shots.find((s) => s.id === 's1').layers[0].params.scale.keys`);
const graph = () => page.locator('section.graph-panel');

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'innerlight-gs-'));
  const st = new Store(createProject({ duration: 12, w: 640, h: 360 }));
  const r = st.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 's1', name: 'Клип', start: { s: 4 }, end: { s: 8 }, camera: false },
    { type: 'add_layer', shot: 's1', layer: { id: 't', type: 'text3d', name: 'Слой' } },
    { type: 'set_keys', target: SCALE, keys: [
      { id: 'k0', time: { s: 4 }, v: 1, ease: 'bezier', out: [0.3, 0.2] },
      { id: 'k1', time: { s: 5 }, v: 3.2, ease: 'bezier', in: [0.6, 0.9], out: [0.35, 0.2] },
      { id: 'k2', time: { s: 6 }, v: 1.4, ease: 'bezier', in: [0.5, 0.9], out: [0.3, 0.4] },
      { id: 'k3', time: { s: 7 }, v: 0.6, ease: 'ease' },
      { id: 'k4', time: { s: 9 }, v: 2, ease: 'ease' }, // за концом шота — скрыт
    ] },
  ] as never });
  if (!r.ok) throw new Error(r.error.message);
  await saveProject(dir, st.doc, 0);
  await mkdir(shots, { recursive: true });
  ({ app, page } = await launch(dir));
  await read(`(m.setMode('scene'), m.select({ kind: 'shot', id: 's1' }), m.openGraph('${SCALE}'), m.closeGraphDock(), m.openPanel('graph'), m.changed())`);
  await graph().waitFor();
}, 120000);
afterAll(async () => { await app?.close(); if (dir) await rm(dir, { recursive: true, force: true }); });

describe('Сцена: граф', () => {
  it('без выделения строки нет; ключ за краем шота не рисуется, но цел; границы локальные', async () => {
    expect(await graph().locator('.key-strip').count()).toBe(0);
    await expect.poll(() => graph().locator('.gk').count()).toBe(4);
    expect((await keys()).length).toBe(5);
    await shot('1-no-selection');
  });

  it('два ключа: строка, «Выбрано: 2», меню типа; клик мимо не снимает выделение', async () => {
    const box = async () => (await graph().locator('.scroller').boundingBox())!;
    const y0 = (await box()).y;
    await graph().locator('.gk').nth(1).click();
    await page.keyboard.down('Shift');
    await graph().locator('.gk').nth(2).click();
    await page.keyboard.up('Shift');
    await expect.poll(() => graph().locator('.key-strip').count()).toBe(1);
    expect(await graph().locator('.strip-count').textContent()).toBe('Выбрано: 2');
    expect((await box()).y).toBe(y0); // график не прыгнул
    await graph().locator('.type-btn').click();
    const menu = page.getByRole('menu', { name: 'Тип ключа' });
    await expect.poll(() => menu.count()).toBe(1);
    expect((await menu.getByRole('menuitemradio').allTextContents()).slice(0, 4).map((x) => x.replace('✓', '').trim())).toEqual(['Линейный', 'Плавный', 'Безье', 'Ступенька']);
    await shot('3-type-menu-open');
    const b = await box();
    const seq = await read<number>('m.store.seq');
    await page.mouse.click(b.x + b.width - 40, b.y + b.height - 12);
    expect(await menu.count()).toBe(0);
    expect(await read<number>('m.selectedKeys.length')).toBe(2);
    expect(await read<number>('m.store.seq')).toBe(seq);
    await shot('2-two-keys-selected');
  });

  it('независимые ручки: левую тяну — правая не сместилась; превью живёт на ходу', async () => {
    await graph().locator('.strip-handles').selectOption('independent');
    const before = (await keys()).find((k) => k.id === 'k2')!;
    expect(before.broken).toBe(true);
    const ins = graph().locator('.gh[aria-label^="Ручка входа"]');
    const bs = await Promise.all((await ins.all()).map(async (l) => (await l.boundingBox())!));
    const h = bs.sort((a, b) => b.x - a.x)[0]!; // левая ручка правого из двух ключей (k2)
    const p = { x: h.x + h.width / 2 + 6, y: h.y + h.height / 2 + 4 };
    const seq = await read<number>('m.store.seq');
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) await page.mouse.move(p.x - (20 * i) / 10, p.y + (12 * i) / 10);
    expect(await read<number>('m.store.seq')).toBe(seq);
    expect(await read<boolean>('m.dragDoc !== null')).toBe(true);
    await shot('4-handle-drag-live');
    await page.mouse.up();
    const after = (await keys()).find((k) => k.id === 'k2')!;
    expect(after.in).not.toEqual(before.in);
    expect(after.out).toEqual(before.out);
    expect(after.v).toBe(before.v);
    expect(await read<number>('m.store.seq')).toBe(seq + 1);
    await shot('5-handle-dragged-independent');
  });

  it('подрезка конца шота: ключ за краем скрыт, из выделения ушёл, но цел; «Показать весь клип» не трогает документ', async () => {
    const doc0 = JSON.stringify(await keys());
    await read(`(m.store.dispatch({ author: 'user', commands: [{ type: 'set_shot', shot: 's1', end: { s: 5.5 } }] }), m.changed())`);
    await expect.poll(() => graph().locator('.gk').count()).toBe(2);
    await expect.poll(() => read<number>('m.selectedKeys.length')).toBe(1); // выделенный k2 (6 с) за краем
    await shot('6-trimmed-bounds');
    await page.getByRole('button', { name: 'Показать весь клип' }).click();
    expect((await keys()).length).toBe(5);
    await read(`(m.store.dispatch({ author: 'user', commands: [{ type: 'set_shot', shot: 's1', end: { s: 8 } }] }), m.changed())`);
    await expect.poll(() => graph().locator('.gk').count()).toBe(4);
    expect(JSON.stringify(await keys())).toBe(doc0);
  });
});
