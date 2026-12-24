/**
 * Компактный стек эффектов («Монтаж» → правый док «Эффекты»): шапка в одну строку, строка «название · значение · кривая · ключ»,
 * раскрытие кривой, ключи, числа, добавление эффекта, свой пресет и Undo. Снимки — test-results/fx-compact-*.png.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { saveProject } from '../../src/node/project-file.js';
import { demoStore } from './demo-project.js';
import { launch, out } from './launch.js';

let app: ElectronApplication, page: Page, dir: string, glow: string, RADIUS: string;
const M = <T,>(body: string) => page.evaluate(`(async (m) => { ${body} })(window.__innerlight)`) as Promise<T>;
const stack = () => M<{ type: string; enabled: boolean; params: Record<string, { value: number; keys: unknown[] }> }[]>(`return structuredClone(m.doc.shots[0].layers.find((l) => l.id === 'title').stack.filter((i) => i.type !== 'reveal'));`);
const keys = async () => (await stack())[0]!.params.radius!.keys.length;
const section = () => page.locator('.fx-section');
const card = (type = 'glow') => section().locator(`[data-item=${type}]`);
const row = () => page.locator(`[data-path="${RADIUS}"]`);
const size = async (w: number, h: number) => {
  await app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0]!.setContentSize(s[0]!, s[1]!), [w, h]);
  await page.waitForTimeout(600);
};
const snap = async (name: string) => { await page.mouse.move(5, 5); await page.waitForTimeout(300); await page.screenshot({ path: path.join(out, `fx-compact-${name}.png`) }); };

/** Ничего не вылезает за панель, и число в поле читается. */
async function fits() {
  const bad = await section().evaluate((root) => {
    const box = root.getBoundingClientRect();
    const out = [...root.querySelectorAll('button, input, select, svg')].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && (r.left < box.left - 1 || r.right > box.right + 1);
    }).map((el) => el.outerHTML.slice(0, 80));
    const narrow = [...root.querySelectorAll('.nf, .pv > select')].filter((el) => el.getBoundingClientRect().width < 44).length;
    return { out, narrow };
  });
  expect(bad).toEqual({ out: [], narrow: 0 });
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight fxc '));
  const st = demoStore();
  glow = st.doc.shots[0]!.layers.find((l) => l.id === 'title')!.stack.find((i) => i.type === 'glow')!.id;
  RADIUS = `shots/a/layers/title/stack/${glow}/params/radius`;
  const r = st.dispatch({ author: 'user', commands: [{ type: 'set_keys', target: RADIUS, keys: [{ time: { beat: 0 }, v: 0.2, ease: 'ease' }, { time: { beat: 4 }, v: 1.1, ease: 'ease' }, { time: { beat: 8 }, v: 0.4 }] }] as never });
  if (!r.ok) throw new Error(r.error.message);
  await saveProject(dir, st.doc, 0);
  await fs.mkdir(out, { recursive: true });
  ({ app, page } = await launch(dir));
  await size(1600, 900);
  await M(`m.setWorkspace('Монтаж'); m.select({ kind: 'layer', shot: 'a', id: 'title' }); m.seek(1);`);
  await page.locator('.dv-tab', { hasText: /^Эффекты$/ }).click();
  await card().locator('.fxname').click();
  await card().getByRole('button', { name: /Все параметры/ }).click();
});

afterAll(async () => {
  await app?.close();
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
});

