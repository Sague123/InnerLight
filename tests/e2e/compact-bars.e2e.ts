/**
 * Плотные панели: плеер (время в секундах, номер кадра, компактная группа по центру) и шапка таймлайна
 * (вкладки слева с прокруткой, операции с ключами и масштаб справа). Проверяем геометрию в обычном и узком окне:
 * ничего не перекрывается и не выходит за край, — разрез клипа лезвием и смену кадров после изменения скорости.
 */
import { mkdir, mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Locator, Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { formatTime } from '../../src/app/renderer/timeline-math.js';
import { createProject } from '../../src/core/defaults.js';
import { Store } from '../../src/core/store.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, out, webglOk } from './launch.js';

let app: ElectronApplication, page: Page;
const read = <T,>(expression: string) => page.evaluate(`(m => ${expression})(window.__innerlight)`) as Promise<T>;
const frame = (t: number) => page.evaluate(`window.__frame(${t}, 480)`) as Promise<string>;
const resize = async (w: number, h: number) => {
  await app.evaluate(({ BrowserWindow }, [ww, hh]) => { const win = BrowserWindow.getAllWindows()[0]!; win.setMinimumSize(300, 300); win.setContentSize(ww!, hh!); }, [w, h]);
  await page.waitForTimeout(400);
};
type Box = { x: number; y: number; width: number; height: number };
const box = async (l: Locator) => (await l.boundingBox()) as Box;
const right = (b: Box) => b.x + b.width, bottom = (b: Box) => b.y + b.height;
const apart = (a: Box, b: Box) => right(a) <= b.x + 0.5 || right(b) <= a.x + 0.5 || bottom(a) <= b.y + 0.5 || bottom(b) <= a.y + 0.5;
const inside = (a: Box, outer: Box) => a.x >= outer.x - 0.5 && right(a) <= right(outer) + 0.5 && a.y >= outer.y - 0.5 && bottom(a) <= bottom(outer) + 0.5;

/** Все видимые элементы шапки: в границах строки и не лежат друг на друге. */
async function expectHeadFits() {
  const head = await box(page.locator('.timeline-head'));
  const tabs = await box(page.locator('.composition-tabs'));
  const tools = page.locator('.timeline-head-tools');
  const toolsBox = await box(tools);
  expect(inside(tabs, head)).toBe(true);
  expect(inside(toolsBox, head)).toBe(true);
  expect(apart(tabs, toolsBox)).toBe(true);
  const kids = await tools.locator('> *').all();
  expect(kids.length).toBeGreaterThanOrEqual(2);
  const boxes: Box[] = [];
  for (const k of kids) { const b = await box(k); expect(inside(b, head), 'элемент шапки за краем').toBe(true); boxes.push(b); }
  boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => expect(apart(a, b), 'элементы шапки перекрываются').toBe(true)));
}

let gl = true;
beforeAll(async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'innerlight-compact-'));
  const st = new Store(createProject({ duration: 20 }));
  const shot = (id: string, name: string, s: number, e: number) => ({ type: 'add_shot', id, name, start: { s }, end: { s: e }, camera: true });
  const comps = ['p1', 'p2', 'p3', 'p4', 'p5'];
  const setup = st.dispatch({ author: 'user', commands: [
    shot('a', 'Вступление', 0, 4), shot('b', 'Куплет', 4, 8),
    { type: 'add_layer', shot: 'a', layer: { id: 'title', type: 'text3d', name: 'Титр', params: { text: 'A', size: 0.5 } } },
    { type: 'set_keys', target: 'shots/a/layers/title/params/scale', keys: [{ id: 'k1', time: { s: 0 }, v: 1, ease: 'linear' }, { id: 'k2', time: { s: 4 }, v: 4, ease: 'linear' }] },
    ...comps.flatMap((c, i) => [shot(`${c}s`, `Прекомп с длинным названием ${i + 1}`, 8 + i, 9 + i), { type: 'extract_composition', shot: `${c}s`, id: c, kind: '3d' }]),
  ] as never });
  expect(setup.ok, setup.ok ? '' : setup.error.message).toBe(true);
  await saveProject(dir, st.doc, 0);
  ({ app, page } = await launch(dir));
  gl = await webglOk(page);
}, 90000);
afterAll(async () => { await app?.close(); });

