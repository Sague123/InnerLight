/**
 * Scene Tools в собранном приложении: фигуры в «+ Слой» (каждая действительно рисуется), компактный список слоёв
 * с именами и быстрыми действиями, выбор слоя-источника частиц по имени, необрезанные XYZ, точный HEX/RGB,
 * кольцевой эмиттер с вихрем. Снимки — test-results/scene-tools-*.png.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { saveProject } from '../../src/node/project-file.js';
import { demoStore } from './demo-project.js';
import { launch, out, webglOk } from './launch.js';

let app: ElectronApplication, page: Page, dir: string, gl = true;
const M = <T,>(body: string) => page.evaluate(`(async (m) => { ${body} })(window.__innerlight)`) as Promise<T>;
const layers = () => M<{ id: string; type: string; name: string; enabled: boolean; params: Record<string, { value: unknown }> }[]>(`return structuredClone(m.doc.shots[0].layers);`);
const frame = () => page.evaluate('window.__frame(1, 320)') as Promise<string>;
const panel = () => page.locator('.layers');
const row = (name: string) => panel().locator('.item', { has: page.locator('.lname', { hasText: new RegExp(`^${name}$`) }) });
const insp = () => page.locator('.insp');
const size = async (w: number, h: number) => {
  await app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0]!.setContentSize(s[0]!, s[1]!), [w, h]);
  await page.waitForTimeout(600);
};
const snap = async (name: string, park = true) => { if (park) await page.mouse.move(5, 5); await page.waitForTimeout(300); await page.screenshot({ path: path.join(out, `scene-tools-${name}.png`) }); };
const openAdd = () => panel().getByRole('button', { name: 'Добавить слой' }).click();
const dialog = () => page.getByRole('dialog', { name: 'Добавить слой' });

/** Число в числовых полях (XYZ, R G B и остальных) помещается целиком, инспектор не прокручивается вбок. */
async function fieldsFit() {
  const clipped = await insp().locator('.prow .nf input').evaluateAll((all) => (all as HTMLInputElement[]).filter((i) => {
    const c = i.ownerDocument.createElement('canvas').getContext('2d')!;
    const s = getComputedStyle(i);
    c.font = `${s.fontSize} ${s.fontFamily}`;
    return i.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight) < c.measureText(i.value).width;
  }).map((i) => `${i.getAttribute('aria-label')}=${i.value} (${i.clientWidth}px)`));
  expect(clipped).toEqual([]);
  expect(await insp().locator('.prow .vec input').count()).toBeGreaterThan(0);
  expect(await insp().evaluate((root) => [...root.querySelectorAll('*')].filter((e) => e.scrollWidth > e.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(e).overflowX)).length + (root.scrollWidth > root.clientWidth + 1 ? 1 : 0))).toBe(0);
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight scene tools '));
  const st = demoStore();
  const r = st.dispatch({ author: 'user', commands: [
    // длинное имя, второй текст и группа — для списка слоёв и выбора источника
    { type: 'add_layer', shot: 'a', layer: { id: 'text2', type: 'text2d', name: 'Подпись под заголовком', params: { text: 'ПОДПИСЬ', size: 90, position: [0, -260, 0] } } },
    { type: 'add_layer', shot: 'a', layer: { id: 'rig', type: 'null', name: 'Опора света' } },
    { type: 'set_layer', shot: 'a', layer: 'key', parent: 'rig' },
    { type: 'set_param', target: 'shots/a/layers/title/params/position', value: [-1.25, 0.375, -10.5] },
  ] as never });
  if (!r.ok) throw new Error(r.error.message);
  await saveProject(dir, st.doc, 0);
  await fs.mkdir(out, { recursive: true });
  ({ app, page } = await launch(dir));
  gl = await webglOk(page);
  await size(1440, 900);
  await M(`m.setWorkspace('Сцена'); m.seek(1); m.select({ kind: 'layer', shot: 'a', id: 'title' });`);
});

afterAll(async () => {
  await app?.close();
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
});

