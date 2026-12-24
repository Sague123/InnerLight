/** Запуск приложения для сквозных тестов: собранное (INNERLIGHT_EXE) или dist/app через electron из node_modules. */
import { createRequire } from 'node:module';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';

export const root = path.join(import.meta.dirname, '..', '..');
export const out = path.join(root, 'test-results');

/** userData — папка настроек: чтобы второй запуск видел раскладку первого (проверка «пережить перезапуск»); по умолчанию каждый запуск чистый. */
export async function launch(projectDir: string, userDataOrArgs?: string | string[]): Promise<{ app: ElectronApplication; page: Page }> {
  const userData = typeof userDataOrArgs === 'string' ? userDataOrArgs : undefined;
  const extraArgs = Array.isArray(userDataOrArgs) ? userDataOrArgs : [];
  const packaged = process.env.INNERLIGHT_EXE;
  // Linux и Windows без видеокарты (CI) — программный SwiftShader; на macOS — родной Metal (SwiftShader там нет)
  const gl = process.platform === 'darwin' ? [] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
  const app = await electron.launch({
    executablePath: packaged ?? (createRequire(import.meta.url)('electron') as unknown as string),
    args: [...(packaged ? [] : [root]), ...gl, ...(process.platform === 'linux' ? ['--no-sandbox'] : []), ...extraArgs],
    // чистые настройки окна на каждый запуск: раскладка и окна, сохранённые прошлым прогоном, не мешают
    env: { ...process.env, INNERLIGHT_OPEN: projectDir, INNERLIGHT_USER_DATA: userData ?? mkdtempSync(path.join(os.tmpdir(), 'innerlight-ud-')) },
  });
  // главное окно — app://innerlight/index.html (при первом запуске после обновления бывает короткое скрытое окно переноса настроек)
  const page = await mainWindow(app);
  page.on('pageerror', (e) => console.error('[окно]', e.message));
  await page.waitForSelector('.app', { timeout: 30000 });
  return { app, page };
}

/** Главное окно приложения: не окно панели и не служебное. */
export async function mainWindow(app: ElectronApplication, ms = 30000): Promise<Page> {
  const isMain = (p: Page) => /\/index\.html$/.test(p.url());
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const found = app.windows().find((p) => !p.isClosed() && isMain(p));
    if (found) return found;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('главное окно не открылось');
}

/** Есть ли WebGL в окне (на виртуальных машинах CI его может не быть). */
export async function webglOk(page: Page): Promise<boolean> {
  await page.waitForTimeout(300);
  const failed = await page.locator('.viewport .empty', { hasText: 'WebGL' }).count();
  if (failed) console.warn('[e2e] WebGL недоступен на этой машине — проверки рендера пропущены');
  return failed === 0;
}

/** Вкладка dockview по названию (после редизайна «Библиотека», «Браузер» и «Слои» — вкладки одной левой панели «Монтажа»). */
export const openTab = (page: Page, title: string) => page.locator('.dv-tab', { hasText: new RegExp(`^${title}$`) }).click();

/**
 * Действие по названию через палитру Mod+K — тот же путь, что у пользователя: кнопок «+ Шот», «Текст песни…» и т. п.
 * на панели таймлайна больше нет (дубли убраны в редизайне), а сами действия остались в палитре.
 */
export async function runAction(page: Page, label: string) {
  await page.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+K`);
  await page.getByRole('textbox', { name: 'Что сделать?' }).fill(label);
  // в имени пункта палитры ещё и подсказка (клавиша или группа), поэтому ищем по точному названию внутри
  await page.getByRole('option').filter({ has: page.getByText(label, { exact: true }) }).click();
}

/** Раскладка вьюпортов «Сцены»: кнопка в шапке панели «Вьюпорт» → пункт «Вьюпортов: N». */
export async function pickLayout(page: Page, name: string) {
  await page.getByRole('button', { name: 'Раскладка вьюпортов' }).click();
  await page.getByRole('menuitemradio', { name }).click();
}
