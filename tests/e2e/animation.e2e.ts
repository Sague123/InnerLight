import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { Store } from '../../src/core/store.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch } from './launch.js';

let app: ElectronApplication;
let page: Page;
let dir: string;
const model = <T,>(body: string) => page.evaluate(`((m) => { ${body} })(window.__innerlight)`) as Promise<T>;
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
const graph = () => page.getByRole('region', { name: 'Graph editor', exact: true });
const keyTimes = () => model<number[][]>('return m.doc.shots[0].layers.slice(0, 3).map((layer) => layer.params.scale.keys.map((key) => key.time.s));');
const undo = async () => {
  await page.getByRole('button', { name: 'Отменить', exact: true }).click();
};
const reasonCount = () => model<number>('return m.store.history.length;');

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'innerlight-animation-'));
  const st = new Store(createProject({ duration: 12, w: 640, h: 360 }));
  const result = st.dispatch({ author: 'user', commands: [
    ...[0, 1, 2].flatMap((index) => {
      const shot = `s${index}`;
      return [
        { type: 'add_shot', id: shot, name: `Клип ${index + 1}`, start: { s: index * 4 }, end: { s: index * 4 + 4 }, camera: false },
        ...Array.from({ length: index === 0 ? 8 : 1 }, (_, i) => ({
          type: 'add_layer', shot, layer: { id: `layer${index}n${i}`, type: 'text3d', name: `Слой ${i + 1}` },
        })),
        ...Array.from({ length: index === 0 ? 3 : 1 }, (_, i) => ({
          type: 'set_keys', target: `shots/${shot}/layers/layer${index}n${i}/params/scale`,
          keys: Array.from({ length: index === 0 ? 10 : 2 }, (_, k) => ({
            time: { s: index * 4 + 0.5 + k / 4 }, v: 1 + i * 2 + k / 20, ease: 'linear',
          })),
        })),
      ];
    }),
  ] as never });
  expect(result.ok, result.ok ? '' : result.error.message).toBe(true);
  await saveProject(dir, st.doc, 0);
  ({ app, page } = await launch(dir));
  await page.getByRole('button', { name: 'Развернуть кривые Клип 1', exact: true }).waitFor();
}, 120000);

