/**
 * Этап 19.1: выделение — множество с активным. Мышью и клавишами в окне: Shift — диапазон слоёв, Ctrl/Cmd — добавить,
 * Mod+A, инверсия, Esc; одна правка на всех выделенных — одной записью истории (один undo); смешанное выделение
 * (шот и метка на таймлайне) удаляется и возвращается одной записью.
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
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
const IDS = Array.from({ length: 10 }, (_, i) => `l${i + 1}`);

const withModel = <T,>(fn: string) => page.evaluate(`(async (m) => { ${fn} })(window.__innerlight)`) as Promise<T>;
const until = async (fn: string, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await withModel<boolean>(`return !!(${fn});`)) return; await page.waitForTimeout(100); }
  throw new Error(`не дождался: ${fn}`);
};
const selected = () => withModel<string[]>('return m.selectedObjects.map((r) => r.kind === "layer" ? r.id : r.kind + ":" + r.id);');
const enabled = () => withModel<Record<string, boolean>>('return Object.fromEntries(m.doc.shots[0].layers.map((l) => [l.id, l.enabled]));');
const layer = (id: string) => page.locator(`.layers [data-layer="${id}"]`);
/** Записей, которые можно отменить подряд. */
const undoDepth = () => withModel<number>('let n = 0; while (m.store.canUndo) { m.undo(); n++; } for (let i = 0; i < n; i++) m.redo(); return n;');

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight выделение '));
  const st = new Store(createProject({ duration: 8, bpm: 120, w: 640, h: 360 }));
  const r = st.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 's1', name: 'Первый', start: { s: 0 }, end: { s: 4 }, camera: false },
    ...IDS.map((id, i) => ({ type: 'add_layer', shot: 's1', layer: { id, type: 'adjustment', name: `Слой ${i + 1}` } })),
    { type: 'add_shot', id: 's2', name: 'Второй', start: { s: 4 }, end: { s: 8 }, camera: false },
    { type: 'add_marker', marker: { id: 'mk', time: { s: 6 }, name: 'Метка' } },
  ] as never });
  if (!r.ok) throw new Error(r.error.message);
  await saveProject(dir, st.doc, 0);
  await fs.mkdir(out, { recursive: true });
  ({ app, page } = await launch(dir));
  await until('m.doc && m.doc.shots.length === 2');
}, 120000);

afterAll(async () => { await app?.close(); await fs.rm(dir, { recursive: true, force: true }).catch(() => {}); });

