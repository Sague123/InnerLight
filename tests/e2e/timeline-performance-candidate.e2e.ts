/**
 * Стык трёх линий кандидата: дерево ключей над 2D-текстом (свой шрифт, аниматоры) и старым 3D-текстом с Reveal — «Монтаж», «Сцена»,
 * вложенный прекомп, 1024 и 1600 px — и восстановление после потери WebGL-контекста, когда в кадре такой текст.
 * Кадры — test-results/timeline-performance/.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Locator, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fxColor } from '../../src/app/renderer/fx-colors.js';
import { createProject } from '../../src/core/defaults.js';
import { getSpec } from '../../src/core/registry.js';
import { Store } from '../../src/core/store.js';
import { importFont } from '../../src/node/fonts.js';
import { saveProject } from '../../src/node/project-file.js';
import { fontFile } from '../text/kit.js';
import { launch, out, webglOk } from './launch.js';

const dest = path.join(out, 'timeline-performance'), RANGE = getSpec('animator', 'textRange')!.label;
const T2 = 'shots/a/layers/t2', T3 = 'shots/a/layers/t3', C2 = 'compositions/cc/layers/in';
const END = `${T2}/stack/r/params/end`, GLOW = `${T2}/stack/g/params/intensity`, REVEAL = `${T3}/stack/v/params/duration`, INNER = `${C2}/stack/ri/params/end`;
let app: ElectronApplication, page: Page, dir: string, gl = true;
const M = <T,>(body: string) => page.evaluate(`(async (m) => { ${body} })(window.__innerlight)`) as Promise<T>;
const row = (p: string) => page.locator(`.names [data-row="${p}"]`);
const kf = (label: string) => page.locator(`.kf[aria-label="${label}"]`);
const pop = () => page.getByTestId('key-popover');
const shot = (name: string) => page.screenshot({ path: path.join(dest, `${name}.png`) });
const css = (l: Locator, prop: string) => l.evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), prop);
const rgb = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
const seq = () => M<number>('return m.store.seq;');
/** Ключи параметра элемента стека. */
const keysOf = (p: string) => M<{ id: string; v: unknown; time: unknown }[]>(`const [kind, id, , l, , s, , n] = '${p}'.split('/'); return m.doc[kind].find((x) => x.id === id).layers.find((x) => x.id === l).stack.find((x) => x.id === s).params[n].keys;`);
const mode = (name: 'Монтаж' | 'Сцена') => page.locator('header.top').getByRole('tab', { name }).click();
const undo = () => page.getByRole('button', { name: 'Отменить', exact: true }).click();
const size = async (w: number, h: number) => {
  await app.evaluate(({ BrowserWindow }, [cw, ch]) => { const x = BrowserWindow.getAllWindows()[0]!; x.setMinimumSize(300, 300); x.setContentSize(cw!, ch!); }, [w, h]);
  await page.waitForFunction((x) => innerWidth === x, w);
  await page.waitForTimeout(200);
};
/** Что вылезло вбок: окно, колонка имён, строка. */
const overflow = () => page.evaluate(`(() => { const bad = [], d = document.documentElement; if (d.scrollWidth > d.clientWidth) bad.push('окно');
  for (const el of document.querySelectorAll('.tl-stack .names, .tl-stack .names > *, .tl-stack .toolbar, .graph-side')) if (el.getClientRects().length && el.scrollWidth > el.clientWidth + 1) bad.push(el.className + ' ' + (el.dataset.row ?? ''));
  return bad; })()`) as Promise<string[]>;
