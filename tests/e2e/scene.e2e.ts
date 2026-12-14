/**
 * Сквозной тест «Сцены»: слои, меню параметра, поведения, выражения, ключи на таймлайне слоёв,
 * graph editor, палитра Mod+K, виды, гизмо (через модель), перетаскивание краёв шота в «Монтаже».
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { launch, out, webglOk } from './launch.js';
import { saveProject } from '../../src/node/project-file.js';
import { demoStore } from './demo-project.js';

let gl = true;
let app: ElectronApplication, page: Page, dir: string;
const M = <T,>(body: string) => page.evaluate(`(async (m) => { ${body} })(window.__innerlight)`) as Promise<T>;
const shot = (name: string) => page.screenshot({ path: path.join(out, `${name}.png`) });

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight scene '));
  await saveProject(dir, demoStore().doc, 0);
  await fs.mkdir(out, { recursive: true });
  ({ app, page } = await launch(dir));
  gl = await webglOk(page);
  await M(`m.seek(2);`);
});

afterAll(async () => {
  await app?.close();
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
});

describe('сцена', () => {
  it('Tab открывает «Сцену»: слои шота под плейхедом и таймлайн слоёв', async () => {
    await page.locator('.viewport').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('Tab');
    expect(await M<string>(`return m.mode;`)).toBe('scene');
    const names = await page.locator('.layers .lname').allTextContents();
    expect(names).toEqual(expect.arrayContaining(['Камера', 'Заголовок', 'Ключевой']));
    expect(await page.locator('.timeline.scene .n-layer').count()).toBe(names.length);
  });

  it('меню параметра: пульс на долю и выражение', async () => {
    await page.locator('.layers .item', { hasText: 'Заголовок' }).click();
    await page.getByRole('button', { name: 'Меню параметра Масштаб' }).click();
    await page.getByRole('menuitem', { name: '∿ Пульс на долю' }).click();
    expect(await M<number>(`return m.doc.shots[0].layers.find((l) => l.id === 'title').params.scale.behaviors.length;`)).toBe(1);
    await page.getByRole('button', { name: 'Меню параметра Масштаб' }).click();
    await page.getByRole('menuitem', { name: 'ƒ Выражение…' }).click();
    const ta = page.getByRole('textbox', { name: 'Выражение' });
    await ta.fill('value * (1 + kick(0.2)');
    await expect.poll(() => page.locator('.expr .err').textContent()).toMatch(/ожидалось/);
    await ta.fill('value * 1.25');
    await page.locator('.expr').getByRole('button', { name: 'Применить' }).click();
    expect(await M<string>(`return m.doc.shots[0].layers.find((l) => l.id === 'title').params.scale.expr;`)).toBe('value * 1.25');
    await shot('scene-inspector');
  });

  it('ключ камеры перетаскивается по таймлайну слоёв и остаётся на долях', async () => {
    const cam = await M<string>(`return m.doc.shots[0].layers.find((l) => l.type === 'camera').id;`);
    await page.locator('.timeline.scene .n-layer', { hasText: 'Камера' }).click();
    const key = page.getByRole('button', { name: 'Ключ Позиция' }).nth(1);
    const box = (await key.boundingBox())!;
    const zoom = await M<number>(`return m.zoom;`);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 - zoom * 0.5, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
    const keys = await M<{ time: unknown }[]>(`return m.doc.shots[0].layers.find((l) => l.id === '${cam}').params.position.keys;`);
    expect(keys[1]!.time).toEqual({ beat: 7 }); // было 8, сдвиг на полсекунды = одна доля при 120 BPM
  });

  it('graph editor: двойной клик по параметру, перетаскивание ключа по значению', async () => {
    await page.locator('.timeline.scene .n-param', { hasText: 'Позиция' }).dblclick();
    expect(await M<boolean>(`return m.graphOpen;`)).toBe(true);
    const handles = page.locator('.gk');
    expect(await handles.count()).toBe(6); // 2 ключа × XYZ
    const z = handles.nth(5); // Z второго ключа
    const b = (await z.boundingBox())!;
    await page.mouse.move(b.x + 5, b.y + 5);
    await page.mouse.down();
    await page.mouse.move(b.x + 5, b.y + 45, { steps: 4 });
    await page.mouse.up();
    const v = await M<number[]>(`const c = m.doc.shots[0].layers.find((l) => l.type === 'camera'); return c.params.position.keys[1].v;`);
    expect(v[2]).toBeLessThan(4.5);
    await shot('scene-graph');
    await page.keyboard.press('g');
    expect(await M<boolean>(`return m.graphOpen;`)).toBe(false);
  });

  it('ключи: двойной клик — новый, рамка — выделение, Alt+→ — на кадр, копировать/вставить, ручки в graph editor', async () => {
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
    const cam = await M<string>(`return m.doc.shots[0].layers.find((l) => l.type === 'camera').id;`);
    const keysOf = () => M<{ id: string; t: number; ease: string }[]>(`const T = (r) => ('s' in r ? r.s : m.doc.grid.downbeat + r.beat * 60 / m.doc.grid.bpm); return m.doc.shots[0].layers.find((l) => l.id === '${cam}').params.position.keys.map((k) => ({ id: k.id, t: T(k.time), ease: k.ease }));`);
    const before = await keysOf();
    const row = page.locator('.timeline.scene .n-param', { hasText: 'Позиция' });
    const rb = (await row.boundingBox())!;
    const sc = (await page.locator('.timeline.scene .scroller').boundingBox())!;
    const { zoom, left } = await M<{ zoom: number; left: number }>(`return { zoom: m.zoom, left: document.querySelector('.timeline.scene .scroller').scrollLeft };`);
    const X = (t: number) => sc.x + t * zoom - left;
    // двойной клик между ключами — новый ключ
    const tNew = (before[0]!.t + before[1]!.t) / 2;
    await page.mouse.dblclick(X(tNew), rb.y + rb.height / 2);
    const after = await keysOf();
    expect(after).toHaveLength(before.length + 1);
    expect(await M<number>(`return m.selectedKeys.length;`)).toBe(1);
    // рамка по строке — все ключи позиции, кроме первого (он на самом краю); Shift+клик — добавить и его
    const sorted = [...after].sort((p, q) => p.t - q.t);
    await page.mouse.move((X(sorted[0]!.t) + X(sorted[1]!.t)) / 2, rb.y + 2);
    await page.mouse.down();
    await page.mouse.move(X(sorted.at(-1)!.t) + 12, rb.y + rb.height - 2, { steps: 5 });
    await page.mouse.up();
    expect(await M<number>(`return m.selectedKeys.length;`)).toBe(after.length - 1);
    await page.keyboard.down('Shift');
    await page.mouse.click(X(sorted[0]!.t) + 3, rb.y + 10.5);
    await page.keyboard.up('Shift');
    expect(await M<number>(`return m.selectedKeys.length;`)).toBe(after.length);
    // Alt+→ — все на кадр вперёд одной записью
    await page.keyboard.press('Alt+ArrowRight');
    const fps = await M<number>(`return m.doc.comp.fps;`);
    const nudged = await keysOf();
    nudged.forEach((k, i) => expect(k.t).toBeCloseTo(after[i]!.t + 1 / fps, 3));
    await M(`m.undo();`);
    // копировать и вставить в плейхед
    await page.keyboard.press(`${mod}+C`);
    await M(`m.seek(3);`);
    await page.keyboard.press(`${mod}+V`);
    expect(await keysOf()).toHaveLength(after.length * 2);
    await M(`m.undo();`);
    // graph editor: выделить средний ключ — видны ручки; тянем ручку выхода — отрезок «по ручкам»
    await row.dblclick();
    await page.keyboard.press('Escape');
    expect(await M<number>(`return m.selectedKeys.length;`)).toBe(0);
    const gb = (await page.locator('.gk').nth(3).boundingBox())!; // второй ключ, X
    await page.mouse.click(gb.x + gb.width / 2, gb.y + gb.height / 2);
    const out = page.getByRole('button', { name: 'Ручка выхода 0' }).first();
    await expect.poll(() => out.count()).toBe(1);
    const hb = (await out.boundingBox())!;
    await page.mouse.move(hb.x + 4, hb.y + 4);
    await page.mouse.down();
    await page.mouse.move(hb.x + 30, hb.y - 30, { steps: 4 });
    await page.mouse.up();
    const mid = (await keysOf()).find((k) => k.id === after[1]!.id)!;
    expect(mid.ease).toBe('bezier');
    await shot('scene-handles');
    await page.keyboard.press('g');
  });

  it('палитра Mod+K: вид сверху и bloom в пост — по названию', async () => {
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+K' : 'Control+K');
    await page.getByRole('textbox', { name: 'Что сделать?' }).fill('вид сверху');
    await page.keyboard.press('Enter');
    expect(await M<string>(`return m.view;`)).toBe('top');
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+K' : 'Control+K');
    await page.getByRole('textbox', { name: 'Что сделать?' }).fill('пост зерно');
    await page.keyboard.press('Enter');
    expect(await M<string[]>(`return m.doc.shots[0].post.map((p) => p.type);`)).toContain('grain');
    await page.keyboard.press('2');
    expect(await M<string>(`return m.view;`)).toBe('free');
    await page.waitForTimeout(300);
    await shot('scene-free');
    await page.keyboard.press('1');
  });

  it('гизмо: предпросмотр не пишет в историю, отпускание — одна запись', async () => {
    const seq = await M<number>(`return m.store.seq;`);
    await M(`m.select({ kind: 'layer', shot: 'a', id: 'key' }); m.previewParam('shots/a/layers/key/params/position', [0, 2, 3]);`);
    expect(await M<number>(`return m.store.seq;`)).toBe(seq);
    await M(`m.commitParam('shots/a/layers/key/params/position', [0, 2, 3], 'перемещение');`);
    expect(await M<number[]>(`return m.doc.shots[0].layers.find((l) => l.id === 'key').params.position.value;`)).toEqual([0, 2, 3]);
    expect(await M<null>(`return m.dragDoc;`)).toBeNull();
  });

  it('solo и видимость слоя', async () => {
    await page.locator('.layers .item', { hasText: 'Заголовок' }).getByRole('button', { name: 'Solo' }).click();
    expect(await M<string[]>(`return [...m.solo];`)).toEqual(['title']);
    await page.locator('.layers .item', { hasText: 'Заголовок' }).getByRole('button', { name: 'Solo' }).click();
    await page.locator('.layers .item', { hasText: 'Ключевой' }).getByRole('button', { name: 'Видимость' }).click();
    expect(await M<boolean>(`return m.doc.shots[0].layers.find((l) => l.id === 'key').enabled;`)).toBe(false);
    await M(`m.undo();`);
  });

  it('частицы: слой с рабочим набором модулей, порядок модулей меняется', async () => {
    await page.getByRole('button', { name: 'Добавить слой' }).click();
    await page.getByRole('option', { name: 'Частицы' }).click();
    const stack = await M<string[]>(`const s = m.selection; return m.doc.shots.find((x) => x.id === s.shot).layers.find((l) => l.id === s.id).stack.map((i) => i.type);`);
    expect(stack).toEqual(['spawnRate', 'shape', 'init', 'curl', 'overLife']);
    await page.getByRole('button', { name: 'Ниже в стеке' }).first().click();
    expect((await M<string[]>(`const s = m.selection; return m.doc.shots.find((x) => x.id === s.shot).layers.find((l) => l.id === s.id).stack.map((i) => i.type);`))[1]).toBe('spawnRate');
    if (gl) {
      await M(`m.seek(2.5); m.renderNow();`);
      await page.waitForTimeout(200);
      await shot('scene-particles');
    }
  });

  it('редактор частиц: окно, пресет, модуль встаёт в свой этап, окно таскается', async () => {
    const stackOf = `const s = m.selection; return m.doc.shots.find((x) => x.id === s.shot).layers.find((l) => l.id === s.id).stack.map((i) => i.type);`;
    await page.getByRole('button', { name: 'Редактор частиц…' }).click();
    const win = page.getByRole('dialog', { name: 'Редактор частиц' });
    await expect.poll(() => win.count()).toBe(1);
    await win.getByRole('button', { name: 'Пресет частиц' }).click();
    await page.getByRole('option', { name: 'Снег' }).click();
    expect(await M<string[]>(stackOf)).toEqual(['spawnRate', 'shape', 'init', 'gravity', 'curl', 'drag', 'overLife', 'render']);
    await win.getByRole('button', { name: 'Модуль: силы' }).click();
    await page.getByRole('option', { name: 'Притяжение' }).click();
    expect((await M<string[]>(stackOf))[6]).toBe('attract'); // после последней силы, до «Вида»
    await M(`m.undo(); m.undo();`);
    const head = (await win.locator('.floating-head').boundingBox())!;
    await page.mouse.move(head.x + 200, head.y + 10);
    await page.mouse.down();
    await page.mouse.move(head.x + 100, head.y + 60, { steps: 4 });
    await page.mouse.up();
    const moved = (await win.boundingBox())!;
    expect(Math.abs(moved.y - head.y - 50)).toBeLessThan(3);
    expect(await M<string>(`return localStorage.getItem('innerlight.particleWin');`)).toMatch(/"y":\d+/);
    if (gl) await shot('particle-editor');
    await win.getByRole('button', { name: 'Закрыть редактор частиц' }).click();
    expect(await win.count()).toBe(0);
  });

  it('«Монтаж»: край шота тянется и остаётся в долях', async () => {
    await page.keyboard.press('Tab');
    const edge = page.getByLabel('Конец шота Вступление');
    const b = (await edge.boundingBox())!;
    const zoom = await M<number>(`return m.zoom;`);
    await page.mouse.move(b.x + 3, b.y + 10);
    await page.mouse.down();
    await page.mouse.move(b.x + 3 - zoom * 1.0, b.y + 10, { steps: 5 });
    await page.mouse.up();
    expect(await M<unknown>(`return m.doc.shots[0].end;`)).toEqual({ beat: 6 });
    await shot('montage-edge');
  });
});