describe('Scene Tools', () => {
  it('«+ Слой»: все фигуры 2D и в 3D-сцене — добавляются нужного вида и меняют кадр; Undo возвращает', async () => {
    await openAdd();
    const values = await dialog().locator('.pick-tiles [role=option]').evaluateAll((b) => b.map((x) => x.getAttribute('data-value')!));
    expect(values).toEqual(['shape', 'shape:roundRect', 'shape:ellipse', 'shape:polygon', 'shape:star', 'shape:line', 'solid',
      'shape3d:rect', 'shape3d:roundRect', 'shape3d:ellipse', 'shape3d:polygon', 'shape3d:star', 'shape3d:line']);
    await snap('add-menu', false);
    await page.keyboard.press('Escape');
    // чистый кадр: только камера и фон, без поста — фигуру видно такой, какая она есть (bloom демо её засвечивает)
    await M(`const s = m.doc.shots[0]; m.dispatch([...s.layers.filter((l) => l.type !== 'camera' && l.type !== 'environment').map((l) => ({ type: 'set_layer', shot: 'a', layer: l.id, enabled: false })), ...s.post.map((i) => ({ type: 'remove_stack', target: 'shots/a', item: i.id }))]);`);
    const count = (await layers()).length;
    for (const value of values) {
      const before = gl ? await frame() : '';
      await openAdd();
      await dialog().locator(`[data-value="${value}"]`).click();
      const added = (await layers()).at(-1)!;
      expect((await layers()).length, value).toBe(count + 1);
      expect(added.type, value).toBe(value === 'solid' ? 'solid' : 'shape');
      if (value !== 'solid') expect(added.params.kind?.value ?? 'rect', value).toBe(value.split(':')[1] ?? 'rect');
      expect(added.params.space?.value ?? 'frame', value).toBe(value.startsWith('shape3d') ? 'scene' : 'frame');
      if (gl) expect(await frame() !== before, `${value} не нарисовался`).toBe(true);
      if (value === 'shape3d:star') await snap('3d-star');
      if (value === 'shape:ellipse') await snap('2d-ellipse');
      await M(`m.undo();`);
      expect((await layers()).length).toBe(count);
    }
    await M(`m.undo(); m.select({ kind: 'layer', shot: 'a', id: 'title' });`);
    expect((await layers()).every((l) => l.enabled)).toBe(true);
  }, 180000);

  it('список слоёв: имена видны и в узком окне; быстрые переименовать, дублировать, скрыть; группа — отступом', async () => {
    await size(1100, 720);
    await M(`m.select({ kind: 'layer', shot: 'a', id: 'title' });`);
    const widths = await panel().locator('.lname').evaluateAll((all) => all.map((e) => Math.round(e.getBoundingClientRect().width)));
    expect(widths.length).toBeGreaterThanOrEqual(7);
    expect(Math.min(...widths)).toBeGreaterThan(60);
    expect(await row('Ключевой').getAttribute('data-depth')).toBe('1');
    await snap('list-1100');

    await row('Фон').hover();
    await snap('list-hover', false);
    await row('Фон').getByRole('button', { name: 'Переименовать' }).click();
    await panel().getByRole('textbox', { name: 'Имя слоя' }).fill('Задник');
    await page.keyboard.press('Enter');
    expect((await layers()).find((l) => l.id === 'bg')!.name).toBe('Задник');

    // Escape отменяет переименование
    await row('Задник').hover();
    await row('Задник').getByRole('button', { name: 'Переименовать' }).click();
    await panel().getByRole('textbox', { name: 'Имя слоя' }).fill('Нет');
    await page.keyboard.press('Escape');
    expect((await layers()).find((l) => l.id === 'bg')!.name).toBe('Задник');

    await row('Задник').hover();
    await row('Задник').getByRole('button', { name: 'Скрыть во вьюпорте' }).click();
    expect(await M<string[]>(`return [...m.hiddenLayers];`)).toEqual(['bg']);
    // скрытый остаётся отмеченным и без наведения, там же возвращается
    await page.mouse.move(5, 5);
    await row('Задник').locator('.tools.state').getByRole('button', { name: 'Скрыть во вьюпорте' }).click();
    expect(await M<string[]>(`return [...m.hiddenLayers];`)).toEqual([]);

    const n = (await layers()).length;
    await row('Заголовок').getByRole('button', { name: 'Дублировать' }).click();
    expect((await layers()).length).toBe(n + 1);
    await M(`m.undo();`);
    await size(1440, 900);
  });

  it('источник частиц выбирается по имени слоя, в проект пишется id', async () => {
    await M(`m.select({ kind: 'layer', shot: 'a', id: 'dissolve' });`);
    const pick = insp().getByRole('combobox', { name: 'Слой-источник' });
    if (!(await pick.isVisible())) await insp().getByText('Форма', { exact: true }).first().click();
    expect(await pick.locator('option').allTextContents()).toEqual(['Авто: Заголовок', 'Заголовок · 3D', 'Подпись под заголовком · 2D']);
    const source = () => M<string>(`return m.doc.shots[0].layers.find((l) => l.id === 'dissolve').stack.find((i) => i.type === 'shape').params.source.value;`);
    await pick.selectOption({ label: 'Подпись под заголовком · 2D' });
    expect(await source()).toBe('text2');
    await fieldsFit();
    await snap('particle-source');
    await M(`m.undo();`);
    expect(await source()).toBe('title');
    // значение именем (так тоже считает симуляция) показывается выбранным слоем и само не переписывается
    await M(`const l = m.doc.shots[0].layers.find((x) => x.id === 'dissolve'); m.dispatch([{ type: 'set_param', target: 'shots/a/layers/dissolve/stack/' + l.stack.find((i) => i.type === 'shape').id + '/params/source', value: 'Заголовок' }]);`);
    expect(await pick.inputValue()).toBe('title');
    expect(await source()).toBe('Заголовок');
    await M(`m.undo();`);
  });

  it('XYZ помещаются в поля; цвет вводится как HEX и RGB одной записью истории', async () => {
    await M(`m.select({ kind: 'layer', shot: 'a', id: 'title' });`);
    await fieldsFit();
    const color = () => M<string>(`return m.doc.shots[0].layers.find((l) => l.id === 'title').params.color.value;`);
    const hex = insp().getByRole('textbox', { name: 'HEX: Цвет' });
    expect(await hex.inputValue()).toBe('#FFE2C4');
    const seq = () => M<number>(`return m.store.seq;`);
    const s0 = await seq();
    await hex.fill('#12');
    expect(await hex.getAttribute('aria-invalid')).toBe('true');
    await page.keyboard.press('Enter');
    expect(await color()).toBe('#FFE2C4');
    expect(await seq()).toBe(s0);
    await hex.fill('0af');
    await page.keyboard.press('Enter');
    expect(await color()).toBe('#00AAFF');
    await insp().getByRole('button', { name: 'RGB: Цвет' }).click();
    const g = insp().getByRole('spinbutton', { name: 'G: Цвет' });
    expect(await g.inputValue()).toBe('170');
    await g.fill('64');
    await g.press('Enter');
    expect(await color()).toBe('#0040FF');
    expect(await hex.inputValue()).toBe('#0040FF');
    expect(await seq()).toBe(s0 + 2);
    await snap('color-xyz-1440');
    await size(1100, 720);
    await fieldsFit();
    for (const name of ['Название слоя', 'Текст']) expect((await insp().getByRole('textbox', { name, exact: true }).first().boundingBox())!.width, name).toBeGreaterThan(120);
    const box = (await insp().boundingBox())!;
    for (const el of await insp().locator('.cf input, .cf button').all()) {
      const r = (await el.boundingBox())!;
      expect(r.x + r.width).toBeLessThanOrEqual(box.x + box.width + 1);
    }
    await snap('color-xyz-1100');
    await size(1440, 900);
    await M(`m.undo(); m.undo();`);
    expect(await color()).toBe('#FFE2C4');
  });

  it('кольцевой эмиттер с вихрем: выбирается в инспекторе и рисуется', async () => {
    await M(`m.dispatch([{ type: 'add_layer', shot: 'a', layer: { id: 'ring', type: 'emitter', name: 'Кольцо' } }, ...[
      { type: 'spawnRate', params: { rate: 1500 } }, { type: 'shape', params: { kind: 'sphere', size: [2.6, 1.6, 1] } },
      { type: 'init', params: { life: 1.2, speed: 0, size: 0.025, color: '#7FD4FF' } }, { type: 'overLife', params: { sizeEnd: 0.2 } },
    ].map((item) => ({ type: 'add_stack', target: 'shots/a/layers/ring', item }))]); m.select({ kind: 'layer', shot: 'a', id: 'ring' }); m.seek(2);`);
    const kind = insp().getByRole('combobox', { name: 'Форма' });
    if (!(await kind.isVisible())) await insp().getByText('Форма', { exact: true }).first().click();
    const sphere = gl ? await frame() : '';
    await kind.selectOption({ label: 'Кольцо' });
    const ring = gl ? await frame() : '';
    await M(`const l = m.doc.shots[0].layers.find((x) => x.id === 'ring'); m.dispatch([{ type: 'set_param', target: 'shots/a/layers/ring/stack/' + l.stack.find((i) => i.type === 'init').id + '/params/tangent', value: 1.5 }]);`);
    if (gl) { expect(ring).not.toBe(sphere); expect(await frame()).not.toBe(ring); }
    await snap('ring-vortex');
  });
});