/** Двойной клик по ключу → значение → Enter: одна запись истории, привязка прежняя; потом один Undo. Esc ничего не меняет. */
async function editKey(label: string, p: string, i: number, text: string, want: number) {
  const before = await keysOf(p), n = await seq(), key = kf(label).nth(i);
  await key.scrollIntoViewIfNeeded();
  await key.dblclick();
  await pop().getByLabel('Новое значение').fill('0.01');
  await page.keyboard.press('Escape');
  expect(await pop().count()).toBe(0);
  expect(await seq()).toBe(n);
  await key.dblclick();
  await pop().getByLabel('Новое значение').fill(text);
  await page.keyboard.press('Enter');
  expect(await pop().count()).toBe(0);
  const now = (await keysOf(p))[i]!;
  expect(now.v as number).toBeCloseTo(want, 6);
  expect(now.time).toEqual(before[i]!.time);
  expect(await seq()).toBe(n + 1);
  await undo();
  expect(await keysOf(p)).toEqual(before);
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight стык '));
  const [font] = await importFont(dir, fontFile('Oswald-wght.ttf'));
  const st = new Store(createProject({ duration: 8, bpm: 120, fps: 12, w: 640, h: 360 }));
  const keys = (target: string, a: number, b: number) => ({ type: 'set_keys', target, keys: [{ id: 'k1', time: { s: 0.5 }, v: a, ease: 'linear' }, { id: 'k2', time: { marker: 'drop', offset: 0 }, v: b, ease: 'linear' }] });
  const run = (commands: unknown[]) => { const r = st.dispatch({ author: 'user', commands: commands as never }); if (!r.ok) throw new Error(r.error.message); };
  run([
    { type: 'add_font', font: font! },
    { type: 'add_marker', marker: { id: 'drop', name: 'Дроп', time: { s: 2 } } },
    { type: 'add_shot', id: 'a', name: 'Клип', start: { s: 0 }, end: { s: 4 } },
    { type: 'add_layer', shot: 'a', layer: { id: 't2', type: 'text2d', name: 'Титр', params: { text: 'ОДИН ДВА', font: font!.id, size: 90, fillColor: '#FF2060' } } },
    { type: 'add_layer', shot: 'a', layer: { id: 't3', type: 'text3d', name: 'Объём', params: { text: 'ТРИ', position: [0, -1.2, 0] } } },
    { type: 'add_stack', target: T2, item: { id: 'r', type: 'textRange', params: { clock: 'track' } } },
    { type: 'add_stack', target: T2, item: { id: 'g', type: 'deepGlow' } },
    { type: 'add_stack', target: T3, item: { id: 'v', type: 'reveal' } },
    keys(END, 1, 0.25), keys(GLOW, 0.2, 1.5), keys(REVEAL, 0.3, 0.6),
    { type: 'set_param', target: 'shots/a/params/speed', value: 400 },
    { type: 'add_shot', id: 'c', name: 'Прекомп', start: { s: 4 }, end: { s: 8 } },
    { type: 'add_layer', shot: 'c', layer: { id: 'in', type: 'text2d', name: 'Внутри', params: { text: 'ВНУТРИ', font: font!.id, size: 80 } } },
    { type: 'add_stack', target: 'shots/c/layers/in', item: { id: 'ri', type: 'textRange' } },
    { type: 'set_keys', target: 'shots/c/layers/in/stack/ri/params/end', keys: [{ id: 'k1', time: { s: 4.5 }, v: 1, ease: 'linear' }, { id: 'k2', time: { s: 6 }, v: 0.5, ease: 'linear' }] },
    { type: 'extract_composition', shot: 'c', id: 'cc', kind: '2d' },
  ]);
  await saveProject(dir, st.doc, 0);
  await fs.mkdir(dest, { recursive: true });
  ({ app, page } = await launch(dir));
  gl = await webglOk(page);
  await page.waitForFunction(() => !!(window as never as { __innerlight?: { doc?: unknown } }).__innerlight?.doc);
  await size(1600, 960);
  await M('m.zoom = 110; m.seek(1.5); m.changed();');
}, 120000);
afterAll(async () => { await app?.close(); await fs.rm(dir, { recursive: true, force: true }).catch(() => {}); });

