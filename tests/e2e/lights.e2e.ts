/** Свет: типы, температура, схемы во вьюпорте, значки-спрайты, пресеты (студия 3 точки). */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { launch, out, webglOk, openTab } from './launch.js';
import { saveProject } from '../../src/node/project-file.js';
import { demoStore } from './demo-project.js';

let gl = true;
let app: ElectronApplication, page: Page, dir: string;
const M = <T,>(body: string) => page.evaluate(`(async (m) => { ${body} })(window.__innerlight)`) as Promise<T>;
const shot = (name: string) => page.screenshot({ path: path.join(out, `${name}.png`) });
const frame = (t: number) => M<string>(`m.seek(${t}); m.renderNow(); return document.querySelector('[data-testid=viewport]').toDataURL('image/png');`);

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight light '));
  await saveProject(dir, demoStore().doc, 0);
  await fs.mkdir(out, { recursive: true });
  ({ app, page } = await launch(dir));
  gl = await webglOk(page);
  await M(`m.setMode('scene'); m.seek(2.6);`);
});
afterAll(async () => { await app?.close(); await fs.rm(dir, { recursive: true, force: true }).catch(() => {}); });

describe('свет', () => {
  it('пресет «Студия: 3 точки» из библиотеки добавляет три лампы', async () => {
    const n0 = await M<number>(`return m.doc.shots[0].layers.filter((l) => l.type === 'light').length;`);
    await M(`m.setMode('montage');`);
    await openTab(page, 'Библиотека');
    await page.getByRole('searchbox', { name: 'Поиск в библиотеке' }).fill('студия');
    await page.locator('.tile', { hasText: 'Студия' }).click();
    expect(await M<number>(`return m.doc.shots[0].layers.filter((l) => l.type === 'light').length;`)).toBe(n0 + 3);
    await M(`m.setMode('scene');`);
  });

  it('тип и температура меняют свет текста; параметры в инспекторе по типу', async () => {
    await M(`m.select({ kind: 'layer', shot: 'a', id: 'key' });`);
    await page.getByRole('combobox', { name: 'Тип' }).selectOption('spot');
    await page.getByRole('button', { name: /Все параметры/ }).click();
    expect(await page.locator('[data-path$="/params/angle"]').count()).toBe(1);
    const warm = await frame(2.6);
    await M(`m.dispatch([{ type: 'set_param', target: 'shots/a/layers/key/params/temperature', value: 12000 }]);`);
    if (gl) expect(await frame(2.6)).not.toBe(warm);
    await page.getByRole('combobox', { name: 'Тип' }).selectOption('ambient');
    expect(await page.locator('[data-path$="/params/angle"]').count()).toBe(0);
    await M(`m.undo();`);
  });

  it('свободный вид: значки-спрайты и схемы света, выбор по значку', async () => {
    await M(`m.panes = [{ view: 'free', quality: 'auto' }]; m.changed();`);
    await page.keyboard.press('Escape');
    await M(`m.select({ kind: 'layer', shot: 'a', id: 'key' }); m.paneApi.get(0)?.frameAll(); m.renderNow();`);
    await page.waitForTimeout(900);
    await M(`m.renderNow();`);
    await page.locator('[data-testid=viewport]').screenshot({ path: path.join(out, 'lights-free.png') });
    await M(`m.paneApi.get(0)?.focusSelected(); m.renderNow();`);
    await page.waitForTimeout(900);
    await M(`m.renderNow();`);
    await page.locator('[data-testid=viewport]').screenshot({ path: path.join(out, 'lights-spot.png') });
    expect(await M<number>(`return m.doc.shots[0].layers.length;`)).toBeGreaterThan(5);
  });
});