describe('этап 19.1: выделение', () => {
  it('Shift — диапазон, Ctrl/Cmd — добавить и убрать; активный — последний; обычный клик заменяет', async () => {
    await withModel(`m.setMode('scene'); m.seek(1);`);
    await layer('l1').waitFor();
    await layer('l1').click();
    expect(await selected()).toEqual(['l1']);
    await layer('l5').click({ modifiers: ['Shift'] });
    expect(await selected()).toEqual(['l1', 'l2', 'l3', 'l4', 'l5']);
    await layer('l7').click({ modifiers: [MOD] });
    await layer('l9').click({ modifiers: [MOD] });
    await layer('l2').click({ modifiers: [MOD] }); // убрали из середины
    expect((await selected()).sort()).toEqual(['l1', 'l3', 'l4', 'l5', 'l7', 'l9']);
    expect(await withModel<string>('return m.selection.id;')).toBe('l9'); // активный — последний добавленный; убрали не его
    await page.screenshot({ path: path.join(out, 'selection-layers.png') });
    await layer('l6').click();
    expect(await selected()).toEqual(['l6']);
  }, 60000);

  it('Mod+A — все слои шота, Mod+Shift+I — инверсия, Esc — снять', async () => {
    await layer('l6').click();
    await page.keyboard.press(`${MOD}+a`);
    expect(await selected()).toHaveLength(10);
    await page.keyboard.press(`${MOD}+Shift+i`);
    expect(await selected()).toEqual([]);
    await layer('l2').click();
    await layer('l4').click({ modifiers: [MOD] });
    await page.keyboard.press(`${MOD}+Shift+i`);
    expect(await selected()).toHaveLength(8);
    expect(await selected()).not.toContain('l2');
    await page.keyboard.press('Escape');
    expect(await selected()).toEqual([]);
  }, 60000);

  it('одна правка на всех выделенных — одной записью истории: выключить 10 слоёв, удалить, дублировать', async () => {
    const base = await undoDepth();
    await layer('l1').click();
    await layer('l10').click({ modifiers: ['Shift'] });
    expect(await selected()).toHaveLength(10);
    await layer('l1').click({ modifiers: [MOD] }); // l1 больше не выделен
    await layer('l5').click({ modifiers: [MOD] });
    const n = (await selected()).length;
    expect(n).toBe(8);
    // кнопка «Видимость» любого из выделенных слоёв действует на всех
    await layer('l3').getByRole('button', { name: 'Видимость' }).click();
    const off = await enabled();
    expect(Object.entries(off).filter(([, v]) => !v).map(([k]) => k).sort()).toEqual(['l10', 'l2', 'l3', 'l4', 'l6', 'l7', 'l8', 'l9']);
    expect(off.l1 && off.l5).toBe(true);
    expect(await undoDepth()).toBe(base + 1);
    await withModel('m.undo();');
    expect(Object.values(await enabled()).every(Boolean)).toBe(true);
    await withModel('m.redo();');

    // Delete — все выделенные слои уходят одной записью, undo возвращает все
    await page.keyboard.press('Delete');
    await until('m.doc.shots[0].layers.length === 2');
    expect(await withModel<string[]>('return m.doc.shots[0].layers.map((l) => l.id);')).toEqual(['l1', 'l5']);
    expect(await selected()).toEqual([]);
    expect(await undoDepth()).toBe(base + 2);
    await withModel('m.undo();');
    expect(await withModel<number>('return m.doc.shots[0].layers.length;')).toBe(10);

    // дубль двух слоёв — одна запись, копии выделены
    await layer('l2').click();
    await layer('l3').click({ modifiers: [MOD] });
    await layer('l2').getByRole('button', { name: 'Дублировать' }).click();
    await until('m.doc.shots[0].layers.length === 12');
    expect(await withModel<string[]>('return m.doc.shots[0].layers.map((l) => l.id);')).toEqual(['l1', 'l2', 'l2c', 'l3', 'l3c', 'l4', 'l5', 'l6', 'l7', 'l8', 'l9', 'l10']);
    expect((await selected()).sort()).toEqual(['l2c', 'l3c']);
    expect(await undoDepth()).toBe(base + 2); // удаление отменили (запись ушла в redo), остались: выключение + дубль
    await withModel('m.undo();');
    expect(await withModel<number>('return m.doc.shots[0].layers.length;')).toBe(10);
  }, 120000);

  it('удалённое из выделения пропадает: undo добавления не оставляет «призрака»', async () => {
    await layer('l2').click();
    await layer('l2').getByRole('button', { name: 'Дублировать' }).click();
    await until('m.doc.shots[0].layers.length === 11');
    expect(await selected()).toEqual(['l2c']);
    await withModel('m.undo();');
    expect(await selected()).toEqual([]);
    await withModel('m.clearSelection();');
  });

  it('смешанное выделение на таймлайне: шот и метка вместе — удаляются и возвращаются одной записью', async () => {
    await withModel(`m.setMode('montage');`);
    const clip = page.locator('.timeline .clip', { hasText: 'Второй' });
    await clip.waitFor();
    await clip.click({ position: { x: 20, y: 10 } });
    await page.locator('.timeline .marker').first().click({ modifiers: [MOD] });
    expect(await selected()).toEqual(['shot:s2', 'marker:mk']);
    const base = await undoDepth();
    await page.keyboard.press('Delete');
    await until('m.doc.shots.length === 1 && m.doc.markers.length === 0');
    expect(await undoDepth()).toBe(base + 1);
    await withModel('m.undo();');
    await until('m.doc.shots.length === 2 && m.doc.markers.length === 1');
    await page.screenshot({ path: path.join(out, 'selection-timeline.png') });
  }, 60000);
});