afterAll(async () => {
  await app?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

it('редактирует скорость и Time Remap под клипом, а масштаб — на общей линии трёх клипов', async () => {
  await model('m.zoom = 55; m.changed();');
  const expand = page.getByRole('button', { name: 'Развернуть кривые Клип 1', exact: true });
  await expand.click();
  const clip = page.locator('.timeline .clip', { hasText: 'Клип 1' }).first();
  const width = (await clip.boundingBox())!.width;
  const V = 'shots/s0/params/speed', line = (p: string) => page.locator(`.names [data-row="${p}"]`), dock = page.locator('.graph-dock');
  const speed = line(V);
  // пустой линии скорости на таймлайне нет: строка появляется, когда у скорости есть ключ
  expect(await speed.count()).toBe(0);
  // первый ключ скорости ставится ромбом в инспекторе (клип выделен щелчком)
  await clip.click({ position: { x: 35, y: 12 } });
  await model('m.seek(1);');
  await page.locator('[data-path="shots/s0/params/speed"]').getByRole('button', { name: 'Поставить ключ', exact: true }).click();
  expect(await model<number>('return m.doc.shots[0].params.speed.keys.length;')).toBe(1);
  await speed.waitFor(); // после ключа под клипом появилась строка «Скорость»
  await speed.click({ position: { x: 90, y: 11 } });
  await page.keyboard.press('g');
  const speedKey = dock.getByRole('button', { name: 'Ключ на графике Клип 1 · Скорость', exact: true });
  expect(await speedKey.count()).toBe(1);
  const key = (await speedKey.boundingBox())!;
  await page.mouse.move(key.x + key.width / 2, key.y + key.height / 2);
  await page.mouse.down();
  await page.mouse.move(key.x + key.width / 2 + 20, key.y + key.height / 2 - 12, { steps: 6 });
  await page.mouse.up();
  expect(await model<number>('return m.doc.shots[0].params.speed.keys[0].v;')).toBeGreaterThan(100);
  const originalSpan = await model('return [m.doc.shots[0].start, m.doc.shots[0].end, m.zoom];');
  const grip = page.getByRole('separator', { name: 'Высота графика' });
  const box = (await grip.boundingBox())!;
  const originalHeight = (await dock.boundingBox())!.height;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 25, { steps: 5 });
  await page.mouse.up();
  expect((await dock.boundingBox())!.height).toBe(originalHeight + 25);
  expect((await clip.boundingBox())!.width).toBe(width);
  expect(await model('return [m.doc.shots[0].start, m.doc.shots[0].end, m.zoom];')).toEqual(originalSpan);
  // «Скорость» → Time Remap: график переходит на новую кривую сам
  await page.getByRole('combobox', { name: 'Режим времени Клип 1', exact: true }).selectOption('remap');
  await expect.poll(() => model<string>('return m.graphPath;')).toBe('shots/s0/params/remap');
  const remapKeys = await model<number>('return m.doc.shots[0].params.remap.keys.length;');
  await dock.locator('.scroller').dblclick({ position: { x: 100, y: 45 } });
  expect(await model<number>('return m.doc.shots[0].params.remap.keys.length;')).toBe(remapKeys + 1);
  const focus = page.getByRole('button', { name: 'Фокус Velocity' });
  const normalHeight = (await dock.boundingBox())!.height;
  await focus.click();
  expect((await dock.boundingBox())!.height).toBeGreaterThan(normalHeight);
  const secondClip = page.locator('.timeline .clip', { hasText: 'Клип 2' }).first();
  await secondClip.click({ position: { x: 35, y: 12 } });
  await expect.poll(() => dock.locator('[data-curve]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.curve))).toEqual(['shots/s1/params/speed']);
  expect(await focus.getAttribute('aria-pressed')).toBe('true');
  await page.keyboard.press('Escape');
  expect(await focus.getAttribute('aria-pressed')).toBe('false');
  // после фокуса — прежняя высота и прежняя кривая
  expect((await dock.boundingBox())!.height).toBe(normalHeight);
  expect(await model<string>('return m.graphPath;')).toBe('shots/s0/params/remap');
  await page.keyboard.press('g');
  await page.getByRole('button', { name: 'Свернуть кривые Клип 1', exact: true }).click();
  await page.getByRole('combobox', { name: /Линия параметра/ }).selectOption('scale:number');
  for (const [i, label] of ['Клип 1', 'Клип 2', 'Клип 3'].entries()) {
    const lane = page.locator(`.inline-curve[aria-label="${label} · Масштаб · линия дорожки"]`);
    const count = await model<number>(`return m.doc.shots[${i}].layers[0].params.scale.keys.length;`);
    await lane.dblclick({ position: { x: 160, y: 30 } });
    expect(await model<number>(`return m.doc.shots[${i}].layers[0].params.scale.keys.length;`)).toBe(count + 1);
    await undo();
    expect(await model<number>(`return m.doc.shots[${i}].layers[0].params.scale.keys.length;`)).toBe(count);
  }
}, 120000);

it('рамкой выбирает 30 ключей трёх слоёв и отменяет каждую групповую операцию одним Undo', async () => {
  await model("m.setMode('scene'); m.seek(0.1); m.openGraph('shots/s0/layers/layer0n0/params/scale'); m.closeGraphDock(); m.openPanel('graph'); m.zoom = 100; m.changed();");
  const add = graph().getByRole('combobox', { name: 'Добавить кривую' });
  for (const i of [1, 2]) await add.selectOption(`shots/s0/layers/layer0n${i}/params/scale`);
  const keys = graph().getByRole('button', { name: /^Ключ на графике/ });
  expect(await keys.count()).toBe(30);
  const boxes = await Promise.all((await keys.all()).map((key) => key.boundingBox()));
  const bg = (await graph().locator('.scroller').boundingBox())!;
  const right = Math.max(...boxes.map((b) => b!.x + b!.width)) + 8;
  await page.mouse.move(bg.x + 8, bg.y + 27);
  await page.mouse.down();
  await page.mouse.move(right, bg.y + bg.height - 5, { steps: 10 });
  await page.mouse.up();
  expect(await graph().locator('.gk[aria-pressed="true"]').count()).toBe(30);
  const operations = graph().getByRole('combobox', { name: 'Операции с ключами' });
  const before = await keyTimes();
  const history = await reasonCount();
  await operations.selectOption('scale');
  await page.getByRole('dialog', { name: 'Растянуть ключи, ×' }).getByRole('button', { name: 'Применить' }).click();
  const scaled = before.map((times) => times.map((time) => 0.5 + (time - 0.5) * 2));
  expect(await keyTimes()).toEqual(scaled);
  expect(await reasonCount()).toBe(history + 1);

  await operations.selectOption('reverse');
  expect(await model<number>('return m.doc.shots[0].layers[0].params.scale.keys[0].v;')).toBe(1.45);
  expect(await reasonCount()).toBe(history + 2);
  await operations.selectOption('repeat');
  await page.getByRole('dialog', { name: 'Цикл ключей, ×' }).getByRole('button', { name: 'Применить' }).click();
  expect((await keyTimes()).map((times) => times.length)).toEqual([40, 40, 40]);
  expect(await reasonCount()).toBe(history + 3);

  await undo();
  expect(await keyTimes()).toEqual(scaled);
  await undo();
  expect(await model<number>('return m.doc.shots[0].layers[0].params.scale.keys[0].v;')).toBe(1);
  await undo();
  expect(await keyTimes()).toEqual(before);
  expect(await reasonCount()).toBe(history);
}, 120000);

it('инспектор переходит по ключам и вставляет анимацию в пять выделенных слоёв одной транзакцией', async () => {
  await model("m.select({kind: 'layer', shot: 's0', id: 'layer0n0'}); m.seek(0.6);");
  const scale = page.locator('[data-path="shots/s0/layers/layer0n0/params/scale"]');
  await scale.getByRole('button', { name: 'Предыдущий ключ · Масштаб' }).click();
  expect(await model<number>('return m.time;')).toBeCloseTo(0.5);
  await scale.getByRole('button', { name: 'Следующий ключ · Масштаб' }).click();
  expect(await model<number>('return m.time;')).toBeCloseTo(0.75);
  await scale.getByRole('button', { name: 'Меню параметра Масштаб' }).click();
  await scale.getByRole('menuitem', { name: 'Копировать анимацию', exact: true }).click();
  const targets = ['Слой 4', 'Слой 5', 'Слой 6', 'Слой 7', 'Слой 8'];
  for (const [i, name] of targets.entries()) {
    await page.locator('.layers').getByText(name, { exact: true }).click({ modifiers: i ? [mod] : [] });
  }
  expect(await model('return m.selectedLayers.length;')).toBe(5);
  const history = await reasonCount();
  await page.getByRole('combobox', { name: 'Буфер параметров' }).selectOption('paste');
  const copied = () => model('return m.doc.shots[0].layers.slice(3).map((layer) => layer.params.scale?.keys.length ?? 0);');
  expect(await copied()).toEqual([10, 10, 10, 10, 10]);
  expect(await reasonCount()).toBe(history + 1);
  await undo();
  expect(await copied()).toEqual([0, 0, 0, 0, 0]);
}, 120000);
