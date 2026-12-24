/**
 * Верхняя панель: одна низкая строка, меню рядом со своей кнопкой, «Справка → Горячие клавиши»,
 * узкое окно («Ещё», «Экспорт» не перекрыт). Скриншоты — в test-results/topbar-*.png.
 */
/// <reference lib="dom" />
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Locator, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { saveProject } from '../../src/node/project-file.js';
import { demoStore } from './demo-project.js';
import { launch, out } from './launch.js';

let app: ElectronApplication, page: Page, dir: string;
const M = <T,>(body: string) => page.evaluate(`(async (m) => { ${body} })(window.__innerlight)`) as Promise<T>;
const shot = (name: string) => page.screenshot({ path: path.join(out, `topbar-${name}.png`) });
interface Row { cls: string; left: number; right: number; top: number; bottom: number }
const header = () => page.locator('header.top');
const box = async (l: Locator) => (await l.boundingBox())!;

/** Размер окна: минимум в приложении 1024, для проверки узких окон его снимаем. */
async function resize(width: number, height = 800) {
  await app.evaluate(({ BrowserWindow }, size) => { const win = BrowserWindow.getAllWindows()[0]!; win.setMinimumSize(300, 300); win.setSize(size.w, size.h); }, { w: width, h: height });
  await page.waitForFunction((w) => window.innerWidth === w, width);
  await page.waitForTimeout(150);
}

/** Всё, что лежит в шапке на виду: слева направо, без наложений, «Экспорт» — последний и целиком в окне. */
async function expectRowIsClean() {
  const w = await page.evaluate(() => window.innerWidth);
  const boxes = await header().evaluate((h) => [...h.children]
    .filter((c) => (c as HTMLElement).offsetParent !== null || getComputedStyle(c).position === 'fixed')
    .map((c) => { const r = c.getBoundingClientRect(); return { cls: (c as HTMLElement).className || c.tagName, left: r.left, right: r.right, top: r.top, bottom: r.bottom }; })
    .filter((b) => b.right - b.left > 0 && !String(b.cls).includes('dropdown')));
  const sorted = [...boxes].sort((a, b) => a.left - b.left) as [Row, ...Row[]];
  for (let i = 1; i < sorted.length; i++) expect(sorted[i]!.left, `${sorted[i - 1]!.cls} налезает на ${sorted[i]!.cls}`).toBeGreaterThanOrEqual(sorted[i - 1]!.right - 0.5);
  const ex = await box(page.getByRole('button', { name: 'Экспорт', exact: true }));
  expect(ex.x + ex.width).toBeLessThanOrEqual(w);
  expect(w - (ex.x + ex.width), '«Экспорт» должен стоять у правого края окна, а не сразу за темпом').toBeLessThanOrEqual(12);
  expect(sorted[sorted.length - 1]!.cls).toContain('export');
  const hb = await box(header());
  expect(ex.y).toBeGreaterThanOrEqual(hb.y);
  expect(ex.y + ex.height).toBeLessThanOrEqual(hb.y + hb.height);
  // одна строка: все центры на одной высоте
  for (const b of boxes) expect(Math.abs((b.top + b.bottom) / 2 - (hb.y + hb.height / 2))).toBeLessThan(3);
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight topbar '));
  await saveProject(dir, demoStore().doc, 0);
  await fs.mkdir(out, { recursive: true });
  ({ app, page } = await launch(dir));
  await resize(1440, 900);
});

afterAll(async () => {
  await app?.close();
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
});

