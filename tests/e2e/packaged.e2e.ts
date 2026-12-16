/**
 * Готовое приложение из установщика (INNERLIGHT_EXE — путь к исполняемому файлу внутри InnerLight.app):
 * открывается главное окно, проект читается, панели на месте. Без INNERLIGHT_EXE тест пропускается.
 * Запускает scripts/verify-mac-package.sh после проверки подписи.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { Store } from '../../src/core/store.js';
import { saveProject } from '../../src/node/project-file.js';
import pkg from '../../package.json' with { type: 'json' };
import { launch } from './launch.js';

const packaged = !!process.env.INNERLIGHT_EXE;
let app: ElectronApplication, page: Page, dir: string;

describe.skipIf(!packaged)('приложение из установщика', () => {
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight упаковка '));
    const st = new Store(createProject({ duration: 4, bpm: 120, w: 640, h: 360 }));
    const r = st.dispatch({ author: 'user', commands: [{ type: 'add_shot', id: 's1', name: 'Первый', start: { s: 0 }, end: { s: 4 }, camera: false }] } as never);
    if (!r.ok) throw new Error(r.error.message);
    await saveProject(dir, st.doc, 0);
    ({ app, page } = await launch(dir));
  }, 120000);

  afterAll(async () => { await app?.close(); await fs.rm(dir, { recursive: true, force: true }).catch(() => {}); });

  it('главное окно открывается, версия и архитектура те, что в установщике', async () => {
    expect(await app.evaluate(({ app }) => app.getVersion())).toBe(pkg.version);
    const proc = await app.evaluate(() => ({ arch: process.arch, platform: process.platform, packaged: (process as unknown as { defaultApp?: boolean }).defaultApp !== true }));
    expect(proc.packaged).toBe(true);
    // какой архитектурой запущено на самом деле (не через Rosetta): её задаёт scripts/verify-mac-package.sh по имени DMG
    if (process.env.INNERLIGHT_EXPECT_ARCH) expect(proc.arch).toBe(process.env.INNERLIGHT_EXPECT_ARCH);
    const wins = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => ({ visible: w.isVisible(), w: w.getBounds().width, h: w.getBounds().height })));
    expect(wins.length).toBeGreaterThan(0);
    expect(wins[0]!.visible).toBe(true);
    await page.waitForFunction('window.__innerlight && window.__innerlight.doc && window.__innerlight.dock && window.__innerlight.dock.ids().length > 0', undefined, { timeout: 30000 });
    expect(await page.evaluate('window.__innerlight.doc.shots.length')).toBe(1);
  });
});
