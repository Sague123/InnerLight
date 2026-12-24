/**
 * Проход «Монтаж»: полоска инструментов, две пары таймкодов в шапке, магнит с настройками, плейхед в «Сцене».
 * Кадры приёмки — test-results/montage-pass/ (обычное и узкое окно; свойства свёрнуты и раскрыты; меню магнита; две вкладки).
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

const shots = path.join(out, 'montage-pass');
let app: ElectronApplication, page: Page, dir: string;
const read = <T,>(expression: string) => page.evaluate(`(m => ${expression})(window.__innerlight)`) as Promise<T>;
const shot = (name: string) => page.screenshot({ path: path.join(shots, `${name}.png`) });
const box = async (sel: string) => (await page.locator(sel).first().boundingBox())!;
const speedKeys = () => read<{ id: string; v: number; time: { s: number } }[]>('m.doc.shots.find((s) => s.id === "a").params.speed.keys');
const field = (label: string) => page.getByLabel(label, { exact: true });
const typeInto = async (label: string, text: string) => { const f = field(label); await f.click(); await f.fill(text); await f.press('Enter'); };

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'innerlight-mp-'));
  const st = new Store(createProject({ duration: 20, fps: 20, w: 320, h: 180 }));
  const r = st.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 'a', name: 'Скорость', start: { s: 0 }, end: { s: 3 }, camera: false },
    { type: 'add_shot', id: 'sc', name: '3D Ангар', start: { s: 4 }, end: { s: 10 }, camera: true },
    { type: 'add_shot', id: 'x', name: 'Хвост', start: { s: 11 }, end: { s: 14 }, camera: false },
    { type: 'add_layer', shot: 'sc', layer: { id: 'title', type: 'text3d', name: 'Локальный титр' } },
    { type: 'set_keys', target: 'shots/sc/layers/title/params/scale', keys: [{ id: 'key1', time: { s: 5 }, v: 1, ease: 'linear' }, { id: 'key2', time: { s: 8 }, v: 2, ease: 'linear' }] },
    { type: 'set_keys', target: 'shots/a/params/speed', keys: [
      { id: 'k1', time: { s: 0 }, v: 100, ease: 'bezier', out: [0.3, 0.1] },
      { id: 'k2', time: { s: 1.5 }, v: 220, ease: 'bezier', in: [0.6, 0.9], out: [0.35, 0.2] },
      { id: 'k3', time: { s: 3 }, v: 80, ease: 'ease' },
    ] },
    { type: 'extract_composition', shot: 'sc', id: 'comp1', kind: '3d' },
  ] as never });
  expect(r.ok, r.ok ? '' : r.error.message).toBe(true);
  await saveProject(dir, st.doc, 0);
  await mkdir(shots, { recursive: true });
  ({ app, page } = await launch(dir));
  await read('(m.zoom = 90, m.snap = true, m.changed())');
}, 120000);
afterAll(async () => { await app?.close(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

describe('Монтаж: инструменты, диапазоны, магнит, плейхед', () => {
  it('инструменты — узкая вертикальная полоска слева от имён; горизонтального ряда нет; флажок «Метки» с подсказкой', async () => {
    // Измеряем всю полосу dockview, а не внутреннюю плашку вкладки.
    // у группы вьюпорта шапка 26px: в ней ряд управления с целями щелчка 24px
    const heights = await page.locator('.dock .dv-tabs-and-actions-container').evaluateAll((els) => els.map((el) => [el.getBoundingClientRect().height, el.querySelector('.vp-head') ? 26 : 22]));
    expect(heights.length).toBeGreaterThan(2);
    for (const [h, want] of heights) expect(h).toBeCloseTo(want!, 0);
    const iconSizes = await page.locator('.timeline .tool-strip button svg').evaluateAll((els) => els.map((el) => [el.getBoundingClientRect().width, el.getBoundingClientRect().height]));
    expect(iconSizes.length).toBeGreaterThanOrEqual(4);
    for (const [w, h] of iconSizes) { expect(w).toBeGreaterThanOrEqual(16); expect(h).toBeGreaterThanOrEqual(16); }
    expect(await page.locator('.timeline .toolbar').count()).toBe(0);
    const strip = await box('.timeline .tool-strip'), names = await box('.timeline .names');
    expect(strip.width).toBeLessThan(40);
    expect(strip.x + strip.width).toBeLessThanOrEqual(names.x + 1);
    expect(strip.height).toBeGreaterThan(strip.width * 3);
    for (const n of ['Выбор', 'Лезвие', 'Метка', 'Магнит']) expect(await page.locator('.tool-strip').getByRole('button', { name: n, exact: true }).count()).toBe(1);
    expect(await page.locator('.tool-strip').getByRole('button', { name: 'Метка' }).getAttribute('title')).toBe('Поставить метку (M)');
    // в нижней панели плеера инструментов больше нет
    expect(await page.locator('.transport-tools').count()).toBe(0);
  });

  it('шапка: две пары таймкодов в одной строке с вкладками, подсказки и иконки', async () => {
    const head = await box('header.top'), tabs = await box('header.top .tabs'), pairs = await box('.range-pairs');
    expect(head.height).toBeLessThan(60);
    expect(pairs.y).toBeGreaterThanOrEqual(head.y);
    expect(pairs.y + pairs.height).toBeLessThanOrEqual(head.y + head.height);
    expect(pairs.x).toBeGreaterThan(tabs.x + tabs.width);
    for (const l of ['Видимая область: начало', 'Видимая область: конец', 'In пререндера', 'Out пререндера']) expect(await field(l).getAttribute('title')).toBeTruthy();
    expect(await page.locator('.range-pairs .pair-icon svg').count()).toBe(2);
  });

  it('видимая область не трогает документ и пререндер; In/Out живёт отдельно и не двигает видимое', async () => {
    const seq = await read<number>('m.store.seq');
    await typeInto('Видимая область: начало', '00:02.00');
    await expect.poll(() => read<number>('Math.round(m.views.montage.get()[0] * 100) / 100')).toBe(2);
    await typeInto('Видимая область: конец', '00:09.00');
    await expect.poll(() => read<number>('Math.round(m.views.montage.get()[1] * 10) / 10')).toBeCloseTo(9, 0);
    expect(await read<number>('m.store.seq')).toBe(seq); // ничего не записано в историю
    expect(await read<unknown>('m.doc.comp.range ?? null')).toBeNull();
    const view = await read<number[]>('m.views.montage.get()');
    await typeInto('In пререндера', '00:05.00');
    await typeInto('Out пререндера', '00:08.00');
    expect(await read<{ in: { s: number }; out: { s: number } }>('m.doc.comp.range')).toEqual({ in: { s: 5 }, out: { s: 8 } });
    const after = await read<number[]>('m.views.montage.get()');
    expect(after[0]).toBeCloseTo(view[0]!, 1); expect(after[1]).toBeCloseTo(view[1]!, 1); // видимая область осталась
    // пререндер берёт In/Out, а не видимую область
    expect(await read<{ from: number; to: number }>('(m.startPrerender(), { from: m.prerender.from, to: m.prerender.to })')).toEqual({ from: 100, to: 159 });
    await read('m.stopPrerender()');
    // видимое меняем ещё раз — диапазон на месте
    await typeInto('Видимая область: начало', '00:00.00');
    expect(await read<{ in: { s: number }; out: { s: number } }>('m.doc.comp.range')).toEqual({ in: { s: 5 }, out: { s: 8 } });
    // плейхед в «Монтаже» ходит по всей композиции, а не по In/Out
    await read('m.seek(15)');
    expect(await read<number>('m.time')).toBe(15);
    // экспорт по диапазону — только при явном выборе
    await read('(m.exportOpen = true, m.changed())');
    const what = page.getByLabel('Что экспортировать');
    await what.waitFor();
    expect(await what.inputValue()).toBe('all');
    await page.keyboard.press('Escape');
    await read('(m.exportOpen = false, m.changed())');
    await page.getByRole('button', { name: 'Сбросить In/Out' }).click();
    expect(await read<unknown>('m.doc.comp.range ?? null')).toBeNull();
    await shot('0-header-pairs');
  });

  it('магнит: ЛКМ вкл/выкл, ПКМ — настройки; «только края клипов» временно отключает остальное и возвращает прежнее', async () => {
    const magnet = page.locator('.tool-strip').getByRole('button', { name: 'Магнит' });
    expect(await magnet.getAttribute('aria-pressed')).toBe('true');
    await magnet.click();
    expect(await read<boolean>('m.snap')).toBe(false);
    await magnet.click();
    expect(await read<boolean>('m.snap')).toBe(true);
    await magnet.click({ button: 'right' });
    const dlg = page.getByRole('dialog', { name: 'Настройки магнита' });
    await dlg.waitFor();
    expect(await read<boolean>('m.snap')).toBe(true); // ПКМ только открывает настройки
    for (const l of ['Кадры', 'Секунды', 'Доли', 'Такты', 'Края клипов', 'Метки', 'Плейхед', 'Только края клипов']) expect(await dlg.getByLabel(l, { exact: true }).count()).toBe(1);
    await dlg.getByLabel('Секунды', { exact: true }).check();
    await dlg.getByLabel('Метки', { exact: true }).uncheck();
    const saved = await read<unknown>('m.snapCfg');
    await dlg.getByLabel('Только края клипов').check();
    expect(await dlg.getByLabel('Метки', { exact: true }).isDisabled()).toBe(true);
    expect(await dlg.getByLabel('Секунды', { exact: true }).isDisabled()).toBe(true);
    // при «только края» сетка не работает: 2,37 с остаётся 2,37 с, а край клипа (3 с) ловится
    expect(await read<number>('m.snapAt(2.37)')).toBe(2.37);
    expect(await read<number>('m.snapAt(3.04)')).toBe(3);
    expect((await read<{ label: string } | null>('m.snapHit'))?.label).toContain('конец');
    await dlg.getByLabel('Только края клипов').uncheck();
    expect(await read<unknown>('({ ...m.snapCfg, onlyEdges: false })')).toEqual({ ...(saved as object), onlyEdges: false });
    expect(await read<number>('m.snapAt(2.37)')).toBe(2); // сетка секунд вернулась
    await shot('0-magnet-menu');
    await page.keyboard.press('Escape');
    await dlg.waitFor({ state: 'detached' });
    await read('m.setSnapCfg({ grid: "beats", markers: true })');
  });

  it('стыковка клипов: край прилипает к краю, Shift отключает, магнит выключен — свободно', async () => {
    const drag = async (dx: number, o: { shift?: boolean } = {}) => {
      const c = (await page.locator('.clip', { hasText: 'Хвост' }).first().boundingBox())!;
      const x0 = c.x + c.width / 2, y0 = c.y + c.height / 2;
      await page.mouse.move(x0, y0);
      if (o.shift) await page.keyboard.down('Shift');
      await page.mouse.down();
      await page.mouse.move(x0 + dx / 2, y0, { steps: 6 });
      await page.mouse.move(x0 + dx, y0, { steps: 6 });
      const guide = await page.locator('.snap-guide').count();
      await page.mouse.up();
      if (o.shift) await page.keyboard.up('Shift');
      return guide;
    };
    await read('m.views.montage.set(0, 15)');
    await expect.poll(() => read<number>('Math.round(m.views.montage.get()[1])')).toBeGreaterThanOrEqual(14);
    const zoom = await read<number>('m.zoom');
    const start = () => read<number>('m.doc.shots.find((s) => s.id === "x").start.s');
    // клип «Хвост» (11–14 с) тянем к концу «3D Ангара» (10 с): 0,96 с влево → 10,04 с
    const guide = await drag(-0.96 * zoom);
    expect(guide).toBeGreaterThan(0); // тонкая линия стыковки показана
    expect(await start()).toBe(10);
    await read('m.undo()');
    await drag(-0.96 * zoom, { shift: true });
    expect(await start()).not.toBe(10); // Shift — без привязки
    expect(Math.abs((await start()) - 10.04)).toBeLessThan(0.05);
    await read('m.undo()');
    await read('(m.snap = false, m.changed())');
    await drag(-0.96 * zoom);
    expect(await start()).not.toBe(10);
    await read('m.undo()');
    await read('(m.snap = true, m.changed())');
    expect(await start()).toBe(11);
  });

  it('два выделенных ключа Velocity; одно свойство правится и с таймлайна, и из инспектора', async () => {
    await read('m.views.montage.set(0, 6)');
    await expect.poll(() => read<number>('Math.round(m.views.montage.get()[1])')).toBeLessThanOrEqual(7);
    await page.getByRole('button', { name: 'Развернуть кривые Скорость' }).click();
    await page.locator('.names [data-row="shots/a/params/speed"]').click({ position: { x: 90, y: 11 } });
    await page.keyboard.press('g');
    const keysOnCurve = page.locator('.graph-dock .gk');
    await expect.poll(() => keysOnCurve.count()).toBe(3);
    await keysOnCurve.nth(1).click();
    await page.keyboard.down('Shift');
    await keysOnCurve.nth(2).click();
    await page.keyboard.up('Shift');
    await expect.poll(() => page.locator('.strip-count').textContent()).toBe('Выбрано: 2');
    await shot('0-two-keys');
    // из инспектора: плейхед на ключе k2 (1,5 с), значение 150 — меняется ключ, не создаётся новый
    await read('m.seek(1.5)');
    const input = page.locator('[data-path="shots/a/params/speed"] input').first();
    await input.waitFor();
    await input.fill('150');
    await input.press('Enter');
    await expect.poll(async () => (await speedKeys()).find((k) => k.id === 'k2')!.v).toBe(150);
    expect((await speedKeys()).length).toBe(3);
    // с таймлайна: тот же ключ тянем вверх
    await keysOnCurve.nth(1).click();
    const k = (await keysOnCurve.nth(1).boundingBox())!;
    await page.mouse.move(k.x + k.width / 2, k.y + k.height / 2);
    await page.mouse.down();
    await page.mouse.move(k.x + k.width / 2, k.y + k.height / 2 - 20, { steps: 6 });
    await page.mouse.up();
    const v = (await speedKeys()).find((x) => x.id === 'k2')!.v;
    expect(v).toBeGreaterThan(150);
    expect((await speedKeys()).length).toBe(3);
    // и инспектор показывает то же значение
    expect(Number(await page.locator('[data-path="shots/a/params/speed"] input').first().inputValue())).toBeCloseTo(v, 0);
  });

  it('две вкладки: «Главная» и 3D-композиция; переключение хранит плейхед и масштаб; шапка следует за активным таймлайном', async () => {
    await read('(m.seek(2), m.zoom = 120, m.changed())');
    await page.getByRole('button', { name: 'Открыть композицию 3D Ангар' }).click();
    expect(await page.getByRole('tab', { name: '3D Ангар' }).getAttribute('aria-selected')).toBe('true');
    expect(await page.locator('.timeline.scene').count()).toBeGreaterThan(0);
    await expect.poll(() => read<boolean>('!!m.views.scene')).toBe(true);
    await typeInto('Видимая область: конец', '00:05.00'); // меняет только локальный таймлайн
    await typeInto('Видимая область: начало', '00:01.00');
    await expect.poll(() => read<number>('Math.round(m.views.scene.get()[0])')).toBe(1);
    await shot('0-two-tabs');
    await page.getByRole('tab', { name: 'Главная' }).click();
    expect(await page.getByRole('tab', { name: 'Главная' }).getAttribute('aria-selected')).toBe('true');
    expect(await read<number>('m.time')).toBe(2);
    expect(await read<number>('m.zoom')).toBe(120);
  });

  it('«Сцена»: плейхед не выходит за первый и последний кадр открытого шота; In/Out его не ограничивают', async () => {
    await read('m.setRangeEdge && m.dispatch([{ type: "set_range", range: { in: { s: 5 }, out: { s: 6 } } }], "диапазон")');
    await read('m.select({ kind: "shot", id: "sc" })');
    await read('m.seek(5)');
    await page.locator('header.top').getByRole('tab', { name: 'Сцена' }).click();
    expect(await read<string>('m.mode')).toBe('scene');
    await read('m.seek(0)');
    expect(await read<number>('m.time')).toBe(4); // первый кадр шота
    await read('m.seek(99)');
    expect(await read<number>('m.time')).toBeCloseTo(10 - 1 / 20, 6); // последний кадр, а не конец
    await read('m.seek(5)'); // вне In/Out? внутри; и точно за ними:
    await read('m.seek(9)');
    expect(await read<number>('m.time')).toBe(9); // выход пререндера 6 с плейхед не держит
    await read('m.step(1)');
    await read('m.step(1)');
    await read('m.step(1)');
    expect(await read<number>('m.time')).toBeCloseTo(9.15, 6);
    await read('m.step(30)');
    expect(await read<number>('m.time')).toBeCloseTo(10 - 1 / 20, 6);
    // воспроизведение само останавливается на последнем кадре шота
    await read('m.seek(9.7)');
    await read('m.play()');
    await expect.poll(() => read<boolean>('m.playing'), { timeout: 8000 }).toBe(false);
    expect(await read<number>('m.time')).toBeCloseTo(10 - 1 / 20, 1);
    await shot('0-scene');
    // назад в «Монтаж»: плейхед снова по всей композиции
    await page.locator('header.top').getByRole('tab', { name: 'Монтаж' }).click();
    await read('m.seek(18)');
    expect(await read<number>('m.time')).toBe(18);
    await read('m.dispatch([{ type: "set_range", range: null }], "сброс")');
  });

  it('кадры приёмки: обычное и узкое окно, свойства раскрыты и свёрнуты, меню магнита, две вкладки', async () => {
    await read('(m.seek(1.5), m.changed())');
    await page.locator('header.top').getByRole('tab', { name: 'Монтаж' }).click();
    await read('m.views.montage.set(0, 6)');
    const frames = async (prefix: string) => {
      await read('(m.selectedKeys = [], m.changed())');
      await page.locator('.clip', { hasText: 'Скорость' }).first().click({ position: { x: 30, y: 8 } });
      expect(await page.locator('.names [data-row="shots/a/params/speed"]').count()).toBe(1); // раскрытие пережило смену вкладок и окна
      if (await page.locator('.graph-dock').count() === 0) await page.getByRole('button', { name: 'Graph Editor', exact: true }).click();
      await expect.poll(() => page.locator('.graph-dock .gk').count()).toBe(3);
      const ks = page.locator('.graph-dock .gk');
      await ks.nth(1).click(); await page.keyboard.down('Shift'); await ks.nth(2).click(); await page.keyboard.up('Shift');
      await shot(`${prefix}-1-expanded-two-keys`);
      await page.getByRole('button', { name: 'Свернуть график', exact: true }).click();
      expect(await page.locator('.graph-dock').count()).toBe(0);
      await shot(`${prefix}-2-collapsed`);
      await page.getByRole('button', { name: 'Graph Editor', exact: true }).click();
      await expect.poll(() => page.locator('.graph-dock .gk').count()).toBe(3); // та же кривая
      await page.locator('.tool-strip').getByRole('button', { name: 'Магнит' }).click({ button: 'right' });
      await page.getByRole('dialog', { name: 'Настройки магнита' }).waitFor();
      await shot(`${prefix}-3-magnet-menu`);
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Открыть композицию 3D Ангар' }).click();
      await shot(`${prefix}-4-two-tabs`);
      await page.getByRole('tab', { name: 'Главная' }).click();
    };
    await frames('wide');
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]!; w.setMinimumSize(300, 300); w.setSize(860, 820); });
    await expect.poll(() => page.evaluate('innerWidth')).toBeLessThan(950);
    await frames('narrow');
    expect(await box('header.top').then((b) => b.height)).toBeLessThan(60); // шапка и в узком окне — одна строка
  });
});