it('вьюпорт: плеер — оверлей по низу кадра при наведении, кадр не меняет размер; время у плейхеда; качество и пререндер компактно', async () => {
  await resize(1600, 900);
  await page.evaluate('window.__innerlight.seek(1.25)');
  const canvas = page.getByTestId('viewport'), overlay = page.locator('.frame-overlay');
  const away = async () => { await page.mouse.move(800, 760); await page.waitForTimeout(350); };
  const opacity = () => overlay.evaluate((el) => Number((el.ownerDocument.defaultView as unknown as { getComputedStyle(e: unknown): { opacity: string } }).getComputedStyle(el).opacity));
  // постоянной нижней полосы плеера нет
  expect(await page.locator('.transport-bar').count()).toBe(0);
  await away();
  const clean = await box(canvas);
  expect(await opacity()).toBe(0);
  const framePng = await frame(1);
  // наведение на кадр: три кнопки внизу самого изображения, размер кадра прежний
  const c = clean;
  await page.mouse.move(c.x + c.width / 2, c.y + c.height / 3);
  await page.waitForTimeout(350);
  expect(await opacity()).toBe(1);
  expect(await box(canvas)).toEqual(clean);
  const names = await overlay.locator('button').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
  expect(names).toEqual(['Кадр назад', 'Воспроизвести', 'Кадр вперёд']);
  const ob = await box(overlay);
  expect(ob.x).toBeGreaterThanOrEqual(clean.x - 1); expect(right(ob)).toBeLessThanOrEqual(right(clean) + 1);
  expect(bottom(ob)).toBeLessThanOrEqual(bottom(clean) + 1); expect(ob.y).toBeGreaterThan(clean.y + clean.height / 2);
  expect(Math.abs(ob.x + ob.width / 2 - (clean.x + clean.width / 2))).toBeLessThan(2);
  // пока курсор на кнопке — панель остаётся
  const play = await box(page.getByRole('button', { name: 'Воспроизвести' }));
  await page.mouse.move(play.x + play.width / 2, play.y + play.height / 2);
  await page.waitForTimeout(400);
  expect(await opacity()).toBe(1);
  await mkdir(path.join(out, 'compact-bars'), { recursive: true });
  await page.locator('[data-area="viewport"]').screenshot({ path: path.join(out, 'compact-bars', 'viewport-hover.png') });
  // оверлей не попадает в кадр (экспорт и снимки читают Frame, а не DOM)
  expect(await frame(1)).toBe(framePng);
  await away();
  expect(await opacity()).toBe(0);
  // фокус с клавиатуры держит панель
  await page.keyboard.press('Shift');
  await page.getByRole('button', { name: 'Кадр вперёд' }).focus();
  await page.waitForTimeout(350);
  expect(await opacity()).toBe(1);
  await page.evaluate('document.activeElement.blur()');
  await away();
  expect(await opacity()).toBe(0);
  // горячие клавиши работают и без наведения
  const t0 = await read<number>('m.time');
  await page.keyboard.press('ArrowRight');
  expect(await read<number>('m.time')).toBeGreaterThan(t0);
  await page.keyboard.press('Space');
  await page.waitForTimeout(300);
  expect(await read<boolean>('m.playing')).toBe(true);
  await page.keyboard.press('Space');
  expect(await read<boolean>('m.playing')).toBe(false);
  await page.keyboard.press('Home');
  expect(await read<number>('m.time')).toBe(0);
  // качество и пререндер — компактные действия в углу вьюпорта; прогресса без пререндера нет
  const vb = await box(page.locator('.viewport').first());
  for (const l of [page.getByRole('combobox', { name: 'Качество превью' }), page.getByRole('button', { name: 'Пререндер', exact: true })]) {
    const b = await box(l); expect(inside(b, vb)).toBe(true); expect(b.height).toBeLessThanOrEqual(26);
  }
  expect(await page.locator('.prerender-bar').count()).toBe(0);
  await away();
  expect(await page.getByRole('button', { name: 'Пререндер', exact: true }).evaluate((el) => Number((el.ownerDocument.defaultView as unknown as { getComputedStyle(e: unknown): { opacity: string } }).getComputedStyle(el).opacity))).toBe(0); // без наведения кадр чистый
  // инструменты монтажа — в панели инструментов таймлайна
  expect(await page.locator('.timeline .toolbar .transport-tools > button, .timeline .toolbar .transport-tools button').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')))).toEqual(['Выбор', 'Лезвие', 'Метка', 'Магнит']);
  // время у плейхеда на линейке; номер кадра — только при крупном масштабе
  await page.evaluate('window.__innerlight.seek(1.25); window.__innerlight.zoom = 90; window.__innerlight.changed()');
  await page.waitForTimeout(250);
  const badge = page.locator('.timeline .playhead-time');
  expect(await badge.textContent()).toBe('00:01.25');
  const bb = await box(badge), ruler = await box(page.getByLabel('Линейка времени'));
  expect(inside(bb, ruler)).toBe(true);
  await page.evaluate('window.__innerlight.zoom = 900; window.__innerlight.changed()');
  await page.waitForTimeout(250);
  expect(await badge.textContent()).toBe('00:01.25 · кадр 75');
  await page.evaluate('window.__innerlight.zoom = 90; window.__innerlight.changed()');
  // узкое окно: кадр не пропадает, оверлей внутри кадра
  for (const w of [1024, 760]) {
    await resize(w, 720);
    await away();
    const cb = await box(canvas);
    await page.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2);
    await page.waitForTimeout(350);
    const o = await box(overlay);
    expect(inside(o, { x: cb.x - 1, y: cb.y - 1, width: cb.width + 2, height: cb.height + 2 })).toBe(true);
    if (w === 1024) await page.screenshot({ path: path.join(out, 'compact-bars', 'narrow.png') });
  }
  await resize(1600, 900);
});

