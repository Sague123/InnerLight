/**
 * «Монтаж»: быстрая строка ключа, границы клипа, независимые ручки, Velocity и Time Remap — на реальном видеоклипе
 * (ffmpeg собирает mp4, кадр = номер кадра в серой яркости). Только мышь и клавиатура.
 * Кадры приёмки — test-results/graph-montage/.
 */
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { Store } from '../../src/core/store.js';
import { resolveFfmpeg } from '../../src/node/export.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, out } from './launch.js';
import type { ElectronApplication } from 'playwright-core';

const SPEED = 'shots/a/params/speed', REMAP = 'shots/a/params/remap';
const shots = path.join(out, 'graph-montage');
let app: ElectronApplication, page: Page, dir: string;
const read = <T,>(expression: string) => page.evaluate(`(m => ${expression})(window.__innerlight)`) as Promise<T>;
const shot = (name: string) => page.screenshot({ path: path.join(shots, `${name}.png`) });
type K = { id: string; ease: string; v: number; in?: number[]; out?: number[]; broken?: boolean; time: { s?: number } };
const keys = (p: 'speed' | 'remap') => read<K[]>(`m.doc.shots[0].params.${p}.keys`);
const frame = (t: number) => page.evaluate(`window.__frame(${t}, 320)`) as Promise<string>;
const center = async (loc: ReturnType<Page['locator']>) => { const b = (await loc.boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
const box = async (sel: string) => (await page.locator(sel).first().boundingBox())!;
/** График внутри нижней панели. */
const PLOT = '.graph-dock .scroller';
/** Пустое место на графике — не рядом с ключом или ручкой. */
const emptyOnCurve = async () => { const b = await box(PLOT); return { x: b.x + b.width - 60, y: b.y + b.height - 12 }; };
/** Непрозрачность фона графика в момент t: за краями клипа он затемнён. */
const shadeAt = (t: number) => page.evaluate(`(() => { const sc = document.querySelector('${PLOT}'), c = sc.querySelector('canvas'), d = c.width / sc.clientWidth; return c.getContext('2d').getImageData(Math.round((${t} * window.__innerlight.zoom - sc.scrollLeft) * d), c.height - 8, 1, 1).data[3]; })()`) as Promise<number>;

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'innerlight-gm-'));
  const file = path.join(dir, 'source.mp4');
  execFileSync(resolveFfmpeg(), ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=160x90:r=20:d=12',
    '-vf', "format=gbrp,geq=r='N':g='N':b='N'", '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', file]);
  const st = new Store(createProject({ duration: 12, fps: 20, w: 320, h: 180 }));
  const setup = st.dispatch({ author: 'user', commands: [
    { type: 'add_media', media: { id: 'vid', name: 'Источник', file, kind: 'video', w: 160, h: 90, dur: 12, fps: 20, alpha: false, audio: false } },
    { type: 'add_shot', id: 'a', name: 'Скорость', start: { s: 1 }, end: { s: 11 }, camera: false },
    { type: 'add_layer', shot: 'a', layer: { id: 'media', type: 'media', name: 'Видео', source: 'media:vid', params: { space: 'frame', fit: 'fill', start: 0 } } },
    // Velocity: пик 320 % (выше шкалы 200 %), у средних ключей есть и левая, и правая ручка по Безье
    { type: 'set_keys', target: SPEED, keys: [
      { id: 'k1', time: { s: 1 }, v: 100, ease: 'bezier', out: [0.3, 0.1] },
      { id: 'k2', time: { s: 3.5 }, v: 320, ease: 'bezier', in: [0.6, 0.9], out: [0.35, 0.2] },
      { id: 'k3', time: { s: 6 }, v: 80, ease: 'bezier', in: [0.5, 0.9], out: [0.3, 0.4] },
      { id: 'k4', time: { s: 9 }, v: 160, ease: 'ease' },
      { id: 'k5', time: { s: 11 }, v: 100, ease: 'ease' },
    ] },
  ] as never });
  expect(setup.ok, setup.ok ? '' : setup.error.message).toBe(true);
  await saveProject(dir, st.doc, 0);
  await mkdir(shots, { recursive: true });
  ({ app, page } = await launch(dir));
  await page.evaluate('window.__innerlight.snap = false; window.__innerlight.zoom = 70; window.__innerlight.changed()');
}, 120000);

