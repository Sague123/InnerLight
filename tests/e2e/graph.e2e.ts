/**
 * Сквозной тест graph editor: график идёт за выделением, быстрая строка ключа (только при выделении, меню типа,
 * клик мимо не снимает выделение), независимые ручки, границы шота, захват и привязка ко времени, высота графика.
 * Только настоящая мышь и клавиатура. Кадры приёмки — в test-results/graph-editor/.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { launch, out, webglOk } from './launch.js';
import { saveProject } from '../../src/node/project-file.js';
import { demoStore } from './demo-project.js';

const SCALE = 'shots/a/layers/title/params/scale', SIZE = 'shots/a/layers/title/params/size';
const shots = path.join(out, 'graph-editor');
let app: ElectronApplication, page: Page, dir: string;
const M = <T,>(body: string) => page.evaluate(`(async (m) => { ${body} })(window.__innerlight)`) as Promise<T>;
const shot = (name: string) => page.screenshot({ path: path.join(shots, `${name}.png`) });
const marks: Record<string, number> = {};
/** INNERLIGHT_FRAMES=папка — снимать кадры перетаскивания (для записи приёмки): окно Electron в этом окружении видео не пишет. */
let frameNo = 0;
const frame = async () => { if (process.env.INNERLIGHT_FRAMES) await page.screenshot({ path: path.join(process.env.INNERLIGHT_FRAMES, `f${String(frameNo++).padStart(3, '0')}.png`) }); };
const t0 = Date.now();
const mark = (name: string) => { marks[name] = (Date.now() - t0) / 1000; };

