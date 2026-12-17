/**
 * Эффекты: окно выбора (категории, поиск, превью, пресеты), эффекты на 3D-тексте через цепочку,
 * эхо, пост с калейдоскопом, свой пресет из отмеченных эффектов.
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
const errors: string[] = [];
const M = <T,>(body: string) => page.evaluate(`(async (m) => { ${body} })(window.__innerlight)`) as Promise<T>;
const shot = (name: string) => page.screenshot({ path: path.join(out, `${name}.png`) });
const frame = (t: number) => M<string>(`m.seek(${t}); m.renderNow(); return document.querySelector('[data-testid=viewport]').toDataURL('image/png');`);
const types = () => M<string[]>(`return m.doc.shots[0].layers.find((l) => l.id === 'title').stack.map((i) => i.type);`);

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight fx '));
  await saveProject(dir, demoStore().doc, 0);
  await fs.mkdir(out, { recursive: true });
  ({ app, page } = await launch(dir));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  gl = await webglOk(page);
  await M(`m.setMode('scene'); m.select({ kind: 'layer', shot: 'a', id: 'title' }); m.seek(2);`);
});

afterAll(async () => {
  await app?.close();
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
});

describe('эффекты', () => {
  it('окно эффектов: категории, превью, поиск; пресет глитча на текст', async () => {
    const before = await frame(2);
    await page.getByRole('button', { name: 'Добавить эффект: Заголовок' }).click();
    await page.getByRole('button', { name: 'Превью и пресеты…' }).click(); // маленькая панель рядом; окно с превью — по ссылке в ней
    const dlg = page.getByRole('dialog', { name: 'Эффекты' });
    await dlg.waitFor();
    expect(await dlg.locator('.fx-tile').count()).toBeGreaterThanOrEqual(16);
    if (gl) expect(await dlg.locator('.fx-thumb img').count()).toBeGreaterThanOrEqual(16);
    await page.waitForTimeout(200);
    await shot('fx-browser');
    await dlg.getByRole('group', { name: 'Категории эффектов' }).getByRole('button', { name: 'Стилизация' }).click();
    expect(await dlg.locator('.fx-tile').count()).toBe(2);
    await dlg.getByRole('searchbox').fill('ломка');
    await dlg.locator('[data-fx=glitch]').getByRole('button', { name: 'Ломка' }).click();
    expect(await types()).toEqual(['reveal', 'glow', 'glitch']);
    expect(await M<number>(`return m.doc.shots[0].layers.find((l) => l.id === 'title').stack.at(-1).params.strength.value;`)).toBe(0.8);
    if (gl) expect(await frame(2)).not.toBe(before);
    await dlg.waitFor({ state: 'detached' });
    await frame(2.6);
    await page.waitForTimeout(200);
    await shot('fx-text');
  });

  it('жидкость и эхо на тексте рисуются; откат — одной отменой', async () => {
    await M(`m.addEffects('shots/a/layers/title', [{ type: 'goo' }]); m.addEffects('shots/a/layers/title', [{ type: 'echo', params: { copies: 3, delay: 0.08 } }]);`);
    expect(await types()).toEqual(['reveal', 'glow', 'glitch', 'goo', 'echo']);
    const withFx = await frame(1.2);
    await M(`m.undo();`);
    expect(await types()).toEqual(['reveal', 'glow', 'glitch', 'goo']);
    if (gl) expect(await frame(1.2)).not.toBe(withFx);
    await M(`m.redo();`);
    await frame(2.6);
    await page.waitForTimeout(200);
    await shot('fx-goo-echo');
  });

  it('свой пресет из отмеченных эффектов → «Мои»', async () => {
    const sec = page.locator('.fx-section');
    for (const name of ['Свечение', 'Глитч']) {
      await sec.getByRole('button', { name: `Действия: ${name}` }).click();
      await page.getByRole('menuitem', { name: /Отметить для пресета/ }).click();
    }
    await sec.getByRole('button', { name: /Сохранить как пресет \(2\)/ }).click();
    await sec.getByRole('textbox', { name: 'Название пресета' }).fill('Неоновый сбой');
    await sec.getByRole('button', { name: 'Сохранить' }).click();
    expect(await M<string[][]>(`return m.fxPresets.map((p) => p.items.map((i) => i.type));`)).toEqual([['glow', 'glitch']]);
    await M(`m.select({ kind: 'layer', shot: 'b', id: 'line' }); m.seek(5);`);
    await page.getByRole('button', { name: /Добавить эффект: Строка/ }).click();
    await page.getByRole('button', { name: 'Превью и пресеты…' }).click();
    const dlg = page.getByRole('dialog', { name: 'Эффекты' });
    await dlg.getByRole('group', { name: 'Категории эффектов' }).getByRole('button', { name: /^Мои/ }).click();
    await dlg.getByRole('button', { name: /Неоновый сбой/ }).first().click();
    expect(await M<string[]>(`return m.doc.shots[1].layers.find((l) => l.id === 'line').stack.map((i) => i.type).slice(-2);`)).toEqual(['glow', 'glitch']);
  });

  it('пост шота: калейдоскоп и пикселизация меняют кадр; ошибок WebGL нет', async () => {
    const before = await frame(2);
    await M(`m.addEffects('shots/a', [{ type: 'mirror', params: { segments: 6 } }]);`);
    const mirrored = await frame(2);
    await M(`m.addEffects('shots/a', [{ type: 'pixelate', params: { size: 24 } }]);`);
    const pix = await frame(2);
    if (gl) { expect(mirrored).not.toBe(before); expect(pix).not.toBe(mirrored); }
    await M(`m.select({ kind: 'shot', id: 'a' });`);
    await page.waitForTimeout(200);
    await shot('fx-post');
    expect(errors.filter((e) => /WebGL|GL_|shader|THREE/i.test(e))).toEqual([]);
  });
});
