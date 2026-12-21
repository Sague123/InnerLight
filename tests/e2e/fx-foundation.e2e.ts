import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { Store } from '../../src/core/store.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, out, webglOk } from './launch.js';

it('FX: пресет из UI, ключ, bypass, Undo, сохранение и совпадение с экспортом', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'inner-fx25-'));
  const exportDir = await fs.mkdtemp(path.join(os.tmpdir(), 'inner-fx25-out-'));
  const s = new Store(createProject({ duration: 1, fps: 2, w: 320, h: 180 }));
  const setup = s.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 'a', name: 'FX сцена', start: { s: 0 }, end: { s: 1 } },
    { type: 'add_layer', shot: 'a', layer: { id: 'title', type: 'text3d', name: 'Титр FX', params: { text: 'INNERLIGHT', size: 0.65, color: '#FFB36B' } } },
  ] });
  expect(setup.ok).toBe(true); await saveProject(dir, s.doc, 0); await fs.mkdir(out, { recursive: true });
  let { app, page } = await launch(dir);
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1440, 900));
    expect(await webglOk(page)).toBe(true);
    await page.evaluate("window.__innerlight.setMode('scene'); window.__innerlight.select({kind:'layer',shot:'a',id:'title'}); window.__innerlight.seek(0); window.__innerlight.setPreviewQuality('full')");
    await page.getByRole('button', { name: 'Добавить эффект: Титр FX' }).waitFor();
    await page.screenshot({ path: path.join(out, 'fx25-before.png') });
    await page.getByRole('button', { name: 'Добавить эффект: Титр FX' }).click();
    await page.getByRole('button', { name: 'Превью и пресеты…' }).click();
    const dlg = page.getByRole('dialog', { name: 'Эффекты' });
    await dlg.getByRole('searchbox').fill('мягкое сияние');
    await dlg.locator('[data-fx=glow]').getByRole('button', { name: 'Мягкое сияние', exact: true }).click();
    const card = page.locator('.fxcard[data-item="glow"]').last();
    await card.getByRole('spinbutton', { name: 'Сила', exact: true }).fill('1.2');
    await card.getByRole('spinbutton', { name: 'Сила', exact: true }).press('Enter');
    await card.locator('[data-path$="/params/intensity"]').getByRole('button', { name: 'Поставить ключ' }).click();
    const state = () => page.evaluate("window.__innerlight.doc.shots[0].layers.find(l=>l.id==='title').stack.find(x=>x.type==='glow')") as Promise<{ enabled: boolean; params: { intensity: { keys: unknown[] } } }>;
    expect((await state()).params.intensity.keys).toHaveLength(1);
    await page.screenshot({ path: path.join(out, 'fx25-after.png') });
    await card.getByRole('switch', { name: 'Включён: Свечение' }).click();
    expect((await state()).enabled).toBe(false);
    await page.getByRole('button', { name: 'Отменить', exact: true }).click();
    expect((await state()).enabled).toBe(true);
    await page.evaluate("window.__innerlight.setMode('montage'); window.__innerlight.seek(0); window.__innerlight.renderNow()");
    await page.waitForTimeout(500);
    const preview = await page.locator('[data-testid=viewport]').evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL('image/png'));
    await page.getByRole('button', { name: 'Экспорт', exact: true }).click();
    await page.getByRole('combobox', { name: 'Формат' }).selectOption('png');
    await page.getByRole('combobox', { name: 'Размер' }).selectOption('1');
    await page.getByRole('combobox', { name: 'Motion blur' }).selectOption('1');
    await page.waitForTimeout(250);
    await page.evaluate((p) => (window as any).__exportStart(p), exportDir);
    const errors = await page.locator('.palette.export .err').allTextContents();
    if (errors.length) throw new Error(`Экспорт: ${errors.join(' ')}`);
    console.log('export files:', await fs.readdir(exportDir));
    const exported = (await fs.readFile(path.join(exportDir, 'frame_00001.png'))).toString('base64');
    const diff = await page.evaluate(async ({ preview, exported }) => {
      const image = (src: string) => new Promise<HTMLImageElement>((resolve, reject) => { const im = new Image(); im.onload = () => resolve(im); im.onerror = reject; im.src = src; });
      const [a, b] = await Promise.all([image(preview), image('data:image/png;base64,' + exported)]);
      const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 180; const ctx = canvas.getContext('2d')!;
      ctx.drawImage(a, 0, 0, 320, 180); const p = ctx.getImageData(0, 0, 320, 180).data;
      ctx.clearRect(0, 0, 320, 180); ctx.drawImage(b, 0, 0, 320, 180); const q = ctx.getImageData(0, 0, 320, 180).data;
      let sum = 0; for (let i = 0; i < p.length; i += 4) for (let c = 0; c < 3; c++) sum += Math.abs(p[i+c]! - q[i+c]!);
      return sum / (320 * 180 * 3);
    }, { preview, exported });
    console.log(`FX preview/export mean RGB difference: ${diff.toFixed(4)} / 255`);
    expect(diff).toBeLessThan(3);
    await page.evaluate('window.__innerlight.flush()'); await app.close();
    ({ app, page } = await launch(dir));
    expect((await state()).params.intensity.keys).toHaveLength(1);
    expect((await state()).enabled).toBe(true);
  } finally { await app.close(); await fs.rm(dir, { recursive: true, force: true }); await fs.rm(exportDir, { recursive: true, force: true }); }
}, 240000);
