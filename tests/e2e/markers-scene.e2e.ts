/**
 * Метки на линейке (выбор, диапазон, удаление, M, инструмент, имя и время) и локальная линейка «Сцены».
 * Только мышь и клавиатура. Кадры — test-results/markers-scene/ в 1600×900 и 1024×720.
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

const shots = path.join(out, 'markers-scene');
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
const OP = 'shots/sb/layers/obj/params/opacity';
let app: ElectronApplication, page: Page, dir: string;
const read = <T,>(expression: string) => page.evaluate(`(m => ${expression})(window.__innerlight)`) as Promise<T>;
const snap = (name: string) => page.screenshot({ path: path.join(shots, `${name}.png`) });
const box = async (l: ReturnType<Page['locator']>) => (await l.boundingBox())!;
const size = async (w: number, h: number) => {
  await app.evaluate(({ BrowserWindow }, [cw, ch]) => { const x = BrowserWindow.getAllWindows()[0]!; x.setMinimumSize(300, 300); x.setContentSize(cw!, ch!); }, [w, h]);
  await page.waitForFunction((x) => innerWidth === x, w);
  await page.waitForTimeout(250);
};
const flag = (id: string) => page.locator(`.timeline .marker[data-marker="${id}"]`);
const selected = () => read<string[]>('m.selectedMarkerIds.slice().sort()');
const ids = () => read<string[]>('m.doc.markers.map((x) => x.id).sort()');
const clips = () => read<string>('JSON.stringify([m.doc.shots.map((s) => [s.start, s.end]), m.doc.audio])');
const seq = () => read<number>('m.store.seq');
const undo = () => page.getByRole('button', { name: 'Отменить', exact: true }).click();
/** Точка линейки «Монтажа» на времени t; y — над метками, чтобы не попасть во флажок. */
const rulerAt = async (t: number) => {
  const sc = await box(page.locator('.timeline .scroller').first());
  const { zoom, left } = await read<{ zoom: number; left: number }>("({ zoom: m.zoom, left: document.querySelector('.timeline .scroller').scrollLeft })");
  return { x: sc.x + t * zoom - left, y: sc.y + 8 };
};
const dragRuler = async (from: number, to: number, keys: string[]) => {
  const a = await rulerAt(from), b = await rulerAt(to);
  for (const k of keys) await page.keyboard.down(k);
  await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 6 }); await page.mouse.up();
  for (const k of keys) await page.keyboard.up(k);
};
const mode = (name: 'Монтаж' | 'Сцена') => page.locator('header.top').getByRole('tab', { name }).click();

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'innerlight-ms-'));
  const st = new Store(createProject({ duration: 12, fps: 30, w: 320, h: 180 }));
  const r = st.dispatch({ author: 'user', commands: [
    ...[['a', 1.4], ['b', 2.6], ['c', 5.2]].map(([id, s], i) => ({ type: 'add_marker', marker: { id, name: `Метка ${i + 1}`, time: { s }, color: '#FF9F43' } })),
    ...[0, 1, 2, 3].map((i) => ({ type: 'add_marker', marker: { id: `k${i}`, name: `Бочка ${i + 1}`, time: { s: 3.2 + i * 1.5 }, color: '#4C8DFF', kind: 'auto' } })),
    { type: 'add_shot', id: 'sa', name: 'Интро', start: { s: 0 }, end: { s: 3 }, camera: false },
    { type: 'add_shot', id: 'sb', name: 'Припев', start: { s: 3 }, end: { s: 8 }, camera: false },
    { type: 'add_layer', shot: 'sb', layer: { id: 'obj', type: 'shape', name: 'Плашка' } },
    { type: 'add_layer', shot: 'sb', layer: { id: 'bg', type: 'solid', name: 'Фон' } },
    { type: 'set_keys', target: OP, keys: [{ id: 'o1', time: { s: 3.5 }, v: 0.2, ease: 'ease' }, { id: 'o2', time: { s: 6 }, v: 1, ease: 'ease' }] },
    { type: 'add_stack', target: 'shots/sb/layers/obj', item: { id: 'glow', type: 'deepGlow' } },
    { type: 'set_keys', target: 'shots/sb/layers/obj/stack/glow/params/intensity', keys: [{ id: 'g1', time: { s: 4 }, v: 0.4, ease: 'bezier' }, { id: 'g2', time: { s: 7 }, v: 1.6, ease: 'bezier' }] },
  ] as never });
  expect(r.ok, r.ok ? '' : r.error.message).toBe(true);
  await saveProject(dir, st.doc, 0);
  await mkdir(shots, { recursive: true });
  ({ app, page } = await launch(dir));
  await size(1600, 900);
  await read('(m.zoom = 110, m.seek(0.5), m.changed())');
}, 120000);
afterAll(async () => { await app?.close(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

describe('Метки', () => {
  it('ручные и авто различаются; клик, Ctrl/Cmd и Shift-диапазон по времени', async () => {
    expect(await page.locator('.timeline .marker.manual').count()).toBe(3);
    expect(await page.locator('.timeline .marker.auto').count()).toBe(4);
    await page.getByText('Интро', { exact: false }).first().click(); // клип выделен — клик по метке его снимает
    await flag('a').click();
    expect(await selected()).toEqual(['a']);
    await flag('c').click({ modifiers: [MOD] });
    expect(await selected()).toEqual(['a', 'c']);
    await flag('c').click({ modifiers: [MOD] });
    expect(await selected()).toEqual(['a']);
    await flag('k0').click({ modifiers: ['Shift'] }); // от 1,4 до 3,2 с: a, b и авто k0
    expect(await selected()).toEqual(['a', 'b', 'k0']);
    await snap('1600-montage-range');
  });

  it('протащить с Shift по линейке — выбрать диапазон, с Ctrl/Cmd — добавить; плейхед и клипы не трогаются', async () => {
    const t0 = await read<number>('m.time');
    await dragRuler(2, 4.9, ['Shift']);
    expect(await selected()).toEqual(['b', 'k0', 'k1']);
    await dragRuler(5, 6.4, [MOD]);
    expect(await selected()).toEqual(['b', 'c', 'k0', 'k1', 'k2']);
    expect(await read<number>('m.time')).toBe(t0);
    expect(await read<string[]>('m.selectedObjects.map((o) => o.kind)')).toEqual(Array(5).fill('marker'));
  });

  it('Delete убирает выбранные метки одним Undo, клипы не двигаются', async () => {
    const before = await clips(), n = await seq();
    await page.keyboard.press('Delete');
    expect(await ids()).toEqual(['a', 'k3']);
    expect(await clips()).toBe(before);
    expect(await seq()).toBe(n + 1);
    await undo();
    expect(await ids()).toEqual(['a', 'b', 'c', 'k0', 'k1', 'k2', 'k3']);
  });

  it('из меню: только авто из выбранных, потом все авто; ручные остаются', async () => {
    await read("m.selectMarkers(['a', 'b', 'k1', 'k2'])");
    await flag('a').click({ button: 'right' });
    await page.getByRole('menuitem', { name: /Удалить только авто из выбранных/ }).click();
    expect(await ids()).toEqual(['a', 'b', 'c', 'k0', 'k3']);
    await flag('a').click({ button: 'right' });
    await page.getByRole('menuitem', { name: /Удалить все авто-метки/ }).click();
    expect(await ids()).toEqual(['a', 'b', 'c']);
    await undo(); await undo();
    expect(await ids()).toHaveLength(7);
  });

  it('M ставит метку ровно в плейхед; инструмент — один клик по линейке, протаскивание не плодит метки', async () => {
    await read('(m.clearSelection(), m.seek(2.033))');
    await page.keyboard.press('m');
    const last = () => read<{ name: string; t: number }>('(() => { const k = m.doc.markers.at(-1); return { name: k.name, t: k.time.s }; })()');
    expect(await last()).toEqual({ name: 'Метка 4', t: await read<number>('Math.round(m.time * 10000) / 10000') });
    expect((await last()).t).toBeCloseTo(2.033, 3);
    await undo();
    await page.getByRole('button', { name: 'Метка', exact: true }).click();
    const n = (await ids()).length;
    await dragRuler(9, 10.5, []);
    expect((await ids()).length).toBe(n + 1);
    await page.getByRole('button', { name: 'Выбор', exact: true }).click();
    await undo();
  });

  it('двойной клик: имя и точное время одной записью; Esc отменяет; дрожание не двигает, перетаскивание двигает', async () => {
    const at = () => read<{ name: string; t: number }>("(() => { const k = m.doc.markers.find((x) => x.id === 'c'); return { name: k.name, t: k.time.s }; })()");
    const n = await seq();
    await flag('c').dblclick();
    const pop = page.getByRole('dialog', { name: /Правка метки/ });
    await pop.getByLabel('Имя метки').fill('Дроп');
    await pop.getByLabel('Точное время метки').fill('00:05.50');
    await snap('1600-marker-edit');
    await page.keyboard.press('Enter');
    expect(await at()).toEqual({ name: 'Дроп', t: 5.5 });
    expect(await seq()).toBe(n + 1);
    await undo();
    expect(await at()).toEqual({ name: 'Метка 3', t: 5.2 });
    await flag('c').dblclick();
    await page.getByLabel('Имя метки').fill('не то');
    await page.keyboard.press('Escape');
    expect(await at()).toEqual({ name: 'Метка 3', t: 5.2 });
    const b = await box(flag('c')), y = b.y + b.height / 2;
    await page.mouse.move(b.x + 6, y); await page.mouse.down(); await page.mouse.move(b.x + 7, y); await page.mouse.up();
    expect((await at()).t).toBe(5.2);
    await page.keyboard.down('Shift'); // без снапа — ровно на столько, на сколько протащили
    await page.mouse.move(b.x + 6, y); await page.mouse.down(); await page.mouse.move(b.x + 6 + 110, y, { steps: 5 }); await page.mouse.up();
    await page.keyboard.up('Shift');
    expect((await at()).t).toBeCloseTo(6.2, 1);
    await undo();
  });
});

describe('«Сцена»: линейка шота', () => {
  const origin = () => read<number>("Number(document.querySelector('.timeline.scene .content').dataset.origin)");
  const ruler = () => page.locator('.timeline.scene [aria-label="Линейка времени"]');
  const badge = () => page.locator('.timeline.scene .playhead-time');
  const xOf = async (t: number) => {
    const sc = await box(page.locator('.timeline.scene .scroller'));
    const left = await read<number>("document.querySelector('.timeline.scene .scroller').scrollLeft"), zoom = await read<number>('m.zoom');
    return sc.x + (t - await origin()) * zoom - left;
  };

  it('ось от начала шота: подписи и плейхед локальные, клик по линейке не выходит за шот', async () => {
    await read("(m.select({ kind: 'layer', shot: 'sb', id: 'obj' }), m.seek(4), m.changed())");
    await mode('Сцена');
    await page.getByRole('button', { name: 'Показать весь клип' }).click();
    await page.waitForTimeout(400);
    expect(await badge().textContent()).toContain('00:01.00');
    const sc = await box(page.locator('.timeline.scene .scroller'));
    const zoom = await read<number>('m.zoom');
    // шот 5 с занимает почти всю ширину: начало у левого края, конец у правого
    expect(await xOf(3) - sc.x).toBeLessThan(20);
    expect(5 * zoom).toBeGreaterThan(sc.width * 0.85);
    const y = sc.y + 8;
    await page.mouse.click(await xOf(5), y);
    expect(await read<number>('m.time')).toBeCloseTo(5, 1);
    expect(await badge().textContent()).toContain('00:02.0');
    await page.mouse.click(sc.x + 2, y);
    expect(await read<number>('m.time')).toBeCloseTo(3, 2);
    await page.mouse.click(sc.x + sc.width - 3, y);
    expect(await read<number>('m.time')).toBeCloseTo(8 - 1 / 30, 2);
    await page.keyboard.press('Home');
    expect(await read<number>('m.time')).toBeCloseTo(3, 6);
  });

  it('тайм-код проекта — по кнопке; ось та же', async () => {
    await read('m.seek(4)');
    const before = await origin();
    await page.getByRole('button', { name: 'Тайм-код проекта на линейке' }).click();
    expect(await badge().textContent()).toContain('00:04.00');
    expect(await origin()).toBe(before);
    await page.getByRole('button', { name: 'Тайм-код проекта на линейке' }).click();
    expect(await badge().textContent()).toContain('00:01.00');
  });

  it('метки шота видны на линейке, выбираются и удаляются; M ставит в плейхед шота', async () => {
    const mk = page.locator('.timeline.scene .marker');
    expect((await mk.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.marker))).sort()).toEqual(['c', 'k0', 'k1', 'k2', 'k3']);
    await flag('c').click();
    await flag('k1').click({ modifiers: [MOD] });
    expect(await selected()).toEqual(['c', 'k1']);
    await page.keyboard.press('Delete');
    expect(await ids()).toEqual(['a', 'b', 'k0', 'k2', 'k3']);
    await undo();
    await read('(m.seek(4.5), m.clearSelection())');
    await read("m.select({ kind: 'layer', shot: 'sb', id: 'obj' })");
    await page.keyboard.press('m');
    expect(await read<number>('m.doc.markers.at(-1).time.s')).toBe(4.5);
    await undo();
  });

  it('ромбы, ключ и график G на той же локальной оси; время ключа — от начала шота', async () => {
    await read('m.seek(4)');
    await page.getByRole('button', { name: 'Развернуть слой Плашка' }).click();
    const kf = page.locator('.timeline.scene .kf[aria-label="Ключ Прозрачность"]');
    await kf.first().waitFor();
    const k = await box(kf.first());
    expect(Math.abs(k.x + k.width / 2 - await xOf(3.5))).toBeLessThan(2);
    await kf.first().click();
    expect(await page.getByRole('textbox', { name: 'Время ключа' }).inputValue()).toBe('00:00.50');
    await page.locator(`.names [data-row="${OP}"]`).click();
    await page.keyboard.press('g');
    const gk = page.locator('.graph-dock .gk').first();
    await gk.waitFor();
    await page.waitForTimeout(500);
    const g = await box(gk), k2 = await box(kf.first());
    expect(Math.abs(g.x + g.width / 2 - (k2.x + k2.width / 2))).toBeLessThan(2);
    await snap('1600-scene-graph');
    await page.keyboard.press('g');
    await snap('1600-scene-local');
  });

  it('1024×720: ничего не вылезает вбок, линейка шота и метки на месте', async () => {
    await size(1024, 720);
    await page.getByRole('button', { name: 'Показать весь клип' }).click();
    await page.waitForTimeout(400);
    expect(await page.evaluate('document.documentElement.scrollWidth > document.documentElement.clientWidth')).toBe(false);
    // линейка — на всю видимую ширину (без вертикальной полосы прокрутки)
    expect((await box(ruler())).width).toBeGreaterThanOrEqual(await page.locator('.timeline.scene .scroller').evaluate((el) => el.clientWidth) - 2);
    await snap('1024-scene-local');
    await page.keyboard.press('g');
    await page.waitForTimeout(500);
    await snap('1024-scene-graph');
    await page.keyboard.press('g');
    await mode('Монтаж');
    await read("m.selectMarkers(['a', 'b', 'k0'])");
    await page.waitForTimeout(300);
    await snap('1024-montage-markers');
    await size(1600, 900);
    await snap('1600-montage-markers');
  });
});
