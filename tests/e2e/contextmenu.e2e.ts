/**
 * Этап 19.3: контекстное меню. Один механизм, пункты — из действий (те же, что в палитре и на клавишах) по месту и выделению:
 * правый клик по клипу показывает только действия клипа, по метке — действия метки, по пустому месту таймлайна — общие.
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

const withModel = <T,>(fn: string) => page.evaluate(`(async (m) => { ${fn} })(window.__innerlight)`) as Promise<T>;
const until = async (fn: string, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await withModel<boolean>(`return !!(${fn});`)) return; await page.waitForTimeout(100); }
  throw new Error(`не дождался: ${fn}`);
};
const menu = () => page.getByRole('menu', { name: 'Контекстное меню' });
const actions = async () => menu().locator('[role=menuitem]').evaluateAll((els) => els.map((e) => e.getAttribute('data-action')));
const layer = (id: string) => page.locator(`.layers [data-layer="${id}"]`);
const selected = () => withModel<string[]>('return m.selectedObjects.map((r) => r.kind === "layer" ? r.id : r.kind + ":" + r.id);');

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight меню '));
  const st = new Store(createProject({ duration: 8, bpm: 120, w: 640, h: 360 }));
  const r = st.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 's1', name: 'Первый', start: { s: 0 }, end: { s: 4 }, camera: false },
    ...['a', 'b', 'c', 'd'].map((id) => ({ type: 'add_layer', shot: 's1', layer: { id, type: 'adjustment', name: `Слой ${id}` } })),
    { type: 'add_layer', shot: 's1', layer: { id: 'tx', type: 'text3d', name: 'Текст' } },
    { type: 'set_keys', target: 'shots/s1/layers/tx/params/scale', keys: [{ time: { s: 1 }, v: 1, ease: 'linear' }, { time: { s: 3 }, v: 2, ease: 'linear' }] },
    { type: 'add_shot', id: 's2', name: 'Второй', start: { s: 4 }, end: { s: 8 }, camera: false },
    { type: 'add_marker', marker: { id: 'mk', time: { s: 6.5 }, name: 'Дроп' } },
  ] as never });
  if (!r.ok) throw new Error(r.error.message);
  await saveProject(dir, st.doc, 0);
  await fs.mkdir(out, { recursive: true });
  ({ app, page } = await launch(dir));
  await until('m.doc && m.doc.shots.length === 2');
}, 120000);

afterAll(async () => { await app?.close(); await fs.rm(dir, { recursive: true, force: true }).catch(() => {}); });

describe('этап 19.3: контекстное меню', () => {
  it('правый клик по клипу — только действия клипа; клик по пункту выполняет, Esc и клик мимо закрывают', async () => {
    const clip = page.locator('.timeline .clip', { hasText: 'Второй' });
    await clip.waitFor();
    await clip.click({ button: 'right', position: { x: 30, y: 10 } });
    await menu().waitFor();
    expect(await selected()).toEqual(['shot:s2']); // правый клик выделил клип
    const a = await actions();
    expect(a).toEqual(['shot.open', 'shot.split', 'range.shot', 'comp.precompose', 'claude.mark', 'edit.delete']);
    for (const foreign of ['marker.add', 'layer.duplicate', 'keys.copy', 'select.all', 'audio.mute']) expect(a).not.toContain(foreign);
    await page.screenshot({ path: path.join(out, 'menu-clip.png') });
    await page.keyboard.press('Escape');
    await menu().waitFor({ state: 'detached' });
    expect(await selected()).toEqual(['shot:s2']); // Esc закрыл меню, не снял выделение

    await clip.click({ button: 'right', position: { x: 30, y: 10 } });
    // мимо меню: справа от него (или слева, если у края окна) — окно на CI меньше, чем на машине разработчика
    const mb = (await menu().boundingBox())!;
    const room = (await withModel<number>('return window.innerWidth;')) - (mb.x + mb.width) > 30;
    await page.mouse.click(room ? mb.x + mb.width + 15 : mb.x - 15, mb.y + 8);
    await menu().waitFor({ state: 'detached' });

    await clip.click({ button: 'right', position: { x: 30, y: 10 } });
    await menu().getByRole('menuitem', { name: /Открыть шот в «Сцене»/ }).click();
    expect(await withModel<string>('return m.mode;')).toBe('scene');
    expect(await withModel<number>('return m.time;')).toBeGreaterThanOrEqual(4); // плейхед встал на шот
    await withModel(`m.setMode('montage');`);
  }, 60000);

  it('метка: «плейхед на метку» и удаление; в меню нет чужих действий', async () => {
    const mk = page.locator('.timeline .marker').first();
    await mk.click({ button: 'right' });
    await menu().waitFor();
    expect(await actions()).toEqual(['marker.seek', 'edit.delete']);
    await menu().getByRole('menuitem', { name: 'Плейхед на метку' }).click();
    expect(await withModel<number>('return m.time;')).toBeCloseTo(6.5, 6);
  }, 60000);

  it('пустое место таймлайна — общие действия, без удаления', async () => {
    await withModel('m.clearSelection();');
    const sc = page.locator('.timeline .scroller');
    const b = (await sc.boundingBox())!;
    await page.mouse.click(b.x + 700, b.y + b.height - 20, { button: 'right' });
    await menu().waitFor();
    const a = await actions();
    expect(a).toContain('marker.add');
    expect(a).toContain('shot.add');
    expect(a).toContain('select.all');
    expect(a).not.toContain('edit.delete');
    await page.keyboard.press('Escape');
  }, 60000);

  it('слои: правый клик по выделенному не сбрасывает выделение; «Удалить» убирает все выделенные одной записью', async () => {
    await withModel(`m.setMode('scene'); m.seek(1, { free: true });`);
    await layer('a').waitFor();
    await layer('a').click();
    await layer('c').click({ modifiers: ['Shift'] });
    await layer('d').click({ modifiers: [MOD] });
    expect((await selected()).sort()).toEqual(['a', 'b', 'c', 'd']);
    await layer('b').click({ button: 'right' });
    await menu().waitFor();
    expect((await selected()).sort()).toEqual(['a', 'b', 'c', 'd']); // клик внутри выделения — оно осталось
    const a = await actions();
    expect(a).toEqual(['comp.precompose', 'layer.duplicate', 'layer.enable', 'layer.hide', 'layer.solo', 'claude.mark', 'edit.delete']);
    await page.screenshot({ path: path.join(out, 'menu-layer.png') });
    const depth = await withModel<number>('let n = 0; while (m.store.canUndo) { m.undo(); n++; } for (let i = 0; i < n; i++) m.redo(); return n;');
    await menu().getByRole('menuitem', { name: /Удалить выделенное/ }).click();
    await until('m.doc.shots[0].layers.length === 1');
    expect(await withModel<number>('let n = 0; while (m.store.canUndo) { m.undo(); n++; } for (let i = 0; i < n; i++) m.redo(); return n;')).toBe(depth + 1);
    await withModel('m.undo();');
    expect(await withModel<number>('return m.doc.shots[0].layers.length;')).toBe(5);
    // правый клик по невыделенному слою выделяет только его
    await layer('b').click({ button: 'right' });
    await menu().waitFor();
    expect(await selected()).toEqual(['b']);
    await menu().getByRole('menuitem', { name: /Включить \/ выключить слой/ }).click();
    expect(await withModel<boolean>(`return m.doc.shots[0].layers.find((l) => l.id === 'b').enabled;`)).toBe(false);
  }, 60000);

  it('ключ на таймлайне слоёв: правый клик выделяет ключ и даёт действия ключей', async () => {
    await withModel(`m.select({ kind: 'layer', shot: 's1', id: 'tx' }); m.expanded.add('tx'); m.selectedKeys = []; m.changed();`);
    const key = page.getByRole('button', { name: /^Ключ /, exact: false }).first();
    await key.waitFor();
    await key.click({ button: 'right' });
    await menu().waitFor();
    expect(await withModel<number>('return m.selectedKeys.length;')).toBe(1);
    expect(await actions()).toEqual(['keys.copy', 'keys.cut', 'keys.selectAll', 'edit.delete']); // вставить нечего — «Вставить» не показан
    await menu().getByRole('menuitem', { name: 'Копировать ключи' }).click();
    await key.click({ button: 'right' });
    expect(await actions()).toContain('keys.paste'); // теперь есть что вставить
    await page.screenshot({ path: path.join(out, 'menu-key.png') });
    await page.keyboard.press('Escape');
  }, 60000);

  it('вьюпорт «Сцены»: правый клик по пустому месту — вид и выделение; тянуть правой — не меню', async () => {
    await withModel('m.clearSelection();');
    // шот «Второй» без слоёв: в углу кадра заведомо пусто, какой бы ни была видеокарта
    await withModel('m.seek(6, { free: true });');
    const vp = page.locator('.viewport-wrap canvas').first();
    const b = (await vp.boundingBox())!;
    await page.mouse.click(b.x + 8, b.y + 8, { button: 'right' });
    try { await menu().waitFor({ timeout: 10000 }); } catch (e) {
      // подробности для CI: что под курсором, какой режим
      const info = await withModel<string>(`const el = document.elementFromPoint(${b.x + 8}, ${b.y + 8}); return JSON.stringify({ mode: m.mode, time: m.time, under: el && (el.tagName + '.' + el.className), canvases: document.querySelectorAll('.viewport-wrap canvas').length, win: [innerWidth, innerHeight] });`);
      throw new Error(`меню вьюпорта не открылось: ${info}; клик (${b.x + 8}, ${b.y + 8}); ${(e as Error).message}`);
    }
    expect(await actions()).toEqual(expect.arrayContaining(['select.all', 'view.grid', 'view.safe']));
    await page.keyboard.press('Escape');
    // правая кнопка тянется — вращение камеры, меню не открывается
    await page.mouse.move(b.x + 100, b.y + 100);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(b.x + 160, b.y + 130, { steps: 5 });
    await page.mouse.up({ button: 'right' });
    expect(await menu().count()).toBe(0);
  }, 60000);
});