describe('дерево ключей над 2D- и 3D-текстом', () => {
  it('Монтаж: у каждого слоя свои «Аниматоры» и «Эффекты»; цвет имени и ромбов общий; правка ключа одним Undo', async () => {
    await page.getByRole('button', { name: 'Развернуть кривые Клип' }).click();
    const ids = await page.locator('.names [data-row]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.row));
    expect(ids).toEqual([T2, `${T2}#stack`, `${T2}/stack/r`, END, `${T2}#effects`, `${T2}/stack/g`, GLOW, T3, `${T3}#stack`, `${T3}/stack/v`, REVEAL]);
    expect(await row(`${T2}#stack`).innerText()).toContain('Аниматоры');
    expect(await row(`${T3}/stack/v`).innerText()).toContain('Появление');
    for (const [id, name, param, type] of [[`${T2}/stack/r`, RANGE, 'Конец', 'textRange'], [`${T2}/stack/g`, 'Deep Glow', 'Интенсивность', 'deepGlow'], [`${T3}/stack/v`, 'Появление', 'Длительность', 'reveal']] as const) {
      expect(await css(row(id).getByRole('button', { name, exact: true }), 'color'), name).toBe(rgb(fxColor(type)));
      expect(await css(kf(`Ключ Клип · ${name} · ${param}`).nth(1), 'border-top-color'), name).toBe(rgb(fxColor(type)));
    }
    await editKey(`Ключ Клип · ${RANGE} · Конец`, END, 1, '40', 0.4); // в поле проценты
    await editKey('Ключ Клип · Появление · Длительность', REVEAL, 1, '0.9', 0.9);
    // правка видна сразу в строке, инспекторе и графике
    await row(END).click();
    await page.keyboard.press('g');
    expect(await page.locator('.graph-dock .gk').count()).toBe(2);
    await kf(`Ключ Клип · ${RANGE} · Конец`).nth(1).dblclick(); // переносит плейхед на ключ
    await pop().getByLabel('Новое значение').fill('60');
    await page.keyboard.press('Enter');
    expect(await row(END).locator('input').inputValue()).toBe('60');
    expect(await page.locator('.graph-dock .gk').nth(1).getAttribute('title')).toContain('60');
    await M(`m.select({ kind: 'layer', shot: 'a', id: 't2' });`);
    const inspector = page.locator(`[data-panel=inspector] [data-path="${END}"] input`).first();
    if (await inspector.count()) expect(Number(await inspector.inputValue())).toBe(60);
    await undo();
    expect(await row(END).locator('input').inputValue()).toBe('25');
    await page.keyboard.press('g');
  });

  it('«Все» показывает параметры аниматора, не трогая документ; чужих аниматоров у слоя нет', async () => {
    const n = await seq();
    await page.getByRole('button', { name: 'Строки таймлайна: все' }).click();
    expect(await row(`${T2}/stack/r/params/amount`).count()).toBe(1);
    expect(await row(`${T3}/stack/v/params/fromScale`).count()).toBe(1);
    expect(await overflow()).toEqual([]);
    await page.getByRole('button', { name: 'Строки таймлайна: ключи' }).click();
    expect(await row(`${T2}/stack/r/params/amount`).count()).toBe(0);
    expect(await seq()).toBe(n);
  });

  it('Сцена и вложенный прекомп: те же строки и правка', async () => {
    await M(`m.select({ kind: 'shot', id: 'a' });`);
    await mode('Сцена');
    for (const name of ['Титр', 'Объём']) await page.getByRole('button', { name: `Развернуть слой ${name}` }).click();
    for (const p of [END, GLOW, REVEAL]) expect(await row(p).count(), p).toBe(1);
    await editKey(`Ключ ${RANGE} · Конец`, END, 1, '40', 0.4);
    await shot('1600-scene');
    await mode('Монтаж');
    await M(`m.switchComposition('cc');`);
    await page.getByRole('button', { name: 'Развернуть слой Внутри' }).click();
    expect(await row(`${C2}#stack`).count()).toBe(1);
    await editKey(`Ключ ${RANGE} · Конец`, INNER, 1, '80', 0.8);
    await shot('1600-precomp');
    await page.getByRole('tab', { name: 'Главная' }).click();
  });

  for (const [w, h] of [[1024, 768], [1600, 960]] as const) it(`${w} px: ничего не вылезает, выделение ключа не двигает строки`, async () => {
    await size(w, h);
    await M('m.seek(1.5); m.selectedKeys = []; m.changed();');
    await row(END).click();
    await page.keyboard.press('g');
    const key = kf(`Ключ Клип · ${RANGE} · Конец`).nth(1), tops = () => page.locator('.names [data-row]').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
    await key.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    const before = await tops(), b = (await key.boundingBox())!;
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    await expect.poll(() => M<number>('return m.selectedKeys.length;')).toBe(1);
    await page.waitForTimeout(300);
    expect(await tops()).toEqual(before);
    expect(await overflow()).toEqual([]);
    await shot(`${w}-montage-graph`);
    await page.keyboard.press('g');
    await shot(`${w}-montage`);
  });
});

/** Уменьшенный кадр вьюпорта в момент 1,5 с. */
const frame = () => page.evaluate(async () => {
  const m = (window as any).__innerlight;
  m.seek(1.5, { free: true });
  for (let i = 0; i < 10; i++) { await new Promise((r) => setTimeout(r, 50)); m.renderNow(); }
  const c = document.createElement('canvas');
  c.width = 160; c.height = 90;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(document.querySelector('[data-testid=viewport]') as HTMLCanvasElement, 0, 0, 160, 90);
  return [...g.getImageData(0, 0, 160, 90).data];
});
const prerender = () => M<number>(`m.cache.clear(); m.startPrerender(); const t0 = performance.now();
  while (m.prerender && performance.now() - t0 < 60000) await new Promise((r) => setTimeout(r, 50));
  await new Promise((r) => setTimeout(r, 400)); return m.cache.size;`);
const diff = (a: number[], b: number[]) => a.reduce((s, v, i) => s + Math.abs(v - b[i]!), 0) / a.length;

it('потеря WebGL-контекста с 2D-текстом: кэш пуст, текст своим шрифтом возвращается, дерево и ключ на месте', async () => {
  if (!gl) return;
  await M(`m.setPreviewQuality('half'); m.select({ kind: 'shot', id: 'a' });`);
  const before = await frame(), red = (px: number[]) => { let n = 0; for (let i = 0; i < px.length; i += 4) if (px[i]! > 120 && px[i + 1]! < 90) n++; return n; };
  expect(red(before)).toBeGreaterThan(30); // титр в кадре
  const full = await prerender(), clean = await frame();
  expect(full).toBeGreaterThan(40);
  const rows = await page.locator('.names [data-row]').count(), n = await seq();
  await page.evaluate(() => { const w = window as any; w.__ext = (document.querySelector('[data-testid=viewport]') as HTMLCanvasElement).getContext('webgl2')!.getExtension('WEBGL_lose_context'); w.__ext.loseContext(); });
  await expect.poll(() => page.locator('[data-testid=gpu-lost]').count(), { timeout: 30000 }).toBe(1);
  expect(await M<number>('return m.cache.size;')).toBe(0);
  // пока видеокарты нет, таймлайн живой: ключ правится
  await editKey(`Ключ Клип · ${RANGE} · Конец`, END, 1, '40', 0.4);
  await page.evaluate(() => (window as any).__ext.restoreContext());
  await expect.poll(() => page.locator('[data-testid=gpu-lost]').count(), { timeout: 30000 }).toBe(0);
  const after = await frame();
  expect(diff(before, after)).toBeLessThan(0.5);
  expect(red(after)).toBe(red(before));
  expect(await prerender()).toBe(full);
  expect(diff(clean, await frame())).toBeLessThan(0.5);
  expect(await page.locator('.names [data-row]').count()).toBe(rows);
  expect(await seq()).toBe(n + 2); // правка и её отмена
}, 180000);
