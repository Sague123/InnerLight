import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { expect, it } from 'vitest';
import { Store } from '../../src/core/store.js';
import { createProject } from '../../src/core/defaults.js';
import { saveProject } from '../../src/node/project-file.js';
import { resolveFfmpeg } from '../../src/node/export.js';
import { launch, out } from './launch.js';

it('открывает реальные панели и показывает многодорожечный монтаж', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'innerlight-ux-demo-'));
  const screenshotDir = process.env.INNERLIGHT_SCREENSHOT_DIR ?? path.join(out, 'redesign');
  await mkdir(path.join(dir, 'media'), { recursive: true });
  for (let i = 0; i < 4; i++) {
    execFileSync(resolveFfmpeg(), ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=size=640x360:rate=1:duration=1`,
      '-frames:v', '1', '-threads', '1', path.join(dir, 'media', `frame${i}.png`)]);
  }
  for (let i = 0; i < 3; i++) {
    execFileSync(resolveFfmpeg(), ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i',
      `sine=frequency=${220 + i * 110}:duration=12:sample_rate=44100`,
      '-af', 'tremolo=f=3:d=0.9', path.join(dir, 'media', `sound${i}.wav`)]);
  }
  await mkdir(screenshotDir, { recursive: true });
  const store = new Store(createProject({ duration: 12, w: 1280, h: 720 }));
  const result = store.dispatch({ author: 'user', commands: [
    ...[1, 2, 3].map((i) => ({ type: 'add_video_track', track: { id: `video${i}`, name: `Видео ${i + 1}` } })),
    ...[1, 2, 3].map((i) => ({ type: 'add_audio_track', track: { id: `audio${i}`, name: `Аудио ${i}` } })),
    ...[0, 1, 2, 3].map((i) => ({ type: 'add_media', media: { id: `image${i}`, name: `Демо ${i + 1}`, file: `media/frame${i}.png`, kind: 'image', w: 640, h: 360, dur: null, fps: null, alpha: false, audio: false } })),
    ...[0, 1, 2].map((i) => ({ type: 'add_audio', clip: { track: `audio${i + 1}`, name: `Звук ${i + 1}`, file: `media/sound${i}.wav`, role: i === 1 ? 'sfx' : 'music', dur: 12 } })),
    ...[1, 2, 3].map((i) => ({ type: 'add_shot', id: `shot${i}`, name: `Клип ${i}`, start: { s: i * 0.5 }, end: { s: i * 0.5 + 3 }, track: `video${i}`, camera: false })),
    ...[1, 2, 3].map((i) => ({ type: 'add_layer', shot: `shot${i}`, layer: { type: 'media', name: `Демо ${i}`, source: `media:image${i}`, params: { space: 'frame', fit: 'fill' } } })),
    { type: 'add_shot', id: 'warehouse', name: 'Ангар', start: { s: 4 }, end: { s: 8 }, camera: false },
    { type: 'add_layer', shot: 'warehouse', layer: { id: 'title', type: 'media', name: 'Ангар', source: 'media:image0', params: { space: 'frame', fit: 'fill' } } },
    { type: 'add_stack', target: 'shots/warehouse', item: { type: 'bloom', id: 'glow' } },
    { type: 'set_stack', target: 'shots/warehouse', item: 'glow', enabled: false },
    { type: 'set_keys', target: 'shots/warehouse/post/glow/params/intensity', keys: [
      { time: { s: 4.5 }, v: 0.3, ease: 'linear' }, { time: { s: 6 }, v: 1, ease: 'linear' },
    ] },
    { type: 'set_keys', target: 'shots/warehouse/params/opacity', keys: [
      { time: { s: 4.5 }, v: 0.4, ease: 'linear' }, { time: { s: 7 }, v: 0.8, ease: 'linear' },
    ] },
    { type: 'set_keys', target: 'shots/shot1/params/speed', keys: [
      { time: { s: 1 }, v: -100, ease: 'linear' }, { time: { s: 2 }, v: 500, ease: 'linear' },
    ] },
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
    await expect.poll(() => page.locator('.timeline .clip-thumb').count(), { timeout: 30000 }).toBe(4);
    await expect.poll(() => page.evaluate("window.__innerlight.audio.has('media/sound0.wav')"), { timeout: 30000 }).toBe(true);
    await page.waitForTimeout(1500);
    const fold = (g: string) => page.locator(`.names [data-row="shots/warehouse#${g}"] .tr-fold`);
    const lines = await page.locator('.names .n-param').count();
    expect(lines).toBeGreaterThanOrEqual(3); // скорость и ещё анимированные параметры «Ангара»
    for (const g of ['main', 'time', 'effects']) expect(await fold(g).getAttribute('aria-expanded')).toBe('true');
    await page.screenshot({ path: path.join(screenshotDir, 'timeline-1920.png') });

    await page.getByRole('button', { name: 'Фокус Velocity' }).click();
    await page.screenshot({ path: path.join(screenshotDir, 'velocity-focus-1920.png') });
    expect(await page.locator('.graph-dock [data-curve]').count()).toBe(1); // в фокусе — только скорость
    const other = page.locator('.timeline .clip', { hasText: 'Клип 1' }).first();
    await other.click({ position: { x: 80, y: 12 } });
    expect(await page.getByRole('button', { name: 'Фокус Velocity' }).getAttribute('aria-pressed')).toBe('true');
    const otherGraph = page.locator('.graph-dock .scroller');
    const otherKeys = otherGraph.getByRole('button', { name: 'Ключ на графике Клип 1 · Скорость' });
    await expect.poll(() => otherKeys.count()).toBe(2);
    const titles = await Promise.all((await otherKeys.all()).map((key) => key.getAttribute('title')));
    expect(titles.some((title) => title?.includes('-100.000'))).toBe(true);
    expect(titles.some((title) => title?.includes('500.000'))).toBe(true);
    const graphBox = (await otherGraph.boundingBox())!;
    for (const key of await otherKeys.all()) {
      const box = (await key.boundingBox())!;
      expect(box.y + box.height / 2).toBeGreaterThan(graphBox.y);
      expect(box.y + box.height / 2).toBeLessThan(graphBox.y + graphBox.height);
    }
    await page.keyboard.press('Escape');
    await page.locator('.timeline .clip', { hasText: 'Ангар' }).first().click({ position: { x: 80, y: 12 } });
    expect(await page.locator('.names .n-param').count()).toBe(lines); // раскрытие то же
    expect(await page.locator('.graph-dock').count()).toBe(0);
    expect(await page.evaluate("window.__innerlight.doc.shots.find(s => s.id === 'shot1').params.speed.keys.map(k => k.v)")).toEqual([-100, 500]);
    await page.locator('.timeline .scroller').evaluate((el) => { el.scrollTop = 0; });
    await expect.poll(() => page.locator('.timeline .names').evaluate((el) => el.scrollTop)).toBe(0); // имена едут вместе с ромбами
    await page.waitForTimeout(150);
    const resize = page.getByRole('button', { name: /^Высота дорожки/ }).last();
    const grip = (await resize.boundingBox())!;
    const clip = page.locator('.timeline .clip', { hasText: 'Ангар' }).first();
    const before = (await clip.boundingBox())!;
    const speedRow = page.locator('.names [data-row="shots/warehouse/params/speed"]');
    const rowBefore = (await speedRow.boundingBox())!;
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2 + 25, { steps: 5 });
    await page.mouse.up();
    const after = (await clip.boundingBox())!;
    expect(after.height).toBe(before.height + 25);
    expect(after.width).toBe(before.width);
    expect((await speedRow.boundingBox())!.height).toBe(rowBefore.height);

    await page.evaluate("window.__innerlight.select({ kind: 'layer', shot: 'warehouse', id: 'title' })");
    await page.locator('.dv-tab', { hasText: /^Инспектор$/ }).click();
    const crop = page.locator('.crop-group');
    expect(await crop.getAttribute('open')).toBeNull();
    await crop.locator('summary').click();
    await expect.poll(() => crop.getAttribute('open')).toBe('');
    await page.getByRole('button', { name: 'Панели', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Панели и рабочие пространства' });
    const effectToggle = dialog.getByLabel('Эффекты', { exact: true });
    await effectToggle.uncheck();
    await expect.poll(() => page.evaluate("window.__innerlight.dock.has('effects')")).toBe(false);
    await effectToggle.check();
    await expect.poll(() => page.evaluate("window.__innerlight.dock.has('effects')")).toBe(true);
    await page.getByRole('button', { name: 'Панели', exact: true }).click();
    const group = (title: string) => page.evaluate(`(() => {
      const tab = [...document.querySelectorAll('.dv-tab')].find((el) => el.textContent?.trim() === ${JSON.stringify(title)});
      return [...(tab?.closest('.dv-groupview')?.querySelectorAll('.dv-tab') ?? [])].map((el) => el.textContent?.trim());
    })()`) as Promise<string[]>;
    const drag = async (targetX: number, targetY: number, screenshot?: string) => {
      const tab = page.locator('.dv-tab', { hasText: /^Эффекты$/ });
      const from = (await tab.boundingBox())!;
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(targetX, targetY, { steps: 15 });
      await page.waitForTimeout(500);
      if (screenshot) await page.screenshot({ path: path.join(screenshotDir, screenshot) });
      await page.mouse.up();
      await page.waitForTimeout(500);
    };
    const viewport = (await page.locator('[data-area=viewport]').first().boundingBox())!;
    await drag(viewport.x + viewport.width - 25, viewport.y + viewport.height / 2, 'dock-edge-1920.png');
    expect(await group('Эффекты')).not.toContain('Инспектор');
    await page.locator('.dv-tab', { hasText: /^Инспектор$/ }).click();
    const inspector = (await page.locator('[data-panel=inspector]').boundingBox())!;
    await drag(inspector.x + inspector.width / 2, inspector.y + inspector.height / 2, 'dock-tabs-1920.png');
    expect(await group('Эффекты')).toContain('Инспектор');
    await page.getByRole('button', { name: 'Панели', exact: true }).click();
    await effectToggle.uncheck();
    await expect.poll(() => page.evaluate("window.__innerlight.dock.has('effects')")).toBe(false);
    await effectToggle.check();
    await expect.poll(() => group('Эффекты')).toContain('Инспектор');
    await page.getByRole('button', { name: 'Панели', exact: true }).click();


  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 120000);
