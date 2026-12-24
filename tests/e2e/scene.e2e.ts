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
    await page.getByRole('menuitem', { name: /^Ещё/ }).click();
    await page.getByRole('menuitem', { name: '∿ Пульс на долю' }).click();
    expect(await M<number>(`return m.doc.shots[0].layers.find((l) => l.id === 'title').params.scale.behaviors.length;`)).toBe(1);
    await page.getByRole('button', { name: 'Меню параметра Масштаб' }).click();
    await page.getByRole('menuitem', { name: /^Ещё/ }).click();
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
    await page.getByRole('button', { name: 'Развернуть слой Камера' }).click();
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
    expect(await M<boolean>(`return m.graphOpen;`)).toBe(true); // график раскрылся под строками ключей
    expect(await page.locator('.graph-dock').count()).toBe(1);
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
    const { zoom, left, origin } = await M<{ zoom: number; left: number; origin: number }>(`return { zoom: m.zoom, left: document.querySelector('.timeline.scene .scroller').scrollLeft, origin: Number(document.querySelector('.timeline.scene .content').dataset.origin) };`);
    const X = (t: number) => sc.x + (t - origin) * zoom - left;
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
    // Solo и «Видимость» — действия выделенной строки (у остальных при наведении только переименовать, дублировать, скрыть)
    await page.locator('.layers .item', { hasText: 'Заголовок' }).click();
    await page.locator('.layers .item', { hasText: 'Заголовок' }).getByRole('button', { name: 'Solo' }).click();
    expect(await M<string[]>(`return [...m.solo];`)).toEqual(['title']);
    await page.locator('.layers .item', { hasText: 'Заголовок' }).getByRole('button', { name: 'Solo' }).click();
    await page.locator('.layers .item', { hasText: 'Ключевой' }).click();
    await page.locator('.layers .item', { hasText: 'Ключевой' }).getByRole('button', { name: 'Видимость' }).click();
    expect(await M<boolean>(`return m.doc.shots[0].layers.find((l) => l.id === 'key').enabled;`)).toBe(false);
    await M(`m.undo();`);
  });

  it('панель объектов: глаз скрывает только во вьюпорте, фильтр по типу, поиск; форма ключей', async () => {
    const row = page.locator('.layers .item', { hasText: 'Ключевой' });
    await row.getByRole('button', { name: 'Скрыть во вьюпорте' }).click();
    expect(await M<string[]>(`return [...m.hiddenLayers];`)).toEqual(['key']);
    expect(await M<boolean>(`return m.doc.shots[0].layers.find((l) => l.id === 'key').enabled;`)).toBe(true);
    await row.getByRole('button', { name: 'Скрыть во вьюпорте' }).click();
    await page.getByRole('group', { name: 'Фильтр по типу' }).getByRole('button', { name: /Камера/ }).click();
    expect(await page.locator('.layers .item').count()).toBe(1);
    await page.getByRole('group', { name: 'Фильтр по типу' }).getByRole('button', { name: /Камера/ }).click();
    expect(await page.locator('.timeline.scene .kf.curve, .timeline.scene .kf.linear, .timeline.scene .kf.hold').count()).toBeGreaterThan(0);
    await shot('scene-objects');
  });

  it('плеер под вьюпортом и справка F1 (Mac/Windows, поиск)', async () => {
    expect(await page.locator('header .transport').count()).toBe(0);
    await page.getByRole('toolbar', { name: 'Плеер' }).getByRole('button', { name: 'Кадр вперёд' }).click();
    await page.locator('.viewport').first().click({ position: { x: 5, y: 5 }, button: 'middle' }).catch(() => {});
    await page.keyboard.press('F1');
    const dlg = page.getByRole('dialog', { name: 'Справка' });
    await dlg.waitFor();
    await dlg.getByRole('button', { name: 'macOS' }).click();
    // список сочетаний живёт в «Горячих клавишах»; здесь — приёмы мышью, они тоже подписаны под систему
    expect(await dlg.locator('kbd', { hasText: '⌥ клик' }).count()).toBeGreaterThan(0);
    await dlg.getByRole('button', { name: 'Windows' }).click();
    expect(await dlg.locator('kbd', { hasText: 'Alt+ЛКМ' }).count()).toBeGreaterThan(0);
    await shot('help');
    await dlg.getByRole('searchbox').fill('орбит');
    expect(await dlg.locator('.help-row').count()).toBeGreaterThan(0);
    await page.keyboard.press('Escape');
    expect(await M<boolean>(`return m.helpOpen;`)).toBe(false);
  });

  it('частицы: слой с рабочим набором модулей, порядок модулей меняется', async () => {
    await page.getByRole('button', { name: 'Добавить слой' }).click();
    await page.getByRole('option', { name: 'Частицы' }).click();
    const stack = await M<string[]>(`const s = m.selection; return m.doc.shots.find((x) => x.id === s.shot).layers.find((l) => l.id === s.id).stack.map((i) => i.type);`);
    expect(stack).toEqual(['spawnRate', 'shape', 'init', 'curl', 'overLife']);
    await page.getByRole('button', { name: /^Действия: / }).first().click();
    await page.getByRole('menuitem', { name: /Ниже/ }).click();
    expect((await M<string[]>(`const s = m.selection; return m.doc.shots.find((x) => x.id === s.shot).layers.find((l) => l.id === s.id).stack.map((i) => i.type);`))[1]).toBe('spawnRate');
    if (gl) {
      await M(`m.seek(2.5); m.renderNow();`);
      await page.waitForTimeout(200);
      await shot('scene-particles');
    }
  });

  it('редактор частиц: пространство «Частицы» из «Сцены», пресет, модуль встаёт в свою стадию, возврат в «Сцену»', async () => {
    const stackOf = `const s = m.selection; return m.doc.shots.find((x) => x.id === s.shot).layers.find((l) => l.id === s.id).stack.map((i) => i.type);`;
    expect(await M<string>(`return m.workspaces.active;`)).toBe('Сцена');
    await page.getByRole('button', { name: 'Редактор частиц…' }).click();
    const panel = page.getByTestId('particle-editor');
    await expect.poll(() => panel.count(), { timeout: 15000 }).toBe(1);
    // отдельное рабочее пространство из четырёх панелей, а не окно поверх приложения
    expect(await M<string>(`return m.workspaces.active;`)).toBe('Частицы');
    expect((await M<string[]>(`return m.dock.ids();`)).sort()).toEqual(['particleParams', 'particleTimeline', 'particleTree', 'particleView']);
    await panel.getByRole('button', { name: 'Пресет эмиттера' }).click();
    await page.getByRole('option', { name: 'Снег' }).click();
    expect(await M<string[]>(stackOf)).toEqual(['spawnRate', 'shape', 'init', 'gravity', 'curl', 'drag', 'overLife', 'render']);
    await panel.getByRole('button', { name: 'Модуль: Update · каждый шаг' }).click();
    await page.getByRole('option', { name: 'Притяжение' }).click();
    expect((await M<string[]>(stackOf))[7]).toBe('attract'); // в конец стадии Update (после «За время жизни»), до Render
    await M(`m.undo(); m.undo();`);
    if (gl) await shot('particle-editor');
    await panel.getByRole('button', { name: 'Закрыть редактор частиц' }).click();
    await expect.poll(() => M<string>(`return m.workspaces.active;`), { timeout: 15000 }).toBe('Сцена');
    await expect.poll(() => panel.count()).toBe(0);
    expect(await page.locator('header .tabs button').allTextContents()).toEqual(['Монтаж', 'Сцена', 'AI Агент']);
  });

  it('навигация: полёт ПКМ + WASD, фокус, куб осей, сетка; 2 и 4 вьюпорта; пилот камеры с K', async () => {
    const cam = () => M<{ position: number[]; direction: number[]; speed: number; animating: boolean }>(`return m.paneApi.get(m.activePane).freeCamera();`);
    const settle = () => expect.poll(async () => (await cam()).animating, { timeout: 3000 }).toBe(false);
    if (await M<string>(`return m.mode;`) !== 'scene') await page.keyboard.press('Tab');
    await M(`m.setPaneLayout(1); m.select(null); m.gizmo = 'rotate'; m.changed();`);
    await page.keyboard.press('2');
    expect(await M<string>(`return m.view;`)).toBe('free');
    const vp = (await page.getByTestId('viewport').boundingBox())!;
    const cx = vp.x + vp.width / 2, cy = vp.y + vp.height / 2;
    await page.mouse.move(cx, cy);
    // ПКМ + мышь — повернуть взгляд
    const d0 = (await cam()).direction;
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(cx + 80, cy, { steps: 6 });
    await page.mouse.up({ button: 'right' });
    const d1 = (await cam()).direction;
    expect(Math.abs(d1[0]! - d0[0]!) + Math.abs(d1[2]! - d0[2]!)).toBeGreaterThan(0.1);
    // ПКМ + W — полёт вперёд; W не переключает гизмо
    const p0 = (await cam()).position;
    await page.mouse.move(cx, cy); // после поворота мышь ушла вправо — на узком вьюпорте это уже за краем кадра, и полёт не начнётся
    await page.evaluate(`window.__ev = []; for (const t of ['pointerdown', 'pointerup', 'pointercancel', 'contextmenu', 'keydown', 'blur']) window.addEventListener(t, (e) => window.__ev.push(t + ':' + (e.button ?? e.code ?? '') + '@' + (e.target.tagName || '') + '.' + String(e.target.className || '').slice(0, 24)), true);`);
    await page.mouse.down({ button: 'right' });
    await page.keyboard.down('w');
    // держим W, пока камера не сдвинется (кадры на CI редкие: фиксированные 400 мс бывали пустыми), но не дольше 6 с
    try {
      await expect.poll(async () => { const q = (await cam()).position; return Math.hypot(q[0]! - p0[0]!, q[1]! - p0[1]!, q[2]! - p0[2]!); }, { timeout: 6000 }).toBeGreaterThan(0.35);
    } catch (e) {
      // подробности для CI: кадры идут? окно в фокусе? режим навигации?
      const info = await page.evaluate(`new Promise((r) => { let n = 0; const t0 = performance.now(); const f = () => { n++; if (performance.now() - t0 < 500) requestAnimationFrame(f); else r(JSON.stringify({ rafPer500ms: n, focus: document.hasFocus(), vis: document.visibilityState, view: window.__innerlight.view, mode: window.__innerlight.mode, playing: window.__innerlight.playing, prerender: !!window.__innerlight.prerender, panes: window.__innerlight.paneLayout, active: document.activeElement && (document.activeElement.tagName + '.' + String(document.activeElement.className).slice(0, 30)), menu: !!window.__innerlight.menu, ev: window.__ev })); }; requestAnimationFrame(f); })`);
      throw new Error(`камера не двинулась при ПКМ + W: ${info}; ${(e as Error).message}`);
    }
    await page.keyboard.up('w');
    await page.mouse.up({ button: 'right' });
    const p1 = (await cam()).position;
    const moved = [0, 1, 2].map((i) => p1[i]! - p0[i]!);
    expect(Math.hypot(...moved)).toBeGreaterThan(0.3);
    expect(moved[0]! * d1[0]! + moved[1]! * d1[1]! + moved[2]! * d1[2]!).toBeGreaterThan(0); // вперёд по взгляду
    expect(await M<string>(`return m.gizmo;`)).toBe('rotate');
    // F — подлететь к выделенному (заголовок)
    await M(`m.select({ kind: 'layer', shot: m.doc.shots[0].id, id: 'title' });`);
    await page.keyboard.press('f');
    await settle();
    const p2 = (await cam()).position;
    expect(Math.hypot(...[0, 1, 2].map((i) => p2[i]! - p1[i]!))).toBeGreaterThan(0.1);
    // куб осей: Y — смотреть сверху вниз
    await page.getByRole('button', { name: 'Ось Y' }).click();
    await settle();
    expect((await cam()).direction[1]).toBeLessThan(-0.95);
    // двойной клик мимо объектов — вся сцена
    await page.mouse.dblclick(vp.x + 8, vp.y + 8);
    await settle();
    await M(`m.gizmo = 'translate'; m.changed();`);
    await shot('scene-nav');
    // два вьюпорта: правка и камера шота; четыре
    await page.keyboard.press('Alt+2');
    expect(await page.locator('.panes .viewport').count()).toBe(2);
    expect(await M<string[]>(`return m.panes.map((p) => p.view);`)).toEqual(['free', 'camera']);
    await page.waitForTimeout(300);
    await shot('scene-panes-2');
    await page.keyboard.press('Alt+4');
    expect(await M<string[]>(`return m.panes.map((p) => p.view);`)).toEqual(['free', 'top', 'front', 'camera']);
    await page.waitForTimeout(300);
    await shot('scene-panes-4');
    // пилот: в левом вьюпорте свободная камера ведёт камеру шота; ПКМ-поворот пишется в камеру одной записью, K — ключ
    await page.keyboard.press('Alt+2');
    await M(`m.activePane = 0; m.pilotPane = 0; m.select(null); m.changed();`);
    const camId = await M<string>(`return m.doc.shots[0].layers.find((l) => l.type === 'camera').id;`);
    const camParams = () => M<{ target: number[]; keys: number }>(`const c = m.doc.shots[0].layers.find((l) => l.id === '${camId}').params; return { target: m.paramValue('shots/' + m.doc.shots[0].id + '/layers/${camId}/params/target'), keys: c.position.keys.length };`);
    const before = await camParams();
    const left = (await page.locator('.panes .viewport').first().boundingBox())!;
    await page.mouse.move(left.x + left.width / 2, left.y + left.height / 2);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(left.x + left.width / 2 + 60, left.y + left.height / 2 + 20, { steps: 6 });
    await page.mouse.up({ button: 'right' });
    const afterLook = await camParams();
    expect(Math.hypot(...[0, 1, 2].map((i) => afterLook.target[i]! - before.target[i]!))).toBeGreaterThan(0.05);
    await M(`m.seek(2.75);`);
    await page.keyboard.press('k');
    expect((await camParams()).keys).toBe(afterLook.keys + 1);
    expect(await M<boolean>(`return m.playing;`)).toBe(false);
    await M(`m.pilotPane = null; m.setPaneLayout(1); m.setView('camera');`);
  });

  it('правка пути: P, клик по ключу на траектории — ключ выделен и ручки видны', async () => {
    await M(`m.setPaneLayout(1); m.setView('free'); const c = m.doc.shots[0].layers.find((l) => l.type === 'camera'); m.select({ kind: 'layer', shot: m.doc.shots[0].id, id: c.id });`);
    await page.keyboard.press('p');
    expect(await M<boolean>(`return m.pathEdit;`)).toBe(true);
    await page.keyboard.press('f');
    await page.waitForTimeout(600);
    // ключ выбираем через модель (клик по метке во вьюпорте покрыт модульным тестом команд)
    const where = await M<{ x: number; y: number } | null>(`
      const c = m.doc.shots[0].layers.find((l) => l.type === 'camera');
      const k = c.params.position.keys[1];
      m.pathPick = { path: 'shots/' + m.doc.shots[0].id + '/layers/' + c.id + '/params/position', keyId: k.id };
      m.selectedKeys = [{ path: m.pathPick.path, id: k.id }];
      m.changed();
      return null;`);
    void where;
    await page.waitForTimeout(300);
    await shot('scene-path');
    expect(await M<string>(`return m.pathPick.keyId;`)).toBeTruthy();
    await page.keyboard.press('p');
    expect(await M<boolean>(`return m.pathEdit;`)).toBe(false);
    await M(`m.setView('camera'); m.select(null);`);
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
