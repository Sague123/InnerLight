/** Запуск приложения для сквозных тестов: собранное (INNERLIGHT_EXE) или dist/app через electron из node_modules. */
import { createRequire } from 'node:module';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';

export const root = path.join(import.meta.dirname, '..', '..');
export const out = path.join(root, 'test-results');

/** userData — папка настроек: чтобы второй запуск видел раскладку первого (проверка «пережить перезапуск»); по умолчанию каждый запуск чистый. */
export async function launch(projectDir: string, userData?: string): Promise<{ app: ElectronApplication; page: Page }> {
  const packaged = process.env.INNERLIGHT_EXE;
  // Linux и Windows без видеокарты (CI) — программный SwiftShader; на macOS — родной Metal (SwiftShader там нет)
  const gl = process.platform === 'darwin' ? [] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
  const app = await electron.launch({
    executablePath: packaged ?? (createRequire(import.meta.url)('electron') as unknown as string),
    args: [...(packaged ? [] : [root]), ...gl, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    // чистые настройки окна на каждый запуск: раскладка и окна, сохранённые прошлым прогоном, не мешают
    env: { ...process.env, INNERLIGHT_OPEN: projectDir, INNERLIGHT_USER_DATA: userData ?? mkdtempSync(path.join(os.tmpdir(), 'innerlight-ud-')) },
  });
  const page = await app.firstWindow();
  page.on('pageerror', (e) => console.error('[окно]', e.message));
  await page.waitForSelector('.app', { timeout: 30000 });
  return { app, page };
}

/** Есть ли WebGL в окне (на виртуальных машинах CI его может не быть). */
export async function webglOk(page: Page): Promise<boolean> {
  await page.waitForTimeout(300);
  const failed = await page.locator('.viewport .empty', { hasText: 'WebGL' }).count();
  if (failed) console.warn('[e2e] WebGL недоступен на этой машине — проверки рендера пропущены');
  return failed === 0;
}
