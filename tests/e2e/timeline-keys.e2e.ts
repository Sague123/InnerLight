/**
 * Строки ключей таймлайна: иерархия, цвета эффектов, график внутри панели, правка ключа двойным кликом.
 * «Монтаж», «Сцена» и открытая композиция; только мышь и клавиатура. Кадры — test-results/timeline-keys/.
 */
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Locator, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { Store } from '../../src/core/store.js';
import { saveProject } from '../../src/node/project-file.js';
import { fxColor, MAIN_COLOR } from '../../src/app/renderer/fx-colors.js';
import { launch, out } from './launch.js';

const shots = path.join(out, 'timeline-keys');
const L = 'shots/s4/layers/obj', GLOW = `${L}/stack/glow/params/intensity`, POS = `${L}/params/position`;
let app: ElectronApplication, page: Page, dir: string;
const read = <T,>(expression: string) => page.evaluate(`(m => ${expression})(window.__innerlight)`) as Promise<T>;
const shot = (name: string) => page.screenshot({ path: path.join(shots, `${name}.png`) });
type K = { id: string; v: unknown; time: Record<string, unknown>; ease: string; in?: number[]; out?: number[] };
/** Ключи параметра по пути (слой клипа или композиции). */
const keysOf = (p: string) => read<K[]>(`(() => { const [, id, , lid, a, b, , n] = ${JSON.stringify(p)}.split('/'); const host = ${JSON.stringify(p)}.startsWith('comp') ? m.doc.compositions : m.doc.shots; const l = host.find((x) => x.id === id).layers.find((x) => x.id === lid); return a === 'params' ? l.params[b].keys : l.stack.find((x) => x.id === b).params[n].keys; })()`);
const row = (p: string) => page.locator(`.names [data-row="${p}"]`);
const kf = (label: string) => page.locator(`.kf[aria-label="${label}"]`);
const dock = () => page.locator('.graph-dock');
const pop = () => page.getByTestId('key-popover');
const rgb = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
const css = (l: Locator, prop: string) => l.evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), prop);
const box = async (l: Locator) => (await l.boundingBox())!;
const seq = () => read<number>('m.store.seq');
const size = async (w: number, h: number) => {
  await app.evaluate(({ BrowserWindow }, [cw, ch]) => { const x = BrowserWindow.getAllWindows()[0]!; x.setMinimumSize(300, 300); x.setContentSize(cw!, ch!); }, [w, h]);
  await page.waitForFunction((x) => innerWidth === x, w);
  await page.waitForTimeout(150);
};
const drag = async (from: { x: number; y: number }, dx: number, dy: number, key?: string) => {
  await page.mouse.move(from.x, from.y);
  if (key) await page.keyboard.down(key);
  await page.mouse.down();
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 8 });
  await page.mouse.up();
  if (key) await page.keyboard.up(key);
};
const mid = async (l: Locator) => { const b = await box(l); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'innerlight-tk-'));
  const st = new Store(createProject({ duration: 12, fps: 30, w: 320, h: 180 }));
  const r = st.dispatch({ author: 'user', commands: [
    { type: 'add_marker', marker: { id: 'drop', name: 'Дроп', time: { s: 4 } } },
    { type: 'add_shot', id: 's4', name: 'Shot 04 · Impact', start: { s: 1 }, end: { s: 6 }, camera: false },
    { type: 'add_layer', shot: 's4', layer: { id: 'obj', type: 'shape', name: 'Плашка' } },
    { type: 'set_keys', target: POS, keys: [{ id: 'p1', time: { s: 1 }, v: [0, 0, 0], ease: 'ease' }, { id: 'p2', time: { marker: 'drop', offset: 0 }, v: [1, 0.5, 0], ease: 'ease' }] },
    { type: 'set_keys', target: `${L}/params/scale`, keys: [{ id: 'c1', time: { s: 1.5 }, v: 0.1, ease: 'linear' }, { id: 'c2', time: { s: 5 }, v: 0.16, ease: 'hold' }] },
    { type: 'set_keys', target: 'shots/s4/params/speed', keys: [{ id: 'v1', time: { s: 1 }, v: 100, ease: 'bezier' }, { id: 'v2', time: { s: 3 }, v: 180, ease: 'bezier' }, { id: 'v3', time: { s: 6 }, v: 100, ease: 'bezier' }] },
    { type: 'add_stack', target: L, item: { id: 'glow', type: 'deepGlow' } },
    { type: 'add_stack', target: L, item: { id: 'shk', type: 'shake' } },
    { type: 'add_stack', target: L, item: { id: 'zp', type: 'zoomPunch' } },
    { type: 'add_shot', id: 'tail', name: 'Хвост', start: { s: 7 }, end: { s: 11 }, camera: false },
    { type: 'add_layer', shot: 'tail', layer: { id: 't1', type: 'solid', name: 'Фон' } },
    { type: 'set_keys', target: 'shots/tail/layers/t1/params/color', keys: [{ id: 'q1', time: { s: 7.5 }, v: '#102030', ease: 'ease' }, { id: 'q2', time: { s: 9 }, v: '#FF8800', ease: 'ease' }] },
    { type: 'add_shot', id: 'c', name: 'Прекомп', start: { s: 11 }, end: { s: 12 }, camera: false },
    { type: 'add_layer', shot: 'c', layer: { id: 'in1', type: 'shape', name: 'Внутри' } },
    { type: 'set_keys', target: 'shots/c/layers/in1/params/position', keys: [{ id: 'i1', time: { s: 11 }, v: [0, 0, 0], ease: 'ease' }, { id: 'i2', time: { s: 11.8 }, v: [1, 1, 0], ease: 'ease' }] },
    { type: 'add_stack', target: 'shots/c/layers/in1', item: { id: 'g2', type: 'deepGlow' } },
    { type: 'extract_composition', shot: 'c', id: 'cc', kind: '2d' },
  ] as never });
  expect(r.ok, r.ok ? '' : r.error.message).toBe(true);
  const fx = st.dispatch({ author: 'user', commands: [
    { type: 'set_keys', target: GLOW, keys: [{ id: 'g1', time: { s: 1.2 }, v: 0.4, ease: 'bezier' }, { id: 'g2', time: { beat: 6 }, v: 1.65, ease: 'bezier' }, { id: 'g3', time: { s: 5 }, v: 0.6, ease: 'bezier' }] },
    { type: 'set_keys', target: `${L}/stack/glow/params/radius`, keys: [{ id: 'r1', time: { s: 2 }, v: 30, ease: 'ease' }, { id: 'r2', time: { s: 4.5 }, v: 48, ease: 'ease' }] },
    { type: 'set_keys', target: `${L}/stack/shk/params/amount`, keys: [{ id: 'a1', time: { s: 2 }, v: 0, ease: 'ease' }, { id: 'a2', time: { s: 3 }, v: 20, ease: 'ease' }] },
    { type: 'set_keys', target: `${L}/stack/zp/params/strength`, keys: [{ id: 'z1', time: { s: 2.5 }, v: 0, ease: 'ease' }, { id: 'z2', time: { s: 3.5 }, v: 0.3, ease: 'ease' }] },
  ] as never });
  expect(fx.ok, fx.ok ? '' : fx.error.message).toBe(true);
  await saveProject(dir, st.doc, 0);
  await mkdir(shots, { recursive: true });
  ({ app, page } = await launch(dir));
  await size(1600, 960);
  await read('(m.zoom = 110, m.seek(3), m.changed())');
}, 120000);
afterAll(async () => { await app?.close(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const CLIP = 'Shot 04 · Impact';
const glowKeys = () => kf(`Ключ ${CLIP} · Deep Glow · Интенсивность`);
/** Ctrl+Z ловит системное меню — из теста до него не достать, поэтому кнопкой. */
const undo = () => page.getByRole('button', { name: 'Отменить', exact: true }).click();
const gk = () => dock().locator('.gk');
const body = () => box(page.locator('.timeline .body').first());
const mode = (name: 'Монтаж' | 'Сцена') => page.locator('header.top').getByRole('tab', { name }).click();
/** Ничего не вылезает вбок: ни окно, ни колонка имён, ни строка, ни шапка графика. */
const overflow = () => page.evaluate(`(() => {
  const bad = [], root = document.documentElement;
  if (root.scrollWidth > root.clientWidth) bad.push('окно ' + root.scrollWidth + '>' + root.clientWidth);
  for (const el of document.querySelectorAll('.tl-stack .names, .tl-stack .names > *, .tl-stack .toolbar, .graph-side, .graph-side > header, .graph-side-body'))
    if (el.getClientRects().length && el.scrollWidth > el.clientWidth + 1) bad.push(el.className + ' ' + (el.dataset.row ?? '') + ' ' + el.scrollWidth + '>' + el.clientWidth);
  return bad;
})()`) as Promise<string[]>;
/** Каждая строка слева стоит вровень со своими ромбами справа. */
const aligned = async (p: string, label: string) => { const a = await mid(row(p)), b = await mid(kf(label).first()); return Math.abs(a.y - b.y); };
/** Верх всех видимых строк — чтобы поймать прыжок раскладки. */
const tops = () => page.locator('.names [data-row]').evaluateAll((els) => Object.fromEntries(els.map((e) => [(e as HTMLElement).dataset.row, Math.round(e.getBoundingClientRect().top)])));

describe('Монтаж: иерархия и цвета', () => {
  it('клип → Основные / Время / Эффекты → эффект → параметры; группы раскрываются независимо', async () => {
    await page.getByRole('button', { name: `Развернуть кривые ${CLIP}` }).click();
    const ids = await page.locator('.names [data-row]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.row));
    expect(ids).toEqual(['shots/s4#main', POS, `${L}/params/scale`, 'shots/s4#time', 'shots/s4/params/speed', 'shots/s4#effects',
      `${L}/stack/glow`, GLOW, `${L}/stack/glow/params/radius`, `${L}/stack/shk`, `${L}/stack/shk/params/amount`, `${L}/stack/zp`, `${L}/stack/zp/params/strength`]);
    const pad = async (id: string) => parseFloat(await css(row(id), 'padding-left'));
    expect(await pad('shots/s4#effects')).toBeLessThan(await pad(`${L}/stack/glow`));
    expect(await pad(`${L}/stack/glow`)).toBeLessThan(await pad(GLOW));
    // свёрнут один эффект — остальные на месте, на его строке остаются точки ключей
    await row(`${L}/stack/glow`).getByRole('button', { name: 'Свернуть Deep Glow' }).click();
    expect(await row(GLOW).count()).toBe(0);
    expect(await row(`${L}/stack/shk/params/amount`).count()).toBe(1);
    expect(await page.locator('.tl-stack .kdot').count()).toBeGreaterThanOrEqual(5);
    await row('shots/s4#main').getByRole('button', { name: 'Свернуть Основные' }).click();
    expect(await row(POS).count()).toBe(0);
    expect(await row('shots/s4/params/speed').count()).toBe(1);
    await row('shots/s4#main').getByRole('button', { name: 'Развернуть Основные' }).click();
    // смена выделения раскрытие не трогает
    await page.locator('.timeline .clip', { hasText: 'Хвост' }).first().click({ position: { x: 60, y: 10 } });
    expect(await row(GLOW).count()).toBe(0);
    expect(await row(POS).count()).toBe(1);
    await row(`${L}/stack/glow`).getByRole('button', { name: 'Развернуть Deep Glow' }).click();
    expect(await row(GLOW).count()).toBe(1);
    await shot('1600-1-graph-closed');
  });

  it('фокус клавиатуры остаётся на строке, когда выделяют другое', async () => {
    const fold = row(`${L}/stack/shk`).locator('.tr-fold');
    await fold.focus();
    await page.keyboard.press('Enter');
    expect(await fold.getAttribute('aria-expanded')).toBe('false');
    await read("m.select({ kind: 'shot', id: 'tail' })");
    await read("m.select({ kind: 'shot', id: 's4' })");
    expect(await page.evaluate("document.activeElement?.closest('[data-row]')?.dataset.row")).toBe(`${L}/stack/shk`);
    await page.keyboard.press('Enter');
    expect(await fold.getAttribute('aria-expanded')).toBe('true');
  });

  it('«Ключи» — только анимированные; «Все» — отдельно, анимация в документ при этом не пишется', async () => {
    const before = await seq(), keyed = await page.locator('.names .n-param').count();
    await page.getByRole('button', { name: 'Строки таймлайна: все' }).click();
    const all = await page.locator('.names .n-param').count();
    expect(all).toBeGreaterThan(keyed + 5);
    expect(await row(`${L}/stack/glow/params/threshold`).count()).toBe(1);
    expect(await overflow()).toEqual([]);
    await page.getByRole('button', { name: 'Строки таймлайна: ключи' }).click();
    expect(await page.locator('.names .n-param').count()).toBe(keyed);
    expect(await seq()).toBe(before);
  });

  it('имя эффекта, его ромбы и кривая одного цвета; у разных эффектов цвета разные', async () => {
    const seen = new Set<string>();
    for (const [id, name, param, type] of [['glow', 'Deep Glow', 'Интенсивность', 'deepGlow'], ['shk', 'Shake', 'Амплитуда', 'shake'], ['zp', 'Zoom Punch', 'Сила', 'zoomPunch']] as const) {
      const want = rgb(fxColor(type));
      expect(await css(row(`${L}/stack/${id}`).getByRole('button', { name, exact: true }), 'color')).toBe(want);
      expect(await css(kf(`Ключ ${CLIP} · ${name} · ${param}`).first(), 'background-color')).toBe(want);
      seen.add(want);
    }
    expect(seen.size).toBe(3);
    expect(await css(kf(`Ключ ${CLIP} · Позиция`).first(), 'background-color')).toBe(rgb(MAIN_COLOR));
  });

  it('выбранный эффект отмечен и на таймлайне, и в инспекторе — тем же цветом', async () => {
    await row(`${L}/stack/glow`).getByRole('button', { name: 'Deep Glow', exact: true }).click();
    expect(await row(`${L}/stack/glow`).getByRole('button', { name: 'Deep Glow', exact: true }).getAttribute('aria-pressed')).toBe('true');
    const card = page.locator('[data-panel=inspector] .fxcard.chosen');
    await expect.poll(() => card.count()).toBe(1);
    expect((await css(card, '--c')).trim().toUpperCase()).toBe(fxColor('deepGlow').toUpperCase());
    await card.scrollIntoViewIfNeeded();
    await shot('1600-2-effect-selected');
  });
});

describe('График внутри нижней панели', () => {
  it('кнопка и G раскрывают и сворачивают; кривая, масштаб и фокус те же; строки не прыгают', async () => {
    await row(GLOW).click();
    const before = await tops(), toolbarTop = await body();
    const toggle = page.getByRole('button', { name: 'Graph Editor', exact: true });
    expect(await toggle.locator('svg').count()).toBe(1);
    await toggle.click();
    expect(await dock().count()).toBe(1);
    expect(await toggle.getAttribute('aria-expanded')).toBe('true');
    expect(await read('m.dock.has("graph")')).toBe(false); // внутри панели, а не вкладкой
    expect(await tops()).toEqual(before);
    expect((await body()).y).toBe(toolbarTop.y);
    expect(await dock().locator('.graph-legend').textContent()).toContain('Deep Glow · Интенсивность');
    expect(await gk().count()).toBe(3);
    expect(await css(gk().first(), 'border-top-color')).toBe(rgb(fxColor('deepGlow')));
    // ромб строки и ключ графика — на одной вертикали
    for (let i = 0; i < 3; i++) expect(Math.abs((await mid(glowKeys().nth(i))).x - (await mid(gk().nth(i))).x)).toBeLessThan(1);

    // свой масштаб значений и времени переживает сворачивание
    await gk().nth(1).click();
    await dock().getByRole('button', { name: 'График к выделению' }).click();
    const view = () => read<unknown>('({ fit: [...m.graphFit], zoom: m.zoom, path: m.graphPath, paths: [...m.graphPaths], keys: m.selectedKeys })');
    await page.waitForTimeout(100);
    const saved = await view();
    await toggle.focus();
    await page.keyboard.press('g');
    expect(await dock().count()).toBe(0);
    expect(await page.evaluate("document.activeElement?.getAttribute('aria-label')")).toBe('Graph Editor');
    await page.keyboard.press('g');
    expect(await dock().count()).toBe(1);
    expect(await view()).toEqual(saved);
    // «Свернуть» в шапке графика возвращает фокус на кнопку
    await dock().getByRole('button', { name: 'Свернуть график' }).click();
    expect(await page.evaluate("document.activeElement?.getAttribute('aria-label')")).toBe('Graph Editor');
    await page.keyboard.press('Enter');
    expect(await view()).toEqual(saved);
    await dock().getByRole('button', { name: 'Автомасштаб значений' }).click();
    await read('(m.zoom = 110, m.changed())');
  });

  it('высота тянется мышью и стрелками и сохраняется', async () => {
    const grip = page.getByRole('separator', { name: 'Высота графика' });
    const h0 = (await box(dock())).height, bottom = (await box(dock())).y + h0;
    await drag(await mid(grip), 0, -40);
    const h1 = (await box(dock())).height;
    expect(h1).toBeCloseTo(h0 + 40, 0);
    expect((await box(dock())).y + h1).toBeCloseTo(bottom, 0);
    await grip.focus();
    await page.keyboard.press('ArrowDown');
    expect((await box(dock())).height).toBeCloseTo(h1 - 12, 0);
    await page.keyboard.press('g'); await page.keyboard.press('g');
    expect((await box(dock())).height).toBeCloseTo(h1 - 12, 0);
    await shot('1600-3-graph-open');
  });

  it('клик по эффекту и клипу кривую не сбрасывает; Ctrl+клик добавляет вторую в её цвете', async () => {
    await page.locator('.timeline .clip', { hasText: 'Хвост' }).first().click({ position: { x: 60, y: 10 } });
    expect(await dock().locator('.graph-legend').count()).toBe(1);
    expect(await read('m.graphPath')).toBe(GLOW);
    await row(`${L}/stack/shk/params/amount`).click({ modifiers: ['ControlOrMeta'] });
    expect(await dock().locator('.graph-legend').count()).toBe(2);
    expect(await css(gk().last(), 'border-top-color')).toBe(rgb(fxColor('shake')));
    await dock().locator(`[data-curve="${L}/stack/shk/params/amount"] .gl-x`).click();
    await row(GLOW).click();
    expect(await dock().locator('.graph-legend').count()).toBe(1);
  });

  it('независимые ручки Безье: тянем вход — выход того же ключа не сдвинулся; один Undo', async () => {
    await gk().nth(1).click();
    await dock().getByRole('combobox', { name: "Режим ручек" }).selectOption('independent');
    const k0 = (await keysOf(GLOW))[1]!, n = await seq();
    await drag(await mid(dock().getByRole('button', { name: 'Ручка входа 0' }).first()), -20, 18);
    const k1 = (await keysOf(GLOW))[1]!;
    expect(k1.in).not.toEqual(k0.in);
    expect(k1.out).toEqual(k0.out);
    expect(k1.time).toEqual({ beat: 6 });
    expect(await seq()).toBe(n + 1);
    await undo();
    expect((await keysOf(GLOW))[1]).toEqual(k0);
    await undo(); // и сам режим ручек
    expect((await keysOf(GLOW))[1]!).not.toMatchObject({ broken: true });
  });

  it('график выносится отдельной панелью; G её закрывает и график снова открывается внутри', async () => {
    const opened = app.waitForEvent('window').catch(() => null);
    await dock().getByRole('button', { name: 'Вынести график отдельной панелью' }).click();
    await expect.poll(() => read('m.dock.has("graph")')).toBe(true);
    const win = await opened;
    expect(win, 'отдельное окно графика').not.toBeNull();
    expect(await dock().count()).toBe(0);
    await expect.poll(() => win!.locator('.graph-panel .gk').count()).toBe(3); // та же кривая
    await win!.screenshot({ path: path.join(shots, 'popout-graph.png') });
    await page.bringToFront();
    await page.locator('.timeline .names .n-ruler').click({ position: { x: 200, y: 10 } });
    await page.keyboard.press('g');
    await expect.poll(() => read('m.dock.has("graph")')).toBe(false);
    await page.keyboard.press('g');
    expect(await dock().count()).toBe(1);
    expect(await gk().count()).toBe(3);
  });
});

describe('Правка ключа двойным кликом', () => {
  it('число: Esc отменяет, Enter применяет; один Undo; инспектор, строка и график показывают новое', async () => {
    const n = await seq();
    await glowKeys().nth(1).dblclick();
    expect(await pop().count()).toBe(1);
    expect(await pop().textContent()).toContain('Интенсивность');
    expect(await pop().textContent()).toContain('доля 6');
    expect(await read('m.time')).toBe(3);
    const field = pop().getByLabel('Новое значение');
    expect(await field.evaluate((el) => el === document.activeElement)).toBe(true);
    await field.fill('9');
    await page.keyboard.press('Escape');
    expect(await pop().count()).toBe(0);
    expect(await seq()).toBe(n);
    await glowKeys().nth(1).dblclick();
    await shot('1600-4-key-edit');
    await pop().getByLabel('Новое значение').fill('1.1');
    await page.keyboard.press('Enter');
    expect(await pop().count()).toBe(0);
    expect((await keysOf(GLOW))[1]).toMatchObject({ v: 1.1, time: { beat: 6 }, ease: 'bezier' });
    expect(await seq()).toBe(n + 1);
    const inspector = page.locator(`[data-panel=inspector] [data-path="${GLOW}"] input`).first();
    expect(await row(GLOW).getByLabel('Таймлайн: Deep Glow · Интенсивность').inputValue()).toBe('1.1');
    if (await inspector.count()) expect(Number(await inspector.inputValue())).toBeCloseTo(1.1, 3);
    expect(await gk().nth(1).getAttribute('title')).toContain('1.100');
    await undo();
    expect((await keysOf(GLOW))[1]!.v).toBe(1.65);
    expect(await gk().nth(1).getAttribute('title')).toContain('1.650');
    expect(await row(GLOW).getByLabel('Таймлайн: Deep Glow · Интенсивность').inputValue()).toBe('1.65');
  });

  it('XYZ и время: ключ на метке остаётся привязан к метке', async () => {
    const n = await seq();
    await kf(`Ключ ${CLIP} · Позиция`).nth(1).dblclick();
    expect(await pop().textContent()).toContain('метка «Дроп»');
    await pop().getByLabel('Значение X').fill('0.5');
    await pop().getByLabel('Значение Y').fill('-0,25');
    await pop().getByLabel('Новое время').fill('00:04.50');
    await page.keyboard.press('Enter');
    const k = (await keysOf(POS))[1]!;
    expect(k.v).toEqual([0.5, -0.25, 0]);
    expect(k.time).toEqual({ marker: 'drop', offset: 0.5 });
    expect(await seq()).toBe(n + 1);
    await undo();
    expect((await keysOf(POS))[1]).toMatchObject({ v: [1, 0.5, 0], time: { marker: 'drop', offset: 0 } });
  });

  it('цвет: HEX проверяется, неверный не применяется', async () => {
    const C = 'shots/tail/layers/t1/params/color';
    await page.getByRole('button', { name: 'Развернуть кривые Хвост' }).click();
    const key = kf('Ключ Хвост · Цвет').nth(1);
    await key.scrollIntoViewIfNeeded();
    const n = await seq();
    await key.dblclick();
    await pop().getByLabel('Цвет HEX').fill('#12');
    await page.keyboard.press('Enter');
    expect(await pop().getByRole('alert').textContent()).toContain('#RRGGBB');
    expect(await seq()).toBe(n);
    await pop().getByLabel('Цвет HEX').fill('00aaff');
    await shot('1600-5-color-edit');
    await page.keyboard.press('Enter');
    expect((await keysOf(C))[1]!.v).toBe('#00AAFF');
    expect(await seq()).toBe(n + 1);
    await undo();
    expect((await keysOf(C))[1]!.v).toBe('#FF8800');
    await page.getByRole('button', { name: 'Свернуть кривые Хвост' }).click();
    // раскрытие первого клипа при этом сохранилось
    expect(await row(GLOW).count()).toBe(1);
  });
});

describe('Ключи: TimeRef, магнит, группа, speed ramp', () => {
  it('группа двух ключей едет вместе, каждый сохраняет свою привязку; одна запись истории', async () => {
    await read('(m.snap = false, m.changed())');
    await kf(`Ключ ${CLIP} · Позиция`).nth(1).scrollIntoViewIfNeeded();
    await kf(`Ключ ${CLIP} · Позиция`).nth(1).click();
    await glowKeys().nth(1).click({ modifiers: ['Shift'] });
    expect(await read<number>('m.selectedKeys.length')).toBe(2);
    expect(await css(glowKeys().nth(1), 'border-top-color')).not.toBe(await css(glowKeys().nth(0), 'border-top-color')); // выделенный виден
    const n = await seq();
    await drag(await mid(glowKeys().nth(1)), 55, 0); // 0,5 с при 110 px/с
    expect((await keysOf(GLOW))[1]!.time).toEqual({ beat: 7 });
    expect((await keysOf(POS))[1]!.time).toMatchObject({ marker: 'drop' });
    expect(((await keysOf(POS))[1]!.time as { offset: number }).offset).toBeCloseTo(0.5, 3);
    expect(await seq()).toBe(n + 1);
    await undo();
    expect((await keysOf(GLOW))[1]!.time).toEqual({ beat: 6 });
  });

  it('магнит: ключ липнет к метке; Shift отключает', async () => {
    await read('(m.snap = true, m.selectedKeys = [], m.seek(1), m.changed())');
    const r1 = kf(`Ключ ${CLIP} · Deep Glow · Радиус`).nth(1); // 4,5 с → к метке 4 с
    await r1.click();
    await drag(await mid(r1), -51, 0);
    const time = (await keysOf(`${L}/stack/glow/params/radius`))[1]!.time as { s: number };
    expect(time.s).toBeCloseTo(4, 4);
    await undo();
    await read('(m.snap = false, m.selectedKeys = [], m.changed())');
  });

  it('speed ramp: свой график в цвете «Время», ключи тянутся и не выходят за края клипа', async () => {
    const V = 'shots/s4/params/speed', speed = () => read<K[]>('m.doc.shots.find((s) => s.id === "s4").params.speed.keys');
    await row(V).click();
    expect(await gk().count()).toBe(3);
    const n = await seq();
    await drag(await mid(gk().nth(1)), 0, 12);
    expect((await speed())[1]!.v as number).toBeLessThan(180);
    expect((await speed())[1]!.time).toEqual({ s: 3 });
    expect(await seq()).toBe(n + 1);
    await undo();
    await drag(await mid(kf(`Ключ ${CLIP} · Скорость`).nth(1)), 900, 0);
    expect(((await speed())[1]!.time as { s: number }).s).toBeLessThanOrEqual(6);
    await undo();
    expect((await speed()).map((k) => k.v)).toEqual([100, 180, 100]);
  });
});

describe('Сцена и открытый precompose', () => {
  it('Сцена: те же строки, цвета, график и правка ключа', async () => {
    await read("m.select({ kind: 'shot', id: 's4' })");
    await read('m.setGraphDock(false)');
    await mode('Сцена');
    await page.getByRole('button', { name: 'Развернуть слой Плашка' }).click();
    expect(await row(GLOW).count()).toBe(1);
    expect(await css(row(`${L}/stack/glow`).getByRole('button', { name: 'Deep Glow', exact: true }), 'color')).toBe(rgb(fxColor('deepGlow')));
    expect(await aligned(GLOW, 'Ключ Deep Glow · Интенсивность')).toBeLessThan(2);
    await row(GLOW).click();
    await page.keyboard.press('g');
    expect(await gk().count()).toBe(3);
    const n = await seq(), key = kf('Ключ Deep Glow · Интенсивность').nth(1);
    await key.scrollIntoViewIfNeeded();
    await key.dblclick();
    expect(await pop().getByLabel('Новое время').inputValue()).toBe('00:02.00'); // в «Сцене» время — от начала шота
    expect(await pop().innerText()).toContain('Время — от начала шота · Привязан: доля 6');
    await shot('1600-6-scene-key-edit');
    await pop().getByLabel('Новое значение').fill('1.2');
    await page.keyboard.press('Enter');
    expect((await keysOf(GLOW))[1]).toMatchObject({ v: 1.2, time: { beat: 6 } });
    expect(await seq()).toBe(n + 1);
    await undo();
    // раскрытие слоя переживает смену выделения
    await read('m.clearSelection()');
    expect(await row(GLOW).count()).toBe(1);
  });

  it('precompose: ключи внутри композиции, правка XYZ, свой набор кривых у вкладки', async () => {
    await mode('Монтаж');
    await read('m.setGraphDock(false)');
    await read('m.switchComposition("cc")');
    const P = 'compositions/cc/layers/in1/params/position';
    await page.getByRole('button', { name: 'Развернуть слой Внутри' }).click();
    await row(P).click();
    await page.keyboard.press('g');
    expect(await gk().count()).toBe(6);
    const n = await seq(), before = (await keysOf(P))[1]!;
    await kf('Ключ Позиция').nth(1).dblclick();
    await pop().getByLabel('Значение Z').fill('2');
    await shot('1600-7-precompose-key-edit');
    await page.keyboard.press('Enter');
    expect((await keysOf(P))[1]).toMatchObject({ v: [1, 1, 2], time: before.time });
    expect(await seq()).toBe(n + 1);
    await undo();
    expect((await keysOf(P))[1]).toEqual(before);
    await page.getByRole('tab', { name: 'Главная' }).click();
    expect(await read('m.graphPath')).not.toBe(P);
    await read('m.switchComposition("cc")');
    expect(await read('m.graphPath')).toBe(P);
    expect(await row(P).count()).toBe(1);
    await page.getByRole('tab', { name: 'Главная' }).click();
  });
});

describe('Ширины 1024 и 1600: компактно, без горизонтального хаоса и прыжков', () => {
  for (const [w, h] of [[1024, 768], [1600, 960]] as const) it(`${w} px`, async () => {
    await size(w, h);
    await mode('Монтаж');
    await read('(m.setGraphDock(false), m.selectedKeys = [], m.seek(3), m.changed())');
    await row(GLOW).scrollIntoViewIfNeeded();
    for (const r of await page.locator('.names [data-row]').all()) expect((await box(r)).height).toBe(22);
    expect(await overflow()).toEqual([]);
    expect(await aligned(GLOW, `Ключ ${CLIP} · Deep Glow · Интенсивность`)).toBeLessThan(2);
    await shot(`${w}-montage-closed`);
    await row(GLOW).click();
    await page.keyboard.press('g');
    expect((await box(dock())).height).toBeGreaterThanOrEqual(110);
    expect(await overflow()).toEqual([]);
    await row(GLOW).scrollIntoViewIfNeeded();
    // ключ заранее на виду (иначе Playwright перед кликом сам прокрутит к нему); щелчки — настоящей мышью, без автопрокрутки
    await glowKeys().nth(1).scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    const before = await tops(), k = await box(glowKeys().nth(1));
    await page.mouse.click(k.x + k.width / 2, k.y + k.height / 2); // выделение, поля ключа, эффект — строки стоят на месте
    await expect.poll(() => read('m.selectedKeys.length')).toBe(1);
    await page.waitForTimeout(300);
    expect(await tops()).toEqual(before);
    expect(await overflow()).toEqual([]);
    const fx = row(`${L}/stack/glow`).getByRole('button', { name: 'Deep Glow', exact: true });
    await fx.scrollIntoViewIfNeeded(); await page.waitForTimeout(300);
    const before2 = await tops(), f = await box(fx);
    await page.mouse.click(f.x + f.width / 2, f.y + f.height / 2);
    await expect.poll(() => page.locator('.fxcard.chosen').count()).toBe(1); // щелчок попал: карточка эффекта раскрыта в инспекторе
    await page.waitForTimeout(300);
    expect(await tops()).toEqual(before2);
    await shot(`${w}-montage-open`);
    const k2 = await box(glowKeys().nth(1));
    await page.mouse.dblclick(k2.x + k2.width / 2, k2.y + k2.height / 2);
    await expect.poll(() => pop().count()).toBe(1);
    await page.waitForTimeout(300);
    const p = await box(pop());
    expect(p.x).toBeGreaterThanOrEqual(0); expect(p.x + p.width).toBeLessThanOrEqual(w);
    expect(p.y).toBeGreaterThanOrEqual(0); expect(p.y + p.height).toBeLessThanOrEqual(h);
    expect(await tops()).toEqual(before2);
    await shot(`${w}-montage-key-edit`);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(80);
    // самый низ списка: имена и ромбы не расходятся
    await page.locator('.timeline .scroller').first().evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await page.waitForTimeout(80);
    await expect.poll(() => aligned(`${L}/stack/zp/params/strength`, `Ключ ${CLIP} · Zoom Punch · Сила`)).toBeLessThan(2);
    await mode('Сцена');
    expect(await overflow()).toEqual([]);
    // график раскрыт и в низкой панели: над ним видны хотя бы две строки ключей, при сворачивании высота панели прежняя
    await page.keyboard.press('g');
    await page.waitForTimeout(400);
    const low = (await box(page.locator('.tl-stack'))).height;
    await page.keyboard.press('g');
    await expect.poll(async () => (await box(page.locator('.tl-stack .timeline .scroller').first())).height).toBeGreaterThanOrEqual(24 + 2 * 22);
    await page.keyboard.press('g');
    await expect.poll(async () => Math.abs((await box(page.locator('.tl-stack'))).height - low)).toBeLessThan(1);
    await page.keyboard.press('g');
    await row(GLOW).scrollIntoViewIfNeeded();
    await shot(`${w}-scene-open`);
    await page.keyboard.press('g');
    expect(await overflow()).toEqual([]);
    await shot(`${w}-scene-closed`);
  });
});
