import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { Store } from '../../src/core/store.js';
import { createProject } from '../../src/core/defaults.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch } from './launch.js';

it('открывает реальные панели и показывает многодорожечный монтаж', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'innerlight-ux-demo-'));
  const screenshotDir = '/workspace/scratch/innerlight-redesign';
  await mkdir(screenshotDir, { recursive: true });
  const store = new Store(createProject({ duration: 12, w: 1280, h: 720 }));
  const result = store.dispatch({ author: 'user', commands: [
    ...[1, 2, 3].map((i) => ({ type: 'add_video_track', track: { id: `video${i}`, name: `Видео ${i + 1}` } })),
    ...[1, 2, 3].map((i) => ({ type: 'add_audio_track', track: { id: `audio${i}`, name: `Аудио ${i}` } })),
    { type: 'add_shot', id: 'warehouse', name: 'Ангар', start: { s: 4 }, end: { s: 8 }, camera: false },
    { type: 'add_layer', shot: 'warehouse', layer: { id: 'title', type: 'text3d', name: 'Титр' } },
    { type: 'add_stack', target: 'shots/warehouse', item: { type: 'bloom', id: 'glow' } },
    { type: 'set_keys', target: 'shots/warehouse/params/speed', keys: [
      { time: { s: 4 }, v: 100, ease: 'linear' },
      { time: { s: 5 }, v: 300, ease: 'linear' },
      { time: { s: 7 }, v: 1000, ease: 'linear' },
    ] },
  ] as never });
  expect(result.ok, result.ok ? '' : result.error.message).toBe(true);
  await saveProject(dir, store.doc, 0);
  const { app, page } = await launch(dir);
  try {
    await app.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]!; window.setContentSize(1920, 1080); window.setPosition(0, 0); });
    await page.waitForTimeout(1000);
    await page.evaluate("window.__innerlight.seek(5)");
    await page.getByRole('button', { name: 'Развернуть кривые Ангар' }).click();
    const effects = page.locator('.dv-tab', { hasText: 'Эффекты' }).first();
    await effects.click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(screenshotDir, 'timeline-1920.png') });

    await page.getByRole('button', { name: 'Панели', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Панели и рабочие пространства' });
    const effectToggle = dialog.getByLabel('Эффекты', { exact: true });
    await effectToggle.uncheck();
    await expect.poll(() => page.evaluate("window.__innerlight.dock.has('effects')")).toBe(false);
    await effectToggle.check();
    await expect.poll(() => page.evaluate("window.__innerlight.dock.has('effects')")).toBe(true);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 120000);
