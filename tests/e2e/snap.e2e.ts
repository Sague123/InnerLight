/**
 * Этап 19.2: единая служба привязок. Ключ в «Сцене» прилипает к метке и к краю клипа (на несколько пикселей мимо — встаёт
 * ровно), над таймлайном видно, к чему прилипло; Shift — свободно; вдали от объектов — сетка долей.
 * Клип монтажа при перетаскивании цепляется краем за метку и за край соседа.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { Store } from '../../src/core/store.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, out } from './launch.js';

let app: ElectronApplication, page: Page, dir: string;

const withModel = <T,>(fn: string) => page.evaluate(`(async (m) => { ${fn} })(window.__innerlight)`) as Promise<T>;
const until = async (fn: string, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await withModel<boolean>(`return !!(${fn});`)) return; await page.waitForTimeout(100); }
  throw new Error(`не дождался: ${fn}`);
};
const keyTimes = () => withModel<number[]>(`const T = (r) => ('s' in r ? r.s : m.doc.grid.downbeat + r.beat * 60 / m.doc.grid.bpm); return m.doc.shots[0].layers.find((l) => l.id === 'tx').params.scale.keys.map((k) => T(k.time)).sort((a, b) => a - b);`);
const keyButtons = () => page.getByRole('button', { name: /^Ключ /, exact: false });
/** Центр ключа по порядку слева направо. */
async function keyBox(i: number) {
  const all = await keyButtons().all();
  const boxes = (await Promise.all(all.map((k) => k.boundingBox()))).filter(Boolean) as { x: number; y: number; width: number; height: number }[];
  boxes.sort((a, b) => a.x - b.x);
  const b = boxes[i]!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}
/** Тянуть мышью на dt секунд вправо; перед отпусканием вызвать check (подсказка видна, пока держат). */
async function dragKey(i: number, dt: number, opts: { shift?: boolean; check?: () => Promise<void> } = {}) {
  const zoom = await withModel<number>('return m.zoom;');
  const { x, y } = await keyBox(i);
  if (opts.shift) await page.keyboard.down('Shift');
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let s = 1; s <= 8; s++) await page.mouse.move(x + (dt * zoom * s) / 8, y);
  if (opts.check) await opts.check();
  await page.mouse.up();
  if (opts.shift) await page.keyboard.up('Shift');
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight привязки '));
  const st = new Store(createProject({ duration: 10, bpm: 120, w: 640, h: 360 }));
  const r = st.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 's1', name: 'Первый', start: { s: 0 }, end: { s: 4 }, camera: false },
    { type: 'add_layer', shot: 's1', layer: { id: 'tx', type: 'text3d', name: 'Текст' } },
    { type: 'set_keys', target: 'shots/s1/layers/tx/params/scale', keys: [{ time: { s: 1 }, v: 1, ease: 'linear' }, { time: { s: 3 }, v: 2, ease: 'linear' }] },
    { type: 'add_shot', id: 's2', name: 'Второй', start: { s: 4.3 }, end: { s: 8 }, camera: false },
    { type: 'add_marker', marker: { id: 'mk', time: { s: 2.3 }, name: 'Дроп' } },
  ] as never });
  if (!r.ok) throw new Error(r.error.message);
  await saveProject(dir, st.doc, 0);
  await fs.mkdir(out, { recursive: true });
  ({ app, page } = await launch(dir));
  await until('m.doc && m.doc.shots.length === 2');
  await withModel(`m.setMode('scene'); m.seek(0.2); m.select({ kind: 'layer', shot: 's1', id: 'tx' }); m.expanded.add('tx'); m.changed();`);
  await keyButtons().first().waitFor();
}, 120000);

afterAll(async () => { await app?.close(); await fs.rm(dir, { recursive: true, force: true }).catch(() => {}); });