it('шапка таймлайна: вкладки слева прокручиваются, ключи и масштаб справа в той же строке, в узком окне не перекрываются', async () => {
  await resize(1600, 900);
  for (const id of ['p1', 'p2', 'p3', 'p4', 'p5']) await page.evaluate(`window.__innerlight.switchComposition('${id}')`);
  await page.evaluate("window.__innerlight.switchComposition(null)");
  await page.evaluate("window.__innerlight.selectedKeys = [{ path: 'shots/a/layers/title/params/scale', id: 'k1' }]");
  await page.waitForTimeout(200);
  // линейка — в секундах: строка «Время» и линейка времени вместо тактов
  expect(await page.locator('.timeline .names').first().innerText()).toContain('Время');
  expect(await page.locator('.timeline .names').first().innerText()).not.toContain('Такты');
  expect(await page.getByLabel('Линейка времени').count()).toBe(1);
  // главная: в одной строке вкладки слева, справа — операции с ключами, «Масштаб», ползунок, «Весь клип»
  const tools = page.locator('.timeline-head-tools');
  expect(await tools.locator('> *').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? e.textContent))).toEqual(['Операции с ключами', 'Масштаб ⌄', 'Весь клип']);
  const tabs = await box(page.locator('.composition-tabs')), right0 = await box(tools);
  expect(Math.abs(tabs.y + tabs.height / 2 - (right0.y + right0.height / 2))).toBeLessThan(3); // та же строка
  expect(right0.x).toBeGreaterThan(tabs.x);
  await expectHeadFits();
  await page.screenshot({ path: path.join(out, 'compact-bars', 'head-normal.png') });
  // узкое окно: вкладки прокручиваются, а не вылезают; кнопки на месте
  for (const w of [1024, 700, 480]) {
    await resize(w, 700);
    await expectHeadFits();
    expect(await page.locator('.composition-tabs').evaluate((el) => el.scrollWidth > el.clientWidth), `${w}: пять длинных вкладок не помещаются — должна быть прокрутка`).toBe(true);
    expect(await page.evaluate('document.documentElement.scrollWidth > window.innerWidth')).toBe(false);
    if (w === 700) await page.screenshot({ path: path.join(out, 'compact-bars', 'head-narrow.png') });
  }
  // выбранная вкладка остаётся на виду, даже если она в конце
  await page.evaluate("window.__innerlight.switchComposition('p5')");
  await page.waitForTimeout(300);
  const tabsBox = await box(page.locator('.composition-tabs')), active = await box(page.locator('.composition-tabs [aria-selected="true"]'));
  expect(active.x).toBeGreaterThanOrEqual(tabsBox.x - 1); expect(right(active)).toBeLessThanOrEqual(right(tabsBox) + 1);
  // в прекомпе та же шапка: масштаб и «По шоту» справа в строке вкладок
  expect(await tools.locator('> *').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? e.textContent))).toContain('Масштаб ⌄');
  await expectHeadFits();
  // «Весь клип» и ползунок работают как раньше
  await page.evaluate("window.__innerlight.switchComposition(null)");
  await resize(1600, 900);
  const zoom0 = await read<number>('m.zoom');
  await page.getByRole('button', { name: 'Весь клип' }).click();
  expect(await read<number>('m.zoom')).toBeLessThan(zoom0);
  await page.getByRole('button', { name: /^Масштаб/ }).click();
  const slider = page.getByLabel('Масштаб таймлайна');
  await slider.fill('900');
  expect(await read<number>('m.zoom')).toBeGreaterThan(zoom0);
  const pop = await box(page.getByRole('dialog', { name: 'Масштаб' })), view = await page.evaluate('({ w: window.innerWidth, h: window.innerHeight })') as { w: number; h: number };
  expect(inside(pop, { x: 0, y: 0, width: view.w, height: view.h })).toBe(true);
  await page.keyboard.press('Escape');
  expect(await page.getByLabel('Масштаб таймлайна').count()).toBe(0);
});