describe('компактный стек эффектов', () => {
  it('шапка в одну строку; кривая только по запросу; ничего не вылезает', async () => {
    const h = (await section().locator('.fx-h').boundingBox())!;
    for (const b of [section().getByRole('button', { name: 'Добавить эффект: Заголовок' }), section().getByRole('button', { name: 'Создать пресет' })]) {
      const r = (await b.boundingBox())!;
      expect(r.height).toBeLessThanOrEqual(26);
      expect(Math.abs(r.y + r.height / 2 - (h.y + h.height / 2))).toBeLessThan(4);
    }
    expect(await section().locator('.pcurve').count()).toBe(0);
    await fits();
    await snap('1600-closed');
    await row().getByRole('button', { name: 'Показать кривую: Радиус' }).click();
    expect(await row().getByRole('button', { name: /Ключ на кривой/ }).count()).toBe(3);
    await fits();
    await snap('1600-curve');
    await size(1024, 720);
    await fits();
    await snap('1024-curve');
    await size(1600, 900);
  });

  it('ключ: двойной клик по кривой и Delete, ромб в строке; каждое отменяется', async () => {
    const b = (await row().getByRole('img', { name: 'График: Радиус' }).boundingBox())!;
    await page.mouse.dblclick(b.x + b.width * 0.7, b.y + b.height * 0.5);
    expect(await keys()).toBe(4);
    await page.keyboard.press('Delete');
    expect(await keys()).toBe(3);
    await M(`m.undo();`);
    expect(await keys()).toBe(4);
    await M(`m.undo();`);
    expect(await keys()).toBe(3);
    await row().getByRole('button', { name: 'Поставить ключ' }).click();
    expect(await keys()).toBe(4);
    await row().getByRole('button', { name: 'Убрать ключ' }).click();
    expect(await keys()).toBe(3);
    await M(`m.undo(); m.undo();`);
    expect(await keys()).toBe(3);
  });

  it('число правится с клавиатуры и откатывается', async () => {
    const field = card().getByRole('spinbutton', { name: 'Порог' });
    await field.fill('0.3');
    await field.press('Enter');
    expect((await stack())[0]!.params.threshold!.value).toBe(0.3);
    await page.getByRole('button', { name: 'Отменить', exact: true }).click();
    expect(await field.inputValue()).toBe('0.6');
  });

  it('контекстное меню строки и меню эффекта на месте', async () => {
    await row().locator('.pl').click({ button: 'right' });
    await page.getByRole('menu', { name: 'Меню: Радиус' }).waitFor();
    const mb = (await page.getByRole('menu').boundingBox())!, rb = (await row().locator('.prow').boundingBox())!;
    expect(Math.abs(mb.y - rb.y)).toBeLessThan(40); // у строки, а не в стороне
    await snap('param-menu');
    await page.keyboard.press('Escape');
    await card().getByRole('button', { name: 'Действия: Свечение' }).click();
    const menu = page.getByRole('menu', { name: 'Действия: Свечение' });
    const b = (await card().getByRole('button', { name: 'Действия: Свечение' }).boundingBox())!, m = (await menu.boundingBox())!;
    expect(Math.abs(m.y - (b.y + b.height))).toBeLessThan(12);
    await snap('effect-menu');
    await page.keyboard.press('Escape');
  });

  it('добавить эффект, выключить, создать пресет из отмеченных; Undo', async () => {
    await section().getByRole('button', { name: 'Добавить эффект: Заголовок' }).click();
    const pop = page.locator('.picker-pop');
    await pop.getByRole('searchbox').fill('аберр');
    await pop.getByRole('option', { name: 'Хром. аберрация' }).click();
    expect((await stack()).map((i) => i.type)).toEqual(['glow', 'chromatic']);
    await card('chromatic').getByRole('switch').click();
    expect((await stack())[1]!.enabled).toBe(false);
    await card().getByRole('button', { name: 'Действия: Свечение' }).click();
    await page.getByRole('menuitem', { name: /Отметить для пресета/ }).click();
    await section().getByRole('button', { name: 'Создать пресет (1)' }).click();
    await section().getByRole('textbox', { name: 'Название пресета' }).fill('Тёплый ореол');
    await snap('1600-states'); // выключенный эффект, отмеченный эффект, строка имени пресета
    await size(1024, 720);
    await fits();
    await snap('1024-states');
    await size(1600, 900);
    await section().getByRole('button', { name: 'Сохранить' }).click();
    expect(await M<string[][]>(`return m.fxPresets.map((p) => p.items.map((i) => i.type));`)).toEqual([['glow']]);
    await M(`m.undo(); m.undo();`);
    expect((await stack()).map((i) => i.type)).toEqual(['glow']);
  });

  it('из раскрытой кривой открывается полный graph editor; инспектор с тем же стеком цел', async () => {
    await row().getByRole('button', { name: 'Открыть график: Радиус' }).click();
    expect(await M<unknown>(`return [m.graphOpen, m.graphPath];`)).toEqual([true, RADIUS]);
    await snap('graph-editor');
    await M(`if (m.graphOpen) m.dock.toggle('graph');`);
    await page.locator('.dv-tab', { hasText: /^Инспектор$/ }).click();
    await page.waitForTimeout(300);
    await snap('inspector');
  });
});