type K = { id: string; t: number; ease: string; v: number; in?: number[]; out?: number[]; broken?: boolean; time: { s?: number; beat?: number } };
const keys = (p: string) => M<K[]>(`const T = (r) => ('s' in r ? r.s : m.doc.grid.downbeat + r.beat * 60 / m.doc.grid.bpm); const l = m.doc.shots[0].layers.find((x) => x.id === 'title'); return l.params['${p.split('/').at(-1)}'].keys.map((k) => ({ ...k, t: T(k.time) }));`);
/** Пустое место графика в видимой части (а не по ширине всего контента, она шире окна). */
const emptySpot = async () => { const sc = (await page.locator('.timeline.scene .scroller').boundingBox())!, c = (await page.locator('.timeline.scene .content').boundingBox())!; return { x: Math.min(sc.x + sc.width, c.x + c.width) - 90, y: sc.y + sc.height - 45 }; };
const center = async (loc: ReturnType<Page['locator']>) => { const b = (await loc.boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };

beforeAll(async () => {
  const s = demoStore();
  const r = s.dispatch({ author: 'user', commands: [
    // масштаб с перелётом выше 300 %; последний ключ (доля 9) лежит за концом шота «Вступление» (доля 8) — он скрыт подрезкой
    { type: 'set_keys', target: SCALE, keys: [
      { id: 'k0', time: { beat: 0 }, v: 1, ease: 'bezier', out: [0.3, 0.2] },
      { id: 'k1', time: { beat: 2 }, v: 3.2, ease: 'bezier', in: [0.6, 0.9], out: [0.35, 0.2] },
      { id: 'k2', time: { beat: 4 }, v: 1.4, ease: 'bezier', in: [0.5, 0.9], out: [0.3, 0.4] },
      { id: 'k3', time: { beat: 6 }, v: 0.6, ease: 'ease' },
      { id: 'k4', time: { beat: 9 }, v: 2, ease: 'ease' },
    ] },
    { type: 'set_keys', target: SIZE, keys: [{ id: 's0', time: { beat: 1 }, v: 0.42, ease: 'ease' }, { id: 's1', time: { beat: 5 }, v: 0.8, ease: 'ease' }] },
  ] as never });
  if (!r.ok) throw new Error(r.error.message);
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight graph '));
  await saveProject(dir, s.doc, 0);
  await fs.mkdir(shots, { recursive: true });
  ({ app, page } = await launch(dir));
  await webglOk(page);
  await M(`m.seek(2);`);
}, 90000);

afterAll(async () => {
  await fs.writeFile(path.join(shots, 'marks.json'), JSON.stringify(marks, null, 2)).catch(() => {});
  await app?.close();
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
});

let yBefore = 0;
describe('graph editor', () => {
  it('открывается на параметре; без выделения быстрой строки нет', async () => {
    await page.locator('.viewport').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('Tab');
    await M(`m.select({ kind: 'layer', shot: 'a', id: 'title' }); m.graphPath = '${SCALE}'; m.graphPaths = ['${SCALE}'];`);
    await page.keyboard.press('g');
    expect(await M<boolean>(`return m.graphOpen;`)).toBe(true);
    expect(await M<number>(`return m.selectedKeys.length;`)).toBe(0);
    await expect.poll(() => page.locator('.gk').count()).toBe(4); // 5 ключей, пятый за концом шота — не рисуется
    expect(await page.locator('.key-strip').count()).toBe(0);
    expect((await keys(SCALE)).length).toBe(5); // но в документе он есть
    await shot('1-no-selection');
  });

  it('два ключа масштаба: строка появляется, счётчик «Выбрано: 2»', async () => {
    yBefore = (await page.locator('.timeline.scene .scroller').boundingBox())!.y;
    await page.locator('.gk').nth(1).click();
    // строка появилась, а график не сдвинулся: ключ не уезжает из-под курсора
    expect((await page.locator('.timeline.scene .scroller').boundingBox())!.y).toBe(yBefore);
    await page.keyboard.down('Shift');
    await page.locator('.gk').nth(2).click();
    await page.keyboard.up('Shift');
    expect(await M<number>(`return m.selectedKeys.length;`)).toBe(2);
    await expect.poll(() => page.locator('.key-strip').count()).toBe(1);
    expect(await page.locator('.strip-count').textContent()).toBe('Выбрано: 2');
    await expect.poll(() => page.locator('.gh').count()).toBe(4); // у каждого из двух ключей — левая и правая ручка
    await shot('2-two-keys-selected');
  });

  it('меню типа: рядом с кнопкой, четыре пункта; клик мимо закрывает и не снимает выделение', async () => {
    const btn = page.locator('.type-btn');
    expect((await btn.textContent())!.trim()).toMatch(/^Безье/);
    await btn.click();
    const menu = page.getByRole('menu', { name: 'Тип ключа' });
    await expect.poll(() => menu.count()).toBe(1);
    const items = await menu.getByRole('menuitemradio').allTextContents();
    expect(items.slice(0, 4).map((x) => x.replace('✓', '').trim())).toEqual(['Линейный', 'Плавный', 'Безье', 'Ступенька']);
    const bb = (await btn.boundingBox())!, mb = (await menu.boundingBox())!;
    expect(Math.abs(mb.x - bb.x)).toBeLessThan(6); // под кнопкой, а не где-то в окне
    expect(mb.y).toBeGreaterThanOrEqual(bb.y + bb.height - 1);
    await shot('3-type-menu-open');
    // клик мимо — по пустому месту графика
    const seq = await M<number>(`return m.store.seq;`);
    const spot = await emptySpot();
    await page.mouse.click(spot.x, spot.y);
    expect(await menu.count()).toBe(0);
    expect(await M<number>(`return m.selectedKeys.length;`)).toBe(2);
    expect(await page.locator('.key-strip').count()).toBe(1);
    expect(await M<number>(`return m.store.seq;`)).toBe(seq); // ничего не записалось
    // Escape тоже закрывает только меню
    await btn.click();
    await expect.poll(() => menu.count()).toBe(1);
    await page.keyboard.press('Escape');
    expect(await menu.count()).toBe(0);
    expect(await M<number>(`return m.selectedKeys.length;`)).toBe(2);
  });

  it('выбор типа в меню: «Ступенька» у двух ключей одной записью, затем «Безье» возвращает ручки', async () => {
    await page.locator('.type-btn').click();
    await page.getByRole('menuitemradio', { name: 'Ступенька' }).click();
    expect((await keys(SCALE)).filter((k) => ['k1', 'k2'].includes(k.id)).map((k) => k.ease)).toEqual(['hold', 'hold']);
    expect(await M<number>(`return m.selectedKeys.length;`)).toBe(2); // выбор типа выделения не сбрасывает
    await M(`m.undo();`);
    expect((await keys(SCALE)).filter((k) => ['k1', 'k2'].includes(k.id)).map((k) => k.ease)).toEqual(['bezier', 'bezier']);
  });

  it('независимые ручки: тяну левую ручку — правая не сместилась; кривая и превью живут во время перетаскивания', async () => {
    await page.locator('.strip-handles').selectOption('independent');
    expect((await keys(SCALE)).filter((k) => ['k1', 'k2'].includes(k.id)).every((k) => k.broken)).toBe(true);
    const before = (await keys(SCALE)).find((k) => k.id === 'k1')!;
    // левые ручки (входа) двух выделенных ключей; левее — у k1
    const ins = page.locator('.gh[data-side="in"]');
    const boxes = await Promise.all((await ins.all()).map(async (l) => (await l.boundingBox())!));
    const left = boxes.sort((a, b) => a.x - b.x)[0]!;
    const start = { x: left.x + left.width / 2 + 7, y: left.y + left.height / 2 + 5 }; // берусь не за центр, а в стороне (зона захвата шире значка)
    const seq = await M<number>(`return m.store.seq;`);
    mark('drag-start');
    await page.mouse.move(start.x, start.y);
    await frame();
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) { await page.mouse.move(start.x - (24 * i) / 12, start.y - (38 * i) / 12); await frame(); }
    // во время перетаскивания: в историю ничего не пишется, а превью во вьюпорте уже считается по новому документу
    expect(await M<number>(`return m.store.seq;`)).toBe(seq);
    expect(await M<boolean>(`return m.dragDoc !== null;`)).toBe(true);
    const live = await M<number[]>(`const k = m.dragDoc.shots[0].layers.find((l) => l.id === 'title').params.scale.keys.find((k) => k.id === 'k1'); return k.in;`);
    expect(live).not.toEqual(before.in);
    await shot('4-handle-drag-live');
    await page.mouse.up();
    mark('drag-end');
    const after = (await keys(SCALE)).find((k) => k.id === 'k1')!;
    expect(after.in).not.toEqual(before.in);
    expect(after.out).toEqual(before.out); // правая ручка той же формы, не сместилась
    expect(after.v).toBe(before.v);
    expect(after.t).toBeCloseTo(before.t, 6);
    expect(await M<number>(`return m.store.seq;`)).toBe(seq + 1); // одна запись истории
    expect(await M<boolean>(`return m.dragDoc === null;`)).toBe(true);
    await shot('5-handle-dragged-independent');
    // контраст: связанные ручки — правая поворачивается вслед
    await page.locator('.strip-handles').selectOption('linked');
    const s2 = (await keys(SCALE)).find((k) => k.id === 'k1')!;
    const ins2 = page.locator('.gh[data-side="in"]');
    const b2 = (await Promise.all((await ins2.all()).map(async (l) => (await l.boundingBox())!))).sort((a, b) => a.x - b.x)[0]!;
    await page.mouse.move(b2.x + b2.width / 2, b2.y + b2.height / 2);
    await page.mouse.down();
    await page.mouse.move(b2.x + b2.width / 2 - 10, b2.y + b2.height / 2 + 30, { steps: 6 });
    await page.mouse.up();
    expect((await keys(SCALE)).find((k) => k.id === 'k1')!.out).not.toEqual(s2.out);
  });

  it('захват шире значка: ключ берётся за 11 px от центра, и не прыгает под курсор', async () => {
    await page.mouse.click(10, 10); // снять выделение где-нибудь вне графика не получится — снимем на графике
    const spot = await emptySpot();
    await page.mouse.click(spot.x, spot.y);
    expect(await M<number>(`return m.selectedKeys.length;`)).toBe(0);
    const c = await center(page.locator('.gk').nth(3)); // k3
    await page.mouse.click(c.x + 8, c.y + 8); // по диагонали 11 px — мимо самого значка (5 px)
    expect(await M<{ id: string }[]>(`return m.selectedKeys;`)).toMatchObject([{ id: 'k3' }]);
    // шире радиуса — не берётся
    await page.mouse.click(c.x + 20, c.y + 4);
    expect(await M<number>(`return m.selectedKeys.length;`)).toBe(0);
  });

  it('привязка ко времени — отдельно от захвата: четверть доли со снапом, свободно с Shift', async () => {
    const k3 = (await keys(SCALE)).find((k) => k.id === 'k3')!;
    const zoom = await M<number>(`return m.zoom;`);
    const c = await center(page.locator('.gk').nth(3));
    // взялся за 9 px в стороне и не двинул мышь — время не изменилось (нет прыжка к курсору)
    await page.mouse.move(c.x + 9, c.y + 5);
    await page.mouse.down();
    await page.mouse.up();
    expect((await keys(SCALE)).find((k) => k.id === 'k3')!.t).toBeCloseTo(k3.t, 6);
    // со снапом: сдвиг на ~0.3 доли попадает на сетку четвертей
    const beatPx = zoom * 0.5;
    await page.mouse.move(c.x + 9, c.y);
    await page.mouse.down();
    await page.mouse.move(c.x + 9 + beatPx * 0.33, c.y, { steps: 4 });
    await page.mouse.up();
    const snapped = (await keys(SCALE)).find((k) => k.id === 'k3')!;
    expect((snapped.time.beat ?? 0) * 4).toBeCloseTo(Math.round((snapped.time.beat ?? 0) * 4), 6);
    await M(`m.undo();`);
    // с Shift (зажат уже после нажатия) — без снапа
    const c2 = await center(page.locator('.gk').nth(3));
    await page.mouse.move(c2.x, c2.y);
    await page.mouse.down();
    await page.keyboard.down('Shift');
    await page.mouse.move(c2.x + beatPx * 0.37, c2.y, { steps: 4 });
    await page.mouse.up();
    await page.keyboard.up('Shift');
    const free = (await keys(SCALE)).find((k) => k.id === 'k3')!;
    expect((free.time.beat ?? 0) * 4 % 1).not.toBeCloseTo(0, 3);
    await M(`m.undo();`);
  });

  it('границы шота: ключ за краем скрыт, но цел; край раздвинули — вернулся. «Показать весь шот» не трогает документ', async () => {
    const seq = await M<number>(`return m.store.seq;`);
    await M(`m.dispatch([{ type: 'set_shot', shot: 'a', end: { beat: 5 } }], 'подрезка');`);
    await expect.poll(() => page.locator('.gk').count()).toBe(3); // k0, k1, k2
    expect((await keys(SCALE)).length).toBe(5);
    await shot('6-shot-trimmed');
    await M(`m.undo();`);
    await expect.poll(() => page.locator('.gk').count()).toBe(4);
    // «Показать весь шот»
    const seq2 = await M<number>(`return m.store.seq;`);
    const doc0 = await M<string>(`return JSON.stringify(m.doc);`);
    await M(`m.zoom = 400; m.changed();`);
    await page.getByRole('button', { name: 'Показать весь шот' }).click();
    expect(await M<number>(`return m.zoom;`)).toBeLessThan(400);
    expect(await M<string>(`return JSON.stringify(m.doc);`)).toBe(doc0);
    expect(await M<number>(`return m.store.seq;`)).toBe(seq2);
    expect(seq2).toBeGreaterThanOrEqual(seq);
  });

  it('график идёт за выделением: ключи другого параметра — их кривые; ключи двух параметров — две кривые', async () => {
    await M(`m.selectedKeys = [{ path: '${SIZE}', id: 's0' }]; m.changed();`);
    await expect.poll(() => page.locator('.gn-curve').allTextContents()).toEqual([expect.stringContaining('Кегль')]);
    await M(`m.selectedKeys = [{ path: '${SCALE}', id: 'k1' }, { path: '${SIZE}', id: 's1' }]; m.changed();`);
    await expect.poll(() => page.locator('.gn-curve').count()).toBe(2);
    expect(await page.locator('.strip-count').textContent()).toBe('Выбрано: 2');
    await shot('7-two-params');
    // снять выделение — кривые остаются, строка исчезает
    const spot = await emptySpot();
    await page.mouse.click(spot.x, spot.y);
    await expect.poll(() => page.locator('.key-strip').count()).toBe(0);
    expect((await page.locator('.timeline.scene .scroller').boundingBox())!.y).toBe(yBefore); // и исчезла без сдвига
    expect(await page.locator('.gn-curve').count()).toBe(2);
  });

  it('высота графика меняется отдельно от высоты строк дорожек; скорость выше 200 % не обрезается шкалой', async () => {
    await M(`m.selectedKeys = []; m.graphPath = '${SCALE}'; m.graphPaths = ['${SCALE}']; m.changed();`);
    const h0 = (await page.locator('.timeline.scene .content').boundingBox())!.height;
    const grip = await center(page.locator('.graph-grip'));
    await page.mouse.move(grip.x, grip.y);
    await page.mouse.down();
    await page.mouse.move(grip.x, grip.y + 70, { steps: 5 });
    await page.mouse.up();
    const h1 = (await page.locator('.timeline.scene .content').boundingBox())!.height;
    expect(h1).toBeGreaterThan(h0 + 60);
    expect(await M<number | null>(`return m.graphH;`)).toBeGreaterThan(h0 + 60);
    // самый высокий ключ (320 %) виден целиком внутри графика
    const kb = (await page.locator('.gk').nth(1).boundingBox())!, cb = (await page.locator('.timeline.scene .content').boundingBox())!;
    expect(kb.y).toBeGreaterThan(cb.y + 24);
    // строки дорожек не изменились
    await page.keyboard.press('g');
    await M(`m.expanded.add('title'); m.changed();`);
    const rowH = await page.locator('.timeline.scene .n-param').first().evaluate((e) => e.getBoundingClientRect().height);
    expect(rowH).toBe(22);
    await M(`m.graphH = null; m.changed();`);
  });
});