it('разрез клипа лезвием и смена кадров после изменения скорости', async () => {
  await resize(1600, 900);
  await page.evaluate("window.__innerlight.switchComposition(null); window.__innerlight.snap = false; window.__innerlight.zoom = 90; window.__innerlight.changed()");
  // разрез: инструмент «Лезвие» из группы плеера, клик по клипу
  await page.getByRole('button', { name: 'Лезвие' }).click();
  const clip = page.locator('.timeline .clip', { hasText: 'Вступление' });
  const cb = await box(clip);
  await page.mouse.click(cb.x + cb.width / 2, cb.y + cb.height / 2);
  expect(await read<number>('m.doc.shots.filter((s) => s.id === "a" || s.name.startsWith("Вступление")).length')).toBe(2);
  expect(await read<number>('m.time')).toBeCloseTo(2, 0);
  await page.getByRole('button', { name: 'Выбор' }).click();
  expect(await page.getByRole('button', { name: 'Выбор' }).getAttribute('aria-pressed')).toBe('true');
  await page.getByRole('button', { name: 'Отменить', exact: true }).click();
  expect(await read<number>('m.doc.shots.length')).toBeGreaterThan(5);
  expect(await read<number>('m.doc.shots.filter((s) => s.name.startsWith("Вступление")).length')).toBe(1);

  // скорость 50 %: кадр плеера шагает на 1/fps, номер растёт, картинка на соседних кадрах разная и считается по времени сцены
  const speed = async (percent: number) => { await page.evaluate(`window.__innerlight.dispatch([{ type: 'set_keys', target: 'shots/a/params/speed', keys: [{ id: 'sp', time: { s: 0 }, v: ${percent}, ease: 'linear' }] }], 'скорость')`); };
  await page.evaluate("window.__innerlight.seek(1)");
  const fps = await read<number>('m.doc.comp.fps');
  await speed(50);
  const t0 = await read<number>('m.time');
  const vp = await box(page.getByTestId('viewport'));
  await page.mouse.move(vp.x + vp.width / 2, vp.y + vp.height / 2); // оверлей виден при наведении
  await page.getByRole('button', { name: 'Кадр вперёд' }).click();
  const t1 = await read<number>('m.time');
  expect(t1 - t0).toBeCloseTo(1 / fps, 4);
  expect(await page.locator('.timeline .playhead-time').textContent()).toBe(formatTime(t1));
  await page.getByRole('button', { name: 'Кадр назад' }).click();
  expect(await read<number>('m.time')).toBeCloseTo(t0, 4);
  await page.keyboard.press('Home');
  expect(await read<number>('m.time')).toBe(0);
  if (!gl) return;
  // при 50 % за те же 2 с сцена проходит вдвое меньший путь: кадр на 2 с при скорости 50 % совпадает с кадром на 1 с при 100 %
  const half = await frame(2);
  await speed(100);
  const full1 = await frame(1), full2 = await frame(2);
  expect(half).toBe(full1);
  expect(half).not.toBe(full2);
  await page.getByRole('button', { name: 'Воспроизвести', exact: true }).click();
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'Пауза', exact: true }).click();
  expect(await read<number>('m.time')).toBeGreaterThan(0.2);
}, 120000);