describe('верхняя панель, обычное окно', () => {
  it('одна низкая строка: знак, рабочее пространство, три меню, справа «Экспорт»', async () => {
    const hb = await box(header());
    expect(hb.height).toBeLessThanOrEqual(40);
    expect(await header().locator('.logo-mark').count()).toBe(1);
    expect(await header().getByRole('tab').allTextContents()).toEqual(['Монтаж', 'Сцена', 'AI Агент']);
    expect(await header().getByRole('navigation', { name: 'Меню' }).getByRole('button').allTextContents()).toEqual(['Панели', 'Настройки', 'Справка']);
    expect(await header().getByRole('button', { name: 'Ещё' }).count()).toBe(0);
    await expectRowIsClean();
    await shot('wide');
  });

  it('в шапке нет BPM: темп остался в настройках сетки (инспектор проекта)', async () => {
    expect(await header().getByText(/BPM/).count()).toBe(0);
    expect(await header().locator('.pill').count()).toBe(0);
    await M(`m.select(null);`);
    expect(await page.getByText('Сетка', { exact: true }).first().isVisible()).toBe(true);
    expect(await page.getByText('BPM', { exact: true }).first().isVisible()).toBe(true);
  });

  it('«Сцена» меняет раскладку, а не композицию', async () => {
    const proj = () => M<string>(`return JSON.stringify([m.doc.comp, m.doc.compositions]);`);
    const before = await proj(), undoBefore = await M<boolean>(`return m.store.canUndo;`);
    await header().getByRole('tab', { name: 'Сцена' }).click();
    expect(await M<string>(`return m.workspaces.active;`)).toBe('Сцена');
    expect(await M<string>(`return m.mode;`)).toBe('scene');
    expect(await header().getByRole('tab', { name: 'Сцена' }).getAttribute('aria-selected')).toBe('true');
    expect(await header().getByRole('tab', { name: 'Сцена' }).getAttribute('title')).toContain('2D или 3D остаётся свойством композиции');
    expect(await proj()).toBe(before);
    expect(await M<boolean>(`return m.store.canUndo;`)).toBe(undoBefore); // переключение пространства — не правка проекта
    await header().getByRole('tab', { name: 'Монтаж' }).click();
    expect(await M<string>(`return m.mode;`)).toBe('montage');
  });

  it('«Панели» — окно под своей кнопкой, а не в центре; панели и пространства работают как раньше', async () => {
    const btn = header().getByRole('button', { name: 'Панели' });
    await btn.click();
    const dlg = page.getByRole('dialog', { name: 'Панели и рабочие пространства' });
    await dlg.waitFor();
    const b = await box(btn), m = await box(dlg.locator('xpath=..')), w = await page.evaluate(() => window.innerWidth);
    expect(Math.abs(m.x - b.x)).toBeLessThanOrEqual(1);
    expect(m.y).toBeGreaterThanOrEqual(b.y + b.height);
    expect(m.y).toBeLessThanOrEqual(b.y + b.height + 6);
    expect(m.x + m.width / 2).toBeLessThan(w * 0.4); // далеко от центра окна (третья вкладка пространств сдвинула кнопку вправо)
    expect(await btn.getAttribute('aria-expanded')).toBe('true');
    await shot('menu-panels');
    const effects = dlg.getByLabel('Эффекты', { exact: true });
    await effects.uncheck();
    await expect.poll(() => M<boolean>(`return m.dock.has('effects');`)).toBe(false);
    await effects.check();
    await expect.poll(() => M<boolean>(`return m.dock.has('effects');`)).toBe(true);
    // выбор пространства закрывает окно
    await dlg.getByRole('button', { name: 'Сцена', exact: true }).click();
    await dlg.waitFor({ state: 'detached' });
    expect(await M<string>(`return m.workspaces.active;`)).toBe('Сцена');
    await header().getByRole('tab', { name: 'Монтаж' }).click();
    // Esc закрывает окно и возвращает фокус на кнопку
    await btn.click();
    await dlg.waitFor();
    await page.keyboard.press('Escape');
    await dlg.waitFor({ state: 'detached' });
    await expect.poll(() => btn.evaluate((e) => e === document.activeElement)).toBe(true);
    // клик по «Панели» второй раз — закрывает
    await btn.click(); await dlg.waitFor();
    await btn.click(); await dlg.waitFor({ state: 'detached' });
  });

  it('меню ведёт себя как меню: Esc, клик снаружи, стрелки, соседнее меню по наведению', async () => {
    const settings = header().getByRole('button', { name: 'Настройки' });
    await settings.click();
    await page.getByRole('menu', { name: 'Настройки' }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('menu').waitFor({ state: 'detached' });
    await expect.poll(() => settings.evaluate((e) => e === document.activeElement)).toBe(true);
    await header().getByRole('button', { name: 'Панели' }).click();
    await header().getByRole('button', { name: 'Настройки' }).hover();
    await page.getByRole('menu', { name: 'Настройки' }).waitFor();
    expect(await page.getByRole('dialog', { name: 'Панели и рабочие пространства' }).count()).toBe(0);
    await page.keyboard.press('ArrowRight');
    await page.getByRole('menu', { name: 'Справка' }).waitFor();
    await page.keyboard.press('ArrowDown');
    expect(await page.evaluate(() => document.activeElement?.textContent)).toContain('Управление мышью');
    await header().locator('.brand').click();
    await page.getByRole('menu').waitFor({ state: 'detached' });
    // горячие клавиши проекта не срабатывают, пока меню открыто: Пробел не запускает плеер
    await header().getByRole('button', { name: 'Настройки' }).click();
    const t0 = await M<number>(`return m.time;`);
    await page.keyboard.press('Space');
    await page.keyboard.press('ArrowDown');
    expect(await M<boolean>(`return m.playing;`)).toBe(false);
    expect(await M<number>(`return m.time;`)).toBe(t0);
    await page.keyboard.press('Escape');
  });

  it('настройки: качество превью — один из четырёх, снап и сетка переключаются', async () => {
    await header().getByRole('button', { name: 'Настройки' }).click();
    const menu = page.getByRole('menu', { name: 'Настройки' });
    await menu.getByRole('menuitem', { name: 'Настройки проекта…' }).click();
    await page.getByRole('dialog', { name: 'Настройки проекта' }).waitFor();
    await M(`m.projectSetup = null; m.changed();`);
    await header().getByRole('button', { name: 'Настройки' }).click();
    await menu.getByRole('menuitemradio', { name: '½ разрешения' }).click();
    expect(await M<string>(`return m.previewQuality;`)).toBe('half');
    await header().getByRole('button', { name: 'Настройки' }).click();
    expect(await menu.getByRole('menuitemradio', { name: '½ разрешения' }).getAttribute('aria-checked')).toBe('true');
    expect(await menu.getByRole('menuitemradio', { name: 'Авто' }).getAttribute('aria-checked')).toBe('false');
    await shot('menu-settings');
    await menu.getByRole('menuitemcheckbox', { name: 'Снап к долям' }).click();
    expect(await M<boolean>(`return m.snap;`)).toBe(false);
    await menu.getByRole('menuitemcheckbox', { name: 'Снап к долям' }).click();
    await menu.getByRole('menuitemradio', { name: 'Авто' }).click();
    expect(await M<string>(`return m.previewQuality;`)).toBe('auto');
  });

  it('«Справка → Горячие клавиши»: список и поиск', async () => {
    await header().getByRole('button', { name: 'Справка' }).click();
    await page.getByRole('menu', { name: 'Справка' }).getByRole('menuitem', { name: 'Горячие клавиши' }).click();
    const dlg = page.getByRole('dialog', { name: 'Горячие клавиши' });
    await dlg.waitFor();
    expect(await dlg.locator('.help-row').count()).toBeGreaterThan(30);
    await dlg.getByRole('button', { name: 'Windows' }).click();
    expect(await dlg.locator('kbd', { hasText: 'Ctrl+E' }).count()).toBeGreaterThan(0);
    await shot('hotkeys');
    const search = dlg.getByRole('searchbox');
    await search.fill('экспорт');
    expect(await dlg.locator('.help-row').allTextContents()).toEqual([expect.stringContaining('Экспорт видео')]);
    await search.fill('ctrl+k');
    expect(await dlg.locator('.help-row').allTextContents()).toEqual([expect.stringContaining('Поиск действий')]);
    await search.fill('ъъъ');
    expect(await dlg.locator('.help-row').count()).toBe(0);
    await dlg.getByRole('button', { name: 'macOS' }).click();
    await search.fill('⌘E');
    expect(await dlg.locator('.help-row').count()).toBe(1);
    // сочетания меню приложения (Отменить) — в том же списке, один раз
    await search.fill('⌘Z');
    expect(await dlg.locator('.help-row').allTextContents()).toEqual([expect.stringContaining('Отменить'), expect.stringContaining('Повторить')]); // ⌘Z находит и ⇧⌘Z
    await page.keyboard.press('Escape');
    expect(await M<boolean>(`return m.hotkeysOpen;`)).toBe(false);
    // F1 открывает справку по мыши и трекпаду: списка клавиш в ней нет, есть ссылка на «Горячие клавиши»
    await page.locator('.viewport').first().click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('F1');
    const help = page.getByRole('dialog', { name: 'Справка' });
    await help.waitFor();
    expect(await help.locator('h4', { hasText: /^Клавиши/ }).count()).toBe(0);
    expect(await help.locator('kbd', { hasText: /^Ctrl\+(E|Z)$/ }).count()).toBe(0);
    expect(await help.locator('.help-row').count()).toBeGreaterThan(10); // приёмы мышью остались
    await shot('help');
    await help.getByRole('button', { name: 'Горячие клавиши' }).click();
    await page.getByRole('dialog', { name: 'Горячие клавиши' }).waitFor();
    expect(await help.count()).toBe(0);
    await page.keyboard.press('Escape');
  });

  it('«Экспорт» открывает окно экспорта', async () => {
    await page.getByRole('button', { name: 'Экспорт', exact: true }).click();
    await page.getByRole('dialog', { name: 'Экспорт' }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog', { name: 'Экспорт' }).getByRole('button', { name: 'Закрыть' }).click().catch(() => {});
    await M(`m.exportOpen = false; m.changed();`);
  });
});

describe('верхняя панель, узкое окно', () => {
  it('меню уходят в «Ещё», «Экспорт» остаётся на месте', async () => {
    await resize(1024, 700); // самое узкое окно приложения (minWidth)
    expect(await header().getByRole('navigation', { name: 'Меню' }).getByRole('button').allTextContents()).toEqual(['Ещё']);
    expect(await header().getByRole('button', { name: 'Панели' }).count()).toBe(0);
    await expectRowIsClean();
    await shot('narrow');
    // границы ступеней с тремя встроенными пространствами (первый порог +90): 1190 — всё на виду, 1189 — «Ещё»; 640 — имя проекта на виду, 639 — оно уходит в «Ещё»
    await resize(1190, 700);
    expect(await header().getByRole('button', { name: 'Панели' }).count()).toBe(1);
    await expectRowIsClean();
    await resize(1189, 700);
    expect(await header().getByRole('button', { name: 'Панели' }).count()).toBe(0);
    await expectRowIsClean();
    await resize(640, 700);
    expect(await header().locator('.projectinfo').isVisible()).toBe(true);
    expect(await header().textContent()).not.toMatch(/BPM/);
    await expectRowIsClean();
    await resize(639, 700);
    expect(await header().locator('.projectinfo').isVisible()).toBe(false);
    await expectRowIsClean();
    await resize(520, 700);
    await expectRowIsClean();
    expect(await header().locator('.projectinfo').isVisible()).toBe(false);
    await shot('tight');
      });

  it('«Ещё» — три коротких раздела под своей кнопкой; нужный раскрывается на месте', async () => {
    await resize(1024, 700);
    const btn = header().getByRole('button', { name: 'Ещё' });
    await btn.click();
    const menu = page.getByRole('menu', { name: 'Ещё' });
    await menu.waitFor();
    const b = await box(btn), m = await box(menu);
    expect(Math.abs(m.x - b.x)).toBeLessThanOrEqual(1);
    expect(m.y).toBeGreaterThanOrEqual(b.y + b.height);
    expect(m.x + m.width).toBeLessThanOrEqual(1024);
    // свёрнуто: три заголовка, никакого скролла и длинного списка
    expect(await menu.getByRole('menuitem').locator('.mtext').allTextContents()).toEqual(['Панели', 'Настройки', 'Справка']);
    expect(m.height).toBeLessThan(140);
    expect(await menu.evaluate((e) => e.scrollHeight <= e.clientHeight)).toBe(true);
    await shot('menu-more');
    // «Настройки» раскрывается, меню остаётся открытым, остальные разделы свёрнуты
    const settings = menu.getByRole('menuitem', { name: 'Настройки', exact: true });
    await settings.click();
    expect(await settings.getAttribute('aria-expanded')).toBe('true');
    expect(await menu.getByRole('menuitem', { name: 'Панели', exact: true }).getAttribute('aria-expanded')).toBe('false');
    await menu.getByRole('menuitemcheckbox', { name: 'Снап к долям' }).waitFor();
    await menu.getByRole('menuitem', { name: 'Настройки проекта…' }).waitFor();
    expect(await page.getByRole('dialog', { name: 'Панели и рабочие пространства' }).count()).toBe(0);
    expect(await menu.evaluate((e) => e.scrollHeight <= e.clientHeight)).toBe(true); // и раскрытый раздел помещается без скролла
    await shot('menu-more-settings');
    // пункт раздела работает
    await menu.getByRole('menuitemradio', { name: '¼ разрешения' }).click();
    expect(await M<string>(`return m.previewQuality;`)).toBe('quarter');
    await M(`m.setPreviewQuality('auto');`);
    // «Справка» → «Горячие клавиши» открывает большое окно
    await header().getByRole('button', { name: 'Ещё' }).click();
    const again = page.getByRole('menu', { name: 'Ещё' });
    expect(await again.getByRole('menuitem').locator('.mtext').allTextContents()).toEqual(['Панели', 'Настройки', 'Справка']); // при новом открытии всё свёрнуто
    await again.getByRole('menuitem', { name: 'Справка', exact: true }).click();
    await again.getByRole('menuitem', { name: 'Горячие клавиши' }).click();
    await page.getByRole('dialog', { name: 'Горячие клавиши' }).waitFor();
    await page.keyboard.press('Escape');

    // «Панели» в «Ещё»: то же окно панелей и пространств, раскрывается на месте и работает
    await header().getByRole('button', { name: 'Ещё' }).click();
    const withPanels = page.getByRole('menu', { name: 'Ещё' });
    await withPanels.getByRole('menuitem', { name: 'Панели', exact: true }).click();
    const pd = withPanels.getByRole('dialog', { name: 'Панели и рабочие пространства' });
    await pd.waitFor();
    await pd.getByLabel('Эффекты', { exact: true }).uncheck();
    await expect.poll(() => M<boolean>(`return m.dock.has('effects');`)).toBe(false);
    await pd.getByLabel('Эффекты', { exact: true }).check();
    await expect.poll(() => M<boolean>(`return m.dock.has('effects');`)).toBe(true);
    await shot('menu-more-panels');
    await pd.getByRole('button', { name: 'Сцена', exact: true }).click(); // выбор пространства закрывает меню
    await page.getByRole('menu').waitFor({ state: 'detached' });
    expect(await M<string>(`return m.workspaces.active;`)).toBe('Сцена');
    await header().getByRole('tab', { name: 'Монтаж' }).click();

    // самое узкое окно: имя проекта — сверху меню, темпа в нём нет
    await resize(520, 700);
    await header().getByRole('button', { name: 'Ещё' }).click();
    const tight = page.getByRole('menu', { name: 'Ещё' });
    expect(await tight.locator('.mlabel.info').allTextContents()).toEqual([expect.stringContaining('сохранено')]);
    expect(await tight.textContent()).not.toMatch(/BPM/);
    await tight.getByRole('menuitem', { name: 'Настройки', exact: true }).click();
    const tb = await box(tight);
    expect(tb.x).toBeGreaterThanOrEqual(0);
    expect(tb.x + tb.width).toBeLessThanOrEqual(520);
    await shot('menu-more-tight');
    await page.keyboard.press('Escape');
  });

  it('при расширении окна открытое меню, которого больше нет, закрывается', async () => {
    await resize(1024, 700);
    await header().getByRole('button', { name: 'Ещё' }).click();
    await resize(1300, 800);
    expect(await page.getByRole('menu').count()).toBe(0);
  });
});
