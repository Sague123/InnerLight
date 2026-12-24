/**
 * Компактный вьюпорт: один ряд в шапке панели вместо строк кнопок в «Сцене»; меню видов, раскладки и ⋯;
 * «Только вьюпорт» без пересоздания вида; узкая панель — без второго ряда и обрезки. Документ не меняется.
 */
import { mkdir, mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { saveProject } from '../../src/node/project-file.js';
import { demoStore } from './demo-project.js';
import { launch, out, webglOk } from './launch.js';

let app: ElectronApplication, page: Page, gl = true;
const M = <T,>(body: string) => page.evaluate(`((m) => { ${body} })(window.__innerlight)`) as Promise<T>;
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
const dir = path.join(out, 'viewport-compact');
const resize = async (w: number, h: number) => { await app.evaluate(({ BrowserWindow }, [ww, hh]) => { const win = BrowserWindow.getAllWindows()[0]!; win.setMinimumSize(300, 300); win.setContentSize(ww!, hh!); }, [w, h]); await page.waitForTimeout(600); };
const head = () => page.locator('.vp-head');
const btn = (name: string | RegExp) => head().getByRole('button', { name, exact: typeof name === 'string' });
const menus = () => page.getByRole('menu');
/** Прямоугольники кнопок и текстов ряда и самой шапки. */
const layout = () => head().evaluate((el) => {
  const r = (e: { getBoundingClientRect(): { x: number; y: number; width: number; height: number } }) => { const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; };
  const all = el as unknown as { children: ArrayLike<{ className: string; tagName: string; getBoundingClientRect(): { x: number; y: number; width: number; height: number } }> };
  return { head: r(el as never), kids: Array.from(all.children).filter((c) => c.className !== 'vp-grow' && c.className !== 'vp-sep').map((c) => ({ ...r(c), button: c.tagName === 'BUTTON' })) };
});
async function expectOneCleanRow() {
  const { head: h, kids } = await layout();
  expect(h.h).toBeLessThanOrEqual(26);
  for (const [i, k] of kids.entries()) {
    expect(k.x).toBeGreaterThanOrEqual(h.x - 0.5);
    expect(k.x + k.w, 'элемент за краем ряда').toBeLessThanOrEqual(h.x + h.w + 0.5);
    expect(Math.abs(k.y + k.h / 2 - (h.y + h.h / 2)), 'второй ряд').toBeLessThan(3);
    if (k.button) { expect(k.w).toBeGreaterThanOrEqual(24); expect(k.h).toBeGreaterThanOrEqual(24); }
    if (i) expect(k.x).toBeGreaterThanOrEqual(kids[i - 1]!.x + kids[i - 1]!.w - 0.5);
  }
}

beforeAll(async () => {
  const d = await mkdtemp(path.join(os.tmpdir(), 'innerlight-vpcompact-'));
  await saveProject(d, demoStore().doc, 0);
  ({ app, page } = await launch(d));
  gl = await webglOk(page);
  await mkdir(dir, { recursive: true });
  await resize(1600, 900);
  await M("m.seek(1.5); m.setMode('scene');");
  await page.waitForTimeout(800);
}, 90000);
afterAll(async () => { await app?.close(); });

it('в «Сцене» нет строк кнопок над кадром: всё в одном ряду шапки, цели не меньше 24px', async () => {
  expect(await page.locator('.viewbar').count()).toBe(0);
  const wrap = (await page.locator('[data-area="viewport"]').boundingBox())!, vp = (await page.locator('.viewport').first().boundingBox())!;
  expect(wrap.height - vp.height).toBeLessThanOrEqual(9); // только поля панели
  await expectOneCleanRow();
  await page.screenshot({ path: path.join(dir, 'scene-1600.png') });
});

it('список видов: галочка на активном, цифры, стрелки и Esc; Esc не снимает выделение', async () => {
  await M("const s = m.doc.shots[0]; m.pick({ kind: 'layer', shot: s.id, id: s.layers.find((l) => l.type === 'text3d').id });");
  await btn(/^Вид:/).click();
  expect(await menus().getByRole('menuitemradio').count()).toBe(5);
  expect(await menus().getByRole('menuitemradio', { name: 'Камера' }).getAttribute('aria-checked')).toBe('true');
  await page.screenshot({ path: path.join(dir, 'view-menu.png') });
  await page.keyboard.press('Escape');
  expect(await menus().count()).toBe(0);
  expect(await M<number>('return m.sel.items.length;')).toBe(1);
  expect(await page.evaluate('document.activeElement.getAttribute("aria-label")')).toBe('Вид: Камера');
  // с клавиатуры: Enter открывает, цифра выбирает
  await page.keyboard.press('Enter');
  await menus().waitFor();
  await page.keyboard.press('3');
  expect(await M<string>('return m.view;')).toBe('top');
  expect(await menus().count()).toBe(0);
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  expect(await M<string>('return m.view;')).toBe('free');
});

it('раскладка 1/2/4 и гизмо', async () => {
  for (const n of [2, 4, 1]) {
    await btn('Раскладка вьюпортов').click();
    await menus().getByRole('menuitemradio', { name: `Вьюпортов: ${n}` }).click();
    expect(await page.locator(`.panes-${n}`).count()).toBe(1);
    await expectOneCleanRow();
    await page.screenshot({ path: path.join(dir, `split-${n}.png`) });
  }
  await btn('Поворот').click();
  expect(await M<string>('return m.gizmo;')).toBe('rotate');
  expect(await btn('Поворот').getAttribute('aria-pressed')).toBe('true');
  await btn('Перемещение').click();
  expect(await M<string>('return m.gizmo;')).toBe('translate');
});

it('⋯: сетка, safe zones, путь и пилот с галочками; значок режима выключает; качество и пререндер там же', async () => {
  const seq = await M<number>('return m.store.seq;');
  await M("m.setView('free');");
  const more = btn('Ещё настройки вида'), check = (name: string | RegExp) => menus().getByRole('menuitemcheckbox', { name });
  const grid = await M<boolean>('return m.showGrid;');
  await more.click(); await check('Сетка').click();
  expect(await M<boolean>('return m.showGrid;')).toBe(!grid);
  await more.click(); expect(await check('Сетка').getAttribute('aria-checked')).toBe(String(!grid)); await check('Сетка').click();
  await more.click(); await check('Правка пути').click();
  await more.click(); await check('Пилот камеры').click();
  expect(await M<boolean>('return m.pathEdit && m.pilotPane === 0;')).toBe(true);
  await page.screenshot({ path: path.join(dir, 'chips.png') });
  await btn('Выключить: Путь').click();
  await btn('Выключить: Пилот').click();
  expect(await M<boolean>('return !m.pathEdit && m.pilotPane === null;')).toBe(true);
  expect(await head().locator('.vp-chip').count()).toBe(0);
  await more.click();
  expect(await menus().getByRole('menuitem', { name: 'Пререндер в память' }).count()).toBe(1);
  await menus().getByRole('menuitemradio', { name: '½ разрешения' }).click();
  expect(await M<string>('return m.previewQuality;')).toBe('half');
  await M("m.setPreviewQuality('auto');");
  expect(await M<number>('return m.store.seq;')).toBe(seq);
});

it('щелчок мимо закрывает меню и не перехватывается вьюпортом', async () => {
  await M("m.setView('camera'); m.select(null);");
  await page.waitForTimeout(600);
  await btn('Ещё настройки вида').click();
  const c = (await page.getByTestId('viewport').boundingBox())!;
  await page.mouse.click(c.x + c.width / 2, c.y + c.height / 2);
  expect(await menus().count()).toBe(0);
  if (gl) expect(await M<string>('return m.selection?.kind ?? null;')).toBe('layer');
});

it('«Только вьюпорт»: кнопка и Mod+\\ растягивают вьюпорт и возвращают, свободная камера и раскладка не сбрасываются', async () => {
  await M("m.setPaneLayout(2);");
  await page.waitForTimeout(600);
  await M('m.paneApi.get(0).frameAll();');
  await page.waitForTimeout(1500);
  const state = () => M<string>('return JSON.stringify([m.paneApi.get(0).freeCamera().position, m.panes, m.time, m.selection, m.store.seq, m.dock.ids()]);');
  const before = await state(), small = (await page.locator('.viewport').first().boundingBox())!;
  await btn('Только вьюпорт').click();
  await page.waitForTimeout(700);
  const big = (await page.locator('.viewport').first().boundingBox())!;
  expect(big.height).toBeGreaterThan(small.height + 150);
  expect(await btn('Только вьюпорт').getAttribute('aria-pressed')).toBe('true');
  expect(await state()).toBe(before);
  await page.screenshot({ path: path.join(dir, 'focus.png') });
  await page.keyboard.press(`${mod}+\\`);
  await page.waitForTimeout(700);
  expect(await state()).toBe(before);
  const back = (await page.locator('.viewport').first().boundingBox())!;
  expect(Math.abs(back.height - small.height)).toBeLessThan(1);
  await M('m.setPaneLayout(1);');
  // открыть панель из «только вьюпорт» — панели возвращаются, и она видна
  await btn('Только вьюпорт').click();
  await M("m.toggleGraph();"); // то же, что клавиша G
  await page.waitForTimeout(700);
  expect(await M<boolean>('return m.dock.focused();')).toBe(false);
  expect(await page.locator('.graph-panel').first().isVisible()).toBe(true);
  await M("m.toggleGraph();");
});

it('узкая панель (400–700px) и «Монтаж»: один ряд, без обрезки; спрятанное — в ⋯', async () => {
  const seen = new Set<string>();
  for (const [w, h] of [[1024, 720], [900, 700], [780, 650], [660, 600]] as const) {
    await resize(w, h);
    await M("m.setMode('scene'); m.setPaneLayout(1); m.setView('camera');");
    await page.waitForTimeout(500);
    const width = (await page.locator('.dv-groupview:has(.vp-head)').boundingBox())!.width;
    const tier = (await head().getAttribute('data-tier'))!;
    seen.add(tier);
    console.log(`окно ${w}: группа вьюпорта ${Math.round(width)}px, уровень ${tier}`);
    for (const name of ['Перемещение', 'Поворот', 'Вписать', 'Ещё настройки вида', 'Только вьюпорт']) expect(await btn(name).count()).toBe(1);
    await expectOneCleanRow();
    if (tier === 'narrow') {
      await btn('Ещё настройки вида').click();
      await menus().getByRole('menuitemradio', { name: 'Вьюпортов: 2' }).click();
      expect(await page.locator('.panes-2').count()).toBe(1);
      await M('m.setPaneLayout(1);');
    }
    await page.screenshot({ path: path.join(dir, `scene-${w}.png`) });
  }
  expect(seen.has('narrow')).toBe(true);
  await M("m.setMode('montage');");
  await page.waitForTimeout(500);
  expect(await btn(/^Вид:/).count()).toBe(0);
  await expectOneCleanRow();
});