it('таймлайн: одна панель инструментов — метка M, отрезок ручками на линейке, снап в меню магнита, длина в инспекторе', async () => {
  await resize(1600, 900);
  await page.evaluate("window.__innerlight.switchComposition(null); window.__innerlight.snap = true; window.__innerlight.zoom = 90; window.__innerlight.changed()");
  await page.waitForTimeout(250);
  const toolbar = page.locator('.timeline .toolbar').first();
  // второй строки нет: в панели только инструменты (и «Анализ аудио» у выделенной дорожки)
  for (const name of ['Метка · M', 'Вход · I', 'Выход · O', 'Снап к долям']) expect(await toolbar.getByRole('button', { name, exact: true }).count(), name).toBe(0);
  expect(await toolbar.getByRole('spinbutton').count()).toBe(0);
  expect(await toolbar.locator('button').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')))).toEqual(['Выбор', 'Лезвие', 'Метка', 'Магнит']);

  // метка: инструмент и клавиша M
  const markers = () => read<number>('m.doc.markers.length');
  const m0 = await markers();
  await page.evaluate('window.__innerlight.seek(3)');
  await page.keyboard.press('m');
  expect(await markers()).toBe(m0 + 1);
  await page.getByRole('button', { name: 'Метка' }).click();
  expect(await page.getByRole('button', { name: 'Метка' }).getAttribute('aria-pressed')).toBe('true');
  const sc = await box(page.locator('.timeline .scroller'));
  const rl = await box(page.getByLabel('Линейка времени'));
  await page.mouse.click(rl.x + 5 * 90 + 10, rl.y + rl.height / 2); // инструмент «Метка»: клик по линейке ставит метку
  expect(await markers()).toBe(m0 + 2);
  await page.getByRole('button', { name: 'Выбор' }).click();

  // отрезок: без него — приглушённые ручки по краям линейки; потянули — отрезок задан; I/O и × работают
  expect(await read<boolean>('!!m.doc.comp.range')).toBe(false);
  const ghosts = page.locator('.timeline .range-edge.ghost');
  expect(await ghosts.count()).toBe(2);
  const gin = await box(ghosts.first());
  expect(inside(gin, await box(page.getByLabel('Линейка времени')))).toBe(true);
  await page.mouse.move(gin.x + gin.width / 2, gin.y + gin.height / 2);
  await page.mouse.down();
  await page.mouse.move(gin.x + gin.width / 2 + 180, gin.y + gin.height / 2, { steps: 8 });
  await page.mouse.up();
  const r1 = await read<{ in: unknown; out: unknown } | null>('m.doc.comp.range');
  expect(r1).toBeTruthy();
  expect(await read<number>('m.doc.comp.range.out.s')).toBe(await read<number>('m.doc.comp.duration'));
  expect(await page.locator('.timeline .range-edge:not(.ghost)').count()).toBe(2);
  const edge = await box(page.locator('.timeline .range-edge.in'));
  expect(Math.abs(edge.x + edge.width / 2 - (sc.x + 2 * 90))).toBeLessThan(20); // вход около 2 с
  await page.evaluate('window.__innerlight.seek(6)');
  await page.keyboard.press('o');
  expect(await read<number>('m.doc.comp.range.out.s ?? m.doc.comp.range.out.beat')).toBeGreaterThan(0);
  expect(await page.locator('.timeline .range-edge.out').evaluate((el) => (el as unknown as { style: { left: string } }).style.left)).toBe(`${6 * 90}px`);
  await page.getByRole('button', { name: 'Убрать отрезок' }).click();
  expect(await read<boolean>('!!m.doc.comp.range')).toBe(false);
  expect(await page.locator('.timeline .range-edge.ghost').count()).toBe(2);
  await page.getByRole('button', { name: 'Отменить', exact: true }).click(); // отрезок вернулся — убрать по Alt+X
  expect(await read<boolean>('!!m.doc.comp.range')).toBe(true);
  await page.keyboard.press('Alt+x');
  expect(await read<boolean>('!!m.doc.comp.range')).toBe(false);

  // магнит: меню со снапом к долям; Esc закрывает
  expect(await read<boolean>('m.snap')).toBe(true);
  await page.getByRole('button', { name: 'Магнит' }).click();
  const item = page.getByRole('menuitemcheckbox', { name: 'Снап к долям' });
  expect(await item.getAttribute('aria-checked')).toBe('true');
  await item.click();
  expect(await read<boolean>('m.snap')).toBe(false);
  expect(await item.getAttribute('aria-checked')).toBe('false');
  await page.keyboard.press('Escape');
  expect(await page.getByRole('menu', { name: 'Магнит' }).count()).toBe(0);
  expect(await page.getByRole('button', { name: 'Магнит' }).getAttribute('class')).toContain('ghost');
  await page.evaluate('window.__innerlight.snap = true; window.__innerlight.changed()');

  // длина клипа — в инспекторе «Главной»
  await page.evaluate('window.__innerlight.select(null)');
  const len = page.getByRole('spinbutton', { name: 'Длина клипа' });
  await len.fill('15');
  await len.press('Enter');
  expect(await read<number>('m.doc.comp.duration')).toBe(15);
  await len.fill('20');
  await len.press('Enter');
  expect(await read<number>('m.doc.comp.duration')).toBe(20);
  await mkdir(path.join(out, 'compact-bars'), { recursive: true });
  await page.screenshot({ path: path.join(out, 'compact-bars', 'timeline-one-toolbar.png') });
});