describe('этап 19.2: привязки', () => {
  it('ключ прилипает к метке (не к ближайшей доле) и показывает, к чему', async () => {
    // ключ 1,0 → мимо метки 2,3 на 0,03 с (≈3 px): сетка дала бы 2,25 или 2,375, метка — ровно 2,3
    await dragKey(0, 1.33, {
      check: async () => {
        const g = page.locator('.snap-guide[data-snap="marker"]');
        await g.waitFor({ timeout: 3000 });
        expect(await g.textContent()).toContain('метка «Дроп»');
        await page.screenshot({ path: path.join(out, 'snap-marker.png') });
      },
    });
    const t = await keyTimes();
    expect(t[0]).toBeCloseTo(2.3, 6); // ключ 1,0 стал первым по порядку — он теперь на метке, второй остался на 3,0
    expect(t[1]).toBe(3);
    expect(await page.locator('.snap-guide').count()).toBe(0); // отпустили — подсказки нет
    await withModel('m.undo();');
    expect((await keyTimes())[0]).toBeCloseTo(1, 6);
  }, 60000);

  it('ключ прилипает к краю клипа соседнего шота', async () => {
    // ключ 3,0 → к началу шота «Второй» (4,3 с), мимо на 0,03 с
    await dragKey(1, 1.33, {
      check: async () => {
        const g = page.locator('.snap-guide[data-snap="edge"]');
        await g.waitFor({ timeout: 3000 });
        expect(await g.textContent()).toContain('начало «Второй»');
      },
    });
    expect((await keyTimes())[1]).toBeCloseTo(4.3, 6);
    await withModel('m.undo();');
  }, 60000);

  it('Shift — свободно, без прилипания и без подсказки; вдали от объектов — сетка долей', async () => {
    await dragKey(0, 1.36, { shift: true, check: async () => { expect(await page.locator('.snap-guide').count()).toBe(0); } });
    const free = (await keyTimes())[0]!;
    expect(Math.abs(free - 2.3)).toBeGreaterThan(0.03); // метка рядом, но Shift её отключил
    expect(Math.abs(free - 2.36)).toBeLessThan(0.02);
    await withModel('m.undo();');
    // вдали от всего: 1,0 → 1,55 — шестнадцатая 1,5 (0,125 с — шаг сетки), подсказка «доля»
    await dragKey(0, 0.55, {
      check: async () => { expect(await page.locator('.snap-guide[data-snap="beat"]').count()).toBe(1); },
    });
    expect((await keyTimes())[0]).toBeCloseTo(1.5, 6);
    await withModel('m.undo();');
  }, 60000);

  it('выключенный «Снап» отключает и объекты, и сетку', async () => {
    await withModel('m.snap = false; m.changed();');
    await dragKey(0, 1.33, { check: async () => { expect(await page.locator('.snap-guide').count()).toBe(0); } });
    const t = (await keyTimes())[0]!;
    expect(Math.abs(t - 2.3)).toBeGreaterThan(0.01);
    await withModel('m.undo(); m.snap = true; m.changed();');
  }, 60000);

  it('клип монтажа: край перетаскиваемого шота цепляется за метку', async () => {
    await withModel(`m.setMode('montage'); m.select(null);`);
    const clip = page.locator('.timeline .clip', { hasText: 'Второй' });
    await clip.waitFor();
    const zoom = await withModel<number>('return m.zoom;');
    const b = (await clip.boundingBox())!;
    // «Второй» 4,3…8 (длина 3,7); тянем влево так, чтобы начало оказалось у метки 2,3 мимо на 0,03 с — шот встанет ровно на 2,3
    // (Первый заканчивается на 4, поэтому сдвигать пришлось бы через соседа — проверяем подсказку, пока тянем)
    await page.mouse.move(b.x + 40, b.y + b.height / 2);
    await page.mouse.down();
    for (let s = 1; s <= 8; s++) await page.mouse.move(b.x + 40 - (2.0 * zoom * s) / 8 + 0.03 * zoom, b.y + b.height / 2);
    await page.locator('.snap-guide[data-snap="marker"]').waitFor({ timeout: 3000 });
    await page.screenshot({ path: path.join(out, 'snap-clip.png') });
    await page.mouse.up();
    await page.mouse.move(5, 5);
  }, 60000);
});