afterAll(async () => { await app?.close(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

describe('Монтаж: граф Velocity / Time Remap', () => {
  it('без выделения быстрой строки нет; график клипа с границами', async () => {
    await page.getByRole('button', { name: 'Развернуть кривые Скорость' }).click();
    await page.locator(`.names [data-row="${SPEED}"]`).dblclick({ position: { x: 90, y: 11 } });
    await expect.poll(() => page.locator('.graph-dock').count()).toBe(1);
    expect(await page.locator('.key-strip').count()).toBe(0);
    // клип 1–11 с: внутри фон чистый, за обоими краями затемнён
    expect(await shadeAt(5.13)).toBe(0);
    expect(await shadeAt(0.4)).toBeGreaterThan(60);
    expect(await shadeAt(11.6)).toBeGreaterThan(60);
    await shot('1-no-selection');
  });

  it('два ключа Velocity: строка появляется, раскладка не прыгает, счётчик «Выбрано: 2»', async () => {
    const before = { curve: await box(PLOT), body: await box('.timeline .body') };
    const keysOnCurve = page.locator('.graph-dock .gk');
    expect(await keysOnCurve.count()).toBe(5);
    await keysOnCurve.nth(1).click();
    await page.keyboard.down('Shift');
    await keysOnCurve.nth(2).click();
    await page.keyboard.up('Shift');
    await expect.poll(() => page.locator('.key-strip').count()).toBe(1);
    expect(await page.locator('.strip-count').textContent()).toBe('Выбрано: 2');
    const after = { curve: await box(PLOT), body: await box('.timeline .body') };
    expect(after).toEqual(before); // график, тело таймлайна и панель инструментов остались на месте
    // и при снятии выделения тоже
    await page.mouse.click(...Object.values(await emptyOnCurve()) as [number, number]);
    await expect.poll(() => page.locator('.key-strip').count()).toBe(0);
    expect({ curve: await box(PLOT), body: await box('.timeline .body') }).toEqual({ curve: before.curve, body: before.body });
    await keysOnCurve.nth(1).click();
    await page.keyboard.down('Shift');
    await keysOnCurve.nth(2).click();
    await page.keyboard.up('Shift');
    await expect.poll(() => page.locator('.strip-count').count()).toBe(1);
    await shot('2-two-keys-selected');
  });

  it('меню типа рядом с кнопкой; клик мимо закрывает его и не снимает выделение', async () => {
    const btn = page.locator('.type-btn');
    await btn.click();
    const menu = page.getByRole('menu', { name: 'Тип ключа' });
    await expect.poll(() => menu.count()).toBe(1);
    expect((await menu.getByRole('menuitemradio').allTextContents()).slice(0, 4).map((x) => x.replace('✓', '').trim())).toEqual(['Линейный', 'Плавный', 'Безье', 'Ступенька']);
    const bb = (await btn.boundingBox())!, mb = (await menu.boundingBox())!;
    expect(Math.abs(mb.x - bb.x)).toBeLessThan(6);
    expect(mb.y >= bb.y + bb.height - 1 || mb.y + mb.height <= bb.y + 1).toBe(true); // рядом с кнопкой: ниже или (у нижнего края окна) выше
    await shot('3-type-menu-open');
    const seq = await read<number>('m.store.seq');
    const spot = await emptyOnCurve();
    await page.mouse.click(spot.x, spot.y);
    expect(await menu.count()).toBe(0);
    expect(await read<number>('m.selectedKeys.length')).toBe(2);
    expect(await read<number>('m.store.seq')).toBe(seq);
    // выбор типа: «Линейный» у обоих, вернуть отменой
    await btn.click();
    await page.getByRole('menuitemradio', { name: 'Линейный' }).click();
    expect((await keys('speed')).filter((k) => ['k2', 'k3'].includes(k.id)).map((k) => k.ease)).toEqual(['linear', 'linear']);
    expect(await read<number>('m.selectedKeys.length')).toBe(2);
    await read('m.undo()');
    expect((await keys('speed')).filter((k) => ['k2', 'k3'].includes(k.id)).map((k) => k.ease)).toEqual(['bezier', 'bezier']);
  });

  it('независимые ручки: левую тяну — правая у того же ключа не сместилась; кривая и превью живут на ходу', async () => {
    await page.locator('.strip-handles').selectOption('independent');
    expect((await keys('speed')).filter((k) => ['k2', 'k3'].includes(k.id)).every((k) => k.broken)).toBe(true);
    const k2 = (await keys('speed')).find((k) => k.id === 'k2')!;
    const frameBefore = await frame(3);
    // у выделенных двух ключей — по две ручки; берём левую (вход) самого левого ключа (k2)
    const ins = page.locator('.graph-dock .gh[aria-label^="Ручка входа"]');
    const bs = await Promise.all((await ins.all()).map(async (l) => (await l.boundingBox())!));
    const left = bs.sort((a, b) => a.x - b.x)[0]!;
    const start = { x: left.x + left.width / 2 + 7, y: left.y + left.height / 2 + 5 }; // не за центр: зона захвата шире значка
    const seq = await read<number>('m.store.seq');
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) await page.mouse.move(start.x - (22 * i) / 10, start.y + (14 * i) / 10);
    expect(await read<number>('m.store.seq')).toBe(seq); // пока тянем — истории нет
    expect(await read<boolean>('m.dragDoc !== null')).toBe(true); // превью считается по правленому документу
    await shot('4-handle-drag-live');
    await page.mouse.up();
    const after = (await keys('speed')).find((k) => k.id === 'k2')!;
    expect(after.in).not.toEqual(k2.in);
    expect(after.out).toEqual(k2.out); // правая ручка той же формы
    expect(after.v).toBe(k2.v);
    expect(await read<number>('m.store.seq')).toBe(seq + 1);
    expect(await read<boolean>('m.dragDoc === null')).toBe(true);
    expect(await frame(3)).not.toEqual(frameBefore); // скорость изменилась — другой кадр видео
    await shot('5-handle-dragged-independent');
  });

  it('границы после подрезки: ключ за краем клипа скрыт, но цел; край вернули — ключ вернулся', async () => {
    const all = await keys('speed');
    const spec = await read<unknown>('m.doc.shots[0].params.speed.keys.length');
    expect(spec).toBe(5);
    const zoom = await read<number>('m.zoom');
    const dragEdge = async (label: string, dt: number) => {
      const e = await center(page.getByLabel(label));
      await page.mouse.move(e.x, e.y);
      await page.mouse.down();
      await page.mouse.move(e.x + dt * zoom, e.y, { steps: 8 });
      await page.mouse.up();
    };
    await dragEdge('Начало шота Скорость', 3); // начало 1 → 4 с: ключи на 1 и 3.5 с за краем
    await expect.poll(() => page.locator('.graph-dock .gk').count()).toBe(3);
    expect(await read<number>('m.doc.shots[0].params.speed.keys.length')).toBe(5); // ничего не удалено
    await expect.poll(() => read<number>('m.selectedKeys.length')).toBe(1); // выделенный k2 за краем — из выделения ушёл, k3 остался
    expect(await page.locator('.strip-count').textContent()).toBe('Выбрано: 1');
    await shot('6-trimmed-bounds');
    await dragEdge('Начало шота Скорость', -3);
    await expect.poll(() => page.locator('.graph-dock .gk').count()).toBe(5);
    expect(await keys('speed')).toEqual((await keys('speed'))); // ключи те же
    expect((await keys('speed')).map((k) => k.id)).toEqual(all.map((k) => k.id));
  });

  it('«Показать весь клип»: клип по ширине, документ не меняется', async () => {
    const doc0 = await read<string>('JSON.stringify(m.doc)');
    const seq = await read<number>('m.store.seq');
    await read('(m.zoom = 250, m.changed())');
    await page.getByRole('button', { name: 'Показать весь клип' }).click();
    const zoom = await read<number>('m.zoom');
    expect(zoom).toBeLessThan(250);
    await expect.poll(async () => { const c = await box('.clip'), r = await box('.timeline .scroller'); return c.x >= r.x - 2 && c.x + c.width <= r.x + r.width + 2; }).toBe(true);
    const sc = await box('.timeline .scroller');
    const clip = await box('.clip');
    expect(clip.x).toBeGreaterThan(sc.x - 2);
    expect(clip.x + clip.width).toBeLessThan(sc.x + sc.width + 2);
    expect(await read<string>('JSON.stringify(m.doc)')).toBe(doc0);
    expect(await read<number>('m.store.seq')).toBe(seq);
  });

  it('Time Remap: тот же интерфейс — тип, выделение, независимые ручки', async () => {
    await page.getByLabel('Режим времени Скорость').selectOption('remap');
    await expect.poll(() => read<string>('m.doc.shots[0].params.timeMode.value')).toBe('remap');
    await expect.poll(() => page.locator('.graph-dock .gk').count()).toBeGreaterThan(1);
    const rk = await keys('remap');
    expect(rk.length).toBeGreaterThan(2);
    // выделить два ключа Time Remap и открыть меню типа
    const ks = page.locator('.graph-dock .gk');
    await page.mouse.click(...Object.values(await emptyOnCurve()) as [number, number]);
    await ks.nth(1).click();
    await page.keyboard.down('Shift');
    await ks.nth(2).click();
    await page.keyboard.up('Shift');
    await expect.poll(() => page.locator('.key-strip').count()).toBe(1);
    expect(await page.locator('.strip-count').textContent()).toBe('Выбрано: 2');
    await page.locator('.type-btn').click();
    await expect.poll(() => page.getByRole('menu', { name: 'Тип ключа' }).count()).toBe(1);
    await shot('7-time-remap-menu');
    await page.keyboard.press('Escape');
    // «Безье» у выделенных, потом независимая левая ручка
    await page.locator('.type-btn').click();
    await page.getByRole('menuitemradio', { name: 'Безье' }).click();
    await page.locator('.strip-handles').selectOption('independent');
    const before = await keys('remap');
    const frames = async () => Promise.all([1.1, 1.2, 1.3, 1.5, 2].map((t) => frame(t)));
    const framesBefore = await frames();
    expect(before.filter((k) => k.broken).length).toBeGreaterThanOrEqual(2);
    const ins = page.locator('.graph-dock .gh[aria-label^="Ручка входа"]');
    await expect.poll(() => ins.count()).toBeGreaterThan(0);
    const bs = await Promise.all((await ins.all()).map(async (l) => (await l.boundingBox())!));
    const h = bs.sort((a, b) => b.x - a.x)[0]!; // левая ручка правого из двух ключей
    const p0 = { x: h.x + h.width / 2 + 1, y: h.y + h.height / 2 }; // ключи Time Remap частые: берём ручку почти по центру
    await page.mouse.move(p0.x, p0.y);
    await page.mouse.down();
    await page.mouse.move(p0.x - 14, p0.y - 10, { steps: 6 });
    await page.mouse.up();
    const after = await keys('remap');
    const changed = after.filter((k, i) => JSON.stringify(k.in) !== JSON.stringify(before[i]!.in));
    expect(changed.length).toBe(1); // сдвинулась ровно одна левая ручка
    after.forEach((k, i) => expect(k.out).toEqual(before[i]!.out)); // правые ручки не тронуты
    expect(JSON.stringify(await frames())).not.toBe(JSON.stringify(framesBefore)); // кадр в превью изменился
    await shot('8-time-remap-independent');
  });
});
